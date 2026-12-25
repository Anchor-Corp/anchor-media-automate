import { Agent, run, setDefaultOpenAIKey, tool } from "@openai/agents";
import { z } from "zod";
import {
  DEFAULT_STRUCTURE,
  describeStructure,
  type Density,
  fieldKeys,
  imageSlotsFor,
  slideDeckSchemaFor,
  slideFieldsSchema,
  stripEmphasis,
  type SlideRole
} from "@ama/shared";
import type {
  Guideline,
  Idea,
  ImageAsset,
  Job,
  PostType,
  Reference,
  SlideDeck,
  SlideFields
} from "@ama/shared";
import { NotConfiguredError } from "./errors";
import { estimateOpenAiCost, logOpenAiRunCost } from "./openai-cost";

export type CreationToolContext = {
  getIdea: (ideaId: string) => Promise<Idea | null>;
  getGuideline: (accountId: string) => Promise<Guideline | null>;
  listReferences: (accountId: string) => Promise<Reference[]>;
  getJob: (jobId: string) => Promise<Job | null>;
  /** Human-uploaded images the agent may place into slides. Omitted: no image tool. */
  listImageAssets?: (accountId: string) => Promise<ImageAsset[]>;
  /** The account's fixed image rules (subject, style, palette...); AI image generation is on only when it is non-empty. */
  getImageStylePrompt?: (accountId: string) => Promise<string>;
};

export type CreationRunInput = {
  ideaId: string;
  accountId: string;
  /** Operator feedback when regenerating an existing deck. */
  feedback?: string;
  previousDeck?: SlideDeck;
  /** Pages of the deck: the account's structure. Default: the 8-page deck. */
  structure?: SlideRole[];
  /** How much copy each page may carry (the account design's density). Default: standard. */
  density?: Density;
  /** AI design mode option: put a relevant emoji in the copy. */
  emoji?: boolean;
  /** AI design mode option: give content pages a related generated illustration, even without fixed image rules. */
  illustrations?: boolean;
};

export type CreationRunOutput = {
  summary: string;
  /** Measured cost of the agent run (USD); null when the model has no known rate. */
  costUsd?: number | null;
  deck: SlideDeck;
  reasoning: string[];
};

export interface CreationAgent {
  mode: "mock" | "openai";
  run(input: CreationRunInput, tools: CreationToolContext): Promise<CreationRunOutput>;
}

/** Context a deck is validated against. */
export type DeckContext = {
  idea: Idea;
  guideline: Guideline;
  imageAssets?: readonly ImageAsset[];
  /** True when the account has a style prompt, so imagePrompts may be used. */
  imageGeneration?: boolean;
  /** Pages of the deck. Default: the 8-page deck. */
  structure?: readonly SlideRole[];
  density?: Density;
};

export type DeckValidation =
  | { ok: true; deck: SlideDeck }
  | { ok: false; errors: string[] };

const MAX_SUBMIT_REJECTIONS = 3;

/** Slide 7 rule: job fields only when the idea carries a job AND the guideline allows it. */
export function expectedPostType(idea: Pick<Idea, "jobId">, guideline: Pick<Guideline, "jobPickEnabled">): PostType {
  return idea.jobId && guideline.jobPickEnabled ? "job_pick" : "knowhow";
}

export function deckText(deck: SlideDeck): string {
  return [...Object.values(deck.slides).map(stripEmphasis), deck.caption, ...deck.hashtags].join("\n");
}

/** NG rules are free-text policies; flag the ones a human wrote as quoted phrases that appear verbatim. */
export function findNgPhraseViolations(deck: SlideDeck, ngRules: readonly string[]): string[] {
  const text = deckText(deck);
  return ngRules.filter((rule) => rule.trim().length > 0 && text.includes(rule.trim()));
}

/** Extra agent instructions for the AI design mode's creative options (empty when none is on). */
export function creativeRules({ emoji, illustrations }: { emoji?: boolean; illustrations?: boolean }): string {
  const rules: string[] = [];
  if (emoji) {
    rules.push(
      '- Emoji: end the main line of every page (cover title, and the head of the other pages) with a relevant emoji that matches its meaning (e.g. 💡 for a tip, 🙅 for something not to do, 📌 for save, 😢 for a worry), and use at most ONE emoji per field. Never put an emoji inside {{ }} or [[ ]], on list lines that start with × ✓ or ・, or in a number field. Emoji count toward the character limits. Put two or three fitting emoji in the caption too.'
    );
  }
  if (illustrations) {
    rules.push(
      "- Illustrations: this account draws its pages as pictures, so every content page (all pages except the cover and the closing page) needs a related illustration: use a fitting uploaded asset, otherwise add an imagePrompts entry whose scene visualises that page's own heading and body."
    );
  }
  return rules.join("\n");
}

/** Pure, shared by every agent implementation and by the API before anything is stored. */
export function validateDeck(raw: unknown, context: DeckContext): DeckValidation {
  const parsed = slideDeckSchemaFor(context.structure ?? DEFAULT_STRUCTURE, context.density).safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "deck"}: ${issue.message}`)
    };
  }
  const deck = parsed.data;
  const errors: string[] = [];

  const wanted = expectedPostType(context.idea, context.guideline);
  if (deck.postType !== wanted) {
    errors.push(
      wanted === "job_pick"
        ? "postType must be job_pick: the idea has a job and the guideline enables job picks"
        : "postType must be knowhow: no job pick is allowed for this idea"
    );
  }
  const known = new Set((context.imageAssets ?? []).map((asset) => asset.id));
  const usedSlots = new Set<string>();
  for (const image of deck.images ?? []) {
    if (!known.has(image.assetId)) errors.push(`Unknown image asset: ${image.assetId} (use ids from list_image_assets)`);
    if (usedSlots.has(image.slot)) errors.push(`Image slot used twice: ${image.slot}`);
    usedSlots.add(image.slot);
  }
  if ((deck.imagePrompts ?? []).length > 0 && !context.imageGeneration) {
    errors.push("imagePrompts: AI image generation is not enabled for this account (no image style prompt); pass []");
  }
  for (const prompt of deck.imagePrompts ?? []) {
    if (usedSlots.has(prompt.slot)) errors.push(`Image slot used twice: ${prompt.slot}`);
    usedSlots.add(prompt.slot);
  }
  // Pages carry a picture: when registered assets or AI illustrations are available, at least half
  // of the content pages (everything but the cover and the closing page) must have one.
  if ((context.imageAssets?.length ?? 0) > 0 || context.imageGeneration) {
    const structure = context.structure ?? DEFAULT_STRUCTURE;
    const slots = new Set(imageSlotsFor(structure).filter((_, index) => structure[index] !== "cover" && structure[index] !== "cta"));
    const needed = Math.ceil(slots.size / 2);
    const have = [...usedSlots].filter((slot) => slots.has(slot)).length;
    if (have < needed) {
      errors.push(
        `Too few pictures: put an uploaded image (images) or a generated illustration (imagePrompts) on at least ${needed} of the content pages (${[...slots].join(", ")}); ${have} so far`
      );
    }
  }
  for (const rule of findNgPhraseViolations(deck, context.guideline.ngRules)) {
    errors.push(`Deck contains an NG phrase: ${rule}`);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, deck };
}

/** Field keys of the default 8-page deck. */
export function slideFieldNames(): string[] {
  return Object.keys(slideFieldsSchema.shape);
}

/** Human-readable `field: max N chars` lines for a structure. */
export function describeSlideLimits(structure: readonly SlideRole[] = DEFAULT_STRUCTURE, density: Density = "standard"): string {
  return fieldKeys(structure, density)
    .map((f) => `- ${f.key}: max ${f.max} chars`)
    .join("\n");
}

function clip(value: string, max: number): string {
  const chars = Array.from(value.trim());
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}…`;
}

/** Deterministic copy for every field of a structure (local/CI). */
function mockSlides(structure: readonly SlideRole[], idea: Idea, job: Job | null): Record<string, string> {
  const slides: Record<string, string> = {};
  let point = 0;
  structure.forEach((role, index) => {
    const page = index + 1;
    const set = (name: string, value: string) => {
      const max = fieldKeys(structure).find((f) => f.key === `s${page}_${name}`)?.max ?? value.length;
      slides[`s${page}_${name}`] = clip(value, max);
    };
    if (role === "cover") {
      set("title", idea.title);
      set("sub", idea.hook || idea.summary);
    } else if (role === "empathy") {
      set("head", "悩んでない?");
      set("body", idea.summary);
    } else if (role === "point") {
      point += 1;
      set("num", String(point));
      set("head", `ポイント${point}`);
      set("body", idea.points?.[point - 1]?.trim() || `${idea.angle || idea.title}のポイント${point}。${idea.summary}`);
    } else if (role === "pick") {
      set("label", job ? "求人" : "まとめ");
      set("head", job ? `${job.company} ${job.role}` : "今日から");
      set("body", job ? `${job.location}。詳細は ${job.url}` : "保存して見返そう");
    } else {
      set("head", "保存して見返そう");
      set("cta", "フォローしてね");
    }
  });
  return slides;
}

/** Deterministic deck for local/CI — no OpenAI required. */
export class MockCreationAgent implements CreationAgent {
  mode: "mock" = "mock";

  async run(input: CreationRunInput, tools: CreationToolContext): Promise<CreationRunOutput> {
    const idea = await tools.getIdea(input.ideaId);
    if (!idea) throw new Error(`Idea not found: ${input.ideaId}`);
    const guideline = await tools.getGuideline(idea.accountId);
    if (!guideline) throw new Error(`No active guideline for account ${idea.accountId}`);
    const postType = expectedPostType(idea, guideline);
    const job = postType === "job_pick" && idea.jobId ? await tools.getJob(idea.jobId) : null;

    const structure = input.structure ?? DEFAULT_STRUCTURE;
    const slides = mockSlides(structure, idea, job);

    const result = validateDeck(
      { postType, slides, caption: `${idea.title}\n\n${idea.summary}`, hashtags: ["#転職", "#転職準備"] },
      { idea, guideline, structure }
    );
    if (!result.ok) throw new Error(`Mock deck failed validation: ${result.errors.join(" / ")}`);
    return {
      summary: `Built ${postType} deck for「${idea.title}」`,
      deck: result.deck,
      reasoning: [`postType=${postType}`, "mode=mock"]
    };
  }
}

/**
 * Strict-JSON-friendly submit schema: plain strings only. Length limits are enforced by
 * validateDeck inside the tool so the model gets actionable errors and can retry.
 */
function submitDeckSchemaFor(structure: readonly SlideRole[]) {
  return z.object({
    summary: z.string(),
    reasoning: z.array(z.string()),
    postType: z.enum(["knowhow", "job_pick"]),
    slides: z.object(Object.fromEntries(fieldKeys(structure).map((f) => [f.key, z.string()]))),
    caption: z.string(),
    hashtags: z.array(z.string()),
    /** Images from list_image_assets placed into slides; empty when none fit. */
    images: z.array(z.object({ slot: z.string(), assetId: z.string() })),
    /** Scene-only prompts for AI-generated slide illustrations; [] when generation is not offered. */
    imagePrompts: z.array(z.object({ slot: z.string(), scene: z.string() }))
  });
}

const getIdeaArgsSchema = z.object({ confirm: z.boolean().nullable() });
const getJobArgsSchema = z.object({ jobId: z.string() });

/** The owner's own content for the point pages, one line per page that has any; null when nothing was written. */
export function describeOwnerPoints(points: readonly string[], structure: readonly SlideRole[]): string | null {
  const pages = structure.flatMap((role, index) => (role === "point" ? [index + 1] : []));
  const lines = points.flatMap((point, index) => {
    const text = point.trim();
    if (text === "") return [];
    const page = pages[index];
    return [page === undefined ? `- (no page of its own: work it into the other points) ${text}` : `- point ${index + 1} (s${page}_head, s${page}_body): ${text}`];
  });
  if (lines.length === 0) return null;
  return `The owner wrote what these point pages must say. Build each page from its text: keep its facts, numbers, examples and claims, shorten the wording to fit the limits, and never replace it with a more general statement. Write the other point pages yourself without repeating these.\n${lines.join("\n")}`;
}

/** The user turn for the creation agent: the idea, the owner's points, plus regenerate context. */
export function buildCreationUserMessage(ideaId: string, input: CreationRunInput, points: readonly string[] = []): string {
  return [
    `ideaId: ${ideaId}`,
    `Build the ${(input.structure ?? DEFAULT_STRUCTURE).length}-slide deck for this idea, then call submit_deck. Pages:\n${describeStructure(input.structure ?? DEFAULT_STRUCTURE, input.density)}`,
    describeOwnerPoints(points, input.structure ?? DEFAULT_STRUCTURE),
    input.feedback ? `Operator feedback to apply:\n${input.feedback}` : null,
    input.previousDeck ? `Previous deck (improve, do not repeat verbatim):\n${JSON.stringify(input.previousDeck)}` : null
  ]
    .filter((part): part is string => part !== null)
    .join("\n\n");
}

/** OpenAI Agents SDK creation — tools are Backend-owned; the deck is only accepted via submit_deck. */
export class OpenAICreationAgent implements CreationAgent {
  mode: "openai" = "openai";
  constructor(private apiKey?: string) {}

  async run(input: CreationRunInput, tools: CreationToolContext): Promise<CreationRunOutput> {
    if (!this.apiKey) throw new NotConfiguredError("OpenAI Agents");
    setDefaultOpenAIKey(this.apiKey);

    const idea = await tools.getIdea(input.ideaId);
    if (!idea) throw new Error(`Idea not found: ${input.ideaId}`);
    const guideline = await tools.getGuideline(idea.accountId);
    if (!guideline) throw new Error(`No active guideline for account ${idea.accountId}`);

    const structure = input.structure ?? DEFAULT_STRUCTURE;
    const density = input.density ?? "standard";
    const slots = imageSlotsFor(structure);
    const imageAssets = (await tools.listImageAssets?.(idea.accountId)) ?? [];
    const imageGeneration = Boolean((await tools.getImageStylePrompt?.(idea.accountId))?.trim()) || Boolean(input.illustrations);

    const state: { accepted: CreationRunOutput | null; rejections: number; lastErrors: string[] } = {
      accepted: null,
      rejections: 0,
      lastErrors: []
    };

    const get_idea = tool({
      name: "get_idea",
      description: "Load the idea this carousel must be built from.",
      parameters: getIdeaArgsSchema,
      execute: async () => idea
    });
    const get_guideline = tool({
      name: "get_guideline",
      description: "Load the active human-authored guideline (tone, NG rules, CTA and hashtag policy).",
      parameters: getIdeaArgsSchema,
      execute: async () => guideline
    });
    const list_references = tool({
      name: "list_references",
      description: "List human-uploaded reference patterns. Structure only — never copy brand text or assets.",
      parameters: getIdeaArgsSchema,
      execute: async () => tools.listReferences(idea.accountId)
    });
    const list_image_assets = tool({
      name: "list_image_assets",
      description:
        "List human-uploaded images (id, label, description) that can be placed into slides via submit_deck.images.",
      parameters: getIdeaArgsSchema,
      execute: async () =>
        (await tools.listImageAssets?.(idea.accountId))?.map(({ id, label, description }) => ({ id, label, description })) ?? []
    });
    const get_job = tool({
      name: "get_job",
      description: "Load a job listing. Only for job_pick decks (idea.jobId set and guideline.jobPickEnabled).",
      parameters: getJobArgsSchema,
      execute: async ({ jobId }) => (await tools.getJob(jobId)) ?? { error: "Job not found" }
    });

    const submit_deck = tool({
      name: "submit_deck",
      description:
        `Submit the final ${structure.length}-slide deck, caption and hashtags. Returns ok:false with errors when validation fails — fix exactly those errors and call it again.`,
      parameters: submitDeckSchemaFor(structure),
      execute: async (payload) => {
        const result = validateDeck(
          {
            postType: payload.postType,
            slides: payload.slides,
            caption: payload.caption,
            hashtags: payload.hashtags,
            images: payload.images,
            imagePrompts: payload.imagePrompts
          },
          { idea, guideline, imageAssets, imageGeneration, structure, density }
        );
        if (!result.ok) {
          state.rejections += 1;
          state.lastErrors = result.errors;
          return { ok: false, errors: result.errors, attemptsLeft: Math.max(0, MAX_SUBMIT_REJECTIONS - state.rejections) };
        }
        state.accepted = { summary: payload.summary, deck: result.deck, reasoning: payload.reasoning };
        return { ok: true, message: "Deck accepted. Stop after this tool." };
      }
    });

    const agent = new Agent({
      name: "Instagram Creation Agent",
      model: "gpt-4.1-mini",
      instructions: `You are the creation agent for a Japanese Instagram career/job-change media account.
You turn ONE selected idea into a ${structure.length}-slide 4:5 carousel (copy only; it is laid out and rendered for you).

Rules:
- Access data only through tools. Never invent guideline, reference or job data.
- Content style is inspired-by わかる転職 (structure/hooks); never copy brand text or characters.
- Write in Japanese unless the guideline says otherwise. Respect every NG rule and the CTA/hashtag policy.
- The deck has exactly these pages, in this order (fill every listed field):
${describeStructure(structure, density)}
- Pick page (role "pick"), if the deck has one: postType job_pick only when the idea has a jobId and guideline.jobPickEnabled; otherwise knowhow with a summary/checklist.
- Never exceed these limits (count characters, not bytes; {{ }} markers do not count):
${describeSlideLimits(structure, density)}
${creativeRules(input) ? `${creativeRules(input)}\n` : ""}${density === "dense" ? "- This account uses an information-dense layout: fill every field close to its limit with concrete facts, numbers, examples and short sentences (one idea per sentence, ended with 。), not generalities.\n" : ""}- Emphasis: wrap the one or two words that carry the message in {{ }} (e.g. "面接で{{絶対に}}言ってはいけない{{NGワード}}"). They are drawn larger, colored and underlined, so emphasize only key words (at most 2 per field, never a whole sentence), mainly in cover titles, heads and bodies. Never use {{ }} for anything else.
- Body structure: begin every body with ONE short, punchy statement sentence (it may be set large as the page's main claim), then 1-2 supporting sentences. Use 。 to end sentences.
- Blocks: (a) at most ONE [[word]] per deck page is allowed for the single strongest claim (e.g. "特に[[言葉遣い]]"): it is drawn as big colored text on a white box, so keep it to a short word. (b) A body may be a list of 2-4 short lines (each under 14 characters) that all start with "× " (things not to do), "✓ " or "・"; it is drawn as a boxed list. Use a list for NG examples or checklists, and separate lines with a line break. Do not mix list lines and normal sentences in one body.

Required workflow:
1) get_idea, get_guideline, list_references, list_image_assets (and get_job for job_pick).
2) Call submit_deck. Pages carry pictures: put a picture on every content page where it helps the message, and on at least half of them (the validator rejects fewer). USE THE REGISTERED ASSETS GENEROUSLY: whenever an uploaded asset fits a slide (a mascot or person that "explains" or reacts suits explanation, empathy and tip pages; a logo suits the first or last page), place it in submit_deck.images ({slot: "${slots[0]}".."${slots[slots.length - 1]}", assetId}) following the asset's description. Use each slot at most once; the same asset may appear on several slides; vary which asset you use when several fit. Never invent asset ids.${
        imageGeneration
          ? `
   For every content page that has NO fitting uploaded asset, generate an illustration for THAT slide: add submit_deck.imagePrompts entries {slot: "${slots[1] ?? slots[0]}".."${slots[slots.length - 1]}", scene} (at most 6 per deck, skip the closing page unless it needs one). The account has fixed image rules (subject, style, palette, background), applied automatically. Write ONLY what changes for that slide, in English: the subject's action or arrangement, setting, mood, lighting, composition (e.g. \"a person stands in a dark kitchen at night peeking into an open refrigerator, soft blue-white glow\" or \"overhead desk with a notebook and coffee, warm morning light\"). The scene must visualise that slide's own message (its heading and body), not a generic stock picture. Do not repeat the fixed rules (who/what the subject looks like, art style, colors), and never ask for text in the image. Use a slot for either an uploaded image or a generated one, not both.`
          : ""
      }
3) If submit_deck returns ok:false, fix exactly the listed errors and call it again.
4) Do not answer in free text — submit_deck is your final output.`,
      tools: [get_idea, get_guideline, list_references, list_image_assets, get_job, submit_deck],
      toolUseBehavior: () =>
        state.accepted || state.rejections >= MAX_SUBMIT_REJECTIONS
          ? { isFinalOutput: true, isInterrupted: undefined, finalOutput: state.accepted?.summary ?? "rejected" }
          : { isFinalOutput: false, isInterrupted: undefined }
    });

    const userMessage = buildCreationUserMessage(idea.id, input, idea.points);

    let outcome: unknown;
    try {
      const result = await run(agent, userMessage, { maxTurns: 20 });
      outcome = result;
      logOpenAiRunCost("creation", agent.model, result);
    } catch (error) {
      outcome = error;
      logOpenAiRunCost("creation", agent.model, error);
      if (!state.accepted) {
        throw new Error(error instanceof Error ? error.message : "Creation agent failed");
      }
    }

    if (!state.accepted) {
      throw new Error(
        `Creation agent produced no valid deck after ${state.rejections} rejected attempt(s): ${state.lastErrors.join(" / ") || "no submission"}`
      );
    }
    return {
      ...state.accepted,
      costUsd: estimateOpenAiCost(agent.model, outcome)?.usd ?? null,
      reasoning: [...state.accepted.reasoning, "mode=openai-agents", "via=submit_deck"]
    };
  }
}

/** Always use live OpenAI Agents API. MockCreationAgent remains for tests only. */
export function createCreationAgent(options: { openAiApiKey?: string }): CreationAgent {
  return new OpenAICreationAgent(options.openAiApiKey);
}
