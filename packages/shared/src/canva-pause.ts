import { z } from "zod";

/** How far a Canva push got before Canva's AI allowance ran out, and how long to wait before sending the rest. */
export interface CanvaPause {
  message: string;
  done: number;
  total: number;
  retryAfterSec: number;
}

const canvaPauseSchema = z.object({
  message: z.string(),
  done: z.number().int().min(0),
  total: z.number().int().min(1),
  retryAfterSec: z.number().int().min(1)
});

/** The pause in an API answer (an error body or a draw result), or null when it has none. */
export function canvaPauseOf(body: unknown): CanvaPause | null {
  if (typeof body !== "object" || body === null || !("canvaPaused" in body)) return null;
  const parsed = canvaPauseSchema.safeParse((body as { canvaPaused: unknown }).canvaPaused);
  return parsed.success ? parsed.data : null;
}

/** What the owner sees while the push waits: pages sent so far and the time left (m:ss). */
export function canvaWaitText(pause: Pick<CanvaPause, "done" | "total">, secondsLeft: number): string {
  const head = `CanvaのAI利用枠の上限に達したため待機中です(${pause.total}ページ中${pause.done}ページ送信済み)。`;
  if (secondsLeft <= 0) return `${head}まもなく続きを送ります`;
  const seconds = Math.ceil(secondsLeft);
  return `${head}${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}後に続きを送ります`;
}
