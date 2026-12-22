import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MotionTrackingPanel } from "../features/tracking/MotionTrackingPanel";
import type { MotionTrackManualOverride } from "../features/tracking/motionTrackingMath";

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16),
  };
}

function relativeLuminance(rgb: Rgb): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

function contrastRatioHex(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(parseHexColor(fgHex));
  const l2 = relativeLuminance(parseHexColor(bgHex));
  return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
}

function parseCssVars(cssText: string, selectorRegex: RegExp): Record<string, string> {
  const match = cssText.match(selectorRegex);
  if (!match?.[1]) return {};
  const vars: Record<string, string> = {};
  for (const m of match[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const key = m[1]?.trim();
    const val = m[2]?.trim();
    if (key && val) vars[key] = val;
  }
  return vars;
}

function scanMotionTrackingViolations(source: string): string[] {
  const violations: string[] = [];
  if (/bg-\[#111317\]/.test(source)) violations.push("hardcoded-dark-bg:#111317");
  if (/text-\[#f08c5a\]|text-\[#5eb3f6\]/.test(source)) {
    violations.push("hardcoded-pastel-legend");
  }
  if (/bg-\[var\(--accent-focus\)\][^"]*text-white/.test(source)) {
    violations.push("hardcoded-white-on-accent-focus");
  }
  if (/text-\[var\(--text-muted\)\]/.test(source)) {
    violations.push("low-contrast-text-muted");
  }
  if (
    /aria-label=\{`[^`]*\$\{ov\.id\}/.test(source) ||
    /aria-label="[^"]*\bov_[a-zA-Z0-9_-]+/.test(source)
  ) {
    violations.push("internal-id-in-aria-label");
  }
  return violations;
}

describe("被写体追跡・手ブレ補正操作欄の両テーマ高コントラスト化と案内整理 利用者シナリオ (Issue #560)", () => {
  const repoRoot = path.resolve(__dirname, "../..");
  const themeCss = fs.readFileSync(path.join(repoRoot, "src/styles/theme.css"), "utf8");
  const panelSource = fs.readFileSync(
    path.join(repoRoot, "src/features/tracking/MotionTrackingPanel.tsx"),
    "utf8",
  );
  const darkVars = parseCssVars(themeCss, /:root\s*\{([\s\S]*?)\n\}/);
  const lightVars = parseCssVars(themeCss, /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);

  it("シナリオ 1 (クローズ条件 1): Light テーマの手ブレ補正適用内容欄・ブレ低減グラフ凡例・両グラフがテーマ連動トークンで WCAG AA (4.5:1 以上) を満たす", () => {
    const stabHtml = renderToStaticMarkup(
      createElement(MotionTrackingPanel, {
        tab: "stabilization",
        onAnalyzeRealStabilization: () => undefined,
      }),
    );

    // 1. 適用内容表示欄と両グラフに暗背景直書き (#111317) や固定淡色 (#f08c5a / #5eb3f6) がない
    expect(stabHtml).not.toContain("bg-[#111317]");
    expect(stabHtml).not.toContain("text-[#f08c5a]");
    expect(stabHtml).not.toContain("text-[#5eb3f6]");
    expect(stabHtml).toContain('data-testid="stab-ffmpeg-filter"');
    expect(stabHtml).toContain("bg-[var(--bg-surface)]");
    expect(stabHtml).toContain("text-[var(--text-primary)]");
    expect(stabHtml).toContain("text-[var(--tone-amber-fg)]");
    expect(stabHtml).toContain("text-[var(--tone-blue-fg)]");

    // 2. Light テーマ実測コントラスト比（すべて >= 4.5:1）
    const filterCr = contrastRatioHex(lightVars["--text-primary"], lightVars["--bg-surface"]);
    const legendBeforeCr = contrastRatioHex(lightVars["--tone-amber-fg"], lightVars["--bg-canvas"]);
    const legendAfterCr = contrastRatioHex(lightVars["--tone-blue-fg"], lightVars["--bg-canvas"]);
    const stabBtnCr = contrastRatioHex(lightVars["--accent-on-solid"], lightVars["--accent-focus"]);

    expect(filterCr).toBeGreaterThanOrEqual(4.5);
    expect(legendBeforeCr).toBeGreaterThanOrEqual(4.5);
    expect(legendAfterCr).toBeGreaterThanOrEqual(4.5);
    expect(stabBtnCr).toBeGreaterThanOrEqual(4.5);
  });

  it("シナリオ 2 (クローズ条件 2): Dark テーマの主要青い実行ボタン2件・適用済みバッジ・補助説明・指標見出し・OFF 切替がすべて WCAG AA (4.5:1 以上) を満たす", () => {
    const trackingHtml = renderToStaticMarkup(
      createElement(MotionTrackingPanel, {
        tab: "tracking",
        onAnalyzeRealMotionTrack: () => undefined,
      }),
    );
    const stabHtml = renderToStaticMarkup(
      createElement(MotionTrackingPanel, {
        tab: "stabilization",
        onAnalyzeRealStabilization: () => undefined,
      }),
    );

    // 青い主要実行ボタンが text-[var(--accent-on-solid)] を使用し、text-white / bg-[#111317] が残っていない
    expect(trackingHtml).toContain("text-[var(--accent-on-solid)]");
    expect(stabHtml).toContain("text-[var(--accent-on-solid)]");
    expect(trackingHtml).not.toContain("text-white");
    expect(stabHtml).not.toContain("text-white");
    expect(trackingHtml).not.toContain("bg-[#111317]");
    expect(trackingHtml).not.toContain("text-[var(--text-muted)]");
    expect(stabHtml).not.toContain("text-[var(--text-muted)]");

    // Dark テーマ実測コントラスト比（すべて >= 4.5:1）
    const darkBlueBtnCr = contrastRatioHex(
      darkVars["--accent-on-solid"],
      darkVars["--accent-focus"],
    );
    const darkSecOnSurfaceCr = contrastRatioHex(
      darkVars["--text-secondary"],
      darkVars["--bg-surface"],
    );
    const darkSecOnPanelCr = contrastRatioHex(darkVars["--text-secondary"], darkVars["--bg-panel"]);
    const darkSecOnCanvasCr = contrastRatioHex(
      darkVars["--text-secondary"],
      darkVars["--bg-canvas"],
    );
    const darkLegendBeforeCr = contrastRatioHex(
      darkVars["--tone-amber-fg"],
      darkVars["--bg-canvas"],
    );
    const darkLegendAfterCr = contrastRatioHex(darkVars["--tone-blue-fg"], darkVars["--bg-canvas"]);

    expect(darkBlueBtnCr).toBeGreaterThanOrEqual(4.5);
    expect(darkSecOnSurfaceCr).toBeGreaterThanOrEqual(4.5);
    expect(darkSecOnPanelCr).toBeGreaterThanOrEqual(4.5);
    expect(darkSecOnCanvasCr).toBeGreaterThanOrEqual(4.5);
    expect(darkLegendBeforeCr).toBeGreaterThanOrEqual(4.5);
    expect(darkLegendAfterCr).toBeGreaterThanOrEqual(4.5);
  });

  it("シナリオ 3 (クローズ条件 3): 削除ボタンの読み上げ案内から内部 ID を排除し、コントラスト・直書き色・内部 ID 検査の空振り防止（負の検証）が成立する", () => {
    const manualOverrides: MotionTrackManualOverride[] = [
      {
        id: "ov_internal_secret_9981",
        startMs: 500,
        endMs: 1500,
        offsetX: 24,
        offsetY: -12,
        mode: "relative_offset",
        featherMs: 120,
        enabled: true,
        keyframes: [],
        label: "部分区間テスト補正",
      },
    ];

    const trackingHtml = renderToStaticMarkup(
      createElement(MotionTrackingPanel, {
        tab: "tracking",
        clipDurationMs: 5000,
        manualOverrides,
      }),
    );

    // 読み上げ案内が時間区間ベースの日本語であり内部管理記号を含まない
    expect(trackingHtml).toContain('aria-label="手動補正区間 0.50秒〜1.50秒 を削除"');
    expect(trackingHtml).not.toContain('aria-label="手動補正区間 ov_internal_secret_9981 を削除"');

    // 実ソースに対する回帰スキャンは 0 件
    expect(scanMotionTrackingViolations(panelSource)).toEqual([]);

    // 空振り防止の負の検証 (a): 修正前の破綻ペアは必ず WCAG AA (4.5) 未満として不合格検知される
    expect(contrastRatioHex("#334155", "#111317")).toBeLessThan(4.5);
    expect(contrastRatioHex("#5eb3f6", "#eef1f6")).toBeLessThan(4.5);
    expect(contrastRatioHex("#f08c5a", "#eef1f6")).toBeLessThan(4.5);
    expect(contrastRatioHex("#ffffff", "#4b8df8")).toBeLessThan(4.5);

    // 空振り防止の負の検証 (b): 意図的に違反を混入したソースは 4 項目すべて検知される
    const brokenSample = `
      <div className="bg-[#111317] text-[var(--text-muted)]">
        <span className="text-[#f08c5a]">補正前</span>
        <button className="bg-[var(--accent-focus)] text-white" aria-label="手動補正区間 ov_abc123 を削除">X</button>
      </div>
    `;
    expect(scanMotionTrackingViolations(brokenSample)).toEqual([
      "hardcoded-dark-bg:#111317",
      "hardcoded-pastel-legend",
      "hardcoded-white-on-accent-focus",
      "low-contrast-text-muted",
      "internal-id-in-aria-label",
    ]);
  });
});
