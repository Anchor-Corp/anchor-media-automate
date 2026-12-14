"use client";

export type NumberAlign = "left" | "center" | "right";

const OPTIONS: ReadonlyArray<{ value: NumberAlign; label: string }> = [
  { value: "left", label: "左" },
  { value: "center", label: "中央" },
  { value: "right", label: "右" }
];

interface NumberAlignPickerProps {
  value: NumberAlign;
  onChange: (value: NumberAlign) => void;
}

/** Which side the page numbers use. The choice applies to every page and every post of the template. */
export function NumberAlignPicker({ value, onChange }: NumberAlignPickerProps) {
  return (
    <div className="stack gap-4">
      <h3 className="pane-title">ページ番号の位置</h3>
      <div className="row gap-8" style={{ flexWrap: "wrap" }}>
        {OPTIONS.map((option) => (
          <button key={option.value} type="button" className={`chip-btn${value === option.value ? " active" : ""}`} onClick={() => onChange(option.value)}>{option.label}</button>
        ))}
      </div>
      <p className="muted small" style={{ margin: 0 }}>全ページ・全投稿で同じ位置にそろいます(ページごとの指定は外れます)。</p>
    </div>
  );
}
