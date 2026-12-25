import { decode, encode } from "fast-png";
import type { SlideRole } from "@ama/shared";
import { THEME_COLOR_KEYS, TYPE_COLOR_KEYS, toLongHex } from "./recolor";
import type { DesignSpec } from "./spec";

/**
 * Change the colors of a finished page picture, pixel by pixel. Layout, text and drawings stay exactly as they are,
 * and every page gets the same colors, which an image model redrawing the pages cannot promise.
 *
 * Each pixel is read as some amount of one palette color over a neutral (paper, white, black): soft edges, tints and
 * shadows are such mixtures. Both parts then move to their new color by that amount. Colors are compared in OKLab,
 * where equal distances look equally different.
 */

export interface ColorChange {
  from: string;
  to: string;
}

type Lab = readonly [number, number, number];

interface Anchor {
  from: Lab;
  to: Lab;
  chroma: number;
  hue: number;
}

/** Below this OKLab chroma a palette color counts as a neutral. */
const NEUTRAL_CHROMA = 0.045;
/** Hue distance (degrees) up to which a pixel fully counts as a palette color, and from which not at all. */
const HUE_FULL = 24;
const HUE_NONE = 44;
/** A drawn color may be this far from the color the design names, and still be that color. */
const SNAP_CHROMATIC = 0.13;
const SNAP_NEUTRAL = 0.06;
/** Share of the picture an area needs to count as a drawn palette color. */
const SNAP_MIN_SHARE = 0.002;
/** Pixels this close to the drawn page or card color are that color, even when its pale tint has the hue of another one. */
const PAPER_REACH = 0.02;
/** Skin tones are never repainted. */
const SKIN = { hueMin: 38, hueMax: 82, chromaMax: 0.1, lightMin: 0.72 } as const;

const LINEAR = Float64Array.from({ length: 256 }, (_, value) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function toLab(r: number, g: number, b: number): Lab {
  const [lr, lg, lb] = [LINEAR[r]!, LINEAR[g]!, LINEAR[b]!];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function toByte(linear: number): number {
  const c = linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
}

function toRgb(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [toByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), toByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), toByte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}

function labOf(color: string): Lab {
  const hex = toLongHex(color);
  return toLab(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16));
}

const distance = (p: Lab, q: Lab): number => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const hueOf = (lab: Lab): number => (Math.atan2(lab[2], lab[1]) * 180) / Math.PI;
const hueApart = (a: number, b: number): number => {
  const apart = Math.abs(a - b) % 360;
  return Math.min(apart, 360 - apart);
};
const anchorOf = (from: Lab, to: Lab): Anchor => ({ from, to, chroma: Math.hypot(from[1], from[2]), hue: hueOf(from) });

/**
 * Every color a page of this role is drawn in, with what it becomes. Colors that stay are listed too: they keep their
 * own shades from following a similar color that changes.
 */
export function pictureColorChanges(before: DesignSpec, after: DesignSpec, role: SlideRole | null): ColorChange[] {
  const colorsOf = (spec: DesignSpec): string[] => {
    const patch = role ? spec.roles[role] : undefined;
    const theme = { ...spec.theme, ...patch?.theme };
    const type = { ...spec.type, ...patch?.type } as Record<string, unknown>;
    return [...THEME_COLOR_KEYS.map((key) => theme[key]), ...TYPE_COLOR_KEYS.map((key) => (typeof type[key] === "string" ? (type[key] as string) : ""))];
  };
  const [old, next] = [colorsOf(before), colorsOf(after)];
  const pairs = old.flatMap((from, index) => (from && next[index] ? [{ from: toLongHex(from), to: toLongHex(next[index]!) }] : []));
  // One color used for two things can only become one color: the change wins over "stays".
  const ordered = [...pairs.filter(({ from, to }) => from !== to), ...pairs.filter(({ from, to }) => from === to)];
  return ordered.filter((pair, index) => ordered.findIndex((other) => other.from === pair.from) === index);
}

/** Lightness (OKLab) a page or card may gain or lose; beyond it light and dark swap places. */
const MAX_PAPER_SHIFT = 0.3;

/**
 * Whether a page can be recolored in place. A light page turned dark (or the reverse) cannot: its white outlines,
 * shadows and drawings would have to change roles, not colors.
 */
export function canRecolorPicture(before: DesignSpec, after: DesignSpec, role: SlideRole | null): boolean {
  const themeOf = (spec: DesignSpec) => ({ ...spec.theme, ...(role ? spec.roles[role]?.theme : undefined) });
  const [old, next] = [themeOf(before), themeOf(after)];
  return (["bg", "card"] as const).every((key) => Math.abs(labOf(old[key])[0] - labOf(next[key])[0]) <= MAX_PAPER_SHIFT);
}

/**
 * The image model draws a palette color only roughly: take the color really used near it, if there is one. A color that
 * stays and is not on this page is left out, or it would hold back the shades of a similar color that changes.
 */
function snapToDrawn(anchors: readonly Anchor[], pixels: readonly Lab[]): Anchor[] {
  const bins = anchors.map(() => new Map<string, { count: number; sum: [number, number, number] }>());
  for (const pixel of pixels) {
    let best = -1;
    let bestDistance = Infinity;
    anchors.forEach((anchor, index) => {
      const apart = distance(pixel, anchor.from);
      if (apart < bestDistance) [best, bestDistance] = [index, apart];
    });
    const anchor = anchors[best];
    if (!anchor || bestDistance > (anchor.chroma < NEUTRAL_CHROMA ? SNAP_NEUTRAL : SNAP_CHROMATIC)) continue;
    const key = pixel.map((value) => Math.round(value / 0.02)).join();
    const bin = bins[best]!.get(key) ?? { count: 0, sum: [0, 0, 0] };
    bins[best]!.set(key, { count: bin.count + 1, sum: [bin.sum[0] + pixel[0], bin.sum[1] + pixel[1], bin.sum[2] + pixel[2]] });
  }
  return anchors.flatMap((anchor, index) => {
    const stays = distance(anchor.from, anchor.to) === 0;
    const top = [...bins[index]!.values()].sort((a, b) => b.count - a.count)[0];
    if (!top || top.count < pixels.length * SNAP_MIN_SHARE) return stays ? [] : [anchor];
    const drawn: Lab = [top.sum[0] / top.count, top.sum[1] / top.count, top.sum[2] / top.count];
    return [anchorOf(drawn, stays ? drawn : anchor.to)];
  });
}

const isSkin = (L: number, chroma: number, hue: number): boolean => L > SKIN.lightMin && chroma > 0.02 && chroma < SKIN.chromaMax && hue > SKIN.hueMin && hue < SKIN.hueMax;

/** What one color becomes. */
function repaint(pixel: Lab, colors: readonly Anchor[], neutrals: readonly Anchor[]): Lab {
  const [L, a, b] = pixel;
  const chroma = Math.hypot(a, b);
  const hue = hueOf(pixel);
  if (isSkin(L, chroma, hue)) return pixel;

  // The palette color this pixel is made of. With two of a similar hue, the one that explains it with a neutral wins.
  let total = 0;
  let amount = 0;
  const shift: [number, number, number] = [0, 0, 0];
  const base: [number, number, number] = [0, 0, 0];
  let nearest = 180;
  for (const anchor of colors) {
    const apart = hueApart(hue, anchor.hue);
    nearest = Math.min(nearest, apart);
    const share = Math.min(1.2, chroma / anchor.chroma);
    const rest = 1 - Math.min(1, share);
    const over = Math.max(0, chroma / anchor.chroma - 1) * 1.5;
    const under = rest > 0.02 ? (L - share * anchor.from[0]) / rest : 1;
    const odd = Math.min(...neutrals.map((neutral) => Math.abs(neutral.from[0] - under))) * rest;
    const light = rest <= 0.02 ? Math.abs(L - anchor.from[0]) : 0;
    const weight = Math.exp(-((apart / 13) ** 2) - over ** 2 - (odd / 0.1) ** 2 - (light / 0.15) ** 2) + 1e-12;
    total += weight;
    amount += weight * share;
    for (const i of [0, 1, 2] as const) {
      shift[i] += weight * share * (anchor.to[i] - anchor.from[i]);
      base[i] += weight * share * anchor.from[i];
    }
  }
  const belongs = colors.length === 0 ? 0 : Math.max(0, Math.min(1, (HUE_NONE - nearest) / (HUE_NONE - HUE_FULL)));
  const share = total > 0 ? Math.min(1, amount / total) : 0;
  const rest = 1 - share * belongs;

  // What is left of the pixel without that color is paper, white or black.
  const moved: [number, number, number] = [0, 0, 0];
  if (rest > 0.02) {
    const under: Lab = [0, 1, 2].map((i) => (pixel[i as 0 | 1 | 2] - (belongs * base[i as 0 | 1 | 2]) / (total || 1)) / rest) as unknown as Lab;
    // A strong color outside the palette (an emoji) is no neutral, so it does not follow one.
    const gray = Math.max(0, 1 - Math.max(0, Math.hypot(under[1], under[2]) - NEUTRAL_CHROMA) / NEUTRAL_CHROMA);
    let sum = 0;
    for (const neutral of neutrals) {
      const weight = 1 / (distance(under, neutral.from) ** 2 + 1e-6);
      sum += weight;
      for (const i of [0, 1, 2] as const) moved[i] += weight * (neutral.to[i] - neutral.from[i]);
    }
    for (const i of [0, 1, 2] as const) moved[i] = (moved[i] / (sum || 1)) * rest * gray;
  }
  const mixed = [0, 1, 2].map((i) => (belongs * shift[i as 0 | 1 | 2]) / (total || 1) + moved[i as 0 | 1 | 2]);
  const paper = neutrals.reduce((best, neutral) => (distance(pixel, neutral.from) < distance(pixel, best.from) ? neutral : best), neutrals[0]!);
  const isPaper = Math.exp(-((distance(pixel, paper.from) / PAPER_REACH) ** 2));
  return [0, 1, 2].map((i) => pixel[i as 0 | 1 | 2] + isPaper * (paper.to[i as 0 | 1 | 2] - paper.from[i as 0 | 1 | 2]) + (1 - isPaper) * mixed[i]!) as unknown as Lab;
}

/** Colors two palette entries may differ by and still be one color on the page. */
const SAME_COLOR = 0.02;

/** The PNG with its colors changed. Throws when it is not an 8 bit RGB(A) PNG. */
export function recolorPicture(png: Uint8Array, changes: readonly ColorChange[]): Uint8Array {
  const image = decode(png);
  const { width, height, channels, data } = image;
  if (image.depth !== 8 || (channels !== 3 && channels !== 4)) throw new Error("Only 8 bit RGB pictures can be recolored");

  const named = changes.map(({ from, to }) => anchorOf(labOf(from), labOf(to)));
  const distinct = named.filter((anchor, index) => named.findIndex((other) => distance(other.from, anchor.from) < SAME_COLOR) === index);
  const step = Math.max(1, Math.floor((width * height) / 60_000));
  const sample: Lab[] = [];
  for (let at = 0; at < width * height; at += step) sample.push(toLab(data[at * channels]!, data[at * channels + 1]!, data[at * channels + 2]!));
  const drawn = snapToDrawn(distinct, sample);

  const colors = drawn.filter((anchor) => anchor.chroma >= NEUTRAL_CHROMA);
  const own = drawn.filter((anchor) => anchor.chroma < NEUTRAL_CHROMA);
  // Plain white and black stay, unless the page itself is white or black and changes.
  const fixed = [labOf("#ffffff"), labOf("#000000")].filter((lab) => own.every((anchor) => distance(anchor.from, lab) > SAME_COLOR)).map((lab) => anchorOf(lab, lab));
  const neutrals = [...own, ...fixed];

  const out = new Uint8Array(data.length);
  const known = new Map<number, readonly [number, number, number]>();
  for (let at = 0; at < data.length; at += channels) {
    const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!];
    const key = (r << 16) | (g << 8) | b;
    let next = known.get(key);
    if (!next) {
      next = toRgb(...repaint(toLab(r, g, b), colors, neutrals));
      known.set(key, next);
    }
    out[at] = next[0];
    out[at + 1] = next[1];
    out[at + 2] = next[2];
    if (channels === 4) out[at + 3] = data[at + 3]!;
  }
  return encode({ width, height, data: out, channels, depth: 8 });
}
