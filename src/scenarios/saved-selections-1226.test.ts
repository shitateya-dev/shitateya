import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { getPhotoProState, photoProActions } from "../features/photo/photoProStore";
import {
  getSelectionInverted,
  setSelectionInverted,
} from "../features/photo/photoTransformHandles";
import { SavedSelectionsPanel } from "../features/photo/SavedSelectionsPanel";
import {
  applySavedSelectionMaskToRgba,
  combineAlphaMasks,
  computeAlphaMaskBounds,
  computeAlphaMaskCoveragePct,
  computeEffectiveChannelAlpha,
  createSavedSelectionFromActive,
  decodeAlphaMaskRle,
  encodeAlphaMaskRle,
  evaluateChannelOperation,
  exportSavedSelectionsPackJson,
  featherAlphaMask,
  inspectSavedSelectionJsonStrict,
  invertAlphaMask,
  morphAlphaMask,
  rasterizeSelectionRegionToAlpha,
  renderAlphaThumbnailData,
  SAVED_SELECTION_NAME_MAX_LEN,
  SAVED_SELECTION_PACK_FORMAT,
  SAVED_SELECTION_PACK_MAX_BYTES,
  SAVED_SELECTION_PACK_MAX_DEPTH,
  SAVED_SELECTION_PACK_MAX_NODES,
  SAVED_SELECTION_PACK_VERSION,
  validateSavedSelectionName,
} from "../features/photo/savedSelectionEngine";
import {
  getSavedSelectionBucket,
  PHOTO_SAVED_SELECTIONS_STORAGE_KEY,
  savedSelectionActions,
} from "../features/photo/savedSelectionStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

function createMemoryStorage(options?: {
  throwOnSet?: boolean;
  corruptReadBack?: boolean;
}): Storage & { rawMap: Map<string, string>; setCount: number } {
  const rawMap = new Map<string, string>();
  const api = {
    rawMap,
    setCount: 0,
    get length() {
      return rawMap.size;
    },
    clear() {
      rawMap.clear();
    },
    getItem(key: string): string | null {
      return rawMap.has(key) ? (rawMap.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(rawMap.keys())[index] ?? null;
    },
    removeItem(key: string) {
      rawMap.delete(key);
    },
    setItem(key: string, value: string) {
      api.setCount += 1;
      if (options?.throwOnSet) {
        throw new Error("QuotaExceededError");
      }
      rawMap.set(key, options?.corruptReadBack ? `${value}_tampered` : value);
    },
  };
  return api as unknown as Storage & { rawMap: Map<string, string>; setCount: number };
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize | null,
  selectedLayerId: string | null = project?.layers[project.layers.length - 1]?.id ?? null,
): StudioStateController {
  const noopAsync = async () => {};
  return {
    clientMode: "web",
    workspace: "photo",
    setWorkspace: () => {},
    activeStudioMode: "photo",
    setActiveStudioMode: () => {},
    density: "desktop",
    compactDrawer: "none",
    setCompactDrawer: () => {},
    docksHidden: false,
    setDocksHidden: () => {},
    project,
    timeline: null,
    selectedLayerId,
    setSelectedLayerId: () => {},
    selectedClipId: null,
    setSelectedClipId: () => {},
    selectedClipIds: [],
    setSelectedClipIds: () => {},
    activeTool: "select",
    setActiveTool: () => {},
    timelineTool: "select",
    setTimelineTool: () => {},
    timelineZoom: 1,
    setTimelineZoom: () => {},
    magneticSnap: true,
    setMagneticSnap: () => {},
    activeTrackId: null,
    setActiveTrackId: () => {},
    timelineSelection: null,
    setTimelineSelection: () => {},
    zoom: 1,
    setZoom: () => {},
    fitMode: true,
    setFitMode: () => {},
    showRulers: true,
    setShowRulers: () => {},
    compareBefore: false,
    setCompareBefore: () => {},
    playing: false,
    setPlaying: () => {},
    playheadMs: 0,
    setPlayheadMs: () => {},
    inPointMs: null,
    setInPointMs: () => {},
    outPointMs: null,
    setOutPointMs: () => {},
    cursorInfo: null,
    setCursorInfo: () => {},
    histogram: null,
    setHistogram: () => {},
    loadedImages: new Map(),
    exportModalOpen: false,
    setExportModalOpen: () => {},
    busy: false,
    error: null,
    clearError: () => {},
    createNewProject: noopAsync,
    openProjectFromFile: noopAsync,
    saveProject: noopAsync,
    addImageFromFile: noopAsync,
    addImageViaDialog: noopAsync,
    importPsdFromFile: noopAsync,
    importPsdViaDialog: noopAsync,
    addLayerQuick: noopAsync,
    deleteLayer: noopAsync,
    setLayerVisibility: noopAsync,
    setLayerOpacity: noopAsync,
    setLayerBlendMode: noopAsync,
    reorderLayers: noopAsync,
    applyMasterAdjustment: noopAsync,
    applyColorWheels: noopAsync,
    applyCrop: noopAsync,
    addTimelineClip: noopAsync,
    moveTimelineClip: noopAsync,
    trimTimelineClip: noopAsync,
    splitTimelineClip: noopAsync,
    deleteTimelineClip: noopAsync,
    addSubtitleCue: noopAsync,
    setAudioGain: noopAsync,
    setMixPreset: noopAsync,
    applyTimelineColorGrade: noopAsync,
    applyTimelineColorWheels: noopAsync,
    addMediaTrack: noopAsync,
    toggleTrackMute: noopAsync,
    toggleTrackSolo: noopAsync,
    toggleTrackLock: noopAsync,
    rippleDeleteClip: noopAsync,
    addTimelineMarker: noopAsync,
    removeTimelineMarker: noopAsync,
    toggleTimelineMarker: noopAsync,
    clearTimelineMarkers: noopAsync,
    undo: noopAsync,
    redo: noopAsync,
    exportAsset: async () => null,
  } as unknown as StudioStateController;
}

describe("Issue #1226: 名前付き保存済み選択範囲・アルファチャンネル管理", () => {
  beforeEach(() => {
    photoProActions.resetPhotoProState();
    setSelectionInverted(false);
    savedSelectionActions.resetInMemoryStateForTest();
  });

  afterEach(() => {
    photoProActions.resetPhotoProState();
    setSelectionInverted(false);
    savedSelectionActions.resetInMemoryStateForTest();
  });

  it("S1: 選択範囲を名前付き保存し、制御文字・空名・長さ超過・トリム後重複を厳密に拒否する", () => {
    const storage = createMemoryStorage();
    savedSelectionActions.reloadFromStorage(storage);

    // 選択範囲が空の状態で保存しようとすると拒否される
    const emptySave = savedSelectionActions.saveActiveSelection({
      projectId: "proj-a",
      name: "空保存テスト",
      selection: null,
      pathSelectionMask: null,
      inverted: false,
      canvasWidth: 64,
      canvasHeight: 64,
      storage,
    });
    expect(emptySave.ok).toBe(false);
    expect(storage.setCount).toBe(0);

    // 矩形選択範囲（ぼかし付き）を保存
    const rectSel = { shape: "rect" as const, x: 8, y: 8, width: 32, height: 32, featherPx: 2 };
    const saved = savedSelectionActions.saveActiveSelection({
      projectId: "proj-a",
      name: "  商品輪郭  ",
      selection: rectSel,
      pathSelectionMask: null,
      inverted: false,
      canvasWidth: 64,
      canvasHeight: 64,
      storage,
    });
    expect(saved.ok).toBe(true);
    expect(saved.channel?.name).toBe("商品輪郭");
    expect(saved.channel?.coveragePct).toBeGreaterThan(20);
    expect(saved.channel?.coveragePct).toBeLessThan(30);
    expect(storage.setCount).toBe(1);

    // 名前バリデーション境界（空・制御文字・49文字・トリム後重複・自身同名許可）
    expect(validateSavedSelectionName("   ", []).ok).toBe(false);
    expect(validateSavedSelectionName("商品\n輪郭", []).ok).toBe(false);
    expect(validateSavedSelectionName("商品\t輪郭", []).ok).toBe(false);
    expect(validateSavedSelectionName("商品\u007f輪郭", []).ok).toBe(false);
    expect(validateSavedSelectionName("あ".repeat(SAVED_SELECTION_NAME_MAX_LEN), []).ok).toBe(true);
    expect(validateSavedSelectionName("あ".repeat(SAVED_SELECTION_NAME_MAX_LEN + 1), []).ok).toBe(
      false,
    );
    expect(validateSavedSelectionName(" 商品輪郭 ", ["商品輪郭"]).ok).toBe(false);
    expect(validateSavedSelectionName(" 商品輪郭 ", ["商品輪郭"], "商品輪郭").ok).toBe(true);

    // 白黒アルファサムネイル生成と HTML レンダリング検証
    const ch = saved.channel!;
    const thumb = renderAlphaThumbnailData(ch, 36, 24);
    expect(thumb).not.toBeNull();
    expect(thumb?.length).toBe(36 * 24 * 4);
    // 中心付近は白、左上隅は黒
    const centerIdx = (10 * 36 + 13) * 4;
    expect(thumb?.[centerIdx]).toBeGreaterThan(200);
    expect(thumb?.[0]).toBe(0);

    const html = renderToStaticMarkup(
      createElement(SavedSelectionsPanel, {
        projectId: "proj-a",
        canvasWidth: 64,
        canvasHeight: 64,
        selectedLayerId: "layer-1",
        selectedLayerName: "商品写真",
        storage,
      }),
    );
    expect(html).toContain("商品輪郭");
    expect(html).toContain(`data-testid="saved-selection-thumb-${ch.id}"`);
    expect(html).toContain('data-testid="saved-selection-mode-replace"');
    expect(html).toContain('data-testid="saved-selection-mode-add"');
    expect(html).toContain('data-testid="saved-selection-mode-subtract"');
    expect(html).toContain('data-testid="saved-selection-mode-intersect"');
  });

  it("S2: 置換・加算・減算・交差が実効アルファ配列で一致し、二重反転を防ぎ、空範囲は完全解除される", () => {
    const W = 40;
    const H = 40;
    const selA = { shape: "rect" as const, x: 4, y: 4, width: 20, height: 20, featherPx: 0 };
    const selB = { shape: "rect" as const, x: 14, y: 14, width: 20, height: 20, featherPx: 0 };

    const createdA = createSavedSelectionFromActive({
      name: "領域A",
      existingNames: [],
      selection: selA,
      pathSelectionMask: null,
      inverted: false,
      canvasWidth: W,
      canvasHeight: H,
    });
    expect(createdA.ok).toBe(true);
    if (!createdA.ok) return;
    const chA = createdA.channel;

    const alphaA = rasterizeSelectionRegionToAlpha(selA, W, H, false);
    const alphaB = rasterizeSelectionRegionToAlpha(selB, W, H, false);

    // 置換
    const rep = evaluateChannelOperation(selB, null, false, chA, "replace", W, H)!;
    expect(rep.isEmpty).toBe(false);
    expect(rep.effectiveAlpha).toEqual(alphaA);
    expect(rep.pathSelectionMask).not.toBeNull();
    expect(rep.pathSelectionMask?.svgPathD.length).toBeGreaterThan(0);

    // 加算: max(B, A)
    const add = evaluateChannelOperation(selB, null, false, chA, "add", W, H)!;
    expect(add.effectiveAlpha).toEqual(combineAlphaMasks(alphaB, alphaA, "add"));
    expect(add.coveragePct).toBeGreaterThan(computeAlphaMaskCoveragePct(alphaA));

    // 減算: round(B * (1 - A / 255))
    const sub = evaluateChannelOperation(selB, null, false, chA, "subtract", W, H)!;
    expect(sub.effectiveAlpha).toEqual(combineAlphaMasks(alphaB, alphaA, "subtract"));

    // 交差: min(B, A)
    const inter = evaluateChannelOperation(selB, null, false, chA, "intersect", W, H)!;
    expect(inter.effectiveAlpha).toEqual(combineAlphaMasks(alphaB, alphaA, "intersect"));
    expect(inter.bounds).toEqual({ x: 14, y: 14, width: 10, height: 10 });

    // applySelectionWithMask は pathSelectionMask を消失させない
    photoProActions.applySelectionWithMask(inter.selection, inter.pathSelectionMask);
    expect(getPhotoProState().pathSelectionMask).not.toBeNull();
    expect(getPhotoProState().pathSelectionMask?.bounds).toEqual({
      x: 14,
      y: 14,
      width: 10,
      height: 10,
    });

    // 二重反転防止: 反転済み A と 反転済み B の演算結果は inverted=false / featherPx=0 へ正規化
    const invA = createSavedSelectionFromActive({
      name: "反転A",
      existingNames: [],
      selection: selA,
      pathSelectionMask: null,
      inverted: true,
      canvasWidth: W,
      canvasHeight: H,
    });
    expect(invA.ok).toBe(true);
    if (!invA.ok) return;
    const invInter = evaluateChannelOperation(selB, null, true, invA.channel, "intersect", W, H)!;
    expect(invInter.inverted).toBe(false);
    expect(invInter.selection?.featherPx).toBe(0);
    const expectedInv = combineAlphaMasks(
      rasterizeSelectionRegionToAlpha(selB, W, H, true),
      rasterizeSelectionRegionToAlpha(selA, W, H, true),
      "intersect",
    );
    expect(invInter.effectiveAlpha).toEqual(expectedInv);

    // 互いに重ならない選択の交差 -> 完全空範囲（isEmpty=true, selection=null, inverted=false）
    const disjoint = { shape: "rect" as const, x: 30, y: 30, width: 8, height: 8, featherPx: 0 };
    const emptyEval = evaluateChannelOperation(disjoint, null, false, chA, "intersect", W, H)!;
    expect(emptyEval.isEmpty).toBe(true);
    expect(emptyEval.selection).toBeNull();
    expect(emptyEval.pathSelectionMask).toBeNull();
    expect(emptyEval.inverted).toBe(false);
    // 自身から自身を減算 -> 完全空範囲
    const selfSub = evaluateChannelOperation(selA, null, false, chA, "subtract", W, H)!;
    expect(selfSub.isEmpty).toBe(true);
    expect(selfSub.selection).toBeNull();
    // 空選択適用で残留反転フラグも解除される
    setSelectionInverted(true);
    photoProActions.setSelection(selA);
    expect(getSelectionInverted()).toBe(true);
    setSelectionInverted(false);
    photoProActions.applySelectionWithMask(emptyEval.selection, emptyEval.pathSelectionMask);
    expect(getSelectionInverted()).toBe(false);
  });

  it("S3: 反転・ぼかし・拡張／縮小が定量参照値および面積率単調性と一致する", () => {
    const W = 40;
    const H = 40;
    const base = rasterizeSelectionRegionToAlpha(
      { shape: "rect", x: 10, y: 10, width: 20, height: 20, featherPx: 0 },
      W,
      H,
      false,
    );

    // 反転: 全画素 255 - in[i] かつ 2 回反転で完全一致
    const once = invertAlphaMask(base);
    for (let i = 0; i < base.length; i += 1) {
      expect(once[i]).toBe(255 - base[i]);
    }
    expect(invertAlphaMask(once)).toEqual(base);

    // ぼかし: 中間階調（0 < v < 255）が生じ、境界で滑らかに減衰
    const feathered = featherAlphaMask(base, W, H, 3);
    const hasMidtone = feathered.some((v) => v > 0 && v < 255);
    expect(hasMidtone).toBe(true);
    expect(feathered[20 * W + 20]).toBeGreaterThan(240);
    expect(feathered[10 * W + 20]).toBeGreaterThan(40);
    expect(feathered[10 * W + 20]).toBeLessThan(240);

    // 拡張・縮小の単調性と完全縮小の安全性
    const basePct = computeAlphaMaskCoveragePct(base);
    const expanded = morphAlphaMask(base, W, H, 3);
    const contracted = morphAlphaMask(base, W, H, -3);
    expect(computeAlphaMaskCoveragePct(expanded)).toBeGreaterThan(basePct);
    expect(computeAlphaMaskCoveragePct(contracted)).toBeLessThan(basePct);

    const collapsed = morphAlphaMask(base, W, H, -50);
    expect(computeAlphaMaskBounds(collapsed, W, H)).toBeNull();
    expect(computeAlphaMaskCoveragePct(collapsed)).toBe(0);

    // ストア経由での反転・ぼかし・拡張/縮小と非有限値拒否
    const storage = createMemoryStorage();
    savedSelectionActions.reloadFromStorage(storage);
    const created = savedSelectionActions.saveActiveSelection({
      projectId: "proj-tx",
      name: "加工対象",
      selection: { shape: "rect", x: 10, y: 10, width: 20, height: 20, featherPx: 0 },
      pathSelectionMask: null,
      inverted: false,
      canvasWidth: W,
      canvasHeight: H,
      storage,
    });
    const id = created.channel!.id;
    expect(
      savedSelectionActions.transformChannel("proj-tx", id, "feather", Number.NaN, storage).ok,
    ).toBe(false);
    expect(
      savedSelectionActions.transformChannel(
        "proj-tx",
        id,
        "expand_contract",
        Number.POSITIVE_INFINITY,
        storage,
      ).ok,
    ).toBe(false);

    const invRes = savedSelectionActions.transformChannel("proj-tx", id, "invert", 0, storage);
    expect(invRes.ok).toBe(true);
    expect(invRes.channel?.inverted).toBe(true);
    expect(invRes.channel?.coveragePct).toBeCloseTo(100 - created.channel!.coveragePct, 0);
  });

  it("S4: リネーム・複製・並び替え・お気に入り・削除・Undo/Redo・レイヤーマスクRGBA一致が機能する", () => {
    const storage = createMemoryStorage();
    savedSelectionActions.reloadFromStorage(storage);
    const pid = "proj-mgmt";
    const c1 = savedSelectionActions.saveActiveSelection({
      projectId: pid,
      name: "背景",
      selection: { shape: "rect", x: 0, y: 0, width: 16, height: 16, featherPx: 0 },
      pathSelectionMask: null,
      inverted: false,
      canvasWidth: 32,
      canvasHeight: 32,
      storage,
    }).channel!;
    const c2 = savedSelectionActions.saveActiveSelection({
      projectId: pid,
      name: "人物",
      selection: { shape: "ellipse", x: 8, y: 8, width: 16, height: 16, featherPx: 2 },
      pathSelectionMask: null,
      inverted: true,
      canvasWidth: 32,
      canvasHeight: 32,
      storage,
    }).channel!;

    // お気に入り固定 -> 先頭へ移動
    savedSelectionActions.toggleFavorite(pid, c2.id, storage);
    expect(getSavedSelectionBucket(pid).channels[0].id).toBe(c2.id);

    // リネーム（自身同名は許可、他と重複・制御文字は拒否）
    expect(savedSelectionActions.renameChannel(pid, c2.id, " 人物 ", storage).ok).toBe(true);
    expect(savedSelectionActions.renameChannel(pid, c2.id, "背景", storage).ok).toBe(false);
    expect(savedSelectionActions.renameChannel(pid, c2.id, "人物\n2", storage).ok).toBe(false);
    expect(savedSelectionActions.renameChannel(pid, c2.id, "メイン人物", storage).ok).toBe(true);
    expect(getSavedSelectionBucket(pid).channels[0].name).toBe("メイン人物");

    // 複製
    const dup = savedSelectionActions.duplicateChannel(pid, c1.id, storage);
    expect(dup.ok).toBe(true);
    expect(getSavedSelectionBucket(pid).channels.length).toBe(3);

    // 削除 & Undo/Redo
    savedSelectionActions.deleteChannel(pid, c1.id, storage);
    expect(getSavedSelectionBucket(pid).channels.length).toBe(2);
    savedSelectionActions.undo(pid, storage);
    expect(getSavedSelectionBucket(pid).channels.length).toBe(3);
    savedSelectionActions.redo(pid, storage);
    expect(getSavedSelectionBucket(pid).channels.length).toBe(2);

    // レイヤーマスク適用: ぼかし・反転を含めた実効アルファが RGBA バッファへ欠落なく乗算される
    const effectiveMask = computeEffectiveChannelAlpha(c2, 32, 32)!;
    photoProActions.setLayerSelectionMask("layer-1", {
      width: 32,
      height: 32,
      alphaMask: effectiveMask,
      sourceChannelId: c2.id,
      sourceChannelName: c2.name,
    });
    const srcRgba = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < 32 * 32; i += 1) {
      srcRgba[i * 4] = 200;
      srcRgba[i * 4 + 1] = 100;
      srcRgba[i * 4 + 2] = 50;
      srcRgba[i * 4 + 3] = 255;
    }
    const maskedRgba = applySavedSelectionMaskToRgba(srcRgba, 32, 32, effectiveMask, 32, 32);
    for (let i = 0; i < 32 * 32; i += 1) {
      expect(maskedRgba[i * 4 + 3]).toBe(effectiveMask[i]);
    }
    // 解除
    photoProActions.clearLayerSelectionMask("layer-1");
    expect(getPhotoProState().layerSelectionMasks["layer-1"]).toBeUndefined();
  });

  it("S5: メモリ完全破棄後の再読込一致・作品分離・失敗時Undo/Redo込みロールバック・破損隔離を保証する", () => {
    const storage = createMemoryStorage();
    savedSelectionActions.reloadFromStorage(storage);

    const a = savedSelectionActions.saveActiveSelection({
      projectId: "proj-1",
      name: "精密輪郭",
      selection: { shape: "ellipse", x: 6, y: 6, width: 20, height: 18, featherPx: 3 },
      pathSelectionMask: null,
      inverted: true,
      canvasWidth: 32,
      canvasHeight: 32,
      storage,
    }).channel!;
    savedSelectionActions.toggleFavorite("proj-1", a.id, storage);
    const aAfterFav = getSavedSelectionBucket("proj-1").channels[0];
    const alphaBefore = computeEffectiveChannelAlpha(aAfterFav)!;

    savedSelectionActions.saveActiveSelection({
      projectId: "proj-2",
      name: "別作品チャンネル",
      selection: { shape: "rect", x: 2, y: 2, width: 10, height: 10, featherPx: 0 },
      pathSelectionMask: null,
      inverted: false,
      canvasWidth: 32,
      canvasHeight: 32,
      storage,
    });

    // メモリ完全破棄 -> localStorage のみから復元
    savedSelectionActions.resetInMemoryStateForTest();
    savedSelectionActions.reloadFromStorage(storage);

    const restoredA = getSavedSelectionBucket("proj-1").channels[0];
    expect(restoredA.id).toBe(aAfterFav.id);
    expect(restoredA.name).toBe(aAfterFav.name);
    expect(restoredA.favorite).toBe(true);
    expect(restoredA.inverted).toBe(true);
    expect(restoredA.width).toBe(32);
    expect(restoredA.height).toBe(32);
    expect(restoredA.bounds).toEqual(aAfterFav.bounds);
    expect(computeEffectiveChannelAlpha(restoredA)).toEqual(alphaBefore);
    expect(getSavedSelectionBucket("proj-2").channels.length).toBe(1);

    // 書き込み失敗時: 一覧も Undo/Redo スタックもロールバックされる
    const failStorage = createMemoryStorage({ throwOnSet: true });
    failStorage.rawMap.set(
      PHOTO_SAVED_SELECTIONS_STORAGE_KEY,
      storage.rawMap.get(PHOTO_SAVED_SELECTIONS_STORAGE_KEY)!,
    );
    savedSelectionActions.resetInMemoryStateForTest();
    savedSelectionActions.reloadFromStorage(failStorage);
    const beforePastLen = getSavedSelectionBucket("proj-1").past.length;
    const failRes = savedSelectionActions.deleteChannel("proj-1", restoredA.id, failStorage);
    expect(failRes.ok).toBe(false);
    expect(getSavedSelectionBucket("proj-1").channels.length).toBe(1);
    expect(getSavedSelectionBucket("proj-1").past.length).toBe(beforePastLen);

    // 読み戻し不一致時もロールバックされる
    const tamperStorage = createMemoryStorage({ corruptReadBack: true });
    tamperStorage.rawMap.set(
      PHOTO_SAVED_SELECTIONS_STORAGE_KEY,
      storage.rawMap.get(PHOTO_SAVED_SELECTIONS_STORAGE_KEY)!,
    );
    savedSelectionActions.resetInMemoryStateForTest();
    savedSelectionActions.reloadFromStorage(tamperStorage);
    const tamperRes = savedSelectionActions.renameChannel(
      "proj-1",
      restoredA.id,
      "失敗すべき変更",
      tamperStorage,
    );
    expect(tamperRes.ok).toBe(false);
    expect(getSavedSelectionBucket("proj-1").channels[0].name).toBe("精密輪郭");
    expect(getSavedSelectionBucket("proj-1").past.length).toBe(0);

    // プロジェクト A の破損データはプロジェクト B の復元を巻き込まない
    const partialCorrupt = createMemoryStorage();
    const validRaw = JSON.parse(storage.rawMap.get(PHOTO_SAVED_SELECTIONS_STORAGE_KEY)!) as {
      version: number;
      byProject: Record<string, unknown>;
    };
    validRaw.byProject["proj-1"] = [{ name: "壊れたデータ", width: 99999, height: 1 }];
    partialCorrupt.rawMap.set(PHOTO_SAVED_SELECTIONS_STORAGE_KEY, JSON.stringify(validRaw));
    savedSelectionActions.resetInMemoryStateForTest();
    savedSelectionActions.reloadFromStorage(partialCorrupt);
    expect(getSavedSelectionBucket("proj-1").channels.length).toBe(0);
    expect(getSavedSelectionBucket("proj-2").channels.length).toBe(1);
  });

  it("S6: RLE 可逆圧縮と JSON 共有パック（1 MiB/深さ/ノード/汚染キー/制御文字キー/0件拒否/重複方針）を検証する", () => {
    // RLE 可逆性と異常入力拒否
    const sample = rasterizeSelectionRegionToAlpha(
      { shape: "ellipse", x: 3, y: 3, width: 20, height: 20, featherPx: 2 },
      32,
      32,
      false,
    );
    const encoded = encodeAlphaMaskRle(sample);
    expect(decodeAlphaMaskRle(encoded, 32 * 32)).toEqual(sample);
    // 回帰検証: base36 表記に 'x' を含むラン長（33 = "x", 457384 = "9sx4"）でも可逆復元できる
    const xRun = new Uint8Array(33);
    xRun.fill(255);
    expect(encodeAlphaMaskRle(xRun)).toBe("x:ff");
    expect(decodeAlphaMaskRle("x:ff", 33)).toEqual(xRun);
    const largeXRun = new Uint8Array(457_384);
    largeXRun.fill(0);
    expect(decodeAlphaMaskRle(encodeAlphaMaskRle(largeXRun), 457_384)).toEqual(largeXRun);
    expect(decodeAlphaMaskRle("999999999:ff", 32 * 32)).toBeNull();
    expect(decodeAlphaMaskRle("10:GG", 16)).toBeNull();
    expect(decodeAlphaMaskRle("4:ff", 16)).toBeNull();

    // 正常エクスポート／インポート & 重複ポリシー（skip / rename / overwrite）
    const storage = createMemoryStorage();
    savedSelectionActions.reloadFromStorage(storage);
    const created = savedSelectionActions.saveActiveSelection({
      projectId: "proj-json",
      name: "共有チャンネル",
      selection: { shape: "rect", x: 4, y: 4, width: 12, height: 12, featherPx: 0 },
      pathSelectionMask: null,
      inverted: false,
      canvasWidth: 24,
      canvasHeight: 24,
      storage,
    }).channel!;
    const exported = exportSavedSelectionsPackJson([created]);
    expect(exported.ok).toBe(true);
    const skipRes = savedSelectionActions.importPack("proj-json", exported.json!, "skip", storage);
    expect(skipRes.ok).toBe(true);
    expect(skipRes.added).toBe(0);
    expect(skipRes.skipped).toBe(1);
    const renameRes = savedSelectionActions.importPack(
      "proj-json",
      exported.json!,
      "rename",
      storage,
    );
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(1);
    const overwriteRes = savedSelectionActions.importPack(
      "proj-json",
      exported.json!,
      "overwrite",
      storage,
    );
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(1);

    // UTF-8 1,048,576 許可 / 1,048,577 拒否
    const baseExact = '{"a":"';
    const tailExact = '"}';
    const exactPayload = `${baseExact}${"a".repeat(SAVED_SELECTION_PACK_MAX_BYTES - baseExact.length - tailExact.length)}${tailExact}`;
    expect(inspectSavedSelectionJsonStrict(exactPayload).ok).toBe(true);
    const overPayload = `${baseExact}${"a".repeat(SAVED_SELECTION_PACK_MAX_BYTES - baseExact.length - tailExact.length + 1)}${tailExact}`;
    expect(inspectSavedSelectionJsonStrict(overPayload).ok).toBe(false);

    // 深さ 16 許可 / 17 拒否
    const depth16 = `${"[".repeat(SAVED_SELECTION_PACK_MAX_DEPTH)}0${"]".repeat(SAVED_SELECTION_PACK_MAX_DEPTH)}`;
    const depth17 = `${"[".repeat(SAVED_SELECTION_PACK_MAX_DEPTH + 1)}0${"]".repeat(SAVED_SELECTION_PACK_MAX_DEPTH + 1)}`;
    expect(inspectSavedSelectionJsonStrict(depth16).ok).toBe(true);
    expect(inspectSavedSelectionJsonStrict(depth17).ok).toBe(false);

    // ノード数 10,000 許可 / 10,001 拒否（外側配列 1 + 要素 9,999 = 10,000）
    const nodes10000 = `[${Array(SAVED_SELECTION_PACK_MAX_NODES - 1)
      .fill("0")
      .join(",")}]`;
    const nodes10001 = `[${Array(SAVED_SELECTION_PACK_MAX_NODES).fill("0").join(",")}]`;
    expect(inspectSavedSelectionJsonStrict(nodes10000).ok).toBe(true);
    expect(inspectSavedSelectionJsonStrict(nodes10001).ok).toBe(false);

    // 危険キー・キー位置制御文字（U+007F 含む）・非有限数値
    expect(inspectSavedSelectionJsonStrict('{"__proto__":{}}').ok).toBe(false);
    expect(inspectSavedSelectionJsonStrict('{"constructor":{}}').ok).toBe(false);
    expect(inspectSavedSelectionJsonStrict('{"prototype":{}}').ok).toBe(false);
    expect(inspectSavedSelectionJsonStrict('{"bad\\u0007key":1}').ok).toBe(false);
    expect(inspectSavedSelectionJsonStrict('{"bad\\u007fkey":1}').ok).toBe(false);
    expect(inspectSavedSelectionJsonStrict('{"x":1e309}').ok).toBe(false);

    // 空配列 / 全件スキーマ違反 / パック内重複
    const emptyPack = JSON.stringify({
      format: SAVED_SELECTION_PACK_FORMAT,
      version: SAVED_SELECTION_PACK_VERSION,
      channels: [],
    });
    expect(savedSelectionActions.importPack("proj-json", emptyPack, "skip", storage).ok).toBe(
      false,
    );
    const badPack = JSON.stringify({
      format: SAVED_SELECTION_PACK_FORMAT,
      version: SAVED_SELECTION_PACK_VERSION,
      channels: [
        {
          name: "bad",
          width: 4096,
          height: 4096,
          featherPx: 0,
          inverted: false,
          bounds: { x: 0, y: 0, width: 1, height: 1 },
          alphaMaskRle: "1:ff",
        },
      ],
    });
    expect(savedSelectionActions.importPack("proj-json", badPack, "skip", storage).ok).toBe(false);
    const dupPack = JSON.stringify({
      format: SAVED_SELECTION_PACK_FORMAT,
      version: SAVED_SELECTION_PACK_VERSION,
      channels: [created, { ...created, name: " 共有チャンネル " }],
    });
    expect(savedSelectionActions.importPack("proj-json", dupPack, "rename", storage).ok).toBe(
      false,
    );
  });

  it("S7: PhotoInspector 既存カテゴリ契約・非表示切替・disabled 境界・CSS 規約を維持する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "SavedSel_1226",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "商品画像.png",
      kind: "image",
      sourcePath: "/samples/item.png",
    });

    // 既存 effects カテゴリ配列契約を維持
    const effectsCat = PHOTO_INSPECTOR_CATEGORIES.find((cat) => cat.id === "effects");
    expect(effectsCat?.sections).toEqual([
      "layerStyles",
      "magicWand",
      "liquify",
      "filters",
      "transform",
    ]);

    // effects カテゴリでは表示され、他カテゴリでは非表示
    const effectsHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudioController(project),
        initialOpenSection: "magicWand",
        initialSavedSelectionsOpen: true,
      }),
    );
    expect(effectsHtml).toContain('data-testid="photo-inspector-saved-selections-section"');
    expect(effectsHtml).toContain('data-testid="saved-selections-panel"');

    const colorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudioController(project),
        initialOpenSection: "grade",
      }),
    );
    const hiddenMatch = colorHtml.match(
      /<details[^>]*data-testid="photo-inspector-saved-selections-section"[^>]*>/,
    );
    expect(hiddenMatch?.[0]).toContain("hidden");

    // project === null では保存・加工・取込などが disabled
    const noProjHtml = renderToStaticMarkup(
      createElement(SavedSelectionsPanel, {
        projectId: null,
        canvasWidth: 1920,
        canvasHeight: 1080,
        selectedLayerId: null,
        disabled: true,
      }),
    );
    expect(noProjHtml).toContain('disabled="" data-testid="saved-selection-save-input"');

    // 直色ハードコードなし & 10px 未満文字なし
    const panelSrc = readFileSync(resolve("src/features/photo/SavedSelectionsPanel.tsx"), "utf-8");
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.\d+)?px\]/);
  });
});
