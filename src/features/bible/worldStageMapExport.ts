import type { WorldBibleEntry } from "./worldBibleEngine";
import {
  type ResolvedMapPin,
  WORLD_MAP_PIN_COLOR_META,
  type WorldMapPinColor,
  type WorldStageMapConfig,
} from "./worldGraphMapEngine";

export const WORLD_STAGE_MAP_PACK_SCHEMA = "shitateya.world-stage-map";
export const WORLD_STAGE_MAP_PACK_VERSION = 1;

export type WorldStageMapImportPolicy = "skip" | "overwrite" | "unpinned_only";

export interface WorldStageMapPinFilter {
  readonly query: string;
  readonly color: WorldMapPinColor | "all";
  readonly cutsOnly: boolean;
}

export interface WorldStageMapImportPlanItem {
  readonly locationEntryId: string;
  readonly locationTitle: string;
  readonly existingPinId: string | null;
  readonly action: "add" | "overwrite";
  readonly xPercent: number;
  readonly yPercent: number;
  readonly color: WorldMapPinColor;
  readonly regionNote: string;
}

export interface WorldStageMapImportPlanResult {
  readonly ok: boolean;
  readonly mapTitle?: string;
  readonly scaleLabel?: string;
  readonly items: readonly WorldStageMapImportPlanItem[];
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly missingLocations: readonly string[];
  readonly clamped: number;
  readonly invalid: number;
  readonly summary: string;
  readonly error?: string;
}

const VALID_PIN_COLORS = new Set<WorldMapPinColor>(["emerald", "sky", "amber", "rose", "violet"]);

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 31) || code === 127) continue;
    out += raw[i];
  }
  return out;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).trim().slice(0, maxLen);
}

function roundTo1(value: number): number {
  return Math.round(value * 10) / 10;
}

function escapeMarkdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\r", " ").replaceAll("\n", " ").trim();
}

export function escapeCsvCell(raw: string | number): string {
  let value = typeof raw === "number" ? String(raw) : raw;
  if (
    value.length > 0 &&
    (value[0] === "=" ||
      value[0] === "+" ||
      value[0] === "-" ||
      value[0] === "@" ||
      value[0] === "\t" ||
      value[0] === "\r")
  ) {
    value = `'${value}`;
  }
  if (value.includes('"') || value.includes(",") || value.includes("\n") || value.includes("\r")) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

export function filterWorldStageMapPins(
  pins: readonly ResolvedMapPin[],
  filter: WorldStageMapPinFilter,
): ResolvedMapPin[] {
  const q = filter.query.trim().toLowerCase();
  return pins.filter((item) => {
    if (filter.color !== "all" && item.pin.color !== filter.color) return false;
    if (filter.cutsOnly && item.appearingCuts.length === 0) return false;
    if (!q) return true;
    const hayTitle = item.locationEntry.title.toLowerCase();
    const hayNote = item.pin.regionNote.toLowerCase();
    const haySummary = item.locationEntry.summary.toLowerCase();
    return hayTitle.includes(q) || hayNote.includes(q) || haySummary.includes(q);
  });
}

function mapPinToPublicRow(item: ResolvedMapPin) {
  return {
    locationTitle: item.locationEntry.title,
    xPercent: roundTo1(item.pin.xPercent),
    yPercent: roundTo1(item.pin.yPercent),
    color: item.pin.color,
    colorLabel: WORLD_MAP_PIN_COLOR_META[item.pin.color].labelJa,
    regionNote: item.pin.regionNote,
    summary: item.locationEntry.summary,
    rules: [...item.locationEntry.rules],
    appearingCutCount: item.appearingCuts.length,
    sampleCount: item.linkedSamples.length,
  };
}

export function buildWorldStageMapMarkdown(
  mapConfig: WorldStageMapConfig,
  pins: readonly ResolvedMapPin[],
): string {
  const lines: string[] = [
    `# ${escapeMarkdownCell(mapConfig.mapTitle || "舞台地図")}`,
    "",
    `- 縮尺表記: ${escapeMarkdownCell(mapConfig.scaleLabel || "未設定")}`,
    `- 登録地点数: ${pins.length} 件`,
    "",
    "| 場所名 | X (%) | Y (%) | 色 | 地理・移動メモ | 要約 | ルール | 登場カット数 | 背景見本数 |",
    "| --- | ---: | ---: | --- | --- | --- | --- | ---: | ---: |",
  ];
  for (const item of pins) {
    const row = mapPinToPublicRow(item);
    lines.push(
      `| ${escapeMarkdownCell(row.locationTitle)} | ${row.xPercent} | ${row.yPercent} | ${escapeMarkdownCell(row.colorLabel)} | ${escapeMarkdownCell(row.regionNote)} | ${escapeMarkdownCell(row.summary)} | ${escapeMarkdownCell(row.rules.join(" / "))} | ${row.appearingCutCount} | ${row.sampleCount} |`,
    );
  }
  return lines.join("\n");
}

export function buildWorldStageMapCsv(
  mapConfig: WorldStageMapConfig,
  pins: readonly ResolvedMapPin[],
): string {
  const headers = [
    "地図名",
    "縮尺",
    "場所名",
    "X座標(%)",
    "Y座標(%)",
    "ピン色",
    "地理・移動メモ",
    "要約",
    "ルール",
    "登場カット数",
    "背景見本数",
  ];
  const rows: string[] = [headers.map(escapeCsvCell).join(",")];
  for (const item of pins) {
    const row = mapPinToPublicRow(item);
    rows.push(
      [
        mapConfig.mapTitle,
        mapConfig.scaleLabel,
        row.locationTitle,
        row.xPercent,
        row.yPercent,
        row.colorLabel,
        row.regionNote,
        row.summary,
        row.rules.join(" / "),
        row.appearingCutCount,
        row.sampleCount,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\n")}`;
}

export function buildWorldStageMapJson(
  mapConfig: WorldStageMapConfig,
  pins: readonly ResolvedMapPin[],
): string {
  const payload = {
    schema: WORLD_STAGE_MAP_PACK_SCHEMA,
    version: WORLD_STAGE_MAP_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    mapTitle: mapConfig.mapTitle,
    scaleLabel: mapConfig.scaleLabel,
    pins: pins.map((item) => {
      const row = mapPinToPublicRow(item);
      return {
        locationTitle: row.locationTitle,
        xPercent: row.xPercent,
        yPercent: row.yPercent,
        color: row.color,
        regionNote: row.regionNote,
        summary: row.summary,
        rules: row.rules,
        appearingCutCount: row.appearingCutCount,
        sampleCount: row.sampleCount,
      };
    }),
  };
  return JSON.stringify(payload, null, 2);
}

function formatImportSummary(
  added: number,
  overwritten: number,
  skipped: number,
  missingCount: number,
  clamped: number,
  invalid: number,
): string {
  const parts: string[] = [];
  if (added > 0) parts.push(`追加 ${added}件`);
  if (overwritten > 0) parts.push(`上書き ${overwritten}件`);
  if (skipped > 0) parts.push(`スキップ ${skipped}件`);
  if (missingCount > 0) parts.push(`未登録場所 ${missingCount}件`);
  if (clamped > 0) parts.push(`補正 ${clamped}件`);
  if (invalid > 0) parts.push(`無効 ${invalid}件`);
  return parts.length > 0
    ? `取り込み完了: ${parts.join("・")}`
    : "取り込み対象がありませんでした。";
}

export function planWorldStageMapImport(
  rawText: string,
  policy: WorldStageMapImportPolicy,
  locationEntries: readonly WorldBibleEntry[],
  existingPins: readonly ResolvedMapPin[],
  defaultColor: WorldMapPinColor = "emerald",
): WorldStageMapImportPlanResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      items: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      missingLocations: [],
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "取り込む共有データ（JSON）を貼り付けてください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      items: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      missingLocations: [],
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "共有データの形式が正しくありません。読み込みを中止しました。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      items: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      missingLocations: [],
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "共有データの構造を解釈できませんでした。",
    };
  }
  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== WORLD_STAGE_MAP_PACK_SCHEMA) {
    return {
      ok: false,
      items: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      missingLocations: [],
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "舞台地図の共有データではありません。",
    };
  }
  if (pack.version !== WORLD_STAGE_MAP_PACK_VERSION || !Array.isArray(pack.pins)) {
    return {
      ok: false,
      items: [],
      added: 0,
      overwritten: 0,
      skipped: 0,
      missingLocations: [],
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "非対応の形式または地点一覧が見つかりません。",
    };
  }

  const entryByTitle = new Map<string, WorldBibleEntry>();
  for (const entry of locationEntries) {
    if (entry.kind === "location") {
      entryByTitle.set(entry.title.trim().toLowerCase(), entry);
    }
  }
  const existingPinByEntryId = new Map<string, ResolvedMapPin>();
  for (const p of existingPins) {
    existingPinByEntryId.set(p.locationEntry.entryId, p);
  }

  const items: WorldStageMapImportPlanItem[] = [];
  const missingLocations: string[] = [];
  const seenTargets = new Set<string>();
  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let clamped = 0;
  let invalid = 0;

  for (const rawItem of pack.pins) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      invalid += 1;
      continue;
    }
    const obj = rawItem as Record<string, unknown>;
    const locationTitle = sanitizeText(obj.locationTitle, 100);
    if (!locationTitle) {
      invalid += 1;
      continue;
    }
    const matchedEntry = entryByTitle.get(locationTitle.toLowerCase());
    if (!matchedEntry) {
      missingLocations.push(locationTitle);
      continue;
    }
    if (seenTargets.has(matchedEntry.entryId)) {
      skipped += 1;
      continue;
    }
    seenTargets.add(matchedEntry.entryId);

    if (
      typeof obj.xPercent !== "number" ||
      !Number.isFinite(obj.xPercent) ||
      typeof obj.yPercent !== "number" ||
      !Number.isFinite(obj.yPercent)
    ) {
      invalid += 1;
      continue;
    }
    let xPercent = obj.xPercent;
    if (xPercent < 0) {
      xPercent = 0;
      clamped += 1;
    } else if (xPercent > 100) {
      xPercent = 100;
      clamped += 1;
    }
    let yPercent = obj.yPercent;
    if (yPercent < 0) {
      yPercent = 0;
      clamped += 1;
    } else if (yPercent > 100) {
      yPercent = 100;
      clamped += 1;
    }
    let color: WorldMapPinColor = defaultColor;
    if (typeof obj.color === "string" && VALID_PIN_COLORS.has(obj.color as WorldMapPinColor)) {
      color = obj.color as WorldMapPinColor;
    } else if (obj.color !== undefined) {
      clamped += 1;
    }
    const regionNote = sanitizeText(obj.regionNote ?? "", 200);
    const existingPin = existingPinByEntryId.get(matchedEntry.entryId) ?? null;

    if (existingPin) {
      if (policy === "skip" || policy === "unpinned_only") {
        skipped += 1;
        continue;
      }
      items.push({
        locationEntryId: matchedEntry.entryId,
        locationTitle: matchedEntry.title,
        existingPinId: existingPin.pin.pinId,
        action: "overwrite",
        xPercent: roundTo1(xPercent),
        yPercent: roundTo1(yPercent),
        color,
        regionNote,
      });
      overwritten += 1;
      continue;
    }

    items.push({
      locationEntryId: matchedEntry.entryId,
      locationTitle: matchedEntry.title,
      existingPinId: null,
      action: "add",
      xPercent: roundTo1(xPercent),
      yPercent: roundTo1(yPercent),
      color,
      regionNote,
    });
    added += 1;
  }

  const mapTitle = sanitizeText(pack.mapTitle, 100) || undefined;
  const scaleLabel = sanitizeText(pack.scaleLabel, 60) || undefined;
  return {
    ok: true,
    mapTitle,
    scaleLabel,
    items,
    added,
    overwritten,
    skipped,
    missingLocations,
    clamped,
    invalid,
    summary: formatImportSummary(
      added,
      overwritten,
      skipped,
      missingLocations.length,
      clamped,
      invalid,
    ),
  };
}
