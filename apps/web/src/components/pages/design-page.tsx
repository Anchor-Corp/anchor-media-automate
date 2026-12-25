"use client";

import type { ThemeColors } from "@ama/renderer/src/recolor";
import { useState } from "react";
import { imageAssetFileUrl } from "../../lib/api";
import { Spinner } from "../ui/spinner";
import { PageTopbar } from "../ui/page";
import { useWorkspace } from "../workspace-context";
import { liveAiSamplesFor } from "../design/active-template";
import { AiModeSettings } from "../design/ai-mode-settings";
import { CharacterSettings } from "../design/character-settings";
import { DesignActivity } from "../design/design-activity";
import { DesignSummary, samplePagesFor } from "../design/design-summary";
import { TemplateCreateModal } from "../design/template-create-modal";
import { TemplatePreviewModal } from "../design/template-preview-modal";
import { TemplateEditModal } from "../design/template-edit-modal";
import { TemplateManager } from "../design/template-manager";
import { useAccountDesign } from "../design/use-account-design";
import type { DesignTemplateView } from "../../lib/api";
import { useDataUrl } from "../design/use-data-url";

/** The account's design: its saved templates first; a new one is made in a modal. */
export function DesignPage() {
  const { accounts, activeAccountId, apiReady } = useWorkspace();
  const account = accounts.find((a) => a.id === activeAccountId);
  const state = useAccountDesign(activeAccountId);
  const { design, busy } = state;
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<DesignTemplateView | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const viewing = design?.templates.find((template) => template.id === viewingId) ?? null;
  const handle = account?.handle ?? "@account";
  const activeTemplate = design?.templates.find((template) => template.id === design.activeTemplateId);
  const characterSetting = design?.character;
  const characterSrc = useDataUrl(characterSetting?.assetId ? imageAssetFileUrl(characterSetting.assetId) : null);
  const character =
    characterSetting && characterSrc
      ? { src: characterSrc, side: characterSetting.side, size: characterSetting.size, roles: characterSetting.roles }
      : undefined;

  return (
    <>
      <PageTopbar title="デザインテンプレート" />
      <section className="pane grow pad-32">
        {!apiReady ? <p className="empty">API未接続です</p> : null}
        {apiReady && design === null ? <p className="empty">読み込み中…</p> : null}
        {design ? (
          <div className="stack gap-24">
            <DesignActivity
              busy={busy}
              canvaSending={state.canvaSending}
              canvaWait={state.canvaWait}
              canvaSecondsLeft={state.canvaSecondsLeft}
              onSendNow={(templateId) => void state.sendToCanva(templateId)}
              onCancelWait={state.cancelCanvaWait}
            />
            <TemplateManager
              design={design}
              handle={handle}
              busy={busy !== null}
              backgrounds={state.backgrounds}
              aiSamples={state.aiSamples}
              applyingId={state.applyingId}
              activity={state.templateActivity}
              onView={(template) => setViewingId(template.id)}
              onNew={() => setCreating(true)}
              onApply={async (templateId) => {
                const applied = await state.applyTemplate(templateId);
                // Show the design now in use, where the applied template appears.
                if (applied) requestAnimationFrame(() => document.getElementById("current-design")?.scrollIntoView({ behavior: "smooth", block: "start" }));
                return applied;
              }}
              onEdit={setEditing}
              onDelete={state.deleteTemplate}
            />
            <AiModeSettings aiMode={design.aiMode} disabled={busy !== null || !apiReady} onSave={state.saveAiMode} />
            <CharacterSettings accountId={activeAccountId} character={design.character} disabled={busy !== null || !apiReady} onSave={state.saveCharacter} />
            <div className="stack gap-12" id="current-design">
              <h3 className="pane-title" style={{ margin: 0 }}>
                いま使っているデザイン
                {activeTemplate ? <span className="muted small"> — テンプレート「{activeTemplate.name}」を適用中</span> : null}
              </h3>
              {state.failedRecolor ? (
                <div className="row gap-8" role="alert" style={{ alignItems: "center", flexWrap: "wrap" }}>
                  <span className="warn-text small">{state.failedRecolor.error ?? "色を変更できませんでした"}</span>
                  <button className="btn primary sm" disabled={busy !== null || !apiReady} onClick={() => void state.recolor(state.failedRecolor?.colors as ThemeColors)}>同じ色でもう一度試す</button>
                  <button className="btn outline sm" onClick={() => void state.dismissRecolor()}>閉じる</button>
                </div>
              ) : null}
              <DesignSummary key={`${activeAccountId}:${design.activeTemplateId}`} onRecolor={state.recolor} recolorDisabled={busy !== null || !apiReady} design={design} handle={handle} backgrounds={state.backgrounds} references={state.referenceUrls} character={character} aiSamples={liveAiSamplesFor(design, state.aiSamples)} onDrawAiSamples={() => state.drawAiSamples("live", samplePagesFor(design.structure, state.referenceUrls))} busy={busy === "ai-samples"} />
              {state.backgroundsEnabled && !design.aiMode.enabled ? (
                <div className="row gap-8" style={{ alignItems: "center", flexWrap: "wrap" }}>
                  <button className="btn outline sm" disabled={!apiReady || busy !== null || !design.hasDesign} onClick={() => void state.regenerateBackgrounds()}>
                    {busy === "backgrounds" ? <><Spinner />背景を作成中…</> : state.backgroundCount > 0 ? "背景アートを作り直す" : "背景アートを作成"}
                  </button>
                  {state.backgroundProgress ? (
                    <span className="muted small">{state.backgroundProgress.done + 1} / {state.backgroundProgress.total} ページ分を作成中(1ページ30秒ほど)</span>
                  ) : (
                    <span className="muted small">参考画像の雰囲気で背景を作り、見本と投稿に使います</span>
                  )}
                </div>
              ) : null}
              <p className="muted small" style={{ margin: 0 }}>プレビューはサンプル文章で表示しています。実際の投稿は Canva に取り込まれ、Canva でも手直しできます。</p>
            </div>
          </div>
        ) : null}
      </section>
      {viewing && design ? (
        <TemplatePreviewModal
          template={viewing}
          handle={handle}
          aiOn={design.aiMode.enabled}
          busy={busy !== null}
          busyKind={busy}
          backgrounds={state.backgrounds}
          aiSamples={state.aiSamples}
          aiDrawing={state.aiDrawing}
          canvaPushing={state.canvaSendingId === viewing.id ? "sending" : state.canvaWait?.templateId === viewing.id ? "waiting" : null}
          onDrawSample={(templateId, pages, force) => state.drawAiSamples(templateId, pages, force)}
          onSendToCanva={(templateId) => state.sendToCanva(templateId)}
          onFinalize={(templateId) => state.finalizeFromCanva(templateId)}
          onClose={() => setViewingId(null)}
        />
      ) : null}
      {editing ? <TemplateEditModal key={editing.id} state={state} template={editing} apiReady={apiReady} onClose={() => setEditing(null)} /> : null}
      {creating ? <TemplateCreateModal state={state} apiReady={apiReady} onClose={() => setCreating(false)} /> : null}
    </>
  );
}
