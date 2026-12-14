"use client";

import { useEffect, useState } from "react";
import { SLIDE_ROLES, type ImageAsset } from "@ama/shared";
import { Icon } from "../icon";
import { imageAssetFileUrl, listImageAssets, type CharacterSetting } from "../../lib/api";
import { ROLE_LABEL } from "../../lib/slides";
import { HelpTip } from "../ui/help-tip";

const SIZE_LABEL = { s: "小", m: "中", l: "大" } as const;

interface CharacterSettingsProps {
  accountId: string;
  character: CharacterSetting;
  disabled: boolean;
  onSave: (character: CharacterSetting) => Promise<boolean>;
}

/**
 * The account's fixed character: pick an image from the asset library once, and it is drawn in the
 * lower corner of every chosen kind of page, behind the text.
 */
export function CharacterSettings({ accountId, character, disabled, onSave }: CharacterSettingsProps) {
  const [assets, setAssets] = useState<readonly ImageAsset[]>([]);
  const [draft, setDraft] = useState(character);
  useEffect(() => setDraft(character), [character]);
  useEffect(() => {
    let cancelled = false;
    listImageAssets(accountId)
      .then(({ items }) => !cancelled && setAssets(items.filter((asset) => asset.kind === "asset")))
      .catch(() => !cancelled && setAssets([]));
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const changed = JSON.stringify(draft) !== JSON.stringify(character);
  const toggleRole = (role: CharacterSetting["roles"][number]) =>
    setDraft({ ...draft, roles: draft.roles.includes(role) ? draft.roles.filter((r) => r !== role) : [...draft.roles, role] });

  return (
    <div className="stack gap-8">
      <div className="row gap-4" style={{ alignItems: "center" }}>
        <h3 className="pane-title" style={{ margin: 0 }}>固定キャラクター</h3>
        <HelpTip text="アセットライブラリの画像を選ぶと、毎回の投稿の下の隅に入ります(文字の後ろ)。背景が透明な画像がおすすめです。画像は「アセットライブラリ」からアップロードできます。" />
      </div>
      {assets.length === 0 ? (
        <p className="muted small" style={{ margin: 0 }}>アセットライブラリに画像がありません。</p>
      ) : (
        <div className="row gap-8" style={{ flexWrap: "wrap" }}>
          <button className={`chip-btn${draft.assetId === null ? " active" : ""}`} disabled={disabled} onClick={() => setDraft({ ...draft, assetId: null })}>なし</button>
          {assets.map((asset) => (
            <button
              key={asset.id}
              type="button"
              disabled={disabled}
              title={asset.label}
              aria-pressed={draft.assetId === asset.id}
              onClick={() => setDraft({ ...draft, assetId: asset.id })}
              style={{ padding: 2, borderRadius: 8, border: `2px solid ${draft.assetId === asset.id ? "var(--accent)" : "transparent"}`, background: "var(--gray)" }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- served by the API */}
              <img src={imageAssetFileUrl(asset.id)} alt={asset.label} width={56} height={56} loading="lazy" style={{ objectFit: "contain", display: "block" }} />
            </button>
          ))}
        </div>
      )}
      {draft.assetId ? (
        <div className="stack gap-8">
          <div className="row gap-8" style={{ alignItems: "center", flexWrap: "wrap" }}>
            <span className="muted small">位置</span>
            {(["left", "right"] as const).map((side) => (
              <button key={side} className={`chip-btn${draft.side === side ? " active" : ""}`} disabled={disabled} onClick={() => setDraft({ ...draft, side })}>{side === "left" ? "左" : "右"}</button>
            ))}
            <span className="muted small">大きさ</span>
            {(["s", "m", "l"] as const).map((size) => (
              <button key={size} className={`chip-btn${draft.size === size ? " active" : ""}`} disabled={disabled} onClick={() => setDraft({ ...draft, size })}>{SIZE_LABEL[size]}</button>
            ))}
          </div>
          <div className="row gap-8" style={{ alignItems: "center", flexWrap: "wrap" }}>
            <span className="muted small">入れるページ</span>
            {SLIDE_ROLES.map((role) => (
              <button key={role} className={`chip-btn${draft.roles.includes(role) ? " active" : ""}`} disabled={disabled} onClick={() => toggleRole(role)}>{ROLE_LABEL[role]}</button>
            ))}
          </div>
        </div>
      ) : null}
      <div>
        <button className="btn primary sm" disabled={disabled || !changed} onClick={() => void onSave(draft)}>
          <Icon name="check" size={12} />保存
        </button>
      </div>
    </div>
  );
}
