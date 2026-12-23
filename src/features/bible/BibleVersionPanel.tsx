import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileDiff,
  GitBranch,
  History,
  Layers,
  Link2,
  Lock,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hasActiveModalEscapeHandler,
  isImeComposingKeyEvent,
  registerModalEscapeHandler,
} from "../../app/useStudioShortcuts";
import type {
  AssetLibraryEntryDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import { buildAssetThumbnailDataUri } from "../library/assetLibraryClient";
import {
  ADOPTION_SCOPE_KIND_LABELS,
  type AdoptionScopeKind,
  type BibleEntryRevision,
  type BibleVersionPresetKind,
  buildRevisionImpactPreview,
  canDeleteRevision,
  formatVersionLabel,
  getAdoptionsForEntry,
  getEntryRevisions,
  type RevisionImpactScopeItem,
} from "./bibleVersionEngine";
import {
  BIBLE_VERSION_HISTORY_LIMIT,
  type BibleVersionDuplicatePolicy,
  type BibleVersionFilterStatus,
  type BibleVersionUndoStack,
  createEmptyBibleVersionUndoStack,
  exportBibleVersionCsv,
  exportBibleVersionJson,
  exportBibleVersionMarkdown,
  filterBibleRevisions,
  filterBibleVersionEntries,
  importBibleVersionPack,
  pushBibleVersionUndo,
  redoBibleVersion,
  undoBibleVersion,
} from "./bibleVersionExport";
import {
  BIBLE_VERSIONS_STORAGE_KEY,
  bibleVersionActions,
  getBibleVersionState,
  useBibleVersionState,
} from "./bibleVersionStore";
import { extractTimelineCuts, overrideField } from "./shotCastingEngine";
import { shotCastingActions, useShotCastingState } from "./shotCastingStore";
import { WorldBibleKindIcon } from "./WorldBibleSidebar";
import {
  type LinkedSampleRef,
  WORLD_BIBLE_KIND_META,
  type WorldBibleContext,
  type WorldBibleEntry,
} from "./worldBibleEngine";

export interface BibleVersionPanelProps {
  context: WorldBibleContext;
  entries: readonly WorldBibleEntry[];
  selectedEntry: WorldBibleEntry | null;
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[];
  timeline?: TimelineSnapshotDto_Serialize | null;
  resolveAssetThumbUrl: (asset: AssetLibraryEntryDto_Serialize) => string;
  onSelectEntry: (entryId: string) => void;
}

const MAX_IMPORT_UTF8_BYTES = 5 * 1024 * 1024;
const MAX_SEARCH_LEN = 160;
const MAX_REASON_LEN = 160;
const MAX_TITLE_LEN = 160;
const MAX_DISAMBIG_LEN = 120;
const MAX_SUMMARY_LEN = 1000;
const MAX_RULES_TOTAL_LEN = 4000;
const MAX_RULE_LINE_LEN = 400;
const MAX_DETAILS_LEN = 4000;
const MAX_SCOPE_TITLE_LEN = 100;

const FEEDBACK_ELEMENT_ID = "bible-version-feedback-banner";

function hasSingleLineControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || code === 0x7f) return true;
  }
  return false;
}

function hasMultilineControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      (code >= 0 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const PRIMARY_ACTION_BTN_CLS =
  "border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)]";

type VersionFieldErrorKey =
  | "search"
  | "draftReason"
  | "draftTitle"
  | "draftDisambig"
  | "draftSummary"
  | "draftRules"
  | "draftDetails"
  | "newScopeTitle"
  | "newScopeReason"
  | "newScopeVersion"
  | "applyReason"
  | "shareText";

function buildContextKey(context: WorldBibleContext): string {
  const scopePart =
    context.sharedScopeId === undefined
      ? "__undef__"
      : context.sharedScopeId === null
        ? "__null__"
        : `str:${context.sharedScopeId}`;
  return `${context.projectId ?? ""}|${context.seriesId ?? ""}|${scopePart}|${context.episodeId ?? ""}`;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function formatErr(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === "string" && err.trim()) return err.trim();
  return fallback;
}

function buildOccurrenceKeys(bases: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return bases.map((base) => {
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}__dup_${count}`;
  });
}

function validateOptionalSingleLine(raw: string, label: string, maxLen: number): string | null {
  if (!raw) return null;
  if (hasSingleLineControlChars(raw)) return `${label}に制御文字や改行は使用できません。`;
  if (raw.length > maxLen) {
    return `${label}は ${maxLen} 文字以内で入力してください（現在 ${raw.length} 文字）。`;
  }
  return null;
}

function validateRequiredSingleLine(raw: string, label: string, maxLen: number): string | null {
  if (!raw.trim()) return `${label}を入力してください（空白のみは保存できません）。`;
  return validateOptionalSingleLine(raw, label, maxLen);
}

function validateOptionalMultiline(raw: string, label: string, maxLen: number): string | null {
  if (!raw) return null;
  if (hasMultilineControlChars(raw)) return `${label}に使用できない制御文字が含まれています。`;
  if (raw.length > maxLen) {
    return `${label}は ${maxLen} 文字以内で入力してください（現在 ${raw.length} 文字）。`;
  }
  return null;
}

function validateRulesText(raw: string): string | null {
  const baseErr = validateOptionalMultiline(raw, "守るべき決まり", MAX_RULES_TOTAL_LEN);
  if (baseErr) return baseErr;
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.length > MAX_RULE_LINE_LEN) {
      return `守るべき決まりの ${i + 1} 行目が ${MAX_RULE_LINE_LEN} 文字を超えています（現在 ${line.length} 文字）。`;
    }
  }
  return null;
}

function formatShortIso(iso: string): string {
  if (!iso) return "";
  return iso.replace("T", " ").slice(0, 16);
}

function safeBuildFallbackThumb(asset: AssetLibraryEntryDto_Serialize): string | null {
  try {
    const uri = buildAssetThumbnailDataUri(asset);
    return typeof uri === "string" && uri.trim().length > 0 ? uri : null;
  } catch {
    return null;
  }
}

function SampleSnapshotCard({
  sample,
  libraryById,
  resolveAssetThumbUrl,
  badgeLabel,
  badgeClass,
}: {
  sample: LinkedSampleRef;
  libraryById: ReadonlyMap<string, AssetLibraryEntryDto_Serialize>;
  resolveAssetThumbUrl: (asset: AssetLibraryEntryDto_Serialize) => string;
  badgeLabel?: string;
  badgeClass?: string;
}) {
  const asset = libraryById.get(sample.assetId) ?? null;
  const primarySrc = asset ? resolveAssetThumbUrl(asset)?.trim() || null : null;
  const fallbackSrc = asset ? safeBuildFallbackThumb(asset) : null;
  const identityKey = `${asset?.id ?? sample.assetId}|${primarySrc ?? ""}|${fallbackSrc ?? ""}`;
  const [stageState, setStageState] = useState<{
    readonly key: string;
    readonly stage: "primary" | "fallback" | "broken";
  }>({ key: identityKey, stage: primarySrc ? "primary" : fallbackSrc ? "fallback" : "broken" });

  const stage =
    stageState.key === identityKey
      ? stageState.stage
      : primarySrc
        ? "primary"
        : fallbackSrc
          ? "fallback"
          : "broken";

  const thumbSrc = stage === "primary" ? primarySrc : stage === "fallback" ? fallbackSrc : null;

  return (
    <div className="flex items-center gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
      {thumbSrc ? (
        <img
          src={thumbSrc}
          alt={asset?.title || sample.capturedTitle}
          onError={() => {
            if (stage === "primary" && fallbackSrc && fallbackSrc !== primarySrc) {
              setStageState({ key: identityKey, stage: "fallback" });
            } else {
              setStageState({ key: identityKey, stage: "broken" });
            }
          }}
          className="h-9 w-11 shrink-0 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] object-cover"
        />
      ) : (
        <div
          data-testid="bible-version-sample-thumb-fallback"
          className="flex h-9 w-11 shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[10px] text-[var(--text-muted)]"
        >
          見本
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1">
          {badgeLabel && (
            <span
              className={`rounded-[2px] border px-1 py-0.5 text-[10px] font-semibold leading-none ${badgeClass ?? ""}`}
            >
              {badgeLabel}
            </span>
          )}
          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {sample.roleLabel}
          </span>
        </div>
        <div className="mt-0.5 truncate text-[11px] font-semibold text-[var(--text-primary)]">
          {asset?.title || sample.capturedTitle || "見本素材"}
        </div>
        {sample.note && (
          <div className="truncate text-[10px] text-[var(--text-secondary)]">{sample.note}</div>
        )}
      </div>
    </div>
  );
}

export function BibleVersionPanel({
  context,
  entries,
  selectedEntry,
  libraryEntries,
  timeline = null,
  resolveAssetThumbUrl,
  onSelectEntry,
}: BibleVersionPanelProps) {
  const versionState = useBibleVersionState();
  const castingState = useShotCastingState();
  const contextKey = buildContextKey(context);

  const [composerOpen, setComposerOpen] = useState(false);
  const [draftReason, setDraftReason] = useState("");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftDisambig, setDraftDisambig] = useState("");
  const [draftSummary, setDraftSummary] = useState("");
  const [draftRulesText, setDraftRulesText] = useState("");
  const [draftDetails, setDraftDetails] = useState("");
  const [draftSamples, setDraftSamples] = useState<LinkedSampleRef[]>([]);

  const [compareFromId, setCompareFromId] = useState<string>("");
  const [compareToId, setCompareToId] = useState<string>("");
  const [selectionOverrides, setSelectionOverrides] = useState<Record<string, boolean>>({});
  const [applyReason, setApplyReason] = useState("");
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({});

  const [addScopeOpen, setAddScopeOpen] = useState(false);
  const [newScopeKind, setNewScopeKind] = useState<AdoptionScopeKind>("episode");
  const [newScopeTitle, setNewScopeTitle] = useState("");
  const [newScopePinned, setNewScopePinned] = useState(false);
  const [newScopeVersionId, setNewScopeVersionId] = useState("");
  const [newScopeReason, setNewScopeReason] = useState("");
  const [undoStack, setUndoStack] = useState<BibleVersionUndoStack>(() =>
    createEmptyBibleVersionUndoStack(),
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [filterStatus, setFilterStatus] = useState<BibleVersionFilterStatus>("all");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareText, setShareText] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<BibleVersionDuplicatePolicy>("skip");
  const [toolFeedback, setToolFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<VersionFieldErrorKey, string>>>({});
  const fieldErrorsRef = useRef<Partial<Record<VersionFieldErrorKey, string>>>(fieldErrors);
  fieldErrorsRef.current = fieldErrors;

  const selfMutationRef = useRef(false);
  const prevDocRef = useRef(versionState.document);
  const prevContextKeyRef = useRef(contextKey);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const actionLockRef = useRef(false);

  const activeEntry = selectedEntry ?? entries[0] ?? null;
  const activeEntryId = activeEntry?.entryId ?? null;
  const prevEntryIdRef = useRef<string | null>(activeEntryId);

  const acquireSameTickLock = (): boolean => {
    if (actionLockRef.current) return false;
    actionLockRef.current = true;
    queueMicrotask(() => {
      actionLockRef.current = false;
    });
    return true;
  };

  const releaseSameTickLock = () => {
    actionLockRef.current = false;
  };

  const setFieldError = useCallback((key: VersionFieldErrorKey, message: string | null) => {
    setFieldErrors((prev) => {
      if (!message) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === message) return prev;
      return { ...prev, [key]: message };
    });
  }, []);

  const showError = useCallback((text: string) => {
    setToolFeedback({ tone: "error", text });
  }, []);

  const showOk = useCallback((text: string) => {
    bibleVersionActions.clearAlert();
    setToolFeedback({ tone: "ok", text });
  }, []);

  const clearFieldErrorAndFeedback = useCallback((key: VersionFieldErrorKey) => {
    if (!(key in fieldErrorsRef.current)) return;
    const nextErrors = { ...fieldErrorsRef.current };
    delete nextErrors[key];
    fieldErrorsRef.current = nextErrors;
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length === 0) {
      setToolFeedback((prev) => (prev?.tone === "error" ? null : prev));
    }
  }, []);

  const clearSearchFilter = useCallback(() => {
    setSearchQuery("");
    clearFieldErrorAndFeedback("search");
  }, [clearFieldErrorAndFeedback]);

  // Reset undo stack on external doc or context change
  useEffect(() => {
    if (prevContextKeyRef.current !== contextKey) {
      prevContextKeyRef.current = contextKey;
      selfMutationRef.current = false;
      actionLockRef.current = false;
      prevDocRef.current = versionState.document;
      setUndoStack(createEmptyBibleVersionUndoStack());
      setComposerOpen(false);
      setAddScopeOpen(false);
      setShareOpen(false);
      setShareText("");
      setCompareFromId("");
      setCompareToId("");
      setSelectionOverrides({});
      setExpandedHistoryIds({});
      setApplyReason("");
      setNewScopeTitle("");
      setNewScopeReason("");
      setNewScopePinned(false);
      setToolFeedback(null);
      setFieldErrors({});
      bibleVersionActions.clearAlert();
      return;
    }
    if (selfMutationRef.current) {
      selfMutationRef.current = false;
      prevDocRef.current = versionState.document;
      return;
    }
    if (prevDocRef.current !== versionState.document) {
      prevDocRef.current = versionState.document;
      setUndoStack(createEmptyBibleVersionUndoStack());
    }
  }, [contextKey, versionState.document]);

  // Cleanup entry-scoped state on external or sidebar activeEntry change
  useEffect(() => {
    if (prevEntryIdRef.current === activeEntryId) return;
    prevEntryIdRef.current = activeEntryId;
    actionLockRef.current = false;
    setComposerOpen(false);
    setAddScopeOpen(false);
    setShareText("");
    setCompareFromId("");
    setCompareToId("");
    setSelectionOverrides({});
    setExpandedHistoryIds({});
    setApplyReason("");
    setNewScopeTitle("");
    setNewScopeReason("");
    setNewScopePinned(false);
    setToolFeedback(null);
    setFieldErrors({});
    bibleVersionActions.clearAlert();
  }, [activeEntryId]);

  const tryClearFocusedSearch = useCallback((): boolean => {
    if (
      typeof document !== "undefined" &&
      searchInputRef.current &&
      document.activeElement === searchInputRef.current &&
      searchQueryRef.current.length > 0
    ) {
      clearSearchFilter();
      return true;
    }
    return false;
  }, [clearSearchFilter]);

  // Capture-phase window Escape listener (blocks repeat & IME, clears focused search first)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onCaptureKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isImeComposingKeyEvent(event)) return;
      if (
        searchInputRef.current &&
        typeof document !== "undefined" &&
        document.activeElement === searchInputRef.current
      ) {
        if (event.repeat) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        if (searchQueryRef.current.length > 0) {
          event.preventDefault();
          event.stopImmediatePropagation();
          clearSearchFilter();
        }
      }
    };
    window.addEventListener("keydown", onCaptureKeyDown, true);
    return () => window.removeEventListener("keydown", onCaptureKeyDown, true);
  }, [clearSearchFilter]);

  // LIFO Escape handlers for overlays (only while activeEntry exists)
  const hasEntry = activeEntry !== null;
  useEffect(() => {
    if (!hasEntry || !composerOpen) return;
    return registerModalEscapeHandler(() => {
      if (tryClearFocusedSearch()) return;
      setComposerOpen(false);
    });
  }, [composerOpen, hasEntry, tryClearFocusedSearch]);

  useEffect(() => {
    if (!hasEntry || !addScopeOpen) return;
    return registerModalEscapeHandler(() => {
      if (tryClearFocusedSearch()) return;
      setAddScopeOpen(false);
    });
  }, [addScopeOpen, hasEntry, tryClearFocusedSearch]);

  useEffect(() => {
    if (!hasEntry || !shareOpen) return;
    return registerModalEscapeHandler(() => {
      if (tryClearFocusedSearch()) return;
      setShareOpen(false);
    });
  }, [hasEntry, shareOpen, tryClearFocusedSearch]);

  const pushUndoAfterSuccess = useCallback(
    (prevDoc: typeof versionState.document, label: string) => {
      selfMutationRef.current = true;
      setUndoStack((prev) =>
        pushBibleVersionUndo(prev, prevDoc, label, BIBLE_VERSION_HISTORY_LIMIT),
      );
    },
    [],
  );

  const applyDocViaStorage = useCallback(
    (
      nextDoc: typeof versionState.document,
    ): { readonly ok: true } | { readonly ok: false; readonly error: string } => {
      const storage = (globalThis as { localStorage?: Storage }).localStorage;
      if (!storage || typeof storage.setItem !== "function") {
        return {
          ok: false,
          error:
            "保存領域を利用できないため変更を保存できませんでした。既存データを保持しています。",
        };
      }
      try {
        storage.setItem(BIBLE_VERSIONS_STORAGE_KEY, JSON.stringify(nextDoc));
      } catch (err) {
        return {
          ok: false,
          error: `変更の保存に失敗しました（容量上限や保存制限を確認してください）: ${formatErr(err, "保存エラー")}`,
        };
      }
      try {
        selfMutationRef.current = true;
        bibleVersionActions.reloadFromStorage();
      } catch (err) {
        selfMutationRef.current = false;
        return {
          ok: false,
          error: `保存後の再読み込みに失敗しました: ${formatErr(err, "再読込エラー")}`,
        };
      }
      return { ok: true };
    },
    [],
  );

  const handlePanelUndo = () => {
    if (!acquireSameTickLock()) return;
    const res = undoBibleVersion(undoStack, versionState.document);
    if (!res) return;
    const persisted = applyDocViaStorage(res.nextDoc);
    if (!persisted.ok) {
      showError(persisted.error);
      return;
    }
    setUndoStack(res.nextStack);
    showOk(`「${res.label}」を取り消しました。`);
  };

  const handlePanelRedo = () => {
    if (!acquireSameTickLock()) return;
    const res = redoBibleVersion(undoStack, versionState.document);
    if (!res) return;
    const persisted = applyDocViaStorage(res.nextDoc);
    if (!persisted.ok) {
      showError(persisted.error);
      return;
    }
    setUndoStack(res.nextStack);
    showOk(`「${res.label}」を進め直しました。`);
  };

  // Ensure baseline v1 exists for the selected entry automatically
  useEffect(() => {
    if (!activeEntry) return;
    try {
      bibleVersionActions.ensureBaselineForEntry(activeEntry);
    } catch (err) {
      showError(`初版の初期化に失敗しました: ${formatErr(err, "不明なエラー")}`);
    }
  }, [activeEntry, showError]);

  const libraryById = useMemo(
    () => new Map(libraryEntries.map((asset) => [asset.id, asset])),
    [libraryEntries],
  );

  const timelineCuts = useMemo(
    () => extractTimelineCuts(timeline, castingState.document.manualCuts, context.projectId),
    [castingState.document.manualCuts, context.projectId, timeline],
  );

  const revisions: BibleEntryRevision[] = useMemo(
    () => (activeEntry ? getEntryRevisions(versionState.document, activeEntry.entryId) : []),
    [activeEntry, versionState.document],
  );

  const adoptions = useMemo(
    () => (activeEntry ? getAdoptionsForEntry(versionState.document, activeEntry.entryId) : []),
    [activeEntry, versionState.document],
  );

  const effectiveToId = useMemo(() => {
    if (revisions.length === 0) return "";
    if (compareToId && revisions.some((r) => r.versionId === compareToId)) {
      return compareToId;
    }
    return revisions[revisions.length - 1].versionId;
  }, [compareToId, revisions]);

  const effectiveFromId = useMemo(() => {
    if (revisions.length === 0) return "";
    if (compareFromId && revisions.some((r) => r.versionId === compareFromId)) {
      return compareFromId;
    }
    if (revisions.length >= 2) {
      const toIdx = revisions.findIndex((r) => r.versionId === effectiveToId);
      const prevIdx = toIdx > 0 ? toIdx - 1 : 0;
      return revisions[prevIdx].versionId;
    }
    return revisions[0].versionId;
  }, [compareFromId, effectiveToId, revisions]);

  const impactPreview = useMemo(() => {
    if (!activeEntry || !effectiveFromId || !effectiveToId) return null;
    return buildRevisionImpactPreview(versionState.document, {
      entryId: activeEntry.entryId,
      fromVersionId: effectiveFromId,
      toVersionId: effectiveToId,
      castingDoc: castingState.document,
      timelineCuts,
      activeProjectId: context.projectId,
    });
  }, [
    activeEntry,
    castingState.document,
    context.projectId,
    effectiveFromId,
    effectiveToId,
    timelineCuts,
    versionState.document,
  ]);

  const isScopeSelected = (item: RevisionImpactScopeItem): boolean => {
    if (item.protectedByPin || item.isAlreadyOnTarget) return false;
    const key = `${effectiveToId}::${item.record.recordId}`;
    if (key in selectionOverrides) {
      return selectionOverrides[key];
    }
    return item.defaultSelected;
  };

  const openRevisionComposer = () => {
    if (!activeEntry) return;
    const latest = revisions[revisions.length - 1];
    const base = latest?.snapshot ?? {
      kind: activeEntry.kind,
      title: activeEntry.title,
      disambiguationTag: activeEntry.disambiguationTag,
      summary: activeEntry.summary,
      rules: activeEntry.rules,
      details: activeEntry.details,
      linkedSamples: activeEntry.linkedSamples,
    };
    setDraftReason("");
    setDraftTitle(base.title);
    setDraftDisambig(base.disambiguationTag);
    setDraftSummary(base.summary);
    setDraftRulesText(base.rules.join("\n"));
    setDraftDetails(base.details);
    setDraftSamples([...base.linkedSamples]);
    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next.draftReason;
      delete next.draftTitle;
      delete next.draftDisambig;
      delete next.draftSummary;
      delete next.draftRules;
      delete next.draftDetails;
      return next;
    });
    setComposerOpen(true);
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    const err = validateOptionalSingleLine(value, "検索語", MAX_SEARCH_LEN);
    if (err) {
      setFieldError("search", err);
      showError(err);
      return;
    }
    clearFieldErrorAndFeedback("search");
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(event) || event.repeat) return;
    if (event.key === "Escape" && !hasActiveModalEscapeHandler() && searchQuery.length > 0) {
      event.preventDefault();
      clearSearchFilter();
    }
  };

  const handleCreateRevision = () => {
    if (!activeEntry || !acquireSameTickLock()) return;
    const errReason = validateOptionalSingleLine(draftReason, "変更理由", MAX_REASON_LEN);
    const errTitle = validateRequiredSingleLine(draftTitle, "改訂後の名称", MAX_TITLE_LEN);
    const errDisambig = validateOptionalSingleLine(draftDisambig, "区別メモ", MAX_DISAMBIG_LEN);
    const errSummary = validateOptionalMultiline(draftSummary, "要点", MAX_SUMMARY_LEN);
    const errRules = validateRulesText(draftRulesText);
    const errDetails = validateOptionalMultiline(draftDetails, "詳細説明", MAX_DETAILS_LEN);

    setFieldError("draftReason", errReason);
    setFieldError("draftTitle", errTitle);
    setFieldError("draftDisambig", errDisambig);
    setFieldError("draftSummary", errSummary);
    setFieldError("draftRules", errRules);
    setFieldError("draftDetails", errDetails);

    const firstErr = errReason ?? errTitle ?? errDisambig ?? errSummary ?? errRules ?? errDetails;
    if (firstErr) {
      releaseSameTickLock();
      showError(firstErr);
      return;
    }

    setToolFeedback(null);
    const prevDoc = versionState.document;
    const prevLatest = revisions[revisions.length - 1];
    const rules = draftRulesText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    let created: BibleEntryRevision;
    try {
      created = bibleVersionActions.createRevision(activeEntry, {
        changeReason: draftReason.trim() || `v${revisions.length + 1} 改訂`,
        snapshotPatch: {
          kind: activeEntry.kind,
          title: draftTitle.trim(),
          disambiguationTag: draftDisambig.trim(),
          summary: draftSummary.trim(),
          rules,
          details: draftDetails.trim(),
          linkedSamples: draftSamples,
        },
      });
    } catch (err) {
      showError(`新版の作成に失敗しました: ${formatErr(err, "不明なエラー")}`);
      return;
    }
    if (getBibleVersionState().document !== prevDoc) {
      pushUndoAfterSuccess(prevDoc, "新版改訂作成");
    }
    setComposerOpen(false);
    setToolFeedback(null);
    if (prevLatest) {
      setCompareFromId(prevLatest.versionId);
    }
    setCompareToId(created.versionId);
  };

  const handleToggleDraftSample = (asset: AssetLibraryEntryDto_Serialize) => {
    setDraftSamples((prev) => {
      if (prev.some((s) => s.assetId === asset.id)) {
        return prev.filter((s) => s.assetId !== asset.id);
      }
      return [
        ...prev,
        {
          assetId: asset.id,
          roleLabel: asset.kind === "audio" ? "音の見本" : "改訂見本",
          capturedTitle: asset.title,
          capturedKind: asset.kind,
          note: "新版で追加した見本",
          linkedAtIso: new Date().toISOString(),
        },
      ];
    });
  };

  const handleLoadPreset = (preset: BibleVersionPresetKind) => {
    if (!activeEntry || !acquireSameTickLock()) return;
    setToolFeedback(null);
    const prevDoc = versionState.document;
    let res: ReturnType<typeof bibleVersionActions.loadScenarioPreset>;
    try {
      res = bibleVersionActions.loadScenarioPreset(activeEntry, preset, context);
    } catch (err) {
      showError(`改訂検証プリセットの読込に失敗しました: ${formatErr(err, "不明なエラー")}`);
      return;
    }
    if (getBibleVersionState().document !== prevDoc) {
      pushUndoAfterSuccess(prevDoc, "改訂検証プリセット読込");
    }
    setCompareFromId(res.v1.versionId);
    setCompareToId(res.v2.versionId);
    setToolFeedback(null);

    try {
      const ep2ProjectId = context.projectId || "proj_ep02_wip";
      const existingEp2Cut = castingState.document.manualCuts.find(
        (c) => c.projectId === ep2ProjectId,
      );
      const cutId =
        existingEp2Cut?.clipId ??
        (preset === "costume_revision" ? "cut_ep2_flashback" : "cut_ep2_limited_color");
      if (!existingEp2Cut) {
        shotCastingActions.addManualCut({
          clipId: cutId,
          name:
            preset === "costume_revision"
              ? "C02_第2話・回想カット（上着例外）"
              : "C02_第2弾・限定カラー訴求カット",
          durationMs: 3500,
        });
      }
      shotCastingActions.setCastMemberField(
        "cut",
        cutId,
        {
          entryId: activeEntry.entryId,
          subjectKind: preset === "costume_revision" ? "character" : "product",
          fallbackTitle: activeEntry.title,
        },
        "costumeOrColor",
        overrideField(
          preset === "costume_revision"
            ? "黄色いレインコート（回想カット固有例外）"
            : "春限定サクラピンク（カット固有例外）",
          preset === "costume_revision"
            ? "回想カットだけ雨用上着を固定"
            : "限定カラーカットだけ特別色を固定",
        ),
      );
    } catch (err) {
      showError(`例外カットの登録に失敗しました: ${formatErr(err, "不明なエラー")}`);
    }
  };

  const handleRegisterScope = () => {
    if (!activeEntry || !acquireSameTickLock()) return;
    const errTitle = validateRequiredSingleLine(newScopeTitle, "対象名", MAX_SCOPE_TITLE_LEN);
    const errReason = validateOptionalSingleLine(newScopeReason, "採用理由", MAX_REASON_LEN);
    const targetVersionId = newScopeVersionId || revisions[0]?.versionId || "";
    const versionValid = Boolean(
      targetVersionId && revisions.some((r) => r.versionId === targetVersionId),
    );
    const errVersion = versionValid ? null : "有効な初期採用版を選択してください。";

    setFieldError("newScopeTitle", errTitle);
    setFieldError("newScopeReason", errReason);
    setFieldError("newScopeVersion", errVersion);

    const firstErr = errTitle ?? errReason ?? errVersion;
    if (firstErr) {
      releaseSameTickLock();
      showError(firstErr);
      return;
    }

    setToolFeedback(null);
    const prevDoc = versionState.document;
    const slug = `scope_${Date.now().toString(36)}`;
    let record: ReturnType<typeof bibleVersionActions.registerAdoption>;
    try {
      record = bibleVersionActions.registerAdoption({
        entryId: activeEntry.entryId,
        scopeKind: newScopeKind,
        scopeId: slug,
        projectId: context.projectId ?? slug,
        projectTitle: newScopeTitle.trim(),
        seriesId: context.seriesId,
        episodeId: newScopeKind === "episode" ? slug : null,
        scopeTitle: newScopeTitle.trim(),
        adoptedVersionId: targetVersionId,
        pinned: newScopePinned,
        approved: newScopePinned,
        adoptedReason:
          newScopeReason.trim() ||
          (newScopePinned ? "承認済み・公開済として固定" : "制作開始時の採用版"),
      });
    } catch (err) {
      showError(`作品・話の登録に失敗しました: ${formatErr(err, "不明なエラー")}`);
      return;
    }
    if (!record) {
      showError("指定された版が見つからないため採用登録できませんでした。");
      return;
    }
    if (getBibleVersionState().document !== prevDoc) {
      pushUndoAfterSuccess(prevDoc, `範囲「${newScopeTitle.trim()}」登録`);
    }
    setAddScopeOpen(false);
    setNewScopeTitle("");
    setNewScopeReason("");
    setNewScopePinned(false);
    showOk(`「${record.scopeTitle}」を登録しました。`);
  };

  const checkedRecordIds = useMemo(() => {
    if (!impactPreview) return [];
    return impactPreview.impactedScopes
      .filter((item) => {
        if (item.protectedByPin || item.isAlreadyOnTarget) return false;
        const key = `${effectiveToId}::${item.record.recordId}`;
        return key in selectionOverrides ? selectionOverrides[key] : item.defaultSelected;
      })
      .map((item) => item.record.recordId);
  }, [effectiveToId, impactPreview, selectionOverrides]);

  const handleApplySelected = () => {
    if (!activeEntry || !impactPreview || !acquireSameTickLock()) return;
    const errReason = validateOptionalSingleLine(applyReason, "反映理由メモ", MAX_REASON_LEN);
    setFieldError("applyReason", errReason);
    if (errReason) {
      releaseSameTickLock();
      showError(errReason);
      return;
    }
    setToolFeedback(null);
    const prevDoc = versionState.document;
    let res: ReturnType<typeof bibleVersionActions.applyRevisionToSelected>;
    try {
      res = bibleVersionActions.applyRevisionToSelected({
        entryId: activeEntry.entryId,
        targetVersionId: impactPreview.diff.toRevision.versionId,
        selectedRecordIds: checkedRecordIds,
        reason: applyReason.trim() || undefined,
      });
    } catch (err) {
      showError(`選択範囲への反映に失敗しました: ${formatErr(err, "不明なエラー")}`);
      return;
    }
    if (res.appliedRecordIds.length > 0 && getBibleVersionState().document !== prevDoc) {
      pushUndoAfterSuccess(prevDoc, "選択範囲への版反映");
      setApplyReason("");
      setToolFeedback(null);
    }
  };

  const filteredEntries = useMemo(
    () =>
      filterBibleVersionEntries(entries, versionState.document, {
        query: searchQuery,
        status: filterStatus,
      }),
    [entries, versionState.document, searchQuery, filterStatus],
  );

  const filteredRevisions = useMemo(
    () =>
      activeEntry
        ? filterBibleRevisions(revisions, adoptions, versionState.document, activeEntry.entryId, {
            query: searchQuery,
            status: filterStatus,
          })
        : [],
    [activeEntry, adoptions, filterStatus, revisions, searchQuery, versionState.document],
  );

  if (!activeEntry) {
    return (
      <section
        data-testid="bible-version-empty"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] p-6 text-center"
      >
        <Layers className="h-7 w-7 text-[var(--text-muted)]" />
        <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
          版管理する設定資料がありません
        </h2>
        <p className="max-w-md text-[11px] text-[var(--text-secondary)]">
          先に「設定記事・見本」タブから衣装や商品などの設定を追加すると、ここで版を重ねて管理できます。
        </p>
      </section>
    );
  }

  const handleExportReport = (format: "md" | "csv" | "json") => {
    try {
      const input = { entry: activeEntry, doc: versionState.document };
      if (format === "md") {
        setShareText(exportBibleVersionMarkdown(input));
        setFieldError("shareText", null);
        showOk("版台帳（Markdown・内部識別子と絶対パスなし）を書き出しました。");
        return;
      }
      if (format === "csv") {
        setShareText(exportBibleVersionCsv(input));
        setFieldError("shareText", null);
        showOk("版台帳（CSV・UTF-8 BOM および数式対策付き）を書き出しました。");
        return;
      }
      setShareText(exportBibleVersionJson(input));
      setFieldError("shareText", null);
      showOk("共有データ（JSON・内部識別子と絶対パスなし）を書き出しました。");
    } catch (err) {
      showError(`版台帳の書き出しに失敗しました: ${formatErr(err, "不明なエラー")}`);
    }
  };

  const handleImportPack = () => {
    if (!acquireSameTickLock()) return;
    if (!shareText.trim()) {
      releaseSameTickLock();
      const msg = "読み込む JSON テキストが空です。";
      setFieldError("shareText", msg);
      showError(msg);
      return;
    }
    const byteLen = utf8ByteLength(shareText);
    if (byteLen > MAX_IMPORT_UTF8_BYTES) {
      releaseSameTickLock();
      const msg = `共有データが 5 MB 上限を超えています（現在 ${byteLen.toLocaleString()} バイト）。読み込みを中止しました。`;
      setFieldError("shareText", msg);
      showError(msg);
      return;
    }
    let res: ReturnType<typeof importBibleVersionPack>;
    try {
      res = importBibleVersionPack(versionState.document, activeEntry, shareText, duplicatePolicy);
    } catch (err) {
      releaseSameTickLock();
      const msg = `共有データの解析に失敗しました: ${formatErr(err, "形式を確認してください")}`;
      setFieldError("shareText", msg);
      showError(msg);
      return;
    }
    if (!res.ok) {
      releaseSameTickLock();
      setFieldError("shareText", res.message);
      showError(res.message);
      return;
    }
    const effectiveChanges = res.addedRevisions + res.addedAdoptions + res.updatedAdoptions;
    if (effectiveChanges === 0) {
      releaseSameTickLock();
      const msg = `取り込める新規・更新データがありませんでした。${res.message}`;
      setFieldError("shareText", msg);
      showError(msg);
      return;
    }
    const prevDoc = versionState.document;
    const persisted = applyDocViaStorage(res.nextDoc);
    if (!persisted.ok) {
      setFieldError("shareText", persisted.error);
      showError(persisted.error);
      return;
    }
    setFieldError("shareText", null);
    pushUndoAfterSuccess(prevDoc, "共有版台帳取り込み");
    showOk(res.message);
  };

  // Unified exclusive notification banner: error/warning from EITHER source always wins over status/ok
  const storeAlert = versionState.lastAlert;
  const storeIsAlert = storeAlert?.tone === "danger" || storeAlert?.tone === "warning";
  const toolIsAlert = toolFeedback?.tone === "error";

  const unifiedBanner: {
    readonly testId: "bible-version-tool-feedback" | "bible-version-alert";
    readonly isAlert: boolean;
    readonly tone: "danger" | "warning" | "success" | "info";
    readonly text: string;
    readonly canDismissStore: boolean;
  } | null = toolIsAlert
    ? {
        testId: "bible-version-tool-feedback",
        isAlert: true,
        tone: "danger",
        text: toolFeedback.text,
        canDismissStore: false,
      }
    : storeIsAlert && storeAlert
      ? {
          testId: "bible-version-alert",
          isAlert: true,
          tone: storeAlert.tone,
          text: storeAlert.message,
          canDismissStore: true,
        }
      : toolFeedback
        ? {
            testId: "bible-version-tool-feedback",
            isAlert: false,
            tone: "success",
            text: toolFeedback.text,
            canDismissStore: false,
          }
        : storeAlert
          ? {
              testId: "bible-version-alert",
              isAlert: false,
              tone: storeAlert.tone === "success" ? "success" : "info",
              text: storeAlert.message,
              canDismissStore: true,
            }
          : null;

  const newestFirstRevisions = [...filteredRevisions].reverse();
  const pillKeys = impactPreview ? buildOccurrenceKeys(impactPreview.diff.changeSummaryItems) : [];
  const beforeRuleKeys = impactPreview
    ? buildOccurrenceKeys(impactPreview.diff.fromRevision.snapshot.rules)
    : [];
  const afterRuleKeys = impactPreview
    ? buildOccurrenceKeys(impactPreview.diff.toRevision.snapshot.rules)
    : [];
  const beforeSampleKeys = impactPreview
    ? buildOccurrenceKeys(
        impactPreview.diff.fromRevision.snapshot.linkedSamples.map((r) => r.assetId),
      )
    : [];
  const afterSampleKeys = impactPreview
    ? buildOccurrenceKeys(
        impactPreview.diff.toRevision.snapshot.linkedSamples.map((r) => r.assetId),
      )
    : [];

  return (
    <div
      data-testid="bible-version-panel"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] md:flex-row"
    >
      {/* Top/Left Sidebar: Setting Selector + Frame.io Version Stack */}
      <aside
        data-testid="bible-version-sidebar"
        aria-label="設定の選択と版スタック"
        className="flex max-h-[42vh] min-h-[180px] w-full shrink-0 flex-col overflow-y-auto border-b border-[var(--border-default)] bg-[var(--bg-panel)] md:max-h-none md:min-h-0 md:w-[300px] md:overflow-hidden md:border-r md:border-b-0 xl:w-[330px]"
      >
        {/* Entry Picker */}
        <div className="shrink-0 space-y-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              対象の設定資料（{entries.length} 件）
            </span>
            <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--accent-focus)]">
              全 {revisions.length} 版
            </span>
          </div>

          <div data-testid="bible-version-filter-bar" className="space-y-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                ref={searchInputRef}
                type="text"
                data-testid="bible-version-search-input"
                aria-label="資料・版を検索"
                aria-invalid={Boolean(fieldErrors.search) || undefined}
                aria-describedby={fieldErrors.search ? FEEDBACK_ELEMENT_ID : undefined}
                value={searchQuery}
                onChange={(e) => handleSearchChange(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="資料名・改訂理由・見本名で検索"
                className={`h-[24px] w-full rounded-[3px] border bg-[var(--bg-canvas)] pr-6 pl-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                  fieldErrors.search
                    ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                }`}
              />
              {searchQuery.length > 0 && (
                <button
                  type="button"
                  data-testid="bible-version-search-clear-btn"
                  aria-label="検索語をクリア"
                  onClick={clearSearchFilter}
                  className="absolute top-1/2 right-1 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { key: "all", label: "すべて" },
                  { key: "adopted", label: "採用済" },
                  { key: "unadopted", label: "未採用" },
                  { key: "protected", label: "削除保護" },
                ] as const
              ).map((item) => {
                const active = filterStatus === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-testid={`bible-version-filter-${item.key}`}
                    aria-pressed={active}
                    onClick={() => setFilterStatus(item.key)}
                    className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span
                data-testid="bible-version-filter-count"
                className="truncate font-mono text-[var(--text-muted)] tabular-nums"
              >
                資料 {filteredEntries.length} / {entries.length}・版 {filteredRevisions.length} /{" "}
                {revisions.length}
              </span>
              {(searchQuery.length > 0 || filterStatus !== "all") && (
                <button
                  type="button"
                  data-testid="bible-version-filter-clear-btn"
                  onClick={() => {
                    clearSearchFilter();
                    setFilterStatus("all");
                    if (toolFeedback?.tone === "error") {
                      setToolFeedback(null);
                    }
                  }}
                  className="inline-flex h-[18px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5 shrink-0" />
                  <span>解除</span>
                </button>
              )}
            </div>
          </div>

          <div className="max-h-[120px] space-y-1 overflow-y-auto pr-0.5 md:max-h-[140px]">
            {filteredEntries.length === 0 ? (
              <div
                data-testid="bible-version-entries-empty"
                className="rounded-[3px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
              >
                一致する設定資料はありません。
              </div>
            ) : (
              filteredEntries.map((entry) => {
                const isSelected = entry.entryId === activeEntry.entryId;
                const entryRevs = getEntryRevisions(versionState.document, entry.entryId);
                const entryAdoptions = getAdoptionsForEntry(versionState.document, entry.entryId);
                const latestLabel =
                  entryRevs.length > 0 ? entryRevs[entryRevs.length - 1].label : "v1";
                const pinnedCount = entryAdoptions.filter((a) => a.pinned).length;
                return (
                  <button
                    key={entry.entryId}
                    type="button"
                    data-testid={`bible-version-entry-btn-${entry.entryId}`}
                    onClick={() => {
                      onSelectEntry(entry.entryId);
                      setCompareFromId("");
                      setCompareToId("");
                      setComposerOpen(false);
                      setAddScopeOpen(false);
                      setShareText("");
                      setToolFeedback(null);
                      setFieldErrors({});
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-[4px] border px-2 py-1.5 text-left transition-colors ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <WorldBibleKindIcon
                        kind={entry.kind}
                        className="h-3 w-3 shrink-0 text-[var(--accent-focus)]"
                      />
                      <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                        {entry.title}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10px] font-bold text-[var(--text-primary)]">
                        {latestLabel}
                      </span>
                      {pinnedCount > 0 && (
                        <span
                          title={`承認済み固定 ${pinnedCount} 件`}
                          className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]"
                        >
                          <Lock className="h-2.5 w-2.5" />
                          <span>{pinnedCount}</span>
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Version Stack List */}
        <div className="flex shrink-0 flex-col md:min-h-0 md:flex-1 md:overflow-hidden">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                版スタック（新しい順）
              </span>
            </div>
            <button
              type="button"
              data-testid="bible-version-open-composer-btn"
              onClick={openRevisionComposer}
              className={`inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] px-2 text-[10px] font-semibold ${PRIMARY_ACTION_BTN_CLS}`}
            >
              <Plus className="h-3 w-3 shrink-0" />
              <span>新版を作成</span>
            </button>
          </div>

          <div
            data-testid="bible-version-stack-list"
            className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5"
          >
            {newestFirstRevisions.length === 0 ? (
              <div
                data-testid="bible-version-stack-empty"
                className="rounded-[4px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-4 text-center text-[10px] text-[var(--text-muted)]"
              >
                条件に一致する版はありません。
              </div>
            ) : null}
            {newestFirstRevisions.map((rev) => {
              const adoptingScopes = adoptions.filter((a) => a.adoptedVersionId === rev.versionId);
              const pinnedScopes = adoptingScopes.filter((a) => a.pinned);
              const deleteCheck = canDeleteRevision(
                versionState.document,
                activeEntry.entryId,
                rev.versionId,
              );
              const isCompareTo = rev.versionId === effectiveToId;
              const isCompareFrom = rev.versionId === effectiveFromId;

              return (
                <div
                  key={rev.versionId}
                  data-testid={`bible-version-card-${rev.label}`}
                  className={`rounded-[5px] border p-2.5 transition-colors ${
                    isCompareTo
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[var(--text-primary)]">
                        {rev.label}
                      </span>
                      {isCompareTo && (
                        <span className="rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1 py-0.5 text-[10px] font-semibold text-[var(--badge-folder-def-fg)]">
                          比較先
                        </span>
                      )}
                      {isCompareFrom && !isCompareTo && (
                        <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                          比較元
                        </span>
                      )}
                    </div>
                    <span className="inline-flex items-center gap-1 text-[10px] tabular-nums text-[var(--text-muted)]">
                      <Clock className="h-2.5 w-2.5" />
                      {formatShortIso(rev.createdAtIso)}
                    </span>
                  </div>

                  <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-primary)]">
                    {rev.changeReason || "変更理由なし"}
                  </p>

                  <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px]">
                    {adoptingScopes.length > 0 ? (
                      <span
                        data-testid={`bible-version-usage-${rev.label}`}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 font-semibold text-[var(--badge-main-fg)]"
                      >
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        <span>採用中 {adoptingScopes.length} 件</span>
                      </span>
                    ) : (
                      <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[var(--text-muted)]">
                        未採用
                      </span>
                    )}
                    {pinnedScopes.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 font-semibold text-[var(--tone-amber-fg)]">
                        <Lock className="h-2.5 w-2.5" />
                        <span>承認固定 {pinnedScopes.length}</span>
                      </span>
                    )}
                    <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                      見本 {rev.snapshot.linkedSamples.length} 件
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] pt-1.5">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setCompareFromId(rev.versionId)}
                        className="h-[20px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        比較元へ
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompareToId(rev.versionId)}
                        className="h-[20px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        比較先へ
                      </button>
                    </div>
                    <button
                      type="button"
                      data-testid={`bible-version-delete-btn-${rev.label}`}
                      title={deleteCheck.messageJa}
                      aria-label={
                        deleteCheck.allowed
                          ? `${rev.label} を削除`
                          : `${rev.label} は参照中または基準版のため削除保護中`
                      }
                      onClick={() => {
                        if (!acquireSameTickLock()) return;
                        setToolFeedback(null);
                        const prevDoc = versionState.document;
                        let result: ReturnType<typeof bibleVersionActions.deleteRevision>;
                        try {
                          result = bibleVersionActions.deleteRevision(
                            activeEntry.entryId,
                            rev.versionId,
                          );
                        } catch (err) {
                          showError(`版の削除に失敗しました: ${formatErr(err, "不明なエラー")}`);
                          return;
                        }
                        if (result.ok && getBibleVersionState().document !== prevDoc) {
                          pushUndoAfterSuccess(prevDoc, `${rev.label} の削除`);
                          setToolFeedback(null);
                        }
                      }}
                      className={`inline-flex h-[20px] items-center gap-1 rounded-[3px] border px-1.5 text-[10px] font-medium transition-colors ${
                        deleteCheck.allowed
                          ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                          : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
                      }`}
                    >
                      {deleteCheck.allowed ? (
                        <>
                          <Trash2 className="h-2.5 w-2.5" />
                          <span>削除</span>
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="h-2.5 w-2.5" />
                          <span>削除保護</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Preset Quick Loader */}
          <div className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
            <div className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span className="truncate">改訂検証プリセット（第1話承認済・第2話作業中）</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="bible-version-preset-costume"
                onClick={() => handleLoadPreset("costume_revision")}
                className="h-[26px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
              >
                衣装改訂シナリオ
              </button>
              <button
                type="button"
                data-testid="bible-version-preset-product"
                onClick={() => handleLoadPreset("product_rename")}
                className="h-[26px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
              >
                商品改名シナリオ
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <section
        data-testid="bible-version-main"
        className="min-h-[220px] min-w-0 flex-1 overflow-y-auto p-3 sm:p-4"
      >
        <div className="mx-auto max-w-5xl space-y-4">
          {/* Top Entry Context Banner */}
          <div className="flex flex-col gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="w-full min-w-0 space-y-0.5 sm:w-auto sm:flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${WORLD_BIBLE_KIND_META[activeEntry.kind].badgeClass}`}
                >
                  <WorldBibleKindIcon kind={activeEntry.kind} className="h-2.5 w-2.5" />
                  <span>{WORLD_BIBLE_KIND_META[activeEntry.kind].shortLabelJa}</span>
                </span>
                <h2 className="min-w-0 truncate text-[13px] font-bold text-[var(--text-primary)]">
                  {activeEntry.title}
                </h2>
                <span className="shrink-0 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                  最新 {revisions[revisions.length - 1]?.label ?? "v1"}
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                設定の改訂（新版作成）と各話での採用は分離されています。新版を作っても承認済みの話やカット固有の例外は自動で変わりません。
              </p>
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="bible-version-undo-btn"
                disabled={undoStack.past.length === 0}
                onClick={handlePanelUndo}
                title="版管理操作を1つ戻す"
                className={`inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="bible-version-redo-btn"
                disabled={undoStack.future.length === 0}
                onClick={handlePanelRedo}
                title="取り消した操作を進め直す"
                className={`inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                <span>進む</span>
              </button>
              <button
                type="button"
                data-testid="bible-version-share-toggle-btn"
                aria-expanded={shareOpen}
                onClick={() => setShareOpen((prev) => !prev)}
                className={`inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                  shareOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Share2 className="h-3 w-3 shrink-0" />
                <span>版台帳共有</span>
              </button>
              <button
                type="button"
                data-testid="bible-version-header-new-rev-btn"
                onClick={openRevisionComposer}
                className={`flex h-[28px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-3 text-[11px] font-semibold ${PRIMARY_ACTION_BTN_CLS}`}
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>新版として改訂を作成</span>
              </button>
            </div>
          </div>

          {/* Unified Exclusive Notification Banner (Alert strictly suppresses Status) */}
          {unifiedBanner && (
            <div
              id={FEEDBACK_ELEMENT_ID}
              data-testid={unifiedBanner.testId}
              role={unifiedBanner.isAlert ? "alert" : "status"}
              className={`flex items-start justify-between gap-2 rounded-[5px] border px-3 py-2 text-[11px] ${
                unifiedBanner.tone === "danger"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : unifiedBanner.tone === "warning"
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : unifiedBanner.tone === "success"
                      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--badge-main-fg)]"
                      : "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--badge-folder-def-fg)]"
              }`}
            >
              <div className="flex min-w-0 items-start gap-2">
                {unifiedBanner.tone === "danger" ? (
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                ) : unifiedBanner.tone === "warning" ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span className="min-w-0 break-words">{unifiedBanner.text}</span>
              </div>
              <button
                type="button"
                aria-label="通知を閉じる"
                onClick={() => {
                  if (unifiedBanner.testId === "bible-version-tool-feedback") {
                    setToolFeedback(null);
                  }
                  if (unifiedBanner.canDismissStore) {
                    bibleVersionActions.clearAlert();
                  }
                }}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {shareOpen && (
            <div
              data-testid="bible-version-share-drawer"
              className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="bible-version-export-md-btn"
                    onClick={() => handleExportReport("md")}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>MD書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="bible-version-export-csv-btn"
                    onClick={() => handleExportReport("csv")}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>CSV書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="bible-version-export-json-btn"
                    onClick={() => handleExportReport("json")}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>JSON書出</span>
                  </button>
                  <button
                    type="button"
                    data-testid="bible-version-import-json-btn"
                    onClick={handleImportPack}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>JSON読込</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[10px]">
                  <span className="shrink-0 text-[var(--text-muted)]">重複時:</span>
                  {(
                    [
                      { key: "skip", label: "スキップ" },
                      { key: "overwrite", label: "上書き" },
                      { key: "rename", label: "別名追加" },
                    ] as const
                  ).map((item) => {
                    const active = duplicatePolicy === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        data-testid={`bible-version-dup-${item.key}`}
                        aria-pressed={active}
                        onClick={() => setDuplicatePolicy(item.key)}
                        className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors ${
                          active
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <textarea
                data-testid="bible-version-share-textarea"
                aria-label="版台帳共有テキスト"
                aria-invalid={Boolean(fieldErrors.shareText) || undefined}
                aria-describedby={fieldErrors.shareText ? FEEDBACK_ELEMENT_ID : undefined}
                rows={4}
                value={shareText}
                onChange={(e) => {
                  setShareText(e.target.value);
                  if (fieldErrors.shareText) clearFieldErrorAndFeedback("shareText");
                }}
                placeholder="書き出した版台帳（Markdown・CSV・JSON）、または受け取った共有JSONをここへ貼り付け"
                className={`w-full resize-y rounded-[3px] border bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                  fieldErrors.shareText
                    ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                }`}
              />
            </div>
          )}

          {/* New Revision Composer */}
          {composerOpen && (
            <div
              data-testid="bible-version-composer"
              className="space-y-3 rounded-[6px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <GitBranch className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
                  <h3 className="truncate text-[12px] font-bold text-[var(--text-primary)]">
                    新版（{formatVersionLabel(revisions.length + 1)}）として改訂を作成
                  </h3>
                </div>
                <button
                  type="button"
                  aria-label="新版作成フォームを閉じる"
                  onClick={() => setComposerOpen(false)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="rounded-[4px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2.5 py-1.5 text-[11px] text-[var(--badge-folder-def-fg)]">
                ここで作成する新版は版スタックへ保存されるだけです。すでに旧版を採用・固定している話や場面は変更されません。
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                  変更理由（あとで再開したときに判断できる記録）
                </span>
                <input
                  type="text"
                  data-testid="bible-version-reason-input"
                  aria-invalid={Boolean(fieldErrors.draftReason) || undefined}
                  aria-describedby={fieldErrors.draftReason ? FEEDBACK_ELEMENT_ID : undefined}
                  value={draftReason}
                  onChange={(e) => {
                    setDraftReason(e.target.value);
                    if (fieldErrors.draftReason) {
                      const err = validateOptionalSingleLine(
                        e.target.value,
                        "変更理由",
                        MAX_REASON_LEN,
                      );
                      if (err) setFieldError("draftReason", err);
                      else clearFieldErrorAndFeedback("draftReason");
                    }
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e) || e.repeat) return;
                  }}
                  placeholder="例: 第2話から夏服仕様へ改訂・正面見本を差し替え"
                  className={`h-[30px] w-full rounded-[4px] border bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                    fieldErrors.draftReason
                      ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                  }`}
                />
              </label>

              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    改訂後の名称・正式表記
                  </span>
                  <input
                    type="text"
                    data-testid="bible-version-draft-title"
                    aria-invalid={Boolean(fieldErrors.draftTitle) || undefined}
                    aria-describedby={fieldErrors.draftTitle ? FEEDBACK_ELEMENT_ID : undefined}
                    value={draftTitle}
                    onChange={(e) => {
                      setDraftTitle(e.target.value);
                      if (fieldErrors.draftTitle) {
                        const err = validateRequiredSingleLine(
                          e.target.value,
                          "改訂後の名称",
                          MAX_TITLE_LEN,
                        );
                        if (err) setFieldError("draftTitle", err);
                        else clearFieldErrorAndFeedback("draftTitle");
                      }
                    }}
                    className={`h-[28px] w-full rounded-[4px] border bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] focus:outline-none ${
                      fieldErrors.draftTitle
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    区別メモ
                  </span>
                  <input
                    type="text"
                    data-testid="bible-version-draft-disambig"
                    aria-invalid={Boolean(fieldErrors.draftDisambig) || undefined}
                    aria-describedby={fieldErrors.draftDisambig ? FEEDBACK_ELEMENT_ID : undefined}
                    value={draftDisambig}
                    onChange={(e) => {
                      setDraftDisambig(e.target.value);
                      if (fieldErrors.draftDisambig) {
                        const err = validateOptionalSingleLine(
                          e.target.value,
                          "区別メモ",
                          MAX_DISAMBIG_LEN,
                        );
                        if (err) setFieldError("draftDisambig", err);
                        else clearFieldErrorAndFeedback("draftDisambig");
                      }
                    }}
                    className={`h-[28px] w-full rounded-[4px] border bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] focus:outline-none ${
                      fieldErrors.draftDisambig
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                  改訂後の要点（説明）
                </span>
                <textarea
                  rows={2}
                  data-testid="bible-version-draft-summary"
                  aria-invalid={Boolean(fieldErrors.draftSummary) || undefined}
                  aria-describedby={fieldErrors.draftSummary ? FEEDBACK_ELEMENT_ID : undefined}
                  value={draftSummary}
                  onChange={(e) => {
                    setDraftSummary(e.target.value);
                    if (fieldErrors.draftSummary) {
                      const err = validateOptionalMultiline(
                        e.target.value,
                        "要点",
                        MAX_SUMMARY_LEN,
                      );
                      if (err) setFieldError("draftSummary", err);
                      else clearFieldErrorAndFeedback("draftSummary");
                    }
                  }}
                  className={`w-full rounded-[4px] border bg-[var(--bg-canvas)] p-2 text-[11px] text-[var(--text-primary)] focus:outline-none ${
                    fieldErrors.draftSummary
                      ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                  }`}
                />
              </label>

              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    守るべき決まり（1行1項目）
                  </span>
                  <textarea
                    rows={3}
                    data-testid="bible-version-draft-rules"
                    aria-invalid={Boolean(fieldErrors.draftRules) || undefined}
                    aria-describedby={fieldErrors.draftRules ? FEEDBACK_ELEMENT_ID : undefined}
                    value={draftRulesText}
                    onChange={(e) => {
                      setDraftRulesText(e.target.value);
                      if (fieldErrors.draftRules) {
                        const err = validateRulesText(e.target.value);
                        if (err) setFieldError("draftRules", err);
                        else clearFieldErrorAndFeedback("draftRules");
                      }
                    }}
                    className={`w-full rounded-[4px] border bg-[var(--bg-canvas)] p-2 text-[11px] text-[var(--text-primary)] focus:outline-none ${
                      fieldErrors.draftRules
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    詳細説明・改訂補足
                  </span>
                  <textarea
                    rows={3}
                    data-testid="bible-version-draft-details"
                    aria-invalid={Boolean(fieldErrors.draftDetails) || undefined}
                    aria-describedby={fieldErrors.draftDetails ? FEEDBACK_ELEMENT_ID : undefined}
                    value={draftDetails}
                    onChange={(e) => {
                      setDraftDetails(e.target.value);
                      if (fieldErrors.draftDetails) {
                        const err = validateOptionalMultiline(
                          e.target.value,
                          "詳細説明",
                          MAX_DETAILS_LEN,
                        );
                        if (err) setFieldError("draftDetails", err);
                        else clearFieldErrorAndFeedback("draftDetails");
                      }
                    }}
                    className={`w-full rounded-[4px] border bg-[var(--bg-canvas)] p-2 text-[11px] text-[var(--text-primary)] focus:outline-none ${
                      fieldErrors.draftDetails
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                </label>
              </div>

              {/* Sample selection for new version */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                  新版に含める見本（現在 {draftSamples.length} 件選択中）
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {libraryEntries.slice(0, 8).map((asset) => {
                    const included = draftSamples.some((s) => s.assetId === asset.id);
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        data-testid={`bible-version-draft-sample-${asset.id}`}
                        onClick={() => handleToggleDraftSample(asset)}
                        className={`inline-flex h-[26px] max-w-full items-center gap-1.5 rounded-[4px] border px-2 text-[11px] transition-colors ${
                          included
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <Link2 className="h-3 w-3 shrink-0" />
                        <span className="max-w-[180px] truncate">{asset.title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  className="h-[28px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  data-testid="bible-version-create-submit-btn"
                  onClick={handleCreateRevision}
                  className={`h-[28px] rounded-[4px] px-3.5 text-[11px] font-semibold ${PRIMARY_ACTION_BTN_CLS}`}
                >
                  新版 {formatVersionLabel(revisions.length + 1)} を保存（反映はまだ行わない）
                </button>
              </div>
            </div>
          )}

          {/* Card 1: Before / After Revision Diff */}
          {impactPreview && (
            <div
              data-testid="bible-version-diff-card"
              className="space-y-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <FileDiff className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
                  <h3 className="text-[12px] font-bold text-[var(--text-primary)]">
                    変更前後の比較（説明・決まり・見本）
                  </h3>
                </div>

                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
                  <label className="flex min-w-0 items-center gap-1">
                    <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
                      変更前
                    </span>
                    <select
                      data-testid="bible-version-compare-from-select"
                      value={effectiveFromId}
                      onChange={(e) => setCompareFromId(e.target.value)}
                      className="h-[24px] max-w-full min-w-0 rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 font-mono text-[11px] text-[var(--select-fg)]"
                    >
                      {revisions.map((rev) => (
                        <option key={rev.versionId} value={rev.versionId}>
                          {rev.label}（{rev.changeReason.slice(0, 18)}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <label className="flex min-w-0 items-center gap-1">
                    <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
                      変更後（反映候補）
                    </span>
                    <select
                      data-testid="bible-version-compare-to-select"
                      value={effectiveToId}
                      onChange={(e) => setCompareToId(e.target.value)}
                      className="h-[24px] max-w-full min-w-0 rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 font-mono text-[11px] text-[var(--select-fg)]"
                    >
                      {revisions.map((rev) => (
                        <option key={rev.versionId} value={rev.versionId}>
                          {rev.label}（{rev.changeReason.slice(0, 18)}）
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              {/* Change Summary Pills */}
              <div
                data-testid="bible-version-diff-summary-pills"
                className="flex flex-wrap items-center gap-1.5"
              >
                {impactPreview.diff.hasAnyChange ? (
                  impactPreview.diff.changeSummaryItems.map((pill, idx) => (
                    <span
                      key={pillKeys[idx]}
                      className="rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--badge-folder-def-fg)]"
                    >
                      {pill}
                    </span>
                  ))
                ) : (
                  <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                    選択中の2版（{impactPreview.diff.fromRevision.label} と{" "}
                    {impactPreview.diff.toRevision.label}
                    ）に差分はありません。新版を作成するとここで変更前後を比較できます。
                  </span>
                )}
              </div>

              {/* Side-by-side Description & Samples Diff */}
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {/* BEFORE (From Revision) */}
                <div
                  data-testid="bible-version-diff-before"
                  className="min-w-0 space-y-2.5 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
                    <span className="font-mono text-[11px] font-bold text-[var(--text-primary)]">
                      変更前: {impactPreview.diff.fromRevision.label}
                    </span>
                    <span className="truncate text-[10px] text-[var(--text-secondary)]">
                      {impactPreview.diff.fromRevision.changeReason}
                    </span>
                  </div>

                  <div className="space-y-1 text-[11px]">
                    <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                      名称・要点
                    </div>
                    <div
                      className={`rounded-[3px] px-2 py-1 font-semibold ${
                        impactPreview.diff.titleDiff.changed
                          ? "border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                      }`}
                    >
                      {impactPreview.diff.fromRevision.snapshot.title}
                    </div>
                    <p
                      className={`rounded-[3px] p-2 text-[11px] leading-relaxed ${
                        impactPreview.diff.summaryDiff.changed
                          ? "border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {impactPreview.diff.fromRevision.snapshot.summary || "（要点なし）"}
                    </p>
                  </div>

                  {impactPreview.diff.fromRevision.snapshot.rules.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                        守るべき決まり（{impactPreview.diff.fromRevision.snapshot.rules.length} 件）
                      </div>
                      <ul className="space-y-1 text-[11px]">
                        {impactPreview.diff.fromRevision.snapshot.rules.map((rule, idx) => {
                          const removed = impactPreview.diff.rulesDiff.removed.includes(rule);
                          return (
                            <li
                              key={beforeRuleKeys[idx]}
                              className={`rounded-[3px] px-2 py-1 ${
                                removed
                                  ? "border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--badge-bonus-fg)] line-through"
                                  : "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {removed ? "− " : "・"}
                              {rule}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                      見本（{impactPreview.diff.fromRevision.snapshot.linkedSamples.length} 件）
                    </div>
                    {impactPreview.diff.fromRevision.snapshot.linkedSamples.length === 0 ? (
                      <div className="rounded-[3px] bg-[var(--bg-canvas)] px-2 py-2 text-[10px] text-[var(--text-muted)]">
                        見本なし
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {impactPreview.diff.fromRevision.snapshot.linkedSamples.map((ref, idx) => {
                          const isRemoved = impactPreview.diff.samplesDiff.removed.some(
                            (r) => r.assetId === ref.assetId,
                          );
                          return (
                            <SampleSnapshotCard
                              key={beforeSampleKeys[idx]}
                              sample={ref}
                              libraryById={libraryById}
                              resolveAssetThumbUrl={resolveAssetThumbUrl}
                              badgeLabel={isRemoved ? "新では削除" : undefined}
                              badgeClass="border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--badge-bonus-fg)]"
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* AFTER (To Revision) */}
                <div
                  data-testid="bible-version-diff-after"
                  className="min-w-0 space-y-2.5 rounded-[5px] border border-[var(--accent-focus)]/60 bg-[var(--bg-surface)] p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
                    <span className="font-mono text-[11px] font-bold text-[var(--accent-focus)]">
                      変更後: {impactPreview.diff.toRevision.label}
                    </span>
                    <span className="truncate text-[10px] text-[var(--text-secondary)]">
                      {impactPreview.diff.toRevision.changeReason}
                    </span>
                  </div>

                  <div className="space-y-1 text-[11px]">
                    <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                      名称・要点
                    </div>
                    <div
                      className={`rounded-[3px] px-2 py-1 font-semibold ${
                        impactPreview.diff.titleDiff.changed
                          ? "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                      }`}
                    >
                      {impactPreview.diff.toRevision.snapshot.title}
                    </div>
                    <p
                      className={`rounded-[3px] p-2 text-[11px] leading-relaxed ${
                        impactPreview.diff.summaryDiff.changed
                          ? "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {impactPreview.diff.toRevision.snapshot.summary || "（要点なし）"}
                    </p>
                  </div>

                  {impactPreview.diff.toRevision.snapshot.rules.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                        守るべき決まり（{impactPreview.diff.toRevision.snapshot.rules.length} 件）
                      </div>
                      <ul className="space-y-1 text-[11px]">
                        {impactPreview.diff.toRevision.snapshot.rules.map((rule, idx) => {
                          const added = impactPreview.diff.rulesDiff.added.includes(rule);
                          return (
                            <li
                              key={afterRuleKeys[idx]}
                              className={`rounded-[3px] px-2 py-1 ${
                                added
                                  ? "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] font-medium text-[var(--badge-main-fg)]"
                                  : "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {added ? "＋ " : "・"}
                              {rule}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold text-[var(--text-muted)]">
                      見本（{impactPreview.diff.toRevision.snapshot.linkedSamples.length} 件）
                    </div>
                    {impactPreview.diff.toRevision.snapshot.linkedSamples.length === 0 ? (
                      <div className="rounded-[3px] bg-[var(--bg-canvas)] px-2 py-2 text-[10px] text-[var(--text-muted)]">
                        見本なし
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {impactPreview.diff.toRevision.snapshot.linkedSamples.map((ref, idx) => {
                          const isAdded = impactPreview.diff.samplesDiff.added.some(
                            (r) => r.assetId === ref.assetId,
                          );
                          const isModified = impactPreview.diff.samplesDiff.modified.some(
                            (m) => m.after.assetId === ref.assetId,
                          );
                          return (
                            <SampleSnapshotCard
                              key={afterSampleKeys[idx]}
                              sample={ref}
                              libraryById={libraryById}
                              resolveAssetThumbUrl={resolveAssetThumbUrl}
                              badgeLabel={isAdded ? "追加見本" : isModified ? "メモ更新" : "継続"}
                              badgeClass={
                                isAdded
                                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--badge-main-fg)]"
                                  : isModified
                                    ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--badge-folder-def-fg)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                              }
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Card 2: Impacted Works / Episodes / Cuts & Selective Rollout */}
          {impactPreview && (
            <div
              data-testid="bible-version-impact-card"
              className="space-y-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <Layers className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
                    <h3 className="text-[12px] font-bold text-[var(--text-primary)]">
                      影響する作品・話・カット一覧と選択的反映
                    </h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-[10px]">
                    <span className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 tabular-nums text-[var(--text-primary)]">
                      全 {impactPreview.totalScopes} 件
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 font-semibold tabular-nums text-[var(--tone-amber-fg)]">
                      <Lock className="h-2.5 w-2.5" />
                      承認固定保護 {impactPreview.pinnedScopeCount} 件
                    </span>
                    {impactPreview.totalCutExceptionsPreserved > 0 && (
                      <span
                        data-testid="bible-version-cut-exceptions-badge"
                        className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 font-semibold tabular-nums text-[var(--badge-main-fg)]"
                      >
                        <ShieldCheck className="h-2.5 w-2.5" />
                        カット固有例外 {impactPreview.totalCutExceptionsPreserved}{" "}
                        件（反映後も保持）
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  data-testid="bible-version-add-scope-btn"
                  onClick={() => {
                    setNewScopeVersionId(revisions[0]?.versionId ?? "");
                    setFieldError("newScopeTitle", null);
                    setFieldError("newScopeReason", null);
                    setFieldError("newScopeVersion", null);
                    setAddScopeOpen((prev) => !prev);
                  }}
                  className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                  <span>作品・話を登録</span>
                </button>
              </div>

              {/* Inline Add Scope Form */}
              {addScopeOpen && (
                <div
                  data-testid="bible-version-add-scope-form"
                  className="grid grid-cols-1 gap-2 rounded-[5px] border border-[var(--accent-focus)]/60 bg-[var(--bg-surface)] p-2.5 md:grid-cols-12"
                >
                  <select
                    value={newScopeKind}
                    onChange={(e) => setNewScopeKind(e.target.value as AdoptionScopeKind)}
                    aria-label="登録単位"
                    className="h-[28px] min-w-0 rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)] md:col-span-2"
                  >
                    <option value="episode">各話</option>
                    <option value="project">作品</option>
                    <option value="scene">場面</option>
                  </select>
                  <input
                    type="text"
                    data-testid="bible-version-new-scope-title"
                    aria-label="登録対象名"
                    aria-invalid={Boolean(fieldErrors.newScopeTitle) || undefined}
                    aria-describedby={fieldErrors.newScopeTitle ? FEEDBACK_ELEMENT_ID : undefined}
                    value={newScopeTitle}
                    onChange={(e) => {
                      setNewScopeTitle(e.target.value);
                      if (fieldErrors.newScopeTitle) {
                        const err = validateRequiredSingleLine(
                          e.target.value,
                          "対象名",
                          MAX_SCOPE_TITLE_LEN,
                        );
                        if (err) setFieldError("newScopeTitle", err);
                        else clearFieldErrorAndFeedback("newScopeTitle");
                      }
                    }}
                    placeholder="例: 第3話 夜の駅舎"
                    className={`h-[28px] min-w-0 rounded-[3px] border bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] md:col-span-3 ${
                      fieldErrors.newScopeTitle
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  <select
                    value={newScopeVersionId}
                    onChange={(e) => {
                      setNewScopeVersionId(e.target.value);
                      if (fieldErrors.newScopeVersion) {
                        clearFieldErrorAndFeedback("newScopeVersion");
                      }
                    }}
                    aria-label="初期採用版"
                    aria-invalid={Boolean(fieldErrors.newScopeVersion) || undefined}
                    aria-describedby={fieldErrors.newScopeVersion ? FEEDBACK_ELEMENT_ID : undefined}
                    className="h-[28px] min-w-0 rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 font-mono text-[11px] text-[var(--select-fg)] md:col-span-2"
                  >
                    {revisions.map((rev) => (
                      <option key={rev.versionId} value={rev.versionId}>
                        採用版 {rev.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    data-testid="bible-version-new-scope-reason"
                    aria-label="採用理由"
                    aria-invalid={Boolean(fieldErrors.newScopeReason) || undefined}
                    aria-describedby={fieldErrors.newScopeReason ? FEEDBACK_ELEMENT_ID : undefined}
                    value={newScopeReason}
                    onChange={(e) => {
                      setNewScopeReason(e.target.value);
                      if (fieldErrors.newScopeReason) {
                        const err = validateOptionalSingleLine(
                          e.target.value,
                          "採用理由",
                          MAX_REASON_LEN,
                        );
                        if (err) setFieldError("newScopeReason", err);
                        else clearFieldErrorAndFeedback("newScopeReason");
                      }
                    }}
                    placeholder="採用理由（例: 公開承認済）"
                    className={`h-[28px] min-w-0 rounded-[3px] border bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] md:col-span-3 ${
                      fieldErrors.newScopeReason
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  <div className="flex items-center justify-end gap-1.5 md:col-span-2">
                    <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={newScopePinned}
                        onChange={(e) => setNewScopePinned(e.target.checked)}
                      />
                      <span>固定</span>
                    </label>
                    <button
                      type="button"
                      data-testid="bible-version-new-scope-submit"
                      onClick={handleRegisterScope}
                      className={`h-[26px] shrink-0 rounded-[3px] px-2.5 text-[11px] font-semibold ${PRIMARY_ACTION_BTN_CLS}`}
                    >
                      追加
                    </button>
                  </div>
                </div>
              )}

              {/* Impacted Scope Rows */}
              {impactPreview.impactedScopes.length === 0 ? (
                <div
                  data-testid="bible-version-no-adoptions"
                  className="rounded-[5px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] p-4 text-center text-[11px] text-[var(--text-secondary)]"
                >
                  まだ採用中の作品・話が登録されていません。「作品・話を登録」または左下の「改訂検証プリセット」から第1話・第2話を登録できます。
                </div>
              ) : (
                <div className="space-y-2">
                  {impactPreview.impactedScopes.map((item: RevisionImpactScopeItem) => {
                    const { record, currentRevision, isAlreadyOnTarget, protectedByPin } = item;
                    const checked = isScopeSelected(item);
                    const historyOpen = Boolean(expandedHistoryIds[record.recordId]);
                    const canRollback =
                      !protectedByPin &&
                      Boolean(
                        record.previousVersionId &&
                          revisions.some((r) => r.versionId === record.previousVersionId),
                      );
                    const prevLabel = record.previousVersionNumber
                      ? formatVersionLabel(record.previousVersionNumber)
                      : "前版";
                    const sceneKeys = buildOccurrenceKeys(item.relatedScenes.map((s) => s.sceneId));
                    const cutKeys = buildOccurrenceKeys(item.relatedCuts.map((c) => c.clipId));
                    const reversedHistory = [...record.adoptionHistory].reverse();
                    const historyKeys = buildOccurrenceKeys(reversedHistory.map((h) => h.id));

                    return (
                      <div
                        key={record.recordId}
                        data-testid={`bible-version-scope-row-${record.scopeId}`}
                        className={`rounded-[5px] border p-3 transition-colors ${
                          protectedByPin
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)]"
                            : checked
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]/60"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                        }`}
                      >
                        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
                          <div className="flex w-full min-w-0 items-start gap-2.5 sm:w-auto sm:flex-1">
                            <label className="mt-0.5 flex shrink-0 items-center">
                              <input
                                type="checkbox"
                                data-testid={`bible-version-select-scope-${record.scopeId}`}
                                disabled={protectedByPin || isAlreadyOnTarget}
                                checked={checked}
                                onChange={(e) =>
                                  setSelectionOverrides((prev) => ({
                                    ...prev,
                                    [`${effectiveToId}::${record.recordId}`]: e.target.checked,
                                  }))
                                }
                                title={
                                  protectedByPin
                                    ? "承認済み固定のため保護されています（反映対象から自動除外）"
                                    : isAlreadyOnTarget
                                      ? "すでにこの版を採用済みです"
                                      : `${impactPreview.diff.toRevision.label} を反映する対象に選択`
                                }
                                className={`h-4 w-4 border border-transparent accent-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
                              />
                            </label>

                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                                  {ADOPTION_SCOPE_KIND_LABELS[record.scopeKind]}
                                </span>
                                <span className="text-[12px] font-bold text-[var(--text-primary)]">
                                  {record.scopeTitle}
                                </span>
                                <span
                                  data-testid={`bible-version-scope-adopted-${record.scopeId}`}
                                  className="rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--text-primary)]"
                                >
                                  採用中:{" "}
                                  {currentRevision?.label ??
                                    formatVersionLabel(record.adoptedVersionNumber)}
                                </span>
                                {protectedByPin ? (
                                  <span
                                    data-testid={`bible-version-scope-pinned-${record.scopeId}`}
                                    className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-amber-fg)]"
                                  >
                                    <Lock className="h-2.5 w-2.5" />
                                    <span>承認済み固定（変更保護）</span>
                                  </span>
                                ) : (
                                  <span className="rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-folder-def-fg)]">
                                    {record.statusLabel}
                                  </span>
                                )}
                                {isAlreadyOnTarget && (
                                  <span className="rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
                                    反映済（{impactPreview.diff.toRevision.label}）
                                  </span>
                                )}
                              </div>

                              <div className="text-[11px] text-[var(--text-secondary)]">
                                <span className="font-medium text-[var(--text-primary)]">
                                  採用理由:
                                </span>{" "}
                                {record.adoptedReason || "記録なし"}
                                <span className="ml-2 text-[10px] text-[var(--text-muted)]">
                                  ({formatShortIso(record.adoptedAtIso)})
                                </span>
                              </div>

                              {/* Related Scenes & Cuts with Cut Overrides */}
                              {(item.relatedScenes.length > 0 || item.relatedCuts.length > 0) && (
                                <div className="mt-1.5 space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                                    <span>関連場面・カット:</span>
                                    {item.relatedScenes.map((sc, sIdx) => (
                                      <span
                                        key={sceneKeys[sIdx]}
                                        className="rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[10px] text-[var(--badge-teaser-fg)]"
                                      >
                                        場面: {sc.title}
                                      </span>
                                    ))}
                                  </div>
                                  <div className="space-y-1">
                                    {item.relatedCuts.map((cut, cIdx) => (
                                      <div
                                        key={cutKeys[cIdx]}
                                        data-testid={`bible-version-cut-${cut.clipId}`}
                                        className="flex flex-wrap items-center gap-1.5 text-[10px]"
                                      >
                                        <span className="font-medium text-[var(--text-primary)]">
                                          ・{cut.clipName}
                                        </span>
                                        {cut.hasCutOverride ? (
                                          <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
                                            <ShieldCheck className="h-2.5 w-2.5" />
                                            <span>
                                              カット固有例外保持（
                                              {cut.cutOverrideDetails.join(" / ")}）
                                            </span>
                                          </span>
                                        ) : (
                                          <span className="text-[10px] text-[var(--text-muted)]">
                                            （標準継承）
                                          </span>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Row Action Buttons */}
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`bible-version-pin-toggle-${record.scopeId}`}
                              onClick={() => {
                                if (!acquireSameTickLock()) return;
                                setToolFeedback(null);
                                const prevDoc = versionState.document;
                                try {
                                  bibleVersionActions.setScopePinned(
                                    record.recordId,
                                    !protectedByPin,
                                  );
                                } catch (err) {
                                  showError(
                                    `固定状態の更新に失敗しました: ${formatErr(err, "不明なエラー")}`,
                                  );
                                  return;
                                }
                                if (getBibleVersionState().document !== prevDoc) {
                                  pushUndoAfterSuccess(
                                    prevDoc,
                                    `「${record.scopeTitle}」の${protectedByPin ? "固定解除" : "承認固定"}`,
                                  );
                                  setToolFeedback(null);
                                }
                              }}
                              className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                                protectedByPin
                                  ? "border-[var(--tone-amber-border)] bg-[var(--bg-surface)] text-[var(--tone-amber-fg)] hover:bg-[var(--bg-hover)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {protectedByPin ? (
                                <>
                                  <Unlock className="h-3 w-3 shrink-0" />
                                  <span>固定を解除</span>
                                </>
                              ) : (
                                <>
                                  <Lock className="h-3 w-3 shrink-0" />
                                  <span>承認済み固定</span>
                                </>
                              )}
                            </button>

                            {canRollback && (
                              <button
                                type="button"
                                data-testid={`bible-version-rollback-${record.scopeId}`}
                                onClick={() => {
                                  if (!acquireSameTickLock()) return;
                                  setToolFeedback(null);
                                  const prevDoc = versionState.document;
                                  let result: ReturnType<typeof bibleVersionActions.rollbackScope>;
                                  try {
                                    result = bibleVersionActions.rollbackScope({
                                      entryId: activeEntry.entryId,
                                      recordId: record.recordId,
                                    });
                                  } catch (err) {
                                    showError(
                                      `巻き戻しに失敗しました: ${formatErr(err, "不明なエラー")}`,
                                    );
                                    return;
                                  }
                                  if (result.ok && getBibleVersionState().document !== prevDoc) {
                                    pushUndoAfterSuccess(
                                      prevDoc,
                                      `「${record.scopeTitle}」の巻き戻し`,
                                    );
                                    setToolFeedback(null);
                                  }
                                }}
                                className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                              >
                                <RotateCcw className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                                <span>この話だけ {prevLabel} へ戻す</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                setExpandedHistoryIds((prev) => ({
                                  ...prev,
                                  [record.recordId]: !prev[record.recordId],
                                }))
                              }
                              className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                            >
                              <History className="h-3 w-3 shrink-0" />
                              <span>履歴 {record.adoptionHistory.length}</span>
                              {historyOpen ? (
                                <ChevronUp className="h-3 w-3 shrink-0" />
                              ) : (
                                <ChevronDown className="h-3 w-3 shrink-0" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Expandable Persistent Adoption History */}
                        {historyOpen && (
                          <div
                            data-testid={`bible-version-history-${record.scopeId}`}
                            className="mt-2.5 space-y-1 border-t border-[var(--border-subtle)] pt-2 text-[10px]"
                          >
                            <div className="font-semibold text-[var(--text-secondary)]">
                              永続採用履歴（編集履歴 Undo を消去しても残ります）
                            </div>
                            {reversedHistory.map((h, hIdx) => (
                              <div
                                key={historyKeys[hIdx]}
                                className="flex flex-wrap items-center gap-1.5 rounded-[3px] bg-[var(--bg-canvas)] px-2 py-1 text-[var(--text-secondary)]"
                              >
                                <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                  {formatShortIso(h.timestampIso)}
                                </span>
                                <span className="font-mono font-semibold text-[var(--text-primary)]">
                                  {h.fromVersionNumber
                                    ? `${formatVersionLabel(h.fromVersionNumber)} → ${formatVersionLabel(h.toVersionNumber)}`
                                    : formatVersionLabel(h.toVersionNumber)}
                                </span>
                                <span>{h.reason}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Selective Apply Footer Bar */}
              {impactPreview.impactedScopes.length > 0 && (
                <div
                  data-testid="bible-version-apply-bar"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
                >
                  <div className="flex min-w-0 w-full flex-1 items-center gap-2 sm:w-auto sm:min-w-[220px]">
                    <input
                      type="text"
                      data-testid="bible-version-apply-reason-input"
                      aria-invalid={Boolean(fieldErrors.applyReason) || undefined}
                      aria-describedby={fieldErrors.applyReason ? FEEDBACK_ELEMENT_ID : undefined}
                      value={applyReason}
                      onChange={(e) => {
                        setApplyReason(e.target.value);
                        if (fieldErrors.applyReason) {
                          const err = validateOptionalSingleLine(
                            e.target.value,
                            "反映理由メモ",
                            MAX_REASON_LEN,
                          );
                          if (err) setFieldError("applyReason", err);
                          else clearFieldErrorAndFeedback("applyReason");
                        }
                      }}
                      placeholder={`反映理由メモ（任意・例: 第2話から ${impactPreview.diff.toRevision.label} を採用）`}
                      className={`h-[28px] w-full min-w-0 rounded-[4px] border bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                        fieldErrors.applyReason
                          ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                          : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                      }`}
                    />
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-[10px] text-[var(--text-secondary)]">
                      承認固定 {impactPreview.pinnedScopeCount} 件は未変更のまま保護
                    </span>
                    <button
                      type="button"
                      data-testid="bible-version-apply-selected-btn"
                      disabled={checkedRecordIds.length === 0}
                      onClick={handleApplySelected}
                      className={`inline-flex h-[28px] items-center gap-1.5 whitespace-nowrap rounded-[4px] px-3 text-[11px] font-semibold ${PRIMARY_ACTION_BTN_CLS} ${DISABLED_CONTROL_CLS}`}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        選択した {checkedRecordIds.length} 件へ{" "}
                        {impactPreview.diff.toRevision.label} を反映
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
