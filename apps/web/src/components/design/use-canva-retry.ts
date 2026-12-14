"use client";

import { isCanvaPushActive, type CanvaPush } from "@ama/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { clearCanvaPush, getAccountDesign, listCanvaPushes, sendTemplateToCanva, type AccountDesignView } from "../../lib/api";

/** A Canva push that stopped at Canva's AI allowance; the server sends the rest on its own at `nextAt`. */
export interface CanvaWait {
  templateId: string;
  done: number;
  total: number;
  nextAt: number;
}

interface CanvaPushOptions {
  accountId: string;
  notify: (text: string) => void;
  /** The design after a push finished (the template now links to its Canva design). */
  onSent: (design: AccountDesignView) => void;
}

const POLL_MS = 3000;

/**
 * Template pushes to Canva, run by the server: they go on (and send the rest every 2 minutes at Canva's AI limit)
 * after this page is closed. The page only shows them: it reads their status while any is running, and when one
 * ends it shows the result once and clears it.
 */
export function useCanvaRetry({ accountId, notify, onSent }: CanvaPushOptions) {
  const [pushes, setPushes] = useState<readonly CanvaPush[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const reported = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    if (!accountId) return;
    const { items } = await listCanvaPushes(accountId);
    // Each finished push is shown once, then cleared on the server.
    const ended = items.filter((push) => !isCanvaPushActive(push) && !reported.current.has(push.runId));
    setPushes(items.filter(isCanvaPushActive));
    for (const push of ended) {
      reported.current.add(push.runId);
      if (push.state === "done") {
        notify("Canvaに全ページを送りました。「Canvaで開く」から開けます(文字はCanvaで編集できます)");
        await getAccountDesign(accountId).then(({ design }) => onSent(design)).catch(() => undefined);
      } else {
        notify(push.error ?? "Canvaに送れませんでした");
      }
      await clearCanvaPush(accountId, push.templateId).catch(() => undefined);
    }
  }, [accountId, notify, onSent]);

  // Read the pushes when the account is opened (one may be running from an earlier visit), then while any runs.
  useEffect(() => {
    setPushes([]);
    void refresh().catch(() => undefined);
  }, [refresh]);
  const active = pushes.length > 0;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh().catch(() => undefined), POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  const waitingPush = pushes.find((push) => push.state === "waiting");
  const waitingId = waitingPush?.templateId;
  useEffect(() => {
    if (!waitingId) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waitingId]);

  const send = useCallback(
    async (templateId: string): Promise<boolean> => {
      try {
        await sendTemplateToCanva(accountId, templateId);
        notify("Canvaへの送信を始めました。このページを閉じても送信は続きます");
        await refresh();
        return true;
      } catch (error) {
        notify(error instanceof Error ? error.message : "Canvaに送れませんでした");
        return false;
      }
    },
    [accountId, notify, refresh]
  );

  /** Stop the waiting push (its next send then does nothing). The pages sent so far are kept for the next push. */
  const cancel = useCallback(async () => {
    if (!waitingId) return;
    await clearCanvaPush(accountId, waitingId).catch(() => undefined);
    await refresh().catch(() => undefined);
  }, [accountId, refresh, waitingId]);

  const sendingPush = pushes.find((push) => push.state === "queued" || push.state === "sending");
  const wait: CanvaWait | null = waitingPush
    ? { templateId: waitingPush.templateId, done: waitingPush.done, total: waitingPush.total, nextAt: waitingPush.nextAt ? Date.parse(waitingPush.nextAt) : now }
    : null;

  return {
    wait,
    sending: sendingPush !== undefined,
    sendingId: sendingPush?.templateId ?? null,
    secondsLeft: wait ? Math.max(0, Math.ceil((wait.nextAt - now) / 1000)) : 0,
    send,
    /** Read the pushes now (after the server started one on its own, e.g. after drawing samples). */
    refresh,
    cancel
  };
}
