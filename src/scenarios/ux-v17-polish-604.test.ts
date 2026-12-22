import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { ColorMatchWipePanel } from "../features/color/ColorMatchWipePanel";
import { createDefaultColorMatchWipeState } from "../features/color/clipColorMatchStore";
import { ColorNodeGraphPanel } from "../features/timeline/ColorNodeGraphPanel";
import { createDefaultColorNodeGraph } from "../features/timeline/colorNodeGraphEngine";
import { DepthCameraStudioModal } from "../features/timeline/DepthCameraStudioModal";
import { depthCameraStoreActions } from "../features/timeline/depthCameraStore";
import { getKaraokeStylePreset } from "../features/timeline/karaokeSubtitleEngine";
import { PreviewCacheDiagnosticsPanel } from "../features/timeline/PreviewCacheDiagnosticsPanel";
import { buildLocalPreviewCachePlan } from "../features/timeline/previewCacheStore";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

function srgbChannelToLinear(value: number): number {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function hexLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

function contrastRatioHex(fgHex: string, bgHex: string): number {
  const l1 = hexLuminance(fgHex);
  const l2 = hexLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function makeNonEmptyTimeline(): TimelineSnapshotDto_Serialize {
  return {
    projectId: "proj-604",
    width: 1920,
    height: 1080,
    fps: 30,
    totalDurationMs: 4000,
    activeMixPreset: "full_mix",
    audibleTrackIds: [],
    tracks: [
      {
        id: "v1",
        name: "V1",
        kind: "video",
        locked: false,
        muted: false,
        visible: true,
        volumeDb: 0,
        clips: [
          {
            id: "c1",
            name: "clip_1",
            sourcePath: "/assets/clip_1.mp4",
            startMs: 0,
            durationMs: 4000,
            sourceInMs: 0,
            transform: {
              cropX: 0,
              cropY: 0,
              cropWidth: 1,
              cropHeight: 1,
              zoom: 1,
              panX: 0,
              panY: 0,
              rotationDeg: 0,
            },
            fadeInMs: 0,
            fadeOutMs: 0,
            speed: 1,
            opacity: 1,
            gainDb: 0,
            muted: false,
            grade: {
              exposure: 0,
              contrast: 0,
              saturation: 0,
              temperature: 0,
              highlights: 0,
              shadows: 0,
              vignette: 0,
            },
            transitionOut: null,
          },
        ],
        subtitleCues: [],
        keyframes: [],
      },
    ],
    duckingRules: [],
    revision: 1,
  } as unknown as TimelineSnapshotDto_Serialize;
}

describe("Issue #604: 明暗両テーマ視認性・診断見出し整合・ラベル非切れ", () => {
  it("ColorMatchWipePanel の補正前・補正後ラベルは常に暗い HUD 面と高コントラスト前景色を使う", () => {
    const html = renderToStaticMarkup(
      createElement(ColorMatchWipePanel, {
        config: createDefaultColorMatchWipeState(),
        onChange: () => {},
      }),
    );
    expect(html).toContain('data-testid="wipe-first-side-badge"');
    expect(html).toContain("bg-[var(--canvas-hud-bg)]");
    expect(html).toContain("text-[var(--canvas-hud-muted)]");
    expect(html).toContain("text-[var(--canvas-hud-fg)]");
    expect(html).not.toContain("bg-[rgba(18,19,22,0.8)]");
  });

  it("ColorNodeGraphPanel の状態札・バイパスボタン・並列テンプレート札は暗色固定クラスを含まずテーマ追従トークンを使う", () => {
    const base = createDefaultColorNodeGraph();
    const bypassedGraph = {
      ...base,
      topology: "parallel" as const,
      nodes: base.nodes.map((node, idx) => (idx === 0 ? { ...node, bypassed: true } : node)),
    };
    const html = renderToStaticMarkup(
      createElement(ColorNodeGraphPanel, {
        graph: bypassedGraph,
        liveStatus: {
          primaryModified: false,
          hslEnabled: false,
          powerWindowEnabled: false,
          lutActive: false,
        },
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
    expect(html).not.toContain("text-amber-200");
    expect(html).not.toContain("text-emerald-300");
    expect(html).not.toContain("text-rose-200");
    expect(html).not.toContain("bg-amber-500/20");
    expect(html).not.toContain("bg-emerald-500/20");
    expect(html).toContain("var(--tone-amber-fg)");
    expect(html).toContain("var(--tone-amber-bg)");
    expect(html).toContain("バイパス中");
  });

  it("バラエティ強調カラオケ字幕の黄色文字×赤帯が WCAG AA（4.5:1 以上）を満たす", () => {
    const variety = getKaraokeStylePreset("variety");
    expect(variety).toBeTruthy();
    if (!variety) return;
    const ratio = contrastRatioHex(variety.activeHighlightColor, variety.activePillColor);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("プレビューキャッシュ診断画面の見出し件数（5指標）が表の 5 行と一致する", () => {
    const timeline = makeNonEmptyTimeline();
    const plan = buildLocalPreviewCachePlan({
      timeline,
      scale: "half",
    });
    const html = renderToStaticMarkup(
      createElement(PreviewCacheDiagnosticsPanel, {
        open: true,
        onClose: () => {},
        timeline,
        plan,
      }),
    );
    expect(html).toContain("修正前後の 5 指標比較・許容範囲判定");
    expect(html).not.toContain("4 指標比較");
    const rowMatches = html.match(/data-testid="cache-verdict-row-/g) ?? [];
    expect(rowMatches.length).toBe(5);
  });

  it("DepthCameraStudioModal の上面奥行き図で端 Z（-5.0 / +6.5）かつ 10 文字ラベルの背景ピルが viewBox 0..520 内に収まる", () => {
    const timeline = makeNonEmptyTimeline();
    const farClip = {
      ...timeline.tracks[0].clips[0],
      id: "clip_far",
      name: "非常に長い背景建物の名前テスト（見本）",
    };
    const nearClip = {
      ...timeline.tracks[0].clips[0],
      id: "clip_near",
      name: "非常に長い前景の花束の名前テスト（見本）",
    };
    const multiTimeline: TimelineSnapshotDto_Serialize = {
      ...timeline,
      tracks: [{ ...timeline.tracks[0], clips: [farClip, nearClip] }],
    };
    depthCameraStoreActions.reset();
    depthCameraStoreActions.setEnabled(true);
    depthCameraStoreActions.setClipPlane("clip_far", { enabled: true, depthZ: -5.0 });
    depthCameraStoreActions.setClipPlane("clip_near", { enabled: true, depthZ: 6.5 });

    const studioStub = {
      timeline: multiTimeline,
      playheadMs: 0,
      selectedClipId: "clip_far",
      setPlayheadMs: () => {},
    } as unknown as StudioStateController;

    const html = renderToStaticMarkup(
      createElement(DepthCameraStudioModal, {
        studio: studioStub,
        open: true,
        onClose: () => {},
      }),
    );

    const pillMatches = Array.from(
      html.matchAll(
        /data-testid="depth-map-plane-\d+".*?<rect x="([^"]+)" y="[^"]+" width="([^"]+)"/g,
      ),
    );
    expect(pillMatches.length).toBe(2);
    for (const match of pillMatches) {
      const rectX = Number.parseFloat(match[1]);
      const rectW = Number.parseFloat(match[2]);
      expect(rectX).toBeGreaterThanOrEqual(0);
      expect(rectX + rectW).toBeLessThanOrEqual(520);
    }
    depthCameraStoreActions.reset();
  });

  it("関連コンポーネントが暗色固定・低コントラストの旧指定を撤廃し、二重破線枠を持つ", () => {
    const root = resolve(process.cwd());
    const canvasModalSrc = readFileSync(
      resolve(root, "src/features/photo/CanvasSizeModal.tsx"),
      "utf-8",
    );
    expect(canvasModalSrc).toContain('stroke="#0f172a"');
    expect(canvasModalSrc).toContain('stroke="#f8fafc"');

    const onionSrc = readFileSync(resolve(root, "src/features/photo/OnionSkinPanel.tsx"), "utf-8");
    expect(onionSrc).toContain('data-testid="onion-skin-delete-frame-btn"');
    expect(onionSrc).toContain("text-[var(--btn-danger-fg)]");

    const sbWorkspaceSrc = readFileSync(
      resolve(root, "src/features/storyboard/StoryboardWorkspace.tsx"),
      "utf-8",
    );
    expect(sbWorkspaceSrc).not.toContain("bg-[var(--accent-tint)] text-[var(--accent-focus)]");
    expect(sbWorkspaceSrc).toContain("text-[var(--status-danger-on-solid)]");

    const sbStripSrc = readFileSync(
      resolve(root, "src/features/storyboard/StoryboardCutStrip.tsx"),
      "utf-8",
    );
    expect(sbStripSrc).not.toContain("bg-[var(--accent-tint)] text-[var(--accent-focus)]");
    expect(sbStripSrc).toContain("text-[var(--tone-blue-fg)]");
  });
});
