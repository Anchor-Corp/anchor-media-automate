import { Hono, type Context } from "hono";
import { chatCostUsd } from "@ama/integrations";
import {
  CREATIVITY_LEVELS,
  DEFAULT_DESIGN_SPEC,
  ensureReadable,
  specForRole,
  designSpecSchema,
  normalizeStructure,
  requestDesignFromReferences,
  requestStructureFromReferences,
  themeColorsSchema,
  unifyNumberPlacement
} from "@ama/renderer";
import type { Account, AccountDesign, TemplateEdit } from "@ama/shared";
import {
  TemplateLimitError,
  accountDesignSchema,
  addTemplate,
  aiModeSchema,
  appliedTemplate,
  applyTemplate,
  autoRunSettingsSchema,
  characterSchema,
  backupLive,
  deckStructureSchema,
  removeTemplate,
  roleOf,
  updateTemplate
} from "@ama/shared";
import { z } from "zod";
import { createCanva, createRepo, type Bindings } from "../lib/env";
import { CanvaPushBusyError, clearCanvaPush, isPushingToCanva, listCanvaPushes, startCanvaPush } from "../lib/canva-push";
import { finalizeTemplateFromCanva } from "../lib/canva-template";
import {
  backgroundKey,
  deleteBackgrounds,
  isBackgroundName,
  isSlideRole,
  listBackgrounds,
  regenerateRoleBackgrounds
} from "../lib/design-backgrounds";
import {
  addDesignReference,
  deleteDesignReferences,
  designReferenceKey,
  isDesignReferenceName,
  listDesignReferences,
  loadDesignReferenceFiles,
  loadDesignReferenceImages,
  replaceDesignReferences,
  setDesignReferencePage,
  type ReferenceScreenshot
} from "../lib/design-references";
import { imageAssetKey } from "../lib/image-assets";
import {
  LIVE_SCOPE,
  RECOLOR_SCOPE,
  adoptRecolorPages,
  copyAiSamples,
  deleteAiSamples,
  generateAiSamples,
  isSampleFileName,
  isSampleScope,
  listAiSamples,
  missingRecolorPages,
  recoloredDesign,
  sampleKey
} from "../lib/ai-samples";

/** A push that is running would link the template to a Canva design in the old colors when it ends. */
const CANVA_BUSY_FOR_RECOLOR = "このテンプレートをCanvaに送信中です。終わってから色を変更してください";

export const accountRoutes = new Hono<{ Bindings: Bindings }>();

accountRoutes.post("/accounts", async (c) => {
  const bodySchema = z.object({
    name: z.string().min(1),
    instagramHandle: z.string().min(1),
    tone: z.string().default("")
  });
  const parsed = bodySchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

  const repo = createRepo(c.env);
  const account: Account = { id: `acc_${crypto.randomUUID()}`, ...parsed.data };
  return c.json({ item: await repo.createAccount(account), mode: repo.mode }, 201);
});

/** Delete an account and everything that belongs to it. Uploaded image files are removed from R2 too. */
accountRoutes.delete("/accounts/:id", async (c) => {
  const repo = createRepo(c.env);
  const id = c.req.param("id");
  const images = await repo.listImageAssets(id, ["asset", "reference", "generated"]);
  if (!(await repo.deleteAccount(id))) return c.json({ error: "Account not found" }, 404);
  await Promise.all(images.map((image) => c.env.IMAGE_ASSETS?.delete(imageAssetKey(image.id))));
  if (c.env.IMAGE_ASSETS) {
    await deleteDesignReferences(c.env.IMAGE_ASSETS, id);
    await deleteBackgrounds(c.env.IMAGE_ASSETS, id);
  }
  return c.json({ ok: true });
});

/** Enable/disable the periodic ideation + content run and pick its schedule. */
accountRoutes.put("/accounts/:id/auto-run", async (c) => {
  const parsed = autoRunSettingsSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);

  const repo = createRepo(c.env);
  const item = await repo.updateAccountAutoRun(c.req.param("id"), parsed.data);
  if (!item) return c.json({ error: "Account not found" }, 404);
  return c.json({ item, mode: repo.mode });
});

/** What the design page shows: the account's design with its spec resolved to a full, valid design. */
function designView(design: AccountDesign | undefined) {
  const stored = design ?? accountDesignSchema.parse({});
  const parsed = designSpecSchema.safeParse(stored.spec ?? {});
  // Re-check readability on the way out, so designs saved before the check was fixed show correctly too.
  return { ...stored, spec: ensureReadable(parsed.success ? parsed.data : DEFAULT_DESIGN_SPEC), hasDesign: stored.spec !== null };
}

accountRoutes.get("/accounts/:id/design", async (c) => {
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);
  return c.json({ design: designView(account.design) });
});

const MAX_DESIGN_REFERENCES = 8;
/** References sent to the image model with each background request (each one adds input cost). */
const MAX_BACKGROUND_REFERENCES = 4;

/** The screenshots the current design was derived from (kept in the image bucket). */
accountRoutes.get("/accounts/:id/design/references", async (c) => {
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket) return c.json({ items: [], enabled: false });
  return c.json({ items: await listDesignReferences(bucket, c.req.param("id")), enabled: true });
});

accountRoutes.get("/accounts/:id/design/references/:name", async (c) => {
  const name = c.req.param("name");
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket || !isDesignReferenceName(name)) return c.json({ error: "Image not found" }, 404);
  const object = await bucket.get(designReferenceKey(c.req.param("id"), name));
  if (!object) return c.json({ error: "Image not found" }, 404);
  return new Response(object.body, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType ?? "image/jpeg",
      "Cache-Control": "private, max-age=3600"
    }
  });
});

/** Attach one reference screenshot (image data URL) to a page of the carousel. */
accountRoutes.post("/accounts/:id/design/references", async (c) => {
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket) return c.json({ error: "Image storage (R2 IMAGE_ASSETS) is not configured" }, 503);
  const parsed = z
    .object({ screenshot: screenshotSchema.refine((value) => value.startsWith("data:image/"), "image data URL"), page: z.number().int().min(0).max(10).default(0), palette: z.string().max(200).default("") })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const accountId = c.req.param("id");
  if ((await listDesignReferences(bucket, accountId)).length >= MAX_DESIGN_REFERENCES) {
    return c.json({ error: `参考画像は最大${MAX_DESIGN_REFERENCES}枚までです` }, 409);
  }
  const item = await addDesignReference(bucket, accountId, parsed.data.screenshot, parsed.data.page || null, parsed.data.palette);
  if (!item) return c.json({ error: "Not an image" }, 400);
  return c.json({ item }, 201);
});

/** Say which page of the carousel a saved reference shows (0 clears it). The file is renamed, so the new name comes back. */
accountRoutes.patch("/accounts/:id/design/references/:name", async (c) => {
  const name = c.req.param("name");
  const bucket = c.env.IMAGE_ASSETS;
  const parsed = z.object({ page: z.number().int().min(0).max(10) }).safeParse(await c.req.json().catch(() => null));
  if (!bucket || !isDesignReferenceName(name) || !parsed.success) return c.json({ error: "Invalid request" }, 400);
  const next = await setDesignReferencePage(bucket, c.req.param("id"), name, parsed.data.page || null);
  if (!next) return c.json({ error: "Image not found" }, 404);
  return c.json({ item: { name: next, page: parsed.data.page || null } });
});

accountRoutes.delete("/accounts/:id/design/references/:name", async (c) => {
  const name = c.req.param("name");
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket || !isDesignReferenceName(name)) return c.json({ error: "Image not found" }, 404);
  await bucket.delete(designReferenceKey(c.req.param("id"), name));
  return c.json({ ok: true });
});

/** Background artwork of the design (generated from the references, one set of variants per page role). */
accountRoutes.get("/accounts/:id/design/backgrounds", async (c) => {
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket) return c.json({ items: [], enabled: false });
  return c.json({ items: await listBackgrounds(bucket, c.req.param("id")), enabled: true });
});

accountRoutes.get("/accounts/:id/design/backgrounds/:name", async (c) => {
  const name = c.req.param("name");
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket || !isBackgroundName(name)) return c.json({ error: "Image not found" }, 404);
  const object = await bucket.get(backgroundKey(c.req.param("id"), name));
  if (!object) return c.json({ error: "Image not found" }, 404);
  return new Response(object.body, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType ?? "image/jpeg",
      "Cache-Control": "private, max-age=31536000, immutable"
    }
  });
});

/** Generate the artwork variants of one page role from the saved references and the current design colors. */
accountRoutes.post("/accounts/:id/design/backgrounds/:role", async (c) => {
  const role = c.req.param("role");
  if (!isSlideRole(role)) return c.json({ error: "Unknown page role" }, 400);
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket) return c.json({ error: "Image storage (R2 IMAGE_ASSETS) is not configured" }, 503);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);
  if (!account.design?.spec) return c.json({ error: "先にデザインを作成してください" }, 409);

  // The artwork matches this kind of page's own colors (a cover may use a darker panel than the content pages).
  const { theme } = specForRole(designView(account.design).spec, role);
  // References that show this role's page come first: the artwork should follow them most closely.
  const files = await loadDesignReferenceFiles(bucket, account.id);
  const structure = account.design.structure;
  const isThisRole = (page: number | null) => page !== null && roleOf(structure, page) === role;
  const matchingFiles = files.filter((file) => isThisRole(file.page));
  const references = [...matchingFiles, ...files.filter((file) => !isThisRole(file.page))].slice(0, MAX_BACKGROUND_REFERENCES);
  const matching = Math.min(matchingFiles.length, references.length);
  try {
    const result = await regenerateRoleBackgrounds({
      bucket,
      apiKey: c.env.OPENAI_API_KEY,
      accountId: account.id,
      role,
      references,
      matching,
      palette: { background: theme.bg, panel: theme.card, heading: theme.primary, accent: theme.accent, bar: theme.bar }
    });
    await repo.updateAccountDesign(account.id, {
      ...account.design,
      analysisCostUsd: account.design.analysisCostUsd + result.costUsd
    });
    return c.json({ items: await listBackgrounds(bucket, account.id), costUsd: result.costUsd });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Could not generate the background" }, 502);
  }
});

/** Reference screenshots: image data URLs or https URLs. */
const screenshotSchema = z.string().refine((value) => value.startsWith("data:image/") || value.startsWith("https://"), "image data URL or https URL");

/**
 * Save the written guideline and the reference note without re-deriving the design. (The design
 * itself is only changed by analyze, so a typo fix in the guideline never throws the look away.)
 */
accountRoutes.put("/accounts/:id/design", async (c) => {
  const parsed = z
    .object({ guideline: z.string().max(4000).optional(), referenceNote: z.string().max(500).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);

  const current = account.design ?? accountDesignSchema.parse({});
  const next: AccountDesign = {
    ...current,
    guideline: parsed.data.guideline ?? current.guideline,
    referenceNote: parsed.data.referenceNote ?? current.referenceNote,
    updatedAt: new Date().toISOString()
  };
  const updated = await repo.updateAccountDesign(account.id, next);
  return c.json({ design: designView(updated?.design) });
});

/**
 * Create the account's design from reference screenshots plus the written guideline. The reference
 * link is kept as a note only: Instagram content is never fetched, only what the user uploads.
 */
accountRoutes.post("/accounts/:id/design/analyze", async (c) => {
  const parsed = z
    .object({
      screenshots: z.array(screenshotSchema).max(10).default([]),
      /** Page of the carousel each new screenshot shows (0 = not said), same order as `screenshots`. */
      screenshotPages: z.array(z.number().int().min(0).max(10)).max(10).default([]),
      guideline: z.string().max(4000).optional(),
      referenceNote: z.string().max(500).optional()
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);

  const current = account.design ?? accountDesignSchema.parse({});
  const guideline = parsed.data.guideline ?? current.guideline;
  const referenceNote = parsed.data.referenceNote ?? current.referenceNote;
  // Saved references stay part of the design: new screenshots are added to them (newest kept, up to 8).
  const saved = c.env.IMAGE_ASSETS ? await loadDesignReferenceImages(c.env.IMAGE_ASSETS, account.id).catch(() => []) : [];
  const added: ReferenceScreenshot[] = parsed.data.screenshots.map((src, index) => ({ src, page: parsed.data.screenshotPages[index] || null }));
  const references = [...saved, ...added].slice(-MAX_DESIGN_REFERENCES);
  const images = references.map((reference) => reference.src);
  let result;
  try {
    result = await requestDesignFromReferences({
      apiKey: c.env.OPENAI_API_KEY,
      images,
      pages: references.map((reference) => reference.page),
      palettes: references.map((reference) => reference.palette ?? ""),
      structure: current.structure,
      guideline,
      referenceNote
    });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Could not create the design" }, 502);
  }

  const now = new Date().toISOString();
  const design: AccountDesign = {
    ...backupLive(current, `再生成前 ${now.slice(0, 10)}`, crypto.randomUUID(), now),
    spec: result.spec,
    guideline,
    referenceNote,
    summary: result.summary,
    updatedAt: new Date().toISOString(),
    analysisCostUsd: current.analysisCostUsd + (result.usage ? (chatCostUsd(result.usage.model, result.usage) ?? 0) : 0)
  };
  const updated = await repo.updateAccountDesign(account.id, design);
  // Remember what this design was based on so the page can show it. Best effort: the design is already saved.
  if (c.env.IMAGE_ASSETS && parsed.data.screenshots.length > 0) {
    await replaceDesignReferences(c.env.IMAGE_ASSETS, account.id, references).catch((error: unknown) => {
      console.error(`could not save design references for ${account.id}: ${error instanceof Error ? error.message : error}`);
    });
  }
  return c.json({ design: designView(updated?.design) });
});

/**
 * Infer the account's page structure (how many pages, which roles) from reference screenshots and
 * save it as the account's structure. The owner can adjust it afterwards (PUT .../structure).
 */
accountRoutes.post("/accounts/:id/structure/analyze", async (c) => {
  const parsed = z.object({ screenshots: z.array(screenshotSchema).min(1).max(10) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);

  let result;
  try {
    result = await requestStructureFromReferences({ apiKey: c.env.OPENAI_API_KEY, images: parsed.data.screenshots });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Could not infer the structure" }, 502);
  }
  const current = account.design ?? accountDesignSchema.parse({});
  const updated = await repo.updateAccountDesign(account.id, {
    ...current,
    structure: result.structure,
    structureSummary: result.summary,
    updatedAt: new Date().toISOString(),
    analysisCostUsd: current.analysisCostUsd + (result.usage ? (chatCostUsd(result.usage.model, result.usage) ?? 0) : 0)
  });
  return c.json({ design: designView(updated?.design) });
});

/** Set the page structure by hand (3-10 pages, cover first, CTA last, at least one point page). */
accountRoutes.put("/accounts/:id/structure", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { structure?: unknown } | null;
  const parsed = deckStructureSchema.safeParse(body?.structure);
  if (!parsed.success) return c.json({ error: parsed.error.issues.map((issue) => issue.message) }, 400);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);

  const current = account.design ?? accountDesignSchema.parse({});
  const updated = await repo.updateAccountDesign(account.id, {
    ...current,
    structure: normalizeStructure(parsed.data),
    updatedAt: new Date().toISOString()
  });
  return c.json({ design: designView(updated?.design) });
});

const templateNameSchema = z.string().trim().min(1).max(40);

/**
 * Create a template without touching the live design: either a copy of the live design ("current")
 * or a fresh one derived from the saved references plus an optional guideline ("generate").
 */
accountRoutes.post("/accounts/:id/design/templates", async (c) => {
  const parsed = z
    .object({
      name: templateNameSchema,
      source: z.enum(["current", "generate"]),
      guideline: z.string().max(4000).optional(),
      referenceNote: z.string().max(500).optional(),
      /** How far the generated design may depart from the references. */
      creativity: z.enum(CREATIVITY_LEVELS).optional(),
      /** The template's own page structure (default: the live one). The live design is not changed. */
      structure: deckStructureSchema.optional(),
      /** The side the page numbers use on every page. */
      numberAlign: z.enum(["left", "center", "right"]).optional()
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);
  const current = account.design ?? accountDesignSchema.parse({});
  const sideOf = (spec: Record<string, unknown>) => {
    const { numberAlign } = parsed.data;
    return numberAlign ? { ...spec, ...unifyNumberPlacement(designSpecSchema.parse(spec), numberAlign) } : spec;
  };
  const now = new Date().toISOString();

  try {
    let next: AccountDesign;
    if (parsed.data.source === "current") {
      if (!current.spec) return c.json({ error: "先にデザインを作成してください" }, 409);
      next = addTemplate(current, { name: parsed.data.name, spec: sideOf(current.spec), guideline: current.guideline, referenceNote: current.referenceNote }, crypto.randomUUID(), now);
    } else {
      const references = c.env.IMAGE_ASSETS ? await loadDesignReferenceImages(c.env.IMAGE_ASSETS, account.id).catch(() => []) : [];
      const guideline = parsed.data.guideline ?? current.guideline;
      const structure = parsed.data.structure ? normalizeStructure(parsed.data.structure) : current.structure;
      const result = await requestDesignFromReferences({
        apiKey: c.env.OPENAI_API_KEY,
        images: references.map((reference) => reference.src),
        pages: references.map((reference) => reference.page),
        palettes: references.map((reference) => reference.palette ?? ""),
        structure,
        guideline,
        referenceNote: parsed.data.referenceNote ?? current.referenceNote,
        creativity: parsed.data.creativity
      });
      next = {
        ...addTemplate(current, { name: parsed.data.name, spec: sideOf(result.spec as unknown as Record<string, unknown>), summary: result.summary, structure, guideline, referenceNote: parsed.data.referenceNote ?? current.referenceNote, creativity: parsed.data.creativity }, crypto.randomUUID(), now),
        analysisCostUsd: current.analysisCostUsd + (result.usage ? (chatCostUsd(result.usage.model, result.usage) ?? 0) : 0)
      };
    }
    const updated = await repo.updateAccountDesign(account.id, next);
    return c.json({ design: designView(updated?.design) });
  } catch (error) {
    if (error instanceof TemplateLimitError) return c.json({ error: error.message }, 409);
    return c.json({ error: error instanceof Error ? error.message : "Could not create the template" }, 502);
  }
});

/**
 * Change the colors of the live design and of the template in use, in place. With the AI design mode on, every page must
 * have been drawn in the new colors first (POST ai-samples with `colors`); those pictures then replace the old ones.
 */
accountRoutes.post("/accounts/:id/design/recolor", async (c) => {
  const parsed = themeColorsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "色の指定が正しくありません" }, 400);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);
  if (!account.design?.spec) return c.json({ error: "先にデザインを作成してください" }, 409);
  const bucket = c.env.IMAGE_ASSETS;
  const repainted = account.design.aiMode.enabled && bucket !== undefined;
  const next = recoloredDesign(account.design, parsed.data, repainted, new Date().toISOString());
  if (!next) return c.json({ error: "保存されているデザインを読み取れませんでした" }, 409);
  const applied = appliedTemplate(account.design);
  if (repainted) {
    if (applied && (await isPushingToCanva(bucket, account.id, applied.id))) return c.json({ error: CANVA_BUSY_FOR_RECOLOR }, 409);
    const missing = await missingRecolorPages(bucket, account);
    if (missing.length > 0) return c.json({ error: `${missing.join("・")}ページ目がまだ新しい色で描かれていません` }, 409);
    // Pictures first: if saving fails after this, saving the same colors again finishes the change.
    await adoptRecolorPages(bucket, account);
  }
  const updated = await repo.updateAccountDesign(account.id, next);
  let warning: string | undefined;
  if (repainted) {
    await deleteAiSamples(bucket, account.id, RECOLOR_SCOPE).catch((error: unknown) => console.error(`recolor cleanup ${account.id}: ${String(error)}`));
    if (applied) {
      await startCanvaPush(c.env, bucket, account.id, applied.id, next.structure.length).catch((error: unknown) => {
        warning = `Canva: ${error instanceof Error ? error.message : "could not send the pages"}`;
      });
    }
  }
  return c.json({ design: designView(updated?.design), warning });
});

/** Run a change on the account's design and save it; 404 when the account or template does not exist. */
async function changeTemplates(
  c: Context<{ Bindings: Bindings }>,
  change: (design: AccountDesign, now: string) => AccountDesign | null
) {
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id") ?? "");
  if (!account) return c.json({ error: "Account not found" }, 404);
  const next = change(account.design ?? accountDesignSchema.parse({}), new Date().toISOString());
  if (!next) return c.json({ error: "Template not found" }, 404);
  const updated = await repo.updateAccountDesign(account.id, next);
  return c.json({ design: designView(updated?.design) });
}

/** Make a template the live design (the look it replaces is kept as a template). */
accountRoutes.post("/accounts/:id/design/templates/:templateId/apply", async (c) => {
  const backupId = crypto.randomUUID();
  let backedUp = false;
  const response = await changeTemplates(c, (design, now) => {
    const next = applyTemplate(design, c.req.param("templateId"), backupId, now);
    backedUp = next?.templates.some((template) => template.id === backupId) ?? false;
    return next;
  });
  const bucket = c.env.IMAGE_ASSETS;
  if (response.ok && bucket) {
    // The AI samples follow the design: the replaced look keeps its pictures in its backup template,
    // and the live design shows the pictures of the template that is now in use.
    const accountId = c.req.param("id");
    if (backedUp) await copyAiSamples(bucket, accountId, LIVE_SCOPE, backupId).catch(() => undefined);
    await copyAiSamples(bucket, accountId, c.req.param("templateId"), LIVE_SCOPE).catch(() => undefined);
  }
  return response;
});

/**
 * Edit a template: its name, the written guideline, which side the page numbers use, or (with
 * `regenerate`) derive its look again from the saved references and the edited guideline. The page
 * structure of the template is kept; the live design only changes when the template in use does.
 */
accountRoutes.patch("/accounts/:id/design/templates/:templateId", async (c) => {
  const parsed = z
    .object({
      name: templateNameSchema.optional(),
      guideline: z.string().max(4000).optional(),
      referenceNote: z.string().max(500).optional(),
      creativity: z.enum(CREATIVITY_LEVELS).optional(),
      numberAlign: z.enum(["left", "center", "right"]).optional(),
      regenerate: z.boolean().optional()
    })
    .refine((body) => Object.values(body).some((value) => value !== undefined), "Nothing to change")
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const { regenerate, numberAlign, ...fields } = parsed.data;
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);
  const design = account.design ?? accountDesignSchema.parse({});
  const template = design.templates.find((item) => item.id === c.req.param("templateId"));
  if (!template) return c.json({ error: "Template not found" }, 404);
  const now = new Date().toISOString();

  try {
    const edit: TemplateEdit = { ...fields };
    let cost = 0;
    if (regenerate) {
      const references = c.env.IMAGE_ASSETS ? await loadDesignReferenceImages(c.env.IMAGE_ASSETS, account.id).catch(() => []) : [];
      const result = await requestDesignFromReferences({
        apiKey: c.env.OPENAI_API_KEY,
        images: references.map((reference) => reference.src),
        pages: references.map((reference) => reference.page),
        palettes: references.map((reference) => reference.palette ?? ""),
        structure: template.structure,
        guideline: fields.guideline ?? template.guideline,
        referenceNote: fields.referenceNote ?? template.referenceNote,
        creativity: fields.creativity ?? template.creativity
      });
      edit.spec = result.spec;
      edit.summary = result.summary;
      cost = result.usage ? (chatCostUsd(result.usage.model, result.usage) ?? 0) : 0;
    }
    if (numberAlign) {
      const base = designSpecSchema.parse(edit.spec ?? template.spec);
      edit.spec = unifyNumberPlacement(base, numberAlign);
    }
    const next = updateTemplate(design, template.id, edit, now);
    if (!next) return c.json({ error: "Template not found" }, 404);
    const updated = await repo.updateAccountDesign(account.id, { ...next, analysisCostUsd: next.analysisCostUsd + cost });
    return c.json({ design: designView(updated?.design) });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Could not update the template" }, 502);
  }
});

accountRoutes.delete("/accounts/:id/design/templates/:templateId", async (c) => {
  const response = await changeTemplates(c, (design, now) => removeTemplate(design, c.req.param("templateId"), now));
  const bucket = c.env.IMAGE_ASSETS;
  if (response.ok && bucket) await deleteAiSamples(bucket, c.req.param("id"), c.req.param("templateId")).catch(() => undefined);
  return response;
});

/** AI design mode samples: pictures of a design's sample pages (scope `live` = the live design, otherwise a template id). */
accountRoutes.get("/accounts/:id/design/ai-samples", async (c) => {
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket) return c.json({ items: [], enabled: false });
  return c.json({ items: await listAiSamples(bucket, c.req.param("id")), enabled: true });
});

accountRoutes.get("/accounts/:id/design/ai-samples/:scope/:name", async (c) => {
  const { scope, name } = c.req.param();
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket || !isSampleScope(scope) || !isSampleFileName(name)) return c.json({ error: "Image not found" }, 404);
  const object = await bucket.get(sampleKey(c.req.param("id"), scope, name));
  if (!object) return c.json({ error: "Image not found" }, 404);
  return new Response(object.body, {
    headers: { "Content-Type": object.httpMetadata?.contentType ?? "image/png", "Cache-Control": "private, max-age=31536000, immutable" }
  });
});

/**
 * Draw the sample pages of the live design or of one template (slow: it calls the image model). Needs the AI design mode on.
 * With `colors`, the live design is drawn in those colors and kept apart until POST recolor saves them.
 */
accountRoutes.post("/accounts/:id/design/ai-samples", async (c) => {
  const parsed = z
    .object({ scope: z.string().default(LIVE_SCOPE), pages: z.array(z.number().int().min(1).max(10)).max(10).optional(), force: z.boolean().optional(), colors: themeColorsSchema.optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || !isSampleScope(parsed.data.scope)) return c.json({ error: "Invalid request" }, 400);
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket) return c.json({ error: "Image storage (R2 IMAGE_ASSETS) is not configured" }, 503);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);
  if (!account.design?.aiMode.enabled) return c.json({ error: "先にAIデザインモードをオンにしてください" }, 409);
  const { colors, pages, force } = parsed.data;
  const scope = colors ? RECOLOR_SCOPE : parsed.data.scope;
  if ((colors || scope === LIVE_SCOPE) && !account.design.spec) return c.json({ error: "先にデザインを作成してください" }, 409);
  const applied = colors ? appliedTemplate(account.design) : undefined;
  // Said before drawing, which costs money.
  if (applied && (await isPushingToCanva(bucket, account.id, applied.id))) return c.json({ error: CANVA_BUSY_FOR_RECOLOR }, 409);
  try {
    const result = await generateAiSamples({ repo, bucket, openAiApiKey: c.env.OPENAI_API_KEY, account, scope, colors, pages, force });
    if (!result) return c.json({ error: "Template not found" }, 404);
    const withCost = { ...account.design, analysisCostUsd: account.design.analysisCostUsd + result.costUsd };
    await repo.updateAccountDesign(account.id, withCost);
    // A template's samples also go to Canva as one design, sent by the server (a failure there never loses the drawn pictures).
    const warnings = [...result.warnings];
    let canvaPush = null;
    const template = account.design.templates.find((item) => item.id === scope);
    if (template) {
      canvaPush = await startCanvaPush(c.env, bucket, account.id, template.id, template.structure.length).catch((error: unknown) => {
        warnings.push(`Canva: ${error instanceof Error ? error.message : "could not send the pages"}`);
        return null;
      });
    }
    return c.json({ items: await listAiSamples(bucket, account.id), costUsd: result.costUsd, warnings, canvaPush });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Could not draw the samples" }, 502);
  }
});

/** Template pushes to Canva the server is running or has just finished (the page polls these). */
accountRoutes.get("/accounts/:id/design/canva-pushes", async (c) => {
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket) return c.json({ items: [] });
  return c.json({ items: await listCanvaPushes(bucket, c.req.param("id")) });
});

/**
 * Send a template's drawn sample pages to Canva (a new design; edits made in the old one are not carried over).
 * The server sends them in the background and goes on after the page is closed; at Canva's AI limit it sends the
 * rest every 2 minutes. Sending again while it waits sends the rest now.
 */
accountRoutes.post("/accounts/:id/design/templates/:templateId/canva", async (c) => {
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket) return c.json({ error: "Image storage (R2 IMAGE_ASSETS) is not configured" }, 503);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account?.design) return c.json({ error: "Account not found" }, 404);
  const template = account.design.templates.find((item) => item.id === c.req.param("templateId"));
  if (!template) return c.json({ error: "Template not found" }, 404);
  try {
    const push = await startCanvaPush(c.env, bucket, account.id, template.id, template.structure.length);
    return c.json({ push }, 202);
  } catch (error) {
    if (error instanceof CanvaPushBusyError) return c.json({ error: error.message }, 409);
    return c.json({ error: error instanceof Error ? error.message : "Could not send the pages to Canva" }, 502);
  }
});

/** Stop a template's push (a pending retry then does nothing), or clear one that finished once the page showed it. */
accountRoutes.delete("/accounts/:id/design/templates/:templateId/canva/push", async (c) => {
  const bucket = c.env.IMAGE_ASSETS;
  if (bucket) await clearCanvaPush(bucket, c.req.param("id"), c.req.param("templateId"));
  return c.json({ ok: true });
});

/** Finalize the Canva edits: the template's pages become what Canva has now. */
accountRoutes.post("/accounts/:id/design/templates/:templateId/canva/finalize", async (c) => {
  const bucket = c.env.IMAGE_ASSETS;
  if (!bucket) return c.json({ error: "Image storage (R2 IMAGE_ASSETS) is not configured" }, 503);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account?.design) return c.json({ error: "Account not found" }, 404);
  const templateId = c.req.param("templateId");
  try {
    const canva = await finalizeTemplateFromCanva({ repo, bucket, canva: createCanva(c.env, repo), account, templateId, now: new Date().toISOString() });
    if (!canva) return c.json({ error: "このテンプレートにはCanvaデザインがありません" }, 409);
    return c.json({ design: designView((await repo.getAccount(account.id))?.design), items: await listAiSamples(bucket, account.id), canva });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Could not read the pages from Canva" }, 502);
  }
});

/** Set (or clear with `assetId: null`) the account's fixed character: an image from the asset library. */
accountRoutes.put("/accounts/:id/design/character", async (c) => {
  const parsed = characterSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);
  if (parsed.data.assetId) {
    const asset = await repo.getImageAsset(parsed.data.assetId);
    if (!asset || asset.accountId !== account.id) return c.json({ error: "画像が見つかりません。アセットライブラリの画像を選んでください" }, 404);
  }
  const current = account.design ?? accountDesignSchema.parse({});
  const updated = await repo.updateAccountDesign(account.id, { ...current, character: parsed.data, updatedAt: new Date().toISOString() });
  return c.json({ design: designView(updated?.design) });
});

/** Turn the AI design mode (pages drawn as pictures by an image model) on or off and pick its model and quality. */
accountRoutes.put("/accounts/:id/design/ai-mode", async (c) => {
  const parsed = aiModeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const repo = createRepo(c.env);
  const account = await repo.getAccount(c.req.param("id"));
  if (!account) return c.json({ error: "Account not found" }, 404);
  const current = account.design ?? accountDesignSchema.parse({});
  const updated = await repo.updateAccountDesign(account.id, { ...current, aiMode: parsed.data, updatedAt: new Date().toISOString() });
  return c.json({ design: designView(updated?.design) });
});
