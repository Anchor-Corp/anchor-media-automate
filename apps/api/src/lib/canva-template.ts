import type { Repository } from "@ama/db";
import { isCanvaQuotaError, type CanvaClient } from "@ama/integrations";
import { canvaDeckPlan, canvaPageNumbers, parseAiPageFile } from "@ama/renderer";
import { updateTemplate, type Account, type DesignTemplate, type TemplateCanva } from "@ama/shared";
import type { TemplateRef } from "./ai-pages";
import { copyAiSamples, sampleKey } from "./ai-samples";
import { clearCanvaProgress, loadCanvaProgress, saveCanvaProgress } from "./canva-progress";
import { LIVE_SCOPE, sampleFolder } from "./sample-keys";

/**
 * A template's sample pages as one multi-page Canva design. The AI draws the pages, they are sent to Canva
 * (one design, one page per drawn page, with the text of each page as editable layers), the owner may edit them there, and posts read them back as the
 * approved template. Canva cannot update a design it already holds, so sending again makes a new design.
 */

/** FNV-1a over the picture's bytes: changes when the owner edits the page in Canva. */
export function bytesHash(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The stored sample pictures of a template, one per page (the latest when a page has several). */
async function storedSamplePictures(bucket: R2Bucket, accountId: string, scope: string): Promise<Map<number, { bytes: Uint8Array; contentType: string }>> {
  const prefix = sampleFolder(accountId, scope);
  const listed = await bucket.list({ prefix });
  const byPage = new Map<number, { key: string; uploaded: number }>();
  for (const object of listed.objects) {
    const parsed = parseAiPageFile(object.key.slice(prefix.length));
    const uploaded = object.uploaded.getTime();
    if (parsed && (byPage.get(parsed.page)?.uploaded ?? -1) < uploaded) byPage.set(parsed.page, { key: object.key, uploaded });
  }
  const pictures = new Map<number, { bytes: Uint8Array; contentType: string }>();
  for (const [page, { key }] of byPage) {
    const stored = await bucket.get(key);
    if (stored) pictures.set(page, { bytes: new Uint8Array(await stored.arrayBuffer()), contentType: stored.httpMetadata?.contentType ?? "image/png" });
  }
  return pictures;
}

/** How long to wait before sending the rest after Canva's AI allowance ran out. */
export const CANVA_RETRY_AFTER_SEC = 120;

/** The push stopped at Canva's AI allowance; the pages before it are converted and kept for the next push. */
export class CanvaPausedError extends Error {
  constructor(
    message: string,
    readonly done: number,
    readonly total: number
  ) {
    super(message);
  }
}

export interface PushToCanvaInput {
  repo: Repository;
  bucket: R2Bucket;
  canva: CanvaClient;
  account: Account;
  templateId: string;
  now: string;
}

/** Send the template's drawn sample pages to Canva as one design and remember it on the template. Null when nothing is drawn. */
export async function pushTemplateToCanva(input: PushToCanvaInput): Promise<TemplateCanva | null> {
  const design = input.account.design;
  const template = design?.templates.find((item) => item.id === input.templateId);
  if (!design || !template) return null;
  const pictures = await storedSamplePictures(input.bucket, input.account.id, input.templateId);
  const plan = canvaDeckPlan(template.structure, [...pictures.keys()]);
  if (plan.pages.length === 0) return null;

  // Canva splits each picture into its text, objects and background (Magic Layers), so the owner can edit the text there.
  // Pages converted by an earlier push that stopped part way are reused, so only the rest use Canva's AI allowance.
  const { bucket, account, templateId } = input;
  let progress = await loadCanvaProgress(bucket, account.id, templateId);
  const hashes = plan.pages.map((page) => bytesHash(pictures.get(page)!.bytes));
  const images = plan.pages.map((page, index) => ({ name: `${template.name} ${page}`, bytes: pictures.get(page)!.bytes, designId: progress[hashes[index]!] }));
  let merged;
  try {
    merged = await input.canva.editableDesignFromImages({
      title: template.name,
      images,
      onConverted: async (index, converted) => {
        progress = { ...progress, [hashes[index]!]: converted.designId };
        await saveCanvaProgress(bucket, account.id, templateId, progress);
      }
    });
  } catch (error) {
    if (isCanvaQuotaError(error)) throw new CanvaPausedError(error.message, hashes.filter((hash) => progress[hash]).length, hashes.length);
    // Only a page design that is gone (deleted in Canva) makes the saved pages useless: then start over next time.
    // Any other merge failure keeps them, so the next push merges again without spending the AI allowance.
    if (error instanceof Error && error.message.startsWith("merge:") && error.message.includes("(404)")) await clearCanvaProgress(bucket, account.id, templateId);
    throw error;
  }
  await clearCanvaProgress(bucket, account.id, templateId);
  const { designId, editUrl } = merged;
  const canva: TemplateCanva = { designId, editUrl, pages: plan.pages, syncedAt: input.now };
  // Sending takes minutes: write onto the design as it is now, or a template applied meanwhile would be undone.
  const latest = (await input.repo.getAccount(input.account.id))?.design ?? design;
  const next = updateTemplate(latest, template.id, { canva }, input.now);
  if (next) await input.repo.updateAccountDesign(input.account.id, next);
  return canva;
}

/** The template's pages as they are in Canva now (hand edits included), as approved template pages for a post. */
export async function loadCanvaTemplateRefs(canva: CanvaClient, template: DesignTemplate, fetchImpl: typeof fetch = fetch): Promise<TemplateRef[]> {
  const link = template.canva;
  if (!link) return [];
  // A fresh export: a recent cached one would miss the edits the owner just made in Canva.
  const urls = await canva.exportPages(link.designId, { fresh: true });
  const pages = canvaPageNumbers(link.pages, urls.length);
  const refs = await Promise.all(
    pages.map(async (page, index): Promise<TemplateRef> => {
      const response = await fetchImpl(urls[index]!);
      if (!response.ok) throw new Error(`Canva page ${index + 1} could not be read (${response.status})`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { page, hash: bytesHash(bytes), bytes, contentType: response.headers.get("content-type") ?? "image/png" };
    })
  );
  return refs;
}

/**
 * Make the template show what is in Canva now: its pages are read back and replace the stored sample pictures
 * (so the preview, and posts made from the template, follow the hand edits). Null when it has no Canva design.
 */
export async function finalizeTemplateFromCanva(input: PushToCanvaInput, fetchImpl: typeof fetch = fetch): Promise<TemplateCanva | null> {
  const design = input.account.design;
  const template = design?.templates.find((item) => item.id === input.templateId);
  if (!design || !template?.canva) return null;
  const refs = await loadCanvaTemplateRefs(input.canva, template, fetchImpl);
  if (refs.length === 0) throw new Error("Canvaからページを読み取れませんでした");
  // Only after every page was read: the old pictures of these pages go, the Canva ones take their place.
  const prefix = sampleFolder(input.account.id, input.templateId);
  const listed = await input.bucket.list({ prefix });
  const replaced = new Set(refs.map((ref) => ref.page));
  const stale = listed.objects.filter((object) => {
    const parsed = parseAiPageFile(object.key.slice(prefix.length));
    return parsed !== null && replaced.has(parsed.page);
  });
  await Promise.all(refs.map((ref) => input.bucket.put(sampleKey(input.account.id, input.templateId, `${ref.page}-${ref.hash}.png`), ref.bytes, { httpMetadata: { contentType: ref.contentType } })));
  const kept = new Set(refs.map((ref) => sampleKey(input.account.id, input.templateId, `${ref.page}-${ref.hash}.png`)));
  const gone = stale.map((object) => object.key).filter((key) => !kept.has(key));
  if (gone.length > 0) await input.bucket.delete(gone);
  const canva: TemplateCanva = { ...template.canva, finalizedAt: input.now };
  const next = updateTemplate(design, template.id, { canva }, input.now);
  if (next) await input.repo.updateAccountDesign(input.account.id, next);
  // The live design shows this template: its samples follow.
  if (design.activeTemplateId === template.id) await copyAiSamples(input.bucket, input.account.id, template.id, LIVE_SCOPE);
  return canva;
}
