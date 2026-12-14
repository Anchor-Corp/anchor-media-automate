"use client";

import { canvaWaitText } from "@ama/shared";
import { Spinner } from "../ui/spinner";
import type { CanvaWait } from "./use-canva-retry";
import type { DesignBusy } from "./use-account-design";

/** What the long-running work in this page is doing, in words. Quick saves show no bar. */
const BUSY_TEXT: Partial<Record<Exclude<DesignBusy, null>, string>> = {
  template: "テンプレートを作成・保存しています…",
  "ai-samples": "AIで見本ページを描いています…(数分かかります)",
  "canva-finalize": "Canvaの内容を取り込んでいます…",
  analyze: "デザインを作成しています…",
  backgrounds: "背景アートを作成しています…"
};

interface DesignActivityProps {
  busy: DesignBusy;
  /** A Canva push is running on the server. */
  canvaSending: boolean;
  canvaWait: CanvaWait | null;
  canvaSecondsLeft: number;
  onSendNow: (templateId: string) => void;
  onCancelWait: () => void;
}

/**
 * The work still running (making a template, drawing, sending to Canva), shown outside the modals, so closing a
 * modal does not hide it. Work done by this page stops when the page is left; a Canva push runs on the server and
 * goes on either way.
 */
export function DesignActivity({ busy, canvaSending, canvaWait, canvaSecondsLeft, onSendNow, onCancelWait }: DesignActivityProps) {
  const busyText = busy ? BUSY_TEXT[busy] : undefined;
  if (!busyText && !canvaSending && !canvaWait) return null;
  return (
    <div className="stack gap-8" role="status" aria-live="polite">
      {busyText ? (
        <div className="status-box" style={{ margin: 0, alignItems: "center" }}>
          <Spinner />
          <span>{busyText}<span className="muted small"> — 終わるまでこのページを開いたままにしてください。別のページへ移動したりタブを閉じたりすると止まります(ポップアップは閉じても大丈夫です)</span></span>
        </div>
      ) : null}
      {canvaSending ? (
        <div className="status-box" style={{ margin: 0, alignItems: "center" }}>
          <Spinner />
          <span>Canvaに1ページずつ送っています…(数分かかります)<span className="muted small"> — このページを閉じても送信は続きます</span></span>
        </div>
      ) : null}
      {canvaWait ? (
        <div className="status-box" style={{ margin: 0, alignItems: "center" }}>
          <span className="status-dot wait" />
          <span style={{ flex: 1 }}>{canvaWaitText(canvaWait, canvaSecondsLeft)}<span className="muted small"> — このページを閉じても続きを送ります</span></span>
          <button className="btn outline sm" onClick={() => onSendNow(canvaWait.templateId)}>今すぐ送る</button>
          <button className="btn outline sm" onClick={onCancelWait}>やめる</button>
        </div>
      ) : null}
    </div>
  );
}
