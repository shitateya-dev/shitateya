import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCutReviewSummaryMarkdown,
  CutReviewComparePanel,
  clampReviewLocalFrame,
  filterReviewAnnotations,
  getCutFrameCount,
  localFrameIndexToMs,
  msToLocalFrameIndex,
  normalizeAnnotationMarkup,
  normalizeCutReviewAnnotations,
  resolveCutVersionActionKind,
  resolveNextOpenAnnotationId,
  storyboardActions,
} from "../features/storyboard";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, " ");
}

afterEach(() => {
  storyboardActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("絵コンテ版比較・図形注釈・返信スレッド・未完了巡回レビュー改善 利用者シナリオ (Issue #562)", () => {
  it("シナリオ 1（クローズ条件1）: 並べて・スプリット・交互切替の3比較モードで両版注釈と版履歴順の採用・差し戻しが正しく判定・表示され、個別差し戻しが他カットと共通最新へ波及しない", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_review_562_s1";
    const session = storyboardActions.setActiveProject(projectId);
    const [cut1, cut2, cut3] = session.cuts;
    expect(cut2.cutCode).toBe("C-002");
    expect(cut2.versions.length).toBeGreaterThanOrEqual(2);

    const v1 = cut2.versions[0];
    const v2 = cut2.versions[1];
    // デフォルトでは C-002 は v2 が採用中
    expect(cut2.activeVersionId).toBe(v2.versionId);

    // 1. 履歴順ベース判定: v2 採用中なら左右どちらへ置いても v1 は rollback・v2 は active
    expect(resolveCutVersionActionKind(cut2.versions, v2.versionId, v1.versionId)).toBe("rollback");
    expect(resolveCutVersionActionKind(cut2.versions, v2.versionId, v2.versionId)).toBe("active");

    // 負の検証: v1 採用中のときに新しい v2 を選んでも rollback とは誤判定されず adopt になる
    expect(resolveCutVersionActionKind(cut2.versions, v1.versionId, v2.versionId)).toBe("adopt");
    expect(resolveCutVersionActionKind(cut2.versions, v1.versionId, v1.versionId)).toBe("active");

    // 2. 並べて / スプリット / 交互切替（A/B フリップ）の 3 モードそれぞれで UI を描画検証
    const sharedProps = {
      cuts: session.cuts,
      selectedCutId: cut2.cutId,
      playheadMs: 4_000,
      fps: 30,
      annotations: session.annotations,
      sharedReferenceMaster: session.sharedReferenceMaster,
      onSelectCut: vi.fn(),
      onSetPlayheadMs: vi.fn(),
      onRegisterCutVersion: vi.fn(() => null),
      onAdoptCutVersion: vi.fn(),
      onRollbackCutVersion: vi.fn(),
      onSetCutVersionStatus: vi.fn(),
      onAddAnnotation: vi.fn(() => null),
      onEditAnnotationInstruction: vi.fn(() => true),
      onAddAnnotationReply: vi.fn(() => null),
      onSetAnnotationStatus: vi.fn(),
      onRemoveAnnotation: vi.fn(),
      onJumpToAnnotation: vi.fn(() => null),
    };

    const sideHtml = renderToStaticMarkup(
      createElement(CutReviewComparePanel, { ...sharedProps, initialCompareMode: "side-by-side" }),
    );
    expect(sideHtml).toContain('data-testid="compare-mode-side-by-side-btn"');
    expect(sideHtml).toContain('data-testid="compare-mode-split-btn"');
    expect(sideHtml).toContain('data-testid="compare-mode-flip-btn"');
    expect(sideHtml).toContain('data-testid="cut-review-adopt-left-btn"');
    expect(sideHtml).toContain("このカットだけ v1 へ差し戻し");
    expect(sideHtml).toContain('data-testid="cut-review-adopt-right-btn-active-badge"');

    // スプリット比較: 左版(v1)と右版(v2)の両注釈が同時描画され、下部アクションバーから採否・差し戻し可能
    const splitHtml = renderToStaticMarkup(
      createElement(CutReviewComparePanel, { ...sharedProps, initialCompareMode: "split" }),
    );
    expect(splitHtml).toContain('data-testid="cut-review-compare-split"');
    expect(splitHtml).toContain('data-testid="cut-review-split-actions-bar"');
    expect(splitHtml).toContain('data-testid="cut-review-split-left-action"');
    expect(splitHtml).toContain('data-testid="cut-review-split-right-action-active-badge"');
    expect(splitHtml).toContain('data-testid="review-pin-ann_default_c002_expression"');
    expect(splitHtml).toContain('data-testid="review-pin-ann_default_c002_bag"');

    // 交互切替（A/B フリップ）比較: ワンクリック切替ボタンと採否操作が存在
    const flipHtml = renderToStaticMarkup(
      createElement(CutReviewComparePanel, { ...sharedProps, initialCompareMode: "flip" }),
    );
    expect(flipHtml).toContain('data-testid="cut-review-compare-flip"');
    expect(flipHtml).toContain('data-testid="cut-review-flip-toggle-btn"');
    expect(flipHtml).toContain('data-testid="cut-review-flip-action-active-badge"');

    // 3. C-002 のみを v1 へ個別差し戻し -> 他カット(C-001/C-003)と共通最新版は完全不変
    const c1Before = structuredClone(cut1);
    const c3Before = structuredClone(cut3);
    const masterBefore = structuredClone(session.sharedReferenceMaster);

    storyboardActions.rollbackCutVersion(cut2.cutId, v1.versionId, "v1 の表情を優先採用");
    const afterRollback = storyboardActions.setActiveProject(projectId);
    expect(afterRollback.cuts[1].activeVersionId).toBe(v1.versionId);
    expect(afterRollback.cuts[0]).toEqual(c1Before);
    expect(afterRollback.cuts[2]).toEqual(c3Before);
    expect(afterRollback.sharedReferenceMaster).toEqual(masterBefore);
  });

  it("シナリオ 2（クローズ条件2）: カット内 1 コマ前後送り (-1f/+1f) とカット切替時のフォームコマ番号クランプ同期により、短いカットへの範囲外誤登録を防げる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_review_562_s2";
    const session = storyboardActions.setActiveProject(projectId);
    const cut2 = session.cuts[1]; // C-002: 5.0s = 150f (0..149)
    const cut3 = session.cuts[2]; // C-003: 3.0s = 90f (0..89)
    const fps = 30;

    const c2Frames = getCutFrameCount(cut2.durationMs, fps);
    const c3Frames = getCutFrameCount(cut3.durationMs, fps);
    expect(c2Frames).toBe(150);
    expect(c3Frames).toBe(90);

    // 1. -1f / +1f ステップと境界クランプ (0f 未満・149f 超過にならず、30fps/24fps で 1 コマずつ確実に往復)
    const startFrame = 0;
    expect(clampReviewLocalFrame(startFrame - 1, c2Frames)).toBe(0);
    for (const f of [0, 1, 2, 3, 4, 29, 30, 148, 149]) {
      expect(msToLocalFrameIndex(localFrameIndexToMs(f, 30), 30)).toBe(f);
      expect(msToLocalFrameIndex(localFrameIndexToMs(f, 24), 24)).toBe(f);
    }
    const nextFrame = clampReviewLocalFrame(startFrame + 1, c2Frames);
    expect(nextFrame).toBe(1);
    expect(clampReviewLocalFrame(149 + 1, c2Frames)).toBe(149);

    // 2. C-002 の 120f にいた状態から、尺の短い C-003 (0..89f) へ切り替えたときのフォーム同期・クランプ
    const prevDraftFrame = 120;
    expect(clampReviewLocalFrame(prevDraftFrame, c2Frames)).toBe(120);
    // 負の検証: C-003 に前カットの 120f を持ち込もうとしても最大コマ 89f へ安全にクランプされる
    const syncedFrameForC3 = clampReviewLocalFrame(prevDraftFrame, c3Frames);
    expect(syncedFrameForC3).toBe(89);
    expect(clampReviewLocalFrame(Number.NaN, c3Frames)).toBe(0);
    expect(clampReviewLocalFrame(-15, c3Frames)).toBe(0);

    // UI に -1f / +1f ボタンと現在コマ表示が描画されること
    const html = renderToStaticMarkup(
      createElement(CutReviewComparePanel, {
        cuts: session.cuts,
        selectedCutId: cut3.cutId,
        playheadMs: 9_000, // C-003 先頭 (4000 + 5000)
        fps,
        annotations: session.annotations,
        sharedReferenceMaster: session.sharedReferenceMaster,
        onSelectCut: vi.fn(),
        onSetPlayheadMs: vi.fn(),
        onRegisterCutVersion: vi.fn(() => null),
        onAdoptCutVersion: vi.fn(),
        onRollbackCutVersion: vi.fn(),
        onSetCutVersionStatus: vi.fn(),
        onAddAnnotation: vi.fn(() => null),
        onEditAnnotationInstruction: vi.fn(() => true),
        onAddAnnotationReply: vi.fn(() => null),
        onSetAnnotationStatus: vi.fn(),
        onRemoveAnnotation: vi.fn(),
        onJumpToAnnotation: vi.fn(() => null),
      }),
    );
    expect(html).toContain('data-testid="cut-review-step-prev-frame-btn"');
    expect(html).toContain('data-testid="cut-review-step-next-frame-btn"');
    expect(html).toContain('data-testid="cut-review-local-frame-readout"');
    expect(html).toContain("0f / 90f");
    expect(html).toContain('max="89"');
  });

  it("シナリオ 3（クローズ条件3）: 囲み枠・矢印注釈、指示インライン編集、返信スレッド、担当者絞り込み・未完了巡回・日本語サマリー生成と永続化復元が後方互換を保って完結する", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_review_562_s3";
    const initial = storyboardActions.setActiveProject(projectId);
    const cut2 = initial.cuts[1];
    const v1 = cut2.versions[0];
    const v2 = cut2.versions[1];

    // 1. 負の検証: 0 幅の囲み枠・0 距離の矢印は視認可能な最小サイズへ安全正規化される
    const tinyBox = normalizeAnnotationMarkup({ kind: "box", x: 0.96, y: 0.95, w: 0, h: 0 });
    expect(tinyBox?.kind).toBe("box");
    if (tinyBox?.kind === "box") {
      expect(tinyBox.w).toBeGreaterThanOrEqual(0.08);
      expect(tinyBox.h).toBeGreaterThanOrEqual(0.08);
      expect(tinyBox.x + tinyBox.w).toBeLessThanOrEqual(1);
      expect(tinyBox.y + tinyBox.h).toBeLessThanOrEqual(1);
    }

    const tinyArrow = normalizeAnnotationMarkup({
      kind: "arrow",
      fromX: 0.5,
      fromY: 0.5,
      toX: 0.5,
      toY: 0.5,
    });
    expect(tinyArrow?.kind).toBe("arrow");
    if (tinyArrow?.kind === "arrow") {
      expect(
        Math.hypot(tinyArrow.toX - tinyArrow.fromX, tinyArrow.toY - tinyArrow.fromY),
      ).toBeGreaterThanOrEqual(0.03);
    }

    // 負の検証: 空文面の修正指示登録は拒否される
    const rejectedEmpty = storyboardActions.addReviewAnnotation({
      cutId: cut2.cutId,
      localFrameIndex: 30,
      targetVersionId: v2.versionId,
      locationPin: { x: 0.4, y: 0.4 },
      assignee: "作画・佐藤",
      instruction: "   ",
    });
    expect(rejectedEmpty).toBeNull();

    // 2. 囲み枠注釈と矢印注釈を登録
    const boxAnn = storyboardActions.addReviewAnnotation({
      cutId: cut2.cutId,
      localFrameIndex: 48,
      targetVersionId: v2.versionId,
      locationPin: { x: 0.5, y: 0.36 },
      markup: { kind: "box", x: 0.36, y: 0.24, w: 0.28, h: 0.24 },
      assignee: "作画・佐藤",
      instruction: "額と前髪のハイライト範囲を囲み枠内へ少し広げる。",
      status: "open",
    });
    const arrowAnn = storyboardActions.addReviewAnnotation({
      cutId: cut2.cutId,
      localFrameIndex: 62,
      targetVersionId: v1.versionId,
      locationPin: { x: 0.64, y: 0.44 },
      markup: { kind: "arrow", fromX: 0.48, fromY: 0.42, toX: 0.72, toY: 0.44 },
      assignee: "演出・鈴木",
      instruction: "矢印方向へ視線を 5 度ほど流す。",
      status: "open",
    });
    expect(boxAnn).not.toBeNull();
    expect(arrowAnn).not.toBeNull();
    if (!boxAnn || !arrowAnn) return;

    // 3. 指示文面のインライン編集（空文字は拒否し元文面を保護、正常文面は更新）
    expect(storyboardActions.editReviewAnnotationInstruction(boxAnn.annotationId, "   ")).toBe(
      false,
    );
    expect(
      storyboardActions.editReviewAnnotationInstruction(
        boxAnn.annotationId,
        "額と前髪のハイライトを囲み枠の右上側まで広げてツヤを強調してください。",
      ),
    ).toBe(true);

    // 4. 返信スレッドの追記（空返信は拒否、正常返信は時系列追記）
    expect(storyboardActions.addReviewAnnotationReply(boxAnn.annotationId, "作画・佐藤", "")).toBe(
      null,
    );
    const reply1 = storyboardActions.addReviewAnnotationReply(
      boxAnn.annotationId,
      "作画・佐藤",
      "眉の角度を 3° 上げてハイライト範囲を広げて v3 候補へ反映済みです。",
    );
    expect(reply1).not.toBeNull();

    // 5. 担当者別絞り込み・未完了巡回・日本語サマリー（内部 ID 非露出）
    const activeSession = storyboardActions.setActiveProject(projectId);
    const satoOnly = filterReviewAnnotations(activeSession.annotations, activeSession.cuts, 30, {
      filter: "all",
      assignee: "作画・佐藤",
    });
    expect(satoOnly.length).toBeGreaterThanOrEqual(2);
    expect(satoOnly.every((a) => a.assignee === "作画・佐藤")).toBe(true);

    // 既存 1 件を確認済みにして、未完了巡回が確認済みを飛ばして循環することを確かめる
    storyboardActions.setReviewAnnotationStatus("ann_default_c002_bag", "resolved");
    const afterResolve = storyboardActions.setActiveProject(projectId);
    const openFirst = resolveNextOpenAnnotationId(afterResolve.annotations, null, 1);
    expect(openFirst).toBe("ann_default_c002_expression");
    const openSecond = resolveNextOpenAnnotationId(afterResolve.annotations, openFirst, 1);
    expect(openSecond).toBe(boxAnn.annotationId);
    const openThird = resolveNextOpenAnnotationId(afterResolve.annotations, openSecond, 1);
    expect(openThird).toBe(arrowAnn.annotationId);
    const wrappedPrev = resolveNextOpenAnnotationId(afterResolve.annotations, openFirst, -1);
    expect(wrappedPrev).toBe(arrowAnn.annotationId);

    const summary = buildCutReviewSummaryMarkdown(afterResolve.annotations, afterResolve.cuts, 30);
    expect(summary).toContain("# 絵コンテ版比較・修正指示サマリー");
    expect(summary).toContain("作画・佐藤");
    expect(summary).toContain("演出・鈴木");
    expect(summary).toContain("囲み枠");
    expect(summary).toContain("矢印");
    expect(summary).toContain("眉の角度を 3° 上げて");
    // 内部 ID 非露出の厳格確認
    expect(summary).not.toMatch(/\b(ann_|cut_|ver_|rep_)/);

    // 6. 旧データ（markup/replies なしのピン注釈）の後方互換と localStorage 永続化→再読込復元
    const legacyNormalized = normalizeCutReviewAnnotations([
      {
        annotationId: "ann_legacy_pin",
        cutId: cut2.cutId,
        localFrameIndex: 12,
        targetVersionId: v1.versionId,
        locationPin: { x: 0.3, y: 0.3 },
        assignee: "旧データ担当",
        instruction: "旧形式ピン注釈の互換確認",
        status: "open",
      },
    ]);
    expect(legacyNormalized).toHaveLength(1);
    expect(legacyNormalized[0].markup).toBeUndefined();
    expect(legacyNormalized[0].replies).toBeUndefined();

    const reloaded = storyboardActions.reloadFromStorage(projectId);
    const restoredBox = reloaded.annotations.find((a) => a.annotationId === boxAnn.annotationId);
    const restoredArrow = reloaded.annotations.find(
      (a) => a.annotationId === arrowAnn.annotationId,
    );
    expect(restoredBox?.markup).toEqual({ kind: "box", x: 0.36, y: 0.24, w: 0.28, h: 0.24 });
    expect(restoredBox?.instruction).toContain("右上側まで広げてツヤを強調");
    expect(restoredBox?.replies).toHaveLength(1);
    expect(restoredBox?.replies?.[0].author).toBe("作画・佐藤");
    expect(restoredBox?.replies?.[0].body).toContain("眉の角度を 3° 上げて");
    expect(restoredArrow?.markup).toEqual({
      kind: "arrow",
      fromX: 0.48,
      fromY: 0.42,
      toX: 0.72,
      toY: 0.44,
    });

    // 7. 実パネル描画で囲み枠 SVG・矢印 SVG・返信スレッド・絞り込み・巡回・コピーボタンと内部 ID 非露出を検証
    const html = renderToStaticMarkup(
      createElement(CutReviewComparePanel, {
        cuts: reloaded.cuts,
        selectedCutId: cut2.cutId,
        playheadMs: 4_000,
        fps: 30,
        annotations: reloaded.annotations,
        sharedReferenceMaster: reloaded.sharedReferenceMaster,
        onSelectCut: vi.fn(),
        onSetPlayheadMs: vi.fn(),
        onRegisterCutVersion: vi.fn(() => null),
        onAdoptCutVersion: vi.fn(),
        onRollbackCutVersion: vi.fn(),
        onSetCutVersionStatus: vi.fn(),
        onAddAnnotation: vi.fn(() => null),
        onEditAnnotationInstruction: vi.fn(() => true),
        onAddAnnotationReply: vi.fn(() => null),
        onSetAnnotationStatus: vi.fn(),
        onRemoveAnnotation: vi.fn(),
        onJumpToAnnotation: vi.fn(() => null),
      }),
    );
    expect(html).toContain(`data-testid="review-markup-box-${boxAnn.annotationId}"`);
    expect(html).toContain(`data-testid="review-markup-arrow-${arrowAnn.annotationId}"`);
    expect(html).toContain(`data-testid="annotation-replies-${boxAnn.annotationId}"`);
    expect(html).toContain('data-testid="review-assignee-filter"');
    expect(html).toContain('data-testid="review-prev-open-btn"');
    expect(html).toContain('data-testid="review-next-open-btn"');
    expect(html).toContain('data-testid="review-copy-summary-btn"');
    expect(html).toContain('data-testid="review-markup-tool-pin"');
    expect(html).toContain('data-testid="review-markup-tool-box"');
    expect(html).toContain('data-testid="review-markup-tool-arrow"');
    const visibleText = stripTags(html);
    expect(visibleText).not.toMatch(/\b(ann_|cut_|ver_|rep_)[a-zA-Z0-9_-]+/);
  });
});
