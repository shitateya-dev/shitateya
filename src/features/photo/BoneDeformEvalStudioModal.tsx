import {
  AlertTriangle,
  Bone,
  CheckCircle2,
  Columns2,
  Copy,
  Download,
  FileText,
  FileUp,
  Layers,
  Lock,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  Save,
  ShieldCheck,
  Shirt,
  SlidersHorizontal,
  SplitSquareHorizontal,
  Square,
  Star,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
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
  type BoneEvalAbPair,
  type BoneEvalHistoryStack,
  type BoneEvalImportPolicy,
  type BoneEvalShareFormat,
  captureBoneHistorySnapshot,
  captureComparisonSnapshot,
  countAbDifferences,
  createEmptyAbPair,
  createEmptyBoneHistory,
  exportBoneEvalByFormat,
  filterAndSortSavedPoses,
  loadFavoritePoseNamesByProject,
  normalizeFavoriteScope,
  parseBoneEvalImportJson,
  pushBoneHistory,
  redoBoneHistory,
  saveFavoritePoseNamesByProject,
  toggleFavoritePoseName,
  undoBoneHistory,
} from "./boneDeformEvalExport";
import {
  boneDeformEvalActions,
  getBoneDeformEvalState,
  resolveProjectBoneDeformEval,
  useBoneDeformEvalState,
} from "./boneDeformEvalStore";

function toSvgPolygonPoints(points: readonly Point2D[]): string {
  return points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
}

const MAX_BONE_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_MANUAL_HANDWORK_MINUTES = 10_000;
const ALLOWED_BONE_IMPORT_MIMES = new Set(["application/json", "text/json", "text/plain"]);

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Strips C0/C1 control characters, DEL, and Unicode line/paragraph separators (U+2028/U+2029).
 */
function stripUnsafeCharsForBone(raw: string): { value: string; adjusted: boolean } {
  let out = "";
  let adjusted = false;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      code < 0x20 ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      adjusted = true;
      continue;
    }
    out += raw[i];
  }
  return { value: out, adjusted };
}

function getActiveWindowEscapeEvent(): {
  type?: string;
  key?: string;
  repeat?: boolean;
} | null {
  if (typeof window === "undefined") return null;
  const ev = (window as { event?: { type?: string; key?: string; repeat?: boolean } }).event;
  return ev ?? null;
}

function sanitizeDecodedJsonValue(value: unknown): { value: unknown; adjustedCount: number } {
  if (typeof value === "string") {
    const clean = stripUnsafeCharsForBone(value);
    return { value: clean.value, adjustedCount: clean.adjusted ? 1 : 0 };
  }
  if (Array.isArray(value)) {
    let adjustedCount = 0;
    const next = value.map((item) => {
      const res = sanitizeDecodedJsonValue(item);
      adjustedCount += res.adjustedCount;
      return res.value;
    });
    return { value: next, adjustedCount };
  }
  if (typeof value === "object" && value !== null) {
    let adjustedCount = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleanVal = sanitizeDecodedJsonValue(v);
      adjustedCount += cleanVal.adjustedCount;
      out[k] = cleanVal.value;
    }
    return { value: out, adjustedCount };
  }
  return { value, adjustedCount: 0 };
}

function validateBoneImportFileMeta(file: File): string | null {
  const mimeBase = (file.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
  const hasJsonExt = file.name.trim().toLowerCase().endsWith(".json");
  if (!hasJsonExt) {
    return "対応していないファイル拡張子です。JSON ファイル（.json）を選択してください。";
  }
  if (mimeBase.length > 0 && !ALLOWED_BONE_IMPORT_MIMES.has(mimeBase)) {
    return "対応していないファイル形式です。JSON ファイル（.json）を選択してください。";
  }
  if (file.size > MAX_BONE_IMPORT_BYTES) {
    return "ファイルサイズが大きすぎます（上限 2 MB）。内容を分割して再度選択してください。";
  }
  return null;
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
            {(() => {
              const seen = new Map<string, number>();
              return geometry.meshRings.map((ring) => {
                const pts = toSvgPolygonPoints(ring);
                const count = (seen.get(pts) ?? 0) + 1;
                seen.set(pts, count);
                return (
                  <polyline
                    key={count === 1 ? `ring_${pts}` : `ring_${pts}#${count}`}
                    points={pts}
                    fill="none"
                    stroke={geometry.method === "weighted_mesh" ? "#0284c7" : "#64748b"}
                    strokeWidth="0.9"
                    strokeDasharray={geometry.method === "weighted_mesh" ? undefined : "2 2"}
                  />
                );
              });
            })()}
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
          (() => {
            const seen = new Map<string, number>();
            return geometry.defects.map((defect) => {
              const strokeColor = defect.severity === "error" ? "#dc2626" : "#b45309";
              const fillColor =
                defect.severity === "error" ? "rgba(220, 38, 38, 0.14)" : "rgba(180, 83, 9, 0.16)";
              const tagPos =
                defect.kind === "unnatural_stretch"
                  ? { x: 178, y: 10 }
                  : defect.kind === "sleeve_crush"
                    ? { x: 178, y: 34 }
                    : { x: 178, y: 196 };
              const targetCenterX = defect.region.x + defect.region.w / 2;
              const targetCenterY = defect.region.y + defect.region.h / 2;
              const anchorX = tagPos.x;
              const anchorY = tagPos.y + 9;
              const baseKey = `${defect.kind}_${defect.value}`;
              const count = (seen.get(baseKey) ?? 0) + 1;
              seen.set(baseKey, count);
              return (
                <g key={count === 1 ? baseKey : `${baseKey}#${count}`}>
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
                  <rect
                    x={tagPos.x}
                    y={tagPos.y}
                    width="94"
                    height="18"
                    rx="3"
                    fill={strokeColor}
                  />
                  <text
                    x={tagPos.x + 6}
                    y={tagPos.y + 12.5}
                    fill="#ffffff"
                    fontSize="10"
                    fontWeight="700"
                  >
                    {defect.labelJa}
                  </text>
                </g>
              );
            });
          })()}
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2.5 py-1 text-[10px] font-semibold text-[var(--text-primary)]">
        <span className="min-w-0">左: 親子連動（基準） ({splitPercent}%)</span>
        <span className="min-w-0">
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
  const [copyError, setCopyError] = useState<string | null>(null);
  const [manualHandworkDraft, setManualHandworkDraft] = useState<string>(() =>
    String(projectState.manualHandworkMinutesPerScene),
  );
  const [manualInputError, setManualInputError] = useState<string | null>(null);
  const projectScopeKey = normalizeFavoriteScope(projectId);
  const [abByProject, setAbByProject] = useState<Record<string, BoneEvalAbPair>>({});
  const [historyByProject, setHistoryByProject] = useState<Record<string, BoneEvalHistoryStack>>(
    {},
  );
  const [favoritesByProject, setFavoritesByProject] = useState<Record<string, string[]>>(() =>
    loadFavoritePoseNamesByProject(),
  );
  const [poseSearch, setPoseSearch] = useState("");
  const [showShareDrawer, setShowShareDrawer] = useState(false);
  const [shareFormat, setShareFormat] = useState<BoneEvalShareFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<BoneEvalImportPolicy>("skip");
  const [importDraft, setImportDraft] = useState("");
  const [importReading, setImportReading] = useState(false);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const activeImportReaderRef = useRef<FileReader | null>(null);
  const importReadReqIdRef = useRef(0);
  const importReadingRef = useRef(false);
  importReadingRef.current = importReading;
  const shareCopyReqIdRef = useRef(0);
  const escapeHeldRef = useRef(false);
  const showShareDrawerRef = useRef(showShareDrawer);
  showShareDrawerRef.current = showShareDrawer;
  const skipManualBlurCommitRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const copyReqIdRef = useRef(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const scopeEpochRef = useRef(0);
  const sliderDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: cancelSliderDrag, isKeyDragging } = sliderDrafts;

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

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

  const currentAbPair = abByProject[projectScopeKey] ?? createEmptyAbPair();
  const currentHistory = historyByProject[projectScopeKey] ?? createEmptyBoneHistory();
  const currentFavoriteNames = useMemo(
    () => favoritesByProject[projectScopeKey] ?? [],
    [favoritesByProject, projectScopeKey],
  );
  const currentComparisonSnap = useMemo(
    () => captureComparisonSnapshot(projectState),
    [projectState],
  );
  const abDiffCount = useMemo(() => {
    const otherSlot = currentAbPair.activeSlot === "A" ? currentAbPair.slotB : currentAbPair.slotA;
    if (!otherSlot) return 0;
    return countAbDifferences(currentComparisonSnap, otherSlot);
  }, [currentAbPair, currentComparisonSnap]);

  const sanitizedPoseSearch = useMemo(
    () => stripUnsafeCharsForBone(poseSearch).value,
    [poseSearch],
  );
  const filteredSortedPoses = useMemo(
    () =>
      filterAndSortSavedPoses(projectState.savedPoses, currentFavoriteNames, sanitizedPoseSearch),
    [projectState.savedPoses, currentFavoriteNames, sanitizedPoseSearch],
  );

  const shareExportText = useMemo(
    () =>
      showShareDrawer
        ? exportBoneEvalByFormat(shareFormat, projectState, currentFavoriteNames)
        : "",
    [showShareDrawer, shareFormat, projectState, currentFavoriteNames],
  );

  const canUndoBone = currentHistory.past.length > 0;
  const canRedoBone = currentHistory.future.length > 0;

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const backdropMouseDownRef = useRef(false);
  const backdropGuardRef = useRef(
    createDualBackdropCloseGuard({
      isBusy: () => importReadingRef.current,
      onClose: () => {
        boneDeformEvalActions.setPlayingMotionLoop(false);
        onCloseRef.current();
      },
      onInvalidateMouseRef: () => {
        backdropMouseDownRef.current = false;
      },
    }),
  );

  const abortActiveImportReader = useCallback(() => {
    importReadReqIdRef.current += 1;
    const reader = activeImportReaderRef.current;
    activeImportReaderRef.current = null;
    importReadingRef.current = false;
    setImportReading(false);
    if (reader) {
      try {
        reader.abort();
      } catch {
        // Ignore abort errors on already completed readers.
      }
    }
  }, []);

  // アンマウント時に再生停止・タイマー解除・読込中断・未確定ドラッグ/背景ガード解放・遅延 Promise 無効化
  useEffect(() => {
    mountedRef.current = true;
    const guard = backdropGuardRef.current;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
      copyReqIdRef.current += 1;
      shareCopyReqIdRef.current += 1;
      importReadReqIdRef.current += 1;
      escapeHeldRef.current = false;
      const reader = activeImportReaderRef.current;
      activeImportReaderRef.current = null;
      importReadingRef.current = false;
      if (reader) {
        try {
          reader.abort();
        } catch {
          // Ignore abort errors during unmount.
        }
      }
      clearCopyTimer();
      guard.reset();
      cancelSliderDrag();
      if (openRef.current && getBoneDeformEvalState().playingMotionLoop) {
        boneDeformEvalActions.setPlayingMotionLoop(false);
      }
    };
  }, [cancelSliderDrag, clearCopyTimer]);

  // 開閉・案件切替時に背景ガード・コピー状態・読込状態・タイマー・手作業時間下書き・未確定ドラッグを初期化
  const activeScopeKey = `${open ? "open" : "closed"}:${projectId ?? ""}`;
  const prevProjectIdRef = useRef<string | null>(projectId);
  const manualMinutesRef = useRef(projectState.manualHandworkMinutesPerScene);
  manualMinutesRef.current = projectState.manualHandworkMinutesPerScene;
  useEffect(() => {
    if (!activeScopeKey) return;
    scopeEpochRef.current += 1;
    copyReqIdRef.current += 1;
    shareCopyReqIdRef.current += 1;
    escapeHeldRef.current = false;
    abortActiveImportReader();
    clearCopyTimer();
    setCopiedReport(false);
    setCopyError(null);
    setShareNotice(null);
    setShareError(null);
    setManualInputError(null);
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      setImportDraft("");
      setPoseSearch("");
    }
    skipManualBlurCommitRef.current = false;
    setManualHandworkDraft(String(manualMinutesRef.current));
    backdropMouseDownRef.current = false;
    backdropGuardRef.current.reset();
    cancelSliderDrag();
    if (!open && getBoneDeformEvalState().playingMotionLoop) {
      boneDeformEvalActions.setPlayingMotionLoop(false);
    }
  }, [abortActiveImportReader, activeScopeKey, cancelSliderDrag, clearCopyTimer, open, projectId]);

  // 外部から確定値が更新された際に手作業時間入力欄の表示も同期する
  useEffect(() => {
    setManualHandworkDraft(String(projectState.manualHandworkMinutesPerScene));
  }, [projectState.manualHandworkMinutesPerScene]);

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

  const escapeHandlerRef = useRef<() => void>(() => {});
  escapeHandlerRef.current = () => {
    const winEv = getActiveWindowEscapeEvent();
    if (
      escapeHeldRef.current ||
      (winEv?.type === "keydown" && winEv.key === "Escape" && winEv.repeat === true)
    ) {
      return;
    }
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    if (activeEl && activeEl.tagName?.toUpperCase() === "SELECT") {
      return;
    }
    if (importReadingRef.current) {
      setShareNotice(null);
      setShareError("ファイル読み込み中です。完了するまでお待ちください。");
      return;
    }
    const isRealEscapeKeyDown = winEv?.type === "keydown" && winEv.key === "Escape";
    if (
      typeof document !== "undefined" &&
      manualInputRef.current &&
      document.activeElement === manualInputRef.current
    ) {
      skipManualBlurCommitRef.current = true;
      setManualInputError(null);
      setManualHandworkDraft(String(manualMinutesRef.current));
      manualInputRef.current.blur();
      if (isRealEscapeKeyDown) {
        escapeHeldRef.current = true;
      }
      return;
    }
    if (blurFocusedTextEntryInModal(dialogRef.current)) {
      if (isRealEscapeKeyDown) {
        escapeHeldRef.current = true;
      }
      return;
    }
    if (showShareDrawerRef.current) {
      setShowShareDrawer(false);
      setShareNotice(null);
      setShareError(null);
      if (isRealEscapeKeyDown) {
        escapeHeldRef.current = true;
      }
      return;
    }
    if (isRealEscapeKeyDown) {
      escapeHeldRef.current = true;
    }
    boneDeformEvalActions.setPlayingMotionLoop(false);
    onCloseRef.current();
  };

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => escapeHandlerRef.current());
  }, [open]);

  // Escape 長押し抑止フラグを capture keyup / blur / visibilitychange で確実に解除（registerModalEscapeHandler 効果から分離）
  useEffect(() => {
    if (!open) {
      escapeHeldRef.current = false;
      return;
    }
    const clearHeld = () => {
      escapeHeldRef.current = false;
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        escapeHeldRef.current = false;
      }
    };
    const handleVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        escapeHeldRef.current = false;
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("keyup", handleKeyUp, true);
      window.addEventListener("blur", clearHeld);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }
    return () => {
      escapeHeldRef.current = false;
      if (typeof window !== "undefined") {
        window.removeEventListener("keyup", handleKeyUp, true);
        window.removeEventListener("blur", clearHeld);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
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
    const epoch = scopeEpochRef.current;
    const reqId = ++copyReqIdRef.current;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      if (
        mountedRef.current &&
        scopeEpochRef.current === epoch &&
        copyReqIdRef.current === reqId &&
        openRef.current
      ) {
        clearCopyTimer();
        setCopiedReport(false);
        setCopyError(
          "クリップボードを利用できません。レポートを手動で選択してコピーしてください。",
        );
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(report.formattedMarkdownJa);
      if (
        !mountedRef.current ||
        scopeEpochRef.current !== epoch ||
        copyReqIdRef.current !== reqId ||
        !openRef.current
      ) {
        return;
      }
      clearCopyTimer();
      setCopyError(null);
      setCopiedReport(true);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (
          !mountedRef.current ||
          scopeEpochRef.current !== epoch ||
          copyReqIdRef.current !== reqId
        ) {
          return;
        }
        setCopiedReport(false);
      }, 1800);
    } catch {
      if (
        !mountedRef.current ||
        scopeEpochRef.current !== epoch ||
        copyReqIdRef.current !== reqId ||
        !openRef.current
      ) {
        return;
      }
      clearCopyTimer();
      setCopiedReport(false);
      setCopyError("レポートのコピーに失敗しました。手動で選択してコピーしてください。");
    }
  };

  const commitManualHandworkDraft = () => {
    const trimmed = manualHandworkDraft.trim();
    const parsed = Number(trimmed);
    if (
      trimmed.length === 0 ||
      !Number.isFinite(parsed) ||
      parsed < 1 ||
      parsed > MAX_MANUAL_HANDWORK_MINUTES
    ) {
      setManualHandworkDraft(String(projectState.manualHandworkMinutesPerScene));
      setManualInputError(
        `手作業時間は 1〜${MAX_MANUAL_HANDWORK_MINUTES} 分の有限数値で入力してください。元の値（${projectState.manualHandworkMinutesPerScene}分）へ戻しました。`,
      );
      return;
    }
    const normalized = Math.max(
      1,
      Math.min(MAX_MANUAL_HANDWORK_MINUTES, Math.round(parsed * 10) / 10),
    );
    setManualInputError(null);
    setManualHandworkDraft(String(normalized));
    if (normalized !== projectState.manualHandworkMinutesPerScene) {
      boneDeformEvalActions.updateManualHandworkMinutes(normalized, projectId);
    }
  };

  const handleSavePose = () => {
    const cleanName = stripUnsafeCharsForBone(newPoseName);
    const cleanNote = stripUnsafeCharsForBone(newPoseNote);
    const res = boneDeformEvalActions.saveCurrentPose(cleanName.value, cleanNote.value, projectId);
    if (res.ok) {
      const latest = res.state.savedPoses[res.state.savedPoses.length - 1];
      if (latest) setSelectedPoseId(latest.poseId);
    }
  };

  const recordHistoryBeforeChange = () => {
    const snap = captureBoneHistorySnapshot(projectState);
    setHistoryByProject((prev) => ({
      ...prev,
      [projectScopeKey]: pushBoneHistory(prev[projectScopeKey] ?? createEmptyBoneHistory(), snap),
    }));
  };

  const applyHistorySnapshot = (snap: {
    readonly liveAngles: JointAngles;
    readonly sceneIndex: number;
    readonly sceneAngles: JointAngles;
    readonly sceneSleeveCorrection: number;
    readonly sceneLocalNoteJa: string;
  }) => {
    boneDeformEvalActions.setLiveAngles(snap.liveAngles, projectId);
    boneDeformEvalActions.editScenePose(
      snap.sceneIndex,
      {
        angles: snap.sceneAngles,
        sleeveCorrection: snap.sceneSleeveCorrection,
        localNoteJa: snap.sceneLocalNoteJa,
      },
      projectId,
    );
  };

  const handleUndoBone = () => {
    if (!canUndoBone) return;
    const currentSnap = captureBoneHistorySnapshot(projectState);
    const res = undoBoneHistory(currentHistory, currentSnap);
    if (!res.snapshot) return;
    setHistoryByProject((prev) => ({ ...prev, [projectScopeKey]: res.stack }));
    applyHistorySnapshot(res.snapshot);
  };

  const handleRedoBone = () => {
    if (!canRedoBone) return;
    const currentSnap = captureBoneHistorySnapshot(projectState);
    const res = redoBoneHistory(currentHistory, currentSnap);
    if (!res.snapshot) return;
    setHistoryByProject((prev) => ({ ...prev, [projectScopeKey]: res.stack }));
    applyHistorySnapshot(res.snapshot);
  };

  const handleSwitchAbSlot = (targetSlot: "A" | "B") => {
    if (currentAbPair.activeSlot === targetSlot) return;
    const liveSnap = captureComparisonSnapshot(projectState);
    const updatedPair: BoneEvalAbPair =
      currentAbPair.activeSlot === "A"
        ? {
            slotA: liveSnap,
            slotB: currentAbPair.slotB ?? liveSnap,
            activeSlot: targetSlot,
          }
        : {
            slotA: currentAbPair.slotA ?? liveSnap,
            slotB: liveSnap,
            activeSlot: targetSlot,
          };
    setAbByProject((prev) => ({ ...prev, [projectScopeKey]: updatedPair }));
    const destination = targetSlot === "A" ? updatedPair.slotA : updatedPair.slotB;
    if (destination) {
      recordHistoryBeforeChange();
      boneDeformEvalActions.setLiveAngles(destination.liveAngles, projectId);
      boneDeformEvalActions.editScenePose(
        destination.sceneIndex,
        {
          angles: { elbowDeg: destination.sceneElbowDeg },
          sleeveCorrection: destination.sceneSleeveCorrection,
        },
        projectId,
      );
    }
  };

  const handleTogglePoseFavorite = (poseNameJa: string) => {
    setFavoritesByProject((prev) => {
      const nextList = toggleFavoritePoseName(prev[projectScopeKey] ?? [], poseNameJa);
      const nextMap = { ...prev, [projectScopeKey]: nextList };
      saveFavoritePoseNamesByProject(nextMap);
      return nextMap;
    });
  };

  const handleCopyShareExport = async () => {
    const epoch = scopeEpochRef.current;
    const reqId = ++shareCopyReqIdRef.current;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      if (
        mountedRef.current &&
        scopeEpochRef.current === epoch &&
        shareCopyReqIdRef.current === reqId &&
        openRef.current
      ) {
        setShareNotice(null);
        setShareError("クリップボードを利用できません。プレビュー欄から手動でコピーしてください。");
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(shareExportText);
      if (
        !mountedRef.current ||
        scopeEpochRef.current !== epoch ||
        shareCopyReqIdRef.current !== reqId ||
        !openRef.current
      ) {
        return;
      }
      setShareError(null);
      setShareNotice("クリップボードへコピーしました。");
    } catch {
      if (
        !mountedRef.current ||
        scopeEpochRef.current !== epoch ||
        shareCopyReqIdRef.current !== reqId ||
        !openRef.current
      ) {
        return;
      }
      setShareNotice(null);
      setShareError("クリップボードへのコピーに失敗しました。手動で選択してコピーしてください。");
    }
  };

  const handleDownloadShareExport = () => {
    setShareError(null);
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      setShareNotice(null);
      setShareError("この環境ではファイル保存機能を利用できません。コピーして保存してください。");
      return;
    }
    let url: string | null = null;
    const a = document.createElement("a");
    try {
      const ext = shareFormat === "markdown" ? "md" : shareFormat === "csv" ? "csv" : "json";
      const mime =
        shareFormat === "markdown"
          ? "text/markdown;charset=utf-8"
          : shareFormat === "csv"
            ? "text/csv;charset=utf-8"
            : "application/json;charset=utf-8";
      const blob = new Blob([shareExportText], { type: mime });
      url = URL.createObjectURL(blob);
      a.href = url;
      a.download = `bone-deform-eval.${ext}`;
      document.body.appendChild(a);
      a.click();
      setShareNotice(`bone-deform-eval.${ext} を保存しました。`);
    } catch {
      setShareNotice(null);
      setShareError("ファイルの保存に失敗しました。");
    } finally {
      if (a.parentNode) {
        a.parentNode.removeChild(a);
      }
      if (url && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(url);
      }
    }
  };

  const handleApplyJsonImport = () => {
    if (importReadingRef.current) {
      setShareNotice(null);
      setShareError("ファイル読み込み中です。完了するまでお待ちください。");
      return;
    }
    setShareError(null);
    setShareNotice(null);
    if (utf8ByteLength(importDraft) > MAX_BONE_IMPORT_BYTES) {
      setShareError(
        "取り込みデータが大きすぎます（上限 2 MB）。内容を分割して再度お試しください。",
      );
      return;
    }
    let textForImport = importDraft;
    let decodedAdjustedCount = 0;
    const trimmed = importDraft.trim();
    if (trimmed.length > 0) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const sanitized = sanitizeDecodedJsonValue(parsed);
        decodedAdjustedCount = sanitized.adjustedCount;
        textForImport = JSON.stringify(sanitized.value);
      } catch {
        // Leave raw text untouched so parseBoneEvalImportJson reports malformed JSON cleanly.
      }
    }
    const res = parseBoneEvalImportJson(projectState.savedPoses, textForImport, importPolicy);
    if (!res.ok) {
      setShareError(res.error ?? "共有 JSON を読み込めませんでした。");
      return;
    }
    const addedFavorites: string[] = [];
    for (const pose of res.posesToAdd) {
      const saveRes = boneDeformEvalActions.saveCurrentPose(
        pose.nameJa,
        pose.noteJa,
        projectId,
        pose.angles,
      );
      if (saveRes.ok && pose.favorite) {
        addedFavorites.push(pose.nameJa);
      }
    }
    if (addedFavorites.length > 0) {
      setFavoritesByProject((prev) => {
        let nextList = prev[projectScopeKey] ?? [];
        for (const name of addedFavorites) {
          if (!nextList.some((item) => item.toLowerCase() === name.toLowerCase())) {
            nextList = [name, ...nextList];
          }
        }
        const nextMap = { ...prev, [projectScopeKey]: nextList };
        saveFavoritePoseNamesByProject(nextMap);
        return nextMap;
      });
    }
    if (res.scenesNormalized.length > 0) {
      recordHistoryBeforeChange();
      for (const s of res.scenesNormalized) {
        const idx = projectState.scenes.findIndex((item) => item.titleJa === s.titleJa);
        if (idx >= 0) {
          boneDeformEvalActions.editScenePose(
            idx,
            { angles: s.angles, sleeveCorrection: s.sleeveCorrection },
            projectId,
          );
        }
      }
    }
    const parts = [
      `追加 ${res.addedCount}`,
      `別名 ${res.renamedCount}`,
      `見送り ${res.skippedCount}`,
    ];
    if (res.protectedLockedCount > 0) {
      parts.push(`不変保護 ${res.protectedLockedCount}`);
    }
    if (res.sanitizedCount > 0 || decodedAdjustedCount > 0) {
      parts.push(`補正 ${res.sanitizedCount + decodedAdjustedCount}`);
    }
    setShareNotice(`取り込み完了（${parts.join(" / ")}）`);
    setImportDraft("");
  };

  const handlePickImportFile = (file: File | null) => {
    if (!file) return;
    const metaError = validateBoneImportFileMeta(file);
    if (metaError) {
      setShareNotice(null);
      setShareError(metaError);
      return;
    }
    abortActiveImportReader();
    const epoch = scopeEpochRef.current;
    const reqId = ++importReadReqIdRef.current;
    setShareError(null);
    setShareNotice("共有ファイルを読み込み中です...");
    importReadingRef.current = true;
    setImportReading(true);

    if (typeof FileReader === "undefined") {
      importReadingRef.current = false;
      setImportReading(false);
      setShareNotice(null);
      setShareError("この環境ではファイル読み込みを利用できません。内容を直接貼り付けてください。");
      return;
    }

    const reader = new FileReader();
    activeImportReaderRef.current = reader;

    const isStale = () =>
      !mountedRef.current ||
      !openRef.current ||
      scopeEpochRef.current !== epoch ||
      importReadReqIdRef.current !== reqId;

    const finalize = () => {
      if (activeImportReaderRef.current === reader) {
        activeImportReaderRef.current = null;
      }
      if (!isStale()) {
        importReadingRef.current = false;
        setImportReading(false);
      }
    };

    reader.onload = () => {
      if (isStale()) return;
      finalize();
      if (typeof reader.result !== "string") {
        setShareNotice(null);
        setShareError("共有ファイルをテキストとして読み込めませんでした。");
        return;
      }
      if (utf8ByteLength(reader.result) > MAX_BONE_IMPORT_BYTES) {
        setShareNotice(null);
        setShareError(
          "ファイルサイズが大きすぎます（上限 2 MB）。内容を分割して再度選択してください。",
        );
        return;
      }
      setImportDraft(reader.result);
      setShareError(null);
      setShareNotice("共有ファイルを読み込み欄へ反映しました。「読込」で確定します。");
    };

    reader.onerror = () => {
      if (isStale()) return;
      finalize();
      setShareNotice(null);
      setShareError("ファイルの読み込みに失敗しました。ファイル内容と権限を確認してください。");
    };

    reader.onabort = () => {
      if (isStale()) return;
      finalize();
      setShareNotice(null);
      setShareError("ファイルの読み込みが中断されました。再度選択してください。");
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (!isStale()) {
        finalize();
        setShareNotice(null);
        setShareError("ファイルの読み込みを開始できませんでした。");
      }
    }
  };

  const handleRequestCloseModal = () => {
    if (importReadingRef.current) {
      setShareNotice(null);
      setShareError("ファイル読み込み中です。完了するまでお待ちください。");
      return;
    }
    boneDeformEvalActions.setPlayingMotionLoop(false);
    onClose();
  };

  const handleToggleShareDrawer = () => {
    if (importReadingRef.current) {
      setShareNotice(null);
      setShareError("ファイル読み込み中です。完了するまでお待ちください。");
      return;
    }
    setShowShareDrawer((prev) => !prev);
    setShareNotice(null);
    setShareError(null);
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

  const modalNode = (
    <div
      data-testid="bone-deform-eval-studio-modal"
      role="dialog"
      aria-modal="true"
      aria-label="切り絵ボーン・重み付きメッシュ変形 比較評価スタジオ"
      onPointerDown={(e) => {
        const isBackdrop = e.button === 0 && e.target === e.currentTarget;
        backdropMouseDownRef.current = isBackdrop;
        if (isBackdrop && importReadingRef.current) {
          setShareNotice(null);
          setShareError("ファイル読み込み中です。完了するまでお待ちください。");
        }
        backdropGuardRef.current.pointerDown({
          pointerId: e.pointerId,
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onPointerUp={(e) => {
        backdropGuardRef.current.pointerUp({
          pointerId: e.pointerId,
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onPointerCancel={(e) => {
        backdropGuardRef.current.pointerCancel(e.pointerId);
      }}
      onMouseDown={(e) => {
        const isBackdrop = e.button === 0 && e.target === e.currentTarget;
        backdropMouseDownRef.current = isBackdrop;
        if (isBackdrop && importReadingRef.current) {
          setShareNotice(null);
          setShareError("ファイル読み込み中です。完了するまでお待ちください。");
        }
        backdropGuardRef.current.mouseDown({
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      onMouseUp={(e) => {
        backdropGuardRef.current.mouseUp({
          button: e.button,
          isBackdropTarget: e.target === e.currentTarget,
        });
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 backdrop-blur-[1px] sm:p-3"
    >
      <div
        ref={dialogRef}
        className="flex max-h-[94vh] w-[98vw] max-w-[1260px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl sm:max-h-[92vh] sm:w-[96vw]"
      >
        {/* ヘッダー */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 sm:px-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <Bone className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <div className="min-w-0">
              <h2 className="m-0 break-words text-[13px] font-semibold leading-snug text-[var(--text-primary)]">
                切り絵ボーン・重み付きメッシュ変形 比較評価スタジオ
              </h2>
              <p className="m-0 truncate text-[11px] text-[var(--text-secondary)]">
                {projectState.baseArtwork.modelNameJa} ・ 表示衣装: {activeCostume.labelJa}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="bone-undo-btn"
              disabled={!canUndoBone}
              onClick={handleUndoBone}
              title="直前の調整操作を取り消し"
              aria-label="評価調整を取り消し"
              className="flex h-[26px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="bone-redo-btn"
              disabled={!canRedoBone}
              onClick={handleRedoBone}
              title="取り消した調整操作をやり直し"
              aria-label="評価調整をやり直し"
              className="flex h-[26px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <Redo2 className="h-3 w-3" />
              <span>進む</span>
            </button>
            <button
              type="button"
              data-testid="bone-share-toggle-btn"
              aria-expanded={showShareDrawer}
              disabled={importReading}
              onClick={handleToggleShareDrawer}
              className={`flex h-[26px] shrink-0 items-center gap-1 rounded-[3px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                showShareDrawer
                  ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Download className="h-3 w-3" />
              <span>台帳・共有</span>
            </button>
            <span
              data-testid="bone-local-safe-badge"
              className="hidden items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--tone-emerald-fg)] xl:inline-flex"
            >
              <ShieldCheck className="h-3 w-3 shrink-0" />
              <span>ローカル完結・元絵保護（外部送信 0 件）</span>
            </span>
            <button
              type="button"
              data-testid="bone-studio-close-btn"
              onClick={handleRequestCloseModal}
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
                  onClick={() => {
                    if (projectState.activeMotionPreset === preset.id) return;
                    recordHistoryBeforeChange();
                    boneDeformEvalActions.applyMotionPreset(preset.id, projectId);
                  }}
                  className={`rounded-[3px] border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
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
              className={`flex items-center gap-1 rounded-[3px] border px-2 py-1 text-[11px] font-medium ${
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

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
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
            role={storeState.lastNotice.tone === "warning" ? "alert" : "status"}
            aria-live={storeState.lastNotice.tone === "warning" ? "assertive" : "polite"}
            className={`flex items-start justify-between gap-2 border-b px-3.5 py-1.5 text-[11px] ${
              storeState.lastNotice.tone === "warning"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : storeState.lastNotice.tone === "success"
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
            }`}
          >
            <span className="min-w-0 break-words font-medium leading-snug">
              {storeState.lastNotice.messageJa}
            </span>
            <button
              type="button"
              onClick={() => boneDeformEvalActions.clearNotice()}
              className="shrink-0 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[10px] underline hover:bg-[var(--bg-hover)]"
            >
              閉じる
            </button>
          </div>
        )}

        {/* 開閉式 3 形式共有・JSON 安全取込引き出し */}
        {showShareDrawer && (
          <div
            data-testid="bone-share-drawer"
            className="w-full min-w-0 max-w-full shrink-0 space-y-1.5 overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-3.5 py-2"
          >
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <div className="flex shrink-0 items-center gap-1">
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
                    data-testid={`bone-export-format-${fmt.id}`}
                    onClick={() => setShareFormat(fmt.id)}
                    className={`h-[24px] shrink-0 rounded-[3px] border px-2 text-[10px] font-medium ${
                      shareFormat === fmt.id
                        ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {fmt.label}
                  </button>
                ))}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  data-testid="bone-export-copy-btn"
                  onClick={() => void handleCopyShareExport()}
                  className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Copy className="h-3 w-3" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="bone-export-download-btn"
                  onClick={handleDownloadShareExport}
                  className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3" />
                  <span>保存</span>
                </button>
                <button
                  type="button"
                  aria-label="台帳・共有パネルを閉じる"
                  onClick={handleToggleShareDrawer}
                  className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>

            <pre
              data-testid="bone-export-preview"
              className="m-0 max-h-[84px] w-full min-w-0 max-w-full overflow-auto break-all whitespace-pre-wrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-secondary)]"
            >
              {shareExportText}
            </pre>

            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <div className="flex shrink-0 items-center gap-1.5">
                <label
                  htmlFor="bone-import-policy"
                  className="shrink-0 text-[10px] font-medium text-[var(--text-secondary)]"
                >
                  重複時
                </label>
                <select
                  id="bone-import-policy"
                  data-testid="bone-import-policy"
                  value={importPolicy}
                  onChange={(e) => setImportPolicy(e.target.value as BoneEvalImportPolicy)}
                  className="h-[24px] rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
                >
                  <option value="skip">無視</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名追加</option>
                </select>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <input
                  ref={importFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    handlePickImportFile(file);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  data-testid="bone-import-file-btn"
                  disabled={importReading}
                  onClick={() => importFileInputRef.current?.click()}
                  className="flex h-[24px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  <FileUp className="h-3 w-3" />
                  <span>{importReading ? "読込中..." : "ファイル"}</span>
                </button>
                <button
                  type="button"
                  data-testid="bone-import-apply-btn"
                  disabled={importReading}
                  onClick={handleApplyJsonImport}
                  className="h-[24px] shrink-0 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:border-[var(--accent-focus)] enabled:hover:bg-[var(--tone-blue-bg-hover)] enabled:hover:text-[var(--tone-blue-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  読込
                </button>
              </div>
            </div>

            <textarea
              data-testid="bone-import-textarea"
              value={importDraft}
              onChange={(e) => {
                setImportDraft(e.target.value);
                setShareError(null);
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e) || e.repeat) return;
              }}
              rows={2}
              placeholder="共有 JSON データを貼り付けて「読込」を押してください（既存の採用済み姿勢は保護されます）"
              className="w-full min-w-0 max-w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
            />

            {shareNotice && (
              <p
                role="status"
                aria-live="polite"
                data-testid="bone-share-notice"
                className="m-0 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
              >
                {shareNotice}
              </p>
            )}
            {shareError && (
              <p
                role="alert"
                aria-live="assertive"
                data-testid="bone-share-error"
                className="m-0 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {shareError}
              </p>
            )}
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
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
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
                <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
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
                      className={`rounded-[3px] border px-2 py-0.5 text-[11px] font-medium ${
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
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <div className="flex shrink-0 items-center overflow-hidden rounded-[3px] border border-[var(--border-default)]">
                    <button
                      type="button"
                      data-testid="bone-ab-slot-a-btn"
                      aria-pressed={currentAbPair.activeSlot === "A"}
                      onClick={() => handleSwitchAbSlot("A")}
                      className={`px-2 py-0.5 text-[10px] font-semibold ${
                        currentAbPair.activeSlot === "A"
                          ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      A案
                    </button>
                    <button
                      type="button"
                      data-testid="bone-ab-slot-b-btn"
                      aria-pressed={currentAbPair.activeSlot === "B"}
                      onClick={() => handleSwitchAbSlot("B")}
                      className={`border-l border-[var(--border-default)] px-2 py-0.5 text-[10px] font-semibold ${
                        currentAbPair.activeSlot === "B"
                          ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      B案
                    </button>
                  </div>
                  <span
                    data-testid="bone-ab-diff-badge"
                    className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                      abDiffCount > 0
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                    }`}
                  >
                    差分 {abDiffCount}項目
                  </span>
                  <button
                    type="button"
                    data-testid="bone-reset-angles-btn"
                    onClick={() => {
                      recordHistoryBeforeChange();
                      boneDeformEvalActions.applyMotionPreset("rest", projectId);
                    }}
                    className="flex shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>基準姿勢へ戻す</span>
                  </button>
                </div>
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
                      <span className="font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums">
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
                        (val) => {
                          recordHistoryBeforeChange();
                          boneDeformEvalActions.setLiveAngles({ [slider.key]: val }, projectId);
                        },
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
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-3">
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
                    className={`flex items-center justify-center gap-1 rounded-[3px] border px-2 py-1 text-[11px] font-semibold transition-colors ${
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
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                    <span>現在の姿勢を採用済みとして保護保存</span>
                    <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                      肩 {projectState.liveAngles.shoulderDeg}° / ひじ{" "}
                      {projectState.liveAngles.elbowDeg}° / 手首 {projectState.liveAngles.wristDeg}°
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <input
                      type="text"
                      data-testid="bone-new-pose-name-input"
                      value={newPoseName}
                      onChange={(e) => setNewPoseName(e.target.value)}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e) || e.repeat) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                        }
                      }}
                      placeholder="姿勢名（例: 高く手を振る姿勢）"
                      className="min-w-[140px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      data-testid="bone-save-pose-btn"
                      onClick={handleSavePose}
                      className="flex shrink-0 items-center gap-1 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:border-[var(--accent-focus)] enabled:hover:bg-[var(--tone-blue-bg-hover)] enabled:hover:text-[var(--tone-blue-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                    >
                      <Save className="h-3 w-3" />
                      <span>姿勢保存</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    value={newPoseNote}
                    onChange={(e) => setNewPoseNote(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e) || e.repeat) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                      }
                    }}
                    placeholder="保存メモ（任意）"
                    className="w-full rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
                  />
                </div>

                {/* 採用済み姿勢一覧と別場面への適用 */}
                <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                    <span>採用済み姿勢ライブラリ（不変保護）</span>
                    <span className="flex items-center gap-2 font-mono text-[10px] font-normal text-[var(--text-secondary)]">
                      <span data-testid="bone-pose-count">
                        表示 {filteredSortedPoses.length} / {projectState.savedPoses.length} 件
                      </span>
                      <span>実再利用 {projectState.actualReuseCount} 回</span>
                    </span>
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <input
                      type="search"
                      data-testid="bone-pose-search-input"
                      value={poseSearch}
                      onChange={(e) => setPoseSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e) || e.repeat) return;
                      }}
                      placeholder="姿勢名・メモで検索..."
                      className="h-[24px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                    {poseSearch.trim().length > 0 && (
                      <button
                        type="button"
                        data-testid="bone-pose-search-clear-btn"
                        onClick={() => setPoseSearch("")}
                        className="h-[24px] shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        解除
                      </button>
                    )}
                  </div>
                  <div className="flex flex-col gap-1">
                    {filteredSortedPoses.length === 0 ? (
                      <p
                        data-testid="bone-pose-empty"
                        className="m-0 rounded-[3px] border border-dashed border-[var(--border-subtle)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]"
                      >
                        条件に一致する採用済み姿勢がありません。
                      </p>
                    ) : (
                      filteredSortedPoses.map((pose, idx) => {
                        const selected = pose.poseId === effectiveSelectedPoseId;
                        const isFav = currentFavoriteNames.some(
                          (n) => n.toLowerCase() === pose.nameJa.trim().toLowerCase(),
                        );
                        return (
                          <div
                            key={pose.poseId}
                            data-testid={`bone-pose-row-${idx}`}
                            className={`flex items-center justify-between gap-1.5 rounded-[3px] border px-2 py-1.5 text-[10px] ${
                              selected
                                ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                            }`}
                          >
                            <button
                              type="button"
                              data-testid={`bone-pose-fav-${idx}`}
                              aria-pressed={isFav}
                              aria-label={`${pose.nameJa}を${isFav ? "お気に入り解除" : "お気に入り登録"}`}
                              title={isFav ? "お気に入り解除" : "先頭へお気に入り固定"}
                              onClick={() => handleTogglePoseFavorite(pose.nameJa)}
                              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border ${
                                isFav
                                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                            </button>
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
                      })
                    )}
                  </div>
                </div>

                {/* 別場面スロットへの適用と片方だけの独立修正 */}
                <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">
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
                            onClick={() => {
                              recordHistoryBeforeChange();
                              boneDeformEvalActions.applyPoseToScene(
                                effectiveSelectedPoseId,
                                idx,
                                projectId,
                              );
                            }}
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
                      <div className="flex flex-wrap items-center justify-between gap-1 font-semibold text-[var(--text-primary)]">
                        <span className="min-w-0">{activeScene.titleJa} の独立修正</span>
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
                            (val) => {
                              recordHistoryBeforeChange();
                              boneDeformEvalActions.editScenePose(
                                projectState.activeSceneIndex,
                                { angles: { elbowDeg: val } },
                                projectId,
                              );
                            },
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
                            (val) => {
                              recordHistoryBeforeChange();
                              boneDeformEvalActions.editScenePose(
                                projectState.activeSceneIndex,
                                { sleeveCorrection: val / 100 },
                                projectId,
                              );
                            },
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
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">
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
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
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

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
                    <label className="flex min-w-0 flex-col gap-0.5 text-[var(--text-secondary)]">
                      <span>手作業 1回あたり(分)</span>
                      <input
                        ref={manualInputRef}
                        type="number"
                        data-testid="bone-manual-handwork-input"
                        min={1}
                        max={MAX_MANUAL_HANDWORK_MINUTES}
                        step={1}
                        value={manualHandworkDraft}
                        onChange={(e) => {
                          skipManualBlurCommitRef.current = false;
                          setManualInputError(null);
                          setManualHandworkDraft(e.target.value);
                        }}
                        onBlur={() => {
                          if (skipManualBlurCommitRef.current) {
                            skipManualBlurCommitRef.current = false;
                            return;
                          }
                          commitManualHandworkDraft();
                        }}
                        onKeyDown={(e) => {
                          if (isImeComposingKeyEvent(e) || e.repeat) return;
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            skipManualBlurCommitRef.current = true;
                            setManualInputError(null);
                            setManualHandworkDraft(
                              String(projectState.manualHandworkMinutesPerScene),
                            );
                            e.currentTarget.blur();
                          } else if (e.key === "Enter") {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                        }}
                        className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                      />
                    </label>
                  </div>
                  {manualInputError && (
                    <p
                      role="alert"
                      aria-live="assertive"
                      data-testid="bone-manual-handwork-error"
                      className="m-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {manualInputError}
                    </p>
                  )}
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
                      <div className="mt-0.5 flex flex-wrap items-start gap-1.5">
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
                          className="shrink-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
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
                        <span className="w-full min-w-0 break-words text-[10px] leading-snug text-[var(--text-secondary)] sm:min-w-[140px] sm:flex-1">
                          {row.reasonJa}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* 比較評価レポート（コピー可能・内部 ID 非露出） */}
                <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                      <AlertTriangle className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                      <span>採否・時間・衣装保護 比較レポート</span>
                    </span>
                    <button
                      type="button"
                      data-testid="bone-copy-report-btn"
                      onClick={handleCopyReport}
                      className="flex shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Copy className="h-3 w-3" />
                      <span>{copiedReport ? "コピー済み" : "レポートをコピー"}</span>
                    </button>
                  </div>
                  {copiedReport && (
                    <div
                      role="status"
                      aria-live="polite"
                      data-testid="bone-copy-status"
                      className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-emerald-fg)]"
                    >
                      比較レポートをクリップボードへコピーしました。
                    </div>
                  )}
                  {copyError && (
                    <div
                      role="alert"
                      aria-live="assertive"
                      data-testid="bone-copy-error"
                      className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {copyError}
                    </div>
                  )}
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

  const canPortal =
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function" &&
    typeof document !== "undefined" &&
    Boolean(document.body);
  return canPortal ? createPortal(modalNode, document.body) : modalNode;
}
