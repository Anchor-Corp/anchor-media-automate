"use client";

import type { ThemeColors } from "@ama/renderer/src/recolor";
import { isRecolorActive, type RecolorJobStatus } from "@ama/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { clearRecolorJob, getRecolorJob, recolorAccountDesign } from "../../lib/api";

interface RecolorJobOptions {
  accountId: string;
  ready: boolean;
  notify: (text: string) => void;
  /** The new colors are saved and in use: read the design again. */
  onSaved: () => Promise<void>;
}

const POLL_MS = 3000;

/**
 * The color change of an account's design, run by the server: it goes on after this page is reloaded or closed. The
 * page only shows it. A failed change stays until it is tried again or dismissed.
 */
export function useRecolorJob({ accountId, ready, notify, onSaved }: RecolorJobOptions) {
  const [job, setJob] = useState<RecolorJobStatus | null>(null);
  const reported = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    if (!ready || !accountId) return;
    const { job: next } = await getRecolorJob(accountId);
    if (next?.state !== "done") {
      setJob(next);
      return;
    }
    // Shown once, then cleared on the server. The job counts as running until the page shows the new design.
    if (reported.current.has(next.runId)) return;
    reported.current.add(next.runId);
    await onSaved();
    setJob(null);
    notify(`新しい色のテンプレートを作成して適用しました。以降の投稿に反映されます${next.warning ? `。Canvaには送れませんでした(${next.warning})` : ""}`);
    await clearRecolorJob(accountId).catch(() => undefined);
  }, [accountId, ready, notify, onSaved]);

  // Read when the account is opened (a change may be running from before a reload), then while one runs.
  useEffect(() => {
    setJob(null);
    void refresh().catch(() => undefined);
  }, [refresh]);
  const active = job !== null && isRecolorActive(job);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh().catch(() => undefined), POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  const start = useCallback(
    async (colors: ThemeColors): Promise<boolean> => {
      try {
        const { job: started } = await recolorAccountDesign(accountId, colors);
        setJob(started);
        if (started) notify("新しい色で描き始めました。このページを更新したり閉じたりしても続きます");
        else {
          await onSaved();
          notify("新しい色のテンプレートを作成して適用しました。以降の投稿に反映されます");
        }
        return true;
      } catch (error) {
        notify(error instanceof Error ? error.message : "色を変更できませんでした");
        return false;
      }
    },
    [accountId, notify, onSaved]
  );

  const dismiss = useCallback(async () => {
    setJob(null);
    await clearRecolorJob(accountId).catch(() => undefined);
  }, [accountId]);

  return { job, active, start, dismiss };
}
