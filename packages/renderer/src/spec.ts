import { SLIDE_ROLES, type SlideRole } from "@ama/shared";
import { z } from "zod";

/**
 * Structured design of a carousel: what a free-text request ("calmer green, lighter headings,
 * numbers on the left") is translated into, and what the renderer consumes. Every field has a bounded
 * range so a model's output can never produce an unreadable or broken slide.
 */

const hex = z.string().regex(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i, "hex color like #1a2b3c");

const themeSchema = z.object({
  /** Page background. */
  bg: hex.default("#faf6f0"),
  /** Card / panel surface. */
  card: hex.default("#fdfbf7"),
  /** Body text. */
  ink: hex.default("#102d60"),
  /** Headings, numbers, frame. */
  primary: hex.default("#06327d"),
  /** Pills and decoration. */
  accent: hex.default("#fcc63e"),
  /** Text on accent. */
  onAccent: hex.default("#0b2c53"),
  /** Bottom bar and dark panels. */
  bar: hex.default("#0b2c60"),
  /** Text on the bar. */
  onBar: hex.default("#ffffff"),
  /** Other accent colors the account may use; each post picks one so posts do not all look alike. */
  accentAlternates: z.array(hex).max(4).default([]),
  /**
   * The owner picked these colors by hand, so they win over the references and the guideline when a page is
   * drawn by the image model. Optional without a default: a default would change the fingerprint of every
   * stored page picture and have them all drawn again.
   */
  ownerColors: z.boolean().optional()
});

const typeSchema = z.object({
  fontFamily: z.string().min(1).max(80).default("Noto Sans JP"),
  headWeight: z.number().int().min(300).max(900).default(800),
  bodyWeight: z.number().int().min(300).max(900).default(700),
  headScale: z.number().min(0.8).max(1.1).default(1),
  bodyScale: z.number().min(0.8).max(1.1).default(1),
  numScale: z.number().min(0.6).max(1.2).default(1),
  underlineHeads: z.boolean().default(false),
  /** Words wrapped in {{ }} in the copy: color, size (share of the line's size) and underline. */
  emphasisColor: hex.default("#e8590c"),
  emphasisScale: z.number().min(1).max(1.5).default(1.2),
  emphasisUnderline: z.boolean().default(true),
  /** `[[word]]` boxed highlight: the box color and the (large) text color on it. */
  boxFill: hex.default("#ffffff"),
  boxInk: hex.default("#c0392b"),
  /** Body copy hierarchy: "standard" is one block of text; "poster" sets the first sentence large as a statement with the rest smaller beneath it. */
  hierarchy: z.enum(["standard", "poster"]).default("standard"),
  /** Depth of headings, titles and numbers: flat, a hard drop shadow, a thick outline, or a stacked extrusion. */
  depth: z.enum(["none", "shadow", "outline", "extrude", "layered"]).default("none"),
  /** Shadow / extrusion color. */
  depthColor: hex.default("#0b2c53"),
  /** Outline color of the "layered" look (outline + offset shadow, like a sticker headline). */
  depthAccent: hex.default("#c0392b"),
  /** em */
  letterSpacing: z.number().min(-0.02).max(0.1).default(0)
});

const alignSchema = z.enum(["left", "center", "right"]);

const layoutSchema = z.object({
  numberAlign: alignSchema.default("center"),
  headAlign: alignSchema.default("center"),
  bodyAlign: alignSchema.default("center"),
  frame: z.enum(["outline", "filled", "none"]).default("outline"),
  /** px */
  radius: z.number().int().min(0).max(64).default(40),
  decor: z.enum(["blobs", "dots", "stripes", "none"]).default("blobs"),
  /** Arrangement of the content pages: classic (stacked), split (number column + text column), banner (heading band on top). */
  structure: z.enum(["classic", "split", "banner"]).default("classic"),
  /** The cover title is set as large as the page allows (a few big lines filling the panel), like poster-style covers. */
  hugeCover: z.boolean().default(false),
  /** Point pages: a huge, faint copy of the point number behind the content. */
  ghostNumber: z.boolean().default(false),
  /** Cover: a "スワイプ ▶" cue at the bottom right. */
  swipeCue: z.boolean().default(false),
  /** Cover: the account handle as a tag pill at the top left. */
  coverTag: z.boolean().default(false),
  /** Content pages: a tab with the post title at the top left. */
  titleTab: z.boolean().default(false),
  /** Empathy pages show their heading as a thought bubble (white, rounded, with a tail) instead of a colored bar. */
  bubble: z.boolean().default(false),
  /** Content pages show "2/6" at the top right. */
  /** Surface texture drawn over the page (and card): a woven linen, soft paper or fine grain. */
  texture: z.enum(["none", "linen", "paper", "grain"]).default("none"),
  /** Information density: "dense" packs more copy per page (smaller type, taller text boxes, sentence-per-line body). */
  density: z.enum(["standard", "dense"]).default("standard"),
  /** How much each post may deviate from this design: none / subtle (accent color, number side) / lively (+ underline, decoration). */
  variety: z.enum(["none", "subtle", "lively"]).default("subtle"),
  /** Which background artwork variant a post uses (taken modulo the variants a role has). Chosen per post. */
  bgVariant: z.number().int().min(0).max(9).default(0),
  /** Mirror the background artwork left/right. Chosen per post. */
  bgFlip: z.boolean().default(false),
  /** Vertical crop position of the background artwork, 0 (top) to 1 (bottom). Chosen per post. */
  bgOffset: z.number().min(0).max(1).default(0.5)
});

/**
 * What one kind of page changes about the design: the cover or the closing page often look quite
 * different from the content pages (darker panel, other decoration). Only these fields may differ;
 * the accent stays shared so each post's accent variation still applies to every page.
 */
/**
 * A section's fields without their defaults, all optional. A role patch only says what differs: a
 * default inside it would be filled in whenever the patch is parsed again, silently overriding the
 * base design (a texture, depth or bubble set on the base would be switched off on that page).
 */
function patchOf<T extends z.ZodRawShape>(shape: T, keys: ReadonlyArray<keyof T>) {
  const bare = Object.fromEntries(
    keys.map((key) => {
      const field = shape[key] as z.ZodType;
      return [key, field instanceof z.ZodDefault ? field.removeDefault() : field];
    })
  );
  return z.object(bare).partial();
}

const rolePatchSchema = z.object({
  theme: patchOf(themeSchema.shape, ["bg", "card", "ink", "primary", "bar", "onBar"]),
  type: patchOf(typeSchema.shape, ["hierarchy", "boxFill", "boxInk", "depth", "depthColor", "depthAccent", "headWeight", "bodyWeight", "headScale", "bodyScale", "numScale", "underlineHeads"]),
  layout: patchOf(layoutSchema.shape, ["hugeCover", "ghostNumber", "swipeCue", "coverTag", "titleTab", "bubble", "texture", "numberAlign", "headAlign", "bodyAlign", "frame", "radius", "decor", "structure"])
}).partial();
export type RolePatch = z.infer<typeof rolePatchSchema>;

const rolesSchema = z.partialRecord(z.enum(SLIDE_ROLES), rolePatchSchema).default({});

export const designSpecSchema = z.object({
  theme: themeSchema.default(() => themeSchema.parse({})),
  type: typeSchema.default(() => typeSchema.parse({})),
  layout: layoutSchema.default(() => layoutSchema.parse({})),
  /** Overrides for the kinds of page that look different from the rest, by role. */
  roles: rolesSchema
});
export type DesignSpec = z.infer<typeof designSpecSchema>;

export const DEFAULT_DESIGN_SPEC: DesignSpec = designSpecSchema.parse({});

const SECTIONS = { theme: themeSchema, type: typeSchema, layout: layoutSchema } as const;

/** Keep the valid fields of a model's per-role patch (each field on its own, like the main sections). */
function sanitizeRoles(raw: unknown, base: DesignSpec["roles"]): DesignSpec["roles"] {
  const roles: DesignSpec["roles"] = { ...base };
  if (typeof raw !== "object" || raw === null) return roles;
  for (const role of SLIDE_ROLES) {
    const incoming = (raw as Record<string, unknown>)[role];
    if (typeof incoming !== "object" || incoming === null) continue;
    const patch: Record<string, Record<string, unknown>> = {};
    for (const [section, schema] of Object.entries(rolePatchSchema.shape)) {
      const values = (incoming as Record<string, unknown>)[section];
      const inner = (schema as unknown as z.ZodOptional<z.ZodObject<z.ZodRawShape>>).unwrap().shape;
      if (typeof values !== "object" || values === null) continue;
      for (const [key, value] of Object.entries(values)) {
        const parsedField = (inner[key] as z.ZodType | undefined)?.safeParse(value);
        if (parsedField?.success) (patch[section] ??= {})[key] = parsedField.data;
      }
    }
    if (Object.keys(patch).length > 0) roles[role] = patch as RolePatch;
  }
  return roles;
}

/**
 * Merge a partial spec (typically from a model) into `base`. Each field is validated on its own:
 * a bad value is dropped and the rest of the patch still applies. Never mutates `base`.
 */
export function applySpecPatch(base: DesignSpec, patch: unknown): DesignSpec {
  const raw = (patch ?? {}) as Record<string, unknown>;
  const merged = { theme: { ...base.theme }, type: { ...base.type }, layout: { ...base.layout } };
  for (const [section, schema] of Object.entries(SECTIONS)) {
    const incoming = raw[section];
    if (typeof incoming !== "object" || incoming === null) continue;
    const target = merged[section as keyof typeof merged] as Record<string, unknown>;
    for (const [key, value] of Object.entries(incoming)) {
      const field = (schema.shape as Record<string, z.ZodType>)[key];
      const parsed = field?.safeParse(value);
      if (parsed?.success) target[key] = parsed.data;
    }
  }
  return { ...merged, roles: raw.roles === undefined ? base.roles : sanitizeRoles(raw.roles, base.roles) };
}

/**
 * Numbers are drawn the same way on every page: remove the per-page overrides of their side and size
 * (a design derived from references sometimes sets them on the cover), and optionally set the one side
 * all of them use. Never mutates `spec`.
 */
export function unifyNumberPlacement(spec: DesignSpec, align?: z.infer<typeof alignSchema>): DesignSpec {
  const roles: Record<string, RolePatch> = {};
  for (const [role, patch] of Object.entries(spec.roles) as Array<[string, RolePatch]>) {
    const { numberAlign: _align, ...layout } = patch.layout ?? {};
    const { numScale: _scale, ...type } = patch.type ?? {};
    roles[role] = {
      ...patch,
      ...(patch.layout ? { layout } : {}),
      ...(patch.type ? { type } : {})
    };
  }
  return { ...spec, layout: align ? { ...spec.layout, numberAlign: align } : spec.layout, roles };
}

function channel(value: number): number {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function rgb(color: string): [number, number, number] {
  const digits = color.replace("#", "");
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(color: string): number {
  const [r, g, b] = rgb(color).map(channel) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 (none) to 21 (black on white). */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const MIN_TEXT_CONTRAST = 4.5;
const MIN_LARGE_TEXT_CONTRAST = 3;

/** The foreground (kept if readable, else black or white) that reads best on `surface`. */
function readableOn(foreground: string, surface: string, minimum: number): string {
  if (contrastRatio(foreground, surface) >= minimum) return foreground;
  return contrastRatio("#111111", surface) >= contrastRatio("#ffffff", surface) ? "#111111" : "#ffffff";
}

/** Colors tried, in order, when the emphasis color cannot be read on a dark or colored surface. */
const EMPHASIS_FALLBACKS = ["#ffd43b", "#ff922b", "#ff6b6b", "#74c0fc"];

/** The emphasis color if readable on `surface`; else the first readable alternative (keeps it a highlight, not plain black/white). */
function emphasisOn(color: string, surface: string, alternatives: readonly string[]): string {
  const candidates = [color, ...alternatives, ...EMPHASIS_FALLBACKS];
  return candidates.find((candidate) => contrastRatio(candidate, surface) >= MIN_LARGE_TEXT_CONTRAST) ?? readableOn(color, surface, MIN_LARGE_TEXT_CONTRAST);
}

/**
 * The shadow/outline colors of a depth effect, made visible: the shadow must stand out from the
 * panel it sits on and from the text itself, or the effect vanishes (dark green shadow on a green card).
 */
function visibleDepth(type: DesignSpec["type"], surface: string, text: string, alternatives: readonly string[]): Pick<DesignSpec["type"], "depthColor" | "depthAccent"> {
  const stands = (color: string, against: string, ratio: number) => contrastRatio(color, against) >= ratio;
  const shadow = [type.depthColor, "#14181f", "#ffffff"].find((c) => stands(c, surface, 2) && stands(c, text, 1.5)) ?? "#14181f";
  const outline = [type.depthAccent, ...alternatives, "#e8590c", "#ffd43b"].find((c) => stands(c, surface, 1.8) && stands(c, shadow, 1.4) && stands(c, text, 1.4));
  return { depthColor: shadow, depthAccent: outline ?? type.depthAccent };
}

/**
 * Guardrail: swap any text color that would be hard to read on its surface. Text sits on the card
 * panel, or straight on the page background when the design has no frame (checking the worse of the
 * two instead flipped good light-on-dark text to dark, because the page background is light).
 */
export function ensureReadable(spec: DesignSpec): DesignSpec {
  const t = spec.theme;
  const surface = spec.layout.frame === "none" ? t.bg : t.card;
  return {
    ...spec,
    theme: {
      ...t,
      ink: readableOn(t.ink, surface, MIN_TEXT_CONTRAST),
      primary: readableOn(t.primary, surface, MIN_LARGE_TEXT_CONTRAST),
      onAccent: readableOn(t.onAccent, t.accent, MIN_TEXT_CONTRAST),
      onBar: readableOn(t.onBar, t.bar, MIN_TEXT_CONTRAST)
    },
    type: {
      ...spec.type,
      emphasisColor: emphasisOn(spec.type.emphasisColor, surface, [t.accent, ...t.accentAlternates]),
      boxInk: readableOn(spec.type.boxInk, spec.type.boxFill, MIN_LARGE_TEXT_CONTRAST),
      ...(spec.type.depth === "none" ? {} : visibleDepth(spec.type, surface, readableOn(t.primary, surface, MIN_LARGE_TEXT_CONTRAST), [t.accent, ...t.accentAlternates]))
    }
  };
}

/**
 * The design one kind of page is drawn with: the base design with that role's overrides applied and
 * the readability check re-run on the result (a darker cover needs its own text colors).
 */
export function specForRole(spec: DesignSpec, role: SlideRole | null): DesignSpec {
  const patch = role ? spec.roles[role] : undefined;
  if (!patch) return spec;
  return ensureReadable({
    ...spec,
    theme: { ...spec.theme, ...patch.theme },
    type: { ...spec.type, ...patch.type },
    layout: { ...spec.layout, ...patch.layout }
  });
}
