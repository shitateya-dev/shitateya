/**
 * Pure multilingual auto-lipsync phoneme timeline, anti-chatter merging,
 * secondary expression rig (blink / brow / head nod), quality audit,
 * hardened JSON/CSV/Markdown/SVG exporters, and strict non-recursive JSON scanner
 * (Issue #1375).
 *
 * Local frontend-only deterministic simulation (no real audio recognition or network I/O).
 */

export const EXPRESSION_LIPSYNC_SIMULATION_NOTICE =
  "ローカル音素リップシンク・副次表情シミュレーション（実音声波形の自動認識・外部送信なし）";

export const EXPRESSION_LIPSYNC_PACK_FORMAT = "shitateya.auto-expression-lipsync";
export const EXPRESSION_LIPSYNC_PACK_VERSION = 1;

export const EXPRESSION_MAX_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const EXPRESSION_MAX_PACK_NODES = 10_000;
export const EXPRESSION_MAX_PACK_DEPTH = 16;

export const EXPRESSION_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB UTF-8
export const EXPRESSION_MAX_STORAGE_NODES = 100_000;
export const EXPRESSION_MAX_STORAGE_DEPTH = 16;

export const EXPRESSION_MAX_SCRIPT_LENGTH = 500;
export const EXPRESSION_MAX_LABEL_LENGTH = 80;

export const EXPRESSION_DOWNLOAD_FILENAMES = {
  json: "auto-expression-lipsync.json",
  csv: "auto-expression-lipsync.csv",
  md: "auto-expression-lipsync.md",
  svg: "auto-expression-lipsync.svg",
} as const;

export type LipsyncLanguageMode = "ja_vowel_6" | "en_preston_blair_10";
export type LipsyncFps = 24 | 30;
export type LipsyncKomaStep = 1 | 2 | 3;

export type JaViseme = "A" | "I" | "U" | "E" | "O" | "Rest";
export type EnViseme = "A" | "E" | "I" | "O" | "U" | "BMP" | "FV" | "L" | "WQ" | "Rest";
export type ExpressionViseme = JaViseme | EnViseme;

export type ExpressionBlinkState = "open" | "half" | "closed";
export type ExpressionVerdict = "pass" | "warn" | "fail";

export type ExpressionPresetId =
  | "anime_ja_dialogue"
  | "vtuber_en_fast"
  | "cinema_whisper_subtle"
  | "energetic_shout_emphasis"
  | "rapid_chatter_warn"
  | "timing_overflow_fail";

export interface ExpressionLipsyncConfig {
  readonly label: string;
  readonly presetId: ExpressionPresetId | null;
  readonly languageMode: LipsyncLanguageMode;
  readonly scriptText: string;
  readonly fps: LipsyncFps;
  readonly durationSec: number;
  readonly komaStep: LipsyncKomaStep;
  readonly minVisemeHoldFrames: number; // 1..6
  readonly blinkIntervalSec: number; // 0.5..10.0
  readonly blinkDurationFrames: number; // 2..8
  readonly avoidBlinkOnEmphasis: boolean;
  readonly browEmphasisGain: number; // 0..1
  readonly headNodGain: number; // 0..1
}

export interface ExpressionPhonemeToken {
  readonly index: number;
  readonly source: string;
  readonly viseme: ExpressionViseme;
  readonly aperture: number;
  readonly emphasis: boolean;
}

export interface ExpressionParseResult {
  readonly languageMode: LipsyncLanguageMode;
  readonly normalizedText: string;
  readonly tokens: ReadonlyArray<ExpressionPhonemeToken>;
  readonly phonemeCount: number; // count of viseme !== "Rest"
  readonly unmappedCharCount: number;
}

export interface ExpressionFrameEntry {
  readonly frameIndex: number; // 0-based
  readonly timeSec: number;
  readonly timecode: string;
  readonly viseme: ExpressionViseme;
  readonly aperture: number;
  readonly emphasis: boolean;
  readonly blinkState: ExpressionBlinkState;
  readonly browOffset: number; // -1..1
  readonly headPitchDeg: number; // -15..15
  readonly headRollDeg: number; // -12..12
  readonly isChatterFrame: boolean; // belongs to 1-frame isolated run
  readonly isEmphasisBlinkCollision: boolean;
}

export interface ExpressionVisemeDistributionItem {
  readonly viseme: ExpressionViseme;
  readonly count: number;
  readonly ratioPct: number;
}

export interface ExpressionLipsyncEvaluation {
  readonly config: ExpressionLipsyncConfig;
  readonly parse: ExpressionParseResult;
  readonly totalFrames: number;
  readonly effectiveDurationSec: number;
  readonly frames: ReadonlyArray<ExpressionFrameEntry>;
  readonly visemeOrder: ReadonlyArray<ExpressionViseme>;
  readonly visemeDistribution: ReadonlyArray<ExpressionVisemeDistributionItem>;
  readonly phonemeCount: number;
  readonly avgFramesPerPhoneme: number;
  readonly rawVisemeChangeCount: number;
  readonly visemeChangeCount: number;
  readonly visemeChangesPerSec: number;
  readonly chatterTransitionCount: number; // shortRun1FrameCount (strictly 0 when minHold >= 2)
  readonly shortRun2FrameCount: number;
  readonly chatterRatioPct: number;
  readonly blinkFramesCount: number;
  readonly blinkCoveragePct: number;
  readonly emphasisBlinkCollisionCount: number;
  readonly verdict: ExpressionVerdict;
  readonly findings: ReadonlyArray<string>;
}

export interface ExpressionPresetDefinition {
  readonly id: ExpressionPresetId;
  readonly label: string;
  readonly description: string;
  readonly expectedVerdict: ExpressionVerdict;
  readonly config: ExpressionLipsyncConfig;
}

export const LANGUAGE_MODE_LABELS: Readonly<Record<LipsyncLanguageMode, string>> = {
  ja_vowel_6: "日本語 6 口形 (あいうえお/閉)",
  en_preston_blair_10: "英語 Preston Blair 10 口形",
};

export const JA_VISEME_ORDER: ReadonlyArray<JaViseme> = ["A", "I", "U", "E", "O", "Rest"];
export const EN_VISEME_ORDER: ReadonlyArray<EnViseme> = [
  "A",
  "E",
  "I",
  "O",
  "U",
  "BMP",
  "FV",
  "L",
  "WQ",
  "Rest",
];

const JA_APERTURE: Readonly<Record<JaViseme, number>> = {
  Rest: 0.0,
  U: 0.45,
  I: 0.5,
  E: 0.72,
  O: 0.8,
  A: 1.0,
};

const EN_APERTURE: Readonly<Record<EnViseme, number>> = {
  Rest: 0.0,
  BMP: 0.05,
  FV: 0.3,
  L: 0.4,
  WQ: 0.42,
  U: 0.48,
  I: 0.55,
  E: 0.72,
  O: 0.82,
  A: 1.0,
};

export const EXPRESSION_CONFIG_LIMITS = {
  durationSec: { min: 0.5, max: 15.0, label: "発話尺（秒）" },
  minVisemeHoldFrames: { min: 1, max: 6, label: "最小口形保持（コマ）" },
  blinkIntervalSec: { min: 0.5, max: 10.0, label: "まばたき間隔（秒）" },
  blinkDurationFrames: { min: 2, max: 8, label: "まばたき尺（コマ）" },
  browEmphasisGain: { min: 0.0, max: 1.0, label: "眉連動ゲイン" },
  headNodGain: { min: 0.0, max: 1.0, label: "頭うなずきゲイン" },
} as const;

export const POLLUTED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
]);

export const QUARANTINE_MARKER_KEY = "__quarantined";

const VALID_LANGUAGE_MODES = new Set<string>(["ja_vowel_6", "en_preston_blair_10"]);
const VALID_PRESET_IDS = new Set<string>([
  "anime_ja_dialogue",
  "vtuber_en_fast",
  "cinema_whisper_subtle",
  "energetic_shout_emphasis",
  "rapid_chatter_warn",
  "timing_overflow_fail",
]);

const ALLOWED_CONFIG_KEYS = new Set<string>([
  "label",
  "presetId",
  "languageMode",
  "scriptText",
  "fps",
  "durationSec",
  "komaStep",
  "minVisemeHoldFrames",
  "blinkIntervalSec",
  "blinkDurationFrames",
  "avoidBlinkOnEmphasis",
  "browEmphasisGain",
  "headNodGain",
]);

const ALLOWED_PACK_KEYS = new Set<string>([
  "format",
  "version",
  "simulationNotice",
  "config",
  "metrics",
  "frames",
]);

const KEY_FORBIDDEN_SHORT_ESCAPE = new Set<string>(["b", "f", "n", "r", "t"]);
const VALUE_FORBIDDEN_SHORT_ESCAPE = new Set<string>(["b", "f"]);

export function roundDet(value: number, digits = 3): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  const out = Math.round(value * factor) / factor;
  return Object.is(out, -0) ? 0 : out;
}

export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function codePointLength(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
  }
  return count;
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function hasControlOrLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function stripXmlInvalidControlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // XML 1.0 valid chars: #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | surrogate pairs
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 &&
        code !== 0x7f &&
        !(code >= 0x80 && code <= 0x9f) &&
        code !== 0xfeff &&
        code !== 0xfffe &&
        code !== 0xffff)
    ) {
      out += text[i];
    }
  }
  return out;
}

export function getVisemeAperture(
  languageMode: LipsyncLanguageMode,
  viseme: ExpressionViseme,
): number {
  if (languageMode === "ja_vowel_6") {
    return Object.hasOwn(JA_APERTURE, viseme) ? JA_APERTURE[viseme as JaViseme] : 0;
  }
  return Object.hasOwn(EN_APERTURE, viseme) ? EN_APERTURE[viseme as EnViseme] : 0;
}

export function getVisemeOrder(languageMode: LipsyncLanguageMode): ReadonlyArray<ExpressionViseme> {
  return languageMode === "ja_vowel_6" ? JA_VISEME_ORDER : EN_VISEME_ORDER;
}

// ============================================================================
// Presets (6 pro presets with exact deterministic verdicts)
// ============================================================================

export const EXPRESSION_PRESETS: ReadonlyArray<ExpressionPresetDefinition> = [
  {
    id: "anime_ja_dialogue",
    label: "アニメ日本語会話（2コマ打ち）",
    description: "24fps・日本語6口形・2コマ打ちの標準会話演出（合格基準）",
    expectedVerdict: "pass",
    config: {
      label: "アニメ日本語会話",
      presetId: "anime_ja_dialogue",
      languageMode: "ja_vowel_6",
      scriptText: "あした、えきであおう！",
      fps: 24,
      durationSec: 3.0,
      komaStep: 2,
      minVisemeHoldFrames: 2,
      blinkIntervalSec: 2.4,
      blinkDurationFrames: 3,
      avoidBlinkOnEmphasis: true,
      browEmphasisGain: 0.6,
      headNodGain: 0.5,
    },
  },
  {
    id: "vtuber_en_fast",
    label: "VTuber英語トーク（30fps）",
    description: "30fps・英語Preston Blair 10口形・1コマ打ちの軽快挨拶（合格基準）",
    expectedVerdict: "pass",
    config: {
      label: "VTuber英語トーク",
      presetId: "vtuber_en_fast",
      languageMode: "en_preston_blair_10",
      scriptText: "HEY hello everyone!",
      fps: 30,
      durationSec: 3.5,
      komaStep: 1,
      minVisemeHoldFrames: 2,
      blinkIntervalSec: 2.8,
      blinkDurationFrames: 3,
      avoidBlinkOnEmphasis: true,
      browEmphasisGain: 0.7,
      headNodGain: 0.6,
    },
  },
  {
    id: "cinema_whisper_subtle",
    label: "映画ささやき抑制演技",
    description: "低頻度まばたき・控えめな眉と頭傾きで静かな演技を確認（合格基準）",
    expectedVerdict: "pass",
    config: {
      label: "映画ささやき抑制演技",
      presetId: "cinema_whisper_subtle",
      languageMode: "ja_vowel_6",
      scriptText: "しずかに、まってるよ。",
      fps: 24,
      durationSec: 4.0,
      komaStep: 2,
      minVisemeHoldFrames: 3,
      blinkIntervalSec: 3.8,
      blinkDurationFrames: 3,
      avoidBlinkOnEmphasis: true,
      browEmphasisGain: 0.2,
      headNodGain: 0.2,
    },
  },
  {
    id: "energetic_shout_emphasis",
    label: "叫び強調・眉頭連動",
    description: "感嘆符に合わせて眉上昇と頭うなずきを大きく連動（合格基準）",
    expectedVerdict: "pass",
    config: {
      label: "叫び強調・眉頭連動",
      presetId: "energetic_shout_emphasis",
      languageMode: "ja_vowel_6",
      scriptText: "いくぞー！まけないぞ！",
      fps: 24,
      durationSec: 2.5,
      komaStep: 1,
      minVisemeHoldFrames: 2,
      blinkIntervalSec: 2.0,
      blinkDurationFrames: 3,
      avoidBlinkOnEmphasis: true,
      browEmphasisGain: 0.95,
      headNodGain: 0.9,
    },
  },
  {
    id: "rapid_chatter_warn",
    label: "過密チャタリング警告検証",
    description: "1コマ保持で細かすぎる口形切替が警告される検証見本（警告）",
    expectedVerdict: "warn",
    config: {
      label: "過密チャタリング警告検証",
      presetId: "rapid_chatter_warn",
      languageMode: "ja_vowel_6",
      scriptText: "あいうえおあいうえおあいうえおあい",
      fps: 24,
      durationSec: 1.2,
      komaStep: 1,
      minVisemeHoldFrames: 1,
      blinkIntervalSec: 2.5,
      blinkDurationFrames: 3,
      avoidBlinkOnEmphasis: true,
      browEmphasisGain: 0.5,
      headNodGain: 0.4,
    },
  },
  {
    id: "timing_overflow_fail",
    label: "極短尺・過密破綻検証",
    description: "0.5秒に20音素＋長尺まばたきで音素過密・過密まばたき不合格を再現",
    expectedVerdict: "fail",
    config: {
      label: "極短尺・過密破綻検証",
      presetId: "timing_overflow_fail",
      languageMode: "ja_vowel_6",
      scriptText: "あいうえおかきくけこさしすせそたちつてと",
      fps: 24,
      durationSec: 0.5,
      komaStep: 1,
      minVisemeHoldFrames: 1,
      blinkIntervalSec: 0.5,
      blinkDurationFrames: 8,
      avoidBlinkOnEmphasis: false,
      browEmphasisGain: 0.8,
      headNodGain: 0.7,
    },
  },
];

export function cloneExpressionConfig(cfg: ExpressionLipsyncConfig): ExpressionLipsyncConfig {
  return {
    label: cfg.label,
    presetId: cfg.presetId,
    languageMode: cfg.languageMode,
    scriptText: cfg.scriptText,
    fps: cfg.fps,
    durationSec: cfg.durationSec,
    komaStep: cfg.komaStep,
    minVisemeHoldFrames: cfg.minVisemeHoldFrames,
    blinkIntervalSec: cfg.blinkIntervalSec,
    blinkDurationFrames: cfg.blinkDurationFrames,
    avoidBlinkOnEmphasis: cfg.avoidBlinkOnEmphasis,
    browEmphasisGain: cfg.browEmphasisGain,
    headNodGain: cfg.headNodGain,
  };
}

export function createDefaultExpressionConfig(): ExpressionLipsyncConfig {
  return cloneExpressionConfig(EXPRESSION_PRESETS[0].config);
}

export function areExpressionConfigsEqual(
  a: ExpressionLipsyncConfig,
  b: ExpressionLipsyncConfig,
): boolean {
  return (
    a.label === b.label &&
    a.presetId === b.presetId &&
    a.languageMode === b.languageMode &&
    a.scriptText === b.scriptText &&
    a.fps === b.fps &&
    a.durationSec === b.durationSec &&
    a.komaStep === b.komaStep &&
    a.minVisemeHoldFrames === b.minVisemeHoldFrames &&
    a.blinkIntervalSec === b.blinkIntervalSec &&
    a.blinkDurationFrames === b.blinkDurationFrames &&
    a.avoidBlinkOnEmphasis === b.avoidBlinkOnEmphasis &&
    a.browEmphasisGain === b.browEmphasisGain &&
    a.headNodGain === b.headNodGain
  );
}

// ============================================================================
// Phoneme parsing (deterministic ja_vowel_6 & en_preston_blair_10)
// ============================================================================

const JA_KANA_VOWEL_MAP = new Map<string, JaViseme>([
  // A row
  ["あ", "A"],
  ["か", "A"],
  ["が", "A"],
  ["さ", "A"],
  ["ざ", "A"],
  ["た", "A"],
  ["だ", "A"],
  ["な", "A"],
  ["は", "A"],
  ["ば", "A"],
  ["ぱ", "A"],
  ["ま", "A"],
  ["や", "A"],
  ["ら", "A"],
  ["わ", "A"],
  // I row
  ["い", "I"],
  ["き", "I"],
  ["ぎ", "I"],
  ["し", "I"],
  ["じ", "I"],
  ["ち", "I"],
  ["ぢ", "I"],
  ["に", "I"],
  ["ひ", "I"],
  ["び", "I"],
  ["ぴ", "I"],
  ["み", "I"],
  ["り", "I"],
  ["ゐ", "I"],
  // U row
  ["う", "U"],
  ["ゔ", "U"],
  ["く", "U"],
  ["ぐ", "U"],
  ["す", "U"],
  ["ず", "U"],
  ["つ", "U"],
  ["づ", "U"],
  ["ぬ", "U"],
  ["ふ", "U"],
  ["ぶ", "U"],
  ["ぷ", "U"],
  ["む", "U"],
  ["ゆ", "U"],
  ["る", "U"],
  // E row
  ["え", "E"],
  ["け", "E"],
  ["げ", "E"],
  ["せ", "E"],
  ["ぜ", "E"],
  ["て", "E"],
  ["で", "E"],
  ["ね", "E"],
  ["へ", "E"],
  ["べ", "E"],
  ["ぺ", "E"],
  ["め", "E"],
  ["れ", "E"],
  ["ゑ", "E"],
  // O row
  ["お", "O"],
  ["こ", "O"],
  ["ご", "O"],
  ["そ", "O"],
  ["ぞ", "O"],
  ["と", "O"],
  ["ど", "O"],
  ["の", "O"],
  ["ほ", "O"],
  ["ぼ", "O"],
  ["ぽ", "O"],
  ["も", "O"],
  ["よ", "O"],
  ["ろ", "O"],
  ["を", "O"],
]);

const JA_SMALL_VOWEL_MAP = new Map<string, JaViseme>([
  ["ぁ", "A"],
  ["ぃ", "I"],
  ["ぅ", "U"],
  ["ぇ", "E"],
  ["ぉ", "O"],
  ["ゃ", "A"],
  ["ゅ", "U"],
  ["ょ", "O"],
  ["ゎ", "A"],
]);

function isKanjiChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (
    (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) || code === 0x3005
  );
}

function kataToHira(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCodePoint(code - 0x60);
    } else {
      out += ch;
    }
  }
  return out;
}

function parseJapaneseTokens(rawText: string): ExpressionParseResult {
  const nfkc = rawText.normalize("NFKC").trim();
  const hira = kataToHira(nfkc);
  const tokens: Array<{ source: string; viseme: JaViseme; emphasis: boolean }> = [];
  let unmappedCharCount = 0;

  const pushRest = (src: string) => {
    const prev = tokens[tokens.length - 1];
    if (prev && prev.viseme === "Rest") return;
    tokens.push({ source: src, viseme: "Rest", emphasis: false });
  };

  const markPrevEmphasis = () => {
    for (let k = tokens.length - 1; k >= 0; k -= 1) {
      if (tokens[k].viseme !== "Rest") {
        tokens[k].emphasis = true;
        break;
      }
    }
  };

  const chars = Array.from(hira);
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (ch === "!" || ch === "！") {
      markPrevEmphasis();
      i += 1;
      continue;
    }
    if (ch === "ー") {
      const prev = tokens[tokens.length - 1];
      if (prev && prev.viseme !== "Rest") {
        tokens.push({ source: ch, viseme: prev.viseme, emphasis: prev.emphasis });
      } else {
        pushRest(ch);
      }
      i += 1;
      continue;
    }
    if (ch === "っ" || ch === "ん") {
      pushRest(ch);
      i += 1;
      continue;
    }
    if (JA_SMALL_VOWEL_MAP.has(ch)) {
      const mapped = JA_SMALL_VOWEL_MAP.get(ch) ?? "A";
      const prev = tokens[tokens.length - 1];
      if (prev && prev.viseme !== "Rest") {
        prev.viseme = mapped;
        prev.source += ch;
      } else {
        tokens.push({ source: ch, viseme: mapped, emphasis: false });
      }
      i += 1;
      continue;
    }
    if (JA_KANA_VOWEL_MAP.has(ch)) {
      tokens.push({
        source: ch,
        viseme: JA_KANA_VOWEL_MAP.get(ch) ?? "A",
        emphasis: false,
      });
      i += 1;
      continue;
    }
    // Romaji ASCII fallback inside Japanese mode
    if (/[A-Za-z]/.test(ch)) {
      const low = ch.toLowerCase();
      if (low === "a" || low === "i" || low === "u" || low === "e" || low === "o") {
        tokens.push({ source: ch, viseme: low.toUpperCase() as JaViseme, emphasis: false });
      } else if (low === "n") {
        const next = chars[i + 1]?.toLowerCase() ?? "";
        if (!["a", "i", "u", "e", "o", "y"].includes(next)) {
          pushRest(ch);
        }
      }
      i += 1;
      continue;
    }
    if (isKanjiChar(ch)) {
      unmappedCharCount += 1;
      pushRest(ch);
      i += 1;
      continue;
    }
    // Punctuation, whitespace, brackets, digits, markup delimiters (<, >)
    if (/[\s、。，．,.?？「」『』()（）[\]{}【】<>《》・:：;；/／\\\-_—"”'’`~〜…]/.test(ch)) {
      pushRest(ch);
    }
    i += 1;
  }

  const finalTokens: ExpressionPhonemeToken[] = tokens.map((t, idx) => ({
    index: idx,
    source: t.source,
    viseme: t.viseme,
    aperture: JA_APERTURE[t.viseme],
    emphasis: t.emphasis,
  }));

  return {
    languageMode: "ja_vowel_6",
    normalizedText: nfkc,
    tokens: finalTokens,
    phonemeCount: finalTokens.filter((t) => t.viseme !== "Rest").length,
    unmappedCharCount,
  };
}

const EN_DIGRAPH_MAP: ReadonlyArray<readonly [string, EnViseme]> = [
  ["ee", "I"],
  ["ea", "I"],
  ["oo", "U"],
  ["ou", "U"],
  ["ow", "O"],
  ["au", "A"],
  ["aw", "A"],
  ["ai", "A"],
  ["ay", "A"],
  ["oi", "O"],
  ["oy", "O"],
  ["ie", "I"],
  ["ue", "U"],
  ["th", "L"],
  ["sh", "U"],
  ["ch", "U"],
  ["ph", "FV"],
  ["wh", "WQ"],
  ["qu", "WQ"],
  ["ng", "Rest"],
  ["ck", "Rest"],
];

function isEnConsonant(ch: string): boolean {
  return /[a-z]/.test(ch) && !["a", "e", "i", "o", "u", "y"].includes(ch);
}

function mapEnSingleChar(ch: string): EnViseme {
  if (ch === "a") return "A";
  if (ch === "e") return "E";
  if (ch === "i" || ch === "y") return "I";
  if (ch === "o") return "O";
  if (ch === "u") return "U";
  if (ch === "b" || ch === "m" || ch === "p") return "BMP";
  if (ch === "f" || ch === "v") return "FV";
  if (ch === "l" || ch === "r" || ch === "d" || ch === "t" || ch === "n") return "L";
  if (ch === "w" || ch === "q") return "WQ";
  if (ch === "g" || ch === "k" || ch === "h") return "L";
  return "I"; // c, s, z, j, x
}

function parseEnglishTokens(rawText: string): ExpressionParseResult {
  const normalized = rawText.normalize("NFKC").trim();
  const tokens: Array<{ source: string; viseme: EnViseme; emphasis: boolean }> = [];

  const pushToken = (src: string, viseme: EnViseme, emphasis: boolean) => {
    const prev = tokens[tokens.length - 1];
    if (viseme === "Rest") {
      if (prev && prev.viseme === "Rest") return;
      tokens.push({ source: src, viseme: "Rest", emphasis: false });
      return;
    }
    if (
      prev &&
      prev.viseme === viseme &&
      prev.emphasis === emphasis &&
      prev.viseme !== "A" &&
      prev.viseme !== "E" &&
      prev.viseme !== "I" &&
      prev.viseme !== "O" &&
      prev.viseme !== "U"
    ) {
      prev.source += src;
      return;
    }
    tokens.push({ source: src, viseme, emphasis });
  };

  const markPrevEmphasis = () => {
    for (let k = tokens.length - 1; k >= 0; k -= 1) {
      if (tokens[k].viseme !== "Rest") {
        tokens[k].emphasis = true;
        break;
      }
    }
  };

  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === "!" || ch === "！") {
      markPrevEmphasis();
      i += 1;
      continue;
    }
    if (ch === "'" || ch === "’" || /[0-9]/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let end = i;
      while (end < normalized.length && /[A-Za-z]/.test(normalized[end])) end += 1;
      const word = normalized.slice(i, end);
      const isAllCapsWord = word.length >= 2 && /^[A-Z]+$/.test(word);
      const lower = word.toLowerCase();
      let j = 0;
      while (j < lower.length) {
        // Silent trailing 'e' on words >= 3 chars preceded by consonant
        if (
          j === lower.length - 1 &&
          lower[j] === "e" &&
          lower.length >= 3 &&
          isEnConsonant(lower[j - 1])
        ) {
          j += 1;
          continue;
        }
        const pair = j + 1 < lower.length ? lower.slice(j, j + 2) : "";
        let matched = false;
        if (pair.length === 2) {
          for (const [dg, vis] of EN_DIGRAPH_MAP) {
            if (pair === dg) {
              pushToken(word.slice(j, j + 2), vis, isAllCapsWord);
              j += 2;
              matched = true;
              break;
            }
          }
        }
        if (matched) continue;
        const singleVis = mapEnSingleChar(lower[j]);
        pushToken(word[j], singleVis, isAllCapsWord);
        j += 1;
      }
      i = end;
      continue;
    }
    // Whitespace / punctuation / markup delimiters
    pushToken(ch, "Rest", false);
    i += 1;
  }

  const finalTokens: ExpressionPhonemeToken[] = tokens.map((t, idx) => ({
    index: idx,
    source: t.source,
    viseme: t.viseme,
    aperture: EN_APERTURE[t.viseme],
    emphasis: t.emphasis,
  }));

  return {
    languageMode: "en_preston_blair_10",
    normalizedText: normalized,
    tokens: finalTokens,
    phonemeCount: finalTokens.filter((t) => t.viseme !== "Rest").length,
    unmappedCharCount: 0,
  };
}

export function parseLipsyncPhonemes(
  languageMode: LipsyncLanguageMode,
  scriptText: string,
): ExpressionParseResult {
  if (languageMode === "ja_vowel_6") return parseJapaneseTokens(scriptText);
  return parseEnglishTokens(scriptText);
}

// ============================================================================
// Validation
// ============================================================================

export function validateExpressionLipsyncConfig(
  raw: unknown,
): { ok: true; value: ExpressionLipsyncConfig } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "設定データがオブジェクト形式ではありません。" };
  }
  for (const k of Object.keys(raw)) {
    if (POLLUTED_KEYS.has(k) || k === QUARANTINE_MARKER_KEY) {
      return { ok: false, error: `禁止キーが含まれています: ${k}` };
    }
    if (!ALLOWED_CONFIG_KEYS.has(k)) {
      return { ok: false, error: `未知の設定キーが含まれています: ${k}` };
    }
  }
  for (const req of ALLOWED_CONFIG_KEYS) {
    if (!Object.hasOwn(raw, req)) {
      return { ok: false, error: `必須設定キーが欠落しています: ${req}` };
    }
  }

  if (typeof raw.label !== "string" || hasControlOrLoneSurrogate(raw.label)) {
    return { ok: false, error: "ラベルが不正な文字列です。" };
  }
  const label = raw.label.trim();
  const labelLen = codePointLength(label);
  if (labelLen < 1 || labelLen > EXPRESSION_MAX_LABEL_LENGTH) {
    return {
      ok: false,
      error: `ラベルは 1〜${EXPRESSION_MAX_LABEL_LENGTH} 文字で入力してください。`,
    };
  }

  if (
    raw.presetId !== null &&
    (typeof raw.presetId !== "string" || !VALID_PRESET_IDS.has(raw.presetId))
  ) {
    return { ok: false, error: "見本 ID が不正です。" };
  }

  if (typeof raw.languageMode !== "string" || !VALID_LANGUAGE_MODES.has(raw.languageMode)) {
    return { ok: false, error: "言語音素方式が不正です。" };
  }
  const languageMode = raw.languageMode as LipsyncLanguageMode;

  if (typeof raw.scriptText !== "string" || hasControlOrLoneSurrogate(raw.scriptText)) {
    return { ok: false, error: "台詞テキストが不正です。" };
  }
  const scriptText = raw.scriptText.trim();
  const scriptLen = codePointLength(scriptText);
  if (scriptLen < 1 || scriptLen > EXPRESSION_MAX_SCRIPT_LENGTH) {
    return {
      ok: false,
      error: `台詞テキストは 1〜${EXPRESSION_MAX_SCRIPT_LENGTH} 文字で入力してください。`,
    };
  }
  const parsed = parseLipsyncPhonemes(languageMode, scriptText);
  if (parsed.phonemeCount === 0) {
    return {
      ok: false,
      error:
        "台詞に発音できる音素文字が含まれていません（かな・ローマ字・英字を入力してください）。",
    };
  }

  if (raw.fps !== 24 && raw.fps !== 30) {
    return { ok: false, error: "フレームレートは 24 または 30 のみ指定できます。" };
  }
  if (raw.komaStep !== 1 && raw.komaStep !== 2 && raw.komaStep !== 3) {
    return { ok: false, error: "コマ打ちは 1 / 2 / 3 のみ指定できます。" };
  }

  const checkNum = (
    key: keyof typeof EXPRESSION_CONFIG_LIMITS,
    requireInt = false,
  ): { ok: true; value: number } | { ok: false; error: string } => {
    const val = raw[key];
    const spec = EXPRESSION_CONFIG_LIMITS[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      return { ok: false, error: `${spec.label} は有限数値で指定してください。` };
    }
    if (requireInt && !Number.isInteger(val)) {
      return { ok: false, error: `${spec.label} は整数で指定してください。` };
    }
    if (val < spec.min || val > spec.max) {
      return {
        ok: false,
        error: `${spec.label} は ${spec.min}〜${spec.max} の範囲で指定してください。`,
      };
    }
    return { ok: true, value: normalizeZero(val) };
  };

  const durationSec = checkNum("durationSec");
  if (!durationSec.ok) return durationSec;
  const minVisemeHoldFrames = checkNum("minVisemeHoldFrames", true);
  if (!minVisemeHoldFrames.ok) return minVisemeHoldFrames;
  const blinkIntervalSec = checkNum("blinkIntervalSec");
  if (!blinkIntervalSec.ok) return blinkIntervalSec;
  const blinkDurationFrames = checkNum("blinkDurationFrames", true);
  if (!blinkDurationFrames.ok) return blinkDurationFrames;
  const browEmphasisGain = checkNum("browEmphasisGain");
  if (!browEmphasisGain.ok) return browEmphasisGain;
  const headNodGain = checkNum("headNodGain");
  if (!headNodGain.ok) return headNodGain;

  if (typeof raw.avoidBlinkOnEmphasis !== "boolean") {
    return { ok: false, error: "強調回避フラグが真偽値ではありません。" };
  }

  return {
    ok: true,
    value: {
      label,
      presetId: (raw.presetId as ExpressionPresetId | null) ?? null,
      languageMode,
      scriptText,
      fps: raw.fps,
      durationSec: durationSec.value,
      komaStep: raw.komaStep,
      minVisemeHoldFrames: minVisemeHoldFrames.value,
      blinkIntervalSec: blinkIntervalSec.value,
      blinkDurationFrames: blinkDurationFrames.value,
      avoidBlinkOnEmphasis: raw.avoidBlinkOnEmphasis,
      browEmphasisGain: browEmphasisGain.value,
      headNodGain: headNodGain.value,
    },
  };
}

// ============================================================================
// Staged anti-chatter merge (mathematically guarantees monotonic non-increase)
// ============================================================================

interface VisemeRun {
  viseme: ExpressionViseme;
  length: number;
}

function buildRuns(visemes: ReadonlyArray<ExpressionViseme>): VisemeRun[] {
  const runs: VisemeRun[] = [];
  for (const v of visemes) {
    const prev = runs[runs.length - 1];
    if (prev && prev.viseme === v) {
      prev.length += 1;
    } else {
      runs.push({ viseme: v, length: 1 });
    }
  }
  return runs;
}

function coalesceRuns(runs: VisemeRun[]): VisemeRun[] {
  const out: VisemeRun[] = [];
  for (const r of runs) {
    const prev = out[out.length - 1];
    if (prev && prev.viseme === r.viseme) {
      prev.length += r.length;
    } else {
      out.push({ viseme: r.viseme, length: r.length });
    }
  }
  return out;
}

/**
 * Staged merge from t = 2 .. minHold.
 * At each stage t, repeatedly picks the shortest run with length < t (tie-break: earliest index),
 * reassigns its viseme to the longer adjacent run (tie-break: left / previous), and coalesces.
 * Because stage(k+1) strictly coarsens stage(k), run count (= visemeChangeCount + 1),
 * shortRun1FrameCount, and shortRun2FrameCount are mathematically non-increasing in k.
 */
function applyStagedMinHoldMerge(
  initial: ReadonlyArray<ExpressionViseme>,
  minHold: number,
): ExpressionViseme[] {
  let runs = buildRuns(initial);
  const clampedMinHold = Math.max(1, Math.min(6, Math.round(minHold)));

  for (let threshold = 2; threshold <= clampedMinHold; threshold += 1) {
    while (runs.length > 1) {
      let shortestIdx = -1;
      let shortestLen = threshold;
      for (let i = 0; i < runs.length; i += 1) {
        if (runs[i].length < shortestLen) {
          shortestLen = runs[i].length;
          shortestIdx = i;
        }
      }
      if (shortestIdx === -1) break;

      const left = shortestIdx > 0 ? runs[shortestIdx - 1] : null;
      const right = shortestIdx + 1 < runs.length ? runs[shortestIdx + 1] : null;
      const targetViseme =
        left && right
          ? left.length >= right.length
            ? left.viseme
            : right.viseme
          : (left?.viseme ?? right?.viseme ?? runs[shortestIdx].viseme);
      runs[shortestIdx].viseme = targetViseme;
      runs = coalesceRuns(runs);
    }
  }

  const out: ExpressionViseme[] = [];
  for (const r of runs) {
    for (let k = 0; k < r.length; k += 1) out.push(r.viseme);
  }
  return out;
}

function formatTimecode(frameIndex: number, fps: LipsyncFps): string {
  const sec = Math.floor(frameIndex / fps);
  const frm = frameIndex % fps;
  const mm = Math.floor(sec / 60);
  const ss = sec % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}+${String(frm).padStart(2, "0")}`;
}

function countCollisions(
  start: number,
  duration: number,
  totalFrames: number,
  emphasisOrWide: ReadonlyArray<boolean>,
): number {
  const end = Math.min(totalFrames, start + duration);
  let count = 0;
  for (let f = start; f < end; f += 1) {
    if (emphasisOrWide[f]) count += 1;
  }
  return count;
}

function overlapsOccupied(
  start: number,
  duration: number,
  totalFrames: number,
  occupied: ReadonlyArray<boolean>,
): boolean {
  const end = Math.min(totalFrames, start + duration);
  for (let f = start; f < end; f += 1) {
    if (occupied[f]) return true;
  }
  return false;
}

function buildBlinkTrack(
  totalFrames: number,
  fps: LipsyncFps,
  blinkIntervalSec: number,
  blinkDurationFrames: number,
  avoidBlinkOnEmphasis: boolean,
  emphasisOrWide: ReadonlyArray<boolean>,
): ExpressionBlinkState[] {
  const states: ExpressionBlinkState[] = new Array(totalFrames).fill("open");
  const occupied: boolean[] = new Array(totalFrames).fill(false);
  const intervalFrames = Math.max(1, Math.round(blinkIntervalSec * fps));
  const dur = Math.max(2, Math.min(8, Math.round(blinkDurationFrames)));
  const maxShift = Math.ceil(intervalFrames / 2);

  const baseStart = Math.min(
    Math.max(0, totalFrames - dur),
    Math.max(1, Math.floor(intervalFrames / 2)),
  );

  const candidateStarts: number[] = [];
  for (let s = baseStart; s < totalFrames; s += intervalFrames) {
    candidateStarts.push(s);
  }

  for (const rawStart of candidateStarts) {
    let chosen = rawStart;
    if (avoidBlinkOnEmphasis && countCollisions(rawStart, dur, totalFrames, emphasisOrWide) > 0) {
      let bestStart = rawStart;
      let bestCol = countCollisions(rawStart, dur, totalFrames, emphasisOrWide);
      for (let dist = 1; dist <= maxShift; dist += 1) {
        for (const delta of [dist, -dist]) {
          const cand = rawStart + delta;
          if (cand < 0 || cand >= totalFrames) continue;
          if (overlapsOccupied(cand, dur, totalFrames, occupied)) continue;
          const col = countCollisions(cand, dur, totalFrames, emphasisOrWide);
          if (col < bestCol) {
            bestCol = col;
            bestStart = cand;
          }
          if (bestCol === 0) break;
        }
        if (bestCol === 0) break;
      }
      chosen = bestStart;
    }

    const end = Math.min(totalFrames, chosen + dur);
    const span = end - chosen;
    for (let k = 0; k < span; k += 1) {
      const f = chosen + k;
      occupied[f] = true;
      if (span <= 2) {
        states[f] = k === 0 ? "half" : "closed";
      } else {
        states[f] = k === 0 || k === span - 1 ? "half" : "closed";
      }
    }
  }

  return states;
}

// ============================================================================
// Core evaluation
// ============================================================================

export function evaluateExpressionLipsync(
  config: ExpressionLipsyncConfig,
): ExpressionLipsyncEvaluation {
  const safeCfg = cloneExpressionConfig(config);
  const parse = parseLipsyncPhonemes(safeCfg.languageMode, safeCfg.scriptText);
  const totalFrames = Math.max(1, Math.round(safeCfg.durationSec * safeCfg.fps));
  const effectiveDurationSec = totalFrames / safeCfg.fps;
  const allTokens = parse.tokens;
  const m = allTokens.length;

  // 1. Allocate tokens across frames & sample-and-hold by komaStep
  const rawFrameVisemes: ExpressionViseme[] = new Array(totalFrames);
  const rawFrameEmphasis: boolean[] = new Array(totalFrames);
  for (let f = 0; f < totalFrames; f += 1) {
    const heldF = Math.floor(f / safeCfg.komaStep) * safeCfg.komaStep;
    const tokIdx = m > 0 ? Math.min(m - 1, Math.floor((heldF * m) / totalFrames)) : 0;
    const tok = m > 0 ? allTokens[tokIdx] : null;
    rawFrameVisemes[f] = tok ? tok.viseme : "Rest";
    rawFrameEmphasis[f] = tok ? tok.emphasis : false;
  }

  const rawRuns = buildRuns(rawFrameVisemes);
  const rawVisemeChangeCount = Math.max(0, rawRuns.length - 1);

  // 2. Staged anti-chatter merge (emphasis stays anchored on original frames)
  const mergedVisemes = applyStagedMinHoldMerge(rawFrameVisemes, safeCfg.minVisemeHoldFrames);
  const finalRuns = buildRuns(mergedVisemes);
  const visemeChangeCount = Math.max(0, finalRuns.length - 1);

  // Mark frames belonging to 1-frame isolated runs
  const isChatterFrame: boolean[] = new Array(totalFrames).fill(false);
  let shortRun1FrameCount = 0;
  let shortRun2FrameCount = 0;
  let cursor = 0;
  for (const r of finalRuns) {
    if (r.length === 1) {
      shortRun1FrameCount += 1;
      isChatterFrame[cursor] = true;
    }
    if (r.length <= 2) {
      shortRun2FrameCount += 1;
    }
    cursor += r.length;
  }

  const chatterTransitionCount = shortRun1FrameCount;
  const chatterRatioPct =
    visemeChangeCount === 0
      ? 0
      : roundDet((chatterTransitionCount / (visemeChangeCount + 1)) * 100, 2);
  const visemeChangesPerSec = roundDet(visemeChangeCount / effectiveDurationSec, 2);

  // 3. Apertures & emphasis/wide mask for blink avoidance
  const apertures = mergedVisemes.map((v) => getVisemeAperture(safeCfg.languageMode, v));
  const emphasisOrWide = mergedVisemes.map((_v, f) => rawFrameEmphasis[f] || apertures[f] >= 0.85);

  // 4. Secondary rig: blink
  const blinkTrack = buildBlinkTrack(
    totalFrames,
    safeCfg.fps,
    safeCfg.blinkIntervalSec,
    safeCfg.blinkDurationFrames,
    safeCfg.avoidBlinkOnEmphasis,
    emphasisOrWide,
  );

  let blinkFramesCount = 0;
  let emphasisBlinkCollisionCount = 0;
  for (let f = 0; f < totalFrames; f += 1) {
    if (blinkTrack[f] !== "open") {
      blinkFramesCount += 1;
      if (emphasisOrWide[f]) emphasisBlinkCollisionCount += 1;
    }
  }
  const blinkCoveragePct = roundDet((blinkFramesCount / totalFrames) * 100, 2);

  // 5. Secondary rig: browOffset ∈ [-1, 1] with 3-frame smoothing
  const rawBrow: number[] = new Array(totalFrames).fill(0);
  if (safeCfg.browEmphasisGain > 0) {
    for (let f = 0; f < totalFrames; f += 1) {
      let base = 0;
      if (rawFrameEmphasis[f]) {
        base = 0.85 * safeCfg.browEmphasisGain;
      } else if (apertures[f] >= 0.7) {
        base = 0.45 * safeCfg.browEmphasisGain;
      } else if (mergedVisemes[f] === "Rest") {
        base = -0.1 * safeCfg.browEmphasisGain;
      } else {
        base = (apertures[f] - 0.35) * 0.4 * safeCfg.browEmphasisGain;
      }
      rawBrow[f] = base;
    }
  }

  // 6. Secondary rig: headPitchDeg ∈ [-15, 15], headRollDeg ∈ [-12, 12]
  const headPitch: number[] = new Array(totalFrames).fill(0);
  const headRoll: number[] = new Array(totalFrames).fill(0);
  if (safeCfg.headNodGain > 0) {
    let phraseParity = 1;
    let pulseStart = -100;
    let pulseAmp = 0;
    for (let f = 0; f < totalFrames; f += 1) {
      const prevRest = f === 0 || mergedVisemes[f - 1] === "Rest";
      const curSpeaking = mergedVisemes[f] !== "Rest";
      if ((prevRest && curSpeaking) || rawFrameEmphasis[f]) {
        pulseStart = f;
        pulseAmp = rawFrameEmphasis[f] ? 1.0 : 0.65;
        if (prevRest && curSpeaking) phraseParity *= -1;
      }
      const age = f - pulseStart;
      if (age >= 0 && age <= 10) {
        const env = Math.exp(-age * 0.28);
        const pitch =
          Math.sin((age / 10) * Math.PI * 1.6) * 11.5 * pulseAmp * env * safeCfg.headNodGain;
        const roll =
          Math.sin((age / 10) * Math.PI) *
          6.5 *
          pulseAmp *
          env *
          phraseParity *
          safeCfg.headNodGain;
        headPitch[f] = normalizeZero(roundDet(clamp(pitch, -15, 15), 2));
        headRoll[f] = normalizeZero(roundDet(clamp(roll, -12, 12), 2));
      } else if (curSpeaking) {
        const subtle = Math.sin((f / safeCfg.fps) * Math.PI * 2) * 1.2 * safeCfg.headNodGain;
        headPitch[f] = normalizeZero(roundDet(clamp(subtle, -15, 15), 2));
        headRoll[f] = normalizeZero(roundDet(clamp(subtle * 0.5 * phraseParity, -12, 12), 2));
      }
    }
  }

  // Assemble frames
  const frames: ExpressionFrameEntry[] = [];
  for (let f = 0; f < totalFrames; f += 1) {
    let brow = 0;
    if (safeCfg.browEmphasisGain > 0) {
      const prev = rawBrow[Math.max(0, f - 1)];
      const cur = rawBrow[f];
      const next = rawBrow[Math.min(totalFrames - 1, f + 1)];
      brow = normalizeZero(roundDet(clamp((prev + cur * 2 + next) / 4, -1, 1), 3));
    }
    frames.push({
      frameIndex: f,
      timeSec: roundDet(f / safeCfg.fps, 3),
      timecode: formatTimecode(f, safeCfg.fps),
      viseme: mergedVisemes[f],
      aperture: apertures[f],
      emphasis: rawFrameEmphasis[f],
      blinkState: blinkTrack[f],
      browOffset: brow,
      headPitchDeg: headPitch[f],
      headRollDeg: headRoll[f],
      isChatterFrame: isChatterFrame[f],
      isEmphasisBlinkCollision: blinkTrack[f] !== "open" && emphasisOrWide[f],
    });
  }

  // Distribution
  const visemeOrder = getVisemeOrder(safeCfg.languageMode);
  const counts = new Map<ExpressionViseme, number>();
  for (const v of visemeOrder) counts.set(v, 0);
  for (const v of mergedVisemes) counts.set(v, (counts.get(v) ?? 0) + 1);
  const visemeDistribution: ExpressionVisemeDistributionItem[] = visemeOrder.map((viseme) => {
    const count = counts.get(viseme) ?? 0;
    return {
      viseme,
      count,
      ratioPct: roundDet((count / totalFrames) * 100, 1),
    };
  });

  // 7. Quality & timing audit
  const phonemeCount = parse.phonemeCount;
  const avgFramesPerPhoneme = roundDet(totalFrames / Math.max(1, phonemeCount), 2);

  const findings: string[] = [];
  let verdict: ExpressionVerdict = "pass";

  if (avgFramesPerPhoneme < 1.0) {
    verdict = "fail";
    findings.push(`音素過密・尺破綻: 1音素あたり平均 ${avgFramesPerPhoneme} コマ（1.0 未満）`);
  }
  if (blinkCoveragePct > 45.0) {
    verdict = "fail";
    findings.push(`まばたき過密破綻: 占有率 ${blinkCoveragePct}%（45% 超過）`);
  }
  if (visemeChangesPerSec > 16.0) {
    verdict = "fail";
    findings.push(`口形切替過密破綻: ${visemeChangesPerSec} 回/秒（16.0 超過）`);
  }

  if (verdict !== "fail") {
    if (chatterRatioPct >= 20.0) {
      verdict = "warn";
      findings.push(`1コマチャタリング警告: ${chatterRatioPct}%（20% 以上）`);
    }
    if (visemeChangesPerSec > 10.0) {
      verdict = "warn";
      findings.push(`口形切替頻度警告: ${visemeChangesPerSec} 回/秒（10.0 超過）`);
    }
    if (blinkCoveragePct > 35.0) {
      verdict = "warn";
      findings.push(`まばたき過密警告: 占有率 ${blinkCoveragePct}%（35% 超過）`);
    }
    if (avgFramesPerPhoneme < 2.0) {
      verdict = "warn";
      findings.push(`音素密度注意: 1音素あたり平均 ${avgFramesPerPhoneme} コマ（2.0 未満）`);
    }
  }

  if (parse.unmappedCharCount > 0) {
    findings.push(`漢字 ${parse.unmappedCharCount} 文字が含まれています（かな読み入力推奨）。`);
  }
  if (emphasisBlinkCollisionCount > 0) {
    findings.push(
      `強調・大開口コマとまばたきの重複が ${emphasisBlinkCollisionCount} コマあります。`,
    );
  }
  if (findings.length === 0) {
    findings.push("尺・口形切替・まばたき密度すべて推奨基準内です。");
  }

  return {
    config: safeCfg,
    parse,
    totalFrames,
    effectiveDurationSec: roundDet(effectiveDurationSec, 3),
    frames,
    visemeOrder,
    visemeDistribution,
    phonemeCount,
    avgFramesPerPhoneme,
    rawVisemeChangeCount,
    visemeChangeCount,
    visemeChangesPerSec,
    chatterTransitionCount,
    shortRun2FrameCount,
    chatterRatioPct,
    blinkFramesCount,
    blinkCoveragePct,
    emphasisBlinkCollisionCount,
    verdict,
    findings,
  };
}

// ============================================================================
// Strict non-recursive O(N) JSON scanner
// ============================================================================

export interface StrictJsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export type StrictJsonScanResult =
  | {
      readonly ok: true;
      readonly value: unknown;
      readonly nodeCount: number;
      readonly maxDepth: number;
    }
  | { readonly ok: false; readonly error: string };

interface ObjectFrame {
  readonly kind: "object";
  readonly obj: Record<string, unknown>;
  readonly keys: Set<string>;
  state: "keyOrEnd" | "colon" | "value" | "commaOrEnd";
  pendingKey: string;
}

interface ArrayFrame {
  readonly kind: "array";
  readonly arr: unknown[];
  state: "valueOrEnd" | "commaOrEnd";
}

type ParserFrame = ObjectFrame | ArrayFrame;

export function scanStrictExpressionJson(
  rawInput: unknown,
  limits: StrictJsonScanLimits = {
    maxBytes: EXPRESSION_MAX_PACK_BYTES,
    maxNodes: EXPRESSION_MAX_PACK_NODES,
    maxDepth: EXPRESSION_MAX_PACK_DEPTH,
  },
): StrictJsonScanResult {
  if (typeof rawInput !== "string") {
    return { ok: false, error: "JSON 入力は文字列である必要があります。" };
  }
  if (rawInput.length === 0) {
    return { ok: false, error: "空の JSON 入力は読み込めません。" };
  }
  // Check UTF-8 byte length BEFORE stripping any leading BOM
  if (utf8ByteLength(rawInput) > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes} B UTF-8）を超えています。`,
    };
  }

  // Strip ONLY a single leading U+FEFF BOM
  const src = rawInput.charCodeAt(0) === 0xfeff ? rawInput.slice(1) : rawInput;
  if (src.length === 0) {
    return { ok: false, error: "BOM のみの入力は読み込めません。" };
  }
  if (src.charCodeAt(0) === 0xfeff) {
    return { ok: false, error: "二重 BOM は許可されていません。" };
  }

  const len = src.length;
  let i = 0;
  let nodeCount = 0;
  let maxDepthSeen = 0;
  const stack: ParserFrame[] = [];
  let hasRoot = false;
  let rootValue: unknown;

  const skipWs = (): void => {
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i += 1;
      else break;
    }
  };

  const countNode = (): string | null => {
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      return `JSON ノード数が上限（${limits.maxNodes}）を超えています。`;
    }
    return null;
  };

  const readHex4 = (): number | null => {
    if (i + 4 > len) return null;
    let val = 0;
    for (let k = 0; k < 4; k += 1) {
      const c = src.charCodeAt(i + k);
      let d = -1;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x37;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x57;
      if (d < 0) return null;
      val = (val << 4) | d;
    }
    i += 4;
    return val;
  };

  const parseString = (
    isKey: boolean,
  ): { ok: true; value: string } | { ok: false; error: string } => {
    if (src.charCodeAt(i) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符がありません。" };
    }
    i += 1;
    let out = "";
    while (i < len) {
      const code = src.charCodeAt(i);
      if (code === 0x22) {
        i += 1;
        return { ok: true, value: out };
      }
      if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
        return { ok: false, error: "文字列内に許可されない制御文字または内部 BOM があります。" };
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < len ? src.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "文字列内に孤立サロゲートがあります。" };
        }
        out += src[i] + src[i + 1];
        i += 2;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        return { ok: false, error: "文字列内に孤立サロゲートがあります。" };
      }
      if (code === 0x5c) {
        i += 1;
        if (i >= len) return { ok: false, error: "不完全なエスケープシーケンスです。" };
        const esc = src[i];
        i += 1;
        if (isKey && KEY_FORBIDDEN_SHORT_ESCAPE.has(esc)) {
          return { ok: false, error: `キー内の短縮エスケープ \\${esc} は禁止されています。` };
        }
        if (!isKey && VALUE_FORBIDDEN_SHORT_ESCAPE.has(esc)) {
          return { ok: false, error: `値内の短縮エスケープ \\${esc} は禁止されています。` };
        }
        switch (esc) {
          case '"':
            out += '"';
            break;
          case "\\":
            out += "\\";
            break;
          case "/":
            out += "/";
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "u": {
            const cu = readHex4();
            if (cu === null) return { ok: false, error: "不正な \\uXXXX エスケープです。" };
            if (cu <= 0x1f || (cu >= 0x7f && cu <= 0x9f) || cu === 0xfeff) {
              return {
                ok: false,
                error: "エスケープされた制御文字または内部 BOM は禁止されています。",
              };
            }
            if (cu >= 0xd800 && cu <= 0xdbff) {
              if (i + 2 > len || src[i] !== "\\" || src[i + 1] !== "u") {
                return { ok: false, error: "孤立上位サロゲートエスケープは禁止されています。" };
              }
              i += 2;
              const low = readHex4();
              if (low === null || low < 0xdc00 || low > 0xdfff) {
                return { ok: false, error: "不正なサロゲートペアエスケープです。" };
              }
              out += String.fromCharCode(cu, low);
            } else if (cu >= 0xdc00 && cu <= 0xdfff) {
              return { ok: false, error: "孤立下位サロゲートエスケープは禁止されています。" };
            } else {
              out += String.fromCharCode(cu);
            }
            break;
          }
          default:
            return { ok: false, error: `未知のエスケープシーケンス \\${esc} です。` };
        }
        continue;
      }
      out += src[i];
      i += 1;
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  };

  const parseNumber = (): { ok: true; value: number } | { ok: false; error: string } => {
    const start = i;
    if (src[i] === "-") i += 1;
    if (i >= len) return { ok: false, error: "数値が途中で終了しています。" };
    if (src[i] === "0") {
      i += 1;
      if (i < len && src[i] >= "0" && src[i] <= "9") {
        return { ok: false, error: "先頭ゼロ数値は許可されていません。" };
      }
    } else if (src[i] >= "1" && src[i] <= "9") {
      while (i < len && src[i] >= "0" && src[i] <= "9") i += 1;
    } else {
      return { ok: false, error: "数値形式が不正です。" };
    }
    if (i < len && src[i] === ".") {
      i += 1;
      if (i >= len || src[i] < "0" || src[i] > "9")
        return { ok: false, error: "小数部がありません。" };
      while (i < len && src[i] >= "0" && src[i] <= "9") i += 1;
    }
    if (i < len && (src[i] === "e" || src[i] === "E")) {
      i += 1;
      if (i < len && (src[i] === "+" || src[i] === "-")) i += 1;
      if (i >= len || src[i] < "0" || src[i] > "9")
        return { ok: false, error: "指数部がありません。" };
      while (i < len && src[i] >= "0" && src[i] <= "9") i += 1;
    }
    const token = src.slice(start, i);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `有限でない数値は許可されていません: ${token}` };
    }
    return { ok: true, value: normalizeZero(num) };
  };

  const attachValue = (val: unknown): void => {
    if (stack.length === 0) {
      rootValue = val;
      hasRoot = true;
      return;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      top.obj[top.pendingKey] = val;
      top.state = "commaOrEnd";
    } else {
      top.arr.push(val);
      top.state = "commaOrEnd";
    }
  };

  const startValue = (): { ok: true } | { ok: false; error: string } => {
    skipWs();
    if (i >= len) return { ok: false, error: "値が期待される位置で入力が終了しています。" };
    const ch = src[i];
    if (ch === "{") {
      const nextDepth = stack.length + 1;
      if (nextDepth > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています。` };
      }
      if (nextDepth > maxDepthSeen) maxDepthSeen = nextDepth;
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 1;
      stack.push({
        kind: "object",
        obj: Object.create(null) as Record<string, unknown>,
        keys: new Set(),
        state: "keyOrEnd",
        pendingKey: "",
      });
      return { ok: true };
    }
    if (ch === "[") {
      const nextDepth = stack.length + 1;
      if (nextDepth > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています。` };
      }
      if (nextDepth > maxDepthSeen) maxDepthSeen = nextDepth;
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 1;
      stack.push({ kind: "array", arr: [], state: "valueOrEnd" });
      return { ok: true };
    }
    if (ch === '"') {
      const s = parseString(false);
      if (!s.ok) return s;
      const err = countNode();
      if (err) return { ok: false, error: err };
      attachValue(s.value);
      return { ok: true };
    }
    if (ch === "t" && src.startsWith("true", i)) {
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 4;
      attachValue(true);
      return { ok: true };
    }
    if (ch === "f" && src.startsWith("false", i)) {
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 5;
      attachValue(false);
      return { ok: true };
    }
    if (ch === "n" && src.startsWith("null", i)) {
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 4;
      attachValue(null);
      return { ok: true };
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const n = parseNumber();
      if (!n.ok) return n;
      const err = countNode();
      if (err) return { ok: false, error: err };
      attachValue(n.value);
      return { ok: true };
    }
    return { ok: false, error: `予期しないトークン '${ch}' が検出されました。` };
  };

  const first = startValue();
  if (!first.ok) return first;

  while (stack.length > 0) {
    skipWs();
    if (i >= len) return { ok: false, error: "JSON が閉じられる前に入力が終了しました。" };
    const top = stack[stack.length - 1];
    const ch = src[i];

    if (top.kind === "object") {
      if (top.state === "keyOrEnd") {
        if (ch === "}") {
          i += 1;
          stack.pop();
          attachValue(top.obj);
          continue;
        }
        if (ch !== '"') return { ok: false, error: "オブジェクトキーが文字列ではありません。" };
        const keyRes = parseString(true);
        if (!keyRes.ok) return keyRes;
        const decodedKey = keyRes.value;
        if (POLLUTED_KEYS.has(decodedKey) || decodedKey === QUARANTINE_MARKER_KEY) {
          return { ok: false, error: `禁止キーが含まれています: ${decodedKey}` };
        }
        if (top.keys.has(decodedKey)) {
          return { ok: false, error: `重複キーが検出されました: ${decodedKey}` };
        }
        top.keys.add(decodedKey);
        top.pendingKey = decodedKey;
        top.state = "colon";
        continue;
      }
      if (top.state === "colon") {
        if (ch !== ":") return { ok: false, error: "キーの後に ':' がありません。" };
        i += 1;
        top.state = "value";
        const valRes = startValue();
        if (!valRes.ok) return valRes;
        continue;
      }
      if (top.state === "commaOrEnd") {
        if (ch === "}") {
          i += 1;
          stack.pop();
          attachValue(top.obj);
          continue;
        }
        if (ch === ",") {
          i += 1;
          skipWs();
          if (i >= len || src[i] === "}") {
            return { ok: false, error: "末尾カンマは許可されていません。" };
          }
          top.state = "keyOrEnd";
          continue;
        }
        return { ok: false, error: "オブジェクト内に ',' または '}' が必要です。" };
      }
    } else {
      if (top.state === "valueOrEnd") {
        if (ch === "]") {
          i += 1;
          stack.pop();
          attachValue(top.arr);
          continue;
        }
        const valRes = startValue();
        if (!valRes.ok) return valRes;
        continue;
      }
      if (top.state === "commaOrEnd") {
        if (ch === "]") {
          i += 1;
          stack.pop();
          attachValue(top.arr);
          continue;
        }
        if (ch === ",") {
          i += 1;
          skipWs();
          if (i >= len || src[i] === "]") {
            return { ok: false, error: "末尾カンマは許可されていません。" };
          }
          top.state = "valueOrEnd";
          continue;
        }
        return { ok: false, error: "配列内に ',' または ']' が必要です。" };
      }
    }
  }

  skipWs();
  if (i !== len || !hasRoot) {
    return { ok: false, error: "JSON 末尾に不要な文字が存在します。" };
  }

  return { ok: true, value: rootValue, nodeCount, maxDepth: maxDepthSeen };
}

// ============================================================================
// Exporters (JSON, CSV, Markdown, SVG) & Importer
// ============================================================================

function finiteOrNull(val: number): number | null {
  return Number.isFinite(val) ? normalizeZero(val) : null;
}

function formatMetric(val: number, digits = 2): string {
  return Number.isFinite(val) ? String(roundDet(val, digits)) : "—";
}

export function exportExpressionPackJson(
  config: ExpressionLipsyncConfig,
  evaluation: ExpressionLipsyncEvaluation,
): string {
  const payload = Object.create(null) as Record<string, unknown>;
  payload.format = EXPRESSION_LIPSYNC_PACK_FORMAT;
  payload.version = EXPRESSION_LIPSYNC_PACK_VERSION;
  payload.simulationNotice = EXPRESSION_LIPSYNC_SIMULATION_NOTICE;
  payload.config = cloneExpressionConfig(config);
  payload.metrics = {
    totalFrames: finiteOrNull(evaluation.totalFrames),
    phonemeCount: finiteOrNull(evaluation.phonemeCount),
    avgFramesPerPhoneme: finiteOrNull(evaluation.avgFramesPerPhoneme),
    visemeChangeCount: finiteOrNull(evaluation.visemeChangeCount),
    visemeChangesPerSec: finiteOrNull(evaluation.visemeChangesPerSec),
    chatterTransitionCount: finiteOrNull(evaluation.chatterTransitionCount),
    shortRun2FrameCount: finiteOrNull(evaluation.shortRun2FrameCount),
    chatterRatioPct: finiteOrNull(evaluation.chatterRatioPct),
    blinkFramesCount: finiteOrNull(evaluation.blinkFramesCount),
    blinkCoveragePct: finiteOrNull(evaluation.blinkCoveragePct),
    emphasisBlinkCollisionCount: finiteOrNull(evaluation.emphasisBlinkCollisionCount),
    verdict: evaluation.verdict,
  };
  payload.frames = evaluation.frames.map((fr) => ({
    frameIndex: fr.frameIndex,
    timeSec: finiteOrNull(fr.timeSec),
    timecode: fr.timecode,
    viseme: fr.viseme,
    aperture: finiteOrNull(fr.aperture),
    emphasis: fr.emphasis,
    blinkState: fr.blinkState,
    browOffset: finiteOrNull(fr.browOffset),
    headPitchDeg: finiteOrNull(fr.headPitchDeg),
    headRollDeg: finiteOrNull(fr.headRollDeg),
  }));
  return JSON.stringify(payload, null, 2);
}

export function importExpressionPackJson(
  rawJson: unknown,
): { ok: true; value: ExpressionLipsyncConfig } | { ok: false; error: string } {
  const scan = scanStrictExpressionJson(rawJson, {
    maxBytes: EXPRESSION_MAX_PACK_BYTES,
    maxNodes: EXPRESSION_MAX_PACK_NODES,
    maxDepth: EXPRESSION_MAX_PACK_DEPTH,
  });
  if (!scan.ok) return scan;
  if (!isPlainObject(scan.value)) {
    return { ok: false, error: "設定パックはオブジェクト形式である必要があります。" };
  }
  const obj = scan.value;
  for (const k of Object.keys(obj)) {
    if (!ALLOWED_PACK_KEYS.has(k)) {
      return { ok: false, error: `設定パックに未知のキーがあります: ${k}` };
    }
  }
  if (obj.format !== EXPRESSION_LIPSYNC_PACK_FORMAT) {
    return { ok: false, error: "設定パックの format が一致しません。" };
  }
  if (obj.version !== EXPRESSION_LIPSYNC_PACK_VERSION) {
    return { ok: false, error: "設定パックの version が一致しません。" };
  }
  if (typeof obj.simulationNotice !== "string" || obj.simulationNotice.length === 0) {
    return { ok: false, error: "シミュレーション注記が欠落しています。" };
  }
  if (!Object.hasOwn(obj, "config")) {
    return { ok: false, error: "設定本体（config）が欠落しています。" };
  }
  return validateExpressionLipsyncConfig(obj.config);
}

// Single-pass /gi regex preserving https?:// while scrubbing file://, POSIX, Windows, UNC, and ~/
const SINGLE_PASS_PATH_SCRUB_RE =
  /(https?:\/\/[^\s"'<>]+)|(?:file:\/\/[^\s"'<>]*|\\\\[^\s"'<>]+|\/Users\/[^\s"'<>]*|\/home\/[^\s"'<>]*|~\/[^\s"'<>]*|[A-Za-z]:[\\/][^\s"'<>]*)/gi;

export function scrubLocalPaths(text: string): string {
  return text.replace(SINGLE_PASS_PATH_SCRUB_RE, (_full, urlGroup: string | undefined) =>
    urlGroup ? urlGroup : "[path]",
  );
}

const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

function isInvisibleOrCtrlCode(code: number, includeExtended: boolean): boolean {
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  if (
    code === 0x00a0 ||
    (code >= 0x200b && code <= 0x200d) ||
    (code >= 0x202a && code <= 0x202f) ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  ) {
    return true;
  }
  if (
    includeExtended &&
    (code === 0x00ad ||
      code === 0x034f ||
      code === 0x1680 ||
      code === 0x180e ||
      (code >= 0x2060 && code <= 0x2069))
  ) {
    return true;
  }
  return false;
}

function stripLeadingInvisibleForCsv(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    // NEVER skip TAB (0x09), LF (0x0a), or CR (0x0d)
    if (code === 0x09 || code === 0x0a || code === 0x0d) break;
    if (code === 0x20 || isInvisibleOrCtrlCode(code, true)) idx += 1;
    else break;
  }
  return text.slice(idx);
}

function escapeCsvCell(raw: string): string {
  const withoutBom = raw.replace(/\uFEFF/g, "");
  const scrubbed = scrubLocalPaths(withoutBom);
  const needsFormulaGuard = (() => {
    if (scrubbed.length === 0) return false;
    // Strict leading '-' pure negative exemption (NO .trim()!)
    if (scrubbed[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(scrubbed)) return false;
    const lead = scrubbed[0];
    if (lead === "\t" || lead === "\r" || lead === "\n") return true;
    const stripped = stripLeadingInvisibleForCsv(scrubbed);
    if (stripped.length === 0) return false;
    const eff = stripped[0];
    return (
      eff === "\t" ||
      eff === "\r" ||
      eff === "\n" ||
      eff === "=" ||
      eff === "+" ||
      eff === "-" ||
      eff === "@"
    );
  })();
  const guarded = needsFormulaGuard ? `'${scrubbed}` : scrubbed;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function exportExpressionCsv(
  config: ExpressionLipsyncConfig,
  evaluation: ExpressionLipsyncEvaluation,
): string {
  const rows: string[][] = [
    ["項目", "値", "注記"],
    ["注記", EXPRESSION_LIPSYNC_SIMULATION_NOTICE, ""],
    ["ラベル", config.label, ""],
    ["言語方式", LANGUAGE_MODE_LABELS[config.languageMode], config.languageMode],
    ["台詞", config.scriptText, `音素数 ${evaluation.phonemeCount}`],
    ["FPS", formatMetric(config.fps, 0), `総コマ ${evaluation.totalFrames}`],
    [
      "発話尺(秒)",
      formatMetric(config.durationSec, 2),
      `実尺 ${formatMetric(evaluation.effectiveDurationSec, 3)}`,
    ],
    ["コマ打ち", `${config.komaStep}コマ`, ""],
    ["最小口形保持(コマ)", formatMetric(config.minVisemeHoldFrames, 0), ""],
    [
      "口形切替回数",
      formatMetric(evaluation.visemeChangeCount, 0),
      `${formatMetric(evaluation.visemeChangesPerSec, 2)} 回/秒`,
    ],
    [
      "チャタリング(1コマ孤立)",
      formatMetric(evaluation.chatterTransitionCount, 0),
      `${formatMetric(evaluation.chatterRatioPct, 2)}%`,
    ],
    [
      "まばたき占有率(%)",
      formatMetric(evaluation.blinkCoveragePct, 2),
      `衝突 ${evaluation.emphasisBlinkCollisionCount} コマ`,
    ],
    ["合否判定", evaluation.verdict, evaluation.findings.join(" / ")],
    [],
    [
      "Frame",
      "Timecode",
      "Time(s)",
      "Viseme",
      "Aperture",
      "Emphasis",
      "Blink",
      "BrowOffset",
      "HeadPitchDeg",
      "HeadRollDeg",
    ],
  ];

  for (const fr of evaluation.frames) {
    rows.push([
      formatMetric(fr.frameIndex + 1, 0),
      fr.timecode,
      formatMetric(fr.timeSec, 3),
      fr.viseme,
      formatMetric(fr.aperture, 2),
      fr.emphasis ? "1" : "0",
      fr.blinkState,
      formatMetric(fr.browOffset, 3),
      formatMetric(fr.headPitchDeg, 2),
      formatMetric(fr.headRollDeg, 2),
    ]);
  }
  return `\uFEFF${rows.map((r) => r.map(escapeCsvCell).join(",")).join("\n")}`;
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  colon: ":",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const MD_DANGEROUS_SCHEME_RE =
  /(?:j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t|d\s*a\s*t\s*a|v\s*b\s*s\s*c\s*r\s*i\s*p\s*t|f\s*i\s*l\s*e)\s*:/i;

function decodeEntitiesOnce(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        if (code >= 0xd800 && code <= 0xdfff) return "";
        return String.fromCodePoint(code);
      }
      return full;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        if (code >= 0xd800 && code <= 0xdfff) return "";
        return String.fromCodePoint(code);
      }
      return full;
    }
    const lower = body.toLowerCase();
    return Object.hasOwn(NAMED_HTML_ENTITIES, lower) ? NAMED_HTML_ENTITIES[lower] : full;
  });
}

function stripMarkdownInvisibleChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    if (!isInvisibleOrCtrlCode(code, true)) out += text[i];
  }
  return out;
}

export function sanitizeExpressionMarkdownText(
  raw: string,
): { ok: true; text: string } | { ok: false; error: string } {
  // 1. Scrub local paths FIRST
  let cur = scrubLocalPaths(raw);
  // 2. Iteratively decode HTML entities + strip C0/C1/invisible (0x2060..0x2069 included), max 8 passes
  let converged = false;
  for (let i = 0; i < 8; i += 1) {
    const decoded = decodeEntitiesOnce(cur);
    const cleaned = stripMarkdownInvisibleChars(decoded);
    if (MD_DANGEROUS_SCHEME_RE.test(cleaned)) {
      return {
        ok: false,
        error: "Markdown 書き出しで危険なスキームが検出されたため遮断しました。",
      };
    }
    if (cleaned === cur) {
      converged = true;
      break;
    }
    cur = cleaned;
  }
  if (!converged) {
    return {
      ok: false,
      error: "Markdown 書き出しの文字参照正規化が収束しなかったため遮断しました。",
    };
  }
  const flat = cur.replace(/[\r\n]+/g, " ");
  const escaped = flat.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, (ch) => `\\${ch}`);
  return { ok: true, text: escaped };
}

export function exportExpressionMarkdown(
  config: ExpressionLipsyncConfig,
  evaluation: ExpressionLipsyncEvaluation,
): { ok: true; markdown: string } | { ok: false; error: string } {
  const safeLabel = sanitizeExpressionMarkdownText(config.label);
  if (!safeLabel.ok) return safeLabel;
  const safeScript = sanitizeExpressionMarkdownText(config.scriptText);
  if (!safeScript.ok) return safeScript;
  const safeFindings = sanitizeExpressionMarkdownText(evaluation.findings.join(" / "));
  if (!safeFindings.ok) return safeFindings;

  const lines: string[] = [
    "# 自動リップシンク音素・副次表情 演出指示書",
    "",
    `- 注記: ${EXPRESSION_LIPSYNC_SIMULATION_NOTICE}`,
    `- ラベル: ${safeLabel.text}`,
    `- 言語方式: ${LANGUAGE_MODE_LABELS[config.languageMode]}`,
    `- 台詞: ${safeScript.text}`,
    `- FPS / 尺 / 総コマ: ${formatMetric(config.fps, 0)}fps / ${formatMetric(config.durationSec, 2)}s / ${formatMetric(evaluation.totalFrames, 0)}コマ`,
    `- コマ打ち / 最小口形保持: ${config.komaStep}コマ / ${formatMetric(config.minVisemeHoldFrames, 0)}コマ`,
    `- 音素数 / 平均コマ: ${formatMetric(evaluation.phonemeCount, 0)} / ${formatMetric(evaluation.avgFramesPerPhoneme, 2)}`,
    `- 口形切替回数 / 頻度: ${formatMetric(evaluation.visemeChangeCount, 0)}回 / ${formatMetric(evaluation.visemeChangesPerSec, 2)}回/秒`,
    `- チャタリング（1コマ孤立）: ${formatMetric(evaluation.chatterTransitionCount, 0)}回（${formatMetric(evaluation.chatterRatioPct, 2)}%）`,
    `- まばたき占有率 / 強調衝突: ${formatMetric(evaluation.blinkCoveragePct, 2)}% / ${formatMetric(evaluation.emphasisBlinkCollisionCount, 0)}コマ`,
    `- 判定: ${evaluation.verdict}（${safeFindings.text}）`,
    "",
    "| コマ | タイムコード | 口形 | 開口度 | まばたき | 眉 | 頭Pitch | 頭Roll |",
    "| ---: | :--- | :--- | ---: | :--- | ---: | ---: | ---: |",
  ];

  const previewLimit = Math.min(evaluation.frames.length, 120);
  for (let i = 0; i < previewLimit; i += 1) {
    const fr = evaluation.frames[i];
    lines.push(
      `| ${fr.frameIndex + 1} | ${fr.timecode} | ${fr.viseme} | ${formatMetric(fr.aperture, 2)} | ${fr.blinkState} | ${formatMetric(fr.browOffset, 2)} | ${formatMetric(fr.headPitchDeg, 1)} | ${formatMetric(fr.headRollDeg, 1)} |`,
    );
  }
  return { ok: true, markdown: lines.join("\n") };
}

function escapeXml(raw: string): string {
  return stripXmlInvalidControlChars(scrubLocalPaths(raw))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildVisemeHexColor(viseme: ExpressionViseme, light: boolean): string {
  if (viseme === "Rest") return light ? "#cbd5e1" : "#343841";
  if (viseme === "A") return light ? "#dc2626" : "#f07171";
  if (viseme === "I") return light ? "#2563eb" : "#4b8df8";
  if (viseme === "U") return light ? "#7c3aed" : "#c084fc";
  if (viseme === "E") return light ? "#059669" : "#3fb97a";
  if (viseme === "O") return light ? "#d97706" : "#d9a441";
  if (viseme === "BMP") return light ? "#475569" : "#64748b";
  if (viseme === "FV") return light ? "#0284c7" : "#38bdf8";
  if (viseme === "L") return light ? "#65a30d" : "#84cc16";
  return light ? "#db2777" : "#f472b6"; // WQ
}

/**
 * Self-contained X-Sheet & Aperture SVG export.
 * Strictly resolved HEX colors only (zero var(, url(, <clipPath, <script, on*=).
 */
export function exportExpressionSvg(
  config: ExpressionLipsyncConfig,
  evaluation: ExpressionLipsyncEvaluation,
  theme: "dark" | "light" = "dark",
): string {
  const light = theme === "light";
  const pal = light
    ? {
        bg: "#f6f8fb",
        card: "#ffffff",
        border: "#cbd5e1",
        grid: "#e2e8f0",
        text: "#0f172a",
        sub: "#334155",
        blink: "#7c3aed",
        brow: "#059669",
        head: "#2563eb",
        aperture: "#d97706",
        chatter: "#dc2626",
        ok: "#065f46",
        warn: "#92400e",
        fail: "#991b1b",
      }
    : {
        bg: "#141518",
        card: "#1e2024",
        border: "#343841",
        grid: "#2b2f37",
        text: "#e6e8ec",
        sub: "#b0b6c2",
        blink: "#c084fc",
        brow: "#3fb97a",
        head: "#4b8df8",
        aperture: "#d9a441",
        chatter: "#e05a5a",
        ok: "#3fb97a",
        warn: "#d9a441",
        fail: "#e05a5a",
      };

  const w = 680;
  const h = 300;
  const padX = 56;
  const trackW = w - padX - 18;
  const total = Math.max(1, evaluation.frames.length);
  const cellW = trackW / total;

  const visemeRects = evaluation.frames
    .map((fr, idx) => {
      const x = roundDet(padX + idx * cellW, 2);
      const cw = roundDet(Math.max(1, cellW - 0.5), 2);
      const fill = buildVisemeHexColor(fr.viseme, light);
      const marker = fr.isChatterFrame
        ? `<rect x="${x}" y="54" width="${cw}" height="4" fill="${pal.chatter}" />`
        : "";
      return `<rect x="${x}" y="60" width="${cw}" height="24" fill="${fill}" />${marker}`;
    })
    .join("");

  const blinkRects = evaluation.frames
    .map((fr, idx) => {
      if (fr.blinkState === "open") return "";
      const x = roundDet(padX + idx * cellW, 2);
      const cw = roundDet(Math.max(1, cellW - 0.4), 2);
      const bh = fr.blinkState === "closed" ? 16 : 9;
      const by = 96 + (16 - bh);
      return `<rect x="${x}" y="${by}" width="${cw}" height="${bh}" fill="${pal.blink}" />`;
    })
    .join("");

  const browPts = evaluation.frames
    .map((fr, idx) => {
      const x = roundDet(padX + (idx + 0.5) * cellW, 1);
      const y = roundDet(142 - fr.browOffset * 18, 1);
      return `${x},${y}`;
    })
    .join(" ");

  const headPts = evaluation.frames
    .map((fr, idx) => {
      const x = roundDet(padX + (idx + 0.5) * cellW, 1);
      const y = roundDet(190 - (fr.headPitchDeg / 15) * 16, 1);
      return `${x},${y}`;
    })
    .join(" ");

  const apPts = evaluation.frames
    .map((fr, idx) => {
      const x = roundDet(padX + (idx + 0.5) * cellW, 1);
      const y = roundDet(268 - fr.aperture * 42, 1);
      return `${x},${y}`;
    })
    .join(" ");

  const verdictColor =
    evaluation.verdict === "fail" ? pal.fail : evaluation.verdict === "warn" ? pal.warn : pal.ok;

  const title = escapeXml(
    `${config.label} (${config.fps}fps / ${evaluation.totalFrames}F / ${evaluation.verdict.toUpperCase()})`,
  );
  const notice = escapeXml(EXPRESSION_LIPSYNC_SIMULATION_NOTICE);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">`,
    `<title>${title}</title>`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${pal.bg}" />`,
    `<text x="16" y="22" fill="${pal.text}" font-size="12" font-family="sans-serif" font-weight="600">${title}</text>`,
    `<text x="16" y="38" fill="${pal.sub}" font-size="10" font-family="sans-serif">${notice}</text>`,
    `<circle cx="${w - 22}" cy="20" r="6" fill="${verdictColor}" />`,
    `<rect x="14" y="48" width="${w - 28}" height="168" rx="4" fill="${pal.card}" stroke="${pal.border}" stroke-width="1" />`,
    `<text x="20" y="76" fill="${pal.sub}" font-size="10" font-family="sans-serif">口形</text>`,
    `<text x="20" y="108" fill="${pal.sub}" font-size="10" font-family="sans-serif">まばたき</text>`,
    `<text x="20" y="146" fill="${pal.sub}" font-size="10" font-family="sans-serif">眉</text>`,
    `<text x="20" y="194" fill="${pal.sub}" font-size="10" font-family="sans-serif">頭傾き</text>`,
    visemeRects,
    `<rect x="${padX}" y="96" width="${trackW}" height="16" fill="${pal.grid}" />`,
    blinkRects,
    `<line x1="${padX}" y1="142" x2="${padX + trackW}" y2="142" stroke="${pal.grid}" stroke-dasharray="3 3" />`,
    `<polyline points="${browPts}" fill="none" stroke="${pal.brow}" stroke-width="1.8" />`,
    `<line x1="${padX}" y1="190" x2="${padX + trackW}" y2="190" stroke="${pal.grid}" stroke-dasharray="3 3" />`,
    `<polyline points="${headPts}" fill="none" stroke="${pal.head}" stroke-width="1.8" />`,
    `<rect x="14" y="224" width="${w - 28}" height="56" rx="4" fill="${pal.card}" stroke="${pal.border}" stroke-width="1" />`,
    `<text x="20" y="256" fill="${pal.sub}" font-size="10" font-family="sans-serif">開口度</text>`,
    `<polyline points="${apPts}" fill="none" stroke="${pal.aperture}" stroke-width="1.8" />`,
    `<text x="16" y="294" fill="${pal.sub}" font-size="10" font-family="sans-serif">音素:${evaluation.phonemeCount} / 切替:${evaluation.visemeChangeCount}(${formatMetric(evaluation.visemeChangesPerSec, 1)}/s) / チャタ:${evaluation.chatterTransitionCount}(${formatMetric(evaluation.chatterRatioPct, 1)}%) / 瞬目:${formatMetric(evaluation.blinkCoveragePct, 1)}%</text>`,
    `</svg>`,
  ].join("");
}
