"use client";

import { designSpecSchema } from "@ama/renderer/src/spec";
import { templateNotes } from "@ama/shared";
import { useState } from "react";
import { Spinner } from "../ui/spinner";
import { Modal } from "../modals/modal";
import { HelpTip } from "../ui/help-tip";
import type { DesignTemplateView } from "../../lib/api";
import { NumberAlignPicker, type NumberAlign } from "./number-align-picker";
import type { useAccountDesign } from "./use-account-design";

type DesignState = ReturnType<typeof useAccountDesign>;
/** The side the template's page numbers use (older templates lack the field, which gets its default). */
function numberAlignOf(template: DesignTemplateView): NumberAlign {
  const parsed = designSpecSchema.safeParse(template.spec);
  return parsed.success ? parsed.data.layout.numberAlign : "center";
}

interface TemplateEditModalProps {
  state: DesignState;
  template: DesignTemplateView;
  apiReady: boolean;
  onClose: () => void;
}

/**
 * Edit a saved template after it was made: its name, the written guideline, the side the page numbers
 * use. 「保存」 changes only these; 「ガイドラインで作り直す」 also derives the look again from the saved
 * references (the page structure of the template stays).
 */
export function TemplateEditModal({ state, template, apiReady, onClose }: TemplateEditModalProps) {
  const working = state.busy !== null;
  const initialAlign = numberAlignOf(template);
  const [name, setName] = useState(template.name);
  // Templates made before the guideline was stored with them start from the account's (saved on 保存).
  const notes = templateNotes(template, { guideline: state.guideline, referenceNote: state.referenceNote });
  const [guideline, setGuideline] = useState(notes.guideline);
  const [referenceNote, setReferenceNote] = useState(notes.referenceNote);
  const [numberAlign, setNumberAlign] = useState<NumberAlign>(initialAlign);
  const [regenerating, setRegenerating] = useState(false);

  const nameValid = name.trim().length > 0;
  const dirty = name.trim() !== template.name || guideline.trim() !== template.guideline || referenceNote.trim() !== template.referenceNote || numberAlign !== initialAlign;
  const disabled = !apiReady || working || !nameValid;

  const submit = async (regenerate: boolean) => {
    setRegenerating(regenerate);
    const saved = await state.editTemplate(template.id, {
      ...(name.trim() !== template.name ? { name: name.trim() } : {}),
      guideline: guideline.trim(),
      referenceNote: referenceNote.trim(),
      ...(numberAlign !== initialAlign ? { numberAlign } : {}),
      ...(regenerate ? { regenerate: true } : {})
    });
    if (saved) onClose();
  };

  return (
    <Modal
      title="テンプレートを編集"
      icon="sparkles"
      width={640}
      onClose={onClose}
      footer={
        <>
          <button className="btn outline" onClick={onClose}>キャンセル</button>
          <button className="btn outline" disabled={disabled || guideline.trim().length === 0} onClick={() => void submit(true)}>
            {working && regenerating ? <><Spinner />作り直し中…</> : "ガイドラインで作り直す"}
          </button>
          <button className="btn primary" disabled={disabled || !dirty} onClick={() => void submit(false)}>
            {working && !regenerating ? <><Spinner />保存中…</> : "保存"}
          </button>
        </>
      }
    >
      <div className="stack gap-16">
        <input className="input" aria-label="テンプレート名" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="stack gap-8">
          <div className="row gap-4" style={{ alignItems: "center" }}>
            <h3 className="pane-title" style={{ margin: 0 }}>デザインのガイドライン</h3>
            <HelpTip text="「保存」は文章と番号の位置だけを更新します。「ガイドラインで作り直す」は、保存済みの参考画像とこのガイドラインからデザインをもう一度作ります(AI費用が少しかかります)。ページ構成は変わりません。適用中のテンプレートなら、いま使っているデザインにも反映されます。" />
          </div>
          <textarea className="textarea" rows={5} placeholder="例: 清潔感のある青系。見出しは太く大きく。キーワードは大きくオレンジ+下線" value={guideline} onChange={(e) => setGuideline(e.target.value)} />
          <input className="input" placeholder="参考アカウント (@handle または instagram.com/…) — 出典メモ" value={referenceNote} onChange={(e) => setReferenceNote(e.target.value)} />
        </div>
        <NumberAlignPicker value={numberAlign} onChange={setNumberAlign} />
        {template.canva ? (
          <div className="row gap-8" style={{ alignItems: "center" }}>
            <a className="btn outline sm" href={template.canva.editUrl} target="_blank" rel="noreferrer">Canvaで開く</a>
            <HelpTip text="AIが描いたページはCanvaにも入っています。Canvaで直すと、これから作る投稿はその内容を参考にします。AIで描き直すと新しいCanvaデザインに変わり、Canvaで直した内容は引き継がれません。" />
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
