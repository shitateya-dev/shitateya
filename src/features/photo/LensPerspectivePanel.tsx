import {
  Aperture,
  BookmarkPlus,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  Maximize2,
  Redo2,
  RotateCcw,
  Scan,
  Search,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  createStudioDragSessionController,
  type StudioDragSessionController,
  type StudioRangeSliderBinding,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import { isImeComposingKeyEvent } from "../../app/useStudioShortcuts";
import { LensOpticalCalibStudioPanel } from "./LensOpticalCalibStudioPanel";
import {
  applyLensPerspectivePreset,
  BARREL_DISTORTION_MAX,
  BARREL_DISTORTION_MIN,
  buildKeystoneNormalizedQuad,
  CHROMATIC_ABERRATION_MAX,
  CHROMATIC_ABERRATION_MIN,
  type CornerPinKey,
  clampBarrelDistortion,
  clampChromaticAberration,
  clampKeystone,
  clampNormalizedCoord,
  computeAutoScaleToFillFactor,
  detectActiveLensPerspectivePreset,
  hasActiveLensPerspective,
  isIdentityLensPerspectiveConfig,
  KEYSTONE_MAX,
  KEYSTONE_MIN,
  LENS_PERSPECTIVE_PRESETS,
  type LensPerspectiveConfig,
  type LensPerspectivePresetId,
  type PerspectiveCornerQuad,
  resetLensPerspectiveConfig,
  toggleLensPerspectiveEnabled,
  updateLensPerspectiveCorner,
} from "./lensPerspectiveEngine";
import {
  addLensProfile,
  applyLensCoreParams,
  cloneLensCoreParams,
  copyLensCoreParamsToClipboard,
  countLensPerspectiveDiffItems,
  exportLensProfilePack,
  extractLensCoreParams,
  filterAndSortLensProfiles,
  formatLensImportSummary,
  importLensProfilePack,
  type LensImportConflictPolicy,
  type LensPerspectiveCoreParams,
  type LensPerspectiveProfile,
  lensCoreParamsSignature,
  loadLensFavoriteIds,
  loadLensProfiles,
  MAX_LENS_HISTORY,
  readLensCoreParamsFromClipboard,
  saveLensFavoriteIds,
  saveLensProfiles,
} from "./lensPerspectivePresetStore";

export interface LensPerspectivePanelProps {
  canvasWidth: number;
  canvasHeight: number;
  config: LensPerspectiveConfig;
  disabled?: boolean;
  scopeKey?: string;
  profileStorage?: Storage | null;
  defaultProfilesOpen?: boolean;
  defaultShareOpen?: boolean;
  onChange: (next: LensPerspectiveConfig) => void;
  onReset?: () => void;
}

const CORNER_META: ReadonlyArray<{
  readonly key: CornerPinKey;
  readonly label: string;
  readonly title: string;
}> = [
  { key: "tl", label: "左上", title: "左上の位置" },
  { key: "tr", label: "右上", title: "右上の位置" },
  { key: "bl", label: "左下", title: "左下の位置" },
  { key: "br", label: "右下", title: "右下の位置" },
];

function formatSignedValue(value: number, suffix = ""): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
  if (rounded > 0.04) return `+${text}${suffix}`;
  if (Math.abs(rounded) < 0.05) return `0${suffix}`;
  return `${text}${suffix}`;
}

interface StudioBipolarSliderProps {
  testId: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  disabled: boolean;
  trackAccentClass?: string;
  rangeBinding: StudioRangeSliderBinding;
  onResetZero: () => void;
}

function StudioBipolarSlider({
  testId,
  label,
  value,
  min,
  max,
  step = 1,
  suffix = "",
  disabled,
  trackAccentClass = "bg-[var(--accent-focus)]",
  rangeBinding,
  onResetZero,
}: StudioBipolarSliderProps) {
  const ratio = (value - min) / Math.max(1e-6, max - min);
  const fillLeftPct = Math.min(50, ratio * 100);
  const fillWidthPct = Math.abs(ratio * 100 - 50);

  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="truncate text-[var(--text-secondary)]">{label}</span>
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testId}-value`}
          onDoubleClick={onResetZero}
          title="ダブルクリックで 0 に戻す"
          className="min-w-[44px] cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {formatSignedValue(value, suffix)}
        </button>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          <span className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] bg-[var(--text-muted)]" />
          <span
            className={`absolute top-0 h-[2px] ${
              disabled ? "bg-[var(--select-fg-disabled)]" : trackAccentClass
            }`}
            style={{ left: `${fillLeftPct}%`, width: `${fillWidthPct}%` }}
          />
        </div>
        <input
          type="range"
          data-testid={testId}
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          {...rangeBinding}
          onDoubleClick={onResetZero}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

const SVG_WIDTH = 236;
const SVG_HEIGHT = 120;
const SVG_PAD_X = 34;
const SVG_PAD_Y = 18;
const SVG_INNER_W = SVG_WIDTH - SVG_PAD_X * 2;
const SVG_INNER_H = SVG_HEIGHT - SVG_PAD_Y * 2;

function cornersDiffer(a: PerspectiveCornerQuad, b: PerspectiveCornerQuad): boolean {
  for (const item of CORNER_META) {
    const k = item.key;
    if (Math.abs(a[k].x - b[k].x) > 1e-6 || Math.abs(a[k].y - b[k].y) > 1e-6) {
      return true;
    }
  }
  return false;
}

/**
 * Classic Photoshop / Lightroom Lens Distortion, Chromatic Aberration,
 * Vertical/Horizontal Keystone & 4-Corner Perspective Pin Dark Studio Panel.
 */
export function LensPerspectivePanel({
  canvasWidth,
  canvasHeight,
  config,
  disabled = false,
  scopeKey,
  profileStorage,
  defaultProfilesOpen = false,
  defaultShareOpen = false,
  onChange,
  onReset,
}: LensPerspectivePanelProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingCornerKeyRef = useRef<CornerPinKey | null>(null);
  const [draftCorners, setDraftCorners] = useState<PerspectiveCornerQuad | null>(null);
  const [cornerInputDrafts, setCornerInputDrafts] = useState<Record<string, string>>({});
  const skipCornerBlurRef = useRef<Record<string, boolean>>({});
  const sliderDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: cancelSliderDrag } = sliderDrafts;

  // Custom profiles, clipboard, A/B snapshot, dedicated Undo/Redo & JSON share state
  const [profiles, setProfiles] = useState<LensPerspectiveProfile[]>(() =>
    loadLensProfiles(profileStorage),
  );
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => {
    const initial = loadLensProfiles(profileStorage);
    return loadLensFavoriteIds(new Set(initial.map((p) => p.id)), profileStorage);
  });
  const [profileName, setProfileName] = useState("");
  const [profileMemo, setProfileMemo] = useState("");
  const [profileSearch, setProfileSearch] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [profilesOpen, setProfilesOpen] = useState(defaultProfilesOpen);
  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [importPolicy, setImportPolicy] = useState<LensImportConflictPolicy>("skip");
  const [jsonText, setJsonText] = useState("");
  const [feedback, setFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const [hasClipboard, setHasClipboard] = useState(
    () => readLensCoreParamsFromClipboard() !== null,
  );
  const [snapshotA, setSnapshotA] = useState<LensPerspectiveCoreParams | null>(null);
  const [showingSlot, setShowingSlot] = useState<"A" | "B">("B");
  const [slotBCache, setSlotBCache] = useState<LensPerspectiveCoreParams | null>(null);
  const [historyPast, setHistoryPast] = useState<LensPerspectiveCoreParams[]>([]);
  const [historyFuture, setHistoryFuture] = useState<LensPerspectiveCoreParams[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const coreParams = useMemo(() => extractLensCoreParams(config), [config]);
  const coreSig = useMemo(() => lensCoreParamsSignature(coreParams), [coreParams]);
  const lastEmittedSigRef = useRef<string | null>(null);
  const prevScopeKeyRef = useRef<string | undefined>(scopeKey);
  const prevCoreSigRef = useRef<string>(coreSig);

  // Isolate dedicated history and A/B snapshots on external layer/scope switches
  useEffect(() => {
    const scopeChanged = scopeKey !== prevScopeKeyRef.current;
    const isEcho = lastEmittedSigRef.current !== null && lastEmittedSigRef.current === coreSig;
    if (isEcho) {
      lastEmittedSigRef.current = null;
    }
    const externalValueChanged = !isEcho && prevCoreSigRef.current !== coreSig;
    if (scopeChanged || externalValueChanged) {
      setHistoryPast([]);
      setHistoryFuture([]);
      setSnapshotA(null);
      setSlotBCache(null);
      setShowingSlot("B");
    }
    prevScopeKeyRef.current = scopeKey;
    prevCoreSigRef.current = coreSig;
  }, [coreSig, scopeKey]);

  const emitCoreChange = (nextCore: LensPerspectiveCoreParams, recordHistory = true) => {
    const currentCore = extractLensCoreParams(latestConfigRef.current);
    const currentSig = lensCoreParamsSignature(currentCore);
    const nextSig = lensCoreParamsSignature(nextCore);
    if (currentSig === nextSig) return;
    if (recordHistory) {
      setHistoryPast((prev) =>
        [...prev, cloneLensCoreParams(currentCore)].slice(-MAX_LENS_HISTORY),
      );
      setHistoryFuture([]);
    }
    lastEmittedSigRef.current = nextSig;
    onChangeRef.current(applyLensCoreParams(latestConfigRef.current, nextCore));
  };

  const favoriteIdSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const visibleProfiles = useMemo(() => {
    const sorted = filterAndSortLensProfiles(profiles, favoriteIdSet, profileSearch);
    return favoritesOnly ? sorted.filter((p) => favoriteIdSet.has(p.id)) : sorted;
  }, [favoriteIdSet, favoritesOnly, profileSearch, profiles]);

  const activeDiffCount = useMemo(() => {
    if (!snapshotA) return 0;
    return countLensPerspectiveDiffItems(snapshotA, coreParams);
  }, [coreParams, snapshotA]);

  const isActive = hasActiveLensPerspective(config);
  const isIdentity = isIdentityLensPerspectiveConfig(config);
  const activePresetId = detectActiveLensPerspectivePreset(config);
  const controlsDisabled = disabled || !config.enabled;

  const latestConfigRef = useRef(config);
  latestConfigRef.current = config;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const controlsDisabledRef = useRef(controlsDisabled);
  controlsDisabledRef.current = controlsDisabled;
  const cornerPinEnabledRef = useRef(config.cornerPinEnabled);
  cornerPinEnabledRef.current = config.cornerPinEnabled;

  const displayBarrel = sliderDrafts.getValue("lens.barrelDistortion", config.barrelDistortion);
  const displayVerticalKeystone = sliderDrafts.getValue(
    "lens.verticalKeystone",
    config.verticalKeystone,
  );
  const displayHorizontalKeystone = sliderDrafts.getValue(
    "lens.horizontalKeystone",
    config.horizontalKeystone,
  );
  const displayCaRedCyan = sliderDrafts.getValue("lens.caRedCyan", config.chromaticRedCyan);
  const displayCaBlueYellow = sliderDrafts.getValue(
    "lens.caBlueYellow",
    config.chromaticBlueYellow,
  );

  const cornerDragRef = useRef<StudioDragSessionController<
    PerspectiveCornerQuad,
    PerspectiveCornerQuad
  > | null>(null);

  if (!cornerDragRef.current) {
    cornerDragRef.current = createStudioDragSessionController<
      PerspectiveCornerQuad,
      PerspectiveCornerQuad
    >({
      hasChanged: cornersDiffer,
      onCommit: (nextCorners) => {
        draggingCornerKeyRef.current = null;
        setDraftCorners(null);
        if (controlsDisabledRef.current || !cornerPinEnabledRef.current) return;
        const nextCore = extractLensCoreParams({
          ...latestConfigRef.current,
          corners: nextCorners,
        });
        emitCoreChange(nextCore, true);
      },
      onCancel: () => {
        draggingCornerKeyRef.current = null;
        setDraftCorners(null);
      },
      onRestore: () => {
        draggingCornerKeyRef.current = null;
        setDraftCorners(null);
      },
      onWindowPointerMove: (winEvent, session) => {
        const corner = draggingCornerKeyRef.current;
        if (!corner || controlsDisabledRef.current || !cornerPinEnabledRef.current) return;
        const svg = svgRef.current;
        if (!svg) return;
        const rect = svg.getBoundingClientRect();
        if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return;
        if (rect.width <= 0 || rect.height <= 0) return;
        const localX = ((winEvent.clientX - rect.left) / rect.width) * SVG_WIDTH;
        const localY = ((winEvent.clientY - rect.top) / rect.height) * SVG_HEIGHT;
        if (!Number.isFinite(localX) || !Number.isFinite(localY)) return;
        const normX = clampNormalizedCoord((localX - SVG_PAD_X) / SVG_INNER_W);
        const normY = clampNormalizedCoord((localY - SVG_PAD_Y) / SVG_INNER_H);
        const updated = updateLensPerspectiveCorner(
          { ...latestConfigRef.current, corners: session.draft },
          corner,
          { x: normX, y: normY },
        );
        cornerDragRef.current?.update(winEvent.pointerId, updated.corners);
        setDraftCorners(updated.corners);
      },
    });
  }

  // 無効化・バイパス・四隅自由変形 OFF 時は未確定操作を破棄して元値へ戻す
  useEffect(() => {
    if (controlsDisabled) {
      cancelSliderDrag();
      cornerDragRef.current?.cancel();
      setCornerInputDrafts({});
    } else if (!config.cornerPinEnabled) {
      cornerDragRef.current?.cancel();
      setCornerInputDrafts({});
    }
  }, [cancelSliderDrag, config.cornerPinEnabled, controlsDisabled]);

  useEffect(() => {
    return () => {
      cancelSliderDrag();
      cornerDragRef.current?.dispose();
    };
  }, [cancelSliderDrag]);

  const effectiveCorners = draftCorners ?? config.corners;

  const autoScaleFactor = config.enabled
    ? computeAutoScaleToFillFactor(Math.max(64, canvasWidth), Math.max(64, canvasHeight), {
        ...config,
        barrelDistortion: displayBarrel,
        verticalKeystone: displayVerticalKeystone,
        horizontalKeystone: displayHorizontalKeystone,
      })
    : 1;
  const autoScalePct = Math.round(autoScaleFactor * 100);

  // Preview quad shows corner pin when enabled, otherwise visualizes keystone trapezoid
  const previewQuad = config.cornerPinEnabled
    ? effectiveCorners
    : buildKeystoneNormalizedQuad(displayVerticalKeystone, displayHorizontalKeystone);

  const toSvgPt = (pt: { x: number; y: number }) => ({
    x: SVG_PAD_X + pt.x * SVG_INNER_W,
    y: SVG_PAD_Y + pt.y * SVG_INNER_H,
  });

  const pTL = toSvgPt(previewQuad.tl);
  const pTR = toSvgPt(previewQuad.tr);
  const pBR = toSvgPt(previewQuad.br);
  const pBL = toSvgPt(previewQuad.bl);
  const polygonPoints = `${pTL.x.toFixed(1)},${pTL.y.toFixed(1)} ${pTR.x.toFixed(1)},${pTR.y.toFixed(1)} ${pBR.x.toFixed(1)},${pBR.y.toFixed(1)} ${pBL.x.toFixed(1)},${pBL.y.toFixed(1)}`;

  // Internal perspective grid lines (1/3 and 2/3 bilinear subdivisions)
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const quadGridLines = [1 / 3, 2 / 3].map((t) => ({
    t,
    vTop: { x: lerp(pTL.x, pTR.x, t), y: lerp(pTL.y, pTR.y, t) },
    vBot: { x: lerp(pBL.x, pBR.x, t), y: lerp(pBL.y, pBR.y, t) },
    hLeft: { x: lerp(pTL.x, pBL.x, t), y: lerp(pTL.y, pBL.y, t) },
    hRight: { x: lerp(pTR.x, pBR.x, t), y: lerp(pTR.y, pBR.y, t) },
  }));

  const handleToggleBypass = () => {
    if (disabled) return;
    onChange(toggleLensPerspectiveEnabled(config));
  };

  const handlePreset = (presetId: LensPerspectivePresetId) => {
    if (disabled) return;
    const presetMeta = LENS_PERSPECTIVE_PRESETS.find((p) => p.id === presetId);
    if (presetId === "reset") {
      const defaultPreset = applyLensPerspectivePreset("reset");
      if (
        config.enabled &&
        isIdentity &&
        config.autoScaleToFill === defaultPreset.autoScaleToFill
      ) {
        return;
      }
      if (onReset) {
        onReset();
        return;
      }
      onChange(defaultPreset);
      return;
    }
    const nextConfig = applyLensPerspectivePreset(presetId);
    if (
      config.enabled &&
      activePresetId === presetId &&
      presetMeta &&
      config.autoScaleToFill === nextConfig.autoScaleToFill
    ) {
      return;
    }
    const nextCore = extractLensCoreParams(nextConfig);
    if (lensCoreParamsSignature(nextCore) !== coreSig) {
      setHistoryPast((prev) => [...prev, cloneLensCoreParams(coreParams)].slice(-MAX_LENS_HISTORY));
      setHistoryFuture([]);
      lastEmittedSigRef.current = lensCoreParamsSignature(nextCore);
    }
    onChange(nextConfig);
  };

  const handleReset = () => {
    if (disabled || (isIdentity && config.enabled)) return;
    if (onReset) {
      setHistoryPast((prev) => [...prev, cloneLensCoreParams(coreParams)].slice(-MAX_LENS_HISTORY));
      setHistoryFuture([]);
      lastEmittedSigRef.current = lensCoreParamsSignature(
        extractLensCoreParams(resetLensPerspectiveConfig()),
      );
      onReset();
      return;
    }
    emitCoreChange(extractLensCoreParams(resetLensPerspectiveConfig()), true);
  };

  const handleCopy = () => {
    copyLensCoreParamsToClipboard(coreParams);
    setHasClipboard(true);
    setFeedback({ tone: "ok", text: "現在の補正設定をコピーしました。" });
  };

  const handlePaste = () => {
    if (disabled) return;
    const copied = readLensCoreParamsFromClipboard();
    if (!copied) return;
    emitCoreChange(copied, true);
    setFeedback({ tone: "ok", text: "コピー済みの補正設定を貼り付けました。" });
  };

  const handleRememberA = () => {
    setSnapshotA(cloneLensCoreParams(coreParams));
    setSlotBCache(null);
    setShowingSlot("A");
    setFeedback({ tone: "ok", text: "現在の設定を案Aとして記憶しました。" });
  };

  const handleToggleAB = () => {
    if (!snapshotA || disabled) return;
    if (showingSlot === "A") {
      const targetB = slotBCache ?? coreParams;
      if (lensCoreParamsSignature(targetB) !== lensCoreParamsSignature(coreParams)) {
        emitCoreChange(targetB, false);
      }
      setShowingSlot("B");
    } else {
      setSlotBCache(cloneLensCoreParams(coreParams));
      emitCoreChange(snapshotA, false);
      setShowingSlot("A");
    }
  };

  const handleUndo = () => {
    if (disabled || historyPast.length === 0) return;
    const prev = historyPast[historyPast.length - 1];
    if (!prev) return;
    setHistoryPast((p) => p.slice(0, -1));
    setHistoryFuture((f) => [cloneLensCoreParams(coreParams), ...f].slice(0, MAX_LENS_HISTORY));
    lastEmittedSigRef.current = lensCoreParamsSignature(prev);
    onChangeRef.current(applyLensCoreParams(latestConfigRef.current, prev));
    setFeedback({ tone: "ok", text: "直前の補正変更を取り消しました。" });
  };

  const handleRedo = () => {
    if (disabled || historyFuture.length === 0) return;
    const next = historyFuture[0];
    if (!next) return;
    setHistoryFuture((f) => f.slice(1));
    setHistoryPast((p) => [...p, cloneLensCoreParams(coreParams)].slice(-MAX_LENS_HISTORY));
    lastEmittedSigRef.current = lensCoreParamsSignature(next);
    onChangeRef.current(applyLensCoreParams(latestConfigRef.current, next));
    setFeedback({ tone: "ok", text: "取り消した補正変更をやり直しました。" });
  };

  const handleSaveProfile = () => {
    const res = addLensProfile(profiles, profileName, profileMemo, coreParams);
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.error });
      return;
    }
    setProfiles(res.profiles);
    saveLensProfiles(res.profiles, profileStorage);
    setProfileName("");
    setProfileMemo("");
    setFeedback({ tone: "ok", text: `自作プロファイル「${res.added.name}」を保存しました。` });
  };

  const handleToggleFavorite = (id: string) => {
    const nextFavs = favoriteIds.includes(id)
      ? favoriteIds.filter((f) => f !== id)
      : [...favoriteIds, id];
    setFavoriteIds(nextFavs);
    saveLensFavoriteIds(nextFavs, profileStorage);
  };

  const handleDeleteProfile = (id: string, name: string) => {
    const nextProfiles = profiles.filter((p) => p.id !== id);
    const nextFavs = favoriteIds.filter((f) => f !== id);
    setProfiles(nextProfiles);
    setFavoriteIds(nextFavs);
    saveLensProfiles(nextProfiles, profileStorage);
    saveLensFavoriteIds(nextFavs, profileStorage);
    setFeedback({ tone: "ok", text: `「${name}」を削除しました。` });
  };

  const handleExportJson = () => {
    const res = exportLensProfilePack(profiles);
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.error });
      return;
    }
    setJsonText(res.json);
    setShareOpen(true);
    setFeedback({
      tone: "ok",
      text: `自作プロファイル ${profiles.length}件の JSON を書き出しました。`,
    });
  };

  const handleDownloadJson = () => {
    const res = exportLensProfilePack(profiles);
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.error });
      return;
    }
    setJsonText(res.json);
    const blob = new Blob([res.json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "lens-perspective-profiles.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setFeedback({
      tone: "ok",
      text: `自作プロファイル ${profiles.length}件を保存しました。`,
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setJsonText(text);
      const res = importLensProfilePack(text, profiles, importPolicy);
      if (!res.ok) {
        setFeedback({ tone: "error", text: res.error });
        return;
      }
      setProfiles(res.profiles);
      saveLensProfiles(res.profiles, profileStorage);
      setFeedback({ tone: "ok", text: formatLensImportSummary(res.stats) });
    } catch {
      setFeedback({ tone: "error", text: "ファイルの読み込みに失敗しました。" });
    }
  };

  const handleImportJson = () => {
    const res = importLensProfilePack(jsonText, profiles, importPolicy);
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.error });
      return;
    }
    setProfiles(res.profiles);
    saveLensProfiles(res.profiles, profileStorage);
    setFeedback({ tone: "ok", text: formatLensImportSummary(res.stats) });
  };

  const handleCornerPointerDown = (corner: CornerPinKey, e: PointerEvent<SVGCircleElement>) => {
    if (controlsDisabled || !config.cornerPinEnabled) return;
    e.stopPropagation();
    const started = cornerDragRef.current?.begin({
      pointerId: e.pointerId,
      button: e.button,
      origin: config.corners,
      initialDraft: config.corners,
      target: e.currentTarget,
    });
    if (started) {
      draggingCornerKeyRef.current = corner;
      setDraftCorners(config.corners);
    }
  };

  const handleCornerPointerUp = (e: PointerEvent<Element>) => {
    cornerDragRef.current?.commit(e.pointerId);
  };

  const handleCornerPointerCancel = (e: PointerEvent<Element>) => {
    cornerDragRef.current?.cancel(e.pointerId);
  };

  const cornerFieldKey = (corner: CornerPinKey, axis: "x" | "y") => `${corner}.${axis}`;

  const commitCornerInputDraft = (corner: CornerPinKey, axis: "x" | "y") => {
    const fKey = cornerFieldKey(corner, axis);
    const raw = cornerInputDrafts[fKey];
    if (raw === undefined) return;
    setCornerInputDrafts((prev) => {
      const next = { ...prev };
      delete next[fKey];
      return next;
    });
    if (controlsDisabled || !config.cornerPinEnabled) return;
    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    if (trimmed.length === 0 || !Number.isFinite(parsed)) return;
    const clamped = clampNormalizedCoord(parsed);
    if (Math.abs(clamped - config.corners[corner][axis]) <= 1e-6) return;
    emitCoreChange(
      extractLensCoreParams(updateLensPerspectiveCorner(config, corner, { [axis]: clamped })),
      true,
    );
  };

  const resetSliderToZero = (
    key: keyof Pick<
      LensPerspectiveConfig,
      | "barrelDistortion"
      | "verticalKeystone"
      | "horizontalKeystone"
      | "chromaticRedCyan"
      | "chromaticBlueYellow"
    >,
  ) => {
    if (controlsDisabled) return;
    cancelSliderDrag();
    if (Math.abs(config[key]) < 1e-9) return;
    emitCoreChange(
      extractLensCoreParams({
        ...config,
        [key]: 0,
      }),
      true,
    );
  };

  const hasChromaticAdjustment =
    Math.abs(config.chromaticRedCyan) > 0.05 || Math.abs(config.chromaticBlueYellow) > 0.05;

  return (
    <section
      data-testid="lens-perspective-panel"
      aria-label="レンズ歪み・遠近補正"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Compact Top Action Bar: Status + Enable/Bypass + Single Clear Reset */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <Aperture className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span
            data-testid="lens-perspective-status-badge"
            className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 font-mono text-[10px] text-[var(--text-secondary)]"
          >
            {!config.enabled ? "バイパス" : isActive ? "適用中" : "元のまま"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="lens-perspective-bypass-toggle"
            aria-pressed={config.enabled}
            aria-label="レンズ・遠近補正の有効切替"
            title={
              config.enabled ? "補正を一時バイパスして元画像を表示" : "レンズ・遠近補正を有効化"
            }
            onClick={handleToggleBypass}
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
            }`}
          >
            {config.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            <span>{config.enabled ? "有効" : "バイパス"}</span>
          </button>

          <button
            type="button"
            disabled={disabled || (isIdentity && config.enabled)}
            data-testid="lens-perspective-reset-button"
            onClick={handleReset}
            title="レンズ歪み・色収差・パース・四隅の位置合わせをすべて初期状態へ戻す"
            aria-label="レンズ・遠近補正をリセット"
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {!config.enabled && (
        <div
          data-testid="lens-perspective-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          非破壊バイパス中 — 元画像の画素をそのまま表示しています
        </div>
      )}

      {/* Compact Studio Ops Bar: Copy / Paste / A-B Compare / Dedicated Undo-Redo */}
      <div
        data-testid="lens-ops-bar"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="lens-copy-btn"
              onClick={handleCopy}
              className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Copy className="h-2.5 w-2.5" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              data-testid="lens-paste-btn"
              disabled={disabled || !hasClipboard}
              onClick={handlePaste}
              className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ClipboardPaste className="h-2.5 w-2.5" />
              <span>貼付</span>
            </button>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="lens-undo-btn"
              aria-label="レンズ補正を元に戻す"
              disabled={disabled || historyPast.length === 0}
              onClick={handleUndo}
              className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="lens-redo-btn"
              aria-label="レンズ補正をやり直す"
              disabled={disabled || historyFuture.length === 0}
              onClick={handleRedo}
              className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="lens-remember-a-btn"
            onClick={handleRememberA}
            className="inline-flex h-[22px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            案A記憶
          </button>
          <button
            type="button"
            data-testid="lens-ab-toggle-btn"
            disabled={disabled || !snapshotA}
            aria-pressed={snapshotA !== null && showingSlot === "A"}
            onClick={handleToggleAB}
            className={`inline-flex h-[22px] items-center rounded-[2px] border px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              snapshotA && showingSlot === "A"
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {snapshotA ? (showingSlot === "A" ? "案A中" : "案B中") : "A↔B比較"}
          </button>
          {snapshotA && (
            <span
              data-testid="lens-ab-diff-badge"
              className="inline-flex h-[20px] items-center rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-medium tabular-nums text-[var(--tone-blue-fg)]"
            >
              差分 {activeDiffCount}項目
            </span>
          )}
        </div>

        {feedback && (
          <div
            data-testid="lens-feedback"
            role={feedback.tone === "error" ? "alert" : "status"}
            className={`rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
              feedback.tone === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* Presets Strip */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span className="font-medium">プリセット</span>
          {activePresetId === null && isActive && (
            <span className="font-mono text-[10px] text-[var(--text-muted)]">カスタム</span>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {LENS_PERSPECTIVE_PRESETS.map((preset) => {
            const selected = activePresetId === preset.id && config.enabled;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-lens-preset={preset.id}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => handlePreset(preset.id)}
                className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Core Lens Distortion & Keystone Sliders */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between text-[10px] font-medium text-[var(--text-secondary)]">
          <span>レンズ歪み補正</span>
          <span className="text-[10px] text-[var(--text-muted)]">歪曲・あおり</span>
        </div>

        <StudioBipolarSlider
          testId="lens-barrel-distortion-slider"
          label="歪曲収差（樽型 / 糸巻き）"
          value={displayBarrel}
          min={BARREL_DISTORTION_MIN}
          max={BARREL_DISTORTION_MAX}
          disabled={controlsDisabled}
          rangeBinding={sliderDrafts.bindRange(
            "lens.barrelDistortion",
            config.barrelDistortion,
            undefined,
            (v) => {
              if (controlsDisabledRef.current) return;
              emitCoreChange(
                extractLensCoreParams({
                  ...latestConfigRef.current,
                  barrelDistortion: clampBarrelDistortion(v),
                }),
                true,
              );
            },
          )}
          onResetZero={() => resetSliderToZero("barrelDistortion")}
        />

        <StudioBipolarSlider
          testId="lens-vertical-keystone-slider"
          label="垂直パース（あおり補正）"
          value={displayVerticalKeystone}
          min={KEYSTONE_MIN}
          max={KEYSTONE_MAX}
          disabled={controlsDisabled}
          rangeBinding={sliderDrafts.bindRange(
            "lens.verticalKeystone",
            config.verticalKeystone,
            undefined,
            (v) => {
              if (controlsDisabledRef.current) return;
              emitCoreChange(
                extractLensCoreParams({
                  ...latestConfigRef.current,
                  verticalKeystone: clampKeystone(v),
                }),
                true,
              );
            },
          )}
          onResetZero={() => resetSliderToZero("verticalKeystone")}
        />

        <StudioBipolarSlider
          testId="lens-horizontal-keystone-slider"
          label="水平パース（横あおり補正）"
          value={displayHorizontalKeystone}
          min={KEYSTONE_MIN}
          max={KEYSTONE_MAX}
          disabled={controlsDisabled}
          rangeBinding={sliderDrafts.bindRange(
            "lens.horizontalKeystone",
            config.horizontalKeystone,
            undefined,
            (v) => {
              if (controlsDisabledRef.current) return;
              emitCoreChange(
                extractLensCoreParams({
                  ...latestConfigRef.current,
                  horizontalKeystone: clampKeystone(v),
                }),
                true,
              );
            },
          )}
          onResetZero={() => resetSliderToZero("horizontalKeystone")}
        />

        <button
          type="button"
          disabled={controlsDisabled || config.cornerPinEnabled}
          data-testid="lens-auto-scale-toggle"
          aria-pressed={config.autoScaleToFill && !config.cornerPinEnabled}
          onClick={() =>
            emitCoreChange(
              extractLensCoreParams({
                ...config,
                autoScaleToFill: !config.autoScaleToFill,
              }),
              true,
            )
          }
          className={`flex w-full items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-left text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.autoScaleToFill && !config.cornerPinEnabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Maximize2 className="h-3 w-3 shrink-0" />
            <span className="truncate">自動拡大で余白を埋める</span>
          </span>
          <span className="shrink-0 font-mono text-[10px] tabular-nums">
            {config.cornerPinEnabled
              ? "四隅優先"
              : config.autoScaleToFill
                ? `ON · ${autoScalePct}%`
                : "OFF"}
          </span>
        </button>
      </div>

      {/* Collapsible Chromatic Aberration Correction */}
      <details
        open={hasChromaticAdjustment || undefined}
        data-testid="lens-chromatic-aberration-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <span>色収差補正（色フリンジ軽減）</span>
          <span className="text-[10px] text-[var(--text-muted)]">開閉</span>
        </summary>
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
          <StudioBipolarSlider
            testId="lens-ca-red-cyan-slider"
            label="色収差（赤 / シアン）"
            value={displayCaRedCyan}
            min={CHROMATIC_ABERRATION_MIN}
            max={CHROMATIC_ABERRATION_MAX}
            disabled={controlsDisabled}
            trackAccentClass="bg-[#e06c75]"
            rangeBinding={sliderDrafts.bindRange(
              "lens.caRedCyan",
              config.chromaticRedCyan,
              undefined,
              (v) => {
                if (controlsDisabledRef.current) return;
                emitCoreChange(
                  extractLensCoreParams({
                    ...latestConfigRef.current,
                    chromaticRedCyan: clampChromaticAberration(v),
                  }),
                  true,
                );
              },
            )}
            onResetZero={() => resetSliderToZero("chromaticRedCyan")}
          />

          <StudioBipolarSlider
            testId="lens-ca-blue-yellow-slider"
            label="色収差（青 / 黄）"
            value={displayCaBlueYellow}
            min={CHROMATIC_ABERRATION_MIN}
            max={CHROMATIC_ABERRATION_MAX}
            disabled={controlsDisabled}
            trackAccentClass="bg-[#61afef]"
            rangeBinding={sliderDrafts.bindRange(
              "lens.caBlueYellow",
              config.chromaticBlueYellow,
              undefined,
              (v) => {
                if (controlsDisabledRef.current) return;
                emitCoreChange(
                  extractLensCoreParams({
                    ...latestConfigRef.current,
                    chromaticBlueYellow: clampChromaticAberration(v),
                  }),
                  true,
                );
              },
            )}
            onResetZero={() => resetSliderToZero("chromaticBlueYellow")}
          />
        </div>
      </details>

      {/* Collapsible 4-Corner Perspective Alignment */}
      <details
        open={config.cornerPinEnabled || undefined}
        data-testid="lens-corner-pin-details"
        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <span className="flex items-center gap-1">
            <Scan className="h-3 w-3 shrink-0" />
            <span>四隅の位置合わせ（左上〜右下）</span>
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">
            {config.cornerPinEnabled ? "有効" : "開閉"}
          </span>
        </summary>

        <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="lens-corner-pin-toggle"
            aria-pressed={config.cornerPinEnabled}
            onClick={() =>
              emitCoreChange(
                extractLensCoreParams({
                  ...config,
                  cornerPinEnabled: !config.cornerPinEnabled,
                }),
                true,
              )
            }
            className={`flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.cornerPinEnabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Scan className="h-3 w-3 shrink-0" />
            <span>
              {config.cornerPinEnabled ? "四隅の自由変形を有効中" : "四隅の自由変形を有効にする"}
            </span>
          </button>

          {/* Interactive Miniature SVG Quad Preview */}
          <div className="flex items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)] px-1 py-1">
            <svg
              ref={svgRef}
              data-testid="lens-corner-pin-svg-preview"
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              role="img"
              aria-label="四隅の位置合わせプレビュー"
              onPointerUp={handleCornerPointerUp}
              onPointerCancel={handleCornerPointerCancel}
              onLostPointerCapture={handleCornerPointerCancel}
              className="h-auto w-full max-w-[240px] select-none"
            >
              {/* Reference original frame */}
              <rect
                x={SVG_PAD_X}
                y={SVG_PAD_Y}
                width={SVG_INNER_W}
                height={SVG_INNER_H}
                fill="#1b1e24"
                stroke="rgba(255,255,255,0.28)"
                strokeDasharray="3 2"
                strokeWidth="1"
              />
              {/* Transformed perspective quad */}
              <polygon
                data-testid="lens-corner-pin-polygon"
                points={polygonPoints}
                fill={
                  config.cornerPinEnabled ? "rgba(96, 165, 250, 0.22)" : "rgba(203, 213, 225, 0.14)"
                }
                stroke={config.cornerPinEnabled ? "#60a5fa" : "#cbd5e1"}
                strokeWidth="1.4"
              />
              {/* Perspective interior subdivision lines */}
              {quadGridLines.map((line) => (
                <g key={line.t} stroke="rgba(226,232,240,0.3)" strokeWidth="0.7">
                  <line x1={line.vTop.x} y1={line.vTop.y} x2={line.vBot.x} y2={line.vBot.y} />
                  <line x1={line.hLeft.x} y1={line.hLeft.y} x2={line.hRight.x} y2={line.hRight.y} />
                </g>
              ))}
              {/* Interactive corner handles */}
              {CORNER_META.map((item) => {
                const svgPt = toSvgPt(previewQuad[item.key]);
                const isRight = item.key === "tr" || item.key === "br";
                const isBottom = item.key === "bl" || item.key === "br";
                return (
                  <g key={item.key}>
                    <circle
                      data-testid={`lens-corner-handle-${item.key}`}
                      cx={svgPt.x}
                      cy={svgPt.y}
                      r={config.cornerPinEnabled ? 5 : 3.5}
                      fill={config.cornerPinEnabled ? "#60a5fa" : "#94a3b8"}
                      stroke="#ffffff"
                      strokeWidth="1.1"
                      onPointerDown={(e) => handleCornerPointerDown(item.key, e)}
                      onPointerUp={handleCornerPointerUp}
                      onPointerCancel={handleCornerPointerCancel}
                      onLostPointerCapture={handleCornerPointerCancel}
                      className={
                        config.cornerPinEnabled && !controlsDisabled
                          ? "cursor-grab active:cursor-grabbing"
                          : "cursor-default"
                      }
                    />
                    <text
                      x={svgPt.x + (isRight ? 7 : -7)}
                      y={svgPt.y + (isBottom ? 12 : -6)}
                      textAnchor={isRight ? "start" : "end"}
                      fill="#e2e8f0"
                      fontSize="10"
                    >
                      {item.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Numeric Corner Coordinates (左上 / 右上 / 左下 / 右下) */}
          <div
            data-testid="lens-corner-coordinates-grid"
            className="grid grid-cols-1 gap-1 font-mono text-[10px] tabular-nums"
          >
            {CORNER_META.map((item) => {
              const pt = effectiveCorners[item.key];
              const xKey = cornerFieldKey(item.key, "x");
              const yKey = cornerFieldKey(item.key, "y");
              const xValue = cornerInputDrafts[xKey] ?? String(pt.x);
              const yValue = cornerInputDrafts[yKey] ?? String(pt.y);
              return (
                <div
                  key={item.key}
                  title={item.title}
                  className="flex min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5"
                >
                  <span className="w-6 shrink-0 font-sans text-[10px] font-semibold text-[var(--text-secondary)]">
                    {item.label}
                  </span>
                  <label className="flex min-w-0 flex-1 items-center gap-0.5">
                    <span className="shrink-0 text-[var(--text-muted)]">横</span>
                    <input
                      type="number"
                      data-testid={`lens-corner-${item.key}-x`}
                      aria-label={`${item.label} 横位置`}
                      min={0}
                      max={1}
                      step={0.01}
                      value={xValue}
                      disabled={controlsDisabled || !config.cornerPinEnabled}
                      onChange={(e) => {
                        skipCornerBlurRef.current[xKey] = false;
                        const val = e.target.value;
                        setCornerInputDrafts((prev) => ({ ...prev, [xKey]: val }));
                      }}
                      onBlur={() => {
                        if (skipCornerBlurRef.current[xKey]) {
                          skipCornerBlurRef.current[xKey] = false;
                          return;
                        }
                        commitCornerInputDraft(item.key, "x");
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          skipCornerBlurRef.current[xKey] = true;
                          setCornerInputDrafts((prev) => {
                            const next = { ...prev };
                            delete next[xKey];
                            return next;
                          });
                          e.currentTarget.blur();
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                  <label className="flex min-w-0 flex-1 items-center gap-0.5">
                    <span className="shrink-0 text-[var(--text-muted)]">縦</span>
                    <input
                      type="number"
                      data-testid={`lens-corner-${item.key}-y`}
                      aria-label={`${item.label} 縦位置`}
                      min={0}
                      max={1}
                      step={0.01}
                      value={yValue}
                      disabled={controlsDisabled || !config.cornerPinEnabled}
                      onChange={(e) => {
                        skipCornerBlurRef.current[yKey] = false;
                        const val = e.target.value;
                        setCornerInputDrafts((prev) => ({ ...prev, [yKey]: val }));
                      }}
                      onBlur={() => {
                        if (skipCornerBlurRef.current[yKey]) {
                          skipCornerBlurRef.current[yKey] = false;
                          return;
                        }
                        commitCornerInputDraft(item.key, "y");
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          skipCornerBlurRef.current[yKey] = true;
                          setCornerInputDrafts((prev) => {
                            const next = { ...prev };
                            delete next[yKey];
                            return next;
                          });
                          e.currentTarget.blur();
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                </div>
              );
            })}
          </div>
        </div>
      </details>

      {/* Collapsible Custom Camera / Lens Profiles */}
      <details
        open={profilesOpen || undefined}
        onToggle={(e) => setProfilesOpen((e.currentTarget as HTMLDetailsElement).open)}
        data-testid="lens-profiles-section"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <span className="flex items-center gap-1">
            <BookmarkPlus className="h-3 w-3 shrink-0" />
            <span>自作カメラ／レンズ設定</span>
            <span className="tabular-nums text-[var(--text-muted)]">{profiles.length}</span>
          </span>
          <span className="tabular-nums text-[var(--tone-amber-fg)]">★{favoriteIds.length}</span>
        </summary>
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
          <div className="flex gap-1">
            <input
              type="text"
              data-testid="lens-profile-name-input"
              aria-label="プロファイル名"
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              placeholder="名前（例: 24mm建築あおり）"
              className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="lens-profile-save-btn"
              onClick={handleSaveProfile}
              className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span>保存</span>
            </button>
          </div>
          <input
            type="text"
            data-testid="lens-profile-memo-input"
            aria-label="プロファイルメモ"
            value={profileMemo}
            onChange={(e) => setProfileMemo(e.target.value)}
            placeholder="メモ（任意：室内縦撮り・広角端など）"
            className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <div className="flex gap-1">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                data-testid="lens-profile-search-input"
                aria-label="プロファイル検索"
                value={profileSearch}
                onChange={(e) => setProfileSearch(e.target.value)}
                placeholder="設定検索"
                className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pl-5 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
            <button
              type="button"
              data-testid="lens-profile-fav-filter-btn"
              aria-pressed={favoritesOnly}
              onClick={() => setFavoritesOnly((v) => !v)}
              className={`inline-flex h-[22px] shrink-0 items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
                favoritesOnly
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>★{favoriteIds.length}</span>
            </button>
          </div>

          <div className="space-y-1">
            {visibleProfiles.length === 0 ? (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
                該当する自作設定はありません。
              </div>
            ) : (
              visibleProfiles.map((prof) => {
                const isFav = favoriteIdSet.has(prof.id);
                return (
                  <div
                    key={prof.id}
                    data-testid="lens-profile-card"
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        aria-label={`${prof.name} をお気に入り切替`}
                        aria-pressed={isFav}
                        onClick={() => handleToggleFavorite(prof.id)}
                        className="flex min-w-0 flex-1 items-center gap-1 text-left font-medium text-[var(--text-primary)]"
                      >
                        <Star
                          className={`h-2.5 w-2.5 shrink-0 ${
                            isFav
                              ? "fill-current text-[var(--tone-amber-fg)]"
                              : "text-[var(--text-muted)]"
                          }`}
                        />
                        <span className="truncate">{prof.name}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="lens-profile-apply-btn"
                        disabled={disabled}
                        onClick={() => {
                          emitCoreChange(prof.params, true);
                          setFeedback({ tone: "ok", text: `「${prof.name}」を適用しました。` });
                        }}
                        className="h-[20px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        aria-label={`${prof.name} を削除`}
                        onClick={() => handleDeleteProfile(prof.id, prof.name)}
                        className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                    {prof.memo && (
                      <div className="mt-0.5 truncate pl-3.5 text-[10px] text-[var(--text-secondary)]">
                        {prof.memo}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Collapsible JSON Pack Share Drawer */}
          <details
            open={shareOpen || undefined}
            onToggle={(e) => setShareOpen((e.currentTarget as HTMLDetailsElement).open)}
            data-testid="lens-json-drawer"
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
              <span>設定集共有（JSON）</span>
              <span className="text-[10px] text-[var(--text-muted)]">開閉</span>
            </summary>
            <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  data-testid="lens-json-export-btn"
                  onClick={handleExportJson}
                  className="inline-flex h-[22px] flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Copy className="h-2.5 w-2.5" />
                  <span>JSON 書出</span>
                </button>
                <button
                  type="button"
                  data-testid="lens-json-download-btn"
                  onClick={handleDownloadJson}
                  className="inline-flex h-[22px] flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>保存</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label className="inline-flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>重複時</span>
                  <select
                    data-testid="lens-import-policy"
                    value={importPolicy}
                    onChange={(e) => setImportPolicy(e.target.value as LensImportConflictPolicy)}
                    className="h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名追加</option>
                  </select>
                </label>
                <div className="flex items-center gap-1">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={(e) => void handleImportFile(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    data-testid="lens-json-file-btn"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    <span>ファイル</span>
                  </button>
                  <button
                    type="button"
                    data-testid="lens-json-import-btn"
                    onClick={handleImportJson}
                    className="inline-flex h-[22px] items-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <span>読込</span>
                  </button>
                </div>
              </div>
              <textarea
                data-testid="lens-json-textarea"
                aria-label="共有 JSON"
                rows={3}
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
                placeholder="shitateya-lens-perspective-profiles v1 の JSON…"
                className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
          </details>
        </div>
      </details>

      <LensOpticalCalibStudioPanel
        scopeKey={scopeKey}
        canvasWidth={canvasWidth}
        canvasHeight={canvasHeight}
        disabled={disabled}
      />
    </section>
  );
}
