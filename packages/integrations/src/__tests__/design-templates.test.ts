import { accountDesignSchema, addRecoloredVersion, addTemplate, applyTemplate, nextVersionName, removeTemplate, renameTemplate, snapshotLive, updateTemplate, templateNotes, MAX_DESIGN_TEMPLATES } from "@ama/shared";
import { describe, expect, it } from "vitest";

const NOW = "2026-11-30T10:00:00.000Z";
const live = () => accountDesignSchema.parse({ spec: { theme: { bg: "#ffffff" } }, summary: "live" });

describe("addRecoloredVersion", () => {
  const pink = { theme: { bg: "#ffe0ee" } };
  const ids = { templateId: "pink", backupId: "kept" };
  const inUse = () => applyTemplate(addTemplate(live(), { name: "青_ver 4", spec: { x: 1 }, guideline: "青系" }, "blue", NOW), "blue", "b0", NOW)!;

  it("adds the new colors as the next version, puts it in use and leaves the other templates alone", () => {
    const before = inUse();
    const next = addRecoloredVersion(before, pink, ids, NOW);
    expect(next.templates.slice(0, -1)).toEqual(before.templates);
    expect(next.templates.at(-1)).toMatchObject({ id: "pink", name: "青_ver 5", spec: pink, guideline: "青系" });
    expect(next).toMatchObject({ spec: pink, activeTemplateId: "pink" });
    expect(before.spec).toEqual({ x: 1 });
  });

  it("keeps the old look as a template when it was not saved yet", () => {
    const next = addRecoloredVersion(live(), pink, ids, NOW);
    expect(next.templates.map((template) => [template.id, template.name])).toEqual([["kept", `適用前 ${NOW.slice(0, 10)}`], ["pink", "デザイン ver2"]]);
    expect(next.templates[0]!.spec).toEqual(live().spec);
  });

  it("numbers on and does not pile up its note when colors are changed again", () => {
    const once = addRecoloredVersion(inUse(), pink, ids, NOW);
    const twice = addRecoloredVersion(once, { x: 3 }, { templateId: "p2", backupId: "b2" }, NOW);
    expect(twice.templates.at(-1)!.name).toBe("青_ver 6");
    expect(twice.summary).toBe(once.summary);
  });

  it("refuses when there is no room for the new version and the old look", () => {
    const filled = (design: ReturnType<typeof live>, count: number) => {
      let next = design;
      while (next.templates.length < count) next = addTemplate(next, { name: "t", spec: { n: next.templates.length } }, `t${next.templates.length}`, NOW);
      return next;
    };
    expect(() => addRecoloredVersion(filled(inUse(), MAX_DESIGN_TEMPLATES), pink, ids, NOW)).toThrow();
    expect(() => addRecoloredVersion(filled(live(), MAX_DESIGN_TEMPLATES - 1), pink, ids, NOW)).toThrow();
    expect(addRecoloredVersion(filled(inUse(), MAX_DESIGN_TEMPLATES - 1), pink, ids, NOW).templates).toHaveLength(MAX_DESIGN_TEMPLATES);
  });
});

describe("nextVersionName", () => {
  it.each([
    ["テスト_ver 4", [], "テスト_ver 5"],
    ["テスト_ver3", ["テスト_ver3", "テスト_ver 4"], "テスト_ver5"],
    ["本命", ["本命"], "本命 ver2"],
    ["本命", ["本命", "本命 ver2"], "本命 ver3"]
  ])("%s with %j in use -> %s", (name, taken, expected) => {
    expect(nextVersionName(name, taken)).toBe(expected);
  });

  it("stays within the name limit", () => {
    expect(nextVersionName("あ".repeat(40), [])).toBe(`${"あ".repeat(35)} ver2`);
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

