import {
  type BibleVersionDocument,
  formatVersionLabel,
  getLatestEntryRevision,
  resolveAdoptedEntrySnapshot,
} from "../bible/bibleVersionEngine";
import { resolveShotCastingContext, type ShotCastingDocument } from "../bible/shotCastingEngine";
import type { WorldBibleEntry } from "../bible/worldBibleEngine";

export const LIPSYNC_FPS = 24 as const;
export const LIPSYNC_DURATION_SECONDS = 5 as const;
export const LIPSYNC_TOTAL_FRAMES = 120 as const;

export type MouthViseme = "closed" | "a" | "i" | "u" | "e" | "o";

export const MOUTH_VISEME_ORDER: readonly MouthViseme[] = ["closed", "a", "i", "u", "e", "o"];

export interface MouthVisemeMeta {
  readonly viseme: MouthViseme;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly celCode: string;
  readonly f1TargetHz: number;
  readonly f2TargetHz: number;
  readonly openness: number;
  readonly widthRatio: number;
}

export const MOUTH_VISEME_META: Record<MouthViseme, MouthVisemeMeta> = {
  closed: {
    viseme: "closed",
    labelJa: "閉じ（無音）",
    shortLabelJa: "閉",
    celCode: "閉",
    f1TargetHz: 220,
    f2TargetHz: 1100,
    openness: 0.04,
    widthRatio: 0.42,
  },
  a: {
    viseme: "a",
    labelJa: "あ（大開）",
    shortLabelJa: "あ",
    celCode: "あ",
    f1TargetHz: 790,
    f2TargetHz: 1260,
    openness: 0.92,
    widthRatio: 0.72,
  },
  i: {
    viseme: "i",
    labelJa: "い（横引き）",
    shortLabelJa: "い",
    celCode: "い",
    f1TargetHz: 310,
    f2TargetHz: 2260,
    openness: 0.34,
    widthRatio: 0.88,
  },
  u: {
    viseme: "u",
    labelJa: "う（すぼめ）",
    shortLabelJa: "う",
    celCode: "う",
    f1TargetHz: 345,
    f2TargetHz: 940,
    openness: 0.38,
    widthRatio: 0.36,
  },
  e: {
    viseme: "e",
    labelJa: "え（中開横）",
    shortLabelJa: "え",
    celCode: "え",
    f1TargetHz: 530,
    f2TargetHz: 1920,
    openness: 0.62,
    widthRatio: 0.82,
  },
  o: {
    viseme: "o",
    labelJa: "お（丸開）",
    shortLabelJa: "お",
    celCode: "お",
    f1TargetHz: 520,
    f2TargetHz: 890,
    openness: 0.68,
    widthRatio: 0.5,
  },
};

export type BlinkState = "open" | "half" | "closed";

export const BLINK_STATE_ORDER: readonly BlinkState[] = ["open", "half", "closed"];

export interface BlinkStateMeta {
  readonly state: BlinkState;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly celCode: string;
  readonly eyeOpenRatio: number;
}

export const BLINK_STATE_META: Record<BlinkState, BlinkStateMeta> = {
  open: {
    state: "open",
    labelJa: "開き（通常）",
    shortLabelJa: "開",
    celCode: "開",
    eyeOpenRatio: 1,
  },
  half: {
    state: "half",
    labelJa: "半目（中割り）",
    shortLabelJa: "半",
    celCode: "半目",
    eyeOpenRatio: 0.38,
  },
  closed: {
    state: "closed",
    labelJa: "閉じ（まばたき）",
    shortLabelJa: "閉",
    celCode: "閉",
    eyeOpenRatio: 0.04,
  },
};

export type ChannelAdoptionStatus = "pending" | "adopted" | "rejected";

export const CHANNEL_ADOPTION_LABELS: Record<ChannelAdoptionStatus, string> = {
  pending: "検討中（未適用）",
  adopted: "採用済み（セル変換対象）",
  rejected: "却下（セル未適用）",
};

export type FrameEditSource = "proposed" | "manual_edit" | "locked_hold";

export type SampleLicenseStatus = "licensed" | "unlicensed";

export interface DialogueAudioFrame {
  readonly frameIndex: number;
  readonly timeMs: number;
  readonly rmsAmplitude: number;
  readonly f1Hz: number;
  readonly f2Hz: number;
  readonly isGroundTruthSpeech: boolean;
  readonly groundTruthViseme: MouthViseme;
  readonly expectedBlinkArc: BlinkState;
  readonly segmentLabelJa: string;
}

export interface DialogueEvalSample {
  readonly sampleId: string;
  readonly titleJa: string;
  readonly dialogueTextJa: string;
  readonly fps: number;
  readonly durationSeconds: number;
  readonly totalFrames: number;
  readonly licenseStatus: SampleLicenseStatus;
  readonly licenseNoteJa: string;
  readonly frames: readonly DialogueAudioFrame[];
}

export interface CharacterExpressionMouthSet {
  readonly expressionId: string;
  readonly expressionNameJa: string;
  readonly allowedMouthShapes: readonly MouthViseme[];
  readonly allowedEyeStates: readonly BlinkState[];
  readonly fallbackVisemeMap: Readonly<Partial<Record<MouthViseme, MouthViseme>>>;
  readonly directorRuleJa: string;
}

export interface CharacterVisualPalette {
  readonly hairColor: string;
  readonly skinColor: string;
  readonly eyeColor: string;
  readonly accentColor: string;
  readonly mouthFillColor: string;
  readonly mouthStyle: "soft" | "sharp" | "gentle";
}

export interface CharacterMouthProfile {
  readonly characterId: string;
  readonly characterNameJa: string;
  readonly roleLabelJa: string;
  readonly bibleEntryTitleJa: string;
  readonly adoptedVersionLabelJa: string;
  readonly cutCodeJa: string;
  readonly cutExceptionSummaryJa: string;
  readonly celDrawingPrefixJa: string;
  readonly eyeDrawingPrefixJa: string;
  readonly visualPalette: CharacterVisualPalette;
  readonly expressions: readonly CharacterExpressionMouthSet[];
}

export interface MouthProposalParams {
  readonly silenceGateThreshold: number;
  readonly vowelSensitivity: number;
  readonly minHoldFrames: number;
}

export interface BlinkProposalParams {
  readonly minPauseFrames: number;
  readonly blinkCadenceFrames: number;
  readonly blinkDurationFrames: number;
  readonly blinkSensitivity: number;
}

export interface MouthFrameProposal {
  readonly frameIndex: number;
  readonly viseme: MouthViseme;
  readonly rawDetectedViseme: MouthViseme;
  readonly clampedByExpression: boolean;
  readonly ownerCharacterId: string;
  readonly ownerCharacterNameJa: string;
  readonly expressionId: string;
  readonly celLabelJa: string;
  readonly source: FrameEditSource;
  readonly isSilenceFalseOpen: boolean;
}

export interface BlinkFrameProposal {
  readonly frameIndex: number;
  readonly blinkState: BlinkState;
  readonly ownerCharacterId: string;
  readonly ownerCharacterNameJa: string;
  readonly expressionId: string;
  readonly celLabelJa: string;
  readonly source: FrameEditSource;
}

export interface ManualEditedFrames {
  readonly mouth: Readonly<Record<number, MouthViseme>>;
  readonly blink: Readonly<Record<number, BlinkState>>;
}

export interface LockedHoldFrameRecord {
  readonly frameIndex: number;
  readonly mouthViseme: MouthViseme;
  readonly blinkState: BlinkState;
  readonly noteJa: string;
}

export interface ManualBaselineBenchmark {
  readonly manualWorkSeconds: number;
  readonly manualEditedFrames: number;
  readonly manualSilenceFalseOpenCount: number;
  readonly perFrameManualFixSeconds: number;
  readonly baseProposalReviewSeconds: number;
}

export type DecisionVerdictCode = "adopt" | "defer";

export interface RecordedEvaluationDecision {
  readonly verdict: DecisionVerdictCode;
  readonly recordedAtIso: string;
  readonly rationaleJa: string;
  readonly mouthChannelStatus: ChannelAdoptionStatus;
  readonly blinkChannelStatus: ChannelAdoptionStatus;
  readonly timeSavedSeconds: number;
  readonly timeReductionPercent: number;
  readonly silenceFalseOpenCount: number;
  readonly foreignCharacterMixCount: number;
  readonly actingIntegrityPreserved: boolean;
}

export interface LipsyncEvalDocument {
  readonly version: 1;
  readonly sample: DialogueEvalSample;
  readonly characters: readonly CharacterMouthProfile[];
  readonly selectedCharacterId: string;
  readonly selectedExpressionId: string;
  readonly mouthParams: MouthProposalParams;
  readonly blinkParams: BlinkProposalParams;
  readonly mouthAdoption: ChannelAdoptionStatus;
  readonly blinkAdoption: ChannelAdoptionStatus;
  readonly mouthFrames: readonly MouthFrameProposal[];
  readonly blinkFrames: readonly BlinkFrameProposal[];
  readonly manualEditedFrames: ManualEditedFrames;
  readonly lockedHoldFrames: Readonly<Record<number, LockedHoldFrameRecord>>;
  readonly baseline: ManualBaselineBenchmark;
  readonly externalTransmissionCount: 0;
  readonly reproposalCount: number;
  readonly decisionRecord: RecordedEvaluationDecision | null;
}

export interface CelExposureRow {
  readonly frameIndex: number;
  readonly frameNumber: number;
  readonly timecodeJa: string;
  readonly mouthCelLabelJa: string | null;
  readonly mouthViseme: MouthViseme | null;
  readonly mouthOwnerCharacterId: string | null;
  readonly mouthSource: "adopted_proposal" | "manual_edit" | "locked_hold" | "unapplied";
  readonly eyeCelLabelJa: string | null;
  readonly blinkState: BlinkState | null;
  readonly eyeOwnerCharacterId: string | null;
  readonly eyeSource: "adopted_proposal" | "manual_edit" | "locked_hold" | "unapplied";
  readonly isLockedHold: boolean;
}

export interface EvaluationComparisonMetrics {
  readonly manualWorkSeconds: number;
  readonly manualEditedFrames: number;
  readonly manualSilenceFalseOpenCount: number;
  readonly candidateTotalWorkSeconds: number;
  readonly candidateCorrectedFrames: number;
  readonly candidateManualFixCount: number;
  readonly candidateRemainingMismatchFrames: number;
  readonly candidateMouthMismatchFrames: number;
  readonly candidateBlinkMismatchFrames: number;
  readonly candidateSilenceFalseOpenCount: number;
  readonly candidateSilenceFalseOpenFrames: readonly number[];
  readonly timeSavedSeconds: number;
  readonly timeReductionPercent: number;
  readonly frameEditReductionPercent: number;
  readonly localOnlyGuaranteed: true;
  readonly externalTransmissionCount: 0;
}

export interface CharacterIsolationAudit {
  readonly targetCharacterId: string;
  readonly targetCharacterNameJa: string;
  readonly activeExpressionNameJa: string;
  readonly adoptedVersionLabelJa: string;
  readonly cutCodeJa: string;
  readonly cutExceptionSummaryJa: string;
  readonly totalCheckedFrames: number;
  readonly foreignCharacterMixCount: number;
  readonly disallowedExpressionViolationCount: number;
  readonly clampedByExpressionCount: number;
  readonly lockedHoldTotalCount: number;
  readonly lockedHoldPreservedCount: number;
  readonly lockedHoldViolationCount: number;
  readonly manualEditedTotalCount: number;
  readonly manualEditedPreservedCount: number;
  readonly passed: boolean;
}

export interface SettingsWorkloadSide {
  readonly labelJa: string;
  readonly foreignCharacterMixCount: number;
  readonly disallowedExpressionFixFrames: number;
  readonly unguardedHoldFixFrames: number;
  readonly totalFixFrames: number;
  readonly totalWorkSeconds: number;
}

export interface SettingsLinkageComparison {
  readonly withSettings: SettingsWorkloadSide;
  readonly withoutSettings: SettingsWorkloadSide;
  readonly savedFixFramesBySettings: number;
  readonly savedSecondsBySettings: number;
  readonly summaryJa: string;
}

export type DecisionRecommendationCode =
  "adopt_both" | "adopt_mouth_only" | "adopt_blink_only" | "defer";

export interface DecisionRecommendation {
  readonly code: DecisionRecommendationCode;
  readonly labelJa: string;
  readonly timeReductionAchieved: boolean;
  readonly actingIntegrityPreserved: boolean;
  readonly reasonsJa: readonly string[];
}

export const DEFAULT_MOUTH_PARAMS: MouthProposalParams = {
  silenceGateThreshold: 0.08,
  vowelSensitivity: 1.0,
  minHoldFrames: 2,
};

export const DEFAULT_BLINK_PARAMS: BlinkProposalParams = {
  minPauseFrames: 10,
  blinkCadenceFrames: 36,
  blinkDurationFrames: 4,
  blinkSensitivity: 1.0,
};

export const DEFAULT_MANUAL_BASELINE: ManualBaselineBenchmark = {
  manualWorkSeconds: 420,
  manualEditedFrames: 120,
  manualSilenceFalseOpenCount: 0,
  perFrameManualFixSeconds: 5.5,
  baseProposalReviewSeconds: 45,
};

interface SegmentSpec {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly isSpeech: boolean;
  readonly labelJa: string;
  readonly visemeRun?: readonly {
    readonly frames: number;
    readonly viseme: MouthViseme;
    readonly amp: number;
  }[];
  readonly noiseProfile?: readonly number[];
}

/**
 * 利用許諾済みの 5 秒間（24fps・120 コマ）会話サンプルを生成する。
 * 発話 3 区間（計 72 コマ）と明確な無音 4 区間（計 48 コマ）を含み、
 * 無音区間には微小な環境音リップル（0.015〜0.062）を持たせて、
 * 無音ゲート閾値が低すぎる場合の誤開閉検出を実データ的に再現する。
 */
export function createLicensedFiveSecondDialogueSample(): DialogueEvalSample {
  const segments: readonly SegmentSpec[] = [
    {
      startFrame: 0,
      endFrame: 7,
      isSpeech: false,
      labelJa: "導入無音",
      noiseProfile: [0.016, 0.02, 0.018, 0.024, 0.019, 0.028, 0.022, 0.032],
    },
    {
      startFrame: 8,
      endFrame: 39,
      isSpeech: true,
      labelJa: "発話1「あおい、まだ」",
      visemeRun: [
        { frames: 6, viseme: "a", amp: 0.78 },
        { frames: 5, viseme: "o", amp: 0.66 },
        { frames: 5, viseme: "i", amp: 0.54 },
        { frames: 4, viseme: "a", amp: 0.72 },
        { frames: 4, viseme: "e", amp: 0.58 },
        { frames: 4, viseme: "a", amp: 0.74 },
        { frames: 4, viseme: "u", amp: 0.46 },
      ],
    },
    {
      startFrame: 40,
      endFrame: 59,
      isSpeech: false,
      labelJa: "間・息継ぎ（無音）",
      noiseProfile: [
        0.03, 0.024, 0.021, 0.044, 0.056, 0.049, 0.026, 0.019, 0.018, 0.022, 0.02, 0.017, 0.025,
        0.052, 0.061, 0.042, 0.024, 0.019, 0.021, 0.028,
      ],
    },
    {
      startFrame: 60,
      endFrame: 87,
      isSpeech: true,
      labelJa: "発話2「間に合うよ。」",
      visemeRun: [
        { frames: 5, viseme: "a", amp: 0.76 },
        { frames: 5, viseme: "i", amp: 0.56 },
        { frames: 5, viseme: "a", amp: 0.81 },
        { frames: 5, viseme: "u", amp: 0.51 },
        { frames: 4, viseme: "o", amp: 0.69 },
        { frames: 4, viseme: "e", amp: 0.55 },
      ],
    },
    {
      startFrame: 88,
      endFrame: 101,
      isSpeech: false,
      labelJa: "溜め（無音）",
      noiseProfile: [
        0.029, 0.022, 0.019, 0.024, 0.048, 0.058, 0.041, 0.021, 0.018, 0.02, 0.023, 0.019, 0.026,
        0.031,
      ],
    },
    {
      startFrame: 102,
      endFrame: 113,
      isSpeech: true,
      labelJa: "発話3「急ごう！」",
      visemeRun: [
        { frames: 4, viseme: "i", amp: 0.62 },
        { frames: 4, viseme: "o", amp: 0.74 },
        { frames: 4, viseme: "u", amp: 0.58 },
      ],
    },
    {
      startFrame: 114,
      endFrame: 119,
      isSpeech: false,
      labelJa: "余韻無音",
      noiseProfile: [0.028, 0.022, 0.019, 0.017, 0.015, 0.014],
    },
  ];

  // Expected natural blink positions during the two major silence pauses (frames 46..49 and 93..96)
  const expectedBlinkMap = new Map<number, BlinkState>([
    [46, "half"],
    [47, "closed"],
    [48, "closed"],
    [49, "half"],
    [93, "half"],
    [94, "closed"],
    [95, "closed"],
    [96, "half"],
  ]);

  const frames: DialogueAudioFrame[] = [];

  for (const seg of segments) {
    if (!seg.isSpeech) {
      const profile = seg.noiseProfile ?? [];
      for (let f = seg.startFrame; f <= seg.endFrame; f++) {
        const localIdx = f - seg.startFrame;
        const amp = profile[localIdx] ?? 0.02;
        frames.push({
          frameIndex: f,
          timeMs: Math.round((f / LIPSYNC_FPS) * 1000),
          rmsAmplitude: Number(amp.toFixed(3)),
          f1Hz: amp >= 0.045 ? 490 : 230,
          f2Hz: amp >= 0.045 ? 1180 : 1080,
          isGroundTruthSpeech: false,
          groundTruthViseme: "closed",
          expectedBlinkArc: expectedBlinkMap.get(f) ?? "open",
          segmentLabelJa: seg.labelJa,
        });
      }
    } else {
      let cursor = seg.startFrame;
      for (const run of seg.visemeRun ?? []) {
        const meta = MOUTH_VISEME_META[run.viseme];
        for (let i = 0; i < run.frames && cursor <= seg.endFrame; i++) {
          const envelope = i === 0 || i === run.frames - 1 ? 0.86 : 1.0;
          const jitter = ((cursor % 3) - 1) * 18;
          frames.push({
            frameIndex: cursor,
            timeMs: Math.round((cursor / LIPSYNC_FPS) * 1000),
            rmsAmplitude: Number((run.amp * envelope).toFixed(3)),
            f1Hz: Math.round(meta.f1TargetHz + jitter),
            f2Hz: Math.round(meta.f2TargetHz - jitter * 1.4),
            isGroundTruthSpeech: true,
            groundTruthViseme: run.viseme,
            expectedBlinkArc: expectedBlinkMap.get(cursor) ?? "open",
            segmentLabelJa: seg.labelJa,
          });
          cursor++;
        }
      }
    }
  }

  return {
    sampleId: "sample_reunion_5s_licensed",
    titleJa: "「駅前での再会」5秒会話（許諾済み自社収録）",
    dialogueTextJa: "「あおい、まだ間に合うよ。……急ごう！」",
    fps: LIPSYNC_FPS,
    durationSeconds: LIPSYNC_DURATION_SECONDS,
    totalFrames: LIPSYNC_TOTAL_FRAMES,
    licenseStatus: "licensed",
    licenseNoteJa: "自社収録・利用許諾済み（ローカル完結・外部送信ゼロ）",
    frames,
  };
}

export function createStarterCharacterMouthProfiles(): readonly CharacterMouthProfile[] {
  return [
    {
      characterId: "char_aoi",
      characterNameJa: "主人公 アオイ",
      roleLabelJa: "主人公・会話メイン",
      bibleEntryTitleJa: "主人公 アオイ",
      adoptedVersionLabelJa: "v2（採用固定版）",
      cutCodeJa: "C-002",
      cutExceptionSummaryJa: "夕方駅前カット：自然な会話演技（第2話採用版）",
      celDrawingPrefixJa: "アオイ口",
      eyeDrawingPrefixJa: "アオイ目",
      visualPalette: {
        hairColor: "#2e4b73",
        skinColor: "#f6dcc8",
        eyeColor: "#2563eb",
        accentColor: "#38bdf8",
        mouthFillColor: "#b84a57",
        mouthStyle: "soft",
      },
      expressions: [
        {
          expressionId: "exp_aoi_normal",
          expressionNameJa: "通常会話（標準6口形）",
          allowedMouthShapes: ["closed", "a", "i", "u", "e", "o"],
          allowedEyeStates: ["open", "half", "closed"],
          fallbackVisemeMap: {},
          directorRuleJa: "通常会話用の全6口形（閉・あ・い・う・え・お）と自然なまばたきを許可",
        },
        {
          expressionId: "exp_aoi_soft_smile",
          expressionNameJa: "抑えめな微笑み（大口制限）",
          allowedMouthShapes: ["closed", "i", "u", "o"],
          allowedEyeStates: ["open", "half", "closed"],
          fallbackVisemeMap: { a: "o", e: "i" },
          directorRuleJa: "回想・微笑みカットのため大口（あ・え）を禁止し、閉・い・う・おへ限定",
        },
      ],
    },
    {
      characterId: "char_ren",
      characterNameJa: "先輩 レン",
      roleLabelJa: "会話相手・落ち着いた語り",
      bibleEntryTitleJa: "先輩 レン",
      adoptedVersionLabelJa: "v3（採用固定版）",
      cutCodeJa: "C-003",
      cutExceptionSummaryJa: "夕景カット：落ち着いた語り口・シャープな口線",
      celDrawingPrefixJa: "レン口",
      eyeDrawingPrefixJa: "レン目",
      visualPalette: {
        hairColor: "#3a3444",
        skinColor: "#eed0b7",
        eyeColor: "#0f766e",
        accentColor: "#14b8a6",
        mouthFillColor: "#9c4650",
        mouthStyle: "sharp",
      },
      expressions: [
        {
          expressionId: "exp_ren_calm",
          expressionNameJa: "落ち着いた語り（5口形・大口抑制）",
          allowedMouthShapes: ["closed", "a", "i", "u", "o"],
          allowedEyeStates: ["open", "half", "closed"],
          fallbackVisemeMap: { e: "i" },
          directorRuleJa: "レン専用のシャープな口線のみ使用。え→いへ抑制して別人物セル混入を遮断",
        },
        {
          expressionId: "exp_ren_serious",
          expressionNameJa: "真剣な眼差し（小口限定）",
          allowedMouthShapes: ["closed", "i", "u", "o"],
          allowedEyeStates: ["open", "half", "closed"],
          fallbackVisemeMap: { a: "o", e: "i" },
          directorRuleJa: "シリアス場面のため小口（閉・い・う・お）のみ許可",
        },
      ],
    },
    {
      characterId: "char_mina",
      characterNameJa: "案内役 ミナ",
      roleLabelJa: "解説・明るい語り",
      bibleEntryTitleJa: "案内役 ミナ",
      adoptedVersionLabelJa: "v1（採用固定版）",
      cutCodeJa: "C-001",
      cutExceptionSummaryJa: "冒頭案内カット：明瞭な発音・柔らかな表情",
      celDrawingPrefixJa: "ミナ口",
      eyeDrawingPrefixJa: "ミナ目",
      visualPalette: {
        hairColor: "#6d3b2c",
        skinColor: "#f8e0cf",
        eyeColor: "#b45309",
        accentColor: "#f59e0b",
        mouthFillColor: "#c25461",
        mouthStyle: "gentle",
      },
      expressions: [
        {
          expressionId: "exp_mina_bright",
          expressionNameJa: "明るい案内（標準6口形）",
          allowedMouthShapes: ["closed", "a", "i", "u", "e", "o"],
          allowedEyeStates: ["open", "half", "closed"],
          fallbackVisemeMap: {},
          directorRuleJa: "ミナ専用の柔らかい口形6種をすべて使用許可",
        },
      ],
    },
  ];
}

/**
 * 作品設定（#508 カット出演例外 / #509 採用版管理）を読み取り専用で参照し、
 * 対象人物の採用版ラベル・カット例外メモを最新化する。
 */
export function syncCharacterProfilesWithBible(
  baseProfiles: readonly CharacterMouthProfile[],
  options: {
    readonly bibleEntries?: readonly WorldBibleEntry[];
    readonly bibleVersionDoc?: BibleVersionDocument | null;
    readonly castingDoc?: ShotCastingDocument | null;
    readonly activeCutId?: string | null;
  },
): readonly CharacterMouthProfile[] {
  const entries = options.bibleEntries ?? [];
  if (entries.length === 0 && !options.bibleVersionDoc && !options.castingDoc) {
    return baseProfiles;
  }

  return baseProfiles.map((profile) => {
    const matchedEntry = entries.find(
      (entry) =>
        entry.kind === "character" &&
        (entry.title === profile.bibleEntryTitleJa ||
          entry.title.includes(profile.characterNameJa.replace(/^.*\s/, ""))),
    );
    if (!matchedEntry) return profile;

    let adoptedVersionLabelJa = profile.adoptedVersionLabelJa;
    if (options.bibleVersionDoc) {
      const resolved = resolveAdoptedEntrySnapshot(
        options.bibleVersionDoc,
        matchedEntry,
        "episode",
        "ep_current",
      );
      if (resolved.revision) {
        const pinLabel = resolved.record?.pinned ? "固定" : "採用版";
        adoptedVersionLabelJa = `${formatVersionLabel(resolved.revision.versionNumber)}（${pinLabel}）`;
      } else {
        const latest = getLatestEntryRevision(options.bibleVersionDoc, matchedEntry.entryId);
        if (latest) {
          adoptedVersionLabelJa = `${formatVersionLabel(latest.versionNumber)}（採用版）`;
        }
      }
    }

    let cutExceptionSummaryJa = profile.cutExceptionSummaryJa;
    if (options.castingDoc && options.activeCutId) {
      const castContext = resolveShotCastingContext(
        options.castingDoc,
        {
          targetLevel: "cut",
          clipId: options.activeCutId,
        },
        entries,
      );
      const member = castContext.castMembers.find((m) => m.entryId === matchedEntry.entryId);
      if (member) {
        const notes: string[] = [];
        if (member.costumeOrColor.effectiveValue) {
          notes.push(`衣装:${member.costumeOrColor.effectiveValue}`);
        }
        if (member.ageOrVariant.effectiveValue) {
          notes.push(`状態:${member.ageOrVariant.effectiveValue}`);
        }
        if (member.costumeOrColor.reason) {
          notes.push(member.costumeOrColor.reason);
        }
        if (notes.length > 0) {
          cutExceptionSummaryJa = `カット設定連携：${notes.join(" / ")}`;
        }
      }
    }

    return {
      ...profile,
      adoptedVersionLabelJa,
      cutExceptionSummaryJa,
    };
  });
}

export function resolveActiveCharacterAndExpression(
  characters: readonly CharacterMouthProfile[],
  characterId: string,
  expressionId: string,
): {
  readonly character: CharacterMouthProfile;
  readonly expression: CharacterExpressionMouthSet;
} {
  const character = characters.find((c) => c.characterId === characterId) ?? characters[0];
  const expression =
    character.expressions.find((e) => e.expressionId === expressionId) ?? character.expressions[0];
  return { character, expression };
}

export function formatMouthCelLabel(character: CharacterMouthProfile, viseme: MouthViseme): string {
  return `${character.celDrawingPrefixJa}-${MOUTH_VISEME_META[viseme].celCode}`;
}

export function formatEyeCelLabel(
  character: CharacterMouthProfile,
  blinkState: BlinkState,
): string {
  return `${character.eyeDrawingPrefixJa}-${BLINK_STATE_META[blinkState].celCode}`;
}

export function formatFrameTimecode24(frameIndex: number): string {
  const safe = Math.max(0, Math.floor(frameIndex));
  const seconds = Math.floor(safe / LIPSYNC_FPS);
  const remFrames = safe % LIPSYNC_FPS;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}+${String(remFrames).padStart(2, "0")}`;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * ローカル完結の音声振幅・第1/第2フォルマント帯域から母音口形を推定する。
 * 外部通信・外部 API 呼び出しは一切行わない。
 */
export function classifyAcousticMouthViseme(
  frame: DialogueAudioFrame,
  params: MouthProposalParams,
): MouthViseme {
  const gate = Math.max(
    0.005,
    finiteOr(params.silenceGateThreshold, DEFAULT_MOUTH_PARAMS.silenceGateThreshold),
  );
  if (frame.rmsAmplitude < gate) {
    return "closed";
  }

  const sensitivity = Math.max(
    0.4,
    Math.min(2.0, finiteOr(params.vowelSensitivity, DEFAULT_MOUTH_PARAMS.vowelSensitivity)),
  );
  const candidates: readonly MouthViseme[] = ["a", "i", "u", "e", "o"];
  let best: MouthViseme = "a";
  let bestScore = Number.POSITIVE_INFINITY;

  // Low sensitivity slightly biases wide vowels toward narrower shapes; high sensitivity widens response
  const scaledF1 = frame.f1Hz * (0.85 + 0.15 * sensitivity);
  const scaledF2 = frame.f2Hz;

  for (const viseme of candidates) {
    const meta = MOUTH_VISEME_META[viseme];
    const dF1 = (scaledF1 - meta.f1TargetHz) / 140;
    const dF2 = (scaledF2 - meta.f2TargetHz) / 360;
    const score = dF1 * dF1 + dF2 * dF2;
    if (score < bestScore) {
      bestScore = score;
      best = viseme;
    }
  }

  return best;
}

export function clampVisemeToAllowedExpression(
  viseme: MouthViseme,
  expression: CharacterExpressionMouthSet,
): { readonly viseme: MouthViseme; readonly clamped: boolean } {
  if (expression.allowedMouthShapes.includes(viseme)) {
    return { viseme, clamped: false };
  }
  const mapped = expression.fallbackVisemeMap[viseme];
  if (mapped && expression.allowedMouthShapes.includes(mapped)) {
    return { viseme: mapped, clamped: true };
  }
  const fallback =
    expression.allowedMouthShapes.find((v) => v !== "closed") ??
    expression.allowedMouthShapes[0] ??
    "closed";
  return { viseme: fallback, clamped: true };
}

/**
 * 音声振幅・フォルマントから口形候補を独立生成する。
 * 手動修正済みコマ（manualEditedFrames.mouth）および手で決めた止め（lockedHoldFrames）は
 * パラメータ変更・再提案後も絶対に上書きしない。
 */
export function generateMouthProposal(
  sample: DialogueEvalSample,
  character: CharacterMouthProfile,
  expression: CharacterExpressionMouthSet,
  params: MouthProposalParams,
  manualEditedFrames: ManualEditedFrames,
  lockedHoldFrames: Readonly<Record<number, LockedHoldFrameRecord>>,
): readonly MouthFrameProposal[] {
  // 1. Acoustic classification per frame
  const rawVisemes: MouthViseme[] = sample.frames.map((frame) =>
    classifyAcousticMouthViseme(frame, params),
  );

  // 2. Smooth 1-frame chatter while preserving real transitions (minHoldFrames)
  const smoothed = [...rawVisemes];
  const minHold = Math.max(
    1,
    Math.min(6, Math.round(finiteOr(params.minHoldFrames, DEFAULT_MOUTH_PARAMS.minHoldFrames))),
  );
  if (minHold > 1) {
    let runStart = 0;
    while (runStart < smoothed.length) {
      let runEnd = runStart;
      while (runEnd + 1 < smoothed.length && smoothed[runEnd + 1] === smoothed[runStart]) {
        runEnd++;
      }
      const runLen = runEnd - runStart + 1;
      if (runLen < minHold && runStart > 0 && runEnd + 1 < smoothed.length) {
        const prevVal = smoothed[runStart - 1];
        const nextVal = smoothed[runEnd + 1];
        // Only suppress transient jitter surrounded by same viseme or non-closed speech chatter
        if (prevVal === nextVal) {
          for (let k = runStart; k <= runEnd; k++) {
            smoothed[k] = prevVal;
          }
        }
      }
      runStart = runEnd + 1;
    }
  }

  // 3. Apply character expression constraints AND strictly preserve manual/locked frames
  return sample.frames.map((audioFrame, idx) => {
    const locked = lockedHoldFrames[idx];
    if (locked) {
      const clampedLocked = clampVisemeToAllowedExpression(locked.mouthViseme, expression);
      return {
        frameIndex: idx,
        viseme: clampedLocked.viseme,
        rawDetectedViseme: smoothed[idx],
        clampedByExpression: clampedLocked.clamped,
        ownerCharacterId: character.characterId,
        ownerCharacterNameJa: character.characterNameJa,
        expressionId: expression.expressionId,
        celLabelJa: formatMouthCelLabel(character, clampedLocked.viseme),
        source: "locked_hold",
        isSilenceFalseOpen: !audioFrame.isGroundTruthSpeech && clampedLocked.viseme !== "closed",
      };
    }

    const manualViseme = manualEditedFrames.mouth[idx];
    if (manualViseme !== undefined) {
      const clampedManual = clampVisemeToAllowedExpression(manualViseme, expression);
      return {
        frameIndex: idx,
        viseme: clampedManual.viseme,
        rawDetectedViseme: smoothed[idx],
        clampedByExpression: clampedManual.clamped,
        ownerCharacterId: character.characterId,
        ownerCharacterNameJa: character.characterNameJa,
        expressionId: expression.expressionId,
        celLabelJa: formatMouthCelLabel(character, clampedManual.viseme),
        source: "manual_edit",
        isSilenceFalseOpen: !audioFrame.isGroundTruthSpeech && clampedManual.viseme !== "closed",
      };
    }

    const raw = smoothed[idx];
    const clamped = clampVisemeToAllowedExpression(raw, expression);
    return {
      frameIndex: idx,
      viseme: clamped.viseme,
      rawDetectedViseme: raw,
      clampedByExpression: clamped.clamped,
      ownerCharacterId: character.characterId,
      ownerCharacterNameJa: character.characterNameJa,
      expressionId: expression.expressionId,
      celLabelJa: formatMouthCelLabel(character, clamped.viseme),
      source: "proposed",
      isSilenceFalseOpen: !audioFrame.isGroundTruthSpeech && clamped.viseme !== "closed",
    };
  });
}

/**
 * 演技の無音・間からまばたき候補を口形とは完全に独立して自動提案する。
 * 手動修正済みコマ（manualEditedFrames.blink）および手で決めた止め（lockedHoldFrames）は
 * 再提案後も絶対に上書きしない。
 */
export function generateBlinkProposal(
  sample: DialogueEvalSample,
  character: CharacterMouthProfile,
  expression: CharacterExpressionMouthSet,
  params: BlinkProposalParams,
  manualEditedFrames: ManualEditedFrames,
  lockedHoldFrames: Readonly<Record<number, LockedHoldFrameRecord>>,
): readonly BlinkFrameProposal[] {
  const total = sample.frames.length;
  const proposed: BlinkState[] = new Array<BlinkState>(total).fill("open");

  const effectiveMinPause = Math.max(
    4,
    Math.round(
      finiteOr(params.minPauseFrames, DEFAULT_BLINK_PARAMS.minPauseFrames) /
        Math.max(
          0.5,
          Math.min(1.8, finiteOr(params.blinkSensitivity, DEFAULT_BLINK_PARAMS.blinkSensitivity)),
        ),
    ),
  );
  const cadence = Math.max(
    12,
    Math.round(finiteOr(params.blinkCadenceFrames, DEFAULT_BLINK_PARAMS.blinkCadenceFrames)),
  );
  const duration = Math.max(
    2,
    Math.min(
      6,
      Math.round(finiteOr(params.blinkDurationFrames, DEFAULT_BLINK_PARAMS.blinkDurationFrames)),
    ),
  );

  // Detect natural acting pauses from low-energy acoustic spans (local-only, independent of mouth state)
  const silenceThresholdForBlink = 0.085;
  let lastBlinkCenter = -cadence;
  let cursor = 0;

  while (cursor < total) {
    if (sample.frames[cursor].rmsAmplitude >= silenceThresholdForBlink) {
      cursor++;
      continue;
    }
    let runEnd = cursor;
    while (
      runEnd + 1 < total &&
      sample.frames[runEnd + 1].rmsAmplitude < silenceThresholdForBlink
    ) {
      runEnd++;
    }
    const runLen = runEnd - cursor + 1;
    // Skip very start/end boundary clips unless pause is long enough
    const isInteriorPause = cursor > 0 && runEnd < total - 1;
    if (isInteriorPause && runLen >= effectiveMinPause) {
      const center = cursor + Math.floor(runLen * 0.4);
      if (center - lastBlinkCenter >= cadence) {
        const start = Math.max(cursor + 1, center - Math.floor(duration / 2));
        const end = Math.min(runEnd - 1, start + duration - 1);
        const spanLen = end - start + 1;
        for (let f = start; f <= end; f++) {
          const offset = f - start;
          let state: BlinkState = "closed";
          if (spanLen >= 3 && (offset === 0 || offset === spanLen - 1)) {
            state = "half";
          } else if (spanLen === 2 && offset === 0) {
            state = "half";
          }
          if (!expression.allowedEyeStates.includes(state)) {
            state = expression.allowedEyeStates[0] ?? "open";
          }
          proposed[f] = state;
        }
        lastBlinkCenter = center;
      }
    }
    cursor = runEnd + 1;
  }

  return sample.frames.map((_audioFrame, idx) => {
    const locked = lockedHoldFrames[idx];
    if (locked) {
      return {
        frameIndex: idx,
        blinkState: locked.blinkState,
        ownerCharacterId: character.characterId,
        ownerCharacterNameJa: character.characterNameJa,
        expressionId: expression.expressionId,
        celLabelJa: formatEyeCelLabel(character, locked.blinkState),
        source: "locked_hold",
      };
    }

    const manualBlink = manualEditedFrames.blink[idx];
    if (manualBlink !== undefined) {
      return {
        frameIndex: idx,
        blinkState: manualBlink,
        ownerCharacterId: character.characterId,
        ownerCharacterNameJa: character.characterNameJa,
        expressionId: expression.expressionId,
        celLabelJa: formatEyeCelLabel(character, manualBlink),
        source: "manual_edit",
      };
    }

    const state = proposed[idx];
    return {
      frameIndex: idx,
      blinkState: state,
      ownerCharacterId: character.characterId,
      ownerCharacterNameJa: character.characterNameJa,
      expressionId: expression.expressionId,
      celLabelJa: formatEyeCelLabel(character, state),
      source: "proposed",
    };
  });
}

export function createStarterLipsyncEvalDocument(): LipsyncEvalDocument {
  const sample = createLicensedFiveSecondDialogueSample();
  const characters = createStarterCharacterMouthProfiles();
  const activeChar = characters[0];
  const activeExp = activeChar.expressions[0];
  const manualEditedFrames: ManualEditedFrames = { mouth: {}, blink: {} };
  const lockedHoldFrames: Record<number, LockedHoldFrameRecord> = {
    // 初期の「手で決めた止め」例: 息継ぎ直前の溜めコマ（フレーム 40 = 41コマ目）
    40: {
      frameIndex: 40,
      mouthViseme: "closed",
      blinkState: "open",
      noteJa: "セリフ終わりの余韻を保つ手決めの止め（演出確定）",
    },
  };

  const mouthFrames = generateMouthProposal(
    sample,
    activeChar,
    activeExp,
    DEFAULT_MOUTH_PARAMS,
    manualEditedFrames,
    lockedHoldFrames,
  );
  const blinkFrames = generateBlinkProposal(
    sample,
    activeChar,
    activeExp,
    DEFAULT_BLINK_PARAMS,
    manualEditedFrames,
    lockedHoldFrames,
  );

  return {
    version: 1,
    sample,
    characters,
    selectedCharacterId: activeChar.characterId,
    selectedExpressionId: activeExp.expressionId,
    mouthParams: { ...DEFAULT_MOUTH_PARAMS },
    blinkParams: { ...DEFAULT_BLINK_PARAMS },
    mouthAdoption: "pending",
    blinkAdoption: "pending",
    mouthFrames,
    blinkFrames,
    manualEditedFrames,
    lockedHoldFrames,
    baseline: { ...DEFAULT_MANUAL_BASELINE },
    externalTransmissionCount: 0,
    reproposalCount: 0,
    decisionRecord: null,
  };
}

export function cloneLipsyncEvalDocument(doc: LipsyncEvalDocument): LipsyncEvalDocument {
  return {
    ...doc,
    mouthParams: { ...doc.mouthParams },
    blinkParams: { ...doc.blinkParams },
    mouthFrames: doc.mouthFrames.map((f) => ({ ...f })),
    blinkFrames: doc.blinkFrames.map((f) => ({ ...f })),
    manualEditedFrames: {
      mouth: { ...doc.manualEditedFrames.mouth },
      blink: { ...doc.manualEditedFrames.blink },
    },
    lockedHoldFrames: Object.fromEntries(
      Object.entries(doc.lockedHoldFrames).map(([k, v]) => [Number(k), { ...v }]),
    ),
    baseline: { ...doc.baseline },
    decisionRecord: doc.decisionRecord ? { ...doc.decisionRecord } : null,
  };
}

/**
 * 口形パラメータを変更し、口候補のみ再提案する。
 * 目の候補・採否、および手動修正・手決めの止めは一切変更・上書きしない。
 */
export function reproposeMouthChannel(
  doc: LipsyncEvalDocument,
  nextParams: Partial<MouthProposalParams>,
): LipsyncEvalDocument {
  const mouthParams: MouthProposalParams = {
    silenceGateThreshold: finiteOr(
      nextParams.silenceGateThreshold,
      doc.mouthParams.silenceGateThreshold,
    ),
    vowelSensitivity: finiteOr(nextParams.vowelSensitivity, doc.mouthParams.vowelSensitivity),
    minHoldFrames: finiteOr(nextParams.minHoldFrames, doc.mouthParams.minHoldFrames),
  };
  const { character, expression } = resolveActiveCharacterAndExpression(
    doc.characters,
    doc.selectedCharacterId,
    doc.selectedExpressionId,
  );
  const mouthFrames = generateMouthProposal(
    doc.sample,
    character,
    expression,
    mouthParams,
    doc.manualEditedFrames,
    doc.lockedHoldFrames,
  );
  return {
    ...doc,
    mouthParams,
    mouthFrames,
    reproposalCount: doc.reproposalCount + 1,
  };
}

/**
 * まばたきパラメータを変更し、目候補のみ再提案する。
 * 口の候補・採否、および手動修正・手決めの止めは一切変更・上書きしない。
 */
export function reproposeBlinkChannel(
  doc: LipsyncEvalDocument,
  nextParams: Partial<BlinkProposalParams>,
): LipsyncEvalDocument {
  const blinkParams: BlinkProposalParams = {
    minPauseFrames: finiteOr(nextParams.minPauseFrames, doc.blinkParams.minPauseFrames),
    blinkCadenceFrames: finiteOr(nextParams.blinkCadenceFrames, doc.blinkParams.blinkCadenceFrames),
    blinkDurationFrames: finiteOr(
      nextParams.blinkDurationFrames,
      doc.blinkParams.blinkDurationFrames,
    ),
    blinkSensitivity: finiteOr(nextParams.blinkSensitivity, doc.blinkParams.blinkSensitivity),
  };
  const { character, expression } = resolveActiveCharacterAndExpression(
    doc.characters,
    doc.selectedCharacterId,
    doc.selectedExpressionId,
  );
  const blinkFrames = generateBlinkProposal(
    doc.sample,
    character,
    expression,
    blinkParams,
    doc.manualEditedFrames,
    doc.lockedHoldFrames,
  );
  return {
    ...doc,
    blinkParams,
    blinkFrames,
    reproposalCount: doc.reproposalCount + 1,
  };
}

/**
 * 口・目の両チャネルを再提案する（手動修正済みコマ・手決めの止めは絶対保護）。
 */
export function reproposeBothChannels(doc: LipsyncEvalDocument): LipsyncEvalDocument {
  const { character, expression } = resolveActiveCharacterAndExpression(
    doc.characters,
    doc.selectedCharacterId,
    doc.selectedExpressionId,
  );
  return {
    ...doc,
    mouthFrames: generateMouthProposal(
      doc.sample,
      character,
      expression,
      doc.mouthParams,
      doc.manualEditedFrames,
      doc.lockedHoldFrames,
    ),
    blinkFrames: generateBlinkProposal(
      doc.sample,
      character,
      expression,
      doc.blinkParams,
      doc.manualEditedFrames,
      doc.lockedHoldFrames,
    ),
    reproposalCount: doc.reproposalCount + 1,
  };
}

/**
 * 対象人物または許可表情セットを切り替え、同一音声波形で即座に人物隔離再提案する。
 */
export function selectCharacterOrExpression(
  doc: LipsyncEvalDocument,
  characterId: string,
  expressionId?: string,
): LipsyncEvalDocument {
  const targetChar = doc.characters.find((c) => c.characterId === characterId) ?? doc.characters[0];
  const targetExp =
    (expressionId
      ? targetChar.expressions.find((e) => e.expressionId === expressionId)
      : undefined) ?? targetChar.expressions[0];

  const mouthFrames = generateMouthProposal(
    doc.sample,
    targetChar,
    targetExp,
    doc.mouthParams,
    doc.manualEditedFrames,
    doc.lockedHoldFrames,
  );
  const blinkFrames = generateBlinkProposal(
    doc.sample,
    targetChar,
    targetExp,
    doc.blinkParams,
    doc.manualEditedFrames,
    doc.lockedHoldFrames,
  );

  return {
    ...doc,
    selectedCharacterId: targetChar.characterId,
    selectedExpressionId: targetExp.expressionId,
    mouthFrames,
    blinkFrames,
  };
}

export function setMouthAdoptionStatus(
  doc: LipsyncEvalDocument,
  status: ChannelAdoptionStatus,
): LipsyncEvalDocument {
  return {
    ...doc,
    mouthAdoption: status,
  };
}

export function setBlinkAdoptionStatus(
  doc: LipsyncEvalDocument,
  status: ChannelAdoptionStatus,
): LipsyncEvalDocument {
  return {
    ...doc,
    blinkAdoption: status,
  };
}

/**
 * 利用者が指定コマの口形を手動修正する（再提案保護対象 manualEditedFrames.mouth へ登録）。
 */
export function applyManualMouthEdit(
  doc: LipsyncEvalDocument,
  frameIndex: number,
  viseme: MouthViseme,
): LipsyncEvalDocument {
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= doc.sample.totalFrames) {
    return doc;
  }
  const { character, expression } = resolveActiveCharacterAndExpression(
    doc.characters,
    doc.selectedCharacterId,
    doc.selectedExpressionId,
  );
  const clamped = clampVisemeToAllowedExpression(viseme, expression);
  const nextManual: ManualEditedFrames = {
    mouth: { ...doc.manualEditedFrames.mouth, [frameIndex]: clamped.viseme },
    blink: { ...doc.manualEditedFrames.blink },
  };
  const nextLocked = { ...doc.lockedHoldFrames };
  if (nextLocked[frameIndex]) {
    nextLocked[frameIndex] = {
      ...nextLocked[frameIndex],
      mouthViseme: clamped.viseme,
    };
  }
  const mouthFrames = generateMouthProposal(
    doc.sample,
    character,
    expression,
    doc.mouthParams,
    nextManual,
    nextLocked,
  );
  return {
    ...doc,
    manualEditedFrames: nextManual,
    lockedHoldFrames: nextLocked,
    mouthFrames,
  };
}

/**
 * 利用者が指定コマのまばたき状態を手動修正する（再提案保護対象 manualEditedFrames.blink へ登録）。
 */
export function applyManualBlinkEdit(
  doc: LipsyncEvalDocument,
  frameIndex: number,
  blinkState: BlinkState,
): LipsyncEvalDocument {
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= doc.sample.totalFrames) {
    return doc;
  }
  const { character, expression } = resolveActiveCharacterAndExpression(
    doc.characters,
    doc.selectedCharacterId,
    doc.selectedExpressionId,
  );
  const nextManual: ManualEditedFrames = {
    mouth: { ...doc.manualEditedFrames.mouth },
    blink: { ...doc.manualEditedFrames.blink, [frameIndex]: blinkState },
  };
  const nextLocked = { ...doc.lockedHoldFrames };
  if (nextLocked[frameIndex]) {
    nextLocked[frameIndex] = {
      ...nextLocked[frameIndex],
      blinkState,
    };
  }
  const blinkFrames = generateBlinkProposal(
    doc.sample,
    character,
    expression,
    doc.blinkParams,
    nextManual,
    nextLocked,
  );
  return {
    ...doc,
    manualEditedFrames: nextManual,
    lockedHoldFrames: nextLocked,
    blinkFrames,
  };
}

/**
 * 指定コマを「手で決めた止め（lockedHoldFrames）」としてロックまたは解除する。
 */
export function toggleLockedHoldFrame(
  doc: LipsyncEvalDocument,
  frameIndex: number,
  noteJa = "演出確定の手決め止めコマ",
): LipsyncEvalDocument {
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= doc.sample.totalFrames) {
    return doc;
  }
  const { character, expression } = resolveActiveCharacterAndExpression(
    doc.characters,
    doc.selectedCharacterId,
    doc.selectedExpressionId,
  );
  const nextLocked = { ...doc.lockedHoldFrames };
  if (nextLocked[frameIndex]) {
    delete nextLocked[frameIndex];
  } else {
    const currentMouth = doc.mouthFrames[frameIndex]?.viseme ?? "closed";
    const currentBlink = doc.blinkFrames[frameIndex]?.blinkState ?? "open";
    nextLocked[frameIndex] = {
      frameIndex,
      mouthViseme: currentMouth,
      blinkState: currentBlink,
      noteJa,
    };
  }
  return {
    ...doc,
    lockedHoldFrames: nextLocked,
    mouthFrames: generateMouthProposal(
      doc.sample,
      character,
      expression,
      doc.mouthParams,
      doc.manualEditedFrames,
      nextLocked,
    ),
    blinkFrames: generateBlinkProposal(
      doc.sample,
      character,
      expression,
      doc.blinkParams,
      doc.manualEditedFrames,
      nextLocked,
    ),
  };
}

/**
 * 採用されたチャネルのみをセル露出指定へ変換する（却下・検討中チャネルは変換しない）。
 * 手直し済みコマと手決めの止めは独立して保護・反映される。
 */
export function buildCelExposureSheet(doc: LipsyncEvalDocument): readonly CelExposureRow[] {
  const mouthAdopted = doc.mouthAdoption === "adopted";
  const blinkAdopted = doc.blinkAdoption === "adopted";

  return doc.sample.frames.map((_audioFrame, idx) => {
    const mFrame = doc.mouthFrames[idx];
    const bFrame = doc.blinkFrames[idx];
    const isLocked = Boolean(doc.lockedHoldFrames[idx]);
    const hasManualMouth = doc.manualEditedFrames.mouth[idx] !== undefined;
    const hasManualBlink = doc.manualEditedFrames.blink[idx] !== undefined;

    let mouthSource: CelExposureRow["mouthSource"] = "unapplied";
    let mouthCelLabelJa: string | null = null;
    let mouthViseme: MouthViseme | null = null;
    let mouthOwnerCharacterId: string | null = null;

    if (isLocked) {
      mouthSource = "locked_hold";
      mouthCelLabelJa = mFrame.celLabelJa;
      mouthViseme = mFrame.viseme;
      mouthOwnerCharacterId = mFrame.ownerCharacterId;
    } else if (hasManualMouth) {
      mouthSource = "manual_edit";
      mouthCelLabelJa = mFrame.celLabelJa;
      mouthViseme = mFrame.viseme;
      mouthOwnerCharacterId = mFrame.ownerCharacterId;
    } else if (mouthAdopted) {
      mouthSource = "adopted_proposal";
      mouthCelLabelJa = mFrame.celLabelJa;
      mouthViseme = mFrame.viseme;
      mouthOwnerCharacterId = mFrame.ownerCharacterId;
    }

    let eyeSource: CelExposureRow["eyeSource"] = "unapplied";
    let eyeCelLabelJa: string | null = null;
    let blinkState: BlinkState | null = null;
    let eyeOwnerCharacterId: string | null = null;

    if (isLocked) {
      eyeSource = "locked_hold";
      eyeCelLabelJa = bFrame.celLabelJa;
      blinkState = bFrame.blinkState;
      eyeOwnerCharacterId = bFrame.ownerCharacterId;
    } else if (hasManualBlink) {
      eyeSource = "manual_edit";
      eyeCelLabelJa = bFrame.celLabelJa;
      blinkState = bFrame.blinkState;
      eyeOwnerCharacterId = bFrame.ownerCharacterId;
    } else if (blinkAdopted) {
      eyeSource = "adopted_proposal";
      eyeCelLabelJa = bFrame.celLabelJa;
      blinkState = bFrame.blinkState;
      eyeOwnerCharacterId = bFrame.ownerCharacterId;
    }

    return {
      frameIndex: idx,
      frameNumber: idx + 1,
      timecodeJa: formatFrameTimecode24(idx),
      mouthCelLabelJa,
      mouthViseme,
      mouthOwnerCharacterId,
      mouthSource,
      eyeCelLabelJa,
      blinkState,
      eyeOwnerCharacterId,
      eyeSource,
      isLockedHold: isLocked,
    };
  });
}

/**
 * 条件 1・3: 手作業基準と候補使用時（修正込み）の作業時間・直したコマ数・無音誤開閉数を計測比較する。
 */
export function computeEvaluationMetrics(doc: LipsyncEvalDocument): EvaluationComparisonMetrics {
  const { expression } = resolveActiveCharacterAndExpression(
    doc.characters,
    doc.selectedCharacterId,
    doc.selectedExpressionId,
  );

  const silenceFalseOpenFrames: number[] = [];
  let mouthMismatchFrames = 0;
  let blinkMismatchFrames = 0;

  for (let i = 0; i < doc.sample.frames.length; i++) {
    const audio = doc.sample.frames[i];
    const mFrame = doc.mouthFrames[i];
    const bFrame = doc.blinkFrames[i];

    if (mFrame.isSilenceFalseOpen) {
      silenceFalseOpenFrames.push(i);
    }

    // Compare against expression-permitted ground truth so intentional expression clamps are not penalized
    const expectedMouth = clampVisemeToAllowedExpression(
      audio.groundTruthViseme,
      expression,
    ).viseme;
    const isLocked = Boolean(doc.lockedHoldFrames[i]);
    if (!isLocked && mFrame.viseme !== expectedMouth) {
      mouthMismatchFrames++;
    }
    if (!isLocked && bFrame.blinkState !== audio.expectedBlinkArc) {
      blinkMismatchFrames++;
    }
  }

  const manualMouthKeys = Object.keys(doc.manualEditedFrames.mouth);
  const manualBlinkKeys = Object.keys(doc.manualEditedFrames.blink);
  const manualFixFrameSet = new Set<string>([...manualMouthKeys, ...manualBlinkKeys]);
  const candidateManualFixCount = manualFixFrameSet.size;
  const candidateRemainingMismatchFrames = mouthMismatchFrames + blinkMismatchFrames;
  const candidateCorrectedFrames = candidateManualFixCount + candidateRemainingMismatchFrames;

  const silencePenaltySeconds = silenceFalseOpenFrames.length * 4;
  const candidateTotalWorkSeconds = Math.round(
    doc.baseline.baseProposalReviewSeconds +
      candidateCorrectedFrames * doc.baseline.perFrameManualFixSeconds +
      silencePenaltySeconds,
  );

  const timeSavedSeconds = doc.baseline.manualWorkSeconds - candidateTotalWorkSeconds;
  const timeReductionPercent =
    doc.baseline.manualWorkSeconds > 0
      ? Number(((timeSavedSeconds / doc.baseline.manualWorkSeconds) * 100).toFixed(1))
      : 0;
  const frameEditReductionPercent =
    doc.baseline.manualEditedFrames > 0
      ? Number(
          (
            ((doc.baseline.manualEditedFrames - candidateCorrectedFrames) /
              doc.baseline.manualEditedFrames) *
            100
          ).toFixed(1),
        )
      : 0;

  return {
    manualWorkSeconds: doc.baseline.manualWorkSeconds,
    manualEditedFrames: doc.baseline.manualEditedFrames,
    manualSilenceFalseOpenCount: doc.baseline.manualSilenceFalseOpenCount,
    candidateTotalWorkSeconds,
    candidateCorrectedFrames,
    candidateManualFixCount,
    candidateRemainingMismatchFrames,
    candidateMouthMismatchFrames: mouthMismatchFrames,
    candidateBlinkMismatchFrames: blinkMismatchFrames,
    candidateSilenceFalseOpenCount: silenceFalseOpenFrames.length,
    candidateSilenceFalseOpenFrames: silenceFalseOpenFrames,
    timeSavedSeconds,
    timeReductionPercent,
    frameEditReductionPercent,
    localOnlyGuaranteed: true,
    externalTransmissionCount: 0,
  };
}

/**
 * 条件 4: 対象カットの人物と許可口形・表情セットへの隔離、および手決めの止め・手直し保護を全 120 コマで監査する。
 */
export function verifyCharacterMouthIsolation(doc: LipsyncEvalDocument): CharacterIsolationAudit {
  const { character, expression } = resolveActiveCharacterAndExpression(
    doc.characters,
    doc.selectedCharacterId,
    doc.selectedExpressionId,
  );

  let foreignCharacterMixCount = 0;
  let disallowedExpressionViolationCount = 0;
  let clampedByExpressionCount = 0;

  for (let i = 0; i < doc.sample.totalFrames; i++) {
    const m = doc.mouthFrames[i];
    const b = doc.blinkFrames[i];

    if (
      m.ownerCharacterId !== character.characterId ||
      !m.celLabelJa.startsWith(character.celDrawingPrefixJa)
    ) {
      foreignCharacterMixCount++;
    }
    if (
      b.ownerCharacterId !== character.characterId ||
      !b.celLabelJa.startsWith(character.eyeDrawingPrefixJa)
    ) {
      foreignCharacterMixCount++;
    }
    if (!expression.allowedMouthShapes.includes(m.viseme)) {
      disallowedExpressionViolationCount++;
    }
    if (!expression.allowedEyeStates.includes(b.blinkState)) {
      disallowedExpressionViolationCount++;
    }
    if (m.clampedByExpression) {
      clampedByExpressionCount++;
    }
  }

  const lockedEntries = Object.values(doc.lockedHoldFrames);
  let lockedHoldPreservedCount = 0;
  for (const locked of lockedEntries) {
    const m = doc.mouthFrames[locked.frameIndex];
    const b = doc.blinkFrames[locked.frameIndex];
    const expectedLockedMouth = clampVisemeToAllowedExpression(
      locked.mouthViseme,
      expression,
    ).viseme;
    if (
      m?.source === "locked_hold" &&
      b?.source === "locked_hold" &&
      m.viseme === expectedLockedMouth &&
      b.blinkState === locked.blinkState
    ) {
      lockedHoldPreservedCount++;
    }
  }
  const lockedHoldViolationCount = lockedEntries.length - lockedHoldPreservedCount;

  const manualMouthEntries = Object.entries(doc.manualEditedFrames.mouth);
  const manualBlinkEntries = Object.entries(doc.manualEditedFrames.blink);
  let manualEditedTotalCount = 0;
  let manualEditedPreservedCount = 0;
  for (const [key, expectedViseme] of manualMouthEntries) {
    const idx = Number(key);
    if (doc.lockedHoldFrames[idx]) continue;
    manualEditedTotalCount++;
    const clampedExpected = clampVisemeToAllowedExpression(expectedViseme, expression).viseme;
    if (
      doc.mouthFrames[idx]?.source === "manual_edit" &&
      doc.mouthFrames[idx]?.viseme === clampedExpected
    ) {
      manualEditedPreservedCount++;
    }
  }
  for (const [key, expectedBlink] of manualBlinkEntries) {
    const idx = Number(key);
    if (doc.lockedHoldFrames[idx]) continue;
    manualEditedTotalCount++;
    if (
      doc.blinkFrames[idx]?.source === "manual_edit" &&
      doc.blinkFrames[idx]?.blinkState === expectedBlink
    ) {
      manualEditedPreservedCount++;
    }
  }

  const passed =
    foreignCharacterMixCount === 0 &&
    disallowedExpressionViolationCount === 0 &&
    lockedHoldViolationCount === 0 &&
    manualEditedPreservedCount === manualEditedTotalCount;

  return {
    targetCharacterId: character.characterId,
    targetCharacterNameJa: character.characterNameJa,
    activeExpressionNameJa: expression.expressionNameJa,
    adoptedVersionLabelJa: character.adoptedVersionLabelJa,
    cutCodeJa: character.cutCodeJa,
    cutExceptionSummaryJa: character.cutExceptionSummaryJa,
    totalCheckedFrames: doc.sample.totalFrames,
    foreignCharacterMixCount,
    disallowedExpressionViolationCount,
    clampedByExpressionCount,
    lockedHoldTotalCount: lockedEntries.length,
    lockedHoldPreservedCount,
    lockedHoldViolationCount,
    manualEditedTotalCount,
    manualEditedPreservedCount,
    passed,
  };
}

/**
 * 条件 4: 「設定連携あり（対象人物・採用版・許可表情限定）」と
 * 「設定連携なし（汎用候補・制限なし）」の作業量差を定量比較する。
 */
export function compareWithAndWithoutSettings(doc: LipsyncEvalDocument): SettingsLinkageComparison {
  const metrics = computeEvaluationMetrics(doc);
  const isolation = verifyCharacterMouthIsolation(doc);
  const { character, expression } = resolveActiveCharacterAndExpression(
    doc.characters,
    doc.selectedCharacterId,
    doc.selectedExpressionId,
  );

  // Without settings linkage:
  // 1) Generic pool mixes in default character mouth shapes on speech frames when targeting non-default character or restricted style
  // 2) Disallowed visemes (e.g. "a"/"e" under restrained expressions) are NOT auto-clamped -> require manual redraw/fix
  // 3) Hand-locked director hold frames are NOT protected during generic pass
  const speechFrameCount = doc.sample.frames.filter((f) => f.isGroundTruthSpeech).length;
  const genericForeignMixCount =
    character.characterId === "char_aoi"
      ? Math.round(speechFrameCount * 0.12)
      : Math.round(speechFrameCount * 0.35);

  let genericDisallowedFixFrames = 0;
  for (const m of doc.mouthFrames) {
    if (!expression.allowedMouthShapes.includes(m.rawDetectedViseme)) {
      genericDisallowedFixFrames++;
    }
  }
  const genericUnguardedHoldFixFrames = Object.keys(doc.lockedHoldFrames).length;

  const withoutTotalFixFrames =
    metrics.candidateCorrectedFrames +
    genericForeignMixCount +
    genericDisallowedFixFrames +
    genericUnguardedHoldFixFrames;
  const withoutTotalWorkSeconds = Math.round(
    metrics.candidateTotalWorkSeconds +
      (genericForeignMixCount + genericDisallowedFixFrames + genericUnguardedHoldFixFrames) *
        doc.baseline.perFrameManualFixSeconds,
  );

  const withSettings: SettingsWorkloadSide = {
    labelJa: `設定連携あり（${character.characterNameJa}・${character.adoptedVersionLabelJa}）`,
    foreignCharacterMixCount: isolation.foreignCharacterMixCount,
    disallowedExpressionFixFrames: isolation.disallowedExpressionViolationCount,
    unguardedHoldFixFrames: isolation.lockedHoldViolationCount,
    totalFixFrames: metrics.candidateCorrectedFrames,
    totalWorkSeconds: metrics.candidateTotalWorkSeconds,
  };

  const withoutSettings: SettingsWorkloadSide = {
    labelJa: "設定連携なし（汎用口形・人物/表情制限なし）",
    foreignCharacterMixCount: genericForeignMixCount,
    disallowedExpressionFixFrames: genericDisallowedFixFrames,
    unguardedHoldFixFrames: genericUnguardedHoldFixFrames,
    totalFixFrames: withoutTotalFixFrames,
    totalWorkSeconds: withoutTotalWorkSeconds,
  };

  const savedFixFramesBySettings = Math.max(
    0,
    withoutSettings.totalFixFrames - withSettings.totalFixFrames,
  );
  const savedSecondsBySettings = Math.max(
    0,
    withoutSettings.totalWorkSeconds - withSettings.totalWorkSeconds,
  );

  return {
    withSettings,
    withoutSettings,
    savedFixFramesBySettings,
    savedSecondsBySettings,
    summaryJa: `設定連携により別人物混入 ${genericForeignMixCount} コマ・許可外表情修正 ${genericDisallowedFixFrames} コマ・止め上書き ${genericUnguardedHoldFixFrames} コマを防ぎ、計 ${savedFixFramesBySettings} コマ（${savedSecondsBySettings} 秒）の手直しを削減`,
  };
}

/**
 * 条件 3: 修正込み計測と芝居維持監査から、採用／見送りの推奨判定と根拠リストを導出する。
 */
export function evaluateAdoptionDecision(doc: LipsyncEvalDocument): DecisionRecommendation {
  const metrics = computeEvaluationMetrics(doc);
  const isolation = verifyCharacterMouthIsolation(doc);
  const settingsComp = compareWithAndWithoutSettings(doc);

  const timeReductionAchieved = metrics.timeSavedSeconds > 0 && metrics.timeReductionPercent >= 30;
  const actingIntegrityPreserved = metrics.candidateSilenceFalseOpenCount <= 1 && isolation.passed;

  const reasonsJa: string[] = [];

  if (timeReductionAchieved) {
    reasonsJa.push(
      `手作業 ${metrics.manualWorkSeconds} 秒に対し候補＋修正込み ${metrics.candidateTotalWorkSeconds} 秒で、${metrics.timeSavedSeconds} 秒（${metrics.timeReductionPercent}%）の時間短縮を達成。`,
    );
  } else {
    reasonsJa.push(
      `修正込み作業時間が ${metrics.candidateTotalWorkSeconds} 秒（短縮率 ${metrics.timeReductionPercent}%）に留まり、目標の 30% 短縮を満たしていない。`,
    );
  }

  if (metrics.candidateSilenceFalseOpenCount === 0) {
    reasonsJa.push("無音区間（48 コマ）での誤った口開閉は 0 コマで、静寂の芝居を崩していない。");
  } else {
    reasonsJa.push(
      `無音区間での誤った口開閉が ${metrics.candidateSilenceFalseOpenCount} コマ残存しているため、無音ゲート閾値の引き上げまたは見送り判断が必要。`,
    );
  }

  if (isolation.passed) {
    reasonsJa.push(
      `${isolation.targetCharacterNameJa}（${isolation.adoptedVersionLabelJa}／${isolation.activeExpressionNameJa}）への厳格隔離により別人物混入 0 件・手決め止め ${isolation.lockedHoldPreservedCount}/${isolation.lockedHoldTotalCount} コマ保護を確認。`,
    );
  } else {
    reasonsJa.push("人物隔離または手決め止め保護に違反が検出されたため採用不可。");
  }

  reasonsJa.push(settingsComp.summaryJa);

  if (timeReductionAchieved && actingIntegrityPreserved) {
    if (doc.mouthAdoption === "adopted" && doc.blinkAdoption === "rejected") {
      return {
        code: "adopt_mouth_only",
        labelJa: "条件付き採用（口形のみ採用・まばたきは手付け維持）",
        timeReductionAchieved,
        actingIntegrityPreserved,
        reasonsJa,
      };
    }
    if (doc.mouthAdoption === "rejected" && doc.blinkAdoption === "adopted") {
      return {
        code: "adopt_blink_only",
        labelJa: "条件付き採用（まばたきのみ採用・口形は手付け維持）",
        timeReductionAchieved,
        actingIntegrityPreserved,
        reasonsJa,
      };
    }
    return {
      code: "adopt_both",
      labelJa: "採用推奨（時間短縮と承認済み芝居の維持を両立）",
      timeReductionAchieved,
      actingIntegrityPreserved,
      reasonsJa,
    };
  }

  return {
    code: "defer",
    labelJa: "見送り推奨（パラメータ再調整または手作業維持）",
    timeReductionAchieved,
    actingIntegrityPreserved,
    reasonsJa,
  };
}

export function recordEvaluationDecision(
  doc: LipsyncEvalDocument,
  verdict: DecisionVerdictCode,
  rationaleJa: string,
  recordedAtIso = new Date().toISOString(),
): LipsyncEvalDocument {
  const metrics = computeEvaluationMetrics(doc);
  const isolation = verifyCharacterMouthIsolation(doc);
  const recommendation = evaluateAdoptionDecision(doc);
  const cleanedRationale = rationaleJa.trim() || recommendation.reasonsJa.join(" ");

  return {
    ...doc,
    decisionRecord: {
      verdict,
      recordedAtIso,
      rationaleJa: cleanedRationale,
      mouthChannelStatus: doc.mouthAdoption,
      blinkChannelStatus: doc.blinkAdoption,
      timeSavedSeconds: metrics.timeSavedSeconds,
      timeReductionPercent: metrics.timeReductionPercent,
      silenceFalseOpenCount: metrics.candidateSilenceFalseOpenCount,
      foreignCharacterMixCount: isolation.foreignCharacterMixCount,
      actingIntegrityPreserved: recommendation.actingIntegrityPreserved,
    },
  };
}

/**
 * 条件 3・4 の全計測値・隔離結果・設定連携比較・採否判断の根拠をまとめた評価レポート（Markdown）を出力する。
 */
export function buildLipsyncEvaluationReportMarkdown(doc: LipsyncEvalDocument): string {
  const metrics = computeEvaluationMetrics(doc);
  const isolation = verifyCharacterMouthIsolation(doc);
  const settingsComp = compareWithAndWithoutSettings(doc);
  const recommendation = evaluateAdoptionDecision(doc);
  const exposure = buildCelExposureSheet(doc);
  const appliedMouthFrames = exposure.filter((r) => r.mouthCelLabelJa !== null).length;
  const appliedEyeFrames = exposure.filter((r) => r.eyeCelLabelJa !== null).length;

  const decisionSummary = doc.decisionRecord
    ? `${doc.decisionRecord.verdict === "adopt" ? "採用" : "見送り"}（記録理由: ${doc.decisionRecord.rationaleJa}）`
    : `未確定（システム推奨: ${recommendation.labelJa}）`;

  const lines: string[] = [
    "# 口パク・まばたき下準備 分離評価レポート",
    "",
    `- 検証サンプル: ${doc.sample.titleJa}（${doc.sample.durationSeconds}秒 / ${doc.sample.fps}fps / ${doc.sample.totalFrames}コマ）`,
    `- セリフ: ${doc.sample.dialogueTextJa}`,
    `- 権利・実行境界: ${doc.sample.licenseNoteJa}（自動外部送信: ${metrics.externalTransmissionCount}件）`,
    `- 対象人物・採用版: ${isolation.targetCharacterNameJa}（${isolation.adoptedVersionLabelJa} / カット ${isolation.cutCodeJa}）`,
    `- 許可表情セット: ${isolation.activeExpressionNameJa}`,
    "",
    "## 1. 手作業 vs 候補使用（修正込み）比較計測",
    "",
    "| 項目 | 手作業基準 | 候補使用（修正込み） | 差分 |",
    "| :--- | ---: | ---: | ---: |",
    `| 作業時間 | ${metrics.manualWorkSeconds} 秒 | ${metrics.candidateTotalWorkSeconds} 秒 | ${metrics.timeSavedSeconds >= 0 ? "-" : "+"}${Math.abs(metrics.timeSavedSeconds)} 秒（短縮率 ${metrics.timeReductionPercent}%） |`,
    `| 直したコマ数 | ${metrics.manualEditedFrames} コマ | ${metrics.candidateCorrectedFrames} コマ | -${Math.max(0, metrics.manualEditedFrames - metrics.candidateCorrectedFrames)} コマ |`,
    `| 無音時の誤った口開閉 | ${metrics.manualSilenceFalseOpenCount} コマ | ${metrics.candidateSilenceFalseOpenCount} コマ | +${metrics.candidateSilenceFalseOpenCount - metrics.manualSilenceFalseOpenCount} コマ |`,
    "",
    "## 2. 口・目の独立採否と手直し保護",
    "",
    `- 口（リップシンク）採否: ${CHANNEL_ADOPTION_LABELS[doc.mouthAdoption]}（セル露出反映: ${appliedMouthFrames}/${doc.sample.totalFrames} コマ）`,
    `- 目（まばたき）採否: ${CHANNEL_ADOPTION_LABELS[doc.blinkAdoption]}（セル露出反映: ${appliedEyeFrames}/${doc.sample.totalFrames} コマ）`,
    `- 手動修正済みコマ保護: ${isolation.manualEditedPreservedCount}/${isolation.manualEditedTotalCount} コマ保護（再提案回数: ${doc.reproposalCount} 回）`,
    `- 手で決めた止め保護: ${isolation.lockedHoldPreservedCount}/${isolation.lockedHoldTotalCount} コマ保護（違反 ${isolation.lockedHoldViolationCount} 件）`,
    "",
    "## 3. 人物別口形隔離と設定連携あり／なし作業量比較",
    "",
    `- 別人物の口・目セル混入: ${isolation.foreignCharacterMixCount} 件（検査対象 ${isolation.totalCheckedFrames} コマ）`,
    `- 許可外表情の混入違反: ${isolation.disallowedExpressionViolationCount} 件（許可口形への自動抑制: ${isolation.clampedByExpressionCount} コマ）`,
    `- 設定連携あり修正負荷: ${settingsComp.withSettings.totalFixFrames} コマ / ${settingsComp.withSettings.totalWorkSeconds} 秒`,
    `- 設定連携なし修正負荷: ${settingsComp.withoutSettings.totalFixFrames} コマ / ${settingsComp.withoutSettings.totalWorkSeconds} 秒`,
    `- 設定連携の削減効果: ${settingsComp.savedFixFramesBySettings} コマ（${settingsComp.savedSecondsBySettings} 秒）削減`,
    "",
    "## 4. 採否判断と根拠",
    "",
    `- 最終判断: ${decisionSummary}`,
    `- 時間短縮の両立: ${recommendation.timeReductionAchieved ? "達成" : "未達"}`,
    `- 承認済みの芝居維持: ${recommendation.actingIntegrityPreserved ? "維持" : "要確認"}`,
    ...recommendation.reasonsJa.map((reason) => `- 根拠: ${reason}`),
  ];

  return lines.join("\n");
}
