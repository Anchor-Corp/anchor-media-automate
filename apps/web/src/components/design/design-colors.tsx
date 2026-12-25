"use client";

import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { recolorSpec, shiftColor, THEME_COLOR_KEYS, toLongHex, type ThemeColorKey, type ThemeColors } from "@ama/renderer/src/recolor";
import { ensureReadable, type DesignSpec } from "@ama/renderer/src/spec";
import { Spinner } from "../ui/spinner";

const COLOR_LABEL: Record<ThemeColorKey, string> = { bg: "背景", card: "カード", ink: "文字", primary: "見出し", accent: "アクセント", bar: "帯" };

type Draft = Record<ThemeColorKey, string> & { accentAlternates: string[] };

const draftOf = (spec: DesignSpec): Draft => ({
  ...(Object.fromEntries(THEME_COLOR_KEYS.map((key) => [key, toLongHex(spec.theme[key])])) as Record<ThemeColorKey, string>),
  accentAlternates: spec.theme.accentAlternates.map(toLongHex)
});

/** Every color of the design moved from its main color (the headings) to `to`; other hues stay. */
function withMainColor(original: Draft, to: string): Draft {
  const move = (color: string): string => shiftColor(color, original.primary, to);
  return {
    ...(Object.fromEntries(THEME_COLOR_KEYS.map((key) => [key, move(original[key])])) as Record<ThemeColorKey, string>),
    accentAlternates: original.accentAlternates.map(move)
  };
}

/** Only what differs from the current design. */
function changesOf(original: Draft, draft: Draft): ThemeColors {
  const changed = THEME_COLOR_KEYS.filter((key) => draft[key] !== original[key]).map((key) => [key, draft[key]]);
  const alternates = draft.accentAlternates.some((color, index) => color !== original.accentAlternates[index]);
  return { ...Object.fromEntries(changed), ...(alternates ? { accentAlternates: draft.accentAlternates } : {}) };
}

interface ColorFieldProps {
  label: string;
  color: string;
  size?: number;
  onChange?: (color: string) => void;
}

function ColorField({ label, color, size = 36, onChange }: ColorFieldProps) {
  const box = { width: size, height: size, borderRadius: 8, border: "1px solid rgba(0,0,0,.15)" };
  return onChange ? (
    <input type="color" aria-label={label} title={color} value={color} onChange={(e) => onChange(e.target.value)} style={{ ...box, padding: 2, background: "#fff", cursor: "pointer" }} />
  ) : (
    <span style={{ ...box, background: color }} title={color} />
  );
}

interface DesignColorsProps {
  spec: DesignSpec;
  pageCount: number;
  aiOn: boolean;
  disabled: boolean;
  /** The template that changes together with the design in use. */
  templateName?: string;
  /** That template has a Canva design, which is replaced. */
  hasCanva?: boolean;
  /** Omitted: the colors are only shown. */
  onSave?: (colors: ThemeColors) => Promise<boolean>;
  /** Sample pages of a design, shown while colors are picked. */
  renderPreview: (spec: DesignSpec) => ReactNode;
}

/** The colors of the design in use, and the form that changes them. */
export function DesignColors({ spec, pageCount, aiOn, disabled, templateName, hasCanva = false, onSave, renderPreview }: DesignColorsProps) {
  const original = useMemo(() => draftOf(spec), [spec]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const shown = draft ?? original;
  const changes = changesOf(original, shown);
  const dirty = Object.keys(changes).length > 0;
  // A color input reports every step of a drag; the sample pages may lag behind it.
  const previewed = useDeferredValue(shown);
  const preview = useMemo(() => ensureReadable(recolorSpec(spec, changesOf(original, previewed))), [spec, original, previewed]);
  const adjusted = (["ink", "primary"] as const).filter((key) => dirty && toLongHex(preview.theme[key]) !== previewed[key]);

  const save = async () => {
    if (!onSave) return;
    setSaving(true);
    if (await onSave(changes)) setDraft(null);
    setSaving(false);
  };

  return (
    <div className="stack gap-12">
      {draft ? (
        <div className="row gap-8" style={{ alignItems: "center", flexWrap: "wrap" }}>
          <ColorField label="全体の色味" color={draft.primary} onChange={(color) => setDraft(withMainColor(original, color))} />
          <span className="small"><strong>全体の色味をまとめて変更</strong><span className="muted"> — 見出しと同じ系統の色が、濃淡を保ったまま変わります。下で1色ずつ調整できます</span></span>
        </div>
      ) : null}
      <div className="row gap-8" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
        {THEME_COLOR_KEYS.map((key) => (
          <span key={key} className="stack gap-2" style={{ alignItems: "center" }}>
            <ColorField label={COLOR_LABEL[key]} color={shown[key]} onChange={draft ? (color) => setDraft({ ...draft, [key]: color }) : undefined} />
            <span className="muted small">{COLOR_LABEL[key]}</span>
          </span>
        ))}
        {onSave && !draft ? (
          <button className="btn outline sm" style={{ marginLeft: 8, alignSelf: "center" }} disabled={disabled} onClick={() => setDraft(original)}>色を変更</button>
        ) : null}
      </div>
      {shown.accentAlternates.length > 0 ? (
        <div className="row gap-8" style={{ alignItems: "center" }}>
          <span className="muted small">投稿ごとに使うアクセント:</span>
          <ColorField label="アクセント" color={shown.accent} size={24} />
          {shown.accentAlternates.map((color, index) => (
            <ColorField
              key={index}
              label={`投稿ごとのアクセント${index + 1}`}
              color={color}
              size={24}
              onChange={draft ? (next) => setDraft({ ...draft, accentAlternates: draft.accentAlternates.map((current, i) => (i === index ? next : current)) }) : undefined}
            />
          ))}
        </div>
      ) : null}
      {draft ? (
        <>
          <div className="row gap-8" style={{ flexWrap: "wrap" }}>{renderPreview(preview)}</div>
          {adjusted.length > 0 ? (
            <p className="warn-text small" style={{ margin: 0 }}>{adjusted.map((key) => COLOR_LABEL[key]).join("・")}の色は背景に対して読みにくいため、自動で読みやすい色に置き換わります。</p>
          ) : null}
          <p className="muted small" style={{ margin: 0 }}>
            {aiOn ? `上は配色の目安です。保存すると、今の見本${pageCount}ページをAIが新しい色で描き直してから適用します(数分、1ページ約$0.08〜)。` : ""}
            {templateName ? `適用中の「${templateName}」だけが変わり、ほかのテンプレートはそのままです。` : ""}
            今の色は残らないので、残したい場合は先に「新規作成」で今のデザインをテンプレートに保存してください。作成済みの投稿の色は変わりません。
            {aiOn && hasCanva ? "Canvaで手直ししている場合は、先にテンプレートの「Canvaの最新版を取り込む」を押してください。Canvaには新しい色のデザインを送り直します。" : ""}
          </p>
          <div className="row gap-8">
            <button className="btn outline sm" disabled={saving} onClick={() => setDraft(null)}>キャンセル</button>
            <button className="btn primary sm" disabled={disabled || saving || !dirty} onClick={() => void save()}>
              {saving ? <><Spinner />変更中…</> : aiOn ? "この色で描き直して適用" : "この色を適用"}
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
