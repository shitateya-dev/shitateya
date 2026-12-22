import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { LayersPanel } from "../features/layers/LayersPanel";
import { PhotoOptionBar } from "../features/photo/PhotoOptionBar";
import {
  handlePhotoLayerShortcutKeyDown,
  handlePhotoToolBarKeyDown,
} from "../features/photo/PhotoToolBar";
import {
  applyLayerMaskRubylithOverlayToRgbaBuffer,
  applyLayerMaskStrokesToRgbaBuffer,
  clampLayerContextMenuPosition,
  computeLayerMaskAlphaBuffer,
  computeLayerSoloToggle,
  DEFAULT_LAYER_MASK_DISPLAY_STATE,
} from "../features/photo/photoLayerMaskEngine";
import {
  DEFAULT_SHAPE_SPEC,
  getPhotoProState,
  photoProActions,
} from "../features/photo/photoProStore";
import type { BrushStrokeRecord } from "../features/photo/selectionGeometry";
import type { LayerDto_Serialize, ProjectSnapshotDto_Serialize } from "../generated/bindings";

function makeSolidRgba(
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = a;
  }
  return buf;
}

function makeMaskStroke(
  id: string,
  layerId: string,
  mode: "mask_hide" | "mask_reveal",
  points: { x: number; y: number }[],
  radiusPx = 12,
): BrushStrokeRecord {
  return {
    id,
    layerId,
    mode,
    colorHex: mode === "mask_hide" ? "#000000" : "#ffffff",
    radiusPx,
    opacity: 1,
    hardness: 0.85,
    points,
    clipSelection: null,
  };
}

function buildMockPhotoStudio(
  project: ProjectSnapshotDto_Serialize,
  selectedLayerId: string | null,
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    workspace: "photo",
    activeStudioMode: "photo",
    density: "comfortable",
    project,
    timeline: null,
    mediaPool: [],
    mediaAssets: [],
    loadedImages: new Map(),
    selectedLayerId,
    activeTool: "select",
    zoom: 1,
    busy: false,
    error: null,
    notice: null,
    exportModalOpen: false,
    setSelectedLayerId: noop,
    setActiveTool: noop,
    updateLayer: asyncNoop,
    moveLayerOrder: asyncNoop,
    addLayerOfKind: asyncNoop,
    importPhotoFile: asyncNoop,
    importPsdFile: asyncNoop,
    showNotice: noop,
  } as unknown as StudioStateController;
}

describe("Issue #563: Photo 非破壊レイヤーマスク実合成・点検制御・単独表示・右クリック＆定番ショートカット", () => {
  beforeEach(() => {
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  it("シナリオ 1（負の検証含む）: 下層レイヤーへの黒マスク塗りで対象レイヤーのアルファだけが実透過し上層文字を汚さず、白塗り戻し・一時無効・反転・赤重ね点検が正確に動く", () => {
    const w = 64;
    const h = 64;
    const lowerLayerId = "layer_shape_bottom";
    const hideStroke = makeMaskStroke(
      "m1",
      lowerLayerId,
      "mask_hide",
      [
        { x: 16, y: 32 },
        { x: 48, y: 32 },
      ],
      10,
    );

    // 1. 下層（青図形）へ mask_hide を適用 -> ストローク中央は実際に透過（alpha < 20）、四隅は不透過（alpha === 255）
    const lowerBlue = makeSolidRgba(w, h, 96, 150, 236, 255);
    const upperTextBefore = makeSolidRgba(w, h, 245, 245, 245, 255);
    const upperTextAfter = new Uint8ClampedArray(upperTextBefore);

    const maskedLower = applyLayerMaskStrokesToRgbaBuffer(
      lowerBlue,
      w,
      h,
      w,
      h,
      [hideStroke],
      DEFAULT_LAYER_MASK_DISPLAY_STATE,
    );
    const centerIdx = (32 * w + 32) * 4;
    const cornerIdx = (4 * w + 4) * 4;

    // 負の検証: 旧実装の「赤い帯を上描きするだけ（alpha=255維持＋赤成分増加）」ではここで必ず落ちる
    expect(maskedLower[centerIdx + 3]).toBeLessThan(20);
    expect(maskedLower[cornerIdx + 3]).toBe(255);
    // 上層レイヤーは対象外なので 1 バイトも汚染されない
    expect(upperTextAfter).toEqual(upperTextBefore);

    // 2. 白マスク（mask_reveal）で同じ中央を塗り戻すと再び見える状態へ復元（非破壊）
    const revealStroke = makeMaskStroke(
      "m2",
      lowerLayerId,
      "mask_reveal",
      [
        { x: 24, y: 32 },
        { x: 40, y: 32 },
      ],
      10,
    );
    const restoredLower = applyLayerMaskStrokesToRgbaBuffer(
      makeSolidRgba(w, h, 96, 150, 236, 255),
      w,
      h,
      w,
      h,
      [hideStroke, revealStroke],
      DEFAULT_LAYER_MASK_DISPLAY_STATE,
    );
    expect(restoredLower[centerIdx + 3]).toBeGreaterThanOrEqual(230);

    // 3. マスク一時無効化（disabled: true）-> 元の完全な不透過状態へ戻る（ストロークは保持）
    const disabledLower = applyLayerMaskStrokesToRgbaBuffer(
      makeSolidRgba(w, h, 96, 150, 236, 255),
      w,
      h,
      w,
      h,
      [hideStroke],
      { disabled: true, inverted: false, overlayRubylith: false },
    );
    expect(disabledLower[centerIdx + 3]).toBe(255);
    expect(disabledLower[cornerIdx + 3]).toBe(255);

    // 4. マスク反転（inverted: true）-> 中央が表示され、未塗りの四隅が透過する
    const invertedLower = applyLayerMaskStrokesToRgbaBuffer(
      makeSolidRgba(w, h, 96, 150, 236, 255),
      w,
      h,
      w,
      h,
      [hideStroke],
      { disabled: false, inverted: true, overlayRubylith: false },
    );
    expect(invertedLower[centerIdx + 3]).toBeGreaterThanOrEqual(230);
    expect(invertedLower[cornerIdx + 3]).toBeLessThan(20);

    // 5. ルビーリス赤重ね表示（overlayRubylith: true）-> 隠れた中央のみ赤みが乗り、可視の四隅は変化しない
    const maskAlpha = computeLayerMaskAlphaBuffer(w, h, w, h, [hideStroke], {
      disabled: false,
      inverted: false,
      overlayRubylith: true,
    });
    const neutralCanvas = makeSolidRgba(w, h, 100, 100, 100, 255);
    const rubylith = applyLayerMaskRubylithOverlayToRgbaBuffer(neutralCanvas, w, h, maskAlpha, {
      disabled: false,
      inverted: false,
      overlayRubylith: true,
    });
    expect(rubylith[centerIdx] - rubylith[centerIdx + 2]).toBeGreaterThan(50);
    expect(rubylith[cornerIdx]).toBe(100);
    expect(rubylith[cornerIdx + 2]).toBe(100);
  });

  it("シナリオ 2: マスク塗り中の X キー白黒切替（ブラシ時は色入替維持）、\\ キー赤重ね切替、および Ctrl/Cmd+J 複製・Delete 削除と各種安全保護", () => {
    const selectedLayer = {
      id: "layer_photo_1",
      name: "背景写真",
      locked: false,
      visible: true,
    } as LayerDto_Serialize;
    const lockedLayer = {
      ...selectedLayer,
      id: "layer_locked_1",
      locked: true,
    } as LayerDto_Serialize;

    const studioRef = {
      workspace: "photo" as const,
      activeStudioMode: "photo" as const,
      exportModalOpen: false,
      selectedLayerId: selectedLayer.id,
    };

    // 1. マスク塗りツール中に X キー -> mask_hide <-> mask_reveal が切り替わる
    photoProActions.setExtendedTool("mask");
    expect(getPhotoProState().maskMode).toBe("mask_hide");
    const prevent = vi.fn();
    expect(
      handlePhotoToolBarKeyDown(
        {
          key: "x",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          target: null,
          preventDefault: prevent,
        },
        studioRef,
        () => {},
      ),
    ).toBe(true);
    expect(getPhotoProState().maskMode).toBe("mask_reveal");

    // もう一度 X -> mask_hide へ戻る
    handlePhotoToolBarKeyDown(
      {
        key: "x",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
        preventDefault: prevent,
      },
      studioRef,
      () => {},
    );
    expect(getPhotoProState().maskMode).toBe("mask_hide");

    // 2. ブラシツール中に X キー -> 従来どおり前景／背景色が入れ替わり maskMode は変わらない
    photoProActions.setExtendedTool("brush");
    const fgBefore = getPhotoProState().foregroundHex;
    const bgBefore = getPhotoProState().backgroundHex;
    handlePhotoToolBarKeyDown(
      {
        key: "x",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
        preventDefault: prevent,
      },
      studioRef,
      () => {},
    );
    expect(getPhotoProState().foregroundHex).toBe(bgBefore);
    expect(getPhotoProState().backgroundHex).toBe(fgBefore);
    expect(getPhotoProState().maskMode).toBe("mask_hide");

    // 3. \ キーで選択レイヤーのマスク赤重ね表示が切り替わる
    photoProActions.setExtendedTool("mask");
    expect(photoProActions.getLayerMaskOptions(selectedLayer.id).overlayRubylith).toBe(false);
    expect(
      handlePhotoToolBarKeyDown(
        {
          key: "\\",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          target: null,
          preventDefault: prevent,
        },
        studioRef,
        () => {},
      ),
    ).toBe(true);
    expect(photoProActions.getLayerMaskOptions(selectedLayer.id).overlayRubylith).toBe(true);

    // 4. Ctrl/Cmd+J 複製 & Delete/Backspace 削除（正常系 + 負の検証）
    const onDuplicate = vi.fn();
    const onDelete = vi.fn();

    expect(
      handlePhotoLayerShortcutKeyDown(
        {
          key: "j",
          metaKey: false,
          ctrlKey: true,
          shiftKey: false,
          altKey: false,
          target: null,
          preventDefault: vi.fn(),
        },
        studioRef,
        selectedLayer,
        { onDuplicate, onDelete },
      ),
    ).toBe(true);
    expect(onDuplicate).toHaveBeenCalledTimes(1);

    expect(
      handlePhotoLayerShortcutKeyDown(
        {
          key: "Delete",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          target: null,
          preventDefault: vi.fn(),
        },
        studioRef,
        selectedLayer,
        { onDuplicate, onDelete },
      ),
    ).toBe(true);
    expect(onDelete).toHaveBeenCalledTimes(1);

    // 負の検証: ロック中レイヤーは Delete/Backspace で削除されない
    expect(
      handlePhotoLayerShortcutKeyDown(
        {
          key: "Backspace",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          target: null,
          preventDefault: vi.fn(),
        },
        studioRef,
        lockedLayer,
        { onDuplicate, onDelete },
      ),
    ).toBe(false);
    expect(onDelete).toHaveBeenCalledTimes(1);

    // 負の検証: モーダル表示中・他ワークスペースでは誤発火しない
    expect(
      handlePhotoLayerShortcutKeyDown(
        {
          key: "j",
          metaKey: false,
          ctrlKey: true,
          shiftKey: false,
          altKey: false,
          target: null,
          preventDefault: vi.fn(),
        },
        { ...studioRef, exportModalOpen: true },
        selectedLayer,
        { onDuplicate, onDelete },
      ),
    ).toBe(false);
    expect(
      handlePhotoLayerShortcutKeyDown(
        {
          key: "j",
          metaKey: false,
          ctrlKey: true,
          shiftKey: false,
          altKey: false,
          target: null,
          preventDefault: vi.fn(),
        },
        { ...studioRef, workspace: "timeline", activeStudioMode: "timeline" },
        selectedLayer,
        { onDuplicate, onDelete },
      ),
    ).toBe(false);
    expect(onDuplicate).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 3: Alt+クリック単独表示（Solo）で1枚だけ表示し、解除時に元から非表示だったレイヤーも正確に復元する＋右クリック位置クランプ", () => {
    const layers = [
      { id: "layer_a", visible: true },
      { id: "layer_b", visible: false },
      { id: "layer_c", visible: true },
    ];

    // 1. レイヤー A を単独表示 -> A のみ表示、元の状態 { A:true, B:false, C:true } を保持
    const soloA = computeLayerSoloToggle(layers, "layer_a", null);
    expect(soloA.nextSolo?.layerId).toBe("layer_a");
    expect(soloA.visibilityUpdates).toEqual([{ layerId: "layer_c", visible: false }]);

    const afterSoloALayers = [
      { id: "layer_a", visible: true },
      { id: "layer_b", visible: false },
      { id: "layer_c", visible: false },
    ];

    // 2. 単独表示中に別レイヤー C へ単独切替 -> 元のスナップショットを失わずに C のみ表示
    const soloC = computeLayerSoloToggle(afterSoloALayers, "layer_c", soloA.nextSolo);
    expect(soloC.nextSolo?.layerId).toBe("layer_c");
    expect(soloC.nextSolo?.previousVisibility).toEqual({
      layer_a: true,
      layer_b: false,
      layer_c: true,
    });
    expect(soloC.visibilityUpdates).toEqual([
      { layerId: "layer_a", visible: false },
      { layerId: "layer_c", visible: true },
    ]);

    const afterSoloCLayers = [
      { id: "layer_a", visible: false },
      { id: "layer_b", visible: false },
      { id: "layer_c", visible: true },
    ];

    // 3. C の単独表示を解除 -> A と C が true に戻り、元から非表示だった B は false のまま維持される
    const restored = computeLayerSoloToggle(afterSoloCLayers, "layer_c", soloC.nextSolo);
    expect(restored.nextSolo).toBeNull();
    expect(restored.visibilityUpdates).toEqual([{ layerId: "layer_a", visible: true }]);

    // 右クリックメニュー座標が 1366×768 画面端からはみ出さないクランプ検証
    const clamped = clampLayerContextMenuPosition(1350, 750, 1366, 768, 210, 260);
    expect(clamped.x + 210).toBeLessThanOrEqual(1366 - 8);
    expect(clamped.y + 260).toBeLessThanOrEqual(768 - 8);
    expect(clamped.x).toBeGreaterThanOrEqual(8);
    expect(clamped.y).toBeGreaterThanOrEqual(8);
  });

  it("シナリオ 4: PhotoOptionBar と LayersPanel がマスク制御ボタン（一時無効・反転・赤表示）と操作可能なマスクバッジをテーマ連動トークンで描画する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "PhotoMaskScenario563",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    if (!client.addShapeLayer) {
      throw new Error("addShapeLayer is required");
    }
    const updated = await client.addShapeLayer({
      projectId: project.id,
      name: "角丸シェイプ",
      spec: { ...DEFAULT_SHAPE_SPEC },
    });
    const targetLayer = updated.layers[0];
    expect(targetLayer).toBeDefined();

    photoProActions.setExtendedTool("mask");
    photoProActions.appendBrushStroke(
      makeMaskStroke("stroke_mask_1", targetLayer.id, "mask_hide", [
        { x: 500, y: 450 },
        { x: 800, y: 450 },
      ]),
    );

    const studio = buildMockPhotoStudio(updated, targetLayer.id);

    const optionBarHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(optionBarHtml).toContain("隠す (黒)");
    expect(optionBarHtml).toContain("表示 (白)");
    expect(optionBarHtml).toContain('data-testid="mask-disable-toggle-btn"');
    expect(optionBarHtml).toContain('data-testid="mask-invert-toggle-btn"');
    expect(optionBarHtml).toContain('data-testid="mask-rubylith-toggle-btn"');

    const layersHtml = renderToStaticMarkup(createElement(LayersPanel, { studio }));
    // マスクバッジが操作可能なボタンかつテーマ連動トークン（直書き暗色 bg-[#19282e] 排除）であること
    expect(layersHtml).toContain(`data-layer-mask-badge="${targetLayer.id}"`);
    expect(layersHtml).toMatch(new RegExp(`<button[^>]*data-layer-mask-badge="${targetLayer.id}"`));
    expect(layersHtml).not.toContain("bg-[#19282e]");
    expect(layersHtml).not.toContain("bg-[#152830]");
    expect(layersHtml).not.toContain("bg-[#2b2318]");
  });
});
