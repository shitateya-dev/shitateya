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
import { BAND_DEFAULT_PALETTE } from "../features/audio/audioDspTypes";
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

describe("Issue #617: 日常編集・書き出し・型抜き画面の視認性とモーダル開閉統一", () => {
  afterEach(() => {
    trackMatteStoreActions.closeStudioModal();
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  it("TrackMatteStudioModal は未定義 CSS 変数を使わず bg-black/65 と標準枠線で裏画面から分離する", () => {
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
  });

  it("ExportModal のレンダリング出力に 10px 未満のバッジがなく無効ボタンが高コントラスト設計になっている", () => {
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
    expect(html).not.toMatch(/disabled:opacity-(?:25|30|35|40|45|50)/);
  });

  it("SequenceTimebasePopover はモーダルより背面 (z-[45]) に描画され、10px 未満文字を含まない", () => {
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
  });

  it("FairlightRackPanel の選択中 EQ バンド見出しは生パレット色ではなくテーマ追従文字色を使い、無効ボタンは 4.5:1 以上の配色トークンを使う", () => {
    const html = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        targetLabel: "マスターバス (Master Bus)",
      }),
    );

    expect(html).toContain('data-testid="fairlight-rack-undo-btn"');
    expect(html).toContain('data-testid="fairlight-dsp-paste-btn"');
    expect(html).toContain('data-testid="fairlight-custom-preset-apply-btn"');
    expect(html).toContain("disabled:opacity-100");
    expect(html).toContain("disabled:text-[var(--select-fg-disabled)]");

    // 選択中 EQ バンド見出し（バンド 1〜6）がカラー丸印＋ text-[var(--text-primary)] であり、文字自体に生パレット色が当たっていないこと
    const headerMatch = html.match(/バンド \d+（[A-Z-]+）/);
    expect(headerMatch).not.toBeNull();
    const headerIdx = html.indexOf(headerMatch?.[0] ?? "");
    expect(headerIdx).toBeGreaterThan(-1);
    const headerSnippet = html.slice(Math.max(0, headerIdx - 260), headerIdx + 40);
    for (const hex of BAND_DEFAULT_PALETTE) {
      expect(headerSnippet.toLowerCase()).not.toContain(`style="color:${hex.toLowerCase()}"`);
    }
    expect(headerSnippet).toContain("text-[var(--text-primary)]");
    expect(headerSnippet).toContain("rounded-full");
  });

  it("テーマ配色トークン（無効ボタン・EQ 見出し・バイパス時・写真吸着見出し）が Dark / Light 双方で 4.5:1 以上を満たす", () => {
    const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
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
      const bypassedFg = compositeHex(textPrimary, bgPanel, 0.8);
      expect(
        contrastRatioHex(bypassedFg, bgPanel),
        `${name} bypassed EQ header`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // 写真画面のスマート吸着見出し (#a21caf + 白) とスマートガイド見出し (#0ea5e9 + #0b1120)
    expect(contrastRatioHex("#ffffff", "#a21caf")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatioHex("#0b1120", "#0ea5e9")).toBeGreaterThanOrEqual(4.5);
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
