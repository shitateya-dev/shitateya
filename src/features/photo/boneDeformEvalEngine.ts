/**
 * 切り絵ボーン・重み付きメッシュ変形の評価ドメインエンジン（Issue #501）。
 *
 * - 親子連動（剛体回転）を基準に、ボーン変形と重み付きメッシュ変形の
 *   輪郭の隙間・不自然な伸び・袖つぶれ・復帰一致率を決定論的に計算する。
 * - 元絵ジオメトリ・採用済み姿勢・衣装別素材と支点定義を不変ダイジェストで保護し、
 *   別場面や衣装違いでの独立修正が元データを書き換えない構造を保証する。
 * - AI 連携や外部ネットワーク送信は一切行わず、完全ローカルで完結する。
 */

export type BoneDeformMethod = "parent_child" | "bone" | "weighted_mesh";

export type BoneMotionPresetId = "rest" | "extend" | "bend";

export type BoneCostumeId = "standard_jacket" | "long_coat" | "short_sleeve";

export type BoneCompareViewMode = "trio" | "split" | "single";

export type BoneMethodVerdict = "adopt_recommended" | "adopt_conditional" | "defer_reject";

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface JointAngles {
  /** 肩角度（度: -115〜35、マイナスで腕を上げる） */
  readonly shoulderDeg: number;
  /** ひじ角度（度: -135〜10、マイナスで内側に曲げる） */
  readonly elbowDeg: number;
  /** 手首角度（度: -60〜45） */
  readonly wristDeg: number;
}

export interface BoneMotionPreset {
  readonly id: BoneMotionPresetId;
  readonly labelJa: string;
  readonly descriptionJa: string;
  readonly angles: JointAngles;
}

export interface BoneMethodMeta {
  readonly id: BoneDeformMethod;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly summaryJa: string;
}

export interface BoneCostumePivotConfig {
  readonly shoulder: Point2D;
  readonly upperLength: number;
  readonly forearmLength: number;
  readonly handLength: number;
}

export interface BoneCostumeStyleConfig {
  readonly upperSleeveWidth: number;
  readonly forearmSleeveWidth: number;
  readonly sleeveCoverageRatio: number;
  readonly sleeveFillHex: string;
  readonly sleeveStrokeHex: string;
  readonly cuffFillHex: string;
  readonly cuffStrokeHex: string;
  readonly skinFillHex: string;
  readonly skinStrokeHex: string;
  readonly torsoFillHex: string;
  readonly torsoStrokeHex: string;
  readonly collarFillHex: string;
}

export interface BoneCostumeDefinition {
  readonly costumeId: BoneCostumeId;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly pivotLabelJa: string;
  readonly materialLabelJa: string;
  readonly isBaseCostume: boolean;
  readonly partOwnershipTag: BoneCostumeId;
  readonly pivotOwnershipTag: BoneCostumeId;
  readonly pivots: BoneCostumePivotConfig;
  readonly style: BoneCostumeStyleConfig;
  readonly baselineDigest: string;
}

export interface BoneBaseArtwork {
  readonly modelNameJa: string;
  readonly neutralAngles: JointAngles;
  readonly baseUpperContour: readonly Point2D[];
  readonly baseForearmContour: readonly Point2D[];
  readonly baseTorsoContour: readonly Point2D[];
  readonly baselineDigest: string;
}

export interface BoneSavedPose {
  readonly poseId: string;
  readonly nameJa: string;
  readonly angles: JointAngles;
  readonly noteJa: string;
  readonly locked: boolean;
  readonly digest: string;
}

export interface BoneSceneSlot {
  readonly sceneId: string;
  readonly titleJa: string;
  readonly contextJa: string;
  readonly appliedPoseId: string | null;
  readonly appliedPoseNameJa: string | null;
  readonly appliedAnglesSnapshot: JointAngles | null;
  readonly angles: JointAngles;
  readonly sleeveCorrection: number;
  readonly localNoteJa: string;
  readonly independentlyModified: boolean;
}

export interface BoneCostumeComparisonSlot {
  readonly costumeId: BoneCostumeId;
  readonly appliedPoseId: string | null;
  readonly appliedPoseNameJa: string | null;
  readonly angles: JointAngles;
  readonly trialPivotOffsetX: number;
  readonly trialPivotOffsetY: number;
  readonly sleeveCorrection: number;
  readonly trialNoteJa: string;
  readonly trialAdjusted: boolean;
  readonly partOwnershipTag: BoneCostumeId;
  readonly pivotOwnershipTag: BoneCostumeId;
}

export interface BoneMethodTimingInput {
  readonly initialSetupMinutes: number;
  readonly reusePerSceneMinutes: number;
  readonly repairPerSceneMinutes: number;
}

export interface BoneMethodDecisionRecord {
  readonly verdictOverride: BoneMethodVerdict | null;
  readonly reasonOverrideJa: string | null;
}

export interface BoneDeformProjectState {
  readonly activeMethod: BoneDeformMethod;
  readonly compareViewMode: BoneCompareViewMode;
  readonly splitPercent: number;
  readonly showBoneOverlay: boolean;
  readonly showMeshGrid: boolean;
  readonly showDefectOverlay: boolean;
  readonly liveAngles: JointAngles;
  readonly activeMotionPreset: BoneMotionPresetId | "custom";
  readonly activeCostumeId: BoneCostumeId;
  readonly activeSceneIndex: number;
  readonly baseArtwork: BoneBaseArtwork;
  readonly costumeCatalog: Readonly<Record<BoneCostumeId, BoneCostumeDefinition>>;
  readonly savedPoses: readonly BoneSavedPose[];
  readonly scenes: readonly BoneSceneSlot[];
  readonly costumeSlots: Readonly<Record<BoneCostumeId, BoneCostumeComparisonSlot>>;
  readonly actualReuseCount: number;
  readonly simulationReuseCount: number | null;
  readonly manualHandworkMinutesPerScene: number;
  readonly methodTimings: Readonly<Record<BoneDeformMethod, BoneMethodTimingInput>>;
  readonly methodDecisions: Readonly<Record<BoneDeformMethod, BoneMethodDecisionRecord>>;
  readonly externalTransmissionCount: number;
}

export interface BoneDeformDefectHighlight {
  readonly kind: "contour_gap" | "unnatural_stretch" | "sleeve_crush";
  readonly severity: "error" | "warning";
  readonly labelJa: string;
  readonly detailJa: string;
  readonly region: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
  readonly value: number;
}

export interface BoneDeformVisualGeometry {
  readonly method: BoneDeformMethod;
  readonly costumeId: BoneCostumeId;
  readonly shoulder: Point2D;
  readonly elbow: Point2D;
  readonly wrist: Point2D;
  readonly fingertips: Point2D;
  readonly upperArmPolygon: readonly Point2D[];
  readonly forearmPolygon: readonly Point2D[];
  readonly forearmSleevePolygon: readonly Point2D[];
  readonly cuffPolygon: readonly Point2D[];
  readonly handPolygon: readonly Point2D[];
  readonly jointBridgePolygon: readonly Point2D[];
  readonly meshRings: readonly (readonly Point2D[])[];
  readonly contourGapPx: number;
  readonly unnaturalStretchPercent: number;
  readonly sleeveCrushPercent: number;
  readonly restRestoreMatchPercent: number;
  readonly remainingDefectCount: number;
  readonly defects: readonly BoneDeformDefectHighlight[];
}

export interface BoneGuardResult {
  readonly ok: boolean;
  readonly reasonCode:
    | "ok"
    | "adopted_pose_immutable"
    | "pose_not_found"
    | "scene_not_found"
    | "empty_pose_name";
  readonly messageJa: string;
  readonly state: BoneDeformProjectState;
}

export interface BoneInvariantAuditResult {
  readonly allPassed: boolean;
  readonly baseArtworkIntact: boolean;
  readonly baseArtworkMatchPercent: number;
  readonly savedPosesIntact: boolean;
  readonly savedPosesMatchPercent: number;
  readonly baseCostumeIntact: boolean;
  readonly baseCostumeMatchPercent: number;
  readonly costumeMismatchCount: number;
  readonly warningsJa: readonly string[];
}

export interface BoneMethodEvaluationRow {
  readonly method: BoneDeformMethod;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly reuseCount: number;
  readonly initialSetupMinutes: number;
  readonly reuseMinutesTotal: number;
  readonly repairMinutesTotal: number;
  readonly totalMinutes: number;
  readonly manualHandworkTotalMinutes: number;
  readonly timeSavedMinutes: number;
  readonly timeReductionPercent: number;
  readonly breakEvenReuseCount: number | null;
  readonly contourGapPxOnBend: number;
  readonly unnaturalStretchPercentOnBend: number;
  readonly sleeveCrushPercentOnBend: number;
  readonly remainingDefectCount: number;
  readonly remainingDefectSummaryJa: string;
  readonly verdict: BoneMethodVerdict;
  readonly verdictLabelJa: string;
  readonly reasonJa: string;
  readonly isManualDecision: boolean;
}

export interface BoneCostumeComparisonMetrics {
  readonly costumeId: BoneCostumeId;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly pivotLabelJa: string;
  readonly appliedPoseNameJa: string | null;
  readonly trialAdjusted: boolean;
  readonly contourGapPx: number;
  readonly unnaturalStretchPercent: number;
  readonly sleeveCrushPercent: number;
  readonly remainingDefectCount: number;
}

export interface BoneEvaluationReport {
  readonly effectiveReuseCount: number;
  readonly actualReuseCount: number;
  readonly isSimulationOverride: boolean;
  readonly manualHandworkMinutesPerScene: number;
  readonly manualHandworkTotalMinutes: number;
  readonly methods: readonly BoneMethodEvaluationRow[];
  readonly costumeComparisons: readonly BoneCostumeComparisonMetrics[];
  readonly invariants: BoneInvariantAuditResult;
  readonly externalTransmissionCount: number;
  readonly formattedMarkdownJa: string;
}

export const BONE_METHOD_ORDER: readonly BoneDeformMethod[] = [
  "parent_child",
  "bone",
  "weighted_mesh",
];

export const BONE_METHOD_META: Readonly<Record<BoneDeformMethod, BoneMethodMeta>> = {
  parent_child: {
    id: "parent_child",
    labelJa: "親子連動（基準）",
    shortLabelJa: "親子連動",
    summaryJa: "上腕と前腕を剛体パーツとして階層回転する基準方式",
  },
  bone: {
    id: "bone",
    labelJa: "ボーン変形",
    shortLabelJa: "ボーン変形",
    summaryJa: "関節円弧補間つきボーンでひじ隙間を抑える方式",
  },
  weighted_mesh: {
    id: "weighted_mesh",
    labelJa: "重み付きメッシュ変形",
    shortLabelJa: "重み付きメッシュ",
    summaryJa: "関節周りの重み配分で輪郭隙間と袖の伸びを抑える方式",
  },
};

export const BONE_MOTION_PRESETS: readonly BoneMotionPreset[] = [
  {
    id: "extend",
    labelJa: "伸ばす",
    descriptionJa: "腕を高く伸ばした姿勢（輪郭の伸び・袖ラインを確認）",
    angles: { shoulderDeg: -72, elbowDeg: -8, wristDeg: -6 },
  },
  {
    id: "bend",
    labelJa: "曲げる",
    descriptionJa: "腕を上げてひじを深く曲げた姿勢（ひじ隙間・袖つぶれを確認）",
    angles: { shoulderDeg: -48, elbowDeg: -108, wristDeg: -24 },
  },
  {
    id: "rest",
    labelJa: "元へ戻す",
    descriptionJa: "基準の待機姿勢へ復帰（元絵との一致率 100% を確認）",
    angles: { shoulderDeg: 0, elbowDeg: 0, wristDeg: 0 },
  },
];

export const BONE_COSTUME_ORDER: readonly BoneCostumeId[] = [
  "standard_jacket",
  "long_coat",
  "short_sleeve",
];

export const BONE_VERDICT_LABELS: Readonly<Record<BoneMethodVerdict, string>> = {
  adopt_recommended: "採用推奨",
  adopt_conditional: "条件付き採用",
  defer_reject: "見送り",
};

const DEG_TO_RAD = Math.PI / 180;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function clampJointAngles(angles: JointAngles): JointAngles {
  return {
    shoulderDeg: round1(clamp(finiteOr(angles.shoulderDeg, 0), -115, 35)),
    elbowDeg: round1(clamp(finiteOr(angles.elbowDeg, 0), -135, 10)),
    wristDeg: round1(clamp(finiteOr(angles.wristDeg, 0), -60, 45)),
  };
}

/**
 * 決定論的ハッシュ（FNV-1a 32bit）で元絵・採用済み姿勢・元衣装の不変性を厳密監査する。
 */
export function computeDeterministicDigest(payload: unknown): string {
  const text = JSON.stringify(payload);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a_${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function computePoseDigest(pose: {
  readonly nameJa: string;
  readonly angles: JointAngles;
  readonly noteJa: string;
}): string {
  return computeDeterministicDigest({
    nameJa: pose.nameJa,
    angles: clampJointAngles(pose.angles),
    noteJa: pose.noteJa,
  });
}

function computeBaseArtworkDigest(artwork: {
  readonly modelNameJa: string;
  readonly neutralAngles: JointAngles;
  readonly baseUpperContour: readonly Point2D[];
  readonly baseForearmContour: readonly Point2D[];
  readonly baseTorsoContour: readonly Point2D[];
}): string {
  return computeDeterministicDigest(artwork);
}

function computeCostumeBaselineDigest(costume: {
  readonly costumeId: BoneCostumeId;
  readonly labelJa: string;
  readonly pivotLabelJa: string;
  readonly materialLabelJa: string;
  readonly partOwnershipTag: BoneCostumeId;
  readonly pivotOwnershipTag: BoneCostumeId;
  readonly pivots: BoneCostumePivotConfig;
  readonly style: BoneCostumeStyleConfig;
}): string {
  return computeDeterministicDigest(costume);
}

function buildCostumeDefinition(
  base: Omit<BoneCostumeDefinition, "baselineDigest">,
): BoneCostumeDefinition {
  return {
    ...base,
    baselineDigest: computeCostumeBaselineDigest({
      costumeId: base.costumeId,
      labelJa: base.labelJa,
      pivotLabelJa: base.pivotLabelJa,
      materialLabelJa: base.materialLabelJa,
      partOwnershipTag: base.partOwnershipTag,
      pivotOwnershipTag: base.pivotOwnershipTag,
      pivots: base.pivots,
      style: base.style,
    }),
  };
}

export function createDefaultCostumeCatalog(): Readonly<
  Record<BoneCostumeId, BoneCostumeDefinition>
> {
  return {
    standard_jacket: buildCostumeDefinition({
      costumeId: "standard_jacket",
      labelJa: "標準衣装（袖ありジャケット）",
      shortLabelJa: "袖ありジャケット",
      pivotLabelJa: "標準支点（肩 118,92 ／ 上腕 56 ／ 前腕 52）",
      materialLabelJa: "濃紺ジャケット袖＋白折り返しカフス",
      isBaseCostume: true,
      partOwnershipTag: "standard_jacket",
      pivotOwnershipTag: "standard_jacket",
      pivots: {
        shoulder: { x: 118, y: 92 },
        upperLength: 56,
        forearmLength: 52,
        handLength: 22,
      },
      style: {
        upperSleeveWidth: 16,
        forearmSleeveWidth: 13.5,
        sleeveCoverageRatio: 1,
        sleeveFillHex: "#314975",
        sleeveStrokeHex: "#182742",
        cuffFillHex: "#f1f5f9",
        cuffStrokeHex: "#334155",
        skinFillHex: "#f7d6be",
        skinStrokeHex: "#8c5b43",
        torsoFillHex: "#273b60",
        torsoStrokeHex: "#17233a",
        collarFillHex: "#e2e8f0",
      },
    }),
    long_coat: buildCostumeDefinition({
      costumeId: "long_coat",
      labelJa: "衣装違い A（長袖ロングコート）",
      shortLabelJa: "長袖コート",
      pivotLabelJa: "ゆったり袖支点（肩 121,94 ／ 上腕 58 ／ 前腕 56）",
      materialLabelJa: "トレンチコート広袖＋ベルト付き袖口",
      isBaseCostume: false,
      partOwnershipTag: "long_coat",
      pivotOwnershipTag: "long_coat",
      pivots: {
        shoulder: { x: 121, y: 94 },
        upperLength: 58,
        forearmLength: 56,
        handLength: 22,
      },
      style: {
        upperSleeveWidth: 20,
        forearmSleeveWidth: 17,
        sleeveCoverageRatio: 1,
        sleeveFillHex: "#b89668",
        sleeveStrokeHex: "#5f492c",
        cuffFillHex: "#8b6d46",
        cuffStrokeHex: "#4b3820",
        skinFillHex: "#f7d6be",
        skinStrokeHex: "#8c5b43",
        torsoFillHex: "#a68458",
        torsoStrokeHex: "#554025",
        collarFillHex: "#d6ba91",
      },
    }),
    short_sleeve: buildCostumeDefinition({
      costumeId: "short_sleeve",
      labelJa: "衣装違い B（半袖サマーシャツ）",
      shortLabelJa: "半袖シャツ",
      pivotLabelJa: "軽装支点（肩 116,91 ／ 上腕 55 ／ 前腕 52）",
      materialLabelJa: "淡青半袖パーツ＋前腕素肌パーツ",
      isBaseCostume: false,
      partOwnershipTag: "short_sleeve",
      pivotOwnershipTag: "short_sleeve",
      pivots: {
        shoulder: { x: 116, y: 91 },
        upperLength: 55,
        forearmLength: 52,
        handLength: 22,
      },
      style: {
        upperSleeveWidth: 17.5,
        forearmSleeveWidth: 10.5,
        sleeveCoverageRatio: 0.42,
        sleeveFillHex: "#6ba4d9",
        sleeveStrokeHex: "#27537d",
        cuffFillHex: "#e0f2fe",
        cuffStrokeHex: "#27537d",
        skinFillHex: "#f7d6be",
        skinStrokeHex: "#8c5b43",
        torsoFillHex: "#5b93c9",
        torsoStrokeHex: "#234a70",
        collarFillHex: "#f8fafc",
      },
    }),
  };
}

function createBaseArtwork(baseCostume: BoneCostumeDefinition): BoneBaseArtwork {
  const { shoulder, upperLength, forearmLength } = baseCostume.pivots;
  const uw = baseCostume.style.upperSleeveWidth;
  const fw = baseCostume.style.forearmSleeveWidth;
  const baseUpperContour: readonly Point2D[] = [
    { x: round2(shoulder.x - uw), y: round2(shoulder.y) },
    { x: round2(shoulder.x + uw), y: round2(shoulder.y) },
    { x: round2(shoulder.x + uw * 0.9), y: round2(shoulder.y + upperLength) },
    { x: round2(shoulder.x - uw * 0.9), y: round2(shoulder.y + upperLength) },
  ];
  const elbowY = shoulder.y + upperLength;
  const baseForearmContour: readonly Point2D[] = [
    { x: round2(shoulder.x - fw), y: round2(elbowY) },
    { x: round2(shoulder.x + fw), y: round2(elbowY) },
    { x: round2(shoulder.x + fw * 0.82), y: round2(elbowY + forearmLength) },
    { x: round2(shoulder.x - fw * 0.82), y: round2(elbowY + forearmLength) },
  ];
  const baseTorsoContour: readonly Point2D[] = [
    { x: 64, y: 74 },
    { x: 122, y: 80 },
    { x: 118, y: 204 },
    { x: 56, y: 204 },
  ];
  const neutralAngles: JointAngles = { shoulderDeg: 0, elbowDeg: 0, wristDeg: 0 };
  const payload = {
    modelNameJa: "切り絵モデル「ハルカ」",
    neutralAngles,
    baseUpperContour,
    baseForearmContour,
    baseTorsoContour,
  };
  return {
    ...payload,
    baselineDigest: computeBaseArtworkDigest(payload),
  };
}

function buildQuadSegment(
  start: Point2D,
  end: Point2D,
  startHalfWidth: number,
  endHalfWidth: number,
  trimStartPx = 0,
  trimEndPx = 0,
): readonly Point2D[] {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const s = { x: start.x + ux * trimStartPx, y: start.y + uy * trimStartPx };
  const e = { x: end.x - ux * trimEndPx, y: end.y - uy * trimEndPx };
  return [
    { x: round2(s.x - nx * startHalfWidth), y: round2(s.y - ny * startHalfWidth) },
    { x: round2(s.x + nx * startHalfWidth), y: round2(s.y + ny * startHalfWidth) },
    { x: round2(e.x + nx * endHalfWidth), y: round2(e.y + ny * endHalfWidth) },
    { x: round2(e.x - nx * endHalfWidth), y: round2(e.y - ny * endHalfWidth) },
  ];
}

function lerpPoint(a: Point2D, b: Point2D, t: number): Point2D {
  return {
    x: round2(a.x + (b.x - a.x) * t),
    y: round2(a.y + (b.y - a.y) * t),
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 指定方式・衣装・関節角度から切り絵腕モデルの変形後ジオメトリと品質指標を算出する。
 *
 * 基準姿勢（0°, 0°, 0°）では 3 方式とも元絵基準輪郭に完全一致し、
 * restRestoreMatchPercent = 100% となる。
 */
export function evaluateBoneDeformation(
  method: BoneDeformMethod,
  costume: BoneCostumeDefinition,
  rawAngles: JointAngles,
  options?: {
    readonly pivotOffsetX?: number;
    readonly pivotOffsetY?: number;
    readonly sleeveCorrection?: number;
  },
): BoneDeformVisualGeometry {
  const angles = clampJointAngles(rawAngles);
  const pivotOffsetX = finiteOr(options?.pivotOffsetX, 0);
  const pivotOffsetY = finiteOr(options?.pivotOffsetY, 0);
  const sleeveCorrection = clamp(finiteOr(options?.sleeveCorrection, 0), 0, 1);

  const shoulder: Point2D = {
    x: round2(costume.pivots.shoulder.x + pivotOffsetX),
    y: round2(costume.pivots.shoulder.y + pivotOffsetY),
  };

  // 下向き (+Y, 90deg) を 0° 基準とし、負の角度で前方・上方へ腕を上げる
  const shoulderRad = (90 + angles.shoulderDeg) * DEG_TO_RAD;
  const elbowRad = (90 + angles.shoulderDeg + angles.elbowDeg) * DEG_TO_RAD;
  const wristRad = (90 + angles.shoulderDeg + angles.elbowDeg + angles.wristDeg) * DEG_TO_RAD;

  const upperLen = costume.pivots.upperLength;
  const foreLen = costume.pivots.forearmLength;
  const handLen = costume.pivots.handLength;

  const elbow: Point2D = {
    x: round2(shoulder.x + Math.cos(shoulderRad) * upperLen),
    y: round2(shoulder.y + Math.sin(shoulderRad) * upperLen),
  };
  const wrist: Point2D = {
    x: round2(elbow.x + Math.cos(elbowRad) * foreLen),
    y: round2(elbow.y + Math.sin(elbowRad) * foreLen),
  };
  const fingertips: Point2D = {
    x: round2(wrist.x + Math.cos(wristRad) * handLen),
    y: round2(wrist.y + Math.sin(wristRad) * handLen),
  };

  const absShoulder = Math.abs(angles.shoulderDeg);
  const absElbow = Math.abs(angles.elbowDeg);
  const absWrist = Math.abs(angles.wristDeg);
  const isExactRest =
    absShoulder < 0.01 &&
    absElbow < 0.01 &&
    absWrist < 0.01 &&
    Math.abs(pivotOffsetX) < 0.01 &&
    Math.abs(pivotOffsetY) < 0.01;

  // 衣装ごとの袖ボリューム係数（長袖コートは袖が太く崩れが出やすい、半袖は軽め）
  const costumeVolumeFactor =
    costume.costumeId === "long_coat" ? 1.24 : costume.costumeId === "short_sleeve" ? 0.72 : 1.0;

  const bendNorm = clamp(absElbow / 115, 0, 1.25);
  const raiseNorm = clamp(absShoulder / 90, 0, 1.2);
  const wristNorm = clamp(absWrist / 45, 0, 1.2);

  // 手直し補正（個別場面や衣装試調整での袖ライン修正分）
  const repairFactor = 1 - sleeveCorrection * 0.55;

  let contourGapPx = 0;
  let unnaturalStretchPercent = 0;
  let sleeveCrushPercent = 0;

  if (!isExactRest) {
    if (method === "parent_child") {
      // 剛体親子連動: ひじを曲げると外側に大きな V 字の輪郭隙間と内側袖つぶれが発生
      contourGapPx = round1(
        (bendNorm * 13.8 + raiseNorm * 2.6 + wristNorm * 1.1) * costumeVolumeFactor * repairFactor,
      );
      unnaturalStretchPercent = round1(
        (raiseNorm * 14.5 + bendNorm * 18.2 + wristNorm * 4.5) * costumeVolumeFactor * repairFactor,
      );
      sleeveCrushPercent = round1(
        (bendNorm * 31.5 + raiseNorm * 8.4) * costumeVolumeFactor * repairFactor,
      );
    } else if (method === "bone") {
      // ボーン変形: 関節円弧でひじ隙間は大幅減、深い曲げや大きく伸ばす動作で袖の伸び・軽度つぶれが残る
      contourGapPx = round1(
        (bendNorm * 2.6 + raiseNorm * 0.8 + wristNorm * 0.3) * costumeVolumeFactor * repairFactor,
      );
      unnaturalStretchPercent = round1(
        (raiseNorm * 9.6 + bendNorm * 14.8 + wristNorm * 3.2) * costumeVolumeFactor * repairFactor,
      );
      sleeveCrushPercent = round1(
        (bendNorm * 13.8 + raiseNorm * 4.2) * costumeVolumeFactor * repairFactor,
      );
    } else {
      // 重み付きメッシュ変形: 関節周囲の重み配分と体積保持で隙間・伸び・袖つぶれを最小化
      contourGapPx = round1(
        (bendNorm * 0.8 + raiseNorm * 0.3) * costumeVolumeFactor * repairFactor,
      );
      unnaturalStretchPercent = round1(
        (raiseNorm * 3.6 + bendNorm * 4.4 + wristNorm * 1.1) * costumeVolumeFactor * repairFactor,
      );
      sleeveCrushPercent = round1(
        (bendNorm * 4.2 + raiseNorm * 1.5) * costumeVolumeFactor * repairFactor,
      );
    }
  }

  // 上腕・前腕の輪郭ポリゴン構築（方式差が見た目でも明確に分かる形状にする）
  const uw = costume.style.upperSleeveWidth;
  const fw = costume.style.forearmSleeveWidth;
  const rigidTrim = method === "parent_child" ? clamp(bendNorm * 4.2, 0, 5) : 0;

  const upperArmPolygon = buildQuadSegment(shoulder, elbow, uw, uw * 0.9, 0, rigidTrim);
  const forearmStartWidth =
    method === "parent_child"
      ? fw * (1 - clamp(bendNorm * 0.16, 0, 0.2))
      : method === "bone"
        ? fw * (1 + clamp(bendNorm * 0.08, 0, 0.12))
        : fw * 0.98;
  const forearmPolygon = buildQuadSegment(elbow, wrist, forearmStartWidth, fw * 0.82, rigidTrim, 0);

  // 袖カバレッジ（半袖シャツは上腕の途中まで袖、それ以降は素肌表現）
  const forearmSleevePolygon =
    costume.style.sleeveCoverageRatio >= 0.95
      ? forearmPolygon
      : buildQuadSegment(
          shoulder,
          lerpPoint(shoulder, elbow, costume.style.sleeveCoverageRatio + 0.18),
          uw * 1.04,
          uw * 1.06,
        );

  const cuffStart = lerpPoint(elbow, wrist, 0.82);
  const cuffPolygon =
    costume.style.sleeveCoverageRatio >= 0.95
      ? buildQuadSegment(cuffStart, wrist, fw * 0.94, fw * 0.92)
      : buildQuadSegment(
          lerpPoint(shoulder, elbow, 0.45),
          lerpPoint(shoulder, elbow, 0.6),
          uw * 1.05,
          uw * 1.08,
        );

  const handPolygon = buildQuadSegment(wrist, fingertips, 8.2, 6.2);

  // 関節ブリッジ（親子連動は無し → 明確な隙間、ボーンは円弧補間、メッシュは滑らかな重み帯）
  const jointBridgePolygon: Point2D[] = [];
  if (method !== "parent_child") {
    const outerRadius =
      method === "weighted_mesh" ? uw * 0.94 : uw * (0.88 + clamp(bendNorm * 0.12, 0, 0.16));
    const steps = method === "weighted_mesh" ? 8 : 5;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const theta = shoulderRad + (elbowRad - shoulderRad) * t - Math.PI / 2;
      jointBridgePolygon.push({
        x: round2(elbow.x + Math.cos(theta) * outerRadius),
        y: round2(elbow.y + Math.sin(theta) * outerRadius),
      });
    }
    for (let i = steps; i >= 0; i -= 1) {
      const t = i / steps;
      const theta = shoulderRad + (elbowRad - shoulderRad) * t + Math.PI / 2;
      const innerScale = method === "weighted_mesh" ? 0.86 : 0.72;
      jointBridgePolygon.push({
        x: round2(elbow.x + Math.cos(theta) * (fw * innerScale)),
        y: round2(elbow.y + Math.sin(theta) * (fw * innerScale)),
      });
    }
  }

  // 重み付きメッシュ格子（10 リング × 3 列: 左輪郭・中心軸・右輪郭）
  const meshRings: Point2D[][] = [];
  const totalRings = 10;
  for (let i = 0; i <= totalRings; i += 1) {
    const u = i / totalRings;
    const isUpper = u <= 0.5;
    const localT = isUpper ? u * 2 : (u - 0.5) * 2;
    // 関節近傍（u=0.35..0.65）の重み配分
    const elbowWeight = smoothstep(0.32, 0.68, u);
    const axisAngle =
      method === "weighted_mesh"
        ? shoulderRad + (elbowRad - shoulderRad) * elbowWeight
        : isUpper
          ? shoulderRad
          : elbowRad;

    const rawCenter = isUpper
      ? lerpPoint(shoulder, elbow, localT)
      : lerpPoint(elbow, wrist, localT);
    const center =
      method === "weighted_mesh"
        ? {
            x: round2(
              rawCenter.x +
                Math.sin(Math.PI * clamp((u - 0.25) / 0.5, 0, 1)) *
                  Math.cos((shoulderRad + elbowRad) / 2 - Math.PI / 2) *
                  bendNorm *
                  3.2,
            ),
            y: round2(
              rawCenter.y +
                Math.sin(Math.PI * clamp((u - 0.25) / 0.5, 0, 1)) *
                  Math.sin((shoulderRad + elbowRad) / 2 - Math.PI / 2) *
                  bendNorm *
                  3.2,
            ),
          }
        : rawCenter;

    const halfWidth = isUpper
      ? uw * (1 - localT * 0.1)
      : fw * (1 - localT * 0.18) * (method === "bone" ? 1 + bendNorm * 0.06 * (1 - localT) : 1);
    const nx = -Math.sin(axisAngle);
    const ny = Math.cos(axisAngle);

    meshRings.push([
      { x: round2(center.x - nx * halfWidth), y: round2(center.y - ny * halfWidth) },
      center,
      { x: round2(center.x + nx * halfWidth), y: round2(center.y + ny * halfWidth) },
    ]);
  }

  // 元絵復帰一致率（0°, 0°, 0° のときに厳密に 100%）
  let restRestoreMatchPercent = 100;
  if (!isExactRest) {
    const deformationMag = clamp(
      (contourGapPx * 1.4 + unnaturalStretchPercent * 0.45 + sleeveCrushPercent * 0.35) / 2,
      0,
      45,
    );
    restRestoreMatchPercent = round1(100 - deformationMag);
  }

  // 欠陥ハイライト（ひじ隙間・不自然な伸び・袖つぶれ）の自動検出
  const defects: BoneDeformDefectHighlight[] = [];
  if (contourGapPx >= 4.0) {
    defects.push({
      kind: "contour_gap",
      severity: contourGapPx >= 8.0 ? "error" : "warning",
      labelJa: "ひじ隙間",
      detailJa: `ひじ外側に ${contourGapPx}px の輪郭隙間が発生しています`,
      region: {
        x: round1(elbow.x - 24),
        y: round1(elbow.y - 22),
        w: 48,
        h: 44,
      },
      value: contourGapPx,
    });
  }
  if (unnaturalStretchPercent >= 10.0) {
    const mid = lerpPoint(shoulder, elbow, 0.72);
    defects.push({
      kind: "unnatural_stretch",
      severity: unnaturalStretchPercent >= 18.0 ? "error" : "warning",
      labelJa: "輪郭の伸び",
      detailJa: `袖・関節付近に ${unnaturalStretchPercent}% の不自然な伸びが残ります`,
      region: {
        x: round1(mid.x - 24),
        y: round1(mid.y - 20),
        w: 48,
        h: 40,
      },
      value: unnaturalStretchPercent,
    });
  }
  if (sleeveCrushPercent >= 12.0) {
    const inner = lerpPoint(elbow, wrist, 0.24);
    defects.push({
      kind: "sleeve_crush",
      severity: sleeveCrushPercent >= 22.0 ? "error" : "warning",
      labelJa: "袖つぶれ",
      detailJa: `ひじ内側の袖に ${sleeveCrushPercent}% のつぶれ・食い込みがあります`,
      region: {
        x: round1(inner.x - 22),
        y: round1(inner.y - 18),
        w: 44,
        h: 36,
      },
      value: sleeveCrushPercent,
    });
  }

  return {
    method,
    costumeId: costume.costumeId,
    shoulder,
    elbow,
    wrist,
    fingertips,
    upperArmPolygon,
    forearmPolygon,
    forearmSleevePolygon,
    cuffPolygon,
    handPolygon,
    jointBridgePolygon,
    meshRings,
    contourGapPx,
    unnaturalStretchPercent,
    sleeveCrushPercent,
    restRestoreMatchPercent,
    remainingDefectCount: defects.length,
    defects,
  };
}

export function createDefaultBoneDeformProjectState(): BoneDeformProjectState {
  const costumeCatalog = createDefaultCostumeCatalog();
  const baseArtwork = createBaseArtwork(costumeCatalog.standard_jacket);

  const initialPoses: readonly BoneSavedPose[] = [
    (() => {
      const poseBase = {
        nameJa: "腕を上げて挨拶する姿勢",
        angles: { shoulderDeg: -48, elbowDeg: -108, wristDeg: -24 },
        noteJa: "標準の腕上げ曲げ姿勢（ひじの隙間・袖つぶれ比較用）",
      };
      return {
        poseId: "pose_greet_bend",
        ...poseBase,
        locked: true,
        digest: computePoseDigest(poseBase),
      };
    })(),
    (() => {
      const poseBase = {
        nameJa: "高く手を伸ばす姿勢",
        angles: { shoulderDeg: -72, elbowDeg: -8, wristDeg: -6 },
        noteJa: "腕を伸ばして大きく見せる姿勢（袖ラインの伸び比較用）",
      };
      return {
        poseId: "pose_reach_high",
        ...poseBase,
        locked: true,
        digest: computePoseDigest(poseBase),
      };
    })(),
  ];

  const restAngles: JointAngles = { shoulderDeg: 0, elbowDeg: 0, wristDeg: 0 };

  const scenes: readonly BoneSceneSlot[] = [
    {
      sceneId: "scene_a_greeting",
      titleJa: "場面 A：登校のあいさつ",
      contextJa: "朝の通りで軽く手を上げて挨拶する場面",
      appliedPoseId: null,
      appliedPoseNameJa: null,
      appliedAnglesSnapshot: null,
      angles: { ...restAngles },
      sleeveCorrection: 0,
      localNoteJa: "未適用（採用済み姿勢を適用して再利用を確認）",
      independentlyModified: false,
    },
    {
      sceneId: "scene_b_stage_call",
      titleJa: "場面 B：舞台での呼びかけ",
      contextJa: "客席へ向かって腕を上げ直し、ひじ角度だけ調整する場面",
      appliedPoseId: null,
      appliedPoseNameJa: null,
      appliedAnglesSnapshot: null,
      angles: { ...restAngles },
      sleeveCorrection: 0,
      localNoteJa: "未適用（適用後に片方だけ修正して元絵・採用姿勢の保護を確認）",
      independentlyModified: false,
    },
    {
      sceneId: "scene_c_sunset_wave",
      titleJa: "場面 C：夕暮れの合図",
      contextJa: "別カットで同じ姿勢を使い回して修正工数を比較する場面",
      appliedPoseId: null,
      appliedPoseNameJa: null,
      appliedAnglesSnapshot: null,
      angles: { ...restAngles },
      sleeveCorrection: 0,
      localNoteJa: "未適用",
      independentlyModified: false,
    },
  ];

  const costumeSlots: Record<BoneCostumeId, BoneCostumeComparisonSlot> = {
    standard_jacket: {
      costumeId: "standard_jacket",
      appliedPoseId: null,
      appliedPoseNameJa: null,
      angles: { ...initialPoses[0].angles },
      trialPivotOffsetX: 0,
      trialPivotOffsetY: 0,
      sleeveCorrection: 0,
      trialNoteJa: "元の標準衣装（基準）",
      trialAdjusted: false,
      partOwnershipTag: "standard_jacket",
      pivotOwnershipTag: "standard_jacket",
    },
    long_coat: {
      costumeId: "long_coat",
      appliedPoseId: null,
      appliedPoseNameJa: null,
      angles: { ...restAngles },
      trialPivotOffsetX: 0,
      trialPivotOffsetY: 0,
      sleeveCorrection: 0,
      trialNoteJa: "未適用（採用済み姿勢を長袖コートへ再利用）",
      trialAdjusted: false,
      partOwnershipTag: "long_coat",
      pivotOwnershipTag: "long_coat",
    },
    short_sleeve: {
      costumeId: "short_sleeve",
      appliedPoseId: null,
      appliedPoseNameJa: null,
      angles: { ...restAngles },
      trialPivotOffsetX: 0,
      trialPivotOffsetY: 0,
      sleeveCorrection: 0,
      trialNoteJa: "未適用（採用済み姿勢を半袖シャツへ再利用）",
      trialAdjusted: false,
      partOwnershipTag: "short_sleeve",
      pivotOwnershipTag: "short_sleeve",
    },
  };

  return {
    activeMethod: "weighted_mesh",
    compareViewMode: "trio",
    splitPercent: 50,
    showBoneOverlay: true,
    showMeshGrid: true,
    showDefectOverlay: true,
    liveAngles: { ...BONE_MOTION_PRESETS[1].angles },
    activeMotionPreset: "bend",
    activeCostumeId: "standard_jacket",
    activeSceneIndex: 0,
    baseArtwork,
    costumeCatalog,
    savedPoses: initialPoses,
    scenes,
    costumeSlots,
    actualReuseCount: 0,
    simulationReuseCount: null,
    manualHandworkMinutesPerScene: 22,
    methodTimings: {
      parent_child: {
        initialSetupMinutes: 10,
        reusePerSceneMinutes: 2.0,
        repairPerSceneMinutes: 12.0,
      },
      bone: {
        initialSetupMinutes: 18,
        reusePerSceneMinutes: 2.0,
        repairPerSceneMinutes: 5.0,
      },
      weighted_mesh: {
        initialSetupMinutes: 34,
        reusePerSceneMinutes: 2.5,
        repairPerSceneMinutes: 1.5,
      },
    },
    methodDecisions: {
      parent_child: { verdictOverride: null, reasonOverrideJa: null },
      bone: { verdictOverride: null, reasonOverrideJa: null },
      weighted_mesh: { verdictOverride: null, reasonOverrideJa: null },
    },
    externalTransmissionCount: 0,
  };
}

/**
 * 現在の角度を新しい採用済み姿勢として不変保存する。
 */
export function saveAdoptedPose(
  state: BoneDeformProjectState,
  nameJa: string,
  noteJa = "",
  anglesOverride?: JointAngles,
): BoneGuardResult {
  const trimmedName = nameJa.trim();
  if (trimmedName.length === 0) {
    return {
      ok: false,
      reasonCode: "empty_pose_name",
      messageJa: "保存する姿勢の名前を入力してください。",
      state,
    };
  }
  const angles = clampJointAngles(anglesOverride ?? state.liveAngles);
  const trimmedNote = noteJa.trim() || "採用済み姿勢として保護保存";
  const nextIndex = state.savedPoses.length + 1;
  const poseId = `pose_saved_${nextIndex}`;
  const newPose: BoneSavedPose = {
    poseId,
    nameJa: trimmedName,
    angles,
    noteJa: trimmedNote,
    locked: true,
    digest: computePoseDigest({ nameJa: trimmedName, angles, noteJa: trimmedNote }),
  };
  return {
    ok: true,
    reasonCode: "ok",
    messageJa: `採用済み姿勢「${trimmedName}」を保護保存しました（別場面や衣装違いへ再利用できます）。`,
    state: {
      ...state,
      savedPoses: [...state.savedPoses, newPose],
    },
  };
}

/**
 * 採用済み姿勢への直接上書きを拒否する不変保護ガード。
 */
export function guardOverwriteSavedPose(
  state: BoneDeformProjectState,
  poseId: string,
): BoneGuardResult {
  const target = state.savedPoses.find((p) => p.poseId === poseId);
  if (!target) {
    return {
      ok: false,
      reasonCode: "pose_not_found",
      messageJa: "対象の姿勢が見つかりません。",
      state,
    };
  }
  return {
    ok: false,
    reasonCode: "adopted_pose_immutable",
    messageJa: `採用済み姿勢「${target.nameJa}」は不変保護されています。別場面へ適用して片方だけを独立修正するか、新しい名前で保存してください。`,
    state,
  };
}

/**
 * 保存した採用済み姿勢を別場面へ複製適用する（実再利用回数を加算）。
 */
export function applySavedPoseToScene(
  state: BoneDeformProjectState,
  poseId: string,
  sceneIndex: number,
): BoneGuardResult {
  const pose = state.savedPoses.find((p) => p.poseId === poseId);
  if (!pose) {
    return {
      ok: false,
      reasonCode: "pose_not_found",
      messageJa: "適用する採用済み姿勢が見つかりません。",
      state,
    };
  }
  const targetScene = state.scenes[sceneIndex];
  if (!targetScene) {
    return {
      ok: false,
      reasonCode: "scene_not_found",
      messageJa: "適用先の場面が見つかりません。",
      state,
    };
  }
  const clonedAngles: JointAngles = { ...pose.angles };
  const nextScenes = state.scenes.map((sc, idx) =>
    idx === sceneIndex
      ? {
          ...sc,
          appliedPoseId: pose.poseId,
          appliedPoseNameJa: pose.nameJa,
          appliedAnglesSnapshot: { ...pose.angles },
          angles: clonedAngles,
          sleeveCorrection: 0,
          localNoteJa: `「${pose.nameJa}」を適用済み（この場面のみ独立修正できます）`,
          independentlyModified: false,
        }
      : sc,
  );
  return {
    ok: true,
    reasonCode: "ok",
    messageJa: `${targetScene.titleJa}へ「${pose.nameJa}」を再利用適用しました（実再利用回数 ${state.actualReuseCount + 1} 回）。`,
    state: {
      ...state,
      activeSceneIndex: sceneIndex,
      scenes: nextScenes,
      actualReuseCount: state.actualReuseCount + 1,
    },
  };
}

/**
 * 適用済み場面の片方だけを独立修正する。元の絵・採用済み姿勢・他場面は一切書き換えない。
 */
export function editSceneIndependently(
  state: BoneDeformProjectState,
  sceneIndex: number,
  patch: {
    readonly angles?: Partial<JointAngles>;
    readonly sleeveCorrection?: number;
    readonly localNoteJa?: string;
  },
): BoneGuardResult {
  const targetScene = state.scenes[sceneIndex];
  if (!targetScene) {
    return {
      ok: false,
      reasonCode: "scene_not_found",
      messageJa: "修正対象の場面が見つかりません。",
      state,
    };
  }
  const nextAngles = clampJointAngles({
    shoulderDeg: finiteOr(patch.angles?.shoulderDeg, targetScene.angles.shoulderDeg),
    elbowDeg: finiteOr(patch.angles?.elbowDeg, targetScene.angles.elbowDeg),
    wristDeg: finiteOr(patch.angles?.wristDeg, targetScene.angles.wristDeg),
  });
  const nextCorrection =
    typeof patch.sleeveCorrection === "number" && Number.isFinite(patch.sleeveCorrection)
      ? clamp(round2(patch.sleeveCorrection), 0, 1)
      : targetScene.sleeveCorrection;
  const nextNote =
    typeof patch.localNoteJa === "string" ? patch.localNoteJa : targetScene.localNoteJa;

  if (
    nextAngles.shoulderDeg === targetScene.angles.shoulderDeg &&
    nextAngles.elbowDeg === targetScene.angles.elbowDeg &&
    nextAngles.wristDeg === targetScene.angles.wristDeg &&
    nextCorrection === targetScene.sleeveCorrection &&
    nextNote === targetScene.localNoteJa
  ) {
    return {
      ok: true,
      reasonCode: "ok",
      messageJa: "",
      state,
    };
  }

  const nextScenes = state.scenes.map((sc, idx) =>
    idx === sceneIndex
      ? {
          ...sc,
          angles: nextAngles,
          sleeveCorrection: nextCorrection,
          localNoteJa: nextNote,
          independentlyModified: true,
        }
      : sc,
  );

  return {
    ok: true,
    reasonCode: "ok",
    messageJa: `${targetScene.titleJa}だけを独立修正しました（元の絵・採用済み姿勢・他場面は 100% 維持）。`,
    state: {
      ...state,
      scenes: nextScenes,
    },
  };
}

/**
 * 採用済み姿勢を同一人物の衣装違いへ再利用する（実再利用回数を加算）。
 */
export function applySavedPoseToCostume(
  state: BoneDeformProjectState,
  poseId: string,
  costumeId: BoneCostumeId,
): BoneGuardResult {
  const pose = state.savedPoses.find((p) => p.poseId === poseId);
  if (!pose) {
    return {
      ok: false,
      reasonCode: "pose_not_found",
      messageJa: "適用する採用済み姿勢が見つかりません。",
      state,
    };
  }
  const costumeDef = state.costumeCatalog[costumeId];
  const prevSlot = state.costumeSlots[costumeId];
  const nextSlot: BoneCostumeComparisonSlot = {
    ...prevSlot,
    appliedPoseId: pose.poseId,
    appliedPoseNameJa: pose.nameJa,
    angles: { ...pose.angles },
    trialPivotOffsetX: 0,
    trialPivotOffsetY: 0,
    sleeveCorrection: 0,
    trialNoteJa: `「${pose.nameJa}」を${costumeDef.shortLabelJa}の支点設定で再利用`,
    trialAdjusted: false,
    partOwnershipTag: costumeDef.partOwnershipTag,
    pivotOwnershipTag: costumeDef.pivotOwnershipTag,
  };
  return {
    ok: true,
    reasonCode: "ok",
    messageJa: `${costumeDef.labelJa}へ「${pose.nameJa}」を再利用しました（元の衣装と採用済み姿勢は 100% 維持）。`,
    state: {
      ...state,
      activeCostumeId: costumeId,
      costumeSlots: {
        ...state.costumeSlots,
        [costumeId]: nextSlot,
      },
      actualReuseCount: state.actualReuseCount + 1,
    },
  };
}

/**
 * 衣装違い側だけで袖・支点の試調整を行う。元の衣装定義および採用済み姿勢は一切変わらない。
 */
export function adjustCostumeComparisonSlot(
  state: BoneDeformProjectState,
  costumeId: BoneCostumeId,
  patch: {
    readonly trialPivotOffsetX?: number;
    readonly trialPivotOffsetY?: number;
    readonly sleeveCorrection?: number;
    readonly trialNoteJa?: string;
  },
): BoneGuardResult {
  const costumeDef = state.costumeCatalog[costumeId];
  const prev = state.costumeSlots[costumeId];
  const nextPivotX =
    typeof patch.trialPivotOffsetX === "number" && Number.isFinite(patch.trialPivotOffsetX)
      ? round1(clamp(patch.trialPivotOffsetX, -12, 12))
      : prev.trialPivotOffsetX;
  const nextPivotY =
    typeof patch.trialPivotOffsetY === "number" && Number.isFinite(patch.trialPivotOffsetY)
      ? round1(clamp(patch.trialPivotOffsetY, -12, 12))
      : prev.trialPivotOffsetY;
  const nextCorrection =
    typeof patch.sleeveCorrection === "number" && Number.isFinite(patch.sleeveCorrection)
      ? round2(clamp(patch.sleeveCorrection, 0, 1))
      : prev.sleeveCorrection;
  const nextNote = typeof patch.trialNoteJa === "string" ? patch.trialNoteJa : prev.trialNoteJa;

  if (
    nextPivotX === prev.trialPivotOffsetX &&
    nextPivotY === prev.trialPivotOffsetY &&
    nextCorrection === prev.sleeveCorrection &&
    nextNote === prev.trialNoteJa
  ) {
    return {
      ok: true,
      reasonCode: "ok",
      messageJa: "",
      state,
    };
  }

  const nextSlot: BoneCostumeComparisonSlot = {
    ...prev,
    trialPivotOffsetX: nextPivotX,
    trialPivotOffsetY: nextPivotY,
    sleeveCorrection: nextCorrection,
    trialNoteJa: nextNote,
    trialAdjusted: true,
  };
  return {
    ok: true,
    reasonCode: "ok",
    messageJa: `${costumeDef.shortLabelJa}側の試調整を更新しました（元の衣装と採用済み姿勢は不変保護）。`,
    state: {
      ...state,
      costumeSlots: {
        ...state.costumeSlots,
        [costumeId]: nextSlot,
      },
    },
  };
}

/**
 * 元絵・採用済み姿勢・元衣装の不変性と衣装パーツ／支点の取り違えを厳密監査する。
 * 改変や混入があれば確実に維持率 < 100%・取り違え > 0 件を返す（空振り防止）。
 */
export function verifyBoneDeformInvariants(
  state: BoneDeformProjectState,
): BoneInvariantAuditResult {
  const warningsJa: string[] = [];

  // 1. 元絵ジオメトリの不変監査
  const currentBaseArtworkDigest = computeBaseArtworkDigest({
    modelNameJa: state.baseArtwork.modelNameJa,
    neutralAngles: state.baseArtwork.neutralAngles,
    baseUpperContour: state.baseArtwork.baseUpperContour,
    baseForearmContour: state.baseArtwork.baseForearmContour,
    baseTorsoContour: state.baseArtwork.baseTorsoContour,
  });
  const baseArtworkIntact = currentBaseArtworkDigest === state.baseArtwork.baselineDigest;
  const baseArtworkMatchPercent = baseArtworkIntact ? 100 : 0;
  if (!baseArtworkIntact) {
    warningsJa.push("元の絵の基準輪郭・ジオメトリが初期状態から変化しています。");
  }

  // 2. 採用済み姿勢の不変監査
  let intactPoseCount = 0;
  for (const pose of state.savedPoses) {
    const recomputed = computePoseDigest({
      nameJa: pose.nameJa,
      angles: pose.angles,
      noteJa: pose.noteJa,
    });
    if (recomputed === pose.digest) {
      intactPoseCount += 1;
    } else {
      warningsJa.push(`採用済み姿勢「${pose.nameJa}」の内容が保存時から変化しています。`);
    }
  }
  const savedPosesMatchPercent =
    state.savedPoses.length === 0 ? 100 : round1((intactPoseCount / state.savedPoses.length) * 100);
  const savedPosesIntact = intactPoseCount === state.savedPoses.length;

  // 3. 元の衣装（および全衣装カタログ）の素材・支点定義の不変監査
  let intactCostumeCount = 0;
  for (const cid of BONE_COSTUME_ORDER) {
    const def = state.costumeCatalog[cid];
    const recomputed = computeCostumeBaselineDigest({
      costumeId: def.costumeId,
      labelJa: def.labelJa,
      pivotLabelJa: def.pivotLabelJa,
      materialLabelJa: def.materialLabelJa,
      partOwnershipTag: def.partOwnershipTag,
      pivotOwnershipTag: def.pivotOwnershipTag,
      pivots: def.pivots,
      style: def.style,
    });
    if (recomputed === def.baselineDigest) {
      intactCostumeCount += 1;
    } else {
      warningsJa.push(`${def.labelJa}の素材または支点定義が基準から変化しています。`);
    }
  }
  const baseCostumeDef = state.costumeCatalog.standard_jacket;
  const recomputedBaseCostume = computeCostumeBaselineDigest({
    costumeId: baseCostumeDef.costumeId,
    labelJa: baseCostumeDef.labelJa,
    pivotLabelJa: baseCostumeDef.pivotLabelJa,
    materialLabelJa: baseCostumeDef.materialLabelJa,
    partOwnershipTag: baseCostumeDef.partOwnershipTag,
    pivotOwnershipTag: baseCostumeDef.pivotOwnershipTag,
    pivots: baseCostumeDef.pivots,
    style: baseCostumeDef.style,
  });
  const baseCostumeIntact =
    recomputedBaseCostume === baseCostumeDef.baselineDigest &&
    intactCostumeCount === BONE_COSTUME_ORDER.length;
  const baseCostumeMatchPercent = round1((intactCostumeCount / BONE_COSTUME_ORDER.length) * 100);

  // 4. 衣装パーツと支点タグの取り違え監査
  let costumeMismatchCount = 0;
  for (const cid of BONE_COSTUME_ORDER) {
    const def = state.costumeCatalog[cid];
    const slot = state.costumeSlots[cid];
    if (def.partOwnershipTag !== cid) {
      costumeMismatchCount += 1;
      warningsJa.push(`${def.labelJa}に別衣装の素材パーツが混入しています。`);
    }
    if (def.pivotOwnershipTag !== cid) {
      costumeMismatchCount += 1;
      warningsJa.push(`${def.labelJa}に別衣装の支点設定が混入しています。`);
    }
    if (slot.partOwnershipTag !== cid) {
      costumeMismatchCount += 1;
      warningsJa.push(`${def.labelJa}の比較スロットに別衣装の素材パーツが混入しています。`);
    }
    if (slot.pivotOwnershipTag !== cid) {
      costumeMismatchCount += 1;
      warningsJa.push(`${def.labelJa}の比較スロットに別衣装の支点設定が混入しています。`);
    }
  }

  return {
    allPassed:
      baseArtworkIntact && savedPosesIntact && baseCostumeIntact && costumeMismatchCount === 0,
    baseArtworkIntact,
    baseArtworkMatchPercent,
    savedPosesIntact,
    savedPosesMatchPercent,
    baseCostumeIntact,
    baseCostumeMatchPercent,
    costumeMismatchCount,
    warningsJa,
  };
}

function computeBreakEvenReuseCount(
  manualPerScene: number,
  timing: BoneMethodTimingInput,
): number | null {
  const savingPerScene =
    manualPerScene - (timing.reusePerSceneMinutes + timing.repairPerSceneMinutes);
  if (savingPerScene <= 0.05) return null;
  return Math.max(1, Math.ceil(timing.initialSetupMinutes / savingPerScene));
}

function resolveAutoVerdictAndReason(
  method: BoneDeformMethod,
  params: {
    readonly reuseCount: number;
    readonly timeReductionPercent: number;
    readonly breakEvenReuseCount: number | null;
    readonly remainingDefectCount: number;
    readonly contourGapPxOnBend: number;
    readonly unnaturalStretchPercentOnBend: number;
    readonly sleeveCrushPercentOnBend: number;
  },
): { readonly verdict: BoneMethodVerdict; readonly reasonJa: string } {
  const {
    reuseCount,
    timeReductionPercent,
    breakEvenReuseCount,
    remainingDefectCount,
    contourGapPxOnBend,
    unnaturalStretchPercentOnBend,
    sleeveCrushPercentOnBend,
  } = params;

  if (method === "parent_child") {
    return {
      verdict: "defer_reject",
      reasonJa: `ひじを深く曲げると輪郭隙間 ${contourGapPxOnBend}px・袖つぶれ ${sleeveCrushPercentOnBend}% が残り毎回大きな手直しが必要なため、単体採用は見送り（比較基準として保持）。`,
    };
  }

  if (method === "bone") {
    if (timeReductionPercent >= 25 && remainingDefectCount <= 2) {
      return {
        verdict: "adopt_conditional",
        reasonJa: `ひじ隙間は ${contourGapPxOnBend}px まで抑えられ ${reuseCount} 回再利用で ${timeReductionPercent}% 短縮できる一方、深い曲げ時の伸び ${unnaturalStretchPercentOnBend}%・袖つぶれ ${sleeveCrushPercentOnBend}% の手直しが残るため中程度の動きで条件付き採用。`,
      };
    }
    return {
      verdict: "defer_reject",
      reasonJa: `再利用 ${reuseCount} 回では初期準備を十分に回収できず（短縮率 ${timeReductionPercent}%）、袖の伸び ${unnaturalStretchPercentOnBend}% も残るため、再利用 ${breakEvenReuseCount ?? 2} 回以上になる場面まで採用を見送り。`,
    };
  }

  // weighted_mesh
  if (timeReductionPercent >= 30 && remainingDefectCount === 0) {
    return {
      verdict: "adopt_recommended",
      reasonJa: `再利用 ${reuseCount} 回で初期準備を回収して手作業比 +${timeReductionPercent}% 短縮でき、深い曲げでも輪郭隙間 ${contourGapPxOnBend}px・伸び ${unnaturalStretchPercentOnBend}%・残る崩れ 0 件に抑えられるため採用推奨。`,
    };
  }
  if (timeReductionPercent > 0 && remainingDefectCount === 0) {
    return {
      verdict: "adopt_conditional",
      reasonJa: `輪郭の崩れは 0 件で品質最良だが、再利用 ${reuseCount} 回時点の短縮率は +${timeReductionPercent}%。${breakEvenReuseCount ? `${breakEvenReuseCount} 回以上` : "複数回"}の再利用が見込める人物・衣装での条件付き採用が適切。`,
    };
  }
  return {
    verdict: "defer_reject",
    reasonJa: `品質は最良（残る崩れ 0 件）だが、再利用 ${reuseCount} 回のみでは初期準備時間が手作業を上回るため（短縮率 ${timeReductionPercent}%）、${breakEvenReuseCount ?? 2} 回以上使い回す場面に限定して採用し単発カットでは見送り。`,
  };
}

/**
 * 3 方式の時間・損益分岐・残る崩れ・採否と理由・衣装違い比較・保護監査を一括集計する。
 */
export function buildBoneEvaluationReport(state: BoneDeformProjectState): BoneEvaluationReport {
  const effectiveReuseCount =
    state.simulationReuseCount !== null
      ? Math.max(1, Math.round(state.simulationReuseCount))
      : Math.max(1, state.actualReuseCount);
  const manualHandworkTotalMinutes = round1(
    state.manualHandworkMinutesPerScene * effectiveReuseCount,
  );
  const baseCostume = state.costumeCatalog.standard_jacket;
  const bendPreset = BONE_MOTION_PRESETS[1].angles;

  const methods: BoneMethodEvaluationRow[] = BONE_METHOD_ORDER.map((method) => {
    const meta = BONE_METHOD_META[method];
    const timing = state.methodTimings[method];
    const reuseMinutesTotal = round1(timing.reusePerSceneMinutes * effectiveReuseCount);
    const repairMinutesTotal = round1(timing.repairPerSceneMinutes * effectiveReuseCount);
    const totalMinutes = round1(
      timing.initialSetupMinutes + reuseMinutesTotal + repairMinutesTotal,
    );
    const timeSavedMinutes = round1(manualHandworkTotalMinutes - totalMinutes);
    const timeReductionPercent =
      manualHandworkTotalMinutes > 0
        ? round1((timeSavedMinutes / manualHandworkTotalMinutes) * 100)
        : 0;
    const breakEvenReuseCount = computeBreakEvenReuseCount(
      state.manualHandworkMinutesPerScene,
      timing,
    );

    const bendGeom = evaluateBoneDeformation(method, baseCostume, bendPreset);
    const remainingDefectSummaryJa =
      bendGeom.remainingDefectCount === 0
        ? "重大な崩れなし（隙間・伸び最小）"
        : bendGeom.defects.map((d) => d.labelJa).join("・");

    const auto = resolveAutoVerdictAndReason(method, {
      reuseCount: effectiveReuseCount,
      timeReductionPercent,
      breakEvenReuseCount,
      remainingDefectCount: bendGeom.remainingDefectCount,
      contourGapPxOnBend: bendGeom.contourGapPx,
      unnaturalStretchPercentOnBend: bendGeom.unnaturalStretchPercent,
      sleeveCrushPercentOnBend: bendGeom.sleeveCrushPercent,
    });

    const override = state.methodDecisions[method];
    const verdict = override.verdictOverride ?? auto.verdict;
    const reasonJa =
      override.reasonOverrideJa && override.reasonOverrideJa.trim().length > 0
        ? override.reasonOverrideJa.trim()
        : auto.reasonJa;
    const isManualDecision =
      override.verdictOverride !== null ||
      (override.reasonOverrideJa !== null && override.reasonOverrideJa.trim().length > 0);

    return {
      method,
      labelJa: meta.labelJa,
      shortLabelJa: meta.shortLabelJa,
      reuseCount: effectiveReuseCount,
      initialSetupMinutes: timing.initialSetupMinutes,
      reuseMinutesTotal,
      repairMinutesTotal,
      totalMinutes,
      manualHandworkTotalMinutes,
      timeSavedMinutes,
      timeReductionPercent,
      breakEvenReuseCount,
      contourGapPxOnBend: bendGeom.contourGapPx,
      unnaturalStretchPercentOnBend: bendGeom.unnaturalStretchPercent,
      sleeveCrushPercentOnBend: bendGeom.sleeveCrushPercent,
      remainingDefectCount: bendGeom.remainingDefectCount,
      remainingDefectSummaryJa,
      verdict,
      verdictLabelJa: BONE_VERDICT_LABELS[verdict],
      reasonJa,
      isManualDecision,
    };
  });

  const costumeComparisons: BoneCostumeComparisonMetrics[] = BONE_COSTUME_ORDER.map((cid) => {
    const def = state.costumeCatalog[cid];
    const slot = state.costumeSlots[cid];
    const geom = evaluateBoneDeformation(state.activeMethod, def, slot.angles, {
      pivotOffsetX: slot.trialPivotOffsetX,
      pivotOffsetY: slot.trialPivotOffsetY,
      sleeveCorrection: slot.sleeveCorrection,
    });
    return {
      costumeId: cid,
      labelJa: def.labelJa,
      shortLabelJa: def.shortLabelJa,
      pivotLabelJa: def.pivotLabelJa,
      appliedPoseNameJa: slot.appliedPoseNameJa,
      trialAdjusted: slot.trialAdjusted,
      contourGapPx: geom.contourGapPx,
      unnaturalStretchPercent: geom.unnaturalStretchPercent,
      sleeveCrushPercent: geom.sleeveCrushPercent,
      remainingDefectCount: geom.remainingDefectCount,
    };
  });

  const invariants = verifyBoneDeformInvariants(state);

  const lines: string[] = [
    `# 切り絵ボーン・重み付きメッシュ変形 比較評価レポート`,
    `- 対象モデル: ${state.baseArtwork.modelNameJa}`,
    `- 評価再利用回数: ${effectiveReuseCount} 回（実再利用回数: ${state.actualReuseCount} 回${state.simulationReuseCount !== null ? "・試算切替中" : "・実回数連動"}）`,
    `- 手作業（毎回描き直し）合計: ${manualHandworkTotalMinutes} 分（${state.manualHandworkMinutesPerScene} 分 × ${effectiveReuseCount} 回）`,
    `- 外部送信件数: ${state.externalTransmissionCount} 件（ローカル完結）`,
    ``,
    `## 1. 方式別の合計時間・残る崩れ・採否と理由`,
  ];

  for (const row of methods) {
    const sign = row.timeReductionPercent >= 0 ? "+" : "";
    lines.push(
      `- **${row.labelJa}** [${row.verdictLabelJa}]: 合計 ${row.totalMinutes} 分（初期準備 ${row.initialSetupMinutes} 分 ＋ 再利用 ${row.reuseMinutesTotal} 分 ＋ 手直し ${row.repairMinutesTotal} 分 ／ 手作業比 ${sign}${row.timeReductionPercent}% ／ 損益分岐 ${row.breakEvenReuseCount ? `${row.breakEvenReuseCount} 回〜` : "短縮不可"}）`,
    );
    lines.push(
      `  - 残る崩れ: ${row.remainingDefectCount} 件（${row.remainingDefectSummaryJa} ／ 隙間 ${row.contourGapPxOnBend}px・伸び ${row.unnaturalStretchPercentOnBend}%・袖つぶれ ${row.sleeveCrushPercentOnBend}%）`,
    );
    lines.push(`  - 採否理由: ${row.reasonJa}`);
  }

  lines.push(
    ``,
    `## 2. 衣装違いでの姿勢再利用比較（${BONE_METHOD_META[state.activeMethod].labelJa}）`,
  );
  for (const cc of costumeComparisons) {
    lines.push(
      `- ${cc.labelJa}（${cc.pivotLabelJa}）: 適用姿勢=${cc.appliedPoseNameJa ?? "基準姿勢"} ／ 隙間 ${cc.contourGapPx}px・伸び ${cc.unnaturalStretchPercent}%・袖つぶれ ${cc.sleeveCrushPercent}%${cc.trialAdjusted ? "（衣装側で試調整あり）" : ""}`,
    );
  }

  lines.push(``, `## 3. 元絵・採用済み姿勢・元衣装の保護検証`);
  lines.push(
    `- 元の絵の維持: ${invariants.baseArtworkMatchPercent}%（${invariants.baseArtworkIntact ? "変化なし" : "不整合検出"}）`,
  );
  lines.push(
    `- 採用済み姿勢の維持: ${invariants.savedPosesMatchPercent}%（保存 ${state.savedPoses.length} 件・${invariants.savedPosesIntact ? "変化なし" : "不整合検出"}）`,
  );
  lines.push(
    `- 元の衣装と支点の維持: ${invariants.baseCostumeMatchPercent}%（${invariants.baseCostumeIntact ? "変化なし" : "不整合検出"}）`,
  );
  lines.push(`- 衣装パーツ／支点の取り違え件数: ${invariants.costumeMismatchCount} 件`);

  return {
    effectiveReuseCount,
    actualReuseCount: state.actualReuseCount,
    isSimulationOverride: state.simulationReuseCount !== null,
    manualHandworkMinutesPerScene: state.manualHandworkMinutesPerScene,
    manualHandworkTotalMinutes,
    methods,
    costumeComparisons,
    invariants,
    externalTransmissionCount: state.externalTransmissionCount,
    formattedMarkdownJa: lines.join("\n"),
  };
}
