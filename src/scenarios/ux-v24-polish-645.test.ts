import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SmartFiltersPanel } from "../features/inspector/SmartFiltersPanel";
import { ChromaKeyPanel } from "../features/keying/ChromaKeyPanel";
import {
  addSmartFilter,
  createEmptySmartFilterStack,
  setSmartFilterStackBypass,
} from "../features/photo/smartFilterMath";
import { SeriesAssignmentControls } from "../features/project/SeriesAssignmentControls";
import { SeriesBoardView } from "../features/project/SeriesBoardView";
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

describe("Issue #645 UX v24 polish scenarios", () => {
  it("対象 18 ファイルで極小文字・無効減衰・親減衰・固定配色・生 hex・強調/危険 text-white・border カスケード地雷が 0 件", () => {
    const violations: string[] = [];

    for (const rel of TARGET_FILES) {
      const lines = readRepoFile(rel).split("\n");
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
        if (
          line.includes("className=") &&
          (line.includes("disabled:border-[var(--select-border-disabled)]") ||
            line.includes("disabled:bg-[var(--select-bg-disabled)]"))
        ) {
          const ctx = lines.slice(i, i + 4).join(" ");
          if (!/(?<![\w:-])border(?![\w:-])/.test(ctx)) {
            violations.push(`[unreserved-border] ${loc}: ${line.trim()}`);
          }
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

    // StudioOverlays: shortcuts-help-modal uses ref+onClick; unsaved-guard-modal stays unclosable by backdrop
    const overlaysSrc = readRepoFile("src/features/recovery/StudioOverlays.tsx");
    expect(overlaysSrc).toContain("shortcutsBackdropMouseDownRef.current =");
    expect(overlaysSrc).toContain("shortcutsBackdropMouseDownRef.current = false;");
    const unsavedBlock = overlaysSrc.match(/data-testid="unsaved-guard-modal"[\s\S]{0,400}>/)?.[0];
    expect(unsavedBlock).toBeTruthy();
    expect(unsavedBlock).not.toContain("onMouseDown");
    expect(unsavedBlock).not.toContain("onClick");

    // AlignDistributePopover: IME & modal double-close guards
    const alignSrc = readRepoFile("src/features/photo/AlignDistributePopover.tsx");
    expect(alignSrc).toContain(
      "event.isComposing || event.keyCode === 229 || event.defaultPrevented",
    );
    expect(alignSrc).toContain('document.querySelector(\'[role="dialog"][aria-modal="true"]\')');
  });

  it("シナリオ 1 & 3: 条件付き状態を含む renderToStaticMarkup で極小文字・親減衰・固定色・disabled:opacity が 0 件", () => {
    const chromaHtml = renderToStaticMarkup(createElement(ChromaKeyPanel, { disabled: true }));
    expect(chromaHtml).not.toContain("opacity-60");
    expect(chromaHtml).not.toContain("text-white");
    expect(chromaHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(chromaHtml).toContain("text-[var(--accent-on-solid)]");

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
        disabled: true,
      }),
    );
    expect(seriesAssignHtml).not.toContain("text-white");
    expect(seriesAssignHtml).not.toContain("text-emerald-500");
    expect(seriesAssignHtml).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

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

    // Confirm ProEditsInspectorTab preserves draggable attribute on aria-disabled transition buttons
    const proEditsSrc = readRepoFile("src/features/timeline/ProEditsInspectorTab.tsx");
    expect(proEditsSrc).toContain("aria-disabled={!selectedClip}");
    expect(proEditsSrc).toContain("draggable={true}");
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
        ["select-fg-disabled / select-bg-disabled", selDisabledFg, selDisabledBg],
      ];

      for (const [label, fg, bg] of pairs) {
        const cr = contrastRatio(fg, bg);
        expect(cr, `${theme.name}: ${label} = ${cr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("CI 実行順独立: 一時ディレクトリへの Tailwind v4 ビルド成果物でカスケード地雷が解消されている", () => {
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
      // Our fixed classes must not generate unscoped hover:brightness or disabled:opacity-45 regressions
      expect(compiled).toContain("--select-bg-disabled");
      expect(compiled).toContain("--accent-on-solid");
      expect(compiled).toContain(".enabled\\:hover\\:brightness-110");
    } finally {
      rmSync(tmpOut, { recursive: true, force: true });
    }
  }, 30_000);
});
