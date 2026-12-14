import { describe, expect, it } from "vitest";
import { canvaDeckPlan, canvaPageNumbers } from "../canva-deck";

const structure = ["cover", "empathy", "point", "point", "point", "cta"] as const;

describe("canvaDeckPlan", () => {
  it("keeps only the drawn pages, in page order, with the roles they have", () => {
    const plan = canvaDeckPlan(structure, [6, 1, 3]);
    expect(plan.pages).toEqual([1, 3, 6]);
    expect(plan.structure).toEqual(["cover", "point", "cta"]);
  });

  it("ignores pages outside the structure and repeats", () => {
    expect(canvaDeckPlan(structure, [2, 2, 9, 0]).pages).toEqual([2]);
  });

  it("is empty when nothing was drawn", () => {
    expect(canvaDeckPlan(structure, [])).toEqual({ pages: [], structure: [] });
  });
});

describe("canvaPageNumbers", () => {
  it("maps the pages of the Canva design back to the template's page numbers", () => {
    expect(canvaPageNumbers([1, 3, 6], 3)).toEqual([1, 3, 6]);
  });

  it("drops Canva pages beyond what was sent (the owner added pages by hand)", () => {
    expect(canvaPageNumbers([1, 3], 4)).toEqual([1, 3]);
  });
});
