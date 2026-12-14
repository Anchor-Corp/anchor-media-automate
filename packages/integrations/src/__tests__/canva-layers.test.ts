import { describe, expect, it, vi } from "vitest";
import { CanvaApiClient, MockCanvaClient, isCanvaQuotaError, type CanvaQuotaError, type CanvaTokenStore } from "../canva";

const memoryStore = (): CanvaTokenStore => {
  let token: string | null = "rt";
  return { load: async () => token, save: async (next) => void (token = next) };
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const noSleep = async () => undefined;

type Call = { method: string; path: string; body: unknown; headers: Record<string, string> };

/** A fake Canva that records every call and answers the upload, conversion and merge jobs. */
function fakeCanva(options: { failConvertOf?: number; quotaOnce?: boolean; jobFails?: { code: string; times: number } } = {}) {
  const calls: Call[] = [];
  let assets = 0;
  let converts = 0;
  let merges = 0;
  let quotaSent = false;
  let jobFailures = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace("https://api.canva.com/rest/v1", "");
    const method = init?.method ?? "GET";
    if (url === "/oauth/token") return json({ access_token: "at" });
    const raw = init?.body;
    const body = raw instanceof Uint8Array ? `bytes:${raw.length}` : raw ? JSON.parse(String(raw)) : undefined;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ method, path: url, body, headers });
    if (url === "/asset-uploads" && method === "POST") return json({ job: { id: `U${++assets}`, status: "in_progress" } });
    const upload = /^\/asset-uploads\/U(\d+)$/.exec(url);
    if (upload) return json({ job: { id: `U${upload[1]}`, status: "success", asset: { id: `A${upload[1]}` } } });
    if (url === "/image-to-design-imports" && method === "POST") {
      if (options.quotaOnce && !quotaSent) {
        quotaSent = true;
        return json({ code: "rate_limit_exceeded", message: "slow down" }, 429);
      }
      const n = ++converts;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (options.failConvertOf === n) return json({ code: "credit_quota_exceeded", message: "out of AI credits" }, 402);
      return json({ job: { id: `C${n}`, status: "in_progress" } });
    }
    const convert = /^\/image-to-design-imports\/C(\d+)$/.exec(url);
    if (convert && options.jobFails && jobFailures < options.jobFails.times) {
      jobFailures++;
      return json({ job: { id: `C${convert[1]}`, status: "failed", error: { code: options.jobFails.code, message: "Something went wrong." } } });
    }
    if (convert) inFlight--;
    if (convert) return json({ job: { id: `C${convert[1]}`, status: "success", result: { design: { id: `D${convert[1]}`, urls: { edit_url: `https://canva.test/edit/D${convert[1]}` } } } } });
    if (url === "/merges" && method === "POST") {
      // Like the real API: one operation per merge request.
      if ((body as { operations: unknown[] }).operations.length !== 1) return json({ code: "bad_request_params", message: "Only a single operation per merge request is supported." }, 400);
      return json({ job: { id: `M${++merges}`, status: "in_progress" } });
    }
    if (/^\/merges\/M\d+$/.test(url)) return json({ job: { id: "M1", status: "success", result: { design: { id: "DMERGED", urls: { edit_url: "https://canva.test/edit/DMERGED" } } } } });
    throw new Error(`unexpected ${method} ${url}`);
  });
  const client = new CanvaApiClient({ clientId: "id", clientSecret: "secret", tokenStore: memoryStore(), sleep: noSleep, fetchImpl: fetchImpl as unknown as typeof fetch });
  return { client, calls, maxInFlight: () => maxInFlight };
}

type MergeBody = { type: string; design_id?: string; title?: string; operations: Array<{ type: string; source: { design_id: string } }> };
const mergeCalls = (calls: Call[]) => calls.filter((c) => c.path === "/merges" && c.method === "POST").map((c) => c.body as MergeBody);
/** The designs whose pages went into the merged design, in order. */
const mergedIds = (calls: Call[]) => mergeCalls(calls).flatMap((body) => body.operations.map((operation) => operation.source.design_id));

const pic = (n: number) => ({ name: `page ${n}`, bytes: new Uint8Array(n) });

describe("editableDesignFromImages", () => {
  it("uploads each picture as a Canva asset with its name and raw bytes", async () => {
    const { client, calls } = fakeCanva();
    await client.editableDesignFromImages({ title: "t", images: [pic(3)] });
    const upload = calls.find((c) => c.path === "/asset-uploads" && c.method === "POST")!;
    expect(upload.headers["Content-Type"]).toBe("application/octet-stream");
    expect(JSON.parse(upload.headers["Asset-Upload-Metadata"]!)).toEqual({ name_base64: btoa("page 3") });
    expect(upload.body).toBe("bytes:3");
  });

  it("separates the layers of each uploaded asset", async () => {
    const { client, calls } = fakeCanva();
    await client.editableDesignFromImages({ title: "t", images: [pic(1), pic(2)] });
    const converts = calls.filter((c) => c.path === "/image-to-design-imports" && c.method === "POST");
    expect(converts.map((c) => c.body)).toEqual([{ image: { asset_id: "A1" } }, { image: { asset_id: "A2" } }]);
  });

  it("merges the converted designs into one, one page each, in the order given", async () => {
    const { client, calls } = fakeCanva();
    const design = await client.editableDesignFromImages({ title: "デッキ", images: [pic(1), pic(2), pic(3)] });
    const insert = (id: string) => [{ type: "insert_pages", source: { type: "design", design_id: id } }];
    expect(mergeCalls(calls)).toEqual([
      { type: "create_new_design", title: "デッキ", operations: insert("D1") },
      { type: "modify_existing_design", design_id: "DMERGED", operations: insert("D2") },
      { type: "modify_existing_design", design_id: "DMERGED", operations: insert("D3") }
    ]);
    expect(design).toEqual({ designId: "DMERGED", editUrl: "https://canva.test/edit/DMERGED" });
  });

  it("skips the merge for a single picture", async () => {
    const { client, calls } = fakeCanva();
    const design = await client.editableDesignFromImages({ title: "t", images: [pic(1)] });
    expect(calls.some((c) => c.path === "/merges")).toBe(false);
    expect(design).toEqual({ designId: "D1", editUrl: "https://canva.test/edit/D1" });
  });

  it("keeps the merge order of the input even when conversions finish in another order", async () => {
    const { client, calls } = fakeCanva();
    await client.editableDesignFromImages({ title: "t", images: [pic(1), pic(2), pic(3), pic(4), pic(5)] });
    expect(mergedIds(calls)).toEqual(["D1", "D2", "D3", "D4", "D5"]);
  });

  it("names the page and the reason when Canva refuses a conversion (no AI credits left)", async () => {
    const { client } = fakeCanva({ failConvertOf: 2 });
    await expect(client.editableDesignFromImages({ title: "t", images: [pic(1), pic(2)] })).rejects.toThrow(/402.*credit_quota_exceeded|credit_quota_exceeded.*402/s);
  });

  it("retries a conversion that hit the rate limit", async () => {
    const { client, calls } = fakeCanva({ quotaOnce: true });
    await client.editableDesignFromImages({ title: "t", images: [pic(1)] });
    expect(calls.filter((c) => c.path === "/image-to-design-imports" && c.method === "POST").length).toBe(2);
  });

  it.each(["quota_exceeded", "design_creation_throttled"])("stops at once on %s and says which page, so the caller can try again later", async (code) => {
    const sleeps: number[] = [];
    const { client, calls } = fakeCanva({ jobFails: { code, times: 99 } });
    (client as unknown as { sleep: (ms: number) => Promise<void> }).sleep = async (ms) => void sleeps.push(ms);
    const error = await client.editableDesignFromImages({ title: "t", images: [{ ...pic(1), designId: "DOLD" }, pic(2), pic(3)] }).catch((e: unknown) => e);
    expect(isCanvaQuotaError(error)).toBe(true);
    expect((error as CanvaQuotaError).page).toBe(2);
    expect((error as Error).message).toMatch(/Canva page 2: [\s\S]*AI/);
    expect(calls.filter((c) => c.path === "/image-to-design-imports" && c.method === "POST").length).toBe(1);
    expect(sleeps.filter((ms) => ms >= 10_000)).toEqual([]);
  });

  it("does not mark other failures as an AI allowance limit", async () => {
    const { client } = fakeCanva({ jobFails: { code: "bad_input", times: 99 } });
    expect(isCanvaQuotaError(await client.editableDesignFromImages({ title: "t", images: [pic(1)] }).catch((e: unknown) => e))).toBe(false);
  });

  it("does not start again after a failure that more waiting cannot fix", async () => {
    const { client, calls } = fakeCanva({ jobFails: { code: "bad_input", times: 99 } });
    await expect(client.editableDesignFromImages({ title: "t", images: [pic(1)] })).rejects.toThrow(/bad_input/);
    expect(calls.filter((c) => c.path === "/image-to-design-imports" && c.method === "POST").length).toBe(1);
  });

  it("converts one picture at a time, with a pause between pictures", async () => {
    const sleeps: number[] = [];
    const { client, maxInFlight } = fakeCanva();
    (client as unknown as { sleep: (ms: number) => Promise<void> }).sleep = async (ms) => void sleeps.push(ms);
    await client.editableDesignFromImages({ title: "t", images: [pic(1), pic(2), pic(3)] });
    expect(maxInFlight()).toBe(1);
    expect(sleeps.filter((ms) => ms >= 10_000).length).toBe(2);
  });

  it("does not pause before the first picture or after the last", async () => {
    const sleeps: number[] = [];
    const { client } = fakeCanva();
    (client as unknown as { sleep: (ms: number) => Promise<void> }).sleep = async (ms) => void sleeps.push(ms);
    await client.editableDesignFromImages({ title: "t", images: [pic(1)] });
    expect(sleeps.filter((ms) => ms >= 10_000)).toEqual([]);
  });

  it("reports each converted picture as soon as it is done, with its index", async () => {
    const { client } = fakeCanva();
    const done: Array<[number, string]> = [];
    await client.editableDesignFromImages({ title: "t", images: [pic(1), pic(2)], onConverted: async (index, design) => void done.push([index, design.designId]) });
    expect(done).toEqual([[0, "D1"], [1, "D2"]]);
  });

  it("keeps the pictures reported so far when a later one fails", async () => {
    const { client } = fakeCanva({ failConvertOf: 2 });
    const done: number[] = [];
    await expect(client.editableDesignFromImages({ title: "t", images: [pic(1), pic(2), pic(3)], onConverted: async (index) => void done.push(index) })).rejects.toThrow();
    expect(done).toEqual([0]);
  });

  it("uses the design of a picture that was converted before and does not convert it again", async () => {
    const { client, calls } = fakeCanva();
    const design = await client.editableDesignFromImages({ title: "t", images: [{ ...pic(1), designId: "DOLD" }, pic(2)] });
    const uploads = calls.filter((c) => c.path === "/asset-uploads" && c.method === "POST");
    expect(uploads.length).toBe(1);
    expect(mergedIds(calls)).toEqual(["DOLD", "D1"]);
    expect(design.designId).toBe("DMERGED");
  });

  it("only pauses between pictures that are converted now", async () => {
    const sleeps: number[] = [];
    const { client } = fakeCanva();
    (client as unknown as { sleep: (ms: number) => Promise<void> }).sleep = async (ms) => void sleeps.push(ms);
    await client.editableDesignFromImages({ title: "t", images: [{ ...pic(1), designId: "DOLD" }, pic(2), { ...pic(3), designId: "DOLD3" }] });
    expect(sleeps.filter((ms) => ms >= 10_000)).toEqual([]);
  });

  it("marks a failed merge as such, so the caller can tell it from a failed page", async () => {
    const { client } = fakeCanva();
    const fetchImpl = (client as unknown as { fetchImpl: typeof fetch }).fetchImpl;
    (client as unknown as { fetchImpl: typeof fetch }).fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/merges") ? json({ code: "not_found", message: "design not found" }, 404) : fetchImpl(input, init)) as typeof fetch;
    await expect(client.editableDesignFromImages({ title: "t", images: [{ ...pic(1), designId: "DGONE" }, pic(2)] })).rejects.toThrow(/^merge: .*404/);
  });

  it("cuts the merged title to 255 characters", async () => {
    const { client, calls } = fakeCanva();
    await client.editableDesignFromImages({ title: "あ".repeat(300), images: [pic(1), pic(2)] });
    expect(Array.from(mergeCalls(calls)[0]!.title!).length).toBe(255);
  });

  it("rejects an empty list", async () => {
    const { client } = fakeCanva();
    await expect(client.editableDesignFromImages({ title: "t", images: [] })).rejects.toThrow(/no pictures/i);
  });

  it("the mock client returns a design too", async () => {
    const design = await new MockCanvaClient().editableDesignFromImages({ title: "x y", images: [pic(1)] });
    expect(design.designId).toMatch(/^design_/);
  });
});
