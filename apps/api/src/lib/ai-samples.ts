import type { Repository } from "@ama/db";
import { designSpecSchema, ensureReadable, parseAiPageFile } from "@ama/renderer";
import { sampleFieldsFor, type Account, type AiPage, type SlideRole } from "@ama/shared";
import { ensureAiPages, type TemplateRef } from "./ai-pages";
import { LIVE_SCOPE, sampleFolder } from "./sample-keys";

export { LIVE_SCOPE };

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

export interface GenerateAiSamplesInput {
  repo: Repository;
  bucket: R2Bucket;
  openAiApiKey?: string;
  account: Account;
  /** `LIVE_SCOPE` or the id of a saved template. */
  scope: string;
  /** Pages to draw (default: the cover, the first point page and the closing page). */
  pages?: readonly number[];
  /** Draw again even when a picture with the same copy and look is stored (the owner asked to redraw). */
  force?: boolean;
}

/** Draw the sample pages of a scope. Null when the template does not exist. */
export async function generateAiSamples(input: GenerateAiSamplesInput): Promise<{ costUsd: number; warnings: string[] } | null> {
  const { account, scope } = input;
  const design = account.design;
  if (!design) return null;
  const template = scope === LIVE_SCOPE ? null : design.templates.find((item) => item.id === scope);
  if (scope !== LIVE_SCOPE && !template) return null;

  const rawSpec = template ? template.spec : design.spec ?? {};
  const spec = ensureReadable(designSpecSchema.parse(rawSpec));
  const structure = template ? template.structure : design.structure;
  const summary = template ? template.summary : design.summary;
  const fields = sampleFieldsFor(structure, { dense: spec.layout.density === "dense", emoji: design.aiMode.emoji });
  const onlyPages = (input.pages ?? samplePagesOf(structure)).filter((page) => page >= 1 && page <= structure.length);

  // A design in other colors is repainted from the pictures of the design it was copied from.
  const drawnFrom = template ?? (spec.theme.ownerColors ? design.templates.find((item) => item.id === design.activeTemplateId) : undefined);
  const templateRefs = drawnFrom?.recoloredFrom ? await pagesToRepaint(input.bucket, account.id, drawnFrom.recoloredFrom) : [];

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
