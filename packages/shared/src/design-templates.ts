import type { AccountDesign, DesignTemplate } from "./deck-extras";
import { MAX_DESIGN_TEMPLATES } from "./deck-extras";

/**
 * Saved design templates of an account. The live design (`spec`, `summary`, `structure`) is what new
 * posts use; templates are named snapshots the owner can try, apply and delete without losing the
 * look that was live before. All functions return a new design and never mutate their input.
 */

export interface NewTemplate {
  name: string;
  spec: Record<string, unknown>;
  summary?: string;
  structure?: DesignTemplate["structure"];
  guideline?: string;
  referenceNote?: string;
  creativity?: DesignTemplate["creativity"];
}

const sameSpec = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export class TemplateLimitError extends Error {
  constructor() {
    super(`テンプレートは最大${MAX_DESIGN_TEMPLATES}件までです。不要なものを削除してください`);
  }
}

/** Add a template (defaults to the live design's summary and structure). Throws when the account is full. */
export function addTemplate(design: AccountDesign, input: NewTemplate, id: string, now: string): AccountDesign {
  if (design.templates.length >= MAX_DESIGN_TEMPLATES) throw new TemplateLimitError();
  const template: DesignTemplate = {
    id,
    name: input.name.trim().slice(0, 40) || "テンプレート",
    spec: input.spec,
    summary: input.summary ?? design.summary,
    structure: input.structure ?? design.structure,
    guideline: input.guideline?.trim() ?? "",
    referenceNote: input.referenceNote?.trim() ?? "",
    ...(input.creativity ? { creativity: input.creativity } : {}),
    createdAt: now
  };
  return { ...design, templates: [...design.templates, template], updatedAt: now };
}

const RECOLORED_NOTE = "配色を手動で変更したデザインです。元のデザイン: ";

/**
 * A copy of the live design in other colors, as a new template (the live design is not changed yet).
 * Throws when there is no room for it, or for the backup of the current look that applying it will make:
 * without that backup the old colors would be lost.
 */
export function addRecoloredTemplate(design: AccountDesign, spec: Record<string, unknown>, id: string, now: string): AccountDesign {
  const active = design.templates.find((template) => template.id === design.activeTemplateId && sameSpec(template.spec, design.spec));
  const source = active ?? design.templates.find((template) => sameSpec(template.spec, design.spec));
  if (design.templates.length + (source ? 1 : 2) > MAX_DESIGN_TEMPLATES) throw new TemplateLimitError();
  const suffix = " 色変更";
  const base = (source?.name ?? "デザイン").replace(suffix, "");
  const summary = design.summary.startsWith(RECOLORED_NOTE) ? design.summary : `${RECOLORED_NOTE}${design.summary}`;
  const added = addTemplate(
    design,
    {
      name: `${base.slice(0, 40 - suffix.length)}${suffix}`,
      spec,
      summary: summary.slice(0, 1000),
      guideline: source?.guideline || design.guideline,
      referenceNote: source?.referenceNote || design.referenceNote,
      creativity: source?.creativity
    },
    id,
    now
  );
  return { ...added, templates: added.templates.map((template) => (template.id === id ? { ...template, recoloredFrom: source?.id ?? "live" } : template)) };
}

/** Snapshot the live design as a template, or null when there is no design yet. */
export function snapshotLive(design: AccountDesign, name: string, id: string, now: string): AccountDesign | null {
  return design.spec ? addTemplate(design, { name, spec: design.spec }, id, now) : null;
}

/** Keep the live look as a template before it is replaced, unless it is already saved or the account is full. */
export function backupLive(design: AccountDesign, name: string, id: string, now: string): AccountDesign {
  const saved = !design.spec || design.templates.some((template) => sameSpec(template.spec, design.spec));
  if (saved || design.templates.length >= MAX_DESIGN_TEMPLATES) return design;
  return addTemplate(design, { name, spec: design.spec! }, id, now);
}

/**
 * Make a template the live design. The look that was live is kept as a template first (unless it
 * already is one, or the account is full), so applying is always reversible.
 */
export function applyTemplate(design: AccountDesign, templateId: string, backupId: string, now: string): AccountDesign | null {
  const target = design.templates.find((template) => template.id === templateId);
  if (!target) return null;
  const withBackup = backupLive(design, `適用前 ${now.slice(0, 10)}`, backupId, now);
  return {
    ...withBackup,
    spec: target.spec,
    summary: target.summary,
    structure: target.structure,
    activeTemplateId: target.id,
    updatedAt: now
  };
}

export function removeTemplate(design: AccountDesign, templateId: string, now: string): AccountDesign | null {
  if (!design.templates.some((template) => template.id === templateId)) return null;
  return {
    ...design,
    templates: design.templates.filter((template) => template.id !== templateId),
    activeTemplateId: design.activeTemplateId === templateId ? null : design.activeTemplateId,
    updatedAt: now
  };
}

export function renameTemplate(design: AccountDesign, templateId: string, name: string, now: string): AccountDesign | null {
  if (!design.templates.some((template) => template.id === templateId)) return null;
  return {
    ...design,
    templates: design.templates.map((template) => (template.id === templateId ? { ...template, name: name.trim().slice(0, 40) || template.name } : template)),
    updatedAt: now
  };
}

export interface TemplateEdit {
  name?: string;
  guideline?: string;
  referenceNote?: string;
  creativity?: DesignTemplate["creativity"];
  spec?: Record<string, unknown>;
  summary?: string;
  canva?: DesignTemplate["canva"];
}

/**
 * Change a template after it was made. A new look (`spec`) of the template that is in use also becomes
 * the live design, so what the owner sees applied never drifts from its template.
 */
export function updateTemplate(design: AccountDesign, templateId: string, edit: TemplateEdit, now: string): AccountDesign | null {
  const current = design.templates.find((template) => template.id === templateId);
  if (!current) return null;
  const updated: DesignTemplate = {
    ...current,
    name: edit.name === undefined ? current.name : edit.name.trim().slice(0, 40) || current.name,
    guideline: edit.guideline === undefined ? current.guideline : edit.guideline.trim(),
    referenceNote: edit.referenceNote === undefined ? current.referenceNote : edit.referenceNote.trim(),
    creativity: edit.creativity ?? current.creativity,
    spec: edit.spec ?? current.spec,
    summary: edit.summary ?? current.summary,
    canva: edit.canva ?? current.canva
  };
  const live = design.activeTemplateId === templateId && edit.spec ? { spec: updated.spec, summary: updated.summary } : {};
  return {
    ...design,
    ...live,
    templates: design.templates.map((template) => (template.id === templateId ? updated : template)),
    updatedAt: now
  };
}

/**
 * The guideline and reference note to show when a template is edited: its own, or, for a template made
 * before they were stored with it, the account's (what the create form was filled with then).
 */
export function templateNotes(template: DesignTemplate, design: Pick<AccountDesign, "guideline" | "referenceNote">): { guideline: string; referenceNote: string } {
  return {
    guideline: template.guideline || design.guideline,
    referenceNote: template.referenceNote || design.referenceNote
  };
}
