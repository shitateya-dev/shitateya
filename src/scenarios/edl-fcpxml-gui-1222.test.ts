import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { CompoundSequenceBar } from "../features/timeline/CompoundSequenceBar";
import {
  compoundSequenceStoreActions,
  createProjectSequencesState,
  resetCompoundSequenceState,
} from "../features/timeline/compoundSequenceStore";
import { TimelineInterchangeModal } from "../features/timeline/TimelineInterchangeModal";
import {
  analyzeInterchangeImport,
  buildDiagnosticsReportCsv,
  buildDiagnosticsReportJson,
  buildDiagnosticsReportMarkdown,
  exportTimelineInterchangeLocal,
  importTimelineInterchangeLocal,
  isIpcCompatibleExport,
  MAX_INTERCHANGE_BYTES,
  neutralizeCsvFormulaCell,
  parseTimecodeToFrameStrict,
  sanitizeDownloadFilename,
  sanitizePublicPathText,
} from "../features/timeline/timelineInterchangeEngine";
import {
  BUILTIN_INTERCHANGE_PRESETS,
  INTERCHANGE_STORAGE_KEY_PREFIX,
  MAX_CUSTOM_INTERCHANGE_PRESETS,
  MAX_INTERCHANGE_HISTORY_ENTRIES,
  MAX_INTERCHANGE_UNDO_DEPTH,
  timelineInterchangeStoreActions,
} from "../features/timeline/timelineInterchangeStore";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

function buildRichTimeline(
  projectId = "proj_a",
  fps = 30,
  fpsNum = 30,
  fpsDen = 1,
  df = false,
): TimelineSnapshotDto_Serialize {
  return {
    projectId,
    width: 1920,
    height: 1080,
    fps,
    fpsNum,
    fpsDen,
    dropFrameTimecode: df,
    totalDurationMs: 12000,
    activeMixPreset: "full_mix",
    audibleTrackIds: ["v1", "v2", "a1"],
    duckingRules: [],
    revision: 1,
    tracks: [
      {
        id: "v1",
        name: "V1 メイン映像",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [
          {
            id: "c1",
            name: "Cut01_Open",
            sourcePath: "/Users/alice/Media/cut01.mp4",
            startMs: 0,
            durationMs: 4000,
            sourceInMs: 500,
            startFrame: 0,
            durationFrames: 120,
            sourceInFrame: 15,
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
          },
          {
            id: "c2",
            name: "Cut02_Action",
            sourcePath: "shitateya://assets/cut02.mov",
            startMs: 4000,
            durationMs: 5000,
            sourceInMs: 0,
            startFrame: 120,
            durationFrames: 150,
            sourceInFrame: 0,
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
            transitionIn: { kind: "cross_dissolve", durationMs: 600 },
            keyframes: [],
            effects: [
              {
                id: "fx_spd",
                kind: "speed",
                enabled: true,
                intensity: 1.5,
                secondary: null,
                colorHex: null,
              },
              {
                id: "fx_glow",
                kind: "glow",
                enabled: true,
                intensity: 0.4,
                secondary: null,
                colorHex: "#ffffff",
              },
            ],
            volumeDb: 0,
            muted: false,
          },
        ],
        subtitleCues: [],
      },
      {
        id: "v2",
        name: "V2 オーバーレイ",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [
          {
            id: "c3",
            name: "Overlay_Title",
            sourcePath: "overlays/title.png",
            startMs: 2000,
            durationMs: 3000,
            sourceInMs: 0,
            startFrame: 60,
            durationFrames: 90,
            sourceInFrame: 0,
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
          },
        ],
        subtitleCues: [],
      },
      {
        id: "a1",
        name: "A1 BGM",
        kind: "audio_bgm",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: -3,
        clips: [
          {
            id: "ca1",
            name: "BGM_Main",
            sourcePath: "audio/bgm_main.wav",
            startMs: 0,
            durationMs: 12000,
            sourceInMs: 0,
            startFrame: 0,
            durationFrames: 360,
            sourceInFrame: 0,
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
            volumeDb: -3,
            muted: false,
          },
        ],
        subtitleCues: [],
      },
      {
        id: "s1",
        name: "S1 字幕",
        kind: "subtitle",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [],
        subtitleCues: [
          {
            id: "sub1",
            startMs: 0,
            endMs: 1000,
            text: "こんにちは",
            style: {
              fontFamily: "Sans",
              fontSize: 42,
              fontWeight: 700,
              colorHex: "#ffffff",
              outlineColorHex: "#000000",
              outlineWidth: 2,
              backgroundHex: "#000000",
              backgroundOpacity: 0.45,
              position: "bottom",
              offsetX: 0,
              offsetY: 0,
              letterSpacing: 0,
              animation: "none",
            },
          },
        ],
      },
    ],
    markers: [
      { id: "m1", timeMs: 1000, label: "オープニング", colorHex: "#38bdf8", kind: "section" },
      { id: "m2", timeMs: 4000, label: "転換点", colorHex: "#f59e0b", kind: "manual" },
    ],
    speedRamps: [
      {
        clipId: "c2",
        segments: [
          { startMs: 0, endMs: 2500, speed: 1.0 },
          { startMs: 2500, endMs: 5000, speed: 2.0 },
        ],
      },
    ],
  };
}

function buildEmptyTimeline(
  projectId = "proj_b",
  fps = 30,
  fpsNum = 30,
  fpsDen = 1,
  df = false,
): TimelineSnapshotDto_Serialize {
  return {
    projectId,
    width: 1920,
    height: 1080,
    fps,
    fpsNum,
    fpsDen,
    dropFrameTimecode: df,
    totalDurationMs: 0,
    activeMixPreset: "full_mix",
    audibleTrackIds: ["v1"],
    duckingRules: [],
    revision: 1,
    tracks: [
      {
        id: "v1",
        name: "V1 メイン映像",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [],
        subtitleCues: [],
      },
    ],
    markers: [],
  };
}

describe("Issue #1222 Part 2: EDL CMX 3600 & FCPXML 1.11 往復交換 GUI スタジオ", () => {
  beforeEach(() => {
    timelineInterchangeStoreActions.resetAllForTests();
    resetCompoundSequenceState();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("S1: シーケンスバーに交換スタジオ起動ボタンが表示され、モーダルは dialog/aria-modal を備える", () => {
    const tl = buildRichTimeline();
    const seqState = createProjectSequencesState({ projectId: tl.projectId, initialTimeline: tl });
    const barHtml = renderToStaticMarkup(
      createElement(CompoundSequenceBar, {
        state: seqState,
        onOpenTimelineInterchange: () => {},
      }),
    );
    expect(barHtml).toContain('data-testid="open-timeline-interchange-btn"');
    expect(barHtml).toContain("EDL/FCPXML 交換");

    const modalHtml = renderToStaticMarkup(
      createElement(TimelineInterchangeModal, {
        open: true,
        onClose: () => {},
        timeline: tl,
        projectTitle: "テスト作品",
      }),
    );
    expect(modalHtml).toContain('role="dialog"');
    expect(modalHtml).toContain('aria-modal="true"');
    expect(modalHtml).toContain('data-testid="interchange-export-parity-badge"');
    expect(modalHtml).toContain("EDL / FCPXML 往復交換スタジオ");
  });

  it("S2/S3: CMX 3600 EDL と FCPXML 1.11 を決定論的に生成し、別作品 A→B 往復で一致復元する", () => {
    const projA = buildRichTimeline("proj_a");
    const projB = buildEmptyTimeline("proj_b");

    // EDL roundtrip A -> B
    const edlCfg = {
      format: "edl" as const,
      title: "ProjectA_Master",
      includeAudio: true,
      includeMarkers: true,
      startTimecodeFrame: 0,
      filename: "proj_a.edl",
    };
    expect(isIpcCompatibleExport(projA, edlCfg)).toBe(true);
    const edlOut = exportTimelineInterchangeLocal(projA, edlCfg);
    expect(edlOut.mode).toBe("ipc-compatible");
    expect(edlOut.summary.clipCount).toBe(4);
    expect(edlOut.summary.markerCount).toBe(2);
    expect(edlOut.summary.transitionCount).toBe(1);
    expect(edlOut.summary.warnings.some((w) => w.includes("字幕"))).toBe(true);
    expect(edlOut.summary.warnings.some((w) => w.includes("複数映像トラック"))).toBe(true);
    expect(edlOut.content).toContain("TITLE: ProjectA_Master");
    expect(edlOut.content).toContain("M2 ");
    expect(edlOut.content).toContain("* SHITATEYA_MARKER:");

    const edlImported = importTimelineInterchangeLocal(projB, {
      format: "edl",
      content: edlOut.content,
      replaceExisting: true,
    });
    expect(edlImported.isNoOp).toBe(false);
    expect(edlImported.timeline.projectId).toBe("proj_b");
    expect(edlImported.summary.clipCount).toBe(4);
    expect(edlImported.summary.markerCount).toBe(2);
    expect(edlImported.summary.transitionCount).toBe(1);
    const v1ClipsEdl = edlImported.timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1ClipsEdl.map((c) => c.name)).toEqual(["Cut01_Open", "Cut02_Action"]);
    expect(v1ClipsEdl[1].transitionIn?.kind).toBe("cross_dissolve");
    expect(edlImported.timeline.speedRamps?.length).toBe(1);

    // FCPXML 1.11 roundtrip A -> B (DTD-free)
    const fcpOut = exportTimelineInterchangeLocal(projA, {
      ...edlCfg,
      format: "fcpxml",
      filename: "proj_a.fcpxml",
    });
    expect(fcpOut.content).toContain('<fcpxml version="1.11">');
    expect(fcpOut.content).not.toMatch(/<!DOCTYPE/i);

    const fcpImported = importTimelineInterchangeLocal(projB, {
      format: "fcpxml",
      content: fcpOut.content,
      replaceExisting: true,
    });
    expect(fcpImported.summary.clipCount).toBe(4);
    expect(fcpImported.summary.markerCount).toBe(2);
    const v1ClipsFcp = fcpImported.timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1ClipsFcp.map((c) => c.name)).toEqual(["Cut01_Open", "Cut02_Action"]);
    expect(v1ClipsFcp[1].transitionIn?.durationMs).toBe(600);

    // Local override mode detection (track filter or FPS override)
    const overrideOut = exportTimelineInterchangeLocal(projA, {
      ...edlCfg,
      targetTrackIds: ["v1"],
      fpsNumOverride: 30_000,
      fpsDenOverride: 1_001,
      dropFrameOverride: true,
    });
    expect(overrideOut.mode).toBe("local-override");
    expect(overrideOut.content).toContain("FCM: DROP FRAME");
    expect(overrideOut.summary.clipCount).toBe(2);
  });

  it("S4: 追記の FPS 不一致拒否・0 件 no-op・差分判定・未解決素材検出・ブラウザ Undo 復元", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Interchange Demo",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#000000" },
    });
    const baseTl = await client.getTimeline(project.id);
    const sourceTl = buildRichTimeline(project.id);
    const fcpOut = exportTimelineInterchangeLocal(sourceTl, {
      format: "fcpxml",
      title: "Demo",
      includeAudio: true,
      includeMarkers: true,
      startTimecodeFrame: 0,
      filename: "demo.fcpxml",
    });

    // Offline asset detection & append diff (removedClipCount === 0)
    const analysis = analyzeInterchangeImport({
      currentTimeline: baseTl,
      mediaSourcePaths: ["shitateya://assets/cut02.mov"],
      format: "fcpxml",
      content: fcpOut.content,
      mode: "append",
    });
    expect(analysis.ok).toBe(true);
    if (analysis.ok) {
      expect(analysis.diff.removedClipCount).toBe(0);
      expect(analysis.diff.addedClipCount).toBe(4);
      expect(analysis.offlineAssets.some((a) => a.normalizedLabel.includes("cut01.mp4"))).toBe(
        true,
      );
      expect(analysis.offlineAssets.some((a) => a.normalizedLabel.includes("cut02.mov"))).toBe(
        false,
      );
    }

    // 0-count empty no-op detection
    const emptyEdl =
      "TITLE: Empty\nFCM: NON-DROP FRAME\n* SHITATEYA_FPS: 30/1\n* SHITATEYA_TRACK: v1|V1|video\n";
    const emptyRes = importTimelineInterchangeLocal(baseTl, {
      format: "edl",
      content: emptyEdl,
      replaceExisting: false,
    });
    expect(emptyRes.isNoOp).toBe(true);

    // Append FPS mismatch blocked
    const mismatchEdl = "TITLE: Mismatch\nFCM: NON-DROP FRAME\n* SHITATEYA_FPS: 24000/1001\n";
    expect(() =>
      importTimelineInterchangeLocal(baseTl, {
        format: "edl",
        content: mismatchEdl,
        replaceExisting: false,
      }),
    ).toThrow(/フレームレート/);

    // Browser client import + native Undo restores original timeline
    const imported = await client.importTimelineInterchange?.({
      projectId: project.id,
      format: "fcpxml",
      content: fcpOut.content,
      replaceExisting: true,
    });
    expect(imported?.summary.clipCount).toBe(4);
    const afterImport = await client.getTimeline(project.id);
    expect(afterImport.tracks.flatMap((t) => t.clips).length).toBe(4);

    await client.undoProject(project.id);
    const afterUndo = await client.getTimeline(project.id);
    expect(afterUndo.tracks.flatMap((t) => t.clips).length).toBe(0);

    // New sequence creation via compoundSequenceStore
    compoundSequenceStoreActions.initFromTimeline(baseTl);
    const createdSeq = compoundSequenceStoreActions.createSequence({
      name: "Imported Seq",
      presetId: "landscape_16_9",
      tracks: imported?.timeline.tracks,
      activate: true,
    });
    expect(createdSeq.tracks.flatMap((t) => t.clips).length).toBe(4);
  });

  it("S5: 4 MiB 上限・XXE/DTD/stylesheet・version 不一致・DF 欠番・危険 URI・破損 % エスケープを拒否する", () => {
    const tl = buildEmptyTimeline();
    const checkErr = (format: "edl" | "fcpxml", content: string, pattern: RegExp) => {
      const res = analyzeInterchangeImport({
        currentTimeline: tl,
        mediaSourcePaths: [],
        format,
        content,
        mode: "replace",
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(pattern);
    };

    // 4 MiB overflow
    checkErr("edl", "A".repeat(MAX_INTERCHANGE_BYTES + 16), /4 MiB|上限/);
    // Format mismatch
    checkErr("edl", '<?xml version="1.0"?><fcpxml version="1.11"/>', /FCPXML/);
    checkErr("fcpxml", "TITLE: Test\nFCM: NON-DROP FRAME\n", /XML 形式ではありません/);
    // XXE / DTD / xml-stylesheet
    checkErr(
      "fcpxml",
      '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><fcpxml version="1.11"/>',
      /DTD|ENTITY/,
    );
    checkErr(
      "fcpxml",
      '<?xml-stylesheet type="text/xsl" href="evil.xsl"?><fcpxml version="1.11"/>',
      /xml-stylesheet/,
    );
    // Unsupported FCPXML version
    checkErr("fcpxml", '<fcpxml version="1.9"><resources/><library/></fcpxml>', /1\.11/);
    // Control char / U+2028
    checkErr("edl", "TITLE: Bad\u2028Line\n", /不可視文字|制御文字/);
    // Remote file:// host & unsupported URI scheme
    checkErr(
      "fcpxml",
      '<fcpxml version="1.11"><resources><format id="r1" frameDuration="1/30s" width="1920" height="1080"/><asset id="r2" name="x" src="file://evil-host/share/a.mov"/></resources><library><event name="e"><project name="p"><sequence format="r1"><spine/></sequence></project></event></library></fcpxml>',
      /localhost/,
    );
    checkErr(
      "fcpxml",
      '<fcpxml version="1.11"><resources><format id="r1" frameDuration="1/30s" width="1920" height="1080"/><asset id="r2" name="x" src="javascript:alert(1)"/></resources><library><event name="e"><project name="p"><sequence format="r1"><spine/></sequence></project></event></library></fcpxml>',
      /スキーム/,
    );
    // Path traversal & broken % escape
    checkErr(
      "edl",
      "TITLE: BadPath\nFCM: NON-DROP FRAME\n* SHITATEYA_FPS: 30/1\n001  AX       V     C        00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00\n* SOURCE FILE: ../../etc/passwd\n",
      /パストラバーサル|\.\./,
    );
    checkErr(
      "edl",
      "TITLE: BadPct\nFCM: NON-DROP FRAME\n* SHITATEYA_FPS: 30/1\n001  AX       V     C        00:00:00:00 00:00:01:00 00:00:00:00 00:00:01:00\n* SHITATEYA_CLIP: bad%ZZ|v1|0|30|0|1\n",
      /16 進|エスケープ/,
    );
    // DF skipped-frame timecode rejection
    expect(() =>
      parseTimecodeToFrameStrict("00:01:00;00", { num: 30_000, den: 1_001 }, true),
    ).toThrow(/欠番/);
    expect(
      parseTimecodeToFrameStrict("00:10:00;00", { num: 30_000, den: 1_001 }, true),
    ).toBeGreaterThan(0);
    // Deep XML > 64
    const openDeep = "<a>".repeat(66);
    const closeDeep = "</a>".repeat(66);
    checkErr("fcpxml", openDeep + closeDeep, /深さ/);
    // Invalid startTimecodeFrame
    expect(() =>
      exportTimelineInterchangeLocal(tl, {
        format: "edl",
        title: "BadTC",
        includeAudio: true,
        includeMarkers: true,
        startTimecodeFrame: -1,
        filename: "bad.edl",
      }),
    ).toThrow(/0〜/);
  });

  it("S6/S7: 作品別分離・64件上限・50段設定 Undo/Redo・保存障害ロールバック・BOM/数式防御/パス除去レポート", () => {
    // Mock localStorage
    const storeMap = new Map<string, string>();
    let failWrites = false;
    const mockStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (failWrites) throw new Error("QuotaExceededError");
        storeMap.set(k, v);
      },
      removeItem: (k: string) => {
        storeMap.delete(k);
      },
      clear: () => storeMap.clear(),
      key: (i: number) => Array.from(storeMap.keys())[i] ?? null,
      get length() {
        return storeMap.size;
      },
    };
    vi.stubGlobal("window", { localStorage: mockStorage });

    expect(BUILTIN_INTERCHANGE_PRESETS.length).toBeGreaterThanOrEqual(4);

    // Project isolation + 64 preset cap
    for (let i = 0; i < MAX_CUSTOM_INTERCHANGE_PRESETS; i += 1) {
      const r = timelineInterchangeStoreActions.saveCustomPreset("p1", `Preset ${i + 1}`);
      expect(r.ok).toBe(true);
    }
    const overflow = timelineInterchangeStoreActions.saveCustomPreset("p1", "Overflow 65");
    expect(overflow.ok).toBe(false);
    expect(timelineInterchangeStoreActions.getState("p2").customPresets.length).toBe(0);

    // 50-step Undo cap
    for (let i = 0; i < 60; i += 1) {
      timelineInterchangeStoreActions.updateExportConfig("p2", { title: `Title_${i}` });
    }
    expect(timelineInterchangeStoreActions.getState("p2").past.length).toBe(
      MAX_INTERCHANGE_UNDO_DEPTH,
    );
    expect(timelineInterchangeStoreActions.undoSettings("p2").ok).toBe(true);
    expect(timelineInterchangeStoreActions.getState("p2").exportConfig.title).toBe("Title_58");
    expect(timelineInterchangeStoreActions.redoSettings("p2").ok).toBe(true);
    expect(timelineInterchangeStoreActions.getState("p2").exportConfig.title).toBe("Title_59");

    // Full rollback on storage failure (memory + history + storage)
    const beforeKey = `${INTERCHANGE_STORAGE_KEY_PREFIX}:p2`;
    const beforeRaw = storeMap.get(beforeKey);
    const beforePastLen = timelineInterchangeStoreActions.getState("p2").past.length;
    failWrites = true;
    const failed = timelineInterchangeStoreActions.updateExportConfig("p2", {
      title: "ShouldRollback",
    });
    expect(failed.ok).toBe(false);
    expect(timelineInterchangeStoreActions.getState("p2").exportConfig.title).toBe("Title_59");
    expect(timelineInterchangeStoreActions.getState("p2").past.length).toBe(beforePastLen);
    expect(storeMap.get(beforeKey)).toBe(beforeRaw);
    failWrites = false;

    // History cap (100) + path scrubbing + CSV BOM + formula guard + filename sanitization
    for (let i = 0; i < 110; i += 1) {
      timelineInterchangeStoreActions.appendHistory("p2", {
        action: "export",
        outcome: "ok",
        format: "edl",
        title: "=SUM(A1:A2) /Users/secret/proj.edl",
        modeLabel: "ブラウザ互換出力",
        clipCount: i,
        markerCount: 0,
        transitionCount: 0,
        warningCount: 0,
        summaryText: "file:///C:/Users/bob/secret.mov \\\\srv\\share\\clip.mp4",
      });
    }
    const hist = timelineInterchangeStoreActions.getState("p2").history;
    expect(hist.length).toBe(MAX_INTERCHANGE_HISTORY_ENTRIES);

    const csv = buildDiagnosticsReportCsv({ projectId: "p2", history: hist });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).not.toContain("/Users/secret");
    expect(csv).not.toContain("C:/Users/bob");
    expect(csv).not.toContain("\\\\srv\\share");

    const md = buildDiagnosticsReportMarkdown({ projectId: "p2", history: hist });
    expect(md).not.toContain("/Users/secret");

    const json = buildDiagnosticsReportJson({ projectId: "p2", history: hist });
    expect(json).not.toContain("/Users/secret");

    expect(neutralizeCsvFormulaCell("  +1+1")).toBe(`"'  +1+1"`);
    expect(sanitizePublicPathText("/home/dev/movie.mp4")).toBe("<local>/movie.mp4");
    expect(sanitizePublicPathText("/etc/passwd")).toBe("<local>/passwd");
    expect(sanitizePublicPathText("/private/var/tmp/secret.mov")).toBe("<local>/secret.mov");
    expect(sanitizePublicPathText("C%3A%2FUsers%2Fbob%2Fvideo.mp4")).toBe("<local>/asset");
    expect(sanitizeDownloadFilename("../../evil:name?.edl", ".edl")).toBe("evilname.edl");
  });

  it("監査回帰: Rust Part 1 FCPXML 規約互換・CDATA/インデント/サロゲート/非BMP/59.94 DF/LOC上限/破損復旧/読戻不一致ロールバック", () => {
    const projA = buildRichTimeline("proj_rust");
    const projB = buildEmptyTimeline("proj_rust_b");

    // 1. Rust Part 1 FCPXML metadata format & parent-relative offset (including negative offset!)
    const fcpOut = exportTimelineInterchangeLocal(projA, {
      format: "fcpxml",
      title: "RustParity",
      includeAudio: true,
      includeMarkers: true,
      startTimecodeFrame: 0,
      filename: "rust_parity.fcpxml",
    });
    expect(fcpOut.content).toContain("shitateya_clip:c1|v1|");
    expect(fcpOut.content).toContain("shitateya_marker:1000|section|");
    expect(fcpOut.content).toContain("shitateya_transition:cross_dissolve|600");
    // V1 c1 has sourceInFrame=15 (1/2s), A1 ca1 has startFrame=0 -> relative offset = 15 + (0 - 15) = 0s
    // V2 (trackOrder=1) c3 has startFrame=60 -> lane=1, relative offset = 15 + (60 - 0) = 75 frames = 5/2s
    expect(fcpOut.content).toContain('lane="1" name="Overlay_Title" offset="5/2s"');
    // Multi-point linear timeMap for speed ramp on c2
    expect(fcpOut.content).toContain('interp="linear"');
    expect(fcpOut.content).toContain('time="5/2s" value="5/2s"');

    // Pure FCPXML without shitateya_clip note using negative parent-relative offset resolves cleanly
    const plainRelFcpxml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<fcpxml version="1.11">',
      "  <resources>",
      '    <format id="r1" frameDuration="1/30s" width="1920" height="1080"/>',
      '    <asset id="r2" name="V1Clip" src="v1.mp4" hasVideo="1" hasAudio="0" format="r1"/>',
      '    <asset id="r3" name="A1Lead" src="a1.wav" hasVideo="0" hasAudio="1" format="r1"/>',
      "  </resources>",
      '  <library><event name="E"><project name="P"><sequence format="r1" duration="10s" tcStart="0s" tcFormat="NDF"><spine>',
      '    <asset-clip ref="r2" name="V1Clip" offset="2s" start="1s" duration="4s">',
      '      <asset-clip ref="r3" lane="-1" name="A1Lead" offset="0s" start="0s" duration="3s"/>',
      "    </asset-clip>",
      "  </spine></sequence></project></event></library>",
      "</fcpxml>",
    ].join("\n");
    const relParsed = importTimelineInterchangeLocal(projB, {
      format: "fcpxml",
      content: plainRelFcpxml,
      replaceExisting: true,
    });
    const a1Lead = relParsed.timeline.tracks.find((t) => t.kind === "audio_bgm")?.clips[0];
    // anchor abs=60f (2s), anchor start=30f (1s), child offset=0f -> child abs = 60 + (0 - 30) = 30f (1000ms)
    expect(a1Lead?.startFrame).toBe(30);
    expect(a1Lead?.startMs).toBe(1000);

    // 2. Non-BMP emoji roundtrip via unescapeMetaToken & EDL
    const emojiTl = buildEmptyTimeline("proj_emoji");
    emojiTl.tracks[0].name = "V1 映像🎬";
    emojiTl.tracks[0].clips.push({
      ...projA.tracks[0].clips[0],
      id: "emoji_clip_1",
      name: "Cut🎬Open",
      sourcePath: "clips/emoji_🎬.mp4",
    });
    const emojiEdl = exportTimelineInterchangeLocal(emojiTl, {
      format: "edl",
      title: "EmojiTest🎬",
      includeAudio: true,
      includeMarkers: true,
      startTimecodeFrame: 0,
      filename: "emoji.edl",
    });
    const emojiBack = importTimelineInterchangeLocal(projB, {
      format: "edl",
      content: emojiEdl.content,
      replaceExisting: true,
    });
    expect(emojiBack.timeline.tracks[0].name).toBe("V1 映像🎬");
    expect(emojiBack.timeline.tracks[0].clips[0].name).toBe("Cut🎬Open");

    // 3. CDATA > 4096 rejected & surrogate numeric entity rejected
    const hugeCdata = `<fcpxml version="1.11"><note><![CDATA[${"X".repeat(4200)}]]></note></fcpxml>`;
    expect(
      analyzeInterchangeImport({
        currentTimeline: projB,
        mediaSourcePaths: [],
        format: "fcpxml",
        content: hugeCdata,
        mode: "replace",
      }).ok,
    ).toBe(false);
    const surrogateXml = `<fcpxml version="1.11"><note>&#xD800;</note></fcpxml>`;
    expect(
      analyzeInterchangeImport({
        currentTimeline: projB,
        mediaSourcePaths: [],
        format: "fcpxml",
        content: surrogateXml,
        mode: "replace",
      }).ok,
    ).toBe(false);

    // 4. 350-clip indented FCPXML parses cleanly (formatting whitespace doesn't blow text limit)
    const manyClips: string[] = [];
    for (let i = 0; i < 350; i += 1) {
      manyClips.push(
        `            <asset-clip ref="r2" name="C${i}" offset="${i}s" start="0s" duration="1s"/>`,
      );
    }
    const bigIndentedXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<fcpxml version="1.11">',
      "  <resources>",
      '    <format id="r1" frameDuration="1/30s" width="1920" height="1080"/>',
      '    <asset id="r2" name="C" src="c.mp4" hasVideo="1" hasAudio="0" format="r1"/>',
      "  </resources>",
      '  <library><event name="E"><project name="P"><sequence format="r1" duration="350s" tcStart="0s" tcFormat="NDF"><spine>',
      ...manyClips,
      "  </spine></sequence></project></event></library>",
      "</fcpxml>",
    ].join("\n");
    const bigRes = analyzeInterchangeImport({
      currentTimeline: projB,
      mediaSourcePaths: [],
      format: "fcpxml",
      content: bigIndentedXml,
      mode: "replace",
    });
    expect(bigRes.ok).toBe(true);
    if (bigRes.ok) expect(bigRes.summary.clipCount).toBe(350);

    // 5. Percent-encoded traversal in relative path & shitateya:// rejected, broken %ZZ rejected
    for (const badSrc of [
      "clips/%2e%2e/secret.mov",
      "shitateya://assets/%2e%2e/secret.mov",
      "clips/bad%ZZ.mov",
    ]) {
      const xml = `<fcpxml version="1.11"><resources><format id="r1" frameDuration="1/30s" width="1920" height="1080"/><asset id="r2" name="x" src="${badSrc}"/></resources><library><event name="e"><project name="p"><sequence format="r1"><spine/></sequence></project></event></library></fcpxml>`;
      expect(
        analyzeInterchangeImport({
          currentTimeline: projB,
          mediaSourcePaths: [],
          format: "fcpxml",
          content: xml,
          mode: "replace",
        }).ok,
      ).toBe(false);
    }

    // 6. 59.94 DF skipped frames (00..03) rejected; 00:10:00;00 accepted
    for (const ff of ["00", "01", "02", "03"]) {
      expect(() =>
        parseTimecodeToFrameStrict(`00:01:00;${ff}`, { num: 60_000, den: 1_001 }, true),
      ).toThrow(/欠番/);
    }
    expect(
      parseTimecodeToFrameStrict("00:10:00;00", { num: 60_000, den: 1_001 }, true),
    ).toBeGreaterThan(0);

    // 7. Zero-duration source TC rejected; plain LOC > 10,000 rejected; negative marker timeMs rejected
    expect(
      analyzeInterchangeImport({
        currentTimeline: projB,
        mediaSourcePaths: [],
        format: "edl",
        content:
          "TITLE: ZeroSrc\nFCM: NON-DROP FRAME\n* SHITATEYA_FPS: 30/1\n001  AX       V     C        00:00:05:00 00:00:05:00 00:00:00:00 00:00:01:00\n",
        mode: "replace",
      }).ok,
    ).toBe(false);

    const locLines = ["TITLE: ManyLoc", "FCM: NON-DROP FRAME", "* SHITATEYA_FPS: 30/1"];
    for (let i = 0; i < 10_005; i += 1) {
      locLines.push(`* LOC: 00:00:01:00 CYAN M${i}`);
    }
    expect(
      analyzeInterchangeImport({
        currentTimeline: projB,
        mediaSourcePaths: [],
        format: "edl",
        content: locLines.join("\n"),
        mode: "replace",
      }).ok,
    ).toBe(false);

    const negMarkerXml =
      '<fcpxml version="1.11"><resources><format id="r1" frameDuration="1/30s" width="1920" height="1080"/></resources><library><event name="e"><project name="p"><sequence format="r1"><spine><gap name="Gap" offset="0s" duration="1s" start="0s"><marker start="0s" duration="1/30s" value="Bad" note="shitateya_marker:-5|manual|%2338bdf8|m1||"/></gap></spine></sequence></project></event></library></fcpxml>';
    expect(
      analyzeInterchangeImport({
        currentTimeline: projB,
        mediaSourcePaths: [],
        format: "fcpxml",
        content: negMarkerXml,
        mode: "replace",
      }).ok,
    ).toBe(false);

    // 8. Corrupted localStorage startup recovery & read-back mismatch full rollback
    const backing = new Map<string, string>();
    let corruptNextReadBack = false;
    let sawWrite = false;
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => {
          const val = backing.get(k) ?? null;
          if (corruptNextReadBack && sawWrite && val !== null) {
            corruptNextReadBack = false;
            return `${val}CORRUPT`;
          }
          return val;
        },
        setItem: (k: string, v: string) => {
          if (corruptNextReadBack) sawWrite = true;
          backing.set(k, v);
        },
        removeItem: (k: string) => backing.delete(k),
        clear: () => backing.clear(),
        key: (i: number) => Array.from(backing.keys())[i] ?? null,
        get length() {
          return backing.size;
        },
      },
    });
    backing.set(`${INTERCHANGE_STORAGE_KEY_PREFIX}:corrupt_proj`, "{invalid json");
    timelineInterchangeStoreActions.resetAllForTests();
    const recovered = timelineInterchangeStoreActions.getState("corrupt_proj");
    expect(recovered.recoveredFromCorruption).toBe(true);

    // Valid write then read-back mismatch triggers rollback
    timelineInterchangeStoreActions.updateExportConfig("rb_proj", { title: "GoodTitle" });
    expect(timelineInterchangeStoreActions.getState("rb_proj").exportConfig.title).toBe(
      "GoodTitle",
    );
    const savedGood = backing.get(`${INTERCHANGE_STORAGE_KEY_PREFIX}:rb_proj`);
    corruptNextReadBack = true;
    sawWrite = false;
    const rbRes = timelineInterchangeStoreActions.updateExportConfig("rb_proj", {
      title: "BadReadBack",
    });
    expect(rbRes.ok).toBe(false);
    expect(timelineInterchangeStoreActions.getState("rb_proj").exportConfig.title).toBe(
      "GoodTitle",
    );
    expect(backing.get(`${INTERCHANGE_STORAGE_KEY_PREFIX}:rb_proj`)).toBe(savedGood);
    corruptNextReadBack = false;

    // 9. History tab renders report copy button + mobile compact tab labels
    const histHtml = renderToStaticMarkup(
      createElement(TimelineInterchangeModal, {
        open: true,
        onClose: () => {},
        timeline: projA,
        initialTab: "history",
      }),
    );
    expect(histHtml).toContain('data-testid="copy-report-md-btn"');
    expect(histHtml).toContain("読込・差分");
  });
});
