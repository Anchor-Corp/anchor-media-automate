import type { Repository } from "@ama/db";
import { bytesToDataUrl, type CanvaClient } from "@ama/integrations";
import { PPTX_MIME, renderDeckPptx, resolvePostDesign } from "@ama/renderer";
import { DEFAULT_STRUCTURE, addCost, deckExtrasFrom, parseDeckSlides, slidesJsonWith } from "@ama/shared";
import type { AccountDesign, Post, SlideImage } from "@ama/shared";
import { ensureAiPages } from "./ai-pages";
import { loadCanvaTemplateRefs } from "./canva-template";
import { loadBackgroundImages } from "./design-backgrounds";
import { imageAssetKey } from "./image-assets";

/**
 * Image bytes for the images chosen on a post, as data URLs by slot. An image whose file is gone from
 * storage is skipped: the page then simply renders its no-image layout.
 */
async function loadImageData(
  repo: Repository,
  bucket: R2Bucket | undefined,
  images: readonly SlideImage[]
): Promise<Record<string, string>> {
  if (!bucket) return {};
  const loaded = await Promise.all(
    images.map(async (image): Promise<[string, string] | null> => {
      const asset = await repo.getImageAsset(image.assetId);
      const object = asset ? await bucket.get(imageAssetKey(asset.id)) : null;
      if (!asset || !object) return null;
      return [image.slot, bytesToDataUrl(new Uint8Array(await object.arrayBuffer()), asset.contentType)];
    })
  );
  return Object.fromEntries(loaded.filter((entry): entry is [string, string] => entry !== null));
}

/** The account's fixed character as a placement with its image bytes; null when none is set or its file is gone. */
export async function loadCharacter(repo: Repository, bucket: R2Bucket | undefined, design: AccountDesign | undefined) {
  const setting = design?.character;
  if (!bucket || !setting?.assetId) return null;
  const asset = await repo.getImageAsset(setting.assetId);
  const object = asset ? await bucket.get(imageAssetKey(asset.id)) : null;
  if (!asset || !object) return null;
  return { src: bytesToDataUrl(new Uint8Array(await object.arrayBuffer()), asset.contentType), side: setting.side, size: setting.size, roles: setting.roles };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unexpected error";
}

/**
 * Render a post's slides: the post's design + copy become a PPTX, Canva imports it as an editable
 * design, and Canva's PNG export of each page is stored as the preview (one post_assets row per page).
 *
 * `reexport` skips the import and only re-exports the stored design, so edits a human made in Canva
 * show up here (preview URLs also expire; the design id is the source of truth).
 */
export async function renderPost(
  repo: Repository,
  canva: CanvaClient,
  post: Post,
  options: { reexport?: boolean; imageBucket?: R2Bucket; openAiApiKey?: string } = {}
): Promise<void> {
  try {
    await repo.updatePost(post.id, { generationStatus: "rendering", generationError: null });

    const existing = (await repo.getPost(post.id))?.assets ?? [];
    const storedDesignId = existing.find((asset) => asset.canvaDesignId)?.canvaDesignId;
    const account = await repo.getAccount(post.accountId);
    if (!account) throw new Error(`Account not found: ${post.accountId}`);

    const slides = parseDeckSlides(post.slidesJson);
    let designId = storedDesignId;
    if (!options.reexport || !designId) {
      if (!slides) throw new Error("Post has no valid slides to render");
      const extras = deckExtrasFrom(post.slidesJson);
      // Chosen once and stored, so later renders and text edits keep the same look.
      const design = resolvePostDesign(account.design?.spec, extras.design, post.id);
      if (!extras.design) {
        await repo.updatePost(post.id, { slidesJson: slidesJsonWith(slides.slides, { ...extras, design, structure: slides.structure }) });
      }
      const images = await loadImageData(repo, options.imageBucket, extras.images);
      // Artwork is optional: an account without any renders exactly as before.
      const backgrounds = options.imageBucket ? await loadBackgroundImages(options.imageBucket, account.id).catch(() => ({})) : {};
      const character = (await loadCharacter(repo, options.imageBucket, account.design).catch(() => null)) ?? undefined;
      // AI design mode: each page is drawn as one picture (only changed pages are drawn again).
      let pageImages: Record<number, string> | undefined;
      if (account.design?.aiMode.enabled && options.imageBucket) {
        // The active template's Canva design (edited by hand or not) is the approved template, when it has one.
        const activeTemplate = account.design.templates.find((item) => item.id === account.design?.activeTemplateId);
        const templateRefs =
          account.design.aiMode.fromTemplate && activeTemplate?.canva
            ? await loadCanvaTemplateRefs(canva, activeTemplate).catch((error) => {
                console.error(`canva template ${activeTemplate.id}: ${errorMessage(error)}; using the stored samples`);
                return [];
              })
            : [];
        const ai = await ensureAiPages({
          repo,
          bucket: options.imageBucket,
          openAiApiKey: options.openAiApiKey,
          account,
          postId: post.id,
          structure: slides.structure,
          fields: slides.slides,
          spec: design,
          images: extras.images,
          previous: extras.aiPages,
          fromTemplate: true,
          templateRefs
        });
        pageImages = ai.pictures;
        for (const warning of ai.warnings) console.error(`ai design ${post.id}: ${warning}`);
        await repo.updatePost(post.id, {
          slidesJson: slidesJsonWith(slides.slides, {
            ...extras,
            design: extras.design ?? design,
            structure: slides.structure,
            aiPages: ai.aiPages,
            costUsd: addCost(extras.costUsd, "images", ai.costUsd)
          })
        });
      }
      const pptx = await renderDeckPptx({ spec: design, fields: slides.slides, handle: account.instagramHandle, images, structure: slides.structure, backgrounds, character, title: post.title, pageImages });
      ({ designId } = await canva.importFile({ title: post.title, bytes: pptx, mimeType: PPTX_MIME }));
    }

    // A re-export is asked for to show hand edits made in Canva, so it must not reuse a recent export.
    const urls = await canva.exportPages(designId, { fresh: options.reexport });
    const expectedPages = slides?.structure.length ?? DEFAULT_STRUCTURE.length;
    if (urls.length !== expectedPages) {
      throw new Error(`Canva export returned ${urls.length} pages, expected ${expectedPages}`);
    }
    await repo.replacePostAssets(
      post.id,
      urls.map((imageUrl, slideIndex) => ({ imageUrl, slideIndex, canvaDesignId: designId }))
    );
    await repo.updatePost(post.id, { generationStatus: "ready", generationError: null });
  } catch (error) {
    await repo.updatePost(post.id, { generationStatus: "failed", generationError: errorMessage(error) });
    throw error;
  }
}
