import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isImeComposingStudioKey } from "../app/studioCanvasPointerGuards";
import {
  invokeTopModalEscapeHandler,
  isStudioBlockingModalOpen,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  isValidLutPreviewSourceImage,
  LutBrowserPanel,
  readLutTextFileSafely,
  sanitizeLutDownloadFilename,
} from "../features/color/LutBrowserPanel";
import {
  generateUniqueSubtitleCueId,
  normalizeHexColor6,
  normalizeSubtitleNumericInput,
  parseStrictSubtitleNumber,
  readSubtitleTextFileSafely,
  SubtitleInspectorTab,
} from "../features/timeline/SubtitleInspectorTab";
import type { SubtitleCueDto } from "../generated/bindings";

const REPO_ROOT = process.cwd();
const SUBTITLE_SRC_PATH = resolve(REPO_ROOT, "src/features/timeline/SubtitleInspectorTab.tsx");
const LUT_SRC_PATH = resolve(REPO_ROOT, "src/features/color/LutBrowserPanel.tsx");

function makeCue(overrides: Partial<SubtitleCueDto> = {}): SubtitleCueDto {
  return {
    id: overrides.id ?? "cue_1",
    startMs: overrides.startMs ?? 0,
    endMs: overrides.endMs ?? 3000,
    text: overrides.text ?? "テスト字幕",
    style: {
      fontFamily: "Noto Sans JP",
      fontSize: 42,
      fontWeight: 700,
      letterSpacing: 0,
      colorHex: "#ffffff",
      outlineColorHex: "#000000",
      outlineWidth: 2,
      backgroundHex: "#000000",
      backgroundOpacity: 0.45,
      position: "bottom",
      animation: "none",
      typewriterRevealMs: null,
      offsetX: null,
      offsetY: null,
      ...(overrides.style ?? {}),
    },
  };
}

function makeMinimalStudio(
  cues: SubtitleCueDto[] = [makeCue()],
  projectId = "proj_977_a",
): StudioStateController {
  const timeline = {
    id: "tl_1",
    name: "Main",
    fpsNum: 30,
    fpsDen: 1,
    totalDurationMs: 10000,
    audioMixPreset: "standard",
    tracks: [
      {
        id: "sub_1",
        name: "S1",
        kind: "subtitle",
        muted: false,
        solo: false,
        hidden: false,
        locked: false,
        clips: [],
        subtitleCues: cues,
        defaultSubtitleStyle: null,
      },
    ],
    markers: [],
    beatMarkersMs: [],
  };

  return {
    project: {
      id: projectId,
      name: "Test Project",
      canvas: { width: 1920, height: 1080 },
    },
    timeline,
    playheadMs: 500,
    monitorAspectId: "landscape_16_9",
    selectedSubtitleCueId: cues[0]?.id ?? null,
    setSelectedSubtitleCueId: vi.fn(),
    setPlayheadMs: vi.fn(),
    upsertSubtitleCue: vi.fn(async () => ({})),
    removeSubtitleCue: vi.fn(async () => ({})),
    importSubtitlesSrt: vi.fn(async () => ({})),
    exportSubtitlesSrt: vi.fn(async () => ""),
    addTrack: vi.fn(async () => ({})),
    syncSubtitleKaraoke: vi.fn(async () => {}),
    syncDefaultKaraokeSubtitle: vi.fn(async () => {}),
  } as unknown as StudioStateController;
}

describe("Issue #977: SubtitleInspectorTab & LutBrowserPanel 入力安全性・非同期保護・視認性シナリオ", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("シナリオ 1-1: 全角数字・小数点・符号の正規化と、部分数値・指数表記・16進・非有限・範囲外の厳密判定", () => {
    expect(normalizeSubtitleNumericInput("　－１２３．５　")).toBe("-123.5");
    expect(normalizeSubtitleNumericInput("＋４５．０")).toBe("+45.0");
    expect(normalizeSubtitleNumericInput("ー５００")).toBe("-500");

    // 正常値（全角・小数・負値許可）
    expect(parseStrictSubtitleNumber("１．５", { min: 0, clamp: false })).toBe(1.5);
    expect(
      parseStrictSubtitleNumber("－５００", { integer: true, allowNegative: true, clamp: false }),
    ).toBe(-500);
    expect(parseStrictSubtitleNumber("ー０", { allowNegative: true, clamp: false })).toBe(0);

    // 拒否されるべき入力: 空欄・部分数値・指数・16進・非有限・小数(整数欄)・負値(非許可欄)
    const badInputs = [
      "",
      "   ",
      "50px",
      "100abc",
      "1e3",
      "1E-2",
      "0x10",
      "0b10",
      "NaN",
      "Infinity",
      "-Infinity",
      ".",
      "-",
    ];
    for (const raw of badInputs) {
      expect(
        parseStrictSubtitleNumber(raw, { min: -1000, max: 1000, allowNegative: true, clamp: true }),
        `Should reject ${JSON.stringify(raw)}`,
      ).toBeNull();
    }
    expect(parseStrictSubtitleNumber("12.5", { integer: true, clamp: false })).toBeNull();
    expect(
      parseStrictSubtitleNumber("-5", { min: 0, allowNegative: false, clamp: false }),
    ).toBeNull();

    // クランプモード vs 拒否モード
    expect(parseStrictSubtitleNumber("-999", { min: -70, max: -5, clamp: true })).toBe(-70);
    expect(parseStrictSubtitleNumber("999", { min: -70, max: -5, clamp: true })).toBe(-5);
    expect(parseStrictSubtitleNumber("999", { min: 1, max: 40, clamp: true })).toBe(40);
    expect(parseStrictSubtitleNumber("0.5", { min: 1, max: 40, clamp: true })).toBe(1);
    expect(parseStrictSubtitleNumber("999", { min: 0.2, max: 100, clamp: false })).toBeNull();
    expect(parseStrictSubtitleNumber("0.1", { min: 0.2, clamp: false })).toBeNull();
  });

  it("シナリオ 1-2: カラーピッカーの #rrggbb 小文字6桁正規化（3桁展開・大文字・アルファ付き/不正フォールバック）", () => {
    expect(normalizeHexColor6("#fff", "#000000")).toBe("#ffffff");
    expect(normalizeHexColor6(" #F0a ", "#000000")).toBe("#ff00aa");
    expect(normalizeHexColor6("#AABBCC", "#000000")).toBe("#aabbcc");
    expect(normalizeHexColor6("#123456", "#ffffff")).toBe("#123456");

    // アルファ付き・不正形式はフォールバック
    expect(normalizeHexColor6("#ff00ff88", "#ffffff")).toBe("#ffffff");
    expect(normalizeHexColor6("#f0a8", "#000000")).toBe("#000000");
    expect(normalizeHexColor6("red", "#ffffff")).toBe("#ffffff");
    expect(normalizeHexColor6("", "#000000")).toBe("#000000");
    expect(normalizeHexColor6(null, "#112233")).toBe("#112233");
    // fallback 自体が不正でも小文字6桁に収束する
    expect(normalizeHexColor6("invalid", "BAD")).toBe("#000000");

    // 実コンポーネント SSR で不正色指定が安全な #rrggbb として出力されること
    const cue = makeCue({
      style: {
        ...makeCue().style,
        colorHex: " #F0a ",
        outlineColorHex: "#ff00ff88",
        backgroundHex: "invalid",
      },
    });
    const html = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio: makeMinimalStudio([cue]) }),
    );
    expect(html).toContain('value="#ff00aa"');
    expect(html).toContain('value="#000000"');
    expect(html).not.toContain('value=" #F0a "');
    expect(html).not.toContain('value="#ff00ff88"');
    expect(html).not.toContain('value="invalid"');
  });

  it("シナリオ 1-3: IME 変換判定・LIFO Escape 先取りと解除後の誤点灯防止", () => {
    expect(isImeComposingStudioKey({ key: "Enter", isComposing: true })).toBe(true);
    expect(isImeComposingStudioKey({ key: "Enter", nativeEvent: { isComposing: true } })).toBe(
      true,
    );
    expect(isImeComposingStudioKey({ key: "Enter", keyCode: 229 })).toBe(true);
    expect(isImeComposingStudioKey({ key: "Escape", nativeEvent: { keyCode: 229 } })).toBe(true);
    expect(isImeComposingStudioKey({ key: "Enter", isComposing: false, keyCode: 13 })).toBe(false);

    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);
    const events: string[] = [];
    const unregisterModal = registerModalEscapeHandler(() => events.push("modal"));
    const unregisterInput = registerModalEscapeHandler(() => events.push("input"));

    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(true);
    // LIFO: フォーカス中の入力欄が背後モーダルより先に Escape を消費する
    expect(invokeTopModalEscapeHandler()).toBe(true);
    expect(events).toEqual(["input"]);

    // 入力欄 blur / disabled 解除後はモーダルが閉じる
    unregisterInput();
    expect(invokeTopModalEscapeHandler()).toBe(true);
    expect(events).toEqual(["input", "modal"]);

    unregisterModal();
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);
  });

  it("シナリオ 2-1: 同ティック連続追加でも一意な字幕 ID を生成できる", () => {
    vi.spyOn(Date, "now").mockReturnValue(1700000000000);
    const ids = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      ids.add(generateUniqueSubtitleCueId([]));
    }
    expect(ids.size).toBe(20);
  });

  it("シナリオ 2-2: ファイル安全読込（file.text() 拒否・同期例外・FileReader onerror/onabort/同期例外）", async () => {
    // 正常 file.text()
    const okRead = await readSubtitleTextFileSafely({ text: async () => "hello" });
    expect(okRead).toEqual({ ok: true, text: "hello" });

    // reject
    const rejectRead = await readLutTextFileSafely({
      text: async () => {
        throw new Error("disk error");
      },
    });
    expect(rejectRead.ok).toBe(false);

    // 同期例外
    const syncThrowRead = await readSubtitleTextFileSafely({
      text: () => {
        throw new Error("sync throw");
      },
    });
    expect(syncThrowRead.ok).toBe(false);

    // FileReader フォールバック: onerror / onabort / onload
    class FakeFileReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      static mode: "load" | "error" | "abort" | "throw" = "load";
      readAsText() {
        if (FakeFileReader.mode === "throw") {
          throw new Error("boom");
        }
        queueMicrotask(() => {
          if (FakeFileReader.mode === "load") {
            this.result = "loaded-via-fr";
            this.onload?.();
          } else if (FakeFileReader.mode === "error") {
            this.onerror?.();
          } else {
            this.onabort?.();
          }
        });
      }
    }
    vi.stubGlobal("FileReader", FakeFileReader);
    const blobLike = new Blob(["abc"]);
    Object.defineProperty(blobLike, "text", { value: undefined });

    FakeFileReader.mode = "load";
    expect(await readLutTextFileSafely(blobLike as unknown as File)).toEqual({
      ok: true,
      text: "loaded-via-fr",
    });

    FakeFileReader.mode = "error";
    expect((await readSubtitleTextFileSafely(blobLike as unknown as File)).ok).toBe(false);

    FakeFileReader.mode = "abort";
    expect((await readLutTextFileSafely(blobLike as unknown as File)).ok).toBe(false);

    FakeFileReader.mode = "throw";
    expect((await readSubtitleTextFileSafely(blobLike as unknown as File)).ok).toBe(false);
  });

  it("シナリオ 3-1: LUT 破損 sourceImage 検証と安全ファイル名生成", () => {
    expect(
      isValidLutPreviewSourceImage({
        width: 4,
        height: 4,
        data: new Uint8ClampedArray(4 * 4 * 4),
      }),
    ).toBe(true);
    expect(isValidLutPreviewSourceImage(null)).toBe(false);
    expect(
      isValidLutPreviewSourceImage({ width: 0, height: 4, data: new Uint8ClampedArray(0) }),
    ).toBe(false);
    expect(
      isValidLutPreviewSourceImage({ width: -2, height: 4, data: new Uint8ClampedArray(32) }),
    ).toBe(false);
    expect(
      isValidLutPreviewSourceImage({
        width: Number.NaN,
        height: 4,
        data: new Uint8ClampedArray(32),
      }),
    ).toBe(false);
    expect(
      isValidLutPreviewSourceImage({
        width: Number.POSITIVE_INFINITY,
        height: 4,
        data: new Uint8ClampedArray(32),
      }),
    ).toBe(false);
    expect(
      isValidLutPreviewSourceImage({ width: 2.5, height: 2, data: new Uint8ClampedArray(40) }),
    ).toBe(false);
    expect(
      isValidLutPreviewSourceImage({ width: 4, height: 4, data: new Uint8ClampedArray(12) }),
    ).toBe(false);

    expect(sanitizeLutDownloadFilename("../bad:name*?.cube")).toBe("_bad_name_.cube");
    expect(sanitizeLutDownloadFilename("   ")).toBe("lut.cube");

    // 破損 sourceImage でも SSR が例外を起こさない
    const html = renderToStaticMarkup(
      createElement(LutBrowserPanel, {
        selectedLutId: "kodak-2383",
        intensity: 0.7,
        bypassed: false,
        sourceImage: { width: 0, height: -1, data: new Uint8ClampedArray(0) },
        onChange: () => {},
      }),
    );
    expect(html).toContain('data-testid="lut-preview-canvas"');
  });

  it("シナリオ 3-2: LutBrowserPanel disabled={true} 時に全操作要素が無効属性と不透明無効色を持つ", () => {
    const html = renderToStaticMarkup(
      createElement(LutBrowserPanel, {
        selectedLutId: "kodak-2383",
        intensity: 0.8,
        bypassed: false,
        disabled: true,
        onChange: () => {},
      }),
    );

    const mustBeDisabledTestIds = [
      "lut-search-input",
      "lut-sort-select",
      "lut-filter-favorites-btn",
      "lut-collection-toggle-btn",
      "lut-file-input",
      "lut-import-button",
      "lut-export-button",
      "lut-note-input",
      "lut-note-save-btn",
      "lut-duplicate-btn",
    ];
    for (const testId of mustBeDisabledTestIds) {
      const idx = html.indexOf(`data-testid="${testId}"`);
      expect(idx, `Missing ${testId}`).toBeGreaterThanOrEqual(0);
      const tagStart = html.lastIndexOf("<", idx);
      const tagEnd = html.indexOf(">", idx);
      const tag = html.slice(tagStart, tagEnd + 1);
      expect(tag, `${testId} must be disabled`).toContain('disabled=""');
    }

    // 字幕編集側の数値入力は text input + inputMode（全角・小数・確定取消対応）で描画される
    const subHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, {
        studio: makeMinimalStudio([
          makeCue({
            style: { ...makeCue().style, animation: "typewriter", typewriterRevealMs: 1200 },
          }),
        ]),
      }),
    );
    expect(subHtml).toContain('data-testid="subtitle-start-sec-input"');
    expect(subHtml).toContain('data-testid="subtitle-end-sec-input"');
    const twIdx = subHtml.indexOf('data-testid="subtitle-typewriter-reveal-ms-input"');
    expect(twIdx).toBeGreaterThanOrEqual(0);
    const twTag = subHtml.slice(subHtml.lastIndexOf("<", twIdx), subHtml.indexOf(">", twIdx) + 1);
    expect(twTag).toContain('type="text"');
    expect(twTag).toContain('inputMode="numeric"');
  });

  it("シナリオ 4-1: 両ファイルのテーマ視認性・固定色・10px未満文字・currentTarget 同期確保のソース規約", () => {
    for (const [label, filePath] of [
      ["SubtitleInspectorTab.tsx", SUBTITLE_SRC_PATH],
      ["LutBrowserPanel.tsx", LUT_SRC_PATH],
    ] as const) {
      const src = readFileSync(filePath, "utf8");
      expect(src, `${label} hover:brightness-110`).not.toContain("hover:brightness-110");
      expect(src, `${label} hover:text-[var(--status-danger)]`).not.toContain(
        "hover:text-[var(--status-danger)]",
      );
      expect(src, `${label} rgba(`).not.toMatch(/rgba\(/);
      expect(src, `${label} text-[<10px]`).not.toMatch(/text-\[(?:[0-9]|10\.5)px\]/);
      expect(src, `${label} disabled:opacity-<100`).not.toMatch(
        /disabled:opacity-(?:[0-9]|[1-9][0-9])\b/,
      );
      expect(src, `${label} var(--...)/alpha`).not.toMatch(/var\(--[a-z0-9-]+\)\]\/[0-9]{2,3}\b/);
      expect(src, `${label} must not rely on dist/assets`).not.toContain("dist/assets");
      expect(src, `${label} event.target.value = ""`).not.toMatch(/event\.target\.value\s*=\s*""/);
      expect(src, `${label} var(--...)/<alpha>`).not.toMatch(/\]\/[0-9]{2,3}\b/);
    }

    const lutSrc = readFileSync(LUT_SRC_PATH, "utf8");
    expect(lutSrc).toContain('role="status"');
    expect(lutSrc).toContain("copiedTimerRef");
    expect(lutSrc).toContain("revokeTimersRef");

    const subSrc = readFileSync(SUBTITLE_SRC_PATH, "utf8");
    expect(subSrc).toContain('data-testid="subtitle-srt-status"');
    expect(subSrc).toContain("downloadTimersRef");
  });
});
