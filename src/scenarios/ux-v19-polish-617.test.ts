import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  isStudioBlockingModalOpen,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { BAND_DEFAULT_PALETTE, createDefaultFairlightChain } from "../features/audio/audioDspTypes";
import { FairlightRackPanel } from "../features/audio/FairlightRackPanel";
import { SequenceTimebasePopover } from "../features/timeline/SequenceTimebasePopover";
import { TrackMatteStudioModal } from "../features/timeline/TrackMatteStudioModal";
import { trackMatteStoreActions } from "../features/timeline/trackMatteStore";
import { ExportModal } from "../features/topbar/ExportModal";
import { RenderQueuePanel } from "../features/topbar/RenderQueuePanel";
import { createPresetRenderJob } from "../features/topbar/renderQueueEngine";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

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

function compositeHex(fgHex: string, bgHex: string, alpha: number): string {
  const fc = fgHex.replace("#", "");
  const bc = bgHex.replace("#", "");
  const ch = (idx: number) =>
    Math.round(
      Number.parseInt(fc.slice(idx, idx + 2), 16) * alpha +
        Number.parseInt(bc.slice(idx, idx + 2), 16) * (1 - alpha),
    )
      .toString(16)
      .padStart(2, "0");
  return `#${ch(0)}${ch(2)}${ch(4)}`;
}

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

function makeMinimalTimeline(): TimelineSnapshotDto_Serialize {
  return {
    projectId: "proj-617",
    width: 1920,
    height: 1080,
    fps: 30,
    fpsNum: 30,
    fpsDen: 1,
    dropFrameTimecode: false,
    totalDurationMs: 3000,
    activeMixPreset: "full_mix",
    audibleTrackIds: [],
    tracks: [],
    duckingRules: [],
    revision: 1,
  } as unknown as TimelineSnapshotDto_Serialize;
}

function makeMinimalStudio(): StudioStateController {
  return {
    workspace: "timeline",
    activeStudioMode: "timeline",
    project: {
      id: "proj-617",
      name: "V19 Audit Project",
      canvas: { width: 1920, height: 1080, dpi: 72 },
      layers: [],
      selectedLayerId: null,
      canUndo: false,
      canRedo: false,
      isDirty: false,
    },
    timeline: makeMinimalTimeline(),
    playheadMs: 0,
    loadedImages: new Map(),
    exportModalOpen: true,
    setExportModalOpen: () => {},
    setPlayheadMs: () => {},
    selectedLayerId: null,
    selectedClipId: null,
    density: "default",
  } as unknown as StudioStateController;
}

const SCOPED_UI_FILES = [
  "src/features/topbar/ExportModal.tsx",
  "src/features/topbar/RenderQueuePanel.tsx",
  "src/features/timeline/TrackMatteStudioModal.tsx",
  "src/features/timeline/SequenceTimebasePopover.tsx",
  "src/features/timeline/MultiTrackTimeline.tsx",
  "src/features/audio/FairlightRackPanel.tsx",
  "src/features/audio/FairlightMixerConsole.tsx",
  "src/features/scene3d/Scene3DStudioPanel.tsx",
  "src/features/photo/PhotoViewport.tsx",
  "src/features/photo/PhotoOptionBar.tsx",
  "src/features/layers/LayersPanel.tsx",
] as const;

describe("Issue #617: 日常編集・書き出し・型抜き画面の視認性とモーダル開閉統一", () => {
  afterEach(() => {
    trackMatteStoreActions.closeStudioModal();
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  it("TrackMatteStudioModal は背景透過・枠線フォールバックを解消し、背景閉じと共通 Escape スタックへ接続する", () => {
    trackMatteStoreActions.openStudioModal(null);
    const html = renderToStaticMarkup(
      createElement(TrackMatteStudioModal, {
        studio: makeMinimalStudio(),
      }),
    );

    expect(html).toContain('data-testid="track-matte-studio-modal"');
    expect(html).toContain("bg-black/65");
    expect(html).toContain("border-[var(--border-default)]");
    expect(html).not.toContain("var(--bg-overlay)");
    expect(html).not.toContain("var(--border-strong)");

    const src = readRepoFile("src/features/timeline/TrackMatteStudioModal.tsx");
    expect(src).toContain("registerModalEscapeHandler");
    expect(src).toContain("onCloseRef");
    expect(src).toContain("onMouseDown");
    expect(src).toContain("e.target === e.currentTarget");
    expect(src).not.toContain('window.addEventListener("keydown"');
  });

  it("ExportModal は 10px 未満バッジ・低コントラスト無効・レイアウト揺れを含まず、実行中保護付きで開閉統一する", () => {
    const html = renderToStaticMarkup(
      createElement(ExportModal, {
        studio: makeMinimalStudio(),
        initialTarget: "queue",
      }),
    );

    expect(html).toContain('data-testid="export-modal"');
    expect(html).toContain('data-testid="render-queue-clear-completed-btn"');
    expect(html).toContain('data-testid="render-queue-start-btn"');
    expect(html).toContain("disabled:opacity-100");
    expect(html).toContain("disabled:text-[var(--select-fg-disabled)]");
    expect(html).toContain("disabled:bg-[var(--select-bg-disabled)]");
    expect(html).not.toMatch(/text-\[(?:[789](?:\.\d+)?px)\]/);

    const src = readRepoFile("src/features/topbar/ExportModal.tsx");
    expect(src).toContain("registerModalEscapeHandler");
    expect(src).toContain("isExportRunningRef");
    expect(src).toContain("onCloseRef");
    expect(src).toContain("if (isExportRunningRef.current) return;");
    expect(src).toContain("e.target === e.currentTarget && !isExportRunningRef.current");
  });

  it("RenderQueuePanel のジョブ行・一括命名バーが 10px 以上で高コントラスト無効状態を使う", () => {
    const job = createPresetRenderJob({
      presetId: "youtube_1080p",
      projectId: "proj-617",
      baseFileName: "demo",
      durationMs: 10000,
    });
    const html = renderToStaticMarkup(
      createElement(RenderQueuePanel, {
        jobs: [job],
        projectId: "proj-617",
        baseFileName: "demo",
        durationMs: 10000,
        isRunning: false,
        onChangeJobs: () => {},
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );

    expect(html).toContain('data-testid="render-queue-panel"');
    expect(html).toContain("待機中");
    expect(html).toContain("複製");
    expect(html).toContain("disabled:opacity-100");
    expect(html).not.toMatch(/text-\[(?:[789](?:\.\d+)?px)\]/);
    expect(html).not.toMatch(/disabled:opacity-(?:25|30|35|40|45|50|55|60)/);
  });

  it("SequenceTimebasePopover はモーダルより背面 (z-[45]) に描画され、上層モーダル表示中は外クリック無視・Escape スタック参加する", () => {
    const html = renderToStaticMarkup(
      createElement(SequenceTimebasePopover, {
        timeline: makeMinimalTimeline(),
        defaultOpen: true,
      }),
    );

    expect(html).toContain('data-testid="sequence-timebase-popover"');
    expect(html).toContain("z-[45]");
    expect(html).not.toContain("z-[120]");
    expect(html).not.toMatch(/text-\[(?:[789](?:\.\d+)?px)\]/);

    const src = readRepoFile("src/features/timeline/SequenceTimebasePopover.tsx");
    expect(src).toContain("registerModalEscapeHandler");
    expect(src).toContain("onCloseRef");
    expect(src).toContain('document.querySelector(\'[role="dialog"][aria-modal="true"]\')');
    expect(src).not.toContain('window.addEventListener("keydown"');
  });

  it("FairlightRackPanel の選択中 EQ バンド見出しは通常・全体バイパス双方で二重減光せず 4.5:1 以上を保つ", () => {
    for (const bypassed of [false, true]) {
      const chain = createDefaultFairlightChain();
      chain.enabled = !bypassed;
      const html = renderToStaticMarkup(
        createElement(FairlightRackPanel, {
          targetLabel: "マスターバス (Master Bus)",
          chain,
        }),
      );

      expect(html).toContain('data-testid="fairlight-rack-undo-btn"');
      expect(html).toContain('data-testid="fairlight-dsp-paste-btn"');
      expect(html).toContain('data-testid="fairlight-custom-preset-apply-btn"');
      expect(html).toContain("disabled:opacity-100");
      expect(html).toContain("disabled:text-[var(--select-fg-disabled)]");

      const headerMatch = html.match(/バンド \d+（[A-Z-]+）/);
      expect(headerMatch).not.toBeNull();
      const headerIdx = html.indexOf(headerMatch?.[0] ?? "");
      const headerSnippet = html.slice(Math.max(0, headerIdx - 260), headerIdx + 40);
      for (const hex of BAND_DEFAULT_PALETTE) {
        expect(headerSnippet.toLowerCase()).not.toContain(`style="color:${hex.toLowerCase()}"`);
      }
      expect(headerSnippet).toContain("text-[var(--text-primary)]");
      expect(headerSnippet).toContain("rounded-full");

      if (bypassed) {
        // 全体バイパス時に内側へさらに opacity-80 が二重適用されないこと
        const bandGridStart = html.lastIndexOf('class="grid grid-cols-1 gap-2 p-2', headerIdx);
        expect(bandGridStart).toBeGreaterThan(-1);
        const bandGridTag = html.slice(bandGridStart, bandGridStart + 100);
        expect(bandGridTag).not.toContain("opacity-80");
      }
    }

    const src = readRepoFile("src/features/audio/FairlightRackPanel.tsx");
    expect(src).toContain('!chainBypassed && eqBypassed ? "opacity-80" : ""');
  });

  it("全対象 11 ファイルに低透過無効クラス・disabled:border ずれ・非除外の極小文字が残らない", () => {
    const allowedSmallLine = (rel: string, line: string): boolean => {
      if (rel === "src/features/photo/PhotoViewport.tsx") {
        return line.includes("h-[18px] w-[18px]") || line.includes("photo-ruler");
      }
      if (rel === "src/features/timeline/MultiTrackTimeline.tsx") {
        return line.includes("h-[7px]");
      }
      if (rel === "src/features/audio/FairlightRackPanel.tsx") {
        // 狭幅 w-7 内 GR メーター数値のみ除外
        return line.includes("font-timecode text-[8px]");
      }
      if (rel === "src/features/audio/FairlightMixerConsole.tsx") {
        // 狭幅メーター目盛り（L/R・フェーダー目盛り・PK/LUFS）のみ除外
        return (
          line.includes("justify-between px-[1px] text-[8px]") ||
          line.includes("w-[18px] select-none font-timecode text-[8px]") ||
          line.includes("font-timecode text-[8px] text-[var(--text-muted)]")
        );
      }
      return false;
    };

    const violations: string[] = [];
    for (const rel of SCOPED_UI_FILES) {
      const lines = readRepoFile(rel).split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/disabled:opacity-(?:25|30|35|40|45|50|55|60)\b/.test(line)) {
          violations.push(`${rel}:${idx + 1} low-opacity disabled`);
        }
        if (/\bdisabled:border\s/.test(line)) {
          violations.push(`${rel}:${idx + 1} layout-shifting disabled:border`);
        }
        if (/\btext-\[(?:8|8\.5|9|9\.5)px\]/.test(line) && !allowedSmallLine(rel, line)) {
          violations.push(`${rel}:${idx + 1} sub-10px non-excluded text: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it("実装から抽出した配色トークン（無効ボタン・EQ 見出し・全体バイパス・写真吸着見出し）が Dark / Light 双方で 4.5:1 以上を満たす", () => {
    const themeCss = readRepoFile("src/styles/theme.css");
    const photoSrc = readRepoFile("src/features/photo/PhotoViewport.tsx");

    // PhotoViewport.tsx の実装クラスから全バッジ配色（ガイド削除 #b91c1c・スマート吸着 #a21caf・ガイド #0ea5e9）を抽出して検査
    const whiteBadgeMatches = Array.from(
      photoSrc.matchAll(/bg-\[(#[0-9a-fA-F]{6})\][^"]*text-(white|\[#[0-9a-fA-F]{6}\])/g),
    );
    expect(whiteBadgeMatches.length).toBeGreaterThanOrEqual(6);
    const seenBgs = new Set<string>();
    for (const m of whiteBadgeMatches) {
      const bg = m[1].toLowerCase();
      const fg = m[2] === "white" ? "#ffffff" : m[2].slice(1, -1);
      seenBgs.add(bg);
      expect(contrastRatioHex(fg, bg), `PhotoViewport badge ${fg} on ${bg}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
    expect(seenBgs.has("#b91c1c")).toBe(true);
    expect(seenBgs.has("#a21caf")).toBe(true);
    expect(seenBgs.has("#0ea5e9")).toBe(true);

    const darkBlock = /:root\s*\{([\s\S]*?)\n\}/;
    const lightBlock = /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/;

    for (const [name, re] of [
      ["Dark", darkBlock],
      ["Light", lightBlock],
    ] as const) {
      const textPrimary = parseHexToken(themeCss, re, "--text-primary");
      const bgPanel = parseHexToken(themeCss, re, "--bg-panel");
      const disabledFg = parseHexToken(themeCss, re, "--select-fg-disabled");
      const disabledBg = parseHexToken(themeCss, re, "--select-bg-disabled");

      expect(
        contrastRatioHex(disabledFg, disabledBg),
        `${name} disabled button`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatioHex(textPrimary, bgPanel),
        `${name} EQ band header`,
      ).toBeGreaterThanOrEqual(4.5);
      const eqBypassFg = compositeHex(textPrimary, bgPanel, 0.8);
      expect(
        contrastRatioHex(eqBypassFg, bgPanel),
        `${name} EQ-only bypass header`,
      ).toBeGreaterThanOrEqual(4.5);
      const chainBypassFg = compositeHex(textPrimary, bgPanel, 0.65);
      expect(
        contrastRatioHex(chainBypassFg, bgPanel),
        `${name} chain bypass header`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("registerModalEscapeHandler の後入れ先出しスタックと isStudioBlockingModalOpen が正しく連動する", () => {
    const calls: string[] = [];
    const unregisterLower = registerModalEscapeHandler(() => calls.push("lower"));
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(true);

    const unregisterUpper = registerModalEscapeHandler(() => calls.push("upper"));
    expect(invokeTopModalEscapeHandler()).toBe(true);
    expect(calls).toEqual(["upper"]);

    unregisterUpper();
    expect(invokeTopModalEscapeHandler()).toBe(true);
    expect(calls).toEqual(["upper", "lower"]);

    unregisterLower();
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);
  });
});
