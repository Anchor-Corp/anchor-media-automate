import type { Repository } from "@ama/db";
import { designSpecSchema, ensureReadable, parseAiPageFile, recolorSpec, type ThemeColors } from "@ama/renderer";
import { appliedTemplate, recolorLive, sampleFieldsFor, type Account, type AccountDesign, type AiPage, type SlideRole } from "@ama/shared";
import { ensureAiPages, type TemplateRef } from "./ai-pages";
import { LIVE_SCOPE, RECOLOR_SCOPE, sampleFolder } from "./sample-keys";

export { LIVE_SCOPE, RECOLOR_SCOPE };

/**
 * AI design mode samples: pictures of a design's sample pages, drawn by the image model so the owner
 * sees what posts will look like before any post exists. One set per scope: the live design or one
 * saved template. Files live in the image bucket (the listing is the only record of them), named by
 * page and fingerprint, so a sample whose look did not change is kept instead of drawn again.
 */

const SCOPE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const isSampleScope = (value: string): boolean => SCOPE_PATTERN.test(value);

const folder = sampleFolder;
export const sampleKey = (accountId: string, scope: string, name: string): string => `${folder(accountId, scope)}${name}`;
export const isSampleFileName = (name: string): boolean => parseAiPageFile(name) !== null;

export type AiSampleEntry = { scope: string; page: number; name: string };

export async function listAiSamples(bucket: R2Bucket, accountId: string): Promise<AiSampleEntry[]> {
  const prefix = `ai-pages/sample/${accountId}/`;
  const listed = await bucket.list({ prefix });
  return listed.objects
    .flatMap((object) => {
      const [scope = "", name = ""] = object.key.slice(prefix.length).split("/");
      const parsed = parseAiPageFile(name);
      return parsed && isSampleScope(scope) ? [{ scope, page: parsed.page, name }] : [];
    })
    .sort((a, b) => a.scope.localeCompare(b.scope) || a.page - b.page);
}

export async function deleteAiSamples(bucket: R2Bucket, accountId: string, scope: string): Promise<void> {
  const listed = await bucket.list({ prefix: folder(accountId, scope) });
  if (listed.objects.length > 0) await bucket.delete(listed.objects.map((object) => object.key));
}

/**
 * Make the sample set of `to` a copy of the one of `from` (what `to` had before is removed, so it never
 * keeps pictures of another design). Used when a template becomes the live design, and when the live
 * design is kept as a template.
 */
export async function copyAiSamples(bucket: R2Bucket, accountId: string, from: string, to: string): Promise<void> {
  const source = folder(accountId, from);
  const listed = await bucket.list({ prefix: source });
  const files = await Promise.all(
    listed.objects.map(async (object) => {
      const stored = await bucket.get(object.key);
      return stored ? { name: object.key.slice(source.length), bytes: await stored.arrayBuffer(), httpMetadata: stored.httpMetadata } : null;
    })
  );
  await deleteAiSamples(bucket, accountId, to);
  await Promise.all(
    files.flatMap((file) => (file && isSampleFileName(file.name) ? [bucket.put(sampleKey(accountId, to, file.name), file.bytes, { httpMetadata: file.httpMetadata })] : []))
  );
}

/** The pages a sample set shows: the cover, the first point page and the closing page. */
export function samplePagesOf(structure: readonly SlideRole[]): number[] {
  const firstPoint = structure.indexOf("point") + 1;
  return [...new Set([1, firstPoint, structure.length].filter((page) => page >= 1 && page <= structure.length))].sort((a, b) => a - b);
}

async function storedPictures(bucket: R2Bucket, accountId: string, scope: string): Promise<AiPage[]> {
  const prefix = folder(accountId, scope);
  const listed = await bucket.list({ prefix });
  return listed.objects.flatMap((object) => {
    const parsed = parseAiPageFile(object.key.slice(prefix.length));
    return parsed ? [{ page: parsed.page, key: object.key, hash: parsed.hash }] : [];
  });
}

/** The stored pictures of a scope, as the approved pages another set is drawn from. */
async function pagesToRepaint(bucket: R2Bucket, accountId: string, scope: string): Promise<TemplateRef[]> {
  const loaded = await Promise.all(
    (await storedPictures(bucket, accountId, scope)).map(async ({ page, key, hash }): Promise<TemplateRef | null> => {
      const object = await bucket.get(key);
      return object ? { page, hash, bytes: new Uint8Array(await object.arrayBuffer()), contentType: object.httpMetadata?.contentType ?? "image/png" } : null;
    })
  );
  return loaded.filter((ref): ref is TemplateRef => ref !== null);
}

/** The design in the colors the owner picked, or null when its stored spec cannot be read. */
export function recoloredDesign(design: AccountDesign, colors: ThemeColors, repainted: boolean, now: string): AccountDesign | null {
  const spec = designSpecSchema.safeParse(design.spec);
  // From the readable version of the design, which is what the owner saw while picking.
  return spec.success ? recolorLive(design, recolorSpec(ensureReadable(spec.data), colors), repainted, now) : null;
}

/** Pages of the live design that have no picture in the new colors yet. */
export async function missingRecolorPages(bucket: R2Bucket, account: Account): Promise<number[]> {
  const drawn = new Set((await storedPictures(bucket, account.id, RECOLOR_SCOPE)).map((entry) => entry.page));
  return (account.design?.structure ?? []).map((_, index) => index + 1).filter((page) => !drawn.has(page));
}

/** Put the pages drawn in the new colors in place of the ones of the live design and of the template in use. */
export async function adoptRecolorPages(bucket: R2Bucket, account: Account): Promise<void> {
  const applied = account.design ? appliedTemplate(account.design) : undefined;
  if (applied) await copyAiSamples(bucket, account.id, RECOLOR_SCOPE, applied.id);
  await copyAiSamples(bucket, account.id, RECOLOR_SCOPE, LIVE_SCOPE);
}

/** The pictures of the first of these scopes that has any. */
async function repaintSource(bucket: R2Bucket, accountId: string, scopes: ReadonlyArray<string | undefined>): Promise<TemplateRef[]> {
  for (const scope of scopes) {
    const refs = scope ? await pagesToRepaint(bucket, accountId, scope) : [];
    if (refs.length > 0) return refs;
  }
  return [];
}

export interface GenerateAiSamplesInput {
  repo: Repository;
  bucket: R2Bucket;
  openAiApiKey?: string;
  account: Account;
  /** `LIVE_SCOPE`, the id of a saved template, or `RECOLOR_SCOPE` (with `colors`). */
  scope: string;
  /** Draw the live design in these colors, before they are saved. */
  colors?: ThemeColors;
  /** Pages to draw (default: the cover, the first point page and the closing page). */
  pages?: readonly number[];
  /** Draw again even when a picture with the same copy and look is stored (the owner asked to redraw). */
  force?: boolean;
}

/** Draw the sample pages of a scope. Null when the template does not exist. */
export async function generateAiSamples(input: GenerateAiSamplesInput): Promise<{ costUsd: number; warnings: string[] } | null> {
  const { account, scope } = input;
  const design = account.design && input.colors ? recoloredDesign(account.design, input.colors, true, new Date().toISOString()) : account.design;
  if (!design) return null;
  const ofLive = scope === LIVE_SCOPE || (scope === RECOLOR_SCOPE && input.colors !== undefined);
  const template = ofLive ? null : design.templates.find((item) => item.id === scope);
  if (!ofLive && !template) return null;

  const rawSpec = template ? template.spec : design.spec ?? {};
  const spec = ensureReadable(designSpecSchema.parse(rawSpec));
  const structure = template ? template.structure : design.structure;
  const summary = template ? template.summary : design.summary;
  const fields = sampleFieldsFor(structure, { dense: spec.layout.density === "dense", emoji: design.aiMode.emoji });
  const onlyPages = (input.pages ?? samplePagesOf(structure)).filter((page) => page >= 1 && page <= structure.length);

  // A design in the owner's colors is repainted from pictures that show its approved pages: before new colors are saved
  // the ones in use, later its own (older recolored templates name the design they were copied from).
  const inUse = (account.design ? appliedTemplate(account.design)?.id : undefined) ?? LIVE_SCOPE;
  const drawnFrom = template ?? design.templates.find((item) => item.id === design.activeTemplateId);
  const sources = scope === RECOLOR_SCOPE ? [inUse, LIVE_SCOPE] : [drawnFrom?.recoloredFrom, scope];
  const templateRefs = spec.theme.ownerColors ? await repaintSource(input.bucket, account.id, sources) : [];

  const result = await ensureAiPages({
    repo: input.repo,
    bucket: input.bucket,
    openAiApiKey: input.openAiApiKey,
    account: { ...account, design: { ...design, structure, summary } },
    postId: `sample/${account.id}/${scope}`,
    structure,
    fields,
    spec,
    images: [],
    previous: input.force ? [] : await storedPictures(input.bucket, account.id, scope),
    onlyPages,
    templateRefs
  });
  return { costUsd: result.costUsd, warnings: result.warnings };
}
