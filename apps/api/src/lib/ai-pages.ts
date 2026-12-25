import type { Repository } from "@ama/db";
import { chatCostUsd, generateSlideImage, type ReferenceImage } from "@ama/integrations";
import {
  AI_PAGE_SIZE,
  AI_PAGE_SIZE_FALLBACK,
  buildAiPagePrompt,
  buildRecolorPrompt,
  expectedTexts,
  missingTexts,
  pageTexts,
  parseAiPageFile,
  pickTemplatePage,
  readPageText,
  type ColorChange,
  type DesignSpec
} from "@ama/renderer";
import { roleOf, type Account, type AiPage, type SlideImage, type SlideRole } from "@ama/shared";
import { loadDesignReferenceFiles } from "./design-references";
import { imageAssetKey } from "./image-assets";
import { LIVE_SCOPE, sampleFolder } from "./sample-keys";

/**
 * AI design mode, server side: draw each page of a post as one picture with the image model, read it
 * back to check the text, and keep the pictures in the image bucket. A page whose copy and look did
 * not change since the last run keeps its picture, so editing one page redraws only that page.
 */

/** Attempts per page: the first draw plus corrections for wrongly drawn text. */
const MAX_ATTEMPTS = 3;
/** Pages drawn at the same time (the image API is rate limited). */
const CONCURRENCY = 3;
const MAX_STYLE_REFERENCES = 2;

export const aiPageKey = (postId: string, page: number, hash: string): string => `ai-pages/${postId}/${page}-${hash}.png`;

/** FNV-1a, 32 bit, as hex: a stable fingerprint of what a page picture shows. */
export function fingerprint(value: unknown): string {
  let h = 0x811c9dc5;
  for (const char of JSON.stringify(value)) {
    h ^= char.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const dataUrl = (bytes: Uint8Array, contentType: string): string => `data:${contentType};base64,${toBase64(bytes)}`;

export interface AiPagesInput {
  repo: Repository;
  bucket: R2Bucket;
  openAiApiKey?: string;
  account: Account;
  postId: string;
  structure: readonly SlideRole[];
  fields: Readonly<Record<string, string>>;
  /** The post's own design (its colors steer the prompt). */
  spec: DesignSpec;
  /** Pictures the creation agent placed on the pages. */
  images: readonly SlideImage[];
  /** Pictures from the previous run. */
  previous: readonly AiPage[];
  /** Draw only these 1-based pages (default: all). Pictures of other pages are left alone. */
  onlyPages?: readonly number[];
  /**
   * Make each page from the approved template: the live design's sample picture of that page is attached
   * first, so the page keeps its design and only the copy changes. Off for the samples themselves.
   */
  fromTemplate?: boolean;
  /**
   * The template's pages read back from its Canva design (hand edits included). When given, they are the
   * approved template pages instead of the stored sample pictures.
   */
  templateRefs?: readonly TemplateRef[];
  /** Change only the colors of the template page of the same number, as listed for its role, instead of drawing a new page. */
  repaint?: (role: SlideRole) => readonly ColorChange[];
}

/** One approved template page, already loaded: `hash` changes whenever the picture does. */
export interface TemplateRef {
  page: number;
  hash: string;
  bytes: Uint8Array;
  contentType: string;
}

export interface AiPagesResult {
  aiPages: AiPage[];
  /** Page pictures as data URLs by 1-based page, ready for the PPTX. */
  pictures: Record<number, string>;
  costUsd: number;
  warnings: string[];
}

async function assetReference(repo: Repository, bucket: R2Bucket, assetId: string, name: string): Promise<ReferenceImage | null> {
  const asset = await repo.getImageAsset(assetId);
  const object = asset ? await bucket.get(imageAssetKey(asset.id)) : null;
  if (!asset || !object) return null;
  return { bytes: new Uint8Array(await object.arrayBuffer()), contentType: asset.contentType, name };
}

/** The style screenshots for a page: its own reference first, then those of the same kind of page, then the cover. */
function pickStyleReferences<T extends { page: number | null }>(files: readonly T[], structure: readonly SlideRole[], page: number): T[] {
  const role = roleOf(structure, page);
  const score = (file: T): number => {
    if (file.page === page) return 0;
    if (file.page !== null && roleOf(structure, file.page) === role) return 1;
    if (file.page === 1) return 2;
    return 3;
  };
  return [...files].sort((a, b) => score(a) - score(b)).slice(0, MAX_STYLE_REFERENCES);
}

async function drawPage(
  input: AiPagesInput,
  page: number,
  references: ReferenceImage[],
  promptFor: (fix: readonly string[]) => string,
  expected: readonly string[]
): Promise<{ bytes: Uint8Array; costUsd: number; warning?: string }> {
  const { model, quality } = input.account.design?.aiMode ?? { model: "gpt-image-2" as const, quality: "medium" as const };
  let best: { bytes: Uint8Array; missing: string[] } | null = null;
  let cost = 0;
  let fix: string[] = [];
  let size: typeof AI_PAGE_SIZE | typeof AI_PAGE_SIZE_FALLBACK = AI_PAGE_SIZE;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let generated;
    try {
      generated = await generateSlideImage({ apiKey: input.openAiApiKey, prompt: promptFor(fix), references, model, quality, size, format: "png", label: `ai page ${page}` });
    } catch (error) {
      // Some sizes are not accepted: fall back to 2:3 once (it is cropped to 4:5 when placed).
      if (size === AI_PAGE_SIZE && /size/i.test(error instanceof Error ? error.message : "")) {
        size = AI_PAGE_SIZE_FALLBACK;
        attempt -= 1;
        continue;
      }
      throw error;
    }
    cost += generated.costUsd ?? 0;
    let missing: string[];
    try {
      const read = await readPageText({ apiKey: input.openAiApiKey, image: dataUrl(generated.bytes, generated.contentType) });
      cost += read.usage ? (chatCostUsd(read.usage.model, read.usage) ?? 0) : 0;
      missing = missingTexts(expected, read.text);
    } catch {
      // The check itself failed: accept the picture rather than failing the post.
      return { bytes: generated.bytes, costUsd: cost, warning: `page ${page}: text could not be verified` };
    }
    if (!best || missing.length < best.missing.length) best = { bytes: generated.bytes, missing };
    if (missing.length === 0) return { bytes: generated.bytes, costUsd: cost };
    fix = missing;
  }
  return { bytes: best!.bytes, costUsd: cost, warning: `page ${page}: text may be wrong after ${MAX_ATTEMPTS} attempts (${best!.missing.join(" / ")})` };
}

/** Draw (or reuse) the picture of every page. A page that cannot be drawn is left out and reported. */
export async function ensureAiPages(input: AiPagesInput): Promise<AiPagesResult> {
  const { account, structure } = input;
  const design = account.design;
  const styleFiles = await loadDesignReferenceFiles(input.bucket, account.id).catch(() => []);
  const character = design?.character;
  const warnings: string[] = [];
  const results = new Map<number, { aiPage: AiPage; picture: string; costUsd: number }>();

  // The approved template pages: read back from the template's Canva design when there is one, else the live design's AI samples.
  type TemplatePage = { page: number; hash: string; load: () => Promise<ReferenceImage | null> };
  const fromRefs: TemplatePage[] = (input.templateRefs ?? []).map((ref) => ({
    page: ref.page,
    hash: `canva-${ref.hash}`,
    load: async () => ({ bytes: ref.bytes, contentType: ref.contentType, name: "template.png" })
  }));
  const fromSamples: TemplatePage[] =
    fromRefs.length === 0 && input.fromTemplate && design?.aiMode.fromTemplate
      ? await input.bucket
          .list({ prefix: sampleFolder(account.id, LIVE_SCOPE) })
          .then((listed) =>
            listed.objects.flatMap((object): TemplatePage[] => {
              const parsed = parseAiPageFile(object.key.slice(sampleFolder(account.id, LIVE_SCOPE).length));
              if (!parsed) return [];
              return [
                {
                  page: parsed.page,
                  hash: parsed.hash,
                  load: async () => {
                    const stored = await input.bucket.get(object.key).catch(() => null);
                    return stored ? { bytes: new Uint8Array(await stored.arrayBuffer()), contentType: stored.httpMetadata?.contentType ?? "image/png", name: "template.png" } : null;
                  }
                }
              ];
            })
          )
          .catch(() => [])
      : [];
  const templatePages = fromRefs.length > 0 ? fromRefs : fromSamples;

  const pages = structure.map((role, index) => ({ role, page: index + 1 })).filter(({ page }) => !input.onlyPages || input.onlyPages.includes(page));
  const work = async ({ role, page }: { role: SlideRole; page: number }): Promise<void> => {
    const texts = pageTexts(structure, page, input.fields);
    if (texts.length === 0) return;
    const characterId = character?.assetId && character.roles.includes(role) ? character.assetId : null;
    const slotImage = input.images.find((image) => image.slot === `s${page}_image`);
    const pictureId = slotImage && slotImage.assetId !== characterId ? slotImage.assetId : null;
    const templatePage = pickTemplatePage(templatePages.map((entry) => entry.page), structure, page);
    const template = templatePage === null ? null : templatePages.find((entry) => entry.page === templatePage) ?? null;
    const changes = template?.page === page ? input.repaint?.(role) : undefined;
    // With an approved template page attached, one style reference is enough; a repaint needs only the page itself.
    const styles = changes ? [] : pickStyleReferences(styleFiles, structure, page).slice(0, template ? 1 : MAX_STYLE_REFERENCES);
    const hash = fingerprint({
      texts,
      role,
      total: structure.length,
      mode: design?.aiMode,
      characterId,
      pictureId,
      styles: styles.map((file) => file.name),
      template: template ? `${template.page}-${template.hash}` : null,
      look: [input.spec.theme, input.spec.type, input.spec.layout],
      guideline: design?.guideline ?? "",
      // Only when set: another key would have every stored picture drawn again.
      ...(changes ? { repaint: changes } : {})
    });

    const kept = input.previous.find((entry) => entry.page === page && entry.hash === hash);
    const stored = kept ? await input.bucket.get(kept.key) : null;
    if (kept && stored) {
      results.set(page, { aiPage: kept, picture: dataUrl(new Uint8Array(await stored.arrayBuffer()), "image/png"), costUsd: 0 });
      return;
    }

    const templateRef: ReferenceImage | null = template ? await template.load() : null;
    const references: ReferenceImage[] = styles.map((file) => ({ bytes: file.bytes, contentType: file.contentType, name: file.name }));
    const characterRef = characterId && !changes ? await assetReference(input.repo, input.bucket, characterId, "character.png") : null;
    const pictureRef = pictureId && !changes ? await assetReference(input.repo, input.bucket, pictureId, "picture.png") : null;
    // The approved template page goes first: the prompt calls the first image the template.
    if (templateRef) references.unshift(templateRef);
    if (characterRef) references.push(characterRef);
    if (pictureRef) references.push(pictureRef);

    const expected = expectedTexts(texts);
    const promptFor = (fix: readonly string[]) =>
      changes ? buildRecolorPrompt(changes, fix) : buildAiPagePrompt({
        role,
        page,
        total: structure.length,
        texts,
        spec: input.spec,
        guideline: design?.guideline,
        summary: design?.summary,
        styleReferences: styles.length,
        approvedTemplate: templateRef !== null,
        hasCharacter: characterRef !== null,
        hasPicture: pictureRef !== null,
        handle: account.instagramHandle,
        emoji: design?.aiMode.emoji,
        illustrations: design?.aiMode.illustrations,
        fix
      });

    try {
      const drawn = await drawPage(input, page, references, promptFor, expected);
      const key = aiPageKey(input.postId, page, hash);
      await input.bucket.put(key, drawn.bytes, { httpMetadata: { contentType: "image/png" } });
      if (drawn.warning) warnings.push(drawn.warning);
      results.set(page, { aiPage: { page, key, hash }, picture: dataUrl(drawn.bytes, "image/png"), costUsd: drawn.costUsd });
    } catch (error) {
      warnings.push(`page ${page}: ${error instanceof Error ? error.message : "could not be drawn"}`);
    }
  };

  // A small pool: a few pages at a time.
  const queue = [...pages];
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await work(next);
    })
  );

  const aiPages = [...results.values()].map((entry) => entry.aiPage).sort((a, b) => a.page - b.page);
  // Pictures that are no longer used go away.
  const used = new Set(aiPages.map((entry) => entry.key));
  const stale = input.previous.filter((entry) => !used.has(entry.key) && (!input.onlyPages || input.onlyPages.includes(entry.page)));
  await Promise.all(stale.map((entry) => input.bucket.delete(entry.key).catch(() => undefined)));

  return {
    aiPages,
    pictures: Object.fromEntries([...results.entries()].map(([page, entry]) => [page, entry.picture])),
    costUsd: [...results.values()].reduce((sum, entry) => sum + entry.costUsd, 0),
    warnings
  };
}
