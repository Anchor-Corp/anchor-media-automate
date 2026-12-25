import { describe, expect, it } from "vitest";
import type { Guideline, Idea, Job } from "@ama/shared";
import { fieldKeys, slideFieldsSchema } from "@ama/shared";
import { MockCreationAgent, buildCreationUserMessage, creativeRules, describeOwnerPoints, expectedPostType, validateDeck } from "../creation";

const idea: Idea = {
  id: "idea_1",
  accountId: "acc_1",
  title: "転職で後悔しない3つの準備",
  summary: "在職中にできる準備をまとめる",
  pillar: "転職準備",
  topicKey: "prep.three",
  hook: "辞める前に確認",
  angle: "在職中の準備",
  referenceIds: [],
  jobId: null,
  status: "selected",
  rationale: "",
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01"
};

const guideline: Guideline = {
  id: "g1",
  accountId: "acc_1",
  target: "t",
  concept: "c",
  tone: "tone",
  contentPillars: [],
  ngRules: ["内定を保証"],
  ctaPolicy: "",
  hashtagPolicy: "",
  jobPickEnabled: false,
  systemPrompt: "",
  version: 1,
  active: true,
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01"
};

const job: Job = { id: "job_1", company: "ACME", role: "PM", location: "東京", url: "https://example.com/j" };

const tools = (overrides: { idea?: Idea; guideline?: Guideline } = {}) => ({
  getIdea: async () => overrides.idea ?? idea,
  getGuideline: async () => overrides.guideline ?? guideline,
  listReferences: async () => [],
  getJob: async () => job
});

function validSlides() {
  return Object.fromEntries(Object.keys(slideFieldsSchema.shape).map((name) => [name, "あ"]));
}

describe("expectedPostType", () => {
  it("is job_pick only when the idea has a job and the guideline enables it", () => {
    expect(expectedPostType({ jobId: "j" }, { jobPickEnabled: true })).toBe("job_pick");
    expect(expectedPostType({ jobId: "j" }, { jobPickEnabled: false })).toBe("knowhow");
    expect(expectedPostType({ jobId: null }, { jobPickEnabled: true })).toBe("knowhow");
  });
});

describe("validateDeck", () => {
  const base = { postType: "knowhow", slides: validSlides(), caption: "c", hashtags: ["#a"] };

  it("accepts a deck within limits", () => {
    expect(validateDeck(base, { idea, guideline }).ok).toBe(true);
  });

  it("reports the field that exceeds its character limit", () => {
    const result = validateDeck(
      { ...base, slides: { ...validSlides(), s1_title: "あ".repeat(23) } },
      { idea, guideline }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join()).toContain("slides.s1_title");
  });

  it("rejects a deck with a missing slide field", () => {
    const { s8_cta: _omit, ...rest } = validSlides();
    expect(validateDeck({ ...base, slides: rest }, { idea, guideline }).ok).toBe(false);
  });

  it("rejects job_pick when the guideline does not allow it", () => {
    const result = validateDeck({ ...base, postType: "job_pick" }, { idea, guideline });
    expect(result.ok).toBe(false);
  });

  it("requires job_pick when the idea has a job and the guideline allows it", () => {
    const result = validateDeck(base, {
      idea: { ...idea, jobId: "job_1" },
      guideline: { ...guideline, jobPickEnabled: true }
    });
    expect(result.ok).toBe(false);
  });

  it("flags NG phrases anywhere in the deck", () => {
    const result = validateDeck({ ...base, caption: "内定を保証します" }, { idea, guideline });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join()).toContain("内定を保証");
  });
});

describe("MockCreationAgent", () => {
  it("builds a valid knowhow deck within limits", async () => {
    const output = await new MockCreationAgent().run({ ideaId: idea.id, accountId: idea.accountId }, tools());
    expect(output.deck.postType).toBe("knowhow");
    expect(output.deck.slides.s7_label).toBe("まとめ");
    expect(slideFieldsSchema.safeParse(output.deck.slides).success).toBe(true);
  });

  it("fills slide 7 from the job when job_pick applies", async () => {
    const output = await new MockCreationAgent().run(
      { ideaId: idea.id, accountId: idea.accountId },
      tools({ idea: { ...idea, jobId: job.id }, guideline: { ...guideline, jobPickEnabled: true } })
    );
    expect(output.deck.postType).toBe("job_pick");
    expect(output.deck.slides.s7_head).toContain("ACME");
  });

  it("fails when the idea does not exist", async () => {
    await expect(
      new MockCreationAgent().run({ ideaId: "nope", accountId: "acc_1" }, { ...tools(), getIdea: async () => null })
    ).rejects.toThrow(/Idea not found/);
  });
});

describe("validateDeck images", () => {
  const asset = {
    id: "img_1",
    accountId: "acc_1",
    label: "オフィス",
    description: "",
    contentType: "image/png" as const,
    kind: "asset" as const,
    sizeBytes: 10,
    canvaAssetId: null,
    createdAt: "2026-01-01"
  };
  const base = { postType: "knowhow", slides: validSlides(), caption: "c", hashtags: [] };

  /** Pictures on half of the content pages (pages 2-7 of the default deck, so three of them). */
  const enough = ["s2_image", "s3_image", "s4_image"].map((slot) => ({ slot, assetId: "img_1" }));

  it("accepts images that reference known assets", () => {
    const result = validateDeck({ ...base, images: enough }, { idea, guideline, imageAssets: [asset] });
    expect(result.ok).toBe(true);
  });

  it("rejects an unknown asset id", () => {
    const result = validateDeck(
      { ...base, images: [...enough, { slot: "s5_image", assetId: "nope" }] },
      { idea, guideline, imageAssets: [asset] }
    );
    expect(result).toEqual({ ok: false, errors: [expect.stringContaining("Unknown image asset: nope")] });
  });

  it("asks for pictures on at least half of the content pages when assets are registered", () => {
    const none = validateDeck({ ...base }, { idea, guideline, imageAssets: [asset] });
    expect(none).toEqual({ ok: false, errors: [expect.stringContaining("Too few pictures")] });
    const cover = validateDeck({ ...base, images: [{ slot: "s1_image", assetId: "img_1" }] }, { idea, guideline, imageAssets: [asset] });
    expect(cover.ok).toBe(false); // the cover does not count toward the content pages
    expect(validateDeck({ ...base }, { idea, guideline }).ok).toBe(true); // nothing to place: no demand
  });

  it("rejects the same slot used twice", () => {
    const result = validateDeck(
      {
        ...base,
        images: [
          { slot: "s1_image", assetId: "img_1" },
          { slot: "s1_image", assetId: "img_1" }
        ]
      },
      { idea, guideline, imageAssets: [asset] }
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a slot that is not an image field", () => {
    const result = validateDeck(
      { ...base, images: [{ slot: "s9_image", assetId: "img_1" }] },
      { idea, guideline, imageAssets: [asset] }
    );
    expect(result.ok).toBe(false);
  });
});

describe("validateDeck imagePrompts", () => {
  const base = { postType: "knowhow", slides: validSlides(), caption: "c", hashtags: [] };

  it("accepts scene prompts when image generation is enabled", () => {
    const result = validateDeck(
      { ...base, imagePrompts: ["s2_image", "s3_image", "s4_image"].map((slot) => ({ slot, scene: "夜のキッチンで冷蔵庫をのぞく" })) },
      { idea, guideline, imageGeneration: true }
    );
    expect(result.ok).toBe(true);
  });

  it("rejects scene prompts when image generation is not set up", () => {
    const result = validateDeck(
      { ...base, imagePrompts: [{ slot: "s2_image", scene: "x" }] },
      { idea, guideline }
    );
    expect(result).toEqual({ ok: false, errors: [expect.stringContaining("not enabled")] });
  });

  it("rejects a slot that is both placed and generated, or generated twice", () => {
    const asset = {
      id: "img_1",
      accountId: "acc_1",
      label: "l",
      description: "",
      contentType: "image/png" as const,
      kind: "asset" as const,
      sizeBytes: 1,
      canvaAssetId: null,
      createdAt: "2026-01-01"
    };
    const both = validateDeck(
      {
        ...base,
        images: [{ slot: "s2_image", assetId: "img_1" }],
        imagePrompts: [{ slot: "s2_image", scene: "x" }]
      },
      { idea, guideline, imageAssets: [asset], imageGeneration: true }
    );
    expect(both.ok).toBe(false);
    const twice = validateDeck(
      {
        ...base,
        imagePrompts: [
          { slot: "s3_image", scene: "a" },
          { slot: "s3_image", scene: "b" }
        ]
      },
      { idea, guideline, imageGeneration: true }
    );
    expect(twice.ok).toBe(false);
  });
});

describe("buildCreationUserMessage", () => {
  const base = { ideaId: idea.id, accountId: idea.accountId };

  it("names the idea and asks for submit_deck", () => {
    const message = buildCreationUserMessage(idea.id, base);
    expect(message).toContain(idea.id);
    expect(message).toContain("submit_deck");
  });

  it("adds operator feedback and the previous deck when regenerating", () => {
    const message = buildCreationUserMessage(idea.id, { ...base, feedback: "もっと短く" });
    expect(message).toContain("もっと短く");
  });
});

describe("the owner's points", () => {
  const structure = ["cover", "empathy", "point", "point", "cta"] as const;

  it("ties each written point to its page and leaves blank ones to the agent", () => {
    const message = buildCreationUserMessage(idea.id, { ideaId: idea.id, accountId: idea.accountId, structure: [...structure] }, ["", "生活費6か月分を貯める"]);
    expect(message).toContain("point 2 (s4_head, s4_body): 生活費6か月分を貯める");
    expect(message).not.toContain("point 1 (");
  });

  it("keeps a point the deck has no page for", () => {
    expect(describeOwnerPoints(["a", "b", "c"], structure)).toContain("no page of its own: work it into the other points) c");
  });

  it("says nothing when no point was written", () => {
    expect(describeOwnerPoints([" ", ""], structure)).toBeNull();
    expect(buildCreationUserMessage(idea.id, { ideaId: idea.id, accountId: idea.accountId })).not.toContain("The owner wrote");
  });
});

describe("variable deck structures", () => {
  const short = ["cover", "point", "point", "cta"] as const;
  const shortSlides = Object.fromEntries(fieldKeys([...short]).map((f) => [f.key, "あ"]));
  const base = { postType: "knowhow", slides: shortSlides, caption: "c", hashtags: ["#a"] };

  it("validates a deck against the structure given in the context", () => {
    expect(validateDeck(base, { idea, guideline, structure: [...short] }).ok).toBe(true);
    // the same deck is not an 8-page deck
    expect(validateDeck(base, { idea, guideline }).ok).toBe(false);
  });

  it("reports a character limit of a page that only exists in this structure", () => {
    const result = validateDeck({ ...base, slides: { ...shortSlides, s4_cta: "あ".repeat(9) } }, { idea, guideline, structure: [...short] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join()).toContain("s4_cta");
  });

  it("the mock agent builds exactly the structure's pages", async () => {
    const output = await new MockCreationAgent().run({ ideaId: idea.id, accountId: idea.accountId, structure: [...short] }, tools());
    expect(Object.keys(output.deck.slides).sort()).toEqual(fieldKeys([...short]).map((f) => f.key).sort());
  });

  it("tells the agent the page layout in the user message", () => {
    const message = buildCreationUserMessage(idea.id, { ideaId: idea.id, accountId: idea.accountId, structure: [...short] });
    expect(message).toContain("4-slide");
    expect(message).toContain("s4_cta");
    expect(message).not.toContain("s8_");
  });
});

describe("creativeRules", () => {
  it("adds nothing when no creative option is on", () => {
    expect(creativeRules({})).toBe("");
  });

  it("asks for at most one relevant emoji per field, outside the markers and lists, when emoji is on", () => {
    const rules = creativeRules({ emoji: true });
    expect(rules).toContain("emoji");
    expect(rules).toContain("at most ONE");
    expect(rules).toContain("{{ }}");
    expect(rules).not.toContain("illustration");
  });

  it("requires a related illustration for pages without an uploaded image when illustrations is on", () => {
    const rules = creativeRules({ illustrations: true });
    expect(rules).toContain("illustration");
    expect(rules).toContain("every content page");
    expect(rules).not.toContain("emoji");
  });
});
