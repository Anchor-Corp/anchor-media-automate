import { describe, expect, it, vi } from "vitest";
import worker from "../index";
import type { Bindings } from "../lib/env";

const PASSWORD = "test-only-password-1234";
const env: Bindings = { APP_PASSWORD: PASSWORD };
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;

function call(path: string, init: RequestInit = {}, bindings: Bindings = env): Promise<Response> {
  return Promise.resolve(worker.fetch(new Request(`https://app.test/api${path}`, init), bindings, ctx));
}

const login = (password: unknown, bindings: Bindings = env): Promise<Response> =>
  call("/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) }, bindings);

const cookieOf = (response: Response): string => (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

describe("without a session", () => {
  it.each([
    ["GET", "/accounts"],
    ["GET", "/posts"],
    ["GET", "/jobs"],
    ["GET", "/image-assets/a/file"],
    ["GET", "/accounts/acc_001/design/references/x.png"],
    ["POST", "/accounts"],
    ["POST", "/ideation/run"],
    ["POST", "/agent/run"],
    ["POST", "/instagram/publish/p1"],
    ["POST", "/seed"],
    ["DELETE", "/accounts/acc_001"],
    ["GET", "/no-such-route"]
  ])("refuses %s %s", async (method, path) => {
    expect((await call(path, { method })).status).toBe(401);
  });

  it("answers the health check", async () => {
    expect((await call("/health")).status).toBe(200);
  });

  it("refuses a made-up cookie", async () => {
    const value = `ama_session=${Date.now() + 1_000_000}.${"A".repeat(43)}%3D`;
    expect((await call("/accounts", { headers: { Cookie: value } })).status).toBe(401);
  });
});

describe("logging in", () => {
  it("opens the API with the right password", async () => {
    const response = await login(PASSWORD);
    expect(response.status).toBe(200);
    const header = response.headers.get("set-cookie") ?? "";
    for (const part of ["HttpOnly", "Secure", "SameSite=Lax"]) expect(header).toContain(part);
    expect(header).not.toContain(PASSWORD);
    const headers = { Cookie: cookieOf(response) };
    expect((await call("/accounts", { headers })).status).toBe(200);
    expect((await call("/session", { headers })).status).toBe(200);
  });

  it.each([["wrong"], [""], [null], [12]])("refuses %s", async (password) => {
    const response = await login(password);
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("ends every session when the password changes", async () => {
    const headers = { Cookie: cookieOf(await login(PASSWORD)) };
    expect((await call("/accounts", { headers }, { APP_PASSWORD: "another-password-5678" })).status).toBe(401);
  });

  it("ends a session after 30 days", async () => {
    const headers = { Cookie: cookieOf(await login(PASSWORD)) };
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 31 * 24 * 60 * 60 * 1000);
    try {
      expect((await call("/accounts", { headers })).status).toBe(401);
    } finally {
      clock.mockRestore();
    }
  });

  it("clears the cookie on logout", async () => {
    expect((await call("/session", { method: "DELETE" })).headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("refuses too many attempts, even with the right password", async () => {
    const LOGIN_LIMITER = { limit: async () => ({ success: false }) };
    expect((await login(PASSWORD, { ...env, LOGIN_LIMITER })).status).toBe(429);
  });
});

describe("without a usable APP_PASSWORD", () => {
  it.each([[{}], [{ APP_PASSWORD: "short" }]])("stays closed (%j)", async (bindings: Bindings) => {
    expect((await call("/accounts", {}, bindings)).status).toBe(503);
    expect((await login(bindings.APP_PASSWORD ?? "", bindings)).status).toBe(503);
  });
});
