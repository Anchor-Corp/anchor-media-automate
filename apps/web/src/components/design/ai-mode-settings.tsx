"use client";

import type { AiModeSetting } from "../../lib/api";
import { HelpTip } from "../ui/help-tip";

interface AiModeSettingsProps {
  aiMode: AiModeSetting;
  disabled: boolean;
  onSave: (aiMode: AiModeSetting) => Promise<boolean>;
}

/** Price of one page picture (USD). Medium is measured (6 pages cost $0.077 each, text check included); high is an estimate from the token prices. */
const PAGE_COST = { medium: "約$0.08(実測)", high: "約$0.2(目安・未測定)" } as const;

/**
 * AI design mode: instead of laying a page out from the template, an image model draws the whole page
 * (text included) in the style of the reference screenshots; the text is read back to catch mistakes.
 */
export function AiModeSettings({ aiMode, disabled, onSave }: AiModeSettingsProps) {
  const on = aiMode.enabled;
  const optionsDisabled = disabled || !on;
  return (
    <div className="stack gap-8">
      <div className="row gap-4" style={{ alignItems: "center" }}>
        <h3 className="pane-title" style={{ margin: 0 }}>AIデザインモード</h3>
        <HelpTip text="オンにすると、テンプレートの見本も投稿も、各ページを画像生成モデルが丸ごと描きます(文字込み)。参考画像の雰囲気にいちばん近くなりますが、文字は画像に焼き込まれるため Canva では直せません。直したいときは、エディタで文章を変えて反映すると、変えたページだけ描き直します。" />
      </div>
      <div className="row gap-8" style={{ alignItems: "center", flexWrap: "wrap" }}>
        <span className="small">オン / オフ</span>
        <HelpTip text="オンにすると、絵文字とAIイラストも一緒にオンになります。" />
        <button className={`chip-btn${on ? " active" : ""}`} disabled={disabled} aria-pressed={on} onClick={() => void onSave(on ? { ...aiMode, enabled: false } : { ...aiMode, enabled: true, ...(aiMode.emoji || aiMode.illustrations ? {} : { emoji: true, illustrations: true }) })}>
          {on ? "オン(クリックでオフ)" : "オフ(クリックでオン)"}
        </button>
      </div>
      <div className="row gap-8" style={{ alignItems: "center", flexWrap: "wrap", opacity: on ? 1 : 0.5 }}>
        <span className="muted small">品質</span>
        <HelpTip text={`1ページあたり ${PAGE_COST[aiMode.quality]}(文字の確認で描き直した分が加わります)。1投稿は6〜8ページです。`} />
        {(["medium", "high"] as const).map((quality) => (
          <button key={quality} className={`chip-btn${on && aiMode.quality === quality ? " active" : ""}`} disabled={optionsDisabled} onClick={() => void onSave({ ...aiMode, quality })}>
            {quality === "medium" ? "標準" : "高品質"}
          </button>
        ))}
      </div>
      <div className="row gap-8" style={{ alignItems: "center", flexWrap: "wrap", opacity: on ? 1 : 0.5 }}>
        <span className="muted small">オプション</span>
        <HelpTip text={`絵文字: 各ページの見出しに内容に合う絵文字を1つ付け、ページにも描きます。イラスト: 本文ページごとに内容に合うイラストをAIが生成して、ページに入れます(1枚ごとに画像代が加わります)。${on ? "" : " どちらもAIデザインモードがオンのときだけ使われます。"}`} />
        <button className={`chip-btn${on && aiMode.emoji ? " active" : ""}`} disabled={optionsDisabled} aria-pressed={aiMode.emoji} onClick={() => void onSave({ ...aiMode, emoji: !aiMode.emoji })}>
          関連する絵文字を入れる: {aiMode.emoji ? "オン" : "オフ"}
        </button>
        <button className={`chip-btn${on && aiMode.illustrations ? " active" : ""}`} disabled={optionsDisabled} aria-pressed={aiMode.illustrations} onClick={() => void onSave({ ...aiMode, illustrations: !aiMode.illustrations })}>
          関連するAIイラストを入れる: {aiMode.illustrations ? "オン" : "オフ"}
        </button>
      </div>
      <div className="row gap-8" style={{ alignItems: "center", flexWrap: "wrap", opacity: on ? 1 : 0.5 }}>
        <span className="muted small">投稿の作り方</span>
        <HelpTip text="テンプレートの見本を元に描く: 「いま使っているデザイン」のAI見本ページを手本にして、文章だけ差し替えた形で各ページを描きます(見本のないページは参考画像から描きます)。デザインのブレが減ります。" />
        <button className={`chip-btn${on && aiMode.fromTemplate ? " active" : ""}`} disabled={optionsDisabled} aria-pressed={aiMode.fromTemplate} onClick={() => void onSave({ ...aiMode, fromTemplate: !aiMode.fromTemplate })}>
          テンプレートの見本を元に描く: {aiMode.fromTemplate ? "オン" : "オフ"}
        </button>
      </div>
    </div>
  );
}
