/**
 * 構成バリエーション案（レイヤーカンプ）の仕様一覧書き出し（Markdown / RFC4180 CSV）
 * および JSON パック往復交換のための純粋エンジン（Issue #701）。
 *
 * 内部識別子（comp_... / layer_...）は外部出力に一切含めない。
 */
import type { BlendModeDto, LayerDto_Serialize } from "../../generated/bindings";
import {
  LAYER_COMP_STATUS_META,
  type LayerComp,
  type LayerCompSnapshot,
  type LayerCompStatus,
  normalizeLayerCompStatus,
} from "./layerCompsEngine";

export type LayerCompImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface LayerCompImportResult {
  readonly ok: boolean;
  readonly comps: LayerComp[];
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly skippedCount: number;
  readonly invalidCount: number;
  readonly missingLayerRefCount: number;
  readonly error?: string;
}

const VALID_BLEND_MODES = new Set<BlendModeDto>([
  "normal",
  "darken",
  "multiply",
  "color_burn",
  "linear_burn",
  "lighten",
  "screen",
  "color_dodge",
  "linear_dodge",
  "overlay",
  "soft_light",
  "hard_light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
]);

function escapeMarkdownCell(raw: string): string {
  return raw
    .replace(/\|/g, "\\|")
    .replace(/\r?\n+/g, " ")
    .trim();
}

function escapeCsvCell(raw: string): string {
  if (!/[",\r\n]/.test(raw)) return raw;
  return `"${raw.replace(/"/g, '""')}"`;
}

function formatDateForSpec(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || "-";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function exportLayerCompsToMarkdown(
  comps: readonly LayerComp[],
  documentTitle = "構成バリエーション案 仕様一覧",
): string {
  const lines: string[] = [`# ${documentTitle}`, ""];
  if (comps.length === 0) {
    lines.push("保存されているバリエーション案はありません。");
    return lines.join("\n");
  }
  lines.push(`全 ${comps.length} 案`, "");
  lines.push("| 順序 | 案名 | 承認状態 | 提案メモ | 対象層数 | 更新日時 |");
  lines.push("| ---: | --- | --- | --- | ---: | --- |");
  for (let i = 0; i < comps.length; i += 1) {
    const comp = comps[i];
    const statusLabel = LAYER_COMP_STATUS_META[normalizeLayerCompStatus(comp.status)].labelJa;
    lines.push(
      `| ${i + 1} | ${escapeMarkdownCell(comp.name)} | ${escapeMarkdownCell(statusLabel)} | ${escapeMarkdownCell(comp.note || "-")} | ${comp.layers.length} | ${escapeMarkdownCell(formatDateForSpec(comp.updatedAt))} |`,
    );
  }
  return lines.join("\n");
}

export const LAYER_COMPS_CSV_HEADERS = [
  "順序",
  "案名",
  "承認状態",
  "提案メモ",
  "対象層数",
  "更新日時",
] as const;

export function exportLayerCompsToCsv(
  comps: readonly LayerComp[],
  options?: { readonly includeBom?: boolean },
): string {
  const rows: string[] = [LAYER_COMPS_CSV_HEADERS.map(escapeCsvCell).join(",")];
  for (let i = 0; i < comps.length; i += 1) {
    const comp = comps[i];
    const statusLabel = LAYER_COMP_STATUS_META[normalizeLayerCompStatus(comp.status)].labelJa;
    rows.push(
      [
        String(i + 1),
        comp.name,
        statusLabel,
        comp.note ?? "",
        String(comp.layers.length),
        formatDateForSpec(comp.updatedAt),
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  const body = rows.join("\r\n");
  return (options?.includeBom ?? true) ? `\uFEFF${body}` : body;
}

export function parseLayerCompsCsvRecords(rawCsv: string): string[][] {
  const input = rawCsv.startsWith("\uFEFF") ? rawCsv.slice(1) : rawCsv;
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && input[i + 1] === "\n") {
      row.push(cell);
      records.push(row);
      row = [];
      cell = "";
      i += 1;
    } else if (ch === "\n") {
      row.push(cell);
      records.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    records.push(row);
  }
  return records;
}

export function exportLayerCompsToJson(
  comps: readonly LayerComp[],
  currentLayers: readonly LayerDto_Serialize[],
  packName = "構成バリエーション案パック",
): string {
  const nameById = new Map(currentLayers.map((l) => [l.id, l.name]));
  const payload = {
    version: 1,
    name: packName,
    comps: comps.map((comp) => ({
      name: comp.name,
      status: normalizeLayerCompStatus(comp.status),
      note: comp.note ?? "",
      captureVisibility: comp.captureVisibility,
      captureOpacity: comp.captureOpacity,
      capturePosition: comp.capturePosition,
      updatedAt: comp.updatedAt,
      layers: comp.layers.map((snap) => ({
        layerName: nameById.get(snap.layerId) ?? snap.layerName ?? "名称未設定レイヤー",
        visible: Boolean(snap.visible),
        opacity: snap.opacity,
        ...(snap.blendMode ? { blendMode: snap.blendMode } : {}),
        ...(snap.transform ? { transform: { ...snap.transform } } : {}),
      })),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

function clampOpacity(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Number(Math.max(0, Math.min(1, value)).toFixed(4));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Number(value.toFixed(4)) : fallback;
}

let importCompIdSeq = 1;

function nextImportedCompId(): string {
  return `comp_imp_${Date.now().toString(36)}_${importCompIdSeq++}`;
}

function buildUniqueRenamedCompName(baseName: string, usedKeys: ReadonlySet<string>): string {
  const clean = baseName.trim() || "取込案";
  const cand1 = `${clean}（取込）`;
  if (!usedKeys.has(cand1.toLowerCase())) return cand1;
  for (let i = 2; i <= 999; i += 1) {
    const cand = `${clean}（取込 ${i}）`;
    if (!usedKeys.has(cand.toLowerCase())) return cand;
  }
  return `${clean}（取込 ${Date.now()}）`;
}

export function importLayerCompsFromJson(
  rawJson: string,
  existingComps: readonly LayerComp[],
  currentLayers: readonly LayerDto_Serialize[],
  policy: LayerCompImportConflictPolicy,
  nowIso = new Date().toISOString(),
): LayerCompImportResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      comps: existingComps.map((c) => ({ ...c, layers: c.layers.map((s) => ({ ...s })) })),
      addedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      invalidCount: 0,
      missingLayerRefCount: 0,
      error: "JSON テキストが空です",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      comps: existingComps.map((c) => ({ ...c, layers: c.layers.map((s) => ({ ...s })) })),
      addedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      invalidCount: 1,
      missingLayerRefCount: 0,
      error: "JSON の構文が正しくありません",
    };
  }

  let list: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === "object") {
    const rec = parsed as Record<string, unknown>;
    if (Array.isArray(rec.comps)) {
      list = rec.comps;
    }
  }
  if (!list) {
    return {
      ok: false,
      comps: existingComps.map((c) => ({ ...c, layers: c.layers.map((s) => ({ ...s })) })),
      addedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      invalidCount: 1,
      missingLayerRefCount: 0,
      error: "JSON は配列または comps 配列を含むオブジェクトにしてください",
    };
  }

  const layerByName = new Map<string, LayerDto_Serialize>();
  for (const layer of currentLayers) {
    layerByName.set(layer.name.trim().toLowerCase(), layer);
  }

  const nextComps = existingComps.map((c) => ({ ...c, layers: c.layers.map((s) => ({ ...s })) }));
  const indexByNameKey = new Map<string, number>();
  const usedNameKeys = new Set<string>();
  for (let i = 0; i < nextComps.length; i += 1) {
    const key = nextComps[i].name.trim().toLowerCase();
    usedNameKeys.add(key);
    if (!indexByNameKey.has(key)) indexByNameKey.set(key, i);
  }

  let addedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let invalidCount = 0;
  let missingLayerRefCount = 0;

  for (const rawItem of list) {
    if (!rawItem || typeof rawItem !== "object") {
      invalidCount += 1;
      continue;
    }
    const rec = rawItem as Record<string, unknown>;
    const rawName = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!rawName) {
      invalidCount += 1;
      continue;
    }

    const status: LayerCompStatus = normalizeLayerCompStatus(rec.status);
    const note =
      typeof rec.note === "string" && rec.note.trim().length > 0
        ? rec.note.trim().slice(0, 200)
        : undefined;
    const captureVisibility =
      rec.captureVisibility !== undefined ? Boolean(rec.captureVisibility) : true;
    const captureOpacity = rec.captureOpacity !== undefined ? Boolean(rec.captureOpacity) : true;
    const capturePosition = rec.capturePosition !== undefined ? Boolean(rec.capturePosition) : true;
    const updatedAt =
      typeof rec.updatedAt === "string" && rec.updatedAt.trim().length > 0 ? rec.updatedAt : nowIso;

    const snapshots: LayerCompSnapshot[] = [];
    if (Array.isArray(rec.layers)) {
      for (let li = 0; li < rec.layers.length; li += 1) {
        const rawSnap = rec.layers[li];
        if (!rawSnap || typeof rawSnap !== "object") continue;
        const sObj = rawSnap as Record<string, unknown>;
        const layerName =
          typeof sObj.layerName === "string" && sObj.layerName.trim().length > 0
            ? sObj.layerName.trim()
            : "";
        const matched = layerName ? layerByName.get(layerName.toLowerCase()) : undefined;
        if (!matched) {
          missingLayerRefCount += 1;
        }
        const blendMode =
          typeof sObj.blendMode === "string" &&
          VALID_BLEND_MODES.has(sObj.blendMode as BlendModeDto)
            ? (sObj.blendMode as BlendModeDto)
            : undefined;
        const rawTransform =
          sObj.transform && typeof sObj.transform === "object"
            ? (sObj.transform as Record<string, unknown>)
            : null;
        snapshots.push({
          layerId: matched ? matched.id : `missing_ref_${li}`,
          layerName: layerName || "削除されたレイヤー",
          visible: sObj.visible !== undefined ? Boolean(sObj.visible) : true,
          opacity: clampOpacity(sObj.opacity),
          ...(blendMode ? { blendMode } : {}),
          ...(rawTransform
            ? {
                transform: {
                  x: finiteOr(rawTransform.x, 0),
                  y: finiteOr(rawTransform.y, 0),
                  scale: finiteOr(rawTransform.scale, 1),
                  rotation: finiteOr(rawTransform.rotation, 0),
                  ...(typeof rawTransform.scaleY === "number" &&
                  Number.isFinite(rawTransform.scaleY)
                    ? { scaleY: finiteOr(rawTransform.scaleY, 1) }
                    : {}),
                  ...(typeof rawTransform.flipX === "boolean" ? { flipX: rawTransform.flipX } : {}),
                  ...(typeof rawTransform.flipY === "boolean" ? { flipY: rawTransform.flipY } : {}),
                },
              }
            : {}),
        });
      }
    }

    const nameKey = rawName.toLowerCase();
    const conflictIdx = indexByNameKey.get(nameKey);
    if (conflictIdx !== undefined) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextComps[conflictIdx];
        // 元の案 ID と並び順を厳密に保持する
        nextComps[conflictIdx] = {
          ...existing,
          status,
          ...(note ? { note } : { note: undefined }),
          captureVisibility,
          captureOpacity,
          capturePosition,
          updatedAt: nowIso,
          layers: snapshots,
        };
        updatedCount += 1;
        continue;
      }
      // policy === "rename"
      const renamed = buildUniqueRenamedCompName(rawName, usedNameKeys);
      const created: LayerComp = {
        id: nextImportedCompId(),
        name: renamed,
        status,
        ...(note ? { note } : {}),
        createdAt: nowIso,
        updatedAt,
        captureVisibility,
        captureOpacity,
        capturePosition,
        layers: snapshots,
      };
      nextComps.push(created);
      usedNameKeys.add(renamed.toLowerCase());
      addedCount += 1;
      continue;
    }

    const created: LayerComp = {
      id: nextImportedCompId(),
      name: rawName,
      status,
      ...(note ? { note } : {}),
      createdAt: nowIso,
      updatedAt,
      captureVisibility,
      captureOpacity,
      capturePosition,
      layers: snapshots,
    };
    nextComps.push(created);
    usedNameKeys.add(nameKey);
    indexByNameKey.set(nameKey, nextComps.length - 1);
    addedCount += 1;
  }

  if (addedCount === 0 && updatedCount === 0 && skippedCount === 0) {
    return {
      ok: false,
      comps: existingComps.map((c) => ({ ...c, layers: c.layers.map((s) => ({ ...s })) })),
      addedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      invalidCount,
      missingLayerRefCount,
      error: "有効なバリエーション案が見つかりませんでした",
    };
  }

  return {
    ok: true,
    comps: nextComps,
    addedCount,
    updatedCount,
    skippedCount,
    invalidCount,
    missingLayerRefCount,
  };
}
