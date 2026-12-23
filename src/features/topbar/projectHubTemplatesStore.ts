import type { ProjectAspectPresetId } from "../../app/studioTypes";
import type {
  DiscoveredProjectFileDto_Serialize,
  ProductionDeliverableKindDto,
  WorkspaceModeDto,
} from "../../generated/bindings";
import { getDeliverableKindLabel, isStandaloneProject } from "../project/seriesProductionModel";
import {
  formatProjectModifiedLabel,
  PROJECT_QUICK_START_TEMPLATES,
  type ProjectHubStorageLike,
  type ProjectHubUserMeta,
  type ProjectQuickStartTemplate,
  type ProjectTemplateTargetView,
} from "./projectHubModel";

export const PROJECT_HUB_CUSTOM_TEMPLATES_STORAGE_KEY = "shitateya:projectHubCustomTemplates:v1";
export const PROJECT_HUB_SHARE_SCHEMA = "shitateya.project-hub-share";
export const PROJECT_HUB_SHARE_VERSION = 1;
export const PROJECT_HUB_HISTORY_LIMIT = 50;

export const TEMPLATE_LABEL_MAX_LEN = 40;
export const TEMPLATE_MEMO_MAX_LEN = 160;
export const TEMPLATE_DEFAULT_TITLE_MAX_LEN = 60;
export const TEMPLATE_DIMENSION_MIN = 16;
export const TEMPLATE_DIMENSION_MAX = 16384;
export const TEMPLATE_FPS_MIN = 1;
export const TEMPLATE_FPS_MAX = 240;

export type TemplatePurposeKind = "video" | "photo" | "audio";
export type ProjectHubShareFormat = "markdown" | "csv" | "json";
export type ProjectHubImportPolicy = "skip" | "overwrite" | "rename";

export interface CustomProjectTemplate {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly defaultTitle: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly aspectPresetId: ProjectAspectPresetId;
  readonly workspace: WorkspaceModeDto;
  readonly targetView: ProjectTemplateTargetView;
  readonly favorite: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectHubCustomTemplatesState {
  readonly customTemplates: readonly CustomProjectTemplate[];
  readonly favoriteBuiltInIds: readonly string[];
}

export interface CustomTemplateDraft {
  readonly label: string;
  readonly memo: string;
  readonly defaultTitle?: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly purpose: TemplatePurposeKind;
  readonly favorite?: boolean;
}

export interface ResolvedTemplateEntry {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly specLabel: string;
  readonly defaultTitle: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly aspectPresetId: ProjectAspectPresetId;
  readonly workspace: WorkspaceModeDto;
  readonly targetView: ProjectTemplateTargetView;
  readonly purpose: TemplatePurposeKind;
  readonly isBuiltIn: boolean;
  readonly favorite: boolean;
  readonly updatedAt: string | null;
}

export interface SeriesAssignmentPayload {
  readonly path: string;
  readonly seriesId: string | null;
  readonly episodeId: string | null;
  readonly deliverableKind: ProductionDeliverableKindDto;
  readonly shareSeriesSettings: boolean;
}

export interface ProjectHubHistorySnapshot {
  readonly hubMeta: ProjectHubUserMeta;
  readonly templatesState: ProjectHubCustomTemplatesState;
  readonly seriesAssignment?: {
    readonly before: SeriesAssignmentPayload;
    readonly after: SeriesAssignmentPayload;
  };
}

export interface ProjectHubHistoryStack {
  readonly past: readonly ProjectHubHistorySnapshot[];
  readonly future: readonly ProjectHubHistorySnapshot[];
}

export interface ExportableProjectLedgerRow {
  readonly title: string;
  readonly fileName: string;
  readonly seriesLabel: string;
  readonly episodeLabel: string;
  readonly deliverableLabel: string;
  readonly folderLabel: string;
  readonly resolution: string;
  readonly fps: number;
  readonly layerCount: number;
  readonly clipCount: number;
  readonly pinned: boolean;
  readonly tags: readonly string[];
  readonly modifiedLabel: string;
}

export interface ProjectHubShareTemplatePayload {
  readonly label: string;
  readonly memo: string;
  readonly defaultTitle: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly purpose: TemplatePurposeKind;
  readonly favorite: boolean;
}

export interface ProjectHubSharePayload {
  readonly schema: typeof PROJECT_HUB_SHARE_SCHEMA;
  readonly version: typeof PROJECT_HUB_SHARE_VERSION;
  readonly exportedAt: string;
  readonly templates: readonly ProjectHubShareTemplatePayload[];
  readonly projects: readonly ExportableProjectLedgerRow[];
}

export interface ProjectHubImportResult {
  readonly ok: boolean;
  readonly state: ProjectHubCustomTemplatesState;
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly protectedBuiltInCount: number;
  readonly sanitizedCount: number;
  readonly error: string | null;
}

const BUILTIN_ID_SET = new Set(PROJECT_QUICK_START_TEMPLATES.map((t) => t.id));
const BUILTIN_LABEL_MAP = new Map(
  PROJECT_QUICK_START_TEMPLATES.map((t) => [t.label.trim().toLowerCase(), t]),
);

const PURPOSE_LABELS: Readonly<Record<TemplatePurposeKind, string>> = {
  video: "動画編集",
  photo: "写真・合成",
  audio: "音声仕上げ",
};

export function getTemplatePurposeLabel(purpose: TemplatePurposeKind): string {
  return PURPOSE_LABELS[purpose];
}

export function targetViewToPurpose(targetView: ProjectTemplateTargetView): TemplatePurposeKind {
  if (targetView === "photo") return "photo";
  if (targetView === "audio") return "audio";
  return "video";
}

export function purposeToWorkspaceAndView(purpose: TemplatePurposeKind): {
  readonly workspace: WorkspaceModeDto;
  readonly targetView: ProjectTemplateTargetView;
} {
  if (purpose === "photo") return { workspace: "photo", targetView: "photo" };
  if (purpose === "audio") return { workspace: "timeline", targetView: "audio" };
  return { workspace: "timeline", targetView: "timeline" };
}

export function inferAspectPresetId(width: number, height: number): ProjectAspectPresetId {
  if (width === height) return "square_1_1";
  if (height > width) return "vertical_9_16";
  return "landscape_16_9";
}

/**
 * Strips ASCII control characters (except optional newlines) and collapses whitespace.
 */
export function sanitizeTemplateText(raw: string, maxLen: number): string {
  const withoutControls = Array.from(raw)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");
  return withoutControls.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function formatTemplateSpecLabel(
  width: number,
  height: number,
  fps: number,
  purpose: TemplatePurposeKind,
): string {
  if (purpose === "photo") return `${width}×${height} · 写真/合成`;
  if (purpose === "audio") return `${width}×${height} · ${fps}fps · 音声`;
  return `${width}×${height} · ${fps}fps`;
}

function isValidPurpose(value: unknown): value is TemplatePurposeKind {
  return value === "video" || value === "photo" || value === "audio";
}

function parseFiniteIntInRange(
  raw: unknown,
  min: number,
  max: number,
): { readonly value: number; readonly clamped: boolean } | null {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (rounded < min) return { value: min, clamped: true };
  if (rounded > max) return { value: max, clamped: true };
  return { value: rounded, clamped: rounded !== num };
}

function isStrictIntInRange(raw: unknown, min: number, max: number): raw is number {
  return (
    typeof raw === "number" &&
    Number.isFinite(raw) &&
    Number.isInteger(raw) &&
    raw >= min &&
    raw <= max
  );
}

export function isBuiltInTemplateId(templateId: string): boolean {
  return BUILTIN_ID_SET.has(templateId);
}

export function createEmptyCustomTemplatesState(): ProjectHubCustomTemplatesState {
  return {
    customTemplates: [],
    favoriteBuiltInIds: [],
  };
}

function resolveStorage(storage?: ProjectHubStorageLike | null): ProjectHubStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return null;
}

function makeCustomTemplateId(existingIds: ReadonlySet<string>): string {
  let seq = existingIds.size + 1;
  let candidate = `tpl_custom_${Date.now().toString(36)}_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `tpl_custom_${Date.now().toString(36)}_${seq}`;
  }
  return candidate;
}

function normalizeStoredCustomTemplate(raw: unknown): CustomProjectTemplate | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" ? sanitizeTemplateText(rec.id, 80) : "";
  if (!id || BUILTIN_ID_SET.has(id)) return null;
  const label =
    typeof rec.label === "string" ? sanitizeTemplateText(rec.label, TEMPLATE_LABEL_MAX_LEN) : "";
  if (!label) return null;
  const memo =
    typeof rec.memo === "string" ? sanitizeTemplateText(rec.memo, TEMPLATE_MEMO_MAX_LEN) : "";
  const defaultTitle =
    typeof rec.defaultTitle === "string"
      ? sanitizeTemplateText(rec.defaultTitle, TEMPLATE_DEFAULT_TITLE_MAX_LEN) || label
      : label;
  const wRes = parseFiniteIntInRange(rec.width, TEMPLATE_DIMENSION_MIN, TEMPLATE_DIMENSION_MAX);
  const hRes = parseFiniteIntInRange(rec.height, TEMPLATE_DIMENSION_MIN, TEMPLATE_DIMENSION_MAX);
  const fRes = parseFiniteIntInRange(rec.fps, TEMPLATE_FPS_MIN, TEMPLATE_FPS_MAX);
  if (!wRes || !hRes || !fRes) return null;
  const purpose: TemplatePurposeKind = isValidPurpose(rec.targetView)
    ? rec.targetView
    : rec.workspace === "photo"
      ? "photo"
      : rec.targetView === "audio"
        ? "audio"
        : "video";
  const { workspace, targetView } = purposeToWorkspaceAndView(purpose);
  const nowIso = new Date().toISOString();
  const createdAt =
    typeof rec.createdAt === "string" && rec.createdAt.trim() ? rec.createdAt : nowIso;
  const updatedAt =
    typeof rec.updatedAt === "string" && rec.updatedAt.trim() ? rec.updatedAt : createdAt;

  return {
    id,
    label,
    memo,
    defaultTitle,
    width: wRes.value,
    height: hRes.value,
    fps: fRes.value,
    aspectPresetId: inferAspectPresetId(wRes.value, hRes.value),
    workspace,
    targetView,
    favorite: Boolean(rec.favorite),
    createdAt,
    updatedAt,
  };
}

/**
 * Loads custom project templates and favorite built-in template IDs safely.
 * Corrupt JSON or malformed entries gracefully fall back to safe defaults.
 */
export function loadCustomTemplatesState(
  storage?: ProjectHubStorageLike | null,
): ProjectHubCustomTemplatesState {
  const target = resolveStorage(storage);
  if (!target) return createEmptyCustomTemplatesState();
  try {
    const raw = target.getItem(PROJECT_HUB_CUSTOM_TEMPLATES_STORAGE_KEY);
    if (!raw) return createEmptyCustomTemplatesState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return createEmptyCustomTemplatesState();
    }
    const rec = parsed as Record<string, unknown>;
    const seenIds = new Set<string>();
    const seenLabels = new Set<string>();
    const customTemplates: CustomProjectTemplate[] = [];
    if (Array.isArray(rec.customTemplates)) {
      for (const item of rec.customTemplates) {
        const normalized = normalizeStoredCustomTemplate(item);
        if (!normalized) continue;
        const labelKey = normalized.label.toLowerCase();
        if (seenIds.has(normalized.id) || seenLabels.has(labelKey)) continue;
        seenIds.add(normalized.id);
        seenLabels.add(labelKey);
        customTemplates.push(normalized);
      }
    }
    const favoriteBuiltInIds = Array.isArray(rec.favoriteBuiltInIds)
      ? Array.from(
          new Set(
            rec.favoriteBuiltInIds.filter(
              (id): id is string => typeof id === "string" && BUILTIN_ID_SET.has(id),
            ),
          ),
        )
      : [];
    return { customTemplates, favoriteBuiltInIds };
  } catch {
    return createEmptyCustomTemplatesState();
  }
}

export function saveCustomTemplatesState(
  state: ProjectHubCustomTemplatesState,
  storage?: ProjectHubStorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(PROJECT_HUB_CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

export function resolveAllTemplates(
  state: ProjectHubCustomTemplatesState,
  query = "",
): ResolvedTemplateEntry[] {
  const favBuiltInSet = new Set(state.favoriteBuiltInIds);
  const builtIns: ResolvedTemplateEntry[] = PROJECT_QUICK_START_TEMPLATES.map((tpl) => {
    const purpose = targetViewToPurpose(tpl.targetView);
    return {
      id: tpl.id,
      label: tpl.label,
      memo: "既定テンプレート（削除保護）",
      specLabel: tpl.specLabel,
      defaultTitle: tpl.defaultTitle,
      width: tpl.width,
      height: tpl.height,
      fps: tpl.fps,
      aspectPresetId: tpl.aspectPresetId,
      workspace: tpl.workspace,
      targetView: tpl.targetView,
      purpose,
      isBuiltIn: true,
      favorite: favBuiltInSet.has(tpl.id),
      updatedAt: null,
    };
  });

  const customs: ResolvedTemplateEntry[] = state.customTemplates.map((tpl) => {
    const purpose = targetViewToPurpose(tpl.targetView);
    return {
      id: tpl.id,
      label: tpl.label,
      memo: tpl.memo,
      specLabel: formatTemplateSpecLabel(tpl.width, tpl.height, tpl.fps, purpose),
      defaultTitle: tpl.defaultTitle,
      width: tpl.width,
      height: tpl.height,
      fps: tpl.fps,
      aspectPresetId: tpl.aspectPresetId,
      workspace: tpl.workspace,
      targetView: tpl.targetView,
      purpose,
      isBuiltIn: false,
      favorite: tpl.favorite,
      updatedAt: tpl.updatedAt,
    };
  });

  const needle = query.trim().toLowerCase();
  const combined = [...builtIns, ...customs].filter((entry) => {
    if (!needle) return true;
    const haystack = [
      entry.label,
      entry.memo,
      entry.specLabel,
      entry.defaultTitle,
      getTemplatePurposeLabel(entry.purpose),
      entry.isBuiltIn ? "既定" : "自作",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });

  // Always pin favorites first (across both built-in and custom templates), preserving stable order.
  return combined
    .map((entry, idx) => ({ entry, idx }))
    .sort((a, b) => {
      if (a.entry.favorite !== b.entry.favorite) return a.entry.favorite ? -1 : 1;
      return a.idx - b.idx;
    })
    .map((x) => x.entry);
}

export function resolvedTemplateToQuickStart(
  entry: ResolvedTemplateEntry,
): ProjectQuickStartTemplate {
  return {
    id: entry.id,
    label: entry.label,
    specLabel: entry.specLabel,
    defaultTitle: entry.defaultTitle,
    aspectPresetId: entry.aspectPresetId,
    width: entry.width,
    height: entry.height,
    fps: entry.fps,
    workspace: entry.workspace,
    targetView: entry.targetView,
  };
}

export type TemplateMutationFailure =
  | "empty_label"
  | "duplicate_label"
  | "invalid_dimensions"
  | "invalid_fps"
  | "builtin_protected"
  | "not_found";

export function addCustomTemplate(
  state: ProjectHubCustomTemplatesState,
  draft: CustomTemplateDraft,
  options?: { readonly nowIso?: string },
): {
  readonly ok: boolean;
  readonly state: ProjectHubCustomTemplatesState;
  readonly template: CustomProjectTemplate | null;
  readonly reason: TemplateMutationFailure | null;
} {
  const label = sanitizeTemplateText(draft.label, TEMPLATE_LABEL_MAX_LEN);
  if (!label) return { ok: false, state, template: null, reason: "empty_label" };
  if (!isStrictIntInRange(draft.width, TEMPLATE_DIMENSION_MIN, TEMPLATE_DIMENSION_MAX)) {
    return { ok: false, state, template: null, reason: "invalid_dimensions" };
  }
  if (!isStrictIntInRange(draft.height, TEMPLATE_DIMENSION_MIN, TEMPLATE_DIMENSION_MAX)) {
    return { ok: false, state, template: null, reason: "invalid_dimensions" };
  }
  if (!isStrictIntInRange(draft.fps, TEMPLATE_FPS_MIN, TEMPLATE_FPS_MAX)) {
    return { ok: false, state, template: null, reason: "invalid_fps" };
  }
  const labelKey = label.toLowerCase();
  if (
    BUILTIN_LABEL_MAP.has(labelKey) ||
    state.customTemplates.some((t) => t.label.trim().toLowerCase() === labelKey)
  ) {
    return { ok: false, state, template: null, reason: "duplicate_label" };
  }

  const nowIso = options?.nowIso ?? new Date().toISOString();
  const memo = sanitizeTemplateText(draft.memo ?? "", TEMPLATE_MEMO_MAX_LEN);
  const defaultTitle =
    sanitizeTemplateText(draft.defaultTitle ?? label, TEMPLATE_DEFAULT_TITLE_MAX_LEN) || label;
  const { workspace, targetView } = purposeToWorkspaceAndView(draft.purpose);
  const existingIds = new Set(state.customTemplates.map((t) => t.id));
  const template: CustomProjectTemplate = {
    id: makeCustomTemplateId(existingIds),
    label,
    memo,
    defaultTitle,
    width: draft.width,
    height: draft.height,
    fps: draft.fps,
    aspectPresetId: inferAspectPresetId(draft.width, draft.height),
    workspace,
    targetView,
    favorite: Boolean(draft.favorite),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return {
    ok: true,
    state: {
      ...state,
      customTemplates: [template, ...state.customTemplates],
    },
    template,
    reason: null,
  };
}

export function updateCustomTemplate(
  state: ProjectHubCustomTemplatesState,
  templateId: string,
  draft: CustomTemplateDraft,
  options?: { readonly nowIso?: string },
): {
  readonly ok: boolean;
  readonly state: ProjectHubCustomTemplatesState;
  readonly template: CustomProjectTemplate | null;
  readonly reason: TemplateMutationFailure | null;
} {
  if (BUILTIN_ID_SET.has(templateId)) {
    return { ok: false, state, template: null, reason: "builtin_protected" };
  }
  const existing = state.customTemplates.find((t) => t.id === templateId);
  if (!existing) {
    return { ok: false, state, template: null, reason: "not_found" };
  }
  const label = sanitizeTemplateText(draft.label, TEMPLATE_LABEL_MAX_LEN);
  if (!label) return { ok: false, state, template: null, reason: "empty_label" };
  if (!isStrictIntInRange(draft.width, TEMPLATE_DIMENSION_MIN, TEMPLATE_DIMENSION_MAX)) {
    return { ok: false, state, template: null, reason: "invalid_dimensions" };
  }
  if (!isStrictIntInRange(draft.height, TEMPLATE_DIMENSION_MIN, TEMPLATE_DIMENSION_MAX)) {
    return { ok: false, state, template: null, reason: "invalid_dimensions" };
  }
  if (!isStrictIntInRange(draft.fps, TEMPLATE_FPS_MIN, TEMPLATE_FPS_MAX)) {
    return { ok: false, state, template: null, reason: "invalid_fps" };
  }
  const labelKey = label.toLowerCase();
  if (
    BUILTIN_LABEL_MAP.has(labelKey) ||
    state.customTemplates.some(
      (t) => t.id !== templateId && t.label.trim().toLowerCase() === labelKey,
    )
  ) {
    return { ok: false, state, template: null, reason: "duplicate_label" };
  }
  const memo = sanitizeTemplateText(draft.memo ?? "", TEMPLATE_MEMO_MAX_LEN);
  const defaultTitle =
    sanitizeTemplateText(draft.defaultTitle ?? label, TEMPLATE_DEFAULT_TITLE_MAX_LEN) || label;
  const { workspace, targetView } = purposeToWorkspaceAndView(draft.purpose);
  const updated: CustomProjectTemplate = {
    ...existing,
    label,
    memo,
    defaultTitle,
    width: draft.width,
    height: draft.height,
    fps: draft.fps,
    aspectPresetId: inferAspectPresetId(draft.width, draft.height),
    workspace,
    targetView,
    favorite: draft.favorite ?? existing.favorite,
    updatedAt: options?.nowIso ?? new Date().toISOString(),
  };
  return {
    ok: true,
    state: {
      ...state,
      customTemplates: state.customTemplates.map((t) => (t.id === templateId ? updated : t)),
    },
    template: updated,
    reason: null,
  };
}

export function deleteCustomTemplate(
  state: ProjectHubCustomTemplatesState,
  templateId: string,
): {
  readonly ok: boolean;
  readonly state: ProjectHubCustomTemplatesState;
  readonly reason: TemplateMutationFailure | null;
} {
  if (BUILTIN_ID_SET.has(templateId)) {
    return { ok: false, state, reason: "builtin_protected" };
  }
  const next = state.customTemplates.filter((t) => t.id !== templateId);
  if (next.length === state.customTemplates.length) {
    return { ok: false, state, reason: "not_found" };
  }
  return {
    ok: true,
    state: { ...state, customTemplates: next },
    reason: null,
  };
}

export function toggleTemplateFavorite(
  state: ProjectHubCustomTemplatesState,
  templateId: string,
): ProjectHubCustomTemplatesState {
  if (BUILTIN_ID_SET.has(templateId)) {
    const exists = state.favoriteBuiltInIds.includes(templateId);
    return {
      ...state,
      favoriteBuiltInIds: exists
        ? state.favoriteBuiltInIds.filter((id) => id !== templateId)
        : [templateId, ...state.favoriteBuiltInIds],
    };
  }
  return {
    ...state,
    customTemplates: state.customTemplates.map((t) =>
      t.id === templateId ? { ...t, favorite: !t.favorite } : t,
    ),
  };
}

export function createEmptyHubHistory(): ProjectHubHistoryStack {
  return { past: [], future: [] };
}

export function pushHubHistory(
  stack: ProjectHubHistoryStack,
  snapshot: ProjectHubHistorySnapshot,
  limit = PROJECT_HUB_HISTORY_LIMIT,
): ProjectHubHistoryStack {
  const nextPast = [...stack.past, snapshot];
  const trimmedPast = nextPast.length > limit ? nextPast.slice(nextPast.length - limit) : nextPast;
  return {
    past: trimmedPast,
    future: [],
  };
}

export function undoHubHistory(
  stack: ProjectHubHistoryStack,
  current: ProjectHubHistorySnapshot,
): {
  readonly stack: ProjectHubHistoryStack;
  readonly snapshot: ProjectHubHistorySnapshot | null;
  readonly assignmentToApply: SeriesAssignmentPayload | null;
} {
  if (stack.past.length === 0) {
    return { stack, snapshot: null, assignmentToApply: null };
  }
  const previous = stack.past[stack.past.length - 1];
  const futureEntry: ProjectHubHistorySnapshot = previous.seriesAssignment
    ? { ...current, seriesAssignment: previous.seriesAssignment }
    : current;
  return {
    stack: {
      past: stack.past.slice(0, stack.past.length - 1),
      future: [futureEntry, ...stack.future].slice(0, PROJECT_HUB_HISTORY_LIMIT),
    },
    snapshot: previous,
    assignmentToApply: previous.seriesAssignment?.before ?? null,
  };
}

export function redoHubHistory(
  stack: ProjectHubHistoryStack,
  current: ProjectHubHistorySnapshot,
): {
  readonly stack: ProjectHubHistoryStack;
  readonly snapshot: ProjectHubHistorySnapshot | null;
  readonly assignmentToApply: SeriesAssignmentPayload | null;
} {
  if (stack.future.length === 0) {
    return { stack, snapshot: null, assignmentToApply: null };
  }
  const next = stack.future[0];
  const pastEntry: ProjectHubHistorySnapshot = next.seriesAssignment
    ? { ...current, seriesAssignment: next.seriesAssignment }
    : current;
  return {
    stack: {
      past: [...stack.past, pastEntry].slice(-PROJECT_HUB_HISTORY_LIMIT),
      future: stack.future.slice(1),
    },
    snapshot: next,
    assignmentToApply: next.seriesAssignment?.after ?? null,
  };
}

function stripAbsolutePathHint(raw: string): string {
  const cleaned = sanitizeTemplateText(raw, 120);
  if (!cleaned) return "保存先フォルダ";
  if (/^([a-zA-Z]:\\|\/Users\/|\/home\/|\/var\/|\/tmp\/|\\\\)/.test(cleaned)) {
    const parts = cleaned.split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] || "保存先フォルダ";
  }
  return cleaned;
}

export function buildExportableProjectLedger(
  projects: readonly DiscoveredProjectFileDto_Serialize[],
  hubMeta: ProjectHubUserMeta,
): ExportableProjectLedgerRow[] {
  const pinnedSet = new Set(hubMeta.pinnedPaths);
  return projects.map((item) => {
    const ctx = item.productionContext;
    const standalone = isStandaloneProject(ctx);
    const deliverableKind = standalone ? "standalone" : ctx?.deliverableKind;
    const tags = (hubMeta.tagsByPath[item.canonicalPath] ?? []).map((t) =>
      sanitizeTemplateText(t, 40),
    );
    return {
      title: sanitizeTemplateText(item.title, 120) || "無題の作品",
      fileName: sanitizeTemplateText(item.fileName, 120),
      seriesLabel: standalone ? "" : sanitizeTemplateText(ctx?.seriesTitle ?? "", 80),
      episodeLabel: !standalone && ctx?.episodeNumber != null ? `第${ctx.episodeNumber}話` : "",
      deliverableLabel: getDeliverableKindLabel(deliverableKind),
      folderLabel: stripAbsolutePathHint(item.sourceFolderLabel || "既定の保存先"),
      resolution: `${item.width}×${item.height}`,
      fps: item.fps,
      layerCount: item.layerCount,
      clipCount: item.clipCount,
      pinned: pinnedSet.has(item.canonicalPath),
      tags: tags.filter(Boolean),
      modifiedLabel: formatProjectModifiedLabel(item.modifiedAt),
    };
  });
}

function escapeMarkdownCell(raw: string): string {
  return raw.replace(/\|/g, "｜").replace(/\r?\n/g, " ");
}

function escapeCsvCell(raw: string | number | boolean): string {
  let str = String(raw);
  // Neutralize spreadsheet formula injection payloads.
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportProjectHubMarkdown(
  projects: readonly DiscoveredProjectFileDto_Serialize[],
  hubMeta: ProjectHubUserMeta,
  templatesState: ProjectHubCustomTemplatesState,
): string {
  const rows = buildExportableProjectLedger(projects, hubMeta);
  const lines: string[] = [
    "# プロジェクト一覧・テンプレート台帳",
    "",
    `- 作品件数: ${rows.length} 件`,
    `- 自作テンプレート: ${templatesState.customTemplates.length} 件`,
    "",
    "## 作品一覧",
    "",
  ];
  if (rows.length === 0) {
    lines.push("（該当する作品はありません）");
  } else {
    lines.push(
      "| ピン | 作品名 | 種別 | シリーズ / 話 | 保存先 | 仕様 | タグ | 更新日時 |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const r of rows) {
      const seriesCell = r.seriesLabel
        ? `${r.seriesLabel}${r.episodeLabel ? ` ${r.episodeLabel}` : ""}`
        : "単発";
      lines.push(
        `| ${r.pinned ? "★" : ""} | ${escapeMarkdownCell(r.title)} | ${escapeMarkdownCell(r.deliverableLabel)} | ${escapeMarkdownCell(seriesCell)} | ${escapeMarkdownCell(r.folderLabel)} | ${r.resolution}・${r.fps}fps | ${escapeMarkdownCell(r.tags.join(", "))} | ${escapeMarkdownCell(r.modifiedLabel)} |`,
      );
    }
  }
  lines.push("", "## 自作テンプレート", "");
  if (templatesState.customTemplates.length === 0) {
    lines.push("（自作テンプレートはまだ登録されていません）");
  } else {
    lines.push("| ★ | テンプレート名 | 用途 | 仕様 | メモ |", "| --- | --- | --- | --- | --- |");
    for (const tpl of templatesState.customTemplates) {
      const purpose = targetViewToPurpose(tpl.targetView);
      lines.push(
        `| ${tpl.favorite ? "★" : ""} | ${escapeMarkdownCell(tpl.label)} | ${getTemplatePurposeLabel(purpose)} | ${tpl.width}×${tpl.height}・${tpl.fps}fps | ${escapeMarkdownCell(tpl.memo)} |`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

export function exportProjectHubCsv(
  projects: readonly DiscoveredProjectFileDto_Serialize[],
  hubMeta: ProjectHubUserMeta,
  templatesState: ProjectHubCustomTemplatesState,
): string {
  const rows = buildExportableProjectLedger(projects, hubMeta);
  const header = [
    "区分",
    "名称",
    "ピン・お気に入り",
    "種別・用途",
    "シリーズ",
    "話数",
    "保存先",
    "解像度",
    "FPS",
    "レイヤー数",
    "クリップ数",
    "タグ・メモ",
    "更新日時",
  ]
    .map(escapeCsvCell)
    .join(",");

  const bodyLines: string[] = [header];
  for (const r of rows) {
    bodyLines.push(
      [
        "作品",
        r.title,
        r.pinned ? "あり" : "",
        r.deliverableLabel,
        r.seriesLabel,
        r.episodeLabel,
        r.folderLabel,
        r.resolution,
        r.fps,
        r.layerCount,
        r.clipCount,
        r.tags.join(" / "),
        r.modifiedLabel,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const tpl of templatesState.customTemplates) {
    const purpose = targetViewToPurpose(tpl.targetView);
    bodyLines.push(
      [
        "テンプレート",
        tpl.label,
        tpl.favorite ? "あり" : "",
        getTemplatePurposeLabel(purpose),
        "",
        "",
        "",
        `${tpl.width}×${tpl.height}`,
        tpl.fps,
        "",
        "",
        tpl.memo,
        formatProjectModifiedLabel(tpl.updatedAt),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${bodyLines.join("\r\n")}\r\n`;
}

export function exportProjectHubJson(
  projects: readonly DiscoveredProjectFileDto_Serialize[],
  hubMeta: ProjectHubUserMeta,
  templatesState: ProjectHubCustomTemplatesState,
  options?: { readonly nowIso?: string },
): string {
  const payload: ProjectHubSharePayload = {
    schema: PROJECT_HUB_SHARE_SCHEMA,
    version: PROJECT_HUB_SHARE_VERSION,
    exportedAt: options?.nowIso ?? new Date().toISOString(),
    templates: templatesState.customTemplates.map((tpl) => ({
      label: tpl.label,
      memo: tpl.memo,
      defaultTitle: tpl.defaultTitle,
      width: tpl.width,
      height: tpl.height,
      fps: tpl.fps,
      purpose: targetViewToPurpose(tpl.targetView),
      favorite: tpl.favorite,
    })),
    projects: buildExportableProjectLedger(projects, hubMeta),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function exportProjectHubByFormat(
  format: ProjectHubShareFormat,
  projects: readonly DiscoveredProjectFileDto_Serialize[],
  hubMeta: ProjectHubUserMeta,
  templatesState: ProjectHubCustomTemplatesState,
  options?: { readonly nowIso?: string },
): string {
  if (format === "markdown") return exportProjectHubMarkdown(projects, hubMeta, templatesState);
  if (format === "csv") return exportProjectHubCsv(projects, hubMeta, templatesState);
  return exportProjectHubJson(projects, hubMeta, templatesState, options);
}

function makeUniqueRenameLabel(baseLabel: string, usedLower: ReadonlySet<string>): string {
  const clean = sanitizeTemplateText(baseLabel, TEMPLATE_LABEL_MAX_LEN - 4) || "取込テンプレート";
  let n = 2;
  let candidate = `${clean} (${n})`;
  while (usedLower.has(candidate.toLowerCase())) {
    n += 1;
    candidate = `${clean} (${n})`;
  }
  return candidate.slice(0, TEMPLATE_LABEL_MAX_LEN);
}

/**
 * Safely imports shared JSON project hub templates with conflict policy,
 * built-in protection, numeric clamping, and control-character sanitization.
 */
export function importProjectHubJson(
  state: ProjectHubCustomTemplatesState,
  rawJson: string,
  policy: ProjectHubImportPolicy,
  options?: { readonly nowIso?: string },
): ProjectHubImportResult {
  const fail = (error: string): ProjectHubImportResult => ({
    ok: false,
    state,
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedCount: 0,
    protectedBuiltInCount: 0,
    sanitizedCount: 0,
    error,
  });

  if (!rawJson.trim()) {
    return fail("読み込む共有 JSON を入力するかファイルを選択してください。");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fail("共有 JSON の形式が正しくないため読み込めませんでした。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("共有データの構造が正しくないため読み込めませんでした。");
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.schema !== PROJECT_HUB_SHARE_SCHEMA || !Array.isArray(rec.templates)) {
    return fail("対応していない共有データ形式です（templates 一覧が見つかりません）。");
  }

  const nowIso = options?.nowIso ?? new Date().toISOString();
  let nextTemplates = [...state.customTemplates];
  const existingIds = new Set(nextTemplates.map((t) => t.id));
  const usedLabelsLower = new Set<string>([
    ...Array.from(BUILTIN_LABEL_MAP.keys()),
    ...nextTemplates.map((t) => t.label.trim().toLowerCase()),
  ]);

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let protectedBuiltInCount = 0;
  let sanitizedCount = 0;

  for (const item of rec.templates) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skippedCount += 1;
      continue;
    }
    const entry = item as Record<string, unknown>;
    const rawLabel = typeof entry.label === "string" ? entry.label : "";
    const label = sanitizeTemplateText(rawLabel, TEMPLATE_LABEL_MAX_LEN);
    if (!label) {
      skippedCount += 1;
      continue;
    }
    if (label !== rawLabel.trim()) sanitizedCount += 1;

    const rawMemo = typeof entry.memo === "string" ? entry.memo : "";
    const memo = sanitizeTemplateText(rawMemo, TEMPLATE_MEMO_MAX_LEN);
    if (memo !== rawMemo.trim()) sanitizedCount += 1;

    const rawTitle = typeof entry.defaultTitle === "string" ? entry.defaultTitle : label;
    const defaultTitle = sanitizeTemplateText(rawTitle, TEMPLATE_DEFAULT_TITLE_MAX_LEN) || label;

    const wRes = parseFiniteIntInRange(entry.width, TEMPLATE_DIMENSION_MIN, TEMPLATE_DIMENSION_MAX);
    const hRes = parseFiniteIntInRange(
      entry.height,
      TEMPLATE_DIMENSION_MIN,
      TEMPLATE_DIMENSION_MAX,
    );
    const fRes = parseFiniteIntInRange(entry.fps, TEMPLATE_FPS_MIN, TEMPLATE_FPS_MAX);
    if (!wRes || !hRes || !fRes) {
      skippedCount += 1;
      continue;
    }
    if (wRes.clamped || hRes.clamped || fRes.clamped) sanitizedCount += 1;

    const purpose: TemplatePurposeKind = isValidPurpose(entry.purpose) ? entry.purpose : "video";
    const { workspace, targetView } = purposeToWorkspaceAndView(purpose);
    const labelKey = label.toLowerCase();

    if (BUILTIN_LABEL_MAP.has(labelKey)) {
      if (policy === "rename") {
        const renamed = makeUniqueRenameLabel(label, usedLabelsLower);
        const id = makeCustomTemplateId(existingIds);
        existingIds.add(id);
        usedLabelsLower.add(renamed.toLowerCase());
        nextTemplates = [
          {
            id,
            label: renamed,
            memo,
            defaultTitle,
            width: wRes.value,
            height: hRes.value,
            fps: fRes.value,
            aspectPresetId: inferAspectPresetId(wRes.value, hRes.value),
            workspace,
            targetView,
            favorite: Boolean(entry.favorite),
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          ...nextTemplates,
        ];
        renamedCount += 1;
      } else {
        protectedBuiltInCount += 1;
        skippedCount += 1;
      }
      continue;
    }

    const matchIdx = nextTemplates.findIndex((t) => t.label.trim().toLowerCase() === labelKey);
    if (matchIdx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const prev = nextTemplates[matchIdx];
        nextTemplates[matchIdx] = {
          ...prev,
          label,
          memo,
          defaultTitle,
          width: wRes.value,
          height: hRes.value,
          fps: fRes.value,
          aspectPresetId: inferAspectPresetId(wRes.value, hRes.value),
          workspace,
          targetView,
          favorite: Boolean(entry.favorite),
          updatedAt: nowIso,
        };
        overwrittenCount += 1;
        continue;
      }
      const renamed = makeUniqueRenameLabel(label, usedLabelsLower);
      const id = makeCustomTemplateId(existingIds);
      existingIds.add(id);
      usedLabelsLower.add(renamed.toLowerCase());
      nextTemplates = [
        {
          id,
          label: renamed,
          memo,
          defaultTitle,
          width: wRes.value,
          height: hRes.value,
          fps: fRes.value,
          aspectPresetId: inferAspectPresetId(wRes.value, hRes.value),
          workspace,
          targetView,
          favorite: Boolean(entry.favorite),
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        ...nextTemplates,
      ];
      renamedCount += 1;
      continue;
    }

    const id = makeCustomTemplateId(existingIds);
    existingIds.add(id);
    usedLabelsLower.add(labelKey);
    nextTemplates = [
      {
        id,
        label,
        memo,
        defaultTitle,
        width: wRes.value,
        height: hRes.value,
        fps: fRes.value,
        aspectPresetId: inferAspectPresetId(wRes.value, hRes.value),
        workspace,
        targetView,
        favorite: Boolean(entry.favorite),
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      ...nextTemplates,
    ];
    addedCount += 1;
  }

  return {
    ok: true,
    state: {
      ...state,
      customTemplates: nextTemplates,
    },
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    protectedBuiltInCount,
    sanitizedCount,
    error: null,
  };
}

const FORBIDDEN_LEAK_PATTERNS: readonly RegExp[] = [
  /\/Users\//,
  /\/home\//,
  /[A-Za-z]:\\/,
  /\bcanonicalPath\b/,
  /\bsourceFolderId\b/,
  /\bsourceFolderPath\b/,
  /\bsharedScopeId\b/,
  /\bseriesId\b/,
  /\bepisodeId\b/,
  /\btpl_custom_/,
  /\bfolder_client_/,
];

export function detectProjectHubLeak(text: string): string[] {
  const hits: string[] = [];
  for (const pat of FORBIDDEN_LEAK_PATTERNS) {
    if (pat.test(text)) hits.push(pat.source);
  }
  return hits;
}
