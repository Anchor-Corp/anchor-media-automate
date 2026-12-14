import { parseEmphasis, stripEmphasis } from "@ama/shared";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { renderSlideHtml } from "../html";
import { layoutSlide, type LayoutEl } from "../layout";
import { renderDeckPptx } from "../pptx";
import { DEFAULT_DESIGN_SPEC } from "../spec";

const withLayout = (patch: Record<string, unknown>) => ({ ...DEFAULT_DESIGN_SPEC, layout: { ...DEFAULT_DESIGN_SPEC.layout, ...patch } });
const texts = (els: readonly LayoutEl[]) => els.filter((el): el is Extract<LayoutEl, { type: "text" }> => el.type === "text");

describe("[[boxed]] highlight markup", () => {
  it("parses as a boxed emphasized run and strips cleanly", () => {
    expect(parseEmphasis("特に[[言葉遣い]]です")).toEqual([
      { text: "特に", emphasis: false },
      { text: "言葉遣い", emphasis: true, box: true },
      { text: "です", emphasis: false }
    ]);
    expect(stripEmphasis("a[[b]]c{{d}}")).toBe("abcd");
  });

  const fields = { s3_num: "1", s3_head: "NG集", s3_body: "特に[[言葉遣い]]が大事" };
  const input = { spec: DEFAULT_DESIGN_SPEC, index: 3, fields, handle: "@a" };

  it("becomes big ink-colored text on a filled box, larger than a plain emphasis", () => {
    const run = texts(layoutSlide(input)).flatMap((el) => el.runs ?? []).find((r) => r.box);
    expect(run).toMatchObject({ text: "言葉遣い", color: DEFAULT_DESIGN_SPEC.type.boxInk, box: { fill: DEFAULT_DESIGN_SPEC.type.boxFill } });
    expect(run!.scale).toBeGreaterThanOrEqual(1.3);
    expect(run!.underline).toBeUndefined();
  });

  it("draws a filled span in HTML and a highlight in the PPTX", async () => {
    expect(renderSlideHtml(input)).toMatch(/<span style="[^"]*background: #ffffff[^"]*">言葉遣い<\/span>/);
    const xml = await (await JSZip.loadAsync(await renderDeckPptx({ spec: DEFAULT_DESIGN_SPEC, fields, handle: "@a" }))).file("ppt/slides/slide3.xml")!.async("string");
    expect(xml).toContain("highlight");
    expect(xml).not.toContain("[[");
  });
});

describe("list box", () => {
  const list = "× 了解しました！\n× なるほどです。\n× 貴社の〜";
  const els = (body: string) => layoutSlide({ spec: DEFAULT_DESIGN_SPEC, index: 3, fields: { s3_num: "1", s3_head: "NG", s3_body: body }, handle: "@a" });

  it("draws a white rounded panel with colored marks for a body whose lines all start with a mark", () => {
    const all = els(list);
    expect(all.some((el) => el.role === "decor" && el.type === "shape" && el.fill === "#ffffff" && el.shape === "roundRect")).toBe(true);
    const body = texts(all).find((el) => el.text.includes("了解"))!;
    expect(body.align).toBe("left");
    const marks = body.runs!.filter((run) => run.text.startsWith("×"));
    expect(marks).toHaveLength(3);
    expect(marks[0]!.color).toBe(DEFAULT_DESIGN_SPEC.type.boxInk);
  });

  it("leaves ordinary and single-line bodies alone", () => {
    expect(els("ふつうの文です。").some((el) => el.role === "decor" && el.type === "shape" && el.shape === "roundRect" && el.fill === "#ffffff")).toBe(false);
    expect(els("× 1行だけ").some((el) => el.role === "decor" && el.type === "shape" && el.shape === "roundRect" && el.fill === "#ffffff")).toBe(false);
  });
});

describe("thought bubble", () => {
  const fields = { s2_head: "不安だよね", s2_body: "本文" };
  const empathy = (bubble: boolean) => layoutSlide({ spec: withLayout({ bubble }), index: 2, fields, handle: "@a" });

  it("makes the empathy heading a white bubble with a three-circle tail", () => {
    const head = texts(empathy(true)).find((el) => el.text === "不安だよね")!;
    expect(head.fill).toBe("#ffffff");
    expect(empathy(true).filter((el) => el.role === "decor" && el.type === "shape" && el.shape === "ellipse" && el.fill === "#ffffff")).toHaveLength(3);
  });

  it("keeps the colored bar by default", () => {
    expect(texts(empathy(false)).find((el) => el.text === "不安だよね")!.fill).toBe(DEFAULT_DESIGN_SPEC.theme.bar);
  });
});

describe("page counter", () => {
  const counter = (layout: Record<string, unknown>, index: number) =>
    texts(layoutSlide({ spec: withLayout(layout), index, fields: { s1_title: "t", s1_sub: "s", s3_num: "1", s3_head: "h", s3_body: "b" }, handle: "@a" })).find((el) => /^\d+\/\d+$/.test(el.text));

  it("never shows n/total, even for a design stored when it could be switched on", () => {
    expect(counter({ pageCounter: true }, 3)).toBeUndefined();
    expect(counter({}, 3)).toBeUndefined();
  });
});

describe("thought bubble with a long sentence", () => {
  it("wraps and stays inside the bubble", () => {
    const head = texts(layoutSlide({ spec: withLayout({ bubble: true }), index: 2, fields: { s2_head: "社会人のくせに、マナー悪っ…", s2_body: "b" }, handle: "@a" })).find((el) => el.fill === "#ffffff")!;
    expect(head.text.split("\n").length).toBeGreaterThan(1);
    expect(head.text.split("\n").length * head.px * 1.25).toBeLessThanOrEqual(head.box.h);
  });
});

describe("huge cover title", () => {
  const title = (hugeCover: boolean) =>
    texts(layoutSlide({ spec: withLayout({ hugeCover }), index: 1, fields: { s1_title: "人事が大嫌いな言葉遣い", s1_sub: "x" }, handle: "@a" })).find((el) => el.text.replace(/\n/g, "").includes("人事"))!;

  it("sets the title much larger than the standard cover and keeps it inside its area", () => {
    const big = title(true);
    expect(big.px).toBeGreaterThan(title(false).px * 1.2);
    expect(big.text.split("\n").length * big.px * 1.25).toBeLessThanOrEqual(big.box.h);
  });
});

describe("depth stays visible", () => {
  it("replaces a shadow that blends into the card", async () => {
    const { ensureReadable } = await import("../spec");
    const spec = ensureReadable({
      ...DEFAULT_DESIGN_SPEC,
      theme: { ...DEFAULT_DESIGN_SPEC.theme, card: "#4b7a72", primary: "#ffffff" },
      type: { ...DEFAULT_DESIGN_SPEC.type, depth: "layered", depthColor: "#3e5654", depthAccent: "#4b7a72" }
    });
    const { contrastRatio } = await import("../spec");
    expect(contrastRatio(spec.type.depthColor, "#4b7a72")).toBeGreaterThanOrEqual(2);
    expect(contrastRatio(spec.type.depthAccent, "#4b7a72")).toBeGreaterThanOrEqual(1.8);
  });
});

describe("poster hierarchy", () => {
  const poster = { ...DEFAULT_DESIGN_SPEC, type: { ...DEFAULT_DESIGN_SPEC.type, hierarchy: "poster" as const } };
  const bodyEls = (spec: typeof poster | typeof DEFAULT_DESIGN_SPEC, body: string) =>
    texts(layoutSlide({ spec, index: 3, fields: { s3_num: "1", s3_head: "自己分析", s3_body: body }, handle: "@a" })).filter((el) => el.box.y > 450 && el.box.y < 1150 && !el.fill && el.text !== "@a");

  it("sets the first sentence large in the heading color and the rest smaller beneath it", () => {
    const [lead, rest] = bodyEls(poster, "まず、自分を知ろう。得意と苦手を書き出して、価値観を絞ります。");
    expect(lead!.text.replace(/\n/g, "")).toBe("まず、自分を知ろう。");
    expect(lead!.color).toBe(poster.theme.primary);
    expect(rest!.text.replace(/\n/g, "")).toContain("得意と苦手");
    expect(lead!.px).toBeGreaterThan(rest!.px * 1.3);
    expect(rest!.box.y).toBeGreaterThan(lead!.box.y + lead!.box.h - 1);
    expect(lead!.align).toBe("left");
  });

  it("treats a one-sentence body as the statement alone", () => {
    const els = bodyEls(poster, "迷ったら、まず軸を決めよう。");
    expect(els).toHaveLength(1);
    expect(els[0]!.px).toBeGreaterThan(50);
  });

  it("keeps both parts inside their boxes", () => {
    for (const el of bodyEls(poster, "最初の一文はとても長くなってしまうかもしれません、それでも収まるはずです。" + "補足の文章がたくさん続きます。".repeat(4))) {
      expect(el.text.split("\n").length * el.px * 1.25).toBeLessThanOrEqual(el.box.h + 1);
    }
  });

  it("stays out of the way of lists and of the standard hierarchy", () => {
    expect(bodyEls(DEFAULT_DESIGN_SPEC, "まず、自分を知ろう。得意と苦手を書き出す。")).toHaveLength(1);
    expect(texts(layoutSlide({ spec: poster, index: 3, fields: { s3_num: "1", s3_head: "h", s3_body: "× a\n× b" }, handle: "@a" })).some((el) => el.runs?.some((run) => run.text.startsWith("×")))).toBe(true);
  });
});

describe("creative corner parts", () => {
  const fields = { s1_title: "t", s1_sub: "s", s3_num: "2", s3_head: "h", s3_body: "b" };
  const els = (patch: Record<string, unknown>, index: number) =>
    layoutSlide({ spec: withLayout(patch), index, fields, handle: "@wakaru", title: "転職面接のマナーまとめ", structure: undefined });
  const on = { ghostNumber: true, swipeCue: true, coverTag: true, titleTab: true };

  it("ghost number: a huge faint copy of the point number behind the content, point pages only", () => {
    const ghost = texts(els(on, 3)).find((el) => el.px === 700)!;
    expect(ghost.text).toBe("2");
    expect(ghost.color).not.toBe(DEFAULT_DESIGN_SPEC.theme.primary); // mixed toward the card, barely visible
    const all = els(on, 3);
    expect(all.findIndex((el) => el === ghost)).toBeLessThan(all.findIndex((el) => el.type === "text" && el.text === "h"));
    expect(texts(els(on, 1)).some((el) => el.px === 700)).toBe(false);
    expect(texts(els({}, 3)).some((el) => el.px === 700)).toBe(false);
  });

  it("cover tag and swipe cue appear on the cover only", () => {
    const cover = texts(els(on, 1)).map((el) => el.text);
    expect(cover).toContain("@wakaru");
    expect(cover.filter((text) => text !== "@wakaru")).toContain("スワイプ ▶");
    const content = texts(els(on, 3)).map((el) => el.text);
    expect(content).not.toContain("スワイプ ▶");
  });

  it("title tab: the post title (cut to 16 characters) on content pages, not on the cover", () => {
    expect(texts(els(on, 3)).find((el) => el.fill === DEFAULT_DESIGN_SPEC.theme.bar && el.px === 34)!.text).toBe("転職面接のマナーまとめ");
    expect(texts(els(on, 1)).some((el) => el.px === 34)).toBe(false);
    expect(texts(layoutSlide({ spec: withLayout(on), index: 3, fields, handle: "@a", title: "あ".repeat(30) })).find((el) => el.px === 34)!.text).toHaveLength(16);
  });

  it("all off by default", () => {
    expect(texts(els({}, 3)).some((el) => el.px === 34 || el.px === 700)).toBe(false);
  });
});
