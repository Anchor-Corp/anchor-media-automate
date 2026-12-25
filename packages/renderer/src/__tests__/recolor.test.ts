import { describe, expect, it } from "vitest";
import { buildAiPagePrompt } from "../ai-page";
import { recolorSpec, shiftColor, themeColorsSchema } from "../recolor";
import { applySpecPatch, DEFAULT_DESIGN_SPEC, designSpecSchema } from "../spec";
import { varySpec } from "../vary";

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const isPinkish = (hex: string) => {
  const [r, g, b] = channels(hex);
  return r > g && r > b;
};

describe("shiftColor", () => {
  it("replaces the color itself exactly, whatever its notation", () => {
    expect(shiftColor("#1A4BC4", "#1a4bc4", "#e84a8a")).toBe("#e84a8a");
    expect(shiftColor("#00f", "#0000ff", "#e84a8a")).toBe("#e84a8a");
  });

  it("moves shades of the same hue and keeps them light or dark", () => {
    const pale = shiftColor("#e8eefc", "#1a4bc4", "#e84a8a");
    expect(isPinkish(pale)).toBe(true);
    expect(Math.min(...channels(pale))).toBeGreaterThan(220);
  });

  it("leaves other hues and neutrals alone", () => {
    expect(shiftColor("#d0604f", "#1a4bc4", "#e84a8a")).toBe("#d0604f");
    expect(shiftColor("#ffffff", "#1a4bc4", "#e84a8a")).toBe("#ffffff");
    expect(shiftColor("#1a4bc4", "#ffffff", "#e84a8a")).toBe("#1a4bc4");
  });
});

describe("recolorSpec", () => {
  const base = applySpecPatch(DEFAULT_DESIGN_SPEC, {
    theme: { primary: "#1a4bc4", bar: "#1a4bc4", accent: "#d0604f" },
    type: { depthColor: "#0f2c75", emphasisColor: "#d0604f" },
    roles: { cover: { theme: { primary: "#1a4bc4", bg: "#123a9c" }, layout: { hugeCover: true } } }
  });

  it("applies the chosen colors, follows them on the page overrides, and marks them as the owner's", () => {
    const next = recolorSpec(base, { primary: "#e84a8a", bg: "#fff0f6" });
    expect(next.theme).toMatchObject({ primary: "#e84a8a", bg: "#fff0f6", bar: "#1a4bc4", accent: "#d0604f", ownerColors: true });
    expect(next.roles.cover?.theme?.primary).toBe("#e84a8a");
    expect(next.roles.cover?.layout).toEqual({ hugeCover: true });
    expect(isPinkish(next.type.depthColor)).toBe(true);
    expect(next.type.emphasisColor).toBe("#d0604f");
  });

  it("does not mutate its input and stays a valid design through storage and per-post variation", () => {
    const before = JSON.stringify(base);
    const next = recolorSpec(base, { primary: "#e84a8a" });
    expect(JSON.stringify(base)).toBe(before);
    expect(varySpec(designSpecSchema.parse(JSON.parse(JSON.stringify(next))), "post").theme.ownerColors).toBe(true);
  });

  it("accepts only hex colors and needs at least one", () => {
    expect(themeColorsSchema.safeParse({ primary: "pink" }).success).toBe(false);
    expect(themeColorsSchema.safeParse({}).success).toBe(false);
  });
});

describe("AI page prompt with the owner's colors", () => {
  const input = { role: "cover" as const, page: 1, total: 6, texts: [{ name: "title", raw: "転職" }], styleReferences: 1, hasCharacter: false, hasPicture: false, approvedTemplate: true, guideline: "青系" };

  it("makes the palette win over the template, references and guideline", () => {
    const prompt = buildAiPagePrompt({ ...input, spec: recolorSpec(DEFAULT_DESIGN_SPEC, { primary: "#e84a8a" }) });
    expect(prompt).toContain("COLORS (mandatory");
    expect(prompt).toContain("#e84a8a");
    expect(prompt).not.toContain("keep its layout, frame, colors,");
  });

  it("is unchanged for a design whose colors were not picked by hand", () => {
    const prompt = buildAiPagePrompt({ ...input, spec: DEFAULT_DESIGN_SPEC });
    expect(prompt).not.toContain("COLORS (mandatory");
    expect(prompt).toContain("keep its layout, frame, colors,");
    expect(designSpecSchema.parse({}).theme).not.toHaveProperty("ownerColors");
  });
});
