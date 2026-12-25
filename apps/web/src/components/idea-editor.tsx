"use client";

import { useState } from "react";
import type { Idea, IdeaEdit } from "@ama/shared";
import { Spinner } from "./ui/spinner";

interface IdeaEditorProps {
  idea: Idea;
  /** Point pages of the account's deck. */
  pointCount: number;
  onSave: (edit: IdeaEdit) => Promise<void>;
  onCancel: () => void;
}

/** Rewrite a proposed idea by hand, down to what each point page should say. */
export function IdeaEditor({ idea, pointCount, onSave, onCancel }: IdeaEditorProps) {
  const [title, setTitle] = useState(idea.title);
  const [hook, setHook] = useState(idea.hook);
  const [angle, setAngle] = useState(idea.angle);
  const [summary, setSummary] = useState(idea.summary);
  // Points written for a longer deck stay visible, so nothing the owner wrote disappears unseen.
  const [points, setPoints] = useState<readonly string[]>(() =>
    Array.from({ length: Math.max(pointCount, idea.points?.length ?? 0) }, (_, index) => idea.points?.[index] ?? "")
  );
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    await onSave({ title: title.trim(), hook: hook.trim(), angle: angle.trim(), summary: summary.trim(), points: points.map((point) => point.trim()) });
    setSaving(false);
  };

  return (
    <>
      <div className="detail-scroll stack gap-16">
        <span className="eyebrow">企画を編集</span>
        <label className="field">
          <span className="label">タイトル</span>
          <textarea className="textarea" rows={2} maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          <span className="label">フック</span>
          <textarea className="textarea" rows={2} maxLength={200} value={hook} onChange={(e) => setHook(e.target.value)} />
        </label>
        <label className="field">
          <span className="label">切り口</span>
          <input className="input" maxLength={200} value={angle} onChange={(e) => setAngle(e.target.value)} />
        </label>
        <label className="field">
          <span className="label">概要</span>
          <textarea className="textarea" rows={3} maxLength={1000} value={summary} onChange={(e) => setSummary(e.target.value)} />
        </label>
        <div className="stack gap-8">
          <h4 style={{ margin: 0 }}>要点の内容</h4>
          <p className="muted small" style={{ margin: 0 }}>書いた内容をもとに、AIが各ページの文字数に合わせて文章を整えます。空欄の要点はAIが考えます。</p>
          {points.map((point, index) => (
            <label key={index} className="field">
              <span className="label">要点{index + 1}{index >= pointCount ? "(対応するページなし・他の要点に反映)" : ""}</span>
              <textarea
                className="textarea"
                rows={3}
                maxLength={500}
                placeholder="例: 生活費の6か月分を目安に貯める。失業給付は自己都合だとすぐには出ない"
                value={point}
                onChange={(e) => setPoints(points.map((current, i) => (i === index ? e.target.value : current)))}
              />
            </label>
          ))}
        </div>
      </div>
      <div className="detail-foot row gap-8">
        <button className="btn outline" disabled={saving} onClick={onCancel}>キャンセル</button>
        <button className="btn primary grow" disabled={saving || title.trim() === ""} onClick={() => void save()}>
          {saving ? <><Spinner />保存中…</> : "保存"}
        </button>
      </div>
    </>
  );
}
