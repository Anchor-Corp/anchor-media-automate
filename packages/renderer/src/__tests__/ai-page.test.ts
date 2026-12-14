import { describe, expect, it } from "vitest";
import { buildAiPagePrompt, expectedTexts, missingTexts, normalizeForMatch, pageTexts, parseAiPageFile, pickTemplatePage, readPageText, textCoverage } from "../ai-page";
import { applySpecPatch, DEFAULT_DESIGN_SPEC } from "../spec";

const structure = ["cover", "empathy", "point", "cta"] as const;

describe("pageTexts / expectedTexts", () => {
  const fields = { s1_title: "円満退職の{{最終面談}}", s1_sub: "失敗しない技術", s3_num: "1", s3_head: "誠実さ", s3_body: "× 愚痴を言う\n× 批判する" };

  it("collects the page's non-empty fields in field order", () => {
    expect(pageTexts(structure, 1, fields).map((t) => t.name)).toEqual(["title", "sub"]);
    expect(pageTexts(structure, 2, fields)).toEqual([]);
    expect(pageTexts(structure, 9, fields)).toEqual([]);
  });

  it("expects visible text only: no markers, list lines separately", () => {
    expect(expectedTexts(pageTexts(structure, 1, fields))).toEqual(["円満退職の最終面談", "失敗しない技術"]);
    expect(expectedTexts(pageTexts(structure, 3, fields))).toEqual(["1", "誠実さ", "× 愚痴を言う", "× 批判する"]);
  });
});

describe("text matching", () => {
  it("normalizes width, spaces and punctuation", () => {
    expect(normalizeForMatch("円満 退職の「最終」面談！")).toBe(normalizeForMatch("円満退職の最終面談"));
    expect(normalizeForMatch("ＡＢＣ１２３")).toBe("abc123");
  });

  it("ignores emoji, which the page may draw but a reader does not transcribe", () => {
    expect(normalizeForMatch("面接のNGワード🙅‍♀️✨")).toBe(normalizeForMatch("面接のNGワード"));
    expect(textCoverage("面接のNGワード🙅", "面接のNGワード")).toBe(1);
    expect(missingTexts(["✨"], "")).toEqual([]);
  });

  it("covers: exact for short texts, tolerant for long ones", () => {
    expect(textCoverage("最終面談", "円満退職の\n最終面談\n5つの秘訣")).toBe(1);
    expect(textCoverage("最終面談", "最終面接")).toBe(0);
    const long = "退職理由に関係なく、まず感謝を伝えること。円満さが増します。";
    expect(textCoverage(long, long.replace("円満さ", "円満ざ"))).toBeGreaterThan(0.88);
    expect(textCoverage(long, "全然違う文章です")).toBeLessThan(0.3);
  });

  it("lists the texts the page does not show", () => {
    const seen = "円満退職の\n最終面接\n失敗しない技術";
    expect(missingTexts(["円満退職の最終面談", "失敗しない技術"], seen)).toEqual(["円満退職の最終面談"]);
    expect(missingTexts(["失敗しない技術"], seen)).toEqual([]);
  });
});

describe("buildAiPagePrompt", () => {
  const base = { role: "cover" as const, page: 1, total: 6, spec: DEFAULT_DESIGN_SPEC, styleReferences: 2, hasCharacter: false, hasPicture: false };
  const texts = pageTexts(structure, 1, { s1_title: "円満退職の{{最終面談}}", s1_sub: "失敗しない技術" });

  it("gives the exact copy, the role brief and the no-copy rule", () => {
    const prompt = buildAiPagePrompt({ ...base, texts });
    expect(prompt).toContain("page 1 of 6");
    expect(prompt).toContain("「円満退職の最終面談」");
    expect(prompt).toContain("「最終面談」 larger");
    expect(prompt).toContain("COVER");
    expect(prompt).toContain("NEVER copy the references' words");
    expect(prompt).toContain("EXACTLY");
    expect(prompt).not.toContain("{{");
  });

  it("forbids a page counter, even when the references or template show one", () => {
    const spec = { ...DEFAULT_DESIGN_SPEC, layout: { ...DEFAULT_DESIGN_SPEC.layout, pageCounter: true } } as typeof DEFAULT_DESIGN_SPEC;
    const prompt = buildAiPagePrompt({ ...base, spec, handle: "@a", approvedTemplate: true, texts });
    expect(prompt).not.toContain("1/6");
    expect(prompt).toContain("NO page counter");
  });

  it("describes boxed highlights and lists", () => {
    const prompt = buildAiPagePrompt({ ...base, role: "point", texts: pageTexts(["cover", "point", "cta"], 2, { s2_head: "NG", s2_body: "特に[[感謝]]を。" }) });
    expect(prompt).toContain("on a filled box");
  });

  it("mentions the character, the picture and corrections only when given", () => {
    const plain = buildAiPagePrompt({ ...base, texts });
    expect(plain).not.toContain("FIXED CHARACTER");
    expect(plain).not.toContain("CORRECTION");
    const full = buildAiPagePrompt({ ...base, texts, hasCharacter: true, hasPicture: true, fix: ["失敗しない技術"] });
    expect(full).toContain("FIXED CHARACTER");
    expect(full).toContain("PICTURE chosen");
    expect(full).toContain("CORRECTION");
    expect(full).toContain("「失敗しない技術」");
  });
});

describe("buildAiPagePrompt number placement", () => {
  const point = { role: "point" as const, page: 3, total: 6, styleReferences: 1, hasCharacter: false, hasPicture: false };
  const numbered = pageTexts(["cover", "empathy", "point", "cta"], 3, { s3_num: "1", s3_head: "自己分析", s3_body: "まず、自分を知ろう。" });
  const specWith = (numberAlign: "left" | "center" | "right") => applySpecPatch(DEFAULT_DESIGN_SPEC, { layout: { numberAlign } });

  it("tells the model which side the big number goes on, identical on every numbered page", () => {
    for (const [side, word] of [["left", "LEFT"], ["center", "CENTER"], ["right", "RIGHT"]] as const) {
      const prompt = buildAiPagePrompt({ ...point, spec: specWith(side), texts: numbered });
      expect(prompt).toContain(`NUMBER PLACEMENT`);
      expect(prompt).toContain(`${word} side`);
      expect(prompt).toContain("same position, size and style on every numbered page");
    }
  });

  it("gives the number one concrete size and a plain style, so every page matches", () => {
    const small = buildAiPagePrompt({ ...point, spec: applySpecPatch(DEFAULT_DESIGN_SPEC, { type: { numScale: 0.7 } }), texts: numbered });
    const large = buildAiPagePrompt({ ...point, spec: applySpecPatch(DEFAULT_DESIGN_SPEC, { type: { numScale: 1.2 } }), texts: numbered });
    const percent = (prompt: string) => Number(/about (\d+)% of the page height/.exec(prompt)?.[1]);
    expect(percent(large)).toBeGreaterThan(percent(small));
    expect(percent(small)).toBeGreaterThan(3);
    expect(large).toContain("no circle, badge or panel behind the number");
  });

  it("lets the placement win over the approved template and the references", () => {
    const prompt = buildAiPagePrompt({ ...point, spec: specWith("left"), texts: numbered, approvedTemplate: true });
    expect(prompt).toContain("even if the template or the references place it differently");
  });

  it("says nothing about a number on a page that has none", () => {
    const cover = pageTexts(["cover", "point"], 1, { s1_title: "タイトル" });
    expect(buildAiPagePrompt({ ...point, role: "cover", page: 1, spec: specWith("left"), texts: cover })).not.toContain("NUMBER PLACEMENT");
  });
});

describe("buildAiPagePrompt options", () => {
  const base = { role: "point" as const, page: 2, total: 6, spec: DEFAULT_DESIGN_SPEC, styleReferences: 2, hasCharacter: false, hasPicture: false };
  const texts = pageTexts(["cover", "point", "cta"], 2, { s2_head: "自己分析✨", s2_body: "強みを書き出そう。" });

  it("adds nothing about emoji or illustrations by default", () => {
    const prompt = buildAiPagePrompt({ ...base, texts });
    expect(prompt).not.toContain("EMOJI");
    expect(prompt).not.toContain("ILLUSTRATION");
  });

  it("asks to draw the emoji of the copy when the emoji option is on", () => {
    const prompt = buildAiPagePrompt({ ...base, texts, emoji: true });
    expect(prompt).toContain("EMOJI");
    expect(prompt).toContain("自己分析✨");
  });

  it("asks for an original illustration when the option is on and no picture was chosen", () => {
    expect(buildAiPagePrompt({ ...base, texts, illustrations: true })).toContain("ILLUSTRATION");
    expect(buildAiPagePrompt({ ...base, texts, illustrations: true, hasPicture: true })).not.toContain("original ILLUSTRATION");
  });
});

describe("readPageText", () => {
  it("returns the transcribed lines and the usage", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ lines: ["円満退職の", "最終面談"] }) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }), { status: 200 })) as typeof fetch;
    const result = await readPageText({ apiKey: "k", image: "data:image/png;base64,AAAA", fetchImpl });
    expect(result.text).toBe("円満退職の\n最終面談");
  });

  it("fails clearly without a key and on an API error", async () => {
    await expect(readPageText({ image: "x" })).rejects.toThrow("not configured");
    const fetchImpl = (async () => new Response("no", { status: 500 })) as typeof fetch;
    await expect(readPageText({ apiKey: "k", image: "x", fetchImpl })).rejects.toThrow("500");
  });
});

describe("parseAiPageFile", () => {
  it("reads the page and fingerprint from a stored picture's file name", () => {
    expect(parseAiPageFile("3-0a1b2c3d.png")).toEqual({ page: 3, hash: "0a1b2c3d" });
    expect(parseAiPageFile("12-ffffffff.png")).toEqual({ page: 12, hash: "ffffffff" });
  });

  it("rejects anything else", () => {
    for (const name of ["", "x-0a1b.png", "3-0a1b.jpg", "../3-0a1b2c3d.png", "3-0a1b2c3d.png/x", "0-0a1b2c3d.png"]) {
      expect(parseAiPageFile(name)).toBeNull();
    }
  });
});

describe("approved template page", () => {
  const base = { role: "point" as const, page: 4, total: 6, spec: DEFAULT_DESIGN_SPEC, styleReferences: 1, hasCharacter: false, hasPicture: false };
  const texts = pageTexts(["cover", "empathy", "point", "point", "cta"], 4, { s4_num: "2", s4_head: "軸を決める", s4_body: "価値観を3つに絞る。" });

  it("says nothing about a template page unless one is attached", () => {
    expect(buildAiPagePrompt({ ...base, texts })).not.toContain("APPROVED TEMPLATE");
  });

  it("makes the first image the approved page: keep the design, change only the copy", () => {
    const prompt = buildAiPagePrompt({ ...base, texts, approvedTemplate: true });
    expect(prompt).toContain("The FIRST attached image is the APPROVED TEMPLATE PAGE");
    expect(prompt).toContain("only the text");
    expect(prompt).toContain("placeholder");
    expect(prompt).toContain("The next 1 attached image(s) are STYLE REFERENCES");
  });
});

describe("pickTemplatePage", () => {
  const structure = ["cover", "empathy", "point", "point", "pick", "cta"] as const;

  it("takes the same page when it was drawn", () => {
    expect(pickTemplatePage([1, 3, 6], structure, 3)).toBe(3);
  });

  it("falls back to a drawn page of the same kind, the nearest first", () => {
    expect(pickTemplatePage([1, 3, 6], structure, 4)).toBe(3);
    expect(pickTemplatePage([1, 4, 6], structure, 3)).toBe(4);
  });

  it("is null when no page of that kind was drawn", () => {
    expect(pickTemplatePage([1, 6], structure, 2)).toBeNull();
    expect(pickTemplatePage([], structure, 1)).toBeNull();
  });
});
