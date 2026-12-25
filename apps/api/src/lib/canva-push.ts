import { canvaPushOf, canvaPushView, type CanvaPush } from "@ama/shared";
import { CANVA_RETRY_AFTER_SEC, CanvaPausedError, pushTemplateToCanva } from "./canva-template";
import { createCanva, createRepo, type Bindings } from "./env";

/**
 * Template pushes to Canva run as queue jobs, so they go on (and resume after Canva's AI allowance) when the page
 * that started them is closed. Each template's push status lives in the image bucket; the page reads it.
 */

export interface CanvaPushJob {
  type: "canva-push";
  accountId: string;
  templateId: string;
  runId: string;
}

/** The template's pages are already being sent. */
export class CanvaPushBusyError extends Error {
  constructor() {
    super("このテンプレートはいまCanvaに送信中です");
  }
}

const pushFolder =(accountId: string): string => `ai-pages/canva-push/${accountId}/`;
const pushKey = (accountId: string, templateId: string): string => `${pushFolder(accountId)}${templateId}.json`;

async function readPush(bucket: R2Bucket, accountId: string, templateId: string): Promise<CanvaPush | null> {
  const stored = await bucket.get(pushKey(accountId, templateId));
  if (!stored) return null;
  try {
    return canvaPushOf(JSON.parse(await stored.text()));
  } catch {
    return null;
  }
}

async function writePush(bucket: R2Bucket, accountId: string, push: Omit<CanvaPush, "updatedAt">): Promise<void> {
  const record: CanvaPush = { ...push, updatedAt: new Date().toISOString() };
  await bucket.put(pushKey(accountId, push.templateId), JSON.stringify(record), { httpMetadata: { contentType: "application/json" } });
}

/** Every template push of the account, as the page should see it. */
export async function listCanvaPushes(bucket: R2Bucket, accountId: string, now: Date = new Date()): Promise<CanvaPush[]> {
  const listed = await bucket.list({ prefix: pushFolder(accountId) });
  const pushes = await Promise.all(
    listed.objects.map(async (object) => readPush(bucket, accountId, object.key.slice(pushFolder(accountId).length).replace(/\.json$/, "")))
  );
  return pushes.filter((push): push is CanvaPush => push !== null).map((push) => canvaPushView(push, now));
}

/** Forget a template's push: the page saw how it ended, or the owner stopped it (a pending retry then does nothing). */
export async function clearCanvaPush(bucket: R2Bucket, accountId: string, templateId: string): Promise<void> {
  await bucket.delete(pushKey(accountId, templateId));
}

/** The template's pages are being sent right now (a push waiting for Canva's AI allowance does not count). */
export async function isPushingToCanva(bucket: R2Bucket, accountId: string, templateId: string): Promise<boolean> {
  const push = await readPush(bucket, accountId, templateId);
  const state = push ? canvaPushView(push, new Date()).state : null;
  return state === "queued" || state === "sending";
}

async function sendJob(env: Bindings, job: CanvaPushJob, delaySeconds?: number): Promise<boolean> {
  if (!env.GENERATION_QUEUE) return false;
  await env.GENERATION_QUEUE.send(job, delaySeconds ? { delaySeconds } : undefined);
  return true;
}

/**
 * Start (or restart) sending a template's pages to Canva. With a queue the push runs there and this returns at once;
 * without one (local dev) it runs here. Returns the push status.
 */
export async function startCanvaPush(env: Bindings, bucket: R2Bucket, accountId: string, templateId: string, total: number): Promise<CanvaPush | null> {
  const job: CanvaPushJob = { type: "canva-push", accountId, templateId, runId: crypto.randomUUID() };
  const previous = await readPush(bucket, accountId, templateId);
  // Two jobs converting the same pages would spend Canva's AI allowance twice. A waiting push may be sent now.
  if (await isPushingToCanva(bucket, accountId, templateId)) throw new CanvaPushBusyError();
  await writePush(bucket, accountId, { templateId, runId: job.runId, state: "queued", done: previous?.done ?? 0, total });
  if (!(await sendJob(env, job))) await runCanvaPush(env, job);
  return readPush(bucket, accountId, templateId);
}

/** Run one push job. Never throws: the outcome is stored as the push status. A job of an older start does nothing. */
export async function runCanvaPush(env: Bindings, job: CanvaPushJob): Promise<void> {
  const bucket = env.IMAGE_ASSETS;
  if (!bucket) return;
  const current = await readPush(bucket, job.accountId, job.templateId);
  if (!current || current.runId !== job.runId) return;
  const base = { templateId: job.templateId, runId: job.runId, total: current.total };
  try {
    const repo = createRepo(env);
    const account = await repo.getAccount(job.accountId);
    if (!account?.design?.templates.some((template) => template.id === job.templateId)) throw new Error("テンプレートが見つかりません");
    await writePush(bucket, job.accountId, { ...base, state: "sending", done: current.done });
    const canva = await pushTemplateToCanva({ repo, bucket, canva: createCanva(env, repo), account, templateId: job.templateId, now: new Date().toISOString() });
    if (!canva) throw new Error("先にAIでサンプルページを描いてください");
    await writePush(bucket, job.accountId, { ...base, state: "done", done: current.total });
  } catch (error) {
    if (error instanceof CanvaPausedError) {
      // Canva's AI allowance ran out: the converted pages are kept, and the rest goes in a later job.
      const nextAt = new Date(Date.now() + CANVA_RETRY_AFTER_SEC * 1000).toISOString();
      await writePush(bucket, job.accountId, { ...base, total: error.total, state: "waiting", done: error.done, nextAt });
      if (await sendJob(env, job, CANVA_RETRY_AFTER_SEC)) return;
    }
    const message = error instanceof Error ? error.message : "Canvaに送れませんでした";
    await writePush(bucket, job.accountId, { ...base, state: "failed", done: current.done, error: message }).catch(() => undefined);
  }
}
