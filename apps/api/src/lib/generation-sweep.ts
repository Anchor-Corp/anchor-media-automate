import { stalledGenerations } from "@ama/shared";
import { createRepo, type Bindings } from "./env";

const STALLED_MESSAGE = "生成が途中で止まりました。もう一度生成してください";

/**
 * Mark posts whose generation worker was cut off (and whose queue retries ran out) as failed, so they stop
 * showing as 生成中 forever and can be generated again. Returns the ids it marked.
 */
export async function failStalledGenerations(env: Bindings, now: Date): Promise<string[]> {
  const repo = createRepo(env);
  const stalled = stalledGenerations(await repo.listPosts(), now);
  for (const post of stalled) {
    await repo.updatePost(post.id, { generationStatus: "failed", generationError: STALLED_MESSAGE });
  }
  return stalled.map((post) => post.id);
}
