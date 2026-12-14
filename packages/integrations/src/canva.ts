import { NotConfiguredError } from "./errors";

/**
 * Canva Connect client. Ported from marketing-automation-tools/tiktok_dashboard/canva_connect.py.
 *
 * Canva rotates the refresh_token on every exchange (the old one is revoked), so the
 * latest token is persisted through a CanvaTokenStore. `seedRefreshToken` only bootstraps
 * an empty store; after that the store is the source of truth.
 */

export const CANVA_BASE_URL = "https://api.canva.com/rest/v1";
export const DESIGN_PAGES_CACHE_TTL_MS = 60 * 60 * 1000;

const POLL_INTERVAL_MS = 1500;
const POLL_MAX_ATTEMPTS = 40;
/** Consecutive 5xx answers to a job status request that are tolerated. */
const POLL_MAX_TRANSIENT_FAILURES = 4;
const TOKEN_EXPIRY_MARGIN_MS = 60_000;
const DESIGN_ID_RE = /\/design\/([A-Za-z0-9_-]+)/;
const CANVA_SHORTLINK_HOSTS = new Set(["canva.link", "www.canva.link"]);

export interface CanvaTokenStore {
  load(): Promise<string | null>;
  save(refreshToken: string): Promise<void>;
}

export interface CanvaDesignCache {
  get(designId: string, maxAgeMs: number): Promise<string[] | null>;
  set(designId: string, urls: string[]): Promise<void>;
}

export type ExportOptions = { fresh?: boolean };

export type CanvaThumbnail ={ url: string; width: number; height: number };

export interface CanvaClient {
  mode: "mock" | "canva";
  /**
   * PNG URL for every page of the design, in page order. A recent export is reused; `fresh` exports again, to see
   * the design as it is now (after hand edits in Canva).
   */
  exportPages(designId: string, options?: ExportOptions): Promise<string[]>;
  getThumbnail(designId: string): Promise<CanvaThumbnail | null>;
  /** Import any file Canva supports (PPTX, PDF...) as a new editable design. Titles are cut to 50 characters. */
  importFile(input: { title: string; bytes: Uint8Array; mimeType: string }): Promise<CanvaDraftDesign>;
  /**
   * One design with a page per picture (in the given order) in which the text, objects and background of each
   * picture are separate, editable elements (Canva's Magic Layers). Uses the account's Canva AI credits, one per picture.
   */
  editableDesignFromImages(input: EditableDesignInput): Promise<CanvaDraftDesign>;
}

/** A flat page picture (PNG or JPEG bytes) to make editable. `designId`: it was converted before, so that design is reused. */
export type CanvaPicture = { name: string; bytes: Uint8Array; designId?: string };

export type EditableDesignInput = {
  title: string;
  images: readonly CanvaPicture[];
  /** Called as soon as a picture is converted (with its index), so a later failure does not lose it. */
  onConverted?: (index: number, design: CanvaDraftDesign) => Promise<void>;
};

export type CanvaDraftDesign = { designId: string; editUrl: string };

/** Pull the design id out of a Canva design URL; `canva.link` shortlinks are followed. */
export async function resolveCanvaDesignId(
  designUrlOrId: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const direct = DESIGN_ID_RE.exec(designUrlOrId);
  if (direct) return direct[1] ?? null;
  if (!designUrlOrId.includes("/")) return designUrlOrId.trim() || null;

  let host: string;
  try {
    host = new URL(designUrlOrId).host.toLowerCase();
  } catch {
    return null;
  }
  if (!CANVA_SHORTLINK_HOSTS.has(host)) return null;
  const response = await fetchImpl(designUrlOrId, { redirect: "follow" });
  return DESIGN_ID_RE.exec(response.url)?.[1] ?? null;
}

/** Canva cuts longer asset names and design titles. */
const CANVA_ASSET_NAME_MAX_CHARS = 50;
const CANVA_MERGED_TITLE_MAX_CHARS = 255;
/** Pause between two layer separations: Canva stops a quick run of them with quota_exceeded. */
const PAGE_GAP_MS = 15_000;
const RATE_LIMIT_RETRIES = 3;
const RATE_LIMIT_WAIT_MS = 10_000;
/** Wait before starting a separation again after quota_exceeded / throttling. */

export class MockCanvaClient implements CanvaClient {
  mode: "mock" = "mock";
  async exportPages(designId: string) {
    return Array.from(
      { length: 8 },
      (_, index) => `https://images.example.com/${designId}/page_${index + 1}.png`
    );
  }
  async getThumbnail(designId: string) {
    return { url: `https://images.example.com/${designId}/thumb.png`, width: 1080, height: 1350 };
  }
  async importFile(input: { title: string; bytes: Uint8Array; mimeType: string }) {
    const designId = `design_${input.title.replace(/\W+/g, "_")}`;
    return { designId, editUrl: `https://www.canva.com/design/${designId}/edit` };
  }
  async editableDesignFromImages(input: EditableDesignInput) {
    const designId = `design_${input.title.replace(/\W+/g, "_")}`;
    return { designId, editUrl: `https://www.canva.com/design/${designId}/edit` };
  }
}

/**
 * Access token and in-flight refresh. Canva refresh tokens are single use, so every client built
 * in the same process must share one of these; separate clients would each exchange the same
 * stored token and Canva would revoke the whole lineage.
 */
export type CanvaSharedState = {
  accessToken?: { value: string; expiresAt: number };
  refreshing?: Promise<string>;
};

export type CanvaCredentials = {
  clientId?: string;
  clientSecret?: string;
  /** Only used while the token store is empty. */
  seedRefreshToken?: string;
  tokenStore?: CanvaTokenStore;
  designCache?: CanvaDesignCache;
  /** Defaults to private state; pass the same object to every client in a process. */
  shared?: CanvaSharedState;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

type CanvaJob = {
  job: {
    id: string;
    status: "in_progress" | "success" | "failed";
    result?: { design?: { id: string } };
    urls?: string[];
    error?: { message?: string };
  };
};

type CanvaImportJob = {
  job: {
    id: string;
    status: "in_progress" | "success" | "failed";
    result?: { designs?: Array<{ id: string; urls?: { edit_url?: string } }> };
    error?: { message?: string };
  };
};

type CanvaAssetJob = {
  job: { id: string; status: "in_progress" | "success" | "failed"; asset?: { id: string }; error?: { code?: string; message?: string } };
};

type CanvaDesignJob = {
  job: {
    id: string;
    status: "in_progress" | "success" | "failed";
    result?: { design?: { id: string; urls?: { edit_url?: string } } };
    error?: { code?: string; message?: string };
  };
};

function designOf(done: CanvaDesignJob, what: string): CanvaDraftDesign {
  const design = done.job.result?.design;
  if (!design?.id) throw new Error(`Canva ${what} finished without a design id`);
  return { designId: design.id, editUrl: design.urls?.edit_url ?? `https://www.canva.com/design/${design.id}/edit` };
}

/** Canva rejects longer design titles. */
const CANVA_TITLE_MAX_CHARS = 50;

function toBase64(text: string): string {
  return btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));
}

/** A Canva job that ended as failed; `code` is Canva's reason when it gave one. */
class CanvaJobError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

/** Failures that go away by waiting: Canva is throttling, or the burst used up the AI allowance for now. */
/** Job codes that mean Canva's AI allowance (or its short-term limit) is used up: waiting, not retrying now, helps. */
const QUOTA_JOB_CODES = new Set(["design_creation_throttled", "quota_exceeded"]);
const QUOTA_HINT = "(Canva AIの利用枠が上限に達しています。時間をおいて続きから送ります)";

/** Canva refused a page because its AI allowance is used up; the pages before it were converted and reported. */
export class CanvaQuotaError extends Error {
  readonly isCanvaQuota = true;
  constructor(message: string, readonly page: number) {
    super(message);
  }
}

export function isCanvaQuotaError(error: unknown): error is CanvaQuotaError {
  return error instanceof Error && (error as Partial<CanvaQuotaError>).isCanvaQuota === true;
}

/** A non-2xx answer from the Canva API. */
class CanvaHttpError extends Error {
  constructor(
    method: string,
    path: string,
    readonly status: number,
    body: string
  ) {
    super(`Canva ${method} ${path} failed (${status}): ${body}`);
  }
}

type TokenResponse = { access_token: string; expires_in?: number; refresh_token?: string };

export class CanvaApiClient implements CanvaClient {
  mode: "canva" = "canva";
  private readonly state: CanvaSharedState;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly credentials: CanvaCredentials) {
    this.state = credentials.shared ?? {};
    this.fetchImpl = credentials.fetchImpl ?? ((input, init) => fetch(input, init));
    this.sleep = credentials.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async exportPages(designId: string, options: ExportOptions = {}): Promise<string[]> {
    const { designCache } = this.credentials;
    const cached = options.fresh ? null : await designCache?.get(designId, DESIGN_PAGES_CACHE_TTL_MS);
    if (cached && cached.length > 0) return cached;

    const created = await this.request<CanvaJob>("POST", "/exports", {
      design_id: designId,
      format: { type: "png" }
    });
    const done = await this.poll(`/exports/${created.job.id}`, created);
    const urls = done.job.urls ?? [];
    if (urls.length === 0) {
      throw new Error("Canva export finished without download urls");
    }
    try {
      await designCache?.set(designId, urls);
    } catch (error) {
      // The export itself succeeded; a cache write failure only costs a re-export later.
      console.warn(`Canva design cache write failed for ${designId}`, error);
    }
    return urls;
  }

  async getThumbnail(designId: string): Promise<CanvaThumbnail | null> {
    const response = await this.request<{
      design?: { thumbnail?: { url?: string; width?: number; height?: number } };
    }>("GET", `/designs/${designId}`);
    const thumbnail = response.design?.thumbnail;
    if (!thumbnail?.url) return null;
    return { url: thumbnail.url, width: thumbnail.width ?? 0, height: thumbnail.height ?? 0 };
  }

  async importFile(input: { title: string; bytes: Uint8Array; mimeType: string }): Promise<CanvaDraftDesign> {
    const title = Array.from(input.title).slice(0, CANVA_TITLE_MAX_CHARS).join("");
    const created = await this.request<CanvaImportJob>("POST", "/imports", input.bytes, {
      "Content-Type": "application/octet-stream",
      "Import-Metadata": JSON.stringify({ title_base64: toBase64(title), mime_type: input.mimeType })
    });
    const done = await this.poll(`/imports/${created.job.id}`, created);
    const design = done.job.result?.designs?.[0];
    if (!design?.id) {
      throw new Error("Canva import finished without a design id");
    }
    return {
      designId: design.id,
      editUrl: design.urls?.edit_url ?? `https://www.canva.com/design/${design.id}/edit`
    };
  }

  async editableDesignFromImages(input: EditableDesignInput): Promise<CanvaDraftDesign> {
    if (input.images.length === 0) throw new Error("Canva: no pictures to make editable");
    const designs: CanvaDraftDesign[] = [];
    let converted = 0;
    for (const [index, picture] of input.images.entries()) {
      if (picture.designId) {
        designs.push({ designId: picture.designId, editUrl: `https://www.canva.com/design/${picture.designId}/edit` });
        continue;
      }
      // One at a time, with a pause: a quick run trips Canva's quota_exceeded.
      if (converted++ > 0) await this.sleep(PAGE_GAP_MS);
      try {
        const design = await this.separateLayers(picture);
        designs.push(design);
        await input.onConverted?.(index, design);
      } catch (error) {
        const message = `Canva page ${index + 1}: ${error instanceof Error ? error.message : String(error)}`;
        throw error instanceof CanvaJobError && QUOTA_JOB_CODES.has(error.code) ? new CanvaQuotaError(`${message} ${QUOTA_HINT}`, index + 1) : new Error(message);
      }
    }
    if (designs.length === 1) return designs[0]!;
    return this.step("merge", () => this.mergeDesigns(input.title, designs.map((design) => design.designId)));
  }

  /** Upload one picture and turn it into a design whose text and objects are separate layers. */
  private async separateLayers(picture: CanvaPicture): Promise<CanvaDraftDesign> {
    const name = Array.from(picture.name).slice(0, CANVA_ASSET_NAME_MAX_CHARS).join("") || "page";
    const upload = await this.request<CanvaAssetJob>("POST", "/asset-uploads", picture.bytes, {
      "Content-Type": "application/octet-stream",
      "Asset-Upload-Metadata": JSON.stringify({ name_base64: toBase64(name) })
    });
    const uploaded = await this.step("upload", () => this.poll(`/asset-uploads/${upload.job.id}`, upload));
    const assetId = uploaded.job.asset?.id;
    if (!assetId) throw new Error("Canva upload finished without an asset id");
    return designOf(await this.step("layer separation", () => this.separateAsset(assetId)), "layer separation");
  }

  /** Start the layer separation of an asset and wait for it (an over-quota job fails at once: the caller tries again later). */
  private async separateAsset(assetId: string): Promise<CanvaDesignJob> {
    const started = await this.retryingRateLimit(() => this.request<CanvaDesignJob>("POST", "/image-to-design-imports", { image: { asset_id: assetId } }));
    return this.poll(`/image-to-design-imports/${started.job.id}`, started);
  }


  /**
   * One new design with all pages of the given designs, in order. Canva takes one operation per merge request,
   * so the first design starts the new one and each next one is appended to it.
   */
  private async mergeDesigns(title: string, designIds: readonly string[]): Promise<CanvaDraftDesign> {
    const insert = (designId: string) => [{ type: "insert_pages", source: { type: "design", design_id: designId } }];
    const [first, ...rest] = designIds;
    let merged = await this.runMerge({ type: "create_new_design", title: Array.from(title).slice(0, CANVA_MERGED_TITLE_MAX_CHARS).join("") || "design", operations: insert(first!) });
    for (const designId of rest) {
      const appended = await this.runMerge({ type: "modify_existing_design", design_id: merged.designId, operations: insert(designId) });
      merged = { designId: merged.designId, editUrl: appended.editUrl || merged.editUrl };
    }
    return merged;
  }

  private async runMerge(body: Record<string, unknown>): Promise<CanvaDraftDesign> {
    const started = await this.request<CanvaDesignJob>("POST", "/merges", body);
    return designOf(await this.poll(`/merges/${started.job.id}`, started), "merge");
  }

  /** Say which step of the pipeline a failed job belonged to. */
  private async step<T>(name: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const message = `${name}: ${error instanceof Error ? error.message : String(error)}`;
      // Keep a failed job's code, so the caller can still tell a used-up AI allowance from other failures.
      throw error instanceof CanvaJobError ? new CanvaJobError(error.code, message) : new Error(message);
    }
  }

  /** Canva answers a burst with 429: wait and ask again. Other errors (402: out of AI credits) are not retried. */
  private async retryingRateLimit<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof CanvaHttpError) || error.status !== 429 || attempt >= RATE_LIMIT_RETRIES) throw error;
        await this.sleep(RATE_LIMIT_WAIT_MS);
      }
    }
  }

  private async poll<T extends { job: { status: "in_progress" | "success" | "failed"; error?: { code?: string; message?: string } } }>(path: string, initial: T): Promise<T> {
    let current = initial;
    let failures = 0;
    for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
      if (current.job.status === "success") return current;
      if (current.job.status === "failed") {
        const { code, message } = current.job.error ?? {};
        throw new CanvaJobError(code ?? "", `Canva job failed: ${[code, message ?? "unknown error"].filter(Boolean).join(" ")}`);
      }
      await this.sleep(POLL_INTERVAL_MS);
      try {
        current = await this.request<T>("GET", path);
        failures = 0;
      } catch (error) {
        // A status check that hits a Canva server error says nothing about the job: ask again.
        if (!(error instanceof CanvaHttpError) || error.status < 500 || ++failures > POLL_MAX_TRANSIENT_FAILURES) throw error;
      }
    }
    throw new Error("Canva job timed out");
  }

  private getAccessToken(): Promise<string> {
    const { accessToken } = this.state;
    if (accessToken && accessToken.expiresAt - Date.now() > TOKEN_EXPIRY_MARGIN_MS) {
      return Promise.resolve(accessToken.value);
    }
    // One refresh at a time: a second concurrent exchange would use an already-revoked token.
    this.state.refreshing ??= this.refreshAccessToken().finally(() => {
      this.state.refreshing = undefined;
    });
    return this.state.refreshing;
  }

  private async refreshAccessToken(): Promise<string> {
    const { clientId, clientSecret, tokenStore, seedRefreshToken } = this.credentials;
    if (!clientId || !clientSecret || !tokenStore) {
      throw new NotConfiguredError("Canva API");
    }
    let refreshToken = (await tokenStore.load()) ?? seedRefreshToken;
    if (!refreshToken) {
      throw new NotConfiguredError("Canva refresh token (run the OAuth bootstrap script)");
    }

    let response = await this.exchangeRefreshToken(clientId, clientSecret, refreshToken);
    if (response.status === 400) {
      // Another process (e.g. a second worker isolate) may have spent this token and stored its
      // successor. Use that once; if the stored token is unchanged the lineage really is dead.
      const latest = await tokenStore.load();
      if (latest && latest !== refreshToken) {
        refreshToken = latest;
        response = await this.exchangeRefreshToken(clientId, clientSecret, refreshToken);
      }
    }
    if (!response.ok) {
      throw new Error(`Canva token refresh failed (${response.status}): ${await response.text()}`);
    }
    const data = (await response.json()) as TokenResponse;

    // Canva revoked the old refresh token the moment this response was produced; if we cannot
    // persist the new one we are locked out, so fail loudly instead of continuing.
    if (data.refresh_token) {
      try {
        await tokenStore.save(data.refresh_token);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Got a Canva access token but failed to persist the rotated refresh token: ${reason}`);
      }
    }
    this.state.accessToken = {
      value: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000
    };
    return data.access_token;
  }

  private exchangeRefreshToken(clientId: string, clientSecret: string, refreshToken: string): Promise<Response> {
    return this.fetchImpl(`${CANVA_BASE_URL}/oauth/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken })
    });
  }

  /** JSON body by default; pass `headers` with a `Uint8Array` body for binary uploads (imports). */
  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers?: Readonly<Record<string, string>>
  ): Promise<T> {
    const token = await this.getAccessToken();
    const binary = body instanceof Uint8Array;
    const response = await this.fetchImpl(`${CANVA_BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body && !binary ? { "Content-Type": "application/json" } : {}),
        ...headers
      },
      body: body ? (binary ? new Uint8Array(body) : JSON.stringify(body)) : undefined
    });
    if (!response.ok) {
      throw new CanvaHttpError(method, path, response.status, await response.text());
    }
    return (await response.json()) as T;
  }
}

export type CanvaClientOptions = {
  canvaClientId?: string;
  canvaClientSecret?: string;
  canvaRefreshToken?: string;
  canvaTokenStore?: CanvaTokenStore;
  canvaDesignCache?: CanvaDesignCache;
};

/** One per client id for the life of the process, so per-request clients never refresh in parallel. */
const sharedStateByClientId = new Map<string, CanvaSharedState>();

function sharedStateFor(clientId: string): CanvaSharedState {
  const existing = sharedStateByClientId.get(clientId);
  if (existing) return existing;
  const created: CanvaSharedState = {};
  sharedStateByClientId.set(clientId, created);
  return created;
}

/** Live client only when credentials AND a token store exist; otherwise the mock. */
export function createCanvaClient(options: CanvaClientOptions): CanvaClient {
  if (options.canvaClientId && options.canvaClientSecret && options.canvaTokenStore) {
    return new CanvaApiClient({
      shared: sharedStateFor(options.canvaClientId),
      clientId: options.canvaClientId,
      clientSecret: options.canvaClientSecret,
      seedRefreshToken: options.canvaRefreshToken,
      tokenStore: options.canvaTokenStore,
      designCache: options.canvaDesignCache
    });
  }
  return new MockCanvaClient();
}
