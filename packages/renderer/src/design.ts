import { roleOf, type SlideRole } from "@ama/shared";
import { applySpecPatch, DEFAULT_DESIGN_SPEC, ensureReadable, type DesignSpec } from "./spec";
import { parseSpecPatch, usageOf, type ChatResponse, type ModelUsage } from "./nl";

const MODEL = "gpt-4.1";

/** How far the design may depart from the references: stay close, balance, or push into a distinctive look. */
export const CREATIVITY_LEVELS = ["replica", "faithful", "balanced", "bold"] as const;
export type Creativity = (typeof CREATIVITY_LEVELS)[number];

const CREATIVITY_DIRECTIVE: Record<Creativity, string> = {
  replica: `Creativity level: REPLICA. Match the references as exactly as the fields allow, as if tracing their look. Use the measured pixel palettes for every color (do not round them to "nicer" colors). Turn ON every treatment that appears in ANY reference and turn OFF everything that appears in none: heading depth (outline, shadow, layered), surface texture, cover tag, swipe cue, thought bubble, boxed highlight, list box, title tab, ghost number, huge cover title, big/small statement hierarchy. Give every distinct page its own "roles" override (cover, empathy, ...) so each matches its own reference. Match relative type sizes, alignment and density. Do not invent anything the references do not show. Copy the LOOK only: never copy their text, hashtags, names, faces, characters, emoji, illustrations or logos.`,
  faithful: "Creativity level: FAITHFUL. Stay close to the references: reproduce what is visible in them and do not add effects, textures, bubbles or boxes that the references do not show.",
  balanced: "Creativity level: BALANCED. Follow the references, and add the expressive tools below only where they clearly raise impact.",
  bold: `Creativity level: BOLD. Keep the spirit of the references but make the result unmistakably distinctive, not a tidy copy. Commit to a strong palette (two dominant colors plus one vivid accent that is used sparingly), and actively use the expressive tools wherever they raise impact: a surface texture, a layered outline+shadow headline ("layered" depth), boxed highlights, a thought bubble, a ghost number behind point pages, a swipe cue and cover tag, a title tab on content pages, large emphasized words (emphasisScale up to 1.5) and the "poster" hierarchy (a big statement sentence with smaller support). Choose the dense layout ONLY when the references clearly pack many small sentences on each page: dense shrinks the type, so never pick it just to look busy; creative impact comes from big type and contrast, not from small text. Give each kind of page its own character through "roles": a loud, high-contrast cover; calmer content pages; a punchy closing page. Surprise the viewer, but every text must stay instantly readable on a phone.`
};

export interface ReferenceInput {
  /** Defaults to balanced. */
  creativity?: Creativity;
  guideline?: string;
  /** Where the screenshots come from (an Instagram handle or link). Stored as a note only, never fetched. */
  referenceNote?: string;
}

/** Prompt for turning reference screenshots + a written guideline into a full design. */
export function buildReferencePrompt({ guideline, referenceNote, creativity = "balanced" }: ReferenceInput): string {
  return `You are an art director designing an Instagram carousel (1080x1350 pages, Japanese copy) that stops people mid-scroll. Make it creative and eye-catching: confident color contrast, bold type with a clear hierarchy, a memorable cover, and a distinct personality instead of a safe, generic template. Creativity never comes before legibility: the text must stay instantly readable on a phone.

The attached images are the reference posts the new design must follow. They are the primary source of the look, so borrow from them directly: copy how the elements are arranged (where the number, heading and body sit, how the page is split, alignment, spacing and density), how legible they are (text size and weight against the background, contrast, how the heading is set off), and their frame and panel treatment (frame style, corner roundness, borders, decoration), plus their actual color palette (read the real background, panel, heading, accent and bar colors from the pixels; do not substitute a generic palette). Reproduce all of this as closely as the fields below allow. Never copy any text, characters, illustrations or logos.

${CREATIVITY_DIRECTIVE[creativity]}
${referenceNote?.trim() ? `\nReference source: ${referenceNote.trim()}` : ""}${guideline?.trim() ? `\n\nWritten guideline from the account owner. It adds to the references: use it for things the images do not show and for explicit rules (things to avoid, tone). Explicit rules in it (for example how numbers, headings or alignment must look) take priority over the references: obey them even where the references differ. For everything it does not state, follow the references:\n${guideline.trim()}` : ""}

Return ONLY a JSON object:
{
  "summary": "one or two sentences describing the design you chose, in Japanese",
  "theme": { "bg", "card", "ink", "primary", "accent", "onAccent", "bar", "onBar", "accentAlternates" },
  "type": { "headWeight", "bodyWeight", "headScale", "bodyScale", "numScale", "underlineHeads", "emphasisColor", "emphasisScale", "emphasisUnderline", "hierarchy", "boxFill", "boxInk", "depth", "depthColor", "depthAccent", "letterSpacing" },
  "layout": { "numberAlign", "headAlign", "bodyAlign", "frame", "radius", "decor", "texture", "hugeCover", "ghostNumber", "swipeCue", "coverTag", "titleTab", "bubble", "structure", "density", "variety" },
  "roles": { "cover"|"empathy"|"point"|"pick"|"cta": { "theme": { "bg", "card", "ink", "primary", "bar", "onBar" }, "type": { "headWeight", "bodyWeight", "headScale", "bodyScale", "numScale", "underlineHeads" }, "layout": { "numberAlign", "headAlign", "bodyAlign", "frame", "radius", "decor", "structure" } } }
}
Rules:
- Colors are hex like "#1a2b3c". bg = page background, card = panel surface, ink = body text, primary = headings/numbers/frame, accent = pills + decoration, onAccent = text on accent, bar = bottom bar + dark panels, onBar = text on the bar. Keep text readable (dark on light, light on dark).
- accentAlternates: 2-4 other accent colors that fit the same palette; each post will use one of them so posts do not all look identical.
- headWeight/bodyWeight 300-900; headScale/bodyScale 0.8-1.1 (never enlarge: copy is length-limited); numScale 0.6-1.2; letterSpacing -0.02..0.1 (em).
- emphasisColor: color of the keywords the copy marks for emphasis (hex; take it from the references' highlighted words, usually a vivid orange/red/yellow that reads on the card). emphasisScale 1-1.5: how much larger those words are (1.2 typical; bigger when the references blow up key words). emphasisUnderline: true when the references underline key words.
- depth: how heading/title/number text gets 3D presence: "none" | "shadow" (hard drop shadow) | "outline" (thick outline) | "extrude" (stacked extrusion) | "layered" (a colored outline plus a hard offset shadow behind it, like a sticker headline: pick it when the big text has a visible outline AND a shadow). Choose it when the references' big text looks raised, shadowed or outlined; depthColor is the shadow/outline color (hex, dark and clearly different from the text color); for "layered", depthAccent is the outline color (often a saturated red/orange/navy) and depthColor the shadow behind it.
- hierarchy: "poster" when the reference content pages open with one large punchy statement followed by smaller supporting text (a clear big/small contrast inside the body), "standard" when the body is one even block of text.
- boxFill / boxInk: for the boxed highlight (one key word shown as big colored text on a filled box, like the red "言葉遣い" on a white box): the box color (often white or cream) and the text color on it (a strong red/orange/navy readable on the box).
- hugeCover: true when the reference cover sets its title in huge heavy type that fills most of the page (poster-style, 2-4 big lines); false for a modest title.
- ghostNumber: true when the point pages show a huge faint number behind the content. swipeCue: true when the cover has a "swipe" cue. coverTag: true when the cover has a small tag/label pill (like a hashtag or account name) near the top. titleTab: true when content pages show a small title tab in the top-left corner.
- bubble: true when the references show a problem/worry page as a thought bubble (a white rounded box with a small tail) rather than a colored bar.
- texture: the page surface seen in the references: "linen" (woven fabric), "paper" (soft paper) or "grain" (fine noise); "none" for flat color. Textures are subtle overlays on the background and panel colors; pick one only when the references clearly show a surface texture.
- density: "dense" when the references pack a lot of text and small elements on each page (like information-heavy finance/career accounts: many short sentences per page); "standard" for airy pages with little text.
- No panel: when a reference page has no inset panel (its text sits directly on a full-page color, like white text on a full-bleed blue page), give that page's role frame "none", its bg the page color from the pixels, and ink/primary the text color. Do NOT invent a white or cream card the reference does not have; the "card" color is only for pages that really show an inset panel.
- Numbers: the design and position of the page numbers (numberAlign, numScale, depth, ghostNumber) must be identical on every page that shows one. Do not override numberAlign or numScale in "roles" unless the guideline explicitly asks for it, so all numbers line up the same way.
- numberAlign/headAlign/bodyAlign: "left"|"center"|"right". frame: "outline"|"filled"|"none". radius: 0-64. decor: "blobs"|"dots"|"stripes"|"none". structure: how the content pages are arranged: "classic" (number, heading pill, text stacked), "split" (number in a left column, heading and text on the right), "banner" (heading in a colored band on top, text below). variety: how much each post may deviate: "none"|"subtle"|"lively".
- theme / type / layout describe the most common kind of page (the content pages). "roles" is for the kinds of page that clearly look different in the references (typically the cover and the closing page: a darker or more colorful panel, another frame or decoration). For such a role give only the fields that differ, using colors from that page's reference; leave a role out when it looks like the rest. The accent stays shared, so do not put it in a role.
Omit anything you are unsure about.

Some images are labelled with the page of the carousel they show (page 1 is the cover, the last page is the closing call to action). Pages of different roles may look different (the cover often has stronger colors, a dark panel or bigger type): describe each such page's own look in its role (see above) and keep the base design for the content pages. When several images show the same page, find what they share.`;
}

/** "Reference image 2 - page 3 of the carousel (point)": tells the model what each screenshot is. */
export function referenceLabel(index: number, page: number | null | undefined, structure?: readonly SlideRole[], palette?: string): string {
  const role = page && structure ? roleOf(structure, page) : null;
  const where = page ? ` - page ${page} of the carousel${role ? ` (${role})` : ""}` : "";
  const colors = palette ? `. Measured dominant colors (hex, share of the image; use these exact hex values for the matching surfaces instead of estimating): ${palette}` : "";
  return `Reference image ${index + 1}${where}${colors}`;
}

export interface DesignRequest extends ReferenceInput {
  apiKey?: string;
  /** Screenshots as data URLs or https URLs. */
  images: readonly string[];
  /** Which page of the carousel each image shows (1 = cover), same order as `images`; null/0 = not said. */
  pages?: ReadonlyArray<number | null>;
  /** Measured dominant colors of each image ("#1d4a43 62%, ..."), same order as `images`; "" = not measured. */
  palettes?: readonly string[];
  /** The account's page structure, to name the role of a numbered page. */
  structure?: readonly SlideRole[];
  fetchImpl?: typeof fetch;
}

/** Reference screenshots (+ guideline) -> the account's DesignSpec, passed through the readability guardrail. */
export async function requestDesignFromReferences(
  input: DesignRequest
): Promise<{ spec: DesignSpec; summary: string; usage: ModelUsage | undefined }> {
  if (input.images.length === 0 && !input.guideline?.trim()) {
    throw new Error("Add reference screenshots or a design guideline");
  }
  if (!input.apiKey) throw new Error("OpenAI API key is not configured");
  const fetchImpl = input.fetchImpl ?? ((url, init) => fetch(url, init));
  const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${input.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: buildReferencePrompt(input) },
            ...input.images.flatMap((url, index) => [
              { type: "text", text: referenceLabel(index, input.pages?.[index], input.structure, input.palettes?.[index]) },
              { type: "image_url", image_url: { url, detail: "high" } }
            ])
          ]
        }
      ]
    })
  });
  if (!response.ok) throw new Error(`OpenAI request failed (${response.status}): ${await response.text()}`);
  const data = (await response.json()) as ChatResponse;
  const patch = parseSpecPatch(data.choices?.[0]?.message?.content ?? "");
  const summary = typeof patch.summary === "string" ? patch.summary : "";
  return { spec: ensureReadable(applySpecPatch(DEFAULT_DESIGN_SPEC, patch)), summary, usage: usageOf(MODEL, data) };
}
