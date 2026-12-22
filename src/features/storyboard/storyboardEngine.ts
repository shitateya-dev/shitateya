import type {
  SubtitleCueDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  type CutReviewAnnotation,
  type CutVersionTake,
  cloneCutVersionTake,
  createCutVersionReferenceSnapshot,
  createDefaultSharedReferenceMaster,
  createNextVersionLabel,
  createRevisedBoardVariantDataUrl,
  normalizeCutReviewAnnotations,
  normalizeCutVersions,
  normalizeSharedReferenceMaster,
  resolveActiveCutVersion,
  type StoryboardSharedReferenceMaster,
} from "./cutReviewEngine";
import {
  cloneStoryboardScriptLink,
  normalizeScriptDocument,
  normalizeStoryboardScriptLink,
  type ScriptDocument,
  type StoryboardScriptLink,
} from "./scriptStoryboardEngine";

export const MIN_STORYBOARD_CUT_DURATION_MS = 300;
export const MAX_STORYBOARD_CUT_DURATION_MS = 600_000;
export const DEFAULT_STORYBOARD_CUT_DURATION_MS = 4_000;

export const STORYBOARD_TIMELINE_CLIP_PREFIX = "sb_clip_";
export const STORYBOARD_TIMELINE_SUBTITLE_PREFIX = "sb_sub_";
export const STORYBOARD_TIMELINE_AUDIO_PREFIX = "sb_aud_";

export type StoryboardRoughMotif =
  "establishing" | "closeup" | "flashback" | "action" | "product" | "blank";

export interface StoryboardAudioAttachment {
  label: string;
  assetId?: string;
  sourcePath?: string;
  offsetMs: number;
}

export interface StoryboardCharacterAppearance {
  id: string;
  name: string;
  costume: string;
  stateNote?: string;
}

export interface StoryboardStoryContext {
  scriptSceneId: string;
  scriptSceneLabel: string;
  scriptExcerpt: string;
  scriptRevisionNote?: string;
  /** Story-chronology timestamp (independent of screening order / cut index). */
  storyTimeLabel: string;
  isFlashback: boolean;
  location: string;
  characters: StoryboardCharacterAppearance[];
  /** Scene/time-specific continuity exception (e.g. costume/prop difference). */
  continuityException?: string;
}

export interface StoryboardCut {
  /** Immutable cut identity preserved across reorder, duration edits, and media swaps. */
  readonly cutId: string;
  cutCode: string;
  title: string;
  durationMs: number;
  roughBoardUrl: string;
  roughBoardName: string;
  finalMediaPath: string | null;
  finalMediaName: string | null;
  finalMediaAssetId: string | null;
  useFinalMedia: boolean;
  dialogue: string;
  directionNotes: string;
  audioAttachment: StoryboardAudioAttachment | null;
  /** Optional script & worldbuilding reference. Null means picture-first (no script required). */
  storyContext: StoryboardStoryContext | null;
  /** Optional link to structured script scene & beats (Issue #513). */
  scriptLink?: StoryboardScriptLink | null;
  /** Per-cut take/version history (v1, v2, ...) isolated per immutable cutId. */
  versions: CutVersionTake[];
  activeVersionId: string;
  approvedVersionId: string | null;
  linkedTimelineClipId?: string;
  linkedSubtitleCueId?: string;
  linkedAudioClipId?: string;
}

export interface StoryboardCutLayoutEntry {
  readonly cut: StoryboardCut;
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
}

export interface StoryboardTimelineLayout {
  readonly entries: readonly StoryboardCutLayoutEntry[];
  readonly totalDurationMs: number;
  readonly cutCount: number;
}

export interface StoryboardActiveVisual {
  readonly url: string;
  readonly label: string;
  readonly isFinalMedia: boolean;
}

export interface StoryboardAnimaticFrame {
  readonly timeMs: number;
  readonly totalDurationMs: number;
  readonly activeEntry: StoryboardCutLayoutEntry | null;
  readonly localTimeMs: number;
  readonly progressRatio: number;
  readonly activeVisualUrl: string;
  readonly activeVisualLabel: string;
  readonly isFinalMedia: boolean;
}

export interface CreateStoryboardCutInput {
  cutId?: string;
  cutCode?: string;
  title?: string;
  durationMs?: number;
  roughBoardUrl?: string;
  roughBoardName?: string;
  motif?: StoryboardRoughMotif;
  finalMediaPath?: string | null;
  finalMediaName?: string | null;
  finalMediaAssetId?: string | null;
  useFinalMedia?: boolean;
  dialogue?: string;
  directionNotes?: string;
  audioAttachment?: StoryboardAudioAttachment | null;
  storyContext?: StoryboardStoryContext | null;
  scriptLink?: StoryboardScriptLink | null;
  versions?: CutVersionTake[];
  activeVersionId?: string;
  approvedVersionId?: string | null;
}

export type StoryboardCutPatch = Partial<Omit<StoryboardCut, "cutId">>;

export interface ReplaceCutFinalMediaInput {
  path: string;
  name: string;
  assetId?: string | null;
}

export interface StoryboardDocumentSnapshot {
  version: 1;
  cuts: StoryboardCut[];
  selectedCutId: string | null;
  lastSyncedAtIso: string | null;
  annotations?: CutReviewAnnotation[];
  sharedReferenceMaster?: StoryboardSharedReferenceMaster;
  scriptDocument?: ScriptDocument | null;
}

export interface StoryboardTimelineSyncClipPlan {
  cutId: string;
  cutCode: string;
  clipId: string;
  name: string;
  sourcePath: string;
  displayUrl: string;
  isFinalMedia: boolean;
  startMs: number;
  durationMs: number;
}

export interface StoryboardTimelineSyncSubtitlePlan {
  cutId: string;
  cueId: string;
  text: string;
  startMs: number;
  endMs: number;
}

export interface StoryboardTimelineSyncAudioPlan {
  cutId: string;
  clipId: string;
  name: string;
  sourcePath: string;
  startMs: number;
  durationMs: number;
}

export interface StoryboardTimelineSyncPlan {
  readonly clipIdsToRemove: readonly { trackId: string; clipId: string }[];
  readonly subtitleCueIdsToRemove: readonly string[];
  readonly videoClipsToPlace: readonly StoryboardTimelineSyncClipPlan[];
  readonly subtitleCuesToUpsert: readonly StoryboardTimelineSyncSubtitlePlan[];
  readonly audioClipsToPlace: readonly StoryboardTimelineSyncAudioPlan[];
  readonly totalDurationMs: number;
}

export function clampStoryboardDurationMs(durationMs: number): number {
  if (!Number.isFinite(durationMs)) return DEFAULT_STORYBOARD_CUT_DURATION_MS;
  return Math.max(
    MIN_STORYBOARD_CUT_DURATION_MS,
    Math.min(MAX_STORYBOARD_CUT_DURATION_MS, Math.round(durationMs)),
  );
}

export function formatDurationSecondsAndFrames(durationMs: number, fps = 30): string {
  const safeMs = clampStoryboardDurationMs(durationMs);
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const sec = (safeMs / 1000).toFixed(1);
  const frames = Math.max(1, Math.round((safeMs / 1000) * safeFps));
  return `${sec}秒 (${frames}f)`;
}

export function formatShortTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(safe / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  const tenths = Math.floor((safe % 1000) / 100);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function renderMotifSvgGeometry(motif: StoryboardRoughMotif): string {
  switch (motif) {
    case "establishing":
      return [
        '<rect x="70" y="54" width="230" height="165" rx="4" fill="none" stroke="#8eb8e5" stroke-width="2.5" stroke-dasharray="6 4"/>',
        '<line x1="185" y1="54" x2="185" y2="219" stroke="#8eb8e5" stroke-width="2"/>',
        '<line x1="70" y1="136" x2="300" y2="136" stroke="#8eb8e5" stroke-width="2"/>',
        '<polygon points="75,216 140,145 190,185 245,125 296,216" fill="#2b4566" opacity="0.65"/>',
        '<circle cx="255" cy="96" r="22" fill="#f3c669" opacity="0.85"/>',
        '<path d="M350,255 L350,152 Q350,126 376,126 L440,126 Q466,126 466,152 L466,255" fill="#2c3342" stroke="#9aa8bf" stroke-width="2"/>',
        '<circle cx="408" cy="94" r="26" fill="#2c3342" stroke="#9aa8bf" stroke-width="2"/>',
        '<path d="M515,245 L585,205 M585,205 L566,204 M585,205 L576,222" stroke="#4b8df8" stroke-width="2.5" fill="none"/>',
        '<text x="512" y="196" fill="#7fb2ff" font-size="12" font-family="sans-serif">ZOOM IN</text>',
      ].join("");
    case "closeup":
      return [
        '<ellipse cx="320" cy="148" rx="68" ry="82" fill="#2a3140" stroke="#c8d4e8" stroke-width="2.5"/>',
        '<path d="M220,310 Q245,228 320,228 Q395,228 420,310" fill="#242b38" stroke="#c8d4e8" stroke-width="2.5"/>',
        '<path d="M262,118 Q290,94 320,100 Q356,94 378,120" fill="none" stroke="#dce4f2" stroke-width="2.5"/>',
        '<circle cx="294" cy="145" r="7" fill="#dce4f2"/>',
        '<circle cx="348" cy="145" r="7" fill="#dce4f2"/>',
        '<path d="M302,188 Q320,196 340,186" fill="none" stroke="#dce4f2" stroke-width="2.5"/>',
        '<path d="M422,146 L520,146 M520,146 L504,136 M520,146 L504,156" stroke="#f2b84b" stroke-width="3" fill="none"/>',
        '<text x="424" y="132" fill="#f2b84b" font-size="12" font-family="sans-serif">目線 →</text>',
      ].join("");
    case "flashback":
      return [
        '<rect x="24" y="24" width="592" height="312" rx="10" fill="#2b241c" stroke="#d9a441" stroke-width="2" stroke-dasharray="10 6"/>',
        '<circle cx="320" cy="182" r="56" fill="#e89b48" opacity="0.72"/>',
        '<line x1="40" y1="224" x2="600" y2="224" stroke="#d9a441" stroke-width="2"/>',
        '<path d="M40,248 Q160,236 280,248 T520,248 T600,244" fill="none" stroke="#c48a3a" stroke-width="2" opacity="0.75"/>',
        '<circle cx="268" cy="170" r="18" fill="#1d1814" stroke="#f0d399" stroke-width="2"/>',
        '<path d="M244,224 L250,192 L286,192 L292,224" fill="#1d1814" stroke="#f0d399" stroke-width="2"/>',
        '<circle cx="372" cy="166" r="18" fill="#1d1814" stroke="#f0d399" stroke-width="2"/>',
        '<path d="M348,224 L354,188 L390,188 L396,224" fill="#1d1814" stroke="#f0d399" stroke-width="2"/>',
        '<text x="44" y="54" fill="#f0c975" font-size="13" font-weight="700" font-family="sans-serif">FLASHBACK / 3年前の夏</text>',
      ].join("");
    case "action":
      return [
        '<line x1="48" y1="95" x2="210" y2="128" stroke="#68a4f1" stroke-width="2" opacity="0.7"/>',
        '<line x1="48" y1="150" x2="225" y2="162" stroke="#68a4f1" stroke-width="2.5" opacity="0.8"/>',
        '<line x1="48" y1="210" x2="215" y2="196" stroke="#68a4f1" stroke-width="2" opacity="0.7"/>',
        '<polygon points="270,115 445,172 270,232 308,172" fill="#324663" stroke="#9ec5ff" stroke-width="2.5"/>',
        '<path d="M455,172 L565,172 M565,172 L545,158 M565,172 L545,186" stroke="#59bf8f" stroke-width="3" fill="none"/>',
      ].join("");
    case "product":
      return [
        '<rect x="220" y="92" width="200" height="164" rx="14" fill="#253042" stroke="#91b4e5" stroke-width="2.5"/>',
        '<circle cx="320" cy="174" r="42" fill="none" stroke="#f0c975" stroke-width="2.5"/>',
        '<line x1="160" y1="274" x2="480" y2="274" stroke="#6c788e" stroke-width="2"/>',
      ].join("");
    default:
      return [
        '<rect x="112" y="72" width="416" height="216" rx="6" fill="none" stroke="#637089" stroke-width="2" stroke-dasharray="8 6"/>',
        '<line x1="112" y1="72" x2="528" y2="288" stroke="#394152" stroke-width="1.5"/>',
        '<line x1="528" y1="72" x2="112" y2="288" stroke="#394152" stroke-width="1.5"/>',
        '<text x="320" y="186" text-anchor="middle" fill="#9aa4b8" font-size="16" font-family="sans-serif">ラフ絵コンテ枠</text>',
      ].join("");
  }
}

export function createRoughBoardPlaceholderDataUrl(params: {
  cutCode: string;
  title: string;
  motif?: StoryboardRoughMotif;
}): string {
  const motif = params.motif ?? "blank";
  const safeCode = escapeXml(params.cutCode.trim() || "C-001");
  const bgFill = motif === "flashback" ? "#1e1a15" : "#181c23";
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">',
    `<title>${safeCode}</title>`,
    `<rect width="640" height="360" fill="${bgFill}"/>`,
    // Rule of thirds guides
    '<line x1="213" y1="0" x2="213" y2="360" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1"/>',
    '<line x1="426" y1="0" x2="426" y2="360" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1"/>',
    '<line x1="0" y1="120" x2="640" y2="120" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1"/>',
    '<line x1="0" y1="240" x2="640" y2="240" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1"/>',
    renderMotifSvgGeometry(motif),
    // Corner crop marks (leaving top & bottom HUD / subtitle areas completely unobstructed)
    '<path d="M16,32 L16,16 L32,16 M608,16 L624,16 L624,32 M16,328 L16,344 L32,344 M608,344 L624,344 L624,328" fill="none" stroke="#8592a8" stroke-width="1.5" opacity="0.6"/>',
    "</svg>",
  ].join("");
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function cloneStoryboardCut(cut: StoryboardCut): StoryboardCut {
  return {
    ...cut,
    audioAttachment: cut.audioAttachment ? { ...cut.audioAttachment } : null,
    storyContext: cut.storyContext
      ? {
          ...cut.storyContext,
          characters: cut.storyContext.characters.map((ch) => ({ ...ch })),
        }
      : null,
    scriptLink: cloneStoryboardScriptLink(cut.scriptLink),
    versions: (cut.versions ?? []).map(cloneCutVersionTake),
  };
}

export function createNextCutCode(cuts: readonly StoryboardCut[]): string {
  let maxNum = 0;
  for (const cut of cuts) {
    const match = cut.cutCode.match(/(\d+)/);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  const nextNum = Math.max(maxNum + 1, cuts.length + 1);
  return `C-${String(nextNum).padStart(3, "0")}`;
}

export function createStoryboardCut(
  input: CreateStoryboardCutInput = {},
  existingCuts: readonly StoryboardCut[] = [],
): StoryboardCut {
  const cutCode = input.cutCode?.trim() || createNextCutCode(existingCuts);
  const title = input.title?.trim() || `新規カット ${cutCode}`;
  const cutId =
    input.cutId?.trim() ||
    `cut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const roughBoardUrl =
    input.roughBoardUrl?.trim() ||
    createRoughBoardPlaceholderDataUrl({
      cutCode,
      title,
      motif: input.motif ?? "blank",
    });
  const roughBoardName = input.roughBoardName?.trim() || `${cutCode}_ラフコンテ.svg`;
  const finalMediaPath = input.finalMediaPath ?? null;
  const useFinalMedia = Boolean(input.useFinalMedia && finalMediaPath);
  const clonedStoryContext = input.storyContext
    ? {
        ...input.storyContext,
        characters: input.storyContext.characters.map((ch) => ({ ...ch })),
      }
    : null;

  let versions: CutVersionTake[];
  if (input.versions && input.versions.length > 0) {
    versions = input.versions.map(cloneCutVersionTake);
  } else {
    versions = [
      {
        versionId: `ver_${cutId}_v1`,
        versionLabel: "v1",
        title: "v1 ラフ絵",
        mediaUrl: roughBoardUrl,
        mediaName: roughBoardName,
        sourcePath: null,
        assetId: null,
        isFinalMedia: false,
        createdAt: "2026-12-22T09:00:00.000Z",
        summary: "初期ラフコンテ",
        status: useFinalMedia ? "in_review" : "draft",
        referenceSnapshot: createCutVersionReferenceSnapshot(clonedStoryContext),
      },
    ];
    if (finalMediaPath) {
      versions.push({
        versionId: `ver_${cutId}_v2_final`,
        versionLabel: "v2",
        title: "v2 本番素材",
        mediaUrl: finalMediaPath,
        mediaName: input.finalMediaName ?? `${cutCode}_本番素材`,
        sourcePath: finalMediaPath,
        assetId: input.finalMediaAssetId ?? null,
        isFinalMedia: true,
        createdAt: "2026-12-22T09:05:00.000Z",
        summary: "完成素材へ差し替え",
        status: useFinalMedia ? "approved" : "in_review",
        referenceSnapshot: createCutVersionReferenceSnapshot(clonedStoryContext),
      });
    }
  }

  const lastFinalVersion = [...versions].reverse().find((v) => v.isFinalMedia);
  const activeVersionId =
    input.activeVersionId && versions.some((v) => v.versionId === input.activeVersionId)
      ? input.activeVersionId
      : useFinalMedia
        ? (lastFinalVersion?.versionId ?? versions[versions.length - 1].versionId)
        : versions[0].versionId;
  const approvedVersionId =
    input.approvedVersionId !== undefined
      ? input.approvedVersionId && versions.some((v) => v.versionId === input.approvedVersionId)
        ? input.approvedVersionId
        : null
      : (versions.find((v) => v.status === "approved")?.versionId ?? null);

  return {
    cutId,
    cutCode,
    title,
    durationMs: clampStoryboardDurationMs(input.durationMs ?? DEFAULT_STORYBOARD_CUT_DURATION_MS),
    roughBoardUrl,
    roughBoardName,
    finalMediaPath,
    finalMediaName: input.finalMediaName ?? null,
    finalMediaAssetId: input.finalMediaAssetId ?? null,
    useFinalMedia,
    dialogue: input.dialogue ?? "",
    directionNotes: input.directionNotes ?? "",
    audioAttachment: input.audioAttachment
      ? {
          label: input.audioAttachment.label,
          assetId: input.audioAttachment.assetId,
          sourcePath: input.audioAttachment.sourcePath,
          offsetMs: Math.max(0, Math.round(input.audioAttachment.offsetMs || 0)),
        }
      : null,
    storyContext: clonedStoryContext,
    scriptLink: cloneStoryboardScriptLink(input.scriptLink),
    versions,
    activeVersionId,
    approvedVersionId,
  };
}

export function createDefaultStoryboardCuts(): StoryboardCut[] {
  const c001StoryContext: StoryboardStoryContext = {
    scriptSceneId: "S-01",
    scriptSceneLabel: "第1場 朝の部屋",
    scriptExcerpt: "カーテン越しに朝日が差し込む。アオイが時計を見て静かに立ち上がる。",
    storyTimeLabel: "現在・Day1 朝 07:10",
    isFlashback: false,
    location: "主人公の自室（窓辺）",
    characters: [
      {
        id: "char_aoi_present",
        name: "アオイ",
        costume: "白シャツ・紺カーディガン",
        stateNote: "出発前の落ち着いた表情",
      },
    ],
  };

  const c002V1StoryContext: StoryboardStoryContext = {
    scriptSceneId: "S-02",
    scriptSceneLabel: "第2場 玄関前",
    scriptExcerpt: "鍵を手に取り、扉を開けて外を見る。",
    scriptRevisionNote: "脚本 rev.1（初稿）",
    storyTimeLabel: "現在・Day1 朝 07:25",
    isFlashback: false,
    location: "アパート玄関前",
    characters: [
      {
        id: "char_aoi_door",
        name: "アオイ",
        costume: "白シャツ・紺カーディガン",
        stateNote: "少し迷いのある目線",
      },
    ],
  };

  const c002V2StoryContext: StoryboardStoryContext = {
    scriptSceneId: "S-02",
    scriptSceneLabel: "第2場 玄関前",
    scriptExcerpt: "鍵を握りしめ、扉を開けてまっすぐ前を見据える。",
    scriptRevisionNote: "脚本 rev.2（決意の表現へ改訂）",
    storyTimeLabel: "現在・Day1 朝 07:25",
    isFlashback: false,
    location: "アパート玄関前",
    characters: [
      {
        id: "char_aoi_door",
        name: "アオイ",
        costume: "白シャツ・紺カーディガン・ショルダーバッグ",
        stateNote: "決意した目線",
      },
    ],
  };

  const c002RoughV1Url = createRoughBoardPlaceholderDataUrl({
    cutCode: "C-002",
    title: "決意の表情・クローズアップ",
    motif: "closeup",
  });
  const c002RevisedV2Url = createRevisedBoardVariantDataUrl({
    cutCode: "C-002",
    versionLabel: "v2",
    subtitle: "表情・目線修正版",
    motif: "closeup",
  });

  const c003StoryContext: StoryboardStoryContext = {
    scriptSceneId: "S-03",
    scriptSceneLabel: "第3場 夕暮れの防波堤（回想）",
    scriptExcerpt: "3年前の夏。学生服の二人が夕日の前で指切りをする。",
    scriptRevisionNote: "脚本改訂v2: 語尾を『絶対に』へ強調",
    storyTimeLabel: "3年前の夏（回想）",
    isFlashback: true,
    location: "海辺の防波堤・夕方",
    characters: [
      {
        id: "char_aoi_past",
        name: "アオイ（3年前）",
        costume: "夏制服・白いリボン",
        stateNote: "髪が肩まである",
      },
      {
        id: "char_ren_past",
        name: "レン（3年前）",
        costume: "開襟シャツ・腕時計",
        stateNote: "笑顔で手を差し出す",
      },
    ],
    continuityException: "3年前の時点のため現在のショルダーバッグと右手の傷は描かない",
  };

  const c001RoughUrl = createRoughBoardPlaceholderDataUrl({
    cutCode: "C-001",
    title: "朝の窓辺・導入",
    motif: "establishing",
  });
  const c003RoughUrl = createRoughBoardPlaceholderDataUrl({
    cutCode: "C-003",
    title: "回想・3年前の約束",
    motif: "flashback",
  });

  return [
    createStoryboardCut({
      cutId: "cut_opening_001",
      cutCode: "C-001",
      title: "朝の窓辺・導入",
      durationMs: 4_000,
      motif: "establishing",
      roughBoardUrl: c001RoughUrl,
      roughBoardName: "C-001_朝の窓辺_ラフ.svg",
      dialogue: "新しい朝が、静かに始まる。",
      directionNotes: "引きのロングからゆっくりズームイン。窓越しの光と朝の環境音をフェードイン。",
      audioAttachment: {
        label: "朝の環境音・鳥の声（仮SE）",
        offsetMs: 0,
      },
      storyContext: c001StoryContext,
      scriptLink: {
        scriptId: "script_default_main",
        sceneId: "scene_default_s01",
        beatIds: ["beat_default_s01_01", "beat_default_s01_02"],
        syncedRevision: 1,
        dialogueApproved: true,
        customDirectionNoteProtected: true,
        syncedDialogueText: "新しい朝が、静かに始まる。",
        syncedActionText: "カーテン越しに朝日が差し込む。アオイが時計を見て静かに立ち上がる。",
        syncedLocationName: "主人公の自室（窓辺）",
        syncedTimeOfDay: "朝",
        initialScriptDirectionNotes: "",
        lastReviewedRevision: 1,
      },
      versions: [
        {
          versionId: "ver_cut_opening_001_v1",
          versionLabel: "v1",
          title: "v1 朝の窓辺ラフ（採用）",
          mediaUrl: c001RoughUrl,
          mediaName: "C-001_朝の窓辺_ラフ.svg",
          sourcePath: null,
          assetId: null,
          isFinalMedia: false,
          createdAt: "2026-12-22T09:00:00.000Z",
          summary: "導入レイアウト承認済み",
          status: "approved",
          referenceSnapshot: createCutVersionReferenceSnapshot(c001StoryContext, {
            settingVersionLabel: "設定 v1.0（朝の部屋・白シャツ）",
            scriptVersionLabel: "脚本 rev.1",
          }),
        },
      ],
      activeVersionId: "ver_cut_opening_001_v1",
      approvedVersionId: "ver_cut_opening_001_v1",
    }),
    createStoryboardCut({
      cutId: "cut_closeup_002",
      cutCode: "C-002",
      title: "決意の表情・クローズアップ",
      durationMs: 5_000,
      motif: "closeup",
      roughBoardUrl: c002RevisedV2Url,
      roughBoardName: "C-002_決意の表情_v2.svg",
      dialogue: "今日こそ、あの約束を果たす番だ。",
      directionNotes: "バストアップへ切替。目線を右へ外し、ピアノBGMのメロディを合わせる。",
      audioAttachment: {
        label: "メインBGM ピアノ導入（仮音源）",
        offsetMs: 200,
      },
      storyContext: c002V2StoryContext,
      scriptLink: {
        scriptId: "script_default_main",
        sceneId: "scene_default_s02",
        beatIds: ["beat_default_s02_01", "beat_default_s02_02"],
        syncedRevision: 1,
        dialogueApproved: false,
        customDirectionNoteProtected: true,
        syncedDialogueText: "今日こそ、あの約束を果たす番だ。",
        syncedActionText: "鍵を握りしめ、扉を開けてまっすぐ前を見据える。",
        syncedLocationName: "アパート玄関前",
        syncedTimeOfDay: "朝",
        initialScriptDirectionNotes: "",
        lastReviewedRevision: 1,
      },
      versions: [
        {
          versionId: "ver_cut_closeup_002_v1",
          versionLabel: "v1",
          title: "v1 表情ラフ初稿",
          mediaUrl: c002RoughV1Url,
          mediaName: "C-002_決意の表情_v1_ラフ.svg",
          sourcePath: null,
          assetId: null,
          isFinalMedia: false,
          createdAt: "2026-12-22T09:05:00.000Z",
          summary: "初稿ラフ（目線・衣装修正前）",
          status: "changes_requested",
          referenceSnapshot: createCutVersionReferenceSnapshot(c002V1StoryContext, {
            settingVersionLabel: "設定 v1.0（白シャツ・カーディガン）",
            scriptVersionLabel: "脚本 rev.1",
            settingNote: "ショルダーバッグ追加前・迷いの表情",
          }),
        },
        {
          versionId: "ver_cut_closeup_002_v2",
          versionLabel: "v2",
          title: "v2 表情・目線修正版",
          mediaUrl: c002RevisedV2Url,
          mediaName: "C-002_決意の表情_v2.svg",
          sourcePath: null,
          assetId: null,
          isFinalMedia: false,
          createdAt: "2026-12-22T09:25:00.000Z",
          summary: "目線を右へ強め、設定 v2.0（バッグ追加）を反映",
          status: "in_review",
          referenceSnapshot: createCutVersionReferenceSnapshot(c002V2StoryContext, {
            settingVersionLabel: "設定 v2.0（ショルダーバッグ追加）",
            scriptVersionLabel: "脚本 rev.2",
            settingNote: "決意の目線・バッグの肩紐あり",
          }),
        },
      ],
      activeVersionId: "ver_cut_closeup_002_v2",
      approvedVersionId: null,
    }),
    createStoryboardCut({
      cutId: "cut_flashback_003",
      cutCode: "C-003",
      title: "回想・3年前の約束",
      durationMs: 3_000,
      motif: "flashback",
      roughBoardUrl: c003RoughUrl,
      roughBoardName: "C-003_回想の防波堤_ラフ.svg",
      dialogue: "またここで会おう、絶対に。",
      directionNotes: "回想トーン（暖色・ソフトフォーカス）。波音SEを薄く重ねて余韻を残す。",
      audioAttachment: {
        label: "夏の波音・回想リバーブ（仮SE）",
        offsetMs: 0,
      },
      storyContext: c003StoryContext,
      scriptLink: {
        scriptId: "script_default_main",
        sceneId: "scene_default_s03",
        beatIds: ["beat_default_s03_01", "beat_default_s03_02"],
        syncedRevision: 1,
        dialogueApproved: true,
        customDirectionNoteProtected: true,
        syncedDialogueText: "またここで会おう、絶対に。",
        syncedActionText: "3年前の夏。学生服の二人が夕日の前で指切りをする。",
        syncedLocationName: "海辺の防波堤",
        syncedTimeOfDay: "3年前の夏（回想）",
        initialScriptDirectionNotes: "",
        lastReviewedRevision: 1,
      },
      versions: [
        {
          versionId: "ver_cut_flashback_003_v1",
          versionLabel: "v1",
          title: "v1 回想ラフ（採用）",
          mediaUrl: c003RoughUrl,
          mediaName: "C-003_回想の防波堤_ラフ.svg",
          sourcePath: null,
          assetId: null,
          isFinalMedia: false,
          createdAt: "2026-12-22T09:10:00.000Z",
          summary: "回想トーン・3年前の制服設定で承認済み",
          status: "approved",
          referenceSnapshot: createCutVersionReferenceSnapshot(c003StoryContext, {
            settingVersionLabel: "設定 v1.0（3年前の夏・制服）",
            scriptVersionLabel: "脚本 rev.2",
          }),
        },
      ],
      activeVersionId: "ver_cut_flashback_003_v1",
      approvedVersionId: "ver_cut_flashback_003_v1",
    }),
  ];
}

export function addStoryboardCut(
  cuts: readonly StoryboardCut[],
  input: CreateStoryboardCutInput = {},
  insertIndex?: number,
): { cuts: StoryboardCut[]; addedCut: StoryboardCut } {
  const addedCut = createStoryboardCut(input, cuts);
  const next = cuts.map(cloneStoryboardCut);
  if (typeof insertIndex === "number" && Number.isFinite(insertIndex)) {
    const clampedIdx = Math.max(0, Math.min(next.length, Math.round(insertIndex)));
    next.splice(clampedIdx, 0, addedCut);
  } else {
    next.push(addedCut);
  }
  return { cuts: next, addedCut };
}

export function removeStoryboardCut(
  cuts: readonly StoryboardCut[],
  cutId: string,
): StoryboardCut[] {
  return cuts.filter((cut) => cut.cutId !== cutId).map(cloneStoryboardCut);
}

/**
 * Reorders cuts while keeping every cut's dialogue, directionNotes, audioAttachment,
 * finalMedia, and storyContext strictly bound to its immutable cutId.
 */
export function reorderStoryboardCuts(
  cuts: readonly StoryboardCut[],
  fromIndex: number,
  toIndex: number,
): StoryboardCut[] {
  if (cuts.length <= 1) return cuts.map(cloneStoryboardCut);
  const from = Math.max(0, Math.min(cuts.length - 1, Math.round(fromIndex)));
  const to = Math.max(0, Math.min(cuts.length - 1, Math.round(toIndex)));
  if (from === to) return cuts.map(cloneStoryboardCut);
  const next = cuts.map(cloneStoryboardCut);
  const [moved] = next.splice(from, 1);
  if (!moved) return next;
  next.splice(to, 0, moved);
  return next;
}

export function moveStoryboardCutByDelta(
  cuts: readonly StoryboardCut[],
  cutId: string,
  delta: number,
): StoryboardCut[] {
  const fromIndex = cuts.findIndex((cut) => cut.cutId === cutId);
  if (fromIndex < 0) return cuts.map(cloneStoryboardCut);
  return reorderStoryboardCuts(cuts, fromIndex, fromIndex + delta);
}

export function updateStoryboardCut(
  cuts: readonly StoryboardCut[],
  cutId: string,
  patch: StoryboardCutPatch,
): StoryboardCut[] {
  return cuts.map((cut) => {
    if (cut.cutId !== cutId) return cloneStoryboardCut(cut);
    const cloned = cloneStoryboardCut(cut);
    const nextFinalPath =
      patch.finalMediaPath !== undefined ? patch.finalMediaPath : cloned.finalMediaPath;
    const nextUseFinal =
      patch.useFinalMedia !== undefined
        ? Boolean(patch.useFinalMedia && nextFinalPath)
        : Boolean(cloned.useFinalMedia && nextFinalPath);

    return {
      ...cloned,
      ...patch,
      cutId: cloned.cutId,
      durationMs:
        patch.durationMs !== undefined
          ? clampStoryboardDurationMs(patch.durationMs)
          : cloned.durationMs,
      finalMediaPath: nextFinalPath,
      useFinalMedia: nextUseFinal,
      audioAttachment:
        patch.audioAttachment !== undefined
          ? patch.audioAttachment
            ? {
                ...patch.audioAttachment,
                offsetMs: Math.max(0, Math.round(patch.audioAttachment.offsetMs || 0)),
              }
            : null
          : cloned.audioAttachment,
      storyContext:
        patch.storyContext !== undefined
          ? patch.storyContext
            ? {
                ...patch.storyContext,
                characters: patch.storyContext.characters.map((ch) => ({ ...ch })),
              }
            : null
          : cloned.storyContext,
      scriptLink: (() => {
        const baseLink =
          patch.scriptLink !== undefined
            ? cloneStoryboardScriptLink(patch.scriptLink)
            : cloned.scriptLink;
        if (!baseLink) return baseLink;
        if (patch.directionNotes !== undefined) {
          const nextNotes = patch.directionNotes.trim();
          const baseline = baseLink.initialScriptDirectionNotes?.trim() ?? "";
          if (nextNotes.length > 0 && nextNotes !== baseline) {
            return {
              ...baseLink,
              customDirectionNoteProtected: true,
            };
          }
        }
        return baseLink;
      })(),
      versions:
        patch.versions !== undefined ? patch.versions.map(cloneCutVersionTake) : cloned.versions,
    };
  });
}

export function updateStoryboardCutDuration(
  cuts: readonly StoryboardCut[],
  cutId: string,
  durationMs: number,
): StoryboardCut[] {
  return updateStoryboardCut(cuts, cutId, {
    durationMs: clampStoryboardDurationMs(durationMs),
  });
}

export function nudgeStoryboardCutDuration(
  cuts: readonly StoryboardCut[],
  cutId: string,
  deltaMs: number,
): StoryboardCut[] {
  const target = cuts.find((cut) => cut.cutId === cutId);
  if (!target) return cuts.map(cloneStoryboardCut);
  return updateStoryboardCutDuration(cuts, cutId, target.durationMs + deltaMs);
}

/**
 * Replaces a cut's rough board with final media while keeping the rough board backup,
 * cut order, duration, dialogue, direction notes, audio attachment, and story context intact.
 */
export function replaceCutWithFinalMedia(
  cuts: readonly StoryboardCut[],
  cutId: string,
  media: ReplaceCutFinalMediaInput,
): StoryboardCut[] {
  const cleanPath = media.path.trim();
  if (!cleanPath) return cuts.map(cloneStoryboardCut);
  const cleanName = media.name.trim() || cleanPath.split(/[\\/]/).pop() || "本番素材";
  return cuts.map((cut) => {
    const cloned = cloneStoryboardCut(cut);
    if (cloned.cutId !== cutId) return cloned;

    const versionLabel = createNextVersionLabel(cloned.versions);
    const finalTake: CutVersionTake = {
      versionId: `ver_${cloned.cutId}_${versionLabel}_final`,
      versionLabel,
      title: `${versionLabel} 本番素材 (${cleanName})`,
      mediaUrl: cleanPath,
      mediaName: cleanName,
      sourcePath: cleanPath,
      assetId: media.assetId ?? null,
      isFinalMedia: true,
      createdAt: new Date().toISOString(),
      summary: `完成素材「${cleanName}」へ差し替え`,
      status: "approved",
      referenceSnapshot: createCutVersionReferenceSnapshot(cloned.storyContext),
    };
    const nextVersions = cloned.versions.map((v) =>
      v.status === "approved" ? { ...v, status: "in_review" as const } : v,
    );
    nextVersions.push(finalTake);

    return {
      ...cloned,
      finalMediaPath: cleanPath,
      finalMediaName: cleanName,
      finalMediaAssetId: media.assetId ?? null,
      useFinalMedia: true,
      versions: nextVersions,
      activeVersionId: finalTake.versionId,
      approvedVersionId: finalTake.versionId,
    };
  });
}

export function toggleCutMediaSource(
  cuts: readonly StoryboardCut[],
  cutId: string,
  useFinal?: boolean,
): StoryboardCut[] {
  const target = cuts.find((cut) => cut.cutId === cutId);
  if (!target?.finalMediaPath) return cuts.map(cloneStoryboardCut);
  const nextUseFinal = useFinal !== undefined ? useFinal : !target.useFinalMedia;
  const reversed = [...target.versions].reverse();
  const matchingVersion = nextUseFinal
    ? (reversed.find((v) => v.isFinalMedia) ?? target.versions[target.versions.length - 1])
    : (reversed.find((v) => !v.isFinalMedia) ?? target.versions[0]);
  return updateStoryboardCut(cuts, cutId, {
    useFinalMedia: nextUseFinal,
    activeVersionId: matchingVersion?.versionId ?? target.activeVersionId,
  });
}

export function clearCutFinalMedia(cuts: readonly StoryboardCut[], cutId: string): StoryboardCut[] {
  const target = cuts.find((cut) => cut.cutId === cutId);
  const fallbackRough =
    (target ? [...target.versions].reverse().find((v) => !v.isFinalMedia) : undefined) ??
    target?.versions[0] ??
    null;
  return updateStoryboardCut(cuts, cutId, {
    finalMediaPath: null,
    finalMediaName: null,
    finalMediaAssetId: null,
    useFinalMedia: false,
    activeVersionId: fallbackRough?.versionId ?? target?.activeVersionId,
  });
}

export function resolveCutActiveVisual(cut: StoryboardCut): StoryboardActiveVisual {
  const activeVersion = resolveActiveCutVersion(cut);
  if (cut.useFinalMedia && cut.finalMediaPath) {
    if (activeVersion?.isFinalMedia) {
      return {
        url: activeVersion.mediaUrl,
        label: activeVersion.mediaName || cut.finalMediaName || "本番素材",
        isFinalMedia: true,
      };
    }
    return {
      url: cut.finalMediaPath,
      label: cut.finalMediaName || "本番素材",
      isFinalMedia: true,
    };
  }
  if (activeVersion && !activeVersion.isFinalMedia) {
    return {
      url: activeVersion.mediaUrl,
      label: activeVersion.mediaName || `${cut.cutCode} ${activeVersion.versionLabel}`,
      isFinalMedia: false,
    };
  }
  return {
    url: cut.roughBoardUrl,
    label: cut.roughBoardName || `${cut.cutCode} 仮絵`,
    isFinalMedia: false,
  };
}

export function computeStoryboardTimelineLayout(
  cuts: readonly StoryboardCut[],
): StoryboardTimelineLayout {
  let cursorMs = 0;
  const entries: StoryboardCutLayoutEntry[] = [];
  for (let index = 0; index < cuts.length; index += 1) {
    const cut = cuts[index];
    const durationMs = clampStoryboardDurationMs(cut.durationMs);
    const startMs = cursorMs;
    const endMs = startMs + durationMs;
    entries.push({
      cut,
      index,
      startMs,
      endMs,
      durationMs,
    });
    cursorMs = endMs;
  }
  return {
    entries,
    totalDurationMs: cursorMs,
    cutCount: entries.length,
  };
}

export function evaluateAnimaticAtTime(
  cuts: readonly StoryboardCut[],
  timeMs: number,
): StoryboardAnimaticFrame {
  const layout = computeStoryboardTimelineLayout(cuts);
  if (layout.entries.length === 0 || layout.totalDurationMs <= 0) {
    return {
      timeMs: 0,
      totalDurationMs: 0,
      activeEntry: null,
      localTimeMs: 0,
      progressRatio: 0,
      activeVisualUrl: "",
      activeVisualLabel: "",
      isFinalMedia: false,
    };
  }

  const clampedTimeMs = Math.max(
    0,
    Math.min(layout.totalDurationMs, Number.isFinite(timeMs) ? Math.round(timeMs) : 0),
  );

  let activeEntry = layout.entries[layout.entries.length - 1];
  for (const entry of layout.entries) {
    if (clampedTimeMs >= entry.startMs && clampedTimeMs < entry.endMs) {
      activeEntry = entry;
      break;
    }
  }

  const visual = resolveCutActiveVisual(activeEntry.cut);
  const localTimeMs = Math.max(
    0,
    Math.min(activeEntry.durationMs, clampedTimeMs - activeEntry.startMs),
  );

  return {
    timeMs: clampedTimeMs,
    totalDurationMs: layout.totalDurationMs,
    activeEntry,
    localTimeMs,
    progressRatio: layout.totalDurationMs > 0 ? clampedTimeMs / layout.totalDurationMs : 0,
    activeVisualUrl: visual.url,
    activeVisualLabel: visual.label,
    isFinalMedia: visual.isFinalMedia,
  };
}

export function getStoryboardClipId(cutId: string): string {
  return `${STORYBOARD_TIMELINE_CLIP_PREFIX}${cutId}`;
}

export function getStoryboardSubtitleCueId(cutId: string): string {
  return `${STORYBOARD_TIMELINE_SUBTITLE_PREFIX}${cutId}`;
}

export function getStoryboardAudioClipId(cutId: string): string {
  return `${STORYBOARD_TIMELINE_AUDIO_PREFIX}${cutId}`;
}

function isManagedStoryboardClip(clip: TimelineClipDto_Serialize, knownIds: Set<string>): boolean {
  return (
    clip.id.startsWith(STORYBOARD_TIMELINE_CLIP_PREFIX) ||
    clip.id.startsWith(STORYBOARD_TIMELINE_AUDIO_PREFIX) ||
    knownIds.has(clip.id)
  );
}

function isManagedStoryboardSubtitle(cue: SubtitleCueDto, knownIds: Set<string>): boolean {
  return cue.id.startsWith(STORYBOARD_TIMELINE_SUBTITLE_PREFIX) || knownIds.has(cue.id);
}

export function buildStoryboardSourcePath(cut: StoryboardCut): {
  sourcePath: string;
  displayUrl: string;
  isFinalMedia: boolean;
  versionLabel: string;
} {
  const visual = resolveCutActiveVisual(cut);
  const activeVersion = resolveActiveCutVersion(cut);
  const versionLabel = activeVersion?.versionLabel ?? "v1";
  const versionSourcePath = activeVersion?.sourcePath?.trim();
  if (
    versionSourcePath &&
    !versionSourcePath.startsWith("data:") &&
    !versionSourcePath.startsWith("blob:")
  ) {
    return {
      sourcePath: versionSourcePath,
      displayUrl: visual.url,
      isFinalMedia: visual.isFinalMedia,
      versionLabel,
    };
  }
  if (visual.isFinalMedia && !visual.url.startsWith("data:") && !visual.url.startsWith("blob:")) {
    return {
      sourcePath: visual.url,
      displayUrl: visual.url,
      isFinalMedia: true,
      versionLabel,
    };
  }
  const safeCode = cut.cutCode.replace(/[^a-zA-Z0-9_-]/g, "_") || cut.cutId;
  const safeVer = versionLabel.replace(/[^a-zA-Z0-9_-]/g, "_") || "v1";
  const suffix = visual.isFinalMedia ? "final" : "rough";
  const ext = visual.url.startsWith("data:image/svg+xml") ? "svg" : "png";
  return {
    sourcePath: `local://storyboard_${safeCode}_${cut.cutId}_${safeVer}_${suffix}.${ext}`,
    displayUrl: visual.url,
    isFinalMedia: visual.isFinalMedia,
    versionLabel,
  };
}

/**
 * Pure diff planner for idempotent Storyboard -> Main Timeline synchronization.
 * Repeated syncs after reordering, duration edits, or rough->final media swaps
 * remove previously synced storyboard clips/cues first and never duplicate cuts.
 */
export function planStoryboardTimelineSync(
  cuts: readonly StoryboardCut[],
  currentTimeline: TimelineSnapshotDto_Serialize | null,
): StoryboardTimelineSyncPlan {
  const layout = computeStoryboardTimelineLayout(cuts);
  const knownClipIds = new Set<string>();
  const knownSubtitleIds = new Set<string>();
  for (const cut of cuts) {
    if (cut.linkedTimelineClipId) knownClipIds.add(cut.linkedTimelineClipId);
    if (cut.linkedAudioClipId) knownClipIds.add(cut.linkedAudioClipId);
    if (cut.linkedSubtitleCueId) knownSubtitleIds.add(cut.linkedSubtitleCueId);
    knownClipIds.add(getStoryboardClipId(cut.cutId));
    knownClipIds.add(getStoryboardAudioClipId(cut.cutId));
    knownSubtitleIds.add(getStoryboardSubtitleCueId(cut.cutId));
  }

  const clipIdsToRemove: { trackId: string; clipId: string }[] = [];
  const subtitleCueIdsToRemove: string[] = [];

  if (currentTimeline) {
    for (const track of currentTimeline.tracks) {
      for (const clip of track.clips) {
        if (isManagedStoryboardClip(clip, knownClipIds)) {
          clipIdsToRemove.push({ trackId: track.id, clipId: clip.id });
        }
      }
      if (track.kind === "subtitle") {
        for (const cue of track.subtitleCues) {
          if (isManagedStoryboardSubtitle(cue, knownSubtitleIds)) {
            subtitleCueIdsToRemove.push(cue.id);
          }
        }
      }
    }
  }

  const videoClipsToPlace: StoryboardTimelineSyncClipPlan[] = [];
  const subtitleCuesToUpsert: StoryboardTimelineSyncSubtitlePlan[] = [];
  const audioClipsToPlace: StoryboardTimelineSyncAudioPlan[] = [];

  for (const entry of layout.entries) {
    const { cut, startMs, endMs, durationMs } = entry;
    const source = buildStoryboardSourcePath(cut);
    const clipId = getStoryboardClipId(cut.cutId);
    const modeTag = source.isFinalMedia ? "本番" : "仮絵";
    videoClipsToPlace.push({
      cutId: cut.cutId,
      cutCode: cut.cutCode,
      clipId,
      name: `${cut.cutCode} ${cut.title} [${source.versionLabel}/${modeTag}]`,
      sourcePath: source.sourcePath,
      displayUrl: source.displayUrl,
      isFinalMedia: source.isFinalMedia,
      startMs,
      durationMs,
    });

    const trimmedDialogue = cut.dialogue.trim();
    if (trimmedDialogue) {
      subtitleCuesToUpsert.push({
        cutId: cut.cutId,
        cueId: getStoryboardSubtitleCueId(cut.cutId),
        text: trimmedDialogue,
        startMs,
        endMs,
      });
    }

    const audioSource = cut.audioAttachment?.sourcePath?.trim();
    if (cut.audioAttachment && audioSource) {
      const offsetMs = Math.max(0, Math.min(durationMs - 100, cut.audioAttachment.offsetMs || 0));
      audioClipsToPlace.push({
        cutId: cut.cutId,
        clipId: getStoryboardAudioClipId(cut.cutId),
        name: `${cut.cutCode} ${cut.audioAttachment.label}`,
        sourcePath: audioSource,
        startMs: startMs + offsetMs,
        durationMs: Math.max(MIN_STORYBOARD_CUT_DURATION_MS, durationMs - offsetMs),
      });
    }
  }

  return {
    clipIdsToRemove,
    subtitleCueIdsToRemove,
    videoClipsToPlace,
    subtitleCuesToUpsert,
    audioClipsToPlace,
    totalDurationMs: layout.totalDurationMs,
  };
}

function normalizeStoryContext(raw: unknown): StoryboardStoryContext | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const charactersRaw = Array.isArray(obj.characters) ? obj.characters : [];
  const characters: StoryboardCharacterAppearance[] = charactersRaw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, idx) => ({
      id: typeof item.id === "string" && item.id.trim() ? item.id : `char_${idx + 1}`,
      name: typeof item.name === "string" ? item.name : "",
      costume: typeof item.costume === "string" ? item.costume : "",
      stateNote: typeof item.stateNote === "string" ? item.stateNote : undefined,
    }));

  return {
    scriptSceneId: typeof obj.scriptSceneId === "string" ? obj.scriptSceneId : "",
    scriptSceneLabel: typeof obj.scriptSceneLabel === "string" ? obj.scriptSceneLabel : "",
    scriptExcerpt: typeof obj.scriptExcerpt === "string" ? obj.scriptExcerpt : "",
    scriptRevisionNote:
      typeof obj.scriptRevisionNote === "string" ? obj.scriptRevisionNote : undefined,
    storyTimeLabel: typeof obj.storyTimeLabel === "string" ? obj.storyTimeLabel : "",
    isFlashback: Boolean(obj.isFlashback),
    location: typeof obj.location === "string" ? obj.location : "",
    characters,
    continuityException:
      typeof obj.continuityException === "string" ? obj.continuityException : undefined,
  };
}

export function normalizeStoryboardDocument(raw: unknown): StoryboardDocumentSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.cuts)) return null;

  const cuts: StoryboardCut[] = [];
  const seenIds = new Set<string>();
  for (let idx = 0; idx < obj.cuts.length; idx += 1) {
    const item = obj.cuts[idx];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawId =
      typeof rec.cutId === "string" && rec.cutId.trim() ? rec.cutId.trim() : `cut_restored_${idx}`;
    if (seenIds.has(rawId)) continue;
    seenIds.add(rawId);

    const cutCode =
      typeof rec.cutCode === "string" && rec.cutCode.trim()
        ? rec.cutCode.trim()
        : `C-${String(idx + 1).padStart(3, "0")}`;
    const title = typeof rec.title === "string" ? rec.title : `カット ${cutCode}`;
    const roughBoardUrl =
      typeof rec.roughBoardUrl === "string" && rec.roughBoardUrl.trim()
        ? rec.roughBoardUrl
        : createRoughBoardPlaceholderDataUrl({ cutCode, title });
    const roughBoardName =
      typeof rec.roughBoardName === "string" && rec.roughBoardName.trim()
        ? rec.roughBoardName
        : `${cutCode}_ラフコンテ.svg`;
    const finalMediaPath =
      typeof rec.finalMediaPath === "string" && rec.finalMediaPath.trim()
        ? rec.finalMediaPath
        : null;
    const audioRaw =
      rec.audioAttachment && typeof rec.audioAttachment === "object"
        ? (rec.audioAttachment as Record<string, unknown>)
        : null;

    const normalizedStoryContext = normalizeStoryContext(rec.storyContext);
    const normalizedUseFinal = Boolean(rec.useFinalMedia && finalMediaPath);
    const versionBundle = normalizeCutVersions(
      rec.versions,
      {
        cutId: rawId,
        cutCode,
        roughBoardUrl,
        roughBoardName,
        finalMediaPath,
        finalMediaName: typeof rec.finalMediaName === "string" ? rec.finalMediaName : null,
        finalMediaAssetId: typeof rec.finalMediaAssetId === "string" ? rec.finalMediaAssetId : null,
        useFinalMedia: normalizedUseFinal,
        storyContext: normalizedStoryContext,
      },
      normalizeStoryContext,
    );
    const activeVersionId =
      typeof rec.activeVersionId === "string" &&
      versionBundle.versions.some((v) => v.versionId === rec.activeVersionId)
        ? rec.activeVersionId
        : versionBundle.activeVersionId;
    const approvedVersionId =
      typeof rec.approvedVersionId === "string" &&
      versionBundle.versions.some((v) => v.versionId === rec.approvedVersionId)
        ? rec.approvedVersionId
        : rec.approvedVersionId === null
          ? null
          : versionBundle.approvedVersionId;

    cuts.push({
      cutId: rawId,
      cutCode,
      title,
      durationMs: clampStoryboardDurationMs(
        typeof rec.durationMs === "number" ? rec.durationMs : DEFAULT_STORYBOARD_CUT_DURATION_MS,
      ),
      roughBoardUrl,
      roughBoardName,
      finalMediaPath,
      finalMediaName: typeof rec.finalMediaName === "string" ? rec.finalMediaName : null,
      finalMediaAssetId: typeof rec.finalMediaAssetId === "string" ? rec.finalMediaAssetId : null,
      useFinalMedia: normalizedUseFinal,
      dialogue: typeof rec.dialogue === "string" ? rec.dialogue : "",
      directionNotes: typeof rec.directionNotes === "string" ? rec.directionNotes : "",
      audioAttachment: audioRaw
        ? {
            label: typeof audioRaw.label === "string" ? audioRaw.label : "仮音声",
            assetId: typeof audioRaw.assetId === "string" ? audioRaw.assetId : undefined,
            sourcePath: typeof audioRaw.sourcePath === "string" ? audioRaw.sourcePath : undefined,
            offsetMs:
              typeof audioRaw.offsetMs === "number" && Number.isFinite(audioRaw.offsetMs)
                ? Math.max(0, Math.round(audioRaw.offsetMs))
                : 0,
          }
        : null,
      storyContext: normalizedStoryContext,
      scriptLink: normalizeStoryboardScriptLink(rec.scriptLink),
      versions: versionBundle.versions,
      activeVersionId,
      approvedVersionId,
      linkedTimelineClipId:
        typeof rec.linkedTimelineClipId === "string" ? rec.linkedTimelineClipId : undefined,
      linkedSubtitleCueId:
        typeof rec.linkedSubtitleCueId === "string" ? rec.linkedSubtitleCueId : undefined,
      linkedAudioClipId:
        typeof rec.linkedAudioClipId === "string" ? rec.linkedAudioClipId : undefined,
    });
  }

  const selectedCutId =
    typeof obj.selectedCutId === "string" && cuts.some((c) => c.cutId === obj.selectedCutId)
      ? obj.selectedCutId
      : (cuts[0]?.cutId ?? null);

  return {
    version: 1,
    cuts,
    selectedCutId,
    lastSyncedAtIso: typeof obj.lastSyncedAtIso === "string" ? obj.lastSyncedAtIso : null,
    annotations: normalizeCutReviewAnnotations(obj.annotations),
    sharedReferenceMaster: obj.sharedReferenceMaster
      ? normalizeSharedReferenceMaster(obj.sharedReferenceMaster)
      : createDefaultSharedReferenceMaster(),
    scriptDocument:
      obj.scriptDocument !== undefined ? normalizeScriptDocument(obj.scriptDocument) : undefined,
  };
}
