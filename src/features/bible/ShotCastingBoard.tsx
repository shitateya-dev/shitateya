import {
  Ban,
  Check,
  Clapperboard,
  Clock,
  CloudSun,
  Copy,
  Download,
  Film,
  FolderKanban,
  Info,
  Layers,
  MapPin,
  Package,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Undo2,
  Upload,
  User,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { TimelineSnapshotDto_Serialize } from "../../generated/bindings";
import {
  CASTING_EXCLUDED_BADGE_CLASS,
  CASTING_SCOPE_LEVEL_ORDER,
  CASTING_SCOPE_META,
  CASTING_UNSET_BADGE_CLASS,
  type CastingScopeLevel,
  type CastMemberFieldKey,
  type CastSubjectKind,
  countLayerOverrides,
  excludeField,
  extractTimelineCuts,
  type FieldOverride,
  formatTimecodeShort,
  generateCastingId,
  makeCastingScopeKey,
  overrideField,
  type ResolvedCastMember,
  type ResolvedField,
  resolveShotCastingContext,
  SCENE_CONDITION_FIELD_META,
  type SceneConditionFieldKey,
  type ShotCastingPresetKind,
  type TimelineCutDescriptor,
} from "./shotCastingEngine";
import {
  type CastingExportFormat,
  type CastingImportPolicy,
  type CastingStatusFilter,
  exportShotCastingByFormat,
  filterCastingCuts,
  filterCastingScenes,
  planShotCastingImport,
} from "./shotCastingExport";
import {
  type ShotCastingContext,
  shotCastingActions,
  useShotCastingState,
} from "./shotCastingStore";
import { canUseSeriesScope, type WorldBibleEntry } from "./worldBibleEngine";

export interface ShotCastingBoardProps {
  context: ShotCastingContext;
  bibleEntries: readonly WorldBibleEntry[];
  timeline?: TimelineSnapshotDto_Serialize | null;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:opacity-100 disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-muted)]";

const MAX_EXCHANGE_BYTES = 5 * 1024 * 1024;
const MAX_SCENE_TITLE_LEN = 80;
const MAX_SCENE_TAG_LEN = 40;
const MAX_CUT_NAME_LEN = 80;
const MAX_CAST_TITLE_LEN = 80;
const MAX_CAST_COSTUME_LEN = 120;

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function getUtf8ByteLength(raw: string): number {
  return new TextEncoder().encode(raw).byteLength;
}

function validateCastingText(
  raw: string,
  options: { readonly label: string; readonly required?: boolean; readonly maxLen: number },
): string | null {
  if (hasControlChars(raw)) {
    return `${options.label}に制御文字は使用できません。`;
  }
  const trimmed = raw.trim();
  if (options.required && trimmed.length === 0) {
    return `${options.label}を入力してください。`;
  }
  if (trimmed.length > options.maxLen) {
    return `${options.label}は ${options.maxLen} 文字以内で入力してください。`;
  }
  return null;
}

function ScopeBadge({
  level,
  labelOverride,
  className = "",
}: {
  level: CastingScopeLevel;
  labelOverride?: string;
  className?: string;
}) {
  const meta = CASTING_SCOPE_META[level];
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${meta.badgeClass} ${className}`}
    >
      {labelOverride ?? meta.shortLabelJa}
    </span>
  );
}

function formatFallbackHint(
  resolved: ResolvedField<string>,
  displayValueTransform?: (val: string) => string,
): string {
  if (resolved.inheritedFallbackStatus === "value" && resolved.inheritedFallbackValue) {
    const label = displayValueTransform
      ? displayValueTransform(resolved.inheritedFallbackValue)
      : resolved.inheritedFallbackValue;
    const src = resolved.inheritedFallbackLevel
      ? CASTING_SCOPE_META[resolved.inheritedFallbackLevel].labelJa
      : "上位";
    return `${src}「${label}」へ戻る`;
  }
  if (resolved.inheritedFallbackStatus === "excluded") {
    const src = resolved.inheritedFallbackLevel
      ? CASTING_SCOPE_META[resolved.inheritedFallbackLevel].labelJa
      : "上位";
    return `${src}の意図的除外へ戻る`;
  }
  return "未指定へ戻る";
}

interface FieldOverrideRowProps {
  testIdPrefix: string;
  label: string;
  placeholder: string;
  targetLevel: CastingScopeLevel;
  resolved: ResolvedField<string>;
  displayValue?: string | null;
  displayValueTransform?: (val: string) => string;
  quickOptions?: readonly { value: string; label: string }[];
  onSetOverride: (next: FieldOverride<string>) => void;
  onClearOverride: () => void;
}

function FieldOverrideRow({
  testIdPrefix,
  label,
  placeholder,
  targetLevel,
  resolved,
  displayValue,
  displayValueTransform,
  quickOptions = [],
  onSetOverride,
  onClearOverride,
}: FieldOverrideRowProps) {
  const currentMode = resolved.targetField.mode;
  const currentValue = resolved.targetField.mode === "override" ? resolved.targetField.value : "";
  const currentReason = resolved.targetField.mode !== "inherit" ? resolved.targetField.reason : "";

  const effectiveDisplay =
    displayValue !== undefined
      ? displayValue
      : resolved.effectiveValue && displayValueTransform
        ? displayValueTransform(resolved.effectiveValue)
        : resolved.effectiveValue;

  const handleSelectMode = (mode: "inherit" | "override" | "exclude") => {
    if (mode === "inherit") {
      onClearOverride();
      return;
    }
    if (mode === "exclude") {
      onSetOverride(excludeField(currentReason));
      return;
    }
    const seedValue =
      currentValue ||
      (resolved.status === "value" && resolved.effectiveValue ? resolved.effectiveValue : "");
    onSetOverride(overrideField(seedValue, currentReason));
  };

  return (
    <div
      data-testid={`${testIdPrefix}-row`}
      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-[var(--text-primary)]">{label}</span>

          {resolved.status === "value" && effectiveDisplay ? (
            <>
              <span
                data-testid={`${testIdPrefix}-effective-value`}
                className="max-w-[260px] truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)]"
                title={effectiveDisplay}
              >
                {effectiveDisplay}
              </span>
              {resolved.sourceLevel && (
                <ScopeBadge
                  level={resolved.sourceLevel}
                  labelOverride={
                    resolved.sourceLevel === targetLevel && targetLevel === "cut"
                      ? "カット例外"
                      : `出典: ${CASTING_SCOPE_META[resolved.sourceLevel].shortLabelJa}`
                  }
                />
              )}
            </>
          ) : resolved.status === "excluded" ? (
            <>
              <span
                data-testid={`${testIdPrefix}-excluded-badge`}
                className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${CASTING_EXCLUDED_BADGE_CLASS}`}
              >
                <Ban className="h-3 w-3" />
                <span>意図的に除外</span>
              </span>
              {resolved.sourceLevel && (
                <ScopeBadge
                  level={resolved.sourceLevel}
                  labelOverride={`出典: ${CASTING_SCOPE_META[resolved.sourceLevel].shortLabelJa}`}
                />
              )}
            </>
          ) : (
            <span
              data-testid={`${testIdPrefix}-unset-badge`}
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] ${CASTING_UNSET_BADGE_CLASS}`}
            >
              未指定（継承）
            </span>
          )}
        </div>

        {/* 3-State Segmented Control */}
        <div className="flex shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 text-[10px]">
          <button
            type="button"
            data-testid={`${testIdPrefix}-mode-inherit`}
            aria-pressed={currentMode === "inherit"}
            onClick={() => handleSelectMode("inherit")}
            className={`rounded-[2px] px-2 py-0.5 font-medium transition-colors ${
              currentMode === "inherit"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            継承
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-mode-override`}
            aria-pressed={currentMode === "override"}
            onClick={() => handleSelectMode("override")}
            className={`rounded-[2px] px-2 py-0.5 font-medium transition-colors ${
              currentMode === "override"
                ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            例外指定
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-mode-exclude`}
            aria-pressed={currentMode === "exclude"}
            onClick={() => handleSelectMode("exclude")}
            className={`rounded-[2px] px-2 py-0.5 font-medium transition-colors ${
              currentMode === "exclude"
                ? "bg-[var(--btn-danger-bg)] text-[var(--badge-bonus-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            除外
          </button>
        </div>
      </div>

      {/* Inherited reason display */}
      {currentMode === "inherit" && resolved.reason && (
        <div className="mt-1.5 text-[10px] text-[var(--text-secondary)]">
          採用理由: {resolved.reason}
        </div>
      )}

      {/* Override Editor */}
      {currentMode === "override" && (
        <div className="mt-2 space-y-1.5 border-t border-[var(--border-default)] pt-2">
          <div className="grid grid-cols-1 gap-1.5 xl:grid-cols-2">
            <input
              type="text"
              data-testid={`${testIdPrefix}-value-input`}
              value={currentValue}
              onChange={(e) => onSetOverride(overrideField(e.target.value, currentReason))}
              placeholder={placeholder}
              className="h-[26px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <input
              type="text"
              data-testid={`${testIdPrefix}-reason-input`}
              value={currentReason}
              onChange={(e) => onSetOverride(overrideField(currentValue, e.target.value))}
              placeholder="変更理由メモ（例: 回想シーンだけ上着を変更）"
              className="h-[26px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>

          {quickOptions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {quickOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onSetOverride(overrideField(opt.value, currentReason))}
                  className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors ${
                    currentValue === opt.value
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span className="text-[10px] text-[var(--text-secondary)]">
              解除時: {formatFallbackHint(resolved, displayValueTransform)}
            </span>
            <button
              type="button"
              data-testid={`${testIdPrefix}-clear-btn`}
              onClick={onClearOverride}
              className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>例外を外す</span>
            </button>
          </div>
        </div>
      )}

      {/* Exclude Editor */}
      {currentMode === "exclude" && (
        <div className="mt-2 space-y-1.5 border-t border-[var(--border-default)] pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              data-testid={`${testIdPrefix}-exclude-reason-input`}
              value={currentReason}
              onChange={(e) => onSetOverride(excludeField(e.target.value))}
              placeholder="意図的に除外する理由（例: 子供時代はこの小物を持っていない）"
              className="h-[26px] min-w-[200px] flex-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--btn-danger-border)] focus:outline-none"
            />
            <button
              type="button"
              data-testid={`${testIdPrefix}-clear-btn`}
              onClick={onClearOverride}
              className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>除外を外す</span>
            </button>
          </div>
          <div className="text-[10px] text-[var(--text-secondary)]">
            上位階層に指定があっても、この階層（{CASTING_SCOPE_META[targetLevel].labelJa}
            ）では非適用として扱います（解除時:{" "}
            {formatFallbackHint(resolved, displayValueTransform)}）
          </div>
        </div>
      )}
    </div>
  );
}

export function ShotCastingBoard({ context, bibleEntries, timeline }: ShotCastingBoardProps) {
  const castingState = useShotCastingState();
  const { document, selectedLevel, selectedSceneId, selectedClipId } = castingState;

  const [addingScene, setAddingScene] = useState(false);
  const [newSceneTitle, setNewSceneTitle] = useState("");
  const [newSceneTag, setNewSceneTag] = useState("回想");
  const [addingCut, setAddingCut] = useState(false);
  const [newCutName, setNewCutName] = useState("");

  const [newCastKind, setNewCastKind] = useState<CastSubjectKind>("character");
  const [newCastTitle, setNewCastTitle] = useState("");
  const [newCastInitialCostume, setNewCastInitialCostume] = useState("");
  const [selectedBibleCastId, setSelectedBibleCastId] = useState("");
  const [showCutAdminInfo, setShowCutAdminInfo] = useState(false);
  const [copiedCutAdminId, setCopiedCutAdminId] = useState(false);
  const [copyingCutAdminId, setCopyingCutAdminId] = useState(false);
  const [cutAdminFeedback, setCutAdminFeedback] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  // Validation & store error alerts
  const [sceneFormError, setSceneFormError] = useState<string | null>(null);
  const [cutFormError, setCutFormError] = useState<string | null>(null);
  const [castFormError, setCastFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Search, filter & 3-format export/share state
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [statusFilter, setStatusFilter] = useState<CastingStatusFilter>("all");
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<CastingExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<CastingImportPolicy>("skip");
  const [exchangeText, setExchangeText] = useState("");
  const [copyingExchange, setCopyingExchange] = useState(false);
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    tone: "info" | "success" | "error";
    text: string;
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchQueryRef = useRef("");
  const escapeKeyHeldRef = useRef(false);
  const isMountedRef = useRef(true);
  const asyncGenRef = useRef(0);
  const cutAdminGenRef = useRef(0);
  const copyInFlightRef = useRef(false);
  const cutAdminCopyInFlightRef = useRef(false);
  const importInFlightRef = useRef(false);
  const cutAdminTimerRef = useRef<number | null>(null);

  const updateSearchQuery = (next: string) => {
    searchQueryRef.current = next;
    setSearchQuery(next);
  };

  const clearCutAdminTimer = useCallback(() => {
    if (cutAdminTimerRef.current !== null) {
      window.clearTimeout(cutAdminTimerRef.current);
      cutAdminTimerRef.current = null;
    }
  }, []);

  const seriesEnabled = canUseSeriesScope(context);
  const effectiveProjectId = context.projectId?.trim() || "project_default";
  const effectiveEpisodeId = context.episodeId?.trim() || `ep_${effectiveProjectId}`;
  const effectiveEpisodeLabel =
    context.episodeTitle?.trim() ||
    (context.episodeNumber ? `第${context.episodeNumber}話` : "本編（各話）");
  const sharedScopeToken =
    context.sharedScopeId === null
      ? "__null__"
      : context.sharedScopeId === undefined
        ? "__undef__"
        : context.sharedScopeId.trim();
  const scopeKey = `${context.seriesId?.trim() ?? ""}|${sharedScopeToken}|${effectiveProjectId}|${effectiveEpisodeId}`;
  const prevScopeKeyRef = useRef(scopeKey);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      asyncGenRef.current += 1;
      cutAdminGenRef.current += 1;
      clearCutAdminTimer();
      copyInFlightRef.current = false;
      cutAdminCopyInFlightRef.current = false;
      importInFlightRef.current = false;
      escapeKeyHeldRef.current = false;
    };
  }, [clearCutAdminTimer]);

  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    asyncGenRef.current += 1;
    cutAdminGenRef.current += 1;
    clearCutAdminTimer();
    copyInFlightRef.current = false;
    cutAdminCopyInFlightRef.current = false;
    importInFlightRef.current = false;
    escapeKeyHeldRef.current = false;
    setAddingScene(false);
    setNewSceneTitle("");
    setNewSceneTag("回想");
    setAddingCut(false);
    setNewCutName("");
    setNewCastTitle("");
    setNewCastInitialCostume("");
    setSelectedBibleCastId("");
    setShowCutAdminInfo(false);
    setCopiedCutAdminId(false);
    setCopyingCutAdminId(false);
    setCutAdminFeedback(null);
    setSceneFormError(null);
    setCutFormError(null);
    setCastFormError(null);
    setActionError(null);
    searchQueryRef.current = "";
    setSearchQuery("");
    setSearchFocused(false);
    setStatusFilter("all");
    setExchangeOpen(false);
    setExchangeText("");
    setCopyingExchange(false);
    setExchangeFeedback(null);
  }, [clearCutAdminTimer, scopeKey]);

  const projectScenes = useMemo(
    () =>
      document.scenes
        .filter((s) => s.projectId === effectiveProjectId || !context.projectId)
        .sort((a, b) => a.order - b.order),
    [context.projectId, document.scenes, effectiveProjectId],
  );

  const timelineCuts: TimelineCutDescriptor[] = useMemo(
    () => extractTimelineCuts(timeline, document.manualCuts, effectiveProjectId),
    [document.manualCuts, effectiveProjectId, timeline],
  );

  const exportInput = useMemo(
    () => ({
      context,
      document,
      scenes: projectScenes,
      cuts: timelineCuts,
      bibleEntries,
      effectiveProjectId,
      effectiveEpisodeId,
      effectiveEpisodeLabel,
    }),
    [
      bibleEntries,
      context,
      document,
      effectiveEpisodeId,
      effectiveEpisodeLabel,
      effectiveProjectId,
      projectScenes,
      timelineCuts,
    ],
  );

  const hasActiveFilter = searchQuery.trim().length > 0 || statusFilter !== "all";
  const filteredScenes = useMemo(
    () => filterCastingScenes(projectScenes, document, searchQuery, statusFilter),
    [document, projectScenes, searchQuery, statusFilter],
  );
  const filteredCuts = useMemo(
    () => filterCastingCuts(exportInput, searchQuery, statusFilter),
    [exportInput, searchQuery, statusFilter],
  );

  const canUndo = castingState.past.length > 0;
  const canRedo = castingState.future.length > 0;

  const handleUndo = () => {
    if (!canUndo) return;
    shotCastingActions.undo();
  };

  const handleRedo = () => {
    if (!canRedo) return;
    shotCastingActions.redo();
  };

  const handleExport = (fmt: CastingExportFormat = exportFormat) => {
    setExportFormat(fmt);
    const out = exportShotCastingByFormat(exportInput, fmt);
    setExchangeText(out);
    const label = fmt === "markdown" ? "Markdown" : fmt === "csv" ? "CSV" : "JSON";
    setExchangeFeedback({
      tone: "success",
      text: `香盤表・配役一覧を ${label} 形式で書き出しました。`,
    });
  };

  const handleCopyExchange = async () => {
    if (copyInFlightRef.current || exchangeText.trim().length === 0) {
      if (exchangeText.trim().length === 0 && !copyInFlightRef.current) {
        setExchangeFeedback({ tone: "error", text: "コピーするデータがありません。" });
      }
      return;
    }
    if (!navigator.clipboard?.writeText) {
      setExchangeFeedback({
        tone: "error",
        text: "クリップボードコピーを利用できません。入力欄から選択してコピーしてください。",
      });
      return;
    }
    const gen = asyncGenRef.current;
    copyInFlightRef.current = true;
    setCopyingExchange(true);
    try {
      await navigator.clipboard.writeText(exchangeText);
      if (isMountedRef.current && asyncGenRef.current === gen) {
        setExchangeFeedback({
          tone: "success",
          text: "共有データをクリップボードへコピーしました。",
        });
      }
    } catch {
      if (isMountedRef.current && asyncGenRef.current === gen) {
        setExchangeFeedback({
          tone: "error",
          text: "クリップボードへのコピーに失敗しました。入力欄から選択してコピーしてください。",
        });
      }
    } finally {
      if (asyncGenRef.current === gen) {
        copyInFlightRef.current = false;
        if (isMountedRef.current) {
          setCopyingExchange(false);
        }
      }
    }
  };

  const handleImportJson = () => {
    if (importInFlightRef.current) return;
    importInFlightRef.current = true;
    try {
      if (getUtf8ByteLength(exchangeText) > MAX_EXCHANGE_BYTES) {
        setExchangeFeedback({
          tone: "error",
          text: "共有データが 5 MB（UTF-8）の上限を超えています。内容を分割して取り込んでください。",
        });
        return;
      }

      const plan = planShotCastingImport(
        exchangeText,
        projectScenes,
        timelineCuts,
        bibleEntries,
        importPolicy,
      );
      if (!plan.ok) {
        setExchangeFeedback({ tone: "error", text: plan.message });
        return;
      }

      const sceneIdByTitle = new Map<string, string>();
      for (const s of projectScenes) {
        sceneIdByTitle.set(s.title.trim().toLowerCase(), s.sceneId);
      }

      let mutationFailed = 0;

      for (const sPlan of plan.scenes) {
        try {
          if (sPlan.action === "update" && sPlan.targetSceneId) {
            shotCastingActions.updateScene(sPlan.targetSceneId, {
              title: sPlan.title,
              kindTag: sPlan.kindTag,
              summary: sPlan.summary,
            });
            sceneIdByTitle.set(sPlan.title.trim().toLowerCase(), sPlan.targetSceneId);
          } else {
            const created = shotCastingActions.createScene({
              title: sPlan.title,
              kindTag: sPlan.kindTag,
              summary: sPlan.summary,
            });
            if (!created) {
              mutationFailed += 1;
            } else {
              sceneIdByTitle.set(created.title.trim().toLowerCase(), created.sceneId);
            }
          }
        } catch {
          mutationFailed += 1;
        }
      }

      for (const cPlan of plan.cuts) {
        try {
          const clipId =
            cPlan.action === "update" && cPlan.targetClipId
              ? cPlan.targetClipId
              : shotCastingActions.addManualCut({
                  name: cPlan.name,
                  durationMs: cPlan.durationMs,
                })?.clipId;

          if (!clipId) {
            mutationFailed += 1;
            continue;
          }

          if (cPlan.sceneTitle) {
            const matchedSceneId =
              sceneIdByTitle.get(cPlan.sceneTitle.trim().toLowerCase()) ?? null;
            if (matchedSceneId) {
              shotCastingActions.assignCutToScene(clipId, matchedSceneId);
            }
          }

          for (const cond of cPlan.conditions) {
            const overrideVal: FieldOverride<string> =
              cond.mode === "exclude"
                ? excludeField<string>(cond.reason)
                : overrideField(cond.value, cond.reason);
            shotCastingActions.setConditionField("cut", clipId, cond.fieldKey, overrideVal);
          }

          for (const member of cPlan.cast) {
            const entryId = member.matchedBibleEntryId ?? generateCastingId("cast");
            if (member.presence === "exclude") {
              shotCastingActions.setCastMemberField(
                "cut",
                clipId,
                {
                  entryId,
                  subjectKind: member.subjectKind,
                  fallbackTitle: member.title,
                },
                "presence",
                excludeField(member.reason),
              );
            } else {
              shotCastingActions.addCastSubject("cut", clipId, {
                entryId,
                subjectKind: member.subjectKind,
                fallbackTitle: member.title,
                initialAgeOrVariant: member.ageOrVariant,
                initialCostumeOrColor: member.costumeOrColor,
                initialProps: member.props,
                reason: member.reason,
              });
            }
          }
        } catch {
          mutationFailed += 1;
        }
      }

      const hasWarning =
        mutationFailed > 0 ||
        plan.invalid > 0 ||
        plan.clamped > 0 ||
        plan.unregisteredNames.length > 0;
      setExchangeFeedback({
        tone: hasWarning ? "error" : "success",
        text: mutationFailed > 0 ? `${plan.message}（反映失敗 ${mutationFailed}件）` : plan.message,
      });
    } finally {
      importInFlightRef.current = false;
    }
  };

  // Determine effective selected cut & scene
  const effectiveClipId = useMemo(() => {
    if (selectedClipId && timelineCuts.some((c) => c.clipId === selectedClipId)) {
      return selectedClipId;
    }
    return timelineCuts[0]?.clipId ?? null;
  }, [selectedClipId, timelineCuts]);

  const effectiveSceneId = useMemo(() => {
    if (selectedLevel === "cut" && effectiveClipId) {
      return document.clipToSceneMap[effectiveClipId] ?? null;
    }
    if (selectedSceneId && projectScenes.some((s) => s.sceneId === selectedSceneId)) {
      return selectedSceneId;
    }
    return projectScenes[0]?.sceneId ?? null;
  }, [document.clipToSceneMap, effectiveClipId, projectScenes, selectedLevel, selectedSceneId]);

  const effectiveLevel: CastingScopeLevel = useMemo(() => {
    if (selectedLevel === "series" && !seriesEnabled) return "project";
    if (selectedLevel === "scene" && !effectiveSceneId) return "project";
    if (selectedLevel === "cut" && !effectiveClipId) {
      return effectiveSceneId ? "scene" : "project";
    }
    return selectedLevel;
  }, [effectiveClipId, effectiveSceneId, selectedLevel, seriesEnabled]);

  const activeTargetId = useMemo(() => {
    switch (effectiveLevel) {
      case "series":
        return context.seriesId?.trim() || "";
      case "project":
        return effectiveProjectId;
      case "episode":
        return effectiveEpisodeId;
      case "scene":
        return effectiveSceneId ?? "";
      case "cut":
        return effectiveClipId ?? "";
    }
  }, [
    context.seriesId,
    effectiveClipId,
    effectiveEpisodeId,
    effectiveLevel,
    effectiveProjectId,
    effectiveSceneId,
  ]);

  const resolved = useMemo(
    () =>
      resolveShotCastingContext(
        document,
        {
          targetLevel: effectiveLevel,
          seriesId: context.seriesId,
          projectId: effectiveProjectId,
          episodeId: effectiveEpisodeId,
          sceneId: effectiveSceneId,
          clipId: effectiveClipId,
          seriesSharingDisabled: context.sharedScopeId === null,
        },
        bibleEntries,
      ),
    [
      bibleEntries,
      context.seriesId,
      context.sharedScopeId,
      document,
      effectiveClipId,
      effectiveEpisodeId,
      effectiveLevel,
      effectiveProjectId,
      effectiveSceneId,
    ],
  );

  const selectedCut = useMemo(
    () => timelineCuts.find((c) => c.clipId === effectiveClipId) ?? null,
    [effectiveClipId, timelineCuts],
  );

  const prevClipIdRef = useRef<string | null>(effectiveClipId);
  useEffect(() => {
    if (prevClipIdRef.current === effectiveClipId) return;
    prevClipIdRef.current = effectiveClipId;
    cutAdminGenRef.current += 1;
    clearCutAdminTimer();
    cutAdminCopyInFlightRef.current = false;
    setCopiedCutAdminId(false);
    setCopyingCutAdminId(false);
    setCutAdminFeedback(null);
  }, [clearCutAdminTimer, effectiveClipId]);

  const handleCopyCutAdminId = async () => {
    if (!selectedCut || cutAdminCopyInFlightRef.current) return;
    if (!navigator.clipboard?.writeText) {
      setCopiedCutAdminId(false);
      setCutAdminFeedback({
        tone: "error",
        text: "クリップボードコピーを利用できません。",
      });
      return;
    }
    const scopeGen = asyncGenRef.current;
    const cutGen = cutAdminGenRef.current;
    const targetClipId = selectedCut.clipId;
    cutAdminCopyInFlightRef.current = true;
    setCopyingCutAdminId(true);
    setCutAdminFeedback(null);
    try {
      await navigator.clipboard.writeText(targetClipId);
      if (
        isMountedRef.current &&
        asyncGenRef.current === scopeGen &&
        cutAdminGenRef.current === cutGen
      ) {
        setCopiedCutAdminId(true);
        setCutAdminFeedback({ tone: "success", text: "管理識別子をコピーしました。" });
        clearCutAdminTimer();
        cutAdminTimerRef.current = window.setTimeout(() => {
          cutAdminTimerRef.current = null;
          if (
            isMountedRef.current &&
            asyncGenRef.current === scopeGen &&
            cutAdminGenRef.current === cutGen
          ) {
            setCopiedCutAdminId(false);
            setCutAdminFeedback(null);
          }
        }, 1500);
      }
    } catch {
      if (
        isMountedRef.current &&
        asyncGenRef.current === scopeGen &&
        cutAdminGenRef.current === cutGen
      ) {
        setCopiedCutAdminId(false);
        setCutAdminFeedback({
          tone: "error",
          text: "管理識別子のコピーに失敗しました。",
        });
      }
    } finally {
      if (asyncGenRef.current === scopeGen && cutAdminGenRef.current === cutGen) {
        cutAdminCopyInFlightRef.current = false;
        if (isMountedRef.current) {
          setCopyingCutAdminId(false);
        }
      }
    }
  };

  // Track Escape key hold latch across keyup / blur / visibilitychange without clearing drafts
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposingKeyEvent(event)) return;
      if (event.key === "Escape" && event.repeat) {
        escapeKeyHeldRef.current = true;
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        escapeKeyHeldRef.current = false;
      }
    };
    const onBlur = () => {
      escapeKeyHeldRef.current = false;
    };
    const onVisibilityChange = () => {
      const hostDoc = globalThis.document;
      if (hostDoc && hostDoc.visibilityState === "hidden") {
        escapeKeyHeldRef.current = false;
      }
    };
    const hostDoc = globalThis.document;
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    if (hostDoc?.addEventListener) {
      hostDoc.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      if (hostDoc?.removeEventListener) {
        hostDoc.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, []);

  const isCutAdminInfoVisible =
    effectiveLevel === "cut" && Boolean(selectedCut) && showCutAdminInfo;

  useEffect(() => {
    if (effectiveLevel === "cut" && selectedCut) return;
    cutAdminGenRef.current += 1;
    clearCutAdminTimer();
    cutAdminCopyInFlightRef.current = false;
    setShowCutAdminInfo(false);
    setCopiedCutAdminId(false);
    setCopyingCutAdminId(false);
    setCutAdminFeedback(null);
  }, [clearCutAdminTimer, effectiveLevel, selectedCut]);

  const hasEscapeTarget =
    addingScene ||
    addingCut ||
    isCutAdminInfoVisible ||
    exchangeOpen ||
    (searchFocused && searchQuery.length > 0);
  const escapeStateRef = useRef({
    addingScene,
    addingCut,
    showCutAdminInfo: isCutAdminInfoVisible,
    exchangeOpen,
  });
  escapeStateRef.current = {
    addingScene,
    addingCut,
    showCutAdminInfo: isCutAdminInfoVisible,
    exchangeOpen,
  };

  useEffect(() => {
    if (!hasEscapeTarget) return;
    return registerModalEscapeHandler(() => {
      if (escapeKeyHeldRef.current) return;
      escapeKeyHeldRef.current = true;
      if (searchQueryRef.current.length > 0) {
        searchQueryRef.current = "";
        setSearchQuery("");
        return;
      }
      const cur = escapeStateRef.current;
      if (cur.addingScene) {
        setAddingScene(false);
        setSceneFormError(null);
        return;
      }
      if (cur.addingCut) {
        setAddingCut(false);
        setCutFormError(null);
        return;
      }
      if (cur.showCutAdminInfo) {
        setShowCutAdminInfo(false);
        cutAdminGenRef.current += 1;
        clearCutAdminTimer();
        cutAdminCopyInFlightRef.current = false;
        setCopiedCutAdminId(false);
        setCopyingCutAdminId(false);
        setCutAdminFeedback(null);
        return;
      }
      if (cur.exchangeOpen) {
        setExchangeOpen(false);
        setExchangeFeedback(null);
      }
    });
  }, [clearCutAdminTimer, hasEscapeTarget]);

  const selectedScene = useMemo(
    () => projectScenes.find((s) => s.sceneId === effectiveSceneId) ?? null,
    [effectiveSceneId, projectScenes],
  );

  const bibleById = useMemo(() => {
    const map = new Map<string, WorldBibleEntry>();
    for (const entry of bibleEntries) {
      map.set(entry.entryId, entry);
    }
    return map;
  }, [bibleEntries]);

  const castableBibleEntries = useMemo(
    () => bibleEntries.filter((e) => e.kind === "character" || e.kind === "product"),
    [bibleEntries],
  );

  const locationOptions = useMemo(() => {
    const fromBible = bibleEntries
      .filter((e) => e.kind === "location")
      .map((e) => ({
        value: e.entryId,
        label: e.disambiguationTag ? `${e.title}（${e.disambiguationTag}）` : e.title,
      }));
    const presets = SCENE_CONDITION_FIELD_META.locationEntryId.quickPresets.map((p) => ({
      value: p,
      label: p,
    }));
    const seen = new Set<string>();
    return [...fromBible, ...presets].filter((opt) => {
      if (seen.has(opt.value)) return false;
      seen.add(opt.value);
      return true;
    });
  }, [bibleEntries]);

  const transformLocationDisplay = (val: string) => {
    const entry = bibleById.get(val);
    if (!entry) return val;
    return entry.disambiguationTag ? `${entry.title}（${entry.disambiguationTag}）` : entry.title;
  };

  const getCountsForScope = (level: CastingScopeLevel, targetId: string | null | undefined) => {
    if (!targetId?.trim()) return { overrideCount: 0, excludeCount: 0, totalCount: 0 };
    return countLayerOverrides(document.layers[makeCastingScopeKey(level, targetId)]);
  };

  const handleCreateScene = () => {
    const titleErr = validateCastingText(newSceneTitle, {
      label: "場面名",
      required: true,
      maxLen: MAX_SCENE_TITLE_LEN,
    });
    if (titleErr) {
      setSceneFormError(titleErr);
      return;
    }
    const tagErr = validateCastingText(newSceneTag, {
      label: "タグ",
      maxLen: MAX_SCENE_TAG_LEN,
    });
    if (tagErr) {
      setSceneFormError(tagErr);
      return;
    }
    try {
      const created = shotCastingActions.createScene({
        title: newSceneTitle.trim(),
        kindTag: newSceneTag.trim(),
      });
      if (!created) {
        setSceneFormError("場面の作成に失敗しました。もう一度お試しください。");
        return;
      }
      setSceneFormError(null);
      setNewSceneTitle("");
      setAddingScene(false);
    } catch {
      setSceneFormError("場面の作成中にエラーが発生しました。もう一度お試しください。");
    }
  };

  const handleCreateManualCut = () => {
    const nameErr = validateCastingText(newCutName, {
      label: "カット名",
      required: true,
      maxLen: MAX_CUT_NAME_LEN,
    });
    if (nameErr) {
      setCutFormError(nameErr);
      return;
    }
    try {
      const created = shotCastingActions.addManualCut({
        name: newCutName.trim(),
        durationMs: 3000,
      });
      if (!created) {
        setCutFormError("カットの追加に失敗しました。もう一度お試しください。");
        return;
      }
      setCutFormError(null);
      setNewCutName("");
      setAddingCut(false);
    } catch {
      setCutFormError("カットの追加中にエラーが発生しました。もう一度お試しください。");
    }
  };

  const handleAddBibleCast = () => {
    if (!activeTargetId || !selectedBibleCastId) return;
    const entry = bibleById.get(selectedBibleCastId);
    if (!entry) return;
    try {
      shotCastingActions.addCastSubject(effectiveLevel, activeTargetId, {
        entryId: entry.entryId,
        subjectKind: entry.kind === "product" ? "product" : "character",
        fallbackTitle: entry.title,
        reason: `${CASTING_SCOPE_META[effectiveLevel].labelJa}で割り当て`,
      });
      setCastFormError(null);
      setSelectedBibleCastId("");
    } catch {
      setCastFormError("設定資料からの割り当てに失敗しました。もう一度お試しください。");
    }
  };

  const handleAddCustomCast = () => {
    if (!activeTargetId) return;
    const titleErr = validateCastingText(newCastTitle, {
      label: newCastKind === "product" ? "商品名" : "人物名",
      required: true,
      maxLen: MAX_CAST_TITLE_LEN,
    });
    if (titleErr) {
      setCastFormError(titleErr);
      return;
    }
    const costumeErr = validateCastingText(newCastInitialCostume, {
      label: newCastKind === "product" ? "配色" : "衣装",
      maxLen: MAX_CAST_COSTUME_LEN,
    });
    if (costumeErr) {
      setCastFormError(costumeErr);
      return;
    }
    try {
      shotCastingActions.addCastSubject(effectiveLevel, activeTargetId, {
        entryId: generateCastingId("cast"),
        subjectKind: newCastKind,
        fallbackTitle: newCastTitle.trim(),
        initialCostumeOrColor: newCastInitialCostume.trim() || undefined,
        reason: `${CASTING_SCOPE_META[effectiveLevel].labelJa}で割り当て`,
      });
      setCastFormError(null);
      setNewCastTitle("");
      setNewCastInitialCostume("");
    } catch {
      setCastFormError("直接追加に失敗しました。もう一度お試しください。");
    }
  };

  const handleApplyPreset = (preset: ShotCastingPresetKind) => {
    try {
      shotCastingActions.applyPreset(preset, bibleEntries, timelineCuts);
      setActionError(null);
    } catch {
      setActionError("プリセットの適用に失敗しました。");
    }
  };

  const handleRemoveScene = (sceneId: string) => {
    try {
      shotCastingActions.removeScene(sceneId);
      setActionError(null);
    } catch {
      setActionError("場面の削除に失敗しました。");
    }
  };

  const handleAssignCutScene = (clipId: string, nextSceneId: string | null) => {
    try {
      shotCastingActions.assignCutToScene(clipId, nextSceneId);
      shotCastingActions.selectScope("cut", { clipId, sceneId: nextSceneId });
      setActionError(null);
    } catch {
      setActionError("所属場面の変更に失敗しました。");
    }
  };

  const handleSetCondition = (fieldKey: SceneConditionFieldKey, next: FieldOverride<string>) => {
    if (!activeTargetId) return;
    try {
      shotCastingActions.setConditionField(effectiveLevel, activeTargetId, fieldKey, next);
      setActionError(null);
    } catch {
      setActionError("環境条件の更新に失敗しました。");
    }
  };

  const handleClearCondition = (fieldKey: SceneConditionFieldKey) => {
    if (!activeTargetId) return;
    try {
      shotCastingActions.clearConditionField(effectiveLevel, activeTargetId, fieldKey);
      setActionError(null);
    } catch {
      setActionError("環境条件の解除に失敗しました。");
    }
  };

  const activeTargetHeading = useMemo(() => {
    switch (effectiveLevel) {
      case "series":
        return context.seriesTitle || "シリーズ共通設定";
      case "project":
        return context.projectTitle || "現在の作品";
      case "episode":
        return effectiveEpisodeLabel;
      case "scene":
        return selectedScene?.title || "場面";
      case "cut":
        return selectedCut?.clipName || "カット";
    }
  }, [
    context.projectTitle,
    context.seriesTitle,
    effectiveEpisodeLabel,
    effectiveLevel,
    selectedCut?.clipName,
    selectedScene?.title,
  ]);

  const seriesCounts = getCountsForScope("series", context.seriesId);
  const projectCounts = getCountsForScope("project", effectiveProjectId);
  const episodeCounts = getCountsForScope("episode", effectiveEpisodeId);

  return (
    <div
      data-testid="shot-casting-board"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--bg-canvas)] text-[var(--text-primary)] md:flex-row md:overflow-hidden"
    >
      {/* Left Column: 5-Level Hierarchy & Cut List */}
      <aside
        data-testid="shot-casting-sidebar"
        aria-label="階層と場面・カットの一覧"
        className="flex max-h-[42vh] w-full shrink-0 flex-col overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-panel)] md:max-h-none md:w-[320px] md:border-r md:border-b-0 xl:w-[360px]"
      >
        <div className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold">
              <Layers className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>5 階層カスケード</span>
            </div>
            <span className="text-[10px] text-[var(--text-secondary)]">
              カット &gt; 場面 &gt; 各話 &gt; 作品 &gt; シリーズ
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <button
              type="button"
              data-testid="casting-preset-narrative-btn"
              onClick={() => handleApplyPreset("narrative_flashback")}
              className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>物語・回想例</span>
            </button>
            <button
              type="button"
              data-testid="casting-preset-commercial-btn"
              onClick={() => handleApplyPreset("commercial_color")}
              className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Tag className="h-3 w-3 text-[var(--tone-amber-fg)]" />
              <span>広告・カラー切替例</span>
            </button>
          </div>

          {/* Search & Status Filter Bar */}
          <div
            data-testid="casting-sidebar-filter-bar"
            className="mt-2 space-y-1.5 border-t border-[var(--border-subtle)] pt-2"
          >
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]" />
              <input
                ref={searchInputRef}
                type="text"
                aria-label="場面・カット検索"
                data-testid="casting-search-input"
                value={searchQuery}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                onChange={(e) => updateSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Escape") {
                    if (escapeKeyHeldRef.current || e.repeat) {
                      e.preventDefault();
                      e.stopPropagation();
                      return;
                    }
                    if (searchQueryRef.current.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      escapeKeyHeldRef.current = true;
                      updateSearchQuery("");
                    }
                  }
                }}
                placeholder="場面・カット・人物・条件で検索"
                className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pr-6 pl-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="検索語をクリア"
                  onClick={() => updateSearchQuery("")}
                  className="absolute right-1 rounded-[2px] p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "all", label: "すべて" },
                    { id: "override", label: "例外あり" },
                    { id: "exclude", label: "除外あり" },
                  ] as const
                ).map((chip) => {
                  const active = statusFilter === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      aria-pressed={active}
                      data-testid={`casting-filter-${chip.id}`}
                      onClick={() => setStatusFilter(chip.id)}
                      className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                        active
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>

              {hasActiveFilter && (
                <button
                  type="button"
                  data-testid="casting-filter-clear-btn"
                  onClick={() => {
                    updateSearchQuery("");
                    setStatusFilter("all");
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  解除
                </button>
              )}
            </div>

            <div
              data-testid="casting-filter-count"
              className="text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              場面 {filteredScenes.length} / {projectScenes.length} · カット {filteredCuts.length} /{" "}
              {timelineCuts.length}
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5">
          {/* Upper 3 Scope Levels */}
          <div className="space-y-1">
            <div className="px-1 text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
              共通・作品・各話の基準
            </div>

            <button
              type="button"
              data-testid="casting-scope-series"
              disabled={!seriesEnabled}
              onClick={() => shotCastingActions.selectScope("series")}
              className={`flex w-full items-center justify-between gap-2 rounded-[3px] border px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                effectiveLevel === "series"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
              } ${DISABLED_BTN_CLASS}`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <ScopeBadge level="series" />
                <span className="truncate font-medium">
                  {seriesEnabled ? context.seriesTitle || "シリーズ共通" : "単発（シリーズなし）"}
                </span>
              </div>
              {seriesCounts.totalCount > 0 && (
                <span className="shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {seriesCounts.totalCount}件
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="casting-scope-project"
              onClick={() => shotCastingActions.selectScope("project")}
              className={`flex w-full items-center justify-between gap-2 rounded-[3px] border px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                effectiveLevel === "project"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <ScopeBadge level="project" />
                <span className="truncate font-medium">{context.projectTitle || "現在の作品"}</span>
              </div>
              {projectCounts.totalCount > 0 && (
                <span className="shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {projectCounts.totalCount}件
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="casting-scope-episode"
              onClick={() => shotCastingActions.selectScope("episode")}
              className={`flex w-full items-center justify-between gap-2 rounded-[3px] border px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                effectiveLevel === "episode"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <ScopeBadge level="episode" />
                <span className="truncate font-medium">{effectiveEpisodeLabel}</span>
              </div>
              {episodeCounts.totalCount > 0 && (
                <span className="shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                  {episodeCounts.totalCount}件
                </span>
              )}
            </button>
          </div>

          {/* Scenes Section */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
                場面グループ（{projectScenes.length}）
              </span>
              <button
                type="button"
                data-testid="casting-add-scene-toggle-btn"
                onClick={() => {
                  setAddingScene((prev) => !prev);
                  setSceneFormError(null);
                }}
                className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>場面を追加</span>
              </button>
            </div>

            {addingScene && (
              <div className="space-y-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2">
                <input
                  type="text"
                  data-testid="casting-new-scene-title"
                  aria-label="場面名"
                  value={newSceneTitle}
                  onChange={(e) => {
                    setNewSceneTitle(e.target.value);
                    if (sceneFormError) setSceneFormError(null);
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleCreateScene();
                    }
                  }}
                  placeholder="場面名（例: 回想パート・子供時代）"
                  className="h-[26px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    data-testid="casting-new-scene-tag"
                    aria-label="場面タグ"
                    value={newSceneTag}
                    onChange={(e) => {
                      setNewSceneTag(e.target.value);
                      if (sceneFormError) setSceneFormError(null);
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleCreateScene();
                      }
                    }}
                    placeholder="タグ（回想 / 現代 / 広告カラー）"
                    className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="casting-new-scene-submit"
                    onClick={handleCreateScene}
                    className={`h-[24px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    作成
                  </button>
                </div>
                {sceneFormError && (
                  <p
                    role="alert"
                    data-testid="casting-new-scene-error"
                    className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {sceneFormError}
                  </p>
                )}
              </div>
            )}

            {projectScenes.length === 0 ? (
              <div className="rounded-[3px] border border-dashed border-[var(--border-default)] px-2.5 py-2 text-[10px] text-[var(--text-secondary)]">
                場面は必要に応じて追加できます（場面なしでカット単体指定も可能）
              </div>
            ) : filteredScenes.length === 0 ? (
              <div className="rounded-[3px] border border-dashed border-[var(--border-default)] px-2.5 py-2 text-[10px] text-[var(--text-secondary)]">
                条件に一致する場面はありません。
              </div>
            ) : (
              <div className="space-y-1">
                {filteredScenes.map((scene) => {
                  const counts = getCountsForScope("scene", scene.sceneId);
                  const assignedCutCount = timelineCuts.filter(
                    (c) => document.clipToSceneMap[c.clipId] === scene.sceneId,
                  ).length;
                  const isActive = effectiveLevel === "scene" && effectiveSceneId === scene.sceneId;
                  return (
                    <div
                      key={scene.sceneId}
                      data-testid={`casting-scene-${scene.sceneId}`}
                      className={`group flex items-center justify-between gap-1.5 rounded-[3px] border px-2 py-1.5 transition-colors ${
                        isActive
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          shotCastingActions.selectScope("scene", { sceneId: scene.sceneId })
                        }
                        className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          <ScopeBadge level="scene" />
                          <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                            {scene.title}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                          {scene.kindTag && (
                            <span className="rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1 py-0 text-[10px] text-[var(--badge-teaser-fg)]">
                              {scene.kindTag}
                            </span>
                          )}
                          <span>カット {assignedCutCount}</span>
                          {counts.overrideCount > 0 && (
                            <span className="text-[var(--badge-trailer-fg)]">
                              例外 {counts.overrideCount}
                            </span>
                          )}
                          {counts.excludeCount > 0 && (
                            <span className="text-[var(--badge-bonus-fg)]">
                              除外 {counts.excludeCount}
                            </span>
                          )}
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`場面「${scene.title}」を削除`}
                        onClick={() => handleRemoveScene(scene.sceneId)}
                        className="shrink-0 rounded-[2px] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-panel)] hover:text-[var(--badge-bonus-fg)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Cuts Section (Timeline Clips + Pre-Storyboard Cuts) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[10px] font-semibold tracking-wide text-[var(--text-secondary)]">
                カット一覧（{timelineCuts.length}）
              </span>
              <button
                type="button"
                data-testid="casting-add-cut-toggle-btn"
                onClick={() => {
                  setAddingCut((prev) => !prev);
                  setCutFormError(null);
                }}
                className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>カットを追加</span>
              </button>
            </div>

            {addingCut && (
              <div className="space-y-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    data-testid="casting-new-cut-name"
                    aria-label="カット名"
                    value={newCutName}
                    onChange={(e) => {
                      setNewCutName(e.target.value);
                      if (cutFormError) setCutFormError(null);
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleCreateManualCut();
                      }
                    }}
                    placeholder="絵コンテ前カット名（例: C03_回想アップ）"
                    className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="casting-new-cut-submit"
                    onClick={handleCreateManualCut}
                    className={`h-[24px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    追加
                  </button>
                </div>
                {cutFormError && (
                  <p
                    role="alert"
                    data-testid="casting-new-cut-error"
                    className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {cutFormError}
                  </p>
                )}
              </div>
            )}

            {timelineCuts.length === 0 ? (
              <div className="rounded-[3px] border border-dashed border-[var(--border-default)] p-2.5 text-[10px] leading-relaxed text-[var(--text-secondary)]">
                タイムラインにクリップを置くと自動で並びます。絵コンテやタイムライン前でも「カットを追加」や上部プリセットからすぐ割り当てできます。
              </div>
            ) : filteredCuts.length === 0 ? (
              <div className="rounded-[3px] border border-dashed border-[var(--border-default)] p-2.5 text-[10px] leading-relaxed text-[var(--text-secondary)]">
                条件に一致するカットはありません。
              </div>
            ) : (
              <div className="space-y-1.5">
                {filteredCuts.map((cut) => {
                  const assignedSceneId = document.clipToSceneMap[cut.clipId] ?? null;
                  const assignedScene = assignedSceneId
                    ? (projectScenes.find((s) => s.sceneId === assignedSceneId) ?? null)
                    : null;
                  const cutCounts = getCountsForScope("cut", cut.clipId);
                  const cutResolved = resolveShotCastingContext(
                    document,
                    {
                      targetLevel: "cut",
                      seriesId: context.seriesId,
                      projectId: effectiveProjectId,
                      episodeId: effectiveEpisodeId,
                      sceneId: assignedSceneId,
                      clipId: cut.clipId,
                      seriesSharingDisabled: context.sharedScopeId === null,
                    },
                    bibleEntries,
                  );
                  const activeCastMembers = cutResolved.castMembers.filter(
                    (m) => m.presence.status === "value" && m.presence.effectiveValue,
                  );
                  const isActive = effectiveLevel === "cut" && effectiveClipId === cut.clipId;

                  return (
                    <button
                      key={cut.clipId}
                      type="button"
                      data-testid={`casting-cut-${cut.clipId}`}
                      onClick={() =>
                        shotCastingActions.selectScope("cut", {
                          clipId: cut.clipId,
                          sceneId: assignedSceneId,
                        })
                      }
                      className={`flex w-full flex-col gap-1 rounded-[3px] border px-2.5 py-2 text-left transition-colors ${
                        isActive
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Film className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                          <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                            {cut.clipName}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                        <span className="tabular-nums">
                          {formatTimecodeShort(cut.startMs)} · {(cut.durationMs / 1000).toFixed(1)}s
                        </span>
                        {assignedScene ? (
                          <span className="rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1 py-0 text-[10px] text-[var(--badge-teaser-fg)]">
                            {assignedScene.kindTag
                              ? `${assignedScene.kindTag}: ${assignedScene.title}`
                              : assignedScene.title}
                          </span>
                        ) : (
                          <span className="rounded-[2px] border border-[var(--border-default)] px-1 py-0 text-[10px]">
                            場面未割当
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        {activeCastMembers.slice(0, 2).map((member) => (
                          <span
                            key={member.entryId}
                            className="max-w-[130px] truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                          >
                            {member.displayTitle}
                          </span>
                        ))}
                        {activeCastMembers.length > 2 && (
                          <span className="text-[10px] text-[var(--text-secondary)]">
                            +{activeCastMembers.length - 2}
                          </span>
                        )}
                        {cutCounts.overrideCount > 0 && (
                          <span
                            data-testid={`casting-cut-override-badge-${cut.clipId}`}
                            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${CASTING_SCOPE_META.cut.badgeClass}`}
                          >
                            例外 {cutCounts.overrideCount}
                          </span>
                        )}
                        {cutCounts.excludeCount > 0 && (
                          <span
                            data-testid={`casting-cut-exclude-badge-${cut.clipId}`}
                            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${CASTING_EXCLUDED_BADGE_CLASS}`}
                          >
                            除外 {cutCounts.excludeCount}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Right Column: Resolved Summary + 3-State Override Editor */}
      <section
        data-testid="shot-casting-editor"
        aria-label="採用結果と例外エディタ"
        className="flex min-w-0 flex-1 flex-col bg-[var(--bg-canvas)] p-3.5 md:overflow-y-auto"
      >
        {actionError && (
          <div
            role="alert"
            data-testid="casting-action-error"
            className="mb-3 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
          >
            {actionError}
          </div>
        )}
        {/* Active Scope Header & Cascade Breadcrumb */}
        <div className="mb-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <ScopeBadge
                  level={effectiveLevel}
                  labelOverride={CASTING_SCOPE_META[effectiveLevel].labelJa}
                />
                <h2
                  data-testid="casting-active-heading"
                  className="truncate text-[14px] font-semibold text-[var(--text-primary)]"
                >
                  {activeTargetHeading}
                </h2>
                {effectiveLevel === "cut" && selectedCut && (
                  <button
                    type="button"
                    data-testid="casting-cut-admin-info-toggle"
                    aria-expanded={showCutAdminInfo}
                    title="カット参照の管理情報を確認・コピー"
                    onClick={() => setShowCutAdminInfo((prev) => !prev)}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Info className="h-3 w-3" />
                    <span>管理情報</span>
                  </button>
                )}
              </div>
              {isCutAdminInfoVisible && selectedCut && (
                <div
                  data-testid="casting-cut-admin-info-panel"
                  className="mt-1.5 flex flex-wrap items-center gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
                >
                  <span className="min-w-0 break-all font-mono">
                    管理識別子: {selectedCut.clipId}
                  </span>
                  <button
                    type="button"
                    data-testid="casting-cut-admin-copy-btn"
                    disabled={copyingCutAdminId}
                    onClick={() => void handleCopyCutAdminId()}
                    className={`inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    <Copy className="h-3 w-3" />
                    <span>{copiedCutAdminId ? "コピー済み" : "コピー"}</span>
                  </button>
                  {cutAdminFeedback && (
                    <span
                      role={cutAdminFeedback.tone === "error" ? "alert" : "status"}
                      data-testid="casting-cut-admin-feedback"
                      className={
                        cutAdminFeedback.tone === "error"
                          ? "text-[var(--btn-danger-fg)]"
                          : "text-[var(--tone-emerald-fg)]"
                      }
                    >
                      {cutAdminFeedback.text}
                    </span>
                  )}
                </div>
              )}
              <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                {CASTING_SCOPE_META[effectiveLevel].descriptionJa}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[10px]">
              {/* Dedicated Undo / Redo & Export/Share Bar */}
              <div data-testid="casting-tools-bar" className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="casting-undo-btn"
                  disabled={!canUndo}
                  onClick={handleUndo}
                  className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Undo2 className="h-3 w-3 shrink-0" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  data-testid="casting-redo-btn"
                  disabled={!canRedo}
                  onClick={handleRedo}
                  className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Redo2 className="h-3 w-3 shrink-0" />
                  <span>やり直す</span>
                </button>
                <button
                  type="button"
                  data-testid="casting-exchange-toggle"
                  aria-expanded={exchangeOpen}
                  onClick={() => setExchangeOpen((prev) => !prev)}
                  className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                    exchangeOpen
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>書出・共有</span>
                </button>
              </div>
              {effectiveLevel === "cut" && selectedCut && (
                <label className="flex min-w-0 flex-wrap items-center gap-1.5 text-[var(--text-secondary)]">
                  <span>所属場面:</span>
                  <select
                    data-testid="casting-cut-scene-select"
                    value={document.clipToSceneMap[selectedCut.clipId] ?? ""}
                    onChange={(e) =>
                      handleAssignCutScene(selectedCut.clipId, e.target.value || null)
                    }
                    className="h-[24px] max-w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    <option value="">場面未割当（各話・作品から直接継承）</option>
                    {projectScenes.map((scene) => (
                      <option key={scene.sceneId} value={scene.sceneId}>
                        {scene.kindTag ? `[${scene.kindTag}] ${scene.title}` : scene.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 tabular-nums text-[var(--text-secondary)]">
                この階層の例外 {resolved.totalOverridesAtTarget} · 除外{" "}
                {resolved.totalExclusionsAtTarget}
              </span>
            </div>
          </div>

          {/* Collapsible 3-Format Call Sheet Export & Safe JSON Import Drawer */}
          {exchangeOpen && (
            <div
              data-testid="casting-exchange-drawer"
              className="mt-2.5 space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: "markdown", label: "Markdown" },
                      { id: "csv", label: "CSV" },
                      { id: "json", label: "JSON" },
                    ] as const
                  ).map((fmt) => (
                    <button
                      key={fmt.id}
                      type="button"
                      aria-pressed={exportFormat === fmt.id}
                      data-testid={`casting-export-format-${fmt.id}`}
                      onClick={() => handleExport(fmt.id)}
                      className={`h-[24px] rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                        exportFormat === fmt.id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {fmt.label}
                    </button>
                  ))}
                </div>

                <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                  <span>重複時の扱い</span>
                  <select
                    data-testid="casting-import-policy-select"
                    value={importPolicy}
                    onChange={(e) => setImportPolicy(e.target.value as CastingImportPolicy)}
                    className="h-[24px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名追加</option>
                  </select>
                </label>
              </div>

              <textarea
                aria-label="香盤表・共有データ"
                data-testid="casting-exchange-textarea"
                rows={5}
                value={exchangeText}
                onChange={(e) => setExchangeText(e.target.value)}
                placeholder="形式を選んで書き出すか、共有 JSON データを貼り付けて取り込めます"
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="casting-export-btn"
                    onClick={() => handleExport(exportFormat)}
                    className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>書き出し</span>
                  </button>
                  <button
                    type="button"
                    data-testid="casting-export-copy-btn"
                    disabled={copyingExchange || exchangeText.trim().length === 0}
                    onClick={() => void handleCopyExchange()}
                    className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    <Copy className="h-3 w-3 shrink-0" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    data-testid="casting-import-btn"
                    onClick={handleImportJson}
                    className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>JSON取り込み</span>
                  </button>
                </div>

                {exchangeFeedback && (
                  <div
                    role={exchangeFeedback.tone === "error" ? "alert" : "status"}
                    data-testid="casting-exchange-feedback"
                    className={`rounded-[2px] border px-2 py-0.5 text-[10px] ${
                      exchangeFeedback.tone === "error"
                        ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
                        : exchangeFeedback.tone === "success"
                          ? "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
                          : "border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] text-[var(--tone-blue-fg)]"
                    }`}
                  >
                    {exchangeFeedback.text}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 5-Level Cascade Path Indicator */}
          <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t border-[var(--border-default)] pt-2 text-[10px]">
            <span className="mr-1 font-medium text-[var(--text-secondary)]">継承ルート:</span>
            {CASTING_SCOPE_LEVEL_ORDER.map((lvl, idx) => {
              const rank = CASTING_SCOPE_LEVEL_ORDER.indexOf(effectiveLevel);
              const isIncluded = idx <= rank;
              const isCurrent = lvl === effectiveLevel;
              const hasLayerKey = Boolean(resolved.activeScopeKeys[lvl]);
              return (
                <span key={lvl} className="inline-flex items-center gap-1">
                  {idx > 0 && <span className="text-[var(--text-secondary)]">→</span>}
                  <span
                    className={`rounded-[2px] border px-1.5 py-0.5 font-medium ${
                      isCurrent
                        ? CASTING_SCOPE_META[lvl].badgeClass
                        : isIncluded && hasLayerKey
                          ? "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                          : "border-transparent bg-transparent text-[var(--text-muted)]"
                    }`}
                  >
                    {CASTING_SCOPE_META[lvl].shortLabelJa}
                  </span>
                </span>
              );
            })}
          </div>
        </div>

        {/* Section 1: Resolved Breakdown Summary (Kitsu-style At-a-Glance) */}
        <div
          data-testid="casting-resolved-summary"
          className="mb-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
              <Clapperboard className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>現在の採用結果と出典（一目で確認）</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
              <span className="inline-flex items-center gap-1">
                <Check className="h-3 w-3 text-[var(--tone-emerald-fg)]" />
                <span>採用（出典付き）</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Ban className="h-3 w-3 text-[var(--btn-danger-fg)]" />
                <span>意図的に除外</span>
              </span>
              <span>未指定 = 上位継承</span>
            </div>
          </div>

          {/* Environment Summary Strip */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {(
              [
                {
                  key: "locationEntryId",
                  icon: MapPin,
                  label: "場所・舞台",
                  field: resolved.conditions.locationEntryId,
                  display: resolved.conditions.locationDisplayLabel,
                },
                {
                  key: "timeOfDay",
                  icon: Clock,
                  label: "時間帯",
                  field: resolved.conditions.timeOfDay,
                  display: resolved.conditions.timeOfDay.effectiveValue,
                },
                {
                  key: "weather",
                  icon: CloudSun,
                  label: "天候",
                  field: resolved.conditions.weather,
                  display: resolved.conditions.weather.effectiveValue,
                },
                {
                  key: "brandNote",
                  icon: ShieldCheck,
                  label: "広告・ブランド特記",
                  field: resolved.conditions.brandNote,
                  display: resolved.conditions.brandNote.effectiveValue,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.key}
                  data-testid={`casting-summary-cond-${item.key}`}
                  className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[var(--text-secondary)]">
                      <Icon className="h-3 w-3" />
                      <span>{item.label}</span>
                    </span>
                    {item.field.sourceLevel && <ScopeBadge level={item.field.sourceLevel} />}
                  </div>
                  {item.field.status === "value" && item.display ? (
                    <span
                      className="truncate text-[11px] font-semibold text-[var(--text-primary)]"
                      title={item.display}
                    >
                      {item.display}
                    </span>
                  ) : item.field.status === "excluded" ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--badge-bonus-fg)]">
                      <Ban className="h-3 w-3" />
                      <span>意図的に除外</span>
                    </span>
                  ) : (
                    <span className="text-[11px] text-[var(--text-secondary)]">未指定</span>
                  )}
                </div>
              );
            })}
          </div>

          {/* Cast Members Summary Strip */}
          {resolved.castMembers.length > 0 && (
            <div className="mt-2 grid grid-cols-1 gap-2 xl:grid-cols-2">
              {resolved.castMembers.map((member) => (
                <div
                  key={member.entryId}
                  data-testid={`casting-summary-member-${member.entryId}`}
                  className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      {member.subjectKind === "product" ? (
                        <Package className="h-3.5 w-3.5 text-[var(--tone-amber-fg)]" />
                      ) : (
                        <User className="h-3.5 w-3.5 text-[var(--tone-cyan-fg)]" />
                      )}
                      <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                        {member.displayTitle}
                      </span>
                      {member.disambiguationTag && (
                        <span className="text-[10px] text-[var(--text-secondary)]">
                          ({member.disambiguationTag})
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {member.presence.status === "excluded" ? (
                        <span
                          className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${CASTING_EXCLUDED_BADGE_CLASS}`}
                        >
                          <Ban className="h-3 w-3" />
                          <span>この場面・カットでは除外</span>
                        </span>
                      ) : (
                        <span className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
                          登場
                        </span>
                      )}
                      {member.presence.sourceLevel && (
                        <ScopeBadge level={member.presence.sourceLevel} />
                      )}
                    </div>
                  </div>

                  {member.presence.status !== "excluded" && (
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[10px]">
                      <span className="inline-flex items-center gap-1">
                        <span className="text-[var(--text-secondary)]">
                          {member.subjectKind === "product" ? "仕様:" : "年齢:"}
                        </span>
                        <span className="font-medium text-[var(--text-primary)]">
                          {member.ageOrVariant.status === "excluded"
                            ? "意図的に除外"
                            : (member.ageOrVariant.effectiveValue ?? "未指定")}
                        </span>
                        {member.ageOrVariant.sourceLevel && (
                          <ScopeBadge level={member.ageOrVariant.sourceLevel} />
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="text-[var(--text-secondary)]">
                          {member.subjectKind === "product" ? "配色:" : "衣装:"}
                        </span>
                        <span className="font-medium text-[var(--text-primary)]">
                          {member.costumeOrColor.status === "excluded"
                            ? "意図的に除外"
                            : (member.costumeOrColor.effectiveValue ?? "未指定")}
                        </span>
                        {member.costumeOrColor.sourceLevel && (
                          <ScopeBadge level={member.costumeOrColor.sourceLevel} />
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="text-[var(--text-secondary)]">
                          {member.subjectKind === "product" ? "付属:" : "小物:"}
                        </span>
                        <span className="font-medium text-[var(--text-primary)]">
                          {member.props.status === "excluded"
                            ? "意図的に除外"
                            : (member.props.effectiveValue ?? "未指定")}
                        </span>
                        {member.props.sourceLevel && (
                          <ScopeBadge level={member.props.sourceLevel} />
                        )}
                      </span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Section 2: Cast Member (Characters & Products) Editor */}
        <div
          data-testid="casting-members-section"
          className="mb-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
        >
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
              <User className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>登場人物・商品の割り当てと例外指定</span>
            </div>
            <span className="text-[10px] text-[var(--text-secondary)]">
              編集対象: {CASTING_SCOPE_META[effectiveLevel].labelJa}
            </span>
          </div>

          {/* Add Character / Product Bar */}
          <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
            {castableBibleEntries.length > 0 && (
              <div className="flex min-w-[210px] flex-1 items-center gap-1">
                <select
                  data-testid="casting-add-from-bible-select"
                  value={selectedBibleCastId}
                  onChange={(e) => setSelectedBibleCastId(e.target.value)}
                  className="h-[26px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                >
                  <option value="">設定資料から人物・商品を選ぶ...</option>
                  {castableBibleEntries.map((entry) => (
                    <option key={entry.entryId} value={entry.entryId}>
                      [{entry.kind === "product" ? "商品" : "人物"}] {entry.title}
                      {entry.disambiguationTag ? `（${entry.disambiguationTag}）` : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid="casting-add-from-bible-btn"
                  disabled={!selectedBibleCastId || !activeTargetId}
                  onClick={handleAddBibleCast}
                  className={`h-[26px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  紐づけて追加
                </button>
              </div>
            )}

            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              <select
                data-testid="casting-custom-kind-select"
                aria-label="追加種別"
                value={newCastKind}
                onChange={(e) => {
                  setNewCastKind(e.target.value as CastSubjectKind);
                  if (castFormError) setCastFormError(null);
                }}
                className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-primary)]"
              >
                <option value="character">人物</option>
                <option value="product">商品</option>
              </select>
              <input
                type="text"
                data-testid="casting-custom-title-input"
                aria-label={newCastKind === "product" ? "商品名" : "人物名"}
                value={newCastTitle}
                onChange={(e) => {
                  setNewCastTitle(e.target.value);
                  if (castFormError) setCastFormError(null);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddCustomCast();
                  }
                }}
                placeholder={newCastKind === "product" ? "商品名を入力..." : "人物名を入力..."}
                className="h-[26px] min-w-[110px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <input
                type="text"
                data-testid="casting-custom-costume-input"
                aria-label={newCastKind === "product" ? "配色" : "衣装"}
                value={newCastInitialCostume}
                onChange={(e) => {
                  setNewCastInitialCostume(e.target.value);
                  if (castFormError) setCastFormError(null);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddCustomCast();
                  }
                }}
                placeholder={newCastKind === "product" ? "配色（任意）" : "衣装（任意）"}
                className="h-[26px] min-w-[100px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <button
                type="button"
                data-testid="casting-custom-add-btn"
                disabled={!newCastTitle.trim() || !activeTargetId}
                onClick={handleAddCustomCast}
                className={`inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>直接追加</span>
              </button>
            </div>
            {castFormError && (
              <p
                role="alert"
                data-testid="casting-custom-cast-error"
                className="w-full rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {castFormError}
              </p>
            )}
          </div>

          {resolved.castMembers.length === 0 ? (
            <div className="rounded-[3px] border border-dashed border-[var(--border-default)] p-4 text-center text-[11px] text-[var(--text-secondary)]">
              まだ登場人物・商品が割り当てられていません。上から設定資料を選ぶか、名前を直接入力して必要な分だけ追加できます。
            </div>
          ) : (
            <div className="space-y-2.5">
              {resolved.castMembers.map((member) => (
                <CastMemberEditorCard
                  key={member.entryId}
                  member={member}
                  targetLevel={effectiveLevel}
                  activeTargetId={activeTargetId}
                  onActionError={setActionError}
                />
              ))}
            </div>
          )}
        </div>

        {/* Section 3: Environment & Direction Conditions */}
        <div
          data-testid="casting-conditions-section"
          className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
        >
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
              <FolderKanban className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>場面・カットの環境と演出条件（場所・時間帯・天候・ブランド特記）</span>
            </div>
            <span className="text-[10px] text-[var(--text-secondary)]">
              必要な項目だけ指定・例外化できます
            </span>
          </div>

          <div className="space-y-2">
            {(
              ["locationEntryId", "timeOfDay", "weather", "brandNote"] as SceneConditionFieldKey[]
            ).map((fieldKey) => {
              const meta = SCENE_CONDITION_FIELD_META[fieldKey];
              const fieldResolved = resolved.conditions[fieldKey];
              const quickOpts =
                fieldKey === "locationEntryId"
                  ? locationOptions
                  : meta.quickPresets.map((p) => ({ value: p, label: p }));
              return (
                <FieldOverrideRow
                  key={fieldKey}
                  testIdPrefix={`casting-cond-${fieldKey}`}
                  label={meta.labelJa}
                  placeholder={meta.placeholder}
                  targetLevel={effectiveLevel}
                  resolved={fieldResolved}
                  displayValue={
                    fieldKey === "locationEntryId"
                      ? resolved.conditions.locationDisplayLabel
                      : undefined
                  }
                  displayValueTransform={
                    fieldKey === "locationEntryId" ? transformLocationDisplay : undefined
                  }
                  quickOptions={quickOpts}
                  onSetOverride={(next) => handleSetCondition(fieldKey, next)}
                  onClearOverride={() => handleClearCondition(fieldKey)}
                />
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}

function CastMemberEditorCard({
  member,
  targetLevel,
  activeTargetId,
  onActionError,
}: {
  member: ResolvedCastMember;
  targetLevel: CastingScopeLevel;
  activeTargetId: string;
  onActionError: (message: string | null) => void;
}) {
  const isProduct = member.subjectKind === "product";
  const subjectPayload = {
    entryId: member.entryId,
    subjectKind: member.subjectKind,
    fallbackTitle: member.displayTitle,
  };

  const presenceMode = member.presence.targetField.mode;
  const presenceReason =
    member.presence.targetField.mode !== "inherit" ? member.presence.targetField.reason : "";

  const setField = (
    fieldKey: CastMemberFieldKey,
    override: FieldOverride<string> | FieldOverride<boolean>,
  ) => {
    if (!activeTargetId) return;
    try {
      shotCastingActions.setCastMemberField(
        targetLevel,
        activeTargetId,
        subjectPayload,
        fieldKey,
        override,
      );
      onActionError(null);
    } catch {
      onActionError("登場素材の更新に失敗しました。");
    }
  };

  const clearField = (fieldKey: CastMemberFieldKey) => {
    if (!activeTargetId) return;
    try {
      shotCastingActions.clearCastMemberField(
        targetLevel,
        activeTargetId,
        member.entryId,
        fieldKey,
      );
      onActionError(null);
    } catch {
      onActionError("登場素材の解除に失敗しました。");
    }
  };

  return (
    <div
      data-testid={`casting-member-card-${member.entryId}`}
      className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {isProduct ? (
            <Package className="h-4 w-4 shrink-0 text-[var(--tone-amber-fg)]" />
          ) : (
            <User className="h-4 w-4 shrink-0 text-[var(--tone-cyan-fg)]" />
          )}
          <span className="text-[12px] font-semibold text-[var(--text-primary)]">
            {member.displayTitle}
          </span>
          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {isProduct ? "商品" : "人物"}
          </span>
          {member.presence.status === "excluded" ? (
            <span
              data-testid={`casting-member-presence-excluded-${member.entryId}`}
              className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${CASTING_EXCLUDED_BADGE_CLASS}`}
            >
              <Ban className="h-3 w-3" />
              <span>意図的に除外</span>
            </span>
          ) : member.presence.status === "value" && member.presence.effectiveValue ? (
            <span className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--badge-main-fg)]">
              登場
            </span>
          ) : (
            <span
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] ${CASTING_UNSET_BADGE_CLASS}`}
            >
              未指定
            </span>
          )}
          {member.presence.sourceLevel && (
            <ScopeBadge
              level={member.presence.sourceLevel}
              labelOverride={`出典: ${CASTING_SCOPE_META[member.presence.sourceLevel].shortLabelJa}`}
            />
          )}
        </div>

        {/* Presence 3-state controls */}
        <div className="flex shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5 text-[10px]">
          <button
            type="button"
            data-testid={`casting-member-${member.entryId}-presence-inherit`}
            aria-pressed={presenceMode === "inherit"}
            onClick={() => clearField("presence")}
            className={`rounded-[2px] px-2 py-0.5 font-medium ${
              presenceMode === "inherit"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            継承
          </button>
          <button
            type="button"
            data-testid={`casting-member-${member.entryId}-presence-override`}
            aria-pressed={presenceMode === "override"}
            onClick={() => setField("presence", overrideField(true, presenceReason))}
            className={`rounded-[2px] px-2 py-0.5 font-medium ${
              presenceMode === "override"
                ? "bg-[var(--tone-emerald-bg)] text-[var(--badge-main-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            登場指定
          </button>
          <button
            type="button"
            data-testid={`casting-member-${member.entryId}-presence-exclude`}
            aria-pressed={presenceMode === "exclude"}
            onClick={() => setField("presence", excludeField(presenceReason))}
            className={`rounded-[2px] px-2 py-0.5 font-medium ${
              presenceMode === "exclude"
                ? "bg-[var(--btn-danger-bg)] text-[var(--badge-bonus-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            意図的に除外
          </button>
        </div>
      </div>

      {presenceMode === "exclude" && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[10px]">
          <input
            type="text"
            data-testid={`casting-member-${member.entryId}-presence-exclude-reason`}
            value={presenceReason}
            onChange={(e) => setField("presence", excludeField(e.target.value))}
            placeholder="この場面・カットで出さない理由（例: 商品単体カットのため人物を意図的に除外）"
            className="h-[24px] min-w-[200px] flex-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => clearField("presence")}
            className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <RotateCcw className="h-3 w-3" />
            <span>除外を外す</span>
          </button>
        </div>
      )}

      {member.presence.status !== "excluded" && (
        <div className="space-y-1.5">
          <FieldOverrideRow
            testIdPrefix={`casting-member-${member.entryId}-ageOrVariant`}
            label={isProduct ? "モデル・バリエーション" : "年齢・時期"}
            placeholder={
              isProduct
                ? "例: S1 限定春モデル / 標準エディション"
                : "例: 22歳（現代） / 9歳（子供時代）"
            }
            targetLevel={targetLevel}
            resolved={member.ageOrVariant}
            onSetOverride={(next) => setField("ageOrVariant", next)}
            onClearOverride={() => clearField("ageOrVariant")}
          />
          <FieldOverrideRow
            testIdPrefix={`casting-member-${member.entryId}-costumeOrColor`}
            label={isProduct ? "カラー・パッケージ" : "衣装・上着"}
            placeholder={
              isProduct
                ? "例: マットブラック / 限定サクラピンク"
                : "例: 紺色トレンチコート / 黄色いレインコート"
            }
            targetLevel={targetLevel}
            resolved={member.costumeOrColor}
            onSetOverride={(next) => setField("costumeOrColor", next)}
            onClearOverride={() => clearField("costumeOrColor")}
          />
          <FieldOverrideRow
            testIdPrefix={`casting-member-${member.entryId}-props`}
            label={isProduct ? "付属品・同梱物" : "所持小物"}
            placeholder={
              isProduct
                ? "例: 専用充電ドック / 限定ギフトボックス"
                : "例: 左耳の銀イヤリング / ビニール傘"
            }
            targetLevel={targetLevel}
            resolved={member.props}
            onSetOverride={(next) => setField("props", next)}
            onClearOverride={() => clearField("props")}
          />
        </div>
      )}
    </div>
  );
}
