import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { contrastTextForHex, OnionSkinPanel } from "../features/photo/OnionSkinPanel";
import { onionSkinActions } from "../features/photo/onionSkinStore";
import { PresetTunerPanel } from "../features/presets/PresetTunerPanel";
import { StoryboardCutEditor } from "../features/storyboard/StoryboardCutEditor";
import { StoryboardCutStrip } from "../features/storyboard/StoryboardCutStrip";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";
import { SpeedRampPanel } from "../features/timeline/SpeedRampPanel";
import { createDefaultSpeedRampConfig } from "../features/timeline/speedRampCurve";
import { TitleTemplatesPanel } from "../features/timeline/TitleTemplatesPanel";
import { RenderQueuePanel } from "../features/topbar/RenderQueuePanel";
import { createPresetRenderJob } from "../features/topbar/renderQueueEngine";

const TARGET_FILES = [
  "src/features/topbar/SaveProjectModal.tsx",
  "src/features/topbar/OpenProjectModal.tsx",
  "src/features/topbar/ExportModal.tsx",
  "src/features/topbar/RenderQueuePanel.tsx",
  "src/features/presets/PresetTunerPanel.tsx",
  "src/features/presets/BezierCurveEditor.tsx",
  "src/features/timeline/PreviewCacheDiagnosticsPanel.tsx",
  "src/features/timeline/ImageSequencePanel.tsx",
  "src/features/timeline/TitleTemplatesPanel.tsx",
  "src/features/storyboard/StoryboardCutStrip.tsx",
  "src/features/storyboard/StoryboardCutEditor.tsx",
  "src/features/timeline/TimelineInspector.tsx",
  "src/features/timeline/SubtitleInspectorTab.tsx",
  "src/features/timeline/KaraokeSubtitlePanel.tsx",
  "src/features/timeline/ParentAnchorSection.tsx",
  "src/features/timeline/SpeedRampPanel.tsx",
  "src/features/photo/OnionSkinPanel.tsx",
  "src/features/photo/PhotoViewport.tsx",
] as const;

type Rgba = readonly [number, number, number, number];

function parseColor(raw: string): Rgba | null {
  const s = raw.trim();
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h =
      hex[1].length === 3
        ? hex[1]
            .split("")
            .map((c) => c + c)
            .join("")
        : hex[1];
    return [
      Number.parseInt(h.slice(0, 2), 16),
      Number.parseInt(h.slice(2, 4), 16),
      Number.parseInt(h.slice(4, 6), 16),
      1,
    ];
  }
  const rgba = s.match(/^rgba?\(([^)]+)\)$/i);
  if (rgba) {
    const parts = rgba[1].split(",").map((p) => Number.parseFloat(p.trim()));
    if (parts.length >= 3) {
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    }
  }
  return null;
}

function blendOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3];
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
}

function relativeLuminance(c: Rgba): number {
  const chan = (v: number) => {
    const n = v / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(c[0]) + 0.7152 * chan(c[1]) + 0.0722 * chan(c[2]);
}

function contrastRatio(a: Rgba, b: Rgba): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function readThemeTokens(blockMarker: ":root" | '[data-theme="light"]'): Record<string, string> {
  const css = readFileSync("src/styles/theme.css", "utf8");
  const start = css.indexOf(blockMarker);
  if (start < 0) throw new Error(`Missing block ${blockMarker}`);
  const openBrace = css.indexOf("{", start);
  const closeBrace = css.indexOf("}", openBrace);
  const body = css.slice(openBrace + 1, closeBrace);
  const tokens: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens[m[1]] = m[2].trim();
  }
  return tokens;
}

function findColorPairDefects(src: string, file: string): string[] {
  const issues: string[] = [];
  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const ln = i + 1;
    const isPhotoViewportRuler = file.endsWith("PhotoViewport.tsx") && line.includes("ruler-unit");
    const isPhotoCanvasOverlayText =
      file.endsWith("PhotoViewport.tsx") &&
      /^(?=.*\btext-white\b)/.test(line) &&
      !line.includes("bg-[var(--accent-focus)]");

    // 1. disabled:opacity-<100
    for (const m of line.matchAll(/\bdisabled:opacity-(\d+)\b/g)) {
      if (Number(m[1]) < 100) {
        issues.push(`${file}:${ln} disabled:opacity-${m[1]}`);
      }
    }

    // 2. Non-disabled parent wrapper opacity-60
    if (/disabled\s*\?\s*["'][^"']*\bopacity-(?:[0-5]\d|60)\b/.test(line)) {
      issues.push(`${file}:${ln} parent disabled opacity wrapper`);
    }

    // 3. Sub-10px font sizes (strictly exclude only PhotoViewport ruler corner `px` cell)
    if (!isPhotoViewportRuler && !(file.endsWith("PhotoViewport.tsx") && />\s*px\s*</.test(line))) {
      for (const m of line.matchAll(/\btext-\[(\d+(?:\.\d+)?)px\]/g)) {
        const px = Number(m[1]);
        if (px < 10) {
          const isRulerCorner =
            file.endsWith("PhotoViewport.tsx") &&
            px === 8 &&
            line.includes("定規単位") === false &&
            (lines[i - 1]?.includes("定規単位: px") ?? false);
          if (isRulerCorner) continue;
          issues.push(`${file}:${ln} sub-10px text-[${m[1]}px]`);
        }
      }
    }

    // 4. bg-[var(--accent-focus)] with text-white
    if (
      line.includes("bg-[var(--accent-focus)]") &&
      /\btext-white\b/.test(line) &&
      !isPhotoCanvasOverlayText
    ) {
      issues.push(`${file}:${ln} bg-[var(--accent-focus)] with text-white`);
    }

    // 5. bg-[var(--accent-tint)] or translucent bg-[var(--accent-focus)]/NN with text-[var(--accent-focus)]
    if (
      (line.includes("bg-[var(--accent-tint)]") ||
        /bg-\[var\(--accent-focus\)\]\/\d+/.test(line)) &&
      line.includes("text-[var(--accent-focus)]")
    ) {
      issues.push(`${file}:${ln} translucent accent background with text-[var(--accent-focus)]`);
    }

    // 6. Translucent status-danger background paired with status-danger text
    if (
      /bg-\[var\(--status-danger\)\]\/\d+/.test(line) &&
      line.includes("text-[var(--status-danger)]")
    ) {
      issues.push(`${file}:${ln} status-danger/alpha with text-[var(--status-danger)]`);
    }

    // 7. Plain non-hover text-[var(--status-danger)] (Dark 4.07:1 on bg-surface)
    const strippedHover = line
      .replace(/\bhover:text-\[var\(--status-danger\)\]/g, "")
      .replace(/\bfocus:text-\[var\(--status-danger\)\]/g, "");
    if (
      strippedHover.includes("text-[var(--status-danger)]") &&
      !line.trimStart().startsWith("<") // allow AlertTriangle/VolumeX icons; catch text containers below
    ) {
      issues.push(`${file}:${ln} bare text-[var(--status-danger)]`);
    }
    if (
      line.trimStart().startsWith("<") &&
      !/^<(AlertTriangle|VolumeX|Trash2|XCircle|AlertCircle)\b/.test(line.trimStart()) &&
      strippedHover.includes("text-[var(--status-danger)]")
    ) {
      issues.push(`${file}:${ln} bare text-[var(--status-danger)] on element`);
    }

    // 8. Known hardcoded low-contrast colors & raw Tailwind light colors
    for (const pat of [
      /\btext-amber-300\b/,
      /\btext-cyan-100\b/,
      /\btext-cyan-300\b/,
      /\btext-\[#fecaca\]/i,
      /\btext-\[#fde68a\]/i,
      /\btext-\[#f0c975\]/i,
      /\btext-\[#8b5cf6\]/i,
      /\btext-\[#e11d48\]/i,
      /\btext-\[#bae6fd\]/i,
      /\btext-\[#e0f2fe\]/i,
      /\bbg-\[#23191b\]/i,
      /\bbg-\[#172130\]/i,
      /\bbg-\[#102433\]/i,
      /\bbg-\[#13222e\]/i,
      /\bbg-\[#2a1619\]/i,
      /\bbg-\[#7f1d1d\]/i,
      /\bbg-\[#991b1b\]/i,
    ]) {
      if (pat.test(line)) {
        issues.push(`${file}:${ln} hardcoded color ${pat.source}`);
      }
    }

    // 9. Tailwind v4 cascade hazard: enabled:border-transparent paired with hover:border-*
    if (line.includes("enabled:border-transparent") && /\bhover:border-/.test(line)) {
      issues.push(`${file}:${ln} enabled:border-transparent + hover:border-* cascade conflict`);
    }
  }
  return issues;
}

function requireColor(raw: string, label: string): Rgba {
  const parsed = parseColor(raw);
  if (!parsed) throw new Error(`Invalid color for ${label}: ${raw}`);
  return parsed;
}

describe("Issue #635 / PR #636: UX v22 polish — contrast, typography, disabled states & cascade", () => {
  it("Scenario 1: theme semantic token pairings meet WCAG AA >= 4.5:1 in both Dark and Light", () => {
    for (const theme of [":root", '[data-theme="light"]'] as const) {
      const t = readThemeTokens(theme);
      const surface = requireColor(t["--bg-surface"], "--bg-surface");
      const panel = requireColor(t["--bg-panel"], "--bg-panel");
      const pairs: Array<readonly [string, string, string, Rgba]> = [
        ["btn-danger on panel", t["--btn-danger-fg"], t["--btn-danger-bg"], panel],
        ["btn-danger on surface", t["--btn-danger-fg"], t["--btn-danger-bg"], surface],
        ["btn-danger-hover on surface", t["--btn-danger-fg"], t["--btn-danger-bg-hover"], surface],
        ["accent-on-solid on accent-focus", t["--accent-on-solid"], t["--accent-focus"], surface],
        ["tone-blue on accent-tint over surface", t["--tone-blue-fg"], t["--accent-tint"], surface],
        [
          "tone-blue on tone-blue-bg over surface",
          t["--tone-blue-fg"],
          t["--tone-blue-bg"],
          surface,
        ],
        [
          "tone-emerald on tone-emerald-bg over surface",
          t["--tone-emerald-fg"],
          t["--tone-emerald-bg"],
          surface,
        ],
        [
          "tone-amber on tone-amber-bg over surface",
          t["--tone-amber-fg"],
          t["--tone-amber-bg"],
          surface,
        ],
        [
          "tone-purple on tone-purple-bg over surface",
          t["--tone-purple-fg"],
          t["--tone-purple-bg"],
          surface,
        ],
        [
          "tone-cyan on tone-cyan-bg over surface",
          t["--tone-cyan-fg"],
          t["--tone-cyan-bg"],
          surface,
        ],
        ["disabled fg on disabled bg", t["--select-fg-disabled"], t["--select-bg-disabled"], panel],
      ];
      for (const [label, fgRaw, bgRaw, base] of pairs) {
        const fg = requireColor(fgRaw, `${theme} ${label} fg`);
        const bg = blendOver(requireColor(bgRaw, `${theme} ${label} bg`), base);
        const ratio = contrastRatio(fg, bg);
        expect(ratio, `${theme} ${label} (${ratio.toFixed(2)}:1)`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("Scenario 1-3: all 18 target files have zero prohibited low-contrast, sub-10px, opacity-dim, or hardcoded color patterns", () => {
    const allDefects: string[] = [];
    for (const file of TARGET_FILES) {
      const src = readFileSync(file, "utf8");
      allDefects.push(...findColorPairDefects(src, file));
    }
    expect(allDefects).toEqual([]);
  });

  it("Scenario 1-3: rendered markup of key components (including disabled & status branches) passes typography/opacity/contrast checks", () => {
    const cuts = createDefaultStoryboardCuts();
    const firstCut = cuts[0];

    const cutStripHtml = renderToStaticMarkup(
      createElement(StoryboardCutStrip, {
        cuts,
        selectedCutId: firstCut.cutId,
        activePlaybackCutId: firstCut.cutId,
        fps: 30,
        onSelectCut: () => {},
        onMoveCut: () => {},
        onReorderCut: () => {},
        onDuplicateCut: () => {},
        onRemoveCut: () => {},
        onNudgeDurationMs: () => {},
        onAddPictureFirstCut: () => {},
      }),
    );

    const cutEditorHtml = renderToStaticMarkup(
      createElement(StoryboardCutEditor, {
        cut: firstCut,
        screeningOrder: 1,
        fps: 30,
        mediaPool: [],
        mediaThumbUrls: new Map(),
        onUpdateCut: () => {},
        onSetDurationMs: () => {},
        onNudgeDurationMs: () => {},
        onSetRoughBoard: () => {},
        onReplaceWithFinalMedia: () => {},
        onToggleFinalMedia: () => {},
        onClearFinalMedia: () => {},
        onUpdateStoryContext: () => {},
      }),
    );

    onionSkinActions.loadTurnaroundSample("proj-test");
    const onionHtml = renderToStaticMarkup(
      createElement(OnionSkinPanel, {
        projectId: "proj-test",
        disabled: true,
      }),
    );

    const speedRampDisabledHtml = renderToStaticMarkup(
      createElement(SpeedRampPanel, {
        clipId: "clip-1",
        sourceDurationMs: 4000,
        playheadOffsetMs: 0,
        config: createDefaultSpeedRampConfig(),
        onChange: () => {},
        onApply: () => {},
        disabled: true,
      }),
    );

    const titleTemplatesDisabledHtml = renderToStaticMarkup(
      createElement(TitleTemplatesPanel, {
        disabled: true,
        onInsertTitle: () => {},
      }),
    );

    const jobBase = createPresetRenderJob({
      presetId: "youtube_1080p",
      projectId: "proj-test",
      baseFileName: "test-export",
      durationMs: 12000,
    });
    const queueHtml = renderToStaticMarkup(
      createElement(RenderQueuePanel, {
        jobs: [
          { ...jobBase, id: "j-q", status: "queued" },
          { ...jobBase, id: "j-r", status: "running", progressPct: 45 },
          { ...jobBase, id: "j-c", status: "completed", progressPct: 100 },
          { ...jobBase, id: "j-f", status: "failed", errorMessage: "書出エラー" },
          { ...jobBase, id: "j-x", status: "cancelled" },
        ],
        projectId: "proj-test",
        baseFileName: "test-export",
        durationMs: 12000,
        isRunning: true,
        onChangeJobs: () => {},
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );

    const presetHtml = renderToStaticMarkup(
      createElement(PresetTunerPanel, {
        activeStudioMode: "timeline",
      }),
    );

    // Verify dynamic contrast helper for all OnionSkin presets + mid-grey edge case
    for (const hex of [
      "#3B82F6",
      "#06B6D4",
      "#8B5CF6",
      "#22C55E",
      "#F97316",
      "#EC4899",
      "#737373",
    ]) {
      const fg = requireColor(contrastTextForHex(hex), `fg ${hex}`);
      const bg = requireColor(hex, `bg ${hex}`);
      const ratio = contrastRatio(fg, bg);
      expect(ratio, `contrastTextForHex(${hex}) = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        4.5,
      );
    }

    const samples = [
      ["StoryboardCutStrip", cutStripHtml],
      ["StoryboardCutEditor", cutEditorHtml],
      ["OnionSkinPanel(disabled)", onionHtml],
      ["SpeedRampPanel(disabled)", speedRampDisabledHtml],
      ["TitleTemplatesPanel(disabled)", titleTemplatesDisabledHtml],
      ["RenderQueuePanel(all states)", queueHtml],
      ["PresetTunerPanel", presetHtml],
    ] as const;

    const problems: string[] = [];
    for (const [name, html] of samples) {
      for (const m of html.matchAll(/\btext-\[(\d+(?:\.\d+)?)px\]/g)) {
        if (Number(m[1]) < 10) problems.push(`${name}: text-[${m[1]}px]`);
      }
      for (const m of html.matchAll(/\bdisabled:opacity-(\d+)\b/g)) {
        if (Number(m[1]) < 100) problems.push(`${name}: disabled:opacity-${m[1]}`);
      }
      if (/\bopacity-60\b/.test(html) && /pointer-events-none/.test(html)) {
        problems.push(`${name}: parent opacity-60 pointer-events-none`);
      }
      if (html.includes("bg-[var(--accent-tint)]") && html.includes("text-[var(--accent-focus)]")) {
        // verify same class attribute
        for (const cls of html.matchAll(/class="([^"]*)"/g)) {
          if (
            cls[1].includes("bg-[var(--accent-tint)]") &&
            cls[1].includes("text-[var(--accent-focus)]")
          ) {
            problems.push(`${name}: accent-tint + accent-focus`);
          }
        }
      }
      for (const cls of html.matchAll(/class="([^"]*)"/g)) {
        if (
          /bg-\[var\(--status-danger\)\]\/\d+/.test(cls[1]) &&
          cls[1].includes("text-[var(--status-danger)]")
        ) {
          problems.push(`${name}: status-danger/alpha + status-danger`);
        }
        if (cls[1].includes("bg-[var(--accent-focus)]") && /\btext-white\b/.test(cls[1])) {
          problems.push(`${name}: accent-focus + text-white`);
        }
      }
    }

    // Verify every disabled control in SpeedRampPanel and TitleTemplatesPanel carries explicit disabled tokens
    for (const [name, html] of [
      ["SpeedRampPanel(disabled)", speedRampDisabledHtml],
      ["TitleTemplatesPanel(disabled)", titleTemplatesDisabledHtml],
    ] as const) {
      const disabledControlTags =
        html.match(/<(button|input|select)\b[^>]*\bdisabled=""[^>]*>/g) ?? [];
      expect(disabledControlTags.length, `${name} should render disabled controls`).toBeGreaterThan(
        0,
      );
      for (const tag of disabledControlTags) {
        if (
          !tag.includes("disabled:opacity-100") ||
          !tag.includes("disabled:bg-[var(--select-bg-disabled)]")
        ) {
          problems.push(
            `${name}: disabled control missing explicit disabled tokens: ${tag.slice(0, 120)}`,
          );
        }
      }
    }

    // Verify OnionSkinPanel inline color badges (attribute-order-independent) meet >= 4.5:1
    const indicatorTags =
      onionHtml.match(/<span\b[^>]*data-testid="onion-skin-(?:before|after)-indicator"[^>]*>/g) ??
      [];
    expect(
      indicatorTags.length,
      "OnionSkinPanel sample must render both before and after indicators",
    ).toBeGreaterThanOrEqual(2);
    for (const tag of indicatorTags) {
      const styleMatch = tag.match(/\bstyle="([^"]*)"/);
      const classMatch = tag.match(/\bclass="([^"]*)"/);
      const bgMatch = styleMatch?.[1].match(/background-color:\s*([^;"]+)/i);
      const fgMatch = styleMatch?.[1].match(/(?:^|;)\s*color:\s*([^;"]+)/i);
      expect(bgMatch, `Missing background-color in ${tag}`).toBeTruthy();
      const bg = requireColor(bgMatch?.[1] ?? "", "indicator bg");
      if (classMatch?.[1] && /\btext-white\b/.test(classMatch[1])) {
        const ratio = contrastRatio([255, 255, 255, 1], bg);
        if (ratio < 4.5) {
          problems.push(
            `OnionSkinPanel indicator ${bgMatch?.[1]} text-white CR=${ratio.toFixed(2)}:1`,
          );
        }
      } else {
        expect(fgMatch, `Missing explicit contrast color in ${tag}`).toBeTruthy();
        const fg = requireColor(fgMatch?.[1] ?? "", "indicator fg");
        const ratio = contrastRatio(fg, bg);
        if (ratio < 4.5) {
          problems.push(
            `OnionSkinPanel indicator ${bgMatch?.[1]} fg=${fgMatch?.[1]} CR=${ratio.toFixed(2)}:1`,
          );
        }
      }
    }

    expect(problems).toEqual([]);
  });

  it("Scenario 4: compiled Tailwind v4 CSS places disabled:* rules after hover:* rules", () => {
    let tempOutDir: string | null = null;
    try {
      let assetsDir = "dist/assets";
      if (!existsSync(assetsDir) || !readdirSync(assetsDir).some((f) => f.endsWith(".css"))) {
        tempOutDir = mkdtempSync(path.join(os.tmpdir(), "shitateya-css-check-"));
        execFileSync("pnpm", ["exec", "vite", "build", "--outDir", tempOutDir], {
          stdio: "pipe",
        });
        assetsDir = path.join(tempOutDir, "assets");
      }
      const cssFile = readdirSync(assetsDir).find((f) => f.endsWith(".css"));
      if (!cssFile) throw new Error("Expected compiled CSS bundle in assets directory");
      const css = readFileSync(path.join(assetsDir, cssFile), "utf8");
      const lastHoverBorder = css.lastIndexOf(
        ".hover\\:border-\\[var\\(--accent-focus\\)\\]:hover",
      );
      const firstDisabledBorder = css.indexOf(
        ".disabled\\:border-\\[var\\(--select-border-disabled\\)\\]:disabled",
      );
      expect(lastHoverBorder).toBeGreaterThan(-1);
      expect(firstDisabledBorder).toBeGreaterThan(lastHoverBorder);
    } finally {
      if (tempOutDir) rmSync(tempOutDir, { recursive: true, force: true });
    }
  }, 30_000);
});
