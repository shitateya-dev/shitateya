import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_SUBTITLE_STYLE, type ProjectAspectPresetId } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import { SubtitleInspectorTab } from "../features/timeline/SubtitleInspectorTab";
import {
  computeSubtitleOverlayLayout,
  computeSubtitleScale,
  estimateSubtitleLineWidthPx,
  isLineEndProhibited,
  isLineStartProhibited,
  resolveSubtitleCssFontFamily,
  wrapSubtitleLinesKinsoku,
} from "../features/timeline/subtitleLayoutParity";
import type {
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildStudioStub(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  options: {
    monitorAspectId?: ProjectAspectPresetId;
    playheadMs?: number;
    clientMode?: "browser" | "tauri";
    selectedSubtitleCueId?: string | null;
  } = {},
): StudioStateController {
  return {
    clientMode: options.clientMode ?? "browser",
    workspace: "timeline",
    project,
    timeline,
    mediaAssets: [],
    loadedImages: new Map(),
    playheadMs: options.playheadMs ?? 1500,
    isPlaying: false,
    loopPlayback: false,
    monitorAspectId: options.monitorAspectId ?? "vertical_9_16",
    showSafeGuides: false,
    selectedTrackId: "sub_1",
    selectedClipId: null,
    selectedSubtitleCueId: options.selectedSubtitleCueId ?? null,
    setPlayheadMs: () => {},
    setIsPlaying: () => {},
    setLoopPlayback: () => {},
    setMonitorAspectId: () => {},
    setShowSafeGuides: () => {},
    setPreviewScale: () => {},
    stepFrames: () => {},
    setSelectedSubtitleCueId: () => {},
    addTrack: async () => {},
    upsertSubtitleCue: async () => {},
    removeSubtitleCue: async () => {},
    importSubtitlesSrt: async () => {},
    exportSubtitlesSrt: async () => null,
    addMediaAssetsViaDialog: async () => {},
    appendMediaClipsToTimeline: async () => {},
  } as unknown as StudioStateController;
}

describe("Issues #62 & #63: 字幕の縦横サイズ一致・日英禁則折り返し・太さ/字間パリティ", () => {
  it("シナリオ 1: TS 禁則折り返しが Rust と同じく行頭・行末禁則と英単語分割禁止を守る", () => {
    const samples = [
      "みんなで笑った、そんな毎日が宝物。HAPPY BIRTHDAY TO YOU!",
      "動画編集の「新しい基準」を作るSHITATEYAは、DaVinciのような快適さを目指しています。",
      "（重要）「絶対にっ、ここで切らないでください！」HAPPYな体験をお届けします。",
      "今日は3.14倍の速度でSHITATEYAのタイムラインが動きます、本当にすごい！",
    ];

    for (const text of samples) {
      for (const [fontSize, letterSpacing, maxWidth] of [
        [64, 0, 928.8],
        [56, 0, 720],
        [48, 6, 780],
        [52, 0, 620],
      ]) {
        const lines = wrapSubtitleLinesKinsoku(text, fontSize, maxWidth, letterSpacing);
        expect(lines.length).toBeGreaterThanOrEqual(2);

        lines.forEach((line, idx) => {
          const chars = Array.from(line);
          expect(chars.length).toBeGreaterThan(0);
          if (idx > 0) {
            expect(isLineStartProhibited(chars[0])).toBe(false);
          }
          if (idx + 1 < lines.length) {
            expect(isLineEndProhibited(chars[chars.length - 1])).toBe(false);
          }
        });

        for (const intactToken of ["HAPPY", "BIRTHDAY", "SHITATEYA", "DaVinci", "3.14"]) {
          if (text.includes(intactToken)) {
            expect(lines.some((line) => line.includes(intactToken))).toBe(true);
          }
        }
      }
    }

    // 明示的改行 \n は余計な文字を混ぜず正確に分割される
    const explicitLines = wrapSubtitleLinesKinsoku("今夜の主役は、\nあなた。", 48, 928.8, 0);
    expect(explicitLines).toEqual(["今夜の主役は、", "あなた。"]);

    // 字間を広げると行幅見積もりが増加する
    const tightW = estimateSubtitleLineWidthPx("今夜HAPPY字幕", 64, 0);
    const wideW = estimateSubtitleLineWidthPx("今夜HAPPY字幕", 64, 8);
    expect(wideW).toBeGreaterThan(tightW + 50);
  });

  it("シナリオ 2: 縦長 (1080×1920) と横長 (1920×1080) で同じ fontSize が同一実寸になり、fontWeight と letterSpacing が ProgramMonitor に反映される", async () => {
    // 1. 短辺基準スケール: 1080x1920 と 1920x1080 はどちらも scale=1.0（1.8倍拡大にならない）
    expect(computeSubtitleScale(1080, 1920)).toBeCloseTo(1.0, 5);
    expect(computeSubtitleScale(1920, 1080)).toBeCloseTo(1.0, 5);
    expect(computeSubtitleScale(2160, 3840)).toBeCloseTo(2.0, 5);

    const cue: SubtitleCueDto = {
      id: "cue_parity_1",
      startMs: 0,
      endMs: 4000,
      text: "みんなで笑った、そんな毎日が宝物。HAPPY BIRTHDAY TO YOU!",
      style: {
        ...DEFAULT_SUBTITLE_STYLE,
        fontFamily: "Noto Serif CJK JP",
        fontSize: 64,
        fontWeight: 800,
        letterSpacing: 6,
        position: "center",
      },
    };

    const portraitLayout = computeSubtitleOverlayLayout(cue, 1080, 1920, 1500);
    const landscapeLayout = computeSubtitleOverlayLayout(cue, 1920, 1080, 1500);
    expect(portraitLayout.fontSizePx).toBeCloseTo(landscapeLayout.fontSizePx, 4);
    expect(portraitLayout.fontSizePx).toBeCloseTo(64, 4);
    expect(portraitLayout.fontWeight).toBe(800);
    expect(portraitLayout.letterSpacingPx).toBeCloseTo(6, 4);
    expect(portraitLayout.fontFamily).toContain("Noto Serif CJK JP");
    expect(resolveSubtitleCssFontFamily("明朝")).toContain("serif");
    expect(portraitLayout.lines.length).toBeGreaterThanOrEqual(2);
    expect(portraitLayout.lines.some((line) => line.includes("HAPPY"))).toBe(true);

    // 2. ProgramMonitor（ブラウザモード）の描画に fontWeight / letterSpacing / 折り返し行が反映される
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Vertical_Parity_Monitor",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#000000" },
    });
    const timeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue,
    });

    const html = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildStudioStub(project, timeline, {
          monitorAspectId: "vertical_9_16",
          playheadMs: 1500,
          clientMode: "browser",
        }),
      }),
    );

    expect(html).toContain('data-testid="program-monitor-subtitle-cue"');
    expect(html).toContain('data-font-weight="800"');
    expect(html).toContain('data-letter-spacing="6"');
    expect(html).toContain("font-weight:800");
    expect(html).toContain("letter-spacing:");
    expect(html).toContain("HAPPY");

    // 3. SubtitleInspectorTab に「文字の太さ」と「字間」の編集欄が表示される
    const inspectorHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, {
        studio: buildStudioStub(project, timeline, {
          selectedSubtitleCueId: cue.id,
        }),
      }),
    );
    expect(inspectorHtml).toContain("文字の太さ");
    expect(inspectorHtml).toContain("字間");
  });
});
