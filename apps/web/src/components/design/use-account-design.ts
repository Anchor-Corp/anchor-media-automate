"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ThemeColors } from "@ama/renderer/src/recolor";
import type { SlideRole } from "@ama/shared";
import { useWorkspace } from "../workspace-context";
import { NEW_TEMPLATE_ID, templateActivityOf } from "./template-activity";
import { fetchDataUrl } from "./use-data-url";
import { useCanvaRetry } from "./use-canva-retry";
import { MAX_SCREENSHOTS, toScreenshotWithPalette } from "../../lib/screenshots";
import {
  addDesignReference,
  analyzeAccountDesign,
  analyzeAccountStructure,
  applyDesignTemplate,
  createDesignTemplate,
  deleteDesignTemplate,
  recolorAccountDesign,
  editDesignTemplate,
  type DesignTemplateEdit,
  aiSampleUrl,
  generateAiSamples,
  listAiSamples,
  saveAccountAiMode,
  type AiSample,
  saveAccountCharacter,
  type AiModeSetting,
  type CharacterSetting,
  deleteDesignReference,
  designBackgroundUrl,
  designReferenceUrl,
  generateDesignBackground,
  listDesignBackgrounds,
  listDesignReferences,
  setDesignReferencePage,
  type DesignBackground,
  getAccountDesign,
  finalizeTemplateFromCanva,
  saveAccountDesignNotes,
  saveAccountStructure,
  type AccountDesignView
} from "../../lib/api";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export type DesignBusy = "ai-mode" | "ai-samples" | "canva-finalize" | "character" | "template" | "analyze" | "references" | "backgrounds" | "save" | "structure" | "structure-save" | null;

/** A saved reference screenshot and the page of the carousel it shows (null = not said). */
export type SavedReference = { name: string; page: number | null; url: string };

/** Sample page pictures of the AI design mode by scope (`live` or a template id), then by 1-based page. */
export type AiSampleUrls = Readonly<Record<string, Readonly<Record<number, string>>>>;

export type BackgroundUrls = Partial<Record<SlideRole, readonly string[]>>;

/** 1-based numbers of every page of a structure. */
const allPagesOf = (structure: readonly SlideRole[]): number[] => structure.map((_, index) => index + 1);

/** Roles of a structure, once each and in order of first appearance. */
function uniqueRoles(structure: readonly SlideRole[]): SlideRole[] {
  return structure.filter((role, index) => structure.indexOf(role) === index);
}

/**
 * An account's design (look, written guideline, page structure) with the actions that change it.
 * Shared by the デザイン page and the onboarding steps, so both always show the same saved state.
 */
export function useAccountDesign(accountId: string) {
  const { apiReady, notify, setAccountStructure } = useWorkspace();
  const [design, setDesign] = useState<AccountDesignView | null>(null);
  const [guideline, setGuideline] = useState("");
  const [referenceNote, setReferenceNote] = useState("");
  const [structure, setStructure] = useState<SlideRole[]>([]);
  const [busy, setBusy] = useState<DesignBusy>(null);
  /** Canva pushes, sent again every 2 minutes while Canva's AI allowance is used up. */
  const canva = useCanvaRetry({ accountId, notify, onSent: setDesign });
  /** Which AI samples are being drawn (scope and pages; no pages = the default set) and which template is being applied. */
  const [aiDrawing, setAiDrawing] = useState<{ scope: string; pages: readonly number[] } | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  /** A recolored copy whose pages could not all be drawn: trying the same colors again continues it instead of adding another copy. */
  const unfinishedRecolor = useRef<{ key: string; templateId: string } | null>(null);
  /** A template being created (id "new"), saved, remade, deleted or read back from Canva, with what is happening. */
  const [templateTask, setTemplateTask] = useState<{ id: string; label: string } | null>(null);
  /** Run work on one template while its card shows what is happening. */
  const onTemplate = useCallback(async <T,>(id: string, label: string, task: () => Promise<T>): Promise<T> => {
    setTemplateTask({ id, label });
    try {
      return await task();
    } finally {
      setTemplateTask(null);
    }
  }, []);
  const [referenceUrls, setReferenceUrls] = useState<ReadonlyArray<SavedReference>>([]);

  const loadReferences = useCallback(async () => {
    if (!apiReady || !accountId) return;
    try {
      const { items } = await listDesignReferences(accountId);
      setReferenceUrls(items.map(({ name, page }) => ({ name, page, url: designReferenceUrl(accountId, name) })));
    } catch {
      setReferenceUrls([]);
    }
  }, [accountId, apiReady]);

  useEffect(() => {
    setReferenceUrls([]);
    void loadReferences();
  }, [loadReferences]);

  const [backgroundEntries, setBackgroundEntries] = useState<readonly DesignBackground[]>([]);
  const [backgroundsEnabled, setBackgroundsEnabled] = useState(false);
  const [backgroundProgress, setBackgroundProgress] = useState<{ done: number; total: number } | null>(null);

  const loadBackgrounds = useCallback(async () => {
    if (!apiReady || !accountId) return;
    try {
      const { items, enabled } = await listDesignBackgrounds(accountId);
      setBackgroundEntries(items);
      setBackgroundsEnabled(enabled);
    } catch {
      setBackgroundEntries([]);
    }
  }, [accountId, apiReady]);

  useEffect(() => {
    setBackgroundEntries([]);
    void loadBackgrounds();
  }, [loadBackgrounds]);

  // Inlined: the sample pages are drawn inside sandboxed srcdoc frames, whose requests carry no login.
  const [backgrounds, setBackgrounds] = useState<BackgroundUrls>({});
  useEffect(() => {
    let cancelled = false;
    void Promise.all(
      backgroundEntries.map(async ({ role, name }) => {
        const url = await fetchDataUrl(designBackgroundUrl(accountId, name)).catch(() => null);
        return url ? [{ role, url }] : [];
      })
    ).then((loaded) => {
      if (cancelled) return;
      const byRole: Record<string, string[]> = {};
      for (const { role, url } of loaded.flat()) byRole[role] = [...(byRole[role] ?? []), url];
      setBackgrounds(byRole);
    });
    return () => {
      cancelled = true;
    };
  }, [accountId, backgroundEntries]);

  /** Generate the artwork of these roles one after another (the image API is rate limited). */
  const generateBackgrounds = useCallback(
    async (roles: readonly SlideRole[]): Promise<boolean> => {
      setBusy("backgrounds");
      let ok = true;
      try {
        for (const [index, role] of roles.entries()) {
          setBackgroundProgress({ done: index, total: roles.length });
          const { items } = await generateDesignBackground(accountId, role);
          setBackgroundEntries(items);
        }
        notify("背景アートを作成しました。見本と以降の投稿に反映されます");
      } catch (error) {
        ok = false;
        notify(errorText(error, "背景アートを作成できませんでした"));
      } finally {
        setBackgroundProgress(null);
        setBusy(null);
      }
      return ok;
    },
    [accountId, notify]
  );

  const [aiSampleEntries, setAiSampleEntries] = useState<readonly AiSample[]>([]);
  /** Counts the times pictures were drawn here, so a redrawn picture (same file name) is fetched again. */
  const [aiSampleRevision, setAiSampleRevision] = useState(0);

  const loadAiSamples = useCallback(async () => {
    if (!apiReady || !accountId) return;
    try {
      setAiSampleEntries((await listAiSamples(accountId)).items);
    } catch {
      setAiSampleEntries([]);
    }
  }, [accountId, apiReady]);

  useEffect(() => {
    setAiSampleEntries([]);
    void loadAiSamples();
  }, [loadAiSamples]);

  const aiSamples = useMemo<AiSampleUrls>(() => {
    const byScope: Record<string, Record<number, string>> = {};
    for (const sample of aiSampleEntries) {
      byScope[sample.scope] = { ...byScope[sample.scope], [sample.page]: aiSampleUrl(accountId, sample, aiSampleRevision) };
    }
    return byScope;
  }, [accountId, aiSampleEntries, aiSampleRevision]);

  /** Draw the sample pages of a scope with the image model (slow; about $0.08 a page). */
  const drawAiSamples = useCallback(
    async (scope: string, pages?: number[], force = false): Promise<boolean> => {
      setBusy("ai-samples");
      setAiDrawing({ scope, pages: pages ?? [] });
      try {
        const { items, costUsd, warnings, canvaPush } = await generateAiSamples(accountId, scope, pages, force);
        setAiSampleEntries(items);
        setAiSampleRevision((revision) => revision + 1);
        // Pages that fail are only reported as warnings; with no page at all the drawing did not work.
        if (!items.some((item) => item.scope === scope)) throw new Error(`AIサンプルを描けませんでした${warnings[0] ? `(${warnings[0]})` : ""}`);
        // A template's pages now go to Canva on the server: show that push.
        if (canvaPush) await canva.refresh().catch(() => undefined);
        const problems = warnings.filter((warning) => !warning.startsWith("Canva:")).length;
        const canvaProblem = warnings.find((warning) => warning.startsWith("Canva:"));
        notify(`AIでサンプルを描きました(約$${costUsd.toFixed(2)})${canvaPush ? "。続けてCanvaに送っています(このページを閉じても続きます)" : ""}${problems > 0 ? `。文字が崩れたページがあるかもしれません(${problems}件)` : ""}${canvaProblem ? `。${canvaProblem}` : ""}`);
        return true;
      } catch (error) {
        notify(errorText(error, "AIサンプルを描けませんでした"));
        return false;
      } finally {
        setAiDrawing(null);
        setBusy(null);
      }
    },
    [accountId, notify, canva.refresh]
  );

  /** Draw these pages of a template; false (and said so) unless every one of them has a picture afterwards. */
  const drawEveryPage = async (templateId: string, pages: number[]): Promise<boolean> => {
    if (!(await drawAiSamples(templateId, pages))) return false;
    try {
      const { items } = await listAiSamples(accountId);
      const missing = pages.filter((page) => !items.some((item) => item.scope === templateId && item.page === page));
      if (missing.length === 0) return true;
      notify(`${missing.join("・")}ページ目を描けなかったため、まだ適用していません。もう一度お試しください`);
    } catch (error) {
      notify(errorText(error, "描いたページを確認できませんでした"));
    }
    return false;
  };

  const adopt = useCallback((next: AccountDesignView) => {
    setDesign(next);
    setGuideline(next.guideline);
    setReferenceNote(next.referenceNote);
    setStructure([...next.structure]);
  }, []);

  useEffect(() => {
    if (!apiReady || !accountId) return;
    let cancelled = false;
    setDesign(null);
    getAccountDesign(accountId)
      .then(({ design: loaded }) => {
        if (!cancelled) adopt(loaded);
      })
      .catch((error: unknown) => notify(errorText(error, "デザインを取得できませんでした")));
    return () => {
      cancelled = true;
    };
  }, [accountId, apiReady, adopt, notify]);

  const run = useCallback(
    async (kind: Exclude<DesignBusy, null>, task: () => Promise<{ design: AccountDesignView }>, done: string, failed: string): Promise<AccountDesignView | null> => {
      setBusy(kind);
      try {
        const { design: next } = await task();
        adopt(next);
        setAccountStructure(accountId, next.structure);
        notify(done);
        return next;
      } catch (error) {
        notify(errorText(error, failed));
        return null;
      } finally {
        setBusy(null);
      }
    },
    [accountId, adopt, notify, setAccountStructure]
  );

  /** Make a template live. The look it replaces is kept as a template. */
  const applyTemplate = async (templateId: string): Promise<boolean> => {
    setApplyingId(templateId);
    const next = await run("template", () => applyDesignTemplate(accountId, templateId), "テンプレートを適用しました。以降の投稿に反映されます", "テンプレートを適用できませんでした").finally(() => setApplyingId(null));
    // The live design now shows the applied template's AI samples (the API moved them over).
    if (next) await loadAiSamples();
    return next !== null;
  };

  return {
    design,
    guideline,
    setGuideline,
    referenceNote,
    setReferenceNote,
    structure,
    setStructure,
    // A Canva push runs on the server, so the owner can keep working here (or leave) while it goes on.
    busy,
    canvaSending: canva.sending,
    /** The template whose pages the server is sending to Canva right now. */
    canvaSendingId: canva.sendingId,
    aiDrawing,
    applyingId,
    /** What is happening to each template right now (by template id; "new" is a template still being made). */
    templateActivity: templateActivityOf({ templateTask, aiDrawing, applyingId, canvaSendingId: canva.sendingId, canvaWait: canva.wait }),
    /** Derive the look from the screenshots + guideline. */
    analyze: async (screenshots: readonly string[], screenshotPages: readonly number[] = []) => {
      const next = await run("analyze", () => analyzeAccountDesign(accountId, { screenshots: [...screenshots], screenshotPages: [...screenshotPages], guideline, referenceNote }), "デザインを作成しました。以降の投稿に反映されます", "デザインを作成できませんでした");
      if (!next) return false;
      await loadReferences();
      // With the AI design mode on, pages are drawn whole, so background artwork is not needed.
      if (backgroundsEnabled && !next.aiMode.enabled) await generateBackgrounds(uniqueRoles(next.structure));
      if (next.aiMode.enabled) await drawAiSamples("live", allPagesOf(next.structure));
      return true;
    },
    /** Sample page pictures drawn by the AI design mode, by scope and page. */
    aiSamples,
    drawAiSamples,
    /** Send a template's drawn pages to Canva again (the rest follows every 2 minutes while the AI allowance is used up). */
    sendToCanva: canva.send,
    /** The Canva push waiting for Canva's AI allowance, with its countdown, and the actions on it. */
    canvaWait: canva.wait,
    canvaSecondsLeft: canva.secondsLeft,
    cancelCanvaWait: () => void canva.cancel(),
    /** Make a template show what is in Canva now (after the owner edited it there). */
    finalizeFromCanva: (templateId: string): Promise<boolean> => onTemplate(templateId, "Canvaから取り込み中…", async () => {
      setBusy("canva-finalize");
      try {
        const { design: next, items } = await finalizeTemplateFromCanva(accountId, templateId);
        setDesign(next);
        setAiSampleEntries(items);
        setAiSampleRevision((revision) => revision + 1);
        notify("Canvaの最新版を取り込みました");
        return true;
      } catch (error) {
        notify(errorText(error, "Canvaの内容を取り込めませんでした"));
        return false;
      } finally {
        setBusy(null);
      }
    }),
    /** Background artwork per page role, as urls. */
    backgrounds,
    backgroundCount: backgroundEntries.length,
    backgroundProgress,
    /** Generate the artwork again from the saved references, keeping the current design. */
    regenerateBackgrounds: () => generateBackgrounds(uniqueRoles(structure)),
    backgroundsEnabled,
    /** Screenshots the current design was derived from. */
    referenceUrls,
    /** Attach screenshots to a page (resized first). Stops at the maximum number of references. */
    attachReferences: async (files: readonly File[], page: number) => {
      const room = MAX_SCREENSHOTS - referenceUrls.length;
      if (room <= 0) {
        notify(`参考画像は最大${MAX_SCREENSHOTS}枚までです`);
        return;
      }
      setBusy("references");
      try {
        const added: SavedReference[] = [];
        for (const file of files.slice(0, room)) {
          const { src, palette } = await toScreenshotWithPalette(file);
          const { item } = await addDesignReference(accountId, src, page, palette);
          added.push({ name: item.name, page: item.page, url: designReferenceUrl(accountId, item.name) });
        }
        setReferenceUrls((current) => [...current, ...added]);
        if (files.length > room) notify(`参考画像は最大${MAX_SCREENSHOTS}枚までのため、${room}枚だけ追加しました`);
      } catch (error) {
        notify(errorText(error, "画像を追加できませんでした"));
      } finally {
        setBusy(null);
      }
    },
    /**
     * Page numbers after pages were moved or removed. The screen changes at once; the files are then
     * renamed / deleted in order (a rename changes the file's name, so the names are taken from the answers).
     */
    syncReferences: async (moves: ReadonlyArray<{ name: string; page: number }>, removals: readonly string[]) => {
      if (moves.length === 0 && removals.length === 0) return;
      const pageOf = new Map(moves.map((move) => [move.name, move.page]));
      setReferenceUrls((current) =>
        current.filter((ref) => !removals.includes(ref.name)).map((ref) => (pageOf.has(ref.name) ? { ...ref, page: pageOf.get(ref.name)! } : ref))
      );
      setBusy("references");
      try {
        for (const name of removals) await deleteDesignReference(accountId, name);
        for (const move of moves) {
          const { item } = await setDesignReferencePage(accountId, move.name, move.page);
          setReferenceUrls((current) => current.map((ref) => (ref.name === move.name ? { name: item.name, page: item.page, url: designReferenceUrl(accountId, item.name) } : ref)));
        }
      } catch (error) {
        notify(errorText(error, "参考画像を更新できませんでした"));
        await loadReferences();
      } finally {
        setBusy(null);
      }
    },
    /** Say which page a saved reference shows (0 clears it). */
    setReferencePage: async (name: string, page: number) => {
      try {
        const { item } = await setDesignReferencePage(accountId, name, page);
        setReferenceUrls((current) => current.map((ref) => (ref.name === name ? { name: item.name, page: item.page, url: designReferenceUrl(accountId, item.name) } : ref)));
      } catch (error) {
        notify(errorText(error, "ページ番号を保存できませんでした"));
      }
    },
    removeReference: async (name: string) => {
      try {
        await deleteDesignReference(accountId, name);
        setReferenceUrls((current) => current.filter((item) => item.name !== name));
      } catch (error) {
        notify(errorText(error, "画像を削除できませんでした"));
      }
    },
    /** Save the guideline and reference note only. */
    saveNotes: async () => (await run("save", () => saveAccountDesignNotes(accountId, { guideline, referenceNote }), "ガイドラインを保存しました", "保存に失敗しました")) !== null,
    /** Create a template (a copy of the live design, or a new one from the references and this form) without changing the live design. */
    createTemplate: async (input: { name: string; source: "current" | "generate"; guideline?: string; referenceNote?: string; creativity?: "replica" | "faithful" | "balanced" | "bold"; structure?: readonly SlideRole[]; numberAlign?: "left" | "center" | "right" }) => {
      const known = new Set(design?.templates.map((template) => template.id));
      const next = await onTemplate(NEW_TEMPLATE_ID, "作成中…", () => run("template", () => createDesignTemplate(accountId, { ...input, structure: input.structure ? [...input.structure] : undefined }), "テンプレートを保存しました。気に入ったら「適用」してください", "テンプレートを作成できませんでした"));
      if (!next) return false;
      // With the AI design mode on, the template is shown as pages the image model drew (every page).
      const created = next.templates.find((template) => !known.has(template.id));
      if (next.aiMode.enabled && created) await drawAiSamples(created.id, allPagesOf(created.structure));
      return true;
    },
    /** Turn the AI design mode on or off. */
    saveAiMode: async (aiMode: AiModeSetting) =>
      (await run("ai-mode", () => saveAccountAiMode(accountId, aiMode), aiMode.enabled ? "AIデザインモードをオンにしました。以降の投稿に反映されます" : "AIデザインモードをオフにしました", "設定を保存できませんでした")) !== null,
    /** Set or clear the account's fixed character. */
    saveCharacter: async (character: CharacterSetting) =>
      (await run("character", () => saveAccountCharacter(accountId, character), "キャラクターを保存しました。以降の投稿に反映されます", "キャラクターを保存できませんでした")) !== null,
    applyTemplate,
    /**
     * Change the colors of the design in use: a copy in the new colors becomes a template and is applied. With the
     * AI design mode on its pages are repainted first, so posts never lose their approved pages in between; if that
     * fails, the design in use stays as it was and the copy waits in the list.
     */
    recolor: async (colors: ThemeColors): Promise<boolean> => {
      const key = JSON.stringify([design?.activeTemplateId ?? null, colors]);
      const waiting = unfinishedRecolor.current;
      let created = waiting?.key === key ? design?.templates.find((template) => template.id === waiting.templateId) : undefined;
      let aiEnabled = design?.aiMode.enabled ?? false;
      if (!created) {
        let templateId: string | null = null;
        const next = await onTemplate(NEW_TEMPLATE_ID, "色を変更中…", () => run("template", async () => {
          const result = await recolorAccountDesign(accountId, colors);
          templateId = result.templateId;
          return result;
        }, "色を変えたテンプレートを作成しました", "色を変更できませんでした"));
        created = next?.templates.find((template) => template.id === templateId);
        if (!next || !created) return false;
        aiEnabled = next.aiMode.enabled;
        // The server may have saved the design in use as a template first, which changes the active template.
        unfinishedRecolor.current = { key: JSON.stringify([next.activeTemplateId ?? null, colors]), templateId: created.id };
      }
      if (aiEnabled && !(await drawEveryPage(created.id, allPagesOf(created.structure)))) return false;
      if (!(await applyTemplate(created.id))) return false;
      unfinishedRecolor.current = null;
      return true;
    },
    /** Edit a template (name, guideline, number side) or derive its look again from the edited guideline. */
    editTemplate: async (templateId: string, edit: DesignTemplateEdit) =>
      (await onTemplate(templateId, edit.regenerate ? "作り直し中…" : "保存中…", () => run("template", () => editDesignTemplate(accountId, templateId, edit), edit.regenerate ? "ガイドラインに沿ってデザインを作り直しました" : "テンプレートを保存しました", "テンプレートを更新できませんでした"))) !== null,
    deleteTemplate: async (templateId: string) =>
      (await onTemplate(templateId, "削除中…", () => run("template", () => deleteDesignTemplate(accountId, templateId), "テンプレートを削除しました", "テンプレートを削除できませんでした"))) !== null,
    /** Infer the page structure from the screenshots. */
    analyzeStructure: async (screenshots: readonly string[]) =>
      (await run("structure", () => analyzeAccountStructure(accountId, [...screenshots]), "スライド構成を推定しました。必要なら調整してください", "構成を推定できませんでした")) !== null,
    /** Save the structure as edited. */
    saveStructure: async (next: readonly SlideRole[] = structure) =>
      (await run("structure-save", () => saveAccountStructure(accountId, [...next]), "スライド構成を保存しました", "構成を保存できませんでした")) !== null
  };
}
