"use client";

import { designSpecSchema, ensureReadable } from "@ama/renderer/src/spec";
import { Spinner } from "../ui/spinner";
import { Modal } from "../modals/modal";
import type { DesignTemplateView } from "../../lib/api";
import { AiSampleImage } from "./ai-sample-image";
import { SlidePreview } from "./design-summary";
import type { AiSampleUrls, BackgroundUrls } from "./use-account-design";

interface TemplatePreviewModalProps {
  template: DesignTemplateView;
  handle: string;
  /** The AI design mode is on: pages can be drawn by the image model. */
  aiOn: boolean;
  busy: boolean;
  /** What the design page is busy with. */
  busyKind?: string | null;
  backgrounds?: BackgroundUrls;
  aiSamples: AiSampleUrls;
  /** The AI samples being drawn right now. */
  aiDrawing: { scope: string; pages: readonly number[] } | null;
  /** `force`: draw again even if the pictures already show this copy and look. */
  onDrawSample: (templateId: string, pages?: number[], force?: boolean) => Promise<boolean>;
  /** Send the drawn pages to Canva again (a new design). */
  onSendToCanva: (templateId: string) => Promise<boolean>;
  /** Show what is in Canva now (after hand edits there). */
  onFinalize: (templateId: string) => Promise<boolean>;
  onClose: () => void;
}

/** Every page of a saved template, with the buttons that draw its pages with the AI. */
export function TemplatePreviewModal({ template, handle, aiOn, busy, backgrounds, aiSamples, aiDrawing, busyKind, onDrawSample, onSendToCanva, onFinalize, onClose }: TemplatePreviewModalProps) {
  const spec = ensureReadable(designSpecSchema.parse(template.spec));
  const pages = template.structure.map((_, index) => index + 1);
  const drawing = aiDrawing?.scope === template.id;
  const finalizing = busyKind === "canva-finalize";
  const hasSamples = aiOn && pages.some((page) => aiSamples[template.id]?.[page]);
  const drawingPage = (page: number) => drawing && (aiDrawing!.pages.length === 0 || aiDrawing!.pages.includes(page));

  return (
    <Modal
      title={template.name}
      icon="sparkles"
      width={720}
      onClose={onClose}
      footer={
        <>
          <button className="btn outline" onClick={onClose}>閉じる</button>
          {aiOn && hasSamples ? (
            template.canva ? (
              <>
                <a className="btn outline" href={template.canva.editUrl} target="_blank" rel="noreferrer">Canvaで開く</a>
                <button className="btn outline" disabled={busy} title="Canvaで手直しした内容をこのテンプレートのページとして確定します(投稿もこの内容を参考に作ります)" onClick={() => void onFinalize(template.id)}>
                  {finalizing ? <><Spinner />取り込み中…</> : template.canva.finalizedAt ? "Canvaの内容で更新" : "Canvaの内容で確定"}
                </button>
              </>
            ) : (
              <button className="btn outline" disabled={busy} onClick={() => void onSendToCanva(template.id)}>Canvaに送る</button>
            )
          ) : null}
          {aiOn ? (
            <button className="btn primary" disabled={busy} onClick={() => void onDrawSample(template.id, pages, hasSamples)}>
              {drawing ? <><Spinner />AIで描いています…</> : hasSamples ? `AIで全${pages.length}ページを描き直す` : `AIで全${pages.length}ページを描く`}
            </button>
          ) : null}
        </>
      }
    >
      <div className="row gap-12" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
        {pages.map((page) => {
          const ai = aiOn ? aiSamples[template.id]?.[page] : undefined;
          return (
            <div key={page} className="stack gap-4">
              <span className="muted small">{page}ページ目</span>
              {ai ? (
                <AiSampleImage src={ai} width={200} label={`${template.name}の${page}ページ目(AI)`} />
              ) : (
                <SlidePreview spec={spec} index={page} handle={handle} width={200} backgrounds={backgrounds} structure={template.structure} />
              )}
              {aiOn && !ai ? (
                <button className="btn outline sm" disabled={busy} onClick={() => void onDrawSample(template.id, [page])}>
                  {drawingPage(page) ? <><Spinner />描いています…</> : "このページをAIで描く"}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
