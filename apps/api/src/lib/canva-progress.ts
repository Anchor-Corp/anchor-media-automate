import { z } from "zod";

/**
 * Pages of a template already turned into editable Canva designs, kept while a push is under way: Canva's AI
 * allowance can stop a push part way, and the next push reuses these instead of spending the allowance again.
 * Keyed by the hash of the page picture, so a redrawn page is converted again.
 */
const progressSchema = z.record(z.string(), z.string());
export type CanvaProgress = Readonly<Record<string, string>>;

const progressKey = (accountId: string, templateId: string): string => `ai-pages/canva-progress/${accountId}/${templateId}.json`;

export async function loadCanvaProgress(bucket: R2Bucket, accountId: string, templateId: string): Promise<CanvaProgress> {
  const stored = await bucket.get(progressKey(accountId, templateId));
  if (!stored) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(await stored.text());
  } catch {
    return {};
  }
  const parsed = progressSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

export async function saveCanvaProgress(bucket: R2Bucket, accountId: string, templateId: string, progress: CanvaProgress): Promise<void> {
  await bucket.put(progressKey(accountId, templateId), JSON.stringify(progress), { httpMetadata: { contentType: "application/json" } });
}

export async function clearCanvaProgress(bucket: R2Bucket, accountId: string, templateId: string): Promise<void> {
  await bucket.delete(progressKey(accountId, templateId));
}
