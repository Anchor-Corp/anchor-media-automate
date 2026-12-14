import { DEFAULT_STRUCTURE, hasEmphasis, mapEmphasis, parseEmphasis, roleOf, stripEmphasis, type SlideRole } from "@ama/shared";
import { specForRole, type DesignSpec } from "./spec";
import { textUnits, wrapJapanese } from "./wrap";

/**
 * Layout of one slide as a flat list of elements (shapes, text, images) in paint order. Both the HTML
 * preview and the PPTX that goes to Canva are drawn from this list, so they always agree.
 */

export const SLIDE_WIDTH = 1080;
export const SLIDE_HEIGHT = 1350;

export type SlideFieldsLike = Readonly<Record<string, string>>;
export type SlideKind = SlideRole;
export type Align = "left" | "center" | "right";
export interface Box { x: number; y: number; w: number; h: number }

/** A stretch of a text element drawn differently (an emphasized keyword). Runs concatenate to the element's text. */
export interface StyledRun {
  text: string;
  /** A boxed highlight: the text sits on this fill. */
  box?: { fill: string };
  color?: string;
  /** Share of the element's font size. */
  scale?: number;
  underline?: boolean;
}

export type LayoutEl = { role?: "background" | "decor" | "frame" | "texture" | "character" | "bar" | "pager" | "pager-active" | "handle" } & (
  | { type: "shape"; shape: "rect" | "roundRect" | "ellipse"; box: Box; fill: string; opacity?: number; line?: { color: string; width: number }; radius?: number }
  | {
      type: "text";
      box: Box;
      text: string;
      /** Depth effect of headings and numbers; absent for flat text. */
      effect?: { kind: "shadow" | "outline" | "extrude" | "layered"; color: string; /** Outline color of the layered look. */ accent?: string };
      /** The text split into styled runs; present only when part of it is emphasized. */
      runs?: StyledRun[];
      px: number;
      weight: number;
      color: string;
      align: Align;
      underline?: boolean;
      /** Vertical placement inside the box; default middle. */
      valign?: "top" | "middle";
      /** A filled pill/panel behind the text (one editable element in Canva). */
      fill?: string;
      radius?: number;
    }
  | { type: "image"; box: Box; src: string; radius?: number; fit?: "contain" | "cover"; flip?: boolean; focusY?: number }
);

/** A fixed character image drawn in the lower corner of the chosen kinds of page, behind the text. */
export interface CharacterPlacement {
  /** Image data URL or url. */
  src: string;
  side: "left" | "right";
  size: "s" | "m" | "l";
  roles: readonly SlideRole[];
}

const CHARACTER_SIZE = { s: { w: 220, h: 280 }, m: { w: 300, h: 380 }, l: { w: 380, h: 480 } } as const;

function characterEl(character: CharacterPlacement | undefined, role: SlideRole | null): LayoutEl[] {
  if (!character || !role || !character.roles.includes(role)) return [];
  const { w, h } = CHARACTER_SIZE[character.size];
  const x = character.side === "right" ? SLIDE_WIDTH - 50 - w : 50;
  // Stands on the bottom bar: its feet reach 24px into the bar.
  return [{ role: "character", type: "image", box: box(x, 1200 - h + 24, w, h), src: character.src, fit: "contain" }];
}

export interface LayoutInput {
  spec: DesignSpec;
  /** 1-8 */
  index: number;
  fields: SlideFieldsLike;
  handle: string;
  /** Image data URLs by slot (`s3_image`). A page with an image gets an image layout. */
  images?: Readonly<Record<string, string>>;
  /** Pages of the deck (the account's structure). Default: the 8-page deck. */
  structure?: readonly SlideRole[];
  /** Background artwork variants by page role (image data URLs or urls). A page with one is drawn on top of it. */
  backgrounds?: Partial<Record<SlideRole, readonly string[]>>;
  /** The account's fixed character, if any. */
  character?: CharacterPlacement;
  /** The post's title, for the title tab of content pages. */
  title?: string;
  /** Texture image (see texture.ts) for `spec.layout.texture`; drawn over the page and card when given. */
  texture?: string;
}

/** Role of a page in the default 8-page deck. */
export function slideKind(index: number): SlideKind {
  return roleOf(DEFAULT_STRUCTURE, index) ?? "point";
}

/** Share of a box a line may use, so the receiving app's own wrapping never kicks in on top of ours. */
const LINE_FILL = 0.94;
const fit = (text: string, width: number, px: number): string => wrapJapanese(text, (width * LINE_FILL) / px);

/** Smallest a heading may shrink to (share of its size) to stay on one line. */
const MIN_HEAD_SCALE = 0.7;

/** The font size at which `text` fits one line of `width`, never below MIN_HEAD_SCALE of `px`. */
function oneLinePx(text: string, width: number, px: number, emphasisScale = 1): number {
  const plain = stripEmphasis(text).replace(/\n/g, "");
  const extra = parseEmphasis(text).reduce((sum, run) => (run.emphasis ? sum + textUnits(run.text) * (emphasisScale - 1) : sum), 0);
  const units = textUnits(plain) + extra;
  if (units === 0) return px;
  return Math.max(px * MIN_HEAD_SCALE, Math.min(px, (width * LINE_FILL) / units));
}

/** Emphasis markers in `value` as styled runs over the wrapped text. Colors only apply when the text sits on the card, not on a colored fill. */
function styledRuns(value: string, wrapped: string, type: DesignSpec["type"], allowColor: boolean): StyledRun[] {
  return mapEmphasis(parseEmphasis(value), wrapped).map((run) => {
    if (!run.emphasis) return { text: run.text };
    if (run.box) {
      // Boxed highlight: big colored text on a filled box. On a colored pill it is only enlarged.
      return allowColor
        ? { text: run.text, scale: boxScale(type), color: type.boxInk, box: { fill: type.boxFill } }
        : { text: run.text, scale: type.emphasisScale };
    }
    return {
      text: run.text,
      scale: type.emphasisScale,
      ...(allowColor ? { color: type.emphasisColor } : {}),
      ...(type.emphasisUnderline ? { underline: true } : {})
    };
  });
}

/** Boxed highlights are always at least this much larger than the line (the box needs presence). */
const BOX_MIN_SCALE = 1.3;
const boxScale = (type: DesignSpec["type"]): number => Math.max(type.emphasisScale, BOX_MIN_SCALE);

/** Largest size factor among the emphasized words of `value`, for sizing lines that hold them. */
function growthOf(value: string, type: DesignSpec["type"]): number {
  const runs = parseEmphasis(value).filter((run) => run.emphasis);
  if (runs.length === 0) return 1;
  return runs.some((run) => run.box) ? boxScale(type) + 0.1 : type.emphasisScale;
}

/** Line height of the HTML preview (and the PPTX default is close to it). */
const LINE_HEIGHT = 1.25;

/** Height of wrapped text whose lines may hold emphasized (larger) words. */
function wrappedHeight(wrapped: string, px: number, emphasisScale: number): number {
  return wrapped.split("\n").length * px * LINE_HEIGHT * emphasisScale;
}

/** Dense layout: body type is this share of the standard size, boxes are this much taller (down to the panel's lower edge). */
const DENSE_BODY_SCALE = 0.9;
const DENSE_EXTRA_HEIGHT = 130;
const DENSE_BOTTOM = 1150;

/** One sentence per line, so a long body reads like a list. Existing line breaks are kept. */
function sentencePerLine(value: string): string {
  return value.includes("\n") ? value : value.replace(/。(?=[^\n」』）)])/g, "。\n");
}

/** Marks that start a list line: × (NG), ✓ (OK), ・ / ● (plain). */
const LIST_MARK = /^\s*([×✕✗✓・●])\s*/;
const NG_MARKS = new Set(["×", "✕", "✗"]);
const LIST_INK = "#222222";
const LIST_PADDING_X = 50;
const LIST_PADDING_Y = 24;
const LIST_SCALE = 1.3;

/** The lines of a list body (every line starts with a mark, at least two lines), or null for ordinary text. */
function listItems(value: string): string[] | null {
  const lines = value.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return lines.length >= 2 && lines.every((line) => LIST_MARK.test(line)) ? lines : null;
}

/** Runs of a wrapped list: marks are colored (NG marks in the highlight ink), the rest keeps the text color. */
function listRuns(wrapped: string, type: DesignSpec["type"]): StyledRun[] {
  return wrapped.split("\n").flatMap((line, index) => {
    const mark = LIST_MARK.exec(line);
    const lead: StyledRun[] = index > 0 ? [{ text: "\n" }] : [];
    if (!mark) return [...lead, { text: line }];
    return [...lead, { text: mark[0], color: NG_MARKS.has(mark[1]!) ? type.boxInk : LIST_INK }, { text: line.slice(mark[0].length) }];
  });
}

/** Largest font size (up to 260px) at which `title` wraps into `area` without overflowing. */
function hugeCoverPx(title: string, area: Box, growth: number): number {
  const plain = stripEmphasis(title);
  for (let px = 260; px > 110; px -= 6) {
    if (wrappedHeight(fit(plain, area.w, px * growth), px, growth) <= area.h) return px;
  }
  return 110;
}

/** Poster hierarchy: the lead is this much larger than body type (capped), takes at most this share of the text area, the rest is a bit smaller. */
/** Body type on pages that also carry a picture (bigger than the old 42-46px, which read as tiny next to the image). */
const IMAGE_PAGE_BODY_PX = 54;

const POSTER_LEAD_SCALE = 1.7;
const POSTER_LEAD_MAX = 84;
const POSTER_LEAD_SHARE = 0.6;
const POSTER_REST_SCALE = 0.95;
const POSTER_GAP = 16;
const POSTER_EXTRA_HEIGHT = 120;

const CONTENT_X = 110;
const CONTENT_W = 860;
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

function decor(spec: DesignSpec): LayoutEl[] {
  const { theme: c, layout: l } = spec;
  switch (l.decor) {
    case "blobs":
      return [
        { role: "decor", type: "shape", shape: "ellipse", box: box(620, -170, 460, 460), fill: c.accent },
        { role: "decor", type: "shape", shape: "ellipse", box: box(-260, 1130, 900, 520), fill: c.bar }
      ];
    case "dots": {
      const dots: LayoutEl[] = [];
      for (let y = 30; y < SLIDE_HEIGHT; y += 108) {
        for (let x = 30; x < SLIDE_WIDTH; x += 108) {
          dots.push({ role: "decor", type: "shape", shape: "ellipse", box: box(x, y, 12, 12), fill: c.accent, opacity: 0.55 });
        }
      }
      return dots;
    }
    case "stripes":
      return Array.from({ length: 10 }, (_, i) => ({
        role: "decor" as const, type: "shape" as const, shape: "rect" as const, box: box(i * 108 + 40, 0, 26, SLIDE_HEIGHT), fill: c.accent, opacity: 0.25
      }));
    default:
      return [];
  }
}

/** Share of the panel's color kept when it sits on background artwork, so the artwork still shows through. */
const PANEL_OVER_ARTWORK = 0.9;

function frame(spec: DesignSpec, overArtwork: boolean): LayoutEl[] {
  const { theme: c, layout: l } = spec;
  if (l.frame === "none") return [];
  return [
    {
      role: "frame", type: "shape", shape: "roundRect", box: box(40, 50, 1000, 1130), radius: l.radius, fill: c.card,
      ...(overArtwork ? { opacity: PANEL_OVER_ARTWORK } : {}),
      ...(l.frame === "outline" ? { line: { color: c.primary, width: 8 } } : {})
    }
  ];
}

function bar(spec: DesignSpec, index: number, handle: string, pages: number): LayoutEl[] {
  const c = spec.theme;
  const els: LayoutEl[] = [
    { role: "bar", type: "shape", shape: "rect", box: box(0, 1200, SLIDE_WIDTH, 150), fill: c.bar },
    { role: "handle", type: "text", box: box(60, 1200, 440, 150), text: handle, px: 38, weight: 700, color: c.onBar, align: "left" }
  ];
  const start = SLIDE_WIDTH - 60 - (pages * 34 + (pages - 1) * 18);
  for (let i = 0; i < pages; i++) {
    const active = i + 1 === index;
    els.push({
      role: active ? "pager-active" : "pager", type: "shape", shape: "ellipse", box: box(start + i * 52, 1258, 34, 34),
      fill: active ? c.accent : c.onBar, ...(active ? {} : { opacity: 0.4 })
    });
  }
  return els;
}

function content({ spec, index, fields: f, images, structure = DEFAULT_STRUCTURE }: LayoutInput): LayoutEl[] {
  const { theme: c, type: t, layout: l } = spec;
  const get = (key: string) => f[`s${index}_${key}`] ?? "";
  const image = images?.[`s${index}_image`];
  const els: LayoutEl[] = [];

  const text = (b: Box, value: string, basePx: number, weight: number, color: string, align: Align, extra: { underline?: boolean; fill?: string; radius?: number; wrap?: boolean; valign?: "top" | "middle"; depth?: boolean; shrink?: boolean } = {}) => {
    const plain = stripEmphasis(value);
    const emphasized = hasEmphasis(value);
    const width = b.w - (extra.fill ? 80 : 0);
    // Emphasized words are larger (and make their line taller): wrap as if the text were wider and
    // shrink the text until the lines fit the box, so the larger words never get clipped.
    const growth = growthOf(value, t);
    let px = basePx;
    let wrapped = extra.wrap === false ? plain : fit(plain, width, px * growth);
    for (let attempt = 0; (emphasized || extra.shrink) && extra.wrap !== false && attempt < 8 && wrappedHeight(wrapped, px, growth) > b.h; attempt++) {
      px *= 0.92;
      wrapped = fit(plain, width, px * growth);
    }
    els.push({
      type: "text", box: b, text: wrapped, px, weight, color, align,
      ...(emphasized ? { runs: styledRuns(value, wrapped, t, extra.fill === undefined) } : {}),
      ...(extra.underline ? { underline: true } : {}),
      ...(extra.depth && t.depth !== "none" && !extra.fill ? { effect: { kind: t.depth, color: t.depthColor, accent: t.depthAccent } } : {}),
      ...(extra.valign ? { valign: extra.valign } : {}),
      ...(extra.fill ? { fill: extra.fill, radius: extra.radius } : {})
    });
  };
  const pill = (b: Box, value: string, px: number, weight: number) =>
    text(b, value, px, weight, c.onAccent, "center", { fill: c.accent, radius: Math.floor(b.h / 2), wrap: false });
  const picture = (b: Box) => image && els.push({ type: "image", box: b, src: image, radius: Math.max(0, l.radius - 8) });
  const head = (b: Box, value: string, px: number, color: string, align: Align) =>
    text(b, value, oneLinePx(value, b.w, px * t.headScale, growthOf(value, t)), t.headWeight, color, align, { underline: t.underlineHeads, depth: true });
  const dense = l.density === "dense";
  /** A body whose lines all start with a mark: drawn as a rounded white list box. */
  const listBody = (b: Box, px: number, lines: readonly string[]) => {
    // Type a little larger than body text, and a panel that wraps its lines instead of filling the area.
    const listPx = px * t.bodyScale * LIST_SCALE;
    const innerWidth = b.w - LIST_PADDING_X * 2;
    const wrapped = fit(lines.join("\n"), innerWidth, listPx);
    const height = Math.min(b.h, wrapped.split("\n").length * listPx * 1.45 + LIST_PADDING_Y * 2);
    const panel = box(b.x, b.y + Math.max(0, (b.h - height) / 2), b.w, height);
    els.push({ role: "decor", type: "shape", shape: "roundRect", box: panel, radius: Math.max(16, l.radius - 8), fill: "#ffffff", line: { color: c.primary, width: 4 } });
    const at = els.length;
    text(box(panel.x + LIST_PADDING_X, panel.y + LIST_PADDING_Y, innerWidth, panel.h - LIST_PADDING_Y * 2), lines.join("\n"), listPx, t.bodyWeight, LIST_INK, "left", { shrink: true, valign: "middle" });
    const placed = els[at];
    if (placed?.type === "text") els[at] = { ...placed, runs: listRuns(placed.text, t) };
  };
  /** Poster hierarchy: the first sentence as a large statement, the rest smaller beneath it. */
  const posterBody = (b: Box, px: number, align: Align, valign: "top" | "middle" | undefined) => {
    const value = get("body");
    const first = /^[^]*?。/.exec(value)?.[0];
    const rest = first ? value.slice(first.length).trim() : "";
    const leadPx = Math.min(px * t.bodyScale * POSTER_LEAD_SCALE, POSTER_LEAD_MAX);
    if (!first || rest === "") {
      // One sentence: it is the statement.
      text(b, value, leadPx, t.headWeight, c.primary, align, { valign: valign ?? "top", shrink: true });
      return;
    }
    const leadHeight = Math.min(
      b.h * POSTER_LEAD_SHARE,
      wrappedHeight(fit(stripEmphasis(first), b.w, leadPx * growthOf(first, t)), leadPx, growthOf(first, t)) + 10
    );
    text(box(b.x, b.y, b.w, leadHeight), first, leadPx, t.headWeight, c.primary, align, { valign: "top", shrink: true });
    text(box(b.x, b.y + leadHeight + POSTER_GAP, b.w, b.h - leadHeight - POSTER_GAP), rest, px * t.bodyScale * POSTER_REST_SCALE, t.bodyWeight, c.ink, align, { valign: "top", shrink: true });
  };
  const poster = t.hierarchy === "poster";
  const body = (b: Box, px: number, align: Align = l.bodyAlign, valign?: "top" | "middle") =>
    listItems(get("body")) !== null
      ? listBody(b, px, listItems(get("body"))!)
      : dense
        ? text(
            { ...b, h: Math.min(b.h + DENSE_EXTRA_HEIGHT, DENSE_BOTTOM - b.y) },
            sentencePerLine(get("body")),
            px * t.bodyScale * DENSE_BODY_SCALE,
            t.bodyWeight,
            c.ink,
            "left",
            { valign: valign ?? "top", shrink: true }
          )
        : poster
          ? posterBody({ ...b, h: Math.min(b.h + POSTER_EXTRA_HEIGHT, DENSE_BOTTOM - b.y) }, px, align === "center" ? "left" : align, valign)
          : text(b, get("body"), px * t.bodyScale, t.bodyWeight, c.ink, align, { valign });
  switch (roleOf(structure, index) ?? "point") {
    case "cover": {
      if (image) {
        picture(box(CONTENT_X, 110, CONTENT_W, 500));
        text(box(CONTENT_X, 640, CONTENT_W, 280), get("title"), 100 * t.headScale, t.headWeight, c.primary, l.headAlign, { depth: true });
        pill(box(140, 960, 800, 120), get("sub"), 56 * t.bodyScale, t.bodyWeight);
      } else if (l.hugeCover) {
        // Poster cover: the title is as large as the panel allows.
        const area = box(CONTENT_X, 170, CONTENT_W, 650);
        text(area, get("title"), hugeCoverPx(get("title"), area, growthOf(get("title"), t)), t.headWeight, c.primary, l.headAlign, { depth: true });
        pill(box(140, 870, 800, 130), get("sub"), 56 * t.bodyScale, t.bodyWeight);
      } else {
        text(box(CONTENT_X, 300, CONTENT_W, 430), get("title"), 118 * t.headScale, t.headWeight, c.primary, l.headAlign, { depth: true });
        pill(box(140, 780, 800, 140), get("sub"), 56 * t.bodyScale, t.bodyWeight);
      }
      break;
    }
    case "empathy": {
      const panel = (b: Box, px: number) => {
        if (!l.bubble) {
          text(b, get("head"), px * t.headScale, t.headWeight, c.onBar, "center", { underline: t.underlineHeads, fill: c.bar, radius: Math.max(0, l.radius - 8), wrap: false });
          return;
        }
        // Thought bubble: white, rounded, with a tail of shrinking circles toward the speaker.
        // A bubble holds a sentence: it wraps (the bar holds a short label on one line) and shrinks to fit.
        text(b, get("head"), px * t.headScale * 0.8, t.headWeight, LIST_INK, "center", { fill: "#ffffff", radius: Math.max(40, l.radius), shrink: true });
        const tailX = b.x + 70;
        const tailY = b.y + b.h;
        els.push(
          { role: "decor", type: "shape", shape: "ellipse", box: box(tailX, tailY + 6, 46, 46), fill: "#ffffff" },
          { role: "decor", type: "shape", shape: "ellipse", box: box(tailX - 34, tailY + 50, 28, 28), fill: "#ffffff" },
          { role: "decor", type: "shape", shape: "ellipse", box: box(tailX - 56, tailY + 82, 16, 16), fill: "#ffffff" }
        );
      };
      if (image) {
        panel(box(CONTENT_X, 130, CONTENT_W, 200), 96);
        picture(box(CONTENT_X, 350, CONTENT_W, 290));
        body(box(CONTENT_X, 670, CONTENT_W, 450), IMAGE_PAGE_BODY_PX);
      } else {
        panel(box(CONTENT_X, 250, CONTENT_W, 240), 110);
        body(box(CONTENT_X, 540, CONTENT_W, 420), 44);
      }
      break;
    }
    case "pick": {
      if (image) {
        pill(box(250, 130, 580, 120), get("label"), 70, 800);
        head(box(CONTENT_X, 270, CONTENT_W, 160), get("head"), 100, c.primary, l.headAlign);
        picture(box(CONTENT_X, 450, CONTENT_W, 260));
        body(box(CONTENT_X, 735, CONTENT_W, 390), IMAGE_PAGE_BODY_PX);
      } else {
        pill(box(250, 160, 580, 130), get("label"), 70, 800);
        head(box(CONTENT_X, 330, CONTENT_W, 220), get("head"), 110, c.primary, l.headAlign);
        body(box(CONTENT_X, 600, CONTENT_W, 400), 44);
      }
      break;
    }
    case "cta": {
      if (image) {
        picture(box(CONTENT_X, 130, CONTENT_W, 380));
        head(box(CONTENT_X, 540, CONTENT_W, 220), get("head"), 100, c.primary, l.headAlign);
        pill(box(190, 800, 700, 150), get("cta"), 88 * t.headScale, t.headWeight);
      } else {
        head(box(CONTENT_X, 380, CONTENT_W, 300), get("head"), 110, c.primary, l.headAlign);
        pill(box(190, 720, 700, 170), get("cta"), 88 * t.headScale, t.headWeight);
      }
      break;
    }
    default: {
      const num = (b: Box, px: number, color: string, align: Align) => text(b, get("num"), px * t.numScale, 800, color, align, { wrap: false, depth: true });
      if (l.structure === "split") {
        num(box(CONTENT_X, 130, 230, 300), 200, c.primary, l.numberAlign);
        els.push({ type: "shape", shape: "rect", box: box(350, 150, 10, 820), fill: c.accent });
        head(box(385, 140, 585, 230), get("head"), 96, c.primary, "left");
        if (image) {
          body(box(385, 390, 585, 380), IMAGE_PAGE_BODY_PX - 6, "left", "top");
          picture(box(385, 790, 585, 330));
        } else {
          body(box(385, 410, 585, 600), 44, "left", "top");
        }
      } else if (l.structure === "banner") {
        els.push({ type: "shape", shape: "roundRect", box: box(CONTENT_X, 110, CONTENT_W, 290), radius: Math.max(0, l.radius - 8), fill: c.accent });
        num(box(140, 120, 200, 270), 190, c.onAccent, l.numberAlign);
        head(box(360, 130, 580, 250), get("head"), 100, c.onAccent, "left");
        if (image) {
          body(box(CONTENT_X, 430, CONTENT_W, 360), IMAGE_PAGE_BODY_PX, l.bodyAlign, "top");
          picture(box(CONTENT_X, 810, CONTENT_W, 310));
        } else {
          body(box(CONTENT_X, 450, CONTENT_W, 560), 46, l.bodyAlign, "top");
        }
      } else if (image) {
        // Compact number and heading so the body keeps a readable size next to the picture.
        num(box(CONTENT_X, 80, CONTENT_W, 190), 150, c.primary, l.numberAlign);
        text(box(CONTENT_X, 280, CONTENT_W, 130), get("head"), 90 * t.headScale, t.headWeight, c.onAccent, "center", { underline: t.underlineHeads, fill: c.accent, radius: 65, wrap: false, depth: true });
        body(box(CONTENT_X, 430, CONTENT_W, 340), IMAGE_PAGE_BODY_PX);
        picture(box(CONTENT_X, 800, CONTENT_W, 320));
      } else if (poster) {
        // Compact top (smaller number and heading) so the statement and its support get the panel.
        num(box(CONTENT_X, 90, CONTENT_W, 200), 170, c.primary, l.numberAlign);
        text(box(CONTENT_X, 300, CONTENT_W, 150), get("head"), 96 * t.headScale, t.headWeight, c.onAccent, "center", { underline: t.underlineHeads, fill: c.accent, radius: 75, wrap: false });
        body(box(CONTENT_X, 490, CONTENT_W, 520), 46);
      } else if (dense) {
        // Compact top (smaller number and heading) so the body gets most of the panel.
        num(box(CONTENT_X, 90, CONTENT_W, 200), 170, c.primary, l.numberAlign);
        text(box(CONTENT_X, 310, CONTENT_W, 140), get("head"), 90 * t.headScale, t.headWeight, c.onAccent, "center", { underline: t.underlineHeads, fill: c.accent, radius: 70, wrap: false });
        body(box(CONTENT_X, 490, CONTENT_W, 480), 44);
      } else {
        num(box(CONTENT_X, 110, CONTENT_W, 330), 270, c.primary, l.numberAlign);
        text(box(CONTENT_X, 470, CONTENT_W, 190), get("head"), 110 * t.headScale, t.headWeight, c.onAccent, "center", { underline: t.underlineHeads, fill: c.accent, radius: 95, wrap: false });
        body(box(CONTENT_X, 700, CONTENT_W, 330), 44);
      }
    }
  }
  return els;
}

/** `a` mixed with `b` by `share` (0-1) in sRGB. */
function mixColors(a: string, b: string, share: number): string {
  const channels = (color: string) => {
    const digits = color.replace("#", "");
    const full = digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits;
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  };
  const [x, y] = [channels(a), channels(b)];
  return `#${x.map((v, i) => Math.round(v * (1 - share) + y[i]! * share).toString(16).padStart(2, "0")).join("")}`;
}

/** Point pages: the point number, huge and barely visible, behind the content. */
function ghostNumber(input: LayoutInput, role: SlideRole | null): LayoutEl[] {
  const { spec, fields, index } = input;
  const number = fields[`s${index}_num`];
  if (!spec.layout.ghostNumber || role !== "point" || !number) return [];
  const surface = spec.layout.frame === "none" ? spec.theme.bg : spec.theme.card;
  return [
    { role: "decor", type: "text", box: box(300, 150, 700, 900), text: number, px: 700, weight: 900, color: mixColors(surface, spec.theme.primary, 0.13), align: "right" }
  ];
}

/** Small parts in the corners: cover tag and swipe cue, and the title tab of content pages. */
function cornerParts(input: LayoutInput, structure: readonly SlideRole[]): LayoutEl[] {
  const { spec, handle, title } = input;
  const role = roleOf(structure, input.index);
  const c = spec.theme;
  const parts: LayoutEl[] = [];
  if (role === "cover" && spec.layout.coverTag && handle) {
    parts.push({ role: "decor", type: "text", box: box(90, 70, 520, 84), text: handle, px: 40, weight: 800, color: c.onAccent, align: "center", fill: c.accent, radius: 42 });
  }
  if (role === "cover" && spec.layout.swipeCue) {
    parts.push({ role: "decor", type: "text", box: box(640, 1090, 340, 80), text: "スワイプ ▶", px: 46, weight: 800, color: c.ink, align: "right" });
  }
  if (role !== "cover" && spec.layout.titleTab && title) {
    const label = Array.from(title).slice(0, 16).join("");
    parts.push({ role: "decor", type: "text", box: box(40, 56, 600, 84), text: label, px: 34, weight: 800, color: c.onBar, align: "left", fill: c.bar, radius: 0 });
  }
  return parts;
}

/** All elements of one slide in paint order (artwork or decoration, frame, content, bottom bar). */
export function layoutSlide(raw: LayoutInput): LayoutEl[] {
  const input = withRoleSpec(raw);
  const structure = input.structure ?? DEFAULT_STRUCTURE;
  const artwork = backgroundOf(input, structure);
  return [
    ...(artwork ? [artwork] : decor(input.spec)),
    ...frame(input.spec, artwork !== null),
    ...(input.texture && !artwork && input.spec.layout.texture !== "none"
      ? [{ role: "texture" as const, type: "image" as const, box: box(0, 0, SLIDE_WIDTH, SLIDE_HEIGHT), src: input.texture, fit: "cover" as const }]
      : []),
    ...ghostNumber(input, roleOf(structure, input.index)),
    ...characterEl(input.character, roleOf(structure, input.index)),
    ...content(input),
    ...cornerParts(input, structure),
    ...bar(input.spec, input.index, input.handle, structure.length)
  ];
}

/** The same input with the design this page's role is drawn with (the base design plus that role's overrides). */
export function withRoleSpec(input: LayoutInput): LayoutInput {
  const role = roleOf(input.structure ?? DEFAULT_STRUCTURE, input.index);
  return { ...input, spec: specForRole(input.spec, role) };
}

/** Full-page artwork for this page's role: the post's chosen variant, mirrored/cropped as the post's design says. */
function backgroundOf(input: LayoutInput, structure: readonly SlideRole[]): LayoutEl | null {
  const variants = input.backgrounds?.[roleOf(structure, input.index) ?? "point"];
  if (!variants || variants.length === 0) return null;
  const { bgVariant, bgFlip, bgOffset } = input.spec.layout;
  return {
    role: "background", type: "image", box: box(0, 0, SLIDE_WIDTH, SLIDE_HEIGHT),
    src: variants[bgVariant % variants.length]!, fit: "cover", flip: bgFlip, focusY: bgOffset
  };
}
