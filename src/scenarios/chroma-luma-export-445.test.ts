import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  clipKeyerActions,
  getClipKeyerStoreSnapshot,
  resolveClipKeyerConfig,
} from "../features/keying/clipKeyerStore";
import {
  applyKeyerPreset,
  applyKeyerToImageData,
  createDefaultKeyerConfig,
  type RgbaImageData,
} from "../features/keying/keyerMath";
import {
  clipKeyerSpecFromDto,
  clipKeyerSpecToDto,
  hydrateAdvancedEffectsFromTimeline,
} from "../features/timeline/advancedEffectsSync";
import {
  deriveClipKeyerConfig,
  EffectsInspectorTab,
} from "../features/timeline/EffectsInspectorTab";
import { auditExportEffectParity } from "../features/topbar/exportParityAudit";

describe("Issue #445: クロマキー / ルマキー透過合成の永続化・書き出しパリティ・UI 同期シナリオ", () => {
  beforeEach(() => {
    clipKeyerActions.resetAllForTests();
  });

  it("シナリオ 1: Chroma/Luma キーヤー設定を DTO 変換・ブラウザクライアント永続化・タイムライン再水和で完全往復できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Keyer_Persistence_445",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#101114" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/v1_bg.png", "/media/v2_green_subject.png"],
    });

    await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "V1 Background", durationMs: 3000 }],
    });
    const tlWithV2 = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v2",
      items: [{ assetId: added.addedAssets[1].id, name: "V2 Green Subject", durationMs: 3000 }],
    });
    const v2Clip = tlWithV2.tracks.find((t) => t.id === "v2")?.clips[0];
    expect(v2Clip).toBeDefined();
    if (!v2Clip) return;

    const chromaConfig = {
      ...applyKeyerPreset(createDefaultKeyerConfig(), "green_screen"),
      keyColorHex: "#00ff00",
      similarity: 0.31,
      smoothness: 0.09,
      spillSuppression: 0.85,
      matteChoke: 0.15,
      edgeFeather: 0.25,
    };
    const dto = clipKeyerSpecToDto(chromaConfig);
    expect(dto.keyColor).toEqual([0, 255, 0]);
    expect(dto.edgeFeather).toBeCloseTo(0.25, 4);

    const updatedTl = await client.setClipKeyer?.({
      projectId: project.id,
      clipId: v2Clip.id,
      keyer: dto,
    });
    expect(updatedTl).toBeDefined();
    if (!updatedTl) return;

    // ストアをリセットしてからタイムラインスナップショットから再水和
    clipKeyerActions.resetAllForTests();
    expect(resolveClipKeyerConfig(getClipKeyerStoreSnapshot(), project.id, v2Clip.id)).toBeNull();

    hydrateAdvancedEffectsFromTimeline(updatedTl);
    const hydrated = resolveClipKeyerConfig(getClipKeyerStoreSnapshot(), project.id, v2Clip.id);
    expect(hydrated).not.toBeNull();
    expect(hydrated?.enabled).toBe(true);
    expect(hydrated?.mode).toBe("chroma");
    expect(hydrated?.keyColorHex).toBe("#00ff00");
    expect(hydrated?.spillSuppression).toBeCloseTo(0.85, 4);
    expect(hydrated?.matteChoke).toBeCloseTo(0.15, 4);
    expect(hydrated?.edgeFeather).toBeCloseTo(0.25, 4);

    // deriveClipKeyerConfig も clip.keyer を直接復元する
    const persistedClip = updatedTl.tracks.find((t) => t.id === "v2")?.clips[0];
    expect(persistedClip?.keyer).toBeDefined();
    if (!persistedClip) return;
    const derived = deriveClipKeyerConfig(persistedClip);
    expect(derived.keyColorHex).toBe("#00ff00");
    expect(derived.edgeFeather).toBeCloseTo(0.25, 4);

    // Luma キーヤー (黒背景抜き) の DTO 往復
    const lumaConfig = {
      ...applyKeyerPreset(createDefaultKeyerConfig(), "black_luma"),
      lumaLowThreshold: 0.16,
      lumaSoftness: 0.12,
      invertMatte: true,
    };
    const lumaRoundtrip = clipKeyerSpecFromDto(clipKeyerSpecToDto(lumaConfig));
    expect(lumaRoundtrip.mode).toBe("luma");
    expect(lumaRoundtrip.lumaMode).toBe("black");
    expect(lumaRoundtrip.lumaLowThreshold).toBeCloseTo(0.16, 4);
    expect(lumaRoundtrip.lumaSoftness).toBeCloseTo(0.12, 4);
    expect(lumaRoundtrip.invertMatte).toBe(true);
  });

  it("シナリオ 2: ExportModal のパリティ監査がクロマキー/ルマキーを書き出し反映済と報告し未反映警告を出さない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Keyer_Parity_Audit_445",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#101114" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/v2_green_clip.png"],
    });
    const tl = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v2",
      items: [{ assetId: added.addedAssets[0].id, name: "Green Clip", durationMs: 2000 }],
    });
    const clip = tl.tracks.find((t) => t.id === "v2")?.clips[0];
    expect(clip).toBeDefined();
    if (!clip) return;

    const greenConfig = applyKeyerPreset(createDefaultKeyerConfig(), "green_screen");
    const updatedTl = await client.setClipKeyer?.({
      projectId: project.id,
      clipId: clip.id,
      keyer: clipKeyerSpecToDto(greenConfig),
    });

    const report = auditExportEffectParity({
      projectId: project.id,
      timeline: updatedTl,
      clipKeyerSnapshot: getClipKeyerStoreSnapshot(),
    });

    expect(report.hasUnexportedEffects).toBe(false);
    expect(report.summaryJa).toContain("使用中の演出はすべて書き出し動画に反映されます");
    const keyerItem = report.activeBackedItems.find((item) => item.id === "chroma_luma_key");
    expect(keyerItem).toBeDefined();
    expect(keyerItem?.backendExportSupported).toBe(true);
    expect(keyerItem?.detailJa).toBe("書き出し反映済");
    expect(keyerItem?.affectedCount).toBe(1);
  });

  it("シナリオ 3: エッジぼかし (Edge Feather) が境界アルファを滑らかにし、EffectsInspectorTab に表示される", () => {
    const w = 16;
    const h = 16;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4;
        const isSubject = x >= 4 && x < 12 && y >= 4 && y < 12;
        data[idx] = isSubject ? 225 : 0;
        data[idx + 1] = isSubject ? 45 : 255;
        data[idx + 2] = isSubject ? 45 : 0;
        data[idx + 3] = 255;
      }
    }
    const source: RgbaImageData = { width: w, height: h, data };
    const feathered = applyKeyerToImageData(source, {
      ...createDefaultKeyerConfig(),
      keyColorHex: "#00ff00",
      similarity: 0.25,
      smoothness: 0,
      edgeFeather: 0.25,
    });
    const edgeAlpha = feathered.keyed.data[(8 * w + 4) * 4 + 3];
    expect(edgeAlpha).toBeGreaterThan(10);
    expect(edgeAlpha).toBeLessThan(245);

    const html = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: {
          project: null,
          timeline: null,
          addClipEffect: async () => {},
          removeClipEffect: async () => {},
        } as never,
        selectedClip: {
          id: "clip_1",
          name: "Green Clip",
          sourcePath: "/media/green.png",
          startMs: 0,
          durationMs: 2000,
          sourceInMs: 0,
          transform: {
            cropX: 0,
            cropY: 0,
            cropWidth: 1,
            cropHeight: 1,
            zoom: 1,
            panX: 0,
            panY: 0,
            rotationDeg: 0,
            opacity: 1,
          },
          adjustment: {
            exposure: 0,
            contrast: 0,
            highlights: 0,
            shadows: 0,
            saturation: 0,
            temperature: 0,
            tint: 0,
          },
          transitionIn: null,
          keyframes: [],
          effects: [],
          volumeDb: 0,
          muted: false,
          keyer: clipKeyerSpecToDto({
            ...applyKeyerPreset(createDefaultKeyerConfig(), "green_screen"),
            edgeFeather: 0.25,
          }),
        },
      }),
    );
    expect(html).toContain("境界ぼかし (Edge Feather)");
    expect(html).toContain("クリップ適用中");
  });
});
