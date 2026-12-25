import { z } from "zod";
import { DEFAULT_STRUCTURE, deckStructureSchema, slideFieldsSchemaFor, type SlideRole } from "./deck-structure";
import type { SlideFields, SlideImage } from "./index";

export const MAX_DESIGN_TEMPLATES = 12;

/**
 * AI design mode: every page is drawn as one picture by an image model (text included, checked
 * afterwards), instead of being laid out by the renderer. Off unless the owner turns it on.
 */
export const aiModeSchema = z.object({
  enabled: z.boolean().default(false),
  model: z.enum(["gpt-image-2", "gpt-image-1.5"]).default("gpt-image-2"),
  quality: z.enum(["medium", "high"]).default("medium"),
  /** Posts get relevant emoji in their copy, and the pages draw them. */
  emoji: z.boolean().default(false),
  /** Posts get a related AI-generated illustration on their content pages, in the page picture. */
  illustrations: z.boolean().default(false),
  /** Post pages are drawn from the approved template's sample pages (same design, new copy) instead of from the references alone. */
  fromTemplate: z.boolean().default(true)
});
export type AiMode = z.infer<typeof aiModeSchema>;

/** A fixed character (an uploaded image asset) drawn on the account's pages: where, how big, on which kinds of page. */
export const characterSchema = z.object({
  assetId: z.string().nullable().default(null),
  side: z.enum(["left", "right"]).default("right"),
  size: z.enum(["s", "m", "l"]).default("m"),
  roles: z.array(z.enum(["cover", "empathy", "point", "pick", "cta"])).default(["cover", "empathy", "point", "pick", "cta"])
});
export type CharacterSetting = z.infer<typeof characterSchema>;

/**
 * The template's sample pages as one multi-page Canva design: sent there when the AI draws the samples, edited by
 * hand if the owner wants, and read back (as the reference) when posts are made. `pages` are the template page
 * numbers the Canva pages stand for, in Canva's page order.
 */
export const templateCanvaSchema = z.object({
  designId: z.string().min(1),
  editUrl: z.string().min(1),
  pages: z.array(z.number().int().min(1)).min(1),
  syncedAt: z.string(),
  /** When the owner finalized the Canva edits: the template's pages show what Canva had then. */
  finalizedAt: z.string().optional()
});
export type TemplateCanva = z.infer<typeof templateCanvaSchema>;

/** A named snapshot of a design the owner can try out, apply or delete (the spec is the renderer's DesignSpec, kept opaque here). */
export const designTemplateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(40),
  spec: z.record(z.string(), z.unknown()),
  summary: z.string().max(1000).default(""),
  structure: deckStructureSchema,
  /** The written guideline the template was made from; editable afterwards. Older templates have none. */
  guideline: z.string().max(4000).default(""),
  referenceNote: z.string().max(500).default(""),
  creativity: z.enum(["replica", "faithful", "balanced", "bold"]).optional(),
  canva: templateCanvaSchema.optional(),
  /** Older templates only, made by changing the colors of another design: the sample scope (a template id or `live`) whose pictures its pages are repainted from. */
  recoloredFrom: z.string().optional(),
  createdAt: z.string()
});
export type DesignTemplate = z.infer<typeof designTemplateSchema>;

/**
 * An account's design, as stored. `spec` is the renderer's DesignSpec kept opaque here (the renderer
 * owns and validates its shape); it is null until a design has been created from references.
 */
export const accountDesignSchema = z.object({
  spec: z.record(z.string(), z.unknown()).nullable().default(null),
  /** Written design guideline the owner added next to the reference screenshots. */
  guideline: z.string().max(4000).default(""),
  /** Where the references came from (an Instagram handle/link). A note only: it is never fetched. */
  referenceNote: z.string().max(500).default(""),
  /** The AI's one-line description of the design it derived. */
  summary: z.string().max(1000).default(""),
  updatedAt: z.string().nullable().default(null),
  /** What deriving this design cost (USD), as measured from the model's token usage. */
  analysisCostUsd: z.number().min(0).default(0),
  /** The account's page structure: which pages a post has, in order. */
  structure: deckStructureSchema.default(() => [...DEFAULT_STRUCTURE]),
  /** The AI's one-line description of the structure it inferred from the references. */
  structureSummary: z.string().max(500).default(""),
  /** Saved templates (snapshots of spec + structure) and the one the live design was last applied from. */
  templates: z.array(designTemplateSchema).max(MAX_DESIGN_TEMPLATES).default([]),
  activeTemplateId: z.string().nullable().default(null),
  /** The account's fixed character, drawn behind the text of every chosen page. Account-level, not part of a template. */
  character: characterSchema.default(() => characterSchema.parse({})),
  /** AI design mode: pages drawn as pictures by an image model. Account-level, not part of a template. */
  aiMode: aiModeSchema.default(() => aiModeSchema.parse({}))
});
export type AccountDesign = z.infer<typeof accountDesignSchema>;

const imageListSchema = z.array(z.object({ slot: z.string().regex(/^s[1-8]_image$/), assetId: z.string().min(1) }));

/** What generating one post cost (USD), by step. Only what was actually measured is added. */
export const postCostSchema = z.object({
  copy: z.number().min(0).default(0),
  images: z.number().min(0).default(0),
  design: z.number().min(0).default(0)
});
export type PostCost = z.infer<typeof postCostSchema>;

/** A new cost record with `amount` added to `step`. Null/negative amounts (unknown model, no usage) are ignored. */
export function addCost(cost: PostCost, step: keyof PostCost, amount: number | null | undefined): PostCost {
  if (amount === null || amount === undefined || !(amount > 0)) return cost;
  return { ...cost, [step]: cost[step] + amount };
}

export const totalCost = (cost: PostCost): number => cost.copy + cost.images + cost.design;

/** One AI-drawn page of a post: the stored picture and a hash of the copy it shows (a changed copy needs a new picture). */
export const aiPageSchema = z.object({ page: z.number().int().min(1), key: z.string().min(1), hash: z.string().min(1) });
export type AiPage = z.infer<typeof aiPageSchema>;

export interface DeckExtras {
  /** Pages drawn by the AI design mode; empty for posts laid out by the renderer. */
  aiPages: AiPage[];
  images: SlideImage[];
  /** The design this post was rendered with (the account design plus its per-post variation); null before the first render. */
  design: Record<string, unknown> | null;
  /** The last free-text request used to regenerate this post's design. */
  designPrompt: string;
  costUsd: PostCost;
  /** Pages of this post's deck; null = the default 8 pages (posts made before structures existed). */
  structure: SlideRole[] | null;
}

/**
 * `posts.slides_json` carries more than the 21 text fields: chosen images, the design the post was
 * rendered with, and the prompt that produced it. Read them with safe fallbacks.
 */
export function deckExtrasFrom(slidesJson: unknown): DeckExtras {
  const raw = (slidesJson ?? {}) as Record<string, unknown>;
  const images = imageListSchema.safeParse(raw.images);
  const design = z.record(z.string(), z.unknown()).safeParse(raw.design);
  const cost = postCostSchema.safeParse(raw.costUsd);
  const structure = deckStructureSchema.safeParse(raw.structure);
  const aiPages = z.array(aiPageSchema).safeParse(raw.aiPages);
  return {
    aiPages: aiPages.success ? aiPages.data : [],
    images: images.success ? (images.data as SlideImage[]) : [],
    design: design.success ? design.data : null,
    designPrompt: typeof raw.designPrompt === "string" ? raw.designPrompt : "",
    costUsd: cost.success ? cost.data : postCostSchema.parse({}),
    structure: structure.success ? structure.data : null
  };
}

/** Inverse of deckExtrasFrom: the value to store in `posts.slides_json`. */
export function slidesJsonWith(slides: SlideFields, extras: DeckExtras): Record<string, unknown> {
  return {
    ...slides,
    images: extras.images,
    ...(extras.design ? { design: extras.design } : {}),
    ...(extras.designPrompt ? { designPrompt: extras.designPrompt } : {}),
    ...(totalCost(extras.costUsd) > 0 ? { costUsd: extras.costUsd } : {}),
    ...(extras.structure ? { structure: extras.structure } : {}),
    ...(extras.aiPages.length > 0 ? { aiPages: extras.aiPages } : {})
  };
}

/**
 * The text of a stored deck, validated against the structure stored on the post (the default 8 pages
 * for older posts). Null when a field is missing or over its limit.
 */
export function parseDeckSlides(slidesJson: unknown): { structure: SlideRole[]; slides: SlideFields } | null {
  const structure = deckExtrasFrom(slidesJson).structure ?? [...DEFAULT_STRUCTURE];
  // Stored copy was already checked against the limits of its density when it was saved: accept the dense cap here.
  const parsed = slideFieldsSchemaFor(structure, "dense").safeParse(slidesJson);
  return parsed.success ? { structure, slides: parsed.data as SlideFields } : null;
}
