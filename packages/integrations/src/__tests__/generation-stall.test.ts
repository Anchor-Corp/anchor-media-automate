import { describe, expect, it } from "vitest";
import { GENERATION_STALL_MIN, stalledGenerations, type Post } from "@ama/shared";

const now = new Date("2026-12-14T12:00:00.000Z");
const minutesAgo = (min: number): string => new Date(now.getTime() - min * 60_000).toISOString();

function post(id: string, generationStatus: Post["generationStatus"], updatedAt: string): Post {
  return { id, accountId: "acc", title: id, caption: "", status: "draft", createdAt: updatedAt, updatedAt, generationStatus };
}

describe("stalledGenerations", () => {
  it("finds posts whose generation has not moved for longer than a worker can run", () => {
    const posts = [
      post("copy", "generating_copy", minutesAgo(GENERATION_STALL_MIN + 1)),
      post("render", "rendering", minutesAgo(90)),
      post("queued", "pending", minutesAgo(GENERATION_STALL_MIN + 5))
    ];
    expect(stalledGenerations(posts, now).map((p) => p.id)).toEqual(["copy", "render", "queued"]);
  });

  it("leaves running, finished and failed posts alone", () => {
    const posts = [
      post("fresh", "rendering", minutesAgo(GENERATION_STALL_MIN - 1)),
      post("ready", "ready", minutesAgo(120)),
      post("failed", "failed", minutesAgo(120)),
      post("none", undefined, minutesAgo(120))
    ];
    expect(stalledGenerations(posts, now)).toEqual([]);
  });

  it("is longer than a queue consumer may run, so a live job is never cut off", () => {
    expect(GENERATION_STALL_MIN).toBeGreaterThan(15);
  });

  it("ignores a post whose time cannot be read", () => {
    expect(stalledGenerations([post("bad", "rendering", "not a date")], now)).toEqual([]);
  });
});
