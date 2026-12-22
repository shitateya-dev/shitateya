import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  ZERO_CLIP_ADJUSTMENT,
} from "../app/studioTypes";
import {
  clipLutActions,
  getClipLutStoreState,
  resolveClipLutGrading,
} from "../features/color/clipLutStore";
import { parseCubeLut } from "../features/color/lutCubeEngine";
import {
  buildClipAdvancedColorDtoFromStores,
  buildCustomLutEntryDto,
  hydrateAdvancedEffectsFromTimeline,
  karaokeSubtitleSpecToDto,
} from "../features/timeline/advancedEffectsSync";
import {
  colorCurvesActions,
  getColorCurvesStoreSnapshot,
  resolveClipColorCurves,
} from "../features/timeline/colorCurvesStore";
import {
  colorNodeGraphActions,
  getColorNodeGraphStoreSnapshot,
  resolveClipColorNodeGraph,
} from "../features/timeline/colorNodeGraphStore";
import {
  filmLookActions,
  getFilmLookStoreSnapshot,
  resolveClipFilmLook,
} from "../features/timeline/filmLookStore";
import { buildKaraokeConfigFromPreset } from "../features/timeline/karaokeSubtitleEngine";
import {
  getKaraokeSubtitleStoreSnapshot,
  karaokeSubtitleActions,
  resolveKaraokeCueConfig,
} from "../features/timeline/karaokeSubtitleStore";
import {
  getProEditsState,
  proEditsStoreActions,
  resetProEditsState,
  resolveClipHslQualifier,
  resolveClipPowerWindow,
} from "../features/timeline/proEditsStore";
import {
  auditExportEffectParity,
  EFFECT_EXPORT_BACKEND_SUPPORT,
  type ExportAuditedEffectId,
} from "../features/topbar/exportParityAudit";

const SAMPLE_CUSTOM_CUBE = [
  'TITLE "Scenario Custom 411"',
  "LUT_3D_SIZE 2",
  "0.05 0.10 0.20",
  "0.95 0.20 0.15",
  "0.10 0.90 0.25",
  "0.95 0.90 0.25",
  "0.10 0.25 0.95",
  "0.90 0.30 0.85",
  "0.20 0.90 0.95",
  "0.98 0.95 0.85",
].join("\n");

function resetAllStores(): void {
  filmLookActions.resetAll({ clearStorage: true });
  colorNodeGraphActions.resetAll({ clearStorage: true });
  resetProEditsState({ clearStorage: true });
  clipLutActions.resetClipLutState({ clearStorage: true });
  karaokeSubtitleActions.resetAll({ clearStorage: true });
  colorCurvesActions.resetAll({ clearStorage: true });
}

describe("Issue #411 高度色補正 6 種＋カラオケ字幕の .sht 双方向同期と書き出し対応検証", () => {
  beforeEach(() => {
    resetAllStores();
  });

  afterEach(() => {
    resetAllStores();
  });

  it("全 7 演出をクライアントへ保存・.sht 再読込すると全ストアへ復元され、書き出し監査も全件「書き出し反映済」となる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Export Parity #411 Full Sync",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 30,
        backgroundHex: "#141518",
      },
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "clip_hero",
        name: "Hero Shot",
        sourcePath: "/media/hero.mp4",
        startMs: 0,
        durationMs: 4000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "cue_chorus",
        startMs: 200,
        endMs: 3200,
        text: "今夜|光る|ステージへ",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });

    // 1. Apply all 7 effects into frontend stores
    filmLookActions.applyPreset(project.id, "clip_hero", "cinema_2383");
    colorNodeGraphActions.setTopology(project.id, "clip_hero", "parallel");
    colorNodeGraphActions.addSerialNode(project.id, "clip_hero", "Warm Lift", {
      exposure: 0.18,
      contrast: 0.12,
    });
    proEditsStoreActions.applyHslQualifierPreset("clip_hero", "skin_protect_grade");
    proEditsStoreActions.applyPowerWindowPreset("clip_hero", "face_spotlight");
    colorCurvesActions.applyPreset(project.id, "clip_hero", "teal_orange_cinema");

    const parsedLut = parseCubeLut(SAMPLE_CUSTOM_CUBE, {
      id: "custom_411_lut",
      fallbackTitle: "Scenario Custom 411",
      source: "custom",
      category: "custom",
    });
    expect(parsedLut.ok).toBe(true);
    if (!parsedLut.ok) {
      throw new Error("Expected custom LUT parse success");
    }
    clipLutActions.addCustomLut(parsedLut.lut);
    clipLutActions.selectClipLut("clip_hero", parsedLut.lut.id);

    const karaokeConfig = buildKaraokeConfigFromPreset("mv_karaoke");
    karaokeSubtitleActions.setCueConfig(project.id, "cue_chorus", karaokeConfig);

    // 2. Write through to StudioClient (.sht persistence APIs)
    const dto = buildClipAdvancedColorDtoFromStores(project.id, "clip_hero");
    expect(dto).not.toBeNull();
    expect(client.upsertCustomLut).toBeDefined();
    expect(client.setClipAdvancedColor).toBeDefined();
    expect(client.setSubtitleKaraoke).toBeDefined();

    await client.upsertCustomLut?.({
      projectId: project.id,
      entry: buildCustomLutEntryDto(parsedLut.lut),
    });
    await client.setClipAdvancedColor?.({
      projectId: project.id,
      clipId: "clip_hero",
      advancedColor: dto,
    });
    await client.setSubtitleKaraoke?.({
      projectId: project.id,
      trackId: "sub_1",
      cueId: "cue_chorus",
      karaoke: karaokeSubtitleSpecToDto(karaokeConfig),
    });

    // 3. Save to .sht, wipe all frontend stores, and reopen from .sht
    await client.saveProject({ projectId: project.id, path: "parity_411.sht" });
    resetAllStores();

    const reopened = await client.openProject({ path: "parity_411.sht" });
    const reopenedTimeline = await client.getTimeline(reopened.id);

    // Audit directly from .sht snapshot even BEFORE store hydration
    const auditFromSht = auditExportEffectParity({
      projectId: reopened.id,
      timeline: reopenedTimeline,
    });
    expect(auditFromSht.hasUnexportedEffects).toBe(false);
    expect(auditFromSht.activePreviewOnlyItems).toEqual([]);
    const sevenIds: readonly ExportAuditedEffectId[] = [
      "film_look",
      "color_node_graph",
      "hsl_qualifier",
      "power_window",
      "cube_lut_powergrade",
      "karaoke_subtitle",
      "color_curves",
    ];
    for (const id of sevenIds) {
      expect(EFFECT_EXPORT_BACKEND_SUPPORT[id].backendExportSupported).toBe(true);
      expect(EFFECT_EXPORT_BACKEND_SUPPORT[id].detailJa).toBe("書き出し反映済");
      expect(auditFromSht.activeBackedItems.map((item) => item.id)).toContain(id);
    }

    // 4. Hydrate all 7 frontend stores from reopened .sht timeline and verify exact restoration
    hydrateAdvancedEffectsFromTimeline(reopenedTimeline);

    expect(resolveClipFilmLook(getFilmLookStoreSnapshot(), reopened.id, "clip_hero").presetId).toBe(
      "cinema_2383",
    );
    expect(
      resolveClipColorNodeGraph(getColorNodeGraphStoreSnapshot(), reopened.id, "clip_hero")
        .topology,
    ).toBe("parallel");
    expect(resolveClipHslQualifier(getProEditsState(), "clip_hero").enabled).toBe(true);
    expect(resolveClipPowerWindow(getProEditsState(), "clip_hero").enabled).toBe(true);
    expect(
      resolveClipColorCurves(getColorCurvesStoreSnapshot(), reopened.id, "clip_hero").enabled,
    ).toBe(true);
    expect(resolveClipLutGrading(getClipLutStoreState(), "clip_hero").selectedLutId).toBe(
      "custom_411_lut",
    );
    expect(getClipLutStoreState().customLuts.some((entry) => entry.id === "custom_411_lut")).toBe(
      true,
    );
    expect(
      resolveKaraokeCueConfig(getKaraokeSubtitleStoreSnapshot(), reopened.id, "cue_chorus")
        .karaokeMode,
    ).toBe("sweep");
  });
});
