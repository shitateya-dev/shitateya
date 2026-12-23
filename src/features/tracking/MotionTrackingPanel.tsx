import {
  Activity,
  ArrowLeftRight,
  CheckCircle2,
  Crop,
  Crosshair,
  Eye,
  EyeOff,
  Grid3x3,
  Image,
  KeyRound,
  Lock,
  Plus,
  Power,
  RotateCcw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Trash2,
  Type,
  ZoomIn,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import {
  type BakedTrackingKeyframes,
  buildSampleCameraShakePath,
  buildSampleTrackingSequence,
  type CameraMotionSample,
  computeStabilizationPath,
  createDefaultFollowAttachment,
  createDefaultStabilizationConfig,
  createStabilizationCommitTracker,
  FOLLOW_TARGET_DEFAULTS,
  isSameFollowAttachment,
  isSameManualOverrideList,
  isSameStabilizationConfig,
  isSameTrackingRegion,
  type MotionTrackManualOverride,
  type MotionTrackOverrideMode,
  normalizeFollowAttachment,
  normalizeManualOverride,
  normalizeStabilizationConfig,
  type RgbaFrame,
  type StabilizationCommitTracker,
  type StabilizationConfig,
  type StabilizationMode,
  type StabilizationResult,
  type StabilizationSmoothingKernel,
  type TrackingDirection,
  type TrackingFollowAttachment,
  type TrackingFollowTargetKind,
  type TrackingMatchMetric,
  type TrackingRegion,
  type TrackRegionResult,
  trackPathToKeyframes,
  trackRegionAcrossFrames,
} from "./motionTrackingMath";

export type MotionTrackingPanelTab = "tracking" | "stabilization";

export interface MotionTrackingPanelProps {
  /** Controlled active tab */
  tab?: MotionTrackingPanelTab;
  /** Initial active tab for uncontrolled usage */
  defaultTab?: MotionTrackingPanelTab;
  onTabChange?: (tab: MotionTrackingPanelTab) => void;
  /** Optional live frame sequence for interactive 2D region tracking */
  frames?: readonly RgbaFrame[];
  /** Controlled tracking region */
  region?: TrackingRegion;
  defaultRegion?: TrackingRegion;
  onRegionChange?: (region: TrackingRegion) => void;
  /** Controlled follow-target attachment settings */
  attachment?: TrackingFollowAttachment;
  defaultAttachment?: Partial<TrackingFollowAttachment>;
  onAttachmentChange?: (attachment: TrackingFollowAttachment) => void;
  /** Controlled non-destructive partial-interval manual overrides layered over auto-track points */
  manualOverrides?: readonly MotionTrackManualOverride[];
  defaultManualOverrides?: readonly MotionTrackManualOverride[];
  onManualOverridesChange?: (overrides: readonly MotionTrackManualOverride[]) => void;
  /** Optional clip duration (ms) used to bound manual override interval inputs */
  clipDurationMs?: number;
  /** Optional current clip-local playhead time (ms) used to seed new override ranges */
  currentLocalTimeMs?: number;
  /** Fires after a forward / backward / bidirectional tracking run completes */
  onTrackingComplete?: (result: TrackRegionResult) => void;
  /** Fires when user bakes the tracked path into timeline keyframes */
  onBakeKeyframes?: (baked: BakedTrackingKeyframes) => void;
  /** Optional camera motion samples for stabilization preview */
  cameraSamples?: readonly CameraMotionSample[];
  /** Controlled stabilization configuration */
  stabilization?: StabilizationConfig;
  defaultStabilization?: Partial<StabilizationConfig>;
  onStabilizationChange?: (config: StabilizationConfig, result: StabilizationResult) => void;
  onStabilizationCommit?: (config: StabilizationConfig, result: StabilizationResult) => void;
  /** Optional external track result (e.g. from Rust real-video analysis or hydrated `.sht`) */
  externalTrackResult?: TrackRegionResult | null;
  /** Optional external stabilization result (e.g. from Rust real-video analysis or hydrated `.sht`) */
  externalStabilizationResult?: StabilizationResult | null;
  /** Optional list of other video clips eligible as pinned overlay targets */
  availableTargetClips?: readonly {
    readonly id: string;
    readonly name: string;
    readonly trackId: string;
  }[];
  /** Analyze real decoded video frames for 2D subject tracking via backend IPC */
  onAnalyzeRealMotionTrack?: (options: {
    readonly region: TrackingRegion;
    readonly searchRadius: number;
    readonly attachment: TrackingFollowAttachment;
  }) => Promise<void> | void;
  /** Analyze real decoded video frames for handheld camera stabilization via backend IPC */
  onAnalyzeRealStabilization?: (config: StabilizationConfig) => Promise<void> | void;
  /** True while backend real-video analysis is running */
  analyzing?: boolean;
  disabled?: boolean;
  className?: string;
}

const STABILIZATION_MODE_OPTIONS: readonly {
  readonly id: StabilizationMode;
  readonly label: string;
  readonly description: string;
}[] = [
  { id: "perspective", label: "パース", description: "平行移動・回転・遠近の揺れを総合補正" },
  { id: "translation", label: "平行移動", description: "X/Y の上下左右ブレのみ補正（回転維持）" },
  {
    id: "camera_lock",
    label: "カメラロック",
    description: "三脚固定のように画面位置を基準点へロック",
  },
];

const KERNEL_OPTIONS: readonly {
  readonly id: StabilizationSmoothingKernel;
  readonly label: string;
}[] = [
  { id: "gaussian", label: "ガウス平滑化" },
  { id: "moving_average", label: "移動平均" },
];

const MATCH_METRIC_OPTIONS: readonly {
  readonly id: TrackingMatchMetric;
  readonly label: string;
  readonly description: string;
}[] = [
  { id: "hybrid", label: "ハイブリッド", description: "NCC+SAD: 精度と明暗耐性のバランス" },
  { id: "ncc", label: "明暗耐性", description: "NCC: 明るさ変化に強い追跡" },
  { id: "sad", label: "高速", description: "SAD: 高速なテンプレート照合" },
];

const FOLLOW_TARGET_OPTIONS: readonly {
  readonly id: TrackingFollowTargetKind;
  readonly label: string;
  readonly shortLabel: string;
}[] = [
  { id: "caption", label: "テロップ", shortLabel: "テロップ" },
  { id: "mosaic_blur", label: "モザイク・ぼかし", shortLabel: "モザイク" },
  { id: "sticker_image", label: "画像・スタンプ", shortLabel: "スタンプ" },
];

function buildConfidenceGraphPaths(
  result: TrackRegionResult,
  width: number,
  height: number,
  padX: number,
  padY: number,
): {
  readonly linePath: string;
  readonly areaPath: string;
  readonly points: readonly {
    readonly x: number;
    readonly y: number;
    readonly frameIndex: number;
    readonly confidence: number;
    readonly lost: boolean;
  }[];
} {
  const pts = result.points;
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);

  if (pts.length === 0) {
    return { linePath: "", areaPath: "", points: [] };
  }

  const mapped = pts.map((pt, idx) => {
    const ratioX = pts.length > 1 ? idx / (pts.length - 1) : 0.5;
    const x = Number((padX + ratioX * innerW).toFixed(2));
    const y = Number((padY + (1 - Math.max(0, Math.min(1, pt.confidence))) * innerH).toFixed(2));
    return {
      x,
      y,
      frameIndex: pt.frameIndex,
      confidence: pt.confidence,
      lost: pt.lost,
    };
  });

  const linePath = mapped.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x},${pt.y}`).join(" ");
  const baselineY = Number((padY + innerH).toFixed(2));
  const areaPath = `${linePath} L${mapped[mapped.length - 1].x},${baselineY} L${mapped[0].x},${baselineY} Z`;

  return { linePath, areaPath, points: mapped };
}

function buildStabilizationGraphPaths(
  result: StabilizationResult,
  width: number,
  height: number,
  padX: number,
  padY: number,
): {
  readonly rawPath: string;
  readonly smoothPath: string;
  readonly zeroY: number;
} {
  const offsets = result.offsets;
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);

  if (offsets.length === 0) {
    return { rawPath: "", smoothPath: "", zeroY: padY + innerH * 0.5 };
  }

  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const item of offsets) {
    if (item.rawX < minVal) minVal = item.rawX;
    if (item.rawX > maxVal) maxVal = item.rawX;
    if (item.smoothX < minVal) minVal = item.smoothX;
    if (item.smoothX > maxVal) maxVal = item.smoothX;
  }
  const span = Math.max(8, maxVal - minVal);
  const padSpan = span * 0.12;
  const lo = minVal - padSpan;
  const hi = maxVal + padSpan;
  const totalSpan = Math.max(1, hi - lo);

  const toY = (val: number) => Number((padY + (1 - (val - lo) / totalSpan) * innerH).toFixed(2));

  const rawPath = offsets
    .map((item, idx) => {
      const rx = offsets.length > 1 ? idx / (offsets.length - 1) : 0.5;
      const x = Number((padX + rx * innerW).toFixed(2));
      return `${idx === 0 ? "M" : "L"}${x},${toY(item.rawX)}`;
    })
    .join(" ");

  const smoothPath = offsets
    .map((item, idx) => {
      const rx = offsets.length > 1 ? idx / (offsets.length - 1) : 0.5;
      const x = Number((padX + rx * innerW).toFixed(2));
      return `${idx === 0 ? "M" : "L"}${x},${toY(item.smoothX)}`;
    })
    .join(" ");

  const zeroY = toY((lo + hi) * 0.5);
  return { rawPath, smoothPath, zeroY };
}

function renderFollowTargetIcon(kind: TrackingFollowTargetKind) {
  switch (kind) {
    case "caption":
      return <Type className="h-3 w-3" strokeWidth={1.75} />;
    case "mosaic_blur":
      return <Grid3x3 className="h-3 w-3" strokeWidth={1.75} />;
    case "sticker_image":
      return <Image className="h-3 w-3" strokeWidth={1.75} />;
  }
}

export function MotionTrackingPanel({
  tab,
  defaultTab = "tracking",
  onTabChange,
  frames,
  region,
  defaultRegion,
  onRegionChange,
  attachment,
  defaultAttachment,
  onAttachmentChange,
  manualOverrides,
  defaultManualOverrides,
  onManualOverridesChange,
  clipDurationMs,
  currentLocalTimeMs,
  onTrackingComplete,
  onBakeKeyframes,
  cameraSamples,
  stabilization,
  defaultStabilization,
  onStabilizationChange,
  onStabilizationCommit,
  externalTrackResult,
  externalStabilizationResult,
  availableTargetClips,
  onAnalyzeRealMotionTrack,
  onAnalyzeRealStabilization,
  analyzing = false,
  disabled = false,
  className = "",
}: MotionTrackingPanelProps) {
  const sampleSequence = useMemo(() => buildSampleTrackingSequence(), []);
  const sampleShakePath = useMemo(() => buildSampleCameraShakePath(), []);

  const activeFrames = frames && frames.length > 0 ? frames : sampleSequence.frames;
  const activeCameraSamples =
    cameraSamples && cameraSamples.length > 0 ? cameraSamples : sampleShakePath;

  const [internalTab, setInternalTab] = useState<MotionTrackingPanelTab>(defaultTab);
  const [internalRegion, setInternalRegion] = useState<TrackingRegion>(
    () => defaultRegion ?? sampleSequence.initialRegion,
  );
  const [searchRadius, setSearchRadius] = useState<number>(18);
  const [matchMetric, setMatchMetric] = useState<TrackingMatchMetric>("hybrid");
  const [subpixelRefinement, setSubpixelRefinement] = useState<boolean>(true);
  const [lastDirection, setLastDirection] = useState<TrackingDirection>("forward");
  const [internalAttachment, setInternalAttachment] = useState<TrackingFollowAttachment>(() =>
    normalizeFollowAttachment(defaultAttachment),
  );
  const [internalManualOverrides, setInternalManualOverrides] = useState<
    readonly MotionTrackManualOverride[]
  >(() => (defaultManualOverrides ?? []).map((ov) => normalizeManualOverride(ov, clipDurationMs)));
  const [draftOverrideStartMs, setDraftOverrideStartMs] = useState<number>(() => {
    const seed =
      typeof currentLocalTimeMs === "number" && Number.isFinite(currentLocalTimeMs)
        ? currentLocalTimeMs
        : 1000;
    return Math.max(0, Math.round(seed));
  });
  const [draftOverrideEndMs, setDraftOverrideEndMs] = useState<number>(() => {
    const seed =
      typeof currentLocalTimeMs === "number" && Number.isFinite(currentLocalTimeMs)
        ? currentLocalTimeMs
        : 1000;
    const start = Math.max(0, Math.round(seed));
    const safeDur =
      typeof clipDurationMs === "number" && Number.isFinite(clipDurationMs) ? clipDurationMs : 3000;
    const maxDur = Math.max(start + 200, safeDur);
    return Math.min(maxDur, start + 1000);
  });
  const [draftOverrideOffsetX, setDraftOverrideOffsetX] = useState<number>(24);
  const [draftOverrideOffsetY, setDraftOverrideOffsetY] = useState<number>(-16);
  const [draftOverrideMode, setDraftOverrideMode] =
    useState<MotionTrackOverrideMode>("relative_offset");
  const [draftOverrideFeatherMs, setDraftOverrideFeatherMs] = useState<number>(0);
  const [internalTrackResult, setInternalTrackResult] = useState<TrackRegionResult | null>(null);
  const [lastBakedCount, setLastBakedCount] = useState<number | null>(null);

  const [internalStabilization, setInternalStabilization] = useState<StabilizationConfig>(() =>
    normalizeStabilizationConfig(defaultStabilization),
  );
  const draftStartOriginRef = useRef<number>(draftOverrideStartMs);
  const draftEndOriginRef = useRef<number>(draftOverrideEndMs);
  const lastEmittedLiveStabRef = useRef<StabilizationConfig | null>(null);
  const prevExternalStabRef = useRef<StabilizationConfig | null>(
    stabilization ? normalizeStabilizationConfig(stabilization) : null,
  );
  const stabCommitTrackerRef = useRef<StabilizationCommitTracker | null>(null);

  const activeTab = tab ?? internalTab;
  const activeRegion = region ?? internalRegion;
  const activeAttachment = attachment ? normalizeFollowAttachment(attachment) : internalAttachment;
  const activeManualOverrides = manualOverrides ?? internalManualOverrides;
  const activeStabConfig = stabilization
    ? normalizeStabilizationConfig(stabilization)
    : internalStabilization;

  if (!stabCommitTrackerRef.current) {
    stabCommitTrackerRef.current = createStabilizationCommitTracker(activeStabConfig);
  }

  useEffect(() => {
    if (!stabilization) {
      prevExternalStabRef.current = null;
      return;
    }
    const normalized = normalizeStabilizationConfig(stabilization);
    const prevExternal = prevExternalStabRef.current;
    prevExternalStabRef.current = normalized;
    if (prevExternal && isSameStabilizationConfig(prevExternal, normalized)) {
      return;
    }
    const pendingLive = lastEmittedLiveStabRef.current;
    lastEmittedLiveStabRef.current = null;
    stabCommitTrackerRef.current?.syncExternalConfig(normalized, pendingLive);
  }, [stabilization]);

  const defaultTrackResult = useMemo(
    () =>
      trackRegionAcrossFrames(activeFrames, activeRegion, {
        direction: lastDirection,
        searchRadius,
        metric: matchMetric,
        subpixelRefinement,
      }),
    [activeFrames, activeRegion, lastDirection, searchRadius, matchMetric, subpixelRefinement],
  );

  const trackResult = internalTrackResult ?? externalTrackResult ?? defaultTrackResult;

  const computedStabilizationResult = useMemo(
    () => computeStabilizationPath(activeCameraSamples, activeStabConfig),
    [activeCameraSamples, activeStabConfig],
  );
  const stabilizationResult = externalStabilizationResult ?? computedStabilizationResult;

  const confidenceGraph = useMemo(
    () => buildConfidenceGraphPaths(trackResult, 240, 74, 10, 8),
    [trackResult],
  );

  const trackDurationMs = useMemo(() => {
    const lastPtTime = trackResult.points[trackResult.points.length - 1]?.timeMs ?? 0;
    return Math.max(100, clipDurationMs ?? 0, lastPtTime);
  }, [clipDurationMs, trackResult.points]);

  const overrideBands = useMemo(() => {
    if (trackResult.points.length === 0) return [];
    const firstMs = trackResult.points[0]?.timeMs ?? 0;
    const lastMs = trackResult.points[trackResult.points.length - 1]?.timeMs ?? trackDurationMs;
    const spanMs = Math.max(1, lastMs - firstMs);
    const padX = 10;
    const innerW = 220;
    return activeManualOverrides
      .filter((ov) => ov.enabled)
      .map((ov) => {
        const x0 = padX + Math.max(0, Math.min(1, (ov.startMs - firstMs) / spanMs)) * innerW;
        const x1 = padX + Math.max(0, Math.min(1, (ov.endMs - firstMs) / spanMs)) * innerW;
        return {
          id: ov.id,
          x: Number(x0.toFixed(2)),
          width: Number(Math.max(3, x1 - x0).toFixed(2)),
        };
      });
  }, [activeManualOverrides, trackDurationMs, trackResult.points]);

  const commitManualOverrides = (next: readonly MotionTrackManualOverride[]) => {
    if (disabled) return;
    const normalized = next
      .map((ov) => normalizeManualOverride(ov, trackDurationMs))
      .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));
    if (isSameManualOverrideList(activeManualOverrides, normalized)) {
      return;
    }
    if (!manualOverrides) {
      setInternalManualOverrides(normalized);
    }
    onManualOverridesChange?.(normalized);
  };

  const handleAddManualOverride = () => {
    if (disabled) return;
    const startMs = Math.max(0, Math.min(draftOverrideStartMs, draftOverrideEndMs));
    const endMs = Math.max(startMs, Math.max(draftOverrideStartMs, draftOverrideEndMs));
    const nextOverride = normalizeManualOverride(
      {
        id: `ov_${Math.round(startMs)}_${Math.round(endMs)}_${Date.now().toString(36).slice(-3)}`,
        startMs,
        endMs,
        offsetX: draftOverrideOffsetX,
        offsetY: draftOverrideOffsetY,
        mode: draftOverrideMode,
        keyframes: [],
        featherMs: draftOverrideFeatherMs,
        enabled: true,
        label: `区間 ${(startMs / 1000).toFixed(2)}s–${(endMs / 1000).toFixed(2)}s`,
      },
      trackDurationMs,
    );
    commitManualOverrides([...activeManualOverrides, nextOverride]);
  };

  const handleUpdateManualOverride = (
    overrideId: string,
    patch: Partial<MotionTrackManualOverride>,
  ) => {
    commitManualOverrides(
      activeManualOverrides.map((ov) =>
        ov.id === overrideId ? normalizeManualOverride({ ...ov, ...patch }, trackDurationMs) : ov,
      ),
    );
  };

  const handleRemoveManualOverride = (overrideId: string) => {
    commitManualOverrides(activeManualOverrides.filter((ov) => ov.id !== overrideId));
  };

  const handleClearManualOverrides = () => {
    if (activeManualOverrides.length === 0) return;
    commitManualOverrides([]);
  };

  const stabilizationGraph = useMemo(
    () => buildStabilizationGraphPaths(stabilizationResult, 240, 82, 10, 8),
    [stabilizationResult],
  );

  const handleSelectTab = (nextTab: MotionTrackingPanelTab) => {
    if (disabled) return;
    if (!tab) {
      setInternalTab(nextTab);
    }
    onTabChange?.(nextTab);
  };

  const updateRegion = (patch: Partial<TrackingRegion>) => {
    if (disabled) return;
    const frameW = activeFrames[0]?.width ?? 1920;
    const frameH = activeFrames[0]?.height ?? 1080;
    const nextWidth = Math.max(4, Math.min(frameW, Math.round(patch.width ?? activeRegion.width)));
    const nextHeight = Math.max(
      4,
      Math.min(frameH, Math.round(patch.height ?? activeRegion.height)),
    );
    const next: TrackingRegion = {
      x: Math.max(0, Math.min(frameW - nextWidth, Math.round(patch.x ?? activeRegion.x))),
      y: Math.max(0, Math.min(frameH - nextHeight, Math.round(patch.y ?? activeRegion.y))),
      width: nextWidth,
      height: nextHeight,
    };
    if (isSameTrackingRegion(activeRegion, next)) return;
    if (!region) {
      setInternalRegion(next);
    }
    setInternalTrackResult(null);
    onRegionChange?.(next);
  };

  const updateAttachment = (patch: Partial<TrackingFollowAttachment>) => {
    if (disabled) return;
    const next = normalizeFollowAttachment({ ...activeAttachment, ...patch });
    if (isSameFollowAttachment(activeAttachment, next)) return;
    if (!attachment) {
      setInternalAttachment(next);
    }
    onAttachmentChange?.(next);
  };

  const handleSelectFollowTarget = (targetKind: TrackingFollowTargetKind) => {
    if (disabled) return;
    const preset = createDefaultFollowAttachment(targetKind);
    const next = normalizeFollowAttachment({
      ...activeAttachment,
      targetKind,
      offsetX: preset.offsetX,
      offsetY: preset.offsetY,
      scaleMultiplier: preset.scaleMultiplier,
    });
    if (isSameFollowAttachment(activeAttachment, next)) return;
    if (!attachment) {
      setInternalAttachment(next);
    }
    onAttachmentChange?.(next);
  };

  const handleRunTrack = (direction: TrackingDirection) => {
    if (disabled) return;
    setLastDirection(direction);
    const startFrameIndex =
      direction === "backward"
        ? Math.max(0, activeFrames.length - 1)
        : direction === "bidirectional"
          ? Math.floor(activeFrames.length / 2)
          : 0;
    const result = trackRegionAcrossFrames(activeFrames, activeRegion, {
      direction,
      startFrameIndex,
      searchRadius,
      metric: matchMetric,
      subpixelRefinement,
    });
    setInternalTrackResult(result);
    onTrackingComplete?.(result);
  };

  const handleBakeKeyframes = () => {
    if (disabled) return;
    const baked = trackPathToKeyframes(trackResult.points, {
      frameWidth: Math.max(1, trackResult.frameWidth || activeFrames[0]?.width || 1920),
      frameHeight: Math.max(1, trackResult.frameHeight || activeFrames[0]?.height || 1080),
      attachment: activeAttachment,
      regionSize: {
        width: activeRegion.width,
        height: activeRegion.height,
      },
      manualOverrides: activeManualOverrides,
    });
    setLastBakedCount(baked.keyframes.length);
    onBakeKeyframes?.(baked);
  };

  const updateStabilization = (patch: Partial<StabilizationConfig>, commit = false) => {
    if (disabled) return;
    const nextConfig = normalizeStabilizationConfig({ ...activeStabConfig, ...patch });
    const liveChanged = !isSameStabilizationConfig(activeStabConfig, nextConfig);
    const tracker = stabCommitTrackerRef.current;
    const shouldCommit = commit && (tracker ? tracker.shouldEmitCommit(nextConfig) : true);
    if (!liveChanged && !shouldCommit) return;

    const nextResult = computeStabilizationPath(activeCameraSamples, nextConfig);
    if (liveChanged) {
      lastEmittedLiveStabRef.current = nextConfig;
      if (!stabilization) {
        setInternalStabilization(nextConfig);
      }
      onStabilizationChange?.(nextConfig, nextResult);
    }
    if (shouldCommit) {
      tracker?.markCommitted(nextConfig);
      lastEmittedLiveStabRef.current = null;
      onStabilizationCommit?.(nextConfig, nextResult);
    }
  };

  const handleReset = () => {
    if (disabled) return;
    if (activeTab === "tracking") {
      const nextRegion = defaultRegion ?? sampleSequence.initialRegion;
      const nextAttachment = createDefaultFollowAttachment("mosaic_blur");
      const regionChanged = !isSameTrackingRegion(activeRegion, nextRegion);
      const attachmentChanged = !isSameFollowAttachment(activeAttachment, nextAttachment);
      const overridesChanged = activeManualOverrides.length > 0;
      if (regionChanged && !region) setInternalRegion(nextRegion);
      if (attachmentChanged && !attachment) setInternalAttachment(nextAttachment);
      setSearchRadius(18);
      setMatchMetric("hybrid");
      setSubpixelRefinement(true);
      setInternalTrackResult(null);
      setLastBakedCount(null);
      if (overridesChanged && !manualOverrides) setInternalManualOverrides([]);
      if (regionChanged) onRegionChange?.(nextRegion);
      if (attachmentChanged) onAttachmentChange?.(nextAttachment);
      if (overridesChanged) onManualOverridesChange?.([]);
      return;
    }
    const nextStab = createDefaultStabilizationConfig();
    const liveChanged = !isSameStabilizationConfig(activeStabConfig, nextStab);
    const shouldCommit = stabCommitTrackerRef.current?.shouldEmitCommit(nextStab) ?? true;
    if (!liveChanged && !shouldCommit) return;
    const nextResult = computeStabilizationPath(activeCameraSamples, nextStab);
    if (liveChanged) {
      lastEmittedLiveStabRef.current = nextStab;
      if (!stabilization) setInternalStabilization(nextStab);
      onStabilizationChange?.(nextStab, nextResult);
    }
    if (shouldCommit) {
      stabCommitTrackerRef.current?.markCommitted(nextStab);
      lastEmittedLiveStabRef.current = null;
      onStabilizationCommit?.(nextStab, nextResult);
    }
  };

  const frameMaxX = Math.max(0, (activeFrames[0]?.width ?? 1920) - activeRegion.width);
  const frameMaxY = Math.max(0, (activeFrames[0]?.height ?? 1080) - activeRegion.height);
  const lastTrackPoint = trackResult.points[trackResult.points.length - 1];

  return (
    <section
      data-testid="motion-tracking-panel"
      aria-label="モーショントラッキング・手ブレ補正パネル"
      className={`flex flex-col gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[var(--text-primary)] ${className}`}
    >
      {/* Panel Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Crosshair
            className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
            strokeWidth={1.75}
          />
          <h3 className="m-0 whitespace-nowrap text-[11px] font-semibold tracking-wide text-[var(--text-primary)]">
            被写体追従・手ブレ補正
          </h3>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {activeTab === "stabilization" ? (
            <button
              type="button"
              disabled={disabled}
              data-testid="stab-enable-toggle"
              aria-pressed={activeStabConfig.enabled}
              onClick={() => updateStabilization({ enabled: !activeStabConfig.enabled }, true)}
              title={
                activeStabConfig.enabled ? "手ブレ補正有効（クリックでバイパス）" : "バイパス中"
              }
              className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                activeStabConfig.enabled
                  ? "border-[var(--status-ok)] bg-[var(--tone-emerald-bg)] text-[var(--status-ok)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              <Power className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
              {activeStabConfig.enabled ? "ON" : "OFF"}
            </button>
          ) : null}

          <button
            type="button"
            disabled={disabled}
            data-testid="tracking-reset-button"
            onClick={handleReset}
            title="現在のタブ設定を初期値へ戻す"
            aria-label="設定をリセット"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Main Feature Tab Switcher */}
      <div
        role="tablist"
        aria-label="被写体追従と手ブレ補正の切替"
        className="grid grid-cols-2 gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "tracking"}
          data-tracking-tab="tracking"
          disabled={disabled}
          onClick={() => handleSelectTab("tracking")}
          className={`border border-transparent disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-1 text-[11px] font-medium transition-colors ${
            activeTab === "tracking"
              ? "bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Crosshair className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          被写体追従
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "stabilization"}
          data-tracking-tab="stabilization"
          disabled={disabled}
          onClick={() => handleSelectTab("stabilization")}
          className={`border border-transparent disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-1 text-[11px] font-medium transition-colors ${
            activeTab === "stabilization"
              ? "bg-[var(--bg-active)] text-[var(--text-primary)] shadow-[inset_0_-1px_0_var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Activity className="h-3 w-3 shrink-0" strokeWidth={1.75} />
          手ブレ補正
        </button>
      </div>

      {activeTab === "tracking" ? (
        <div data-testid="tracking-tab-content" className="flex flex-col gap-2.5">
          {/* Tracking Region Box Coordinates */}
          <div
            data-testid="tracking-region-controls"
            className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span className="whitespace-nowrap font-medium">追跡領域</span>
              <span className="whitespace-nowrap font-timecode text-[10px] text-[var(--text-secondary)]">
                {activeRegion.x},{activeRegion.y} · {activeRegion.width}×{activeRegion.height}px
              </span>
            </div>

            <div className="flex flex-col gap-0.5">
              <PrecisionSlider
                label="領域の横位置 (X)"
                value={activeRegion.x}
                min={0}
                max={Math.max(1, frameMaxX)}
                step={1}
                defaultValue={sampleSequence.initialRegion.x}
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateRegion({ x: val })}
              />
              <PrecisionSlider
                label="領域の縦位置 (Y)"
                value={activeRegion.y}
                min={0}
                max={Math.max(1, frameMaxY)}
                step={1}
                defaultValue={sampleSequence.initialRegion.y}
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateRegion({ y: val })}
              />
              <PrecisionSlider
                label="領域の幅 (W)"
                value={activeRegion.width}
                min={4}
                max={Math.max(8, activeFrames[0]?.width ?? 400)}
                step={1}
                defaultValue={sampleSequence.initialRegion.width}
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateRegion({ width: val })}
              />
              <PrecisionSlider
                label="領域の高さ (H)"
                value={activeRegion.height}
                min={4}
                max={Math.max(8, activeFrames[0]?.height ?? 400)}
                step={1}
                defaultValue={sampleSequence.initialRegion.height}
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateRegion({ height: val })}
              />
            </div>

            <PrecisionSlider
              label="探索ウィンドウ半径"
              value={searchRadius}
              min={4}
              max={64}
              step={1}
              defaultValue={18}
              precision={0}
              unit="px"
              disabled={disabled}
              onChange={(val) => {
                if (val === searchRadius) return;
                setSearchRadius(val);
                setInternalTrackResult(null);
              }}
            />

            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {MATCH_METRIC_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  data-tracking-metric={opt.id}
                  aria-pressed={matchMetric === opt.id}
                  title={opt.description}
                  onClick={() => {
                    if (matchMetric === opt.id) return;
                    setMatchMetric(opt.id);
                    setInternalTrackResult(null);
                  }}
                  className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                    matchMetric === opt.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              <button
                type="button"
                disabled={disabled}
                data-testid="tracking-subpixel-toggle"
                aria-pressed={subpixelRefinement}
                onClick={() => {
                  setSubpixelRefinement((prev) => !prev);
                  setInternalTrackResult(null);
                }}
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                  subpixelRefinement
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                }`}
              >
                サブピクセル補間
              </button>
            </div>
          </div>

          {/* Real-Video Backend Motion Track Analysis CTA */}
          {onAnalyzeRealMotionTrack ? (
            <button
              type="button"
              disabled={disabled || analyzing}
              data-testid="tracking-analyze-real-button"
              onClick={() => {
                void onAnalyzeRealMotionTrack({
                  region: activeRegion,
                  searchRadius,
                  attachment: activeAttachment,
                });
              }}
              className="flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[rgba(75,141,248,0.24)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Crosshair className="h-3 w-3 shrink-0" strokeWidth={2} />
              <span>{analyzing ? "実映像を解析中..." : "実映像から被写体追従を解析"}</span>
            </button>
          ) : null}

          {/* Track Transport Buttons (Backward / Bidirectional / Forward) */}
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-run-backward"
              onClick={() => handleRunTrack("backward")}
              className="flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <SkipBack
                className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]"
                strokeWidth={2}
              />
              逆方向追跡
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-run-bidirectional"
              onClick={() => handleRunTrack("bidirectional")}
              className="flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ArrowLeftRight
                className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]"
                strokeWidth={2}
              />
              双方向追跡
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-run-forward"
              onClick={() => handleRunTrack("forward")}
              className="flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-1.5 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[rgba(75,141,248,0.24)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <SkipForward
                className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]"
                strokeWidth={2}
              />
              順方向追跡
            </button>
          </div>

          {/* Follow Target Selector (Caption / Mosaic-Blur / Sticker-Image) */}
          <div
            data-testid="tracking-follow-target-section"
            className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
          >
            <div className="flex flex-col gap-0.5">
              <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                追従対象
              </span>
              <p className="m-0 text-[10px] leading-snug text-[var(--text-secondary)]">
                {FOLLOW_TARGET_DEFAULTS[activeAttachment.targetKind].description}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-1">
              {FOLLOW_TARGET_OPTIONS.map((opt) => {
                const selected = activeAttachment.targetKind === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-follow-target={opt.id}
                    aria-pressed={selected}
                    title={opt.label}
                    onClick={() => handleSelectFollowTarget(opt.id)}
                    className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {renderFollowTargetIcon(opt.id)}
                    <span>{opt.shortLabel}</span>
                  </button>
                );
              })}
            </div>

            {activeAttachment.targetKind !== "mosaic_blur" &&
            availableTargetClips &&
            availableTargetClips.length > 0 ? (
              <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>追従させるオーバーレイクリップ</span>
                <select
                  data-testid="tracking-target-clip-select"
                  aria-label="追従させるオーバーレイクリップ"
                  disabled={disabled}
                  value={activeAttachment.targetClipId ?? ""}
                  onChange={(e) =>
                    updateAttachment({
                      targetClipId: e.target.value ? e.target.value : null,
                    })
                  }
                  className="h-[26px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none"
                >
                  <option value="">（なし / キーフレーム焼き付けのみ）</option>
                  {availableTargetClips.map((item) => (
                    <option key={item.id} value={item.id}>
                      [{item.trackId.toUpperCase()}] {item.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <div className="flex flex-col gap-0.5">
              <PrecisionSlider
                label="横オフセット (X)"
                value={activeAttachment.offsetX}
                min={-300}
                max={300}
                step={1}
                defaultValue={FOLLOW_TARGET_DEFAULTS[activeAttachment.targetKind].defaultOffsetX}
                bipolar
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateAttachment({ offsetX: val })}
              />
              <PrecisionSlider
                label="縦オフセット (Y)"
                value={activeAttachment.offsetY}
                min={-300}
                max={300}
                step={1}
                defaultValue={FOLLOW_TARGET_DEFAULTS[activeAttachment.targetKind].defaultOffsetY}
                bipolar
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => updateAttachment({ offsetY: val })}
              />
            </div>

            {activeAttachment.targetKind === "mosaic_blur" ? (
              <div className="flex flex-col gap-0.5">
                <PrecisionSlider
                  label="モザイク粒度"
                  value={activeAttachment.mosaicBlockPx}
                  min={4}
                  max={48}
                  step={1}
                  defaultValue={12}
                  precision={0}
                  unit="px"
                  disabled={disabled}
                  onChange={(val) => updateAttachment({ mosaicBlockPx: val })}
                />
                <PrecisionSlider
                  label="マスク余白倍率"
                  value={activeAttachment.scaleMultiplier}
                  min={0.5}
                  max={2.5}
                  step={0.05}
                  defaultValue={1.15}
                  precision={2}
                  unit="x"
                  disabled={disabled}
                  onChange={(val) => updateAttachment({ scaleMultiplier: val })}
                />
              </div>
            ) : null}
          </div>

          {/* Partial-Interval Manual Override Section (Non-destructive over base auto-track) */}
          <div
            data-testid="tracking-manual-overrides-section"
            className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                <SlidersHorizontal
                  className="h-3 w-3 shrink-0 text-[var(--accent-focus)]"
                  strokeWidth={1.75}
                />
                部分区間の手動補正
              </span>
              <span
                data-testid="tracking-override-count-badge"
                className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-timecode text-[10px] text-[var(--text-secondary)]"
              >
                {activeManualOverrides.filter((ov) => ov.enabled).length} /{" "}
                {activeManualOverrides.length} 区間有効
              </span>
            </div>
            <p className="m-0 text-[10px] leading-snug text-[var(--text-secondary)]">
              自動追跡の元軌跡を保ったまま、隠れて外れた区間だけ位置補正を重ねます。補正を解除すれば再追跡なしで元に戻ります。
            </p>

            {/* Draft interval builder */}
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>開始時刻 (ms)</span>
                <input
                  type="number"
                  min={0}
                  max={Math.round(trackDurationMs)}
                  step={50}
                  disabled={disabled}
                  data-testid="tracking-override-start-input"
                  value={draftOverrideStartMs}
                  onFocus={() => {
                    draftStartOriginRef.current = draftOverrideStartMs;
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e)) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setDraftOverrideStartMs(draftStartOriginRef.current);
                      e.currentTarget.blur();
                    }
                  }}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isFinite(val)) setDraftOverrideStartMs(Math.max(0, val));
                  }}
                  className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>終了時刻 (ms)</span>
                <input
                  type="number"
                  min={0}
                  max={Math.round(trackDurationMs)}
                  step={50}
                  disabled={disabled}
                  data-testid="tracking-override-end-input"
                  value={draftOverrideEndMs}
                  onFocus={() => {
                    draftEndOriginRef.current = draftOverrideEndMs;
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e)) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setDraftOverrideEndMs(draftEndOriginRef.current);
                      e.currentTarget.blur();
                    }
                  }}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isFinite(val)) setDraftOverrideEndMs(Math.max(0, val));
                  }}
                  className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={disabled}
                data-override-mode="relative_offset"
                aria-pressed={draftOverrideMode === "relative_offset"}
                onClick={() => setDraftOverrideMode("relative_offset")}
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  draftOverrideMode === "relative_offset"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                相対オフセット
              </button>
              <button
                type="button"
                disabled={disabled}
                data-override-mode="absolute_offset"
                aria-pressed={draftOverrideMode === "absolute_offset"}
                onClick={() => setDraftOverrideMode("absolute_offset")}
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  draftOverrideMode === "absolute_offset"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                絶対変位指定
              </button>
            </div>

            <div className="flex flex-col gap-0.5">
              <PrecisionSlider
                label="区間補正 X"
                value={draftOverrideOffsetX}
                min={-400}
                max={400}
                step={1}
                defaultValue={0}
                bipolar
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => setDraftOverrideOffsetX(val)}
              />
              <PrecisionSlider
                label="区間補正 Y"
                value={draftOverrideOffsetY}
                min={-400}
                max={400}
                step={1}
                defaultValue={0}
                bipolar
                precision={0}
                unit="px"
                disabled={disabled}
                onChange={(val) => setDraftOverrideOffsetY(val)}
              />
              <PrecisionSlider
                label="境界フェザー"
                value={draftOverrideFeatherMs}
                min={0}
                max={500}
                step={10}
                defaultValue={0}
                precision={0}
                unit="ms"
                disabled={disabled}
                onChange={(val) => setDraftOverrideFeatherMs(val)}
              />
            </div>

            <button
              type="button"
              disabled={disabled}
              data-testid="tracking-add-override-button"
              onClick={handleAddManualOverride}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-focus)]/25 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Plus className="h-3 w-3 shrink-0" strokeWidth={2} />
              <span>この区間の手動補正を追加</span>
            </button>

            {activeManualOverrides.length > 0 ? (
              <div data-testid="tracking-override-list" className="flex flex-col gap-1.5 pt-0.5">
                {activeManualOverrides.map((ov) => (
                  <div
                    key={ov.id}
                    data-override-id={ov.id}
                    className={`flex flex-col gap-1 rounded-[2px] border p-1.5 ${
                      ov.enabled
                        ? "border-[var(--accent-focus)]/60 bg-[var(--bg-surface)]"
                        : "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-timecode text-[10px] font-medium text-[var(--text-primary)]">
                        {(ov.startMs / 1000).toFixed(2)}s–{(ov.endMs / 1000).toFixed(2)}s ·{" "}
                        {ov.mode === "absolute_offset" ? "絶対" : "相対"}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={disabled}
                          data-testid={`tracking-override-toggle-${ov.id}`}
                          aria-pressed={ov.enabled}
                          title={ov.enabled ? "この補正区間を一時無効化" : "この補正区間を有効化"}
                          onClick={() =>
                            handleUpdateManualOverride(ov.id, { enabled: !ov.enabled })
                          }
                          className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex h-5 items-center gap-0.5 rounded-[2px] border px-1 text-[10px] font-medium ${
                            ov.enabled
                              ? "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
                              : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {ov.enabled ? (
                            <Eye className="h-2.5 w-2.5" strokeWidth={2} />
                          ) : (
                            <EyeOff className="h-2.5 w-2.5" strokeWidth={2} />
                          )}
                          <span>{ov.enabled ? "ON" : "OFF"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          data-testid={`tracking-override-delete-${ov.id}`}
                          aria-label={`手動補正区間 ${(ov.startMs / 1000).toFixed(2)}秒〜${(ov.endMs / 1000).toFixed(2)}秒 を削除`}
                          onClick={() => handleRemoveManualOverride(ov.id)}
                          className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          <Trash2 className="h-2.5 w-2.5" strokeWidth={2} />
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <PrecisionSlider
                        label="補正 X"
                        value={ov.offsetX}
                        min={-400}
                        max={400}
                        step={1}
                        defaultValue={0}
                        bipolar
                        precision={0}
                        unit="px"
                        disabled={disabled || !ov.enabled}
                        onChange={(val) => handleUpdateManualOverride(ov.id, { offsetX: val })}
                      />
                      <PrecisionSlider
                        label="補正 Y"
                        value={ov.offsetY}
                        min={-400}
                        max={400}
                        step={1}
                        defaultValue={0}
                        bipolar
                        precision={0}
                        unit="px"
                        disabled={disabled || !ov.enabled}
                        onChange={(val) => handleUpdateManualOverride(ov.id, { offsetY: val })}
                      />
                    </div>
                  </div>
                ))}

                <button
                  type="button"
                  disabled={disabled}
                  data-testid="tracking-clear-overrides-button"
                  onClick={handleClearManualOverrides}
                  className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <RotateCcw className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  <span>補正をすべて解除（元の追跡軌跡へ戻す）</span>
                </button>
              </div>
            ) : null}
          </div>

          {/* Confidence Graph SVG */}
          <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px]">
              <span className="whitespace-nowrap font-medium text-[var(--text-secondary)]">
                トラッキング信頼度グラフ
              </span>
              <span className="whitespace-nowrap font-timecode text-[10px] text-[var(--status-ok)]">
                平均 {(trackResult.averageConfidence * 100).toFixed(1)}% ·{" "}
                {trackResult.points.length}F
              </span>
            </div>

            <svg
              data-testid="tracking-confidence-graph"
              viewBox="0 0 240 74"
              role="img"
              aria-label="フレーム別トラッキング信頼度グラフ"
              className="h-[74px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
            >
              {/* Grid lines (100%, 50%, 35% threshold) */}
              <line x1="10" y1="8" x2="230" y2="8" stroke="var(--border-default)" strokeWidth="1" />
              <line
                x1="10"
                y1="37"
                x2="230"
                y2="37"
                stroke="var(--border-default)"
                strokeWidth="1"
              />
              <line
                x1="10"
                y1="45.7"
                x2="230"
                y2="45.7"
                stroke="var(--status-warn)"
                strokeDasharray="3 3"
                strokeWidth="1"
                opacity="0.8"
              />
              <line
                x1="10"
                y1="66"
                x2="230"
                y2="66"
                stroke="var(--border-default)"
                strokeWidth="1"
              />

              {overrideBands.map((band) => (
                <rect
                  key={band.id}
                  data-testid="tracking-override-band"
                  x={band.x}
                  y={8}
                  width={band.width}
                  height={58}
                  fill="var(--accent-tint)"
                  stroke="var(--accent-focus)"
                  strokeWidth="0.75"
                />
              ))}

              {confidenceGraph.areaPath ? (
                <path d={confidenceGraph.areaPath} fill="var(--tone-emerald-bg)" />
              ) : null}
              {confidenceGraph.linePath ? (
                <path
                  d={confidenceGraph.linePath}
                  fill="none"
                  stroke="var(--status-ok)"
                  strokeWidth="1.75"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ) : null}

              {confidenceGraph.points.map((pt) => (
                <circle
                  key={pt.frameIndex}
                  cx={pt.x}
                  cy={pt.y}
                  r={pt.lost ? 3 : 2}
                  fill={pt.lost ? "var(--status-danger)" : "var(--status-ok)"}
                />
              ))}
            </svg>

            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-secondary)] font-timecode">
              <span className="whitespace-nowrap">
                累積移動: ΔX {lastTrackPoint ? lastTrackPoint.dx.toFixed(1) : "0.0"}px / ΔY{" "}
                {lastTrackPoint ? lastTrackPoint.dy.toFixed(1) : "0.0"}px
              </span>
              <span className="whitespace-nowrap">ロスト: {trackResult.lostFrameCount}F</span>
            </div>
          </div>

          {/* Bake to Timeline Keyframes CTA */}
          <button
            type="button"
            disabled={disabled || trackResult.points.length === 0}
            data-testid="tracking-bake-keyframes-button"
            onClick={handleBakeKeyframes}
            className="flex items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 disabled:hover:brightness-100"
          >
            <KeyRound className="h-3.5 w-3.5" strokeWidth={2} />
            <span>キーフレームへ焼き付け</span>
            {lastBakedCount !== null ? (
              <span
                data-testid="tracking-baked-badge"
                className="ml-1 inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]"
              >
                <CheckCircle2 className="h-2.5 w-2.5 text-[var(--status-ok)]" strokeWidth={2} />
                {lastBakedCount}KF 適用済
              </span>
            ) : null}
          </button>
        </div>
      ) : (
        <div data-testid="stabilization-tab-content" className="flex flex-col gap-2.5">
          {/* Real-Video Backend Stabilization Analysis CTA */}
          {onAnalyzeRealStabilization ? (
            <button
              type="button"
              disabled={disabled || analyzing}
              data-testid="stab-analyze-real-button"
              onClick={() => {
                void onAnalyzeRealStabilization(activeStabConfig);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 disabled:hover:brightness-100"
            >
              <Activity className="h-3.5 w-3.5" strokeWidth={2} />
              <span>{analyzing ? "実映像を解析中..." : "実映像を解析して手ブレ補正"}</span>
            </button>
          ) : null}
          {/* Stabilization Mode Selector (Perspective / Translation / Camera Lock) */}
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">補正モード</span>
            <div className="grid grid-cols-3 gap-1">
              {STABILIZATION_MODE_OPTIONS.map((opt) => {
                const selected = activeStabConfig.mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-stab-mode={opt.id}
                    aria-pressed={selected}
                    title={opt.description}
                    onClick={() =>
                      updateStabilization(
                        {
                          mode: opt.id,
                          cameraLock: opt.id === "camera_lock",
                        },
                        true,
                      )
                    }
                    className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
          {/* Smoothing Controls & Auto-Crop Toggles */}
          <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                平滑化アルゴリズム
              </span>
              <div className="flex items-center gap-1">
                {KERNEL_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-stab-kernel={opt.id}
                    aria-pressed={activeStabConfig.smoothingKernel === opt.id}
                    onClick={() => updateStabilization({ smoothingKernel: opt.id }, true)}
                    className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      activeStabConfig.smoothingKernel === opt.id
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <PrecisionSlider
              label="平滑化強度"
              value={activeStabConfig.strength}
              min={0}
              max={100}
              step={1}
              defaultValue={65}
              precision={0}
              unit="%"
              disabled={disabled}
              onChange={(val) => updateStabilization({ strength: val })}
              onCommit={(val) => updateStabilization({ strength: val }, true)}
            />

            <PrecisionSlider
              label="自動拡大ズーム上限"
              value={activeStabConfig.maxZoom}
              min={1.0}
              max={2.0}
              step={0.01}
              defaultValue={1.25}
              precision={2}
              unit="x"
              disabled={disabled}
              onChange={(val) => updateStabilization({ maxZoom: val })}
              onCommit={(val) => updateStabilization({ maxZoom: val }, true)}
            />

            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="stab-camera-lock-toggle"
                aria-pressed={activeStabConfig.cameraLock}
                onClick={() =>
                  updateStabilization(
                    {
                      cameraLock: !activeStabConfig.cameraLock,
                      mode: !activeStabConfig.cameraLock
                        ? "camera_lock"
                        : activeStabConfig.mode === "camera_lock"
                          ? "perspective"
                          : activeStabConfig.mode,
                    },
                    true,
                  )
                }
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  activeStabConfig.cameraLock
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Lock className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                カメラロック
              </button>

              <button
                type="button"
                disabled={disabled}
                data-testid="stab-auto-crop-toggle"
                aria-pressed={activeStabConfig.autoCrop}
                onClick={() => updateStabilization({ autoCrop: !activeStabConfig.autoCrop }, true)}
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  activeStabConfig.autoCrop
                    ? "border-[var(--status-ok)] bg-[rgba(63,185,122,0.14)] text-[var(--status-ok)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Crop className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                黒縁自動クロップ
              </button>
            </div>
          </div>
          {/* Stabilization Reduction Preview Graph SVG */}
          <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
              <span className="whitespace-nowrap font-medium text-[var(--text-secondary)]">
                ブレ低減プレビューグラフ
              </span>
              <div className="flex items-center gap-2 text-[10px] font-semibold">
                <span className="flex items-center gap-1 whitespace-nowrap text-[var(--tone-amber-fg)]">
                  <span className="inline-block h-0.5 w-2.5 bg-[var(--tone-amber-fg)]" />
                  補正前
                </span>
                <span className="flex items-center gap-1 whitespace-nowrap text-[var(--tone-blue-fg)]">
                  <span className="inline-block h-0.5 w-2.5 bg-[var(--tone-blue-fg)]" />
                  補正後
                </span>
              </div>
            </div>

            <svg
              data-testid="stab-preview-graph"
              viewBox="0 0 240 82"
              role="img"
              aria-label="手ブレ補正前後の軌跡比較グラフ"
              className="h-[82px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
            >
              <line
                x1="10"
                y1={stabilizationGraph.zeroY}
                x2="230"
                y2={stabilizationGraph.zeroY}
                stroke="var(--border-default)"
                strokeWidth="1"
              />
              {stabilizationGraph.rawPath ? (
                <path
                  d={stabilizationGraph.rawPath}
                  fill="none"
                  stroke="var(--tone-amber-fg)"
                  strokeWidth="1.25"
                  strokeDasharray="3 2"
                  opacity="0.9"
                />
              ) : null}
              {stabilizationGraph.smoothPath ? (
                <path
                  d={stabilizationGraph.smoothPath}
                  fill="none"
                  stroke="var(--tone-blue-fg)"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ) : null}
            </svg>

            {/* Telemetry Metrics */}
            <div
              data-testid="stab-metrics-summary"
              className="grid grid-cols-3 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-center"
            >
              <div className="flex flex-col">
                <span className="text-[10px] text-[var(--text-secondary)]">変位分散低減</span>
                <span className="font-timecode text-[11px] font-semibold text-[var(--status-ok)]">
                  -{stabilizationResult.varianceReductionPercent.toFixed(1)}%
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[10px] text-[var(--text-secondary)]">必要ズーム</span>
                <span className="font-timecode inline-flex items-center justify-center gap-0.5 text-[11px] font-semibold text-[var(--text-primary)]">
                  <ZoomIn className="h-2.5 w-2.5 text-[var(--accent-focus)]" strokeWidth={2} />
                  {stabilizationResult.requiredZoom.toFixed(2)}x
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[10px] text-[var(--text-secondary)]">適用ズーム</span>
                <span className="font-timecode text-[11px] font-semibold text-[var(--accent-focus)]">
                  {stabilizationResult.appliedZoom.toFixed(2)}x
                </span>
              </div>
            </div>
          </div>
          {/* FFmpeg vidstab Filter Preview */}
          <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
            <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
              FFmpeg vidstab フィルタ式
            </span>
            <code
              data-testid="stab-ffmpeg-filter"
              className="block break-all rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 font-timecode text-[10px] text-[var(--text-primary)]"
            >
              {stabilizationResult.ffmpegFilterChain}
            </code>
          </div>
        </div>
      )}
    </section>
  );
}
