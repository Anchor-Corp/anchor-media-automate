# Feature: Account design

How a post gets its look, without anyone building Canva templates.

## Flow

1. **References.** On the デザイン page the owner adds screenshots of reference posts (up to 8) and optionally a reference account link/handle. The link is only stored as a note: Instagram is never fetched.
2. **Guideline.** A written design guideline (tone, color feel, weight, what to avoid) next to the references. It wins over the references where they disagree.
3. **Derive.** `POST /accounts/:id/design/analyze` sends the screenshots + guideline to a vision model, which returns a `DesignSpec` (colors, type weights, corner radius, decoration, alternate accent colors, how much each post may vary). The spec is validated field by field and passed through a readability guardrail (WCAG contrast; text colors are swapped if unreadable).
4. **Per post.** Each new post gets the account design varied by its id (`varySpec`): accent color from the account's alternates, number alignment, and (when `variety` is `lively`) heading underline and decoration. `variety: none` keeps every post identical.
5. **Regenerate.** In the editor, 「デザインを再生成」 takes a free-text prompt ("番号は左、見出しは下線なし、明るく"). The model returns a partial spec which is merged into the post's current design (the account guideline is part of the prompt). Without a prompt the account design is varied again. Text is never touched.

## Slide structure (page count and roles)

An account has a page structure: an ordered list of page roles (`cover`, `empathy`, `point`, `pick`, `cta`), 3-10 pages, cover first, CTA last, at least one point page. The default is the 8 pages every post used to have.

- Set on the デザイン page (or in the onboarding step): infer it from the reference screenshots (`POST /accounts/:id/structure/analyze`, saved as a proposal) and adjust by hand (`PUT /accounts/:id/structure`, normalized to a valid structure).
- It applies to new posts. A post stores the structure it was made with (`slides_json.structure`; posts without one are the default 8 pages), so editing, regenerating and re-rendering stay consistent after the account's structure changes.
- Field keys stay `s{page}_{name}` (`s3_head`...), so the default structure has exactly the keys it always had. Character limits are per role (`ROLE_FIELDS` in `@ama/shared`).
- The creation agent gets the page list and fills exactly those fields; the renderer, the Canva import and the editor all follow the structure.

## Onboarding

Adding an account is a step-by-step wizard; see [`onboarding.md`](./onboarding.md).

## Where things live

- `@ama/renderer`: `DesignSpec` + guardrails (`spec.ts`), variation (`vary.ts`), reference/prompt → spec (`design.ts`, `nl.ts`), Japanese line wrapping (`wrap.ts`), HTML preview (`html.ts`, used by the デザイン page) and PPTX output (`pptx.ts`, used for Canva).
- `accounts.design_json`: `{ spec, guideline, referenceNote, summary, updatedAt, analysisCostUsd, structure, structureSummary }`.
- `posts.slides_json.design` / `.designPrompt`: the design a post was rendered with and the last prompt.

## Structure and images

- `layout.structure` arranges the content pages: `classic` (number, heading pill, text stacked), `split` (number column + accent rule on the left, heading and text on the right) or `banner` (heading in a colored band on top). With `variety: lively` a post may also switch structure (30% of posts).
- Every page is described once as a flat list of elements (`layoutSlide`); the HTML preview and the PPTX for Canva are both drawn from it, so they match. Text is wrapped at word boundaries by our own code before it is drawn.
- A page with an image (an uploaded asset or an AI illustration chosen by the creation agent) gets an image layout. The whole image is shown (never cropped), centered in its box. Uploaded assets come from R2; AI illustrations use the account's image style prompt (model `gpt-image-1-mini`).

## Templates, emphasis, depth and density

- **Templates.** The デザイン page lists the account's saved templates (snapshots of spec + structure, `accounts.design_json.templates`, max 12). 「新規作成」 opens a modal where a template is made (copy of the live design, or derived from references + guideline + its own page structure); creating never changes the live design. 「適用」 makes a template live and keeps the look it replaces as a template (`applyTemplate` in `@ama/shared`); re-deriving the design also backs up the old one first.
- **Editing a template.** 「編集」 on a template opens a modal (`TemplateEditModal`, `PATCH /accounts/:id/design/templates/:templateId`): name, the written guideline and reference note (stored on the template since it was made; older templates start empty), and the side the page numbers use. 「保存」 changes only those; 「ガイドラインで作り直す」 (`regenerate`) derives the look again from the saved references and the edited guideline, keeping the template's page structure. Choosing a number side runs `unifyNumberPlacement`, which also removes per-role `numberAlign` / `numScale` overrides so every page draws its number the same way. Editing the template that is in use updates the live design too (`updateTemplate` in `@ama/shared`).
- **Changing colors.** 「色を変更」 on the live design picks new theme colors (`recolorSpec`: page overrides and text effects that are shades of a changed color follow it). `POST /accounts/:id/design/recolor` saves the result as the next version of the template in use (「A_ver 4」 -> 「A_ver 5」, `addRecoloredVersion`) and puts it in use; the old template stays, and a live design that is no template is kept as one first. With the AI design mode on this is a queue job (`recolor-job.ts`), so it goes on when the page is reloaded or closed: the current pictures are first recolored pixel by pixel (`recolorPicture`: layout, text and drawings stay, no AI cost) into a scope of their own (`recolor`); only a page that turns from light to dark or back, or has no picture yet, goes to the image model, with a recolor-only prompt, and only when every page is there does the new template get them, go in use and go to Canva. The page polls `GET .../design/recolor` for progress. `theme.ownerColors` makes the palette win over references, summary and guideline in every page prompt. If some pages failed, nothing has changed yet, and choosing the same colors again draws just the missing pages. Pictures of posts already made do not change.
- **Emphasis.** Copy may wrap key words in `{{ }}`. They are drawn larger / colored / underlined (`type.emphasisColor|Scale|Underline`); markers never count toward character limits (`stripEmphasis`), and the creation agent is told to use them. The color falls back to a readable highlight on dark cards.
- **Depth.** `type.depth` (`none | shadow | outline | extrude`, color `depthColor`) gives headings, titles and numbers a 3D look. HTML draws all three; PPTX uses a text shadow/outline (extrude is approximated by a longer shadow).
- **Density.** `layout.density: dense` allows more copy per field (`denseMax` in `ROLE_FIELDS`; limits are passed to the creation agent and validation via `Density`), draws the body one sentence per line in smaller type with a taller box, and compacts the heading/number area. Type shrinks to fit the box. The editor's hard limit is the dense one.
- **Texture.** `layout.texture` (`linen | paper | grain`) overlays a generated surface on the page and card. It is a real gray+alpha PNG made in code (`texture.ts`, 360x450, scaled 3x; light threads on dark pages, dark on light ones), so the HTML preview and the PPTX that Canva imports match. Low alpha by design: it never hurts legibility.
- **Layered text.** `type.depth: layered` draws an outline (`depthAccent`) with a hard offset shadow (`depthColor`) behind it, the sticker-headline look; PPTX gets both an outline and a shadow.
- **Blocks.** Parts beyond number/heading/body, all driven by the spec and by light markup in the existing fields (no schema change): `[[word]]` is a boxed highlight (big `boxInk` text on a `boxFill` box); a body whose 2+ lines all start with `×`, `✓` or `・` is drawn as a rounded white list box (NG marks in `boxInk`); `layout.bubble` turns the empathy heading into a thought bubble with a tail; `layout.pageCounter` shows `n/N` on content pages. The creation agent is told when to use each. The editor shows `{{語}}` / `[[語]]` hints.
- **Creativity level.** Creating a template from references takes `faithful | balanced | bold` (`creativity`): faithful reproduces only what the references show, bold pushes into a distinctive look (strong palette, textures, layered text, bubbles, per-role character). `hugeCover` sets the cover title as large as the page allows (poster-style).
- **Role patches** (`spec.roles`) hold only what differs from the base design. They are parsed without defaults, so a texture, depth or bubble set on the base is not switched off on the cover or empathy page. The depth colors are guarded so the shadow/outline never blends into the card.
- **Hierarchy.** `type.hierarchy: poster` sets the first sentence of a body large in the heading color (a statement) with the rest smaller beneath it, and compacts the number/heading area so the text gets the panel. The creation agent is told to open every body with one punchy sentence. List boxes are sized to their lines.
- **Creative parts** (all off by default, set by the derived design): `ghostNumber` (a huge faint point number behind point pages), `swipeCue` ("スワイプ ▶" on the cover), `coverTag` (the account handle as a pill on the cover), `titleTab` (the post title in a tab at the top left of content pages; `LayoutInput.title`). Pages that carry a picture use a larger body size (54px) with a compact number/heading.
- **Pictures.** When registered assets or AI illustrations are available, the creation agent must put a picture on at least half of the content pages (everything but cover and closing page): registered assets first (same asset may repeat), and for pages with no fitting asset a slide-specific generated illustration (`imagePrompts`, at most 6 per deck, about $0.034 each). `validateDeck` rejects fewer pictures so the agent retries.
- **AI design mode** (`accounts.design_json.aiMode`, off by default; model `gpt-image-2`, quality medium/high). Instead of laying a page out from the template, the image model draws the whole page (text included) from the account's reference screenshots, the page's exact copy, the fixed character and the picture placed on that page. A vision model reads the page back (`readPageText`); texts that are wrong (`missingTexts`) are drawn again with a correction, up to 3 attempts per page. The chosen number side (`layout.numberAlign`) is part of the prompt (`NUMBER PLACEMENT`, on pages that carry a number), so every numbered page puts the number on the same side even though each page is drawn on its own. Pages are stored in the image bucket (`ai-pages/<post>/<page>-<hash>.png`, `slides_json.aiPages`); a page whose copy and look did not change keeps its picture, so editing one page redraws only that page. The PPTX that goes to Canva then holds one full-bleed picture per page: text can no longer be edited in Canva (edit the copy in the editor and render again). Measured: 6 pages at medium quality cost $0.077 per page.
- **Fixed character.** The account's `character` (an asset-library image, side, size, page kinds) is drawn in the lower corner behind the text on every chosen page.
- All of these are part of the derived `DesignSpec`, so another account gets the same quality by setting its own references/guideline.

## Cost tracking

Costs are measured from the models' token usage, not estimated: `slides_json.costUsd { copy, images, design }` per post (a regeneration adds to it) and `accounts.design_json.analysisCostUsd` for deriving a design. The editor shows the per-post total.

Measured on the local stack: deriving a design from 3 screenshots about $0.008; copy for one post $0.024-0.032; one AI illustration about $0.034 (it was generated from reference images); rendering and Canva cost nothing.

## Limits

- Canva stores two font weights from a PPTX (normal/bold), so weights 300-900 collapse to two steps there. The HTML preview shows all nine.
- Manual edits in Canva are lost if the slide text is edited in the app afterwards (that creates a new import). Use "プレビューを更新" to re-export after editing in Canva.
- Structure inference is only as good as the number of pages of one post you provide as screenshots.
- The page types (cover / empathy / point / pick / CTA) are fixed in code; the design chooses among a few arrangements of the content pages.
