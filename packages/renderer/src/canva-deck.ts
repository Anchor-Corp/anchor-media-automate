import type { SlideRole } from "@ama/shared";

/**
 * The template's sample pages as a Canva deck: only the pages that were drawn, in page order. `pages` are
 * the template page numbers they stand for, `structure` the roles of those pages (for the PPTX).
 */
export function canvaDeckPlan(structure: readonly SlideRole[], drawn: readonly number[]): { pages: number[]; structure: SlideRole[] } {
  const pages = [...new Set(drawn)].filter((page) => page >= 1 && page <= structure.length).sort((a, b) => a - b);
  return { pages, structure: pages.map((page) => structure[page - 1]!) };
}

/** The template page numbers of the Canva pages read back: the ones that were sent; pages added by hand have no match. */
export function canvaPageNumbers(sent: readonly number[], exported: number): number[] {
  return sent.slice(0, exported);
}
