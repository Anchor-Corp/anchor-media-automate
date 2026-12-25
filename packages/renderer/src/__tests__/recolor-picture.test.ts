import { decode, encode } from "fast-png";
import { describe, expect, it } from "vitest";
import { buildRecolorPrompt } from "../ai-page";
import { recolorSpec } from "../recolor";
import { canRecolorPicture, pictureColorChanges, recolorPicture, type ColorChange } from "../recolor-picture";
import { designSpecSchema } from "../spec";

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const mix = (a: string, b: string, share: number): Rgb => rgb(a).map((value, i) => Math.round(value * share + rgb(b)[i]! * (1 - share))) as Rgb;

/** Recolor a picture made of stripes, 40 px wide each; returns the new color of every stripe. */
function stripes(colors: readonly Rgb[], changes: readonly ColorChange[], channels: 3 | 4 = 3): Rgb[] {
  const [width, height] = [colors.length * 40, 40];
  const data = new Uint8Array(width * height * channels).fill(200);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(colors[Math.floor(x / 40)]!, (y * width + x) * channels);
  const out = decode(recolorPicture(encode({ width, height, data, channels, depth: 8 }), changes));
  expect([out.width, out.height, out.channels]).toEqual([width, height, channels]);
  if (channels === 4) expect(out.data[3]).toBe(200);
  return colors.map((_, i) => [...out.data.slice((i * 40 + 20) * channels, (i * 40 + 20) * channels + 3)] as Rgb);
}
const near = (got: Rgb, want: Rgb, tolerance = 6) => expect(Math.max(...got.map((value, i) => Math.abs(value - want[i]!))), `${got} vs ${want}`).toBeLessThanOrEqual(tolerance);

const PURPLE = "#5b45d8";
const PALETTE: ColorChange[] = [
  { from: PURPLE, to: "#1f8f5f" },
  { from: "#eeeef5", to: "#e6f5dc" },
  { from: "#f0005f", to: "#f0005f" },
  { from: "#264a7c", to: "#264a7c" },
  { from: "#ffffff", to: "#ffffff" }
];

describe("recolorPicture", () => {
  it("replaces changed colors, the pale page color included, and keeps the others", () => {
    const [primary, paper, accent, ink, white] = stripes(["#5b45d8", "#eeeef5", "#f0005f", "#264a7c", "#ffffff"].map(rgb), PALETTE);
    near(primary!, rgb("#1f8f5f"));
    near(paper!, rgb("#e6f5dc"));
    near(accent!, rgb("#f0005f"));
    near(ink!, rgb("#264a7c"), 12);
    near(white!, rgb("#ffffff"));
  });

  it("brings a color that was drawn a little off to the exact new color", () => {
    near(stripes([rgb("#6450cf"), rgb("#ffffff")], PALETTE)[0]!, rgb("#1f8f5f"));
  });

  it("moves tints and soft edges by their share of the color", () => {
    const tint = stripes([rgb(PURPLE), rgb(PURPLE), mix(PURPLE, "#ffffff", 0.4), rgb("#ffffff")], PALETTE)[2]!;
    expect(tint[1]).toBeGreaterThan(tint[0]);
    expect(tint[1]).toBeGreaterThan(tint[2]);
    expect(tint[1]).toBeGreaterThan(180);
  });

  it("is not held back by a similar color the design names but the page does not show", () => {
    const navy = [{ from: "#1f3f74", to: "#e84a8a" }, { from: "#0b2c53", to: "#0b2c53" }];
    const shade = stripes([rgb("#1f3f74"), rgb("#1f3f74"), rgb("#17305a"), rgb("#ffffff")], navy)[2]!;
    expect(shade[0]).toBeGreaterThan(shade[2]);
  });

  it("leaves skin, emoji yellow, black and transparency alone", () => {
    const natural = ["#fbdcc4", "#ffc83d", "#101010"].map(rgb);
    stripes(natural, PALETTE, 4).forEach((got, i) => near(got, natural[i]!, 4));
  });

  it("refuses what is no PNG", () => {
    expect(() => recolorPicture(new Uint8Array([1, 2, 3]), PALETTE)).toThrow();
  });
});

describe("pictureColorChanges", () => {
  const before = designSpecSchema.parse({ theme: { bg: "#eeeef5", primary: PURPLE, accent: "#f0005f", bar: PURPLE }, roles: { cover: { theme: { bg: "#101040" } } } });
  const after = recolorSpec(before, { primary: "#1f8f5f", bar: "#1f8f5f" });

  it("lists changes and the colors that stay, each color once, with the page's own colors", () => {
    const changes = pictureColorChanges(before, after, "cover");
    expect(changes).toContainEqual({ from: PURPLE, to: "#1f8f5f" });
    expect(changes).toContainEqual({ from: "#f0005f", to: "#f0005f" });
    expect(changes.some(({ from }) => from === "#eeeef5")).toBe(false);
    expect(new Set(changes.map(({ from }) => from)).size).toBe(changes.length);
  });

  it("leaves a page that swaps light and dark to the image model", () => {
    expect(canRecolorPicture(before, after, "point")).toBe(true);
    expect(canRecolorPicture(before, recolorSpec(before, { bg: "#1c2333" }), "point")).toBe(false);
  });

  it("tells the image model to change nothing but the listed colors", () => {
    const prompt = buildRecolorPrompt(pictureColorChanges(before, after, "point"), ["自己分析"]);
    expect(prompt).toContain(`${PURPLE} becomes #1f8f5f`);
    expect(prompt).toContain("「自己分析」");
    expect(prompt).not.toContain("ILLUSTRATION");
  });
});
