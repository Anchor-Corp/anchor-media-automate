import { ROLE_FIELDS, parseEmphasis, roleOf, stripEmphasis, type SlideRole } from "@ama/shared";
import { usageOf, type ChatResponse, type ModelUsage } from "./nl";
import type { ColorChange } from "./recolor-picture";
import type { DesignSpec } from "./spec";

/**
 * AI design mode: one finished picture per page, text included. The image model draws the page from
 * the account's reference screenshots; a vision model then reads the page back so wrong characters
 * are caught and the page is drawn again.
 */

/** Size of a page picture (4:5, like the slide). */
export const AI_PAGE_SIZE = "1024x1280" as const;
/** Fallback when the image API rejects the 4:5 size; the picture is then cropped to 4:5 when placed. */
export const AI_PAGE_SIZE_FALLBACK = "1024x1536" as const;

/** The page (1-based) and fingerprint of a stored page picture, from its file name `<page>-<hash>.png`; null for other names. */
export function parseAiPageFile(name: string): { page: number; hash: string } | null {
  const match = /^(\d{1,2})-([0-9a-f]{4,16})\.png$/.exec(name);
  const page = match ? Number(match[1]) : 0;
  return match && page >= 1 ? { page, hash: match[2]! } : null;
}

/**
 * Which drawn page of the approved template a post page is made from: the same page number when it
 * was drawn (and is the same kind of page), otherwise the nearest drawn page of the same kind.
 */
export function pickTemplatePage(drawn: readonly number[], structure: readonly SlideRole[], page: number): number | null {
  const role = roleOf(structure, page);
  const sameKind = drawn.filter((candidate) => roleOf(structure, candidate) === role);
  if (sameKind.length === 0) return null;
  return [...sameKind].sort((a, b) => Math.abs(a - page) - Math.abs(b - page) || a - b)[0]!;
}

export interface AiPageText {
  /** Field name within the page (`head`, `body`...). */
  name: string;
  /** The copy as stored, with `{{ }}` / `[[ ]]` markers. */
  raw: string;
}

/** The non-empty text fields of one page (1-based), in field order. */
export function pageTexts(structure: readonly SlideRole[], page: number, fields: Readonly<Record<string, string>>): AiPageText[] {
  const role = roleOf(structure, page);
  if (!role) return [];
  return ROLE_FIELDS[role]
    .map((field) => ({ name: field.name, raw: (fields[`s${page}_${field.name}`] ?? "").trim() }))
    .filter((text) => text.raw !== "");
}

/** Texts that must appear on the finished page: visible text only (no markers), list lines on their own. */
export function expectedTexts(texts: readonly AiPageText[]): string[] {
  return texts.flatMap((text) =>
    stripEmphasis(text.raw)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
  );
}

/** Emoji (with their joiners and variation selectors): drawn on the page, but not reliably transcribed back. */
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f\u20e3]/gu;

/** Comparable form of a text: NFKC, no spaces, no emoji, no punctuation or marks that readers drop or vary. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(EMOJI, "")
    .replace(/[\s　"'`´‘’“”「」『』（）()［］\[\]【】<>・･.,、。，．!?！？…‥:：;；\-ー~〜～→←↑↓×✕✗✓●▶▷◆◇■□▲△※*＊\/／\\＼]/g, "");
}

function bigrams(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < text.length; i++) out.push(text.slice(i, i + 2));
  return out;
}

/** Share (0-1) of the expected text found in what was read from the page: exact for short texts, bigram overlap for long ones. */
export function textCoverage(expected: string, seen: string): number {
  const want = normalizeForMatch(expected);
  const have = normalizeForMatch(seen);
  if (want === "") return 1;
  if (have.includes(want)) return 1;
  if (want.length <= 4) return 0;
  const pairs = bigrams(want);
  const available = new Set(bigrams(have));
  return pairs.filter((pair) => available.has(pair)).length / pairs.length;
}

/** Coverage needed per text: short headings must be exact, longer copy may lose a character to reading errors. */
const LONG_TEXT_THRESHOLD = 0.88;

/** The expected texts that the page does not show correctly. */
export function missingTexts(expected: readonly string[], seen: string): string[] {
  return expected.filter((text) => {
    const coverage = textCoverage(text, seen);
    return normalizeForMatch(text).length <= 6 ? coverage < 1 : coverage < LONG_TEXT_THRESHOLD;
  });
}

const ROLE_BRIEF: Record<SlideRole, string> = {
  cover: "COVER: a poster-like hook. The title is the hero: set it in huge, heavy type filling most of the page (2-4 lines), with the strongest depth treatment (outline / shadow) the references use. The sub line sits below it in a pill or label. Add the references' cover furniture (tag, swipe cue) when they show it.",
  empathy: "PROBLEM PAGE: the reader's worry. Put the heading in a speech or thought bubble when the references do, with the body as a short statement beneath it. One strong visual idea, lots of breathing room.",
  point: "POINT PAGE: a numbered know-how page. Show the big number, the heading, and the body. Make the first sentence of the body the largest line (the statement) and the rest smaller, supporting it.",
  pick: "SUMMARY PAGE: a label, a heading and a short body or list. Use a boxed list when the body lines start with a mark such as ×.",
  cta: "CLOSING PAGE: a short heading and a button-like call to action (pill). Keep it punchy and uncluttered."
};

export interface AiPagePromptInput {
  role: SlideRole;
  page: number;
  total: number;
  texts: readonly AiPageText[];
  spec: DesignSpec;
  /** The owner's written design guideline and the AI's summary of the design. */
  guideline?: string;
  summary?: string;
  /** Number of style references attached first, then whether a character / picture reference follows. */
  styleReferences: number;
  hasCharacter: boolean;
  hasPicture: boolean;
  /** Texts the last attempt got wrong, so the next one takes care of exactly those. */
  fix?: readonly string[];
  /** Account handle, drawn small in the footer when given. */
  handle?: string;
  /** The first attached image is the approved template page this page is made from (the style references follow it). */
  approvedTemplate?: boolean;
  /** The emoji option: draw the emoji that are in the copy as colorful emoji. */
  emoji?: boolean;
  /** The illustrations option: add an original, related illustration (unless a picture was chosen for the page). */
  illustrations?: boolean;
}

const LABEL: Record<string, string> = { title: "Title", sub: "Sub line", head: "Heading", body: "Body", num: "Big number", label: "Label", cta: "Button text" };

function describeText(text: AiPageText): string {
  const runs = parseEmphasis(text.raw);
  const marked = runs.filter((run) => run.emphasis);
  const notes = marked.map((run) => (run.box ? `「${run.text}」 on a filled box (big colored text on a white box)` : `「${run.text}」 larger, in the highlight color and underlined`));
  const visible = stripEmphasis(text.raw);
  const lines = visible.includes("\n") ? "; one line each, keep the line breaks and the leading marks" : "";
  return `- ${LABEL[text.name] ?? text.name}: 「${visible.replace(/\n/g, "」/「")}」${lines}${notes.length > 0 ? ` (emphasis: ${notes.join("; ")})` : ""}`;
}

const SIDE_WORD = { left: "LEFT", center: "CENTER", right: "RIGHT" } as const;

/** Base font size (px on the 1080x1350 page) of the big number for each arrangement, as the renderer draws it. */
const NUMBER_BASE_PX = { classic: 170, split: 190, banner: 150 } as const;
/** Height of a digit as a share of its font size. */
const DIGIT_HEIGHT = 0.72;

/**
 * Where the big number goes, and how big. The owner picks one side per template; the model draws every
 * page on its own, so without exact values each numbered page gets a different position, size and badge.
 */
function numberPlacement(input: AiPagePromptInput): string {
  if (!input.texts.some((text) => text.name === "num")) return "";
  const { layout, type } = input.spec;
  const side = SIDE_WORD[layout.numberAlign];
  const percent = Math.round(((NUMBER_BASE_PX[layout.structure] * type.numScale * DIGIT_HEIGHT) / 1350) * 100);
  return `NUMBER PLACEMENT: put the big number on the ${side} side of the page, above the heading, in the same position, size and style on every numbered page, even if the template or the references place it differently. Size: each digit is about ${percent}% of the page height, never larger or smaller. Style: the same fill color, outline and shadow on every page, with no circle, badge or panel behind the number. Keep the heading and body aligned the same way on every page.`;
}

/** The colors the owner picked by hand. The attached pictures and the written guideline may still show or name the old ones. */
function ownerPalette(theme: DesignSpec["theme"]): string {
  return `COLORS (mandatory, chosen by the owner): page background ${theme.bg}; panels and cards ${theme.card}; body text ${theme.ink}; headings, numbers and frames ${theme.primary}; accents, pills and decoration ${theme.accent}; bands and dark panels ${theme.bar}. This palette overrides every color shown in the attached images or named in the summary and the guideline: where they use another color, repaint that area in the matching palette color. Keep skin, hair and the fixed character natural, and keep all text clearly readable on its background.`;
}

/** The prompt for one page picture. The style comes from the attached references; the copy is given exactly. */
export function buildAiPagePrompt(input: AiPagePromptInput): string {
  const { spec, role } = input;
  const ownerColors = spec.theme.ownerColors === true;
  const colors = [spec.theme.bg, spec.theme.card, spec.theme.primary, spec.theme.accent, spec.theme.bar].join(", ");
  const attached = [
    input.approvedTemplate
      ? `The FIRST attached image is the APPROVED TEMPLATE PAGE: the owner already approved its design. Draw this page as the same design: keep its layout, frame, ${ownerColors ? "" : "colors, "}typography, text effects, decoration, illustration style and character exactly, and change only the text to the copy below (and the picture to fit the new message)${ownerColors ? " and the colors to the palette under COLORS" : ""}. Its words are placeholder text: never reuse them. Do not redesign anything.`
      : "",
    input.styleReferences > 0
      ? `${input.approvedTemplate ? "The next" : "The first"} ${input.styleReferences} attached image(s) are STYLE REFERENCES (the look to follow).`
      : "",
    input.hasCharacter ? "The next attached image is the account's FIXED CHARACTER: draw exactly this character (same face, hair, outfit, colors) once on the page, in a place that does not cover text." : "",
    input.hasPicture ? "The last attached image is a PICTURE chosen for this page: use it as the page's illustration, keeping it recognizable." : ""
  ].filter(Boolean);
  return [
    `You are an expert Japanese social-media art director. Draw ONE finished Instagram carousel page (page ${input.page} of ${input.total}), portrait 4:5, polished and professional, ready to post.`,
    attached.join(" "),
    `STYLE: follow the references' look closely: palette, heavy display type with outline/shadow treatments, surface texture, panels and frames, decoration density and composition. Palette hints (hex): ${colors}. ${input.summary ? `Design summary: ${input.summary}` : ""} ${input.guideline ? `Owner's guideline: ${input.guideline}` : ""}`.trim(),
    ownerColors ? ownerPalette(spec.theme) : "",
    "NEVER copy the references' words, hashtags, account names, faces, emoji, characters, illustrations or logos: copy only the look.",
    ROLE_BRIEF[role],
    input.emoji ? "EMOJI: the copy contains emoji. Draw each one as a clear, colorful, native-style emoji right where it appears in the text, at about the size of the text. Do not add emoji that are not in the copy." : "",
    input.illustrations && !input.hasPicture
      ? "ILLUSTRATION: add one original ILLUSTRATION that visualises this page's message (the subject of its heading and body), drawn in the references' illustration style and palette. Keep it clear of the text, keep it simple and recognisable at phone size, and draw no text or letters inside it."
      : "",
    "TEXT: write EXACTLY this Japanese text, character by character, with the exact kanji and kana given. Do not change, translate, shorten or add words. Every other area of the page must contain NO readable text (no lorem ipsum, no extra labels, no watermark).",
    input.texts.map(describeText).join("\n"),
    numberPlacement(input),
    'Draw NO page counter or page number (such as "2/6") anywhere on the page, even if the template or the references show one.',
    `SAFE AREA: keep all text at least 5% away from every edge; the text must be large and instantly readable on a phone.`,
    input.fix && input.fix.length > 0 ? `CORRECTION: the previous attempt drew these texts wrongly. Draw them exactly: ${input.fix.map((text) => `「${text}」`).join(" ")}.` : ""
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

/** The prompt that changes only the colors of a finished page (the one attached picture), for pages that cannot be recolored in place. */
export function buildRecolorPrompt(changes: readonly ColorChange[], fix: readonly string[] = []): string {
  const changed = changes.filter(({ from, to }) => from !== to);
  const kept = changes.filter(({ from, to }) => from === to);
  return [
    "Edit the attached picture: change ONLY its colors. This is a recolor, not a redesign.",
    `Replace these colors everywhere, including their lighter and darker shades: ${changed.map(({ from, to }) => `${from} becomes ${to}`).join("; ")}.${kept.length > 0 ? ` Keep these colors: ${kept.map(({ from }) => from).join(", ")}.` : ""}`,
    "Keep everything else identical: layout, positions, sizes, line breaks, typefaces, outlines, shadows, frame and its thickness, illustrations, people, emoji and every Japanese character. Add nothing, remove nothing, move nothing.",
    "Keep skin, hair and emoji in their natural colors. Where a text would no longer stand out from its new background, make only that text lighter or darker.",
    fix.length > 0 ? `CORRECTION: the previous attempt changed these texts. Draw them exactly: ${fix.map((text) => `「${text}」`).join(" ")}.` : ""
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

const READ_MODEL = "gpt-4.1-mini";

export interface ReadPageTextInput {
  apiKey?: string;
  /** The page picture as a data URL. */
  image: string;
  fetchImpl?: typeof fetch;
}

/** Everything readable on a page picture, as one string (a vision model transcribes it). */
export async function readPageText(input: ReadPageTextInput): Promise<{ text: string; usage: ModelUsage | undefined }> {
  if (!input.apiKey) throw new Error("OpenAI API key is not configured");
  const fetchImpl = input.fetchImpl ?? ((url, init) => fetch(url, init));
  const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: READ_MODEL,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: 'Transcribe ALL text visible in this image exactly as written, character by character (Japanese kanji, kana, digits, symbols). Do not correct, translate or complete it; if a character looks malformed, write what you actually see. Return ONLY JSON: {"lines": ["..."]} with one entry per visual line.'
            },
            { type: "image_url", image_url: { url: input.image, detail: "high" } }
          ]
        }
      ]
    })
  });
  if (!response.ok) throw new Error(`OpenAI request failed (${response.status}): ${await response.text()}`);
  const data = (await response.json()) as ChatResponse;
  let lines: unknown;
  try {
    lines = (JSON.parse(data.choices?.[0]?.message?.content ?? "{}") as { lines?: unknown }).lines;
  } catch {
    lines = undefined;
  }
  const text = Array.isArray(lines) ? lines.filter((line): line is string => typeof line === "string").join("\n") : "";
  return { text, usage: usageOf(READ_MODEL, data) };
}
