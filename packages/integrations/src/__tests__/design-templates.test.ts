import { accountDesignSchema, addTemplate, applyTemplate, recolorLive, removeTemplate, renameTemplate, snapshotLive, updateTemplate, templateNotes, MAX_DESIGN_TEMPLATES } from "@ama/shared";
import { describe, expect, it } from "vitest";

const NOW = "2026-11-30T10:00:00.000Z";
const live = () => accountDesignSchema.parse({ spec: { theme: { bg: "#ffffff" } }, summary: "live" });

describe("recolorLive", () => {
  const pink = { theme: { bg: "#ffe0ee" } };
  const canva = { designId: "D1", editUrl: "https://www.canva.com/design/D1/edit", pages: [1], syncedAt: NOW };
  const inUse = () => {
    const two = addTemplate(addTemplate(live(), { name: "青", spec: { x: 1 }, guideline: "青系" }, "blue", NOW), { name: "緑", spec: { x: 2 } }, "green", NOW);
    return updateTemplate(applyTemplate(two, "blue", "backup", NOW)!, "blue", { canva }, NOW)!;
  };

  it("changes the template in use and the live design, and nothing else", () => {
    const before = inUse();
    const next = recolorLive(before, pink, true, NOW);
    expect(next.spec).toEqual(pink);
    expect(next.activeTemplateId).toBe("blue");
    expect(next.templates.map((template) => template.id)).toEqual(before.templates.map((template) => template.id));
    expect(next.templates.find((template) => template.id === "blue")).toMatchObject({ name: "青", guideline: "青系", spec: pink });
    expect(next.templates.filter((template) => template.id !== "blue")).toEqual(before.templates.filter((template) => template.id !== "blue"));
    expect(before.spec).toEqual({ x: 1 });
  });

  it("lets go of the Canva design in the old colors only when the pages were repainted", () => {
    const canvaOf = (repainted: boolean) => recolorLive(inUse(), pink, repainted, NOW).templates.find((template) => template.id === "blue")?.canva;
    expect(canvaOf(true)).toBeUndefined();
    expect(canvaOf(false)).toEqual(canva);
  });

  it("leaves every template alone when the live design is not the applied template", () => {
    const derivedAgain = { ...inUse(), spec: { x: 9 } };
    const next = recolorLive(derivedAgain, pink, true, NOW);
    expect(next.spec).toEqual(pink);
    expect(next.templates).toEqual(derivedAgain.templates);
  });

  it("works on a full template list and does not pile up its note", () => {
    let design = inUse();
    while (design.templates.length < MAX_DESIGN_TEMPLATES) design = addTemplate(design, { name: "t", spec: { n: design.templates.length } }, `t${design.templates.length}`, NOW);
    const once = recolorLive(design, pink, true, NOW);
    const twice = recolorLive(once, { x: 3 }, true, NOW);
    expect(twice.templates).toHaveLength(MAX_DESIGN_TEMPLATES);
    expect(twice.summary).toBe(once.summary);
    expect(twice.templates.find((template) => template.id === "blue")?.spec).toEqual({ x: 3 });
  });
});

describe("design templates", () => {
  it("adds a template without touching the live design or the input", () => {
    const design = live();
    const next = addTemplate(design, { name: "  試す  ", spec: { theme: { bg: "#000000" } } }, "t1", NOW);
    expect(design.templates).toHaveLength(0);
    expect(next.templates).toEqual([expect.objectContaining({ id: "t1", name: "試す", summary: "live" })]);
    expect(next.spec).toEqual(design.spec);
  });

  it("keeps the previous look as a template when applying another one", () => {
    const withOne = addTemplate(live(), { name: "B", spec: { theme: { bg: "#111111" } } }, "b", NOW);
    const applied = applyTemplate(withOne, "b", "backup", NOW)!;
    expect(applied.spec).toEqual({ theme: { bg: "#111111" } });
    expect(applied.activeTemplateId).toBe("b");
    const backup = applied.templates.find((template) => template.id === "backup");
    expect(backup?.spec).toEqual({ theme: { bg: "#ffffff" } });
  });

  it("does not duplicate a look that is already saved", () => {
    const saved = snapshotLive(live(), "A", "a", NOW)!;
    const other = addTemplate(saved, { name: "B", spec: { x: 1 } }, "b", NOW);
    const applied = applyTemplate(other, "b", "backup", NOW)!;
    expect(applied.templates.map((template) => template.id)).toEqual(["a", "b"]);
  });

  it("returns null for unknown templates and clears active on delete", () => {
    const withOne = addTemplate(live(), { name: "B", spec: { x: 1 } }, "b", NOW);
    expect(applyTemplate(withOne, "nope", "x", NOW)).toBeNull();
    expect(removeTemplate(withOne, "nope", NOW)).toBeNull();
    const applied = applyTemplate(withOne, "b", "backup", NOW)!;
    expect(removeTemplate(applied, "b", NOW)!.activeTemplateId).toBeNull();
    expect(renameTemplate(withOne, "b", " 新 ", NOW)!.templates[0]!.name).toBe("新");
  });

  it("refuses to go past the template limit", () => {
    let design = live();
    for (let i = 0; i < MAX_DESIGN_TEMPLATES; i++) design = addTemplate(design, { name: `t${i}`, spec: { i } }, `t${i}`, NOW);
    expect(() => addTemplate(design, { name: "x", spec: {} }, "x", NOW)).toThrow();
  });

  it("keeps the guideline a template was made with and lets it be edited later", () => {
    const made = addTemplate(live(), { name: "B", spec: { x: 1 }, guideline: "青系", referenceNote: "@a" }, "b", NOW);
    expect(made.templates[0]).toMatchObject({ guideline: "青系", referenceNote: "@a" });
    const edited = updateTemplate(made, "b", { guideline: " 赤系 ", name: " 新 " }, NOW)!;
    expect(edited.templates[0]).toMatchObject({ name: "新", guideline: "赤系", referenceNote: "@a" });
    expect(made.templates[0]!.guideline).toBe("青系");
    expect(updateTemplate(made, "nope", { name: "x" }, NOW)).toBeNull();
  });

  it("carries a new look of the applied template over to the live design", () => {
    const withOne = addTemplate(live(), { name: "B", spec: { x: 1 } }, "b", NOW);
    const applied = applyTemplate(withOne, "b", "backup", NOW)!;
    const edited = updateTemplate(applied, "b", { spec: { x: 2 }, summary: "new" }, NOW)!;
    expect(edited.spec).toEqual({ x: 2 });
    expect(edited.summary).toBe("new");
    const other = updateTemplate(withOne, "b", { spec: { x: 3 } }, NOW)!;
    expect(other.spec).toEqual(withOne.spec);
  });

  it("shows the notes a template was made with, and the account's for templates made before they were stored", () => {
    const design = accountDesignSchema.parse({ spec: { x: 1 }, guideline: "アカウントの指針", referenceNote: "@acct" });
    const own = addTemplate(design, { name: "A", spec: { x: 1 }, guideline: "青系", referenceNote: "@own" }, "a", NOW).templates[0]!;
    expect(templateNotes(own, design)).toEqual({ guideline: "青系", referenceNote: "@own" });
    const old = addTemplate(design, { name: "B", spec: { x: 2 } }, "b", NOW).templates[0]!;
    expect(templateNotes(old, design)).toEqual({ guideline: "アカウントの指針", referenceNote: "@acct" });
    const half = { ...old, guideline: "だけ" };
    expect(templateNotes(half, design)).toEqual({ guideline: "だけ", referenceNote: "@acct" });
  });

  it("keeps the Canva deck of a template through other edits and replaces it when pushed again", () => {
    const design = addTemplate(live(), { name: "A", spec: { x: 1 } }, "a", NOW);
    const first = { designId: "D1", editUrl: "https://www.canva.com/design/D1/edit", pages: [1, 3, 6], syncedAt: NOW };
    const linked = updateTemplate(design, "a", { canva: first }, NOW)!;
    expect(linked.templates[0]!.canva).toEqual(first);
    const renamed = updateTemplate(linked, "a", { name: "B" }, NOW)!;
    expect(renamed.templates[0]!.canva).toEqual(first);
    const second = { ...first, designId: "D2" };
    expect(updateTemplate(renamed, "a", { canva: second }, NOW)!.templates[0]!.canva?.designId).toBe("D2");
    expect(design.templates[0]!.canva).toBeUndefined();
  });

  it("marks the Canva deck as finalized with the time, keeping the link", () => {
    const design = addTemplate(live(), { name: "A", spec: { x: 1 } }, "a", NOW);
    const link = { designId: "D1", editUrl: "https://www.canva.com/design/D1/edit", pages: [1, 2], syncedAt: NOW };
    const linked = updateTemplate(design, "a", { canva: link }, NOW)!;
    expect(linked.templates[0]!.canva?.finalizedAt).toBeUndefined();
    const later = "2026-12-15T10:00:00.000Z";
    const finalized = updateTemplate(linked, "a", { canva: { ...link, finalizedAt: later } }, later)!;
    expect(finalized.templates[0]!.canva).toEqual({ ...link, finalizedAt: later });
  });
});

