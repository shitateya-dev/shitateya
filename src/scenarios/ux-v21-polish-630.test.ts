import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BoneDeformEvalPanel } from "../features/photo/BoneDeformEvalPanel";
import { BoneDeformEvalStudioModal } from "../features/photo/BoneDeformEvalStudioModal";
import { InbetweenEvalPanel } from "../features/photo/InbetweenEvalPanel";
import { InbetweenEvalStudioModal } from "../features/photo/InbetweenEvalStudioModal";
import { CutReviewComparePanel } from "../features/storyboard/CutReviewComparePanel";
import { LipsyncEvalPanel } from "../features/storyboard/LipsyncEvalPanel";
import { ScriptStoryboardPanel } from "../features/storyboard/ScriptStoryboardPanel";
import { StoryboardAnimaticMonitor } from "../features/storyboard/StoryboardAnimaticMonitor";
import { createDefaultScriptDocument } from "../features/storyboard/scriptStoryboardEngine";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";
import { ColorCurvesPanel } from "../features/timeline/ColorCurvesPanel";
import {
  ColorNodeGraphPanel,
  type ColorNodeLiveStatus,
} from "../features/timeline/ColorNodeGraphPanel";
import { createDefaultColorCurvesSpec } from "../features/timeline/colorCurvesEngine";
import { createDefaultColorNodeGraph } from "../features/timeline/colorNodeGraphEngine";
import { FilmLookPanel } from "../features/timeline/FilmLookPanel";
import { createDefaultFilmLookSpec } from "../features/timeline/filmLookEngine";
import { HslQualifierPanel } from "../features/timeline/HslQualifierPanel";
import { createDefaultHslQualifierConfig } from "../features/timeline/hslQualifierEngine";
import { PowerWindowPanel } from "../features/timeline/PowerWindowPanel";
import { createDefaultPowerWindowConfig } from "../features/timeline/powerWindowEngine";
import { formatSyncSourceLabel } from "../features/topbar/TopBar";

const TARGET_FILES = [
  "src/features/photo/InbetweenEvalStudioModal.tsx",
  "src/features/photo/InbetweenEvalPanel.tsx",
  "src/features/photo/BoneDeformEvalStudioModal.tsx",
  "src/features/photo/BoneDeformEvalPanel.tsx",
  "src/features/topbar/TopBar.tsx",
  "src/features/storyboard/StoryboardWorkspace.tsx",
  "src/features/storyboard/StoryboardAnimaticMonitor.tsx",
  "src/features/storyboard/ScriptStoryboardPanel.tsx",
  "src/features/storyboard/CutReviewComparePanel.tsx",
  "src/features/storyboard/LipsyncEvalPanel.tsx",
  "src/features/timeline/MediaPool.tsx",
  "src/features/timeline/ColorNodeGraphPanel.tsx",
  "src/features/timeline/ColorCurvesPanel.tsx",
  "src/features/timeline/PowerWindowPanel.tsx",
  "src/features/timeline/HslQualifierPanel.tsx",
  "src/features/timeline/FilmLookPanel.tsx",
] as const;

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

function srgbToLinear(value: number): number {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function hexLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatioHex(fgHex: string, bgHex: string): number {
  const l1 = hexLuminance(fgHex);
  const l2 = hexLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function parseHexToken(css: string, blockRe: RegExp, tokenName: string): string {
  const block = css.match(blockRe)?.[1] ?? "";
  const match = block.match(new RegExp(`${tokenName}:\\s*(#[0-9a-fA-F]{6})`));
  if (!match) throw new Error(`Missing token ${tokenName}`);
  return match[1];
}

describe("Issue #630 UX v21 polish scenarios", () => {
  it("シナリオ 1: 比較評価スタジオ 2 モーダルは onCloseRef で Esc スタック順を守り、背景押下時のみ再生停止して閉じる", () => {
    for (const rel of [
      "src/features/photo/InbetweenEvalStudioModal.tsx",
      "src/features/photo/BoneDeformEvalStudioModal.tsx",
    ]) {
      const src = readRepoFile(rel);
      expect(src, `${rel} must stabilize onClose with onCloseRef`).toMatch(/onCloseRef/);
      expect(src, `${rel} must register Escape handler with [open] only`).toMatch(
        /registerModalEscapeHandler[\s\S]{0,220}\},\s*\[open\]\)/,
      );
      expect(src, `${rel} must track backdrop mousedown target`).toMatch(/backdropMouseDownRef/);
      expect(src, `${rel} must guard backdrop click with target === currentTarget`).toMatch(
        /e\.button === 0 && e\.target === e\.currentTarget/,
      );
    }

    const inbetweenHtml = renderToStaticMarkup(
      createElement(InbetweenEvalStudioModal, {
        open: true,
        projectId: "proj-630",
        onClose: () => {},
      }),
    );
    expect(inbetweenHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(inbetweenHtml).not.toContain("disabled:opacity-");

    const boneHtml = renderToStaticMarkup(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-630",
        onClose: () => {},
      }),
    );
    expect(boneHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(boneHtml).not.toContain("disabled:opacity-");
    expect(boneHtml).not.toMatch(/opacity-80|opacity-85/);

    const inbetweenPanelHtml = renderToStaticMarkup(
      createElement(InbetweenEvalPanel, { projectId: "proj-630", disabled: true }),
    );
    expect(inbetweenPanelHtml).not.toContain("disabled:opacity-");
    expect(inbetweenPanelHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(inbetweenPanelHtml).not.toContain("text-[var(--status-danger)]");
    expect(inbetweenPanelHtml).toContain("disabled:bg-[var(--select-bg-disabled)]");
    expect(inbetweenPanelHtml).toContain("disabled:text-[var(--select-fg-disabled)]");
    expect(inbetweenPanelHtml).toContain("enabled:hover:brightness-110");

    const bonePanelHtml = renderToStaticMarkup(
      createElement(BoneDeformEvalPanel, { projectId: "proj-630", disabled: true }),
    );
    expect(bonePanelHtml).not.toContain("disabled:opacity-");
    expect(bonePanelHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(bonePanelHtml).toContain("disabled:bg-[var(--select-bg-disabled)]");
    expect(bonePanelHtml).toContain("disabled:text-[var(--select-fg-disabled)]");
    expect(bonePanelHtml).toContain("enabled:hover:brightness-110");
  });

  it("シナリオ 2: 上部バーから専門略称 (MCP/CLI) を排除し、AI Sync rev. 互換と無効ボタン視認性を保つ", () => {
    const src = readRepoFile("src/features/topbar/TopBar.tsx");
    expect(src).not.toContain("(MCP / CLI)");
    expect(src).not.toContain("MCP / CLI");
    expect(src).toContain("AI Sync rev.");
    expect(src).toContain("外部アシスタント連携のライブ同期状態");
    expect(src).toContain("外部アシスタント連携・ライブ同期");
    // Ensure sync event source goes through friendly label helper rather than raw English jargon
    expect(src).toMatch(/formatSyncSourceLabel\s*\(\s*ev\.source\s*\)/);
    expect(formatSyncSourceLabel("mcp")).toBe("外部アシスタント連携");
    expect(formatSyncSourceLabel("cli")).toBe("外部アシスタント連携");
    expect(formatSyncSourceLabel("agent-bridge")).toBe("外部アシスタント連携");
    expect(formatSyncSourceLabel("scene-presets")).toBe("構図プリセット");
    expect(formatSyncSourceLabel("")).toBe("外部アシスタント");
    expect(formatSyncSourceLabel("MCPツール")).not.toMatch(/\b(?:MCP|CLI)\b/i);
    expect(src).not.toMatch(/disabled:opacity-(?:35|40|45|50)/);
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
  });

  it("シナリオ 3: 絵コンテ各画面で暗いテーマの低コントラスト (text-white/accent-focus) と disabled:opacity を解消する", () => {
    const animaticHtml = renderToStaticMarkup(
      createElement(StoryboardAnimaticMonitor, {
        cuts: [
          {
            cutId: "cut-1",
            cutCode: "C-001",
            title: "冒頭カット",
            durationMs: 3000,
            dialogue: "",
            directionNotes: "",
            cameraNote: "",
            stageDirection: "",
            sketchKind: "establishing",
            artworkLabel: "",
            artworkSrc: "",
            useFinalMedia: false,
            activeVersionId: "v1",
            versions: [],
            annotations: [],
            tags: [],
            audioCue: "",
          },
        ] as unknown as Parameters<typeof StoryboardAnimaticMonitor>[0]["cuts"],
        fps: 30,
        playheadMs: 500,
        isPlaying: false,
        loopPlayback: false,
        onSetPlayheadMs: () => {},
        onTogglePlayback: () => {},
        onSetIsPlaying: () => {},
        onStepCut: () => {},
        onSetLoopPlayback: () => {},
        onSelectCut: () => {},
      }),
    );
    expect(animaticHtml).not.toContain("bg-[var(--accent-focus)] text-white");
    expect(animaticHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);

    const themeCss = readRepoFile("src/styles/theme.css");
    const darkBlock = /:root\s*\{([\s\S]*?)\n\}/;
    const lightBlock = /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/;
    expect(
      contrastRatioHex(
        parseHexToken(themeCss, darkBlock, "--accent-on-solid"),
        parseHexToken(themeCss, darkBlock, "--accent-focus"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatioHex(
        parseHexToken(themeCss, lightBlock, "--select-fg-disabled"),
        parseHexToken(themeCss, lightBlock, "--select-bg-disabled"),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatioHex(
        parseHexToken(themeCss, darkBlock, "--select-fg-disabled"),
        parseHexToken(themeCss, darkBlock, "--select-bg-disabled"),
      ),
    ).toBeGreaterThanOrEqual(4.5);

    for (const rel of [
      "src/features/storyboard/StoryboardWorkspace.tsx",
      "src/features/storyboard/StoryboardAnimaticMonitor.tsx",
      "src/features/storyboard/ScriptStoryboardPanel.tsx",
      "src/features/storyboard/CutReviewComparePanel.tsx",
      "src/features/storyboard/LipsyncEvalPanel.tsx",
    ]) {
      const src = readRepoFile(rel);
      expect(src, `${rel} must not use text-white on accent-focus`).not.toContain(
        "bg-[var(--accent-focus)] text-white",
      );
      expect(src, `${rel} must not use disabled:opacity-*`).not.toMatch(/disabled:opacity-\d+/);
      expect(src, `${rel} must not have <10px text`).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    }

    // Render non-empty storyboard panels with real default fixtures
    const sampleCuts = createDefaultStoryboardCuts();
    const sampleScript = createDefaultScriptDocument();
    const lipsyncHtml = renderToStaticMarkup(
      createElement(LipsyncEvalPanel, { activeCutId: sampleCuts[0]?.cutId ?? null }),
    );
    expect(lipsyncHtml).not.toMatch(/disabled:opacity-\d+/);
    expect(lipsyncHtml).not.toContain("text-[var(--status-danger)]");

    const scriptSrc = readRepoFile("src/features/storyboard/ScriptStoryboardPanel.tsx");
    expect(scriptSrc).not.toContain("border-[var(--status-warn)]/50 bg-[var(--status-warn)]/15");
    expect(scriptSrc).not.toContain(
      "border-[var(--status-danger)]/50 bg-[var(--status-danger)]/15",
    );
    const scriptHtml = renderToStaticMarkup(
      createElement(ScriptStoryboardPanel, {
        scriptDoc: sampleScript,
        cuts: sampleCuts,
        bibleEntries: [],
        onImportScript: () => ({ ok: true, addedScenes: 0, addedBeats: 0 }),
        onReviseScript: () => ({ ok: true, impactedCutIds: [], unchangedCutIds: [] }),
        onAssignBeatsToNewCut: () => {},
        onAssignBeatsToExistingCut: () => {},
        onAcceptCutImpact: () => {},
        onRejectCutImpact: () => {},
        onAcceptAllImpacts: () => {},
        onJumpToCut: () => {},
        onUpdateSceneLink: () => {},
        onNotify: () => {},
      } as unknown as Parameters<typeof ScriptStoryboardPanel>[0]),
    );
    expect(scriptHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(scriptHtml).not.toContain("text-white");

    const reviewHtml = renderToStaticMarkup(
      createElement(CutReviewComparePanel, {
        cuts: sampleCuts,
        selectedCutId: sampleCuts[0]?.cutId ?? null,
        playheadMs: 0,
        fps: 30,
        annotations: [
          {
            annotationId: "ann-1",
            cutId: sampleCuts[0]?.cutId ?? "cut-1",
            localFrameIndex: 15,
            targetVersionId: sampleCuts[0]?.activeVersionId ?? "v1",
            locationPin: { x: 0.4, y: 0.6 },
            assignee: "作画担当",
            instruction: "視線を少し右へ修正",
            status: "open",
            replies: [],
            createdAt: "2026-12-23T00:00:00.000Z",
            updatedAt: "2026-12-23T00:00:00.000Z",
          },
        ],
        sharedReferenceMaster: {
          latestSettingVersionLabel: "設定 v1",
          latestScriptVersionLabel: "脚本 v1",
          updatedAtIso: "2026-12-23T00:00:00.000Z",
        },
        onSelectCut: () => {},
        onSetPlayheadMs: () => {},
        onRegisterCutVersion: () => null,
        onAdoptCutVersion: () => {},
        onRollbackCutVersion: () => {},
        onSetCutVersionStatus: () => {},
        onAddAnnotation: () => null,
        onSetAnnotationStatus: () => {},
        onRemoveAnnotation: () => {},
        onJumpToAnnotation: () => null,
      } as unknown as Parameters<typeof CutReviewComparePanel>[0]),
    );
    expect(reviewHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(reviewHtml).not.toMatch(/disabled:opacity-\d+/);
    expect(reviewHtml).toContain("enabled:hover:brightness-110");
  });

  it("シナリオ 4: 色調整全 5 パネルで親 opacity-55 二重薄化とバイパス警告 amber-200 不可視を解消する", () => {
    const liveStatus: ColorNodeLiveStatus = {
      primaryModified: false,
      hslEnabled: false,
      powerWindowEnabled: false,
      lutActive: false,
    };
    const graphHtml = renderToStaticMarkup(
      createElement(ColorNodeGraphPanel, {
        graph: createDefaultColorNodeGraph(),
        liveStatus,
        disabled: true,
        onSelectNode: () => {},
        onToggleNodeBypass: () => {},
        onResetNode: () => {},
        onAddSerialNode: () => {},
        onRemoveNode: () => {},
        onSetTopology: () => {},
        onApplyTemplate: () => {},
        onUpdateSerialGrade: () => {},
      }),
    );
    const curvesHtml = renderToStaticMarkup(
      createElement(ColorCurvesPanel, {
        spec: { ...createDefaultColorCurvesSpec(), enabled: true },
        disabled: true,
        nodeBypassed: true,
        onChange: () => {},
        onResetAll: () => {},
      }),
    );
    const pwHtml = renderToStaticMarkup(
      createElement(PowerWindowPanel, {
        config: createDefaultPowerWindowConfig(),
        disabled: true,
        onChange: () => {},
        onReset: () => {},
      }),
    );
    const hslHtml = renderToStaticMarkup(
      createElement(HslQualifierPanel, {
        config: createDefaultHslQualifierConfig(),
        disabled: true,
        onChange: () => {},
        onReset: () => {},
      }),
    );
    const filmHtml = renderToStaticMarkup(
      createElement(FilmLookPanel, {
        spec: { ...createDefaultFilmLookSpec(), enabled: true },
        disabled: true,
        nodeBypassed: true,
        onChange: () => {},
        onReset: () => {},
      }),
    );

    for (const [name, html] of [
      ["ColorNodeGraphPanel", graphHtml],
      ["ColorCurvesPanel", curvesHtml],
      ["PowerWindowPanel", pwHtml],
      ["HslQualifierPanel", hslHtml],
      ["FilmLookPanel", filmHtml],
    ] as const) {
      expect(html, `${name} must not apply opacity-55 wrapper`).not.toContain("opacity-55");
      expect(html, `${name} must not use disabled:opacity-*`).not.toMatch(/disabled:opacity-\d+/);
      expect(html, `${name} must not use text-amber-200`).not.toContain("text-amber-200");
      expect(html, `${name} must not contain <10px text`).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    }

    // Ensure borderless segments in ColorNodeGraphPanel (serial/parallel) never get disabled:border (2px shift)
    const graphSrc = readRepoFile("src/features/timeline/ColorNodeGraphPanel.tsx");
    const serialBtn =
      graphSrc.match(/data-testid="color-node-topology-serial"[\s\S]{0,420}/)?.[0] ?? "";
    const parallelBtn =
      graphSrc.match(/data-testid="color-node-topology-parallel"[\s\S]{0,420}/)?.[0] ?? "";
    expect(serialBtn).toBeTruthy();
    expect(parallelBtn).toBeTruthy();
    expect(serialBtn).not.toMatch(/disabled:border(?:\b|-)/);
    expect(parallelBtn).not.toMatch(/disabled:border(?:\b|-)/);
  });

  it("シナリオ 5: メディアプールで極小文字・リンク切れ・text-cyan-200・無効ボタン視認性を解消する", () => {
    const src = readRepoFile("src/features/timeline/MediaPool.tsx");
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(src).not.toContain("text-cyan-200");
    expect(src).not.toContain("text-cyan-300");
    expect(src).not.toMatch(/disabled:opacity-\d+/);
    expect(src).not.toContain("bg-[var(--status-danger)]/15");
    expect(src).not.toContain("bg-[var(--status-danger)]/20");
    expect(src).not.toMatch(/bg-\[#141518\]\/90[^\n]*text-\[var\(--status-danger\)\]/);
  });

  it("全体不変条件: 対象 16 ファイルに Tailwind v4 カスケード地雷が存在しない", () => {
    for (const rel of TARGET_FILES) {
      const src = readRepoFile(rel);
      expect(
        src,
        `${rel} must not combine enabled:border-transparent with hover:border-`,
      ).not.toMatch(
        /enabled:border-transparent[\s\S]{0,120}hover:border-|hover:border-[\s\S]{0,120}enabled:border-transparent/,
      );
    }
  });
});
