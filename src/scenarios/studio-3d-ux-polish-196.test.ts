import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, materializeCaptured3DCompositeFrame } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { createMockAudio3dIpcBridge } from "../features/audio/audio3dIpcBridge";
import {
  getRecoveryState,
  recoveryStoreActions,
  resetRecoveryStore,
} from "../features/recovery/recoveryStore";
import { StudioOverlays } from "../features/recovery/StudioOverlays";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import { computeMeshBounds } from "../features/scene3d/scene3dMath";
import {
  getScene3DState,
  resolveNonOverlappingText3DPosition,
  type Scene3DObject,
  scene3dActions,
} from "../features/scene3d/scene3dStore";

function worldYRange(obj: Scene3DObject): { minY: number; maxY: number } {
  const bounds = computeMeshBounds(obj.mesh);
  const scaleY = Math.abs(obj.transform.scale.y);
  return {
    minY: obj.transform.position.y + bounds.min.y * scaleY,
    maxY: obj.transform.position.y + bounds.max.y * scaleY,
  };
}

describe("Issue #196 利用者シナリオ: 3D スタジオ送信先明示・専門用語バー整理・日本語3D文字重なり解消・通知位置見直し", () => {
  beforeEach(() => {
    scene3dActions.reset();
    resetRecoveryStore(null);
  });

  afterEach(() => {
    scene3dActions.reset();
    resetRecoveryStore(null);
  });

  it("シナリオ 1: 3D 編集画面に曖昧な『合成出力』が無く、Photo とタイムライン双方への明確な送信導線が実画面と状態遷移の両面で機能する", async () => {
    const client = createBrowserStudioClient();
    const scene3dAppHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "scene3d" }),
    );

    // 曖昧な「合成出力」ボタンが廃止され、送り先が一目で分かる 2 つのボタンが表示される
    expect(scene3dAppHtml).not.toContain(">合成出力<");
    expect(scene3dAppHtml).toContain('data-testid="scene3d-send-photo-btn"');
    expect(scene3dAppHtml).toContain("Photo へレイヤー追加");
    expect(scene3dAppHtml).toContain('data-testid="scene3d-send-timeline-btn"');
    expect(scene3dAppHtml).toContain("タイムライン / 素材へ追加");

    // 実プロジェクト上で Photo 送信・タイムライン送信の双方を実行できる
    const samplePng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let project = await client.createProject({
      name: "Opening3DTitle",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    let timeline = await client.getTimeline(project.id);

    const addImageFromDataUrl = vi.fn(async (name: string, _dataUrl: string) => {
      const sourcePath = `local://${name}.png`;
      const mediaRes = await client.addMediaAssets({ projectId: project.id, paths: [sourcePath] });
      project = mediaRes.project;
      project = await client.addLayer({
        projectId: project.id,
        name,
        kind: "image",
        sourcePath,
      });
    });

    const addMediaImageToTimelineFromDataUrl = vi.fn(
      async (name: string, _dataUrl: string, options?: { durationMs?: number }) => {
        const sourcePath = `local://${name}.png`;
        const mediaRes = await client.addMediaAssets({
          projectId: project.id,
          paths: [sourcePath],
        });
        project = mediaRes.project;
        const addedAsset = mediaRes.addedAssets[0];
        timeline = await client.appendMediaClips({
          projectId: project.id,
          trackId: "v1",
          items: [
            {
              assetId: addedAsset?.id ?? null,
              sourcePath,
              name,
              durationMs: options?.durationMs ?? 6000,
            },
          ],
          placementMode: "append",
          startMs: null,
          defaultImageDurationMs: options?.durationMs ?? 6000,
        });
      },
    );

    const studioBridge = {
      addImageFromDataUrl,
      addImageFromFile: vi.fn(async () => {}),
      addMediaImageToTimelineFromDataUrl,
    };

    // 1. Photo へレイヤー追加
    const photoAsset = await materializeCaptured3DCompositeFrame({
      dataUrl: samplePng,
      width: 1920,
      height: 1080,
      sequenceNumber: 1,
      destination: "photo",
      studio: studioBridge,
    });
    expect(photoAsset?.destination).toBe("photo");
    expect(addImageFromDataUrl).toHaveBeenCalledTimes(1);
    expect(project.layers.some((layer) => layer.name === "3D合成_1920x1080_1")).toBe(true);

    // 2. タイムライン / 素材へ直接追加
    const timelineAsset = await materializeCaptured3DCompositeFrame({
      dataUrl: samplePng,
      width: 1920,
      height: 1080,
      sequenceNumber: 2,
      destination: "timeline",
      durationMs: 6000,
      studio: studioBridge,
    });
    expect(timelineAsset?.destination).toBe("timeline");
    expect(addMediaImageToTimelineFromDataUrl).toHaveBeenCalledWith(
      "3D合成_1920x1080_2",
      samplePng,
      { durationMs: 6000 },
    );
    expect(project.mediaPool.some((asset) => asset.path === "local://3D合成_1920x1080_2.png")).toBe(
      true,
    );
    const v1Track = timeline.tracks.find((track) => track.id === "v1");
    expect(v1Track?.clips.some((clip) => clip.name === "3D合成_1920x1080_2")).toBe(true);
  });

  it("シナリオ 2: 3D 既定ツールバーから Rust / FFmpeg 専門表記と常設パス手入力欄が消え、折りたたみ式『詳細書き出し・連携』ポップオーバーへ整理されている", () => {
    const mockBridge = createMockAudio3dIpcBridge({
      pickOpenFilePath: async () => "/assets/logo.glb",
      pickSaveFilePath: async () => "/tmp/out.png",
    });

    // 既定状態（折りたたみ）：常設の2段目技術バーやパス手入力欄・Rust/FFmpeg 表記が一切露出しない
    const defaultHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        ipcBridge: mockBridge,
        onCaptureCompositeFrame: () => {},
        onSendToTimeline: () => {},
      }),
    );
    expect(defaultHtml).not.toMatch(/Rust|FFmpeg/i);
    expect(defaultHtml).not.toContain('data-testid="scene3d-export-drawer"');
    expect(defaultHtml).not.toContain('data-testid="scene3d-ipc-mesh-path"');
    expect(defaultHtml).toContain('data-testid="scene3d-export-drawer-toggle"');
    expect(defaultHtml).toContain('aria-expanded="false"');
    expect(defaultHtml).toContain("詳細書き出し・連携");
    // 視点プリセットもドロップダウンへ集約され、上部ツールバーの密集が緩和されている
    expect(defaultHtml).toContain('data-testid="scene3d-camera-preset-select"');

    // ポップオーバー展開時：制作者向けの分かりやすいラベルで静止画PNG保存・回転動画書き出し・形状チェックにアクセスできる
    const openHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        ipcBridge: mockBridge,
        initialExportDrawerOpen: true,
      }),
    );
    expect(openHtml).not.toMatch(/Rust|FFmpeg/i);
    expect(openHtml).toContain('data-testid="scene3d-export-drawer"');
    expect(openHtml).toContain('aria-expanded="true"');
    expect(openHtml).toContain("静止画PNG保存");
    expect(openHtml).toContain("回転動画書き出し");
    expect(openHtml).toContain("モデル形状チェック");
    expect(openHtml).toContain('data-testid="scene3d-ipc-pick-mesh"');
    expect(openHtml).toContain("ファイル選択");
  });

  it("シナリオ 3: 初期『SHITATEYA』がある状態で日本語立体文字『仕立て屋』や連続3D文字を追加しても、空間的に一切重ならず見やすく配置される", () => {
    const initialState = getScene3DState();
    const initialTitle = initialState.objects.find((obj) => obj.name.includes("SHITATEYA"));
    expect(initialTitle).toBeDefined();
    if (!initialTitle) return;

    const initialRange = worldYRange(initialTitle);

    // 1. 「日本語: 仕立て屋」を追加 → 既存 SHITATEYA の上方に十分な余白を空けて配置される
    const jpText1 = scene3dActions.addText3D("仕立て屋");
    const jpRange1 = worldYRange(jpText1);
    expect(jpRange1.minY).toBeGreaterThan(initialRange.maxY + 0.25);
    expect(jpText1.transform.position.y).toBeGreaterThan(initialTitle.transform.position.y + 0.8);

    // 2. さらに「新作公開」を連続追加 → 2件目とも重ならず上方へ整列配置される
    const jpText2 = scene3dActions.addText3D("新作公開");
    const jpRange2 = worldYRange(jpText2);
    expect(jpRange2.minY).toBeGreaterThan(jpRange1.maxY + 0.25);

    // 3. 既存 3D 文字がすべて削除されて空の状態なら標準の原点付近高さ (y = 1.05) へ配置される
    const emptyPos = resolveNonOverlappingText3DPosition([], jpText1.mesh);
    expect(emptyPos).toEqual({ x: 0, y: 1.05, z: 0 });
  });

  it("シナリオ 4: 完了・エラー通知トーストが画面下中央（ステータスバー上）へ配置され、3D 右インスペクタタブや右上ツールバーボタンを覆い隠さない", () => {
    recoveryStoreActions.pushToast({
      severity: "success",
      title: "タイムライン / 素材へ追加しました",
      message: "「3D合成_1920x1080_2」を素材一覧と動画タイムラインへ追加しました。",
    });

    const html = renderToStaticMarkup(
      createElement(StudioOverlays, { studio: {} as StudioStateController }),
    );
    const toastStackIdx = html.indexOf('data-testid="studio-toast-stack"');
    expect(toastStackIdx).toBeGreaterThan(-1);
    const toastOpenTag = html.slice(toastStackIdx, html.indexOf(">", toastStackIdx) + 1);

    // 右上固定（top-[48px] / right-3）ではなく下中央固定（bottom-[30px] + pointer-events-none）になっている
    expect(toastOpenTag).toContain('data-toast-position="bottom-center"');
    expect(toastOpenTag).toContain("bottom-[30px]");
    expect(toastOpenTag).toContain("pointer-events-none");
    expect(toastOpenTag).not.toContain("top-[48px]");
    expect(toastOpenTag).not.toContain("right-3");

    // 閉じるボタンが維持され、手動で即座に消せる
    expect(html).toContain('data-testid="studio-toast-close"');
    const [activeToast] = getRecoveryState().toasts;
    expect(activeToast).toBeDefined();
    recoveryStoreActions.dismissToast(activeToast.id);
    expect(getRecoveryState().toasts).toHaveLength(0);
  });
});
