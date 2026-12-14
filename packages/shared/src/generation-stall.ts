import type { Post } from "./index";

/**
 * Minutes a post may sit in a generating state without any change before it counts as stopped. A queue consumer
 * runs at most 15 minutes and every step writes the post, so a quieter post's worker was cut off.
 */
export const GENERATION_STALL_MIN = 30;

const RUNNING: ReadonlySet<string> = new Set(["pending", "generating_copy", "rendering"]);

/** Posts whose generation stopped part way (the worker was cut off and nothing will finish it). */
export function stalledGenerations(posts: readonly Post[], now: Date): Post[] {
  const cutoff = now.getTime() - GENERATION_STALL_MIN * 60_000;
  return posts.filter((post) => {
    if (!post.generationStatus || !RUNNING.has(post.generationStatus)) return false;
    const updated = Date.parse(post.updatedAt);
    return Number.isFinite(updated) && updated < cutoff;
  });
}
