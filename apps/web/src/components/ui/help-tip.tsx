import { Icon } from "../icon";

interface HelpTipProps {
  /** The explanation shown on hover or keyboard focus (also read by screen readers). */
  text: string;
  label?: string;
}

/** A small (i) next to a label; the longer explanation lives in its tooltip so the screen stays short. */
export function HelpTip({ text, label = "説明" }: HelpTipProps) {
  return (
    <span className="help-tip" tabIndex={0} role="note" aria-label={`${label}: ${text}`}>
      <Icon name="info" size={14} />
      <span className="help-tip-bubble" aria-hidden="true">{text}</span>
    </span>
  );
}
