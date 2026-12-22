import {
  type BibleVersionDocument,
  formatVersionLabel,
  getAdoptionsForEntry,
  resolveAdoptedEntrySnapshot,
} from "../bible/bibleVersionEngine";
import {
  CASTING_SCOPE_META,
  resolveShotCastingContext,
  type ShotCastingDocument,
} from "../bible/shotCastingEngine";
import type { WorldBibleContext, WorldBibleEntry } from "../bible/worldBibleEngine";

export type StyleSubjectKind = "character" | "product";

export type SceneConsistencyCategory =
  "character_normal" | "character_flashback" | "product_standard_ad" | "product_variant_ad";

export type CompareViewMode = "side_by_side" | "split_wipe" | "diff_inspect";

export type ConsistencyAspectKey =
  "face_form" | "costume_package" | "color_palette" | "background_placement";

export type AspectVerdict = "unreviewed" | "match" | "intentional_change" | "needs_fix";

export type AssetLicenseStatus = "licensed" | "restricted" | "unlicensed";

export type AssetProtectionLevel = "original" | "approved_locked" | "candidate_draft";

export type ExternalDestinationId = "adobe_firefly" | "external_image_ai" | "external_partner_pack";

export type AdoptionScopeVerdict = "recommended" | "conditional" | "hold";

export type StylePreviewVariant =
  | "character_normal_ref"
  | "character_normal_cand"
  | "character_flashback_ref"
  | "character_flashback_cand"
  | "product_standard_ref"
  | "product_standard_cand"
  | "product_variant_ref"
  | "product_variant_cand";

export interface ConsistencyAspectMeta {
  readonly key: ConsistencyAspectKey;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly descriptionJa: string;
}

export const CONSISTENCY_ASPECT_ORDER: readonly ConsistencyAspectKey[] = [
  "face_form",
  "costume_package",
  "color_palette",
  "background_placement",
];

export const CONSISTENCY_ASPECT_META: Record<ConsistencyAspectKey, ConsistencyAspectMeta> = {
  face_form: {
    key: "face_form",
    labelJa: "顔（造形・特徴）",
    shortLabelJa: "顔・造形",
    descriptionJa: "目鼻立ち・輪郭・髪の流れ、または商品の外形シルエットとロゴ比率の一致",
  },
  costume_package: {
    key: "costume_package",
    labelJa: "衣装・パッケージ",
    shortLabelJa: "衣装・外装",
    descriptionJa: "服の仕立て・小物・ボタン、または商品筐体・表面加工・パッケージ表記の整合性",
  },
  color_palette: {
    key: "color_palette",
    labelJa: "色調・配色",
    shortLabelJa: "色調・配色",
    descriptionJa: "基準色・肌色・ブランドカラーと、場面に応じた照明色温度のバランス",
  },
  background_placement: {
    key: "background_placement",
    labelJa: "背景との位置関係",
    shortLabelJa: "背景・配置",
    descriptionJa: "人物・商品の接地感・パース・カメラ距離・背景要素との被りや余白",
  },
};

export const ASPECT_VERDICT_META: Record<
  AspectVerdict,
  { readonly labelJa: string; readonly tone: "neutral" | "emerald" | "amber" | "danger" }
> = {
  unreviewed: { labelJa: "未確認", tone: "neutral" },
  match: { labelJa: "一致・OK", tone: "emerald" },
  intentional_change: { labelJa: "意図した変化として維持", tone: "amber" },
  needs_fix: { labelJa: "要修正（ズレあり）", tone: "danger" },
};

export const LICENSE_STATUS_META: Record<
  AssetLicenseStatus,
  { readonly labelJa: string; readonly externalAllowed: boolean; readonly evalAllowed: boolean }
> = {
  licensed: {
    labelJa: "使用許可済み",
    externalAllowed: true,
    evalAllowed: true,
  },
  restricted: {
    labelJa: "社内限定（外部送信禁止）",
    externalAllowed: false,
    evalAllowed: false,
  },
  unlicensed: {
    labelJa: "未許可（権利未確認）",
    externalAllowed: false,
    evalAllowed: false,
  },
};

export const SCENE_CATEGORY_META: Record<
  SceneConsistencyCategory,
  {
    readonly labelJa: string;
    readonly shortLabelJa: string;
    readonly subjectKind: StyleSubjectKind;
  }
> = {
  character_normal: {
    labelJa: "同一人物・通常場面",
    shortLabelJa: "人物・通常",
    subjectKind: "character",
  },
  character_flashback: {
    labelJa: "同一人物・回想場面",
    shortLabelJa: "人物・回想",
    subjectKind: "character",
  },
  product_standard_ad: {
    labelJa: "同一商品・標準広告",
    shortLabelJa: "商品・標準広告",
    subjectKind: "product",
  },
  product_variant_ad: {
    labelJa: "同一商品・別パターン広告",
    shortLabelJa: "商品・限定広告",
    subjectKind: "product",
  },
};

export const EXTERNAL_DESTINATION_META: Record<
  ExternalDestinationId,
  { readonly labelJa: string; readonly descriptionJa: string; readonly transportLabelJa: string }
> = {
  adobe_firefly: {
    labelJa: "Adobe Firefly（見本スタイル参照）",
    descriptionJa: "採用見本画像と場面条件付きスタイル指示を外部生成ワークフローへ連携します。",
    transportLabelJa: "外部クラウド参照アップロード",
  },
  external_image_ai: {
    labelJa: "外部画像生成ツール（クリップボード持ち出し）",
    descriptionJa: "場面条件付き統一制作指示書と使用許可済み見本仕様をクリップボードへ出力します。",
    transportLabelJa: "クリップボード外部持ち出し",
  },
  external_partner_pack: {
    labelJa: "外部作画・広告協力会社向け参照パック",
    descriptionJa: "協力スタッフ向けの採用見本・カット例外・4観点基準パックを外部書き出しします。",
    transportLabelJa: "外部共有パック書き出し",
  },
};

export const ADOPTION_VERDICT_META: Record<
  AdoptionScopeVerdict,
  { readonly labelJa: string; readonly tone: "emerald" | "amber" | "danger" }
> = {
  recommended: { labelJa: "積極採用推奨", tone: "emerald" },
  conditional: { labelJa: "条件付き採用（最終目視必須）", tone: "amber" },
  hold: { labelJa: "見送り・要改善", tone: "danger" },
};

export interface SceneCutExceptionItem {
  readonly fieldLabelJa: string;
  readonly valueJa: string;
  readonly reasonJa: string;
  readonly sourceLevelJa: string;
}

export interface StyleReferenceAsset {
  readonly assetId: string;
  readonly displayName: string;
  readonly filename: string;
  readonly protectionLevel: "original" | "approved_locked";
  readonly licenseStatus: AssetLicenseStatus;
  readonly licenseNote: string;
  readonly adoptedVersionNumber: number;
  readonly adoptedVersionLabel: string;
  readonly styleSummary: string;
  readonly paletteNotes: string;
  readonly rulesToPreserve: readonly string[];
  readonly previewVariant: StylePreviewVariant;
}

export interface CandidateAspectDiffHint {
  readonly statusHint: "aligned" | "intentional" | "drift";
  readonly summaryJa: string;
  readonly markerX: number;
  readonly markerY: number;
}

export interface StyleCandidateLayer {
  readonly candidateId: string;
  readonly displayName: string;
  readonly filename: string;
  readonly protectionLevel: "candidate_draft";
  readonly licenseStatus: AssetLicenseStatus;
  readonly licenseNote: string;
  readonly generatedByLabel: string;
  readonly styleNotes: string;
  readonly previewVariant: StylePreviewVariant;
  readonly diffHints: Record<ConsistencyAspectKey, CandidateAspectDiffHint>;
}

export interface AspectCheckRecord {
  readonly aspect: ConsistencyAspectKey;
  readonly verdict: AspectVerdict;
  readonly note: string;
  readonly updatedAtIso: string | null;
}

export interface SceneAdoptionHistoryItem {
  readonly id: string;
  readonly action: "adopt" | "rollback";
  readonly candidateId: string | null;
  readonly candidateName: string | null;
  readonly reason: string;
  readonly timestampIso: string;
}

export interface SceneAdoptionState {
  readonly status: "pending" | "adopted" | "rolled_back";
  readonly adoptedCandidateId: string | null;
  readonly adoptedCandidateName: string | null;
  readonly adoptedAtIso: string | null;
  readonly adoptionReason: string;
  readonly history: readonly SceneAdoptionHistoryItem[];
}

export interface SceneStyleTarget {
  readonly sceneKey: string;
  readonly subjectKind: StyleSubjectKind;
  readonly subjectName: string;
  readonly category: SceneConsistencyCategory;
  readonly sceneTitle: string;
  readonly episodeCutLabel: string;
  readonly bibleEntryId: string | null;
  readonly castingClipId: string | null;
  readonly adoptedVersionNumber: number;
  readonly adoptedVersionReason: string;
  readonly cutExceptions: readonly SceneCutExceptionItem[];
  readonly intentionalChanges: readonly string[];
  readonly referenceAsset: StyleReferenceAsset;
  readonly candidates: readonly StyleCandidateLayer[];
  readonly selectedCandidateId: string;
  readonly aspectChecks: Record<ConsistencyAspectKey, AspectCheckRecord>;
  readonly adoptionState: SceneAdoptionState;
}

export interface ExternalHandoffItem {
  readonly itemId: string;
  readonly displayName: string;
  readonly filename: string;
  readonly roleLabelJa: string;
  readonly licenseStatus: AssetLicenseStatus;
  readonly licenseNote: string;
}

export interface ExternalHandoffPreflight {
  readonly destinationId: ExternalDestinationId;
  readonly destinationLabelJa: string;
  readonly transportLabelJa: string;
  readonly items: readonly ExternalHandoffItem[];
  readonly licensedCount: number;
  readonly blockedItems: readonly ExternalHandoffItem[];
  readonly canProceedWithConsent: boolean;
  readonly blockedSummaryJa: string | null;
}

export interface ExternalHandoffAuditRecord {
  readonly id: string;
  readonly destinationId: ExternalDestinationId;
  readonly destinationLabelJa: string;
  readonly sceneTitle: string;
  readonly itemTitles: readonly string[];
  readonly consentedAtIso: string;
  readonly consentNote: string;
}

export interface ConsistencyEvaluationRecord {
  readonly recordId: string;
  readonly category: SceneConsistencyCategory;
  readonly sceneTitle: string;
  readonly subjectName: string;
  readonly assetTitle: string;
  readonly licenseStatus: AssetLicenseStatus;
  readonly baselinePrepMinutes: number;
  readonly assistedPrepMinutes: number;
  readonly baselineReworkMinutes: number;
  readonly assistedReworkMinutes: number;
  readonly baselineMissedIssues: number;
  readonly assistedMissedIssues: number;
  readonly baselineFalsePositives: number;
  readonly assistedFalsePositives: number;
  readonly memo: string;
  readonly recordedAtIso: string;
}

export interface AddEvaluationRecordInput {
  readonly category: SceneConsistencyCategory;
  readonly sceneTitle: string;
  readonly subjectName: string;
  readonly assetTitle: string;
  readonly licenseStatus: AssetLicenseStatus;
  readonly baselinePrepMinutes: number;
  readonly assistedPrepMinutes: number;
  readonly baselineReworkMinutes: number;
  readonly assistedReworkMinutes: number;
  readonly baselineMissedIssues: number;
  readonly assistedMissedIssues: number;
  readonly baselineFalsePositives: number;
  readonly assistedFalsePositives: number;
  readonly memo?: string;
  readonly nowIso?: string;
}

export interface CategoryEvaluationSummary {
  readonly category: SceneConsistencyCategory;
  readonly labelJa: string;
  readonly caseCount: number;
  readonly baselinePrepMinutes: number;
  readonly assistedPrepMinutes: number;
  readonly prepReductionPct: number;
  readonly baselineReworkMinutes: number;
  readonly assistedReworkMinutes: number;
  readonly reworkReductionPct: number;
  readonly totalTimeSavedMinutes: number;
  readonly totalTimeReductionPct: number;
  readonly baselineMissedIssues: number;
  readonly assistedMissedIssues: number;
  readonly missedReductionCount: number;
  readonly baselineFalsePositives: number;
  readonly assistedFalsePositives: number;
  readonly falsePositiveDelta: number;
  readonly verdict: AdoptionScopeVerdict;
  readonly rationaleJa: string;
}

export interface ConsistencyBenchmarkSummary {
  readonly licensedCaseCount: number;
  readonly excludedNonLicensedCount: number;
  readonly totalBaselinePrepMinutes: number;
  readonly totalAssistedPrepMinutes: number;
  readonly prepReductionPct: number;
  readonly totalBaselineReworkMinutes: number;
  readonly totalAssistedReworkMinutes: number;
  readonly reworkReductionPct: number;
  readonly totalTimeSavedMinutes: number;
  readonly totalTimeReductionPct: number;
  readonly totalBaselineMissedIssues: number;
  readonly totalAssistedMissedIssues: number;
  readonly missedReductionPct: number;
  readonly totalBaselineFalsePositives: number;
  readonly totalAssistedFalsePositives: number;
  readonly falsePositiveDelta: number;
  readonly overallVerdict: AdoptionScopeVerdict;
  readonly recommendedCategories: readonly SceneConsistencyCategory[];
  readonly conditionalCategories: readonly SceneConsistencyCategory[];
  readonly holdCategories: readonly SceneConsistencyCategory[];
  readonly recommendedScopeSummaryJa: string;
  readonly byCategory: readonly CategoryEvaluationSummary[];
}

export interface StyleConsistencyDocument {
  readonly version: 1;
  readonly scenes: readonly SceneStyleTarget[];
  readonly extraExternalItems: readonly ExternalHandoffItem[];
  readonly externalHandoffLog: readonly ExternalHandoffAuditRecord[];
  readonly evaluationRecords: readonly ConsistencyEvaluationRecord[];
}

export interface SceneStyleReferencePackResult {
  readonly sceneTitle: string;
  readonly subjectName: string;
  readonly adoptedVersionLabel: string;
  readonly cutExceptionCount: number;
  readonly licenseCleared: boolean;
  readonly markdown: string;
}

export interface ProtectedAssetOverwriteResult {
  readonly ok: false;
  readonly blockedReason: "protected_original_or_approved";
  readonly messageJa: string;
  readonly preservedAsset: StyleReferenceAsset;
}

export interface ExternalHandoffExecutionResult {
  readonly ok: boolean;
  readonly blockedReason?: "unlicensed_asset" | "consent_required";
  readonly messageJa: string;
  readonly nextDocument: StyleConsistencyDocument;
  readonly record?: ExternalHandoffAuditRecord;
  readonly exportedPackMarkdown?: string;
}

export interface AddEvaluationRecordResult {
  readonly ok: boolean;
  readonly blockedReason?: "non_licensed_asset" | "invalid_metrics";
  readonly messageJa: string;
  readonly nextDocument: StyleConsistencyDocument;
  readonly addedRecord?: ConsistencyEvaluationRecord;
}

function createInitialAspectChecks(
  overrides: Partial<Record<ConsistencyAspectKey, Partial<AspectCheckRecord>>> = {},
): Record<ConsistencyAspectKey, AspectCheckRecord> {
  const base: Record<ConsistencyAspectKey, AspectCheckRecord> = {
    face_form: {
      aspect: "face_form",
      verdict: "unreviewed",
      note: "",
      updatedAtIso: null,
    },
    costume_package: {
      aspect: "costume_package",
      verdict: "unreviewed",
      note: "",
      updatedAtIso: null,
    },
    color_palette: {
      aspect: "color_palette",
      verdict: "unreviewed",
      note: "",
      updatedAtIso: null,
    },
    background_placement: {
      aspect: "background_placement",
      verdict: "unreviewed",
      note: "",
      updatedAtIso: null,
    },
  };
  for (const key of CONSISTENCY_ASPECT_ORDER) {
    const patch = overrides[key];
    if (patch) {
      base[key] = { ...base[key], ...patch, aspect: key };
    }
  }
  return base;
}

function cloneSceneTarget(scene: SceneStyleTarget): SceneStyleTarget {
  return {
    ...scene,
    cutExceptions: scene.cutExceptions.map((item) => ({ ...item })),
    intentionalChanges: [...scene.intentionalChanges],
    referenceAsset: {
      ...scene.referenceAsset,
      rulesToPreserve: [...scene.referenceAsset.rulesToPreserve],
    },
    candidates: scene.candidates.map((cand) => ({
      ...cand,
      diffHints: {
        face_form: { ...cand.diffHints.face_form },
        costume_package: { ...cand.diffHints.costume_package },
        color_palette: { ...cand.diffHints.color_palette },
        background_placement: { ...cand.diffHints.background_placement },
      },
    })),
    aspectChecks: {
      face_form: { ...scene.aspectChecks.face_form },
      costume_package: { ...scene.aspectChecks.costume_package },
      color_palette: { ...scene.aspectChecks.color_palette },
      background_placement: { ...scene.aspectChecks.background_placement },
    },
    adoptionState: {
      ...scene.adoptionState,
      history: scene.adoptionState.history.map((h) => ({ ...h })),
    },
  };
}

export function cloneStyleConsistencyDocument(
  doc: StyleConsistencyDocument,
): StyleConsistencyDocument {
  return {
    version: 1,
    scenes: doc.scenes.map(cloneSceneTarget),
    extraExternalItems: doc.extraExternalItems.map((item) => ({ ...item })),
    externalHandoffLog: doc.externalHandoffLog.map((rec) => ({
      ...rec,
      itemTitles: [...rec.itemTitles],
    })),
    evaluationRecords: doc.evaluationRecords.map((rec) => ({ ...rec })),
  };
}

export function createStarterStyleConsistencyDocument(): StyleConsistencyDocument {
  const scenes: SceneStyleTarget[] = [
    {
      sceneKey: "scene_char_normal",
      subjectKind: "character",
      subjectName: "主人公 アオイ",
      category: "character_normal",
      sceneTitle: "通常場面（現代・駅前ロータリー）",
      episodeCutLabel: "第2話・カット1（現代パート）",
      bibleEntryId: "wb_starter_char_aoi",
      castingClipId: "cut_ep2_c01_normal",
      adoptedVersionNumber: 2,
      adoptedVersionReason: "第2話の現代パート基準版（標準ネイビーコート）を採用",
      cutExceptions: [],
      intentionalChanges: ["昼の駅前自然光に合わせ、肩ハイライトのみ控えめに強調"],
      referenceAsset: {
        assetId: "ref_char_aoi_normal_v2",
        displayName: "アオイ 標準立絵（承認済み原画）",
        filename: "aoi_normal_v2_approved.png",
        protectionLevel: "original",
        licenseStatus: "licensed",
        licenseNote: "自社制作原画・シリーズ内および許諾ツール利用可",
        adoptedVersionNumber: 2,
        adoptedVersionLabel: "採用版 v2",
        styleSummary: "すっきりした線画、濃紺ハーフコート、左耳の銀イヤーカフ、自然光の透明感",
        paletteNotes: "髪 #1F2A44 / 肌 #F6DEC9 / コート #273C63 / 環境光 5600K",
        rulesToPreserve: [
          "前髪の分け目は右寄りを維持する",
          "左耳の銀イヤーカフを省略しない",
          "眉と目の距離バランスを基準原画に揃える",
        ],
        previewVariant: "character_normal_ref",
      },
      candidates: [
        {
          candidateId: "cand_char_normal_01",
          displayName: "通常場面・駅前カット候補 A",
          filename: "ep2_c01_aoi_candidate_a.png",
          protectionLevel: "candidate_draft",
          licenseStatus: "licensed",
          licenseNote: "自社スタイル参照生成・使用許可済み",
          generatedByLabel: "見本スタイル参照（候補層）",
          styleNotes: "顔立ち・コート色・駅前パースを高精度に再現した候補",
          previewVariant: "character_normal_cand",
          diffHints: {
            face_form: {
              statusHint: "aligned",
              summaryJa: "目元・前髪分け目・イヤーカフの位置が基準原画と一致",
              markerX: 50,
              markerY: 28,
            },
            costume_package: {
              statusHint: "aligned",
              summaryJa: "濃紺ハーフコートの襟幅とボタン配置が一致",
              markerX: 50,
              markerY: 60,
            },
            color_palette: {
              statusHint: "aligned",
              summaryJa: "5600K自然光の肌色・コート彩度が許容誤差内",
              markerX: 72,
              markerY: 46,
            },
            background_placement: {
              statusHint: "aligned",
              summaryJa: "駅前アーケードの水平線と立ち位置・接地影が自然",
              markerX: 24,
              markerY: 78,
            },
          },
        },
      ],
      selectedCandidateId: "cand_char_normal_01",
      aspectChecks: createInitialAspectChecks({
        face_form: {
          verdict: "match",
          note: "前髪の分け目・左耳イヤーカフともに基準通り",
          updatedAtIso: "2026-12-22T10:00:00.000Z",
        },
        costume_package: {
          verdict: "match",
          note: "標準ネイビーコートの造形一致",
          updatedAtIso: "2026-12-22T10:00:00.000Z",
        },
        color_palette: {
          verdict: "match",
          note: "昼の自然光トーンに適合",
          updatedAtIso: "2026-12-22T10:00:00.000Z",
        },
        background_placement: {
          verdict: "match",
          note: "駅前ロータリーのパースと視線高さが一致",
          updatedAtIso: "2026-12-22T10:00:00.000Z",
        },
      }),
      adoptionState: {
        status: "pending",
        adoptedCandidateId: null,
        adoptedCandidateName: null,
        adoptedAtIso: null,
        adoptionReason: "",
        history: [],
      },
    },
    {
      sceneKey: "scene_char_flashback",
      subjectKind: "character",
      subjectName: "主人公 アオイ",
      category: "character_flashback",
      sceneTitle: "回想場面（雨上がりの通学路）",
      episodeCutLabel: "第2話・カット2（回想・カット例外あり）",
      bibleEntryId: "wb_starter_char_aoi",
      castingClipId: "cut_ep2_c02_flashback",
      adoptedVersionNumber: 2,
      adoptedVersionReason: "第2話の採用版 v2 を基準にしつつ回想カット例外を上書き適用",
      cutExceptions: [
        {
          fieldLabelJa: "衣装・外装",
          valueJa: "旧制服ブレザー（赤リボン付き）",
          reasonJa: "学生時代の回想カットのため現代コートから一時変更",
          sourceLevelJa: "カット例外",
        },
        {
          fieldLabelJa: "時間帯・色調",
          valueJa: "夕方・雨上がり（暖色アンバー調）",
          reasonJa: "回想パートと現代パートを一目で区別する演出指定",
          sourceLevelJa: "場面指定",
        },
      ],
      intentionalChanges: [
        "回想衣装として旧制服ブレザーへ切り替え（カット例外）",
        "画面全体に暖色アンバーの夕方光を乗せ、彩度をわずかに落とす",
      ],
      referenceAsset: {
        assetId: "ref_char_aoi_flashback_v2",
        displayName: "アオイ 回想用基準シート（承認済み）",
        filename: "aoi_flashback_ref_v2_approved.png",
        protectionLevel: "approved_locked",
        licenseStatus: "licensed",
        licenseNote: "自社承認済み設定シート・商用利用許可済み",
        adoptedVersionNumber: 2,
        adoptedVersionLabel: "採用版 v2 ＋ カット例外",
        styleSummary: "同一人物の顔立ちを維持し、旧制服ブレザー＋雨上がり夕方の暖色トーンへ調整",
        paletteNotes: "髪 #262A3E / 肌 #F4D2B4 / ブレザー #3B465E / 回想アンバー #D98A42",
        rulesToPreserve: [
          "顔立ち・目元バランス・前髪分け目は通常場面と完全一致させる",
          "回想時は左耳イヤーカフを外す（学生時代設定）",
          "雨上がりの濡れた路面反射を足元へ残す",
        ],
        previewVariant: "character_flashback_ref",
      },
      candidates: [
        {
          candidateId: "cand_char_flashback_01",
          displayName: "回想場面・通学路カット候補 A",
          filename: "ep2_c02_aoi_flashback_cand_a.png",
          protectionLevel: "candidate_draft",
          licenseStatus: "licensed",
          licenseNote: "自社見本生成・使用許可済み",
          generatedByLabel: "見本スタイル参照（候補層）",
          styleNotes: "顔立ちの一致と旧制服・アンバー調の意図した変化を両立した候補",
          previewVariant: "character_flashback_cand",
          diffHints: {
            face_form: {
              statusHint: "aligned",
              summaryJa: "同一人物の目元・輪郭・前髪分け目が通常場面からブレていない",
              markerX: 50,
              markerY: 28,
            },
            costume_package: {
              statusHint: "intentional",
              summaryJa: "カット例外どおり旧制服ブレザー＆赤リボンへ切替（意図した変化）",
              markerX: 50,
              markerY: 58,
            },
            color_palette: {
              statusHint: "intentional",
              summaryJa: "回想演出の暖色アンバー・低彩度トーンを適切に反映",
              markerX: 74,
              markerY: 42,
            },
            background_placement: {
              statusHint: "drift",
              summaryJa: "ガードレール位置がわずかに高め・立ち位置の微調整を要確認",
              markerX: 22,
              markerY: 74,
            },
          },
        },
      ],
      selectedCandidateId: "cand_char_flashback_01",
      aspectChecks: createInitialAspectChecks({
        face_form: {
          verdict: "match",
          note: "通常場面と同じアオイの顔立ちを保持",
          updatedAtIso: "2026-12-22T10:15:00.000Z",
        },
        costume_package: {
          verdict: "intentional_change",
          note: "カット例外の旧制服ブレザー適用を意図した変化として確認",
          updatedAtIso: "2026-12-22T10:15:00.000Z",
        },
        color_palette: {
          verdict: "intentional_change",
          note: "回想の夕方アンバー調を意図した変化として採用可",
          updatedAtIso: "2026-12-22T10:15:00.000Z",
        },
        background_placement: {
          verdict: "unreviewed",
          note: "通学路ガードレールと肩位置の関係を最終確認予定",
          updatedAtIso: null,
        },
      }),
      adoptionState: {
        status: "pending",
        adoptedCandidateId: null,
        adoptedCandidateName: null,
        adoptedAtIso: null,
        adoptionReason: "",
        history: [],
      },
    },
    {
      sceneKey: "scene_product_standard_ad",
      subjectKind: "product",
      subjectName: "ポータブルスピーカー S1",
      category: "product_standard_ad",
      sceneTitle: "標準広告（スタジオ白ホリ・基準色）",
      episodeCutLabel: "第1弾CM・カット1（ブランド基準）",
      bibleEntryId: "wb_starter_prod_speaker",
      castingClipId: "cut_cm1_c01_standard",
      adoptedVersionNumber: 1,
      adoptedVersionReason: "第1弾CMで承認済みの標準マットブラック仕様（v1）を固定参照",
      cutExceptions: [],
      intentionalChanges: ["ロゴ周囲にガイドライン規定の余白 0.5 倍以上を確保"],
      referenceAsset: {
        assetId: "ref_prod_speaker_std_v1",
        displayName: "スピーカー S1 公式基準カット（承認済み）",
        filename: "speaker_s1_standard_v1_approved.png",
        protectionLevel: "approved_locked",
        licenseStatus: "licensed",
        licenseNote: "自社ブランド管理素材・広告配信利用許可済み",
        adoptedVersionNumber: 1,
        adoptedVersionLabel: "採用版 v1（承認済み固定）",
        styleSummary: "マット黒アルマイト筐体、パンチンググリル、上部操作ボタン、白ホリ接地影",
        paletteNotes: "筐体 #232833 / パンチング #141820 / LED #F59E0B / 背景 #EAEFF6",
        rulesToPreserve: [
          "筐体アスペクト比と丸み半径（R18）を変形させない",
          "フロントグリルの穴配列とブランドロゴ位置を保持する",
          "マット黒アルマイトの粗さ感を光沢プラスチック風に崩さない",
        ],
        previewVariant: "product_standard_ref",
      },
      candidates: [
        {
          candidateId: "cand_prod_std_01",
          displayName: "標準広告・白ホリ訴求候補 A",
          filename: "cm1_c01_speaker_std_cand_a.png",
          protectionLevel: "candidate_draft",
          licenseStatus: "licensed",
          licenseNote: "自社制作候補・使用許可済み",
          generatedByLabel: "見本スタイル参照（候補層）",
          styleNotes: "白ホリ照明と接地影の自然さを保った標準CM候補",
          previewVariant: "product_standard_cand",
          diffHints: {
            face_form: {
              statusHint: "aligned",
              summaryJa: "筐体シルエット・角丸・ボタン配置が公式見本と一致",
              markerX: 50,
              markerY: 46,
            },
            costume_package: {
              statusHint: "aligned",
              summaryJa: "マット黒アルマイト質感とフロントグリル密度が一致",
              markerX: 46,
              markerY: 56,
            },
            color_palette: {
              statusHint: "aligned",
              summaryJa: "LEDアンバー発色とニュートラル白ホリの色再現が安定",
              markerX: 74,
              markerY: 44,
            },
            background_placement: {
              statusHint: "aligned",
              summaryJa: "テーブル接地影とロゴ余白 0.5 倍以上を確保",
              markerX: 50,
              markerY: 78,
            },
          },
        },
      ],
      selectedCandidateId: "cand_prod_std_01",
      aspectChecks: createInitialAspectChecks({
        face_form: {
          verdict: "match",
          note: "筐体プロポーション・グリル比一致",
          updatedAtIso: "2026-12-22T10:30:00.000Z",
        },
        costume_package: {
          verdict: "match",
          note: "マット質感と上部3ボタン仕様一致",
          updatedAtIso: "2026-12-22T10:30:00.000Z",
        },
        color_palette: {
          verdict: "match",
          note: "基準色・LED発色とも良好",
          updatedAtIso: "2026-12-22T10:30:00.000Z",
        },
        background_placement: {
          verdict: "match",
          note: "余白ガイドライン達成",
          updatedAtIso: "2026-12-22T10:30:00.000Z",
        },
      }),
      adoptionState: {
        status: "pending",
        adoptedCandidateId: null,
        adoptedCandidateName: null,
        adoptedAtIso: null,
        adoptionReason: "",
        history: [],
      },
    },
    {
      sceneKey: "scene_product_variant_ad",
      subjectKind: "product",
      subjectName: "ポータブルスピーカー S1",
      category: "product_variant_ad",
      sceneTitle: "限定カラー広告（夜間カフェ・冬のキャンペーン）",
      episodeCutLabel: "第2弾CM・カット2（限定色例外あり）",
      bibleEntryId: "wb_starter_prod_speaker",
      castingClipId: "cut_cm2_c02_limited",
      adoptedVersionNumber: 2,
      adoptedVersionReason: "第2弾CM向け改訂版 v2 に限定カラー例外を適用",
      cutExceptions: [
        {
          fieldLabelJa: "外装カラー",
          valueJa: "限定シャンパンゴールド（ヘアライン仕上げ）",
          reasonJa: "冬限定キャンペーン訴求カットのため標準マット黒から例外変更",
          sourceLevelJa: "カット例外",
        },
        {
          fieldLabelJa: "背景・演出",
          valueJa: "夜間カフェ木製テーブル＋暖色ボケ光",
          reasonJa: "ライフスタイル利用シーンの別パターン広告展開",
          sourceLevelJa: "場面指定",
        },
      ],
      intentionalChanges: [
        "外装を限定シャンパンゴールドへ変更（筐体形状・ロゴ位置は維持）",
        "背景を白ホリから夜間カフェの暖色ボケ環境へ変更",
      ],
      referenceAsset: {
        assetId: "ref_prod_speaker_limited_v2",
        displayName: "スピーカー S1 限定色ガイド（承認済み）",
        filename: "speaker_s1_limited_gold_v2_approved.png",
        protectionLevel: "approved_locked",
        licenseStatus: "licensed",
        licenseNote: "自社ブランド管理素材・第2弾CM利用許可済み",
        adoptedVersionNumber: 2,
        adoptedVersionLabel: "採用版 v2 ＋ 限定色例外",
        styleSummary: "同一筐体シルエットを維持した限定シャンパンゴールド外装・暖色カフェ照明",
        paletteNotes: "外装 #D4AF6A / グリル #3E3323 / 背景ボケ #1E1813・#F59E0B",
        rulesToPreserve: [
          "本体寸法・グリル配列・操作ボタン数は標準広告と完全一致",
          "商品手前にカップ等の小物を被せない（視認性確保）",
          "暖色環境光でもシャンパンゴールドが赤茶色に転ばないこと",
        ],
        previewVariant: "product_variant_ref",
      },
      candidates: [
        {
          candidateId: "cand_prod_variant_01",
          displayName: "限定カラー広告・夜間カフェ候補 A",
          filename: "cm2_c02_speaker_gold_cand_a.png",
          protectionLevel: "candidate_draft",
          licenseStatus: "licensed",
          licenseNote: "自社スタイル参照生成・使用許可済み",
          generatedByLabel: "見本スタイル参照（候補層）",
          styleNotes: "限定シャンパンゴールドの金属反射とカフェ木目テーブルの接地感を再現",
          previewVariant: "product_variant_cand",
          diffHints: {
            face_form: {
              statusHint: "aligned",
              summaryJa: "標準広告と同一の本体プロポーション・ボタン形状を維持",
              markerX: 50,
              markerY: 46,
            },
            costume_package: {
              statusHint: "intentional",
              summaryJa: "限定シャンパンゴールド外装へ正確に切替（意図した変化）",
              markerX: 50,
              markerY: 56,
            },
            color_palette: {
              statusHint: "intentional",
              summaryJa: "暖色カフェ照明下でゴールド金属色が白飛びせず視認可能",
              markerX: 74,
              markerY: 36,
            },
            background_placement: {
              statusHint: "aligned",
              summaryJa: "木製テーブル上の接地影と背後のボケ配置が商品を引き立てている",
              markerX: 28,
              markerY: 76,
            },
          },
        },
      ],
      selectedCandidateId: "cand_prod_variant_01",
      aspectChecks: createInitialAspectChecks({
        face_form: {
          verdict: "match",
          note: "標準広告と同一筐体形状・比率を維持",
          updatedAtIso: "2026-12-22T10:45:00.000Z",
        },
        costume_package: {
          verdict: "intentional_change",
          note: "限定シャンパンゴールド外装のカット例外を確認",
          updatedAtIso: "2026-12-22T10:45:00.000Z",
        },
        color_palette: {
          verdict: "intentional_change",
          note: "夜間カフェの暖色ボケ演出として意図通り",
          updatedAtIso: "2026-12-22T10:45:00.000Z",
        },
        background_placement: {
          verdict: "match",
          note: "テーブル接地と手前被りなしを確認",
          updatedAtIso: "2026-12-22T10:45:00.000Z",
        },
      }),
      adoptionState: {
        status: "pending",
        adoptedCandidateId: null,
        adoptedCandidateName: null,
        adoptedAtIso: null,
        adoptionReason: "",
        history: [],
      },
    },
  ];

  const extraExternalItems: ExternalHandoffItem[] = [
    {
      itemId: "ext_unlicensed_ref_sample",
      displayName: "参考スクラップ画像（権利未確認・外部入手）",
      filename: "third_party_mood_scrap_unlicensed.jpg",
      roleLabelJa: "ムード参考（未許可）",
      licenseStatus: "unlicensed",
      licenseNote: "外部サイト収集の参考スクラップのため権利確認未完了・外部送信禁止",
    },
    {
      itemId: "ext_restricted_internal_draft",
      displayName: "未公開ティザー背景ラフ（社内限定）",
      filename: "confidential_teaser_bg_internal.png",
      roleLabelJa: "社内限定ラフ",
      licenseStatus: "restricted",
      licenseNote: "NDA対象・社内閲覧限定のため外部ツール送信禁止",
    },
  ];

  const evaluationRecords: ConsistencyEvaluationRecord[] = [
    {
      recordId: "eval_char_normal_01",
      category: "character_normal",
      sceneTitle: "通常場面（第2話・駅前ロータリー）",
      subjectName: "主人公 アオイ",
      assetTitle: "アオイ 標準立絵（承認済み原画）",
      licenseStatus: "licensed",
      baselinePrepMinutes: 35,
      assistedPrepMinutes: 12,
      baselineReworkMinutes: 48,
      assistedReworkMinutes: 18,
      baselineMissedIssues: 3,
      assistedMissedIssues: 0,
      baselineFalsePositives: 1,
      assistedFalsePositives: 1,
      memo: "採用版自動絞り込みで見本収集が短縮し、イヤーカフ抜けの見落としが解消",
      recordedAtIso: "2026-12-22T11:00:00.000Z",
    },
    {
      recordId: "eval_char_flashback_01",
      category: "character_flashback",
      sceneTitle: "回想場面（第2話・雨上がりの通学路）",
      subjectName: "主人公 アオイ",
      assetTitle: "アオイ 回想用基準シート（承認済み）",
      licenseStatus: "licensed",
      baselinePrepMinutes: 45,
      assistedPrepMinutes: 16,
      baselineReworkMinutes: 60,
      assistedReworkMinutes: 26,
      baselineMissedIssues: 4,
      assistedMissedIssues: 1,
      baselineFalsePositives: 1,
      assistedFalsePositives: 2,
      memo: "旧制服例外とアンバー色調の意図した変化を分離確認でき手直し減。背景パースの誤指摘が1件増のため最終目視併用推奨",
      recordedAtIso: "2026-12-22T11:20:00.000Z",
    },
    {
      recordId: "eval_prod_std_01",
      category: "product_standard_ad",
      sceneTitle: "標準広告（第1弾CM・白ホリ）",
      subjectName: "ポータブルスピーカー S1",
      assetTitle: "スピーカー S1 公式基準カット（承認済み）",
      licenseStatus: "licensed",
      baselinePrepMinutes: 30,
      assistedPrepMinutes: 10,
      baselineReworkMinutes: 40,
      assistedReworkMinutes: 14,
      baselineMissedIssues: 2,
      assistedMissedIssues: 0,
      baselineFalsePositives: 0,
      assistedFalsePositives: 0,
      memo: "筐体形状とロゴ余白をスプリット比較で即確認でき誤指摘ゼロ",
      recordedAtIso: "2026-12-22T11:40:00.000Z",
    },
    {
      recordId: "eval_prod_var_01",
      category: "product_variant_ad",
      sceneTitle: "限定カラー広告（第2弾CM・夜間カフェ）",
      subjectName: "ポータブルスピーカー S1",
      assetTitle: "スピーカー S1 限定色ガイド（承認済み）",
      licenseStatus: "licensed",
      baselinePrepMinutes: 40,
      assistedPrepMinutes: 15,
      baselineReworkMinutes: 55,
      assistedReworkMinutes: 22,
      baselineMissedIssues: 3,
      assistedMissedIssues: 0,
      baselineFalsePositives: 1,
      assistedFalsePositives: 1,
      memo: "限定色例外と標準筐体基準を同時確認でき、色転び手直しを大幅削減",
      recordedAtIso: "2026-12-22T12:00:00.000Z",
    },
  ];

  return {
    version: 1,
    scenes,
    extraExternalItems,
    externalHandoffLog: [],
    evaluationRecords,
  };
}

/**
 * Resolves a scene target against live read-only #508 (ShotCasting) and #509 (BibleVersion) state.
 * Never mutates either store; merges adopted version metadata and cut-level exceptions when matched.
 */
export function resolveSceneTargetWithBibleAndCasting(
  scene: SceneStyleTarget,
  options: {
    readonly bibleEntries?: readonly WorldBibleEntry[];
    readonly bibleVersionDoc?: BibleVersionDocument | null;
    readonly castingDoc?: ShotCastingDocument | null;
    readonly context?: WorldBibleContext | null;
  } = {},
): SceneStyleTarget {
  const { bibleEntries = [], bibleVersionDoc = null, castingDoc = null, context = null } = options;
  const matchedEntry = scene.bibleEntryId
    ? (bibleEntries.find((entry) => entry.entryId === scene.bibleEntryId) ?? null)
    : null;

  let adoptedVersionNumber = scene.adoptedVersionNumber;
  let adoptedVersionReason = scene.adoptedVersionReason;
  let rulesToPreserve = [...scene.referenceAsset.rulesToPreserve];
  let styleSummary = scene.referenceAsset.styleSummary;

  if (matchedEntry && bibleVersionDoc) {
    const adoptions = getAdoptionsForEntry(bibleVersionDoc, matchedEntry.entryId);
    const preferredAdoption =
      adoptions.find((rec) => rec.scopeId === scene.castingClipId) ??
      adoptions.find((rec) => rec.projectId && rec.projectId === context?.projectId) ??
      adoptions[0] ??
      null;
    if (preferredAdoption) {
      const resolved = resolveAdoptedEntrySnapshot(
        bibleVersionDoc,
        matchedEntry,
        preferredAdoption.scopeKind,
        preferredAdoption.scopeId,
      );
      if (resolved.revision) {
        adoptedVersionNumber = resolved.revision.versionNumber;
        adoptedVersionReason = preferredAdoption.adoptedReason || resolved.revision.changeReason;
      }
      if (resolved.entry.rules.length > 0) {
        rulesToPreserve = [...resolved.entry.rules];
      }
      if (resolved.entry.summary.trim()) {
        styleSummary = resolved.entry.summary.trim();
      }
    }
  }

  const cutExceptions: SceneCutExceptionItem[] = scene.cutExceptions.map((item) => ({ ...item }));
  if (castingDoc && scene.castingClipId) {
    const resolvedCasting = resolveShotCastingContext(
      castingDoc,
      {
        targetLevel: "cut",
        seriesId: context?.seriesId ?? null,
        projectId: context?.projectId ?? null,
        episodeId: context?.episodeId ?? null,
        clipId: scene.castingClipId,
      },
      bibleEntries,
    );
    for (const member of resolvedCasting.castMembers) {
      if (scene.bibleEntryId && member.entryId !== scene.bibleEntryId) continue;
      if (member.costumeOrColor.isOverridden && member.costumeOrColor.effectiveValue) {
        const alreadyListed = cutExceptions.some(
          (ex) => ex.valueJa === member.costumeOrColor.effectiveValue,
        );
        if (!alreadyListed) {
          const levelMeta = member.costumeOrColor.sourceLevel
            ? CASTING_SCOPE_META[member.costumeOrColor.sourceLevel].shortLabelJa
            : "カット例外";
          cutExceptions.push({
            fieldLabelJa: "衣装・外装（設定連携）",
            valueJa: member.costumeOrColor.effectiveValue,
            reasonJa: member.costumeOrColor.reason || "カット固有の例外指定",
            sourceLevelJa: levelMeta,
          });
        }
      }
      if (member.ageOrVariant.isOverridden && member.ageOrVariant.effectiveValue) {
        const alreadyListed = cutExceptions.some(
          (ex) => ex.valueJa === member.ageOrVariant.effectiveValue,
        );
        if (!alreadyListed) {
          const levelMeta = member.ageOrVariant.sourceLevel
            ? CASTING_SCOPE_META[member.ageOrVariant.sourceLevel].shortLabelJa
            : "カット例外";
          cutExceptions.push({
            fieldLabelJa: "年齢・バリエーション（設定連携）",
            valueJa: member.ageOrVariant.effectiveValue,
            reasonJa: member.ageOrVariant.reason || "場面・カット固有バリエーション",
            sourceLevelJa: levelMeta,
          });
        }
      }
    }
    if (
      resolvedCasting.conditions.timeOfDay.isOverridden &&
      resolvedCasting.conditions.timeOfDay.effectiveValue
    ) {
      const val = resolvedCasting.conditions.timeOfDay.effectiveValue;
      if (!cutExceptions.some((ex) => ex.valueJa.includes(val))) {
        cutExceptions.push({
          fieldLabelJa: "時間帯（設定連携）",
          valueJa: val,
          reasonJa: resolvedCasting.conditions.timeOfDay.reason || "カット固有の時間帯指定",
          sourceLevelJa: "カット例外",
        });
      }
    }
  }

  const versionBadge =
    cutExceptions.length > 0
      ? `採用版 ${formatVersionLabel(adoptedVersionNumber)} ＋ 例外 ${cutExceptions.length} 件`
      : `採用版 ${formatVersionLabel(adoptedVersionNumber)}`;

  return {
    ...cloneSceneTarget(scene),
    adoptedVersionNumber,
    adoptedVersionReason,
    cutExceptions,
    referenceAsset: {
      ...scene.referenceAsset,
      adoptedVersionNumber,
      adoptedVersionLabel: versionBadge,
      styleSummary,
      rulesToPreserve,
    },
  };
}

export function getSelectedCandidate(scene: SceneStyleTarget): StyleCandidateLayer {
  return (
    scene.candidates.find((c) => c.candidateId === scene.selectedCandidateId) ?? scene.candidates[0]
  );
}

/**
 * Explicitly enforces immutability of original drawings and approved references.
 * Any attempt to overwrite a protected reference asset directly is rejected cleanly.
 */
export function attemptOverwriteProtectedAsset(
  asset: StyleReferenceAsset,
  _proposedPatch: Partial<Pick<StyleReferenceAsset, "displayName" | "filename" | "styleSummary">>,
): ProtectedAssetOverwriteResult {
  const label = asset.protectionLevel === "original" ? "原画" : "承認済み見本";
  return {
    ok: false,
    blockedReason: "protected_original_or_approved",
    messageJa: `「${asset.displayName}」は${label}として上書き保護されているため直接変更できません。変更案は候補層として分離保存し、場面ごとに採否を行ってください。`,
    preservedAsset: {
      ...asset,
      rulesToPreserve: [...asset.rulesToPreserve],
    },
  };
}

/**
 * Generates a scene-conditional Unified Style Reference Pack (Markdown) scoped strictly
 * to the scene's adopted version, cut exceptions, rules to preserve, and intentional changes.
 * Intentionally omits internal IDs so creators can share it directly.
 */
export function buildSceneStyleReferencePack(
  scene: SceneStyleTarget,
  candidate?: StyleCandidateLayer,
): SceneStyleReferencePackResult {
  const activeCandidate = candidate ?? getSelectedCandidate(scene);
  const licenseCleared =
    scene.referenceAsset.licenseStatus === "licensed" &&
    activeCandidate.licenseStatus === "licensed";

  const lines: string[] = [
    `# 【場面条件付き 統一制作指示書（スタイル参照パック）】`,
    `- **対象**: ${scene.subjectName}（${SCENE_CATEGORY_META[scene.category].labelJa}）`,
    `- **場面・カット**: ${scene.sceneTitle} ／ ${scene.episodeCutLabel}`,
    `- **採用基準**: ${scene.referenceAsset.adoptedVersionLabel}（${scene.adoptedVersionReason}）`,
    `- **採用見本（保護対象）**: ${scene.referenceAsset.displayName}（${scene.referenceAsset.filename} · ${LICENSE_STATUS_META[scene.referenceAsset.licenseStatus].labelJa}）`,
    `- **比較中の候補層**: ${activeCandidate.displayName}（${activeCandidate.filename} · ${LICENSE_STATUS_META[activeCandidate.licenseStatus].labelJa}）`,
    "",
    "## 1. この場面のカット例外（採用版からの差分条件）",
  ];

  if (scene.cutExceptions.length === 0) {
    lines.push("- なし（採用版の基準仕様をそのまま適用）");
  } else {
    for (const ex of scene.cutExceptions) {
      lines.push(
        `- **${ex.fieldLabelJa}** [${ex.sourceLevelJa}]: ${ex.valueJa}（理由: ${ex.reasonJa}）`,
      );
    }
  }

  lines.push("", "## 2. 変えてはいけない基準（採用見本から継承）");
  lines.push(`- **テイスト基準**: ${scene.referenceAsset.styleSummary}`);
  lines.push(`- **配色・照明基準**: ${scene.referenceAsset.paletteNotes}`);
  for (const rule of scene.referenceAsset.rulesToPreserve) {
    lines.push(`- ${rule}`);
  }

  lines.push("", "## 3. この場面で意図的に変える要素（残すべき変化）");
  if (scene.intentionalChanges.length === 0) {
    lines.push("- 意図的な変化なし（基準見本と完全一致を目指す）");
  } else {
    for (const change of scene.intentionalChanges) {
      lines.push(`- ${change}`);
    }
  }

  lines.push("", "## 4. 4 観点チェック状況");
  for (const key of CONSISTENCY_ASPECT_ORDER) {
    const meta = CONSISTENCY_ASPECT_META[key];
    const check = scene.aspectChecks[key];
    const verdictLabel = ASPECT_VERDICT_META[check.verdict].labelJa;
    const noteText = check.note.trim() ? ` — ${check.note.trim()}` : "";
    lines.push(`- **${meta.labelJa}**: ${verdictLabel}${noteText}`);
  }

  lines.push(
    "",
    "## 5. 原画保護・利用許可ルール",
    "- 原画および承認済み見本は上書きせず、生成・調整結果は必ず別候補層として保存すること。",
    `- 利用許可状態: ${licenseCleared ? "すべて使用許可済み（同意ゲート通過後に外部持ち出し可）" : "未許可または社内限定素材を含むため外部送信不可"}`,
  );

  return {
    sceneTitle: scene.sceneTitle,
    subjectName: scene.subjectName,
    adoptedVersionLabel: scene.referenceAsset.adoptedVersionLabel,
    cutExceptionCount: scene.cutExceptions.length,
    licenseCleared,
    markdown: lines.join("\n"),
  };
}

export function updateSceneAspectCheck(
  doc: StyleConsistencyDocument,
  params: {
    readonly sceneKey: string;
    readonly aspect: ConsistencyAspectKey;
    readonly verdict: AspectVerdict;
    readonly note: string;
    readonly nowIso?: string;
  },
): StyleConsistencyDocument {
  const timestamp = params.nowIso ?? new Date().toISOString();
  const next = cloneStyleConsistencyDocument(doc);
  return {
    ...next,
    scenes: next.scenes.map((scene) => {
      if (scene.sceneKey !== params.sceneKey) return scene;
      return {
        ...scene,
        aspectChecks: {
          ...scene.aspectChecks,
          [params.aspect]: {
            aspect: params.aspect,
            verdict: params.verdict,
            note: params.note.trim(),
            updatedAtIso: timestamp,
          },
        },
      };
    }),
  };
}

/**
 * Adopts a candidate ONLY for the specified scene key, storing it in the separate candidate
 * adoption layer. Original/approved reference assets and all other scenes remain untouched.
 */
export function adoptSceneCandidate(
  doc: StyleConsistencyDocument,
  params: {
    readonly sceneKey: string;
    readonly candidateId?: string;
    readonly reason?: string;
    readonly nowIso?: string;
  },
): StyleConsistencyDocument {
  const timestamp = params.nowIso ?? new Date().toISOString();
  const next = cloneStyleConsistencyDocument(doc);
  return {
    ...next,
    scenes: next.scenes.map((scene) => {
      if (scene.sceneKey !== params.sceneKey) return scene;
      const targetCand =
        scene.candidates.find(
          (c) => c.candidateId === (params.candidateId ?? scene.selectedCandidateId),
        ) ?? scene.candidates[0];
      if (!targetCand) return scene;
      const reason =
        params.reason?.trim() ||
        `${scene.sceneTitle}の4観点確認に基づき候補層「${targetCand.displayName}」を採用`;
      const historyItem: SceneAdoptionHistoryItem = {
        id: `hist_${scene.adoptionState.history.length + 1}_${timestamp}`,
        action: "adopt",
        candidateId: targetCand.candidateId,
        candidateName: targetCand.displayName,
        reason,
        timestampIso: timestamp,
      };
      return {
        ...scene,
        selectedCandidateId: targetCand.candidateId,
        adoptionState: {
          status: "adopted",
          adoptedCandidateId: targetCand.candidateId,
          adoptedCandidateName: targetCand.displayName,
          adoptedAtIso: timestamp,
          adoptionReason: reason,
          history: [historyItem, ...scene.adoptionState.history],
        },
      };
    }),
  };
}

/**
 * Rolls back ONLY the specified scene's candidate adoption, leaving other scenes and
 * all original/approved reference assets completely untouched.
 */
export function rollbackSceneCandidate(
  doc: StyleConsistencyDocument,
  params: {
    readonly sceneKey: string;
    readonly reason?: string;
    readonly nowIso?: string;
  },
): StyleConsistencyDocument {
  const timestamp = params.nowIso ?? new Date().toISOString();
  const next = cloneStyleConsistencyDocument(doc);
  return {
    ...next,
    scenes: next.scenes.map((scene) => {
      if (scene.sceneKey !== params.sceneKey) return scene;
      const prevName = scene.adoptionState.adoptedCandidateName;
      const reason =
        params.reason?.trim() ||
        `${scene.sceneTitle}の候補採用を取り消し、承認済み見本基準へ戻した`;
      const historyItem: SceneAdoptionHistoryItem = {
        id: `hist_${scene.adoptionState.history.length + 1}_${timestamp}`,
        action: "rollback",
        candidateId: scene.adoptionState.adoptedCandidateId,
        candidateName: prevName,
        reason,
        timestampIso: timestamp,
      };
      return {
        ...scene,
        adoptionState: {
          status: "rolled_back",
          adoptedCandidateId: null,
          adoptedCandidateName: null,
          adoptedAtIso: null,
          adoptionReason: reason,
          history: [historyItem, ...scene.adoptionState.history],
        },
      };
    }),
  };
}

export function buildExternalHandoffItemsForScene(
  scene: SceneStyleTarget,
  extraItems: readonly ExternalHandoffItem[] = [],
  includeExtraItemIds: readonly string[] = [],
): ExternalHandoffItem[] {
  const activeCandidate = getSelectedCandidate(scene);
  const baseItems: ExternalHandoffItem[] = [
    {
      itemId: scene.referenceAsset.assetId,
      displayName: scene.referenceAsset.displayName,
      filename: scene.referenceAsset.filename,
      roleLabelJa: `採用見本（${scene.referenceAsset.adoptedVersionLabel}）`,
      licenseStatus: scene.referenceAsset.licenseStatus,
      licenseNote: scene.referenceAsset.licenseNote,
    },
    {
      itemId: activeCandidate.candidateId,
      displayName: activeCandidate.displayName,
      filename: activeCandidate.filename,
      roleLabelJa: "比較対象候補",
      licenseStatus: activeCandidate.licenseStatus,
      licenseNote: activeCandidate.licenseNote,
    },
    {
      itemId: `brief_${scene.sceneKey}`,
      displayName: `${scene.sceneTitle}・場面条件付き統一制作指示書`,
      filename: `${scene.category}_style_brief.md`,
      roleLabelJa: "統一制作指示書（Markdown）",
      licenseStatus: "licensed",
      licenseNote: "本画面で生成された場面条件付き指示書テキスト",
    },
  ];

  const includeSet = new Set(includeExtraItemIds);
  for (const extra of extraItems) {
    if (includeSet.has(extra.itemId)) {
      baseItems.push({ ...extra });
    }
  }
  return baseItems;
}

export function evaluateExternalHandoffPreflight(
  destinationId: ExternalDestinationId,
  items: readonly ExternalHandoffItem[],
): ExternalHandoffPreflight {
  const destMeta = EXTERNAL_DESTINATION_META[destinationId];
  const blockedItems = items.filter(
    (item) => !LICENSE_STATUS_META[item.licenseStatus].externalAllowed,
  );
  const licensedCount = items.length - blockedItems.length;
  const canProceedWithConsent = items.length > 0 && blockedItems.length === 0;
  const blockedSummaryJa =
    blockedItems.length > 0
      ? `外部送信できません（未許可または社内限定の素材が ${blockedItems.length} 件含まれています）: ${blockedItems
          .map(
            (item) =>
              `「${item.displayName}」（${LICENSE_STATUS_META[item.licenseStatus].labelJa}）`,
          )
          .join("、")}`
      : items.length === 0
        ? "送信対象が選択されていません。"
        : null;

  return {
    destinationId,
    destinationLabelJa: destMeta.labelJa,
    transportLabelJa: destMeta.transportLabelJa,
    items: items.map((item) => ({ ...item })),
    licensedCount,
    blockedItems,
    canProceedWithConsent,
    blockedSummaryJa,
  };
}

/**
 * Mandatory Consent Gate for external handoff / export of style references or briefs.
 * Blocks execution if any non-licensed asset is present OR if explicit user consent is missing.
 */
export function executeExternalStyleHandoff(
  doc: StyleConsistencyDocument,
  params: {
    readonly sceneKey: string;
    readonly destinationId: ExternalDestinationId;
    readonly items: readonly ExternalHandoffItem[];
    readonly agreedByUser: boolean;
    readonly consentNote?: string;
    readonly nowIso?: string;
  },
): ExternalHandoffExecutionResult {
  const preflight = evaluateExternalHandoffPreflight(params.destinationId, params.items);
  if (!preflight.canProceedWithConsent) {
    return {
      ok: false,
      blockedReason: "unlicensed_asset",
      messageJa:
        preflight.blockedSummaryJa ??
        "未許可または社内限定素材が含まれるため外部送信をブロックしました。",
      nextDocument: doc,
    };
  }

  if (!params.agreedByUser) {
    return {
      ok: false,
      blockedReason: "consent_required",
      messageJa: `「${preflight.destinationLabelJa}」への送信は、送信先・送信対象 ${preflight.items.length} 件・利用許可ステータスを確認し、明示的な同意にチェックを入れるまで実行できません。`,
      nextDocument: doc,
    };
  }

  const scene = doc.scenes.find((s) => s.sceneKey === params.sceneKey) ?? doc.scenes[0];
  const timestamp = params.nowIso ?? new Date().toISOString();
  const pack = scene ? buildSceneStyleReferencePack(scene) : null;
  const record: ExternalHandoffAuditRecord = {
    id: `handoff_${doc.externalHandoffLog.length + 1}_${timestamp}`,
    destinationId: params.destinationId,
    destinationLabelJa: preflight.destinationLabelJa,
    sceneTitle: scene?.sceneTitle ?? "対象場面",
    itemTitles: preflight.items.map((item) => item.displayName),
    consentedAtIso: timestamp,
    consentNote:
      params.consentNote?.trim() || "送信先・対象ファイル・使用許可ステータスを確認し明示同意",
  };
  const next = cloneStyleConsistencyDocument(doc);
  return {
    ok: true,
    messageJa: `利用者の明示同意を確認し、「${preflight.destinationLabelJa}」向けに ${preflight.items.length} 件の送信準備（出力）を実行しました。`,
    nextDocument: {
      ...next,
      externalHandoffLog: [record, ...next.externalHandoffLog],
    },
    record,
    exportedPackMarkdown: pack?.markdown ?? "",
  };
}

export function addLicensedEvaluationRecord(
  doc: StyleConsistencyDocument,
  input: AddEvaluationRecordInput,
): AddEvaluationRecordResult {
  if (!LICENSE_STATUS_META[input.licenseStatus].evalAllowed) {
    return {
      ok: false,
      blockedReason: "non_licensed_asset",
      messageJa: `「${input.assetTitle || "対象素材"}」は${LICENSE_STATUS_META[input.licenseStatus].labelJa}のため比較評価へ追加できません。使用許可済み素材のみ評価対象に含めてください。`,
      nextDocument: doc,
    };
  }

  const numericValues = [
    input.baselinePrepMinutes,
    input.assistedPrepMinutes,
    input.baselineReworkMinutes,
    input.assistedReworkMinutes,
    input.baselineMissedIssues,
    input.assistedMissedIssues,
    input.baselineFalsePositives,
    input.assistedFalsePositives,
  ];
  if (numericValues.some((v) => !Number.isFinite(v) || v < 0)) {
    return {
      ok: false,
      blockedReason: "invalid_metrics",
      messageJa: "時間および件数は 0 以上の数値で入力してください。",
      nextDocument: doc,
    };
  }

  const timestamp = input.nowIso ?? new Date().toISOString();
  const addedRecord: ConsistencyEvaluationRecord = {
    recordId: `eval_${doc.evaluationRecords.length + 1}_${timestamp}`,
    category: input.category,
    sceneTitle: input.sceneTitle.trim() || SCENE_CATEGORY_META[input.category].labelJa,
    subjectName: input.subjectName.trim() || "評価対象",
    assetTitle: input.assetTitle.trim() || "使用許可済み素材",
    licenseStatus: "licensed",
    baselinePrepMinutes: Math.round(input.baselinePrepMinutes),
    assistedPrepMinutes: Math.round(input.assistedPrepMinutes),
    baselineReworkMinutes: Math.round(input.baselineReworkMinutes),
    assistedReworkMinutes: Math.round(input.assistedReworkMinutes),
    baselineMissedIssues: Math.round(input.baselineMissedIssues),
    assistedMissedIssues: Math.round(input.assistedMissedIssues),
    baselineFalsePositives: Math.round(input.baselineFalsePositives),
    assistedFalsePositives: Math.round(input.assistedFalsePositives),
    memo: input.memo?.trim() ?? "",
    recordedAtIso: timestamp,
  };

  const next = cloneStyleConsistencyDocument(doc);
  return {
    ok: true,
    messageJa: `使用許可済み素材「${addedRecord.assetTitle}」の比較評価を記録しました。`,
    nextDocument: {
      ...next,
      evaluationRecords: [...next.evaluationRecords, addedRecord],
    },
    addedRecord,
  };
}

function computeReductionPct(baseline: number, assisted: number): number {
  if (baseline <= 0) return assisted <= 0 ? 0 : -100;
  return Math.round(((baseline - assisted) / baseline) * 100);
}

function decideAdoptionVerdict(metrics: {
  readonly caseCount: number;
  readonly totalTimeReductionPct: number;
  readonly baselineMissed: number;
  readonly assistedMissed: number;
  readonly falsePositiveDelta: number;
  readonly assistedFalsePositives: number;
}): { readonly verdict: AdoptionScopeVerdict; readonly rationaleJa: string } {
  if (metrics.caseCount === 0) {
    return {
      verdict: "hold",
      rationaleJa: "使用許可済み素材での比較記録がまだ不足しているため判定保留",
    };
  }
  const missedWorsened = metrics.assistedMissed > metrics.baselineMissed;
  const excessiveFalsePositives = metrics.assistedFalsePositives > metrics.caseCount * 2;
  if (metrics.totalTimeReductionPct <= 0 || missedWorsened || excessiveFalsePositives) {
    return {
      verdict: "hold",
      rationaleJa: `時間短縮効果または品質指標（見落とし ${metrics.baselineMissed}→${metrics.assistedMissed}件 / 誤指摘 ${metrics.assistedFalsePositives}件）が基準未達のため改善後に再評価`,
    };
  }
  if (metrics.totalTimeReductionPct >= 25 && metrics.falsePositiveDelta <= 0) {
    return {
      verdict: "recommended",
      rationaleJa: `総工数 ${metrics.totalTimeReductionPct}% 削減・見落とし ${metrics.baselineMissed}→${metrics.assistedMissed}件へ改善・誤指摘増なしのため標準運用への積極採用を推奨`,
    };
  }
  return {
    verdict: "conditional",
    rationaleJa: `総工数 ${metrics.totalTimeReductionPct}% 削減・見落とし ${metrics.baselineMissed}→${metrics.assistedMissed}件へ改善（誤指摘差分 ${metrics.falsePositiveDelta >= 0 ? `+${metrics.falsePositiveDelta}` : metrics.falsePositiveDelta}件のため作画監督・担当者の最終目視を併用して条件付き採用）`,
  };
}

export function evaluateConsistencyBenchmark(
  rawRecords: readonly ConsistencyEvaluationRecord[],
): ConsistencyBenchmarkSummary {
  const licensedRecords = rawRecords.filter(
    (rec) => LICENSE_STATUS_META[rec.licenseStatus].evalAllowed,
  );
  const excludedNonLicensedCount = rawRecords.length - licensedRecords.length;

  const categories: readonly SceneConsistencyCategory[] = [
    "character_normal",
    "character_flashback",
    "product_standard_ad",
    "product_variant_ad",
  ];

  const byCategory: CategoryEvaluationSummary[] = categories.map((category) => {
    const bucket = licensedRecords.filter((r) => r.category === category);
    const baselinePrepMinutes = bucket.reduce((acc, r) => acc + r.baselinePrepMinutes, 0);
    const assistedPrepMinutes = bucket.reduce((acc, r) => acc + r.assistedPrepMinutes, 0);
    const baselineReworkMinutes = bucket.reduce((acc, r) => acc + r.baselineReworkMinutes, 0);
    const assistedReworkMinutes = bucket.reduce((acc, r) => acc + r.assistedReworkMinutes, 0);
    const baselineMissedIssues = bucket.reduce((acc, r) => acc + r.baselineMissedIssues, 0);
    const assistedMissedIssues = bucket.reduce((acc, r) => acc + r.assistedMissedIssues, 0);
    const baselineFalsePositives = bucket.reduce((acc, r) => acc + r.baselineFalsePositives, 0);
    const assistedFalsePositives = bucket.reduce((acc, r) => acc + r.assistedFalsePositives, 0);
    const totalBaseline = baselinePrepMinutes + baselineReworkMinutes;
    const totalAssisted = assistedPrepMinutes + assistedReworkMinutes;
    const totalTimeSavedMinutes = totalBaseline - totalAssisted;
    const totalTimeReductionPct = computeReductionPct(totalBaseline, totalAssisted);
    const falsePositiveDelta = assistedFalsePositives - baselineFalsePositives;
    const { verdict, rationaleJa } = decideAdoptionVerdict({
      caseCount: bucket.length,
      totalTimeReductionPct,
      baselineMissed: baselineMissedIssues,
      assistedMissed: assistedMissedIssues,
      falsePositiveDelta,
      assistedFalsePositives,
    });

    return {
      category,
      labelJa: SCENE_CATEGORY_META[category].labelJa,
      caseCount: bucket.length,
      baselinePrepMinutes,
      assistedPrepMinutes,
      prepReductionPct: computeReductionPct(baselinePrepMinutes, assistedPrepMinutes),
      baselineReworkMinutes,
      assistedReworkMinutes,
      reworkReductionPct: computeReductionPct(baselineReworkMinutes, assistedReworkMinutes),
      totalTimeSavedMinutes,
      totalTimeReductionPct,
      baselineMissedIssues,
      assistedMissedIssues,
      missedReductionCount: baselineMissedIssues - assistedMissedIssues,
      baselineFalsePositives,
      assistedFalsePositives,
      falsePositiveDelta,
      verdict,
      rationaleJa,
    };
  });

  const totalBaselinePrepMinutes = licensedRecords.reduce((a, r) => a + r.baselinePrepMinutes, 0);
  const totalAssistedPrepMinutes = licensedRecords.reduce((a, r) => a + r.assistedPrepMinutes, 0);
  const totalBaselineReworkMinutes = licensedRecords.reduce(
    (a, r) => a + r.baselineReworkMinutes,
    0,
  );
  const totalAssistedReworkMinutes = licensedRecords.reduce(
    (a, r) => a + r.assistedReworkMinutes,
    0,
  );
  const totalBaselineMissedIssues = licensedRecords.reduce((a, r) => a + r.baselineMissedIssues, 0);
  const totalAssistedMissedIssues = licensedRecords.reduce((a, r) => a + r.assistedMissedIssues, 0);
  const totalBaselineFalsePositives = licensedRecords.reduce(
    (a, r) => a + r.baselineFalsePositives,
    0,
  );
  const totalAssistedFalsePositives = licensedRecords.reduce(
    (a, r) => a + r.assistedFalsePositives,
    0,
  );

  const totalBaseline = totalBaselinePrepMinutes + totalBaselineReworkMinutes;
  const totalAssisted = totalAssistedPrepMinutes + totalAssistedReworkMinutes;
  const totalTimeSavedMinutes = totalBaseline - totalAssisted;
  const totalTimeReductionPct = computeReductionPct(totalBaseline, totalAssisted);
  const falsePositiveDelta = totalAssistedFalsePositives - totalBaselineFalsePositives;

  const recommendedCategories = byCategory
    .filter((item) => item.verdict === "recommended")
    .map((item) => item.category);
  const conditionalCategories = byCategory
    .filter((item) => item.verdict === "conditional")
    .map((item) => item.category);
  const holdCategories = byCategory
    .filter((item) => item.verdict === "hold")
    .map((item) => item.category);

  const overallDecision = decideAdoptionVerdict({
    caseCount: licensedRecords.length,
    totalTimeReductionPct,
    baselineMissed: totalBaselineMissedIssues,
    assistedMissed: totalAssistedMissedIssues,
    falsePositiveDelta,
    assistedFalsePositives: totalAssistedFalsePositives,
  });

  const recLabels = recommendedCategories.map((c) => SCENE_CATEGORY_META[c].labelJa);
  const condLabels = conditionalCategories.map((c) => SCENE_CATEGORY_META[c].labelJa);
  const holdLabels = holdCategories.map((c) => SCENE_CATEGORY_META[c].labelJa);

  const scopeParts: string[] = [];
  if (recLabels.length > 0) {
    scopeParts.push(`積極採用: ${recLabels.join("・")}`);
  }
  if (condLabels.length > 0) {
    scopeParts.push(`条件付き採用（最終目視併用）: ${condLabels.join("・")}`);
  }
  if (holdLabels.length > 0) {
    scopeParts.push(`見送り・要検証: ${holdLabels.join("・")}`);
  }

  return {
    licensedCaseCount: licensedRecords.length,
    excludedNonLicensedCount,
    totalBaselinePrepMinutes,
    totalAssistedPrepMinutes,
    prepReductionPct: computeReductionPct(totalBaselinePrepMinutes, totalAssistedPrepMinutes),
    totalBaselineReworkMinutes,
    totalAssistedReworkMinutes,
    reworkReductionPct: computeReductionPct(totalBaselineReworkMinutes, totalAssistedReworkMinutes),
    totalTimeSavedMinutes,
    totalTimeReductionPct,
    totalBaselineMissedIssues,
    totalAssistedMissedIssues,
    missedReductionPct: computeReductionPct(totalBaselineMissedIssues, totalAssistedMissedIssues),
    totalBaselineFalsePositives,
    totalAssistedFalsePositives,
    falsePositiveDelta,
    overallVerdict: overallDecision.verdict,
    recommendedCategories,
    conditionalCategories,
    holdCategories,
    recommendedScopeSummaryJa:
      scopeParts.length > 0
        ? scopeParts.join(" ／ ")
        : "使用許可済み素材での評価記録を追加して採用範囲を判定してください。",
    byCategory,
  };
}

export function buildEvaluationSummaryMarkdown(summary: ConsistencyBenchmarkSummary): string {
  const lines: string[] = [
    "# 【見本統一支援 比較評価＆採用範囲判定レポート】",
    `- **集計対象**: 使用許可済み素材のみ（有効 ${summary.licensedCaseCount} 件 / 未許可除外 ${summary.excludedNonLicensedCount} 件）`,
    `- **総合判定**: ${ADOPTION_VERDICT_META[summary.overallVerdict].labelJa}`,
    `- **推奨採用範囲**: ${summary.recommendedScopeSummaryJa}`,
    `- **見本準備時間**: 通常 ${summary.totalBaselinePrepMinutes}分 → 支援あり ${summary.totalAssistedPrepMinutes}分（${summary.prepReductionPct}% 削減）`,
    `- **手直し時間**: 通常 ${summary.totalBaselineReworkMinutes}分 → 支援あり ${summary.totalAssistedReworkMinutes}分（${summary.reworkReductionPct}% 削減）`,
    `- **見落とし件数**: 通常 ${summary.totalBaselineMissedIssues}件 → 支援あり ${summary.totalAssistedMissedIssues}件（${summary.missedReductionPct}% 削減）`,
    `- **誤指摘件数**: 通常 ${summary.totalBaselineFalsePositives}件 → 支援あり ${summary.totalAssistedFalsePositives}件（差分 ${summary.falsePositiveDelta >= 0 ? `+${summary.falsePositiveDelta}` : summary.falsePositiveDelta}件）`,
    "",
    "## 場面カテゴリ別の採用判定",
  ];
  for (const item of summary.byCategory) {
    lines.push(
      `- **${item.labelJa}** [${ADOPTION_VERDICT_META[item.verdict].labelJa}]（${item.caseCount}件）: 準備 ${item.baselinePrepMinutes}→${item.assistedPrepMinutes}分 / 手直し ${item.baselineReworkMinutes}→${item.assistedReworkMinutes}分 / 見落とし ${item.baselineMissedIssues}→${item.assistedMissedIssues}件 / 誤指摘 ${item.baselineFalsePositives}→${item.assistedFalsePositives}件 — ${item.rationaleJa}`,
    );
  }
  return lines.join("\n");
}

function encodeSvgUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Generates crisp zero-network SVG preview illustrations representing each character/product
 * reference and candidate scene for realistic visual comparison (Side-by-side / Split / Diff).
 */
export function buildStyleComparisonPreviewUri(variant: StylePreviewVariant): string {
  switch (variant) {
    case "character_normal_ref":
    case "character_normal_cand": {
      const isCand = variant === "character_normal_cand";
      const skyTop = isCand ? "#cfe5ff" : "#d8ebff";
      const skyBot = isCand ? "#eef5ff" : "#f4f8ff";
      const coatColor = isCand ? "#253b63" : "#273c63";
      const label = isCand ? "候補層 · 通常場面（昼・駅前）" : "採用見本 v2 · 原画保護";
      return encodeSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${skyTop}"/><stop offset="100%" stop-color="${skyBot}"/></linearGradient>
  </defs>
  <rect width="320" height="200" fill="url(#sky)"/>
  <rect x="0" y="138" width="320" height="62" fill="#d5dce6"/>
  <rect x="18" y="64" width="66" height="74" fill="#b7c6db" rx="2"/>
  <rect x="236" y="54" width="68" height="84" fill="#c3d0e2" rx="2"/>
  <line x1="0" y1="138" x2="320" y2="138" stroke="#8ea0b8" stroke-width="1.5"/>
  <ellipse cx="160" cy="176" rx="48" ry="8" fill="#8b9ab0" opacity="0.5"/>
  <path d="M122 174 L132 108 Q160 98 188 108 L198 174 Z" fill="${coatColor}" stroke="#16233d" stroke-width="2"/>
  <path d="M148 106 L160 128 L172 106" fill="#f1f5f9"/>
  <circle cx="160" cy="70" r="24" fill="#f6dec9" stroke="#513c31" stroke-width="1.6"/>
  <path d="M134 68 Q138 36 162 36 Q186 38 188 72 Q178 55 166 56 Q152 54 134 68 Z" fill="#1f2a44"/>
  <circle cx="151" cy="71" r="2.6" fill="#1e293b"/>
  <circle cx="169" cy="71" r="2.6" fill="#1e293b"/>
  <path d="M155 82 Q160 85 165 82" fill="none" stroke="#8f5c4d" stroke-width="1.6" stroke-linecap="round"/>
  <circle cx="184" cy="75" r="3" fill="#e2e8f0" stroke="#64748b" stroke-width="1"/>
  <rect x="10" y="10" width="166" height="22" rx="4" fill="#0f172a" fill-opacity="0.78"/>
  <text x="18" y="25" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="10.5" font-weight="600">${label}</text>
</svg>`);
    }
    case "character_flashback_ref":
    case "character_flashback_cand": {
      const isCand = variant === "character_flashback_cand";
      const railY = isCand ? 128 : 136;
      const label = isCand ? "候補層 · 回想場面（旧制服＋夕光）" : "採用見本 v2＋例外 · 承認済み";
      return encodeSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
  <defs>
    <linearGradient id="dusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#e39d5b"/><stop offset="65%" stop-color="#f3c997"/><stop offset="100%" stop-color="#c9936a"/></linearGradient>
  </defs>
  <rect width="320" height="200" fill="url(#dusk)"/>
  <rect x="0" y="142" width="320" height="58" fill="#8b6b58"/>
  <rect x="0" y="${railY}" width="112" height="6" fill="#f4e6d4" stroke="#8a6c54" stroke-width="1"/>
  <rect x="210" y="${railY}" width="110" height="6" fill="#f4e6d4" stroke="#8a6c54" stroke-width="1"/>
  <ellipse cx="160" cy="176" rx="52" ry="9" fill="#5e4234" opacity="0.5"/>
  <path d="M124 174 L134 108 Q160 100 186 108 L196 174 Z" fill="#3b465e" stroke="#242b3d" stroke-width="2"/>
  <path d="M148 106 L160 124 L172 106 Z" fill="#fff7ed"/>
  <path d="M153 118 L160 126 L167 118 L163 130 L157 130 Z" fill="#c93b42"/>
  <circle cx="160" cy="70" r="24" fill="#f4d2b4" stroke="#5b3e30" stroke-width="1.6"/>
  <path d="M134 68 Q138 36 162 36 Q186 38 188 72 Q178 55 166 56 Q152 54 134 68 Z" fill="#262a3e"/>
  <circle cx="151" cy="71" r="2.6" fill="#1e293b"/>
  <circle cx="169" cy="71" r="2.6" fill="#1e293b"/>
  <path d="M155 82 Q160 85 165 82" fill="none" stroke="#925647" stroke-width="1.6" stroke-linecap="round"/>
  <rect x="10" y="10" width="186" height="22" rx="4" fill="#2b1b12" fill-opacity="0.8"/>
  <text x="18" y="25" fill="#fef3c7" font-family="system-ui,sans-serif" font-size="10.5" font-weight="600">${label}</text>
</svg>`);
    }
    case "product_standard_ref":
    case "product_standard_cand": {
      const isCand = variant === "product_standard_cand";
      const label = isCand ? "候補層 · 標準広告（白ホリ）" : "採用見本 v1 · 承認済み固定";
      return encodeSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
  <defs>
    <linearGradient id="cyc" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#f5f7fb"/><stop offset="100%" stop-color="#dfe6f0"/></linearGradient>
    <linearGradient id="spk" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#3c4352"/><stop offset="100%" stop-color="#1a1e26"/></linearGradient>
  </defs>
  <rect width="320" height="200" fill="url(#cyc)"/>
  <ellipse cx="160" cy="156" rx="88" ry="13" fill="#94a3b8" opacity="0.55"/>
  <rect x="74" y="68" width="172" height="84" rx="18" fill="url(#spk)" stroke="#475569" stroke-width="2"/>
  <rect x="86" y="79" width="148" height="62" rx="10" fill="#141820" stroke="#334155" stroke-width="1.4"/>
  <g fill="#475569">
    <circle cx="106" cy="98" r="2.6"/><circle cx="122" cy="98" r="2.6"/><circle cx="138" cy="98" r="2.6"/><circle cx="154" cy="98" r="2.6"/><circle cx="170" cy="98" r="2.6"/><circle cx="186" cy="98" r="2.6"/><circle cx="202" cy="98" r="2.6"/>
    <circle cx="106" cy="112" r="2.6"/><circle cx="122" cy="112" r="2.6"/><circle cx="138" cy="112" r="2.6"/><circle cx="154" cy="112" r="2.6"/><circle cx="170" cy="112" r="2.6"/><circle cx="186" cy="112" r="2.6"/><circle cx="202" cy="112" r="2.6"/>
    <circle cx="106" cy="126" r="2.6"/><circle cx="122" cy="126" r="2.6"/><circle cx="138" cy="126" r="2.6"/><circle cx="154" cy="126" r="2.6"/><circle cx="170" cy="126" r="2.6"/><circle cx="186" cy="126" r="2.6"/><circle cx="202" cy="126" r="2.6"/>
  </g>
  <rect x="118" y="60" width="22" height="6" rx="3" fill="#475569"/>
  <rect x="149" y="60" width="22" height="6" rx="3" fill="#475569"/>
  <rect x="180" y="60" width="22" height="6" rx="3" fill="#475569"/>
  <circle cx="222" cy="88" r="4" fill="#f59e0b"/>
  <rect x="10" y="10" width="172" height="22" rx="4" fill="#0f172a" fill-opacity="0.82"/>
  <text x="18" y="25" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="10.5" font-weight="600">${label}</text>
</svg>`);
    }
    case "product_variant_ref":
    case "product_variant_cand": {
      const isCand = variant === "product_variant_cand";
      const goldMid = isCand ? "#dfb974" : "#d4af6a";
      const label = isCand
        ? "候補層 · 限定カラー広告（夜カフェ）"
        : "採用見本 v2＋限定色 · 承認済み";
      return encodeSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
  <defs>
    <linearGradient id="cafe" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#221912"/><stop offset="100%" stop-color="#3a281a"/></linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#f3dca6"/><stop offset="50%" stop-color="${goldMid}"/><stop offset="100%" stop-color="#9e7a3d"/></linearGradient>
  </defs>
  <rect width="320" height="200" fill="url(#cafe)"/>
  <circle cx="56" cy="54" r="24" fill="#f59e0b" opacity="0.22"/>
  <circle cx="268" cy="48" r="30" fill="#fbbf24" opacity="0.18"/>
  <rect x="0" y="138" width="320" height="62" fill="#4b3222"/>
  <ellipse cx="160" cy="156" rx="90" ry="13" fill="#180f0a" opacity="0.72"/>
  <rect x="74" y="68" width="172" height="84" rx="18" fill="url(#gold)" stroke="#f5e3b8" stroke-width="1.8"/>
  <rect x="86" y="79" width="148" height="62" rx="10" fill="#3e3323" stroke="#b99352" stroke-width="1.4"/>
  <g fill="#a6864f">
    <circle cx="106" cy="98" r="2.6"/><circle cx="122" cy="98" r="2.6"/><circle cx="138" cy="98" r="2.6"/><circle cx="154" cy="98" r="2.6"/><circle cx="170" cy="98" r="2.6"/><circle cx="186" cy="98" r="2.6"/><circle cx="202" cy="98" r="2.6"/>
    <circle cx="106" cy="112" r="2.6"/><circle cx="122" cy="112" r="2.6"/><circle cx="138" cy="112" r="2.6"/><circle cx="154" cy="112" r="2.6"/><circle cx="170" cy="112" r="2.6"/><circle cx="186" cy="112" r="2.6"/><circle cx="202" cy="112" r="2.6"/>
    <circle cx="106" cy="126" r="2.6"/><circle cx="122" cy="126" r="2.6"/><circle cx="138" cy="126" r="2.6"/><circle cx="154" cy="126" r="2.6"/><circle cx="170" cy="126" r="2.6"/><circle cx="186" cy="126" r="2.6"/><circle cx="202" cy="126" r="2.6"/>
  </g>
  <rect x="118" y="60" width="22" height="6" rx="3" fill="#d4af6a"/>
  <rect x="149" y="60" width="22" height="6" rx="3" fill="#d4af6a"/>
  <rect x="180" y="60" width="22" height="6" rx="3" fill="#d4af6a"/>
  <circle cx="222" cy="88" r="4" fill="#fef3c7"/>
  <rect x="10" y="10" width="194" height="22" rx="4" fill="#1f150e" fill-opacity="0.82"/>
  <text x="18" y="25" fill="#fef3c7" font-family="system-ui,sans-serif" font-size="10.5" font-weight="600">${label}</text>
</svg>`);
    }
  }
}
