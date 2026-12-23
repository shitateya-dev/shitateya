import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRangeSliderDraftController } from "../app/studioCanvasPointerGuards";
import type { StudioStateController } from "../app/useStudioState";
import { ColorSwatchesPanel } from "../features/photo/ColorSwatchesPanel";
import { colorSwatchesActions } from "../features/photo/colorSwatchesStore";
import { GradientPatternPanel } from "../features/photo/GradientPatternPanel";
import {
  applyGradientPreset,
  createDefaultLayerGradientPatternConfig,
  updateGradientStop,
} from "../features/photo/gradientPatternEngine";
import { gradientPatternActions } from "../features/photo/gradientPatternStore";
import {
  normalizeOptionBarColorHex,
  OptionBarIntegerInput,
  PhotoOptionBar,
  parseOptionBarIntegerDraft,
} from "../features/photo/PhotoOptionBar";
import {
  handlePhotoLayerShortcutKeyDown,
  handlePhotoToolBarKeyDown,
  PhotoToolBar,
} from "../features/photo/PhotoToolBar";
import { getPhotoProState, photoProActions } from "../features/photo/photoProStore";
import type { LayerDto_Serialize, ProjectSnapshotDto_Serialize } from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

const TARGET_FILES = [
  "src/features/photo/PhotoOptionBar.tsx",
  "src/features/photo/PhotoToolBar.tsx",
  "src/features/photo/ColorSwatchesPanel.tsx",
  "src/features/photo/GradientPatternPanel.tsx",
] as const;

function readTarget(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function makeLayer(overrides: Partial<LayerDto_Serialize> = {}): LayerDto_Serialize {
  return {
    id: "layer-1",
    name: "テストレイヤー",
    kind: "text",
    visible: true,
    locked: false,
    opacity: 1,
    blendMode: "normal",
    sourcePath: null,
    fillHex: null,
    transform: {
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      flipX: false,
      flipY: false,
    },
    effects: [],
    mask: null,
    textSpec: {
      text: "テスト",
      fontFamily: "Noto Sans JP",
      fontSize: 64,
      colorHex: "#FFD600",
      align: "center",
      lineHeight: 1.2,
      outlineColorHex: "#141518",
      outlineWidth: 2,
    },
    shapeSpec: null,
    ...overrides,
  } as unknown as LayerDto_Serialize;
}

function makeMockStudio(overrides: Partial<StudioStateController> = {}): StudioStateController {
  const layer = makeLayer();
  const project = {
    id: "proj-921",
    name: "品質点検プロジェクト",
    revision: 1,
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    crop: null,
    layers: [layer],
    masterAdjustment: null,
    historyCanUndo: false,
    historyCanRedo: false,
    previewUri: null,
  } as unknown as ProjectSnapshotDto_Serialize;

  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    workspace: "photo",
    activeStudioMode: "photo",
    density: "desktop",
    viewportWidth: 1280,
    project,
    selectedLayerId: layer.id,
    activeTool: "select",
    setActiveTool: noop,
    exportModalOpen: false,
    setExportModalOpen: noop,
    showRulers: true,
    setShowRulers: noop,
    compareBefore: false,
    setCompareBefore: noop,
    loadedImages: new Map(),
    applyCrop: asyncNoop,
    updateLayer: asyncNoop,
    addLayerOfKind: asyncNoop,
    ...overrides,
  } as unknown as StudioStateController;
}

describe("Issue #921: 写真編集スタジオ中核 4 ツール＆パネルの品質・安全・視認性・狭幅対応", () => {
  beforeEach(() => {
    photoProActions.setExtendedTool(null);
    photoProActions.resetFgBgColors();
    photoProActions.setMarqueeFeatherPx(0);
    photoProActions.setPathFeatherPx(0);
    photoProActions.setBrushSettings({ radiusPx: 24, opacity: 0.85, hardness: 0.65 });
    colorSwatchesActions.resetStore({ clearStorage: true });
    gradientPatternActions.resetStore({ clearStorage: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("シナリオ 1: 対象 4 ファイルに極小文字・低コントラスト無効・旧危険ホバー・透過ホバーが残らない", () => {
    for (const rel of TARGET_FILES) {
      const src = readTarget(rel);
      expect(src, `${rel} has <10px text`).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?)px\]/);
      expect(src, `${rel} has disabled:opacity-<100`).not.toMatch(
        /disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/,
      );
      expect(src, `${rel} has arbitrary disabled:opacity-[...]`).not.toMatch(/disabled:opacity-\[/);
      expect(src, `${rel} has hover:text-[var(--status-danger)]`).not.toContain(
        "hover:text-[var(--status-danger)]",
      );
      expect(src, `${rel} has hover:brightness-110`).not.toContain("hover:brightness-110");
      expect(src, `${rel} has hover:opacity-90`).not.toContain("hover:opacity-90");
    }
    // LiquifyPanel とは完全非重複
    const scenarioDoc = readTarget("docs/system/scenarios/photo-tools-qa-921.md");
    expect(scenarioDoc).toContain("LiquifyPanel.tsx");
    expect(scenarioDoc).toContain("#918");
  });

  it("シナリオ 2: PhotoOptionBar の数値正規化・境界値丸め・不正拒否とカラー正規化", () => {
    // 正常値・前後空白・全角数字
    expect(parseOptionBarIntegerDraft("24", 0, 100)).toBe(24);
    expect(parseOptionBarIntegerDraft("  １２  ", 0, 100)).toBe(12);
    expect(parseOptionBarIntegerDraft("０", 0, 100)).toBe(0);

    // 範囲外正整数はクランプ
    expect(parseOptionBarIntegerDraft("999", 0, 100)).toBe(100);
    expect(parseOptionBarIntegerDraft("５", 12, 320)).toBe(12);
    expect(parseOptionBarIntegerDraft("９９９", 12, 320)).toBe(320);

    // 負値・全角負値・小数・部分数値・指数表記・空欄・非数値は拒否
    expect(parseOptionBarIntegerDraft("-5", 0, 100)).toBeNull();
    expect(parseOptionBarIntegerDraft("－５", 0, 100)).toBeNull();
    expect(parseOptionBarIntegerDraft("12.5", 0, 100)).toBeNull();
    expect(parseOptionBarIntegerDraft("50px", 0, 100)).toBeNull();
    expect(parseOptionBarIntegerDraft("100abc", 0, 100)).toBeNull();
    expect(parseOptionBarIntegerDraft("1e2", 0, 100)).toBeNull();
    expect(parseOptionBarIntegerDraft("", 0, 100)).toBeNull();
    expect(parseOptionBarIntegerDraft("   ", 0, 100)).toBeNull();
    expect(parseOptionBarIntegerDraft("NaN", 0, 100)).toBeNull();
    expect(parseOptionBarIntegerDraft("Infinity", 0, 100)).toBeNull();

    // カラーピッカー HEX 正規化（小文字 6 桁）
    expect(normalizeOptionBarColorHex("#FFD600", "#000000")).toBe("#ffd600");
    expect(normalizeOptionBarColorHex("#AbC", "#000000")).toBe("#aabbcc");
    expect(normalizeOptionBarColorHex("invalid", "#4B8DF8")).toBe("#4b8df8");

    // 数値入力が type="text" inputMode="numeric" で描画される（Chromium badInput 対策）
    photoProActions.setExtendedTool("marquee");
    const marqueeHtml = renderToStaticMarkup(
      createElement(PhotoOptionBar, { studio: makeMockStudio() }),
    );
    expect(marqueeHtml).toContain('aria-label="選択範囲フェザー (px)"');
    expect(marqueeHtml).toContain('inputMode="numeric"');
    expect(marqueeHtml).not.toContain('type="number"');

    // 390px モバイルで折り返し可能（固定 h-[30px] のみを避け sm:h-[30px] + flex-wrap）
    expect(marqueeHtml).toContain("flex-wrap");
    expect(marqueeHtml).toContain("sm:flex-nowrap");
    expect(marqueeHtml).toContain("sm:h-[30px]");

    // スポイト・テキスト・シェイプでも小文字 6 桁 HEX 正規化と空白のみフォールバック
    photoProActions.setExtendedTool(null);
    photoProActions.setTextDraft({ colorHex: "#F4F6FA", text: "   " });
    const textHtml = renderToStaticMarkup(
      createElement(PhotoOptionBar, { studio: makeMockStudio({ activeTool: "text" }) }),
    );
    expect(textHtml).toContain('value="#f4f6fa"');

    const optSrc = readTarget("src/features/photo/PhotoOptionBar.tsx");
    expect(optSrc).toContain("useStudioRangeSliderDrafts");
    expect(optSrc).toContain("isImeComposingStudioKey");
    expect(optSrc).toContain("skipBlurCommitRef");
    expect(optSrc).toContain("sampledHexRef");
    expect(optSrc).toContain("copyRequestSeqRef");
    expect(optSrc).toContain("cancelSliderDrag(undefined, true)");
    expect(optSrc).toContain('proState.textDraft.text.trim() || "新規タイトルテキスト"');
    expect(optSrc).toContain("navigator.clipboard?.writeText");
    expect(optSrc).toContain('role="alert"');
    expect(optSrc).not.toContain("justify-end gap-1 overflow-x-auto");
    expect(optSrc).toContain("overflow-visible");

    // crop ツールでも 390px 折り返し flex-wrap が適用されている
    const cropHtml = renderToStaticMarkup(
      createElement(PhotoOptionBar, { studio: makeMockStudio({ activeTool: "crop" }) }),
    );
    expect(cropHtml).toContain("flex flex-wrap items-center gap-1 sm:flex-nowrap");
    // OptionBarIntegerInput が export されていることを確認せず未使用警告も防止
    expect(typeof OptionBarIntegerInput).toBe("function");
  });

  it("シナリオ 3: PhotoToolBar が event.repeat・IME・入力フォーカス中・モーダル中の誤爆を防ぐ", () => {
    const studioRef = {
      workspace: "photo" as const,
      activeStudioMode: "photo" as const,
      exportModalOpen: false,
      selectedLayerId: "layer-1",
    };
    const selectTool = vi.fn();
    const preventDefault = vi.fn();

    // repeat: true では X（色入替）も \（赤表示）も D（初期化）も誤動作しない
    const fgBefore = getPhotoProState().foregroundHex;
    const bgBefore = getPhotoProState().backgroundHex;
    expect(
      handlePhotoToolBarKeyDown(
        {
          key: "x",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          repeat: true,
          target: null,
          preventDefault,
        },
        studioRef,
        selectTool,
      ),
    ).toBe(false);
    expect(getPhotoProState().foregroundHex).toBe(fgBefore);
    expect(getPhotoProState().backgroundHex).toBe(bgBefore);

    // IME 変換中（isComposing / keyCode: 229）・モーダル開放中は誤爆しない
    expect(
      handlePhotoToolBarKeyDown(
        {
          key: "b",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          isComposing: true,
          target: null,
          preventDefault,
        },
        studioRef,
        selectTool,
      ),
    ).toBe(false);
    expect(
      handlePhotoToolBarKeyDown(
        {
          key: "b",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          keyCode: 229,
          target: null,
          preventDefault,
        },
        studioRef,
        selectTool,
      ),
    ).toBe(false);
    expect(
      handlePhotoToolBarKeyDown(
        {
          key: "b",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          target: null,
          preventDefault,
        },
        { ...studioRef, exportModalOpen: true },
        selectTool,
      ),
    ).toBe(false);
    expect(selectTool).not.toHaveBeenCalled();

    // 入力フォーカス中（INPUT）では単キーが誤爆しない
    const origHTMLElement = globalThis.HTMLElement;
    class FakeElement {
      tagName = "INPUT";
      isContentEditable = false;
    }
    vi.stubGlobal("HTMLElement", FakeElement);
    try {
      expect(
        handlePhotoToolBarKeyDown(
          {
            key: "b",
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            target: new FakeElement() as unknown as EventTarget,
            preventDefault,
          },
          studioRef,
          selectTool,
        ),
      ).toBe(false);
      expect(selectTool).not.toHaveBeenCalled();
    } finally {
      if (origHTMLElement === undefined) {
        vi.unstubAllGlobals();
      } else {
        vi.stubGlobal("HTMLElement", origHTMLElement);
      }
    }

    // 通常の X は動作する
    expect(
      handlePhotoToolBarKeyDown(
        {
          key: "x",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          repeat: false,
          target: null,
          preventDefault,
        },
        studioRef,
        selectTool,
      ),
    ).toBe(true);
    expect(getPhotoProState().foregroundHex).toBe(bgBefore);

    // レイヤー複製・削除も repeat: true で二重実行されない
    const onDuplicate = vi.fn();
    const onDelete = vi.fn();
    expect(
      handlePhotoLayerShortcutKeyDown(
        {
          key: "j",
          metaKey: false,
          ctrlKey: true,
          shiftKey: false,
          altKey: false,
          repeat: true,
          target: null,
          preventDefault,
        },
        studioRef,
        { id: "layer-1", locked: false },
        { onDuplicate, onDelete },
      ),
    ).toBe(false);
    expect(onDuplicate).not.toHaveBeenCalled();

    expect(
      handlePhotoLayerShortcutKeyDown(
        {
          key: "Backspace",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          repeat: true,
          target: null,
          preventDefault,
        },
        studioRef,
        { id: "layer-1", locked: false },
        { onDuplicate, onDelete },
      ),
    ).toBe(false);
    expect(onDelete).not.toHaveBeenCalled();

    // 大文字 HEX が渡されても <input type="color"> は小文字 6 桁 HEX で描画
    photoProActions.setForegroundHex("#ABC");
    photoProActions.setBackgroundHex("#141518");
    const toolBarHtml = renderToStaticMarkup(
      createElement(PhotoToolBar, { studio: makeMockStudio() }),
    );
    expect(toolBarHtml).toContain('value="#aabbcc"');
    expect(toolBarHtml).toContain('value="#141518"');
  });

  it("シナリオ 4: ColorSwatchesPanel のロック保護・タブ切詰・IME/エラー通知契約", () => {
    const layer = makeLayer({ locked: true });
    // 大量ブランド色を入れても 3 等分タブで溢れない truncate を持つ
    for (let i = 0; i < 12; i += 1) {
      const hex = `#${((0x112233 + i * 0x100804) & 0xffffff).toString(16).padStart(6, "0")}`;
      colorSwatchesActions.addCustomSwatch(hex, `ブランド${i}`);
    }
    colorSwatchesActions.setActiveColor("#FFD600");
    colorSwatchesActions.setContrastBg("#141518");

    const html = renderToStaticMarkup(
      createElement(ColorSwatchesPanel, {
        studio: makeMockStudio(),
        layer,
        disabled: true,
        initialOpen: true,
        hasTextTarget: true,
      }),
    );
    expect(html).toContain("ブランド色(12)");
    expect(html).toContain("truncate");
    expect(html).toContain('value="#ffd600"');
    expect(html).toContain('value="#141518"');

    const src = readTarget("src/features/photo/ColorSwatchesPanel.tsx");
    expect(src).toContain("レイヤーがロック中のため色を適用できません");
    expect(src).toContain('if (target !== "foreground" && (disabled || !onApplyColorToTarget))');
    expect(src).toContain('role={ioFeedback.tone === "warn" ? "alert" : "status"}');
    expect(src).toContain('role={statusNotice.tone === "warn" ? "alert" : "status"}');
    expect(src).toContain("isImeComposingStudioKey");
    expect(src).toContain("自動コピーを利用できません");
    expect(src).toContain("text-[10px] leading-snug");
    expect(src).not.toContain(
      'setIoFeedback({ tone: "ok", text: "出力欄のテキストを選択してコピーしてください" })',
    );
  });

  it("シナリオ 5: GradientPatternPanel の無効状態・中継点安定性・スライダー中断復元", () => {
    const cfg = applyGradientPreset("sunset_cinema", createDefaultLayerGradientPatternConfig());
    const disabledHtml = renderToStaticMarkup(
      createElement(GradientPatternPanel, {
        config: cfg,
        layerName: "見出し帯",
        disabled: true,
        onChange: () => {},
      }),
    );
    // disabled 時も編集系・削除・読込は無効化され、読取・共有系（JSON 共有 / 書出）は利用可能
    expect(disabledHtml).toContain("disabled:opacity-100");
    expect(disabledHtml).toContain("disabled:bg-[var(--select-bg-disabled)]");
    expect(disabledHtml).toContain("disabled:text-[var(--select-fg-disabled)]");
    expect(disabledHtml).not.toMatch(/gradient-custom-json-toggle[^>]*disabled/);
    expect(disabledHtml).not.toMatch(/gradient-custom-export-btn[^>]*disabled/);

    // 削除ボタンに disabled 属性が付いていることを確認（カスタムプリセット追加状態）
    gradientPatternActions.saveCustomGradientPreset("夕焼けテスト", cfg.gradient);
    const withCustomDisabledHtml = renderToStaticMarkup(
      createElement(GradientPatternPanel, {
        config: cfg,
        layerName: "見出し帯",
        disabled: true,
        onChange: () => {},
      }),
    );
    const delBtnMatch = withCustomDisabledHtml.match(
      /<button[^>]*data-testid="gradient-custom-delete-btn"[^>]*>/,
    );
    expect(delBtnMatch).not.toBeNull();
    expect(delBtnMatch?.[0]).toContain("disabled=");

    // 中継点を追い越し値でドラッグしてもドラフトコントローラが中断時は 0 コミットで復元する
    const commits: number[] = [];
    const controller = createRangeSliderDraftController({
      windowTarget: null,
    });
    expect(
      controller.beginDrag({
        key: "grad.stop.0",
        pointerId: 1,
        button: 0,
        originValue: 20,
        extra: undefined,
        onCommit: (v) => commits.push(v),
      }),
    ).toBe(true);
    controller.change({
      key: "grad.stop.0",
      value: 90, // 他の停止点を追い越す値
      originValue: 20,
      extra: undefined,
      onCommit: (v) => commits.push(v),
    });
    expect(commits).toEqual([]);
    expect(controller.getDraftEntry()).toEqual({ key: "grad.stop.0", value: 90 });
    expect(controller.cancelDrag(1, false)).toBe(true);
    expect(controller.getDraftEntry()).toBeNull();
    expect(commits).toEqual([]);

    // 確定時のみ 1 回コミットし updateGradientStop が正常に順序を更新できる
    controller.beginDrag({
      key: "grad.stop.0",
      pointerId: 2,
      button: 0,
      originValue: 20,
      extra: undefined,
      onCommit: (v) => commits.push(v),
    });
    controller.change({
      key: "grad.stop.0",
      value: 90,
      originValue: 20,
      extra: undefined,
      onCommit: (v) => commits.push(v),
    });
    expect(controller.commitDrag(2)).toBe(true);
    expect(commits).toEqual([90]);
    const reordered = updateGradientStop(cfg.gradient, 0, { offset: 0.9 });
    expect(reordered.stops.some((stop) => Math.abs(stop.offset - 0.9) < 0.005)).toBe(true);
    expect(
      reordered.stops.every(
        (stop, idx) => idx === 0 || stop.offset >= (reordered.stops[idx - 1]?.offset ?? 0),
      ),
    ).toBe(true);

    const src = readTarget("src/features/photo/GradientPatternPanel.tsx");
    expect(src).toContain("useStudioRangeSliderDrafts");
    expect(src).toContain("cancelSliderDrag(undefined, true)");
    expect(src).toContain("key={`stop-" + "$" + "{idx}`}");
    expect(src).toContain('role={customFeedback.tone === "warn" ? "alert" : "status"}');
    expect(src).toContain("isImeComposingStudioKey");
    expect(src).toContain("readOnly={disabled}");
    expect(src).toContain(
      "if (disabled) return;\n                        onChange(applyCustomGradientPreset(preset, config));",
    );
    expect(src).toContain(
      'if (disabled) return;\n                  onChange({\n                    ...config,\n                    activeTab: "gradient",\n                    gradient: addGradientStop(gradient),',
    );
    expect(src).toContain(
      'if (disabled) return;\n                        onChange({\n                          ...config,\n                          activeTab: "gradient",\n                          gradient: updateGradientStop(gradient, idx,',
    );
    expect(src).toContain(
      'if (disabled) return;\n                        onChange({\n                          ...config,\n                          activeTab: "gradient",\n                          gradient: removeGradientStop(gradient, idx),',
    );
    expect(src).not.toContain(
      'setCustomFeedback({ tone: "ok", text: "入力欄の JSON を選択してコピーしてください" })',
    );
  });
});
