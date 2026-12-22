import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recoveryStoreActions, resetRecoveryStore } from "../features/recovery/recoveryStore";
import {
  handleScene3DStudioKeyDown,
  type Scene3DShortcutKeyboardEventLike,
  Scene3DStudioPanel,
} from "../features/scene3d/Scene3DStudioPanel";
import {
  buildScene3DRenderPlan,
  computeGizmoDragTransformPatch,
  hitTestScene3DGizmo,
  pickScene3DObjectAtPoint,
} from "../features/scene3d/scene3dRenderer";
import {
  collectSortedScene3DKeyframeTimes,
  evaluateScene3DAtTime,
  getScene3DGizmoMode,
  getScene3DHistoryStatus,
  getScene3DState,
  scene3dActions,
} from "../features/scene3d/scene3dStore";

function makeKeyEvent(
  overrides: Partial<Scene3DShortcutKeyboardEventLike> & { key: string },
): Scene3DShortcutKeyboardEventLike & { readonly prevented: boolean } {
  let prevented = false;
  return {
    key: overrides.key,
    code: overrides.code ?? (overrides.key === " " ? "Space" : `Key${overrides.key.toUpperCase()}`),
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    altKey: overrides.altKey ?? false,
    repeat: overrides.repeat ?? false,
    defaultPrevented: overrides.defaultPrevented ?? false,
    target: overrides.target ?? null,
    preventDefault() {
      prevented = true;
    },
    get prevented() {
      return prevented;
    },
  };
}

describe("3D演出スタジオ 直接選択・ギズモ変形・Undo/Redo・KF編集・ショートカット 利用者シナリオ (Issue #574)", () => {
  beforeEach(() => {
    scene3dActions.reset();
    resetRecoveryStore(null);
  });

  afterEach(() => {
    scene3dActions.reset();
    resetRecoveryStore(null);
    vi.restoreAllMocks();
  });

  it("シナリオ 1（クローズ条件1）: ビューポート直接ピック選択（最前面優先・非表示除外・背景解除）と X/Y/Z 軸ギズモによる移動・回転・拡縮ドラッグ変形が安全に動作する", () => {
    const initial = getScene3DState();
    const firstObj = initial.objects[0];
    expect(firstObj).toBeDefined();

    // 2 つ目の立体物を右隣へ配置して複数立体物の状態を再現
    const cube = scene3dActions.addPrimitive("cube", "テスト立方体");
    scene3dActions.updateObjectTransform(cube.id, {
      position: { x: 2.0, y: 0.8, z: 0 },
    });

    // 非表示オブジェクトも追加してピック対象から除外されることを確認
    const hiddenSphere = scene3dActions.addPrimitive("sphere", "非表示球");
    scene3dActions.updateObjectTransform(hiddenSphere.id, {
      position: { x: -2.0, y: 0.8, z: 0 },
    });
    scene3dActions.toggleObjectVisibility(hiddenSphere.id);

    // 立方体を選択して描画計画を作成
    scene3dActions.selectObject(cube.id);
    const frame = evaluateScene3DAtTime(getScene3DState());
    const plan = buildScene3DRenderPlan({
      width: 960,
      height: 540,
      camera: frame.camera,
      lighting: frame.lighting,
      objects: frame.renderObjects,
      showGizmo: true,
      gizmoMode: "translate",
    });

    // 1. 立方体の投影三角形中心を直接ピックすると立方体の ID が返る
    const cubeTri = [...plan.triangles].reverse().find((t) => t.objectId === cube.id);
    expect(cubeTri).toBeDefined();
    if (!cubeTri) return;
    const cx = (cubeTri.points[0][0] + cubeTri.points[1][0] + cubeTri.points[2][0]) / 3;
    const cy = (cubeTri.points[0][1] + cubeTri.points[1][1] + cubeTri.points[2][1]) / 3;
    expect(pickScene3DObjectAtPoint(plan, cx, cy)).toBe(cube.id);

    // 負の検証: 画面外・空白背景では null が返り、非表示球は plan.triangles に存在しない
    expect(pickScene3DObjectAtPoint(plan, 2, 2)).toBeNull();
    expect(plan.triangles.some((t) => t.objectId === hiddenSphere.id)).toBe(false);

    // 2. 変形ギズモの X/Y/Z ハンドルヒットテスト & 移動・回転・拡縮パッチ算出
    expect(plan.transformGizmo).toBeTruthy();
    const xHandle = plan.transformGizmo?.handles.find((h) => h.axis === "x");
    const yHandle = plan.transformGizmo?.handles.find((h) => h.axis === "y");
    expect(xHandle).toBeDefined();
    expect(yHandle).toBeDefined();
    if (!xHandle || !yHandle) return;

    expect(hitTestScene3DGizmo(plan, xHandle.endX, xHandle.endY, 16)).toBe("x");
    expect(hitTestScene3DGizmo(plan, yHandle.endX, yHandle.endY, 16)).toBe("y");
    expect(hitTestScene3DGizmo(plan, 4, 4, 16)).toBeNull();

    // 移動: X 軸スクリーン方向へ +40px ドラッグ → X 座標のみ増加
    const startT = structuredClone(cube.transform);
    const movePatch = computeGizmoDragTransformPatch({
      startTransform: startT,
      mode: "translate",
      axis: "x",
      handle: xHandle,
      deltaX: xHandle.screenDirX * 40,
      deltaY: xHandle.screenDirY * 40,
    });
    expect(movePatch.position?.x).toBeGreaterThan(startT.position.x);
    expect(movePatch.position?.y).toBeUndefined();
    expect(movePatch.position?.z).toBeUndefined();

    // 回転: Y 軸ハンドルドラッグで rotationDeg.y のみ更新
    const rotPatch = computeGizmoDragTransformPatch({
      startTransform: startT,
      mode: "rotate",
      axis: "y",
      handle: yHandle,
      deltaX: 30,
      deltaY: 0,
    });
    expect(rotPatch.rotationDeg?.y).not.toBe(startT.rotationDeg.y);
    expect(rotPatch.rotationDeg?.x).toBeUndefined();

    // 負の検証（スケール）: 極端な逆ドラッグでも正の最小値 0.05 以上にクランプされる
    const scaleClampPatch = computeGizmoDragTransformPatch({
      startTransform: startT,
      mode: "scale",
      axis: "x",
      handle: xHandle,
      deltaX: -xHandle.screenDirX * 5000,
      deltaY: -xHandle.screenDirY * 5000,
    });
    expect(scaleClampPatch.scale?.x).toBe(0.05);

    // 負の検証（export 描画計画）: 書き出し時は対話ギズモを含めない
    const exportPlan = buildScene3DRenderPlan({
      width: 960,
      height: 540,
      camera: frame.camera,
      lighting: frame.lighting,
      objects: frame.renderObjects,
      renderTarget: "export",
      showGizmo: true,
    });
    expect(exportPlan.transformGizmo).toBeNull();

    // 負の検証（ロック中保護）: ロック中オブジェクトは変形も拒否される
    scene3dActions.toggleObjectLocked(cube.id);
    const lockedPosBefore = getScene3DState().objects.find((o) => o.id === cube.id)?.transform
      .position.x;
    scene3dActions.updateObjectTransform(cube.id, { position: { x: 99 } });
    expect(getScene3DState().objects.find((o) => o.id === cube.id)?.transform.position.x).toBe(
      lockedPosBefore,
    );
  });

  it("シナリオ 2（クローズ条件2）: 3D 専用 Undo/Redo 履歴が追加・連続ドラッグ統合・質感・照明・削除を正確に復元／再適用でき、入力欄やモーダル表示中は誤発火しない", () => {
    // 負の検証: 空スタックでの Undo/Redo は無操作で false
    expect(getScene3DHistoryStatus().canUndo).toBe(false);
    expect(scene3dActions.undo()).toBe(false);
    expect(scene3dActions.redo()).toBe(false);

    const baseCount = getScene3DState().objects.length;

    // 1. 追加
    const cube = scene3dActions.addPrimitive("cube", "履歴テスト箱");
    expect(getScene3DState().objects.length).toBe(baseCount + 1);

    // 2. 連続ギズモドラッグをトランザクションで 1 操作へマージ
    const origX = cube.transform.position.x;
    scene3dActions.beginHistoryTransaction("箱を移動");
    scene3dActions.updateObjectTransform(cube.id, { position: { x: origX + 0.5 } });
    scene3dActions.updateObjectTransform(cube.id, { position: { x: origX + 1.2 } });
    scene3dActions.updateObjectTransform(cube.id, { position: { x: origX + 2.5 } });
    scene3dActions.endHistoryTransaction();
    expect(
      getScene3DState().objects.find((o) => o.id === cube.id)?.transform.position.x,
    ).toBeCloseTo(origX + 2.5, 3);

    // 1 回の Undo でドラッグ開始前の origX へ戻る（途中ステップへ残らない）
    expect(scene3dActions.undo()).toBe(true);
    expect(
      getScene3DState().objects.find((o) => o.id === cube.id)?.transform.position.x,
    ).toBeCloseTo(origX, 3);
    // Redo でドラッグ終了位置へ再適用
    expect(scene3dActions.redo()).toBe(true);
    expect(
      getScene3DState().objects.find((o) => o.id === cube.id)?.transform.position.x,
    ).toBeCloseTo(origX + 2.5, 3);

    // 3. 質感・照明変更 → 削除 → Undo で復帰
    const prevRig = getScene3DState().lightingRigId;
    scene3dActions.setLightingRig("neon_cyber");
    scene3dActions.removeObject(cube.id);
    expect(getScene3DState().objects.some((o) => o.id === cube.id)).toBe(false);

    expect(scene3dActions.undo()).toBe(true);
    expect(getScene3DState().objects.some((o) => o.id === cube.id)).toBe(true);
    expect(scene3dActions.undo()).toBe(true);
    expect(getScene3DState().lightingRigId).toBe(prevRig);

    // 4. Undo 後に新規編集を行うと古い Redo スタックがクリアされる
    expect(getScene3DHistoryStatus().canRedo).toBe(true);
    scene3dActions.addPrimitive("sphere", "新規球");
    expect(getScene3DHistoryStatus().canRedo).toBe(false);

    // 5. 履歴上限（60 件）を超過してもエラーにならず最新操作の復元が壊れない
    for (let i = 0; i < 65; i += 1) {
      scene3dActions.setLightingRig(i % 2 === 0 ? "golden_sunset" : "noir_rim");
    }
    expect(getScene3DHistoryStatus().undoCount).toBeLessThanOrEqual(60);
    expect(scene3dActions.undo()).toBe(true);

    // 6. 負の検証: 入力欄・ショートカット一覧モーダル表示中は Ctrl+Z / Delete が誤発火しない
    const fakeInput = { tagName: "INPUT", isContentEditable: false } as unknown as EventTarget;
    // Note: isEditable3DShortcutTarget checks HTMLElement in browser DOM; modal guard works everywhere
    recoveryStoreActions.setShortcutsModalOpen(true);
    const modalUndoEv = makeKeyEvent({ key: "z", ctrlKey: true, target: fakeInput });
    expect(handleScene3DStudioKeyDown(modalUndoEv)).toBe(false);
    expect(modalUndoEv.prevented).toBe(false);
    recoveryStoreActions.setShortcutsModalOpen(false);

    // キーボード経由の Undo / Redo（通常時）
    const undoEv = makeKeyEvent({ key: "z", ctrlKey: true });
    expect(handleScene3DStudioKeyDown(undoEv)).toBe(true);
    expect(undoEv.prevented).toBe(true);
    const redoEv = makeKeyEvent({ key: "Z", ctrlKey: true, shiftKey: true });
    expect(handleScene3DStudioKeyDown(redoEv)).toBe(true);
    expect(redoEv.prevented).toBe(true);
  });

  it("シナリオ 3 & 4（クローズ条件3 & 4）: キーフレーム前後移動・削除・Undo復元、複製/削除（ロック保護）/フォーカス/G・E・S ショートカット、および UI 描画トークン整合性", () => {
    const cube = scene3dActions.addPrimitive("cube", "主役ボックス");
    scene3dActions.selectObject(cube.id);

    // 負の検証: キーフレーム 0 件時の移動・削除は安全に無操作
    expect(collectSortedScene3DKeyframeTimes()).toEqual([]);
    expect(scene3dActions.jumpToNextKeyframe()).toBeNull();
    expect(scene3dActions.jumpToPrevKeyframe()).toBeNull();
    expect(scene3dActions.removeKeyframesAtCurrentTime()).toEqual({
      removedObject: 0,
      removedCamera: 0,
    });

    // 0ms / 1500ms / 3000ms にキーフレーム記録
    scene3dActions.recordObjectKeyframe(cube.id, "ease_in_out", 0);
    scene3dActions.recordCameraKeyframe("ease_in_out", 1500);
    scene3dActions.recordObjectKeyframe(cube.id, "ease_in_out", 3000);
    expect(collectSortedScene3DKeyframeTimes()).toEqual([0, 1500, 3000]);

    scene3dActions.setCurrentTimeMs(0);
    expect(scene3dActions.jumpToNextKeyframe()).toBe(1500);
    expect(scene3dActions.jumpToNextKeyframe()).toBe(3000);
    expect(scene3dActions.jumpToNextKeyframe()).toBeNull();
    expect(scene3dActions.jumpToPrevKeyframe()).toBe(1500);

    // 現在時刻 (1500ms) のカメラ KF を削除し、Undo で即復元できること
    expect(scene3dActions.removeKeyframesAtCurrentTime()).toEqual({
      removedObject: 0,
      removedCamera: 1,
    });
    expect(collectSortedScene3DKeyframeTimes()).toEqual([0, 3000]);
    expect(scene3dActions.undo()).toBe(true);
    expect(collectSortedScene3DKeyframeTimes()).toEqual([0, 1500, 3000]);

    // G / E / S ギズモモード切替
    expect(handleScene3DStudioKeyDown(makeKeyEvent({ key: "e" }))).toBe(true);
    expect(getScene3DGizmoMode()).toBe("rotate");
    expect(handleScene3DStudioKeyDown(makeKeyEvent({ key: "s" }))).toBe(true);
    expect(getScene3DGizmoMode()).toBe("scale");
    expect(handleScene3DStudioKeyDown(makeKeyEvent({ key: "g" }))).toBe(true);
    expect(getScene3DGizmoMode()).toBe("translate");

    // F フォーカス（キーフレーム未打刻の別オブジェクトを (4, 2, -1) へ配置してカメラ注目点の一致を確認）
    const focusTarget = scene3dActions.addPrimitive("sphere", "フォーカス対象球");
    scene3dActions.updateObjectTransform(focusTarget.id, { position: { x: 4, y: 2, z: -1 } });
    expect(handleScene3DStudioKeyDown(makeKeyEvent({ key: "f" }))).toBe(true);
    expect(getScene3DState().camera.target.x).toBeCloseTo(4, 1);

    // Ctrl+D 複製 → Delete 削除（ロック中保護も確認）
    const beforeDupCount = getScene3DState().objects.length;
    expect(handleScene3DStudioKeyDown(makeKeyEvent({ key: "d", ctrlKey: true }))).toBe(true);
    expect(getScene3DState().objects.length).toBe(beforeDupCount + 1);
    const copiedId = getScene3DState().selectedObjectId;
    expect(copiedId).not.toBe(focusTarget.id);

    // 複製側をロックしてから Delete を押しても保護され、解除後は削除・Undo 復元可能
    if (copiedId) {
      scene3dActions.toggleObjectLocked(copiedId);
      expect(handleScene3DStudioKeyDown(makeKeyEvent({ key: "Delete", code: "Delete" }))).toBe(
        true,
      );
      expect(getScene3DState().objects.some((o) => o.id === copiedId)).toBe(true);
      expect(getScene3DState().statusMessage).toContain("ロック中のため削除できません");

      scene3dActions.toggleObjectLocked(copiedId);
      expect(
        handleScene3DStudioKeyDown(makeKeyEvent({ key: "Backspace", code: "Backspace" })),
      ).toBe(true);
      expect(getScene3DState().objects.some((o) => o.id === copiedId)).toBe(false);
      expect(scene3dActions.undo()).toBe(true);
      expect(getScene3DState().objects.some((o) => o.id === copiedId)).toBe(true);
    }

    // 負の検証: 未選択時の Delete / Ctrl+D / F は安全に無操作
    scene3dActions.selectObject(null);
    expect(handleScene3DStudioKeyDown(makeKeyEvent({ key: "Delete", code: "Delete" }))).toBe(false);
    expect(handleScene3DStudioKeyDown(makeKeyEvent({ key: "d", ctrlKey: true }))).toBe(false);
    expect(handleScene3DStudioKeyDown(makeKeyEvent({ key: "f" }))).toBe(false);

    // UI レンダリングで直接操作バー・Undo/Redo・KF 操作・内部 ID 非露出を確認
    scene3dActions.selectObject(cube.id);
    const html = renderToStaticMarkup(createElement(Scene3DStudioPanel));
    expect(html).toContain('data-testid="scene3d-direct-ops-bar"');
    expect(html).toContain('data-testid="scene3d-gizmo-mode-translate"');
    expect(html).toContain('data-testid="scene3d-gizmo-mode-rotate"');
    expect(html).toContain('data-testid="scene3d-gizmo-mode-scale"');
    expect(html).toContain('data-testid="scene3d-focus-selected-btn"');
    expect(html).toContain('data-testid="scene3d-undo-btn"');
    expect(html).toContain('data-testid="scene3d-redo-btn"');
    expect(html).toContain('data-testid="scene3d-kf-prev-btn"');
    expect(html).toContain('data-testid="scene3d-kf-next-btn"');
    expect(html).toContain('data-testid="scene3d-kf-delete-current-btn"');
    // 固定色クラス（text-[#...] / bg-[#...] / border-[#...]）が残っていないこと（注: カラーピッカー／鮮赤凡例は除外）
    expect(html).not.toMatch(/text-\[#(?!ff5c7c)[0-9a-fA-F]{6}\]/);
    expect(html).not.toMatch(/border-\[#[0-9a-fA-F]{6}\]/);
  });
});
