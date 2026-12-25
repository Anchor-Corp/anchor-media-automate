import { z } from "zod";

/**
 * A color change of the live design, run by the server (a queue job) so it goes on after the page is closed.
 * queued: waiting for its job. drawing: pages are being drawn in the new colors. done: saved as a new template and in
 * use. failed: nothing was changed; the pages drawn so far are kept for the next try with the same colors.
 */
const recolorJobSchema = z.object({
  /** Each start gets a new id; a job of an older start stops. */
  runId: z.string().min(1),
  state: z.enum(["queued", "drawing", "done", "failed"]),
  /** The colors asked for, so a failed change can be tried again as it was. */
  colors: z.record(z.string(), z.unknown()),
  done: z.number().int().min(0),
  total: z.number().int().min(1),
  error: z.string().optional(),
  /** Saved, but something after that went wrong (sending to Canva). */
  warning: z.string().optional(),
  updatedAt: z.string()
});
export type RecolorJobStatus = z.infer<typeof recolorJobSchema>;

/** Minutes a change may go without any progress before it counts as stopped (a queue job runs at most 15 minutes). */
export const RECOLOR_STALL_MIN = 20;

export function recolorJobOf(raw: unknown): RecolorJobStatus | null {
  const parsed = recolorJobSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function isRecolorActive(job: Pick<RecolorJobStatus, "state">): boolean {
  return job.state === "queued" || job.state === "drawing";
}

/** The change as the page should see it: one whose job stopped answering is reported as failed. */
export function recolorJobView(job: RecolorJobStatus, now: Date): RecolorJobStatus {
  if (!isRecolorActive(job)) return job;
  const since = Date.parse(job.updatedAt);
  if (!Number.isFinite(since) || now.getTime() - since <= RECOLOR_STALL_MIN * 60_000) return job;
  return { ...job, state: "failed", error: "色の変更が途中で止まりました。もう一度お試しください" };
}
