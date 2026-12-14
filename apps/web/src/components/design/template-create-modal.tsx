"use client";

import { useState } from "react";
import { Icon } from "../icon";
import { Spinner } from "../ui/spinner";
import { Modal } from "../modals/modal";
import { ROLE_LABEL } from "../../lib/slides";
import { AiModeSettings } from "./ai-mode-settings";
import { NumberAlignPicker, type NumberAlign } from "./number-align-picker";
import { PageSelect } from "./screenshot-picker";
import { StructureBoard, type BoardRow } from "./structure-board";
import { structureIssues } from "./structure-issues";
import type { useAccountDesign } from "./use-account-design";

type DesignState = ReturnType<typeof useAccountDesign>;

const CREATIVITY_OPTIONS = [
  { value: "replica", label: "完全に寄せる", hint: "参考画像の色・文字効果・部品を、できる限りそのまま再現します(文章・名前・顔・キャラ・ロゴはコピーしません)" },
  { value: "faithful", label: "参考に忠実", hint: "参考画像に写っているものだけを再現します" },
  { value: "balanced", label: "バランス", hint: "参考に沿いつつ、効果的な所だけ演出を足します" },
  { value: "bold", label: "大胆", hint: "参考の雰囲気を保ちながら、質感・立体文字・吹き出しなどを積極的に使って個性を出します" }
] as const;

const newRows = (roles: readonly BoardRow["role"][]): BoardRow[] => roles.map((role) => ({ id: crypto.randomUUID(), role }));

interface TemplateCreateModalProps {
  state: DesignState;
  apiReady: boolean;
  onClose: () => void;
}

/**
 * Where a template is made: its name, the design guideline, the page structure with the reference
 * screenshots of each page. Creating it saves a template only; the design in use stays as it is.
 */
export function TemplateCreateModal({ state, apiReady, onClose }: TemplateCreateModalProps) {
  const { design, busy } = state;
  const hasDesign = design?.hasDesign ?? false;
  const [name, setName] = useState("");
  const [source, setSource] = useState<"current" | "generate">("generate");
  const [creativity, setCreativity] = useState<"replica" | "faithful" | "balanced" | "bold">("balanced");
  const [numberAlign, setNumberAlign] = useState<NumberAlign>("left");
  const [rows, setRows] = useState<BoardRow[]>(() => newRows(design?.structure ?? []));

  const roles = rows.map((row) => row.role);
  const structureValid = structureIssues(roles).length === 0;
  const hasInput = state.referenceUrls.length > 0 || state.guideline.trim().length > 0;
  const working = busy !== null;
  const valid = name.trim().length > 0 && apiReady && !working && (source === "current" ? hasDesign : structureValid && hasInput);

  /** New page list: images of moved pages get new page numbers, images of removed pages are deleted. */
  const changeRows = (next: BoardRow[]) => {
    const moves: Array<{ name: string; page: number }> = [];
    const removals: string[] = [];
    for (const reference of state.referenceUrls) {
      const id = reference.page === null ? undefined : rows[reference.page - 1]?.id;
      if (id === undefined) continue;
      const index = next.findIndex((row) => row.id === id);
      if (index < 0) removals.push(reference.name);
      else if (index + 1 !== reference.page) moves.push({ name: reference.name, page: index + 1 });
    }
    setRows(next);
    void state.syncReferences(moves, removals);
  };

  const submit = async () => {
    const created = await state.createTemplate({
      name: name.trim(),
      source,
      numberAlign,
      ...(source === "generate" ? { guideline: state.guideline, referenceNote: state.referenceNote, creativity, structure: roles } : {})
    });
    if (created) onClose();
  };

  const unassigned = state.referenceUrls.filter((reference) => reference.page === null || reference.page > rows.length);
  const pageOptions = rows.map((row, index) => ({ value: index + 1, label: `${index + 1}ページ目 ${ROLE_LABEL[row.role]}` }));

  return (
    <Modal
      title="テンプレートを新規作成"
      icon="sparkles"
      width={720}
      onClose={onClose}
      footer={
        <>
          <button className="btn outline" onClick={onClose}>キャンセル</button>
          <button className="btn primary" disabled={!valid} onClick={() => void submit()}>
            {busy === "template" ? <><Spinner />作成中…</> : busy === "ai-samples" ? <><Spinner />AIで見本を描いています…</> : "作成"}
          </button>
        </>
      }
    >
      <div className="stack gap-16">
        <input className="input" placeholder="テンプレート名 (例: 情報量多め)" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="stack gap-4">
          <label className="row gap-8">
            <input type="radio" checked={source === "generate"} onChange={() => setSource("generate")} />
            <span>参考画像とガイドラインから新しく作る</span>
          </label>
          <label className="row gap-8">
            <input type="radio" checked={source === "current"} disabled={!hasDesign} onChange={() => setSource("current")} />
            <span>いま使っているデザインをコピー<span className="muted small"> — 今の見た目を残して、試してから戻せるように</span></span>
          </label>
        </div>

        <NumberAlignPicker value={numberAlign} onChange={setNumberAlign} />

        {source === "generate" ? (
          <>
            <div className="stack gap-4">
              <h3 className="pane-title">クリエイティブ度</h3>
              <div className="row gap-8" style={{ flexWrap: "wrap" }}>
                {CREATIVITY_OPTIONS.map(({ value, label, hint }) => (
                  <button key={value} type="button" className={`chip-btn${creativity === value ? " active" : ""}`} title={hint} onClick={() => setCreativity(value)}>{label}</button>
                ))}
              </div>
              <p className="muted small" style={{ margin: 0 }}>{CREATIVITY_OPTIONS.find((option) => option.value === creativity)?.hint}</p>
            </div>
            <div className="stack gap-8">
              <h3 className="pane-title">デザインのガイドライン</h3>
              <textarea className="textarea" rows={4} placeholder="例: 清潔感のある青系。見出しは太く大きく。キーワードは大きくオレンジ+下線。情報量は多めに" value={state.guideline} onChange={(e) => state.setGuideline(e.target.value)} />
              <input className="input" placeholder="参考アカウント (@handle または instagram.com/…) — 出典メモ" value={state.referenceNote} onChange={(e) => state.setReferenceNote(e.target.value)} />
              <p className="muted small" style={{ margin: 0 }}>リンクは出典メモとして保存されるだけで、画像は取得しません。</p>
            </div>
            <div className="stack gap-8">
              <h3 className="pane-title">スライド構成と参考にする投稿</h3>
              <p className="muted small" style={{ margin: 0 }}>
                1投稿のページ数と並びです(3〜10枚)。ページごとに参考投稿のスクリーンショットを添付できます(最大8枚)。AIが色・太さ・角丸・装飾・立体感・強調の雰囲気を読み取ります。文章や画像はコピーしません。
              </p>
              <StructureBoard
                rows={rows}
                references={state.referenceUrls}
                onRowsChange={changeRows}
                onAttach={(files, page) => void state.attachReferences(files, page)}
                onRemoveReference={(refName) => void state.syncReferences([], [refName])}
                disabled={working || !apiReady}
              />
              {unassigned.length > 0 ? (
                <div className="row gap-8" style={{ flexWrap: "wrap" }}>
                  {unassigned.map(({ name: refName, url }) => (
                    <span key={refName} className="stack gap-4" style={{ position: "relative" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- served by the API */}
                      <img src={url} alt="ページ未指定の参考画像" width={64} style={{ borderRadius: 6, display: "block" }} />
                      <button className="icon-btn" aria-label="この画像を削除" disabled={working} style={{ position: "absolute", top: -6, right: -6 }} onClick={() => void state.syncReferences([], [refName])}>
                        <Icon name="x" size={12} />
                      </button>
                      <PageSelect value={0} options={pageOptions} disabled={working} onChange={(page) => page > 0 && void state.syncReferences([{ name: refName, page }], [])} />
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </>
        ) : null}
        {design ? (
          <div className="stack gap-4">
            <AiModeSettings aiMode={design.aiMode} disabled={working || !apiReady} onSave={state.saveAiMode} />
            <p className="muted small" style={{ margin: 0 }}>
              {design.aiMode.enabled ? "オンのため、作成後にこのテンプレートの全ページの見本をAIが描きます(1ページ約$0.08)(絵文字・イラストの設定も反映)。仕上がりを見てから適用できます。" : "オンにすると、作成後にAIが見本ページを描くので、仕上がりを想像しやすくなります。"}
            </p>
          </div>
        ) : null}
        <p className="muted small" style={{ margin: 0 }}>作成しても、いま使っているデザインは変わりません。気に入ったら一覧で「適用」、不要なら削除できます。</p>
      </div>
    </Modal>
  );
}
