import { z } from "zod";

/**
 * A template's pages being sent to Canva by the server (a queue job), so the push goes on after the page is closed.
 * queued: waiting for its job. sending: pages are being converted. waiting: Canva's AI allowance ran out, the rest
 * is sent at `nextAt`. done / failed: finished; the page shows the result once and then clears it.
 */
export const canvaPushStateSchema = z.enum(["queued", "sending", "waiting", "done", "failed"]);
export type CanvaPushState = z.infer<typeof canvaPushStateSchema>;

const canvaPushSchema = z.object({
  templateId: z.string().min(1),
  /** Each start gets a new id; a job of an older start (a delayed retry) sees the change and stops. */
  runId: z.string().min(1),
  state: canvaPushStateSchema,
  done: z.number().int().min(0),
  total: z.number().int().min(1),
  /** When the rest is sent again (state waiting). */
  nextAt: z.string().optional(),
  error: z.string().optional(),
  updatedAt: z.string()
});
export type CanvaPush = z.infer<typeof canvaPushSchema>;

/** Minutes a push may go without any change before it counts as stopped (a queue job runs at most 15 minutes). */
export const CANVA_PUSH_STALL_MIN = 20;

const STALLED_ERROR = "Canvaへの送信が途中で止まりました。もう一度送ってください";

export function canvaPushOf(raw: unknown): CanvaPush | null {
  const parsed = canvaPushSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** True while the server is still working on the push. */
export function isCanvaPushActive(push: Pick<CanvaPush, "state">): boolean {
  return push.state === "queued" || push.state === "sending" || push.state === "waiting";
}

/** The push as the page should see it: one whose job stopped answering is reported as failed. */
export function canvaPushView(push: CanvaPush, now: Date): CanvaPush {
  if (!isCanvaPushActive(push)) return push;
  const stallMs = CANVA_PUSH_STALL_MIN * 60_000;
  // A waiting push only moves at nextAt, so it is late from then on, not from its last change.
  const since = push.state === "waiting" && push.nextAt ? Date.parse(push.nextAt) : Date.parse(push.updatedAt);
  if (!Number.isFinite(since) || now.getTime() - since <= stallMs) return push;
  return { ...push, state: "failed", error: STALLED_ERROR };
}
