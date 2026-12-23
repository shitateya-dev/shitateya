import {
  clampFreezeHoldMs,
  clampSourceTimeMs,
  clampSpeed,
  computeRetimedDurationMs,
  FRAME_INTERPOLATION_OPTIONS,
  type FrameInterpolationMode,
  type FreezeSegment,
  formatDurationSeconds,
  formatSpeedMultiplier,
  MAX_FREEZE_HOLD_MS,
  MAX_SPEED_MULTIPLIER,
  MIN_FREEZE_HOLD_MS,
  MIN_SPEED_MULTIPLIER,
  normalizeSpeedRampConfig,
  SPEED_EASE_OPTIONS,
  SPEED_RAMP_PRESETS,
  type SpeedEaseMode,
  type SpeedPoint,
  type SpeedRampConfig,
} from "./speedRampCurve";

export const SPEED_RAMP_PACK_SCHEMA = "shitateya.speedRampPack.v1" as const;
export const SPEED_RAMP_STORAGE_KEY = "shitateya.speedRamp.presets.v1" as const;
export const CSV_UTF8_BOM = "\uFEFF" as const;
export const MAX_IMPORT_SOURCE_DURATION_MS = 3_600_000;
export const MAX_SPEED_RAMP_PRESETS = 100;
export const MAX_SPEED_RAMP_NAME_LENGTH = 48;
export const MAX_SPEED_RAMP_MEMO_LENGTH = 160;
export const MAX_SPEED_RAMP_POINTS = 64;
export const MAX_SPEED_RAMP_FREEZES = 32;

export type SpeedRampConflictPolicy = "skip" | "overwrite" | "rename";

export interface SpeedRampPresetRecord {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly sourceDurationMs: number;
  readonly config: SpeedRampConfig;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SpeedRampAbSlot {
  readonly label: "A" | "B";
  readonly sourceDurationMs: number;
  readonly retimedDurationMs: number;
  readonly config: SpeedRampConfig;
  readonly recordedAt: string;
}

export interface SpeedRampComparisonSummary {
  readonly diffCount: number;
  readonly durationDeltaMs: number;
  readonly hasPointDiff: boolean;
  readonly hasFreezeDiff: boolean;
  readonly hasReverseDiff: boolean;
  readonly hasPitchDiff: boolean;
  readonly hasInterpolationDiff: boolean;
}

export type SpeedRampExportResult =
  | {
      readonly ok: true;
      readonly content: string;
      readonly filename: string;
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string };

export interface SpeedRampImportResult {
  readonly ok: boolean;
  readonly presets: readonly SpeedRampPresetRecord[];
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly message: string;
}

const VALID_EASE_SET: ReadonlySet<string> = new Set(SPEED_EASE_OPTIONS.map((o) => o.id));
const VALID_INTERP_SET: ReadonlySet<string> = new Set(FRAME_INTERPOLATION_OPTIONS.map((o) => o.id));
const BUILTIN_LABELS: ReadonlySet<string> = new Set(SPEED_RAMP_PRESETS.map((p) => p.label));
const BUILTIN_IDS: ReadonlySet<string> = new Set(SPEED_RAMP_PRESETS.map((p) => p.id));

const INTERP_LABEL_MAP: Readonly<Record<FrameInterpolationMode, string>> = Object.fromEntries(
  FRAME_INTERPOLATION_OPTIONS.map((opt) => [opt.id, opt.label]),
) as Record<FrameInterpolationMode, string>;

const EASE_LABEL_MAP: Readonly<Record<SpeedEaseMode, string>> = Object.fromEntries(
  SPEED_EASE_OPTIONS.map((opt) => [opt.id, opt.label]),
) as Record<SpeedEaseMode, string>;

export const SPEED_RAMP_CONFLICT_OPTIONS: readonly {
  readonly id: SpeedRampConflictPolicy;
  readonly label: string;
}[] = [
  { id: "skip", label: "スキップ" },
  { id: "overwrite", label: "上書き" },
  { id: "rename", label: "別名保存" },
] as const;

export function isBuiltinSpeedRampNameOrId(nameOrId: string): boolean {
  const trimmed = nameOrId.trim();
  return BUILTIN_LABELS.has(trimmed) || BUILTIN_IDS.has(trimmed);
}

/**
 * Removes control characters and scrubs machine-local absolute paths / file URIs
 * so shared schedules and preset packs never leak local environment details.
 */
export function sanitizeSpeedRampText(raw: string, maxLength: number): string {
  const noControl = Array.from(raw)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");
  const scrubbed = noControl
    .replace(/file:\/\/\S+/gi, "")
    .replace(/\/(?:Users|home|var|tmp|opt|etc)\/[^\s,;'"<>)]*/gi, "")
    .replace(/[A-Za-z]:\\[^\s,;'"<>)]*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(scrubbed).slice(0, maxLength).join("");
}

/**
 * Escapes a single CSV field per RFC 4180 and neutralizes spreadsheet formula injection.
 */
export function escapeCsvCell(raw: string | number): string {
  const str = String(raw);
  const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

function makePresetId(existing: readonly SpeedRampPresetRecord[]): string {
  const used = new Set(existing.map((p) => p.id));
  let seq = existing.length + 1;
  while (used.has(`usr_sr_${seq}`) || BUILTIN_IDS.has(`usr_sr_${seq}`)) {
    seq += 1;
  }
  return `usr_sr_${seq}`;
}

function sanitizeSourceDuration(durationMs: unknown, fallback = 5000): number {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs)) {
    return fallback;
  }
  return Math.max(100, Math.min(MAX_IMPORT_SOURCE_DURATION_MS, Math.round(durationMs)));
}

function cloneConfigForPreset(config: SpeedRampConfig, sourceDurationMs: number): SpeedRampConfig {
  const safeDuration = sanitizeSourceDuration(sourceDurationMs);
  const points: SpeedPoint[] = config.points.slice(0, MAX_SPEED_RAMP_POINTS).map((pt, idx) => ({
    id: `pt_${idx + 1}`,
    sourceTimeMs: Math.round(clampSourceTimeMs(pt.sourceTimeMs, safeDuration)),
    speed: Number(clampSpeed(pt.speed).toFixed(3)),
    ease: VALID_EASE_SET.has(pt.ease) ? pt.ease : "smooth",
  }));
  const freezes: FreezeSegment[] = config.freezes
    .slice(0, MAX_SPEED_RAMP_FREEZES)
    .map((fz, idx) => ({
      id: `fz_${idx + 1}`,
      sourceTimeMs: Math.round(clampSourceTimeMs(fz.sourceTimeMs, safeDuration)),
      holdDurationMs: clampFreezeHoldMs(fz.holdDurationMs),
    }));
  const interpolation: FrameInterpolationMode = VALID_INTERP_SET.has(config.interpolation)
    ? config.interpolation
    : "nearest";
  return normalizeSpeedRampConfig(
    {
      points,
      freezes,
      reverse: Boolean(config.reverse),
      preservePitch: Boolean(config.preservePitch),
      interpolation,
    },
    safeDuration,
  );
}

/**
 * Scales a saved preset or A/B slot to match the target clip's source duration proportionally.
 */
export function scaleSpeedRampConfigToDuration(
  config: SpeedRampConfig,
  fromDurationMs: number,
  targetDurationMs: number,
): SpeedRampConfig {
  const safeFrom = sanitizeSourceDuration(fromDurationMs);
  const safeTarget = sanitizeSourceDuration(targetDurationMs);
  const ratio = safeTarget / safeFrom;
  return normalizeSpeedRampConfig(
    {
      points: config.points.map((pt, idx) => ({
        id: `sp_r_${idx}_${Math.round(clampSourceTimeMs(pt.sourceTimeMs * ratio, safeTarget))}`,
        sourceTimeMs: Math.round(clampSourceTimeMs(pt.sourceTimeMs * ratio, safeTarget)),
        speed: Number(clampSpeed(pt.speed).toFixed(3)),
        ease: VALID_EASE_SET.has(pt.ease) ? pt.ease : "smooth",
      })),
      freezes: config.freezes.map((fz, idx) => ({
        id: `fz_r_${idx}_${Math.round(clampSourceTimeMs(fz.sourceTimeMs * ratio, safeTarget))}`,
        sourceTimeMs: Math.round(clampSourceTimeMs(fz.sourceTimeMs * ratio, safeTarget)),
        holdDurationMs: clampFreezeHoldMs(fz.holdDurationMs),
      })),
      reverse: Boolean(config.reverse),
      preservePitch: Boolean(config.preservePitch),
      interpolation: VALID_INTERP_SET.has(config.interpolation) ? config.interpolation : "nearest",
    },
    safeTarget,
  );
}

function getSafeStorage(
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): Pick<Storage, "getItem" | "setItem"> | null {
  if (storage !== undefined) return storage;
  if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function parseSanitizedConfig(
  rawConfig: unknown,
  sourceDurationMs: number,
):
  | { readonly ok: true; readonly config: SpeedRampConfig; readonly droppedEntries: number }
  | { readonly ok: false } {
  if (!rawConfig || typeof rawConfig !== "object") return { ok: false };
  const record = rawConfig as Record<string, unknown>;
  let droppedEntries = 0;

  const rawPoints = Array.isArray(record.points) ? record.points : [];
  const points: SpeedPoint[] = [];
  for (const item of rawPoints) {
    if (points.length >= MAX_SPEED_RAMP_POINTS) {
      droppedEntries += 1;
      continue;
    }
    if (!item || typeof item !== "object") {
      droppedEntries += 1;
      continue;
    }
    const p = item as Record<string, unknown>;
    if (
      typeof p.sourceTimeMs !== "number" ||
      !Number.isFinite(p.sourceTimeMs) ||
      typeof p.speed !== "number" ||
      !Number.isFinite(p.speed)
    ) {
      droppedEntries += 1;
      continue;
    }
    const ease: SpeedEaseMode =
      typeof p.ease === "string" && VALID_EASE_SET.has(p.ease)
        ? (p.ease as SpeedEaseMode)
        : "smooth";
    points.push({
      id: `sp_imp_${points.length + 1}`,
      sourceTimeMs: Math.round(clampSourceTimeMs(p.sourceTimeMs, sourceDurationMs)),
      speed: Number(clampSpeed(p.speed).toFixed(3)),
      ease,
    });
  }

  const rawFreezes = Array.isArray(record.freezes) ? record.freezes : [];
  const freezes: FreezeSegment[] = [];
  for (const item of rawFreezes) {
    if (freezes.length >= MAX_SPEED_RAMP_FREEZES) {
      droppedEntries += 1;
      continue;
    }
    if (!item || typeof item !== "object") {
      droppedEntries += 1;
      continue;
    }
    const f = item as Record<string, unknown>;
    if (
      typeof f.sourceTimeMs !== "number" ||
      !Number.isFinite(f.sourceTimeMs) ||
      typeof f.holdDurationMs !== "number" ||
      !Number.isFinite(f.holdDurationMs) ||
      f.holdDurationMs <= 0
    ) {
      droppedEntries += 1;
      continue;
    }
    freezes.push({
      id: `fz_imp_${freezes.length + 1}`,
      sourceTimeMs: Math.round(clampSourceTimeMs(f.sourceTimeMs, sourceDurationMs)),
      holdDurationMs: clampFreezeHoldMs(f.holdDurationMs),
    });
  }

  const interpolation: FrameInterpolationMode =
    typeof record.interpolation === "string" && VALID_INTERP_SET.has(record.interpolation)
      ? (record.interpolation as FrameInterpolationMode)
      : "nearest";

  return {
    ok: true,
    config: normalizeSpeedRampConfig(
      {
        points,
        freezes,
        reverse: Boolean(record.reverse),
        preservePitch: record.preservePitch !== undefined ? Boolean(record.preservePitch) : true,
        interpolation,
      },
      sourceDurationMs,
    ),
    droppedEntries,
  };
}

export function loadSpeedRampPresets(
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): SpeedRampPresetRecord[] {
  const target = getSafeStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(SPEED_RAMP_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SpeedRampPresetRecord[] = [];
    for (const item of parsed) {
      if (out.length >= MAX_SPEED_RAMP_PRESETS) break;
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const name =
        typeof obj.name === "string"
          ? sanitizeSpeedRampText(obj.name, MAX_SPEED_RAMP_NAME_LENGTH)
          : "";
      if (!name || isBuiltinSpeedRampNameOrId(name)) continue;
      const sourceDurationMs = sanitizeSourceDuration(obj.sourceDurationMs);
      const parsedCfg = parseSanitizedConfig(obj.config, sourceDurationMs);
      if (!parsedCfg.ok) continue;
      const now = new Date().toISOString();
      out.push({
        id: makePresetId(out),
        name,
        memo:
          typeof obj.memo === "string"
            ? sanitizeSpeedRampText(obj.memo, MAX_SPEED_RAMP_MEMO_LENGTH)
            : "",
        favorite: Boolean(obj.favorite),
        sourceDurationMs,
        config: parsedCfg.config,
        createdAt: typeof obj.createdAt === "string" ? obj.createdAt : now,
        updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : now,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function persistSpeedRampPresets(
  presets: readonly SpeedRampPresetRecord[],
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): boolean {
  const target = getSafeStorage(storage);
  if (!target) return false;
  try {
    target.setItem(SPEED_RAMP_STORAGE_KEY, JSON.stringify(presets));
    return true;
  } catch {
    return false;
  }
}

export function sortAndFilterSpeedRampPresets(
  presets: readonly SpeedRampPresetRecord[],
  query: string,
  favoriteOnly: boolean,
): SpeedRampPresetRecord[] {
  const needle = sanitizeSpeedRampText(query, MAX_SPEED_RAMP_NAME_LENGTH).toLowerCase();
  return [...presets]
    .filter((preset) => {
      if (favoriteOnly && !preset.favorite) return false;
      if (!needle) return true;
      return (
        preset.name.toLowerCase().includes(needle) || preset.memo.toLowerCase().includes(needle)
      );
    })
    .sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, "ja");
    });
}

export function saveSpeedRampPreset(
  presets: readonly SpeedRampPresetRecord[],
  input: {
    readonly name: string;
    readonly memo?: string;
    readonly sourceDurationMs: number;
    readonly config: SpeedRampConfig;
    readonly favorite?: boolean;
  },
):
  | {
      readonly ok: true;
      readonly presets: readonly SpeedRampPresetRecord[];
      readonly saved: SpeedRampPresetRecord;
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string } {
  const name = sanitizeSpeedRampText(input.name, MAX_SPEED_RAMP_NAME_LENGTH);
  if (!name) {
    return { ok: false, message: "見本名を入力してください。" };
  }
  if (isBuiltinSpeedRampNameOrId(name)) {
    return {
      ok: false,
      message: `既定見本「${name}」は保護されているため上書きできません。別の名前を付けてください。`,
    };
  }
  const memo = sanitizeSpeedRampText(input.memo ?? "", MAX_SPEED_RAMP_MEMO_LENGTH);
  const sourceDurationMs = sanitizeSourceDuration(input.sourceDurationMs);
  const config = cloneConfigForPreset(input.config, sourceDurationMs);
  const now = new Date().toISOString();

  const existingIdx = presets.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  if (existingIdx >= 0) {
    const prev = presets[existingIdx];
    const updated: SpeedRampPresetRecord = {
      ...prev,
      name,
      memo,
      favorite: input.favorite ?? prev.favorite,
      sourceDurationMs,
      config,
      updatedAt: now,
    };
    const next = [...presets];
    next[existingIdx] = updated;
    return {
      ok: true,
      presets: next,
      saved: updated,
      message: `独自見本「${name}」を更新しました。`,
    };
  }

  if (presets.length >= MAX_SPEED_RAMP_PRESETS) {
    return {
      ok: false,
      message: `独自見本の上限（${MAX_SPEED_RAMP_PRESETS}件）に達しています。不要な見本を削除してください。`,
    };
  }

  const created: SpeedRampPresetRecord = {
    id: makePresetId(presets),
    name,
    memo,
    favorite: Boolean(input.favorite),
    sourceDurationMs,
    config,
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    presets: [created, ...presets],
    saved: created,
    message: `独自見本「${name}」を保存しました。`,
  };
}

export function toggleSpeedRampPresetFavorite(
  presets: readonly SpeedRampPresetRecord[],
  presetId: string,
): SpeedRampPresetRecord[] {
  return presets.map((preset) =>
    preset.id === presetId
      ? { ...preset, favorite: !preset.favorite, updatedAt: new Date().toISOString() }
      : preset,
  );
}

export function deleteSpeedRampPreset(
  presets: readonly SpeedRampPresetRecord[],
  presetId: string,
):
  | {
      readonly ok: true;
      readonly presets: readonly SpeedRampPresetRecord[];
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string } {
  if (isBuiltinSpeedRampNameOrId(presetId)) {
    return { ok: false, message: "既定の 5 種見本は削除できません。" };
  }
  const target = presets.find((p) => p.id === presetId);
  if (!target) {
    return { ok: false, message: "削除対象の見本が見つかりませんでした。" };
  }
  if (isBuiltinSpeedRampNameOrId(target.name)) {
    return { ok: false, message: "既定の 5 種見本は削除できません。" };
  }
  return {
    ok: true,
    presets: presets.filter((p) => p.id !== presetId),
    message: `独自見本「${target.name}」を削除しました。`,
  };
}

export function captureSpeedRampAbSlot(
  label: "A" | "B",
  config: SpeedRampConfig,
  sourceDurationMs: number,
): SpeedRampAbSlot {
  const safeDuration = sanitizeSourceDuration(sourceDurationMs);
  const normalized = cloneConfigForPreset(config, safeDuration);
  return {
    label,
    sourceDurationMs: safeDuration,
    retimedDurationMs: computeRetimedDurationMs(normalized, safeDuration),
    config: normalized,
    recordedAt: new Date().toISOString(),
  };
}

function arePointsEquivalent(a: readonly SpeedPoint[], b: readonly SpeedPoint[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      Math.abs(a[i].sourceTimeMs - b[i].sourceTimeMs) > 1 ||
      Math.abs(a[i].speed - b[i].speed) > 1e-3 ||
      a[i].ease !== b[i].ease
    ) {
      return false;
    }
  }
  return true;
}

function areFreezesEquivalent(a: readonly FreezeSegment[], b: readonly FreezeSegment[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      Math.abs(a[i].sourceTimeMs - b[i].sourceTimeMs) > 1 ||
      Math.abs(a[i].holdDurationMs - b[i].holdDurationMs) > 1
    ) {
      return false;
    }
  }
  return true;
}

export function compareSpeedRampConfigs(
  baseConfig: SpeedRampConfig,
  baseDurationMs: number,
  targetConfig: SpeedRampConfig,
  targetDurationMs: number,
): SpeedRampComparisonSummary {
  const normBase = normalizeSpeedRampConfig(baseConfig, sanitizeSourceDuration(baseDurationMs));
  const scaledTarget = scaleSpeedRampConfigToDuration(
    targetConfig,
    sanitizeSourceDuration(targetDurationMs),
    sanitizeSourceDuration(baseDurationMs),
  );
  const hasPointDiff = !arePointsEquivalent(normBase.points, scaledTarget.points);
  const hasFreezeDiff = !areFreezesEquivalent(normBase.freezes, scaledTarget.freezes);
  const hasReverseDiff = normBase.reverse !== scaledTarget.reverse;
  const hasPitchDiff = normBase.preservePitch !== scaledTarget.preservePitch;
  const hasInterpolationDiff = normBase.interpolation !== scaledTarget.interpolation;
  const diffCount =
    (hasPointDiff ? 1 : 0) +
    (hasFreezeDiff ? 1 : 0) +
    (hasReverseDiff ? 1 : 0) +
    (hasPitchDiff ? 1 : 0) +
    (hasInterpolationDiff ? 1 : 0);
  const baseOut = computeRetimedDurationMs(normBase, sanitizeSourceDuration(baseDurationMs));
  const targetOut = computeRetimedDurationMs(scaledTarget, sanitizeSourceDuration(baseDurationMs));
  return {
    diffCount,
    durationDeltaMs: Math.round(targetOut - baseOut),
    hasPointDiff,
    hasFreezeDiff,
    hasReverseDiff,
    hasPitchDiff,
    hasInterpolationDiff,
  };
}

export function formatDurationDeltaMs(deltaMs: number): string {
  const absSec = (Math.abs(deltaMs) / 1000).toFixed(2);
  if (Math.abs(deltaMs) < 5) return "±0.00s";
  return `${deltaMs > 0 ? "+" : "-"}${absSec}s`;
}

export function getInterpolationLabel(mode: FrameInterpolationMode): string {
  return INTERP_LABEL_MAP[mode] ?? "標準";
}

function toExportableConfig(config: SpeedRampConfig, sourceDurationMs: number) {
  const safeDuration = sanitizeSourceDuration(sourceDurationMs);
  const normalized = cloneConfigForPreset(config, safeDuration);
  return {
    points: normalized.points.map((pt) => ({
      sourceTimeMs: pt.sourceTimeMs,
      speed: pt.speed,
      ease: pt.ease,
    })),
    freezes: normalized.freezes.map((fz) => ({
      sourceTimeMs: fz.sourceTimeMs,
      holdDurationMs: fz.holdDurationMs,
    })),
    reverse: normalized.reverse,
    preservePitch: normalized.preservePitch,
    interpolation: normalized.interpolation,
  };
}

export function exportSpeedRampMarkdown(
  config: SpeedRampConfig,
  sourceDurationMs: number,
  presets: readonly SpeedRampPresetRecord[],
): SpeedRampExportResult {
  const safeDuration = sanitizeSourceDuration(sourceDurationMs);
  const norm = cloneConfigForPreset(config, safeDuration);
  const retimedMs = computeRetimedDurationMs(norm, safeDuration);
  const lines: string[] = [
    "# スピードランプ・リタイム指示表",
    "",
    `- 元尺: ${formatDurationSeconds(safeDuration)} → 出力尺: ${formatDurationSeconds(retimedMs)}`,
    `- 逆再生: ${norm.reverse ? "ON" : "OFF"} / ピッチ維持: ${norm.preservePitch ? "ON" : "OFF"} / 補間方式: ${getInterpolationLabel(norm.interpolation)}`,
    "",
    "## 速度ポイント一覧",
    "",
    "| 番号 | 元時刻 | 倍率 | 補間カーブ |",
    "| --- | --- | --- | --- |",
  ];
  if (norm.points.length === 0) {
    lines.push("| 1 | 0.00s | 1.00x | 等速（点未設定） |");
  } else {
    norm.points.forEach((pt, idx) => {
      lines.push(
        `| ${idx + 1} | ${formatDurationSeconds(pt.sourceTimeMs)} | ${formatSpeedMultiplier(pt.speed)} | ${EASE_LABEL_MAP[pt.ease] ?? "スムーズ"} |`,
      );
    });
  }
  lines.push("", "## フリーズ静止一覧", "");
  if (norm.freezes.length === 0) {
    lines.push("なし");
  } else {
    lines.push("| 番号 | 停止位置 | 静止時間 |", "| --- | --- | --- |");
    norm.freezes.forEach((fz, idx) => {
      lines.push(
        `| ${idx + 1} | ${formatDurationSeconds(fz.sourceTimeMs)} | ${fz.holdDurationMs}ms |`,
      );
    });
  }
  lines.push("", "## 保存済み独自見本", "");
  if (presets.length === 0) {
    lines.push("保存済みの独自見本はありません。");
  } else {
    lines.push("| お気に入り | 名前 | 速度点 | 静止 | 逆再生 | 補間方式 | メモ |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const preset of presets) {
      lines.push(
        `| ${preset.favorite ? "★" : ""} | ${sanitizeSpeedRampText(preset.name, MAX_SPEED_RAMP_NAME_LENGTH)} | ${preset.config.points.length} | ${preset.config.freezes.length} | ${preset.config.reverse ? "ON" : "OFF"} | ${getInterpolationLabel(preset.config.interpolation)} | ${sanitizeSpeedRampText(preset.memo, MAX_SPEED_RAMP_MEMO_LENGTH)} |`,
      );
    }
  }
  return {
    ok: true,
    content: lines.join("\n"),
    filename: "speed-ramp-schedule.md",
    message: `Markdown 指示表（速度点 ${norm.points.length} / 独自見本 ${presets.length} 件・内部識別子と絶対パスなし）を作成しました。`,
  };
}

export function exportSpeedRampCsv(
  config: SpeedRampConfig,
  sourceDurationMs: number,
  presets: readonly SpeedRampPresetRecord[],
): SpeedRampExportResult {
  const safeDuration = sanitizeSourceDuration(sourceDurationMs);
  const norm = cloneConfigForPreset(config, safeDuration);
  const retimedMs = computeRetimedDurationMs(norm, safeDuration);
  const rows: string[] = [
    [
      "種別",
      "名前",
      "元時刻ms",
      "倍率",
      "静止時間ms",
      "カーブ",
      "逆再生",
      "ピッチ維持",
      "補間方式",
      "元尺ms",
      "出力尺ms",
      "お気に入り",
      "メモ",
    ]
      .map(escapeCsvCell)
      .join(","),
  ];
  if (norm.points.length === 0) {
    rows.push(
      [
        "現在速度点",
        "等速",
        0,
        1,
        0,
        "等速",
        norm.reverse ? "ON" : "OFF",
        norm.preservePitch ? "ON" : "OFF",
        getInterpolationLabel(norm.interpolation),
        safeDuration,
        Math.round(retimedMs),
        "",
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  } else {
    for (const pt of norm.points) {
      rows.push(
        [
          "現在速度点",
          "",
          pt.sourceTimeMs,
          pt.speed,
          0,
          EASE_LABEL_MAP[pt.ease] ?? "スムーズ",
          norm.reverse ? "ON" : "OFF",
          norm.preservePitch ? "ON" : "OFF",
          getInterpolationLabel(norm.interpolation),
          safeDuration,
          Math.round(retimedMs),
          "",
          "",
        ]
          .map(escapeCsvCell)
          .join(","),
      );
    }
  }
  for (const fz of norm.freezes) {
    rows.push(
      [
        "現在フリーズ",
        "",
        fz.sourceTimeMs,
        0,
        fz.holdDurationMs,
        "静止",
        norm.reverse ? "ON" : "OFF",
        norm.preservePitch ? "ON" : "OFF",
        getInterpolationLabel(norm.interpolation),
        safeDuration,
        Math.round(retimedMs),
        "",
        "",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  for (const preset of presets) {
    const presetOut = Math.round(computeRetimedDurationMs(preset.config, preset.sourceDurationMs));
    rows.push(
      [
        "独自見本",
        sanitizeSpeedRampText(preset.name, MAX_SPEED_RAMP_NAME_LENGTH),
        0,
        preset.config.points[0]?.speed ?? 1,
        preset.config.freezes.reduce((acc, f) => acc + f.holdDurationMs, 0),
        `点${preset.config.points.length}`,
        preset.config.reverse ? "ON" : "OFF",
        preset.config.preservePitch ? "ON" : "OFF",
        getInterpolationLabel(preset.config.interpolation),
        preset.sourceDurationMs,
        presetOut,
        preset.favorite ? "★" : "",
        sanitizeSpeedRampText(preset.memo, MAX_SPEED_RAMP_MEMO_LENGTH),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return {
    ok: true,
    content: `${CSV_UTF8_BOM}${rows.join("\r\n")}`,
    filename: "speed-ramp-schedule.csv",
    message: `CSV 指示表（UTF-8 BOM・数式防御・独自見本 ${presets.length} 件）を作成しました。`,
  };
}

export function exportSpeedRampJson(
  presets: readonly SpeedRampPresetRecord[],
): SpeedRampExportResult {
  if (presets.length === 0) {
    return {
      ok: false,
      message: "書き出す独自見本が 0 件です。先に名前を付けて保存してください。",
    };
  }
  const payload = {
    schema: SPEED_RAMP_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    presets: presets.map((preset) => ({
      name: sanitizeSpeedRampText(preset.name, MAX_SPEED_RAMP_NAME_LENGTH),
      memo: sanitizeSpeedRampText(preset.memo, MAX_SPEED_RAMP_MEMO_LENGTH),
      favorite: Boolean(preset.favorite),
      sourceDurationMs: preset.sourceDurationMs,
      config: toExportableConfig(preset.config, preset.sourceDurationMs),
    })),
  };
  return {
    ok: true,
    content: JSON.stringify(payload, null, 2),
    filename: "speed-ramp-presets.json",
    message: `共有パック（${presets.length} 件・内部識別子と絶対パスなし）を書き出しました。`,
  };
}

function makeRenamedTitle(baseName: string, usedNames: ReadonlySet<string>): string {
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const trimmedBase = Array.from(baseName)
      .slice(0, Math.max(1, MAX_SPEED_RAMP_NAME_LENGTH - suffix.length))
      .join("");
    const candidate = `${trimmedBase}${suffix}`;
    if (!usedNames.has(candidate.toLowerCase()) && !isBuiltinSpeedRampNameOrId(candidate)) {
      return candidate;
    }
  }
  return `${Array.from(baseName)
    .slice(0, MAX_SPEED_RAMP_NAME_LENGTH - 3)
    .join("")}_別`;
}

export function importSpeedRampJson(
  rawJson: string,
  existingPresets: readonly SpeedRampPresetRecord[],
  policy: SpeedRampConflictPolicy,
): SpeedRampImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      presets: existingPresets,
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      rejected: 1,
      message: "JSON の形式が正しくありません。内容を確認してください。",
    };
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      presets: existingPresets,
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      rejected: 1,
      message: "読み込んだデータの構造が無効です。",
    };
  }

  const root = parsed as Record<string, unknown>;
  if (root.schema !== SPEED_RAMP_PACK_SCHEMA || !Array.isArray(root.presets)) {
    return {
      ok: false,
      presets: existingPresets,
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      rejected: 1,
      message: "スピードランプ共有パック形式ではありません。",
    };
  }

  const working: SpeedRampPresetRecord[] = [...existingPresets];
  const usedNames = new Set(working.map((p) => p.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;
  let rejected = 0;
  let sanitizedCount = 0;
  const now = new Date().toISOString();

  for (const rawItem of root.presets) {
    if (!rawItem || typeof rawItem !== "object") {
      rejected += 1;
      continue;
    }
    const obj = rawItem as Record<string, unknown>;
    const rawName =
      typeof obj.name === "string"
        ? sanitizeSpeedRampText(obj.name, MAX_SPEED_RAMP_NAME_LENGTH)
        : "";
    if (!rawName || isBuiltinSpeedRampNameOrId(rawName)) {
      rejected += 1;
      continue;
    }
    const sourceDurationMs = sanitizeSourceDuration(obj.sourceDurationMs);
    const cfgResult = parseSanitizedConfig(obj.config, sourceDurationMs);
    if (!cfgResult.ok) {
      rejected += 1;
      continue;
    }
    if (cfgResult.droppedEntries > 0) sanitizedCount += cfgResult.droppedEntries;

    const memo =
      typeof obj.memo === "string"
        ? sanitizeSpeedRampText(obj.memo, MAX_SPEED_RAMP_MEMO_LENGTH)
        : "";
    const existingIdx = working.findIndex((p) => p.name.toLowerCase() === rawName.toLowerCase());

    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        working[existingIdx] = {
          ...working[existingIdx],
          memo,
          favorite: Boolean(obj.favorite),
          sourceDurationMs,
          config: cfgResult.config,
          updatedAt: now,
        };
        overwritten += 1;
        continue;
      }
      if (working.length >= MAX_SPEED_RAMP_PRESETS) {
        skipped += 1;
        continue;
      }
      const nextName = makeRenamedTitle(rawName, usedNames);
      working.push({
        id: makePresetId(working),
        name: nextName,
        memo,
        favorite: Boolean(obj.favorite),
        sourceDurationMs,
        config: cfgResult.config,
        createdAt: now,
        updatedAt: now,
      });
      usedNames.add(nextName.toLowerCase());
      renamed += 1;
      continue;
    }

    if (working.length >= MAX_SPEED_RAMP_PRESETS) {
      skipped += 1;
      continue;
    }
    working.push({
      id: makePresetId(working),
      name: rawName,
      memo,
      favorite: Boolean(obj.favorite),
      sourceDurationMs,
      config: cfgResult.config,
      createdAt: now,
      updatedAt: now,
    });
    usedNames.add(rawName.toLowerCase());
    added += 1;
  }

  const parts = [
    added > 0 ? `追加 ${added}件` : "",
    overwritten > 0 ? `上書き ${overwritten}件` : "",
    renamed > 0 ? `別名保存 ${renamed}件` : "",
    skipped > 0 ? `スキップ ${skipped}件` : "",
    rejected > 0 ? `無効除外 ${rejected}件` : "",
    sanitizedCount > 0 ? `異常値補正 ${sanitizedCount}件` : "",
  ].filter(Boolean);

  return {
    ok: true,
    presets: working,
    added,
    overwritten,
    renamed,
    skipped,
    rejected,
    message:
      parts.length > 0
        ? `取り込み完了：${parts.join("・")}。`
        : "取り込み対象の見本がありませんでした。",
  };
}

export const SPEED_RAMP_LIMITS = {
  minSpeed: MIN_SPEED_MULTIPLIER,
  maxSpeed: MAX_SPEED_MULTIPLIER,
  minFreezeHoldMs: MIN_FREEZE_HOLD_MS,
  maxFreezeHoldMs: MAX_FREEZE_HOLD_MS,
} as const;
