"use client";

import { canvaPauseOf, canvaWaitText, type CanvaPause } from "@ama/shared";
import { useCallback, useEffect, useState } from "react";
import { ApiError, sendTemplateToCanva, type AccountDesignView } from "../../lib/api";

/** A Canva push that stopped at Canva's AI allowance and sends the rest on its own at `nextAt`. */
export interface CanvaWait {
  templateId: string;
  done: number;
  total: number;
  nextAt: number;
}

interface CanvaRetryOptions {
  accountId: string;
  notify: (text: string) => void;
  /** The design after a push finished (the template now links to its Canva design). */
  onSent: (design: AccountDesignView) => void;
}

/**
 * Send a template's pages to Canva. When Canva's AI allowance runs out part way, the pages sent so far are kept
 * by the API and the rest is sent again after the wait the API names (2 minutes), until every page is in.
 */
export function useCanvaRetry({ accountId, notify, onSent }: CanvaRetryOptions) {
  const [wait, setWait] = useState<CanvaWait | null>(null);
  /** The template being sent right now. */
  const [sendingId, setSendingId] = useState<string | null>(null);
  const sending = sendingId !== null;
  const [now, setNow] = useState(() => Date.now());

  /** Start waiting after a push stopped at the AI allowance. */
  const pause = useCallback((templateId: string, stopped: CanvaPause) => {
    const startedAt = Date.now();
    setNow(startedAt);
    setWait({ templateId, done: stopped.done, total: stopped.total, nextAt: startedAt + stopped.retryAfterSec * 1000 });
  }, []);

  const send = useCallback(
    async (templateId: string): Promise<boolean> => {
      setSendingId(templateId);
      setWait(null);
      try {
        const { design } = await sendTemplateToCanva(accountId, templateId);
        onSent(design);
        notify("Canvaに全ページを送りました。文字はCanvaで編集できます");
        return true;
      } catch (error) {
        const stopped = error instanceof ApiError ? canvaPauseOf(error.body) : null;
        if (stopped) {
          pause(templateId, stopped);
          notify(canvaWaitText(stopped, stopped.retryAfterSec));
        } else {
          notify(error instanceof Error ? error.message : "Canvaに送れませんでした");
        }
        return false;
      } finally {
        setSendingId(null);
      }
    },
    [accountId, notify, onSent, pause]
  );

  // While waiting, tick each second (for the countdown) and send the rest when the time comes.
  useEffect(() => {
    if (!wait) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [wait]);

  useEffect(() => {
    if (wait && !sending && now >= wait.nextAt) void send(wait.templateId);
  }, [now, wait, sending, send]);

  // A wait belongs to the account it was started for.
  useEffect(() => setWait(null), [accountId]);

  return {
    wait,
    sending,
    sendingId,
    secondsLeft: wait ? Math.max(0, Math.ceil((wait.nextAt - now) / 1000)) : 0,
    send,
    pause,
    cancel: useCallback(() => setWait(null), [])
  };
}
