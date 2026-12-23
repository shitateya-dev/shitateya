import {
  AlertCircle,
  BookOpen,
  Box,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Film,
  FolderPlus,
  Image as ImageIcon,
  Library,
  Music,
  Pencil,
  Pin,
  Plus,
  Redo2,
  RefreshCw,
  Scale,
  Search,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildLibraryMediaUrl } from "../../app/mediaUrl";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type { AssetLibraryEntryDto_Serialize, AssetLibraryKindDto } from "../../generated/bindings";
import {
  buildStyleBibleCitationsForSamples,
  findBibleEntriesBySampleAssetId,
  getWorldBibleScopeLabel,
  useBibleVersionState,
  useShotCastingState,
  useWorldBibleState,
  WORLD_BIBLE_KIND_META,
  type WorldBibleContext,
} from "../bible";
import { AssetComparisonPanel } from "./AssetComparisonPanel";
import { AssetLibraryExchangePanel } from "./AssetLibraryExchangePanel";
import { AssetStyleBiblePanel } from "./AssetStyleBiblePanel";
import { AudioAssetPreviewBar } from "./AudioAssetPreviewBar";
import {
  ASSET_KIND_META,
  type AssetLibraryKindFilter,
  type AssetLibrarySortBy,
  buildAiReferenceHandoffText,
  buildAssetThumbnailDataUri,
  formatCompactGeometryBadge,
  formatFileSizeLabel,
  formatGeometryBounds,
  inferAssetKindFromPath,
} from "./assetLibraryClient";
import {
  type AssetBibleLinkFilter,
  filterEntriesByBibleAndFavorite,
  sortEntriesWithFavoritesFirst,
} from "./assetLibraryExchangeEngine";
import {
  type AssetLibraryRegisterPrefill,
  assetLibraryActions,
  MAX_STYLE_BIBLE_REFERENCES,
  useAssetLibraryState,
} from "./assetLibraryStore";
import { extractTopLibraryTags, filterLibraryEntries } from "./assetLibraryStyleBible";
import { SharedAssetReplacePanel } from "./SharedAssetReplacePanel";
import { StyleConsistencyPanel } from "./StyleConsistencyPanel";

export interface SharedAssetLibraryModalProps {
  open: boolean;
  studio: StudioStateController;
  onClose: () => void;
  onOpenBibleEntry?: (entryId: string) => void;
}

const KIND_TABS: readonly { id: AssetLibraryKindFilter; label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "model3d", label: "3Dモデル" },
  { id: "image", label: "画像" },
  { id: "video", label: "動画" },
  { id: "audio", label: "音声" },
];

const RATING_FILTERS: readonly { value: number; label: string }[] = [
  { value: 0, label: "全評価" },
  { value: 4, label: "★4以上" },
  { value: 5, label: "★5のみ" },
];

const LANGUAGE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "python", label: "Python (trimesh / bpy)" },
  { value: "prompt", label: "AI プロンプトのみ" },
  { value: "blender-python", label: "Blender Python" },
  { value: "openscad", label: "OpenSCAD" },
  { value: "other", label: "その他" },
];

interface EditDraft {
  title: string;
  rating: number;
  tagsText: string;
  styleSummary: string;
  qualityNotes: string;
  language: string;
  prompt: string;
  script: string;
}

interface RegisterDraft {
  sourcePath: string;
  title: string;
  kind: AssetLibraryKindDto;
  rating: number;
  tagsText: string;
  styleSummary: string;
  qualityNotes: string;
  language: string;
  prompt: string;
  script: string;
}

function createEmptyRegisterDraft(): RegisterDraft {
  return {
    sourcePath: "",
    title: "",
    kind: "model3d",
    rating: 5,
    tagsText: "3Dモデル, プロダクト",
    styleSummary: "",
    qualityNotes: "",
    language: "python",
    prompt: "",
    script: "",
  };
}

function mergeRegisterPrefill(prefill: AssetLibraryRegisterPrefill | null): RegisterDraft {
  const base = createEmptyRegisterDraft();
  if (!prefill) return base;
  return {
    ...base,
    sourcePath: prefill.sourcePath,
    title: prefill.title,
    kind: prefill.kind,
    rating: prefill.rating ?? base.rating,
    tagsText: prefill.tagsText ?? base.tagsText,
    styleSummary: prefill.styleSummary ?? base.styleSummary,
    qualityNotes: prefill.qualityNotes ?? base.qualityNotes,
    language: prefill.language ?? base.language,
    prompt: prefill.prompt ?? base.prompt,
    script: prefill.script ?? base.script,
  };
}

function createEditDraft(entry: AssetLibraryEntryDto_Serialize): EditDraft {
  return {
    title: entry.title,
    rating: entry.recipe.rating,
    tagsText: entry.recipe.tags.join(", "),
    styleSummary: entry.recipe.styleSummary,
    qualityNotes: entry.recipe.qualityNotes,
    language: entry.recipe.language ?? (entry.recipe.script ? "python" : "prompt"),
    prompt: entry.recipe.prompt ?? "",
    script: entry.recipe.script ?? "",
  };
}

const UTF8_ENCODER = new TextEncoder();
const MAX_CATALOG_JSON_BYTES = 2 * 1024 * 1024;
const MULTI_LINE_CATALOG_KEYS = new Set(["script", "qualityNotes", "prompt", "styleSummary"]);

function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

function hasControlChar(text: string, allowMultiline: boolean): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowMultiline && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

function validateAssetTextField(
  raw: string,
  fieldLabel: string,
  maxBytes: number,
  options?: { required?: boolean; multiline?: boolean },
): string | null {
  if (hasControlChar(raw, Boolean(options?.multiline))) {
    return `${fieldLabel}に使用できない制御文字が含まれています。`;
  }
  const trimmed = raw.trim();
  if (options?.required && trimmed.length === 0) {
    return `${fieldLabel}を入力してください。`;
  }
  if (utf8ByteLength(trimmed) > maxBytes) {
    return `${fieldLabel}は UTF-8 で ${maxBytes} バイト以内で入力してください。`;
  }
  return null;
}

function validateDecodedCatalogJson(value: unknown, keyName?: string): string | null {
  if (typeof value === "string") {
    const isMultiline = keyName !== undefined && MULTI_LINE_CATALOG_KEYS.has(keyName);
    if (hasControlChar(value, isMultiline)) {
      return `取り込み JSON の「${keyName ?? "値"}」に使用できない制御文字が含まれています。`;
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = validateDecodedCatalogJson(item, keyName);
      if (err) return err;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const err = validateDecodedCatalogJson(v, k);
      if (err) return err;
    }
  }
  return null;
}

function isSelectElementFocused(): boolean {
  return typeof document !== "undefined" && document.activeElement?.tagName === "SELECT";
}

function withOccurrenceKeys(items: readonly string[]): Array<{ value: string; key: string }> {
  const counts = new Map<string, number>();
  return items.map((value) => {
    const next = (counts.get(value) ?? 0) + 1;
    counts.set(value, next);
    return { value, key: `${value}__${next}` };
  });
}

function parseCommaTags(raw: string): string[] {
  return raw
    .split(/[,、\n]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function formatShortDateJa(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}/${m}/${d}`;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for non-secure or headless contexts
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    try {
      textarea.select();
      return document.execCommand("copy");
    } finally {
      textarea.parentNode?.removeChild(textarea);
    }
  } catch {
    return false;
  }
}

function KindIcon({
  kind,
  className = "h-3 w-3",
}: {
  kind: AssetLibraryKindDto;
  className?: string;
}) {
  switch (kind) {
    case "model3d":
      return <Box className={className} strokeWidth={1.7} />;
    case "video":
      return <Film className={className} strokeWidth={1.7} />;
    case "audio":
      return <Music className={className} strokeWidth={1.7} />;
    default:
      return <ImageIcon className={className} strokeWidth={1.7} />;
  }
}

export function SharedAssetLibraryModal({
  open,
  studio,
  onClose,
  onOpenBibleEntry,
}: SharedAssetLibraryModalProps) {
  const state = useAssetLibraryState();
  const bibleState = useWorldBibleState();
  const bibleVersionState = useBibleVersionState();
  const shotCastingState = useShotCastingState();
  const [editing, setEditing] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  const backdropMouseDownRef = useRef(false);
  const escapeLatchRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const actionBusyRef = useRef(false);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copiedMode, setCopiedMode] = useState<"handoff" | "script" | "bible" | null>(null);
  const [registerDraft, setRegisterDraft] = useState<RegisterDraft>(() =>
    mergeRegisterPrefill(state.pendingRegisterPrefill),
  );
  const [fallbackThumbIds, setFallbackThumbIds] = useState<Record<string, true>>({});
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [bulkTagInput, setBulkTagInput] = useState("");
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [searchWarning, setSearchWarning] = useState<string | null>(null);
  const [formValidationError, setFormValidationError] = useState<string | null>(null);
  const [editValidationError, setEditValidationError] = useState<string | null>(null);
  const [bulkTagError, setBulkTagError] = useState<string | null>(null);
  const inspectorScrollRef = useRef<HTMLDivElement>(null);

  const clearCopiedTimer = useCallback(() => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearCopiedTimer();
    };
  }, [clearCopiedTimer]);

  useEffect(() => {
    if (!open || !state.pendingRegisterPrefill) return;
    setEditing(false);
    setEditDraft(null);
    setEditValidationError(null);
    setFormValidationError(null);
    setConfirmDeleteId(null);
    setRegisterDraft(mergeRegisterPrefill(state.pendingRegisterPrefill));
    assetLibraryActions.clearPendingRegisterPrefill();
  }, [open, state.pendingRegisterPrefill]);

  useEffect(() => {
    if (!open) {
      escapeLatchRef.current = false;
      clearCopiedTimer();
      setCopiedMode(null);
      setSearchWarning(null);
      setFormValidationError(null);
      setEditValidationError(null);
      setBulkTagError(null);
      return;
    }
    if (!state.initialized) {
      void assetLibraryActions.loadEntries();
    }
  }, [open, state.initialized, clearCopiedTimer]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const exchangeOpenRef = useRef(exchangeOpen);
  exchangeOpenRef.current = exchangeOpen;
  const confirmDeleteIdRef = useRef(confirmDeleteId);
  confirmDeleteIdRef.current = confirmDeleteId;
  const confirmBatchDeleteRef = useRef(confirmBatchDelete);
  confirmBatchDeleteRef.current = confirmBatchDelete;
  const registerFormOpenRef = useRef(state.registerFormOpen);
  registerFormOpenRef.current = state.registerFormOpen;
  const stateMutatingRef = useRef(state.mutating);
  stateMutatingRef.current = state.mutating;
  const mutatingRef = useRef(state.mutating || actionBusyRef.current);
  mutatingRef.current = state.mutating || actionBusyRef.current;

  const isBusySync = useCallback(
    () => stateMutatingRef.current || actionBusyRef.current || mutatingRef.current,
    [],
  );
  const setActionBusySync = useCallback((next: boolean) => {
    actionBusyRef.current = next;
    mutatingRef.current = stateMutatingRef.current || next;
  }, []);

  const backdropGuardRef = useRef<ReturnType<typeof createDualBackdropCloseGuard> | null>(null);
  if (!backdropGuardRef.current) {
    backdropGuardRef.current = createDualBackdropCloseGuard({
      isBusy: () => isBusySync(),
      onClose: () => onCloseRef.current(),
      onInvalidateMouseRef: () => {
        backdropMouseDownRef.current = false;
      },
    });
  }

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        escapeLatchRef.current = false;
      }
    };
    const handleBlur = () => {
      escapeLatchRef.current = false;
      backdropMouseDownRef.current = false;
      backdropGuardRef.current?.reset();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        escapeLatchRef.current = false;
      }
    };
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", handleBlur);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      escapeLatchRef.current = false;
      backdropGuardRef.current?.reset();
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", handleBlur);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (isBusySync()) return;
      if (isSelectElementFocused()) return;
      if (escapeLatchRef.current) return;
      escapeLatchRef.current = true;
      if (confirmDeleteIdRef.current !== null) {
        setConfirmDeleteId(null);
        return;
      }
      if (confirmBatchDeleteRef.current) {
        setConfirmBatchDelete(false);
        return;
      }
      if (exchangeOpenRef.current) {
        setExchangeOpen(false);
        return;
      }
      if (editingRef.current) {
        setEditing(false);
        setEditDraft(null);
        setEditValidationError(null);
        return;
      }
      if (registerFormOpenRef.current) {
        setFormValidationError(null);
        assetLibraryActions.setRegisterFormOpen(false);
        return;
      }
      if (blurFocusedTextEntryInModal(modalRef.current)) return;
      onCloseRef.current();
    });
  }, [open, isBusySync]);

  const favoriteIdSet = useMemo(() => new Set(state.favoriteEntryIds), [state.favoriteEntryIds]);

  const bibleLinkedIdSet = useMemo(() => {
    const linked = new Set<string>();
    for (const entry of state.entries) {
      if (findBibleEntriesBySampleAssetId(bibleState.entries, entry.id).length > 0) {
        linked.add(entry.id);
      }
    }
    return linked;
  }, [state.entries, bibleState.entries]);

  const filteredEntries = useMemo(() => {
    const baseFiltered = filterLibraryEntries(state.entries, {
      text: state.searchText,
      kind: state.kindFilter,
      tag: state.selectedTag,
      selectedTags: state.selectedTags,
      minRating: state.minRating,
      onlyWithScript: state.onlyWithScript,
      sortBy: state.sortBy,
    });
    const extraFiltered = filterEntriesByBibleAndFavorite(baseFiltered, {
      onlyFavorites: state.onlyFavorites,
      favoriteIdSet,
      bibleLinkFilter: state.bibleLinkFilter,
      bibleLinkedIdSet,
    });
    return sortEntriesWithFavoritesFirst(extraFiltered, favoriteIdSet);
  }, [
    state.entries,
    state.kindFilter,
    state.minRating,
    state.onlyWithScript,
    state.onlyFavorites,
    state.bibleLinkFilter,
    state.searchText,
    state.selectedTag,
    state.selectedTags,
    state.sortBy,
    favoriteIdSet,
    bibleLinkedIdSet,
  ]);

  const kindCounts = useMemo(() => {
    const counts: Record<AssetLibraryKindFilter, number> = {
      all: state.entries.length,
      model3d: 0,
      image: 0,
      video: 0,
      audio: 0,
    };
    for (const entry of state.entries) {
      counts[entry.kind] += 1;
    }
    return counts;
  }, [state.entries]);

  const tagCounts = useMemo(() => extractTopLibraryTags(state.entries, 12), [state.entries]);

  const selectedTagKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const tag of state.selectedTags) {
      const k = tag.trim().toLowerCase();
      if (k) set.add(k);
    }
    if (state.selectedTag?.trim()) {
      set.add(state.selectedTag.trim().toLowerCase());
    }
    return set;
  }, [state.selectedTag, state.selectedTags]);

  const pickedEntries = useMemo(() => {
    const byId = new Map(state.entries.map((entry) => [entry.id, entry]));
    const resolved: AssetLibraryEntryDto_Serialize[] = [];
    for (const id of state.pickedEntryIds) {
      const found = byId.get(id);
      if (found) resolved.push(found);
    }
    return resolved;
  }, [state.entries, state.pickedEntryIds]);

  const activeBibleContext: WorldBibleContext = useMemo(
    () => ({
      projectId: studio.project?.id ?? null,
      projectTitle: studio.project?.name ?? null,
      seriesId: studio.project?.productionContext?.seriesId ?? null,
      seriesTitle: studio.project?.productionContext?.seriesTitle ?? null,
      sharedScopeId: studio.project?.productionContext?.sharedScopeId,
    }),
    [
      studio.project?.id,
      studio.project?.name,
      studio.project?.productionContext?.seriesId,
      studio.project?.productionContext?.seriesTitle,
      studio.project?.productionContext?.sharedScopeId,
    ],
  );

  const pickedWorldBibleCitations = useMemo(
    () =>
      buildStyleBibleCitationsForSamples(
        bibleState.entries,
        pickedEntries.map((entry) => entry.id),
        activeBibleContext,
      ),
    [activeBibleContext, bibleState.entries, pickedEntries],
  );

  const pickedOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    pickedEntries.forEach((entry, idx) => {
      map.set(entry.id, idx + 1);
    });
    return map;
  }, [pickedEntries]);

  const selectedEntry = useMemo(() => {
    if (state.selectedEntryId) {
      const exact =
        filteredEntries.find((item) => item.id === state.selectedEntryId) ??
        state.entries.find((item) => item.id === state.selectedEntryId);
      if (exact) return exact;
    }
    return filteredEntries[0] ?? state.entries[0] ?? null;
  }, [filteredEntries, state.entries, state.selectedEntryId]);

  const activeSelectedId = selectedEntry?.id ?? null;

  useEffect(() => {
    if (!open || !activeSelectedId) return;
    if (inspectorScrollRef.current) {
      inspectorScrollRef.current.scrollTop = 0;
    }
  }, [activeSelectedId, open]);

  const activeFiltersCount =
    (state.searchText.trim() ? 1 : 0) +
    (state.kindFilter !== "all" ? 1 : 0) +
    selectedTagKeySet.size +
    (state.minRating > 0 ? 1 : 0) +
    (state.onlyWithScript ? 1 : 0) +
    (state.onlyFavorites ? 1 : 0) +
    (state.bibleLinkFilter !== "all" ? 1 : 0);

  const isWideInspector = !state.registerFormOpen && state.inspectorMode !== "detail";
  const isConsistencyInspector =
    !state.registerFormOpen &&
    (state.inspectorMode === "style_consistency" || state.inspectorMode === "replace");

  if (!open) {
    return null;
  }

  const client = assetLibraryActions.getClient();
  const projectName = studio.project?.name?.trim() || "現在の作品";
  const projectId = studio.project?.id ?? "browser_project";

  const resolveThumbSrc = (entry: AssetLibraryEntryDto_Serialize): string => {
    if (fallbackThumbIds[entry.id]) {
      return buildAssetThumbnailDataUri(entry);
    }
    return client.resolveThumbnailUrl(entry);
  };

  const handleOpenRegisterForm = () => {
    setEditing(false);
    setEditDraft(null);
    setConfirmDeleteId(null);
    const firstPool = studio.mediaPool[0];
    if (firstPool) {
      const inferredKind =
        firstPool.kind === "model3d"
          ? "model3d"
          : firstPool.kind === "video"
            ? "video"
            : firstPool.kind === "audio"
              ? "audio"
              : "image";
      setRegisterDraft({
        ...createEmptyRegisterDraft(),
        sourcePath: firstPool.sourcePath,
        title: firstPool.name.replace(/\.[^.]+$/, ""),
        kind: inferredKind,
        tagsText: `${ASSET_KIND_META[inferredKind].labelJa}, 再利用`,
      });
    } else {
      setRegisterDraft(createEmptyRegisterDraft());
    }
    assetLibraryActions.setRegisterFormOpen(true);
  };

  const handlePickProjectPoolItem = (poolItemId: string) => {
    const found = studio.mediaPool.find((item) => item.id === poolItemId);
    if (!found) return;
    const mappedKind: AssetLibraryKindDto =
      found.kind === "model3d"
        ? "model3d"
        : found.kind === "video"
          ? "video"
          : found.kind === "audio"
            ? "audio"
            : "image";
    setRegisterDraft((prev) => ({
      ...prev,
      sourcePath: found.sourcePath,
      title: prev.title.trim() ? prev.title : found.name.replace(/\.[^.]+$/, ""),
      kind: mappedKind,
    }));
  };

  const handleRegisterSubmit = async () => {
    if (isBusySync()) return;
    const err =
      validateAssetTextField(registerDraft.sourcePath, "素材パス", 1024, { required: true }) ??
      validateAssetTextField(registerDraft.title, "タイトル", 240, { required: true }) ??
      validateAssetTextField(registerDraft.tagsText, "タグ", 512) ??
      validateAssetTextField(registerDraft.styleSummary, "テイスト要約", 1000, {
        multiline: true,
      }) ??
      validateAssetTextField(registerDraft.qualityNotes, "品質メモ", 4000, {
        multiline: true,
      }) ??
      validateAssetTextField(registerDraft.prompt, "AI プロンプト控え", 8000, {
        multiline: true,
      }) ??
      validateAssetTextField(registerDraft.script, "生成スクリプト", 64000, {
        multiline: true,
      });
    if (err) {
      setFormValidationError(err);
      assetLibraryActions.setStatusBanner({ tone: "error", message: err });
      return;
    }
    setFormValidationError(null);
    setActionBusySync(true);
    try {
      await assetLibraryActions.saveEntry({
        sourcePath: registerDraft.sourcePath.trim(),
        title: registerDraft.title.trim(),
        kind: registerDraft.kind,
        language: registerDraft.language.trim() || null,
        script: registerDraft.script.trim() ? registerDraft.script : null,
        prompt: registerDraft.prompt.trim() || null,
        qualityNotes: registerDraft.qualityNotes.trim(),
        styleSummary: registerDraft.styleSummary.trim(),
        tags: parseCommaTags(registerDraft.tagsText),
        rating: registerDraft.rating,
        sourceProject: projectName,
      });
    } finally {
      setActionBusySync(false);
    }
  };

  const handleStartEditing = (entry: AssetLibraryEntryDto_Serialize) => {
    setConfirmDeleteId(null);
    setEditValidationError(null);
    setEditDraft(createEditDraft(entry));
    setEditing(true);
  };

  const handleSaveEdit = async () => {
    if (!selectedEntry || !editDraft || isBusySync()) return;
    const err =
      validateAssetTextField(editDraft.title, "タイトル", 240, { required: true }) ??
      validateAssetTextField(editDraft.styleSummary, "テイスト要約", 1000, {
        multiline: true,
      }) ??
      validateAssetTextField(editDraft.qualityNotes, "品質メモ", 4000, {
        multiline: true,
      }) ??
      validateAssetTextField(editDraft.tagsText, "タグ", 512) ??
      validateAssetTextField(editDraft.prompt, "AI プロンプト控え", 8000, {
        multiline: true,
      }) ??
      validateAssetTextField(editDraft.script, "生成スクリプト", 64000, {
        multiline: true,
      });
    if (err) {
      setEditValidationError(err);
      assetLibraryActions.setStatusBanner({ tone: "error", message: err });
      return;
    }
    setEditValidationError(null);
    setActionBusySync(true);
    try {
      const updated = await assetLibraryActions.updateEntry({
        entryId: selectedEntry.id,
        title: editDraft.title.trim(),
        rating: editDraft.rating,
        tags: parseCommaTags(editDraft.tagsText),
        styleSummary: editDraft.styleSummary,
        qualityNotes: editDraft.qualityNotes,
        language: editDraft.language,
        prompt: editDraft.prompt,
        script: editDraft.script,
      });
      if (updated && mountedRef.current) {
        setEditing(false);
        setEditDraft(null);
      }
    } finally {
      setActionBusySync(false);
    }
  };

  const scheduleCopiedReset = (mode: "handoff" | "script" | "bible") => {
    clearCopiedTimer();
    setCopiedMode(mode);
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      if (mountedRef.current) {
        setCopiedMode((cur) => (cur === mode ? null : cur));
      }
    }, 2200);
  };

  const handleCopyHandoff = async (entry: AssetLibraryEntryDto_Serialize) => {
    const text = buildAiReferenceHandoffText(entry);
    const ok = await copyTextSafe(text);
    if (!mountedRef.current) return;
    if (!ok) {
      clearCopiedTimer();
      setCopiedMode(null);
      assetLibraryActions.setStatusBanner({
        tone: "error",
        message: "クリップボードへのコピーに失敗しました。",
      });
      return;
    }
    scheduleCopiedReset("handoff");
    assetLibraryActions.setStatusBanner({
      tone: "success",
      message: `「${entry.title}」の AI 再現レシピ一式をクリップボードへコピーしました`,
    });
  };

  const handleCopyScriptOnly = async (entry: AssetLibraryEntryDto_Serialize) => {
    if (!entry.recipe.script) return;
    const ok = await copyTextSafe(entry.recipe.script);
    if (!mountedRef.current) return;
    if (!ok) {
      clearCopiedTimer();
      setCopiedMode(null);
      assetLibraryActions.setStatusBanner({
        tone: "error",
        message: "生成スクリプトのコピーに失敗しました。",
      });
      return;
    }
    scheduleCopiedReset("script");
    assetLibraryActions.setStatusBanner({
      tone: "success",
      message: `「${entry.title}」の生成スクリプトをコピーしました`,
    });
  };

  const handleCopyStyleBible = async (markdown: string, referenceCount: number) => {
    const ok = await copyTextSafe(markdown);
    if (!mountedRef.current) return;
    if (!ok) {
      clearCopiedTimer();
      setCopiedMode(null);
      assetLibraryActions.setStatusBanner({
        tone: "error",
        message: "統一スタイルバイブルのコピーに失敗しました。",
      });
      return;
    }
    scheduleCopiedReset("bible");
    assetLibraryActions.setStatusBanner({
      tone: "success",
      message: `${referenceCount} 件のお手本素材から作成した統一スタイルバイブルをクリップボードへコピーしました`,
    });
  };

  const handleThumbError = (entryId: string) => {
    setFallbackThumbIds((prev) => (prev[entryId] ? prev : { ...prev, [entryId]: true }));
  };

  const handleSelectCard = (entryId: string) => {
    setEditing(false);
    setEditDraft(null);
    setConfirmDeleteId(null);
    assetLibraryActions.selectEntry(entryId);
  };

  const handleQuickPickVisible = (count: number) => {
    const source = filteredEntries.length >= 2 ? filteredEntries : state.entries;
    assetLibraryActions.setPickedEntries(source.slice(0, count).map((item) => item.id));
  };

  const handleImportToCurrentProject = async (entry: AssetLibraryEntryDto_Serialize) => {
    if (isBusySync()) return;
    setActionBusySync(true);
    try {
      const result = await assetLibraryActions.importEntryToProject({
        projectId,
        projectName,
        entryId: entry.id,
      });
      if (!result) return;

      if (result.snapshot && studio.syncProjectSnapshot) {
        studio.syncProjectSnapshot(
          result.snapshot,
          `共有ライブラリーから「${result.entry.title}」を取り込みました`,
        );
      } else {
        await studio.addMediaAssetsFromPaths([result.importedPath]);
      }
    } finally {
      setActionBusySync(false);
    }
  };

  const handleBatchImportToCurrentProject = async (
    entriesToImport: readonly AssetLibraryEntryDto_Serialize[],
  ) => {
    if (entriesToImport.length < 2 || isBusySync()) return;
    setActionBusySync(true);
    try {
      const batch = await assetLibraryActions.importEntriesToProject({
        projectId,
        projectName,
        entryIds: entriesToImport.map((item) => item.id),
      });
      if (batch.succeeded.length === 0) return;

      const latestWithSnapshot = [...batch.succeeded].reverse().find((res) => res.snapshot);
      if (latestWithSnapshot?.snapshot && studio.syncProjectSnapshot) {
        studio.syncProjectSnapshot(
          latestWithSnapshot.snapshot,
          `共有ライブラリーから ${batch.succeeded.length} 件を取り込みました`,
        );
      } else {
        await studio.addMediaAssetsFromPaths(batch.succeeded.map((res) => res.importedPath));
      }
    } finally {
      setActionBusySync(false);
    }
  };

  const handleConfirmDelete = async (entryId: string) => {
    if (isBusySync()) return;
    setActionBusySync(true);
    try {
      const ok = await assetLibraryActions.deleteEntry(entryId);
      if (ok && mountedRef.current) {
        setConfirmDeleteId(null);
        setEditing(false);
        setEditDraft(null);
      }
    } finally {
      setActionBusySync(false);
    }
  };

  const handleImportCatalogJsonSafe = async (
    rawJson: string,
    mode: Parameters<typeof assetLibraryActions.importCatalogPack>[1],
  ) => {
    if (isBusySync()) return;
    if (!rawJson.trim()) {
      assetLibraryActions.setStatusBanner({
        tone: "error",
        message: "取り込む JSON カタログを入力してください。",
      });
      return;
    }
    if (utf8ByteLength(rawJson) > MAX_CATALOG_JSON_BYTES) {
      assetLibraryActions.setStatusBanner({
        tone: "error",
        message: "JSON カタログが大きすぎます（上限 2MB）。",
      });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      assetLibraryActions.setStatusBanner({
        tone: "error",
        message: "JSON カタログの形式が正しくありません。",
      });
      return;
    }
    const validationErr = validateDecodedCatalogJson(parsed);
    if (validationErr) {
      assetLibraryActions.setStatusBanner({ tone: "error", message: validationErr });
      return;
    }
    setActionBusySync(true);
    try {
      await assetLibraryActions.importCatalogPack(rawJson, mode);
    } finally {
      setActionBusySync(false);
    }
  };

  const handleUndoLibrary = async () => {
    if (isBusySync() || state.historyPast.length === 0) return;
    setActionBusySync(true);
    try {
      await assetLibraryActions.undoLibraryHistory();
    } finally {
      setActionBusySync(false);
    }
  };

  const handleRedoLibrary = async () => {
    if (isBusySync() || state.historyFuture.length === 0) return;
    setActionBusySync(true);
    try {
      await assetLibraryActions.redoLibraryHistory();
    } finally {
      setActionBusySync(false);
    }
  };

  return (
    <div
      ref={modalRef}
      data-testid="asset-library-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="共有素材ライブラリー"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 p-3 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        backdropMouseDownRef.current =
          event.button === 0 && event.target === event.currentTarget && !state.mutating;
        backdropGuardRef.current?.mouseDown({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onMouseUp={(event) => {
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (
          startedOnBackdrop &&
          event.button === 0 &&
          event.target === event.currentTarget &&
          !state.mutating
        ) {
          backdropGuardRef.current?.mouseUp({
            button: event.button,
            isBackdropTarget: event.target === event.currentTarget,
          });
        } else {
          backdropGuardRef.current?.reset();
        }
      }}
      onPointerDown={(event) => {
        backdropGuardRef.current?.pointerDown({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerUp={(event) => {
        backdropGuardRef.current?.pointerUp({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerCancel={(event) => {
        backdropMouseDownRef.current = false;
        backdropGuardRef.current?.pointerCancel(event.pointerId);
      }}
    >
      <div
        data-testid="asset-library-modal"
        className="flex h-[min(688px,calc(100vh-24px))] w-[min(1240px,calc(100vw-24px))] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl xl:h-[min(860px,calc(100vh-44px))] xl:w-[min(1420px,calc(100vw-44px))]"
      >
        {/* Top Modal Header */}
        <div className="flex min-h-[44px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 sm:px-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] border border-[var(--accent-focus)]/40 bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]">
              <Library className="h-3.5 w-3.5" strokeWidth={1.8} />
            </div>
            <h2 className="shrink-0 whitespace-nowrap text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
              共有素材ライブラリー
            </h2>
            <span className="hidden shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] sm:inline">
              作品横断 · AI レシピ対応
            </span>
            <span
              data-testid="asset-library-total-count"
              className="shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              全 {state.entries.length} 件
            </span>
            <span className="hidden shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] md:inline">
              {state.clientMode === "tauri" ? "Tauri ローカル共有庫" : "ブラウザプレビュー保存"}
            </span>
          </div>

          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                data-testid="asset-library-undo-btn"
                disabled={state.mutating || state.historyPast.length === 0}
                onClick={() => void handleUndoLibrary()}
                title={
                  state.historyPast.length > 0
                    ? `元に戻す: ${state.historyPast[state.historyPast.length - 1].label}`
                    : "元に戻せる操作はありません"
                }
                aria-label="共有ライブラリーの操作を元に戻す"
                className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-3.5 w-3.5" strokeWidth={1.8} />
              </button>
              <button
                type="button"
                data-testid="asset-library-redo-btn"
                disabled={state.mutating || state.historyFuture.length === 0}
                onClick={() => void handleRedoLibrary()}
                title={
                  state.historyFuture.length > 0
                    ? `やり直す: ${state.historyFuture[0].label}`
                    : "やり直せる操作はありません"
                }
                aria-label="共有ライブラリーの操作をやり直す"
                className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-3.5 w-3.5" strokeWidth={1.8} />
              </button>
            </div>
            <button
              type="button"
              data-testid="asset-library-exchange-toggle-btn"
              aria-pressed={exchangeOpen}
              onClick={() => setExchangeOpen((prev) => !prev)}
              className={`flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border px-2 text-[11px] font-medium transition-colors ${
                exchangeOpen
                  ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <FileSpreadsheet className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
              <span>台帳入出力</span>
            </button>
            <button
              type="button"
              data-testid="asset-library-open-register-btn"
              onClick={handleOpenRegisterForm}
              className="flex h-[28px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-focus)]/25"
            >
              <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={2} />
              <span>現在の作品素材を登録</span>
            </button>
            <button
              type="button"
              data-testid="asset-library-refresh-btn"
              onClick={() => void assetLibraryActions.loadEntries()}
              title="ライブラリー一覧を再読込"
              aria-label="再読込"
              className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${state.loading ? "animate-spin" : ""}`}
                strokeWidth={1.7}
              />
            </button>
            <button
              type="button"
              data-testid="asset-library-close-btn"
              disabled={state.mutating}
              onClick={() => {
                if (!isBusySync()) onClose();
              }}
              aria-label="共有素材ライブラリーを閉じる"
              className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
          </div>
        </div>

        {/* Status Banner */}
        {state.statusBanner && (
          <div
            role={state.statusBanner.tone === "error" ? "alert" : "status"}
            aria-live={state.statusBanner.tone === "error" ? "assertive" : "polite"}
            data-testid="asset-library-status-banner"
            className={`flex shrink-0 items-center justify-between gap-2 border-b px-3.5 py-1.5 text-[11px] ${
              state.statusBanner.tone === "success"
                ? "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
                : state.statusBanner.tone === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] text-[var(--tone-blue-fg)]"
            }`}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {state.statusBanner.tone === "error" ? (
                <AlertCircle className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              ) : (
                <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              )}
              <span className="min-w-0 break-words font-medium">{state.statusBanner.message}</span>
            </div>
            <button
              type="button"
              onClick={() => assetLibraryActions.clearStatusBanner()}
              aria-label="通知を閉じる"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Main 2-Pane Body (stacks vertically on narrow screens) */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
          {/* Left Pane: Search, Filters & Visual Card Grid */}
          <section
            aria-label="共有素材一覧"
            className="flex min-h-[180px] min-w-0 flex-1 flex-col overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-canvas)] lg:border-b-0 lg:border-r"
          >
            {/* Search & Kind Tabs */}
            <div className="shrink-0 space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 sm:p-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-0 flex-1 basis-[180px]">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                    strokeWidth={1.7}
                  />
                  <input
                    type="text"
                    data-testid="asset-library-search-input"
                    value={state.searchText}
                    onChange={(event) => {
                      const nextVal = event.target.value;
                      assetLibraryActions.setSearchText(nextVal);
                      setSearchWarning(
                        hasControlChar(nextVal, false)
                          ? "検索語に使用できない制御文字が含まれています。"
                          : utf8ByteLength(nextVal) > 240
                            ? "検索語は UTF-8 で 240 バイト以内を目安に入力してください。"
                            : null,
                      );
                    }}
                    placeholder="タイトル・タグ・品質メモ・プロンプトで検索"
                    className="h-[30px] w-full min-w-0 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  {state.searchText && (
                    <button
                      type="button"
                      aria-label="検索語をクリア"
                      onClick={() => {
                        assetLibraryActions.setSearchText("");
                        setSearchWarning(null);
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <select
                  aria-label="並び順"
                  data-testid="asset-library-sort-select"
                  value={state.sortBy}
                  onChange={(event) =>
                    assetLibraryActions.setSortBy(event.target.value as AssetLibrarySortBy)
                  }
                  className="h-[30px] max-w-full shrink-0 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                >
                  <option value="updated_desc">更新が新しい順</option>
                  <option value="rating_desc">評価が高い順</option>
                  <option value="usage_desc">利用回数が多い順</option>
                  <option value="title_asc">タイトル順</option>
                </select>
              </div>
              {searchWarning && (
                <p
                  role="alert"
                  aria-live="assertive"
                  data-testid="asset-library-search-warning"
                  className="flex items-center gap-1 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  <span>{searchWarning}</span>
                </p>
              )}

              {/* Kind Filter Tabs + Star Rating Filter */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label="素材種別フィルタ"
                  className="flex max-w-full flex-wrap items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
                >
                  {KIND_TABS.map((tab) => {
                    const active = state.kindFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`asset-library-kind-${tab.id}`}
                        onClick={() => assetLibraryActions.setKindFilter(tab.id)}
                        className={`flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] px-2 text-[11px] font-medium transition-colors ${
                          active
                            ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <span>{tab.label}</span>
                        <span className="text-[10px] tabular-nums">{kindCounts[tab.id]}</span>
                      </button>
                    );
                  })}
                </div>

                <div
                  data-testid="asset-library-quick-filters"
                  className="flex flex-wrap items-center gap-1"
                >
                  {RATING_FILTERS.map((opt) => {
                    const active = state.minRating === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        data-testid={`asset-library-rating-${opt.value}`}
                        onClick={() => assetLibraryActions.setMinRating(opt.value)}
                        className={`h-[24px] shrink-0 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                          active
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-pressed={state.onlyWithScript}
                    data-testid="asset-library-filter-script-only"
                    onClick={() => assetLibraryActions.setOnlyWithScript(!state.onlyWithScript)}
                    className={`flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                      state.onlyWithScript
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Code2 className="h-3 w-3 shrink-0" />
                    <span>スクリプト付き</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={state.onlyFavorites}
                    data-testid="asset-library-filter-favorites-only"
                    onClick={() => assetLibraryActions.setOnlyFavorites(!state.onlyFavorites)}
                    className={`flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                      state.onlyFavorites
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Pin className="h-3 w-3 shrink-0" />
                    <span>お気に入り固定 ({favoriteIdSet.size})</span>
                  </button>
                  <select
                    aria-label="設定資料紐付け絞り込み"
                    data-testid="asset-library-filter-bible-link"
                    value={state.bibleLinkFilter}
                    onChange={(event) =>
                      assetLibraryActions.setBibleLinkFilter(
                        event.target.value as AssetBibleLinkFilter,
                      )
                    }
                    className="h-[24px] shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    <option value="all">設定紐付け: すべて</option>
                    <option value="linked">設定資料に紐付け済 ({bibleLinkedIdSet.size})</option>
                    <option value="unlinked">
                      設定資料に未紐付け (
                      {Math.max(0, state.entries.length - bibleLinkedIdSet.size)})
                    </option>
                  </select>
                  {filteredEntries.length > 0 && (
                    <button
                      type="button"
                      data-testid="asset-library-select-all-btn"
                      onClick={() =>
                        assetLibraryActions.selectAllVisibleEntries(
                          filteredEntries.map((item) => item.id),
                        )
                      }
                      className="h-[24px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      表示中を全選択
                    </button>
                  )}
                  {activeFiltersCount > 0 && (
                    <button
                      type="button"
                      data-testid="asset-library-clear-filters-btn"
                      onClick={() => assetLibraryActions.clearFilters()}
                      className="h-[24px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      条件クリア
                    </button>
                  )}
                </div>
              </div>

              {/* Tag Filter Chips (Multi-Select Quick Chips) */}
              {tagCounts.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Tag className="h-3 w-3 shrink-0 text-[var(--text-muted)]" strokeWidth={1.7} />
                  {tagCounts.map(({ tag, count }) => {
                    const active = selectedTagKeySet.has(tag.trim().toLowerCase());
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={active}
                        data-testid={`asset-library-tag-${tag}`}
                        onClick={() => assetLibraryActions.toggleTagFilter(tag)}
                        className={`flex h-[21px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[10px] transition-colors ${
                          active
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <span>#{tag}</span>
                        <span className="tabular-nums">{count}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {exchangeOpen && (
              <AssetLibraryExchangePanel
                visibleEntries={filteredEntries}
                allEntries={state.entries}
                favoriteIdSet={favoriteIdSet}
                bibleLinkedIdSet={bibleLinkedIdSet}
                mutating={state.mutating}
                onClose={() => setExchangeOpen(false)}
                onImportCatalogJson={handleImportCatalogJsonSafe}
              />
            )}

            {/* Visual Grid */}
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {filteredEntries.length === 0 ? (
                <div
                  data-testid="asset-library-empty-state"
                  className="flex h-full min-h-[200px] flex-col items-center justify-center rounded-[6px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)]/60 p-6 text-center"
                >
                  <Library className="mb-2.5 h-8 w-8 text-[var(--text-muted)]" strokeWidth={1.4} />
                  <p className="text-[13px] font-medium text-[var(--text-primary)]">
                    条件に一致する共有素材が見つかりません
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                    検索キーワードや種別・タグの絞り込みを変更するか、現在の作品素材を新しく登録してください。
                  </p>
                  {activeFiltersCount > 0 && (
                    <button
                      type="button"
                      onClick={() => assetLibraryActions.clearFilters()}
                      className="mt-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      絞り込みをすべて解除
                    </button>
                  )}
                </div>
              ) : (
                <div
                  data-testid="asset-library-grid"
                  className={`grid grid-cols-1 gap-2.5 sm:grid-cols-2 ${isWideInspector ? "" : "xl:grid-cols-3"}`}
                >
                  {filteredEntries.map((entry) => {
                    const isSelected =
                      !state.registerFormOpen &&
                      state.inspectorMode === "detail" &&
                      selectedEntry?.id === entry.id;
                    const pickOrder = pickedOrderMap.get(entry.id) ?? null;
                    const isPicked = pickOrder !== null;
                    const isFavorite = favoriteIdSet.has(entry.id);
                    const isBibleLinked = bibleLinkedIdSet.has(entry.id);
                    const kindMeta = ASSET_KIND_META[entry.kind];
                    const geoBadge = formatCompactGeometryBadge(entry.geometry);
                    return (
                      <div
                        key={entry.id}
                        data-testid={`asset-library-card-${entry.id}`}
                        data-selected={isSelected ? "true" : "false"}
                        data-picked={isPicked ? "true" : "false"}
                        className={`group flex flex-col overflow-hidden rounded-[6px] border text-left transition-all ${
                          isSelected
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] ring-1 ring-inset ring-[var(--accent-focus)]"
                            : isPicked
                              ? "border-[var(--accent-focus)]/80 bg-[var(--bg-surface)] ring-1 ring-inset ring-[var(--accent-focus)]/45"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] hover:border-[var(--accent-focus)]/60 hover:bg-[var(--bg-surface)]"
                        }`}
                      >
                        {/* Thumbnail Stage (Clickable for Detail) */}
                        <button
                          type="button"
                          onClick={() => handleSelectCard(entry.id)}
                          aria-label={`${entry.title}の詳細を表示`}
                          className="relative block aspect-[16/11] w-full overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-left"
                        >
                          <img
                            src={resolveThumbSrc(entry)}
                            alt={entry.title}
                            onError={() => handleThumbError(entry.id)}
                            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                          />

                          {/* Kind Badge */}
                          <span
                            className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold backdrop-blur-[2px]"
                            style={{
                              backgroundColor: kindMeta.badgeBg,
                              borderColor: kindMeta.badgeBorder,
                              color: kindMeta.badgeText,
                            }}
                          >
                            <KindIcon kind={entry.kind} className="h-2.5 w-2.5" />
                            <span>{kindMeta.labelJa}</span>
                          </span>

                          {/* Star Rating Badge */}
                          <span className="absolute right-1.5 top-1.5 inline-flex items-center gap-0.5 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--bg-surface)]/95 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--tone-amber-fg)]">
                            <Star className="h-2.5 w-2.5 fill-current" />
                            <span>{entry.recipe.rating}</span>
                          </span>

                          {/* Picked Order Badge */}
                          {pickOrder !== null && (
                            <span
                              data-testid={`asset-library-pick-badge-${entry.id}`}
                              className="absolute bottom-1.5 left-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[var(--accent-on-solid)] shadow-sm"
                            >
                              選択 #{pickOrder}
                            </span>
                          )}

                          {/* 3D Polycount / Format Badge */}
                          {geoBadge && (
                            <span className="absolute bottom-1.5 right-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)]">
                              {geoBadge}
                            </span>
                          )}
                        </button>

                        {/* Card Meta */}
                        <div className="flex flex-1 flex-col justify-between gap-1.5 p-2.5">
                          <div className="flex items-start gap-2">
                            <label
                              title="お手本/比較に選択"
                              className={`mt-0.5 flex h-[16px] w-[16px] shrink-0 cursor-pointer items-center justify-center rounded-[3px] border transition-colors focus-within:ring-2 focus-within:ring-[var(--accent-focus)] ${
                                isPicked
                                  ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-transparent hover:border-[var(--accent-focus)]"
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isPicked}
                                aria-label={`${entry.title}をお手本・比較に選択`}
                                data-testid={`asset-library-pick-${entry.id}`}
                                onChange={() => assetLibraryActions.togglePickedEntry(entry.id)}
                                className="sr-only"
                              />
                              <Check className="h-3 w-3" strokeWidth={2.8} />
                            </label>
                            <button
                              type="button"
                              onClick={() => handleSelectCard(entry.id)}
                              className="min-w-0 flex-1 text-left"
                            >
                              <div className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                {entry.title}
                              </div>
                              <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[var(--text-secondary)]">
                                {entry.recipe.styleSummary ||
                                  entry.recipe.qualityNotes ||
                                  entry.originalFilename}
                              </div>
                            </button>
                            <button
                              type="button"
                              aria-pressed={isFavorite}
                              aria-label={
                                isFavorite
                                  ? `${entry.title}のお気に入り固定を解除`
                                  : `${entry.title}をお気に入り固定`
                              }
                              title={
                                isFavorite ? "お気に入り固定を解除" : "お気に入り固定（先頭表示）"
                              }
                              data-testid={`asset-library-fav-${entry.id}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                assetLibraryActions.toggleFavoriteEntry(entry.id);
                              }}
                              className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3px] border transition-colors ${
                                isFavorite
                                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                                  : "border-transparent bg-transparent text-[var(--text-muted)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <Pin className="h-3 w-3" strokeWidth={isFavorite ? 2.2 : 1.7} />
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-1 pt-0.5">
                            <div className="flex min-w-0 flex-wrap items-center gap-1">
                              {isBibleLinked && (
                                <span
                                  data-testid={`asset-library-bible-badge-${entry.id}`}
                                  className="inline-flex items-center gap-0.5 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-emerald-fg)]"
                                >
                                  <BookOpen className="h-2.5 w-2.5" />
                                  <span>設定済</span>
                                </span>
                              )}
                              {withOccurrenceKeys(entry.recipe.tags.slice(0, 2)).map(
                                ({ value: tag, key: tagKey }) => (
                                  <span
                                    key={tagKey}
                                    className="max-w-[82px] truncate rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                                  >
                                    {tag}
                                  </span>
                                ),
                              )}
                              {entry.recipe.script && (
                                <span className="inline-flex items-center gap-0.5 rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)]">
                                  <Code2 className="h-2.5 w-2.5" />
                                  <span>レシピ</span>
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 whitespace-nowrap text-[10px] tabular-nums text-[var(--text-muted)]">
                              {entry.usedInProjects.length}作品
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Multi-Selection Action Bar */}
            {pickedEntries.length > 0 && (
              <div
                data-testid="asset-library-selection-bar"
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--accent-focus)]/45 bg-[var(--bg-panel)] px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    data-testid="asset-library-selection-count"
                    className="shrink-0 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]"
                  >
                    {pickedEntries.length} 件選択中
                  </span>
                  {pickedEntries.length === 1 && (
                    <span className="truncate text-[11px] text-[var(--text-secondary)]">
                      もう 1 件選ぶと比較・統一レシピを作成できます
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {pickedEntries.length >= 2 && (
                    <button
                      type="button"
                      data-testid="asset-library-batch-import-btn"
                      disabled={state.mutating}
                      onClick={() => void handleBatchImportToCurrentProject(pickedEntries)}
                      className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] shadow-sm transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Download className="h-3 w-3 shrink-0" strokeWidth={2.1} />
                      <span>選択した {pickedEntries.length} 件をまとめて取り込む</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="asset-library-open-compare-btn"
                    disabled={pickedEntries.length < 2}
                    onClick={() => assetLibraryActions.openCompareMode()}
                    className={`flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border px-2.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      state.inspectorMode === "compare" && !state.registerFormOpen
                        ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <Scale className="h-3 w-3 shrink-0" />
                    <span>2 件を並べて比較</span>
                  </button>
                  <button
                    type="button"
                    data-testid="asset-library-open-style-bible-btn"
                    disabled={pickedEntries.length < 2}
                    onClick={() => assetLibraryActions.openStyleBibleMode()}
                    className={`flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border px-2.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      state.inspectorMode === "style_bible" && !state.registerFormOpen
                        ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                        : "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
                    }`}
                  >
                    <Sparkles className="h-3 w-3 shrink-0" />
                    <span>統一制作レシピを作成</span>
                  </button>
                  <button
                    type="button"
                    data-testid="asset-library-clear-selection-btn"
                    onClick={() => {
                      setConfirmBatchDelete(false);
                      assetLibraryActions.clearPickedEntries();
                    }}
                    className="h-[26px] shrink-0 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    選択解除
                  </button>
                </div>

                {/* Bulk Organize Row: Tags / Rating / Delete */}
                <div className="flex w-full flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
                  <div className="flex flex-wrap items-center gap-1">
                    <input
                      type="text"
                      data-testid="asset-library-bulk-tag-input"
                      value={bulkTagInput}
                      onChange={(e) => {
                        setBulkTagInput(e.target.value);
                        setBulkTagError(null);
                      }}
                      placeholder="例: 定番, 背景"
                      aria-label="一括操作するタグ"
                      className="h-[24px] w-44 max-w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                    <button
                      type="button"
                      data-testid="asset-library-bulk-add-tag-btn"
                      disabled={state.mutating || bulkTagInput.trim().length === 0}
                      onClick={() => {
                        if (isBusySync()) return;
                        const err = validateAssetTextField(bulkTagInput, "一括タグ", 512, {
                          required: true,
                        });
                        if (err) {
                          setBulkTagError(err);
                          return;
                        }
                        setBulkTagError(null);
                        setActionBusySync(true);
                        void assetLibraryActions
                          .batchAddTags(
                            pickedEntries.map((e) => e.id),
                            bulkTagInput,
                          )
                          .then((res) => {
                            if (res.updatedCount > 0 && mountedRef.current) setBulkTagInput("");
                          })
                          .finally(() => {
                            setActionBusySync(false);
                          });
                      }}
                      className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      タグ追加
                    </button>
                    <button
                      type="button"
                      data-testid="asset-library-bulk-remove-tag-btn"
                      disabled={state.mutating || bulkTagInput.trim().length === 0}
                      onClick={() => {
                        if (isBusySync()) return;
                        const err = validateAssetTextField(bulkTagInput, "一括タグ", 512, {
                          required: true,
                        });
                        if (err) {
                          setBulkTagError(err);
                          return;
                        }
                        setBulkTagError(null);
                        setActionBusySync(true);
                        void assetLibraryActions
                          .batchRemoveTags(
                            pickedEntries.map((e) => e.id),
                            bulkTagInput,
                          )
                          .then((res) => {
                            if (res.updatedCount > 0 && mountedRef.current) setBulkTagInput("");
                          })
                          .finally(() => {
                            setActionBusySync(false);
                          });
                      }}
                      className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      タグ削除
                    </button>
                    {bulkTagError && (
                      <span
                        role="alert"
                        aria-live="assertive"
                        className="text-[10px] text-[var(--btn-danger-fg)]"
                      >
                        {bulkTagError}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-[var(--text-secondary)]">一括評価:</span>
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        data-testid={`asset-library-bulk-rating-${star}`}
                        disabled={state.mutating}
                        onClick={() => {
                          if (isBusySync()) return;
                          setActionBusySync(true);
                          void assetLibraryActions
                            .batchSetRating(
                              pickedEntries.map((e) => e.id),
                              star,
                            )
                            .finally(() => {
                              setActionBusySync(false);
                            });
                        }}
                        className="flex h-[24px] items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] tabular-nums text-[var(--tone-amber-fg)] hover:border-[var(--tone-amber-border)] hover:bg-[var(--tone-amber-bg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Star className="h-2.5 w-2.5 fill-current" />
                        <span>{star}</span>
                      </button>
                    ))}
                    <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--border-default)]" />
                    {confirmBatchDelete ? (
                      <button
                        type="button"
                        data-testid="asset-library-bulk-delete-confirm-btn"
                        disabled={state.mutating}
                        onClick={() => {
                          if (isBusySync()) return;
                          setConfirmBatchDelete(false);
                          setActionBusySync(true);
                          void assetLibraryActions
                            .batchDeleteEntries(pickedEntries.map((e) => e.id))
                            .finally(() => {
                              setActionBusySync(false);
                            });
                        }}
                        className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg-hover)] px-2 text-[10px] font-semibold text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{pickedEntries.length}件を削除確定</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="asset-library-bulk-delete-btn"
                        disabled={state.mutating}
                        onClick={() => setConfirmBatchDelete(true)}
                        className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>一括削除</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Right Pane: Register Form OR Mode Switcher (Detail / 2-Asset Compare / Unified Style Bible / Style Consistency) */}
          <aside
            aria-label="素材詳細・比較・統一スタイルバイブル・見本統一評価"
            className={`flex max-h-[48%] min-h-[200px] w-full shrink-0 flex-col overflow-hidden bg-[var(--bg-surface)] transition-[width] duration-150 lg:max-h-none ${
              isConsistencyInspector
                ? "lg:w-[560px] xl:w-[760px]"
                : isWideInspector
                  ? "lg:w-[520px] xl:w-[680px]"
                  : "lg:w-[448px] xl:w-[520px]"
            }`}
          >
            {!state.registerFormOpen && (
              <div
                data-testid="asset-library-inspector-tabs"
                role="tablist"
                aria-label="右ペイン表示モード"
                className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={state.inspectorMode === "detail"}
                  data-testid="asset-library-mode-detail"
                  onClick={() => assetLibraryActions.setInspectorMode("detail")}
                  className={`flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 text-[11px] font-medium transition-colors ${
                    state.inspectorMode === "detail"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Library className="h-3 w-3 shrink-0" />
                  <span>素材詳細</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={state.inspectorMode === "compare"}
                  data-testid="asset-library-mode-compare"
                  onClick={() => assetLibraryActions.openCompareMode()}
                  className={`flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 text-[11px] font-medium transition-colors ${
                    state.inspectorMode === "compare"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Scale className="h-3 w-3 shrink-0" />
                  <span>2 件比較</span>
                  {pickedEntries.length >= 2 && (
                    <span className="rounded-full bg-[var(--accent-focus)] px-1.5 text-[10px] font-semibold tabular-nums text-[var(--accent-on-solid)]">
                      2
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={state.inspectorMode === "style_bible"}
                  data-testid="asset-library-mode-style-bible"
                  onClick={() => assetLibraryActions.openStyleBibleMode()}
                  className={`flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 text-[11px] font-medium transition-colors ${
                    state.inspectorMode === "style_bible"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <BookOpen className="h-3 w-3 shrink-0" />
                  <span>統一スタイルバイブル</span>
                  {pickedEntries.length >= 2 && (
                    <span className="rounded-full bg-[var(--accent-focus)] px-1.5 text-[10px] font-semibold tabular-nums text-[var(--accent-on-solid)]">
                      {pickedEntries.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={state.inspectorMode === "style_consistency"}
                  data-testid="asset-library-mode-style-consistency"
                  onClick={() => assetLibraryActions.openStyleConsistencyMode()}
                  className={`flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 text-[11px] font-medium transition-colors ${
                    state.inspectorMode === "style_consistency"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Sparkles className="h-3 w-3 shrink-0" />
                  <span>見本統一・評価</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={state.inspectorMode === "replace"}
                  data-testid="asset-library-mode-replace"
                  onClick={() => assetLibraryActions.setInspectorMode("replace")}
                  className={`flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 text-[11px] font-medium transition-colors ${
                    state.inspectorMode === "replace"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Sparkles className="h-3 w-3 shrink-0" />
                  <span>差し替え</span>
                </button>
              </div>
            )}
            {state.registerFormOpen ? (
              <div
                data-testid="asset-library-register-form"
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <FolderPlus className="h-4 w-4 text-[var(--accent-focus)]" strokeWidth={1.7} />
                    <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                      現在の作品素材を共有ライブラリーへ登録
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => assetLibraryActions.setRegisterFormOpen(false)}
                    className="rounded-[3px] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    詳細へ戻る
                  </button>
                </div>

                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3.5">
                  {/* Pick from current project's MediaPool */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        現在の作品素材から選択（{studio.mediaPool.length} 件）
                      </span>
                      {studio.mediaPool.length === 0 && (
                        <button
                          type="button"
                          data-testid="asset-library-fill-sample-path-btn"
                          onClick={() =>
                            setRegisterDraft((prev) => ({
                              ...prev,
                              sourcePath: "local://product_camera_lens.glb",
                              title: prev.title || "シネマ単焦点レンズ (GLB)",
                              kind: "model3d",
                            }))
                          }
                          className="text-[11px] font-medium text-[var(--accent-focus)] hover:underline"
                        >
                          サンプル3Dパスを入力
                        </button>
                      )}
                    </div>
                    {studio.mediaPool.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {studio.mediaPool.map((item) => {
                          const selected = registerDraft.sourcePath === item.sourcePath;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => handlePickProjectPoolItem(item.id)}
                              className={`max-w-[200px] truncate rounded-[4px] border px-2 py-1 text-[11px] transition-colors ${
                                selected
                                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {item.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <input
                      type="text"
                      data-testid="asset-library-register-path"
                      value={registerDraft.sourcePath}
                      onChange={(event) => {
                        const val = event.target.value;
                        setRegisterDraft((prev) => ({
                          ...prev,
                          sourcePath: val,
                          kind: val.includes(".") ? inferAssetKindFromPath(val) : prev.kind,
                        }));
                      }}
                      placeholder="例: /path/to/camera_lens.glb または local://model.glb"
                      className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </div>

                  {/* Title & Kind */}
                  <div className="grid grid-cols-3 gap-2">
                    <label className="col-span-2 block space-y-1">
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        タイトル *
                      </span>
                      <input
                        type="text"
                        data-testid="asset-library-register-title"
                        value={registerDraft.title}
                        onChange={(event) =>
                          setRegisterDraft((prev) => ({ ...prev, title: event.target.value }))
                        }
                        placeholder="例: シネマ単焦点レンズ (GLB)"
                        className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        種別
                      </span>
                      <select
                        data-testid="asset-library-register-kind"
                        value={registerDraft.kind}
                        onChange={(event) =>
                          setRegisterDraft((prev) => ({
                            ...prev,
                            kind: event.target.value as AssetLibraryKindDto,
                          }))
                        }
                        className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      >
                        <option value="model3d">3Dモデル</option>
                        <option value="image">画像</option>
                        <option value="video">動画</option>
                        <option value="audio">音声</option>
                      </select>
                    </label>
                  </div>

                  {/* Rating & Tags */}
                  <div className="grid grid-cols-3 gap-2">
                    <div className="space-y-1">
                      <span className="block text-[11px] font-medium text-[var(--text-secondary)]">
                        品質評価
                      </span>
                      <div className="flex h-[30px] items-center gap-0.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            aria-label={`評価 ${star}`}
                            onClick={() => setRegisterDraft((prev) => ({ ...prev, rating: star }))}
                            className="p-0.5"
                          >
                            <Star
                              className={`h-3.5 w-3.5 ${
                                star <= registerDraft.rating
                                  ? "fill-[var(--status-warn)] text-[var(--status-warn)]"
                                  : "text-[var(--text-muted)]"
                              }`}
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className="col-span-2 block space-y-1">
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        タグ（カンマ区切り）
                      </span>
                      <input
                        type="text"
                        data-testid="asset-library-register-tags"
                        value={registerDraft.tagsText}
                        onChange={(event) =>
                          setRegisterDraft((prev) => ({ ...prev, tagsText: event.target.value }))
                        }
                        placeholder="3Dモデル, ガジェット, 金属質感"
                        className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </label>
                  </div>

                  {/* Style Summary & Quality Notes */}
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                      テイスト要約
                    </span>
                    <input
                      type="text"
                      data-testid="asset-library-register-style"
                      value={registerDraft.styleSummary}
                      onChange={(event) =>
                        setRegisterDraft((prev) => ({ ...prev, styleSummary: event.target.value }))
                      }
                      placeholder="例: マット黒アルマイト筐体＋微細ベベルのCM向けプロダクト造形"
                      className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                      品質メモ・制作基準（次回 AI に引き継ぐルール）
                    </span>
                    <textarea
                      rows={3}
                      data-testid="asset-library-register-notes"
                      value={registerDraft.qualityNotes}
                      onChange={(event) =>
                        setRegisterDraft((prev) => ({ ...prev, qualityNotes: event.target.value }))
                      }
                      placeholder="例: 面取り分割数 4 以上、金属粗さ 0.32 前後、接地影が自然に出る底面構造を維持"
                      className="w-full resize-none rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 text-[12px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </label>

                  {/* Language & Prompt */}
                  <div className="grid grid-cols-3 gap-2">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        生成言語
                      </span>
                      <select
                        data-testid="asset-library-register-language"
                        value={registerDraft.language}
                        onChange={(event) =>
                          setRegisterDraft((prev) => ({ ...prev, language: event.target.value }))
                        }
                        className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      >
                        {LANGUAGE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="col-span-2 block space-y-1">
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        AI プロンプト控え
                      </span>
                      <input
                        type="text"
                        data-testid="asset-library-register-prompt"
                        value={registerDraft.prompt}
                        onChange={(event) =>
                          setRegisterDraft((prev) => ({ ...prev, prompt: event.target.value }))
                        }
                        placeholder="生成時に使ったプロンプトや指示の要点"
                        className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </label>
                  </div>

                  {/* Generator Script */}
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                      生成スクリプト（Python trimesh / bpy 等）
                    </span>
                    <textarea
                      rows={5}
                      data-testid="asset-library-register-script"
                      value={registerDraft.script}
                      onChange={(event) =>
                        setRegisterDraft((prev) => ({ ...prev, script: event.target.value }))
                      }
                      placeholder={"import trimesh\n# モデル生成スクリプトを貼り付け"}
                      className="w-full resize-none rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </label>
                </div>

                {/* Register Footer */}
                {formValidationError && (
                  <p
                    role="alert"
                    aria-live="assertive"
                    data-testid="asset-library-register-error"
                    className="mx-3.5 mb-2 flex items-center gap-1 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
                  >
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{formValidationError}</span>
                  </p>
                )}
                <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2.5">
                  <button
                    type="button"
                    onClick={() => assetLibraryActions.setRegisterFormOpen(false)}
                    className="h-[30px] shrink-0 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    data-testid="asset-library-register-submit"
                    disabled={
                      state.mutating ||
                      !registerDraft.title.trim() ||
                      !registerDraft.sourcePath.trim()
                    }
                    onClick={() => void handleRegisterSubmit()}
                    className="flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-transparent bg-[var(--accent-focus)] px-3.5 text-[12px] font-semibold text-[var(--accent-on-solid)] transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                    <span>共有ライブラリーへ保存</span>
                  </button>
                </div>
              </div>
            ) : state.inspectorMode === "compare" ? (
              <AssetComparisonPanel
                pickedEntries={pickedEntries}
                candidateEntries={filteredEntries.length >= 2 ? filteredEntries : state.entries}
                mutating={state.mutating}
                projectName={projectName}
                resolveThumbSrc={resolveThumbSrc}
                onThumbError={handleThumbError}
                onImportEntry={(entry) => void handleImportToCurrentProject(entry)}
                onOpenDetail={(entryId) => handleSelectCard(entryId)}
                onSwapPair={(leftId, rightId) =>
                  assetLibraryActions.swapComparePair(leftId, rightId)
                }
                onOpenStyleBible={() => assetLibraryActions.openStyleBibleMode()}
                onQuickPickTopTwo={() => handleQuickPickVisible(2)}
              />
            ) : state.inspectorMode === "style_bible" ? (
              <AssetStyleBiblePanel
                pickedEntries={pickedEntries.slice(0, MAX_STYLE_BIBLE_REFERENCES)}
                candidateEntries={filteredEntries.length >= 2 ? filteredEntries : state.entries}
                worldBibleCitations={pickedWorldBibleCitations}
                targetTheme={state.styleBibleTargetTheme}
                format={state.styleBibleFormat}
                copied={copiedMode === "bible"}
                resolveThumbSrc={resolveThumbSrc}
                onThumbError={handleThumbError}
                onChangeTargetTheme={(theme) => assetLibraryActions.setStyleBibleTargetTheme(theme)}
                onChangeFormat={(fmt) => assetLibraryActions.setStyleBibleFormat(fmt)}
                onRemoveReference={(entryId) => assetLibraryActions.togglePickedEntry(entryId)}
                onCopyBible={(markdown, count) => void handleCopyStyleBible(markdown, count)}
                onQuickPickTopThree={() => handleQuickPickVisible(3)}
                onOpenBibleEntry={onOpenBibleEntry}
              />
            ) : state.inspectorMode === "style_consistency" ? (
              <StyleConsistencyPanel
                bibleEntries={bibleState.entries}
                bibleVersionDoc={bibleVersionState.document}
                castingDoc={shotCastingState.document}
                bibleContext={activeBibleContext}
                onCopyText={(text) => {
                  void copyTextSafe(text).then((ok) => {
                    if (!mountedRef.current) return;
                    if (ok) {
                      assetLibraryActions.setStatusBanner({
                        tone: "success",
                        message: "統一評価テキストをクリップボードへコピーしました",
                      });
                    } else {
                      clearCopiedTimer();
                      setCopiedMode(null);
                      assetLibraryActions.setStatusBanner({
                        tone: "error",
                        message: "クリップボードへのコピーに失敗しました。",
                      });
                    }
                  });
                }}
              />
            ) : state.inspectorMode === "replace" && selectedEntry ? (
              <SharedAssetReplacePanel
                key={`${projectId}:${selectedEntry.id}`}
                asset={selectedEntry}
                allAssets={state.entries}
                studio={studio}
                bibleEntries={bibleState.entries}
                bibleVersionDoc={bibleVersionState.document}
              />
            ) : selectedEntry ? (
              <div
                data-testid="asset-library-inspector"
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                <div
                  ref={inspectorScrollRef}
                  className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-3.5"
                >
                  {/* Top Identity & Preview */}
                  <div className="flex flex-col gap-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 sm:flex-row sm:gap-3">
                    <div className="h-[96px] w-full shrink-0 overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] sm:w-[124px]">
                      <img
                        src={resolveThumbSrc(selectedEntry)}
                        alt={selectedEntry.title}
                        onError={() => {
                          setFallbackThumbIds((prev) =>
                            prev[selectedEntry.id] ? prev : { ...prev, [selectedEntry.id]: true },
                          );
                        }}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col justify-between">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h3
                            data-testid="asset-library-detail-title"
                            className="line-clamp-2 text-[14px] font-semibold leading-snug text-[var(--text-primary)]"
                          >
                            {selectedEntry.title}
                          </h3>
                          <span
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold"
                            style={{
                              backgroundColor: ASSET_KIND_META[selectedEntry.kind].badgeBg,
                              borderColor: ASSET_KIND_META[selectedEntry.kind].badgeBorder,
                              color: ASSET_KIND_META[selectedEntry.kind].badgeText,
                            }}
                          >
                            <KindIcon kind={selectedEntry.kind} className="h-2.5 w-2.5" />
                            <span>{ASSET_KIND_META[selectedEntry.kind].labelJa}</span>
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1 text-[var(--status-warn)]">
                          {[1, 2, 3, 4, 5].map((star) => (
                            <Star
                              key={star}
                              className={`h-3 w-3 ${
                                star <= selectedEntry.recipe.rating
                                  ? "fill-[var(--status-warn)] text-[var(--status-warn)]"
                                  : "text-[var(--text-muted)]"
                              }`}
                            />
                          ))}
                          <span className="ml-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
                            ★{selectedEntry.recipe.rating}/5
                          </span>
                        </div>
                      </div>
                      <div className="space-y-0.5 text-[11px] text-[var(--text-muted)]">
                        <div className="truncate font-mono text-[var(--text-secondary)]">
                          {selectedEntry.originalFilename}
                        </div>
                        <div className="flex items-center gap-2 tabular-nums">
                          <span>容量: {formatFileSizeLabel(selectedEntry.fileSizeBytes)}</span>
                          <span>·</span>
                          <span>更新: {formatShortDateJa(selectedEntry.updatedAtIso)}</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Audio Asset Preview Player (shown only for audio entries) */}
                  {selectedEntry.kind === "audio" && (
                    <AudioAssetPreviewBar
                      entry={selectedEntry}
                      active={open && !state.registerFormOpen && state.inspectorMode === "detail"}
                      sourceUrl={buildLibraryMediaUrl(
                        selectedEntry.id,
                        studio.appInfo?.mediaBaseUrl,
                        state.clientMode === "tauri",
                      )}
                      useNativeAudio={state.clientMode === "tauri"}
                    />
                  )}

                  {/* Referencing World Bible Entries (Reverse Lookup by immutable assetId) */}
                  {(() => {
                    const referencingEntries = findBibleEntriesBySampleAssetId(
                      bibleState.entries,
                      selectedEntry.id,
                      activeBibleContext,
                    );
                    return (
                      <div
                        data-testid="asset-library-linked-bible-entries"
                        className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
                      >
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                            <BookOpen
                              className="h-3.5 w-3.5 text-[var(--accent-focus)]"
                              strokeWidth={1.7}
                            />
                            <span>
                              この見本を使っている設定資料（{referencingEntries.length} 件）
                            </span>
                          </span>
                        </div>
                        {referencingEntries.length === 0 ? (
                          <p className="text-[11px] text-[var(--text-muted)]">
                            この見本に紐づく設定資料はまだありません。「設定資料」ワークスペースから関連付けできます。
                          </p>
                        ) : (
                          <div className="space-y-1.5">
                            {referencingEntries.map((bibleEntry) => {
                              const matchedRef = bibleEntry.linkedSamples.find(
                                (ref) => ref.assetId === selectedEntry.id,
                              );
                              const kindMeta = WORLD_BIBLE_KIND_META[bibleEntry.kind];
                              return (
                                <button
                                  key={bibleEntry.entryId}
                                  type="button"
                                  data-testid={`asset-library-jump-bible-${bibleEntry.entryId}`}
                                  onClick={() => onOpenBibleEntry?.(bibleEntry.entryId)}
                                  className="flex w-full items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-left transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span
                                        className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${kindMeta.badgeClass}`}
                                      >
                                        {kindMeta.shortLabelJa}
                                      </span>
                                      <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                        {getWorldBibleScopeLabel(bibleEntry.scope)}
                                      </span>
                                      {matchedRef?.roleLabel && (
                                        <span className="text-[10px] text-[var(--text-secondary)]">
                                          役割: {matchedRef.roleLabel}
                                        </span>
                                      )}
                                    </div>
                                    <div className="mt-0.5 truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                      {bibleEntry.title}
                                      {bibleEntry.disambiguationTag
                                        ? `（${bibleEntry.disambiguationTag}）`
                                        : ""}
                                    </div>
                                  </div>
                                  <span className="flex shrink-0 items-center gap-1 text-[10px] font-semibold text-[var(--tone-blue-fg)]">
                                    <span>設定を開く</span>
                                    <ExternalLink className="h-3 w-3" />
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* 3D Geometry Specs */}
                  {selectedEntry.geometry && (
                    <div
                      data-testid="asset-library-geometry-specs"
                      className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
                    >
                      <div className="mb-2 flex items-center justify-between">
                        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                          <Box
                            className="h-3.5 w-3.5 text-[var(--tone-amber-fg)]"
                            strokeWidth={1.7}
                          />
                          <span>3D ジオメトリ仕様</span>
                        </span>
                        <span className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[var(--tone-amber-fg)]">
                          {selectedEntry.geometry.format}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-3">
                        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5">
                          <div className="text-[10px] text-[var(--text-muted)]">頂点数</div>
                          <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                            {selectedEntry.geometry.vertexCount.toLocaleString("ja-JP")}
                          </div>
                        </div>
                        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5">
                          <div className="text-[10px] text-[var(--text-muted)]">三角形数</div>
                          <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                            {selectedEntry.geometry.triangleCount.toLocaleString("ja-JP")}
                          </div>
                        </div>
                        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5">
                          <div className="text-[10px] text-[var(--text-muted)]">マテリアル数</div>
                          <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                            {selectedEntry.geometry.materialCount}
                          </div>
                        </div>
                        <div className="col-span-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5">
                          <div className="text-[10px] text-[var(--text-muted)]">寸法 (W×H×D)</div>
                          <div className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                            {formatGeometryBounds(selectedEntry.geometry.boundsSize)}
                          </div>
                        </div>
                        <div className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5">
                          <div className="text-[10px] text-[var(--text-muted)]">テクスチャ</div>
                          <div className="font-semibold text-[var(--text-primary)]">
                            {selectedEntry.geometry.hasTextures ? "あり" : "なし"}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Style Summary & Quality Notes (Inline Editable) */}
                  <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                        テイスト要約・品質メモ
                      </span>
                      {!editing ? (
                        <button
                          type="button"
                          data-testid="asset-library-edit-btn"
                          onClick={() => handleStartEditing(selectedEntry)}
                          className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <Pencil className="h-3 w-3" />
                          <span>編集</span>
                        </button>
                      ) : (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditing(false);
                              setEditDraft(null);
                            }}
                            className="h-[22px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            キャンセル
                          </button>
                          <button
                            type="button"
                            data-testid="asset-library-edit-save-btn"
                            disabled={state.mutating}
                            onClick={() => void handleSaveEdit()}
                            className="h-[22px] whitespace-nowrap rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          >
                            保存
                          </button>
                        </div>
                      )}
                    </div>

                    {editing && editDraft ? (
                      <div className="space-y-2">
                        <input
                          type="text"
                          data-testid="asset-library-edit-title-input"
                          value={editDraft.title}
                          onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                          className="h-[28px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                        />
                        <textarea
                          rows={2}
                          data-testid="asset-library-edit-style-input"
                          value={editDraft.styleSummary}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, styleSummary: e.target.value })
                          }
                          placeholder="テイスト要約"
                          className="w-full resize-none rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                        />
                        <textarea
                          rows={3}
                          data-testid="asset-library-edit-notes-input"
                          value={editDraft.qualityNotes}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, qualityNotes: e.target.value })
                          }
                          placeholder="品質メモ・制作基準"
                          className="w-full resize-none rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                        />
                        <input
                          type="text"
                          data-testid="asset-library-edit-tags-input"
                          value={editDraft.tagsText}
                          onChange={(e) => {
                            setEditDraft({ ...editDraft, tagsText: e.target.value });
                            setEditValidationError(null);
                          }}
                          placeholder="タグ（カンマ区切り）"
                          className="h-[28px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                        />
                        {editValidationError && (
                          <p
                            role="alert"
                            aria-live="assertive"
                            data-testid="asset-library-edit-error"
                            className="flex items-center gap-1 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[11px] text-[var(--btn-danger-fg)]"
                          >
                            <AlertCircle className="h-3 w-3 shrink-0" />
                            <span>{editValidationError}</span>
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2 text-[12px]">
                        <div>
                          <div className="text-[10px] font-medium text-[var(--text-muted)]">
                            テイスト要約
                          </div>
                          <p className="mt-0.5 select-text leading-relaxed text-[var(--text-primary)]">
                            {selectedEntry.recipe.styleSummary || "未記入"}
                          </p>
                        </div>
                        <div>
                          <div className="text-[10px] font-medium text-[var(--text-muted)]">
                            品質メモ
                          </div>
                          <p
                            data-testid="asset-library-detail-quality-notes"
                            className="mt-0.5 select-text whitespace-pre-wrap leading-relaxed text-[var(--text-secondary)]"
                          >
                            {selectedEntry.recipe.qualityNotes || "未記入"}
                          </p>
                        </div>
                        {selectedEntry.recipe.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {withOccurrenceKeys(selectedEntry.recipe.tags).map(
                              ({ value: tag, key: tagKey }) => (
                                <span
                                  key={tagKey}
                                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]"
                                >
                                  #{tag}
                                </span>
                              ),
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* AI Reference Recipe Card */}
                  <div
                    data-testid="asset-library-recipe-card"
                    className="rounded-[6px] border border-[var(--tone-blue-border)] bg-[var(--bg-panel)] p-2.5"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <Sparkles
                          className="h-3.5 w-3.5 shrink-0 text-[var(--tone-blue-fg)]"
                          strokeWidth={1.8}
                        />
                        <span className="text-[11px] font-semibold text-[var(--tone-blue-fg)]">
                          AI再現レシピ（生成スクリプト／プロンプト）
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {selectedEntry.recipe.script && (
                          <button
                            type="button"
                            data-testid="asset-library-copy-script-btn"
                            onClick={() => void handleCopyScriptOnly(selectedEntry)}
                            className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 text-[11px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                          >
                            {copiedMode === "script" ? (
                              <Check className="h-3 w-3 text-[var(--status-ok)]" />
                            ) : (
                              <Code2 className="h-3 w-3" />
                            )}
                            <span>
                              {copiedMode === "script" ? "コピー済" : "スクリプトのみコピー"}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="asset-library-copy-handoff-btn"
                          onClick={() => void handleCopyHandoff(selectedEntry)}
                          className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                        >
                          {copiedMode === "handoff" ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          <span>
                            {copiedMode === "handoff" ? "コピー済み" : "レシピ一式をコピー"}
                          </span>
                        </button>
                      </div>
                    </div>

                    {selectedEntry.recipe.prompt && (
                      <div className="mb-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                        <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--tone-blue-fg)]">
                          AI プロンプト控え
                        </div>
                        <p className="select-text text-[11px] leading-relaxed text-[var(--text-primary)]">
                          {selectedEntry.recipe.prompt}
                        </p>
                      </div>
                    )}

                    {selectedEntry.recipe.script ? (
                      <div className="overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
                        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1 text-[10px] text-[var(--tone-blue-fg)]">
                          <span className="font-mono uppercase">
                            {selectedEntry.recipe.language || "python"}
                          </span>
                          <span className="text-[10px] text-[var(--text-secondary)]">
                            そのまま AI へ渡して同品質モデルを生成可能
                          </span>
                        </div>
                        <pre
                          data-testid="asset-library-recipe-script"
                          className="max-h-[168px] select-text overflow-auto p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]"
                        >
                          <code>{selectedEntry.recipe.script}</code>
                        </pre>
                      </div>
                    ) : (
                      <div className="rounded-[4px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11px] text-[var(--text-secondary)]">
                        生成スクリプトは未登録です。「レシピ一式をコピー」でテイスト要約・品質メモ・プロンプトをまとめて
                        AI へ引き継げます。
                      </div>
                    )}
                  </div>

                  {/* Used in Projects */}
                  <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
                    <div className="mb-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                      使用した作品一覧（{selectedEntry.usedInProjects.length} 件）
                    </div>
                    {selectedEntry.usedInProjects.length === 0 ? (
                      <p className="text-[11px] text-[var(--text-muted)]">
                        まだどの作品にも取り込まれていません。
                      </p>
                    ) : (
                      <div
                        data-testid="asset-library-used-projects"
                        className="flex flex-wrap gap-1.5"
                      >
                        {withOccurrenceKeys(selectedEntry.usedInProjects).map(
                          ({ value: proj, key: projKey }) => (
                            <span
                              key={projKey}
                              className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                            >
                              {proj}
                            </span>
                          ),
                        )}
                      </div>
                    )}
                  </div>

                  {/* Delete Entry (Inline Confirm) */}
                  <div className="flex items-center justify-end pt-1">
                    {confirmDeleteId === selectedEntry.id ? (
                      <div className="flex items-center gap-1.5 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1 text-[11px]">
                        <span className="text-[var(--btn-danger-fg)]">
                          この項目を削除しますか？
                        </span>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-[3px] border border-[var(--border-default)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          キャンセル
                        </button>
                        <button
                          type="button"
                          data-testid="asset-library-delete-confirm-btn"
                          onClick={() => void handleConfirmDelete(selectedEntry.id)}
                          className="rounded-[3px] border border-transparent bg-[var(--status-danger)] px-2 py-0.5 text-[11px] font-semibold text-[var(--status-danger-on-solid)] enabled:hover:brightness-110"
                        >
                          削除を確定
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        data-testid="asset-library-delete-btn"
                        onClick={() => setConfirmDeleteId(selectedEntry.id)}
                        className="flex items-center gap-1 rounded-[3px] px-2 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>ライブラリーから削除</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Sticky Inspector Primary CTA Footer */}
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-[10px] text-[var(--text-muted)]">取り込み先作品</div>
                    <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                      {projectName}
                      <span className="ml-1.5 text-[11px] tabular-nums text-[var(--text-secondary)]">
                        (素材 {studio.mediaPool.length} 件)
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="asset-library-import-btn"
                    disabled={state.mutating}
                    onClick={() => void handleImportToCurrentProject(selectedEntry)}
                    className="flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-transparent bg-[var(--accent-focus)] px-3.5 text-[12px] font-semibold text-[var(--accent-on-solid)] shadow-sm transition-colors enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Download className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                    <span>この作品へ取り込む</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-[var(--text-secondary)]">
                <Library className="mb-2 h-7 w-7 text-[var(--text-muted)]" />
                <p className="text-[12px]">
                  左の一覧から素材を選ぶと詳細と AI レシピが表示されます。
                </p>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
