import type { Repository } from "@ama/db";
import type { ThemeColors } from "@ama/renderer";
import { TemplateLimitError, isRecolorActive, recolorJobOf, recolorJobView, type Account, type AccountDesign, type RecolorJobStatus } from "@ama/shared";
import { LIVE_SCOPE, RECOLOR_SCOPE, copyAiSamples, deleteAiSamples, generateAiSamples, keepOnlyPictures, recoloredDesign } from "./ai-samples";
import { startCanvaPush } from "./canva-push";
import { createRepo, type Bindings } from "./env";

/**
 * Changing the colors of the live design: its pages are drawn in the new colors, then saved as a new template that is
 * put in use. Drawing takes minutes, so it runs as a queue job and goes on when the page is closed. The status lives in
 * the image bucket; the page reads it.
 */

export interface RecolorJob {
  type: "recolor";
  accountId: string;
  runId: string;
  /** Fixed at the start: a job that is run again after it saved must not add a second template. */
  templateId: string;
  colors: ThemeColors;
}

/** The colors cannot be changed right now; the message says why. */
export class RecolorRefusedError extends Error {}

/** Pages drawn between two progress updates (as many as are drawn at the same time). */
const PAGES_PER_STEP = 3;

const statusKey = (accountId: string): string => `ai-pages/recolor-job/${accountId}.json`;
const logProblem = (error: unknown): void => console.error(`recolor: ${error instanceof Error ? error.message : String(error)}`);

async function readStatus(bucket: R2Bucket, accountId: string): Promise<RecolorJobStatus | null> {
  const stored = await bucket.get(statusKey(accountId));
  if (!stored) return null;
  try {
    return recolorJobOf(JSON.parse(await stored.text()));
  } catch {
    return null;
  }
}

async function writeStatus(bucket: R2Bucket, accountId: string, status: Omit<RecolorJobStatus, "updatedAt">): Promise<RecolorJobStatus> {
  const record: RecolorJobStatus = { ...status, updatedAt: new Date().toISOString() };
  await bucket.put(statusKey(accountId), JSON.stringify(record), { httpMetadata: { contentType: "application/json" } });
  return record;
}

/** The account's running or last color change, as the page should see it. */
export async function recolorStatus(bucket: R2Bucket, accountId: string): Promise<RecolorJobStatus | null> {
  const status = await readStatus(bucket, accountId);
  return status ? recolorJobView(status, new Date()) : null;
}

/** Forget a finished change once the page showed it. A running one stays. */
export async function clearRecolorStatus(bucket: R2Bucket, accountId: string): Promise<void> {
  const status = await recolorStatus(bucket, accountId);
  if (status && !isRecolorActive(status)) await bucket.delete(statusKey(accountId));
}

function plannedDesign(design: AccountDesign, colors: ThemeColors, ids: { templateId: string; backupId: string }): AccountDesign {
  try {
    const next = recoloredDesign(design, colors, ids, new Date().toISOString());
    if (next) return next;
  } catch (error) {
    if (error instanceof TemplateLimitError) throw new RecolorRefusedError(error.message);
    throw error;
  }
  throw new RecolorRefusedError("保存されているデザインを読み取れませんでした");
}

/** Without the AI design mode nothing has to be drawn: save the colors at once. */
async function saveWithoutPages(repo: Repository, bucket: R2Bucket | undefined, account: Account & { design: AccountDesign }, colors: ThemeColors): Promise<void> {
  const ids = { templateId: crypto.randomUUID(), backupId: crypto.randomUUID() };
  const next = plannedDesign(account.design, colors, ids);
  await repo.updateAccountDesign(account.id, next);
  if (!bucket) return;
  // Pictures drawn earlier show the old colors: they belong to the kept look only.
  if (next.templates.some((template) => template.id === ids.backupId)) await copyAiSamples(bucket, account.id, LIVE_SCOPE, ids.backupId).catch(logProblem);
  await deleteAiSamples(bucket, account.id, LIVE_SCOPE).catch(logProblem);
}

/**
 * Change the colors of the live design. Returns the status of the job that draws the pages, or null when the colors are
 * saved already. `background` keeps a job alive after the response where there is no queue (local dev).
 */
export async function startRecolor(env: Bindings, account: Account, colors: ThemeColors, background: (task: Promise<void>) => void): Promise<RecolorJobStatus | null> {
  const { design } = account;
  if (!design?.spec) throw new RecolorRefusedError("先にデザインを作成してください");
  const bucket = env.IMAGE_ASSETS;
  const running = bucket ? await recolorStatus(bucket, account.id) : null;
  if (running && isRecolorActive(running)) throw new RecolorRefusedError("いま色を変更しています。終わってからお試しください");
  if (!bucket || !design.aiMode.enabled) {
    await saveWithoutPages(createRepo(env), bucket, { ...account, design }, colors);
    return null;
  }
  const job: RecolorJob = { type: "recolor", accountId: account.id, runId: crypto.randomUUID(), templateId: crypto.randomUUID(), colors };
  // Refused before anything is drawn (and paid for).
  plannedDesign(design, colors, { templateId: job.templateId, backupId: "backup" });
  const status = await writeStatus(bucket, account.id, { runId: job.runId, state: "queued", colors, done: 0, total: design.structure.length });
  if (env.GENERATION_QUEUE) {
    try {
      await env.GENERATION_QUEUE.send(job);
    } catch (error) {
      // No job will come: do not leave the account waiting for one.
      await bucket.delete(statusKey(account.id)).catch(logProblem);
      throw error;
    }
  } else background(runRecolorJob(env, job));
  return status;
}

/** Add what drawing cost to the design as it is now (drawing takes minutes, others may have saved meanwhile). */
async function addDesignCost(repo: Repository, accountId: string, costUsd: number): Promise<void> {
  const design = costUsd > 0 ? (await repo.getAccount(accountId))?.design : null;
  if (design) await repo.updateAccountDesign(accountId, { ...design, analysisCostUsd: design.analysisCostUsd + costUsd });
}

const sameLook = (a: AccountDesign, b: AccountDesign): boolean => JSON.stringify([a.spec, a.structure]) === JSON.stringify([b.spec, b.structure]);

/** Save the drawn pages as the new template and put it in use. */
async function saveWithPages(repo: Repository, bucket: R2Bucket, drawn: AccountDesign, job: RecolorJob): Promise<void> {
  const { accountId, templateId } = job;
  const latest = (await repo.getAccount(accountId))?.design;
  if (!latest || !sameLook(latest, drawn)) throw new Error("変更中にデザインが切り替わったため、新しい色を適用しませんでした");
  const backupId = crypto.randomUUID();
  const next = plannedDesign(latest, job.colors, { templateId, backupId });
  // The new template gets its pictures before it is saved, so a failure up to here changes nothing.
  if (next.templates.some((template) => template.id === backupId)) await copyAiSamples(bucket, accountId, LIVE_SCOPE, backupId);
  await copyAiSamples(bucket, accountId, RECOLOR_SCOPE, templateId);
  await repo.updateAccountDesign(accountId, next);
}

/** Draw every page in the new colors; throws when one is missing afterwards. */
async function drawPages(env: Bindings, repo: Repository, bucket: R2Bucket, account: Account & { design: AccountDesign }, job: RecolorJob, onProgress: (done: number) => Promise<void>): Promise<void> {
  const pages = account.design.structure.map((_, index) => index + 1);
  // Only what this run drew or confirmed counts: pictures in other colors may be left from an earlier try.
  const drawn = new Map<number, string>();
  for (let start = 0; start < pages.length; start += PAGES_PER_STEP) {
    const step = pages.slice(start, start + PAGES_PER_STEP);
    const result = await generateAiSamples({ repo, bucket, openAiApiKey: env.OPENAI_API_KEY, account, scope: RECOLOR_SCOPE, colors: job.colors, pages: step });
    if (!result) throw new Error("保存されているデザインを読み取れませんでした");
    await addDesignCost(repo, account.id, result.costUsd).catch(logProblem);
    for (const { page, key } of result.pages) drawn.set(page, key);
    for (const warning of result.warnings) logProblem(warning);
    await onProgress(start + step.length);
  }
  await keepOnlyPictures(bucket, account.id, RECOLOR_SCOPE, new Set(drawn.values()));
  const missing = pages.filter((page) => !drawn.has(page));
  if (missing.length > 0) throw new Error(`${missing.join("・")}ページ目を描けなかったため、色は変わっていません。もう一度試すと、足りないページだけを描きます`);
}

/** Run one color change. Never throws: the outcome is stored as its status. A job of an older start does nothing. */
export async function runRecolorJob(env: Bindings, job: RecolorJob): Promise<void> {
  const bucket = env.IMAGE_ASSETS;
  if (!bucket) return;
  const current = await readStatus(bucket, job.accountId);
  if (!current || current.runId !== job.runId || !isRecolorActive(current)) return;
  const base = { runId: job.runId, colors: current.colors, total: current.total };
  const { accountId, templateId } = job;
  try {
    const repo = createRepo(env);
    const account = await repo.getAccount(accountId);
    if (!account?.design) throw new Error("アカウントが見つかりません");
    // Already there when this job was cut off after saving: only the rest is left.
    if (!account.design.templates.some((template) => template.id === templateId)) {
      await writeStatus(bucket, accountId, { ...base, state: "drawing", done: 0 });
      await drawPages(env, repo, bucket, { ...account, design: account.design }, job, async (done) => {
        await writeStatus(bucket, accountId, { ...base, state: "drawing", done });
      });
      await saveWithPages(repo, bucket, account.design, job);
    }
    // Saved. Problems from here on leave the new colors in use.
    await copyAiSamples(bucket, accountId, templateId, LIVE_SCOPE).catch(logProblem);
    await deleteAiSamples(bucket, accountId, RECOLOR_SCOPE).catch(logProblem);
    const warning = await startCanvaPush(env, bucket, accountId, templateId, base.total).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : "Canvaに送れませんでした")
    );
    await writeStatus(bucket, accountId, { ...base, state: "done", done: base.total, warning });
  } catch (error) {
    logProblem(error);
    await writeStatus(bucket, accountId, { ...base, state: "failed", done: 0, error: error instanceof Error ? error.message : "色を変更できませんでした" }).catch(logProblem);
  }
}
