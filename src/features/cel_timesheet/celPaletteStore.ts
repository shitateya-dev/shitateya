import { useSyncExternalStore } from "react";
import {
  type CelCharacterPalette,
  type CelPaletteSwatch,
  type CelPaletteVariation,
  type ColorTransformParams,
  createBuiltInVariations,
  createDefaultCharacterPalettes,
  hasControlChars,
  importPalettePackJson,
  interpolateVariationColors,
  MAX_PALETTE_CHARACTERS,
  MAX_PALETTE_NAME_LEN,
  MAX_PALETTE_SWATCHES,
  MAX_PALETTE_VARIATIONS,
  MAX_SWATCH_NAME_LEN,
  MAX_VARIATION_NOTE_LEN,
  normalizeCellLinksInput,
  normalizeHexColor,
  normalizeOpacity,
  parseGplPalette,
  resolvePaletteVariation,
  validateCharacterPalettes,
  validateSafePaletteJsonRaw,
} from "./celPaletteEngine";

export const CEL_PALETTE_STORAGE_PREFIX = "shitateya.cel_palette.v1.";
export const MAX_PALETTE_HISTORY = 50;

export interface CelPaletteStoreState {
  readonly projectId: string;
  readonly palettes: readonly CelCharacterPalette[];
  readonly activePaletteId: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly initialized: boolean;
  readonly recoveryNotice: string | null;
}

export interface PaletteActionResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly summary?: string;
  readonly protectedCount?: number;
  readonly updatedCount?: number;
  readonly addedCount?: number;
}

interface PaletteHistorySnapshot {
  readonly palettes: CelCharacterPalette[];
  readonly activePaletteId: string;
}

interface ProjectBucket {
  state: CelPaletteStoreState;
  undoStack: PaletteHistorySnapshot[];
  redoStack: PaletteHistorySnapshot[];
  idSeq: number;
}

export function normalizePaletteProjectId(rawProjectId?: string | null): string {
  const trimmed = rawProjectId?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : "default";
}

export function getPaletteStorageKey(projectId: string): string {
  return `${CEL_PALETTE_STORAGE_PREFIX}${encodeURIComponent(normalizePaletteProjectId(projectId))}`;
}

function getStorage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function clonePalettes(palettes: readonly CelCharacterPalette[]): CelCharacterPalette[] {
  return palettes.map((pal) => ({
    ...pal,
    swatches: pal.swatches.map((sw) => ({
      ...sw,
      linkedCells: [...sw.linkedCells],
    })),
    variations: pal.variations.map((v) => ({
      ...v,
      transform: { ...v.transform },
      overrides: { ...v.overrides },
    })),
  }));
}

function captureSnapshot(bucket: ProjectBucket): PaletteHistorySnapshot {
  return {
    palettes: clonePalettes(bucket.state.palettes),
    activePaletteId: bucket.state.activePaletteId,
  };
}

function withCounts(bucket: ProjectBucket, next: CelPaletteStoreState): CelPaletteStoreState {
  return {
    ...next,
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
  };
}

function nextStableId(bucket: ProjectBucket, prefix: string): string {
  const allIds = new Set<string>();
  for (const p of bucket.state.palettes) {
    allIds.add(p.paletteId);
    for (const s of p.swatches) allIds.add(s.swatchId);
    for (const v of p.variations) allIds.add(v.variationId);
  }
  let candidate = `${prefix}_${bucket.idSeq}`;
  bucket.idSeq += 1;
  while (allIds.has(candidate)) {
    candidate = `${prefix}_${bucket.idSeq}`;
    bucket.idSeq += 1;
  }
  return candidate;
}

const buckets = new Map<string, ProjectBucket>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function getOrCreateBucket(rawProjectId?: string | null): ProjectBucket {
  const projectId = normalizePaletteProjectId(rawProjectId);
  const existing = buckets.get(projectId);
  if (existing) {
    if (!existing.state.initialized) {
      hydrateBucket(existing);
    }
    return existing;
  }
  const defaults = createDefaultCharacterPalettes();
  const bucket: ProjectBucket = {
    state: {
      projectId,
      palettes: defaults,
      activePaletteId: defaults[0].paletteId,
      undoCount: 0,
      redoCount: 0,
      initialized: false,
      recoveryNotice: null,
    },
    undoStack: [],
    redoStack: [],
    idSeq: 1,
  };
  hydrateBucket(bucket);
  buckets.set(projectId, bucket);
  return bucket;
}

function hydrateBucket(bucket: ProjectBucket): void {
  const key = getPaletteStorageKey(bucket.state.projectId);
  let notice: string | null = null;
  const storage = getStorage();
  if (storage) {
    try {
      const raw = storage.getItem(key);
      if (raw !== null) {
        const safe = validateSafePaletteJsonRaw(raw);
        if (!safe.ok) {
          notice = "保存された連動パレットデータが破損していたため、既定パレットへ復旧しました。";
        } else {
          const rec = safe.data as { palettes?: unknown; activePaletteId?: unknown } | null;
          const val = validateCharacterPalettes(rec?.palettes);
          if (!val.ok) {
            notice = "保存された連動パレットの内容が不正だったため、既定パレットへ復旧しました。";
          } else {
            const activeId =
              typeof rec?.activePaletteId === "string" &&
              val.data.some((p) => p.paletteId === rec.activePaletteId)
                ? rec.activePaletteId
                : val.data[0].paletteId;
            bucket.state = withCounts(bucket, {
              ...bucket.state,
              palettes: val.data,
              activePaletteId: activeId,
              initialized: true,
              recoveryNotice: null,
            });
            return;
          }
        }
      }
    } catch {
      notice = "保存領域の読み取りに失敗したため、既定パレットで開始しました。";
    }
  }
  const defaults = createDefaultCharacterPalettes();
  bucket.state = withCounts(bucket, {
    ...bucket.state,
    palettes: defaults,
    activePaletteId: defaults[0].paletteId,
    initialized: true,
    recoveryNotice: notice,
  });
}

function serializeBucket(state: CelPaletteStoreState): string {
  return JSON.stringify({
    schema: "shitateya.cel-palette-store",
    version: 1,
    activePaletteId: state.activePaletteId,
    palettes: state.palettes,
  });
}

/** 書き込み→読み戻し照合→失敗時メモリ＆ストレージ完全ロールバック */
function commitWithPersistence(
  bucket: ProjectBucket,
  nextPalettes: CelCharacterPalette[],
  nextActivePaletteId: string,
  recordUndo: boolean,
): PaletteActionResult {
  const prevState = bucket.state;
  const prevUndo = bucket.undoStack.slice();
  const prevRedo = bucket.redoStack.slice();

  const storage = getStorage();
  const key = getPaletteStorageKey(bucket.state.projectId);
  let prevRaw: string | null = null;
  if (storage) {
    try {
      prevRaw = storage.getItem(key);
    } catch {
      return {
        ok: false,
        error: "保存領域の読み取りに失敗したため、変更を中止しました。",
      };
    }
  }

  if (recordUndo) {
    bucket.undoStack.push(captureSnapshot(bucket));
    if (bucket.undoStack.length > MAX_PALETTE_HISTORY) {
      bucket.undoStack = bucket.undoStack.slice(bucket.undoStack.length - MAX_PALETTE_HISTORY);
    }
    bucket.redoStack = [];
  }

  const candidateState: CelPaletteStoreState = withCounts(bucket, {
    ...bucket.state,
    palettes: nextPalettes,
    activePaletteId: nextActivePaletteId,
    recoveryNotice: null,
  });
  const payload = serializeBucket(candidateState);

  const rollback = (error: string): PaletteActionResult => {
    bucket.undoStack = prevUndo;
    bucket.redoStack = prevRedo;
    bucket.state = prevState;
    if (storage) {
      try {
        if (prevRaw === null) storage.removeItem(key);
        else storage.setItem(key, prevRaw);
      } catch {
        // ignore rollback storage error
      }
    }
    emit();
    return { ok: false, error };
  };

  if (storage) {
    try {
      storage.setItem(key, payload);
      const readback = storage.getItem(key);
      if (readback !== payload) {
        return rollback("保存データの読み戻し照合に失敗したため、直前の状態へ戻しました。");
      }
    } catch {
      return rollback("保存領域への書き込みに失敗したため、直前の状態へ戻しました。");
    }
  }

  bucket.state = candidateState;
  emit();
  return { ok: true };
}

function updateActivePalette(
  projectId: string | null | undefined,
  updater: (
    palette: CelCharacterPalette,
    bucket: ProjectBucket,
  ) =>
    | { ok: true; next: CelCharacterPalette; result?: PaletteActionResult }
    | { ok: false; error: string },
  recordUndo = true,
): PaletteActionResult {
  const bucket = getOrCreateBucket(projectId);
  const idx = bucket.state.palettes.findIndex((p) => p.paletteId === bucket.state.activePaletteId);
  if (idx < 0) return { ok: false, error: "選択中のキャラクターパレットが見つかりません。" };
  const target = bucket.state.palettes[idx];
  const res = updater(target, bucket);
  if (!res.ok) return { ok: false, error: res.error };
  if (res.next === target) {
    return { ok: true, ...res.result };
  }
  const nextPalettes = clonePalettes(bucket.state.palettes);
  nextPalettes[idx] = res.next;
  const committed = commitWithPersistence(
    bucket,
    nextPalettes,
    bucket.state.activePaletteId,
    recordUndo,
  );
  if (!committed.ok) return committed;
  return { ...committed, ...res.result };
}

export function subscribeCelPalette(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCelPaletteState(projectId?: string | null): CelPaletteStoreState {
  return getOrCreateBucket(projectId).state;
}

export function useCelPaletteState(projectId?: string | null): CelPaletteStoreState {
  const normId = normalizePaletteProjectId(projectId);
  return useSyncExternalStore(
    subscribeCelPalette,
    () => getCelPaletteState(normId),
    () => getCelPaletteState(normId),
  );
}

export const celPaletteActions = {
  selectCharacterPalette(
    projectId: string | null | undefined,
    paletteId: string,
  ): PaletteActionResult {
    const bucket = getOrCreateBucket(projectId);
    if (!bucket.state.palettes.some((p) => p.paletteId === paletteId)) {
      return { ok: false, error: "指定されたキャラクターパレットが見つかりません。" };
    }
    return commitWithPersistence(bucket, clonePalettes(bucket.state.palettes), paletteId, false);
  },

  addCharacterPalette(projectId: string | null | undefined, rawName: string): PaletteActionResult {
    const bucket = getOrCreateBucket(projectId);
    if (hasControlChars(rawName)) {
      return { ok: false, error: "キャラクター名に制御文字は使用できません。" };
    }
    const name = rawName.trim();
    if (!name || name.length > MAX_PALETTE_NAME_LEN) {
      return {
        ok: false,
        error: `キャラクター名は 1〜${MAX_PALETTE_NAME_LEN} 文字で入力してください。`,
      };
    }
    if (bucket.state.palettes.length >= MAX_PALETTE_CHARACTERS) {
      return {
        ok: false,
        error: `キャラクターパレットは最大 ${MAX_PALETTE_CHARACTERS} 件までです。`,
      };
    }
    const newId = nextStableId(bucket, "char");
    const template = createDefaultCharacterPalettes()[0];
    const newPal: CelCharacterPalette = {
      paletteId: newId,
      characterName: name,
      activeVariationId: "daylight",
      variations: createBuiltInVariations(),
      swatches: template.swatches.map((sw, i) => ({
        ...sw,
        swatchId: `${newId}_sw_${i + 1}`,
        linkedCells: [],
        shadowOfSwatchId: sw.shadowOfSwatchId
          ? `${newId}_sw_${template.swatches.findIndex((t) => t.swatchId === sw.shadowOfSwatchId) + 1}`
          : null,
      })),
    };
    const nextPalettes = [...clonePalettes(bucket.state.palettes), newPal];
    return commitWithPersistence(bucket, nextPalettes, newId, true);
  },

  renameCharacterPalette(
    projectId: string | null | undefined,
    rawName: string,
  ): PaletteActionResult {
    if (hasControlChars(rawName)) {
      return { ok: false, error: "キャラクター名に制御文字は使用できません。" };
    }
    const name = rawName.trim();
    if (!name || name.length > MAX_PALETTE_NAME_LEN) {
      return {
        ok: false,
        error: `キャラクター名は 1〜${MAX_PALETTE_NAME_LEN} 文字で入力してください。`,
      };
    }
    return updateActivePalette(projectId, (pal) => ({
      ok: true,
      next: { ...pal, characterName: name },
    }));
  },

  deleteCharacterPalette(
    projectId: string | null | undefined,
    paletteId: string,
  ): PaletteActionResult {
    const bucket = getOrCreateBucket(projectId);
    if (bucket.state.palettes.length <= 1) {
      return { ok: false, error: "最後のキャラクターパレットは削除できません。" };
    }
    const nextPalettes = clonePalettes(bucket.state.palettes).filter(
      (p) => p.paletteId !== paletteId,
    );
    if (nextPalettes.length === bucket.state.palettes.length) {
      return { ok: false, error: "削除対象のキャラクターパレットが見つかりません。" };
    }
    const nextActive = nextPalettes.some((p) => p.paletteId === bucket.state.activePaletteId)
      ? bucket.state.activePaletteId
      : nextPalettes[0].paletteId;
    return commitWithPersistence(bucket, nextPalettes, nextActive, true);
  },

  addSwatch(
    projectId: string | null | undefined,
    input: {
      readonly name: string;
      readonly baseHex: string;
      readonly opacity?: number;
      readonly linkedCellsText?: string;
      readonly shadowOfSwatchId?: string | null;
    },
  ): PaletteActionResult {
    if (hasControlChars(input.name)) {
      return { ok: false, error: "部位名に制御文字は使用できません。" };
    }
    const name = input.name.trim();
    if (!name || name.length > MAX_SWATCH_NAME_LEN) {
      return { ok: false, error: `部位名は 1〜${MAX_SWATCH_NAME_LEN} 文字で入力してください。` };
    }
    const baseHex = normalizeHexColor(input.baseHex);
    if (!baseHex) {
      return { ok: false, error: "色は #RRGGBB 形式で入力してください。" };
    }
    const opacity = normalizeOpacity(input.opacity ?? 1);
    if (opacity === null) {
      return { ok: false, error: "不透明度は 0〜100% の範囲で指定してください。" };
    }
    const cellsRes = normalizeCellLinksInput(input.linkedCellsText ?? "");
    if (!cellsRes.ok) return { ok: false, error: cellsRes.error };

    return updateActivePalette(projectId, (pal, bucket) => {
      if (pal.swatches.length >= MAX_PALETTE_SWATCHES) {
        return { ok: false, error: `部位スウォッチは最大 ${MAX_PALETTE_SWATCHES} 件までです。` };
      }
      const shadowOf =
        input.shadowOfSwatchId && pal.swatches.some((s) => s.swatchId === input.shadowOfSwatchId)
          ? input.shadowOfSwatchId
          : null;
      const newSwatch: CelPaletteSwatch = {
        swatchId: nextStableId(bucket, "sw"),
        name,
        baseHex,
        opacity,
        locked: false,
        linkedCells: cellsRes.data,
        shadowOfSwatchId: shadowOf,
      };
      return { ok: true, next: { ...pal, swatches: [...pal.swatches, newSwatch] } };
    });
  },

  updateSwatch(
    projectId: string | null | undefined,
    swatchId: string,
    patch: {
      readonly name?: string;
      readonly baseHex?: string;
      readonly opacity?: number;
      readonly linkedCellsText?: string;
      readonly shadowOfSwatchId?: string | null;
    },
  ): PaletteActionResult {
    return updateActivePalette(projectId, (pal) => {
      const idx = pal.swatches.findIndex((s) => s.swatchId === swatchId);
      if (idx < 0) return { ok: false, error: "対象の部位スウォッチが見つかりません。" };
      const target = pal.swatches[idx];
      if (target.locked) {
        return {
          ok: false,
          error: `「${target.name}」はロック保護中のため編集できません。先にロックを解除してください。`,
        };
      }

      let name = target.name;
      if (patch.name !== undefined) {
        if (hasControlChars(patch.name)) {
          return { ok: false, error: "部位名に制御文字は使用できません。" };
        }
        const trimmed = patch.name.trim();
        if (!trimmed || trimmed.length > MAX_SWATCH_NAME_LEN) {
          return {
            ok: false,
            error: `部位名は 1〜${MAX_SWATCH_NAME_LEN} 文字で入力してください。`,
          };
        }
        name = trimmed;
      }

      let baseHex = target.baseHex;
      if (patch.baseHex !== undefined) {
        const norm = normalizeHexColor(patch.baseHex);
        if (!norm) return { ok: false, error: "色は #RRGGBB 形式で入力してください。" };
        baseHex = norm;
      }

      let opacity = target.opacity;
      if (patch.opacity !== undefined) {
        const normOp = normalizeOpacity(patch.opacity);
        if (normOp === null)
          return { ok: false, error: "不透明度は 0〜100% の範囲で指定してください。" };
        opacity = normOp;
      }

      let linkedCells = target.linkedCells;
      if (patch.linkedCellsText !== undefined) {
        const res = normalizeCellLinksInput(patch.linkedCellsText);
        if (!res.ok) return { ok: false, error: res.error };
        linkedCells = res.data;
      }

      let shadowOfSwatchId = target.shadowOfSwatchId;
      if (patch.shadowOfSwatchId !== undefined) {
        if (patch.shadowOfSwatchId === null || patch.shadowOfSwatchId === "") {
          shadowOfSwatchId = null;
        } else if (
          patch.shadowOfSwatchId !== swatchId &&
          pal.swatches.some((s) => s.swatchId === patch.shadowOfSwatchId)
        ) {
          shadowOfSwatchId = patch.shadowOfSwatchId;
        } else {
          return { ok: false, error: "比較対象のベース部位が不正です。" };
        }
      }

      const unchanged =
        name === target.name &&
        baseHex === target.baseHex &&
        opacity === target.opacity &&
        shadowOfSwatchId === target.shadowOfSwatchId &&
        linkedCells.length === target.linkedCells.length &&
        linkedCells.every((c, i) => c === target.linkedCells[i]);
      if (unchanged) {
        return { ok: true, next: pal };
      }

      const nextSwatches = [...pal.swatches];
      nextSwatches[idx] = {
        ...target,
        name,
        baseHex,
        opacity,
        linkedCells,
        shadowOfSwatchId,
      };
      return { ok: true, next: { ...pal, swatches: nextSwatches } };
    });
  },

  deleteSwatch(projectId: string | null | undefined, swatchId: string): PaletteActionResult {
    return updateActivePalette(projectId, (pal) => {
      const target = pal.swatches.find((s) => s.swatchId === swatchId);
      if (!target) return { ok: false, error: "削除対象の部位スウォッチが見つかりません。" };
      if (target.locked) {
        return {
          ok: false,
          error: `「${target.name}」はロック保護中のため削除できません。先にロックを解除してください。`,
        };
      }
      if (pal.swatches.length <= 1) {
        return { ok: false, error: "最後の部位スウォッチは削除できません。" };
      }
      const nextSwatches = pal.swatches
        .filter((s) => s.swatchId !== swatchId)
        .map((s) => (s.shadowOfSwatchId === swatchId ? { ...s, shadowOfSwatchId: null } : s));
      const nextVariations = pal.variations.map((v) => {
        if (!Object.hasOwn(v.overrides, swatchId)) return v;
        const nextOv = { ...v.overrides };
        delete nextOv[swatchId];
        return { ...v, overrides: nextOv };
      });
      return {
        ok: true,
        next: { ...pal, swatches: nextSwatches, variations: nextVariations },
      };
    });
  },

  toggleSwatchLock(projectId: string | null | undefined, swatchId: string): PaletteActionResult {
    return updateActivePalette(projectId, (pal) => {
      const idx = pal.swatches.findIndex((s) => s.swatchId === swatchId);
      if (idx < 0) return { ok: false, error: "対象の部位スウォッチが見つかりません。" };
      const nextSwatches = [...pal.swatches];
      nextSwatches[idx] = { ...nextSwatches[idx], locked: !nextSwatches[idx].locked };
      return { ok: true, next: { ...pal, swatches: nextSwatches } };
    });
  },

  selectVariation(projectId: string | null | undefined, variationId: string): PaletteActionResult {
    return updateActivePalette(
      projectId,
      (pal) => {
        if (!pal.variations.some((v) => v.variationId === variationId)) {
          return { ok: false, error: "指定されたバリエーションが見つかりません。" };
        }
        if (pal.activeVariationId === variationId) {
          return { ok: true, next: pal };
        }
        return { ok: true, next: { ...pal, activeVariationId: variationId } };
      },
      true,
    );
  },

  setVariationOverride(
    projectId: string | null | undefined,
    variationId: string,
    swatchId: string,
    rawHex: string,
  ): PaletteActionResult {
    const normHex = normalizeHexColor(rawHex);
    if (!normHex) {
      return { ok: false, error: "上書き色は #RRGGBB 形式で入力してください。" };
    }
    return updateActivePalette(projectId, (pal) => {
      const swatch = pal.swatches.find((s) => s.swatchId === swatchId);
      if (!swatch) return { ok: false, error: "対象の部位スウォッチが見つかりません。" };
      if (swatch.locked) {
        return {
          ok: false,
          error: `「${swatch.name}」はロック保護中のため上書きできません。先にロックを解除してください。`,
        };
      }
      const vIdx = pal.variations.findIndex((v) => v.variationId === variationId);
      if (vIdx < 0) return { ok: false, error: "対象のバリエーションが見つかりません。" };
      const variation = pal.variations[vIdx];
      if (variation.kind === "base") {
        // 基準バリエーションでは基準色そのものを更新
        const nextSwatches = pal.swatches.map((s) =>
          s.swatchId === swatchId ? { ...s, baseHex: normHex } : s,
        );
        return { ok: true, next: { ...pal, swatches: nextSwatches } };
      }
      const nextVariations = [...pal.variations];
      nextVariations[vIdx] = {
        ...variation,
        overrides: { ...variation.overrides, [swatchId]: normHex },
      };
      return { ok: true, next: { ...pal, variations: nextVariations } };
    });
  },

  clearVariationOverride(
    projectId: string | null | undefined,
    variationId: string,
    swatchId: string,
  ): PaletteActionResult {
    return updateActivePalette(projectId, (pal) => {
      const swatch = pal.swatches.find((s) => s.swatchId === swatchId);
      if (!swatch) return { ok: false, error: "対象の部位スウォッチが見つかりません。" };
      if (swatch.locked) {
        return {
          ok: false,
          error: `「${swatch.name}」はロック保護中のため上書き解除できません。先にロックを解除してください。`,
        };
      }
      const vIdx = pal.variations.findIndex((v) => v.variationId === variationId);
      if (vIdx < 0) return { ok: false, error: "対象のバリエーションが見つかりません。" };
      const variation = pal.variations[vIdx];
      if (!Object.hasOwn(variation.overrides, swatchId)) {
        return { ok: true, next: pal };
      }
      const nextOv = { ...variation.overrides };
      delete nextOv[swatchId];
      const nextVariations = [...pal.variations];
      nextVariations[vIdx] = { ...variation, overrides: nextOv };
      return { ok: true, next: { ...pal, variations: nextVariations } };
    });
  },

  createCustomVariation(
    projectId: string | null | undefined,
    input: {
      readonly name: string;
      readonly note?: string;
      readonly transform: ColorTransformParams;
      readonly overrides?: Readonly<Record<string, string>>;
      readonly activate?: boolean;
    },
  ): PaletteActionResult {
    if (hasControlChars(input.name)) {
      return { ok: false, error: "バリエーション名に制御文字は使用できません。" };
    }
    const name = input.name.trim();
    if (!name || name.length > MAX_PALETTE_NAME_LEN) {
      return {
        ok: false,
        error: `バリエーション名は 1〜${MAX_PALETTE_NAME_LEN} 文字で入力してください。`,
      };
    }
    if (input.note && hasControlChars(input.note)) {
      return { ok: false, error: "メモに制御文字は使用できません。" };
    }
    const normTint = normalizeHexColor(input.transform.tintHex);
    if (!normTint) {
      return { ok: false, error: "環境光ティント色は #RRGGBB 形式で指定してください。" };
    }
    return updateActivePalette(projectId, (pal, bucket) => {
      if (pal.variations.length >= MAX_PALETTE_VARIATIONS) {
        return {
          ok: false,
          error: `バリエーションは合計最大 ${MAX_PALETTE_VARIATIONS} 件までです。不要な独自バリエーションを削除してください。`,
        };
      }
      const newVarId = nextStableId(bucket, "var");
      const newVar: CelPaletteVariation = {
        variationId: newVarId,
        name,
        kind: "custom",
        builtIn: false,
        note: (input.note ?? "").trim().slice(0, MAX_VARIATION_NOTE_LEN),
        transform: { ...input.transform, tintHex: normTint },
        overrides: { ...(input.overrides ?? {}) },
      };
      return {
        ok: true,
        next: {
          ...pal,
          variations: [...pal.variations, newVar],
          activeVariationId: input.activate === false ? pal.activeVariationId : newVarId,
        },
      };
    });
  },

  saveInterpolationSnapshot(
    projectId: string | null | undefined,
    fromVariationId: string,
    toVariationId: string,
    ratio01: number,
    rawName: string,
  ): PaletteActionResult {
    if (!Number.isFinite(ratio01) || ratio01 < 0 || ratio01 > 1) {
      return { ok: false, error: "補間率は 0〜100% の範囲で指定してください。" };
    }
    if (hasControlChars(rawName)) {
      return { ok: false, error: "保存名に制御文字は使用できません。" };
    }
    const name = rawName.trim();
    if (!name || name.length > MAX_PALETTE_NAME_LEN) {
      return { ok: false, error: `保存名は 1〜${MAX_PALETTE_NAME_LEN} 文字で入力してください。` };
    }
    return updateActivePalette(projectId, (pal, bucket) => {
      if (pal.variations.length >= MAX_PALETTE_VARIATIONS) {
        return {
          ok: false,
          error: `バリエーションは合計最大 ${MAX_PALETTE_VARIATIONS} 件までです。`,
        };
      }
      const preview = interpolateVariationColors(pal, fromVariationId, toVariationId, ratio01);
      const fromName =
        pal.variations.find((v) => v.variationId === fromVariationId)?.name ?? fromVariationId;
      const toName =
        pal.variations.find((v) => v.variationId === toVariationId)?.name ?? toVariationId;
      const newVarId = nextStableId(bucket, "interp");
      const newVar: CelPaletteVariation = {
        variationId: newVarId,
        name,
        kind: "custom",
        builtIn: false,
        note: `${fromName} → ${toName} ${Math.round(preview.ratio * 100)}% 補間`,
        transform: {
          hueShiftDeg: 0,
          saturationFactor: 1,
          luminanceFactor: 1,
          tintHex: "#FFFFFF",
          tintStrength: 0,
        },
        overrides: preview.overrides,
      };
      return {
        ok: true,
        next: {
          ...pal,
          variations: [...pal.variations, newVar],
          activeVariationId: newVarId,
        },
        result: {
          ok: true,
          protectedCount: preview.lockedProtectedCount,
          summary: `補間スナップショット「${name}」を保存しました（保護 ${preview.lockedProtectedCount} 部位）。`,
        },
      };
    });
  },

  /** 部位メタ＋（基準バリエーションなら基準色／非基準なら実際に変化した場合のみ手動上書き色）を単一 Undo で原子更新 */
  updateSwatchInlineAtomic(
    projectId: string | null | undefined,
    variationId: string,
    swatchId: string,
    input: {
      readonly name: string;
      readonly hex: string;
      readonly opacity: number;
      readonly linkedCellsText: string;
    },
  ): PaletteActionResult {
    return updateActivePalette(projectId, (pal) => {
      const idx = pal.swatches.findIndex((s) => s.swatchId === swatchId);
      if (idx < 0) return { ok: false, error: "対象の部位スウォッチが見つかりません。" };
      const target = pal.swatches[idx];
      if (target.locked) {
        return {
          ok: false,
          error: `「${target.name}」はロック保護中のため編集できません。先にロックを解除してください。`,
        };
      }
      if (hasControlChars(input.name)) {
        return { ok: false, error: "部位名に制御文字は使用できません。" };
      }
      const name = input.name.trim();
      if (!name || name.length > MAX_SWATCH_NAME_LEN) {
        return { ok: false, error: `部位名は 1〜${MAX_SWATCH_NAME_LEN} 文字で入力してください。` };
      }
      const normHex = normalizeHexColor(input.hex);
      if (!normHex) {
        return { ok: false, error: "色は #RRGGBB 形式で入力してください。" };
      }
      const opacity = normalizeOpacity(input.opacity);
      if (opacity === null) {
        return { ok: false, error: "不透明度は 0〜100% の範囲で指定してください。" };
      }
      const cellsRes = normalizeCellLinksInput(input.linkedCellsText);
      if (!cellsRes.ok) return { ok: false, error: cellsRes.error };

      const vIdx = pal.variations.findIndex((v) => v.variationId === variationId);
      if (vIdx < 0) return { ok: false, error: "対象のバリエーションが見つかりません。" };
      const variation = pal.variations[vIdx];
      const isBase = variation.kind === "base";

      const prevResolved =
        resolvePaletteVariation(pal, variation.variationId).swatches.find(
          (s) => s.swatch.swatchId === swatchId,
        )?.hex ?? target.baseHex;
      const hexChanged = normHex !== prevResolved;
      const metaUnchanged =
        name === target.name &&
        opacity === target.opacity &&
        cellsRes.data.length === target.linkedCells.length &&
        cellsRes.data.every((c, i) => c === target.linkedCells[i]);

      if (metaUnchanged && !hexChanged) {
        return { ok: true, next: pal };
      }

      const nextSwatches = [...pal.swatches];
      nextSwatches[idx] = {
        ...target,
        name,
        baseHex: isBase && hexChanged ? normHex : target.baseHex,
        opacity,
        linkedCells: cellsRes.data,
      };

      const nextVariations = [...pal.variations];
      if (!isBase && hexChanged) {
        nextVariations[vIdx] = {
          ...variation,
          overrides: { ...variation.overrides, [swatchId]: normHex },
        };
      }

      return {
        ok: true,
        next: { ...pal, swatches: nextSwatches, variations: nextVariations },
        result: {
          ok: true,
          summary: isBase
            ? "基準色・不透明度・連動セルを更新しました。"
            : hexChanged
              ? "手動上書き色・不透明度・連動セルを更新しました。"
              : "部位名・不透明度・連動セルを更新しました（自動生成色を維持）。",
        },
      };
    });
  },

  deleteCustomVariation(
    projectId: string | null | undefined,
    variationId: string,
  ): PaletteActionResult {
    return updateActivePalette(projectId, (pal) => {
      const target = pal.variations.find((v) => v.variationId === variationId);
      if (!target) return { ok: false, error: "削除対象のバリエーションが見つかりません。" };
      if (target.builtIn || target.kind === "base") {
        return { ok: false, error: "既定または基準バリエーションは削除できません。" };
      }
      if (pal.variations.length <= 1) {
        return { ok: false, error: "最後のバリエーションは削除できません。" };
      }
      const nextVariations = pal.variations.filter((v) => v.variationId !== variationId);
      const nextActive = nextVariations.some((v) => v.variationId === pal.activeVariationId)
        ? pal.activeVariationId
        : (nextVariations.find((v) => v.kind === "base")?.variationId ??
          nextVariations[0].variationId);
      return {
        ok: true,
        next: { ...pal, variations: nextVariations, activeVariationId: nextActive },
      };
    });
  },

  applyGplImport(projectId: string | null | undefined, rawText: string): PaletteActionResult {
    const parsed = parseGplPalette(rawText);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return updateActivePalette(projectId, (pal, bucket) => {
      const nextSwatches = pal.swatches.map((s) => ({ ...s, linkedCells: [...s.linkedCells] }));
      const activeVarIdx = pal.variations.findIndex((v) => v.variationId === pal.activeVariationId);
      const activeVar = pal.variations[activeVarIdx];
      const nextVariations = pal.variations.map((v) => ({
        ...v,
        transform: { ...v.transform },
        overrides: { ...v.overrides },
      }));

      let updatedCount = 0;
      let addedCount = 0;
      let protectedCount = 0;

      for (const entry of parsed.data) {
        const matchIdx = nextSwatches.findIndex((s) => s.name === entry.name);
        if (matchIdx >= 0) {
          const existing = nextSwatches[matchIdx];
          if (existing.locked) {
            protectedCount += 1;
            continue;
          }
          if (activeVar.kind === "base") {
            nextSwatches[matchIdx] = { ...existing, baseHex: entry.hex };
          } else {
            nextVariations[activeVarIdx] = {
              ...nextVariations[activeVarIdx],
              overrides: {
                ...nextVariations[activeVarIdx].overrides,
                [existing.swatchId]: entry.hex,
              },
            };
          }
          updatedCount += 1;
        } else {
          if (nextSwatches.length >= MAX_PALETTE_SWATCHES) {
            return {
              ok: false,
              error: `取り込み後の部位数が上限（${MAX_PALETTE_SWATCHES} 件）を超えるため中止しました。`,
            };
          }
          const newId = nextStableId(bucket, "sw");
          nextSwatches.push({
            swatchId: newId,
            name: entry.name,
            baseHex: entry.hex,
            opacity: 1,
            locked: false,
            linkedCells: [],
            shadowOfSwatchId: null,
          });
          addedCount += 1;
        }
      }

      if (updatedCount === 0 && addedCount === 0) {
        return {
          ok: true,
          next: pal,
          result: {
            ok: true,
            updatedCount: 0,
            addedCount: 0,
            protectedCount,
            summary: `.gpl 取込完了: 変更なし（保護スキップ ${protectedCount}）`,
          },
        };
      }

      return {
        ok: true,
        next: { ...pal, swatches: nextSwatches, variations: nextVariations },
        result: {
          ok: true,
          updatedCount,
          addedCount,
          protectedCount,
          summary: `.gpl 取込完了: 更新 ${updatedCount}・追加 ${addedCount}・保護スキップ ${protectedCount}`,
        },
      };
    });
  },

  importPackJson(projectId: string | null | undefined, rawText: string): PaletteActionResult {
    const parsed = importPalettePackJson(rawText);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const bucket = getOrCreateBucket(projectId);
    const nextActive = parsed.data.some((p) => p.paletteId === bucket.state.activePaletteId)
      ? bucket.state.activePaletteId
      : parsed.data[0].paletteId;
    const committed = commitWithPersistence(bucket, parsed.data, nextActive, true);
    if (!committed.ok) return committed;
    return {
      ok: true,
      summary: `JSON パックから ${parsed.data.length} キャラクターを取り込みました。`,
    };
  },

  resetProjectPalette(projectId: string | null | undefined): PaletteActionResult {
    const bucket = getOrCreateBucket(projectId);
    const defaults = createDefaultCharacterPalettes();
    return commitWithPersistence(bucket, defaults, defaults[0].paletteId, true);
  },

  undo(projectId?: string | null): PaletteActionResult {
    const bucket = getOrCreateBucket(projectId);
    if (bucket.undoStack.length === 0) {
      return { ok: false, error: "これ以上元に戻せません。" };
    }
    const prevUndo = bucket.undoStack.slice();
    const prevRedo = bucket.redoStack.slice();
    const prevState = bucket.state;
    const snap = bucket.undoStack.pop();
    if (!snap) return { ok: false, error: "これ以上元に戻せません。" };
    bucket.redoStack.push(captureSnapshot(bucket));
    const committed = commitWithPersistence(bucket, snap.palettes, snap.activePaletteId, false);
    if (!committed.ok) {
      bucket.undoStack = prevUndo;
      bucket.redoStack = prevRedo;
      bucket.state = prevState;
      emit();
      return committed;
    }
    return { ok: true };
  },

  redo(projectId?: string | null): PaletteActionResult {
    const bucket = getOrCreateBucket(projectId);
    if (bucket.redoStack.length === 0) {
      return { ok: false, error: "やり直す操作がありません。" };
    }
    const prevUndo = bucket.undoStack.slice();
    const prevRedo = bucket.redoStack.slice();
    const prevState = bucket.state;
    const snap = bucket.redoStack.pop();
    if (!snap) return { ok: false, error: "やり直す操作がありません。" };
    bucket.undoStack.push(captureSnapshot(bucket));
    const committed = commitWithPersistence(bucket, snap.palettes, snap.activePaletteId, false);
    if (!committed.ok) {
      bucket.undoStack = prevUndo;
      bucket.redoStack = prevRedo;
      bucket.state = prevState;
      emit();
      return committed;
    }
    return { ok: true };
  },

  resetForTest(projectId?: string | null): void {
    const storage = getStorage();
    if (projectId !== undefined) {
      const norm = normalizePaletteProjectId(projectId);
      buckets.delete(norm);
      try {
        storage?.removeItem(getPaletteStorageKey(norm));
      } catch {
        // ignore
      }
    } else {
      for (const pid of [...buckets.keys()]) {
        try {
          storage?.removeItem(getPaletteStorageKey(pid));
        } catch {
          // ignore
        }
      }
      buckets.clear();
    }
    emit();
  },
};
