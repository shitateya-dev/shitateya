import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { WorldBibleEditor } from "../features/bible/WorldBibleEditor";
import { createWorldBibleEntry } from "../features/bible/worldBibleEngine";
import { SmartFiltersPanel } from "../features/inspector/SmartFiltersPanel";
import { ChromaKeyPanel } from "../features/keying/ChromaKeyPanel";
import {
  addSmartFilter,
  createEmptySmartFilterStack,
  setSmartFilterStackBypass,
} from "../features/photo/smartFilterMath";
import { SeriesAssignmentControls } from "../features/project/SeriesAssignmentControls";
import { SeriesBoardView } from "../features/project/SeriesBoardView";
import { recoveryStoreActions, resetRecoveryStore } from "../features/recovery/recoveryStore";
import { StudioOverlays } from "../features/recovery/StudioOverlays";
import type { DiscoveredProjectFileDto_Serialize, SeriesRecordDto } from "../generated/bindings";

const TARGET_FILES = [
  "src/App.tsx",
  "src/features/bible/BibleVersionPanel.tsx",
  "src/features/bible/ShotCastingBoard.tsx",
  "src/features/bible/WorldBibleSidebar.tsx",
  "src/features/bible/WorldBibleEditor.tsx",
  "src/features/keying/ChromaKeyPanel.tsx",
  "src/features/project/SeriesAssignmentControls.tsx",
  "src/features/project/SeriesBoardView.tsx",
  "src/features/library/SharedAssetLibraryModal.tsx",
  "src/features/photo/CanvasSizeModal.tsx",
  "src/features/photo/SnsBatchExportModal.tsx",
  "src/features/recovery/StudioOverlays.tsx",
  "src/features/topbar/ProjectSettingsModal.tsx",
  "src/features/inspector/LayerTransformEffectsPanel.tsx",
  "src/features/inspector/SmartFiltersPanel.tsx",
  "src/features/presets/SceneCompositionPresetsPanel.tsx",
  "src/features/timeline/ProEditsInspectorTab.tsx",
  "src/features/photo/AlignDistributePopover.tsx",
] as const;

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

type Rgba = [number, number, number, number];

function parseColor(raw: string): Rgba {
  const hex = raw.trim().match(/^#([0-9a-fA-F]{6})$/);
  if (hex) {
    const h = hex[1];
    return [
      Number.parseInt(h.slice(0, 2), 16),
      Number.parseInt(h.slice(2, 4), 16),
      Number.parseInt(h.slice(4, 6), 16),
      1,
    ];
  }
  const rgba = raw
    .trim()
    .match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (rgba) {
    return [
      Number(rgba[1]),
      Number(rgba[2]),
      Number(rgba[3]),
      rgba[4] === undefined ? 1 : Number(rgba[4]),
    ];
  }
  throw new Error(`Unsupported color token value: ${raw}`);
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3];
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
}

function srgbToLinear(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(c: Rgba): number {
  return 0.2126 * srgbToLinear(c[0]) + 0.7152 * srgbToLinear(c[1]) + 0.0722 * srgbToLinear(c[2]);
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  const effFg = composite(fg, bg);
  const l1 = luminance(effFg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function parseToken(css: string, blockRe: RegExp, tokenName: string): Rgba {
  const block = css.match(blockRe)?.[1] ?? "";
  const match = block.match(new RegExp(`${tokenName}:\\s*([^;]+);`));
  if (!match) throw new Error(`Missing token ${tokenName}`);
  return parseColor(match[1]);
}

function extractClassNameBlocks(source: string): Array<{ line: number; value: string }> {
  const blocks: Array<{ line: number; value: string }> = [];
  let idx = 0;
  while (idx < source.length) {
    const start = source.indexOf("className=", idx);
    if (start < 0) break;
    const line = source.slice(0, start).split("\n").length;
    const ch = source[start + "className=".length];
    if (ch === '"') {
      const end = source.indexOf('"', start + "className=".length + 1);
      if (end > start) {
        blocks.push({ line, value: source.slice(start + "className=".length + 1, end) });
        idx = end + 1;
        continue;
      }
    } else if (ch === "{") {
      let depth = 0;
      let end = start + "className=".length;
      while (end < source.length) {
        if (source[end] === "{") depth++;
        else if (source[end] === "}") {
          depth--;
          if (depth === 0) break;
        }
        end++;
      }
      blocks.push({ line, value: source.slice(start + "className=".length + 1, end) });
      idx = end + 1;
      continue;
    }
    idx = start + "className=".length;
  }
  return blocks;
}

describe("Issue #645 UX v24 polish scenarios", () => {
  it("対象 18 ファイルで極小文字・無効減衰・親減衰・固定配色・生 hex・強調/危険 text-white・複数行含む border カスケード地雷が 0 件", () => {
    const violations: string[] = [];

    for (const rel of TARGET_FILES) {
      const src = readRepoFile(rel);
      const lines = src.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const loc = `${rel}:${i + 1}`;
        if (/text-\[(?:[0-9](?:\.[0-9]+)?)px\]/.test(line)) {
          violations.push(`[sub10] ${loc}: ${line.trim()}`);
        }
        if (/disabled:opacity-(?!100\b)\d+/.test(line)) {
          violations.push(`[disabled-opacity] ${loc}: ${line.trim()}`);
        }
        if (
          !line.includes("svg") &&
          !line.includes("Opacity") &&
          /(?<![:\w-])opacity-(?:40|45|50|55|60|65|70|75|80)\b/.test(line)
        ) {
          violations.push(`[parent-opacity] ${loc}: ${line.trim()}`);
        }
        if (
          /bg-\[var\(--accent-focus\)\][^"'\n`]*text-white|text-white[^"'\n`]*bg-\[var\(--accent-focus\)\]/.test(
            line,
          )
        ) {
          violations.push(`[accent-white] ${loc}: ${line.trim()}`);
        }
        if (
          /bg-\[var\(--status-danger\)\][^"'\n`]*text-white|text-white[^"'\n`]*bg-\[var\(--status-danger\)\]/.test(
            line,
          )
        ) {
          violations.push(`[danger-white] ${loc}: ${line.trim()}`);
        }
        if (
          /bg-\[var\(--accent-tint\)\][^"'\n`]*text-\[var\(--accent-focus\)\]|text-\[var\(--accent-focus\)\][^"'\n`]*bg-\[var\(--accent-tint\)\]/.test(
            line,
          )
        ) {
          violations.push(`[accent-tint-focus] ${loc}: ${line.trim()}`);
        }
        if (/(?:hover:)?text-\[var\(--status-danger\)\]/.test(line)) {
          violations.push(`[status-danger-fg] ${loc}: ${line.trim()}`);
        }
        if (line.includes("enabled:border-transparent")) {
          violations.push(`[enabled-border-transparent] ${loc}: ${line.trim()}`);
        }
        if (/(?<!enabled:)hover:brightness-/.test(line)) {
          violations.push(`[unscoped-hover-brightness] ${loc}: ${line.trim()}`);
        }
        if (line.includes("accent-on-solid") && line.includes("tone-blue-bg-hover")) {
          violations.push(`[accent-on-solid-hover-tint] ${loc}: ${line.trim()}`);
        }
        if (/(?:text|bg|border)-\[#/.test(line)) {
          violations.push(`[raw-hex] ${loc}: ${line.trim()}`);
        }
        if (
          /\b(?:hover:|enabled:|disabled:|focus:)?(?:text|bg|border)-(?:amber|cyan|emerald|rose|red|green|blue|sky|indigo|violet|purple|pink|orange|yellow|teal|lime)-(?:100|200|300|400|500|600|700)\b/.test(
            line,
          )
        ) {
          violations.push(`[hardcoded-palette] ${loc}: ${line.trim()}`);
        }
      }

      // Check full multiline className blocks for unreserved base `border`
      // (skip purely decorative `rounded-full` pills and `h-2.5 w-2.5` anchor dots with no `disabled:` style)
      for (const blk of extractClassNameBlocks(src)) {
        const hasDisabledStyle =
          blk.value.includes("disabled:border-[var(--select-border-disabled)]") ||
          blk.value.includes("disabled:bg-[var(--select-bg-disabled)]");
        const isSolidButton =
          (blk.value.includes("bg-[var(--accent-focus)]") ||
            blk.value.includes("bg-[var(--status-danger)]")) &&
          !blk.value.includes("rounded-full") &&
          !blk.value.includes("h-2.5 w-2.5");
        const needsBorder = hasDisabledStyle || isSolidButton;
        if (needsBorder && !/(?<![\w:-])border(?![\w:-])/.test(blk.value)) {
          violations.push(
            `[unreserved-border] ${rel}:${blk.line}: ${blk.value.replace(/\s+/g, " ").slice(0, 120)}`,
          );
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("シナリオ 2: 対象モーダル 5 件の背景クリックガード・CanvasSizeModal 統合・unsaved-guard 非閉じ・整列 IME/二重閉じガード", () => {
    // CanvasSizeModal must NOT have an inner fixed inset-0 backdrop button hijacking clicks
    const canvasSizeSrc = readRepoFile("src/features/photo/CanvasSizeModal.tsx");
    expect(canvasSizeSrc).not.toContain('aria-label="背景をクリックして閉じる"');
    expect(canvasSizeSrc).toMatch(
      /backdropMouseDownRef\.current =\s*event\.button === 0 && event\.target === event\.currentTarget && !busy/,
    );
    expect(canvasSizeSrc).toMatch(
      /onMouseUp=\{\(event\) => \{\s*const startedOnBackdrop = backdropMouseDownRef\.current;\s*backdropMouseDownRef\.current = false;/,
    );

    for (const [rel, flag] of [
      ["src/features/library/SharedAssetLibraryModal.tsx", "!state.mutating"],
      ["src/features/photo/SnsBatchExportModal.tsx", "!exporting"],
      ["src/features/topbar/ProjectSettingsModal.tsx", "!busy"],
    ] as const) {
      const src = readRepoFile(rel);
      expect(
        src,
        `${rel} must guard mousedown with button === 0 & target === currentTarget`,
      ).toMatch(
        new RegExp(
          `backdropMouseDownRef\\.current =\\s*event\\.button === 0 && event\\.target === event\\.currentTarget && ${flag.replace(".", "\\.")}`,
        ),
      );
      expect(src, `${rel} must reset ref and re-check busy flag in onMouseUp`).toMatch(
        new RegExp(
          `onMouseUp=\\{\\(event\\) => \\{[\\s\\S]{0,260}backdropMouseDownRef\\.current = false;[\\s\\S]{0,260}event\\.button === 0 &&[\\s\\S]{0,160}event\\.target === event\\.currentTarget &&[\\s\\S]{0,160}${flag.replace(".", "\\.")}`,
        ),
      );
    }

    // StudioOverlays: shortcuts-help-modal uses ref+onMouseUp with button === 0 & target === currentTarget;
    // unsaved-guard-modal stays unclosable by backdrop click
    const overlaysSrc = readRepoFile("src/features/recovery/StudioOverlays.tsx");
    const shortcutsStart = overlaysSrc.indexOf('data-testid="shortcuts-help-modal"');
    const shortcutsEnd = overlaysSrc.indexOf('className="flex max-h-[85vh]', shortcutsStart);
    expect(shortcutsStart).toBeGreaterThanOrEqual(0);
    expect(shortcutsEnd).toBeGreaterThan(shortcutsStart);
    const shortcutsBlock = overlaysSrc.slice(shortcutsStart, shortcutsEnd);
    expect(shortcutsBlock).toMatch(
      /onMouseDown=\{\(event\) => \{\s*shortcutsBackdropMouseDownRef\.current =\s*event\.button === 0 && event\.target === event\.currentTarget;/,
    );
    expect(shortcutsBlock).toMatch(
      /onMouseUp=\{\(event\) => \{\s*const startedOnBackdrop = shortcutsBackdropMouseDownRef\.current;\s*shortcutsBackdropMouseDownRef\.current = false;\s*if \(startedOnBackdrop && event\.button === 0 && event\.target === event\.currentTarget\)/,
    );
    const unsavedBlock = overlaysSrc.match(/data-testid="unsaved-guard-modal"[\s\S]{0,400}>/)?.[0];
    expect(unsavedBlock).toBeTruthy();
    expect(unsavedBlock).not.toContain("onMouseDown");
    expect(unsavedBlock).not.toContain("onMouseUp");
    expect(unsavedBlock).not.toContain("onClick");

    // AlignDistributePopover: IME & modal double-close guards
    const alignSrc = readRepoFile("src/features/photo/AlignDistributePopover.tsx");
    expect(alignSrc).toContain(
      "event.isComposing || event.keyCode === 229 || event.defaultPrevented",
    );
    expect(alignSrc).toContain('document.querySelector(\'[role="dialog"][aria-modal="true"]\')');
  });

  it("シナリオ 1 & 3: 条件付き状態を含む renderToStaticMarkup で極小文字・親減衰・固定色・disabled 欠落が 0 件", () => {
    const chromaHtml = renderToStaticMarkup(createElement(ChromaKeyPanel, { disabled: true }));
    expect(chromaHtml).not.toContain("opacity-60");
    expect(chromaHtml).not.toContain("text-white");
    expect(chromaHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(chromaHtml).toContain("text-[var(--accent-on-solid)]");
    expect(chromaHtml).toContain('data-keyer-mode="chroma"');
    // Confirm disabled controls carry opaque disabled classes after removing root opacity-60
    const disabledControls = chromaHtml.match(/<(?:button|input)[^>]*disabled=""[^>]*>/g) ?? [];
    expect(disabledControls.length).toBeGreaterThanOrEqual(12);
    for (const tag of disabledControls) {
      if (tag.includes('type="range"') || tag.includes("opacity-0")) continue;
      expect(tag, `ChromaKeyPanel disabled control lacks disabled styling: ${tag}`).toContain(
        "disabled:cursor-not-allowed",
      );
      if (/\bborder\b/.test(tag) && !tag.includes("border-0")) {
        expect(
          tag,
          `ChromaKeyPanel disabled control lacks disabled border token: ${tag}`,
        ).toContain("disabled:border-[var(--select-border-disabled)]");
      } else {
        expect(
          tag,
          `ChromaKeyPanel borderless disabled label lacks disabled fg token: ${tag}`,
        ).toContain("disabled:text-[var(--select-fg-disabled)]");
      }
    }

    let stack = createEmptySmartFilterStack();
    stack = addSmartFilter(stack, "motion_blur");
    stack = setSmartFilterStackBypass(stack, true);
    const smartFxHtml = renderToStaticMarkup(
      createElement(SmartFiltersPanel, {
        stack,
        disabled: true,
        onChange: () => {},
      }),
    );
    expect(smartFxHtml).not.toContain("opacity-55");
    expect(smartFxHtml).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(smartFxHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(smartFxHtml).toContain("disabled:bg-[var(--select-bg-disabled)]");
    expect(smartFxHtml).toContain("bg-[var(--tone-amber-bg)]");

    const sampleSeries: SeriesRecordDto = {
      id: "ser-1",
      title: "テストシリーズ",
      sharedScopeId: "scope-1",
      createdAt: "2026-12-23T00:00:00Z",
      updatedAt: "2026-12-23T00:00:00Z",
      episodes: [
        {
          id: "ep-1",
          episodeNumber: 1,
          episodeOrder: 0,
          title: "第一話",
          createdAt: "2026-12-23T00:00:00Z",
          updatedAt: "2026-12-23T00:00:00Z",
        },
      ],
    };
    const seriesAssignHtml = renderToStaticMarkup(
      createElement(SeriesAssignmentControls, {
        seriesList: [sampleSeries],
        value: {
          mode: "series",
          seriesId: "ser-1",
          episodeId: "ep-1",
          deliverableKind: "main",
          shareSeriesSettings: true,
        },
        onChange: () => {},
        onCreateSeries: async () => null,
        onAddEpisode: async () => null,
        disabled: true,
      }),
    );
    expect(seriesAssignHtml).not.toContain("text-white");
    expect(seriesAssignHtml).not.toContain("text-emerald-500");
    expect(seriesAssignHtml).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(seriesAssignHtml).toContain('data-testid="series-assignment-new-series-btn"');
    const saDisabled = seriesAssignHtml.match(/<button[^>]*disabled=""[^>]*>/g) ?? [];
    for (const tag of saDisabled) {
      expect(tag, `SeriesAssignmentControls disabled button missing token: ${tag}`).toContain(
        "disabled:bg-[var(--select-bg-disabled)]",
      );
    }

    const sampleProject: DiscoveredProjectFileDto_Serialize = {
      path: "/tmp/demo.sht",
      canonicalPath: "/tmp/demo.sht",
      fileName: "demo.sht",
      title: "デモ作品",
      parentDisplayPath: "/tmp",
      relativePath: "demo.sht",
      sourceKind: "registered_folder",
      sourceFolderId: "folder-1",
      sourceFolderLabel: "作品フォルダ",
      sourceFolderPath: "/tmp",
      modifiedAt: "2026-12-23T00:00:00Z",
      modifiedUnixSecs: 1798000000,
      isRecent: false,
      isLastOpened: false,
      lastOpenedAt: null,
      width: 1920,
      height: 1080,
      fps: 30,
      layerCount: 2,
      clipCount: 1,
      productionContext: {
        productionUid: "prod-1",
        seriesId: "ser-1",
        seriesTitle: "テストシリーズ",
        episodeId: "ep-1",
        episodeNumber: 1,
        episodeOrder: 0,
        episodeTitle: "第一話",
        deliverableKind: "main",
        sharedScopeId: "scope-1",
      },
    };
    const boardHtml = renderToStaticMarkup(
      createElement(SeriesBoardView, {
        series: sampleSeries,
        allSeries: [sampleSeries],
        projects: [sampleProject],
        busy: true,
        onOpenProject: () => {},
        onRenameSeries: () => {},
        onAddEpisode: async () => null,
        onRenameEpisode: () => {},
        onReorderEpisodes: () => {},
        onAssignFileProduction: () => {},
      }),
    );
    expect(boardHtml).not.toContain("text-[9px]");
    expect(boardHtml).not.toContain("text-emerald-500");
    expect(boardHtml).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(boardHtml).not.toMatch(/(?<!enabled:)hover:brightness-/);
    const boardDisabled = boardHtml.match(/<button[^>]*disabled=""[^>]*>/g) ?? [];
    expect(boardDisabled.length).toBeGreaterThanOrEqual(4);
    for (const tag of boardDisabled) {
      expect(tag, `SeriesBoardView disabled button missing token: ${tag}`).toContain(
        "disabled:bg-[var(--select-bg-disabled)]",
      );
    }

    // WorldBibleEditor conditional render
    const wbEntry = createWorldBibleEntry({
      entryId: "wb-test-1",
      kind: "product",
      scope: "project",
      title: "テスト設定",
      summary: "テスト要約",
      projectId: "proj-1",
      seriesId: null,
    });
    const wbHtml = renderToStaticMarkup(
      createElement(WorldBibleEditor, {
        entry: wbEntry,
        context: {
          projectId: "proj-1",
          projectTitle: "デモ作品",
          seriesId: null,
          seriesTitle: null,
          sharedScopeId: null,
        },
        isDuplicateTitle: false,
        sameTitleEntries: [wbEntry],
        libraryEntries: [],
        resolveAssetThumbUrl: () => "",
        onUpdateEntry: () => {},
        onRemoveEntry: () => {},
        onSelectEntry: () => {},
        onLinkSample: () => {},
        onUpdateSampleMeta: () => {},
        onUnlinkSample: () => {},
        onRebindSample: () => {},
        onOpenLibraryAsset: () => {},
        onCreateEntry: () => {},
      }),
    );
    expect(wbHtml).not.toContain("text-white");
    expect(wbHtml).not.toContain("text-[var(--status-danger)]");
    expect(wbHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(wbHtml).toContain("border border-transparent");

    // StudioOverlays conditional error toast + unsaved guard render
    resetRecoveryStore();
    try {
      recoveryStoreActions.pushToast({
        severity: "error",
        title: "保存失敗",
        message: "保存に失敗しました",
        autoDismissMs: null,
      });
      const overlaysHtml = renderToStaticMarkup(
        createElement(StudioOverlays, {
          studio: {
            lastError: "保存エラー",
            statusMessage: "保存エラー",
            isDirty: false,
          } as unknown as StudioStateController,
        }),
      );
      expect(overlaysHtml).toContain("text-[var(--btn-danger-fg)]");
      expect(overlaysHtml).toContain("border-[var(--btn-danger-border)]");
      expect(overlaysHtml).not.toContain("text-[var(--status-danger)]");
    } finally {
      resetRecoveryStore();
    }

    // Confirm ProEditsInspectorTab preserves draggable attribute on aria-disabled transition buttons
    const proEditsSrc = readRepoFile("src/features/timeline/ProEditsInspectorTab.tsx");
    expect(proEditsSrc).toContain("aria-disabled={!selectedClip}");
    expect(proEditsSrc).toContain("draggable={true}");
    // Confirm disabled LayerTransformEffectsPanel number/color inputs carry opaque disabled classes
    const layerFxSrc = readRepoFile("src/features/inspector/LayerTransformEffectsPanel.tsx");
    expect(layerFxSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(layerFxSrc).toContain("disabled:border-[var(--select-border-disabled)]");
  });

  it("theme.css の実トークン値が Dark / Light 両方で WCAG AA (>= 4.5:1) を満たす", () => {
    const css = readRepoFile("src/styles/theme.css");
    const themes = [
      { name: "dark", re: /:root\s*\{([\s\S]*?)\n\}/ },
      { name: "light", re: /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/ },
    ] as const;

    for (const theme of themes) {
      const bgPanel = parseToken(css, theme.re, "--bg-panel");
      const bgSurface = parseToken(css, theme.re, "--bg-surface");
      const bgHover = parseToken(css, theme.re, "--bg-hover");
      const accentFocus = parseToken(css, theme.re, "--accent-focus");
      const accentOnSolid = parseToken(css, theme.re, "--accent-on-solid");
      const accentTint = parseToken(css, theme.re, "--accent-tint");
      const toneBlueFg = parseToken(css, theme.re, "--tone-blue-fg");
      const statusDanger = parseToken(css, theme.re, "--status-danger");
      const statusDangerOnSolid = parseToken(css, theme.re, "--status-danger-on-solid");
      const btnDangerFg = parseToken(css, theme.re, "--btn-danger-fg");
      const toneAmberBg = parseToken(css, theme.re, "--tone-amber-bg");
      const toneAmberFg = parseToken(css, theme.re, "--tone-amber-fg");
      const toneEmeraldBg = parseToken(css, theme.re, "--tone-emerald-bg");
      const toneEmeraldFg = parseToken(css, theme.re, "--tone-emerald-fg");
      const selDisabledBg = parseToken(css, theme.re, "--select-bg-disabled");
      const selDisabledFg = parseToken(css, theme.re, "--select-fg-disabled");

      const pairs: Array<[string, Rgba, Rgba]> = [
        ["accent-on-solid / accent-focus", accentOnSolid, accentFocus],
        ["status-danger-on-solid / status-danger", statusDangerOnSolid, statusDanger],
        ["tone-blue-fg / accent-tint on bg-panel", toneBlueFg, composite(accentTint, bgPanel)],
        ["tone-blue-fg / accent-tint on bg-surface", toneBlueFg, composite(accentTint, bgSurface)],
        ["btn-danger-fg / bg-panel", btnDangerFg, bgPanel],
        ["btn-danger-fg / bg-surface", btnDangerFg, bgSurface],
        ["btn-danger-fg / bg-hover", btnDangerFg, bgHover],
        ["tone-amber-fg / tone-amber-bg on bg-panel", toneAmberFg, composite(toneAmberBg, bgPanel)],
        [
          "tone-emerald-fg / tone-emerald-bg on bg-panel",
          toneEmeraldFg,
          composite(toneEmeraldBg, bgPanel),
        ],
        ["select-fg-disabled / select-bg-disabled", selDisabledFg, selDisabledBg],
      ];

      for (const [label, fg, bg] of pairs) {
        const cr = contrastRatio(fg, bg);
        expect(cr, `${theme.name}: ${label} = ${cr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("CI 実行順独立: 一時ビルド成果物の Tailwind v4 カスケード順で disabled:* が base クラスより後に来る", () => {
    const tmpOut = mkdtempSync(join(tmpdir(), "shitateya-v24-css-"));
    try {
      execFileSync(
        process.execPath,
        [
          resolve(process.cwd(), "node_modules/vite/bin/vite.js"),
          "build",
          "--outDir",
          tmpOut,
          "--emptyOutDir",
        ],
        { cwd: process.cwd(), stdio: "pipe" },
      );
      const assetsDir = join(tmpOut, "assets");
      const cssFile = readdirSync(assetsDir).find((f) => f.endsWith(".css"));
      expect(cssFile).toBeTruthy();
      const compiled = readFileSync(join(assetsDir, cssFile as string), "utf8");

      const borderTransIdx = compiled.search(/\.border-transparent[,{]/);
      const disBorderIdx = compiled.indexOf(
        ".disabled\\:border-\\[var\\(--select-border-disabled\\)\\]",
      );
      const bgAccentIdx = compiled.search(/\.bg-\\\[var\\\(--accent-focus\\\)\\\][,{]/);
      const disBgIdx = compiled.indexOf(".disabled\\:bg-\\[var\\(--select-bg-disabled\\)\\]");
      const textOnSolidIdx = compiled.search(/\.text-\\\[var\\\(--accent-on-solid\\\)\\\][,{]/);
      const disTextIdx = compiled.indexOf(".disabled\\:text-\\[var\\(--select-fg-disabled\\)\\]");

      expect(borderTransIdx).toBeGreaterThanOrEqual(0);
      expect(disBorderIdx).toBeGreaterThan(borderTransIdx);
      expect(bgAccentIdx).toBeGreaterThanOrEqual(0);
      expect(disBgIdx).toBeGreaterThan(bgAccentIdx);
      expect(textOnSolidIdx).toBeGreaterThanOrEqual(0);
      expect(disTextIdx).toBeGreaterThan(textOnSolidIdx);
      expect(compiled).toContain(".enabled\\:hover\\:brightness-110");
    } finally {
      rmSync(tmpOut, { recursive: true, force: true });
    }
  }, 30_000);
});
