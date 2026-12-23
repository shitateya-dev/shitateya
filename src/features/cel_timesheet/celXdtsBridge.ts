import {
  parseXdts,
  XDTS_BLANK_VALUE,
  XDTS_HEADER_LINE,
  type XdtsDocument,
} from "../timesheet/xdtsEngine";
import type { CelExposureRunItem, CelSheetLayerItem, CelTimesheetState } from "./celTimesheetStore";

interface ShitateyaCelMetaLayer {
  readonly id: string;
  readonly name: string;
  readonly cellLabels: Record<string, string>;
  readonly holdByFrame: Record<string, boolean>;
}

interface ShitateyaCelMeta {
  readonly fps: number;
  readonly layers: ShitateyaCelMetaLayer[];
}

function readShitateyaMeta(doc: XdtsDocument): ShitateyaCelMeta | null {
  const header = doc.json.header;
  if (typeof header !== "object" || header === null || Array.isArray(header)) return null;
  const meta = (header as Record<string, unknown>).shitateyaCelMeta;
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) return null;
  const m = meta as Record<string, unknown>;
  const fps = typeof m.fps === "number" && Number.isFinite(m.fps) && m.fps > 0 ? m.fps : 24;
  if (!Array.isArray(m.layers)) return null;
  const layers: ShitateyaCelMetaLayer[] = [];
  for (const raw of m.layers) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.name !== "string") continue;
    const cellLabels: Record<string, string> = {};
    if (typeof r.cellLabels === "object" && r.cellLabels !== null && !Array.isArray(r.cellLabels)) {
      for (const [k, v] of Object.entries(r.cellLabels as Record<string, unknown>)) {
        if (typeof v === "string") cellLabels[k] = v;
      }
    }
    const holdByFrame: Record<string, boolean> = {};
    if (
      typeof r.holdByFrame === "object" &&
      r.holdByFrame !== null &&
      !Array.isArray(r.holdByFrame)
    ) {
      for (const [k, v] of Object.entries(r.holdByFrame as Record<string, unknown>)) {
        if (typeof v === "boolean") holdByFrame[k] = v;
      }
    }
    layers.push({ id: r.id, name: r.name, cellLabels, holdByFrame });
  }
  return { fps, layers };
}

function slugLayerId(name: string, index: number, used: Set<string>): string {
  const known: Record<string, string> = {
    背景: "bg",
    体: "body",
    目: "eye",
    口: "mouth",
  };
  const base = known[name] ?? `layer_${index + 1}`;
  let candidate = base;
  let seq = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${seq}`;
    seq += 1;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Converts a CelTimesheetState into standard XDTS text (`exchangeDigitalTimeSheet Save Data`
 * header + JSON). Layers are emitted as cell tracks (`fieldId: 0`). Explicit empty runs
 * (`cellKey === null`) emit `SYMBOL_NULL_CELL` so blank/transparent intervals survive round-trip.
 */
export function celTimesheetToXdts(
  sheet: Pick<CelTimesheetState, "fps" | "totalFrames" | "layers">,
): string {
  const sortedLayers = [...sheet.layers].sort((a, b) => a.zOrder - b.zOrder);
  const totalFrames = Math.max(1, Math.floor(sheet.totalFrames));

  const tracks = sortedLayers.map((layer, trackNo) => {
    const sortedRuns = [...layer.exposures].sort((a, b) => a.startFrame - b.startFrame);
    const frameEntries: Array<{ frame: number; value: string }> = [];

    for (let i = 0; i < sortedRuns.length; i += 1) {
      const run = sortedRuns[i];
      if (run.startFrame >= totalFrames) continue;
      const start = Math.max(0, Math.floor(run.startFrame));
      const end = Math.min(totalFrames, start + Math.max(1, Math.floor(run.durationFrames)));
      const value = run.cellKey === null ? XDTS_BLANK_VALUE : run.cellKey;
      frameEntries.push({ frame: start, value });

      const next = sortedRuns[i + 1];
      if (end < totalFrames && (!next || next.startFrame > end)) {
        frameEntries.push({ frame: end, value: XDTS_BLANK_VALUE });
      }
    }

    if (frameEntries.length === 0) {
      frameEntries.push({ frame: 0, value: XDTS_BLANK_VALUE });
    }

    // Deduplicate same frame entries (later entry wins) and sort ascending.
    const byFrame = new Map<number, string>();
    for (const entry of frameEntries) {
      byFrame.set(entry.frame, entry.value);
    }
    const frames = [...byFrame.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([frame, value]) => ({
        frame,
        data: [{ id: 0, values: [value] }],
      }));

    return { trackNo, frames };
  });

  const meta: ShitateyaCelMeta = {
    fps: sheet.fps,
    layers: sortedLayers.map((layer) => {
      const holdByFrame: Record<string, boolean> = {};
      for (const run of layer.exposures) {
        if (run.hold) holdByFrame[String(run.startFrame)] = true;
      }
      return {
        id: layer.id,
        name: layer.name,
        cellLabels: { ...layer.cellLabels },
        holdByFrame,
      };
    }),
  };

  const json = {
    header: {
      cut: "CEL_SHEET",
      scene: "S01",
      shitateyaCelMeta: meta,
    },
    timeTables: [
      {
        duration: totalFrames,
        name: "CEL_SHEET",
        timeTableHeaders: [{ fieldId: 0, names: sortedLayers.map((l) => l.name) }],
        fields: [{ fieldId: 0, tracks }],
      },
    ],
    version: 5,
  };

  return `${XDTS_HEADER_LINE}\n${JSON.stringify(json)}`;
}

export type XdtsToCelResult =
  | {
      readonly ok: true;
      readonly fps: number;
      readonly totalFrames: number;
      readonly layers: CelSheetLayerItem[];
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

/**
 * Imports standard XDTS text (with or without `exchangeDigitalTimeSheet Save Data` header)
 * into CelTimesheetState layers. Preserves `SYMBOL_NULL_CELL` / `NULL` blank intervals as
 * `cellKey: null` and never throws on malformed input.
 */
export function xdtsToCelTimesheet(rawText: string): XdtsToCelResult {
  const parsed = parseXdts(rawText);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  const table = parsed.doc.tables[0];
  if (!table || table.cellTracks.length === 0) {
    return { ok: false, error: "取り込めるセル列（背景・体・目・口など）が見つかりません。" };
  }

  const meta = readShitateyaMeta(parsed.doc);
  const usedIds = new Set<string>();
  const layers: CelSheetLayerItem[] = [];

  for (let idx = 0; idx < table.cellTracks.length; idx += 1) {
    const track = table.cellTracks[idx];
    const metaLayer = meta?.layers.find((m) => m.name === track.label) ?? meta?.layers[idx] ?? null;

    let id: string;
    if (metaLayer && !usedIds.has(metaLayer.id)) {
      usedIds.add(metaLayer.id);
      id = metaLayer.id;
    } else {
      id = slugLayerId(track.label, idx, usedIds);
    }

    const cellLabels: Record<string, string> = metaLayer ? { ...metaLayer.cellLabels } : {};
    const exposures: CelExposureRunItem[] = [];

    for (let sIdx = 0; sIdx < track.segments.length; sIdx += 1) {
      const seg = track.segments[sIdx];
      const cellKey = seg.cell === null ? null : seg.cell;
      if (cellKey !== null && !(cellKey in cellLabels)) {
        cellLabels[cellKey] = `絵 ${cellKey}`;
      }
      exposures.push({
        id: `${id}_${sIdx}`,
        startFrame: seg.startFrame,
        durationFrames: seg.length,
        cellKey,
        hold: Boolean(metaLayer?.holdByFrame[String(seg.startFrame)]),
      });
    }

    layers.push({
      id,
      name: track.label,
      zOrder: idx,
      cellLabels,
      exposures,
    });
  }

  return {
    ok: true,
    fps: meta?.fps ?? 24,
    totalFrames: table.duration,
    layers,
  };
}
