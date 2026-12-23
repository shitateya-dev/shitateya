import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VoiceCleanupPanel } from "../features/audio/VoiceCleanupPanel";
import { createDefaultVoiceCleanupSpec } from "../features/audio/voiceCleanupEngine";
import type { VoiceCleanupCustomPreset } from "../features/audio/voiceCleanupPresetStore";
import {
  buildVoiceCleanupCsvReport,
  buildVoiceCleanupMarkdownReport,
  hasVoiceReportInternalLeak,
} from "../features/audio/voiceCleanupReport";

describe("Issue #1070: 音声クリア化パネルのテーマ統一・ホバー修正・3形式整音検品報告書書出", () => {
  it("シナリオ 1: 暗色固定色・meter-well-bg・text-muted・裸hover:brightness-110を排除しテーマ変数へ統一している", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/features/audio/VoiceCleanupPanel.tsx"),
      "utf8",
    );
    expect(src).not.toContain("var(--meter-well-bg)");
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(src).not.toMatch(/#[0-9a-fA-F]{6}\b/);
    expect((src.match(/重複時の扱い:/g) ?? []).length).toBe(1);

    const theme = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const defined = new Set([...theme.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));
    const used = [...src.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)].map((m) => m[1]);
    expect(used.filter((v) => !defined.has(v))).toEqual([]);

    const html = renderToStaticMarkup(createElement(VoiceCleanupPanel, { defaultOpen: true }));
    expect(html).toContain('fill="var(--bg-panel)"');
    expect(html).not.toContain("var(--meter-well-bg)");
    expect(html).not.toContain("重複時の扱い:");
    expect(hasVoiceReportInternalLeak(html)).toBe(false);
  });

  it("シナリオ 2: Markdown / BOM付CSV（数式防御・内部ID/ローカルパス非露出）の整音検品報告書を生成できる", () => {
    const spec = {
      ...createDefaultVoiceCleanupSpec(),
      enabled: true,
      voiceIsolationPct: 68,
      rumbleCutHz: 80 as const,
      humRemovalMode: "50hz_east_jp" as const,
      deEsserReductionDb: 4.5,
      deEsserFreqHz: 6200,
      clarityBoostDb: 2.5,
    };
    const customPresets: VoiceCleanupCustomPreset[] = [
      {
        id: "vc_secret_001",
        name: "=SUM(1,2)ナレーション",
        note: "@memo trk_abc /home/user/voice.wav\u0007",
        favorite: true,
        updatedAt: "2026-12-23T12:00:00.000Z",
        params: {
          voiceIsolationPct: 70,
          rumbleCutHz: 100,
          humRemovalMode: "60hz_west_jp",
          deEsserReductionDb: 5,
          deEsserFreqHz: 6000,
          clarityBoostDb: 3,
        },
      },
    ];
    const readouts = {
      humHz: 50,
      rumbleDb: -18.5,
      humDb: -42.0,
      voice1kDb: 0.4,
      deEsserDb: -4.2,
    };

    const md = buildVoiceCleanupMarkdownReport({
      presetLabel: "ナレーション標準 proj_secret_9",
      spec,
      bypassCompare: false,
      readouts,
      customPresets,
    });
    expect(md).toContain("# 音声クリア化・ノイズ除去 整音検品報告書");
    expect(md).toContain("-40.0+ dB");
    expect(md).toContain("★ =SUM(1,2)ナレーション");
    expect(hasVoiceReportInternalLeak(md)).toBe(false);
    expect(md).not.toContain("proj_secret_9");
    expect(md).not.toContain("trk_abc");
    expect(md).not.toContain("/home/user/");

    const csv = buildVoiceCleanupCsvReport({
      presetLabel: "ナレーション標準",
      spec,
      bypassCompare: false,
      readouts,
      customPresets,
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(1,2)ナレーション");
    expect(hasVoiceReportInternalLeak(csv)).toBe(false);
    expect(csv).not.toContain("vc_secret_001");
    expect(csv).not.toContain("trk_abc");
    expect(csv).not.toContain("/home/user/");
  });
});
