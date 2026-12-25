import { createRepository, type Repository } from "@ama/db";
import { createCanvaClient, type CanvaClient } from "@ama/integrations";
import type { GenerationJob } from "../routes/creation";

export type Bindings = {
  TURSO_DATABASE_URL?: string;
  TURSO_AUTH_TOKEN?: string;
  OPENAI_API_KEY?: string;
  CANVA_CLIENT_ID?: string;
  CANVA_CLIENT_SECRET?: string;
  /** Seed only. Once canva_tokens is populated the DB row wins (Canva rotates the token). */
  CANVA_REFRESH_TOKEN?: string;
  ALLOWED_ORIGIN?: string;
  /** Shared login password (12+ characters). Without it every route but /health answers 503. */
  APP_PASSWORD?: string;
  /** Limits login attempts per IP address. Unset locally. */
  LOGIN_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  REFERENCE_FILES?: R2Bucket;
  /** Uploaded slide images placed into Canva autofill image fields. */
  IMAGE_ASSETS?: R2Bucket;
  /** Runs post generation outside the request (see runGenerationJob). Unset locally: jobs run in the request's waitUntil. */
  GENERATION_QUEUE?: Queue<GenerationJob>;
};

export function createRepo(env: Bindings): Repository {
  return createRepository({
    tursoUrl: env.TURSO_DATABASE_URL,
    tursoAuthToken: env.TURSO_AUTH_TOKEN
  });
}

/** Live Canva only when credentials are set AND the DB can hold the rotating refresh token. */
export function createCanva(env: Bindings, repo: Repository): CanvaClient {
  return createCanvaClient({
    canvaClientId: env.CANVA_CLIENT_ID,
    canvaClientSecret: env.CANVA_CLIENT_SECRET,
    canvaRefreshToken: env.CANVA_REFRESH_TOKEN,
    canvaTokenStore:
      repo.mode === "turso"
        ? { load: () => repo.getCanvaRefreshToken(), save: (token) => repo.saveCanvaRefreshToken(token) }
        : undefined,
    canvaDesignCache:
      repo.mode === "turso"
        ? {
            get: (designId, maxAgeMs) => repo.getCachedDesignPages(designId, maxAgeMs),
            set: (designId, urls) => repo.saveCachedDesignPages(designId, urls)
          }
        : undefined
  });
}
