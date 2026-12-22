import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { createVoiceCleanupSpecFromPreset } from "../features/audio/voiceCleanupEngine";
import { voiceCleanupActions } from "../features/audio/voiceCleanupStore";
import {
  hydrateVoiceCleanupFromTimeline,
  voiceCleanupSpecToDto,
} from "../features/audio/voiceCleanupSync";
import {
  auditExportEffectParity,
  EFFECT_EXPORT_BACKEND_SUPPORT,
} from "../features/topbar/exportParityAudit";

describe("Fairlight 音声クリア化 .sht 双方向同期・書き出し反映チェック 利用者シナリオ (Issue #436)", () => {
  beforeEach(() => {
    voiceCleanupActions.resetStoreForTests(true);
  });

  afterEach(() => {
    voiceCleanupActions.resetStoreForTests(true);
  });

  it("シナリオ 1: setTrackVoiceCleanup でトラック別設定が保存・リビジョン更新され、開き直し相当のハイドレーションで復元される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "音声クリア化同期確認",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 30,
        backgroundHex: "#141518",
      },
    });
    const initialTimeline = await client.getTimeline(project.id);
    const initialRev = initialTimeline.revision;

    expect(client.setTrackVoiceCleanup).toBeDefined();
    const spec = createVoiceCleanupSpecFromPreset("room_hum_50hz");
    const updatedTimeline = await client.setTrackVoiceCleanup?.({
      projectId: project.id,
      trackId: "a_ambient",
      voiceCleanup: voiceCleanupSpecToDto(spec, false),
    });

    expect(updatedTimeline).toBeDefined();
    expect(updatedTimeline?.revision).toBe(initialRev + 1);
    expect(updatedTimeline?.trackVoiceCleanup?.a_ambient?.enabled).toBe(true);
    expect(updatedTimeline?.trackVoiceCleanup?.a_ambient?.humRemovalMode).toBe("50hz_east_jp");
    expect(updatedTimeline?.trackVoiceCleanup?.a_ambient?.rumbleCutHz).toBe(60);

    // Clear frontend store completely, then hydrate from backend TimelineSnapshotDto
    voiceCleanupActions.resetStoreForTests(true);
    expect(voiceCleanupActions.getTrackState(project.id, "a_ambient").spec.enabled).toBe(false);

    if (!updatedTimeline) {
      throw new Error("Expected updated timeline");
    }
    hydrateVoiceCleanupFromTimeline(updatedTimeline);
    const restored = voiceCleanupActions.getTrackState(project.id, "a_ambient");
    expect(restored.spec.enabled).toBe(true);
    expect(restored.spec.presetId).toBe("room_hum_50hz");
    expect(restored.spec.humRemovalMode).toBe("50hz_east_jp");
    expect(restored.spec.rumbleCutHz).toBe(60);
    expect(restored.bypassCompare).toBe(false);

    // Export parity audit recognizes persisted trackVoiceCleanup as 100% export-backed with 0 warnings
    const report = auditExportEffectParity({
      projectId: project.id,
      timeline: updatedTimeline,
    });
    expect(report.hasUnexportedEffects).toBe(false);
    expect(report.activePreviewOnlyItems).toEqual([]);
    expect(report.activeBackedItems.map((i) => i.id)).toContain("voice_cleanup");
    expect(report.summaryJa).toBe("✅ 使用中の演出はすべて書き出し動画に反映されます");
  });

  it("シナリオ 2: 全監査対象エフェクトが 100% backendExportSupported: true となり未反映演出ゼロを達成する", () => {
    const unsupported = Object.values(EFFECT_EXPORT_BACKEND_SUPPORT).filter(
      (cap) => !cap.backendExportSupported,
    );
    expect(unsupported).toEqual([]);
    expect(EFFECT_EXPORT_BACKEND_SUPPORT.voice_cleanup.backendExportSupported).toBe(true);
    expect(EFFECT_EXPORT_BACKEND_SUPPORT.voice_cleanup.detailJa).toBe("書き出し反映済");
  });
});
