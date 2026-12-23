import {
  Bookmark,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Film,
  Redo2,
  Scissors,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { isTextEntryFocusTarget } from "../../app/modalFocusGuards";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { formatRulerLabel, formatTimecode } from "../../app/timecode";
import type { StudioStateController } from "../../app/useStudioState";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import {
  type AudioEnvelopeSample,
  DEFAULT_SCENE_CUT_PARAMS,
  DEFAULT_SILENCE_DETECTION_PARAMS,
  type DetectedSceneCut,
  detectSceneCutsFromFrames,
  detectSilenceAndSpeechSegments,
  extractEnvelopeFromMediaUrl,
  type FrameLumaHistogram,
  planBatchSceneSplits,
  resolveBrowserMediaBlobUrl,
  type SceneAnalysisSourceMode,
  type SceneCutDetectionResult,
  type SilenceAnalysisSourceMode,
  type SilenceDetectionResult,
  sampleVideoFrameHistograms,
} from "./autoCutSceneEngine";
import {
  type AutoCutAbSlot,
  type AutoCutAbState,
  type AutoCutDuplicatePolicy,
  type AutoCutExportFormat,
  type AutoCutHistoryState,
  type AutoCutPresetParams,
  type AutoCutRecipe,
  countAutoCutParamDiffs,
  createAutoCutHistory,
  createAutoCutRecipe,
  deleteAutoCutRecipe,
  filterAndSortAutoCutRecipes,
  formatAutoCutCsv,
  formatAutoCutJsonPack,
  formatAutoCutMarkdown,
  formatAutoCutParamSummary,
  importAutoCutJsonPack,
  listAutoCutParamDiffLabels,
  loadAutoCutAbSlots,
  loadCustomAutoCutRecipes,
  loadFavoriteAutoCutRecipeIds,
  pushAutoCutHistory,
  redoAutoCutHistory,
  saveAutoCutAbSlots,
  saveCustomAutoCutRecipes,
  saveFavoriteAutoCutRecipeIds,
  toggleFavoriteAutoCutRecipe,
  undoAutoCutHistory,
} from "./autoCutScenePresetStore";
import { proEditsStoreActions } from "./proEditsStore";
import { timelineMarkersStoreActions } from "./timelineMarkersStore";

export type AutoCutSceneMode = "silence" | "scene";

export interface AutoCutScenePanelProps {
  readonly studio: StudioStateController;
  readonly selectedClip: TimelineClipDto_Serialize | null;
  readonly initialOpen?: boolean;
  readonly initialMode?: AutoCutSceneMode;
}

const DB_MIN_DISPLAY = -60;
const DB_MAX_DISPLAY = 0;

function dbToNormalizedHeight(db: number): number {
  const clamped = Math.max(DB_MIN_DISPLAY, Math.min(DB_MAX_DISPLAY, db));
  return (clamped - DB_MIN_DISPLAY) / (DB_MAX_DISPLAY - DB_MIN_DISPLAY);
}

function SilenceEnvelopeChart({
  result,
  thresholdDb,
}: {
  readonly result: SilenceDetectionResult | null;
  readonly thresholdDb: number;
}) {
  const hatchPatternId = useId();
  const width = 248;
  const height = 64;
  const padX = 4;
  const padY = 6;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const thresholdNorm = dbToNormalizedHeight(thresholdDb);
  const thresholdY = padY + (1 - thresholdNorm) * innerH;

  if (!result || result.envelope.length === 0) {
    return (
      <div
        data-testid="silence-envelope-placeholder"
        className="flex h-[64px] w-full items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-center text-[10px] text-[var(--text-secondary)]"
      >
        「無音を解析」を実行すると発話と無音区間を波形表示します
      </div>
    );
  }

  const totalMs = Math.max(1, result.clipDurationMs);
  const msToX = (ms: number) => padX + (ms / totalMs) * innerW;

  // 表示用に最大 80 本程度へ間引きして鮮明なバーを描画
  const maxBars = 80;
  const step = Math.max(1, Math.ceil(result.envelope.length / maxBars));
  const bars: Array<{
    readonly key: number;
    readonly x: number;
    readonly barW: number;
    readonly barH: number;
    readonly y: number;
    readonly isSilent: boolean;
  }> = [];

  for (let i = 0; i < result.envelope.length; i += step) {
    let maxDb = -96;
    const first = result.envelope[i];
    const last = result.envelope[Math.min(result.envelope.length - 1, i + step - 1)];
    for (let j = i; j < Math.min(result.envelope.length, i + step); j += 1) {
      if (result.envelope[j].db > maxDb) maxDb = result.envelope[j].db;
    }
    const centerMs = first.offsetMs + (last.offsetMs + last.durationMs - first.offsetMs) / 2;
    const isSilent = result.silenceSegments.some(
      (seg) => centerMs >= seg.startMs && centerMs <= seg.endMs,
    );
    const norm = dbToNormalizedHeight(maxDb);
    const barH = Math.max(2, norm * innerH);
    const x1 = msToX(first.offsetMs);
    const x2 = msToX(last.offsetMs + last.durationMs);
    const barW = Math.max(1.2, x2 - x1 - 0.6);
    bars.push({
      key: i,
      x: x1,
      barW,
      barH,
      y: padY + innerH - barH,
      isSilent,
    });
  }

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="無音・発話区間の波形プレビュー"
      data-testid="silence-envelope-svg"
      className="h-[64px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
    >
      <title>無音・発話区間の波形プレビュー</title>
      <defs>
        <pattern
          id={hatchPatternId}
          width="6"
          height="6"
          patternTransform="rotate(45 0 0)"
          patternUnits="userSpaceOnUse"
        >
          <line
            x1="0"
            y1="0"
            x2="0"
            y2="6"
            stroke="#f43f5e"
            strokeWidth="1.5"
            strokeOpacity="0.45"
          />
        </pattern>
      </defs>

      {/* 保持する発話区間（エメラルド背景帯） */}
      {result.speechSegments.map((seg) => {
        const x = msToX(seg.startMs);
        const w = Math.max(1, msToX(seg.endMs) - x);
        return (
          <rect
            key={seg.id}
            x={x}
            y={padY}
            width={w}
            height={innerH}
            fill="#10b981"
            fillOpacity="0.12"
          />
        );
      })}

      {/* 削除対象の無音区間（ローズ斜線ハッチ帯） */}
      {result.silenceSegments.map((seg) => {
        const x = msToX(seg.startMs);
        const w = Math.max(1.5, msToX(seg.endMs) - x);
        return (
          <g key={seg.id}>
            <rect x={x} y={padY} width={w} height={innerH} fill="#f43f5e" fillOpacity="0.16" />
            <rect x={x} y={padY} width={w} height={innerH} fill={`url(#${hatchPatternId})`} />
          </g>
        );
      })}

      {/* 音量バー */}
      {bars.map((bar) => (
        <rect
          key={bar.key}
          x={bar.x}
          y={bar.y}
          width={bar.barW}
          height={bar.barH}
          rx="0.5"
          fill={bar.isSilent ? "#fb7185" : "#10b981"}
          fillOpacity={bar.isSilent ? "0.65" : "0.9"}
        />
      ))}

      {/* 無音しきい値ライン */}
      <line
        x1={padX}
        y1={thresholdY}
        x2={width - padX}
        y2={thresholdY}
        stroke="#fbbf24"
        strokeDasharray="3 2"
        strokeWidth="1"
      />
      <text
        x={width - padX - 2}
        y={Math.max(12, thresholdY - 2)}
        textAnchor="end"
        fontSize="10"
        fill="#fbbf24"
      >
        {thresholdDb} dB
      </text>
    </svg>
  );
}

function SceneCutSparkline({
  result,
  enabledMap,
}: {
  readonly result: SceneCutDetectionResult | null;
  readonly enabledMap: Readonly<Record<string, boolean>>;
}) {
  const width = 248;
  const height = 64;
  const padX = 4;
  const padY = 6;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  if (!result || result.scoreSeries.length === 0) {
    return (
      <div
        data-testid="scene-cut-placeholder"
        className="flex h-[64px] w-full items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-center text-[10px] text-[var(--text-secondary)]"
      >
        「シーン切替を解析」を実行すると場面変化スコアを表示します
      </div>
    );
  }

  const totalMs = Math.max(1, result.clipDurationMs);
  const msToX = (ms: number) => padX + (ms / totalMs) * innerW;
  const scoreToY = (score: number) => padY + (1 - Math.max(0, Math.min(1, score))) * innerH;
  const thresholdY = scoreToY(result.thresholdScore);

  const polyPoints = result.scoreSeries
    .map((pt) => `${msToX(pt.offsetMs).toFixed(1)},${scoreToY(pt.score).toFixed(1)}`)
    .join(" ");

  const firstX = msToX(result.scoreSeries[0].offsetMs).toFixed(1);
  const lastX = msToX(result.scoreSeries[result.scoreSeries.length - 1].offsetMs).toFixed(1);
  const bottomY = (padY + innerH).toFixed(1);
  const areaPoints = `${firstX},${bottomY} ${polyPoints} ${lastX},${bottomY}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="シーン切替スコアの推移グラフ"
      data-testid="scene-cut-sparkline-svg"
      className="h-[64px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
    >
      <title>シーン切替スコアの推移グラフ</title>

      {/* エリア塗りつぶし */}
      <polygon points={areaPoints} fill="#38bdf8" fillOpacity="0.16" />

      {/* スコア折れ線 */}
      <polyline
        fill="none"
        stroke="#38bdf8"
        strokeWidth="1.4"
        strokeLinejoin="round"
        points={polyPoints}
      />

      {/* 検出しきい値ライン */}
      <line
        x1={padX}
        y1={thresholdY}
        x2={width - padX}
        y2={thresholdY}
        stroke="#f59e0b"
        strokeDasharray="3 2"
        strokeWidth="1"
      />

      {/* 検出カット位置ピン */}
      {result.cuts.map((cut) => {
        const isEnabled = enabledMap[cut.id] ?? cut.enabled;
        const cx = msToX(cut.offsetMs);
        const cy = scoreToY(cut.score);
        return (
          <g key={cut.id}>
            <line
              x1={cx}
              y1={padY}
              x2={cx}
              y2={padY + innerH}
              stroke={isEnabled ? "#f59e0b" : "#64748b"}
              strokeWidth={isEnabled ? "1.25" : "0.8"}
              strokeDasharray={isEnabled ? undefined : "2 2"}
            />
            <circle
              cx={cx}
              cy={cy}
              r={isEnabled ? "2.6" : "2"}
              fill={isEnabled ? "#f59e0b" : "#475569"}
              stroke="#0f172a"
              strokeWidth="0.75"
            />
          </g>
        );
      })}
    </svg>
  );
}

export function AutoCutScenePanel({
  studio,
  selectedClip,
  initialOpen = false,
  initialMode = "silence",
}: AutoCutScenePanelProps) {
  const [panelOpen, setPanelOpen] = useState(initialOpen);
  const [activeMode, setActiveMode] = useState<AutoCutSceneMode>(initialMode);

  // 無音自動カットのパラメータ・解析結果
  const [thresholdDb, setThresholdDb] = useState(DEFAULT_SILENCE_DETECTION_PARAMS.thresholdDb);
  const [minSilenceMs, setMinSilenceMs] = useState(DEFAULT_SILENCE_DETECTION_PARAMS.minSilenceMs);
  const [paddingMs, setPaddingMs] = useState(DEFAULT_SILENCE_DETECTION_PARAMS.paddingMs);
  const [analyzingSilence, setAnalyzingSilence] = useState(false);
  const [applyingSilence, setApplyingSilence] = useState(false);
  const [silenceCache, setSilenceCache] = useState<{
    readonly clipId: string;
    readonly durationMs: number;
    readonly envelope: readonly AudioEnvelopeSample[];
    readonly sourceMode: SilenceAnalysisSourceMode;
  } | null>(null);

  // シーン自動分割のパラメータ・解析結果
  const [sensitivityPct, setSensitivityPct] = useState(
    Math.round(DEFAULT_SCENE_CUT_PARAMS.sensitivity * 100),
  );
  const [minShotMs, setMinShotMs] = useState(DEFAULT_SCENE_CUT_PARAMS.minShotMs);
  const [analyzingScene, setAnalyzingScene] = useState(false);
  const [applyingScene, setApplyingScene] = useState(false);
  const [sceneCache, setSceneCache] = useState<{
    readonly clipId: string;
    readonly durationMs: number;
    readonly frames: readonly FrameLumaHistogram[];
    readonly sourceMode: SceneAnalysisSourceMode;
  } | null>(null);
  // 独自検出レシピ・専用50段階履歴・2案A/B比較・3形式共有
  const [historyState, setHistoryState] = useState<AutoCutHistoryState>(() =>
    createAutoCutHistory({
      thresholdDb: DEFAULT_SILENCE_DETECTION_PARAMS.thresholdDb,
      minSilenceMs: DEFAULT_SILENCE_DETECTION_PARAMS.minSilenceMs,
      paddingMs: DEFAULT_SILENCE_DETECTION_PARAMS.paddingMs,
      sensitivityPct: Math.round(DEFAULT_SCENE_CUT_PARAMS.sensitivity * 100),
      minShotMs: DEFAULT_SCENE_CUT_PARAMS.minShotMs,
    }),
  );
  const [customRecipes, setCustomRecipes] = useState<readonly AutoCutRecipe[]>(() =>
    loadCustomAutoCutRecipes(),
  );
  const [favoriteIds, setFavoriteIds] = useState<readonly string[]>(() =>
    loadFavoriteAutoCutRecipeIds(),
  );
  const [abState, setAbState] = useState<AutoCutAbState>(() => loadAutoCutAbSlots());
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [recipeNameInput, setRecipeNameInput] = useState("");
  const [recipeMemoInput, setRecipeMemoInput] = useState("");
  const [recipeSearchQuery, setRecipeSearchQuery] = useState("");
  const [exportFormat, setExportFormat] = useState<AutoCutExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<AutoCutDuplicatePolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  const commitParams = (patch: Partial<AutoCutPresetParams>) => {
    const next: AutoCutPresetParams = {
      thresholdDb: patch.thresholdDb ?? thresholdDb,
      minSilenceMs: patch.minSilenceMs ?? minSilenceMs,
      paddingMs: patch.paddingMs ?? paddingMs,
      sensitivityPct: patch.sensitivityPct ?? sensitivityPct,
      minShotMs: patch.minShotMs ?? minShotMs,
    };
    setThresholdDb(next.thresholdDb);
    setMinSilenceMs(next.minSilenceMs);
    setPaddingMs(next.paddingMs);
    setSensitivityPct(next.sensitivityPct);
    setMinShotMs(next.minShotMs);
    setHistoryState((prev) => pushAutoCutHistory(prev, next));
  };

  const applyParamsDirect = (next: AutoCutPresetParams) => {
    setThresholdDb(next.thresholdDb);
    setMinSilenceMs(next.minSilenceMs);
    setPaddingMs(next.paddingMs);
    setSensitivityPct(next.sensitivityPct);
    setMinShotMs(next.minShotMs);
  };

  const currentParams: AutoCutPresetParams = useMemo(
    () => ({
      thresholdDb,
      minSilenceMs,
      paddingMs,
      sensitivityPct,
      minShotMs,
    }),
    [thresholdDb, minSilenceMs, paddingMs, sensitivityPct, minShotMs],
  );

  const recipeListView = useMemo(
    () => filterAndSortAutoCutRecipes(customRecipes, favoriteIds, recipeSearchQuery),
    [customRecipes, favoriteIds, recipeSearchQuery],
  );

  const abDiffCount = useMemo(
    () => countAutoCutParamDiffs(abState.slotA, abState.slotB),
    [abState.slotA, abState.slotB],
  );

  const abDiffLabels = useMemo(
    () => listAutoCutParamDiffLabels(abState.slotA, abState.slotB),
    [abState.slotA, abState.slotB],
  );

  const canUndoParams = historyState.past.length > 0;
  const canRedoParams = historyState.future.length > 0;

  const [cutOverridesState, setCutOverridesState] = useState<{
    readonly clipId: string;
    readonly map: Record<string, boolean>;
  }>({ clipId: "", map: {} });
  const [feedbackState, setFeedbackState] = useState<{
    readonly clipId: string;
    readonly note: string;
    readonly isError?: boolean;
  } | null>(null);

  const selectedClipId = selectedClip?.id ?? "";
  const activeClipIdRef = useRef(selectedClipId);
  activeClipIdRef.current = selectedClipId;
  const mountedRef = useRef(true);
  const silenceBusyRef = useRef(false);
  const sceneBusyRef = useRef(false);
  const silenceRequestGenRef = useRef(0);
  const sceneRequestGenRef = useRef(0);
  const isBusy = analyzingSilence || applyingSilence || analyzingScene || applyingScene;

  // Reset in-flight generations when switching clips so stale async responses never leak into the new clip
  const prevClipIdRef = useRef(selectedClipId);
  useEffect(() => {
    if (prevClipIdRef.current === selectedClipId) return;
    prevClipIdRef.current = selectedClipId;
    silenceRequestGenRef.current += 1;
    sceneRequestGenRef.current += 1;
    silenceBusyRef.current = false;
    sceneBusyRef.current = false;
    setAnalyzingSilence(false);
    setApplyingSilence(false);
    setAnalyzingScene(false);
    setApplyingScene(false);
  }, [selectedClipId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      silenceRequestGenRef.current += 1;
      sceneRequestGenRef.current += 1;
      silenceBusyRef.current = false;
      sceneBusyRef.current = false;
    };
  }, []);
  const cutEnabledOverrides = useMemo(
    () => (cutOverridesState.clipId === selectedClipId ? cutOverridesState.map : {}),
    [cutOverridesState, selectedClipId],
  );
  const feedbackNote =
    feedbackState && feedbackState.clipId === selectedClipId ? feedbackState.note : null;
  const feedbackIsError =
    feedbackState && feedbackState.clipId === selectedClipId
      ? Boolean(feedbackState.isError)
      : false;

  const setFeedbackNote = (note: string | null, isError = false) => {
    setFeedbackState(note ? { clipId: selectedClipId, note, isError } : null);
  };

  const fps = studio.timeline?.fps ?? 30;

  const selectedTrackId = useMemo(() => {
    if (!selectedClip) return null;
    if (studio.selectedTrackId) {
      const match = studio.timeline?.tracks.find(
        (t) => t.id === studio.selectedTrackId && t.clips.some((c) => c.id === selectedClip.id),
      );
      if (match) return match.id;
    }
    const found = studio.timeline?.tracks.find((t) =>
      t.clips.some((c) => c.id === selectedClip.id),
    );
    return found?.id ?? null;
  }, [selectedClip, studio.selectedTrackId, studio.timeline]);

  const matchedAsset = useMemo(() => {
    if (!selectedClip) return null;
    return studio.mediaAssets.find((asset) => asset.path === selectedClip.sourcePath) ?? null;
  }, [selectedClip, studio.mediaAssets]);

  const silenceResult: SilenceDetectionResult | null = useMemo(() => {
    if (!selectedClip || !silenceCache) return null;
    if (
      silenceCache.clipId !== selectedClip.id ||
      silenceCache.durationMs !== selectedClip.durationMs
    ) {
      return null;
    }
    return detectSilenceAndSpeechSegments(
      {
        durationMs: selectedClip.durationMs,
        envelope: silenceCache.envelope,
        sourceMode: silenceCache.sourceMode,
      },
      {
        thresholdDb,
        minSilenceMs,
        paddingMs,
        minSpeechMs: DEFAULT_SILENCE_DETECTION_PARAMS.minSpeechMs,
      },
    );
  }, [minSilenceMs, paddingMs, selectedClip, silenceCache, thresholdDb]);

  const sceneResult: SceneCutDetectionResult | null = useMemo(() => {
    if (!selectedClip || !sceneCache) return null;
    if (
      sceneCache.clipId !== selectedClip.id ||
      sceneCache.durationMs !== selectedClip.durationMs
    ) {
      return null;
    }
    return detectSceneCutsFromFrames(
      sceneCache.frames,
      selectedClip.durationMs,
      {
        sensitivity: sensitivityPct / 100,
        minShotMs,
      },
      sceneCache.sourceMode,
    );
  }, [minShotMs, sceneCache, selectedClip, sensitivityPct]);

  const resolvedSceneCuts: readonly DetectedSceneCut[] = useMemo(() => {
    if (!sceneResult) return [];
    return sceneResult.cuts.map((cut) => ({
      ...cut,
      enabled: cutEnabledOverrides[cut.id] ?? cut.enabled,
    }));
  }, [cutEnabledOverrides, sceneResult]);

  const enabledSceneCuts = useMemo(
    () => resolvedSceneCuts.filter((cut) => cut.enabled),
    [resolvedSceneCuts],
  );

  const handleAnalyzeSilence = async () => {
    if (!selectedClip || silenceBusyRef.current || sceneBusyRef.current) return;
    const targetClip = selectedClip;
    const reqGen = silenceRequestGenRef.current + 1;
    silenceRequestGenRef.current = reqGen;
    silenceBusyRef.current = true;
    setAnalyzingSilence(true);
    setFeedbackNote(null);
    try {
      const mediaUrl =
        resolveBrowserMediaBlobUrl(targetClip.sourcePath) ??
        (matchedAsset ? studio.mediaThumbUrls.get(matchedAsset.id) : null) ??
        targetClip.sourcePath;
      const waveformPeaks =
        studio.clientMode === "tauri"
          ? matchedAsset?.waveformPeaks.filter(
              (v): v is number => typeof v === "number" && Number.isFinite(v),
            )
          : undefined;
      const extracted = await extractEnvelopeFromMediaUrl({
        mediaUrl,
        waveformPeaks,
        seedText: `${targetClip.id}:${targetClip.name}:${targetClip.sourcePath}`,
        durationMs: targetClip.durationMs,
        sourceInMs: targetClip.sourceInMs,
      });
      if (reqGen !== silenceRequestGenRef.current || activeClipIdRef.current !== targetClip.id) {
        return;
      }
      setSilenceCache({
        clipId: targetClip.id,
        durationMs: targetClip.durationMs,
        envelope: extracted.envelope,
        sourceMode: extracted.sourceMode,
      });
    } catch (err) {
      if (
        mountedRef.current &&
        reqGen === silenceRequestGenRef.current &&
        activeClipIdRef.current === targetClip.id
      ) {
        setFeedbackState({
          clipId: targetClip.id,
          note:
            err instanceof Error
              ? `無音解析に失敗しました: ${err.message}`
              : "無音解析に失敗しました。",
          isError: true,
        });
      }
    } finally {
      if (reqGen === silenceRequestGenRef.current) {
        silenceBusyRef.current = false;
        if (mountedRef.current) {
          setAnalyzingSilence(false);
        }
      }
    }
  };

  const handleApplySilenceCut = async () => {
    if (!selectedClip || !silenceResult) return;
    if (!selectedTrackId) {
      setFeedbackNote("対象トラックが見つかりませんでした。", true);
      return;
    }
    if (silenceBusyRef.current || sceneBusyRef.current) return;
    if (silenceResult.silenceSegments.length === 0 || silenceResult.speechSegments.length === 0) {
      setFeedbackNote("カット対象となる無音区間がありません。");
      return;
    }
    const targetClip = selectedClip;
    const reqGen = silenceRequestGenRef.current + 1;
    silenceRequestGenRef.current = reqGen;
    silenceBusyRef.current = true;
    setApplyingSilence(true);
    try {
      if (studio.applySilenceRippleCut) {
        const applied = await studio.applySilenceRippleCut(
          selectedTrackId,
          targetClip.id,
          silenceResult.speechSegments,
        );
        const stillMatchesClip =
          activeClipIdRef.current === targetClip.id ||
          Boolean(applied?.replacementClipIds.includes(activeClipIdRef.current));
        if (reqGen !== silenceRequestGenRef.current || !stillMatchesClip) {
          return;
        }
        if (applied) {
          setSilenceCache(null);
          setFeedbackState({
            clipId: applied.replacementClipIds[0] ?? targetClip.id,
            note: `無音を一括カットしました（-${(applied.totalSavedMs / 1000).toFixed(1)}秒・${applied.replacementClipIds.length}クリップ）`,
            isError: false,
          });
        }
      } else {
        // フォールバック経路（テスト用モック等）
        await studio.splitTimelineClip(
          selectedTrackId,
          targetClip.id,
          targetClip.startMs + silenceResult.speechSegments[0].endMs,
        );
        if (reqGen !== silenceRequestGenRef.current || activeClipIdRef.current !== targetClip.id) {
          return;
        }
        setFeedbackNote("無音カットを適用しました。", false);
      }
    } catch (err) {
      if (
        mountedRef.current &&
        reqGen === silenceRequestGenRef.current &&
        activeClipIdRef.current === targetClip.id
      ) {
        setFeedbackState({
          clipId: targetClip.id,
          note:
            err instanceof Error
              ? `無音カットの適用に失敗しました: ${err.message}`
              : "無音カットの適用に失敗しました。",
          isError: true,
        });
      }
    } finally {
      if (reqGen === silenceRequestGenRef.current) {
        silenceBusyRef.current = false;
        if (mountedRef.current) {
          setApplyingSilence(false);
        }
      }
    }
  };

  const handleAddSilenceMarkers = () => {
    if (isBusy || !selectedClip || !silenceResult || silenceResult.silenceSegments.length === 0) {
      return;
    }
    const totalDurationMs = studio.timeline?.totalDurationMs;
    for (let idx = 0; idx < silenceResult.silenceSegments.length; idx += 1) {
      const seg = silenceResult.silenceSegments[idx];
      const absMs = selectedClip.startMs + seg.startMs;
      const label = `無音 ${idx + 1}`;
      proEditsStoreActions.addManualMarker(absMs, label, "#f43f5e");
      timelineMarkersStoreActions.addMarker(
        {
          timeMs: absMs,
          durationMs: seg.durationMs,
          name: label,
          note: `短縮見込み ${(seg.durationMs / 1000).toFixed(2)}秒`,
          color: "red",
          isChapter: false,
        },
        totalDurationMs,
      );
    }
    setFeedbackNote(`無音マーカーを ${silenceResult.silenceSegments.length} 件追加しました。`);
  };

  const handleAnalyzeSceneCuts = async () => {
    if (!selectedClip || sceneBusyRef.current || silenceBusyRef.current) return;
    const targetClip = selectedClip;
    const reqGen = sceneRequestGenRef.current + 1;
    sceneRequestGenRef.current = reqGen;
    sceneBusyRef.current = true;
    setAnalyzingScene(true);
    setFeedbackNote(null);
    setCutOverridesState({ clipId: targetClip.id, map: {} });
    try {
      const videoUrl =
        resolveBrowserMediaBlobUrl(targetClip.sourcePath) ??
        (matchedAsset ? studio.mediaThumbUrls.get(matchedAsset.id) : null) ??
        targetClip.sourcePath;
      const sampled = await sampleVideoFrameHistograms({
        videoUrl,
        seedText: `${targetClip.id}:${targetClip.name}:${targetClip.sourcePath}`,
        durationMs: targetClip.durationMs,
        sourceInMs: targetClip.sourceInMs,
      });
      if (reqGen !== sceneRequestGenRef.current || activeClipIdRef.current !== targetClip.id) {
        return;
      }
      setSceneCache({
        clipId: targetClip.id,
        durationMs: targetClip.durationMs,
        frames: sampled.frames,
        sourceMode: sampled.sourceMode,
      });
    } catch (err) {
      if (
        mountedRef.current &&
        reqGen === sceneRequestGenRef.current &&
        activeClipIdRef.current === targetClip.id
      ) {
        setFeedbackState({
          clipId: targetClip.id,
          note:
            err instanceof Error
              ? `シーン切替解析に失敗しました: ${err.message}`
              : "シーン切替解析に失敗しました。",
          isError: true,
        });
      }
    } finally {
      if (reqGen === sceneRequestGenRef.current) {
        sceneBusyRef.current = false;
        if (mountedRef.current) {
          setAnalyzingScene(false);
        }
      }
    }
  };

  const handleApplyBatchSceneSplits = async () => {
    if (!selectedClip || enabledSceneCuts.length === 0) return;
    if (!selectedTrackId) {
      setFeedbackNote("対象トラックが見つかりませんでした。", true);
      return;
    }
    if (sceneBusyRef.current || silenceBusyRef.current) return;
    const targetClip = selectedClip;
    const reqGen = sceneRequestGenRef.current + 1;
    sceneRequestGenRef.current = reqGen;
    sceneBusyRef.current = true;
    setApplyingScene(true);
    try {
      if (studio.applyBatchSceneSplits) {
        const applied = await studio.applyBatchSceneSplits(
          selectedTrackId,
          targetClip.id,
          enabledSceneCuts,
        );
        if (reqGen !== sceneRequestGenRef.current || activeClipIdRef.current !== targetClip.id) {
          return;
        }
        if (applied) {
          setSceneCache(null);
          setFeedbackNote(
            `${applied.splitCount} か所で一括分割しました（全 ${applied.resultingClipCount} クリップ）`,
            false,
          );
        }
      } else {
        const plan = planBatchSceneSplits(targetClip, enabledSceneCuts);
        for (const splitAtMs of plan.splitTimestampsDescMs) {
          await studio.splitTimelineClip(selectedTrackId, targetClip.id, splitAtMs);
        }
        if (reqGen !== sceneRequestGenRef.current || activeClipIdRef.current !== targetClip.id) {
          return;
        }
        setSceneCache(null);
        setFeedbackNote(`${plan.splitTimestampsDescMs.length} か所で一括分割しました。`, false);
      }
    } catch (err) {
      if (
        mountedRef.current &&
        reqGen === sceneRequestGenRef.current &&
        activeClipIdRef.current === targetClip.id
      ) {
        setFeedbackState({
          clipId: targetClip.id,
          note:
            err instanceof Error
              ? `一括分割の適用に失敗しました: ${err.message}`
              : "一括分割の適用に失敗しました。",
          isError: true,
        });
      }
    } finally {
      if (reqGen === sceneRequestGenRef.current) {
        sceneBusyRef.current = false;
        if (mountedRef.current) {
          setApplyingScene(false);
        }
      }
    }
  };

  const handleAddSceneMarkers = () => {
    if (isBusy || !selectedClip || enabledSceneCuts.length === 0) return;
    const totalDurationMs = studio.timeline?.totalDurationMs;
    for (let idx = 0; idx < enabledSceneCuts.length; idx += 1) {
      const cut = enabledSceneCuts[idx];
      const absMs = selectedClip.startMs + cut.offsetMs;
      const label = `シーン ${idx + 1}`;
      proEditsStoreActions.addManualMarker(absMs, label, "#f59e0b");
      timelineMarkersStoreActions.addMarker(
        {
          timeMs: absMs,
          name: label,
          note: `信頼度 ${Math.round(cut.confidence * 100)}%`,
          color: "orange",
          isChapter: true,
        },
        totalDurationMs,
      );
    }
    setFeedbackNote(`タイムラインマーカーを ${enabledSceneCuts.length} 件追加しました。`);
  };

  const sharePreview = useMemo(() => {
    const silenceItems = silenceResult?.silenceSegments.map((seg) => ({
      startMs: seg.startMs,
      endMs: seg.endMs,
      durationMs: seg.durationMs,
      avgDb: seg.avgDb,
    }));
    const sceneItems = resolvedSceneCuts.map((cut) => ({
      offsetMs: cut.offsetMs,
      confidence: cut.confidence,
      enabled: cut.enabled,
    }));
    if (exportFormat === "markdown") {
      return {
        text: formatAutoCutMarkdown({
          params: currentParams,
          activeMode,
          clipName: selectedClip?.name,
          clipDurationMs: selectedClip?.durationMs,
          silenceSegments: silenceItems,
          sceneCuts: sceneItems,
          customRecipes,
        }),
        canExport: true,
        guardReason: null as string | null,
      };
    }
    if (exportFormat === "csv") {
      return {
        text: formatAutoCutCsv({
          params: currentParams,
          activeMode,
          clipName: selectedClip?.name,
          clipDurationMs: selectedClip?.durationMs,
          silenceSegments: silenceItems,
          sceneCuts: sceneItems,
          customRecipes,
        }),
        canExport: true,
        guardReason: null as string | null,
      };
    }
    const jsonRes = formatAutoCutJsonPack(customRecipes, favoriteIds);
    if (!jsonRes.ok) {
      return {
        text: "",
        canExport: false,
        guardReason: jsonRes.error,
      };
    }
    return {
      text: jsonRes.text,
      canExport: true,
      guardReason: null as string | null,
    };
  }, [
    activeMode,
    currentParams,
    customRecipes,
    exportFormat,
    favoriteIds,
    resolvedSceneCuts,
    selectedClip?.durationMs,
    selectedClip?.name,
    silenceResult,
  ]);

  const handleUndoParams = () => {
    if (!canUndoParams || isBusy) return;
    const nextHist = undoAutoCutHistory(historyState);
    setHistoryState(nextHist);
    applyParamsDirect(nextHist.present);
    setFeedbackNote(`検出条件を1段階戻しました（残り ${nextHist.past.length} 段）。`, false);
  };

  const handleRedoParams = () => {
    if (!canRedoParams || isBusy) return;
    const nextHist = redoAutoCutHistory(historyState);
    setHistoryState(nextHist);
    applyParamsDirect(nextHist.present);
    setFeedbackNote("検出条件をやり直しました。", false);
  };

  const handleRecordAbSlot = (slot: AutoCutAbSlot) => {
    if (isBusy) return;
    const next: AutoCutAbState =
      slot === "A"
        ? { ...abState, slotA: currentParams, activeSlot: "A" }
        : { ...abState, slotB: currentParams, activeSlot: "B" };
    setAbState(next);
    saveAutoCutAbSlots(next);
    setFeedbackNote(`${slot}案に現在の検出条件を記録しました。`, false);
  };

  const handleApplyAbSlot = (slot: AutoCutAbSlot) => {
    if (isBusy) return;
    const target = slot === "A" ? abState.slotA : abState.slotB;
    if (!target) return;
    commitParams(target);
    const next: AutoCutAbState = { ...abState, activeSlot: slot };
    setAbState(next);
    saveAutoCutAbSlots(next);
    setFeedbackNote(`${slot}案の検出条件を適用しました。`, false);
  };

  const handleSaveRecipe = () => {
    const res = createAutoCutRecipe(customRecipes, {
      name: recipeNameInput,
      memo: recipeMemoInput,
      params: currentParams,
    });
    if (!res.ok) {
      setFeedbackNote(res.error, true);
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomAutoCutRecipes(res.recipes);
    setRecipeNameInput("");
    setRecipeMemoInput("");
    setFeedbackNote(`独自レシピ「${res.recipe.name}」を保存しました。`, false);
  };

  const handleApplyRecipe = (recipe: AutoCutRecipe) => {
    if (isBusy) return;
    commitParams(recipe.params);
    setFeedbackNote(`レシピ「${recipe.name}」を適用しました。`, false);
  };

  const handleToggleFavorite = (recipeId: string) => {
    const next = toggleFavoriteAutoCutRecipe(favoriteIds, recipeId);
    setFavoriteIds(next);
    saveFavoriteAutoCutRecipeIds(next);
  };

  const handleDeleteRecipe = (recipe: AutoCutRecipe) => {
    const res = deleteAutoCutRecipe(customRecipes, recipe.id);
    if (!res.ok) {
      setFeedbackNote(res.error, true);
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomAutoCutRecipes(res.recipes);
    if (favoriteIds.includes(recipe.id)) {
      const nextFavs = favoriteIds.filter((id) => id !== recipe.id);
      setFavoriteIds(nextFavs);
      saveFavoriteAutoCutRecipeIds(nextFavs);
    }
    setFeedbackNote(`独自レシピ「${recipe.name}」を削除しました。`, false);
  };

  const handleCopyShareText = async () => {
    if (!sharePreview.canExport || !sharePreview.text) {
      setFeedbackNote(sharePreview.guardReason ?? "書き出す内容がありません。", true);
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreview.text);
      }
      setFeedbackNote(
        `${exportFormat === "markdown" ? "Markdown" : exportFormat.toUpperCase()} をコピーしました。`,
        false,
      );
    } catch {
      setFeedbackNote("クリップボードへのコピーに失敗しました。", true);
    }
  };

  const handleDownloadShareText = () => {
    if (!sharePreview.canExport || !sharePreview.text) {
      setFeedbackNote(sharePreview.guardReason ?? "書き出す内容がありません。", true);
      return;
    }
    if (typeof document === "undefined" || typeof URL === "undefined") return;
    const ext = exportFormat === "markdown" ? "md" : exportFormat;
    const mime =
      exportFormat === "csv"
        ? "text/csv;charset=utf-8"
        : exportFormat === "json"
          ? "application/json;charset=utf-8"
          : "text/markdown;charset=utf-8";
    const blob = new Blob([sharePreview.text], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `auto-cut-scene-sheet.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setFeedbackNote(`カット点指示表（${ext.toUpperCase()}）を書き出しました。`, false);
  };

  const handleImportJson = () => {
    const res = importAutoCutJsonPack(importJsonText, customRecipes, favoriteIds, importPolicy);
    if (!res.ok) {
      setFeedbackNote(res.error ?? "JSON の取り込みに失敗しました。", true);
      return;
    }
    setCustomRecipes(res.recipes);
    saveCustomAutoCutRecipes(res.recipes);
    setFavoriteIds(res.importedFavorites);
    saveFavoriteAutoCutRecipeIds(res.importedFavorites);
    setImportJsonText("");
    const parts = [
      `追加 ${res.addedCount}`,
      res.overwrittenCount > 0 ? `上書き ${res.overwrittenCount}` : null,
      res.renamedCount > 0 ? `別名 ${res.renamedCount}` : null,
      res.skippedCount > 0 ? `スキップ ${res.skippedCount}` : null,
      res.builtinProtectedCount > 0 ? `既定保護 ${res.builtinProtectedCount}` : null,
      res.sanitizedCount > 0 ? `補正 ${res.sanitizedCount}` : null,
    ].filter(Boolean);
    setFeedbackNote(`JSON を取り込みました（${parts.join("・")}）。`, false);
  };

  const handleImportFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportJsonText(reader.result);
        setFeedbackNote("JSON ファイルを読み込みました。「取込実行」を押してください。", false);
      }
    };
    reader.onerror = () => {
      setFeedbackNote("JSON ファイルの読み込みに失敗しました。", true);
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  };

  const summaryBadge =
    activeMode === "silence"
      ? silenceResult
        ? `無音 ${silenceResult.silenceSegments.length}区間`
        : "解析待ち"
      : sceneResult
        ? `切替 ${enabledSceneCuts.length}点`
        : "解析待ち";

  return (
    <details
      data-testid="auto-cut-scene-details"
      open={panelOpen}
      onToggle={(event) => setPanelOpen(event.currentTarget.open)}
      className="border-b border-[var(--border-subtle)]"
    >
      <summary
        data-testid="auto-cut-scene-summary"
        className="flex h-[26px] w-full cursor-pointer list-none items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden"
      >
        <span className="flex min-w-0 items-center gap-1">
          {panelOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <Scissors className="h-3 w-3 shrink-0 text-[#10b981]" />
          <span className="truncate">無音カット・シーン自動分割</span>
        </span>
        <span className="shrink-0 whitespace-nowrap text-[10px] font-normal text-[var(--text-secondary)] tabular-nums">
          {summaryBadge}
        </span>
      </summary>

      <section
        data-testid="auto-cut-scene-body"
        aria-label="無音カット・シーン自動分割の設定"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || isImeComposingStudioKey(event) || event.defaultPrevented) {
            return;
          }
          if (isTextEntryFocusTarget(event.target)) return;
          if (feedbackNote) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) setFeedbackNote(null);
          }
        }}
        className="space-y-2 px-2.5 py-2"
      >
        {/* モード切替タブ */}
        <div
          role="tablist"
          aria-label="自動カット機能の切替"
          className="grid grid-cols-2 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === "silence"}
            data-testid="auto-cut-tab-silence"
            disabled={isBusy}
            onClick={() => {
              if (!isBusy && activeMode !== "silence") setActiveMode("silence");
            }}
            className={`flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              activeMode === "silence"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <VolumeX className="h-3 w-3 shrink-0 text-[#10b981]" />
            <span>無音自動カット</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === "scene"}
            data-testid="auto-cut-tab-scene"
            disabled={isBusy}
            onClick={() => {
              if (!isBusy && activeMode !== "scene") setActiveMode("scene");
            }}
            className={`flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              activeMode === "scene"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Film className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
            <span>シーン自動分割</span>
          </button>
        </div>

        {/* 専用履歴・レシピ・共有・2案比較コンパクト操作バー */}
        <div className="min-w-0 max-w-full space-y-1">
          <div className="grid grid-cols-4 gap-1">
            <button
              type="button"
              data-testid="auto-cut-undo-btn"
              aria-label="検出条件を1段階戻す"
              disabled={isBusy || !canUndoParams}
              onClick={handleUndoParams}
              className="flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-2.5 w-2.5 shrink-0" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="auto-cut-redo-btn"
              aria-label="検出条件をやり直す"
              disabled={isBusy || !canRedoParams}
              onClick={handleRedoParams}
              className="flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-2.5 w-2.5 shrink-0" />
              <span>やり直し</span>
            </button>
            <button
              type="button"
              data-testid="auto-cut-recipes-toggle-btn"
              aria-expanded={recipesOpen}
              onClick={() => setRecipesOpen((prev) => !prev)}
              className={`flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-0.5 text-[10px] transition-colors ${
                recipesOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Bookmark className="h-2.5 w-2.5 shrink-0" />
              <span>レシピ</span>
            </button>
            <button
              type="button"
              data-testid="auto-cut-share-toggle-btn"
              aria-expanded={shareOpen}
              onClick={() => setShareOpen((prev) => !prev)}
              className={`flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-0.5 text-[10px] transition-colors ${
                shareOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Share2 className="h-2.5 w-2.5 shrink-0" />
              <span>共有</span>
            </button>
          </div>

          <div
            data-testid="auto-cut-ab-bar"
            className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_auto] items-center gap-1"
          >
            <button
              type="button"
              data-testid="auto-cut-ab-apply-a"
              aria-label="A案の検出条件へ切替"
              disabled={isBusy || !abState.slotA}
              onClick={() => handleApplyAbSlot("A")}
              className={`flex h-[22px] min-w-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                abState.activeSlot === "A" && abState.slotA
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              A案
            </button>
            <button
              type="button"
              data-testid="auto-cut-ab-record-a"
              aria-label="現在の条件をA案へ記録"
              disabled={isBusy}
              onClick={() => handleRecordAbSlot("A")}
              className="flex h-[22px] shrink-0 items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              記録
            </button>
            <button
              type="button"
              data-testid="auto-cut-ab-apply-b"
              aria-label="B案の検出条件へ切替"
              disabled={isBusy || !abState.slotB}
              onClick={() => handleApplyAbSlot("B")}
              className={`flex h-[22px] min-w-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                abState.activeSlot === "B" && abState.slotB
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              B案
            </button>
            <button
              type="button"
              data-testid="auto-cut-ab-record-b"
              aria-label="現在の条件をB案へ記録"
              disabled={isBusy}
              onClick={() => handleRecordAbSlot("B")}
              className="flex h-[22px] shrink-0 items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              記録
            </button>
            <span
              data-testid="auto-cut-ab-diff-badge"
              title={
                abDiffLabels.length > 0 ? `差分項目: ${abDiffLabels.join(" / ")}` : "A/B 差分なし"
              }
              className={`flex h-[22px] shrink-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium tabular-nums ${
                abDiffCount > 0
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              差分 {abDiffCount}
            </span>
          </div>
        </div>

        {/* 独自検出レシピ引き出し */}
        {recipesOpen && (
          <div
            data-testid="auto-cut-recipe-drawer"
            className="min-w-0 max-w-full space-y-1.5 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
          >
            <div className="space-y-1">
              <input
                type="text"
                data-testid="auto-cut-recipe-name-input"
                value={recipeNameInput}
                onChange={(event) => setRecipeNameInput(event.target.value)}
                placeholder="レシピ名（例: 朝活トーク）"
                aria-label="保存するレシピ名"
                className="h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <div className="flex min-w-0 gap-1">
                <input
                  type="text"
                  data-testid="auto-cut-recipe-memo-input"
                  value={recipeMemoInput}
                  onChange={(event) => setRecipeMemoInput(event.target.value)}
                  placeholder="メモ（任意）"
                  aria-label="レシピのメモ"
                  className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="auto-cut-recipe-save-btn"
                  onClick={handleSaveRecipe}
                  className="h-[24px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  保存
                </button>
              </div>
            </div>

            <div className="flex min-w-0 items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="text"
                  data-testid="auto-cut-recipe-search-input"
                  value={recipeSearchQuery}
                  onChange={(event) => setRecipeSearchQuery(event.target.value)}
                  placeholder="レシピを検索"
                  aria-label="レシピを検索"
                  className="h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-5 pl-5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                {recipeSearchQuery && (
                  <button
                    type="button"
                    data-testid="auto-cut-recipe-search-clear"
                    aria-label="検索をクリア"
                    onClick={() => setRecipeSearchQuery("")}
                    className="absolute top-1/2 right-1 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              <span
                data-testid="auto-cut-recipe-count"
                className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)] tabular-nums"
              >
                表示 {recipeListView.items.length} / {recipeListView.totalCount} 件
              </span>
            </div>

            <div
              data-testid="auto-cut-recipe-list"
              className="max-h-[164px] space-y-1 overflow-y-auto pr-0.5"
            >
              {recipeListView.items.length === 0 ? (
                <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]">
                  一致するレシピが見つかりませんでした。
                </p>
              ) : (
                recipeListView.items.map((recipe) => {
                  const isFav = favoriteIds.includes(recipe.id);
                  return (
                    <div
                      key={recipe.id}
                      data-testid={`auto-cut-recipe-item-${recipe.id}`}
                      className="min-w-0 space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
                    >
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          type="button"
                          data-testid={`auto-cut-recipe-fav-${recipe.id}`}
                          aria-label={`${recipe.name}をお気に入り${isFav ? "解除" : "登録"}`}
                          aria-pressed={isFav}
                          onClick={() => handleToggleFavorite(recipe.id)}
                          className={`shrink-0 rounded-[2px] p-0.5 ${
                            isFav
                              ? "text-[var(--tone-amber-fg)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <Star className="h-3 w-3" fill={isFav ? "currentColor" : "none"} />
                        </button>
                        <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                          {recipe.name}
                        </span>
                        {recipe.builtin && (
                          <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                            既定
                          </span>
                        )}
                        <button
                          type="button"
                          data-testid={`auto-cut-recipe-delete-${recipe.id}`}
                          aria-label={
                            recipe.builtin ? `${recipe.name}は削除保護中` : `${recipe.name}を削除`
                          }
                          disabled={recipe.builtin}
                          onClick={() => handleDeleteRecipe(recipe)}
                          className="shrink-0 rounded-[2px] border border-transparent p-0.5 text-[var(--btn-danger-fg)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                      <p className="truncate text-[10px] text-[var(--text-secondary)] tabular-nums">
                        {formatAutoCutParamSummary(recipe.params)}
                      </p>
                      {recipe.memo && (
                        <p className="truncate text-[10px] text-[var(--text-secondary)]">
                          {recipe.memo}
                        </p>
                      )}
                      <button
                        type="button"
                        data-testid={`auto-cut-recipe-apply-${recipe.id}`}
                        disabled={isBusy}
                        onClick={() => handleApplyRecipe(recipe)}
                        className="flex h-[20px] w-full items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        適用
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* 3形式カット点指示表・レシピパック共有引き出し */}
        {shareOpen && (
          <div
            data-testid="auto-cut-share-drawer"
            className="min-w-0 max-w-full space-y-1.5 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
          >
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  ["markdown", "Markdown"],
                  ["csv", "CSV"],
                  ["json", "JSON"],
                ] as const
              ).map(([fmt, label]) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`auto-cut-share-fmt-${fmt}`}
                  aria-pressed={exportFormat === fmt}
                  onClick={() => setExportFormat(fmt)}
                  className={`h-[22px] whitespace-nowrap rounded-[2px] border text-[10px] font-medium ${
                    exportFormat === fmt
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {sharePreview.guardReason ? (
              <p
                role="alert"
                data-testid="auto-cut-share-guard"
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {sharePreview.guardReason}
              </p>
            ) : (
              <textarea
                readOnly
                rows={4}
                data-testid="auto-cut-share-preview"
                aria-label="書き出しプレビュー"
                value={sharePreview.text}
                className="w-full min-w-0 resize-none rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            )}

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-testid="auto-cut-share-copy-btn"
                disabled={!sharePreview.canExport}
                onClick={() => void handleCopyShareText()}
                className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Copy className="h-3 w-3 shrink-0" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="auto-cut-share-download-btn"
                disabled={!sharePreview.canExport}
                onClick={handleDownloadShareText}
                className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>書出</span>
              </button>
            </div>

            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div
                data-testid="auto-cut-import-policy-row"
                className="flex min-w-0 items-center justify-between gap-1.5"
              >
                <label
                  htmlFor="auto-cut-import-policy"
                  className="shrink-0 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]"
                >
                  重複時
                </label>
                <select
                  id="auto-cut-import-policy"
                  data-testid="auto-cut-import-policy-select"
                  value={importPolicy}
                  onChange={(event) =>
                    setImportPolicy(event.target.value as AutoCutDuplicatePolicy)
                  }
                  className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名保存</option>
                </select>
              </div>

              <textarea
                rows={3}
                data-testid="auto-cut-import-textarea"
                value={importJsonText}
                onChange={(event) => setImportJsonText(event.target.value)}
                placeholder="取り込む JSON パックを貼り付け"
                aria-label="取り込む JSON データ"
                className="w-full min-w-0 resize-none rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />

              <input
                ref={importFileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportFileSelect}
                className="hidden"
              />

              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="auto-cut-import-file-btn"
                  onClick={() => importFileInputRef.current?.click()}
                  className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                >
                  <Upload className="h-3 w-3 shrink-0" />
                  <span>ファイル</span>
                </button>
                <button
                  type="button"
                  data-testid="auto-cut-import-apply-btn"
                  onClick={handleImportJson}
                  className="flex h-[22px] items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  取込実行
                </button>
              </div>
            </div>
          </div>
        )}

        {!selectedClip ? (
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2.5 text-center text-[10px] text-[var(--text-secondary)]">
            対象となるクリップをタイムライン上で選択してください。
          </p>
        ) : activeMode === "silence" ? (
          <div data-testid="silence-cut-panel" className="space-y-2">
            <div className="space-y-1">
              <PrecisionSlider
                label="無音しきい値"
                value={thresholdDb}
                min={-50}
                max={-10}
                step={1}
                defaultValue={DEFAULT_SILENCE_DETECTION_PARAMS.thresholdDb}
                precision={0}
                unit=" dB"
                disabled={isBusy}
                onChange={(val) => commitParams({ thresholdDb: val })}
              />
              <PrecisionSlider
                label="最短無音時間"
                value={minSilenceMs}
                min={150}
                max={2000}
                step={50}
                defaultValue={DEFAULT_SILENCE_DETECTION_PARAMS.minSilenceMs}
                precision={0}
                unit=" ms"
                disabled={isBusy}
                onChange={(val) => commitParams({ minSilenceMs: val })}
              />
              <PrecisionSlider
                label="発話の前後余白"
                value={paddingMs}
                min={0}
                max={300}
                step={10}
                defaultValue={DEFAULT_SILENCE_DETECTION_PARAMS.paddingMs}
                precision={0}
                unit=" ms"
                disabled={isBusy}
                onChange={(val) => commitParams({ paddingMs: val })}
              />
            </div>

            <SilenceEnvelopeChart result={silenceResult} thresholdDb={thresholdDb} />

            <div
              data-testid="silence-summary-bar"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              {silenceResult ? (
                <span>
                  検出無音: {silenceResult.silenceSegments.length}区間 · 短縮見込み -
                  {(silenceResult.totalSavedMs / 1000).toFixed(1)}秒 (
                  {Math.round(silenceResult.savedPercent)}%)
                </span>
              ) : (
                <span>
                  対象: {selectedClip.name}（{(selectedClip.durationMs / 1000).toFixed(1)}秒）
                </span>
              )}
            </div>

            {silenceResult && silenceResult.silenceSegments.length > 0 && (
              <div
                data-testid="silence-segment-list"
                className="max-h-[96px] space-y-1 overflow-y-auto pr-0.5"
              >
                {silenceResult.silenceSegments.map((seg, idx) => (
                  <button
                    key={seg.id}
                    type="button"
                    data-testid={`silence-segment-item-${idx}`}
                    disabled={isBusy}
                    onClick={() => studio.setPlayheadMs(selectedClip.startMs + seg.startMs)}
                    className="flex w-full flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:border-[#f43f5e]/60 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <span className="flex items-center gap-1.5 whitespace-nowrap">
                      <span className="h-2 w-2 shrink-0 rounded-[1px] bg-[#f43f5e]" />
                      <span className="font-medium text-[var(--text-primary)]">無音 {idx + 1}</span>
                    </span>
                    <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)] tabular-nums">
                      {formatRulerLabel(selectedClip.startMs + seg.startMs)} –{" "}
                      {formatRulerLabel(selectedClip.startMs + seg.endMs)} (
                      {(seg.durationMs / 1000).toFixed(2)}秒)
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="space-y-1">
              <div className="flex gap-1">
                <button
                  type="button"
                  data-testid="silence-analyze-btn"
                  disabled={isBusy}
                  onClick={() => void handleAnalyzeSilence()}
                  className="flex h-[24px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[#10b981]/60 bg-[#10b981]/15 px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[#10b981]/25 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Sparkles className="h-3 w-3 shrink-0 text-[#10b981]" />
                  <span>{analyzingSilence ? "解析中..." : "無音を解析"}</span>
                </button>
                <button
                  type="button"
                  data-testid="silence-add-markers-btn"
                  disabled={isBusy || !silenceResult || silenceResult.silenceSegments.length === 0}
                  onClick={handleAddSilenceMarkers}
                  className="flex h-[24px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <BookmarkPlus className="h-3 w-3 shrink-0 text-[#f43f5e]" />
                  <span>マーカー追加</span>
                </button>
              </div>
              <button
                type="button"
                data-testid="silence-apply-cut-btn"
                disabled={
                  isBusy ||
                  !silenceResult ||
                  silenceResult.silenceSegments.length === 0 ||
                  silenceResult.speechSegments.length === 0
                }
                onClick={() => void handleApplySilenceCut()}
                className="flex h-[26px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-transparent bg-[#10b981] px-2 text-[10px] font-semibold text-[#0b1310] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Scissors className="h-3 w-3 shrink-0" />
                <span>{applyingSilence ? "カット適用中..." : "無音区間を一括カット"}</span>
              </button>
            </div>
          </div>
        ) : (
          <div data-testid="scene-cut-panel" className="space-y-2">
            <div className="space-y-1">
              <PrecisionSlider
                label="検出感度"
                value={sensitivityPct}
                min={10}
                max={95}
                step={5}
                defaultValue={Math.round(DEFAULT_SCENE_CUT_PARAMS.sensitivity * 100)}
                precision={0}
                unit="%"
                disabled={isBusy}
                onChange={(val) => commitParams({ sensitivityPct: val })}
              />
              <PrecisionSlider
                label="最短カット長"
                value={minShotMs}
                min={250}
                max={3000}
                step={50}
                defaultValue={DEFAULT_SCENE_CUT_PARAMS.minShotMs}
                precision={0}
                unit=" ms"
                disabled={isBusy}
                onChange={(val) => commitParams({ minShotMs: val })}
              />
            </div>

            <SceneCutSparkline result={sceneResult} enabledMap={cutEnabledOverrides} />

            <div
              data-testid="scene-cut-summary-bar"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              {sceneResult ? (
                <span>
                  検出切替: {sceneResult.cuts.length}か所（選択 {enabledSceneCuts.length}か所）·
                  分割後 {enabledSceneCuts.length + 1}クリップ
                </span>
              ) : (
                <span>
                  対象: {selectedClip.name}（{(selectedClip.durationMs / 1000).toFixed(1)}秒）
                </span>
              )}
            </div>

            {resolvedSceneCuts.length > 0 && (
              <div
                data-testid="scene-cut-list"
                className="max-h-[112px] space-y-1 overflow-y-auto pr-0.5"
              >
                {resolvedSceneCuts.map((cut, idx) => (
                  <div
                    key={cut.id}
                    className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
                  >
                    <label className="flex shrink-0 cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        data-testid={`scene-cut-toggle-${idx}`}
                        aria-label={`シーン切替 ${idx + 1} を分割対象に含める`}
                        checked={cut.enabled}
                        disabled={isBusy}
                        onChange={(event) =>
                          setCutOverridesState((prev) => ({
                            clipId: selectedClipId,
                            map: {
                              ...(prev.clipId === selectedClipId ? prev.map : {}),
                              [cut.id]: event.target.checked,
                            },
                          }))
                        }
                        className="h-3 w-3 accent-[#f59e0b] disabled:cursor-not-allowed"
                      />
                      <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">
                        切替 {idx + 1}
                      </span>
                    </label>
                    <button
                      type="button"
                      data-testid={`scene-cut-jump-${idx}`}
                      disabled={isBusy}
                      onClick={() => studio.setPlayheadMs(selectedClip.startMs + cut.offsetMs)}
                      className="min-w-0 truncate text-[10px] text-[var(--tone-blue-fg)] hover:underline disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] tabular-nums"
                    >
                      {formatTimecode(selectedClip.startMs + cut.offsetMs, fps)}
                    </button>
                    <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)] tabular-nums">
                      信頼度 {Math.round(cut.confidence * 100)}%
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1">
              <button
                type="button"
                data-testid="scene-analyze-btn"
                disabled={isBusy}
                onClick={() => void handleAnalyzeSceneCuts()}
                className="flex h-[24px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[#f59e0b]/60 bg-[#f59e0b]/15 px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[#f59e0b]/25 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Sparkles className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
                <span>{analyzingScene ? "解析中..." : "シーン切替を解析"}</span>
              </button>
              <button
                type="button"
                data-testid="scene-apply-split-btn"
                disabled={isBusy || enabledSceneCuts.length === 0}
                onClick={() => void handleApplyBatchSceneSplits()}
                className="flex h-[26px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border border-transparent bg-[#f59e0b] px-2 text-[10px] font-semibold text-[#171104] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Scissors className="h-3 w-3 shrink-0" />
                <span>{applyingScene ? "一括分割中..." : "選択箇所で一括分割"}</span>
              </button>
              <button
                type="button"
                data-testid="scene-add-markers-btn"
                disabled={isBusy || enabledSceneCuts.length === 0}
                onClick={handleAddSceneMarkers}
                className="flex h-[24px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <BookmarkPlus className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
                <span>タイムラインマーカー追加</span>
              </button>
            </div>
          </div>
        )}

        {feedbackNote && (
          <p
            role={feedbackIsError ? "alert" : "status"}
            data-testid="auto-cut-scene-feedback"
            className={`rounded-[2px] border px-2 py-1 text-[10px] ${
              feedbackIsError
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--tone-cyan-fg)]"
            }`}
          >
            {feedbackNote}
          </p>
        )}
      </section>
    </details>
  );
}
