import type { SubtitleCueDto } from "../../generated/bindings";
import {
  formatAssTimestamp,
  formatSrtTimestamp,
  formatVttTimestamp,
  normalizeSubtitleRawText,
} from "./subtitleFileCodec";

// ---------------------------------------------------------------------------
// Subtitle Localization Domain Engine (Issue #1258)
// Pure deterministic multilingual track model, Netflix/broadcast CPS & line QC,
// glossary consistency checker, safe single/bilingual SRT/VTT/ASS & CSV/Markdown
// worksheet exporters, and strict O(N) pre-parse JSON pack round-trip codec.
// ---------------------------------------------------------------------------

export const SUBTITLE_L10N_PACK_FORMAT = "shitateya-subtitle-l10n" as const;
export const SUBTITLE_L10N_PACK_VERSION = 1 as const;

export const MAX_TARGET_LANGUAGES = 16;
export const MAX_GLOSSARY_ENTRIES = 128;
export const MAX_L10N_JSON_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_L10N_JSON_DEPTH = 16;
export const MAX_L10N_JSON_NODES = 10_000;

export const MAX_LANGUAGE_CODE_LENGTH = 32;
export const MAX_LANGUAGE_LABEL_LENGTH = 48;
export const MAX_TRANSLATION_TEXT_LENGTH = 4_000;
export const MAX_TRANSLATION_NOTE_LENGTH = 500;
export const MAX_GLOSSARY_TERM_LENGTH = 120;
export const MAX_GLOSSARY_NOTE_LENGTH = 240;

export const MIN_QC_CPS = 1;
export const MAX_QC_CPS = 60;
export const MIN_QC_CHARS_PER_LINE = 4;
export const MAX_QC_CHARS_PER_LINE = 120;
export const MIN_QC_LINES = 1;
export const MAX_QC_LINES = 6;

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BCP47_TAG_PATTERN = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const CJK_PRIMARY_SUBTAGS = new Set(["ja", "zh", "ko"]);
const CJK_CHAR_PATTERN =
  /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: Explicit C0/DEL control character filter
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: Explicit global C0/DEL control character filter
const CONTROL_CHAR_PATTERN_GLOBAL = /[\u0000-\u001F\u007F]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: Explicit ASS control char filter preserving \n (handled separately)
const ASS_CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export type TranslationStatus = "untranslated" | "draft" | "reviewed" | "approved";

export const TRANSLATION_STATUSES: readonly TranslationStatus[] = Object.freeze([
  "untranslated",
  "draft",
  "reviewed",
  "approved",
]);

export interface LanguageQcThresholds {
  readonly maxCps: number;
  readonly maxCharsPerLine: number;
  readonly maxLines: number;
}

export interface TargetLanguageSpec {
  readonly code: string;
  readonly label: string;
  readonly thresholds: LanguageQcThresholds;
}

export interface LocalizedCueEntry {
  readonly text: string;
  readonly status: TranslationStatus;
  readonly note: string;
}

export interface GlossaryEntry {
  readonly id: string;
  readonly sourceTerm: string;
  readonly translations: Readonly<Record<string, string>>;
  readonly note: string;
}

export interface SubtitleLocalizationData {
  baseLanguageCode: string;
  languages: TargetLanguageSpec[];
  translations: Record<string, Record<string, LocalizedCueEntry>>;
  glossary: GlossaryEntry[];
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

export const DEFAULT_TARGET_LANGUAGES: readonly TargetLanguageSpec[] = Object.freeze([
  {
    code: "en",
    label: "English",
    thresholds: { maxCps: 17, maxCharsPerLine: 42, maxLines: 2 },
  },
  {
    code: "zh-Hans",
    label: "簡体字中国語",
    thresholds: { maxCps: 6, maxCharsPerLine: 16, maxLines: 2 },
  },
  {
    code: "ko",
    label: "韓国語",
    thresholds: { maxCps: 12, maxCharsPerLine: 16, maxLines: 2 },
  },
  {
    code: "es",
    label: "スペイン語",
    thresholds: { maxCps: 17, maxCharsPerLine: 42, maxLines: 2 },
  },
]);

export function getDefaultQcThresholdsForLanguage(langCode: string): LanguageQcThresholds {
  const primary = langCode.trim().toLowerCase().split("-")[0] ?? "";
  if (primary === "ja") return { maxCps: 4.5, maxCharsPerLine: 16, maxLines: 2 };
  if (primary === "zh") return { maxCps: 6, maxCharsPerLine: 16, maxLines: 2 };
  if (primary === "ko") return { maxCps: 12, maxCharsPerLine: 16, maxLines: 2 };
  if (primary === "en" || primary === "es") {
    return { maxCps: 17, maxCharsPerLine: 42, maxLines: 2 };
  }
  return { maxCps: 15, maxCharsPerLine: 38, maxLines: 2 };
}

export function isCjkLanguage(langCode: string): boolean {
  const primary = langCode.trim().toLowerCase().split("-")[0] ?? "";
  return CJK_PRIMARY_SUBTAGS.has(primary);
}

export function isDangerousObjectKey(key: string): boolean {
  return DANGEROUS_KEYS.has(key);
}

export function createDefaultLocalizationData(baseLanguageCode = "ja"): SubtitleLocalizationData {
  const translations: Record<string, Record<string, LocalizedCueEntry>> = {};
  for (const lang of DEFAULT_TARGET_LANGUAGES) {
    translations[lang.code] = {};
  }
  return {
    baseLanguageCode,
    languages: DEFAULT_TARGET_LANGUAGES.map((lang) => ({
      code: lang.code,
      label: lang.label,
      thresholds: { ...lang.thresholds },
    })),
    translations,
    glossary: [],
  };
}

export function cloneLocalizationData(data: SubtitleLocalizationData): SubtitleLocalizationData {
  const translations: Record<string, Record<string, LocalizedCueEntry>> = {};
  for (const [langCode, cueMap] of Object.entries(data.translations)) {
    if (isDangerousObjectKey(langCode)) continue;
    const copiedMap: Record<string, LocalizedCueEntry> = {};
    for (const [cueId, entry] of Object.entries(cueMap)) {
      if (isDangerousObjectKey(cueId)) continue;
      copiedMap[cueId] = { text: entry.text, status: entry.status, note: entry.note };
    }
    translations[langCode] = copiedMap;
  }

  return {
    baseLanguageCode: data.baseLanguageCode,
    languages: data.languages.map((lang) => ({
      code: lang.code,
      label: lang.label,
      thresholds: { ...lang.thresholds },
    })),
    translations,
    glossary: data.glossary.map((entry) => {
      const nextTranslations: Record<string, string> = {};
      for (const [k, v] of Object.entries(entry.translations)) {
        if (!isDangerousObjectKey(k)) nextTranslations[k] = v;
      }
      return {
        id: entry.id,
        sourceTerm: entry.sourceTerm,
        translations: nextTranslations,
        note: entry.note,
      };
    }),
  };
}

export function validateBcp47Tag(raw: string): ValidationResult<string> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "言語コードを入力してください" };
  }
  if (trimmed.length > MAX_LANGUAGE_CODE_LENGTH) {
    return { ok: false, error: `言語コードは ${MAX_LANGUAGE_CODE_LENGTH} 文字以内にしてください` };
  }
  if (CONTROL_CHAR_PATTERN.test(trimmed)) {
    return { ok: false, error: "言語コードに制御文字は使用できません" };
  }
  if (isDangerousObjectKey(trimmed)) {
    return { ok: false, error: "使用できない言語コードです" };
  }
  if (!BCP47_TAG_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error: "言語コードは BCP-47 形式（例: en, fr, pt-BR, zh-Hant）で入力してください",
    };
  }
  return { ok: true, value: trimmed };
}

export function validateLanguageSpecInput(input: {
  code: string;
  label: string;
  baseLanguageCode: string;
  existingLanguages: readonly TargetLanguageSpec[];
}): ValidationResult<TargetLanguageSpec> {
  const codeResult = validateBcp47Tag(input.code);
  if (!codeResult.ok) return codeResult;

  const label = input.label.trim();
  if (!label || label.length > MAX_LANGUAGE_LABEL_LENGTH) {
    return {
      ok: false,
      error: `表示名は 1〜${MAX_LANGUAGE_LABEL_LENGTH} 文字で入力してください`,
    };
  }
  if (CONTROL_CHAR_PATTERN.test(label)) {
    return { ok: false, error: "表示名に制御文字は使用できません" };
  }
  if (input.existingLanguages.length >= MAX_TARGET_LANGUAGES) {
    return { ok: false, error: `翻訳対象言語は最大 ${MAX_TARGET_LANGUAGES} 言語までです` };
  }

  const lowerCode = codeResult.value.toLowerCase();
  if (lowerCode === input.baseLanguageCode.trim().toLowerCase()) {
    return { ok: false, error: "基準言語と同じ言語コードは追加できません" };
  }
  if (input.existingLanguages.some((l) => l.code.toLowerCase() === lowerCode)) {
    return { ok: false, error: `言語コード「${codeResult.value}」はすでに追加されています` };
  }

  return {
    ok: true,
    value: {
      code: codeResult.value,
      label,
      thresholds: getDefaultQcThresholdsForLanguage(codeResult.value),
    },
  };
}

function parseStrictFiniteNumber(raw: string | number): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  const normalized = raw
    .trim()
    .replace(/[０-９．－]/g, (ch) =>
      ch === "．" ? "." : ch === "－" ? "-" : String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
    );
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

export function validateQcThresholdsInput(input: {
  maxCps: string | number;
  maxCharsPerLine: string | number;
  maxLines: string | number;
}): ValidationResult<LanguageQcThresholds> {
  const maxCps = parseStrictFiniteNumber(input.maxCps);
  if (maxCps === null || maxCps < MIN_QC_CPS || maxCps > MAX_QC_CPS) {
    return {
      ok: false,
      error: `読了速度上限は ${MIN_QC_CPS}〜${MAX_QC_CPS} の数値で入力してください`,
    };
  }
  const roundedCps = Math.round(maxCps * 10) / 10;

  const maxCharsPerLine = parseStrictFiniteNumber(input.maxCharsPerLine);
  if (
    maxCharsPerLine === null ||
    !Number.isInteger(maxCharsPerLine) ||
    maxCharsPerLine < MIN_QC_CHARS_PER_LINE ||
    maxCharsPerLine > MAX_QC_CHARS_PER_LINE
  ) {
    return {
      ok: false,
      error: `1 行文字数上限は ${MIN_QC_CHARS_PER_LINE}〜${MAX_QC_CHARS_PER_LINE} の整数で入力してください`,
    };
  }

  const maxLines = parseStrictFiniteNumber(input.maxLines);
  if (
    maxLines === null ||
    !Number.isInteger(maxLines) ||
    maxLines < MIN_QC_LINES ||
    maxLines > MAX_QC_LINES
  ) {
    return {
      ok: false,
      error: `最大行数は ${MIN_QC_LINES}〜${MAX_QC_LINES} の整数で入力してください`,
    };
  }

  return {
    ok: true,
    value: {
      maxCps: roundedCps,
      maxCharsPerLine,
      maxLines,
    },
  };
}

export function validateGlossaryEntryInput(input: {
  sourceTerm: string;
  translations: Readonly<Record<string, string>>;
  note: string;
}): ValidationResult<{
  sourceTerm: string;
  translations: Record<string, string>;
  note: string;
}> {
  const sourceTerm = input.sourceTerm.trim();
  if (!sourceTerm || sourceTerm.length > MAX_GLOSSARY_TERM_LENGTH) {
    return {
      ok: false,
      error: `原文用語は 1〜${MAX_GLOSSARY_TERM_LENGTH} 文字で入力してください`,
    };
  }
  if (CONTROL_CHAR_PATTERN.test(sourceTerm) || isDangerousObjectKey(sourceTerm)) {
    return { ok: false, error: "原文用語に使用できない文字が含まれています" };
  }

  const note = input.note.trim();
  if (note.length > MAX_GLOSSARY_NOTE_LENGTH) {
    return {
      ok: false,
      error: `補足メモは ${MAX_GLOSSARY_NOTE_LENGTH} 文字以内にしてください`,
    };
  }
  if (CONTROL_CHAR_PATTERN.test(note)) {
    return { ok: false, error: "補足メモに制御文字や改行は使用できません" };
  }

  const cleanTranslations: Record<string, string> = {};
  for (const [langKey, rawVal] of Object.entries(input.translations)) {
    if (isDangerousObjectKey(langKey)) {
      return { ok: false, error: "指定訳語の言語キーが不正です" };
    }
    const langRes = validateBcp47Tag(langKey);
    if (!langRes.ok) {
      return { ok: false, error: `指定訳語の言語コードが不正です: ${langKey}` };
    }
    const val = typeof rawVal === "string" ? rawVal.trim() : "";
    if (!val) continue;
    if (val.length > MAX_GLOSSARY_TERM_LENGTH) {
      return {
        ok: false,
        error: `指定訳語（${langRes.value}）は ${MAX_GLOSSARY_TERM_LENGTH} 文字以内にしてください`,
      };
    }
    if (CONTROL_CHAR_PATTERN.test(val)) {
      return {
        ok: false,
        error: `指定訳語（${langRes.value}）に制御文字や改行は使用できません`,
      };
    }
    cleanTranslations[langRes.value] = val;
  }

  return { ok: true, value: { sourceTerm, translations: cleanTranslations, note } };
}

function countCodePoints(text: string): number {
  return Array.from(text).length;
}

function normalizeLineText(line: string, langCode: string): string {
  if (isCjkLanguage(langCode)) {
    return line.replace(/\s+/g, "");
  }
  return line.replace(/[ \t\f\v\u3000]+/g, " ").trim();
}

export function splitNormalizedCueLines(text: string): string[] {
  const normalized = normalizeSubtitleRawText(text);
  const rawLines = normalized.split("\n");
  let start = 0;
  let end = rawLines.length;
  while (start < end && rawLines[start].trim() === "") start += 1;
  while (end > start && rawLines[end - 1].trim() === "") end -= 1;
  return rawLines.slice(start, end);
}

export function countReadingChars(text: string, langCode: string): number {
  const lines = splitNormalizedCueLines(text);
  if (lines.length === 0) return 0;
  return lines.reduce((sum, line) => sum + countCodePoints(normalizeLineText(line, langCode)), 0);
}

function isPureAsciiPhrase(term: string): boolean {
  return /^[A-Za-z0-9\s\-']+$/u.test(term) && !CJK_CHAR_PATTERN.test(term);
}

function isAsciiWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[A-Za-z0-9]/.test(ch);
}

export function containsGlossaryTerm(haystack: string, term: string): boolean {
  const cleanTerm = term.trim();
  if (!cleanTerm) return false;
  const flatHaystack = normalizeSubtitleRawText(haystack).replace(/\n+/g, " ");
  if (isPureAsciiPhrase(cleanTerm)) {
    const lowerHay = flatHaystack.toLowerCase();
    const lowerTerm = cleanTerm.toLowerCase();
    let idx = lowerHay.indexOf(lowerTerm);
    while (idx !== -1) {
      const before = idx > 0 ? lowerHay[idx - 1] : undefined;
      const after = lowerHay[idx + lowerTerm.length];
      if (!isAsciiWordChar(before) && !isAsciiWordChar(after)) {
        return true;
      }
      idx = lowerHay.indexOf(lowerTerm, idx + 1);
    }
    return false;
  }
  return flatHaystack.includes(cleanTerm);
}

export function applyGlossaryTermToTranslation(
  currentText: string,
  targetTerm: string,
  langCode: string,
): { text: string; changed: boolean } {
  const cleanTerm = targetTerm.trim();
  if (!cleanTerm) return { text: currentText, changed: false };
  if (containsGlossaryTerm(currentText, cleanTerm)) {
    return { text: currentText, changed: false };
  }
  const trimmedCurrent = currentText.trimEnd();
  if (!trimmedCurrent) {
    return { text: cleanTerm, changed: true };
  }
  if (isCjkLanguage(langCode)) {
    return { text: `${trimmedCurrent}${cleanTerm}`, changed: true };
  }
  const separator = /\s$/.test(currentText) ? "" : " ";
  return { text: `${trimmedCurrent}${separator}${cleanTerm}`, changed: true };
}

export type LocalizedQcIssueCode =
  | "untranslated"
  | "empty_duration"
  | "cps_exceeded"
  | "line_too_long"
  | "too_many_lines"
  | "glossary_mismatch";

export interface LocalizedQcIssue {
  readonly code: LocalizedQcIssueCode;
  readonly labelJa: string;
  readonly detailJa: string;
}

export interface GlossaryWarning {
  readonly entryId: string;
  readonly sourceTerm: string;
  readonly targetTerm: string;
}

export interface LocalizedCueQcResult {
  readonly cueId: string;
  readonly text: string;
  readonly status: TranslationStatus;
  readonly note: string;
  readonly cps: number | null;
  readonly readingChars: number;
  readonly maxLineLength: number;
  readonly lineCount: number;
  readonly issues: readonly LocalizedQcIssue[];
  readonly glossaryWarnings: readonly GlossaryWarning[];
}

export interface LocalizedTrackQcReport {
  readonly langCode: string;
  readonly thresholds: LanguageQcThresholds;
  readonly totalCues: number;
  readonly translatedCount: number;
  readonly reviewedCount: number;
  readonly approvedCount: number;
  readonly untranslatedCount: number;
  readonly progressPercent: number;
  readonly approvedPercent: number;
  readonly issueCueCount: number;
  readonly counts: {
    readonly cpsExceeded: number;
    readonly lineTooLong: number;
    readonly tooManyLines: number;
    readonly untranslated: number;
    readonly emptyDuration: number;
    readonly glossaryMismatch: number;
  };
  readonly orphanCueIds: readonly string[];
  readonly byCueId: Readonly<Record<string, LocalizedCueQcResult>>;
}

function compareCuesChronologically(a: SubtitleCueDto, b: SubtitleCueDto): number {
  if (a.startMs !== b.startMs) return a.startMs - b.startMs;
  if (a.endMs !== b.endMs) return a.endMs - b.endMs;
  return a.id.localeCompare(b.id);
}

function resolveActiveCues(baseCues: readonly SubtitleCueDto[]): SubtitleCueDto[] {
  return baseCues.filter((cue) => cue.text.trim().length > 0).sort(compareCuesChronologically);
}

export function collectOrphanCueIds(
  baseCues: readonly SubtitleCueDto[],
  data: SubtitleLocalizationData,
): string[] {
  const activeIds = new Set(baseCues.filter((cue) => cue.text.trim().length > 0).map((c) => c.id));
  const orphanSet = new Set<string>();
  for (const cueMap of Object.values(data.translations)) {
    for (const cueId of Object.keys(cueMap)) {
      if (!activeIds.has(cueId)) orphanSet.add(cueId);
    }
  }
  return [...orphanSet].sort();
}

export function analyzeLocalizedTrackQc(
  baseCues: readonly SubtitleCueDto[],
  data: SubtitleLocalizationData,
  langCode: string,
): LocalizedTrackQcReport {
  const langSpec = data.languages.find((l) => l.code === langCode);
  const thresholds = langSpec?.thresholds ?? getDefaultQcThresholdsForLanguage(langCode);
  const cueMap = data.translations[langCode] ?? {};
  const activeCues = resolveActiveCues(baseCues);
  const orphanCueIds = collectOrphanCueIds(baseCues, data);

  const byCueId: Record<string, LocalizedCueQcResult> = {};
  let translatedCount = 0;
  let reviewedCount = 0;
  let approvedCount = 0;
  let untranslatedCount = 0;
  let issueCueCount = 0;
  let cpsExceeded = 0;
  let lineTooLong = 0;
  let tooManyLines = 0;
  let emptyDuration = 0;
  let glossaryMismatch = 0;

  for (const cue of activeCues) {
    const entry = cueMap[cue.id];
    const rawText = entry?.text ?? "";
    const trimmed = rawText.trim();
    const status: TranslationStatus =
      trimmed.length === 0 ? "untranslated" : (entry?.status ?? "draft");
    const note = entry?.note ?? "";

    const validDuration =
      Number.isFinite(cue.startMs) && Number.isFinite(cue.endMs) && cue.endMs > cue.startMs;

    const issues: LocalizedQcIssue[] = [];
    const glossaryWarnings: GlossaryWarning[] = [];
    let cps: number | null = null;
    let readingChars = 0;
    let maxLineLength = 0;
    let lineCount = 0;

    if (!validDuration) {
      emptyDuration += 1;
      issues.push({
        code: "empty_duration",
        labelJa: "空尺",
        detailJa: "開始・終了時刻が無効または 0ms 以下です",
      });
    }

    if (trimmed.length === 0) {
      untranslatedCount += 1;
      issues.push({
        code: "untranslated",
        labelJa: "未翻訳",
        detailJa: "訳文が未入力です",
      });
    } else {
      translatedCount += 1;
      if (status === "reviewed") reviewedCount += 1;
      if (status === "approved") approvedCount += 1;

      const lines = splitNormalizedCueLines(rawText);
      lineCount = lines.length;
      readingChars = lines.reduce(
        (sum, line) => sum + countCodePoints(normalizeLineText(line, langCode)),
        0,
      );
      maxLineLength = lines.reduce(
        (max, line) => Math.max(max, countCodePoints(normalizeLineText(line, langCode))),
        0,
      );

      if (validDuration) {
        const durationSec = (cue.endMs - cue.startMs) / 1000;
        cps = readingChars / durationSec;
        if (cps > thresholds.maxCps + 1e-9) {
          cpsExceeded += 1;
          issues.push({
            code: "cps_exceeded",
            labelJa: "速すぎ",
            detailJa: `${cps.toFixed(1)} 字/秒（上限 ${thresholds.maxCps}）`,
          });
        }
      }

      if (maxLineLength > thresholds.maxCharsPerLine) {
        lineTooLong += 1;
        issues.push({
          code: "line_too_long",
          labelJa: "行超過",
          detailJa: `1 行 ${maxLineLength} 字（上限 ${thresholds.maxCharsPerLine}）`,
        });
      }

      if (lineCount > thresholds.maxLines) {
        tooManyLines += 1;
        issues.push({
          code: "too_many_lines",
          labelJa: "行超過数",
          detailJa: `${lineCount} 行（上限 ${thresholds.maxLines} 行）`,
        });
      }

      for (const term of data.glossary) {
        const targetTerm = term.translations[langCode]?.trim() ?? "";
        if (!targetTerm) continue;
        if (
          containsGlossaryTerm(cue.text, term.sourceTerm) &&
          !containsGlossaryTerm(rawText, targetTerm)
        ) {
          glossaryWarnings.push({
            entryId: term.id,
            sourceTerm: term.sourceTerm,
            targetTerm,
          });
          issues.push({
            code: "glossary_mismatch",
            labelJa: "用語揺れ",
            detailJa: `「${term.sourceTerm}」→「${targetTerm}」が未反映`,
          });
        }
      }
      if (glossaryWarnings.length > 0) {
        glossaryMismatch += glossaryWarnings.length;
      }
    }

    if (issues.length > 0) issueCueCount += 1;

    byCueId[cue.id] = {
      cueId: cue.id,
      text: rawText,
      status,
      note,
      cps,
      readingChars,
      maxLineLength,
      lineCount,
      issues,
      glossaryWarnings,
    };
  }

  const totalCues = activeCues.length;
  const progressPercent = totalCues === 0 ? 0 : Math.round((translatedCount / totalCues) * 100);
  const approvedPercent = totalCues === 0 ? 0 : Math.round((approvedCount / totalCues) * 100);

  return {
    langCode,
    thresholds,
    totalCues,
    translatedCount,
    reviewedCount,
    approvedCount,
    untranslatedCount,
    progressPercent,
    approvedPercent,
    issueCueCount,
    counts: {
      cpsExceeded,
      lineTooLong,
      tooManyLines,
      untranslated: untranslatedCount,
      emptyDuration,
      glossaryMismatch,
    },
    orphanCueIds,
    byCueId,
  };
}

// ---------------------------------------------------------------------------
// Export Sanitizers & Subtitle / Worksheet Generators
// ---------------------------------------------------------------------------

export type SubtitleExportFormat = "srt" | "vtt" | "ass";
export type BilingualOrder = "base_top" | "target_top";
export type UntranslatedExportPolicy = "skip" | "fallback_base";

export interface SubtitleExportResult {
  readonly content: string;
  readonly exportedCount: number;
  readonly skippedCount: number;
}

export function redactLocalPaths(text: string): string {
  let out = text;
  out = out.replace(
    /file:\/\/(?:localhost)?\/[^\n\r"'<>|]+?(?=\s+(?:and|or|to|from|in|on|at|with|https?:\/\/|\[|$)|[",;)]|$)/gi,
    "[LOCAL_PATH_REDACTED]",
  );
  out = out.replace(
    /(?<![A-Za-z0-9:/])\/(?:Users|home|private\/var|Volumes)\/[^\n\r"'<>|]+?(?=\s+(?:and|or|to|from|in|on|at|with|https?:\/\/|\[|$)|[",;)]|$)/gi,
    "[LOCAL_PATH_REDACTED]",
  );
  out = out.replace(
    /(?<![A-Za-z0-9])[A-Za-z]:\\[^\n\r"'<>|]+?(?=\s+(?:and|or|https?:\/\/|$)|[",;)]|$)/g,
    "[LOCAL_PATH_REDACTED]",
  );
  out = out.replace(
    /\\\\[A-Za-z0-9._-]+\\[^\n\r"'<>|]+?(?=\s+(?:and|or|https?:\/\/|$)|[",;)]|$)/g,
    "[LOCAL_PATH_REDACTED]",
  );
  return out;
}

export function sanitizeExportFilename(raw: string): string {
  const withoutCtrl = raw.replace(CONTROL_CHAR_PATTERN_GLOBAL, "");
  const cleaned = withoutCtrl
    .replace(/\.\./g, "_")
    .replace(/[/\\:*?"<>|]/g, "_")
    .trim();
  return cleaned || "subtitles";
}

function collapseBlankLinesAndSanitizeForCue(raw: string): string {
  const normalized = normalizeSubtitleRawText(raw)
    .replace(ASS_CONTROL_CHAR_PATTERN, "")
    .replace(/-->/g, "→");
  return normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

function sanitizeAssText(raw: string): string {
  const normalized = normalizeSubtitleRawText(raw)
    .replace(ASS_CONTROL_CHAR_PATTERN, "")
    .replace(/\{/g, "｛")
    .replace(/\}/g, "｝")
    .replace(/\\N/g, "＼N")
    .replace(/\\n/g, "＼n")
    .replace(/\\h/g, "＼h");
  return normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\\N");
}

function sanitizeAssHeaderValue(raw: string): string {
  return normalizeSubtitleRawText(raw)
    .replace(ASS_CONTROL_CHAR_PATTERN, "")
    .replace(/[\n,]/g, " ")
    .trim();
}

interface ResolvedExportItem {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

function buildExportItems(
  baseCues: readonly SubtitleCueDto[],
  data: SubtitleLocalizationData,
  langCode: string,
  mode: "single" | "bilingual",
  order: BilingualOrder,
  untranslatedPolicy: UntranslatedExportPolicy,
  format: SubtitleExportFormat,
): { items: ResolvedExportItem[]; skippedCount: number } {
  const cueMap = data.translations[langCode] ?? {};
  const sorted = [...baseCues].sort(compareCuesChronologically);
  const items: ResolvedExportItem[] = [];
  let skippedCount = 0;

  for (const cue of sorted) {
    const baseClean =
      format === "ass" ? sanitizeAssText(cue.text) : collapseBlankLinesAndSanitizeForCue(cue.text);
    const validTime =
      Number.isFinite(cue.startMs) &&
      Number.isFinite(cue.endMs) &&
      cue.startMs >= 0 &&
      cue.endMs > cue.startMs;

    if (!baseClean || !validTime) {
      skippedCount += 1;
      continue;
    }

    const rawTarget = cueMap[cue.id]?.text ?? "";
    const targetClean =
      format === "ass"
        ? sanitizeAssText(rawTarget)
        : collapseBlankLinesAndSanitizeForCue(rawTarget);

    let finalText = "";
    if (mode === "single") {
      if (targetClean) {
        finalText = targetClean;
      } else if (untranslatedPolicy === "fallback_base") {
        finalText = baseClean;
      } else {
        skippedCount += 1;
        continue;
      }
    } else {
      const joiner = format === "ass" ? "\\N" : "\n";
      if (!targetClean) {
        finalText = baseClean;
      } else {
        finalText =
          order === "base_top"
            ? `${baseClean}${joiner}${targetClean}`
            : `${targetClean}${joiner}${baseClean}`;
      }
    }

    items.push({
      startMs: Math.round(cue.startMs),
      endMs: Math.round(cue.endMs),
      text: finalText,
    });
  }

  return { items, skippedCount };
}

function formatItemsToSubtitleText(
  items: readonly ResolvedExportItem[],
  format: SubtitleExportFormat,
  assTitle?: string,
): string {
  if (format === "srt") {
    if (items.length === 0) return "";
    return `${items
      .map(
        (item, idx) =>
          `${idx + 1}\n${formatSrtTimestamp(item.startMs)} --> ${formatSrtTimestamp(Math.max(item.startMs + 1, item.endMs))}\n${item.text}`,
      )
      .join("\n\n")}\n`;
  }

  if (format === "vtt") {
    if (items.length === 0) return "WEBVTT\n\n";
    const body = items
      .map(
        (item) =>
          `${formatVttTimestamp(item.startMs)} --> ${formatVttTimestamp(Math.max(item.startMs + 1, item.endMs))}\n${item.text}`,
      )
      .join("\n\n");
    return `WEBVTT\n\n${body}\n`;
  }

  const safeTitle =
    sanitizeAssHeaderValue(assTitle ?? "Shitateya Localized Subtitles") || "Subtitles";
  const header = [
    "[Script Info]",
    `Title: ${safeTitle}`,
    "ScriptType: v4.00+",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,Sans,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H8C000000,0,0,0,0,100,100,0,0,1,2,0,2,40,40,48,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const events = items.map((item) => {
    const startRounded = Math.round(item.startMs / 10) * 10;
    const endRounded = Math.max(startRounded + 10, Math.round(item.endMs / 10) * 10);
    return `Dialogue: 0,${formatAssTimestamp(startRounded)},${formatAssTimestamp(endRounded)},Default,,0,0,0,,${item.text}`;
  });
  return `${[...header, ...events].join("\n")}\n`;
}

export function exportSingleLanguageSubtitles(
  baseCues: readonly SubtitleCueDto[],
  data: SubtitleLocalizationData,
  langCode: string,
  format: SubtitleExportFormat,
  untranslatedPolicy: UntranslatedExportPolicy = "skip",
  options?: { title?: string },
): SubtitleExportResult {
  const { items, skippedCount } = buildExportItems(
    baseCues,
    data,
    langCode,
    "single",
    "base_top",
    untranslatedPolicy,
    format,
  );
  return {
    content: formatItemsToSubtitleText(items, format, options?.title),
    exportedCount: items.length,
    skippedCount,
  };
}

export function exportBilingualSubtitlesToSrt(
  baseCues: readonly SubtitleCueDto[],
  data: SubtitleLocalizationData,
  langCode: string,
  order: BilingualOrder = "base_top",
): SubtitleExportResult {
  const { items, skippedCount } = buildExportItems(
    baseCues,
    data,
    langCode,
    "bilingual",
    order,
    "fallback_base",
    "srt",
  );
  return {
    content: formatItemsToSubtitleText(items, "srt"),
    exportedCount: items.length,
    skippedCount,
  };
}

export function exportBilingualSubtitlesToVtt(
  baseCues: readonly SubtitleCueDto[],
  data: SubtitleLocalizationData,
  langCode: string,
  order: BilingualOrder = "base_top",
): SubtitleExportResult {
  const { items, skippedCount } = buildExportItems(
    baseCues,
    data,
    langCode,
    "bilingual",
    order,
    "fallback_base",
    "vtt",
  );
  return {
    content: formatItemsToSubtitleText(items, "vtt"),
    exportedCount: items.length,
    skippedCount,
  };
}

export function exportBilingualSubtitlesToAss(
  baseCues: readonly SubtitleCueDto[],
  data: SubtitleLocalizationData,
  langCode: string,
  order: BilingualOrder = "base_top",
  options?: { title?: string },
): SubtitleExportResult {
  const { items, skippedCount } = buildExportItems(
    baseCues,
    data,
    langCode,
    "bilingual",
    order,
    "fallback_base",
    "ass",
  );
  return {
    content: formatItemsToSubtitleText(items, "ass", options?.title),
    exportedCount: items.length,
    skippedCount,
  };
}

function escapeCsvCell(raw: string): string {
  const withoutBom = raw.replace(/^\uFEFF+/, "");
  const redacted = redactLocalPaths(withoutBom);
  const formulaNeutralized = /^[\s\u3000]*[=+\-@\t\r]/.test(redacted) ? `'${redacted}` : redacted;
  if (/[",\r\n]/.test(formulaNeutralized) || formulaNeutralized.startsWith("'")) {
    return `"${formulaNeutralized.replace(/"/g, '""')}"`;
  }
  return formulaNeutralized;
}

export function exportLocalizationWorksheetCsv(
  baseCues: readonly SubtitleCueDto[],
  data: SubtitleLocalizationData,
  langCode: string,
): string {
  const report = analyzeLocalizedTrackQc(baseCues, data, langCode);
  const activeCues = resolveActiveCues(baseCues);
  const headers = [
    "cueId",
    "startTimecode",
    "endTimecode",
    "durationSec",
    "baseText",
    "translation",
    "status",
    "cps",
    "maxLineLength",
    "lineCount",
    "qcIssues",
    "glossaryWarnings",
    "note",
  ];

  const rows: string[] = [headers.join(",")];
  for (const cue of activeCues) {
    const qc = report.byCueId[cue.id];
    const durationSec =
      Number.isFinite(cue.startMs) && Number.isFinite(cue.endMs) && cue.endMs > cue.startMs
        ? ((cue.endMs - cue.startMs) / 1000).toFixed(2)
        : "0.00";
    const rowValues = [
      cue.id,
      Number.isFinite(cue.startMs) ? formatSrtTimestamp(cue.startMs) : "00:00:00,000",
      Number.isFinite(cue.endMs) ? formatSrtTimestamp(cue.endMs) : "00:00:00,000",
      durationSec,
      cue.text,
      qc?.text ?? "",
      qc?.status ?? "untranslated",
      qc?.cps === null || qc?.cps === undefined ? "" : qc.cps.toFixed(1),
      String(qc?.maxLineLength ?? 0),
      String(qc?.lineCount ?? 0),
      qc?.issues.map((i) => `${i.labelJa}:${i.detailJa}`).join(" / ") ?? "",
      qc?.glossaryWarnings.map((w) => `${w.sourceTerm}->${w.targetTerm}`).join(" / ") ?? "",
      qc?.note ?? "",
    ];
    rows.push(rowValues.map(escapeCsvCell).join(","));
  }

  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

function escapeMarkdownCell(raw: string): string {
  const redacted = redactLocalPaths(normalizeSubtitleRawText(raw));
  return redacted
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, "<br>");
}

export function exportLocalizationWorksheetMarkdown(
  baseCues: readonly SubtitleCueDto[],
  data: SubtitleLocalizationData,
  langCode: string,
): string {
  const report = analyzeLocalizedTrackQc(baseCues, data, langCode);
  const activeCues = resolveActiveCues(baseCues);
  const langLabel = data.languages.find((l) => l.code === langCode)?.label ?? langCode;

  const lines: string[] = [
    `# 多言語字幕ワークシート (${escapeMarkdownCell(langLabel)} / ${escapeMarkdownCell(langCode)})`,
    "",
    `- 進捗: ${report.translatedCount}/${report.totalCues} (${report.progressPercent}%) / 承認済み: ${report.approvedCount} (${report.approvedPercent}%)`,
    `- 基準: ${report.thresholds.maxCps} 字/秒・1 行 ${report.thresholds.maxCharsPerLine} 字・最大 ${report.thresholds.maxLines} 行`,
    "",
    "| Cue ID | 開始 | 終了 | 基準字幕 | 訳文 | 状態 | CPS | 指摘 | 訳注 |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
  ];

  for (const cue of activeCues) {
    const qc = report.byCueId[cue.id];
    const safeStart =
      Number.isFinite(cue.startMs) && cue.startMs >= 0
        ? formatVttTimestamp(cue.startMs)
        : "00:00:00.000";
    const safeEnd =
      Number.isFinite(cue.endMs) && cue.endMs >= 0 ? formatVttTimestamp(cue.endMs) : "00:00:00.000";
    lines.push(
      `| ${escapeMarkdownCell(cue.id)} | ${safeStart} | ${safeEnd} | ${escapeMarkdownCell(cue.text)} | ${escapeMarkdownCell(qc?.text ?? "")} | ${escapeMarkdownCell(qc?.status ?? "untranslated")} | ${qc?.cps === null || qc?.cps === undefined ? "-" : qc.cps.toFixed(1)} | ${escapeMarkdownCell(qc?.issues.map((i) => i.labelJa).join(", ") ?? "")} | ${escapeMarkdownCell(qc?.note ?? "")} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// Strict O(N) Pre-Parse Raw JSON Scanner & Atomic Localization Pack Codec
// ---------------------------------------------------------------------------

export interface RawJsonScanLimits {
  readonly maxBytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
}

export const DEFAULT_PACK_JSON_LIMITS: RawJsonScanLimits = Object.freeze({
  maxBytes: MAX_L10N_JSON_BYTES,
  maxDepth: MAX_L10N_JSON_DEPTH,
  maxNodes: MAX_L10N_JSON_NODES,
});

export function scanRawJsonSafety(
  raw: string,
  limits: RawJsonScanLimits = DEFAULT_PACK_JSON_LIMITS,
): ValidationResult<true> {
  const bytes = new TextEncoder().encode(raw).length;
  if (bytes > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes.toLocaleString()} bytes）を超えています`,
    };
  }

  const len = raw.length;
  let i = 0;
  let nodeCount = 0;
  let rootStarted = false;
  let rootFinished = false;

  type Frame =
    | {
        kind: "object";
        keys: Set<string>;
        expectKey: boolean;
        expectColon: boolean;
        afterValue: boolean;
      }
    | { kind: "array"; expectValue: boolean; afterValue: boolean; count: number };
  const stack: Frame[] = [];

  const isWs = (ch: string) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
  const isHex = (ch: string) =>
    (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");

  const readString = (isKey: boolean): ValidationResult<string> => {
    i += 1; // skip opening "
    let decoded = "";
    while (i < len) {
      const ch = raw[i];
      const code = raw.charCodeAt(i);
      if (ch === '"') {
        i += 1;
        return { ok: true, value: decoded };
      }
      if (code <= 0x1f || code === 0x7f) {
        return { ok: false, error: "JSON 文字列に未エスケープ制御文字が含まれています" };
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        const nextCode = i + 1 < len ? raw.charCodeAt(i + 1) : -1;
        if (nextCode < 0xdc00 || nextCode > 0xdfff) {
          return { ok: false, error: "JSON に孤立サロゲートが含まれています" };
        }
        decoded += ch + raw[i + 1];
        i += 2;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        return { ok: false, error: "JSON に孤立サロゲートが含まれています" };
      }
      if (ch === "\\") {
        i += 1;
        if (i >= len) return { ok: false, error: "JSON エスケープが途中で終了しています" };
        const esc = raw[i];
        if (esc === '"' || esc === "\\" || esc === "/") {
          decoded += esc;
          i += 1;
        } else if (esc === "b") {
          if (isKey) return { ok: false, error: "JSON キーに制御文字は使用できません" };
          decoded += "\b";
          i += 1;
        } else if (esc === "f") {
          if (isKey) return { ok: false, error: "JSON キーに制御文字は使用できません" };
          decoded += "\f";
          i += 1;
        } else if (esc === "n") {
          if (isKey) return { ok: false, error: "JSON キーに制御文字は使用できません" };
          decoded += "\n";
          i += 1;
        } else if (esc === "r") {
          if (isKey) return { ok: false, error: "JSON キーに制御文字は使用できません" };
          decoded += "\r";
          i += 1;
        } else if (esc === "t") {
          if (isKey) return { ok: false, error: "JSON キーに制御文字は使用できません" };
          decoded += "\t";
          i += 1;
        } else if (esc === "u") {
          const hex = raw.slice(i + 1, i + 5);
          if (
            hex.length !== 4 ||
            !isHex(hex[0]) ||
            !isHex(hex[1]) ||
            !isHex(hex[2]) ||
            !isHex(hex[3])
          ) {
            return { ok: false, error: "JSON の Unicode エスケープが不正です" };
          }
          const cp = Number.parseInt(hex, 16);
          i += 5;
          if (cp >= 0xd800 && cp <= 0xdbff) {
            if (raw[i] !== "\\" || raw[i + 1] !== "u") {
              return { ok: false, error: "JSON に孤立サロゲートが含まれています" };
            }
            const hex2 = raw.slice(i + 2, i + 6);
            if (
              hex2.length !== 4 ||
              !isHex(hex2[0]) ||
              !isHex(hex2[1]) ||
              !isHex(hex2[2]) ||
              !isHex(hex2[3])
            ) {
              return { ok: false, error: "JSON のサロゲートペアが不正です" };
            }
            const low = Number.parseInt(hex2, 16);
            if (low < 0xdc00 || low > 0xdfff) {
              return { ok: false, error: "JSON に孤立サロゲートが含まれています" };
            }
            decoded += String.fromCharCode(cp, low);
            i += 6;
          } else if (cp >= 0xdc00 && cp <= 0xdfff) {
            return { ok: false, error: "JSON に孤立サロゲートが含まれています" };
          } else {
            if (isKey && (cp <= 0x1f || cp === 0x7f)) {
              return { ok: false, error: "JSON キーに制御文字は使用できません" };
            }
            decoded += String.fromCharCode(cp);
          }
        } else {
          return { ok: false, error: "JSON に不正なエスケープ文字が含まれています" };
        }
      } else {
        decoded += ch;
        i += 1;
      }
    }
    return { ok: false, error: "JSON 文字列が閉じられていません" };
  };

  while (i < len) {
    while (i < len && isWs(raw[i])) i += 1;
    if (i >= len) break;

    if (rootFinished) {
      return { ok: false, error: "JSON ルート末尾に不正な文字があります" };
    }

    const top = stack[stack.length - 1];
    const ch = raw[i];

    if (!rootStarted) {
      if (ch !== "{") {
        return { ok: false, error: "JSON ルートはオブジェクトである必要があります" };
      }
      rootStarted = true;
    }

    if (top?.kind === "object" && !top.expectColon) {
      if (ch === "}") {
        if (top.expectKey && top.keys.size > 0) {
          return { ok: false, error: "JSON オブジェクトに末尾カンマがあります" };
        }
        stack.pop();
        i += 1;
        const parent = stack[stack.length - 1];
        if (parent) {
          parent.afterValue = true;
          if (parent.kind === "array") {
            parent.expectValue = false;
            parent.count += 1;
          }
        } else {
          rootFinished = true;
        }
        continue;
      }
      if (ch === ",") {
        if (!top.afterValue) {
          return { ok: false, error: "JSON のカンマ位置が不正です" };
        }
        top.afterValue = false;
        top.expectKey = true;
        i += 1;
        continue;
      }
      if (top.expectKey) {
        if (ch !== '"') return { ok: false, error: "JSON オブジェクトのキーが不正です" };
        const keyRes = readString(true);
        if (!keyRes.ok) return keyRes;
        if (isDangerousObjectKey(keyRes.value)) {
          return { ok: false, error: `禁止された JSON キー「${keyRes.value}」が検出されました` };
        }
        if (top.keys.has(keyRes.value)) {
          return { ok: false, error: `JSON 内に重複キー「${keyRes.value}」が検出されました` };
        }
        top.keys.add(keyRes.value);
        top.expectKey = false;
        top.expectColon = true;
        continue;
      }
      return { ok: false, error: "JSON オブジェクト構文が不正です" };
    }

    if (top?.kind === "object" && top.expectColon) {
      if (ch !== ":") return { ok: false, error: "JSON キーの後にコロンがありません" };
      top.expectColon = false;
      i += 1;
      while (i < len && isWs(raw[i])) i += 1;
      if (i >= len) return { ok: false, error: "JSON 値が欠落しています" };
    }

    if (top?.kind === "array") {
      if (ch === "]") {
        if (top.expectValue && top.count > 0) {
          return { ok: false, error: "JSON 配列に末尾カンマがあります" };
        }
        stack.pop();
        i += 1;
        const parent = stack[stack.length - 1];
        if (parent) {
          parent.afterValue = true;
          if (parent.kind === "array") {
            parent.expectValue = false;
            parent.count += 1;
          }
        }
        continue;
      }
      if (ch === ",") {
        if (!top.afterValue) return { ok: false, error: "JSON 配列のカンマ位置が不正です" };
        top.afterValue = false;
        top.expectValue = true;
        i += 1;
        continue;
      }
      if (top.afterValue) {
        return { ok: false, error: "JSON 配列要素間のカンマが欠落しています" };
      }
    }

    // Parse a value node
    const cur = raw[i];
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      return { ok: false, error: `JSON ノード数が上限（${limits.maxNodes}）を超えています` };
    }

    if (cur === "{") {
      if (stack.length + 1 > limits.maxDepth) {
        return {
          ok: false,
          error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています`,
        };
      }
      stack.push({
        kind: "object",
        keys: new Set(),
        expectKey: true,
        expectColon: false,
        afterValue: false,
      });
      i += 1;
    } else if (cur === "[") {
      if (stack.length + 1 > limits.maxDepth) {
        return {
          ok: false,
          error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています`,
        };
      }
      stack.push({ kind: "array", expectValue: true, afterValue: false, count: 0 });
      i += 1;
    } else if (cur === '"') {
      const strRes = readString(false);
      if (!strRes.ok) return strRes;
      if (top) {
        top.afterValue = true;
        if (top.kind === "array") {
          top.expectValue = false;
          top.count += 1;
        }
      }
    } else if (cur === "t" && raw.startsWith("true", i)) {
      i += 4;
      if (top) {
        top.afterValue = true;
        if (top.kind === "array") {
          top.expectValue = false;
          top.count += 1;
        }
      }
    } else if (cur === "f" && raw.startsWith("false", i)) {
      i += 5;
      if (top) {
        top.afterValue = true;
        if (top.kind === "array") {
          top.expectValue = false;
          top.count += 1;
        }
      }
    } else if (cur === "n" && raw.startsWith("null", i)) {
      i += 4;
      if (top) {
        top.afterValue = true;
        if (top.kind === "array") {
          top.expectValue = false;
          top.count += 1;
        }
      }
    } else if (cur === "-" || (cur >= "0" && cur <= "9")) {
      const start = i;
      while (i < len && /[0-9eE+\-.]/.test(raw[i])) i += 1;
      const token = raw.slice(start, i);
      if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(token)) {
        return { ok: false, error: "JSON 数値表記が不正です" };
      }
      const numVal = Number(token);
      if (!Number.isFinite(numVal)) {
        return { ok: false, error: "JSON 内に非有限数値（オーバーフロー等）が検出されました" };
      }
      if (top) {
        top.afterValue = true;
        if (top.kind === "array") {
          top.expectValue = false;
          top.count += 1;
        }
      }
    } else {
      return { ok: false, error: "JSON 構文が不正です" };
    }
  }

  if (!rootStarted || !rootFinished || stack.length !== 0) {
    return { ok: false, error: "JSON が空または閉じられていません" };
  }
  return { ok: true, value: true };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

const VALID_TOP_KEYS = new Set([
  "format",
  "version",
  "baseLanguageCode",
  "languages",
  "translations",
  "glossary",
]);
const VALID_LANG_KEYS = new Set(["code", "label", "thresholds"]);
const VALID_THRESHOLD_KEYS = new Set(["maxCps", "maxCharsPerLine", "maxLines"]);
const VALID_CUE_ENTRY_KEYS = new Set(["text", "status", "note"]);
const VALID_GLOSSARY_KEYS = new Set(["id", "sourceTerm", "translations", "note"]);
const VALID_STATUS_SET = new Set<string>(TRANSLATION_STATUSES);

export function validateLocalizationDataObject(
  raw: unknown,
): ValidationResult<SubtitleLocalizationData> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "ローカライズデータ形式が不正です" };
  }
  for (const key of Object.keys(raw)) {
    if (!VALID_TOP_KEYS.has(key)) {
      return { ok: false, error: `未知のトップレベル項目「${key}」が含まれています` };
    }
  }
  if (raw.format !== SUBTITLE_L10N_PACK_FORMAT) {
    return { ok: false, error: "ローカライズパックの形式識別子が一致しません" };
  }
  if (raw.version !== SUBTITLE_L10N_PACK_VERSION) {
    return { ok: false, error: "ローカライズパックのバージョンが未対応です" };
  }
  if (typeof raw.baseLanguageCode !== "string") {
    return { ok: false, error: "基準言語コードが不正です" };
  }
  const baseLangRes = validateBcp47Tag(raw.baseLanguageCode);
  if (!baseLangRes.ok)
    return { ok: false, error: `基準言語コードが不正です: ${baseLangRes.error}` };

  if (!Array.isArray(raw.languages) || raw.languages.length > MAX_TARGET_LANGUAGES) {
    return {
      ok: false,
      error: `翻訳対象言語数は 0〜${MAX_TARGET_LANGUAGES} の範囲である必要があります`,
    };
  }

  const seenLangLower = new Set<string>([baseLangRes.value.toLowerCase()]);
  const languages: TargetLanguageSpec[] = [];
  for (const item of raw.languages) {
    if (!isPlainRecord(item)) return { ok: false, error: "言語定義の形式が不正です" };
    for (const k of Object.keys(item)) {
      if (!VALID_LANG_KEYS.has(k)) return { ok: false, error: `未知の言語項目「${k}」があります` };
    }
    if (
      typeof item.code !== "string" ||
      typeof item.label !== "string" ||
      !isPlainRecord(item.thresholds)
    ) {
      return { ok: false, error: "言語定義の必須項目が不足しています" };
    }
    for (const k of Object.keys(item.thresholds)) {
      if (!VALID_THRESHOLD_KEYS.has(k))
        return { ok: false, error: `未知の QC 項目「${k}」があります` };
    }
    const codeRes = validateBcp47Tag(item.code);
    if (!codeRes.ok) return codeRes;
    const lower = codeRes.value.toLowerCase();
    if (seenLangLower.has(lower)) {
      return {
        ok: false,
        error: `重複または基準言語と衝突する言語コード「${codeRes.value}」があります`,
      };
    }
    seenLangLower.add(lower);
    const label = item.label.trim();
    if (!label || label.length > MAX_LANGUAGE_LABEL_LENGTH || CONTROL_CHAR_PATTERN.test(label)) {
      return { ok: false, error: "言語表示名が不正です" };
    }
    const maxCps = item.thresholds.maxCps;
    const maxCharsPerLine = item.thresholds.maxCharsPerLine;
    const maxLines = item.thresholds.maxLines;
    if (
      typeof maxCps !== "number" ||
      typeof maxCharsPerLine !== "number" ||
      typeof maxLines !== "number"
    ) {
      return { ok: false, error: "QC 基準値は数値で指定してください" };
    }
    const thrRes = validateQcThresholdsInput({ maxCps, maxCharsPerLine, maxLines });
    if (!thrRes.ok) return thrRes;
    languages.push({ code: codeRes.value, label, thresholds: thrRes.value });
  }

  if (!isPlainRecord(raw.translations)) {
    return { ok: false, error: "訳文マップの形式が不正です" };
  }
  const translations: Record<string, Record<string, LocalizedCueEntry>> = {};
  for (const [langCode, cueMapRaw] of Object.entries(raw.translations)) {
    if (isDangerousObjectKey(langCode) || !validateBcp47Tag(langCode).ok) {
      return { ok: false, error: `訳文の言語コードが不正です: ${langCode}` };
    }
    if (!isPlainRecord(cueMapRaw)) {
      return { ok: false, error: `訳文エントリ（${langCode}）の形式が不正です` };
    }
    const cueMap: Record<string, LocalizedCueEntry> = {};
    for (const [cueId, entryRaw] of Object.entries(cueMapRaw)) {
      if (isDangerousObjectKey(cueId) || !cueId.trim() || CONTROL_CHAR_PATTERN.test(cueId)) {
        return { ok: false, error: "訳文の字幕 ID が不正です" };
      }
      if (!isPlainRecord(entryRaw)) {
        return { ok: false, error: "訳文セルの形式が不正です" };
      }
      for (const k of Object.keys(entryRaw)) {
        if (!VALID_CUE_ENTRY_KEYS.has(k))
          return { ok: false, error: `未知の訳文項目「${k}」があります` };
      }
      if (
        typeof entryRaw.text !== "string" ||
        typeof entryRaw.status !== "string" ||
        typeof entryRaw.note !== "string"
      ) {
        return { ok: false, error: "訳文セルの必須項目が不足しています" };
      }
      if (entryRaw.text.length > MAX_TRANSLATION_TEXT_LENGTH) {
        return { ok: false, error: "訳文が文字数上限を超えています" };
      }
      if (entryRaw.note.length > MAX_TRANSLATION_NOTE_LENGTH) {
        return { ok: false, error: "訳注メモが文字数上限を超えています" };
      }
      if (!VALID_STATUS_SET.has(entryRaw.status)) {
        return { ok: false, error: `未対応の翻訳状態「${entryRaw.status}」が含まれています` };
      }
      const isEmptyText = entryRaw.text.trim().length === 0;
      if (!isEmptyText && entryRaw.status === "untranslated") {
        return {
          ok: false,
          error: "訳文が入力されている字幕に「未翻訳」状態は指定できません",
        };
      }
      const status: TranslationStatus = isEmptyText
        ? "untranslated"
        : (entryRaw.status as TranslationStatus);
      cueMap[cueId] = {
        text: entryRaw.text,
        status,
        note: entryRaw.note,
      };
    }
    translations[langCode] = cueMap;
  }

  if (!Array.isArray(raw.glossary) || raw.glossary.length > MAX_GLOSSARY_ENTRIES) {
    return { ok: false, error: `用語集は 0〜${MAX_GLOSSARY_ENTRIES} 件の範囲である必要があります` };
  }
  const seenTerms = new Set<string>();
  const seenIds = new Set<string>();
  const glossary: GlossaryEntry[] = [];
  for (const gRaw of raw.glossary) {
    if (!isPlainRecord(gRaw)) return { ok: false, error: "用語集エントリの形式が不正です" };
    for (const k of Object.keys(gRaw)) {
      if (!VALID_GLOSSARY_KEYS.has(k))
        return { ok: false, error: `未知の用語項目「${k}」があります` };
    }
    if (
      typeof gRaw.id !== "string" ||
      !gRaw.id.trim() ||
      typeof gRaw.sourceTerm !== "string" ||
      !isPlainRecord(gRaw.translations) ||
      typeof gRaw.note !== "string"
    ) {
      return { ok: false, error: "用語集エントリの必須項目が不足しています" };
    }
    const cleanId = gRaw.id.trim();
    if (
      isDangerousObjectKey(cleanId) ||
      CONTROL_CHAR_PATTERN.test(cleanId) ||
      seenIds.has(cleanId)
    ) {
      return { ok: false, error: `用語 ID「${cleanId}」が不正または重複しています` };
    }
    seenIds.add(cleanId);
    const transRecord: Record<string, string> = {};
    for (const [lk, lv] of Object.entries(gRaw.translations)) {
      if (typeof lv !== "string") return { ok: false, error: "指定訳語は文字列で指定してください" };
      transRecord[lk] = lv;
    }
    const gRes = validateGlossaryEntryInput({
      sourceTerm: gRaw.sourceTerm,
      translations: transRecord,
      note: gRaw.note,
    });
    if (!gRes.ok) return gRes;
    const lowerTerm = gRes.value.sourceTerm.toLowerCase();
    if (seenTerms.has(lowerTerm)) {
      return { ok: false, error: `重複する用語「${gRes.value.sourceTerm}」が含まれています` };
    }
    seenTerms.add(lowerTerm);
    glossary.push({
      id: cleanId,
      sourceTerm: gRes.value.sourceTerm,
      translations: gRes.value.translations,
      note: gRes.value.note,
    });
  }

  return {
    ok: true,
    value: {
      baseLanguageCode: baseLangRes.value,
      languages,
      translations,
      glossary,
    },
  };
}

export function exportLocalizationPackJson(
  data: SubtitleLocalizationData,
): { ok: true; json: string } | { ok: false; error: string } {
  const payload = {
    format: SUBTITLE_L10N_PACK_FORMAT,
    version: SUBTITLE_L10N_PACK_VERSION,
    baseLanguageCode: data.baseLanguageCode,
    languages: data.languages,
    translations: data.translations,
    glossary: data.glossary,
  };
  const json = JSON.stringify(payload, null, 2);
  const scanRes = scanRawJsonSafety(json);
  if (!scanRes.ok) return scanRes;
  const parsedRes = validateLocalizationDataObject(JSON.parse(json));
  if (!parsedRes.ok) return parsedRes;
  return { ok: true, json };
}

export function parseLocalizationPackJson(raw: string): ValidationResult<SubtitleLocalizationData> {
  const scanRes = scanRawJsonSafety(raw);
  if (!scanRes.ok) return scanRes;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "JSON の解析に失敗しました" };
  }
  return validateLocalizationDataObject(parsed);
}
