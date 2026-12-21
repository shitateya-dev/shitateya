import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  createTitleTemplatesPanelActions,
  TitleTemplatesPanel,
} from "../features/timeline/TitleTemplatesPanel";
import {
  BUILTIN_TITLE_TEMPLATES,
  buildTitleInsertionPayload,
  CUSTOM_TITLE_TEMPLATES_STORAGE_KEY,
  createCustomTemplateFromOverrides,
  customTitleTemplatesStore,
  filterTitleTemplates,
  MAX_TITLE_DURATION_MS,
  MAX_TITLE_FONT_SIZE_PX,
  MIN_TITLE_DURATION_MS,
  MIN_TITLE_FONT_SIZE_PX,
  TITLE_TEMPLATE_CATEGORIES,
  type TitleInsertionPayload,
  type TitleTemplateCategory,
} from "../features/timeline/titleTemplatesEngine";

function createInMemoryStorage(initial?: Record<string, string>): Storage {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe("モーションタイトル・ローワーサードテンプレートライブラリ＆カスタマイザー 利用者シナリオ (Issue #187)", () => {
  it("シナリオ 1: 全 5 カテゴリの 10 種ビルトインテンプレートをカテゴリ切替と日英キーワード検索で正確に絞り込める", () => {
    expect(BUILTIN_TITLE_TEMPLATES.length).toBeGreaterThanOrEqual(10);

    // ID 重複がなく、全 5 カテゴリすべてに複数テンプレートが収録されていること
    const seenIds = new Set<string>();
    const countsByCategory = new Map<TitleTemplateCategory, number>();
    for (const template of BUILTIN_TITLE_TEMPLATES) {
      expect(seenIds.has(template.id)).toBe(false);
      seenIds.add(template.id);
      countsByCategory.set(template.category, (countsByCategory.get(template.category) ?? 0) + 1);
      expect(template.defaults.primaryText.trim().length).toBeGreaterThan(0);
      expect(template.defaults.accentColor).toMatch(/^#[0-9a-f]{6}$/i);
      expect(template.defaults.durationMs).toBeGreaterThanOrEqual(MIN_TITLE_DURATION_MS);
      expect(template.defaults.durationMs).toBeLessThanOrEqual(MAX_TITLE_DURATION_MS);
    }

    expect(TITLE_TEMPLATE_CATEGORIES.map((c) => c.id)).toEqual([
      "lower_third",
      "title_card",
      "callout",
      "social_cta",
      "kinetic_lyric",
    ]);

    for (const categoryMeta of TITLE_TEMPLATE_CATEGORIES) {
      const matched = filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, { category: categoryMeta.id });
      expect(matched.length).toBeGreaterThanOrEqual(2);
      expect(matched.every((t) => t.category === categoryMeta.id)).toBe(true);
    }

    // "all" フィルタは全件を返す
    expect(filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, { category: "all" })).toHaveLength(
      BUILTIN_TITLE_TEMPLATES.length,
    );

    // 日本語・英語キーワード検索で狙ったテンプレートが確実にヒットする
    expect(
      filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, { query: "ローワーサード" }).map((t) => t.id),
    ).toEqual(["builtin_lt_news_broadcast", "builtin_lt_editorial_speaker"]);

    expect(
      filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, { query: "YouTube" }).map((t) => t.id),
    ).toContain("builtin_sc_youtube_subscribe");

    expect(
      filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, { query: "karaoke" }).map((t) => t.id),
    ).toEqual(["builtin_kl_karaoke_highlight"]);

    // カテゴリとキーワードの複合絞り込み
    expect(
      filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, {
        category: "callout",
        query: "STEP",
      }).map((t) => t.id),
    ).toEqual(["builtin_co_step_badge"]);

    // 一致しない検索語では空配列になる
    expect(
      filterTitleTemplates(BUILTIN_TITLE_TEMPLATES, {
        category: "social_cta",
        query: "存在しないテンプレートXYZ",
      }),
    ).toEqual([]);
  });

  it("シナリオ 2: 見出し・色・秒数・演出の調整と異常入力の安全なクランプ/補完、16:9・9:16 キャンバス対応ペイロード生成が正確に機能する", () => {
    const broadcastTemplate = BUILTIN_TITLE_TEMPLATES.find(
      (t) => t.id === "builtin_lt_news_broadcast",
    );
    expect(broadcastTemplate).toBeDefined();
    if (!broadcastTemplate) return;

    // 1) 16:9 横型キャンバス (1920x1080) で通常カスタマイズした挿入ペイロード生成
    const payload16x9 = buildTitleInsertionPayload(
      broadcastTemplate,
      {
        primaryText: "山田 太郎",
        secondaryText: "シニアプロダクトリード",
        accentColor: "#2563EB",
        textColor: "#FFFFFF",
        backgroundOpacity: 0.75,
        fontSizePx: 48,
        durationMs: 5200,
        animationIn: "slide_up",
        animationOut: "fade_scale",
      },
      1920,
      1080,
      12_500,
    );

    expect(payload16x9.templateId).toBe("builtin_lt_news_broadcast");
    expect(payload16x9.startMs).toBe(12_500);
    expect(payload16x9.durationMs).toBe(5200);
    expect(payload16x9.endMs).toBe(17_700);
    expect(payload16x9.primaryText).toBe("山田 太郎");
    expect(payload16x9.secondaryText).toBe("シニアプロダクトリード");
    expect(payload16x9.combinedText).toBe("山田 太郎\nシニアプロダクトリード");
    expect(payload16x9.accentColor).toBe("#2563eb");
    expect(payload16x9.backgroundOpacity).toBe(0.75);
    expect(payload16x9.coordinates.orientation).toBe("landscape");
    expect(payload16x9.coordinates.anchorXPx).toBe(Math.round(0.14 * 1920));
    expect(payload16x9.coordinates.anchorYPx).toBe(Math.round(0.84 * 1080));
    expect(payload16x9.sanitizedWarnings).toEqual([]);

    // Timeline SubtitleCue と Photo TextLayer の両方へそのまま渡せる仕様になっていること
    expect(payload16x9.subtitleCue.startMs).toBe(12_500);
    expect(payload16x9.subtitleCue.endMs).toBe(17_700);
    expect(payload16x9.subtitleCue.text).toBe("山田 太郎\nシニアプロダクトリード");
    expect(payload16x9.subtitleCue.style.fontSize).toBe(48);
    expect(payload16x9.subtitleCue.style.animation).toBe("slide_up");
    expect(payload16x9.photoTextLayer.text).toBe("山田 太郎\nシニアプロダクトリード");
    expect(payload16x9.photoTextLayer.align).toBe("left");
    expect(payload16x9.animation.inPreset).toBe("slide_up");
    expect(payload16x9.animation.outPreset).toBe("fade_scale");
    expect(payload16x9.animation.keyframes.length).toBeGreaterThanOrEqual(4);
    expect(payload16x9.animation.keyframes[0].timeMs).toBe(12_500);
    expect(payload16x9.animation.keyframes[payload16x9.animation.keyframes.length - 1].timeMs).toBe(
      17_700,
    );

    // 2) 9:16 縦型ショート動画キャンバス (1080x1920) ではセーフエリアと最大幅が縦型基準へ適応する
    const shortsTemplate = BUILTIN_TITLE_TEMPLATES.find(
      (t) => t.id === "builtin_tc_vertical_shorts_hook",
    );
    expect(shortsTemplate).toBeDefined();
    if (!shortsTemplate) return;

    const payload9x16 = buildTitleInsertionPayload(
      shortsTemplate,
      {
        primaryText: "3秒でわかる色補正",
        secondaryText: "LUT 適用前の必須チェック",
      },
      1080,
      1920,
      1000,
    );

    expect(payload9x16.coordinates.orientation).toBe("portrait");
    expect(payload9x16.coordinates.anchorXPx).toBe(540);
    expect(payload9x16.coordinates.safeBoundsPx.left).toBe(108);
    expect(payload9x16.coordinates.safeBoundsPx.width).toBe(864);
    expect(payload9x16.coordinates.maxBoxWidthPx).toBeLessThanOrEqual(864);

    // 3) 異常値（空文字・極端な短尺/長尺・範囲外の文字サイズ/不透明度/座標・不正HEX・負の開始位置）が破綻なく補完される
    const sanitizedMin = buildTitleInsertionPayload(
      broadcastTemplate,
      {
        primaryText: "   \n\t  ",
        secondaryText: "",
        accentColor: "not-a-color",
        backgroundOpacity: -2.5,
        fontSizePx: 2,
        durationMs: 25,
        positionX: -0.5,
        positionY: 1.8,
        safeAreaPaddingPct: 10,
      },
      1920,
      1080,
      -500,
    );

    expect(sanitizedMin.primaryText).toBe(broadcastTemplate.defaults.primaryText);
    expect(sanitizedMin.secondaryText).toBe("");
    expect(sanitizedMin.combinedText).toBe(broadcastTemplate.defaults.primaryText);
    expect(sanitizedMin.accentColor).toBe(broadcastTemplate.defaults.accentColor);
    expect(sanitizedMin.backgroundOpacity).toBe(0);
    expect(sanitizedMin.resolvedSettings.fontSizePx).toBe(MIN_TITLE_FONT_SIZE_PX);
    expect(sanitizedMin.durationMs).toBe(MIN_TITLE_DURATION_MS);
    expect(sanitizedMin.startMs).toBe(0);
    expect(sanitizedMin.endMs).toBe(MIN_TITLE_DURATION_MS);
    expect(sanitizedMin.coordinates.normalizedX).toBe(0.1);
    expect(sanitizedMin.coordinates.normalizedY).toBe(0.9);
    expect(
      sanitizedMin.animation.inDurationMs + sanitizedMin.animation.outDurationMs,
    ).toBeLessThanOrEqual(MIN_TITLE_DURATION_MS);
    expect(sanitizedMin.sanitizedWarnings.length).toBeGreaterThanOrEqual(3);

    const sanitizedMax = buildTitleInsertionPayload(
      broadcastTemplate,
      {
        durationMs: 999_999,
        fontSizePx: 900,
        backgroundOpacity: 4.2,
      },
      1920,
      1080,
      2000,
    );
    expect(sanitizedMax.durationMs).toBe(MAX_TITLE_DURATION_MS);
    expect(sanitizedMax.resolvedSettings.fontSizePx).toBe(MAX_TITLE_FONT_SIZE_PX);
    expect(sanitizedMax.backgroundOpacity).toBe(1);
  });

  it("シナリオ 3: カスタムテンプレートの永続化・破損耐性・再選択・削除、および TitleTemplatesPanel の対話操作から onInsertTitle が正確に発火する", () => {
    // 1) 破損 JSON が保存されていてもクラッシュせず安全に空配列へフォールバックする
    const brokenStorage = createInMemoryStorage({
      [CUSTOM_TITLE_TEMPLATES_STORAGE_KEY]: "{corrupted-json[[",
    });
    expect(customTitleTemplatesStore.load(brokenStorage)).toEqual([]);

    // 2) カスタマイズしたテンプレートをマイテンプレートとして保存し、リロード相当の再読込後も復元・削除できる
    const storage = createInMemoryStorage();
    const baseCallout = BUILTIN_TITLE_TEMPLATES.find((t) => t.id === "builtin_co_pointer_box");
    expect(baseCallout).toBeDefined();
    if (!baseCallout) return;

    const customPreset = createCustomTemplateFromOverrides(
      baseCallout,
      {
        primaryText: "ここをクリック！",
        secondaryText: "書き出しプリセットを選択",
        accentColor: "#10b981",
        durationMs: 4200,
        animationIn: "pop_bounce",
      },
      { id: "custom_callout_export_tip", name: "書き出し解説コールアウト" },
    );

    const afterSave = customTitleTemplatesStore.save(customPreset, storage);
    expect(afterSave).toHaveLength(1);
    expect(afterSave[0].isCustom).toBe(true);

    // リロードを想定して新しい store 読み込みを実行
    const reloaded = customTitleTemplatesStore.load(storage);
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].id).toBe("custom_callout_export_tip");
    expect(reloaded[0].name).toBe("書き出し解説コールアウト");
    expect(reloaded[0].defaults.primaryText).toBe("ここをクリック！");
    expect(reloaded[0].defaults.accentColor).toBe("#10b981");
    expect(reloaded[0].defaults.durationMs).toBe(4200);

    // 3) TitleTemplatesPanel の対話ワークフロー（検索 -> 選択 -> カスタマイズ -> 9:16切替 -> 挿入 -> 保存 -> 削除）
    const insertedPayloads: TitleInsertionPayload[] = [];
    const onInsertTitle = vi.fn((payload: TitleInsertionPayload) => {
      insertedPayloads.push(payload);
    });
    const onCustomTemplatesChange = vi.fn();

    const controller = createTitleTemplatesPanelActions({
      canvasWidth: 1920,
      canvasHeight: 1080,
      playheadMs: 8500,
      storage,
      onInsertTitle,
      onCustomTemplatesChange,
    });

    // 起動時に永続化済みマイテンプレートが自動読込され、先頭に並んでいること
    expect(controller.getState().customTemplates).toHaveLength(1);
    expect(controller.getState().selectedTemplate.id).toBe("custom_callout_export_tip");

    // カテゴリ切替と選択 -> カスタマイズ -> 9:16 プレビュー切替 -> タイムラインへ挿入
    const socialList = controller.setCategory("social_cta");
    expect(socialList.map((t) => t.id)).toEqual([
      "builtin_sc_youtube_subscribe",
      "builtin_sc_social_handle",
    ]);

    controller.selectTemplate("builtin_sc_youtube_subscribe");
    controller.updateOverrides({
      primaryText: "高評価＆チャンネル登録！",
      secondaryText: "毎週金曜に編集テクを更新",
      accentColor: "#f97316",
      durationMs: 4800,
      animationIn: "wipe_bar",
    });
    controller.setPreviewAspect("9:16");

    const inserted = controller.insertSelectedTitle();
    expect(onInsertTitle).toHaveBeenCalledTimes(1);
    expect(insertedPayloads).toHaveLength(1);
    expect(inserted.templateId).toBe("builtin_sc_youtube_subscribe");
    expect(inserted.primaryText).toBe("高評価＆チャンネル登録！");
    expect(inserted.accentColor).toBe("#f97316");
    expect(inserted.startMs).toBe(8500);
    expect(inserted.endMs).toBe(13_300);
    expect(inserted.coordinates.orientation).toBe("portrait");
    expect(inserted.coordinates.canvasWidth).toBe(1080);
    expect(inserted.coordinates.canvasHeight).toBe(1920);
    expect(inserted.animation.inPreset).toBe("wipe_bar");

    // このカスタマイズ設定を新しいマイテンプレートとして保存
    const savedFromPanel = controller.saveAsCustomTemplate("縦型YouTube登録CTA");
    expect(savedFromPanel.isCustom).toBe(true);
    expect(savedFromPanel.name).toBe("縦型YouTube登録CTA");
    expect(customTitleTemplatesStore.load(storage)).toHaveLength(2);
    expect(onCustomTemplatesChange).toHaveBeenCalled();

    // TitleTemplatesPanel の実描画に全 5 カテゴリタブ・ライブプレビュー・カスタムバッジ・挿入ボタン・削除ボタンが現れること
    const panelState = controller.getState();
    const renderedHtml = renderToStaticMarkup(
      createElement(TitleTemplatesPanel, {
        canvasWidth: 1920,
        canvasHeight: 1080,
        playheadMs: 8500,
        storage,
        initialSelectedTemplateId: savedFromPanel.id,
        initialPreviewAspect: "9:16",
        onInsertTitle,
      }),
    );

    expect(renderedHtml).toContain('data-testid="title-templates-panel"');
    expect(renderedHtml).toContain('data-category-tab="lower_third"');
    expect(renderedHtml).toContain('data-category-tab="title_card"');
    expect(renderedHtml).toContain('data-category-tab="callout"');
    expect(renderedHtml).toContain('data-category-tab="social_cta"');
    expect(renderedHtml).toContain('data-category-tab="kinetic_lyric"');
    expect(renderedHtml).toContain('data-preview-aspect="9:16"');
    expect(renderedHtml).toContain("縦型YouTube登録CTA");
    expect(renderedHtml).toContain("高評価＆チャンネル登録！");
    expect(renderedHtml).toContain("タイムラインへ挿入");
    expect(renderedHtml).toContain("マイテンプレートとして保存");
    expect(renderedHtml).toContain('data-testid="title-delete-custom-button"');
    expect(renderedHtml).toContain(`マイ ${panelState.customTemplates.length}`);

    // 保存したマイテンプレートを削除するとストレージと一覧の両方から確実に消える
    const remainingAfterDelete = controller.deleteCustomTemplate(savedFromPanel.id);
    expect(remainingAfterDelete.map((t) => t.id)).toEqual(["custom_callout_export_tip"]);
    expect(customTitleTemplatesStore.load(storage).map((t) => t.id)).toEqual([
      "custom_callout_export_tip",
    ]);

    // もう1件も削除すると 0 件になる
    controller.deleteCustomTemplate("custom_callout_export_tip");
    expect(customTitleTemplatesStore.load(storage)).toEqual([]);
  });
});
