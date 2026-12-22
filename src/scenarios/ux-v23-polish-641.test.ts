import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VoiceCleanupPanel } from "../features/audio/VoiceCleanupPanel";
import { BlendIfPanel } from "../features/photo/BlendIfPanel";
import { createDefaultBlendIfConfig } from "../features/photo/blendIfEngine";
import { CropStraightenPanel } from "../features/photo/CropStraightenPanel";
import { createDefaultCropStraightenConfig } from "../features/photo/cropStraightenEngine";
import { DodgeBurnPanel } from "../features/photo/DodgeBurnPanel";
import { createDefaultLayerDodgeBurnState } from "../features/photo/dodgeBurnEngine";
import { PenCutoutPanel } from "../features/photo/PenCutoutPanel";
import { createDefaultPenCutoutConfig } from "../features/photo/penCutoutEngine";
import { RetouchHealPanel } from "../features/photo/RetouchHealPanel";
import { createDefaultLayerRetouchHealState } from "../features/photo/retouchHealEngine";
import { SemanticPaintPanel } from "../features/photo/SemanticPaintPanel";
import { TextWarpTelopPanel } from "../features/photo/TextWarpTelopPanel";
import { createDefaultTextWarpTelopConfig } from "../features/photo/textWarpTelopEngine";
import { CLIP_COLOR_TAGS } from "../features/timeline/clipAttributesTagsEngine";
import { DEFAULT_MULTICAM_ANGLE_COLORS } from "../features/timeline/multicamEngine";

const ROOT = path.resolve(__dirname, "../..");

const TARGET_FILES = [
  "src/features/timeline/ClipAttributesTagsPanel.tsx",
  "src/features/timeline/KeyframeGraphEditor.tsx",
  "src/features/tracking/MotionTrackingPanel.tsx",
  "src/features/timeline/SourceMonitorPanel.tsx",
  "src/features/timeline/MulticamSwitcherPanel.tsx",
  "src/features/inspector/PhotoInspector.tsx",
  "src/features/photo/RetouchHealPanel.tsx",
  "src/features/photo/DodgeBurnPanel.tsx",
  "src/features/photo/SemanticPaintPanel.tsx",
  "src/features/photo/ColorSwatchesPanel.tsx",
  "src/features/photo/CropStraightenPanel.tsx",
  "src/features/photo/PenCutoutPanel.tsx",
  "src/features/photo/BlendIfPanel.tsx",
  "src/features/photo/TextWarpTelopPanel.tsx",
  "src/features/presets/ActionsMacroPanel.tsx",
  "src/features/audio/VoiceCleanupPanel.tsx",
] as const;

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseCssVars(css: string, blockRegex: RegExp): Record<string, string> {
  const match = css.match(blockRegex);
  if (!match) throw new Error(`Block not found: ${blockRegex}`);
  const vars: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const m = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (m) vars[m[1]] = m[2].trim();
  }
  return vars;
}

function parseColor(raw: string): Rgba {
  const s = raw.trim();
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 6) {
      return {
        r: Number.parseInt(hex.slice(0, 2), 16),
        g: Number.parseInt(hex.slice(2, 4), 16),
        b: Number.parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
  }
  const rgba = s.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i,
  );
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  throw new Error(`Unsupported color: ${raw}`);
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: Math.round(fg.r * a + bg.r * (1 - a)),
    g: Math.round(fg.g * a + bg.g * (1 - a)),
    b: Math.round(fg.b * a + bg.b * (1 - a)),
    a: 1,
  };
}

function luminance(c: Rgba): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function contrastRatio(a: Rgba, b: Rgba): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function readSrc(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function extractClassLiterals(source: string): string[] {
  const out: string[] = [];
  const staticRe = /className="([^"]+)"/g;
  for (const m of source.matchAll(staticRe)) out.push(m[1]);
  const tmplRe = /className=\{`([\s\S]*?)`\}/g;
  for (const m of source.matchAll(tmplRe)) out.push(m[1]);
  return out;
}

describe("Issue #641: 写真補正・塗り・クリップ管理・動き調整・音声調整パネルの視認性と無効状態", () => {
  it("対象16ファイルに10px未満UI文字・disabled:opacity減衰・親opacity減衰・併用禁止パターンが残らない", () => {
    const sub10Violations: string[] = [];
    const disOpacityViolations: string[] = [];
    const parentOpacityViolations: string[] = [];
    const borderReserveViolations: string[] = [];
    const enabledTransparentHoverViolations: string[] = [];
    const badContrastClassViolations: string[] = [];

    for (const rel of TARGET_FILES) {
      const src = readSrc(rel);
      const classes = extractClassLiterals(src);

      for (const cls of classes) {
        if (/text-\[(?:[6-9](?:\.\d+)?px)\]/.test(cls)) {
          sub10Violations.push(`${rel}: ${cls.slice(0, 90)}`);
        }
        if (/disabled:opacity-(?!100\b)\S+/.test(cls)) {
          disOpacityViolations.push(`${rel}: ${cls.slice(0, 90)}`);
        }
        if (/\bopacity-(?:30|40|45|50|60|70|80|95)\b/.test(cls)) {
          parentOpacityViolations.push(`${rel}: ${cls.slice(0, 90)}`);
        }
        if (/disabled:border-/.test(cls)) {
          const flat = cls.replace(/\$\{[\s\S]*?\}/g, " ").replace(/\s+/g, " ");
          const hasBaseBorder = /(?:^|\s)border(?:\s|$)/.test(flat);
          if (!hasBaseBorder) {
            borderReserveViolations.push(`${rel}: ${cls.slice(0, 90)}`);
          }
        }
        if (/enabled:border-transparent/.test(cls) && /hover:border-/.test(cls)) {
          enabledTransparentHoverViolations.push(`${rel}: ${cls.slice(0, 90)}`);
        }
        if (
          /bg-\[var\(--accent-tint\)\][\s\S]*?text-\[var\(--accent-focus\)\]/.test(cls) ||
          /text-\[var\(--accent-focus\)\][\s\S]*?bg-\[var\(--accent-tint\)\]/.test(cls)
        ) {
          badContrastClassViolations.push(`${rel} [accent-tint+focus]: ${cls.slice(0, 80)}`);
        }
        if (/bg-\[var\(--accent-focus\)\][\s\S]*?\btext-white\b/.test(cls)) {
          badContrastClassViolations.push(`${rel} [accent-focus+white]: ${cls.slice(0, 80)}`);
        }
        if (
          /(?:text-cyan-(?:100|200|300)|text-emerald-300|text-sky-200|text-rose-200|text-\[#fca5a5\])/.test(
            cls,
          ) &&
          !cls.includes("--canvas-hud-bg")
        ) {
          badContrastClassViolations.push(`${rel} [hardcoded-light-text]: ${cls.slice(0, 80)}`);
        }
      }
    }

    expect(sub10Violations).toEqual([]);
    expect(disOpacityViolations).toEqual([]);
    expect(parentOpacityViolations).toEqual([]);
    expect(borderReserveViolations).toEqual([]);
    expect(enabledTransparentHoverViolations).toEqual([]);
    expect(badContrastClassViolations).toEqual([]);
  });

  it("無効状態・比較中・非テキスト層の実描画（renderToStaticMarkup）が不透明無効トークンと10px以上を満たす", () => {
    const noop = () => {};
    const htmls: Array<[string, string]> = [
      [
        "RetouchHealPanel(disabled)",
        renderToStaticMarkup(
          createElement(RetouchHealPanel, {
            state: {
              ...createDefaultLayerRetouchHealState(),
              activeMode: "clone_stamp",
              enabled: false,
            },
            layerName: "人物写真",
            paintActive: false,
            pickingCloneSource: true,
            disabled: true,
            onSetMode: noop,
            onUpdateBrushParams: noop,
            onTogglePaintActive: noop,
            onStartPickCloneSource: noop,
            onToggleEnabled: noop,
            onToggleShowBeforeOriginal: noop,
            onUndoLastStroke: noop,
            onClearStrokes: noop,
            onQuickDemoHeal: noop,
          }),
        ),
      ],
      [
        "DodgeBurnPanel(disabled)",
        renderToStaticMarkup(
          createElement(DodgeBurnPanel, {
            state: {
              ...createDefaultLayerDodgeBurnState(),
              enabled: false,
              showBeforeOriginal: true,
            },
            layerName: "人物写真",
            paintActive: true,
            disabled: true,
            onSetMode: noop,
            onSetRange: noop,
            onUpdateBrushParams: noop,
            onTogglePaintActive: noop,
            onToggleEnabled: noop,
            onToggleShowBeforeOriginal: noop,
            onUndoLastStroke: noop,
            onClearStrokes: noop,
          }),
        ),
      ],
      [
        "BlendIfPanel(disabled)",
        renderToStaticMarkup(
          createElement(BlendIfPanel, {
            config: { ...createDefaultBlendIfConfig(), enabled: false },
            layerName: "背景空",
            disabled: true,
            onChange: noop,
          }),
        ),
      ],
      [
        "TextWarpTelopPanel(disabled)",
        renderToStaticMarkup(
          createElement(TextWarpTelopPanel, {
            config: createDefaultTextWarpTelopConfig(),
            layerName: "見出し文字",
            isTextLayer: false,
            disabled: true,
            onChange: noop,
          }),
        ),
      ],
      [
        "PenCutoutPanel(disabled+bypassed)",
        renderToStaticMarkup(
          createElement(PenCutoutPanel, {
            config: {
              ...createDefaultPenCutoutConfig(),
              bypassed: true,
              points: [
                { id: "p1", x: 0.2, y: 0.2 },
                { id: "p2", x: 0.8, y: 0.2 },
                { id: "p3", x: 0.5, y: 0.8 },
              ],
            },
            layerName: "人物",
            editActive: false,
            disabled: true,
            onChange: noop,
            onToggleEditActive: noop,
          }),
        ),
      ],
      [
        "CropStraightenPanel(disabled)",
        renderToStaticMarkup(
          createElement(CropStraightenPanel, {
            canvasWidth: 1920,
            canvasHeight: 1080,
            config: { ...createDefaultCropStraightenConfig(), enabled: false },
            disabled: true,
            onChange: noop,
          }),
        ),
      ],
      [
        "VoiceCleanupPanel(open+disabled)",
        renderToStaticMarkup(
          createElement(VoiceCleanupPanel, {
            defaultOpen: true,
            disabled: true,
          }),
        ),
      ],
      [
        "SemanticPaintPanel(disabled)",
        renderToStaticMarkup(
          createElement(SemanticPaintPanel, {
            projectId: "ux-v23-test",
            layerId: null,
            layerName: "線画",
            disabled: true,
          }),
        ),
      ],
    ];

    for (const [name, html] of htmls) {
      expect(html, `${name} should have no sub-10px class`).not.toMatch(
        /text-\[(?:[6-9](?:\.\d+)?px)\]/,
      );
      expect(html, `${name} should have no disabled:opacity-<100`).not.toMatch(
        /disabled:opacity-(?!100\b)\d+/,
      );
      expect(html, `${name} should use opaque disabled foreground token`).toContain(
        "disabled:text-[var(--select-fg-disabled)]",
      );
      expect(html, `${name} should use disabled:opacity-100`).toContain("disabled:opacity-100");
    }
  });

  it("暗め・明るめ双方の配色でα合成後のコントラスト比（文字>=4.5:1・非テキスト>=3.0:1）を満たす", () => {
    const css = readSrc("src/styles/theme.css");
    const dark = parseCssVars(css, /:root\s*\{([\s\S]*?)\n\}/);
    const lightOverrides = parseCssVars(css, /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);
    const light = { ...dark, ...lightOverrides };

    for (const [themeName, v] of [
      ["dark", dark],
      ["light", light],
    ] as const) {
      const surface = parseColor(v["--bg-surface"]);
      const panel = parseColor(v["--bg-panel"]);

      const checks: Array<[string, Rgba, Rgba]> = [
        [
          "tone-blue-fg on accent-tint/surface",
          parseColor(v["--tone-blue-fg"]),
          composite(parseColor(v["--accent-tint"]), surface),
        ],
        [
          "tone-blue-fg on accent-tint/panel",
          parseColor(v["--tone-blue-fg"]),
          composite(parseColor(v["--accent-tint"]), panel),
        ],
        [
          "accent-on-solid on accent-focus",
          parseColor(v["--accent-on-solid"]),
          parseColor(v["--accent-focus"]),
        ],
        [
          "btn-danger-fg on btn-danger-bg/surface",
          parseColor(v["--btn-danger-fg"]),
          composite(parseColor(v["--btn-danger-bg"]), surface),
        ],
        [
          "tone-amber-fg on tone-amber-bg/surface",
          parseColor(v["--tone-amber-fg"]),
          composite(parseColor(v["--tone-amber-bg"]), surface),
        ],
        [
          "tone-cyan-fg on tone-cyan-bg/surface",
          parseColor(v["--tone-cyan-fg"]),
          composite(parseColor(v["--tone-cyan-bg"]), surface),
        ],
        [
          "tone-emerald-fg on tone-emerald-bg/surface",
          parseColor(v["--tone-emerald-fg"]),
          composite(parseColor(v["--tone-emerald-bg"]), surface),
        ],
        [
          "select-fg-disabled on select-bg-disabled",
          parseColor(v["--select-fg-disabled"]),
          parseColor(v["--select-bg-disabled"]),
        ],
      ];

      for (const [label, fg, bg] of checks) {
        const cr = contrastRatio(fg, bg);
        expect(cr, `${themeName} ${label} = ${cr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }

      // 全8色タグ tintRgba × text-primary >= 4.5:1
      for (const tag of CLIP_COLOR_TAGS) {
        const bg = composite(parseColor(tag.tintRgba), surface);
        const fg = parseColor(v["--text-primary"]);
        const cr = contrastRatio(fg, bg);
        expect(
          cr,
          `${themeName} tag ${tag.id} tintRgba = ${cr.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    // 色タグドット上のチェックアイコン（非テキストUI >= 3.0:1 WCAG 1.4.11）
    for (const tag of CLIP_COLOR_TAGS) {
      const darkCheck =
        tag.id === "orange" || tag.id === "apricot" || tag.id === "lime" || tag.id === "teal";
      const iconFg = parseColor(darkCheck ? "#0f172a" : "#ffffff");
      const cr = contrastRatio(iconFg, parseColor(tag.swatchHex));
      expect(cr, `tag dot check ${tag.id} = ${cr.toFixed(2)}:1`).toBeGreaterThanOrEqual(3.0);
    }
  });

  it("コンパイル済みCSS（存在時）でdisabled不透明トークン宣言が生成され有効/ホバーより後ろで評価される", () => {
    const assetsDir = path.join(ROOT, "dist", "assets");
    if (!fs.existsSync(assetsDir)) return;
    const cssFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".css"));
    expect(cssFiles.length).toBeGreaterThan(0);
    const compiled = fs.readFileSync(path.join(assetsDir, cssFiles[0]), "utf8");

    const idxBorderTransparent = compiled.indexOf(".border-transparent{");
    const idxDisabledBorder = compiled.indexOf(
      ".disabled\\:border-\\[var\\(--select-border-disabled\\)\\]:disabled{",
    );
    const idxDisabledBg = compiled.indexOf(
      ".disabled\\:bg-\\[var\\(--select-bg-disabled\\)\\]:disabled{",
    );
    const idxDisabledText = compiled.indexOf(
      ".disabled\\:text-\\[var\\(--select-fg-disabled\\)\\]:disabled{",
    );
    const idxDisabledOp100 = compiled.indexOf(".disabled\\:opacity-100:disabled{");

    expect(idxBorderTransparent).toBeGreaterThan(-1);
    expect(idxDisabledBorder).toBeGreaterThan(idxBorderTransparent);
    expect(idxDisabledBg).toBeGreaterThan(-1);
    expect(idxDisabledText).toBeGreaterThan(-1);
    expect(idxDisabledOp100).toBeGreaterThan(-1);
  });

  it("Neonレビュー指摘の回帰防止: マルチカム配色・常時暗ステージ・CTAホバー・全disabled要素・バッジ合成明暗差を検証", () => {
    // 1. DEFAULT_MULTICAM_ANGLE_COLORS + active #dc2626: 輝度切替後の前景色が WCAG AA >= 4.5:1
    for (const hex of [...DEFAULT_MULTICAM_ANGLE_COLORS, "#dc2626"]) {
      const bg = parseColor(hex);
      const whiteCr = contrastRatio(parseColor("#ffffff"), bg);
      const darkCr = contrastRatio(parseColor("#0f172a"), bg);
      const chosenCr = Math.max(whiteCr, darkCr);
      expect(
        chosenCr,
        `multicam color ${hex} best ink = ${chosenCr.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // 2. 全16ファイルで solid accent CTA に hover:bg-[var(--tone-blue-bg-hover)] を併用しない
    for (const rel of TARGET_FILES) {
      const src = readSrc(rel);
      expect(src, `${rel} must not combine accent-on-solid with tone-blue-bg-hover`).not.toMatch(
        /bg-\[var\(--accent-focus\)\][^"`\n]*text-\[var\(--accent-on-solid\)\][^"`\n]*hover:bg-\[var\(--tone-blue-bg-hover\)\]/,
      );
    }

    // 3. MulticamSwitcherPanel の動的 hex に text-white を固定しない
    const multicam = readSrc("src/features/timeline/MulticamSwitcherPanel.tsx");
    expect(multicam).toContain("contrastInkForHex(angle.colorHex)");
    expect(multicam).toContain("contrastInkForHex(segment.colorHex)");
    expect(multicam).not.toMatch(/font-mono text-\[10px\] font-bold text-white/);
    expect(multicam).not.toMatch(/text-\[10px\] font-semibold text-white/);

    // 4. SourceMonitorPanel の常時暗ステージ内にテーマ連動 --text-* を使わない
    const sourceMon = readSrc("src/features/timeline/SourceMonitorPanel.tsx");
    const audioStageMatch = sourceMon.match(
      /data-testid="source-monitor-audio-stage"[\s\S]*?<\/div>\s*<\/div>/,
    );
    expect(audioStageMatch).not.toBeNull();
    expect(audioStageMatch?.[0]).not.toMatch(/text-\[var\(--text-(?:primary|secondary|muted)\)\]/);
    const fallbackStageMatch = sourceMon.match(
      /from-\[#17212e\][\s\S]*?loadedMediaItem\?\.resolution[\s\S]*?<\/div>/,
    );
    expect(fallbackStageMatch).not.toBeNull();
    expect(fallbackStageMatch?.[0]).not.toMatch(
      /text-\[var\(--text-(?:primary|secondary|muted)\)\]/,
    );

    // 5. 二重透過バッジ / 低コントラスト軸ラベル回帰防止
    expect(readSrc("src/features/photo/DodgeBurnPanel.tsx")).not.toContain(
      "bg-[var(--bg-canvas)]/20",
    );
    expect(readSrc("src/features/photo/PenCutoutPanel.tsx")).not.toContain(
      "bg-[var(--accent-focus)]/20",
    );
    expect(readSrc("src/features/timeline/KeyframeGraphEditor.tsx")).not.toContain(
      'fill="#767e8e"',
    );
    expect(readSrc("src/features/timeline/ClipAttributesTagsPanel.tsx")).toContain(
      "text-[var(--select-fg-disabled)]",
    );
  });
});
