import type {
  Account,
  AutoRunSettings,
  Guideline,
  GuidelineUpsert,
  Idea,
  IdeaEdit,
  InstagramConnectionStatus,
  ImageAsset,
  Job,
  MemoryItem,
  Post,
  PostAsset,
  Reference,
  ReferenceCreate,
  SlideFields
} from "@ama/shared";

import type { CanvaPush, SlideRole } from "@ama/shared";
import type { ThemeColors } from "@ama/renderer/src/recolor";
import type { DesignSpec } from "@ama/renderer/src/spec";

const API_BASE_URL = "/api";

/** A failed API call, with its status and the JSON it answered (when it was JSON). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown
  ) {
    super(message);
  }
}

/** Sent on `window` when the API refuses a call because the login has expired. */
export const SESSION_ENDED_EVENT = "ama:session-ended";

function jsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    cache: "no-store",
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...init?.headers
    }
  });
  if (!response.ok) {
    const text = await response.text();
    if (response.status === 401) window.dispatchEvent(new Event(SESSION_ENDED_EVENT));
    throw new ApiError(`${init?.method ?? "GET"} ${path} failed (${response.status}): ${text}`, response.status, jsonOrNull(text));
  }
  return (await response.json()) as T;
}

/** Resolves when logged in; rejects with status 401 when not. */
export async function fetchSession(): Promise<void> {
  await request<{ ok: boolean }>("/session");
}

export async function logIn(password: string): Promise<void> {
  await request<{ ok: boolean }>("/session", { method: "POST", body: JSON.stringify({ password }) });
}

export async function logOut(): Promise<void> {
  await request<{ ok: boolean }>("/session", { method: "DELETE" });
}

export async function fetchHealth() {
  return request<{
    ok: boolean;
    mode: string;
    dataStore: string;
    integrations: Record<string, boolean>;
  }>("/health");
}

export async function ensureSeed() {
  return request<{ seeded: boolean; accountId: string; mode: string }>("/seed", {
    method: "POST"
  });
}

export async function listAccounts() {
  return request<{ items: Account[]; mode: string }>("/accounts");
}

export async function listPosts() {
  return request<{ items: Post[]; mode: string }>("/posts");
}

export async function listJobs() {
  return request<{ items: Job[]; mode: string }>("/jobs");
}

export async function getGuideline(accountId: string) {
  return request<{ item: Guideline; mode: string }>(`/accounts/${accountId}/guideline`);
}

export async function putGuideline(accountId: string, body: GuidelineUpsert) {
  return request<{ item: Guideline; mode: string }>(`/accounts/${accountId}/guideline`, {
    method: "PUT",
    body: JSON.stringify(body)
  });
}

export async function listReferences(accountId: string) {
  return request<{ items: Reference[]; mode: string }>(`/accounts/${accountId}/references`);
}

export async function createReference(accountId: string, body: ReferenceCreate) {
  return request<{ item: Reference; mode: string }>(`/accounts/${accountId}/references`, {
    method: "POST",
    body: JSON.stringify(body)
  });
}

export async function uploadReferenceFile(accountId: string, file: File) {
  const body = new FormData();
  body.append("file", file);
  return request<{ item: Reference; truncated: boolean; mode: string }>(
    `/accounts/${accountId}/reference-files`,
    { method: "POST", body }
  );
}

export async function importInstagramReferences(accountId: string, referenceUrl: string, screenshots: string[]) {
  return request<{ items: Reference[]; mode: string }>(`/accounts/${accountId}/references/from-instagram`, {
    method: "POST",
    body: JSON.stringify({ referenceUrl, screenshots })
  });
}

export async function deleteReference(referenceId: string) {
  return request<{ ok: boolean }>(`/references/${referenceId}`, { method: "DELETE" });
}

export async function listMemory(accountId: string) {
  return request<{ items: MemoryItem[]; mode: string }>(`/accounts/${accountId}/memory`);
}

export async function deleteMemory(memoryId: string) {
  return request<{ ok: boolean }>(`/memory/${memoryId}`, { method: "DELETE" });
}

export async function listIdeas(accountId: string, status?: string) {
  const q = status ? `?status=${encodeURIComponent(status)}` : "";
  return request<{ items: Idea[]; mode: string }>(`/accounts/${accountId}/ideas${q}`);
}

export async function runIdeation(input: {
  accountId: string;
  count?: number;
  seedText?: string;
  seedUrl?: string;
}) {
  return request<{
    mode: string;
    summary: string;
    items: Idea[];
    reasoning: string[];
    agentRunId: string;
  }>("/ideation/run", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export async function patchIdea(
  ideaId: string,
  body: {
    status?: Idea["status"];
    rejectReason?: string;
  }
) {
  return request<{ item: Idea; mode: string }>(`/ideas/${ideaId}`, {
    method: "PATCH",
    body: JSON.stringify(body)
  });
}

/** Rewrite an idea by hand (only while it is still a proposal). */
export async function putIdeaContent(ideaId: string, edit: IdeaEdit) {
  return request<{ item: Idea; mode: string }>(`/ideas/${ideaId}/content`, { method: "PUT", body: JSON.stringify(edit) });
}

/** Hashtags are part of the caption text, so the legacy separate list is cleared on every save. */
export async function patchPostCaption(postId: string, caption: string) {
  return request<{ item: Post }>(`/posts/${postId}`, {
    method: "PATCH",
    body: JSON.stringify({ caption, hashtags: [] })
  });
}

/** Editing slide copy marks the stored images stale; call `renderPost` afterwards to refresh them. */
export async function patchPostSlides(postId: string, slides: SlideFields) {
  return request<{ item: Post }>(`/posts/${postId}`, {
    method: "PATCH",
    body: JSON.stringify({ slides })
  });
}

export async function approvePost(postId: string) {
  return request<{ item: Post }>(`/posts/${postId}/approve`, { method: "POST" });
}

export async function createAccountApi(body: {
  name: string;
  instagramHandle: string;
  tone: string;
}) {
  return request<{ item: Account }>("/accounts", { method: "POST", body: JSON.stringify(body) });
}

export async function deleteAccountApi(accountId: string) {
  return request<{ ok: true }>(`/accounts/${accountId}`, { method: "DELETE" });
}

export async function putAutoRun(accountId: string, body: AutoRunSettings) {
  return request<{ item: Account }>(`/accounts/${accountId}/auto-run`, {
    method: "PUT",
    body: JSON.stringify(body)
  });
}

export async function getInstagramStatus(accountId: string) {
  return request<{ item: InstagramConnectionStatus }>(`/accounts/${accountId}/instagram`);
}

/** Connect with an access token (EAA… Unified login or IGAA… Instagram login) from the Meta app dashboard. */
export async function connectInstagram(accountId: string, accessToken: string, igUserId?: string) {
  return request<{ item: InstagramConnectionStatus }>(`/accounts/${accountId}/instagram/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accessToken, ...(igUserId ? { igUserId } : {}) })
  });
}

export async function disconnectInstagram(accountId: string) {
  return request<{ ok: true }>(`/accounts/${accountId}/instagram`, { method: "DELETE" });
}

export type PostDetail = { post: Post; assets: PostAsset[] };

export async function getPostDetail(postId: string) {
  return request<PostDetail>(`/posts/${postId}`);
}

/** Starts agent + Canva render in the background; poll getPostDetail until generationStatus is ready/failed. */
export async function createContent(ideaId: string) {
  return request<{ item: Post }>(`/ideas/${ideaId}/create`, { method: "POST" });
}

export async function regeneratePost(postId: string, feedback?: string, slideIndex?: number) {
  return request<{ item: Post }>(`/posts/${postId}/regenerate`, {
    method: "POST",
    body: JSON.stringify({ feedback, slideIndex })
  });
}

/** Another take on the post's design (with a prompt: the free text is applied to the current design). Re-renders in Canva. */
export async function regeneratePostDesign(postId: string, prompt?: string) {
  return request<{ item: Post }>(`/posts/${postId}/design/regenerate`, {
    method: "POST",
    body: JSON.stringify({ prompt })
  });
}

/** What the design page shows: the account's design, with `spec` always a complete, valid design. */
export type AccountDesignView = {
  spec: DesignSpec;
  guideline: string;
  referenceNote: string;
  summary: string;
  updatedAt: string | null;
  /** What deriving the design and structure cost (USD). */
  analysisCostUsd: number;
  /** Page structure of the account's posts (3-10 pages, cover first, CTA last). */
  structure: SlideRole[];
  structureSummary: string;
  hasDesign: boolean;
  /** Saved templates (snapshots of the design) and the one last applied. */
  templates: DesignTemplateView[];
  activeTemplateId: string | null;
  /** The account's fixed character (an asset-library image) drawn behind the text. */
  character: CharacterSetting;
  /** AI design mode: every page is drawn as one picture by an image model. */
  aiMode: AiModeSetting;
};

export type AiModeSetting = {
  enabled: boolean;
  model: "gpt-image-2" | "gpt-image-1.5";
  quality: "medium" | "high";
  /** Posts get relevant emoji in their copy. */
  emoji: boolean;
  /** Content pages get a related AI-generated illustration. */
  illustrations: boolean;
  /** Post pages are drawn from the approved template's sample pages (same design, new copy). */
  fromTemplate: boolean;
};

/** A sample page picture drawn by the AI design mode: `scope` is `live` or a template id. */
export type AiSample = { scope: string; page: number; name: string };

export async function listAiSamples(accountId: string) {
  return request<{ items: AiSample[]; enabled: boolean }>(`/accounts/${accountId}/design/ai-samples`);
}

/** Draw the sample pages of the live design (`scope: "live"`) or of one template. Slow: it calls the image model. */
/** `force` draws again even when the pictures already show the current copy and look. */
export async function generateAiSamples(accountId: string, scope: string, pages?: number[], force?: boolean) {
  return request<{ items: AiSample[]; costUsd: number; warnings: string[]; canvaPush?: CanvaPush | null }>(`/accounts/${accountId}/design/ai-samples`, {
    method: "POST",
    body: JSON.stringify({ scope, pages, force })
  });
}

/** `revision` changes when the pictures were drawn again: a picture keeps its file name then, so the browser must not reuse its cached copy. */
export const aiSampleUrl = (accountId: string, sample: AiSample, revision = 0) =>
  `${API_BASE_URL}/accounts/${accountId}/design/ai-samples/${encodeURIComponent(sample.scope)}/${encodeURIComponent(sample.name)}${revision > 0 ? `?r=${revision}` : ""}`;

/** Turn the AI design mode on or off. */
export async function saveAccountAiMode(accountId: string, aiMode: AiModeSetting) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/design/ai-mode`, { method: "PUT", body: JSON.stringify(aiMode) });
}

export type CharacterSetting = {
  assetId: string | null;
  side: "left" | "right";
  size: "s" | "m" | "l";
  roles: SlideRole[];
};

/** Set the fixed character, or clear it with `assetId: null`. */
export async function saveAccountCharacter(accountId: string, character: CharacterSetting) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/design/character`, { method: "PUT", body: JSON.stringify(character) });
}

export type DesignTemplateView = {
  id: string;
  name: string;
  /** The template's design; may predate newer fields, so parse before drawing. */
  spec: Record<string, unknown>;
  summary: string;
  structure: SlideRole[];
  /** The guideline the template was made from (empty for older templates). */
  guideline: string;
  referenceNote: string;
  creativity?: "replica" | "faithful" | "balanced" | "bold";
  /** The template's sample pages as one Canva design (edit it there; posts read it back as the reference). */
  canva?: { designId: string; editUrl: string; pages: number[]; syncedAt: string; finalizedAt?: string };
  createdAt: string;
};

/** Create a template without changing the live design: a copy of it, or a new one derived from the saved references. */
export async function createDesignTemplate(accountId: string, body: { name: string; source: "current" | "generate"; guideline?: string; referenceNote?: string; creativity?: "replica" | "faithful" | "balanced" | "bold"; structure?: SlideRole[]; numberAlign?: "left" | "center" | "right" }) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/design/templates`, { method: "POST", body: JSON.stringify(body) });
}

/** Make a template the live design (the look it replaces is kept as a template). */
export async function applyDesignTemplate(accountId: string, templateId: string) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/design/templates/${templateId}/apply`, { method: "POST" });
}

/** Copy the live design in other colors as a new template (the live design changes once it is applied). */
export async function recolorAccountDesign(accountId: string, colors: ThemeColors) {
  return request<{ design: AccountDesignView; templateId: string }>(`/accounts/${accountId}/design/recolor`, { method: "POST", body: JSON.stringify(colors) });
}

export type DesignTemplateEdit = {
  name?: string;
  guideline?: string;
  referenceNote?: string;
  creativity?: "replica" | "faithful" | "balanced" | "bold";
  /** The one side the page numbers use on every page. */
  numberAlign?: "left" | "center" | "right";
  /** Derive the look again from the saved references and the (edited) guideline. */
  regenerate?: boolean;
};

/** Change a template after it was made (name, guideline, number side, or derive its look again). */
export async function editDesignTemplate(accountId: string, templateId: string, edit: DesignTemplateEdit) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/design/templates/${templateId}`, { method: "PATCH", body: JSON.stringify(edit) });
}

export async function deleteDesignTemplate(accountId: string, templateId: string) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/design/templates/${templateId}`, { method: "DELETE" });
}

/** Have the server send a template's drawn sample pages to Canva (a new design). It goes on after the page is closed. */
export async function sendTemplateToCanva(accountId: string, templateId: string) {
  return request<{ push: CanvaPush | null }>(`/accounts/${accountId}/design/templates/${templateId}/canva`, { method: "POST" });
}

/** The template pushes to Canva the server is running or has just finished. */
export async function listCanvaPushes(accountId: string) {
  return request<{ items: CanvaPush[] }>(`/accounts/${accountId}/design/canva-pushes`);
}

/** Stop a template's push, or clear one that finished after showing it. */
export async function clearCanvaPush(accountId: string, templateId: string) {
  return request<{ ok: boolean }>(`/accounts/${accountId}/design/templates/${templateId}/canva/push`, { method: "DELETE" });
}

/** Make the template show what is in Canva now (the owner's hand edits). */
export async function finalizeTemplateFromCanva(accountId: string, templateId: string) {
  return request<{ design: AccountDesignView; items: AiSample[] }>(`/accounts/${accountId}/design/templates/${templateId}/canva/finalize`, { method: "POST" });
}

export async function getAccountDesign(accountId: string) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/design`);
}

/** Saves the written guideline and reference note only; the design itself is not re-derived. */
export async function saveAccountDesignNotes(accountId: string, body: { guideline?: string; referenceNote?: string }) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/design`, { method: "PUT", body: JSON.stringify(body) });
}

/** Derive the account's design from reference screenshots (image data URLs) and the guideline. */
export async function analyzeAccountDesign(
  accountId: string,
  body: { screenshots: string[]; screenshotPages?: number[]; guideline?: string; referenceNote?: string }
) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/design/analyze`, { method: "POST", body: JSON.stringify(body) });
}

/** Screenshots the current design was derived from. `enabled` is false when the API has no image storage. */
export async function listDesignReferences(accountId: string) {
  return request<{ items: Array<{ name: string; page: number | null }>; enabled: boolean }>(`/accounts/${accountId}/design/references`);
}

/** Attach one reference screenshot (image data URL) to a page of the carousel (0 = no page). */
export async function addDesignReference(accountId: string, screenshot: string, page: number, palette = "") {
  return request<{ item: { name: string; page: number | null } }>(`/accounts/${accountId}/design/references`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ screenshot, page, palette })
  });
}

/** Say which page of the carousel a saved reference shows (0 clears it). The file is renamed, so the new name comes back. */
export async function setDesignReferencePage(accountId: string, name: string, page: number) {
  return request<{ item: { name: string; page: number | null } }>(`/accounts/${accountId}/design/references/${encodeURIComponent(name)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ page })
  });
}

export async function deleteDesignReference(accountId: string, name: string) {
  return request<{ ok: boolean }>(`/accounts/${accountId}/design/references/${encodeURIComponent(name)}`, { method: "DELETE" });
}

export const designReferenceUrl = (accountId: string, name: string) =>
  `${API_BASE_URL}/accounts/${accountId}/design/references/${encodeURIComponent(name)}`;

export type DesignBackground = { role: SlideRole; name: string };

/** Background artwork generated from the references. `enabled` is false when the API has no image storage. */
export async function listDesignBackgrounds(accountId: string) {
  return request<{ items: DesignBackground[]; enabled: boolean }>(`/accounts/${accountId}/design/backgrounds`);
}

/** Generate the artwork variants of one page role (takes a while: it calls the image model). */
export async function generateDesignBackground(accountId: string, role: SlideRole) {
  return request<{ items: DesignBackground[]; costUsd: number }>(`/accounts/${accountId}/design/backgrounds/${role}`, { method: "POST" });
}

export const designBackgroundUrl = (accountId: string, name: string) =>
  `${API_BASE_URL}/accounts/${accountId}/design/backgrounds/${encodeURIComponent(name)}`;

/** `reexport` refreshes the previews from the stored Canva design (including edits made in Canva) without re-importing. */
export async function renderPost(postId: string, reexport: boolean) {
  return request<PostDetail>(`/posts/${postId}/render`, {
    method: "POST",
    body: JSON.stringify({ reexport })
  });
}

export async function schedulePost(postId: string, scheduledAt: string) {
  return request<{ item: Post }>(`/posts/${postId}/schedule`, {
    method: "POST",
    body: JSON.stringify({ scheduledAt })
  });
}

export type DashboardBundle = {
  health: Awaited<ReturnType<typeof fetchHealth>>;
  accounts: Account[];
  posts: Post[];
  guideline: Guideline | null;
  references: Reference[];
  memory: MemoryItem[];
  ideas: Idea[];
  dataStore: string;
};

export async function fetchWorkspaceBundle(accountId?: string): Promise<DashboardBundle> {
  await ensureSeed().catch(() => null);
  const health = await fetchHealth();
  const accountsRes = await listAccounts();
  const postsRes = await listPosts();
  const activeId = accountId ?? accountsRes.items[0]?.id;
  if (!activeId) {
    return {
      health,
      accounts: accountsRes.items,
      posts: postsRes.items,
      guideline: null,
      references: [],
      memory: [],
      ideas: [],
      dataStore: health.dataStore
    };
  }
  const [guidelineRes, referencesRes, memoryRes, ideasRes] = await Promise.all([
    getGuideline(activeId).catch(() => null),
    listReferences(activeId),
    listMemory(activeId),
    listIdeas(activeId)
  ]);
  return {
    health,
    accounts: accountsRes.items,
    posts: postsRes.items,
    guideline: guidelineRes?.item ?? null,
    references: referencesRes.items,
    memory: memoryRes.items,
    ideas: ideasRes.items,
    dataStore: health.dataStore
  };
}

export async function listImageAssets(accountId: string) {
  return request<{ items: ImageAsset[]; mode: string }>(`/accounts/${accountId}/image-assets`);
}

export async function uploadImageAsset(
  accountId: string,
  file: File,
  label: string,
  description: string,
  kind: "asset" | "reference"
) {
  const body = new FormData();
  body.append("file", file);
  body.append("kind", kind);
  body.append("label", label);
  body.append("description", description);
  return request<{ item: ImageAsset; mode: string }>(`/accounts/${accountId}/image-assets`, {
    method: "POST",
    body
  });
}

export async function deleteImageAsset(assetId: string) {
  return request<{ ok: boolean }>(`/image-assets/${assetId}`, { method: "DELETE" });
}

export const imageAssetFileUrl = (assetId: string) => `${API_BASE_URL}/image-assets/${assetId}/file`;

export async function getImageStyle(accountId: string) {
  return request<{ prompt: string }>(`/accounts/${accountId}/image-style`);
}

export async function saveImageStyle(accountId: string, prompt: string) {
  return request<{ prompt: string }>(`/accounts/${accountId}/image-style`, {
    method: "PUT",
    body: JSON.stringify({ prompt })
  });
}

/** Infer the page structure from reference screenshots; the proposal is saved and can be adjusted. */
export async function analyzeAccountStructure(accountId: string, screenshots: string[]) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/structure/analyze`, {
    method: "POST",
    body: JSON.stringify({ screenshots })
  });
}

export async function saveAccountStructure(accountId: string, structure: SlideRole[]) {
  return request<{ design: AccountDesignView }>(`/accounts/${accountId}/structure`, {
    method: "PUT",
    body: JSON.stringify({ structure })
  });
}
