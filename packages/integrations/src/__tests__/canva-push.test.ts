import { describe, expect, it } from "vitest";
import { CANVA_PUSH_STALL_MIN, canvaPushOf, canvaPushView, type CanvaPush } from "@ama/shared";

const now = new Date("2026-12-14T12:00:00.000Z");
const minutesAgo = (min: number): string => new Date(now.getTime() - min * 60_000).toISOString();

const push = (fields: Partial<CanvaPush>): CanvaPush => ({
  templateId: "tpl_1",
  runId: "run_1",
  state: "sending",
  done: 2,
  total: 6,
  updatedAt: minutesAgo(1),
  ...fields
});

describe("canvaPushOf", () => {
  it("reads a stored push", () => {
    expect(canvaPushOf(push({ state: "waiting", nextAt: minutesAgo(-2) }))?.state).toBe("waiting");
  });

  it("refuses anything that is not a push", () => {
    expect(canvaPushOf(null)).toBeNull();
    expect(canvaPushOf({ ...push({}), state: "flying" })).toBeNull();
    expect(canvaPushOf({ ...push({}), total: 0 })).toBeNull();
  });
});

describe("canvaPushView", () => {
  it("shows a running push as it is", () => {
    expect(canvaPushView(push({}), now).state).toBe("sending");
    expect(canvaPushView(push({ state: "queued" }), now).state).toBe("queued");
  });

  it("reports a push whose worker stopped answering as failed", () => {
    const stalled = canvaPushView(push({ updatedAt: minutesAgo(CANVA_PUSH_STALL_MIN + 1) }), now);
    expect(stalled.state).toBe("failed");
    expect(stalled.error).toBeTruthy();
  });

  it("keeps a waiting push until its next send is overdue too", () => {
    const waiting = push({ state: "waiting", updatedAt: minutesAgo(CANVA_PUSH_STALL_MIN + 1), nextAt: minutesAgo(-1) });
    expect(canvaPushView(waiting, now).state).toBe("waiting");
    const overdue = push({ state: "waiting", updatedAt: minutesAgo(CANVA_PUSH_STALL_MIN + 5), nextAt: minutesAgo(CANVA_PUSH_STALL_MIN + 1) });
    expect(canvaPushView(overdue, now).state).toBe("failed");
  });

  it("leaves finished and failed pushes alone", () => {
    const old = minutesAgo(120);
    expect(canvaPushView(push({ state: "done", updatedAt: old }), now).state).toBe("done");
    expect(canvaPushView(push({ state: "failed", error: "x", updatedAt: old }), now).error).toBe("x");
  });
});
