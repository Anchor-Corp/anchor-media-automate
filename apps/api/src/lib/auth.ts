import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { timingSafeEqual } from "hono/utils/buffer";
import { z } from "zod";
import type { Bindings } from "./env";

/**
 * One shared password (secret `APP_PASSWORD`) opens the whole API. Logging in sets a signed cookie that holds only
 * its expiry; the signing key comes from the password, so changing the password logs everyone out.
 */
const SESSION_COOKIE = "ama_session";
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const MIN_PASSWORD_LENGTH = 12;

type Env = { Bindings: Bindings };

const NOT_CONFIGURED = { error: "ログイン用のパスワード(APP_PASSWORD、12文字以上)が設定されていません" } as const;
const LOGIN_REQUIRED = { error: "ログインが必要です" } as const;

/** The configured password, or null when it is missing or too short: the API then stays closed. */
function passwordOf(env: Bindings): string | null {
  const password = env.APP_PASSWORD ?? "";
  return password.length >= MIN_PASSWORD_LENGTH ? password : null;
}

const signingKey = (password: string): string => `ama-session-v1:${password}`;

async function hasSession(c: Context<Env>, password: string): Promise<boolean> {
  const expiresAt = await getSignedCookie(c, signingKey(password), SESSION_COOKIE);
  return typeof expiresAt === "string" && Number(expiresAt) > Date.now();
}

/** Lets a request through only with a valid session. */
export const requireSession: MiddlewareHandler<Env> = async (c, next) => {
  const password = passwordOf(c.env);
  if (!password) return c.json(NOT_CONFIGURED, 503);
  if (!(await hasSession(c, password))) return c.json(LOGIN_REQUIRED, 401);
  await next();
};

export const sessionRoutes = new Hono<Env>();

sessionRoutes.get("/session", requireSession, (c) => c.json({ ok: true }));

sessionRoutes.post("/session", async (c) => {
  const password = passwordOf(c.env);
  if (!password) return c.json(NOT_CONFIGURED, 503);
  const attempt = await c.env.LOGIN_LIMITER?.limit({ key: c.req.header("CF-Connecting-IP") ?? "unknown" });
  if (attempt && !attempt.success) return c.json({ error: "試行回数が多すぎます。1分ほど待ってからお試しください" }, 429);
  const body = z.object({ password: z.string().min(1).max(200) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success || !(await timingSafeEqual(body.data.password, password))) {
    return c.json({ error: "パスワードが違います" }, 401);
  }
  await setSignedCookie(c, SESSION_COOKIE, String(Date.now() + SESSION_SECONDS * 1000), signingKey(password), {
    path: "/api",
    httpOnly: true,
    // Plain http is only ever local development.
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    maxAge: SESSION_SECONDS
  });
  return c.json({ ok: true });
});

sessionRoutes.delete("/session", (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: "/api" });
  return c.json({ ok: true });
});
