import {
  AlertTriangle,
  Bone,
  CheckCircle2,
  Columns2,
  Copy,
  FileText,
  Layers,
  Lock,
  Pause,
  Play,
  RotateCcw,
  Save,
  ShieldCheck,
  Shirt,
  SlidersHorizontal,
  SplitSquareHorizontal,
  Square,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  isPrimaryPointerEvent,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  BONE_COSTUME_ORDER,
  BONE_METHOD_META,
  BONE_METHOD_ORDER,
  BONE_MOTION_PRESETS,
  BONE_VERDICT_LABELS,
  type BoneCostumeDefinition,
  type BoneDeformMethod,
  type BoneDeformVisualGeometry,
  type BoneMethodVerdict,
  type BoneMotionPresetId,
  buildBoneEvaluationReport,
  evaluateBoneDeformation,
  type JointAngles,
  type Point2D,
} from "./boneDeformEvalEngine";
import {
  boneDeformEvalActions,
  resolveProjectBoneDeformEval,
  useBoneDeformEvalState,
} from "./boneDeformEvalStore";

function toSvgPolygonPoints(points: readonly Point2D[]): string {
  return points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
}

export interface BoneDeformArmCanvasSvgProps {
  readonly geometry: BoneDeformVisualGeometry;
  readonly costume: BoneCostumeDefinition;
  readonly baseTorsoContour: readonly Point2D[];
  readonly labelJa: string;
  readonly subLabelJa?: string;
  readonly showBoneOverlay: boolean;
  readonly showMeshGrid: boolean;
  readonly showDefectOverlay: boolean;
  readonly compact?: boolean;
  readonly frameless?: boolean;
  readonly testId?: string;
}

/**
 * 切り絵腕モデル（胴体・肩・上腕・ひじ関節・前腕・袖口・手先・骨組み・メッシュ格子・崩れ枠）を
 * 実キャンバス SVG 上へ精密描画する。
 */
export function BoneDeformArmCanvasSvg({
  geometry,
  costume,
  baseTorsoContour,
  labelJa,
  subLabelJa,
  showBoneOverlay,
  showMeshGrid,
  showDefectOverlay,
  compact = false,
  frameless = false,
  testId,
}: BoneDeformArmCanvasSvgProps) {
  const isShortSleeve = costume.style.sleeveCoverageRatio < 0.95;

  return (
    <div
      data-testid={testId}
      className={
        frameless
          ? "relative h-full w-full overflow-hidden bg-[var(--bg-surface)]"
          : "relative overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
      }
    >
      {labelJa.length > 0 && (
        <div className="flex items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)]">
          <span className="truncate">{labelJa}</span>
          {subLabelJa && (
            <span className="shrink-0 truncate font-mono text-[10px] font-normal text-[var(--text-secondary)]">
              {subLabelJa}
            </span>
          )}
        </div>
      )}

      <svg
        viewBox="0 0 280 245"
        className={`block w-full ${compact ? "h-[154px]" : "h-[236px]"}`}
        role="img"
        aria-label={labelJa || BONE_METHOD_META[geometry.method].labelJa}
      >
        {/* 切り絵作業台グリッド（紙面は高視認ニュートラル紙色） */}
        <rect x="0" y="0" width="280" height="245" fill="#f8fafc" />
        {[40, 80, 120, 160, 200, 240].map((gx) => (
          <line
            key={`vx_${gx}`}
            x1={gx}
            y1="0"
            x2={gx}
            y2="245"
            stroke="#e2e8f0"
            strokeWidth="0.7"
          />
        ))}
        {[40, 80, 120, 160, 200].map((gy) => (
          <line
            key={`hy_${gy}`}
            x1="0"
            y1={gy}
            x2="280"
            y2={gy}
            stroke="#e2e8f0"
            strokeWidth="0.7"
          />
        ))}

        {/* 切り絵キャラクター頭部・首・胴体（基準パーツ） */}
        <circle
          cx="90"
          cy="44"
          r="21"
          fill={costume.style.skinFillHex}
          stroke={costume.style.skinStrokeHex}
          strokeWidth="1.6"
        />
        <path
          d="M 69 40 C 71 21, 108 19, 111 40 C 103 33, 80 32, 69 40 Z"
          fill="#2e3448"
          stroke="#1b2030"
          strokeWidth="1.2"
        />
        <rect
          x="83"
          y="63"
          width="14"
          height="14"
          rx="3"
          fill={costume.style.skinFillHex}
          stroke={costume.style.skinStrokeHex}
          strokeWidth="1.3"
        />
        <polygon
          points={toSvgPolygonPoints(baseTorsoContour)}
          fill={costume.style.torsoFillHex}
          stroke={costume.style.torsoStrokeHex}
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <polygon
          points="77,74 103,75 94,95 84,94"
          fill={costume.style.collarFillHex}
          stroke={costume.style.torsoStrokeHex}
          strokeWidth="1.2"
          strokeLinejoin="round"
        />

        {/* 上腕ベース（半袖時は素肌ベースの上に半袖パーツを重ねる） */}
        <polygon
          points={toSvgPolygonPoints(geometry.upperArmPolygon)}
          fill={isShortSleeve ? costume.style.skinFillHex : costume.style.sleeveFillHex}
          stroke={isShortSleeve ? costume.style.skinStrokeHex : costume.style.sleeveStrokeHex}
          strokeWidth="1.8"
          strokeLinejoin="round"
        />

        {/* 前腕パーツ */}
        <polygon
          points={toSvgPolygonPoints(geometry.forearmPolygon)}
          fill={isShortSleeve ? costume.style.skinFillHex : costume.style.sleeveFillHex}
          stroke={isShortSleeve ? costume.style.skinStrokeHex : costume.style.sleeveStrokeHex}
          strokeWidth="1.8"
          strokeLinejoin="round"
        />

        {/* 関節ブリッジ（ボーン変形・重み付きメッシュ変形のみ滑らかに接続） */}
        {geometry.jointBridgePolygon.length > 0 && (
          <polygon
            points={toSvgPolygonPoints(geometry.jointBridgePolygon)}
            fill={isShortSleeve ? costume.style.skinFillHex : costume.style.sleeveFillHex}
            stroke={isShortSleeve ? costume.style.skinStrokeHex : costume.style.sleeveStrokeHex}
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        )}

        {/* 半袖の上腕袖カバー */}
        {isShortSleeve && (
          <polygon
            points={toSvgPolygonPoints(geometry.forearmSleevePolygon)}
            fill={costume.style.sleeveFillHex}
            stroke={costume.style.sleeveStrokeHex}
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
        )}

        {/* 袖口・カフス */}
        <polygon
          points={toSvgPolygonPoints(geometry.cuffPolygon)}
          fill={costume.style.cuffFillHex}
          stroke={costume.style.cuffStrokeHex}
          strokeWidth="1.4"
          strokeLinejoin="round"
        />

        {/* 手のひら・指先パーツ */}
        <polygon
          points={toSvgPolygonPoints(geometry.handPolygon)}
          fill={costume.style.skinFillHex}
          stroke={costume.style.skinStrokeHex}
          strokeWidth="1.6"
          strokeLinejoin="round"
        />

        {/* 重み付きメッシュ格子表示 */}
        {showMeshGrid && (
          <g opacity={geometry.method === "weighted_mesh" ? 0.85 : 0.45}>
            {geometry.meshRings.map((ring) => {
              const pts = toSvgPolygonPoints(ring);
              return (
                <polyline
                  key={pts}
                  points={pts}
                  fill="none"
                  stroke={geometry.method === "weighted_mesh" ? "#0284c7" : "#64748b"}
                  strokeWidth="0.9"
                  strokeDasharray={geometry.method === "weighted_mesh" ? undefined : "2 2"}
                />
              );
            })}
            {[0, 1, 2].map((colIdx) => (
              <polyline
                key={`col_${colIdx}`}
                points={toSvgPolygonPoints(geometry.meshRings.map((ring) => ring[colIdx]))}
                fill="none"
                stroke={geometry.method === "weighted_mesh" ? "#0284c7" : "#64748b"}
                strokeWidth="0.9"
              />
            ))}
          </g>
        )}

        {/* 骨組み（肩・ひじ・手首の支点とボーン軸） */}
        {showBoneOverlay && (
          <g>
            <line
              x1={geometry.shoulder.x}
              y1={geometry.shoulder.y}
              x2={geometry.elbow.x}
              y2={geometry.elbow.y}
              stroke="#ea580c"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <line
              x1={geometry.elbow.x}
              y1={geometry.elbow.y}
              x2={geometry.wrist.x}
              y2={geometry.wrist.y}
              stroke="#ea580c"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <line
              x1={geometry.wrist.x}
              y1={geometry.wrist.y}
              x2={geometry.fingertips.x}
              y2={geometry.fingertips.y}
              stroke="#f97316"
              strokeWidth="1.6"
              strokeDasharray="3 2"
            />
            {[
              { id: "shoulder", pt: geometry.shoulder, r: 4.5, fill: "#1d4ed8" },
              { id: "elbow", pt: geometry.elbow, r: 4.2, fill: "#ea580c" },
              { id: "wrist", pt: geometry.wrist, r: 3.6, fill: "#059669" },
            ].map((joint) => (
              <circle
                key={joint.id}
                cx={joint.pt.x}
                cy={joint.pt.y}
                r={joint.r}
                fill={joint.fill}
                stroke="#ffffff"
                strokeWidth="1.5"
              />
            ))}
          </g>
        )}

        {/* 輪郭の隙間・不自然な伸び・袖つぶれの自動検出ハイライト（重なり防止の固定レーン配置＋リーダー線） */}
        {showDefectOverlay &&
          geometry.defects.map((defect) => {
            const strokeColor = defect.severity === "error" ? "#dc2626" : "#d97706";
            const fillColor =
              defect.severity === "error" ? "rgba(220, 38, 38, 0.14)" : "rgba(217, 119, 6, 0.16)";
            const tagPos =
              defect.kind === "unnatural_stretch"
                ? { x: 186, y: 12 }
                : defect.kind === "sleeve_crush"
                  ? { x: 186, y: 34 }
                  : { x: 176, y: 196 };
            const targetCenterX = defect.region.x + defect.region.w / 2;
            const targetCenterY = defect.region.y + defect.region.h / 2;
            const anchorX = tagPos.x;
            const anchorY = tagPos.y + 8;
            return (
              <g key={`${defect.kind}_${defect.value}`}>
                <rect
                  x={defect.region.x}
                  y={defect.region.y}
                  width={defect.region.w}
                  height={defect.region.h}
                  rx="4"
                  fill={fillColor}
                  stroke={strokeColor}
                  strokeWidth="1.8"
                  strokeDasharray="4 2"
                />
                <line
                  x1={anchorX}
                  y1={anchorY}
                  x2={targetCenterX}
                  y2={targetCenterY}
                  stroke={strokeColor}
                  strokeWidth="1.1"
                  strokeDasharray="2 2"
                />
                <rect x={tagPos.x} y={tagPos.y} width="84" height="16" rx="3" fill={strokeColor} />
                <text
                  x={tagPos.x + 6}
                  y={tagPos.y + 11.5}
                  fill="#ffffff"
                  fontSize="9.2"
                  fontWeight="700"
                >
                  {defect.labelJa}
                </text>
              </g>
            );
          })}
      </svg>

      {/* 下部メトリクス帯 */}
      {!frameless && (
        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
          <span>
            隙間:{" "}
            <strong
              className={
                geometry.contourGapPx >= 4
                  ? "font-mono text-[var(--btn-danger-fg)]"
                  : "font-mono text-[var(--status-ok)]"
              }
            >
              {geometry.contourGapPx}px
            </strong>
          </span>
          <span>
            伸び:{" "}
            <strong
              className={
                geometry.unnaturalStretchPercent >= 10
                  ? "font-mono text-[var(--status-warn)]"
                  : "font-mono text-[var(--status-ok)]"
              }
            >
              {geometry.unnaturalStretchPercent}%
            </strong>
          </span>
          <span>
            袖つぶれ:{" "}
            <strong
              className={
                geometry.sleeveCrushPercent >= 12
                  ? "font-mono text-[var(--btn-danger-fg)]"
                  : "font-mono text-[var(--status-ok)]"
              }
            >
              {geometry.sleeveCrushPercent}%
            </strong>
          </span>
          <span>
            復帰一致:{" "}
            <strong className="font-mono text-[var(--text-primary)]">
              {geometry.restRestoreMatchPercent}%
            </strong>
          </span>
        </div>
      )}
    </div>
  );
}

interface BoneSplitCompareStageProps {
  readonly baseGeometry: BoneDeformVisualGeometry;
  readonly targetGeometry: BoneDeformVisualGeometry;
  readonly costume: BoneCostumeDefinition;
  readonly baseTorsoContour: readonly Point2D[];
  readonly splitPercent: number;
  readonly showBoneOverlay: boolean;
  readonly showMeshGrid: boolean;
  readonly showDefectOverlay: boolean;
}

function BoneSplitCompareStage({
  baseGeometry,
  targetGeometry,
  costume,
  baseTorsoContour,
  splitPercent,
  showBoneOverlay,
  showMeshGrid,
  showDefectOverlay,
}: BoneSplitCompareStageProps) {
  const targetLabel = BONE_METHOD_META[targetGeometry.method].labelJa;
  return (
    <div
      data-testid="bone-deform-split-stage"
      className="relative overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1 text-[10px] font-semibold text-[var(--text-primary)]">
        <span>左: 親子連動（基準） ({splitPercent}%)</span>
        <span>
          右: {targetLabel} ({100 - splitPercent}%)
        </span>
      </div>
      <div className="relative h-[236px] w-full">
        <div className="absolute inset-0">
          <BoneDeformArmCanvasSvg
            geometry={targetGeometry}
            costume={costume}
            baseTorsoContour={baseTorsoContour}
            labelJa=""
            showBoneOverlay={showBoneOverlay}
            showMeshGrid={showMeshGrid}
            showDefectOverlay={showDefectOverlay}
            frameless
          />
        </div>
        <div
          className="absolute inset-0 overflow-hidden"
          style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
        >
          <BoneDeformArmCanvasSvg
            geometry={baseGeometry}
            costume={costume}
            baseTorsoContour={baseTorsoContour}
            labelJa=""
            showBoneOverlay={showBoneOverlay}
            showMeshGrid={showMeshGrid}
            showDefectOverlay={showDefectOverlay}
            frameless
          />
        </div>
        <div
          className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[var(--accent-focus)]"
          style={{ left: `${splitPercent}%` }}
        />
      </div>
    </div>
  );
}

export interface BoneDeformEvalStudioModalProps {
  readonly open: boolean;
  readonly projectId: string | null;
  readonly onClose: () => void;
}

type BoneStudioRightTab = "poses" | "costumes" | "evaluation";

function verdictToneClass(verdict: BoneMethodVerdict): string {
  if (verdict === "adopt_recommended") {
    return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
  }
  if (verdict === "adopt_conditional") {
    return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
  }
  return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
}

/**
 * 切り絵の制作者向け 広画面・ボーン＆重み付きメッシュ変形 比較評価スタジオ（Issue #501）。
 */
export function BoneDeformEvalStudioModal({
  open,
  projectId,
  onClose,
}: BoneDeformEvalStudioModalProps) {
  const storeState = useBoneDeformEvalState();
  const projectState = resolveProjectBoneDeformEval(storeState, projectId);
  const [rightTab, setRightTab] = useState<BoneStudioRightTab>("poses");
  const [newPoseName, setNewPoseName] = useState("高く手を振る姿勢");
  const [newPoseNote, setNewPoseNote] = useState("腕上げ時の輪郭・袖維持を確認する採用姿勢");
  const [selectedPoseId, setSelectedPoseId] = useState<string>(
    projectState.savedPoses[0]?.poseId ?? "",
  );
  const [copiedReport, setCopiedReport] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const sliderDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: cancelSliderDrag, isKeyDragging } = sliderDrafts;

  const effectiveSelectedPoseId = useMemo(() => {
    if (projectState.savedPoses.some((p) => p.poseId === selectedPoseId)) {
      return selectedPoseId;
    }
    return projectState.savedPoses[0]?.poseId ?? "";
  }, [projectState.savedPoses, selectedPoseId]);

  const activeCostume = projectState.costumeCatalog[projectState.activeCostumeId];
  const activeScene = projectState.scenes[projectState.activeSceneIndex] ?? projectState.scenes[0];
  const activeCostumeSlot = projectState.costumeSlots[projectState.activeCostumeId];

  const liveAnglesWithDraft = useMemo<JointAngles>(
    () => ({
      shoulderDeg: sliderDrafts.getValue("joint.shoulderDeg", projectState.liveAngles.shoulderDeg),
      elbowDeg: sliderDrafts.getValue("joint.elbowDeg", projectState.liveAngles.elbowDeg),
      wristDeg: sliderDrafts.getValue("joint.wristDeg", projectState.liveAngles.wristDeg),
    }),
    [projectState.liveAngles, sliderDrafts],
  );
  const displaySplitPercent = sliderDrafts.getValue("splitPercent", projectState.splitPercent);
  const displaySceneElbow = activeScene
    ? sliderDrafts.getValue(
        `scene.${projectState.activeSceneIndex}.elbow`,
        activeScene.angles.elbowDeg,
      )
    : 0;
  const displaySceneSleeve = activeScene
    ? sliderDrafts.getValue(
        `scene.${projectState.activeSceneIndex}.sleeve`,
        Math.round(activeScene.sleeveCorrection * 100),
      )
    : 0;
  const displayCostumePivotX = sliderDrafts.getValue(
    `costume.${projectState.activeCostumeId}.pivotX`,
    activeCostumeSlot.trialPivotOffsetX,
  );
  const displayCostumeSleeve = sliderDrafts.getValue(
    `costume.${projectState.activeCostumeId}.sleeve`,
    Math.round(activeCostumeSlot.sleeveCorrection * 100),
  );

  const geometriesByMethod = useMemo(() => {
    const map: Record<BoneDeformMethod, BoneDeformVisualGeometry> = {
      parent_child: evaluateBoneDeformation("parent_child", activeCostume, liveAnglesWithDraft),
      bone: evaluateBoneDeformation("bone", activeCostume, liveAnglesWithDraft),
      weighted_mesh: evaluateBoneDeformation("weighted_mesh", activeCostume, liveAnglesWithDraft),
    };
    return map;
  }, [activeCostume, liveAnglesWithDraft]);

  const baseCostumeGeometry = useMemo(
    () =>
      evaluateBoneDeformation(
        projectState.activeMethod,
        projectState.costumeCatalog.standard_jacket,
        projectState.costumeSlots.standard_jacket.angles,
      ),
    [
      projectState.activeMethod,
      projectState.costumeCatalog.standard_jacket,
      projectState.costumeSlots.standard_jacket.angles,
    ],
  );

  const activeCostumeComparisonGeometry = useMemo(
    () =>
      evaluateBoneDeformation(projectState.activeMethod, activeCostume, activeCostumeSlot.angles, {
        pivotOffsetX: displayCostumePivotX,
        pivotOffsetY: activeCostumeSlot.trialPivotOffsetY,
        sleeveCorrection: displayCostumeSleeve / 100,
      }),
    [
      projectState.activeMethod,
      activeCostume,
      activeCostumeSlot,
      displayCostumePivotX,
      displayCostumeSleeve,
    ],
  );

  const report = useMemo(() => buildBoneEvaluationReport(projectState), [projectState]);
  const displayReuseCount = sliderDrafts.getValue("eval.reuseCount", report.effectiveReuseCount);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const backdropMouseDownRef = useRef(false);
  const backdropPointerIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      backdropMouseDownRef.current = false;
      backdropPointerIdRef.current = null;
      cancelSliderDrag();
      boneDeformEvalActions.setPlayingMotionLoop(false);
      return;
    }
    const clearBackdrop = () => {
      backdropMouseDownRef.current = false;
      backdropPointerIdRef.current = null;
    };
    const handleWinPointerEnd = (event: PointerEvent) => {
      if (backdropPointerIdRef.current === event.pointerId) {
        clearBackdrop();
      }
    };
    window.addEventListener("blur", clearBackdrop);
    window.addEventListener("pointerup", handleWinPointerEnd);
    window.addEventListener("pointercancel", handleWinPointerEnd);
    return () => {
      window.removeEventListener("blur", clearBackdrop);
      window.removeEventListener("pointerup", handleWinPointerEnd);
      window.removeEventListener("pointercancel", handleWinPointerEnd);
      clearBackdrop();
    };
  }, [cancelSliderDrag, open]);

  // タブ・対象切替時は未確定スライダードラッグを破棄
  const prevScopeRef = useRef({
    rightTab,
    projectId,
    sceneIndex: projectState.activeSceneIndex,
    costumeId: projectState.activeCostumeId,
  });
  useEffect(() => {
    const prev = prevScopeRef.current;
    if (
      prev.rightTab !== rightTab ||
      prev.projectId !== projectId ||
      prev.sceneIndex !== projectState.activeSceneIndex ||
      prev.costumeId !== projectState.activeCostumeId
    ) {
      prevScopeRef.current = {
        rightTab,
        projectId,
        sceneIndex: projectState.activeSceneIndex,
        costumeId: projectState.activeCostumeId,
      };
      cancelSliderDrag();
    }
  }, [
    cancelSliderDrag,
    projectId,
    projectState.activeCostumeId,
    projectState.activeSceneIndex,
    rightTab,
  ]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      boneDeformEvalActions.setPlayingMotionLoop(false);
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    if (!open || !storeState.playingMotionLoop) return;
    const sequence: readonly BoneMotionPresetId[] = ["rest", "extend", "bend"];
    let step = sequence.indexOf(
      projectState.activeMotionPreset === "custom" ? "bend" : projectState.activeMotionPreset,
    );
    const timer = window.setInterval(() => {
      // 関節スライダードラッグ中は往復自動切替をスキップして仮表示と復元を保護する
      if (
        isKeyDragging("joint.shoulderDeg") ||
        isKeyDragging("joint.elbowDeg") ||
        isKeyDragging("joint.wristDeg")
      ) {
        return;
      }
      step = (step + 1) % sequence.length;
      boneDeformEvalActions.applyMotionPreset(sequence[step], projectId);
    }, 950);
    return () => window.clearInterval(timer);
  }, [
    isKeyDragging,
    open,
    storeState.playingMotionLoop,
    projectId,
    projectState.activeMotionPreset,
  ]);

  if (!open) return null;

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(report.formattedMarkdownJa);
      setCopiedReport(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedReport(false);
      }, 1800);
    } catch {
      setCopiedReport(false);
    }
  };

  const handleSavePose = () => {
    const res = boneDeformEvalActions.saveCurrentPose(newPoseName, newPoseNote, projectId);
    if (res.ok) {
      const latest = res.state.savedPoses[res.state.savedPoses.length - 1];
      if (latest) setSelectedPoseId(latest.poseId);
    }
  };

  const jointSliders: ReadonlyArray<{
    key: keyof JointAngles;
    labelJa: string;
    min: number;
    max: number;
  }> = [
    { key: "shoulderDeg", labelJa: "肩の角度", min: -115, max: 35 },
    { key: "elbowDeg", labelJa: "ひじの角度", min: -135, max: 10 },
    { key: "wristDeg", labelJa: "手首の角度", min: -60, max: 45 },
  ];

  return (
    <div
      data-testid="bone-deform-eval-studio-modal"
      role="dialog"
      aria-modal="true"
      aria-label="切り絵ボーン・重み付きメッシュ変形 比較評価スタジオ"
      onPointerDown={(e) => {
        const isBackdrop = e.button === 0 && e.target === e.currentTarget;
        if (!isBackdrop) {
          backdropMouseDownRef.current = false;
          backdropPointerIdRef.current = null;
          return;
        }
        if (backdropPointerIdRef.current !== null) return;
        backdropMouseDownRef.current = true;
        backdropPointerIdRef.current = e.pointerId;
      }}
      onPointerUp={(e) => {
        const matchesPointer =
          backdropPointerIdRef.current !== null && backdropPointerIdRef.current === e.pointerId;
        const shouldClose =
          matchesPointer &&
          backdropMouseDownRef.current &&
          isPrimaryPointerEvent(e) &&
          e.target === e.currentTarget;
        if (matchesPointer) {
          backdropMouseDownRef.current = false;
          backdropPointerIdRef.current = null;
        }
        if (shouldClose) {
          boneDeformEvalActions.setPlayingMotionLoop(false);
          onCloseRef.current();
        }
      }}
      onPointerCancel={(e) => {
        if (backdropPointerIdRef.current === e.pointerId) {
          backdropMouseDownRef.current = false;
          backdropPointerIdRef.current = null;
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-[1px]"
    >
      <div className="flex max-h-[92vh] w-[96vw] max-w-[1260px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl">
        {/* ヘッダー */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <Bone className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <div className="min-w-0">
              <h2 className="m-0 truncate text-[13px] font-semibold text-[var(--text-primary)]">
                切り絵ボーン・重み付きメッシュ変形 比較評価スタジオ
              </h2>
              <p className="m-0 truncate text-[10.5px] text-[var(--text-secondary)]">
                {projectState.baseArtwork.modelNameJa} ・ 表示衣装: {activeCostume.labelJa}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="bone-local-safe-badge"
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-emerald-fg)]"
            >
              <ShieldCheck className="h-3 w-3 shrink-0" />
              <span>ローカル完結・元絵保護（外部送信 0 件）</span>
            </span>
            <button
              type="button"
              data-testid="bone-studio-close-btn"
              onClick={() => {
                boneDeformEvalActions.setPlayingMotionLoop(false);
                onClose();
              }}
              className="flex h-7 w-7 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              aria-label="閉じる"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 動作検証＆比較表示ツールバー */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-3.5 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
              動作検証:
            </span>
            {BONE_MOTION_PRESETS.map((preset) => {
              const active = projectState.activeMotionPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`bone-motion-preset-${preset.id}`}
                  onClick={() => boneDeformEvalActions.applyMotionPreset(preset.id, projectId)}
                  className={`rounded-[3px] border px-2.5 py-1 text-[10.5px] font-semibold transition-colors ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {preset.labelJa}
                </button>
              );
            })}
            <button
              type="button"
              data-testid="bone-motion-loop-btn"
              onClick={() => boneDeformEvalActions.togglePlayingMotionLoop()}
              className={`flex items-center gap-1 rounded-[3px] border px-2 py-1 text-[10.5px] font-medium ${
                storeState.playingMotionLoop
                  ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {storeState.playingMotionLoop ? (
                <Pause className="h-3 w-3" />
              ) : (
                <Play className="h-3 w-3" />
              )}
              <span>{storeState.playingMotionLoop ? "往復停止" : "3動作を往復確認"}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--text-secondary)]">
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="bone-view-mode-trio"
                onClick={() => boneDeformEvalActions.setCompareViewMode("trio", projectId)}
                className={`flex items-center gap-1 rounded-[3px] border px-2 py-0.5 text-[10px] font-medium ${
                  projectState.compareViewMode === "trio"
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                <Columns2 className="h-3 w-3" />
                <span>3方式並置</span>
              </button>
              <button
                type="button"
                data-testid="bone-view-mode-split"
                onClick={() => boneDeformEvalActions.setCompareViewMode("split", projectId)}
                className={`flex items-center gap-1 rounded-[3px] border px-2 py-0.5 text-[10px] font-medium ${
                  projectState.compareViewMode === "split"
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                <SplitSquareHorizontal className="h-3 w-3" />
                <span>スプリット</span>
              </button>
              <button
                type="button"
                data-testid="bone-view-mode-single"
                onClick={() => boneDeformEvalActions.setCompareViewMode("single", projectId)}
                className={`flex items-center gap-1 rounded-[3px] border px-2 py-0.5 text-[10px] font-medium ${
                  projectState.compareViewMode === "single"
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                <Square className="h-3 w-3" />
                <span>拡大単一</span>
              </button>
            </div>

            <label className="flex cursor-pointer items-center gap-1">
              <input
                type="checkbox"
                checked={projectState.showBoneOverlay}
                onChange={(e) =>
                  boneDeformEvalActions.setOverlayOptions(
                    { showBoneOverlay: e.target.checked },
                    projectId,
                  )
                }
                className="accent-[var(--accent-focus)]"
              />
              <span>骨組み</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1">
              <input
                type="checkbox"
                checked={projectState.showMeshGrid}
                onChange={(e) =>
                  boneDeformEvalActions.setOverlayOptions(
                    { showMeshGrid: e.target.checked },
                    projectId,
                  )
                }
                className="accent-[var(--accent-focus)]"
              />
              <span>メッシュ格子</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1">
              <input
                type="checkbox"
                checked={projectState.showDefectOverlay}
                onChange={(e) =>
                  boneDeformEvalActions.setOverlayOptions(
                    { showDefectOverlay: e.target.checked },
                    projectId,
                  )
                }
                className="accent-[var(--accent-focus)]"
              />
              <span>崩れ枠</span>
            </label>
          </div>
        </div>

        {/* 保護通知バナー */}
        {storeState.lastNotice && (
          <div
            data-testid="bone-studio-notice"
            className={`flex items-center justify-between gap-2 border-b px-3.5 py-1.5 text-[11px] ${
              storeState.lastNotice.tone === "warning"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : storeState.lastNotice.tone === "success"
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
            }`}
          >
            <span className="min-w-0 truncate font-medium">{storeState.lastNotice.messageJa}</span>
            <button
              type="button"
              onClick={() => boneDeformEvalActions.clearNotice()}
              className="shrink-0 rounded-[2px] px-1.5 py-0.5 text-[10px] underline hover:opacity-80"
            >
              閉じる
            </button>
          </div>
        )}

        {/* メイン 2 カラム */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto p-3.5 lg:grid-cols-[minmax(0,1.25fr)_minmax(360px,1fr)]">
          {/* 左カラム: 3方式比較ステージ + 関節角度コントローラ */}
          <div className="flex min-w-0 flex-col gap-2.5">
            {projectState.compareViewMode === "trio" && (
              <div
                data-testid="bone-trio-compare-stage"
                className="grid grid-cols-1 gap-2 sm:grid-cols-3"
              >
                {BONE_METHOD_ORDER.map((method) => {
                  const geom = geometriesByMethod[method];
                  const selected = projectState.activeMethod === method;
                  return (
                    <div
                      key={method}
                      className={`rounded-[5px] ${
                        selected ? "ring-2 ring-[var(--accent-focus)]" : ""
                      }`}
                    >
                      <BoneDeformArmCanvasSvg
                        geometry={geom}
                        costume={activeCostume}
                        baseTorsoContour={projectState.baseArtwork.baseTorsoContour}
                        labelJa={BONE_METHOD_META[method].labelJa}
                        subLabelJa={`崩れ ${geom.remainingDefectCount}件`}
                        showBoneOverlay={projectState.showBoneOverlay}
                        showMeshGrid={projectState.showMeshGrid}
                        showDefectOverlay={projectState.showDefectOverlay}
                        testId={`bone-stage-${method}`}
                      />
                    </div>
                  );
                })}
              </div>
            )}

            {projectState.compareViewMode === "split" && (
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--text-secondary)]">
                  <span>右側の比較方式:</span>
                  <div className="flex items-center gap-1">
                    {(["bone", "weighted_mesh"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => boneDeformEvalActions.setActiveMethod(m, projectId)}
                        className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-medium ${
                          projectState.activeMethod === m
                            ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                        }`}
                      >
                        {BONE_METHOD_META[m].labelJa}
                      </button>
                    ))}
                  </div>
                </div>
                <BoneSplitCompareStage
                  baseGeometry={geometriesByMethod.parent_child}
                  targetGeometry={
                    geometriesByMethod[
                      projectState.activeMethod === "parent_child"
                        ? "weighted_mesh"
                        : projectState.activeMethod
                    ]
                  }
                  costume={activeCostume}
                  baseTorsoContour={projectState.baseArtwork.baseTorsoContour}
                  splitPercent={displaySplitPercent}
                  showBoneOverlay={projectState.showBoneOverlay}
                  showMeshGrid={projectState.showMeshGrid}
                  showDefectOverlay={projectState.showDefectOverlay}
                />
                <label className="flex items-center gap-2 text-[10.5px] text-[var(--text-secondary)]">
                  <span className="shrink-0">ワイプ位置</span>
                  <input
                    type="range"
                    min={10}
                    max={90}
                    step={5}
                    value={displaySplitPercent}
                    {...sliderDrafts.bindRange(
                      "splitPercent",
                      projectState.splitPercent,
                      undefined,
                      (val) => boneDeformEvalActions.setSplitPercent(val, projectId),
                    )}
                    className="w-full accent-[var(--accent-focus)]"
                  />
                  <span className="w-9 shrink-0 text-right font-mono tabular-nums">
                    {displaySplitPercent}%
                  </span>
                </label>
              </div>
            )}

            {projectState.compareViewMode === "single" && (
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  {BONE_METHOD_ORDER.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => boneDeformEvalActions.setActiveMethod(m, projectId)}
                      className={`rounded-[3px] border px-2 py-0.5 text-[10.5px] font-medium ${
                        projectState.activeMethod === m
                          ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {BONE_METHOD_META[m].labelJa}
                    </button>
                  ))}
                </div>
                <BoneDeformArmCanvasSvg
                  geometry={geometriesByMethod[projectState.activeMethod]}
                  costume={activeCostume}
                  baseTorsoContour={projectState.baseArtwork.baseTorsoContour}
                  labelJa={BONE_METHOD_META[projectState.activeMethod].labelJa}
                  subLabelJa={activeCostume.shortLabelJa}
                  showBoneOverlay={projectState.showBoneOverlay}
                  showMeshGrid={projectState.showMeshGrid}
                  showDefectOverlay={projectState.showDefectOverlay}
                  testId="bone-stage-single"
                />
              </div>
            )}

            {/* 肩・ひじ・手首の関節角度操作 */}
            <div className="flex flex-col gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>肩・ひじ・手首の関節操作（リアルタイム3方式比較）</span>
                </span>
                <button
                  type="button"
                  data-testid="bone-reset-angles-btn"
                  onClick={() => boneDeformEvalActions.applyMotionPreset("rest", projectId)}
                  className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>基準姿勢へ戻す</span>
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {jointSliders.map((slider) => (
                  <label
                    key={slider.key}
                    className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]"
                  >
                    <span className="flex items-center justify-between">
                      <span className="font-medium text-[var(--text-primary)]">
                        {slider.labelJa}
                      </span>
                      <span className="font-mono text-[10.5px] font-semibold text-[var(--text-primary)] tabular-nums">
                        {liveAnglesWithDraft[slider.key]}°
                      </span>
                    </span>
                    <input
                      type="range"
                      data-testid={`bone-slider-${slider.key}`}
                      min={slider.min}
                      max={slider.max}
                      step={1}
                      value={liveAnglesWithDraft[slider.key]}
                      {...sliderDrafts.bindRange(
                        `joint.${slider.key}`,
                        projectState.liveAngles[slider.key],
                        undefined,
                        (val) =>
                          boneDeformEvalActions.setLiveAngles({ [slider.key]: val }, projectId),
                      )}
                      className="w-full accent-[var(--accent-focus)]"
                    />
                  </label>
                ))}
              </div>

              {/* 方式別リアルタイム比較サマリー行 */}
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                {BONE_METHOD_ORDER.map((method) => {
                  const g = geometriesByMethod[method];
                  return (
                    <button
                      key={method}
                      type="button"
                      onClick={() => boneDeformEvalActions.setActiveMethod(method, projectId)}
                      className={`flex flex-col gap-0.5 rounded-[3px] border px-2 py-1.5 text-left text-[10px] transition-colors ${
                        projectState.activeMethod === method
                          ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <span className="font-semibold">{BONE_METHOD_META[method].labelJa}</span>
                      <span className="font-mono text-[10px] tabular-nums">
                        隙間 {g.contourGapPx}px ／ 伸び {g.unnaturalStretchPercent}% ／ 袖つぶれ{" "}
                        {g.sleeveCrushPercent}%
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 右カラム: 3 タブ（姿勢再利用 / 衣装違い比較 / 時間・採否評価） */}
          <div className="flex min-w-0 flex-col gap-2.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: "poses", label: "姿勢再利用", icon: Layers },
                  { id: "costumes", label: "衣装違い比較", icon: Shirt },
                  { id: "evaluation", label: "時間・採否評価", icon: FileText },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`bone-studio-tab-${tab.id}`}
                    onClick={() => setRightTab(tab.id)}
                    className={`flex items-center justify-center gap-1 rounded-[3px] border px-2 py-1 text-[10.5px] font-semibold transition-colors ${
                      rightTab === tab.id
                        ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* タブ 1: 採用済み姿勢の保存・別場面への再利用・独立修正と保護確認 */}
            {rightTab === "poses" && (
              <div data-testid="bone-tab-poses" className="flex flex-col gap-2.5">
                {/* 現在の姿勢を採用済み姿勢として保存 */}
                <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="flex items-center justify-between text-[10.5px] font-semibold text-[var(--text-primary)]">
                    <span>現在の姿勢を採用済みとして保護保存</span>
                    <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                      肩 {projectState.liveAngles.shoulderDeg}° / ひじ{" "}
                      {projectState.liveAngles.elbowDeg}° / 手首 {projectState.liveAngles.wristDeg}°
                    </span>
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      data-testid="bone-new-pose-name-input"
                      value={newPoseName}
                      onChange={(e) => setNewPoseName(e.target.value)}
                      placeholder="姿勢名（例: 高く手を振る姿勢）"
                      className="min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10.5px] text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      data-testid="bone-save-pose-btn"
                      onClick={handleSavePose}
                      className="flex shrink-0 items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-2.5 py-1 text-[10.5px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110"
                    >
                      <Save className="h-3 w-3" />
                      <span>姿勢保存</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    value={newPoseNote}
                    onChange={(e) => setNewPoseNote(e.target.value)}
                    placeholder="保存メモ（任意）"
                    className="w-full rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
                  />
                </div>

                {/* 採用済み姿勢一覧と別場面への適用 */}
                <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="flex items-center justify-between text-[10.5px] font-semibold text-[var(--text-primary)]">
                    <span>採用済み姿勢ライブラリ（不変保護）</span>
                    <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                      実再利用 {projectState.actualReuseCount} 回
                    </span>
                  </div>
                  <div className="flex flex-col gap-1">
                    {projectState.savedPoses.map((pose) => {
                      const selected = pose.poseId === effectiveSelectedPoseId;
                      return (
                        <div
                          key={pose.poseId}
                          className={`flex items-center justify-between gap-2 rounded-[3px] border px-2 py-1.5 text-[10px] ${
                            selected
                              ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedPoseId(pose.poseId)}
                            className="flex min-w-0 flex-1 flex-col text-left"
                          >
                            <span className="flex items-center gap-1 font-semibold">
                              <Lock className="h-3 w-3 shrink-0" />
                              <span className="truncate">{pose.nameJa}</span>
                            </span>
                            <span className="truncate font-mono text-[10px]">
                              肩 {pose.angles.shoulderDeg}° / ひじ {pose.angles.elbowDeg}° / 手首{" "}
                              {pose.angles.wristDeg}°
                            </span>
                          </button>
                          <button
                            type="button"
                            data-testid="bone-test-overwrite-guard-btn"
                            onClick={() =>
                              boneDeformEvalActions.attemptOverwriteSavedPose(
                                pose.poseId,
                                projectId,
                              )
                            }
                            className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            保護確認
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 別場面スロットへの適用と片方だけの独立修正 */}
                <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="text-[10.5px] font-semibold text-[var(--text-primary)]">
                    別場面への再利用と片方だけの独立修正
                  </div>
                  <div className="grid grid-cols-1 gap-1">
                    {projectState.scenes.map((scene, idx) => {
                      const active = idx === projectState.activeSceneIndex;
                      return (
                        <div
                          key={scene.sceneId}
                          className={`flex items-center justify-between gap-1.5 rounded-[3px] border px-2 py-1.5 text-[10px] ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                          }`}
                        >
                          <button
                            type="button"
                            data-testid={`bone-select-scene-${idx}`}
                            onClick={() => boneDeformEvalActions.selectSceneIndex(idx, projectId)}
                            className="flex min-w-0 flex-1 flex-col text-left"
                          >
                            <span className="truncate font-semibold">{scene.titleJa}</span>
                            <span className="truncate text-[10px] text-[var(--text-secondary)]">
                              {scene.appliedPoseNameJa
                                ? `適用中: ${scene.appliedPoseNameJa}${scene.independentlyModified ? "（この場面のみ独立修正済み）" : ""}`
                                : "未適用"}
                            </span>
                          </button>
                          <button
                            type="button"
                            data-testid={`bone-apply-scene-${idx}-btn`}
                            onClick={() =>
                              boneDeformEvalActions.applyPoseToScene(
                                effectiveSelectedPoseId,
                                idx,
                                projectId,
                              )
                            }
                            className="shrink-0 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            選択姿勢を適用
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {/* 選択中の場面だけ独立修正 */}
                  {activeScene && (
                    <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[10px]">
                      <div className="flex items-center justify-between font-semibold text-[var(--text-primary)]">
                        <span>{activeScene.titleJa} の独立修正</span>
                        <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                          ひじ {activeScene.angles.elbowDeg}° / 手首 {activeScene.angles.wristDeg}°
                        </span>
                      </div>
                      <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                        <span className="flex justify-between">
                          <span>この場面だけひじ角度を微調整</span>
                          <span className="font-mono tabular-nums">{displaySceneElbow}°</span>
                        </span>
                        <input
                          type="range"
                          data-testid="bone-scene-elbow-slider"
                          min={-135}
                          max={10}
                          step={1}
                          value={displaySceneElbow}
                          {...sliderDrafts.bindRange(
                            `scene.${projectState.activeSceneIndex}.elbow`,
                            activeScene.angles.elbowDeg,
                            undefined,
                            (val) =>
                              boneDeformEvalActions.editScenePose(
                                projectState.activeSceneIndex,
                                { angles: { elbowDeg: val } },
                                projectId,
                              ),
                          )}
                          className="w-full accent-[var(--accent-focus)]"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                        <span className="flex justify-between">
                          <span>袖ライン手直し補正</span>
                          <span className="font-mono tabular-nums">{displaySceneSleeve}%</span>
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={10}
                          value={displaySceneSleeve}
                          {...sliderDrafts.bindRange(
                            `scene.${projectState.activeSceneIndex}.sleeve`,
                            Math.round(activeScene.sleeveCorrection * 100),
                            undefined,
                            (val) =>
                              boneDeformEvalActions.editScenePose(
                                projectState.activeSceneIndex,
                                { sleeveCorrection: val / 100 },
                                projectId,
                              ),
                          )}
                          className="w-full accent-[var(--accent-focus)]"
                        />
                      </label>
                    </div>
                  )}
                </div>

                {/* 元絵・採用済み姿勢の保護監査サマリー */}
                <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] p-2 text-[10px] text-[var(--tone-emerald-fg)]">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>元絵・採用済み姿勢の不変保護チェック</span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-1 font-mono text-[10px]">
                    <span>元の絵維持: {report.invariants.baseArtworkMatchPercent}%</span>
                    <span>採用姿勢維持: {report.invariants.savedPosesMatchPercent}%</span>
                    <span>元衣装維持: {report.invariants.baseCostumeMatchPercent}%</span>
                  </div>
                </div>
              </div>
            )}

            {/* タブ 2: 同一人物の衣装違い比較（衣装別素材＆支点・元衣装と採用姿勢の保護） */}
            {rightTab === "costumes" && (
              <div data-testid="bone-tab-costumes" className="flex flex-col gap-2.5">
                <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="text-[10.5px] font-semibold text-[var(--text-primary)]">
                    衣装別の素材と支点の組み合わせ（同一人物）
                  </div>
                  <div className="grid grid-cols-1 gap-1.5">
                    {BONE_COSTUME_ORDER.map((cid) => {
                      const def = projectState.costumeCatalog[cid];
                      const slot = projectState.costumeSlots[cid];
                      const active = projectState.activeCostumeId === cid;
                      return (
                        <div
                          key={cid}
                          className={`flex items-center justify-between gap-2 rounded-[3px] border p-2 text-[10px] ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                          }`}
                        >
                          <button
                            type="button"
                            data-testid={`bone-costume-select-${cid}`}
                            onClick={() => boneDeformEvalActions.selectCostume(cid, projectId)}
                            className="flex min-w-0 flex-1 flex-col text-left"
                          >
                            <span className="flex items-center gap-1.5 font-semibold">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-default)]"
                                style={{ backgroundColor: def.style.sleeveFillHex }}
                              />
                              <span className="truncate">{def.labelJa}</span>
                            </span>
                            <span className="truncate text-[10px] text-[var(--text-secondary)]">
                              {def.materialLabelJa} ／ {def.pivotLabelJa}
                            </span>
                            <span className="truncate text-[10px] text-[var(--text-secondary)]">
                              適用姿勢: {slot.appliedPoseNameJa ?? "基準姿勢"}
                              {slot.trialAdjusted ? "（衣装側で試調整あり）" : ""}
                            </span>
                          </button>
                          {!def.isBaseCostume && (
                            <button
                              type="button"
                              data-testid={`bone-costume-apply-${cid}`}
                              onClick={() =>
                                boneDeformEvalActions.applyPoseToCostume(
                                  effectiveSelectedPoseId,
                                  cid,
                                  projectId,
                                )
                              }
                              className="shrink-0 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              姿勢を再利用
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 標準衣装 vs 選択衣装違いの並置ミニ比較 */}
                <div className="grid grid-cols-2 gap-1.5">
                  <BoneDeformArmCanvasSvg
                    geometry={baseCostumeGeometry}
                    costume={projectState.costumeCatalog.standard_jacket}
                    baseTorsoContour={projectState.baseArtwork.baseTorsoContour}
                    labelJa="元の標準衣装（保護）"
                    showBoneOverlay={projectState.showBoneOverlay}
                    showMeshGrid={false}
                    showDefectOverlay={projectState.showDefectOverlay}
                    compact
                    testId="bone-costume-compare-base"
                  />
                  <BoneDeformArmCanvasSvg
                    geometry={activeCostumeComparisonGeometry}
                    costume={activeCostume}
                    baseTorsoContour={projectState.baseArtwork.baseTorsoContour}
                    labelJa={activeCostume.shortLabelJa}
                    showBoneOverlay={projectState.showBoneOverlay}
                    showMeshGrid={false}
                    showDefectOverlay={projectState.showDefectOverlay}
                    compact
                    testId="bone-costume-compare-target"
                  />
                </div>

                {/* 衣装違い側の独立試調整 */}
                {!activeCostume.isBaseCostume && (
                  <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]">
                    <div className="font-semibold text-[var(--text-primary)]">
                      {activeCostume.shortLabelJa} 側だけの支点・袖試調整（元衣装へ影響なし）
                    </div>
                    <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                      <span className="flex justify-between">
                        <span>肩支点 X 補正</span>
                        <span className="font-mono tabular-nums">{displayCostumePivotX}px</span>
                      </span>
                      <input
                        type="range"
                        data-testid="bone-costume-pivot-x-slider"
                        min={-10}
                        max={10}
                        step={1}
                        value={displayCostumePivotX}
                        {...sliderDrafts.bindRange(
                          `costume.${projectState.activeCostumeId}.pivotX`,
                          activeCostumeSlot.trialPivotOffsetX,
                          undefined,
                          (val) =>
                            boneDeformEvalActions.adjustCostumeTrial(
                              projectState.activeCostumeId,
                              { trialPivotOffsetX: val },
                              projectId,
                            ),
                        )}
                        className="w-full accent-[var(--accent-focus)]"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                      <span className="flex justify-between">
                        <span>衣装袖のゆとり補正</span>
                        <span className="font-mono tabular-nums">{displayCostumeSleeve}%</span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={10}
                        value={displayCostumeSleeve}
                        {...sliderDrafts.bindRange(
                          `costume.${projectState.activeCostumeId}.sleeve`,
                          Math.round(activeCostumeSlot.sleeveCorrection * 100),
                          undefined,
                          (val) =>
                            boneDeformEvalActions.adjustCostumeTrial(
                              projectState.activeCostumeId,
                              { sleeveCorrection: val / 100 },
                              projectId,
                            ),
                        )}
                        className="w-full accent-[var(--accent-focus)]"
                      />
                    </label>
                  </div>
                )}

                {/* 衣装整合性監査結果 */}
                <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]">
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] py-0.5">
                    <span className="text-[var(--text-secondary)]">元の衣装・支点の維持</span>
                    <span className="font-semibold text-[var(--status-ok)]">
                      {report.invariants.baseCostumeMatchPercent}% 維持
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] py-0.5">
                    <span className="text-[var(--text-secondary)]">採用済み姿勢の維持</span>
                    <span className="font-semibold text-[var(--status-ok)]">
                      {report.invariants.savedPosesMatchPercent}% 維持
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-0.5">
                    <span className="text-[var(--text-secondary)]">衣装パーツ／支点取り違え</span>
                    <span
                      className={
                        report.invariants.costumeMismatchCount === 0
                          ? "font-semibold text-[var(--status-ok)]"
                          : "font-semibold text-[var(--btn-danger-fg)]"
                      }
                    >
                      {report.invariants.costumeMismatchCount} 件
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* タブ 3: 手作業との時間比較・再利用回数損益分岐・残る崩れ・採否と理由 */}
            {rightTab === "evaluation" && (
              <div data-testid="bone-tab-evaluation" className="flex flex-col gap-2">
                {/* 再利用回数（実再利用回数連動 or 試算）＋手作業基準 */}
                <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-semibold text-[var(--text-primary)]">
                      姿勢の再利用回数と手作業基準
                    </span>
                    <button
                      type="button"
                      data-testid="bone-reuse-sync-btn"
                      onClick={() => boneDeformEvalActions.setSimulationReuseCount(null, projectId)}
                      className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                        projectState.simulationReuseCount === null
                          ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      }`}
                    >
                      実再利用に連動 ({projectState.actualReuseCount}回)
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                      <span className="flex justify-between">
                        <span>評価再利用回数</span>
                        <span className="font-mono font-semibold text-[var(--text-primary)]">
                          {displayReuseCount} 回
                        </span>
                      </span>
                      <input
                        type="range"
                        data-testid="bone-reuse-count-slider"
                        min={1}
                        max={12}
                        step={1}
                        value={displayReuseCount}
                        {...sliderDrafts.bindRange(
                          "eval.reuseCount",
                          report.effectiveReuseCount,
                          undefined,
                          (val) => boneDeformEvalActions.setSimulationReuseCount(val, projectId),
                        )}
                        className="w-full accent-[var(--accent-focus)]"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
                      <span>手作業 1回あたり(分)</span>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        value={projectState.manualHandworkMinutesPerScene}
                        onChange={(e) =>
                          boneDeformEvalActions.updateManualHandworkMinutes(
                            Number(e.target.value),
                            projectId,
                          )
                        }
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                      />
                    </label>
                  </div>
                  <div className="text-[10px] text-[var(--text-secondary)]">
                    手作業（毎回描き直し）合計:{" "}
                    <strong className="font-mono text-[var(--text-primary)]">
                      {report.manualHandworkTotalMinutes} 分
                    </strong>{" "}
                    （{report.manualHandworkMinutesPerScene}分 × {report.effectiveReuseCount}回）
                  </div>
                </div>

                {/* 3方式別の時間・崩れ・採否カード */}
                <div className="flex flex-col gap-1.5">
                  {report.methods.map((row) => (
                    <div
                      key={row.method}
                      data-testid={`bone-eval-card-${row.method}`}
                      className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {row.labelJa}
                        </span>
                        <span
                          className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${verdictToneClass(row.verdict)}`}
                        >
                          {row.verdictLabelJa}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-secondary)]">
                        <span>
                          合計:{" "}
                          <strong className="font-mono text-[var(--text-primary)]">
                            {row.totalMinutes}分
                          </strong>{" "}
                          ({row.timeReductionPercent >= 0 ? "+" : ""}
                          {row.timeReductionPercent}%)
                        </span>
                        <span>
                          損益分岐:{" "}
                          <strong className="font-mono text-[var(--text-primary)]">
                            {row.breakEvenReuseCount ? `${row.breakEvenReuseCount}回〜` : "不可"}
                          </strong>
                        </span>
                        <span>
                          内訳: 準備{row.initialSetupMinutes}＋再利用{row.reuseMinutesTotal}＋手直
                          {row.repairMinutesTotal}分
                        </span>
                        <span>
                          残る崩れ:{" "}
                          <strong
                            className={
                              row.remainingDefectCount === 0
                                ? "text-[var(--status-ok)]"
                                : "text-[var(--status-warn)]"
                            }
                          >
                            {row.remainingDefectCount}件
                          </strong>{" "}
                          ({row.remainingDefectSummaryJa})
                        </span>
                      </div>

                      {/* 採否・理由の現場編集 */}
                      <div className="mt-0.5 flex items-start gap-1.5">
                        <select
                          aria-label={`${row.labelJa}の採否判定`}
                          value={row.verdict}
                          onChange={(e) =>
                            boneDeformEvalActions.setMethodDecision(
                              row.method,
                              { verdictOverride: e.target.value as BoneMethodVerdict },
                              projectId,
                            )
                          }
                          className="shrink-0 rounded-[2px] border border-[var(--border-default)] px-1.5 py-0.5 text-[10px]"
                        >
                          {(
                            [
                              "adopt_recommended",
                              "adopt_conditional",
                              "defer_reject",
                            ] as readonly BoneMethodVerdict[]
                          ).map((v) => (
                            <option key={v} value={v}>
                              {BONE_VERDICT_LABELS[v]}
                            </option>
                          ))}
                        </select>
                        <span className="min-w-0 flex-1 text-[10px] leading-snug text-[var(--text-secondary)]">
                          {row.reasonJa}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* 比較評価レポート（コピー可能・内部 ID 非露出） */}
                <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                      <AlertTriangle className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>採否・時間・衣装保護 比較レポート</span>
                    </span>
                    <button
                      type="button"
                      data-testid="bone-copy-report-btn"
                      onClick={handleCopyReport}
                      className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Copy className="h-3 w-3" />
                      <span>{copiedReport ? "コピー済み" : "レポートをコピー"}</span>
                    </button>
                  </div>
                  <pre
                    data-testid="bone-report-markdown"
                    className="m-0 max-h-[115px] overflow-auto rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)] select-text"
                  >
                    {report.formattedMarkdownJa}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
