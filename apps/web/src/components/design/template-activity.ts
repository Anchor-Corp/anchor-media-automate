import type { RecolorJobStatus } from "@ama/shared";
import type { CanvaWait } from "./use-canva-retry";

/** What is happening to one template, shown over its card. `waiting` work is paused (no spinner). */
export interface TemplateActivity {
  label: string;
  waiting?: boolean;
}

/** Id under which a template that is still being made is shown (it has no id of its own yet). */
export const NEW_TEMPLATE_ID = "new";

interface ActivitySources {
  templateTask: { id: string; label: string } | null;
  aiDrawing: { scope: string; pages: readonly number[] } | null;
  applyingId: string | null;
  canvaSendingId: string | null;
  canvaWait: CanvaWait | null;
  /** The color change the server is running; it becomes a new template. */
  recolor: Pick<RecolorJobStatus, "done" | "total"> | null;
}

/** Each template's running work by template id, the most specific first when several overlap. */
export function templateActivityOf(sources: ActivitySources): Readonly<Record<string, TemplateActivity>> {
  const entries: Array<[string, TemplateActivity]> = [];
  if (sources.canvaWait) {
    entries.push([sources.canvaWait.templateId, { label: `Canva送信待ち(${sources.canvaWait.done}/${sources.canvaWait.total})`, waiting: true }]);
  }
  if (sources.canvaSendingId) entries.push([sources.canvaSendingId, { label: "Canvaに送信中…" }]);
  if (sources.aiDrawing) entries.push([sources.aiDrawing.scope, { label: "AIで描画中…" }]);
  if (sources.recolor) entries.push([NEW_TEMPLATE_ID, { label: `色を変更中…(${sources.recolor.done}/${sources.recolor.total})` }]);
  if (sources.applyingId) entries.push([sources.applyingId, { label: "適用中…" }]);
  if (sources.templateTask) entries.push([sources.templateTask.id, { label: sources.templateTask.label }]);
  return Object.fromEntries(entries);
}
