import { describe, expect, it } from "vitest";
import { canvaPauseOf, canvaWaitText } from "@ama/shared";

describe("canvaPauseOf", () => {
  it("reads the pause the API sends when Canva's AI allowance ran out", () => {
    const body = { error: "Canva page 4: …", canvaPaused: { message: "Canva page 4: …", done: 3, total: 6, retryAfterSec: 120 } };
    expect(canvaPauseOf(body)).toEqual({ message: "Canva page 4: …", done: 3, total: 6, retryAfterSec: 120 });
  });

  it("is null for any other answer", () => {
    expect(canvaPauseOf({ error: "Canva page 4: bad_input" })).toBeNull();
    expect(canvaPauseOf(null)).toBeNull();
    expect(canvaPauseOf("text")).toBeNull();
    expect(canvaPauseOf({ canvaPaused: { done: "3" } })).toBeNull();
  });
});

describe("canvaWaitText", () => {
  it("says how far the push got and when it sends the rest", () => {
    expect(canvaWaitText({ done: 3, total: 6 }, 102)).toBe("CanvaのAI利用枠の上限に達したため待機中です(6ページ中3ページ送信済み)。1:42後に続きを送ります");
  });

  it("says it is sending once the wait is over", () => {
    expect(canvaWaitText({ done: 5, total: 6 }, 0)).toBe("CanvaのAI利用枠の上限に達したため待機中です(6ページ中5ページ送信済み)。まもなく続きを送ります");
  });

  it("pads the seconds", () => {
    expect(canvaWaitText({ done: 0, total: 2 }, 65)).toContain("1:05後");
  });
});
