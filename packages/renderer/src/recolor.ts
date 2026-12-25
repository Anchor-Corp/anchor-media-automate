import { z } from "zod";
import type { DesignSpec, RolePatch } from "./spec";

/** Change the colors of a design by hand, keeping everything else about it. */

const hexColor = z.string().regex(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i, "hex color like #1a2b3c");

/** The theme colors the owner can pick. */
export const THEME_COLOR_KEYS = ["bg", "card", "ink", "primary", "accent", "bar"] as const;
export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];

export const themeColorsSchema = z
  .object({
    bg: hexColor,
    card: hexColor,
    ink: hexColor,
    primary: hexColor,
    accent: hexColor,
    bar: hexColor,
    accentAlternates: z.array(hexColor).max(4)
  })
  .partial()
  .refine((colors) => Object.values(colors).some((value) => value !== undefined), "Nothing to change");
export type ThemeColors = z.infer<typeof themeColorsSchema>;

/** Hues closer than this (degrees) count as shades of the same color. */
const SAME_HUE_DEGREES = 40;
/** Below this chroma (0-1) a color is a neutral: white, gray or black, or so close that its hue means nothing. */
const NEUTRAL_CHROMA = 0.03;

interface Hsl {
  h: number;
  s: number;
  l: number;
  chroma: number;
}

/** `#rrggbb`, lower case (color inputs accept nothing else). */
export function toLongHex(color: string): string {
  const digits = color.replace("#", "").toLowerCase();
  return `#${digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits}`;
}

function toHsl(color: string): Hsl {
  const hex = toLongHex(color);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const chroma = max - Math.min(r, g, b);
  const l = max - chroma / 2;
  if (chroma === 0) return { h: 0, s: 0, l, chroma };
  const sector = max === r ? (g - b) / chroma : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return { h: (sector * 60 + 360) % 360, s: chroma / (1 - Math.abs(2 * l - 1)), l, chroma };
}

function fromHsl(h: number, s: number, l: number): string {
  const reach = s * Math.min(l, 1 - l);
  const channel = (n: number): string => {
    const k = (n + h / 30) % 12;
    const value = l - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/**
 * What `color` becomes when `from` is changed to `to`: the color itself is replaced, a lighter or darker
 * shade of it moves to the new hue at its own lightness, and anything else (other hues, neutrals) stays.
 */
export function shiftColor(color: string, from: string, to: string): string {
  if (toLongHex(color) === toLongHex(from)) return toLongHex(to);
  const [own, source, target] = [toHsl(color), toHsl(from), toHsl(to)];
  if (own.chroma < NEUTRAL_CHROMA || source.chroma < NEUTRAL_CHROMA) return color;
  const apart = Math.abs(own.h - source.h);
  if (Math.min(apart, 360 - apart) > SAME_HUE_DEGREES) return color;
  return fromHsl(target.h, Math.min(1, own.s * (target.s / source.s)), own.l);
}

/** Colors of the text effects, which follow whichever theme color they are a shade of. */
export const TYPE_COLOR_KEYS = ["emphasisColor", "boxFill", "boxInk", "depthColor", "depthAccent"] as const;

/**
 * The design with the owner's colors. Page overrides (a cover with its own background) and text effects
 * hold colors too, so they follow the change. Never mutates `spec`.
 */
export function recolorSpec(spec: DesignSpec, colors: ThemeColors): DesignSpec {
  const changes = THEME_COLOR_KEYS.flatMap((key) => {
    const to = colors[key];
    return to !== undefined && toLongHex(to) !== toLongHex(spec.theme[key]) ? [{ key, from: spec.theme[key], to }] : [];
  });
  const unchanged = new Set(THEME_COLOR_KEYS.filter((key) => !changes.some((change) => change.key === key)).map((key) => toLongHex(spec.theme[key])));
  /**
   * The exact color wins over a shade of it. A color shared with a theme color that was kept stays, and shades
   * never follow a page or card color: those are often tints so pale that their hue matches unrelated colors.
   */
  const follow = (color: string): string => {
    const exact = changes.find(({ from }) => toLongHex(from) === toLongHex(color));
    if (!exact && unchanged.has(toLongHex(color))) return color;
    const change = exact ?? changes.find(({ key, from, to }) => key !== "bg" && key !== "card" && shiftColor(color, from, to) !== color);
    return change ? shiftColor(color, change.from, change.to) : color;
  };
  const followIn = <T extends object>(section: T, keys: readonly string[]): T =>
    Object.fromEntries(Object.entries(section).map(([key, value]) => [key, keys.includes(key) && typeof value === "string" ? follow(value) : value])) as T;
  /** A page's own background follows the change of the background, not of another color. */
  const followTheme = (theme: NonNullable<RolePatch["theme"]>): NonNullable<RolePatch["theme"]> =>
    Object.fromEntries(
      Object.entries(theme).map(([key, value]) => {
        const change = changes.find((entry) => entry.key === key);
        if (typeof value !== "string") return [key, value];
        const own = change ? shiftColor(value, change.from, change.to) : value;
        return [key, own === value ? follow(value) : own];
      })
    );

  const roles = Object.fromEntries(
    Object.entries(spec.roles).map(([role, patch]) => [
      role,
      {
        ...patch,
        ...(patch?.theme ? { theme: followTheme(patch.theme) } : {}),
        ...(patch?.type ? { type: followIn(patch.type, TYPE_COLOR_KEYS) } : {})
      }
    ])
  ) as DesignSpec["roles"];

  return {
    ...spec,
    theme: { ...spec.theme, ...colors, ownerColors: true },
    type: followIn(spec.type, TYPE_COLOR_KEYS),
    roles
  };
}
