import { describe, expect, it } from "vitest";
import { RECOLOR_STALL_MIN, isRecolorActive, recolorJobOf, recolorJobView, type RecolorJobStatus } from "@ama/shared";

const now = new Date("2026-12-25T12:00:00.000Z");
const minutesAgo = (min: number): string => new Date(now.getTime() - min * 60_000).toISOString();
const job = (fields: Partial<RecolorJobStatus>): RecolorJobStatus => ({ runId: "r1", state: "drawing", colors: { bg: "#ffffff" }, done: 3, total: 6, updatedAt: minutesAgo(1), ...fields });

describe("recolor job", () => {
  it("reads a stored job and refuses anything else", () => {
    expect(recolorJobOf(job({}))).toEqual(job({}));
    expect(recolorJobOf(null)).toBeNull();
    expect(recolorJobOf({ ...job({}), state: "flying" })).toBeNull();
  });

  it("is active only while queued or drawing", () => {
    expect((["queued", "drawing", "done", "failed"] as const).filter((state) => isRecolorActive({ state }))).toEqual(["queued", "drawing"]);
  });

  it("reports a job that stopped answering as failed and keeps its colors", () => {
    expect(recolorJobView(job({}), now).state).toBe("drawing");
    expect(recolorJobView(job({ updatedAt: minutesAgo(RECOLOR_STALL_MIN + 1) }), now)).toMatchObject({ state: "failed", colors: { bg: "#ffffff" } });
    expect(recolorJobView(job({ state: "done", updatedAt: minutesAgo(99) }), now).state).toBe("done");
  });
});
