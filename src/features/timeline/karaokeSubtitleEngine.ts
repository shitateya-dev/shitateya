import type {
  SubtitleCueDto,
  SubtitlePositionDto,
  SubtitleStyleDto,
} from "../../generated/bindings";
import { formatVttTimestamp } from "./subtitleFileCodec";

export type KaraokeMode = "off" | "word" | "char" | "sweep";

export type KaraokePresetId =
  "cinema" | "variety" | "sns_short" | "news_ticker" | "mv_karaoke" | "minimal_mono";

export type KaraokeTokenPhase = "passed" | "active" | "upcoming";

export interface KaraokeModeOption {
  readonly id: KaraokeMode;
  readonly label: string;
  readonly description: string;
}

export const KARAOKE_MODE_OPTIONS: readonly KaraokeModeOption[] = [
  {
    id: "off",
    label: "オフ",
    description: "装飾プリセットのみ表示し、時刻連動ハイライトは無効にします",
  },
  {
    id: "word",
    label: "語句ハイライト",
    description: "日本語の文節・英語の単語ごとに強調色と背景帯を切り替えます",
  },
  {
    id: "char",
    label: "文字ごと進行",
    description: "1文字ずつ細かく進行させ、歌やテンポの速い語りに合わせます",
  },
  {
    id: "sweep",
    label: "左から塗りつぶし",
    description: "再生位置に合わせて左から右へ滑らかに色を塗りつぶします",
  },
];

export interface SubtitleBroadcastStylePreset {
  readonly id: KaraokePresetId;
  readonly name: string;
  readonly shortLabel: string;
  readonly category: string;
  readonly description: string;
  readonly fontFamily: string;
  readonly fontWeight: number;
  readonly fontSize: number;
  readonly textColor: string;
  readonly outlineColor: string;
  readonly outlineWidth: number;
  readonly boxBackground: string;
  readonly boxBackgroundOpacity: number;
  readonly boxBorderColor: string | null;
  readonly boxBorderRadiusPx: number;
  readonly activeHighlightColor: string;
  readonly activePillColor: string;
  readonly activePillOpacity: number;
  readonly activeScale: number;
  readonly activeGlowColor: string | null;
  readonly passedColor: string;
  readonly unreachedOpacity: number;
  readonly letterSpacingEm: number;
  readonly position: SubtitlePositionDto;
  readonly karaokeMode: KaraokeMode;
  readonly sampleText: string;
}

export interface KaraokeSubtitleConfig {
  readonly presetId: KaraokePresetId | null;
  readonly karaokeMode: KaraokeMode;
  readonly activeHighlightColor: string;
  readonly activePillColor: string;
  readonly activePillOpacity: number;
  readonly activeScale: number;
  readonly activeGlowColor: string | null;
  readonly passedColor: string;
  readonly unreachedOpacity: number;
  readonly fontWeight: number;
  readonly letterSpacingEm: number;
  readonly boxBorderColor: string | null;
  readonly boxBorderRadiusPx: number;
  readonly customTokenWeights?: readonly number[];
}

export interface KaraokeToken {
  readonly index: number;
  readonly text: string;
  readonly lineIndex: number;
  readonly leadingSpace: boolean;
  readonly weight: number;
  readonly startMs: number;
  readonly endMs: number;
}

export interface EvaluatedKaraokeToken {
  readonly token: KaraokeToken;
  readonly phase: KaraokeTokenPhase;
  readonly progress: number;
}

export interface KaraokeLineEvaluation {
  readonly lineIndex: number;
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly sweepProgress: number;
  readonly tokens: readonly EvaluatedKaraokeToken[];
}

export interface KaraokeCueEvaluation {
  readonly cueId: string;
  readonly mode: KaraokeMode;
  readonly isWithinCue: boolean;
  readonly cueProgress: number;
  readonly activeTokenIndex: number;
  readonly displayText: string;
  readonly tokens: readonly EvaluatedKaraokeToken[];
  readonly lines: readonly KaraokeLineEvaluation[];
}

export const KARAOKE_STYLE_PRESETS: readonly SubtitleBroadcastStylePreset[] = [
  {
    id: "cinema",
    name: "シネマ字幕",
    shortLabel: "シネマ",
    category: "映画",
    description: "明朝体と広めの字間で映画・ドキュメンタリーに馴染む上品な字幕",
    fontFamily: "Noto Serif JP",
    fontWeight: 500,
    fontSize: 38,
    textColor: "#f7f4eb",
    outlineColor: "#0a0c10",
    outlineWidth: 1.5,
    boxBackground: "#090b10",
    boxBackgroundOpacity: 0.28,
    boxBorderColor: null,
    boxBorderRadiusPx: 2,
    activeHighlightColor: "#ffe39c",
    activePillColor: "#000000",
    activePillOpacity: 0,
    activeScale: 1,
    activeGlowColor: "#ffe39c",
    passedColor: "#f7f4eb",
    unreachedOpacity: 0.72,
    letterSpacingEm: 0.08,
    position: "bottom",
    karaokeMode: "off",
    sampleText: "静かな夜に光が差し込む",
  },
  {
    id: "variety",
    name: "バラエティ強調",
    shortLabel: "バラエティ",
    category: "番組",
    description: "太字ゴシックと鮮烈な黄色ハイライト＋赤帯でツッコミや強調を目立たせる",
    fontFamily: "Noto Sans JP",
    fontWeight: 900,
    fontSize: 54,
    textColor: "#ffffff",
    outlineColor: "#1a0b08",
    outlineWidth: 5.5,
    boxBackground: "#140908",
    boxBackgroundOpacity: 0.35,
    boxBorderColor: "#ff5c39",
    boxBorderRadiusPx: 6,
    activeHighlightColor: "#ffe436",
    activePillColor: "#b91c1c",
    activePillOpacity: 0.92,
    activeScale: 1.08,
    activeGlowColor: "#ff8c24",
    passedColor: "#fff4b8",
    unreachedOpacity: 0.85,
    letterSpacingEm: 0.02,
    position: "bottom",
    karaokeMode: "word",
    sampleText: "ここが最大の注目ポイント！",
  },
  {
    id: "sns_short",
    name: "SNSショート縦型",
    shortLabel: "SNS縦型",
    category: "縦動画",
    description: "9:16 縦動画の視認性を高める極太縁取りと蛍光ピル帯の高速語句強調",
    fontFamily: "Hiragino Kaku Gothic ProN",
    fontWeight: 800,
    fontSize: 58,
    textColor: "#ffffff",
    outlineColor: "#090b12",
    outlineWidth: 6,
    boxBackground: "#090b12",
    boxBackgroundOpacity: 0.22,
    boxBorderColor: null,
    boxBorderRadiusPx: 8,
    activeHighlightColor: "#111318",
    activePillColor: "#a3ff12",
    activePillOpacity: 0.96,
    activeScale: 1.09,
    activeGlowColor: "#a3ff12",
    passedColor: "#ffffff",
    unreachedOpacity: 0.76,
    letterSpacingEm: 0.01,
    position: "center",
    karaokeMode: "word",
    sampleText: "3秒で伝わる縦型テンポ字幕",
  },
  {
    id: "news_ticker",
    name: "ニュース速報帯",
    shortLabel: "速報帯",
    category: "報道",
    description: "深紺の放送帯と赤い縁ラインで情報・解説を引き締める報道テロップ",
    fontFamily: "Noto Sans JP",
    fontWeight: 700,
    fontSize: 40,
    textColor: "#f3f7ff",
    outlineColor: "#0a1224",
    outlineWidth: 1.5,
    boxBackground: "#0c1d3d",
    boxBackgroundOpacity: 0.92,
    boxBorderColor: "#e53935",
    boxBorderRadiusPx: 2,
    activeHighlightColor: "#ffd54f",
    activePillColor: "#1a3c78",
    activePillOpacity: 0.8,
    activeScale: 1,
    activeGlowColor: null,
    passedColor: "#ffffff",
    unreachedOpacity: 0.72,
    letterSpacingEm: 0.04,
    position: "bottom",
    karaokeMode: "sweep",
    sampleText: "速報｜最新アップデートの要点",
  },
  {
    id: "mv_karaoke",
    name: "MVカラオケ歌詞",
    shortLabel: "MV歌詞",
    category: "音楽",
    description: "歌声に合わせて左から発光色で塗りつぶすミュージックビデオ向け歌詞演出",
    fontFamily: "Noto Sans JP",
    fontWeight: 800,
    fontSize: 48,
    textColor: "#e8eefc",
    outlineColor: "#140f2d",
    outlineWidth: 3.5,
    boxBackground: "#0d0b1e",
    boxBackgroundOpacity: 0.36,
    boxBorderColor: "#38bdf8",
    boxBorderRadiusPx: 6,
    activeHighlightColor: "#ff5ec4",
    activePillColor: "#311b69",
    activePillOpacity: 0.65,
    activeScale: 1.04,
    activeGlowColor: "#38bdf8",
    passedColor: "#7ce8ff",
    unreachedOpacity: 0.58,
    letterSpacingEm: 0.06,
    position: "bottom",
    karaokeMode: "sweep",
    sampleText: "今夜|この街で|歌おう",
  },
  {
    id: "minimal_mono",
    name: "モノクロミニマル",
    shortLabel: "ミニマル",
    category: "洗練",
    description: "装飾を削ぎ落とした白黒コントラストで1文字ずつ静かに浮かび上がる字幕",
    fontFamily: "Yu Gothic",
    fontWeight: 600,
    fontSize: 36,
    textColor: "#e5e7eb",
    outlineColor: "#0b0c0e",
    outlineWidth: 1,
    boxBackground: "#111215",
    boxBackgroundOpacity: 0.68,
    boxBorderColor: "#525866",
    boxBorderRadiusPx: 3,
    activeHighlightColor: "#ffffff",
    activePillColor: "#ffffff",
    activePillOpacity: 0.16,
    activeScale: 1.02,
    activeGlowColor: null,
    passedColor: "#ffffff",
    unreachedOpacity: 0.42,
    letterSpacingEm: 0.1,
    position: "bottom",
    karaokeMode: "char",
    sampleText: "余白と静けさで言葉を届ける",
  },
];

export const DEFAULT_KARAOKE_SUBTITLE_CONFIG: KaraokeSubtitleConfig = Object.freeze({
  presetId: null,
  karaokeMode: "off",
  activeHighlightColor: "#ffe436",
  activePillColor: "#2563eb",
  activePillOpacity: 0.85,
  activeScale: 1.05,
  activeGlowColor: null,
  passedColor: "#ffffff",
  unreachedOpacity: 0.62,
  fontWeight: 600,
  letterSpacingEm: 0,
  boxBorderColor: null,
  boxBorderRadiusPx: 3,
});

const PRESET_BY_ID = new Map<KaraokePresetId, SubtitleBroadcastStylePreset>(
  KARAOKE_STYLE_PRESETS.map((preset) => [preset.id, preset]),
);

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function sanitizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

export function isKaraokeMode(value: unknown): value is KaraokeMode {
  return value === "off" || value === "word" || value === "char" || value === "sweep";
}

export function isKaraokePresetId(value: unknown): value is KaraokePresetId {
  return typeof value === "string" && PRESET_BY_ID.has(value as KaraokePresetId);
}

export function getKaraokeStylePreset(
  presetId: KaraokePresetId | null | undefined,
): SubtitleBroadcastStylePreset | null {
  if (!presetId) return null;
  return PRESET_BY_ID.get(presetId) ?? null;
}

export function createDefaultKaraokeSubtitleConfig(): KaraokeSubtitleConfig {
  return { ...DEFAULT_KARAOKE_SUBTITLE_CONFIG };
}

export function buildKaraokeConfigFromPreset(presetId: KaraokePresetId): KaraokeSubtitleConfig {
  const preset = PRESET_BY_ID.get(presetId);
  if (!preset) return createDefaultKaraokeSubtitleConfig();
  return {
    presetId: preset.id,
    karaokeMode: preset.karaokeMode,
    activeHighlightColor: preset.activeHighlightColor,
    activePillColor: preset.activePillColor,
    activePillOpacity: preset.activePillOpacity,
    activeScale: preset.activeScale,
    activeGlowColor: preset.activeGlowColor,
    passedColor: preset.passedColor,
    unreachedOpacity: preset.unreachedOpacity,
    fontWeight: preset.fontWeight,
    letterSpacingEm: preset.letterSpacingEm,
    boxBorderColor: preset.boxBorderColor,
    boxBorderRadiusPx: preset.boxBorderRadiusPx,
  };
}

export function presetToSubtitleStylePatch(
  presetId: KaraokePresetId,
): Partial<SubtitleStyleDto> | null {
  const preset = PRESET_BY_ID.get(presetId);
  if (!preset) return null;
  return {
    fontFamily: preset.fontFamily,
    fontSize: preset.fontSize,
    colorHex: preset.textColor,
    outlineColorHex: preset.outlineColor,
    outlineWidth: preset.outlineWidth,
    backgroundHex: preset.boxBackground,
    backgroundOpacity: preset.boxBackgroundOpacity,
    position: preset.position,
  };
}

export function normalizeKaraokeSubtitleConfig(
  raw: Partial<KaraokeSubtitleConfig> | null | undefined,
): KaraokeSubtitleConfig {
  if (!raw || typeof raw !== "object") {
    return createDefaultKaraokeSubtitleConfig();
  }
  const presetId = isKaraokePresetId(raw.presetId) ? raw.presetId : null;
  const base = presetId ? buildKaraokeConfigFromPreset(presetId) : DEFAULT_KARAOKE_SUBTITLE_CONFIG;

  const customTokenWeights =
    Array.isArray(raw.customTokenWeights) && raw.customTokenWeights.length > 0
      ? raw.customTokenWeights
          .map((item) => clampNumber(Number(item), 0.1, 20, 1))
          .filter((n) => Number.isFinite(n))
      : undefined;

  return {
    presetId,
    karaokeMode: isKaraokeMode(raw.karaokeMode) ? raw.karaokeMode : base.karaokeMode,
    activeHighlightColor: sanitizeHexColor(raw.activeHighlightColor, base.activeHighlightColor),
    activePillColor: sanitizeHexColor(raw.activePillColor, base.activePillColor),
    activePillOpacity: clampNumber(
      raw.activePillOpacity ?? base.activePillOpacity,
      0,
      1,
      base.activePillOpacity,
    ),
    activeScale: clampNumber(raw.activeScale ?? base.activeScale, 1, 1.25, base.activeScale),
    activeGlowColor:
      raw.activeGlowColor === null
        ? null
        : raw.activeGlowColor === undefined
          ? base.activeGlowColor
          : sanitizeHexColor(raw.activeGlowColor, base.activeHighlightColor),
    passedColor: sanitizeHexColor(raw.passedColor, base.passedColor),
    unreachedOpacity: clampNumber(
      raw.unreachedOpacity ?? base.unreachedOpacity,
      0.2,
      1,
      base.unreachedOpacity,
    ),
    fontWeight: Math.round(
      clampNumber(raw.fontWeight ?? base.fontWeight, 400, 900, base.fontWeight),
    ),
    letterSpacingEm: Number(
      clampNumber(
        raw.letterSpacingEm ?? base.letterSpacingEm,
        -0.02,
        0.3,
        base.letterSpacingEm,
      ).toFixed(3),
    ),
    boxBorderColor:
      raw.boxBorderColor === null
        ? null
        : raw.boxBorderColor === undefined
          ? base.boxBorderColor
          : sanitizeHexColor(raw.boxBorderColor, base.activeHighlightColor),
    boxBorderRadiusPx: Math.round(
      clampNumber(raw.boxBorderRadiusPx ?? base.boxBorderRadiusPx, 0, 20, base.boxBorderRadiusPx),
    ),
    ...(customTokenWeights ? { customTokenWeights } : {}),
  };
}

export function isKaraokeSubtitleConfigActive(
  config: KaraokeSubtitleConfig | null | undefined,
): boolean {
  if (!config) return false;
  return config.karaokeMode !== "off" || config.presetId !== null;
}

export function stripKaraokeDelimiters(text: string): string {
  return text.replace(/\|/g, "");
}

type CharScriptClass =
  "space" | "punctuation" | "kanji" | "hiragana" | "katakana" | "latin" | "other";

const PUNCTUATION_RE = /^[、。，．！？!?・…「」『』（）()【】［］[\]—―〜~,:;]+$/;
const KANJI_RE = /^[\u4E00-\u9FFF\u3400-\u4DBF々〆ヵヶ]$/;
const HIRAGANA_RE = /^[\u3040-\u309F]$/;
const KATAKANA_RE = /^[\u30A0-\u30FFー]$/;
const LATIN_WORD_RE = /^[A-Za-z0-9'’-]+$/;

function classifyGrapheme(ch: string): CharScriptClass {
  if (/^\s+$/.test(ch)) return "space";
  if (PUNCTUATION_RE.test(ch)) return "punctuation";
  if (KANJI_RE.test(ch)) return "kanji";
  if (HIRAGANA_RE.test(ch)) return "hiragana";
  if (KATAKANA_RE.test(ch)) return "katakana";
  if (LATIN_WORD_RE.test(ch)) return "latin";
  return "other";
}

function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    try {
      const SegmenterCtor = Intl.Segmenter as new (
        locales?: string | string[],
        options?: { granularity?: "grapheme" | "word" | "sentence" },
      ) => { segment(input: string): Iterable<{ segment: string }> };
      const segmenter = new SegmenterCtor("ja", { granularity: "grapheme" });
      const out: string[] = [];
      for (const item of segmenter.segment(text)) {
        out.push(item.segment);
      }
      return out;
    } catch {
      // Fall through to code-point iteration
    }
  }
  return Array.from(text);
}

interface RawTokenDraft {
  readonly text: string;
  readonly lineIndex: number;
  readonly leadingSpace: boolean;
}

function tokenizeLineWordMode(line: string, lineIndex: number): RawTokenDraft[] {
  if (!line.trim()) return [];

  // Explicit `|` custom delimiter takes priority so creators can control exact JP lyric phrasing
  if (line.includes("|")) {
    const out: RawTokenDraft[] = [];
    const parts = line.split("|");
    for (let i = 0; i < parts.length; i += 1) {
      const rawPart = parts[i];
      const hasLeadingWhitespace = /^\s/.test(rawPart);
      const trimmed = rawPart.trim();
      if (!trimmed) continue;
      out.push({
        text: trimmed,
        lineIndex,
        leadingSpace: out.length > 0 && hasLeadingWhitespace,
      });
    }
    return out;
  }

  const graphemes = splitGraphemes(line);
  const out: RawTokenDraft[] = [];
  let buffer = "";
  let prevClass: CharScriptClass | null = null;
  let pendingSpace = false;

  const flush = () => {
    if (!buffer) return;
    out.push({
      text: buffer,
      lineIndex,
      leadingSpace: out.length > 0 && pendingSpace,
    });
    buffer = "";
    prevClass = null;
    pendingSpace = false;
  };

  for (const ch of graphemes) {
    const cls = classifyGrapheme(ch);

    if (cls === "space") {
      flush();
      pendingSpace = true;
      continue;
    }

    if (cls === "punctuation") {
      // Opening brackets start a new token; closing/sentence punctuation attaches to preceding token then splits
      const isOpeningBracket = /^[「『（(【［[]$/.test(ch);
      if (isOpeningBracket) {
        flush();
        buffer = ch;
        prevClass = "punctuation";
      } else {
        buffer += ch;
        flush();
      }
      continue;
    }

    if (!buffer) {
      buffer = ch;
      prevClass = cls;
      continue;
    }

    // Keep natural JP bunsetsu: Kanji -> Hiragana (okurigana / particles) stays attached,
    // while Hiragana -> Kanji/Katakana/Latin, Katakana -> Kanji/Latin, or Latin <-> CJK starts a new token.
    let shouldBreak = false;
    if (prevClass === "punctuation") {
      shouldBreak = false;
    } else if (prevClass === cls) {
      shouldBreak = false;
    } else if (prevClass === "kanji" && cls === "hiragana") {
      shouldBreak = false;
    } else if (prevClass === "katakana" && cls === "hiragana") {
      shouldBreak = false;
    } else {
      shouldBreak = true;
    }

    if (shouldBreak) {
      flush();
      buffer = ch;
      prevClass = cls;
    } else {
      buffer += ch;
      prevClass = cls;
    }
  }

  flush();
  return out;
}

function tokenizeLineCharMode(line: string, lineIndex: number): RawTokenDraft[] {
  const cleaned = stripKaraokeDelimiters(line);
  if (!cleaned.trim()) return [];
  const graphemes = splitGraphemes(cleaned);
  const out: RawTokenDraft[] = [];
  let pendingSpace = false;

  for (const ch of graphemes) {
    if (/^\s+$/.test(ch)) {
      pendingSpace = true;
      continue;
    }
    out.push({
      text: ch,
      lineIndex,
      leadingSpace: out.length > 0 && pendingSpace,
    });
    pendingSpace = false;
  }
  return out;
}

/**
 * Splits a subtitle string into karaoke tokens for the requested mode.
 * Supports Japanese bunsetsu/script-boundary splitting, English whitespace words,
 * explicit `|` custom phrase delimiters, and per-grapheme `char` stepping.
 */
export function tokenizeSubtitleForKaraoke(
  text: string,
  mode: KaraokeMode,
  options?: {
    readonly startMs?: number;
    readonly endMs?: number;
    readonly customTokenWeights?: readonly number[];
  },
): KaraokeToken[] {
  const normalizedText = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawLines = normalizedText.split("\n");
  const drafts: RawTokenDraft[] = [];

  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex += 1) {
    const line = rawLines[lineIndex];
    if (mode === "char") {
      drafts.push(...tokenizeLineCharMode(line, lineIndex));
    } else {
      drafts.push(...tokenizeLineWordMode(line, lineIndex));
    }
  }

  if (drafts.length === 0) return [];

  const startMs = Math.max(0, Math.round(options?.startMs ?? 0));
  const rawEndMs = options?.endMs ?? startMs + 1000;
  const endMs = Math.max(startMs + 1, Math.round(rawEndMs));
  const totalDurationMs = endMs - startMs;

  const customWeights = options?.customTokenWeights;
  const weights = drafts.map((draft, idx) => {
    const override = customWeights?.[idx];
    if (typeof override === "number" && Number.isFinite(override) && override > 0) {
      return override;
    }
    // Weight proportionally to visible grapheme count (punctuation weighs slightly less)
    const graphemes = splitGraphemes(draft.text);
    const weight = graphemes.reduce((sum, ch) => sum + (PUNCTUATION_RE.test(ch) ? 0.45 : 1), 0);
    return Math.max(0.5, weight);
  });

  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || drafts.length;
  let cursorWeight = 0;

  return drafts.map((draft, index) => {
    const tokenStartMs =
      index === 0 ? startMs : Math.round(startMs + (cursorWeight / totalWeight) * totalDurationMs);
    cursorWeight += weights[index];
    const tokenEndMs =
      index === drafts.length - 1
        ? endMs
        : Math.max(
            tokenStartMs + 1,
            Math.round(startMs + (cursorWeight / totalWeight) * totalDurationMs),
          );

    return {
      index,
      text: draft.text,
      lineIndex: draft.lineIndex,
      leadingSpace: draft.leadingSpace,
      weight: weights[index],
      startMs: tokenStartMs,
      endMs: tokenEndMs,
    };
  });
}

/**
 * Evaluates per-token karaoke state (`passed` / `active` / `upcoming`),
 * active token index, and smooth `0..1` sweep progress at `playheadMs`.
 */
export function evaluateKaraokeCueState(
  cue: Pick<SubtitleCueDto, "id" | "startMs" | "endMs" | "text">,
  playheadMs: number,
  config: KaraokeSubtitleConfig,
): KaraokeCueEvaluation {
  const safeStartMs = Math.max(0, Math.round(cue.startMs));
  const safeEndMs = Math.max(safeStartMs + 1, Math.round(cue.endMs));
  const safePlayheadMs = Number.isFinite(playheadMs) ? playheadMs : safeStartMs;
  const durationMs = safeEndMs - safeStartMs;
  const cueProgress = Math.max(0, Math.min(1, (safePlayheadMs - safeStartMs) / durationMs));
  const isWithinCue = safePlayheadMs >= safeStartMs && safePlayheadMs < safeEndMs;
  const displayText = stripKaraokeDelimiters(cue.text);

  const tokens = tokenizeSubtitleForKaraoke(cue.text, config.karaokeMode, {
    startMs: safeStartMs,
    endMs: safeEndMs,
    customTokenWeights: config.customTokenWeights,
  });

  let activeTokenIndex = -1;
  const evaluatedTokens: EvaluatedKaraokeToken[] = tokens.map((token, idx) => {
    if (safePlayheadMs < safeStartMs) {
      return { token, phase: "upcoming", progress: 0 };
    }
    if (safePlayheadMs >= safeEndMs) {
      return { token, phase: "passed", progress: 1 };
    }

    const isLast = idx === tokens.length - 1;
    if (safePlayheadMs >= token.endMs && !isLast) {
      return { token, phase: "passed", progress: 1 };
    }
    if (safePlayheadMs < token.startMs) {
      return { token, phase: "upcoming", progress: 0 };
    }

    activeTokenIndex = token.index;
    const tokenDuration = Math.max(1, token.endMs - token.startMs);
    const tokenProgress = Math.max(
      0,
      Math.min(1, (safePlayheadMs - token.startMs) / tokenDuration),
    );
    return {
      token,
      phase: "active",
      progress: tokenProgress,
    };
  });

  // Group tokens by line for accurate multi-line karaoke rendering & line-by-line sweep
  const lineMap = new Map<number, EvaluatedKaraokeToken[]>();
  for (const item of evaluatedTokens) {
    const list = lineMap.get(item.token.lineIndex);
    if (list) {
      list.push(item);
    } else {
      lineMap.set(item.token.lineIndex, [item]);
    }
  }

  const lines: KaraokeLineEvaluation[] = Array.from(lineMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([lineIndex, lineTokens]) => {
      const lineStartMs = lineTokens[0]?.token.startMs ?? safeStartMs;
      const lineEndMs = lineTokens[lineTokens.length - 1]?.token.endMs ?? safeEndMs;
      const lineDurationMs = Math.max(1, lineEndMs - lineStartMs);
      const sweepProgress = Math.max(
        0,
        Math.min(1, (safePlayheadMs - lineStartMs) / lineDurationMs),
      );
      const text = lineTokens
        .map((item) => (item.token.leadingSpace ? ` ${item.token.text}` : item.token.text))
        .join("");

      return {
        lineIndex,
        text,
        startMs: lineStartMs,
        endMs: lineEndMs,
        sweepProgress,
        tokens: lineTokens,
      };
    });

  return {
    cueId: cue.id,
    mode: config.karaokeMode,
    isWithinCue,
    cueProgress,
    activeTokenIndex,
    displayText,
    tokens: evaluatedTokens,
    lines,
  };
}

/**
 * Formats a cue with standard WebVTT inline `<HH:MM:SS.mmm>` karaoke timestamp tags.
 */
export function formatKaraokeVttCue(
  cue: Pick<SubtitleCueDto, "startMs" | "endMs" | "text">,
  config: KaraokeSubtitleConfig,
): string {
  const header = `${formatVttTimestamp(cue.startMs)} --> ${formatVttTimestamp(cue.endMs)}`;
  if (config.karaokeMode === "off") {
    return `${header}\n${stripKaraokeDelimiters(cue.text)}`;
  }

  const tokens = tokenizeSubtitleForKaraoke(cue.text, config.karaokeMode, {
    startMs: cue.startMs,
    endMs: cue.endMs,
    customTokenWeights: config.customTokenWeights,
  });

  if (tokens.length === 0) {
    return `${header}\n${stripKaraokeDelimiters(cue.text)}`;
  }

  const lineParts = new Map<number, string[]>();
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const prefix = token.leadingSpace ? " " : "";
    const tag = i === 0 ? "" : `<${formatVttTimestamp(token.startMs)}>`;
    const list = lineParts.get(token.lineIndex);
    const segment = `${prefix}${tag}${token.text}`;
    if (list) {
      list.push(segment);
    } else {
      lineParts.set(token.lineIndex, [segment]);
    }
  }

  const body = Array.from(lineParts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, parts]) => parts.join(""))
    .join("\n");

  return `${header}\n${body}`;
}

function formatAssTimeCentis(ms: number): string {
  const totalCs = Math.max(0, Math.round(ms / 10));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/**
 * Formats an ASS `Dialogue:` line using `{\kf<cs>}` (sweep) or `{\k<cs>}` (step) tags.
 */
export function formatKaraokeAssDialogue(
  cue: Pick<SubtitleCueDto, "startMs" | "endMs" | "text">,
  config: KaraokeSubtitleConfig,
): string {
  const start = formatAssTimeCentis(cue.startMs);
  const end = formatAssTimeCentis(cue.endMs);
  if (config.karaokeMode === "off") {
    return `Dialogue: 0,${start},${end},Default,,0,0,0,,${stripKaraokeDelimiters(cue.text).replace(/\n/g, "\\N")}`;
  }

  const tokens = tokenizeSubtitleForKaraoke(cue.text, config.karaokeMode, {
    startMs: cue.startMs,
    endMs: cue.endMs,
    customTokenWeights: config.customTokenWeights,
  });

  const tagName = config.karaokeMode === "sweep" ? "\\kf" : "\\k";
  const lineParts = new Map<number, string[]>();
  for (const token of tokens) {
    const cs = Math.max(1, Math.round((token.endMs - token.startMs) / 10));
    const prefix = token.leadingSpace ? " " : "";
    const chunk = `{${tagName}${cs}}${prefix}${token.text}`;
    const list = lineParts.get(token.lineIndex);
    if (list) {
      list.push(chunk);
    } else {
      lineParts.set(token.lineIndex, [chunk]);
    }
  }

  const body = Array.from(lineParts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, parts]) => parts.join(""))
    .join("\\N");

  return `Dialogue: 0,${start},${end},Default,,0,0,0,,${body}`;
}

export function hexColorToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  const safeAlpha = Math.max(0, Math.min(1, alpha));
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
  }
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
  }
  return `rgba(0, 0, 0, ${safeAlpha})`;
}

export function buildSubtitleOutlineShadow(
  outlineColorHex: string,
  outlineWidthPx: number,
  glowColorHex?: string | null,
): string | undefined {
  const parts: string[] = [];
  if (outlineWidthPx > 0.1) {
    const w = Math.min(6, Math.max(0.75, outlineWidthPx));
    parts.push(
      `${w}px 0 0 ${outlineColorHex}`,
      `${-w}px 0 0 ${outlineColorHex}`,
      `0 ${w}px 0 ${outlineColorHex}`,
      `0 ${-w}px 0 ${outlineColorHex}`,
      `${w}px ${w}px 0 ${outlineColorHex}`,
      `${-w}px ${w}px 0 ${outlineColorHex}`,
      `${w}px ${-w}px 0 ${outlineColorHex}`,
      `${-w}px ${-w}px 0 ${outlineColorHex}`,
    );
  }
  if (glowColorHex) {
    parts.push(`0 0 10px ${hexColorToRgba(glowColorHex, 0.72)}`);
  }
  return parts.length > 0 ? parts.join(", ") : undefined;
}
