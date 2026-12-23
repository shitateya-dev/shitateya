import {
  AlertTriangle,
  ArrowRightLeft,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Copy,
  ExternalLink,
  GitBranch,
  Info,
  Link2,
  Lock,
  MapPin,
  Network,
  Plus,
  Search,
  ShieldAlert,
  Tag,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { type SyntheticEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hasActiveModalEscapeHandler,
  isImeComposingKeyEvent,
  registerModalEscapeHandler,
} from "../../app/useStudioShortcuts";
import type { AssetLibraryEntryDto_Serialize, AssetLibraryKindDto } from "../../generated/bindings";
import {
  ASSET_KIND_META,
  type AssetLibraryKindFilter,
  buildAssetThumbnailDataUri,
} from "../library/assetLibraryClient";
import { WorldBibleKindIcon } from "./WorldBibleSidebar";
import {
  canUseSeriesScope,
  getWorldBibleScopeLabel,
  normalizeWorldBibleTags,
  resolveEntryLinkedSamples,
  type UpdateWorldBibleEntryPatch,
  WORLD_BIBLE_KIND_META,
  WORLD_BIBLE_KIND_ORDER,
  type WorldBibleContext,
  type WorldBibleEntry,
  type WorldBibleEntryKind,
  type WorldBibleScope,
} from "./worldBibleEngine";

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const FEEDBACK_ELEMENT_ID = "world-bible-editor-feedback";
const TITLE_MAX_LEN = 160;
const DISAMBIG_MAX_LEN = 120;
const TAG_MAX_LEN = 24;
const MAX_TAG_COUNT = 24;
const RULE_MAX_LEN = 400;
const SUMMARY_MAX_LEN = 1000;
const DETAILS_MAX_LEN = 4000;
const SAMPLE_ROLE_MAX_LEN = 80;
const SAMPLE_NOTE_MAX_LEN = 400;
const PICKER_SEARCH_MAX_LEN = 160;

function hasSingleLineControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasMultiLineControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f)) {
      return true;
    }
    if (code === 0x7f) return true;
  }
  return false;
}

function validateSingleLineText(
  value: string,
  label: string,
  maxLen: number,
  required: boolean,
): string | null {
  if (hasSingleLineControlChar(value)) {
    return `${label}に制御文字（改行・タブ含む）は使用できません。`;
  }
  if (required && !value.trim()) {
    return `${label}は空白のみにできません。`;
  }
  if (value.length > maxLen) {
    return `${label}は${maxLen}文字以内で入力してください。`;
  }
  return null;
}

function validateMultiLineText(value: string, label: string, maxLen: number): string | null {
  if (hasMultiLineControlChar(value)) {
    return `${label}に改行・タブ以外の制御文字は使用できません。`;
  }
  if (value.length > maxLen) {
    return `${label}は${maxLen}文字以内で入力してください。`;
  }
  return null;
}

function handleThumbImageError(
  event: SyntheticEvent<HTMLImageElement>,
  asset: AssetLibraryEntryDto_Serialize,
): void {
  const img = event.currentTarget;
  if (img.dataset.fallbackApplied === "1") return;
  img.dataset.fallbackApplied = "1";
  img.src = buildAssetThumbnailDataUri(asset);
}

interface EditorFeedback {
  readonly tone: "error" | "ok";
  readonly text: string;
}

export interface WorldBibleEditorProps {
  entry: WorldBibleEntry | null;
  context: WorldBibleContext;
  isDuplicateTitle: boolean;
  sameTitleEntries: readonly WorldBibleEntry[];
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[];
  resolveAssetThumbUrl: (asset: AssetLibraryEntryDto_Serialize) => string;
  onUpdateEntry: (entryId: string, patch: UpdateWorldBibleEntryPatch, label?: string) => void;
  onRemoveEntry: (entryId: string) => void;
  onSelectEntry: (entryId: string) => void;
  onLinkSample: (
    entryId: string,
    asset: AssetLibraryEntryDto_Serialize,
    roleLabel: string,
    note: string,
  ) => void;
  onUpdateSampleMeta: (
    entryId: string,
    assetId: string,
    patch: { roleLabel?: string; note?: string },
  ) => void;
  onUnlinkSample: (entryId: string, assetId: string) => void;
  onRebindSample: (
    entryId: string,
    oldAssetId: string,
    newAsset: AssetLibraryEntryDto_Serialize,
  ) => void;
  onOpenLibraryAsset: (assetId: string) => void;
  onCreateEntry: (kind: WorldBibleEntryKind) => void;
  versionSummary?: {
    readonly latestLabel: string;
    readonly revisionCount: number;
    readonly adoptionCount: number;
    readonly pinnedCount: number;
  };
  onOpenVersionsTab?: () => void;
  graphMapSummary?: {
    readonly relationCount: number;
    readonly affiliationCount: number;
    readonly isPinnedOnMap: boolean;
  };
  onOpenGraphTab?: () => void;
  onOpenMapTab?: () => void;
  storyTimelineSummary?: {
    readonly eventCount: number;
    readonly factCount: number;
  };
  onOpenTimelineTab?: () => void;
}

const SAMPLE_KIND_FILTERS: readonly { id: AssetLibraryKindFilter; label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "image", label: "画像" },
  { id: "video", label: "動画" },
  { id: "audio", label: "音声" },
  { id: "model3d", label: "3D" },
];

function formatCapturedKindLabel(kind: string): string {
  if (kind in ASSET_KIND_META) {
    return ASSET_KIND_META[kind as AssetLibraryKindDto].labelJa;
  }
  return kind || "素材";
}

export function WorldBibleEditor({
  entry,
  context,
  isDuplicateTitle,
  sameTitleEntries,
  libraryEntries,
  resolveAssetThumbUrl,
  onUpdateEntry,
  onRemoveEntry,
  onSelectEntry,
  onLinkSample,
  onUpdateSampleMeta,
  onUnlinkSample,
  onRebindSample,
  onOpenLibraryAsset,
  onCreateEntry,
  versionSummary,
  onOpenVersionsTab,
  graphMapSummary,
  onOpenGraphTab,
  onOpenMapTab,
  storyTimelineSummary,
  onOpenTimelineTab,
}: WorldBibleEditorProps) {
  const [newRuleText, setNewRuleText] = useState("");
  const [newTagDraft, setNewTagDraft] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const [pickerKind, setPickerKind] = useState<AssetLibraryKindFilter>("all");
  const [pickerRoleLabel, setPickerRoleLabel] = useState("");
  const [pickerNote, setPickerNote] = useState("");
  const [rebindingAssetId, setRebindingAssetId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showAdminInfo, setShowAdminInfo] = useState(false);
  const [copiedAdminId, setCopiedAdminId] = useState(false);
  const [copyingAdminId, setCopyingAdminId] = useState(false);
  const [editorFeedback, setEditorFeedback] = useState<EditorFeedback | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Temporary unaccepted drafts (kept intact across window/input blur until fixed or entry switch)
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [disambigDraft, setDisambigDraft] = useState<string | null>(null);
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null);
  const [detailsDraft, setDetailsDraft] = useState<string | null>(null);
  const [ruleDraftsByKey, setRuleDraftsByKey] = useState<Record<string, string>>({});
  const [sampleMetaDraftsByAssetId, setSampleMetaDraftsByAssetId] = useState<
    Record<string, { roleLabel?: string; note?: string }>
  >({});

  const ruleKeySeqRef = useRef(0);
  const ruleKeysByEntryRef = useRef<Map<string, string[]>>(new Map());
  const mountedRef = useRef(true);
  const copyLockRef = useRef(false);
  const copyGenRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const pickerSearchInputRef = useRef<HTMLInputElement | null>(null);
  const pickerSearchRef = useRef("");
  pickerSearchRef.current = pickerSearch;
  const fieldErrorsRef = useRef<Record<string, string>>({});
  fieldErrorsRef.current = fieldErrors;

  const entryId = entry?.entryId ?? null;
  const contextKey = `${context.projectId ?? ""}|${context.seriesId ?? ""}|${context.sharedScopeId ?? ""}|${context.episodeId ?? ""}`;
  const prevIdentityRef = useRef(`${entryId ?? ""}|${contextKey}`);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const setFieldError = useCallback((fieldKey: string, message: string) => {
    const next = { ...fieldErrorsRef.current, [fieldKey]: message };
    fieldErrorsRef.current = next;
    setFieldErrors(next);
    setEditorFeedback({ tone: "error", text: message });
  }, []);

  const clearFieldError = useCallback((fieldKey: string) => {
    if (!(fieldKey in fieldErrorsRef.current)) return;
    const next = { ...fieldErrorsRef.current };
    delete next[fieldKey];
    fieldErrorsRef.current = next;
    setFieldErrors(next);
    const remainingMessages = Object.values(next);
    setEditorFeedback((prev) => {
      if (remainingMessages.length > 0) {
        return { tone: "error", text: remainingMessages[0] ?? "" };
      }
      if (prev?.tone !== "error") return prev;
      return null;
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copyGenRef.current += 1;
      copyLockRef.current = false;
      clearCopyTimer();
    };
  }, [clearCopyTimer]);

  // Reset transient drafts, overlays, feedback, and copy locks when entry or context changes.
  useEffect(() => {
    const nextIdentity = `${entryId ?? ""}|${contextKey}`;
    if (prevIdentityRef.current === nextIdentity) return;
    prevIdentityRef.current = nextIdentity;

    copyGenRef.current += 1;
    copyLockRef.current = false;
    clearCopyTimer();

    setConfirmDelete(false);
    setPickerOpen(false);
    setPickerSearch("");
    setPickerKind("all");
    setPickerRoleLabel("");
    setPickerNote("");
    setRebindingAssetId(null);
    setNewRuleText("");
    setNewTagDraft("");
    setCopiedAdminId(false);
    setCopyingAdminId(false);
    setEditorFeedback(null);
    fieldErrorsRef.current = {};
    setFieldErrors({});
    setTitleDraft(null);
    setDisambigDraft(null);
    setSummaryDraft(null);
    setDetailsDraft(null);
    setRuleDraftsByKey({});
    setSampleMetaDraftsByAssetId({});
  }, [clearCopyTimer, contextKey, entryId]);

  // Close orphaned rebind picker if the referenced sample disappeared (e.g., Undo/external change).
  useEffect(() => {
    if (!rebindingAssetId) return;
    const stillExists = Boolean(entry?.linkedSamples.some((r) => r.assetId === rebindingAssetId));
    if (!stillExists) {
      setRebindingAssetId(null);
    }
  }, [entry, rebindingAssetId]);

  // Register Escape handlers in LIFO order; depend on `hasEntry` so routine entry updates
  // never re-register handlers and break LIFO stacking with outer overlays (e.g. exchange modal).
  const hasEntry = entry !== null;
  useEffect(() => {
    if (!hasEntry || !pickerOpen) return;
    return registerModalEscapeHandler(() => {
      if (
        typeof document !== "undefined" &&
        pickerSearchInputRef.current &&
        document.activeElement === pickerSearchInputRef.current &&
        pickerSearchRef.current.length > 0
      ) {
        setPickerSearch("");
        clearFieldError("pickerSearch");
        return;
      }
      setPickerOpen(false);
    });
  }, [clearFieldError, hasEntry, pickerOpen]);

  useEffect(() => {
    if (!hasEntry || !rebindingAssetId) return;
    return registerModalEscapeHandler(() => {
      setRebindingAssetId(null);
    });
  }, [hasEntry, rebindingAssetId]);

  useEffect(() => {
    if (!hasEntry || !confirmDelete) return;
    return registerModalEscapeHandler(() => {
      setConfirmDelete(false);
    });
  }, [confirmDelete, hasEntry]);

  const resolvedSamples = useMemo(
    () => (entry ? resolveEntryLinkedSamples(entry, libraryEntries) : []),
    [entry, libraryEntries],
  );

  const ruleRowKeys = useMemo(() => {
    if (!entry) return [];
    const existing = ruleKeysByEntryRef.current.get(entry.entryId) ?? [];
    const next = [...existing];
    while (next.length < entry.rules.length) {
      ruleKeySeqRef.current += 1;
      next.push(`${entry.entryId}_rk_${ruleKeySeqRef.current}`);
    }
    if (next.length > entry.rules.length) {
      next.length = entry.rules.length;
    }
    ruleKeysByEntryRef.current.set(entry.entryId, next);
    return next;
  }, [entry]);

  // Drop stale rule/sample drafts and field errors if rows were removed/unlinked (Undo/Redo/sync/unlink).
  useEffect(() => {
    if (!entry) return;
    const validRuleKeys = new Set(ruleRowKeys);
    setRuleDraftsByKey((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => validRuleKeys.has(k))) return prev;
      const next: Record<string, string> = {};
      for (const k of keys) {
        if (validRuleKeys.has(k)) next[k] = prev[k] ?? "";
      }
      return next;
    });
    const validAssetIds = new Set(entry.linkedSamples.map((ref) => ref.assetId));
    setSampleMetaDraftsByAssetId((prev) => {
      const ids = Object.keys(prev);
      if (ids.every((id) => validAssetIds.has(id))) return prev;
      const next: Record<string, { roleLabel?: string; note?: string }> = {};
      for (const id of ids) {
        if (validAssetIds.has(id)) next[id] = prev[id] ?? {};
      }
      return next;
    });

    const currentErrors = fieldErrorsRef.current;
    const errorKeys = Object.keys(currentErrors);
    const staleKeys = errorKeys.filter((k) => {
      if (k.startsWith("rule:")) return !validRuleKeys.has(k.slice("rule:".length));
      if (k.startsWith("sampleRole:")) return !validAssetIds.has(k.slice("sampleRole:".length));
      if (k.startsWith("sampleNote:")) return !validAssetIds.has(k.slice("sampleNote:".length));
      return false;
    });
    if (staleKeys.length > 0) {
      const nextErrors = { ...currentErrors };
      for (const k of staleKeys) {
        delete nextErrors[k];
      }
      fieldErrorsRef.current = nextErrors;
      setFieldErrors(nextErrors);
      const remainingMessages = Object.values(nextErrors);
      setEditorFeedback((prev) => {
        if (prev?.tone !== "error") return prev;
        if (remainingMessages.length > 0) {
          return { tone: "error", text: remainingMessages[0] ?? "" };
        }
        return null;
      });
    }
  }, [entry, ruleRowKeys]);

  const filteredPickerAssets = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    return libraryEntries.filter((asset) => {
      if (pickerKind !== "all" && asset.kind !== pickerKind) return false;
      if (!q) return true;
      const hay = [
        asset.title,
        asset.originalFilename,
        asset.recipe.styleSummary,
        ...asset.recipe.tags,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [libraryEntries, pickerKind, pickerSearch]);

  if (!entry) {
    return (
      <section
        data-testid="world-bible-editor-empty"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 bg-[var(--bg-canvas)] p-6 text-center"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--accent-focus)]">
          <BookOpen className="h-6 w-6" strokeWidth={1.6} />
        </div>
        <div className="max-w-md space-y-1.5">
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
            必要な種類の設定資料から整理を始めましょう
          </h2>
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            すべての項目を埋める必要はありません。人物・衣装・場所・小物・商品・画風・ブランドの決まりの中から、今の制作で迷いやすいものだけを登録し、共有ライブラリーの見本と紐づけられます。
          </p>
        </div>
        <div className="flex max-w-lg flex-wrap justify-center gap-1.5">
          {WORLD_BIBLE_KIND_ORDER.filter((k) => k !== "custom").map((kind) => {
            const meta = WORLD_BIBLE_KIND_META[kind];
            return (
              <button
                key={kind}
                type="button"
                data-testid={`world-bible-empty-create-${kind}`}
                onClick={() => onCreateEntry(kind)}
                className="flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
              >
                <WorldBibleKindIcon
                  kind={kind}
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
                />
                <span>{meta.shortLabelJa}を追加</span>
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  const kindMeta = WORLD_BIBLE_KIND_META[entry.kind];
  const seriesEnabled = canUseSeriesScope(context);
  const linkedAssetIds = new Set(entry.linkedSamples.map((ref) => ref.assetId));
  const currentTitle = titleDraft ?? entry.title;
  const currentDisambig = disambigDraft ?? entry.disambiguationTag;
  const currentSummary = summaryDraft ?? entry.summary;
  const currentDetails = detailsDraft ?? entry.details;

  const handleCopyAdminId = async () => {
    if (copyLockRef.current) return;
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setCopiedAdminId(false);
      setEditorFeedback({
        tone: "error",
        text: "この環境ではクリップボードへのコピーを利用できません。手動で選択してコピーしてください。",
      });
      return;
    }

    copyLockRef.current = true;
    const gen = copyGenRef.current + 1;
    copyGenRef.current = gen;
    clearCopyTimer();
    setCopyingAdminId(true);
    setCopiedAdminId(false);
    setEditorFeedback(null);

    try {
      await navigator.clipboard.writeText(entry.entryId);
      if (!mountedRef.current || gen !== copyGenRef.current) return;
      setCopiedAdminId(true);
      setEditorFeedback({
        tone: "ok",
        text: "管理識別子をクリップボードへコピーしました。",
      });
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (!mountedRef.current || gen !== copyGenRef.current) return;
        setCopiedAdminId(false);
      }, 1500);
    } catch {
      if (!mountedRef.current || gen !== copyGenRef.current) return;
      setCopiedAdminId(false);
      setEditorFeedback({
        tone: "error",
        text: "管理識別子のコピーに失敗しました。手動で選択してコピーしてください。",
      });
    } finally {
      if (gen === copyGenRef.current) {
        copyLockRef.current = false;
        if (mountedRef.current) {
          setCopyingAdminId(false);
        }
      }
    }
  };

  const handleTitleChange = (value: string) => {
    const err = validateSingleLineText(value, "設定の名称", TITLE_MAX_LEN, true);
    if (err) {
      setTitleDraft(value);
      setFieldError("title", err);
      return;
    }
    setTitleDraft(null);
    clearFieldError("title");
    onUpdateEntry(entry.entryId, { title: value }, "設定名称を変更");
  };

  const handleDisambigChange = (value: string) => {
    const err = validateSingleLineText(value, "同名区別メモ", DISAMBIG_MAX_LEN, false);
    if (err) {
      setDisambigDraft(value);
      setFieldError("disambig", err);
      return;
    }
    setDisambigDraft(null);
    clearFieldError("disambig");
    onUpdateEntry(entry.entryId, { disambiguationTag: value }, "区別メモを変更");
  };

  const handleSummaryChange = (value: string) => {
    const err = validateMultiLineText(value, "要点", SUMMARY_MAX_LEN);
    if (err) {
      setSummaryDraft(value);
      setFieldError("summary", err);
      return;
    }
    setSummaryDraft(null);
    clearFieldError("summary");
    onUpdateEntry(entry.entryId, { summary: value }, "要点を更新");
  };

  const handleDetailsChange = (value: string) => {
    const err = validateMultiLineText(value, "詳細説明", DETAILS_MAX_LEN);
    if (err) {
      setDetailsDraft(value);
      setFieldError("details", err);
      return;
    }
    setDetailsDraft(null);
    clearFieldError("details");
    onUpdateEntry(entry.entryId, { details: value }, "詳細説明を更新");
  };

  const handleAddTag = () => {
    const raw = newTagDraft;
    if (hasSingleLineControlChar(raw)) {
      setFieldError("newTag", "タグに制御文字（改行・タブ含む）は使用できません。");
      return;
    }
    const clean = raw.trim();
    if (!clean) {
      setFieldError("newTag", "タグは空白のみでは追加できません。");
      return;
    }
    if (clean.length > TAG_MAX_LEN) {
      setFieldError("newTag", `タグは${TAG_MAX_LEN}文字以内で入力してください。`);
      return;
    }
    const existingTags = normalizeWorldBibleTags(entry.tags);
    if (existingTags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setFieldError("newTag", `タグ「${clean}」はすでに追加されています。`);
      return;
    }
    if (existingTags.length >= MAX_TAG_COUNT) {
      setFieldError("newTag", `タグは最大${MAX_TAG_COUNT}件まで登録できます。`);
      return;
    }
    clearFieldError("newTag");
    onUpdateEntry(entry.entryId, { tags: [...existingTags, clean] }, `タグ「${clean}」を追加`);
    setNewTagDraft("");
    setEditorFeedback({ tone: "ok", text: `タグ「${clean}」を追加しました。` });
  };

  const handleAddRule = () => {
    const raw = newRuleText;
    const err = validateSingleLineText(raw, "決まり", RULE_MAX_LEN, true);
    if (err) {
      setFieldError("newRule", err);
      return;
    }
    const clean = raw.trim();
    clearFieldError("newRule");
    onUpdateEntry(
      entry.entryId,
      { rules: [...entry.rules, clean] },
      `「${entry.title}」へ決まりを追加`,
    );
    setNewRuleText("");
    setEditorFeedback({ tone: "ok", text: "守るべき決まりを追加しました。" });
  };

  const handleUpdateRule = (index: number, rowKey: string, value: string) => {
    const fieldKey = `rule:${rowKey}`;
    const err = validateSingleLineText(value, `決まり ${index + 1}`, RULE_MAX_LEN, true);
    if (err) {
      setRuleDraftsByKey((prev) => ({ ...prev, [rowKey]: value }));
      setFieldError(fieldKey, err);
      return;
    }
    setRuleDraftsByKey((prev) => {
      if (!(rowKey in prev)) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
    clearFieldError(fieldKey);
    const nextRules = entry.rules.map((r, idx) => (idx === index ? value : r));
    onUpdateEntry(entry.entryId, { rules: nextRules }, `「${entry.title}」の決まりを更新`);
  };

  const handleRemoveRule = (index: number, rowKey: string) => {
    const existingKeys = ruleKeysByEntryRef.current.get(entry.entryId);
    if (existingKeys && index >= 0 && index < existingKeys.length) {
      const updatedKeys = [...existingKeys];
      updatedKeys.splice(index, 1);
      ruleKeysByEntryRef.current.set(entry.entryId, updatedKeys);
    }
    setRuleDraftsByKey((prev) => {
      if (!(rowKey in prev)) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
    clearFieldError(`rule:${rowKey}`);
    const nextRules = entry.rules.filter((_, idx) => idx !== index);
    onUpdateEntry(entry.entryId, { rules: nextRules }, `「${entry.title}」の決まりを削除`);
  };

  const handlePickerSearchChange = (value: string) => {
    setPickerSearch(value);
    const err = validateSingleLineText(value, "見本検索語", PICKER_SEARCH_MAX_LEN, false);
    if (err) {
      setFieldError("pickerSearch", err);
      return;
    }
    clearFieldError("pickerSearch");
  };

  const handlePickerRoleChange = (value: string) => {
    setPickerRoleLabel(value);
    const err = validateSingleLineText(value, "役割ラベル", SAMPLE_ROLE_MAX_LEN, false);
    if (err) {
      setFieldError("pickerRole", err);
      return;
    }
    clearFieldError("pickerRole");
  };

  const handlePickerNoteChange = (value: string) => {
    setPickerNote(value);
    const err = validateSingleLineText(value, "参照メモ", SAMPLE_NOTE_MAX_LEN, false);
    if (err) {
      setFieldError("pickerNote", err);
      return;
    }
    clearFieldError("pickerNote");
  };

  const handleLinkSampleFromPicker = (asset: AssetLibraryEntryDto_Serialize) => {
    const roleErr = validateSingleLineText(
      pickerRoleLabel,
      "役割ラベル",
      SAMPLE_ROLE_MAX_LEN,
      false,
    );
    if (roleErr) {
      setFieldError("pickerRole", roleErr);
      return;
    }
    const noteErr = validateSingleLineText(pickerNote, "参照メモ", SAMPLE_NOTE_MAX_LEN, false);
    if (noteErr) {
      setFieldError("pickerNote", noteErr);
      return;
    }
    clearFieldError("pickerRole");
    clearFieldError("pickerNote");
    onLinkSample(entry.entryId, asset, pickerRoleLabel, pickerNote);
    setPickerRoleLabel("");
    setPickerNote("");
    setPickerOpen(false);
    setEditorFeedback({ tone: "ok", text: `見本「${asset.title}」を紐づけました。` });
  };

  const handleSampleMetaChange = (assetId: string, field: "roleLabel" | "note", value: string) => {
    const isRole = field === "roleLabel";
    const fieldKey = `${isRole ? "sampleRole" : "sampleNote"}:${assetId}`;
    const err = validateSingleLineText(
      value,
      isRole ? "見本の役割" : "見本の参照メモ",
      isRole ? SAMPLE_ROLE_MAX_LEN : SAMPLE_NOTE_MAX_LEN,
      false,
    );
    if (err) {
      setSampleMetaDraftsByAssetId((prev) => ({
        ...prev,
        [assetId]: { ...prev[assetId], [field]: value },
      }));
      setFieldError(fieldKey, err);
      return;
    }
    setSampleMetaDraftsByAssetId((prev) => {
      const current = prev[assetId];
      if (!current || !(field in current)) return prev;
      const nextEntry = { ...current };
      delete nextEntry[field];
      const next = { ...prev };
      if (Object.keys(nextEntry).length === 0) {
        delete next[assetId];
      } else {
        next[assetId] = nextEntry;
      }
      return next;
    });
    clearFieldError(fieldKey);
    onUpdateSampleMeta(entry.entryId, assetId, { [field]: value });
  };

  const handleScopeSwitch = (nextScope: WorldBibleScope) => {
    if (nextScope === entry.scope) return;
    if (nextScope === "series" && !seriesEnabled) return;
    onUpdateEntry(
      entry.entryId,
      {
        scope: nextScope,
        seriesId: nextScope === "series" ? context.seriesId : null,
        sharedScopeId: nextScope === "series" ? (context.sharedScopeId ?? null) : null,
        projectId: nextScope === "project" ? context.projectId : null,
      },
      `「${entry.title}」の共有範囲を「${getWorldBibleScopeLabel(nextScope)}」へ変更`,
    );
  };

  const sampleKeyOccurrences = new Map<string, number>();
  const describedByFor = (fieldKey: string) =>
    fieldErrors[fieldKey] && editorFeedback?.tone === "error" ? FEEDBACK_ELEMENT_ID : undefined;

  return (
    <section
      data-testid="world-bible-editor"
      aria-label="設定記事の編集と見本連携"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5 sm:p-4">
        <div className="mx-auto max-w-4xl space-y-4">
          {/* Single Mutually Exclusive Feedback Banner (role="alert" OR role="status") */}
          {editorFeedback && (
            <div
              id={FEEDBACK_ELEMENT_ID}
              data-testid="world-bible-editor-feedback"
              role={editorFeedback.tone === "error" ? "alert" : "status"}
              className={`flex flex-wrap items-center justify-between gap-2 rounded-[5px] border px-3 py-2 text-[11px] font-medium ${
                editorFeedback.tone === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {editorFeedback.tone === "error" ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="min-w-0 break-words">{editorFeedback.text}</span>
              </div>
              <button
                type="button"
                data-testid="world-bible-editor-feedback-close-btn"
                onClick={() => setEditorFeedback(null)}
                className="inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3 w-3 shrink-0" />
                <span>閉じる</span>
              </button>
            </div>
          )}

          {/* Header Card: Identity, Kind, Disambiguation, Scope */}
          <div className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 sm:p-3.5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <label className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 text-[10px] font-semibold text-[var(--text-secondary)]">
                    種別
                  </span>
                  <select
                    data-testid="world-bible-kind-select"
                    value={entry.kind}
                    onChange={(e) =>
                      onUpdateEntry(
                        entry.entryId,
                        { kind: e.target.value as WorldBibleEntryKind },
                        `種別を「${WORLD_BIBLE_KIND_META[e.target.value as WorldBibleEntryKind].shortLabelJa}」へ変更`,
                      )
                    }
                    className="h-[26px] min-w-0 max-w-full rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[11px] font-medium text-[var(--select-fg)]"
                  >
                    {WORLD_BIBLE_KIND_ORDER.map((kind) => (
                      <option key={kind} value={kind}>
                        {WORLD_BIBLE_KIND_META[kind].labelJa}
                      </option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  data-testid="world-bible-admin-info-toggle"
                  aria-expanded={showAdminInfo}
                  title="改名しても参照が切れない管理情報を確認・コピー"
                  onClick={() => setShowAdminInfo((prev) => !prev)}
                  className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Info className="h-3 w-3 shrink-0" />
                  <span>管理情報</span>
                </button>
              </div>

              {/* Scope Toggle & Delete */}
              <div className="flex flex-wrap items-center gap-2">
                <fieldset
                  aria-label="設定の適用範囲"
                  className="m-0 flex items-center gap-0.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
                >
                  <button
                    type="button"
                    data-testid="world-bible-entry-scope-series"
                    disabled={!seriesEnabled}
                    aria-pressed={entry.scope === "series"}
                    title={
                      seriesEnabled
                        ? `シリーズ「${context.seriesTitle || context.seriesId}」内の各話で共有`
                        : "シリーズ所属作品を開くと選択できます"
                    }
                    onClick={() => handleScopeSwitch("series")}
                    className={`h-[22px] whitespace-nowrap rounded-[3px] border border-transparent px-2 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLASS} ${
                      entry.scope === "series"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    シリーズ共通
                  </button>
                  <button
                    type="button"
                    data-testid="world-bible-entry-scope-project"
                    aria-pressed={entry.scope === "project"}
                    onClick={() => handleScopeSwitch("project")}
                    className={`h-[22px] whitespace-nowrap rounded-[3px] border border-transparent px-2 text-[10px] font-medium transition-colors ${
                      entry.scope === "project"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    この作品のみ
                  </button>
                </fieldset>

                {confirmDelete ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      やめる
                    </button>
                    <button
                      type="button"
                      data-testid="world-bible-confirm-delete-btn"
                      onClick={() => {
                        setConfirmDelete(false);
                        onRemoveEntry(entry.entryId);
                      }}
                      className="h-[24px] whitespace-nowrap rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--status-danger)] px-2 text-[10px] font-semibold text-[var(--status-danger-on-solid)] hover:bg-[var(--btn-danger-bg-hover)] hover:text-[var(--btn-danger-fg)]"
                    >
                      本当に削除
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="world-bible-delete-entry-btn"
                    onClick={() => setConfirmDelete(true)}
                    title="この設定記事を削除"
                    aria-label="この設定記事を削除"
                    className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {showAdminInfo && (
              <div
                data-testid="world-bible-admin-info-panel"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[10px] text-[var(--text-secondary)]"
              >
                <span
                  data-testid="world-bible-immutable-id"
                  className="min-w-0 break-all font-mono"
                >
                  管理識別子: {entry.entryId}
                </span>
                <button
                  type="button"
                  data-testid="world-bible-copy-admin-id-btn"
                  disabled={copyingAdminId}
                  onClick={() => void handleCopyAdminId()}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Copy className="h-3 w-3 shrink-0" />
                  <span>{copiedAdminId ? "コピー済み" : "コピー"}</span>
                </button>
              </div>
            )}

            {/* Duplicate Name Notice */}
            {isDuplicateTitle && (
              <div
                data-testid="world-bible-duplicate-warning"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-2 text-[10px] text-[var(--tone-amber-fg)]"
              >
                <div className="flex min-w-0 items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 break-words">
                    同じ名称「{entry.title}」の設定が {sameTitleEntries.length}{" "}
                    件あります。内部参照で厳密に区別されており、改名しても見本リンクは保たれます。区別メモを入力すると一覧で見分けやすくなります。
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {sameTitleEntries
                    .filter((other) => other.entryId !== entry.entryId)
                    .map((other) => (
                      <button
                        key={other.entryId}
                        type="button"
                        onClick={() => onSelectEntry(other.entryId)}
                        className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        別の「{other.title}」
                        {other.disambiguationTag ? `（${other.disambiguationTag}）` : ""}
                        へ移動
                      </button>
                    ))}
                </div>
              </div>
            )}

            {/* Title + Disambiguation Grid */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <label className="block min-w-0 space-y-1 md:col-span-7">
                <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  設定の名称（改名しても見本リンクは切れません）
                </span>
                <input
                  type="text"
                  data-testid="world-bible-title-input"
                  value={currentTitle}
                  aria-invalid={fieldErrors.title ? "true" : undefined}
                  aria-describedby={describedByFor("title")}
                  onChange={(e) => handleTitleChange(e.target.value)}
                  placeholder={kindMeta.placeholderTitle}
                  className="h-[32px] w-full min-w-0 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[13px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                />
              </label>

              <label className="block min-w-0 space-y-1 md:col-span-5">
                <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  同名区別メモ（任意）
                </span>
                <input
                  type="text"
                  data-testid="world-bible-disambig-input"
                  value={currentDisambig}
                  aria-invalid={fieldErrors.disambig ? "true" : undefined}
                  aria-describedby={describedByFor("disambig")}
                  onChange={(e) => handleDisambigChange(e.target.value)}
                  placeholder="例: 第1話 現代編 / クライアントA向け"
                  className="h-[32px] w-full min-w-0 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                />
              </label>
            </div>

            {/* Custom Tags Editor */}
            <div
              data-testid="world-bible-tags-editor"
              className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px]"
            >
              <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-[var(--text-secondary)]">
                <Tag className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                <span>タグ</span>
              </span>
              {normalizeWorldBibleTags(entry.tags).map((tag) => (
                <span
                  key={tag}
                  className="inline-flex max-w-full items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]"
                >
                  <span className="truncate">{tag}</span>
                  <button
                    type="button"
                    aria-label={`タグ「${tag}」を削除`}
                    data-testid={`world-bible-tag-remove-${tag}`}
                    onClick={() => {
                      clearFieldError("newTag");
                      onUpdateEntry(
                        entry.entryId,
                        {
                          tags: normalizeWorldBibleTags(entry.tags).filter(
                            (t) => t.toLowerCase() !== tag.toLowerCase(),
                          ),
                        },
                        `タグ「${tag}」を削除`,
                      );
                    }}
                    className="shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <input
                  type="text"
                  data-testid="world-bible-tag-input"
                  aria-label="追加するタグ名"
                  aria-invalid={fieldErrors.newTag ? "true" : undefined}
                  aria-describedby={describedByFor("newTag")}
                  value={newTagDraft}
                  onChange={(e) => {
                    setNewTagDraft(e.target.value);
                    if (fieldErrors.newTag) clearFieldError("newTag");
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e) || e.repeat) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddTag();
                      return;
                    }
                    if (e.key === "Escape" && !hasActiveModalEscapeHandler() && newTagDraft) {
                      e.preventDefault();
                      e.stopPropagation();
                      setNewTagDraft("");
                      clearFieldError("newTag");
                    }
                  }}
                  placeholder="例: 第1章・重要"
                  className="h-[22px] w-[132px] min-w-0 max-w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                />
                <button
                  type="button"
                  data-testid="world-bible-tag-add-btn"
                  onClick={handleAddTag}
                  className="inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-2.5 w-2.5 shrink-0" />
                  <span>追加</span>
                </button>
              </div>
            </div>

            {/* Version Stack Quick Status Bar */}
            {versionSummary && onOpenVersionsTab && (
              <div
                data-testid="world-bible-editor-version-bar"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px]"
              >
                <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1 font-mono font-bold text-[var(--text-primary)]">
                    <GitBranch className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                    <span>
                      版管理: {versionSummary.latestLabel}（全 {versionSummary.revisionCount} 版）
                    </span>
                  </span>
                  <span>採用記録 {versionSummary.adoptionCount} 件</span>
                  {versionSummary.pinnedCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                      <Lock className="h-2.5 w-2.5 shrink-0" />
                      <span>承認固定 {versionSummary.pinnedCount} 件</span>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="world-bible-open-versions-btn"
                  onClick={onOpenVersionsTab}
                  className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <GitBranch className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                  <span>版管理・選択改訂を開く</span>
                </button>
              </div>
            )}

            {/* Optional Graph & Map Quick Jump Bar */}
            {graphMapSummary && (onOpenGraphTab || onOpenMapTab) && (
              <div
                data-testid="world-bible-editor-graph-map-bar"
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px]"
              >
                <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                    <Network className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                    <span>
                      相関リンク {graphMapSummary.relationCount} 件 · 所属{" "}
                      {graphMapSummary.affiliationCount} 件
                    </span>
                  </span>
                  {graphMapSummary.isPinnedOnMap && (
                    <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
                      <MapPin className="h-2.5 w-2.5 shrink-0" />
                      <span>舞台地図に配置済み</span>
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {onOpenGraphTab && (
                    <button
                      type="button"
                      data-testid="world-bible-open-graph-btn"
                      onClick={onOpenGraphTab}
                      className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      <Network className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                      <span>相関図で見る</span>
                    </button>
                  )}
                  {onOpenMapTab && graphMapSummary.isPinnedOnMap && (
                    <button
                      type="button"
                      data-testid="world-bible-open-map-btn"
                      onClick={onOpenMapTab}
                      className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      <MapPin className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                      <span>舞台地図で見る</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Optional Story Timeline Quick Jump Bar */}
            {storyTimelineSummary && onOpenTimelineTab && (
              <div
                data-testid="world-bible-editor-timeline-bar"
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px]"
              >
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                  <CalendarClock className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
                  <span>
                    作中時系列: 関連出来事 {storyTimelineSummary.eventCount} 件 · 状態履歴{" "}
                    {storyTimelineSummary.factCount} 件
                  </span>
                </span>
                <button
                  type="button"
                  data-testid="world-bible-open-timeline-btn"
                  onClick={onOpenTimelineTab}
                  className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                >
                  <CalendarClock className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
                  <span>年表・時系列で見る</span>
                </button>
              </div>
            )}
          </div>

          {/* Linked Samples Section */}
          <div
            data-testid="world-bible-linked-samples-section"
            className="rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 sm:p-3.5"
          >
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Link2 className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.8} />
                <h3 className="min-w-0 break-words text-[12px] font-semibold text-[var(--text-primary)]">
                  根拠となる見本（共有素材ライブラリー連携 · {resolvedSamples.length} 件）
                </h3>
              </div>
              <button
                type="button"
                data-testid="world-bible-toggle-sample-picker-btn"
                onClick={() => {
                  setRebindingAssetId(null);
                  setPickerOpen((prev) => !prev);
                }}
                className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3 w-3 shrink-0" />
                <span>{pickerOpen ? "ピッカーを閉じる" : "共有ライブラリーから見本を紐づけ"}</span>
              </button>
            </div>

            {/* Inline Sample Picker */}
            {pickerOpen && (
              <div
                data-testid="world-bible-sample-picker"
                className="mb-3 space-y-2.5 rounded-[5px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                    紐づける見本素材を選択（絵・音・映像・3Dモデル）
                  </span>
                  <button
                    type="button"
                    aria-label="見本ピッカーを閉じる"
                    onClick={() => setPickerOpen(false)}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    data-testid="world-bible-picker-role-input"
                    value={pickerRoleLabel}
                    aria-invalid={fieldErrors.pickerRole ? "true" : undefined}
                    aria-describedby={describedByFor("pickerRole")}
                    onChange={(e) => handlePickerRoleChange(e.target.value)}
                    placeholder="役割ラベル（例: 衣装正面見本 / テーマ音 / 製品3D正本）"
                    className="h-[28px] min-w-0 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                  />
                  <input
                    type="text"
                    data-testid="world-bible-picker-note-input"
                    value={pickerNote}
                    aria-invalid={fieldErrors.pickerNote ? "true" : undefined}
                    aria-describedby={describedByFor("pickerNote")}
                    onChange={(e) => handlePickerNoteChange(e.target.value)}
                    placeholder="参照メモ（例: 金属粗さとLED色味のみ参照）"
                    className="h-[28px] min-w-0 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative min-w-0 flex-1 basis-[160px]">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      ref={pickerSearchInputRef}
                      type="text"
                      data-testid="world-bible-picker-search-input"
                      value={pickerSearch}
                      aria-invalid={fieldErrors.pickerSearch ? "true" : undefined}
                      aria-describedby={describedByFor("pickerSearch")}
                      onChange={(e) => handlePickerSearchChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e) || e.repeat) return;
                        if (e.key === "Escape" && pickerSearch) {
                          e.preventDefault();
                          e.stopPropagation();
                          setPickerSearch("");
                          clearFieldError("pickerSearch");
                        }
                      }}
                      placeholder="共有素材を検索..."
                      className="h-[26px] w-full min-w-0 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                    />
                    {pickerSearch && (
                      <button
                        type="button"
                        data-testid="world-bible-picker-search-clear-btn"
                        aria-label="見本検索語をクリア"
                        onClick={() => {
                          setPickerSearch("");
                          clearFieldError("pickerSearch");
                        }}
                        className="absolute right-1.5 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {SAMPLE_KIND_FILTERS.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setPickerKind(tab.id)}
                        className={`h-[24px] shrink-0 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium ${
                          pickerKind === tab.id
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid max-h-[200px] grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                  {filteredPickerAssets.length === 0 ? (
                    <p className="col-span-full py-3 text-center text-[11px] text-[var(--text-muted)]">
                      該当する見本素材が共有ライブラリーに見つかりません。
                    </p>
                  ) : (
                    filteredPickerAssets.map((asset) => {
                      const alreadyLinked = linkedAssetIds.has(asset.id);
                      const assetKindMeta = ASSET_KIND_META[asset.kind];
                      return (
                        <button
                          key={asset.id}
                          type="button"
                          data-testid={`world-bible-picker-asset-${asset.id}`}
                          onClick={() => handleLinkSampleFromPicker(asset)}
                          className="flex min-w-0 items-center gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 text-left transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                        >
                          <img
                            src={resolveAssetThumbUrl(asset)}
                            alt={asset.title}
                            onError={(event) => handleThumbImageError(event, asset)}
                            className="h-9 w-11 shrink-0 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] object-cover"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                              {asset.title}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                              <span>{assetKindMeta.labelJa}</span>
                              {alreadyLinked && (
                                <span className="rounded bg-[var(--tone-emerald-bg)] px-1 text-[var(--badge-main-fg)]">
                                  紐づけ済
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* Linked Samples Grid */}
            {resolvedSamples.length === 0 ? (
              <div
                data-testid="world-bible-no-samples"
                className="rounded-[5px] border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-4 text-center text-[11px] text-[var(--text-secondary)]"
              >
                まだ見本が紐づいていません。「共有ライブラリーから見本を紐づけ」から絵・音・映像・3Dモデルを関連付けると、説明と見本を一緒にたどれます。
              </div>
            ) : (
              <div className="space-y-2">
                {resolvedSamples.map((resolved) => {
                  const { ref, status, asset, renamedSinceLink, sameTitleDifferentIdCandidates } =
                    resolved;
                  const seenCount = sampleKeyOccurrences.get(ref.assetId) ?? 0;
                  sampleKeyOccurrences.set(ref.assetId, seenCount + 1);
                  const sampleRowKey =
                    seenCount === 0 ? ref.assetId : `${ref.assetId}__dup_${seenCount}`;

                  if (status === "missing" || !asset) {
                    const isRebindingThis = rebindingAssetId === ref.assetId;
                    return (
                      <div
                        key={sampleRowKey}
                        data-testid={`world-bible-sample-missing-${ref.assetId}`}
                        className="rounded-[5px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2">
                            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--tone-amber-fg)]" />
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-amber-fg)]">
                                  見本が見つかりません（元の対応を保持）
                                </span>
                                <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  役割: {ref.roleLabel}
                                </span>
                                <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  {formatCapturedKindLabel(ref.capturedKind)}
                                </span>
                              </div>
                              <div className="min-w-0 break-words text-[11px] font-semibold text-[var(--text-primary)]">
                                元の見本名: {ref.capturedTitle || "（名称控えなし）"}
                              </div>
                              {showAdminInfo && (
                                <div className="break-all font-mono text-[10px] text-[var(--text-secondary)]">
                                  元の管理識別子: {ref.assetId}
                                </div>
                              )}
                              {ref.note && (
                                <p className="min-w-0 break-words text-[10px] text-[var(--text-secondary)]">
                                  参照メモ: {ref.note}
                                </p>
                              )}
                              {sameTitleDifferentIdCandidates.length > 0 && (
                                <p
                                  data-testid={`world-bible-no-auto-replace-notice-${ref.assetId}`}
                                  className="min-w-0 break-words rounded-[4px] border border-[var(--tone-amber-border)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
                                >
                                  同名の別素材（{sameTitleDifferentIdCandidates.length}{" "}
                                  件）が見つかりましたが、識別子が異なるため
                                  <strong>自動では置き換えていません</strong>
                                  。意図した差し替えの場合のみ「別の見本へ付け替える」から選んでください。
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`world-bible-rebind-open-${ref.assetId}`}
                              onClick={() =>
                                setRebindingAssetId(isRebindingThis ? null : ref.assetId)
                              }
                              className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              <ArrowRightLeft className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                              <span>別の見本へ付け替える</span>
                            </button>
                            <button
                              type="button"
                              data-testid={`world-bible-unlink-sample-${ref.assetId}`}
                              onClick={() => onUnlinkSample(entry.entryId, ref.assetId)}
                              className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                            >
                              <Unlink className="h-3 w-3 shrink-0" />
                              <span>解除</span>
                            </button>
                          </div>
                        </div>

                        {isRebindingThis && (
                          <div
                            data-testid={`world-bible-rebind-picker-${ref.assetId}`}
                            className="mt-2.5 space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
                          >
                            <div className="text-[10px] font-semibold text-[var(--text-primary)]">
                              付け替え先の見本を明示的に選択してください:
                            </div>
                            <div className="grid max-h-[160px] grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                              {libraryEntries.map((candidate) => (
                                <button
                                  key={candidate.id}
                                  type="button"
                                  data-testid={`world-bible-rebind-choose-${candidate.id}`}
                                  onClick={() => {
                                    onRebindSample(entry.entryId, ref.assetId, candidate);
                                    setRebindingAssetId(null);
                                  }}
                                  className="flex min-w-0 items-center gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 text-left hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                                >
                                  <img
                                    src={resolveAssetThumbUrl(candidate)}
                                    alt={candidate.title}
                                    onError={(event) => handleThumbImageError(event, candidate)}
                                    className="h-8 w-10 shrink-0 rounded-[3px] bg-[var(--meter-well-bg)] object-cover"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                                      {candidate.title}
                                    </div>
                                    <div className="truncate text-[10px] text-[var(--text-secondary)]">
                                      {ASSET_KIND_META[candidate.kind].labelJa}
                                    </div>
                                  </div>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  }

                  const assetKindMeta = ASSET_KIND_META[asset.kind];
                  const thumbSrc = resolveAssetThumbUrl(asset) || buildAssetThumbnailDataUri(asset);
                  const roleValue =
                    sampleMetaDraftsByAssetId[ref.assetId]?.roleLabel ?? ref.roleLabel;
                  const noteValue = sampleMetaDraftsByAssetId[ref.assetId]?.note ?? ref.note;
                  const roleFieldKey = `sampleRole:${ref.assetId}`;
                  const noteFieldKey = `sampleNote:${ref.assetId}`;
                  return (
                    <div
                      key={sampleRowKey}
                      data-testid={`world-bible-sample-card-${asset.id}`}
                      className="flex flex-col gap-2.5 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 sm:flex-row sm:items-center"
                    >
                      <div className="h-[60px] w-[76px] shrink-0 overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]">
                        <img
                          src={thumbSrc}
                          alt={asset.title}
                          onError={(event) => handleThumbImageError(event, asset)}
                          className="h-full w-full object-cover"
                        />
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
                            <CheckCircle2 className="h-2.5 w-2.5 shrink-0" />
                            <span>参照一致</span>
                          </span>
                          <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                            {assetKindMeta.labelJa}
                          </span>
                          {renamedSinceLink && (
                            <span
                              data-testid={`world-bible-sample-renamed-badge-${asset.id}`}
                              className="rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-0.5 text-[10px] text-[var(--badge-folder-def-fg)]"
                            >
                              改名追従（旧名: {ref.capturedTitle}）
                            </span>
                          )}
                        </div>

                        <div className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                          {asset.title}
                        </div>

                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          <input
                            type="text"
                            aria-label={`見本「${asset.title}」の役割`}
                            aria-invalid={fieldErrors[roleFieldKey] ? "true" : undefined}
                            aria-describedby={describedByFor(roleFieldKey)}
                            value={roleValue}
                            onChange={(e) =>
                              handleSampleMetaChange(ref.assetId, "roleLabel", e.target.value)
                            }
                            placeholder="役割（例: 衣装正面見本）"
                            className="h-[24px] min-w-0 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                          />
                          <input
                            type="text"
                            aria-label={`見本「${asset.title}」の参照メモ`}
                            aria-invalid={fieldErrors[noteFieldKey] ? "true" : undefined}
                            aria-describedby={describedByFor(noteFieldKey)}
                            value={noteValue}
                            onChange={(e) =>
                              handleSampleMetaChange(ref.assetId, "note", e.target.value)
                            }
                            placeholder="参照メモ（例: 色味と質感の基準）"
                            className="h-[24px] min-w-0 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                          />
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:flex-col sm:items-end">
                        <button
                          type="button"
                          data-testid={`world-bible-open-sample-btn-${asset.id}`}
                          onClick={() => onOpenLibraryAsset(asset.id)}
                          className="flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                          <span>ライブラリーで開く</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`world-bible-unlink-sample-${asset.id}`}
                          onClick={() => onUnlinkSample(entry.entryId, ref.assetId)}
                          className="flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Unlink className="h-3 w-3 shrink-0" />
                          <span>紐づけ解除</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Summary & Guardrail Rules Card */}
          <div className="space-y-3.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 sm:p-3.5">
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                要点（一目で判断できるまとめ）
              </span>
              <textarea
                rows={3}
                data-testid="world-bible-summary-input"
                value={currentSummary}
                aria-invalid={fieldErrors.summary ? "true" : undefined}
                aria-describedby={describedByFor("summary")}
                onChange={(e) => handleSummaryChange(e.target.value)}
                placeholder={kindMeta.placeholderSummary}
                className="w-full min-w-0 resize-y rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 text-[11px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
              />
            </label>

            {/* Rules checklist */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                  守るべき決まり・禁止事項（{entry.rules.length} 件 · 統一制作指示書へ自動引用）
                </span>
              </div>

              {entry.rules.length > 0 && (
                <div data-testid="world-bible-rules-list" className="space-y-1.5">
                  {entry.rules.map((rule, idx) => {
                    const rowKey = ruleRowKeys[idx] ?? `${entry.entryId}_rk_fallback_${idx}`;
                    const fieldKey = `rule:${rowKey}`;
                    const ruleValue = ruleDraftsByKey[rowKey] ?? rule;
                    return (
                      <div key={rowKey} className="flex items-center gap-1.5">
                        <span className="w-5 shrink-0 text-right font-mono text-[10px] text-[var(--text-muted)]">
                          {idx + 1}.
                        </span>
                        <input
                          type="text"
                          data-testid={`world-bible-rule-input-${idx}`}
                          data-row-key={rowKey}
                          aria-label={`決まり ${idx + 1}`}
                          aria-invalid={fieldErrors[fieldKey] ? "true" : undefined}
                          aria-describedby={describedByFor(fieldKey)}
                          value={ruleValue}
                          onChange={(e) => handleUpdateRule(idx, rowKey, e.target.value)}
                          className="h-[28px] min-w-0 flex-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                        />
                        <button
                          type="button"
                          aria-label={`決まり ${idx + 1} を削除`}
                          data-testid={`world-bible-rule-remove-${idx}`}
                          onClick={() => handleRemoveRule(idx, rowKey)}
                          className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
                <input
                  type="text"
                  data-testid="world-bible-add-rule-input"
                  value={newRuleText}
                  aria-invalid={fieldErrors.newRule ? "true" : undefined}
                  aria-describedby={describedByFor("newRule")}
                  onChange={(e) => {
                    setNewRuleText(e.target.value);
                    if (fieldErrors.newRule) clearFieldError("newRule");
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e) || e.repeat) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddRule();
                      return;
                    }
                    if (e.key === "Escape" && !hasActiveModalEscapeHandler() && newRuleText) {
                      e.preventDefault();
                      e.stopPropagation();
                      setNewRuleText("");
                      clearFieldError("newRule");
                    }
                  }}
                  placeholder="新しい決まりを入力（例: ロゴ周囲は高さの0.5倍以上余白を確保）"
                  className="h-[28px] min-w-0 flex-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
                />
                <button
                  type="button"
                  data-testid="world-bible-add-rule-btn"
                  disabled={!newRuleText.trim()}
                  onClick={handleAddRule}
                  className={`flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Plus className="h-3 w-3 shrink-0" />
                  <span>決まりを追加</span>
                </button>
              </div>
            </div>

            {/* Detailed Notes */}
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                詳細説明・背景・例外メモ
              </span>
              <textarea
                rows={4}
                data-testid="world-bible-details-input"
                value={currentDetails}
                aria-invalid={fieldErrors.details ? "true" : undefined}
                aria-describedby={describedByFor("details")}
                onChange={(e) => handleDetailsChange(e.target.value)}
                placeholder="シーンごとの例外、過去話との差分、クライアントからの補足指示などを自由に記録できます"
                className="w-full min-w-0 resize-y rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 text-[11px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none aria-[invalid=true]:border-[var(--btn-danger-border)]"
              />
            </label>
          </div>
        </div>
      </div>
    </section>
  );
}
