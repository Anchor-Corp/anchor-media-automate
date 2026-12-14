"use client";

import { designSpecSchema, ensureReadable } from "@ama/renderer/src/spec";
import { Icon } from "../icon";
import { Spinner } from "../ui/spinner";
import type { AccountDesignView, DesignTemplateView } from "../../lib/api";
import { AiSampleImage } from "./ai-sample-image";
import { SlidePreview } from "./design-summary";
import { NEW_TEMPLATE_ID, type TemplateActivity } from "./template-activity";
import type { AiSampleUrls, BackgroundUrls } from "./use-account-design";

const TEMPLATE_LIMIT = 12;

interface TemplateManagerProps {
  design: AccountDesignView;
  handle: string;
  busy: boolean;
  backgrounds?: BackgroundUrls;
  /** Pictures the AI design mode drew for the templates (by template id and page). Shown instead of the template-drawn cover. */
  aiSamples?: AiSampleUrls;
  /** The template being applied right now. */
  applyingId?: string | null;
  /** Work running on each template (by id; NEW_TEMPLATE_ID is one still being made), shown over its card. */
  activity?: Readonly<Record<string, TemplateActivity>>;
  onNew: () => void;
  onApply: (id: string) => Promise<boolean>;
  /** Open the template with all its pages. */
  onView: (template: DesignTemplateView) => void;
  onEdit: (template: DesignTemplateView) => void;
  onDelete: (id: string) => Promise<boolean>;
}

/** The design that a stored template draws with (older templates lack newer fields, which get their defaults). */
function specOf(template: DesignTemplateView) {
  return ensureReadable(designSpecSchema.parse(template.spec));
}

/** A loader over a card while its template is being worked on. */
function ActivityOverlay({ activity }: { activity: TemplateActivity }) {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 8, borderRadius: 8, background: "rgba(255, 255, 255, 0.78)", color: "var(--accent)", textAlign: "center", fontSize: 12, fontWeight: 700, pointerEvents: "none" }}
    >
      {activity.waiting ? <span className="status-dot wait" /> : <Spinner size={22} />}
      <span>{activity.label}</span>
    </div>
  );
}

/** Saved designs of the account: create one, open it, edit it, apply it (the replaced look is kept) or delete it. */
export function TemplateManager({ design, handle, busy, backgrounds, aiSamples = {}, applyingId = null, activity = {}, onNew, onApply, onView, onEdit, onDelete }: TemplateManagerProps) {
  const full = design.templates.length >= TEMPLATE_LIMIT;
  const remove = async (template: DesignTemplateView) => {
    if (window.confirm(`「${template.name}」を削除しますか?`)) await onDelete(template.id);
  };
  return (
    <div className="stack gap-8">
      <div className="row gap-8" style={{ alignItems: "center", justifyContent: "space-between" }}>
        <h3 className="pane-title" style={{ margin: 0 }}>保存したテンプレート</h3>
        <button className="btn outline sm" disabled={busy || full} onClick={onNew}>
          <Icon name="plus" size={12} />新規作成
        </button>
      </div>
      {design.templates.length === 0 && !activity[NEW_TEMPLATE_ID] ? (
        <p className="muted small" style={{ margin: 0 }}>まだテンプレートがありません。「新規作成」から作れます。作っても、いま使っているデザインは変わりません。</p>
      ) : (
        <div className="row gap-12" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
          {design.templates.map((template) => {
            const active = template.id === design.activeTemplateId;
            const aiCover = design.aiMode.enabled ? aiSamples[template.id]?.[1] : undefined;
            const working = activity[template.id];
            return (
              <div key={template.id} className="stack gap-8" style={{ width: 150, minWidth: 0 }}>
                <div style={{ position: "relative" }} aria-busy={working && !working.waiting ? true : undefined}>
                <button type="button" aria-label={`${template.name}の全${template.structure.length}ページを見る`} title={`全${template.structure.length}ページを見る`} onClick={() => onView(template)} style={{ padding: 0, border: 0, background: "none", cursor: "zoom-in", textAlign: "left" }}>
                  {aiCover ? (
                    <AiSampleImage src={aiCover} width={150} label={`${template.name}の1ページ目(AI)`} />
                  ) : (
                    <SlidePreview spec={specOf(template)} index={1} handle={handle} width={150} backgrounds={backgrounds} structure={template.structure} />
                  )}
                </button>
                {working ? <ActivityOverlay activity={working} /> : null}
                </div>
                <strong className="small" style={{ overflowWrap: "anywhere", wordBreak: "break-all" }}>{template.name}{active ? " (適用中)" : ""}</strong>
                <div className="row gap-4" style={{ flexWrap: "wrap" }}>
                  <button className="btn primary sm" disabled={busy || active} onClick={() => void onApply(template.id)}>{applyingId === template.id ? <><Spinner />切り替え中…</> : "適用"}</button>
                  <button className="btn outline sm" disabled={busy} onClick={() => onEdit(template)}>編集</button>
                  <button className="btn outline sm" onClick={() => onView(template)}>全{template.structure.length}ページ</button>
                  <button className="icon-btn" aria-label={`${template.name}を削除`} disabled={busy} onClick={() => void remove(template)}>
                    <Icon name="x" size={12} />
                  </button>
                </div>
              </div>
            );
          })}
          {activity[NEW_TEMPLATE_ID] ? (
            <div className="stack gap-8" style={{ width: 150, minWidth: 0 }}>
              <div aria-busy="true" style={{ position: "relative", width: 150, aspectRatio: "4 / 5", borderRadius: 8, border: "1px dashed var(--line-strong)" }}>
                <ActivityOverlay activity={activity[NEW_TEMPLATE_ID]!} />
              </div>
              <strong className="small muted">新しいテンプレート</strong>
            </div>
          ) : null}
        </div>
      )}
      {full ? <p className="muted small" style={{ margin: 0 }}>テンプレートは最大{TEMPLATE_LIMIT}件までです。</p> : null}
    </div>
  );
}
