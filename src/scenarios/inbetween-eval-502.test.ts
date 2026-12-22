import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { bibleVersionActions } from "../features/bible/bibleVersionStore";
import { createWorldBibleEntry } from "../features/bible/worldBibleEngine";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { InbetweenEvalStudioModal } from "../features/photo/InbetweenEvalStudioModal";
import {
  auditCostumeDriftOnCandidate,
  buildInbetweenEvaluationReport,
  computeSceneEvaluationMetrics,
  createLicensedInbetweenScene,
  type InbetweenStroke,
  resolveComparisonFrameStrokes,
  verifySceneInvariants,
} from "../features/photo/inbetweenEvalEngine";
import {
  getInbetweenEvalState,
  inbetweenEvalActions,
  PHOTO_INBETWEEN_EVAL_STORAGE_KEY,
  resolveProjectInbetweenEval,
} from "../features/photo/inbetweenEvalStore";
import { OnionSkinPanel } from "../features/photo/OnionSkinPanel";
import {
  getOnionSkinState,
  onionSkinActions,
  resolveProjectOnionSkin,
} from "../features/photo/onionSkinStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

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
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

async function createMinimalProject(projectId: string): Promise<ProjectSnapshotDto_Serialize> {
  const client = createBrowserStudioClient();
  const base = await client.createProject({
    name: "中割り評価検証カット",
    canvas: {
      width: 1280,
      height: 720,
      fps: 24,
      backgroundHex: "#FFFFFF",
    },
  });
  const withLayer = await client.addLayer({
    projectId: base.id,
    name: "作画用紙",
    kind: "solid_fill",
    fillHex: "#FFFFFF",
  });
  return {
    ...withLayer,
    id: projectId,
  };
}

describe("Issue #502 利用者シナリオ: 前後原画参照の中割り補間・輪郭/隠れ不整合検出の評価", () => {
  const originalLocalStorage = globalThis.localStorage;

  afterEach(() => {
    inbetweenEvalActions.resetAllForTest(true);
    onionSkinActions.resetAllForTest(true);
    bibleVersionActions.resetAllForTests({ clearStorage: true });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("シナリオ 1（クローズ条件 1）: 許諾済み 3 シーンで手描き版と候補版を同速比較再生でき、輪郭崩れ・隠れ誤り自動検出と止め自動除外・外部非送信が成立する", () => {
    const projectId = "proj_inbetween_502_s1";
    inbetweenEvalActions.selectMotionKind("turnaround", projectId);

    const state = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);

    // 1. 3 種類の動きすべてが許諾済み・ローカル専用（外部送信 0 件）
    for (const kind of ["turnaround", "occlusion", "hold_acting"] as const) {
      const sc = state.scenes[kind];
      expect(sc.license.licensed).toBe(true);
      expect(sc.license.externalSendProhibited).toBe(true);
      expect(sc.externalTransmissionCount).toBe(0);
      expect(sc.frames.length).toBe(12);
    }

    // 2. 並置比較 / スプリット比較と 24fps / 12fps 切替・同期コマ送りが連動する
    inbetweenEvalActions.setCompareMode("side_by_side", projectId);
    inbetweenEvalActions.setFps(24, projectId);
    inbetweenEvalActions.setCurrentFrameIndex(2, projectId);
    let current = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    expect(current.compareMode).toBe("side_by_side");
    expect(current.fps).toBe(24);
    expect(current.currentFrameIndex).toBe(2);

    const cmpF3 = resolveComparisonFrameStrokes(current.scenes.turnaround, 2);
    expect(cmpF3.frame.frameNumber).toBe(3);
    expect(cmpF3.handDrawnStrokes.length).toBeGreaterThan(0);
    expect(cmpF3.candidateStrokes.length).toBeGreaterThan(0);

    // 振り返り中間コマで輪郭崩れが自動検出される
    expect(cmpF3.activeAnomalies.some((a) => a.kind === "contour_break")).toBe(true);

    // スプリット比較 & 12fps 切替 & 同期コマ送り
    inbetweenEvalActions.setCompareMode("split", projectId);
    inbetweenEvalActions.setSplitPercent(60, projectId);
    inbetweenEvalActions.setFps(12, projectId);
    inbetweenEvalActions.stepFrame(1, projectId);
    current = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    expect(current.compareMode).toBe("split");
    expect(current.splitPercent).toBe(60);
    expect(current.fps).toBe(12);
    expect(current.currentFrameIndex).toBe(3);

    // 3. 手が顔を横切る動き: 隠れ（オクルージョン）誤りが自動検出される
    inbetweenEvalActions.selectMotionKind("occlusion", projectId);
    current = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    const occlusionMetrics = computeSceneEvaluationMetrics(current.scenes.occlusion);
    expect(occlusionMetrics.initialOcclusionErrorCount).toBeGreaterThanOrEqual(3);

    const jumpedIdx = inbetweenEvalActions.jumpToNextAnomalyFrame(projectId);
    expect(jumpedIdx).not.toBeNull();
    if (jumpedIdx !== null) {
      const occCmp = resolveComparisonFrameStrokes(current.scenes.occlusion, jumpedIdx);
      expect(occCmp.activeAnomalies.some((a) => a.kind === "occlusion_error")).toBe(true);
    }

    // 4. 意図した止めを含む芝居: 止め区間（5 コマの止め保持コマ）がすべて補間対象から自動除外される
    inbetweenEvalActions.selectMotionKind("hold_acting", projectId);
    current = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    const holdFrames = current.scenes.hold_acting.frames.filter((f) => f.role === "hold");
    expect(holdFrames.length).toBe(5);
    for (const hf of holdFrames) {
      expect(hf.excludedFromInterpolation).toBe(true);
      expect(hf.candidate).toBeNull();
      expect(hf.fixedStrokes.length).toBeGreaterThan(0);
    }
  });

  it("シナリオ 2（クローズ条件 2）: コマ単位の手直し・採用・取り消しができ、決定済み原画・止めの長さ・不採用区間・#494原画ストアは一切変わらない", () => {
    const projectId = "proj_inbetween_502_s2";
    // #494 の既存原画ストアにもサンプルを読み込んでおき、候補操作で 1 バイトも変わらないことを確かめる
    onionSkinActions.loadTurnaroundSample(projectId);
    const onionBefore = JSON.stringify(resolveProjectOnionSkin(getOnionSkinState(), projectId));

    inbetweenEvalActions.selectMotionKind("turnaround", projectId);
    const beforeState = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    const beforeTurnaround = beforeState.scenes.turnaround;
    const beforeFrame4Snapshot = JSON.stringify(beforeTurnaround.frames[3]);
    const beforeKeySnapshots = beforeTurnaround.frames
      .filter((f) => f.role === "key")
      .map((f) => JSON.stringify(f.fixedStrokes));

    // 1. F3（index 2）の中割り候補だけを手直しして輪郭崩れを解消し、採用にする
    const editRes = inbetweenEvalActions.editCandidateFrame(
      2,
      { contourCorrection: 1, noteJa: "頬の丸みを原画弧へ補正" },
      projectId,
    );
    expect(editRes.ok).toBe(true);

    const adoptRes = inbetweenEvalActions.setFrameDecision(2, "adopted", projectId);
    expect(adoptRes.ok).toBe(true);

    let afterTurnaround = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes
      .turnaround;
    expect(afterTurnaround.frames[2].candidate?.edited).toBe(true);
    expect(afterTurnaround.frames[2].candidate?.decision).toBe("adopted");
    expect(afterTurnaround.frames[2].candidate?.currentAnomalies.length).toBe(0);

    // 採用していない隣の中割りコマ（F4: index 3）は 1 バイトも変化していない
    expect(JSON.stringify(afterTurnaround.frames[3])).toBe(beforeFrame4Snapshot);

    // 2. F3 を取り消し（不採用）にし、手直しも補間直後へ戻せる
    const rejectRes = inbetweenEvalActions.setFrameDecision(2, "rejected", projectId);
    expect(rejectRes.ok).toBe(true);
    const resetRes = inbetweenEvalActions.resetCandidateEdit(2, projectId);
    expect(resetRes.ok).toBe(true);
    afterTurnaround = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes
      .turnaround;
    expect(afterTurnaround.frames[2].candidate?.decision).toBe("rejected");
    expect(afterTurnaround.frames[2].candidate?.edited).toBe(false);
    expect(
      afterTurnaround.frames[2].candidate?.currentAnomalies.some((a) => a.kind === "contour_break"),
    ).toBe(true);

    // 3. 決定済み原画コマ（F1: index 0）への編集・採否変更はガードで確実に拒否される
    const keyEditGuard = inbetweenEvalActions.editCandidateFrame(
      0,
      { contourCorrection: 1 },
      projectId,
    );
    expect(keyEditGuard.ok).toBe(false);
    expect(keyEditGuard.reasonCode).toBe("key_frame_immutable");

    const keyDecisionGuard = inbetweenEvalActions.setFrameDecision(0, "adopted", projectId);
    expect(keyDecisionGuard.ok).toBe(false);
    expect(keyDecisionGuard.reasonCode).toBe("key_frame_immutable");

    // 決定済み原画ストロークは 1 点も変わっていない
    const afterKeySnapshots = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId)
      .scenes.turnaround.frames.filter((f) => f.role === "key")
      .map((f) => JSON.stringify(f.fixedStrokes));
    expect(afterKeySnapshots).toEqual(beforeKeySnapshots);

    // 4. 意図した止め区間（hold_acting の F4: index 3）への編集・採否もハードガードで拒否され、止めの長さが不変
    inbetweenEvalActions.selectMotionKind("hold_acting", projectId);
    const holdEditGuard = inbetweenEvalActions.editCandidateFrame(3, { offsetX: 0.04 }, projectId, {
      motionKind: "hold_acting",
    });
    expect(holdEditGuard.ok).toBe(false);
    expect(holdEditGuard.reasonCode).toBe("hold_span_immutable");

    const holdDecisionGuard = inbetweenEvalActions.setFrameDecision(
      3,
      "adopted",
      projectId,
      "hold_acting",
    );
    expect(holdDecisionGuard.ok).toBe(false);
    expect(holdDecisionGuard.reasonCode).toBe("hold_span_immutable");

    const holdInvariants = verifySceneInvariants(
      resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes.hold_acting,
    );
    expect(holdInvariants.allPassed).toBe(true);
    expect(holdInvariants.holdSpansIntact).toBe(true);
    expect(holdInvariants.holdSpanCount).toBe(2);
    expect(holdInvariants.excludedHoldFrameCount).toBe(5);

    // #494 の既存原画ストアは一切変更されていない
    const onionAfter = JSON.stringify(resolveProjectOnionSkin(getOnionSkinState(), projectId));
    expect(onionAfter).toBe(onionBefore);
  });

  it("シナリオ 3（クローズ条件 3）: 動き別に品質・修正枚数・確認+修正総時間と手描き時間を集計し、採用条件と見送り理由を根拠付きでレポート出力・永続化できる", () => {
    const memoryStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });

    const projectId = "proj_inbetween_502_s3";

    // 1. 振り返り: 輪郭崩れが自動検出されたコマだけ個別に手直し・採用する
    inbetweenEvalActions.selectMotionKind("turnaround", projectId);
    const turnScene = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes
      .turnaround;
    const turnContourIndices = turnScene.frames
      .filter((f) => f.candidate?.initialAnomalies.some((a) => a.kind === "contour_break"))
      .map((f) => f.frameIndex);
    expect(turnContourIndices.length).toBeGreaterThanOrEqual(3);
    for (const idx of turnContourIndices) {
      expect(
        inbetweenEvalActions.editCandidateFrame(idx, { contourCorrection: 1 }, projectId, {
          motionKind: "turnaround",
          addedRepairMinutes: 2,
        }).ok,
      ).toBe(true);
      expect(
        inbetweenEvalActions.setFrameDecision(idx, "adopted", projectId, "turnaround").ok,
      ).toBe(true);
    }

    // 2. 手が顔を横切る動き: 隠れ誤りの手直し負荷を計測（確認10分 + 修正16分 = 26分 vs 手描き30分 → 短縮13.3%で見送り）
    inbetweenEvalActions.selectMotionKind("occlusion", projectId);
    const occScene = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId).scenes
      .occlusion;
    const occErrorIndices = occScene.frames
      .filter((f) => f.candidate?.initialAnomalies.some((a) => a.kind === "occlusion_error"))
      .map((f) => f.frameIndex);
    expect(occErrorIndices.length).toBeGreaterThanOrEqual(3);
    for (const idx of occErrorIndices) {
      inbetweenEvalActions.editCandidateFrame(idx, { occlusionFixed: true }, projectId, {
        motionKind: "occlusion",
        addedRepairMinutes: 4,
      });
    }

    // 3. 意図した止めを含む芝居: 止め区間を除外した 2 コマを確認・採用
    inbetweenEvalActions.selectMotionKind("hold_acting", projectId);
    inbetweenEvalActions.setFrameDecision(1, "adopted", projectId, "hold_acting");
    inbetweenEvalActions.setFrameDecision(7, "adopted", projectId, "hold_acting");

    // 4. 3 シーン横断レポートを生成して検証
    const beforeReload = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    const report = buildInbetweenEvaluationReport(beforeReload);

    const turnM = report.scenes.find((s) => s.motionKind === "turnaround");
    const occM = report.scenes.find((s) => s.motionKind === "occlusion");
    const holdM = report.scenes.find((s) => s.motionKind === "hold_acting");

    // 振り返り: 輪郭崩れコマの手直しにより未解消 0 件・大幅な時間短縮で条件付き採用可
    expect(turnM?.initialContourBreakCount).toBe(turnContourIndices.length);
    expect(turnM?.unresolvedContourBreakCount).toBe(0);
    expect(turnM?.editedFrameCount).toBe(turnContourIndices.length);
    expect(turnM?.totalEvaluationMinutes).toBe(6 + turnContourIndices.length * 2);
    expect(turnM?.timeReductionPercent).toBeGreaterThan(45);
    expect(turnM?.verdict).toBe("adopt_conditional");
    expect(turnM?.adoptionConditionsJa.length).toBeGreaterThan(0);

    // 手が顔を横切る動き: 隠れ誤り多発＋修正工数過大により見送り（手描き推奨）
    expect(occM?.initialOcclusionErrorCount).toBeGreaterThanOrEqual(3);
    expect(occM?.verdict).toBe("defer_reject");
    expect(occM?.rejectionReasonsJa.length).toBeGreaterThan(0);

    // 意図した止めを含む芝居: 止め除外維持＋確認4分 vs 手描き16分 → +75% 短縮・条件付き採用可
    expect(holdM?.excludedHoldFrameCount).toBe(5);
    expect(holdM?.verdict).toBe("adopt_conditional");

    // レポート本文に 3 種の動き・採用条件・見送り理由が明記される
    expect(report.formattedMarkdownJa).toContain("振り返り");
    expect(report.formattedMarkdownJa).toContain("手が顔を横切る動き");
    expect(report.formattedMarkdownJa).toContain("意図した止めを含む芝居");
    expect(report.formattedMarkdownJa).toContain("採用できる条件");
    expect(report.formattedMarkdownJa).toContain("見送りの理由");
    expect(report.externalTransmissionCount).toBe(0);

    // 5. localStorage 保存 → ストア初期化 → 再読込後も評価・修正枚数・時間が完全復元される
    expect(memoryStorage.getItem(PHOTO_INBETWEEN_EVAL_STORAGE_KEY)).toBeTruthy();
    inbetweenEvalActions.resetAllForTest(false);
    inbetweenEvalActions.hydrateFromStorage();
    const afterReload = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    const reloadedReport = buildInbetweenEvaluationReport(afterReload);
    expect(reloadedReport.scenes.find((s) => s.motionKind === "turnaround")?.editedFrameCount).toBe(
      turnContourIndices.length,
    );
    expect(
      reloadedReport.scenes.find((s) => s.motionKind === "turnaround")?.totalEvaluationMinutes,
    ).toBe(6 + turnContourIndices.length * 2);
    expect(reloadedReport.scenes.find((s) => s.motionKind === "occlusion")?.verdict).toBe(
      "defer_reject",
    );
  });

  it("シナリオ 4（クローズ条件 4）: 回想衣装 vs 現在衣装の取り違え防止と固定原画・採用設定版(#509)維持を比較評価結果と UI へ反映できる", async () => {
    const projectId = "proj_inbetween_502_s4";
    const project = await createMinimalProject(projectId);

    // 1. #509 設定版ストアへ承認済み固定の回想衣装設定 v1 を用意（読み取り専用連携の確認）
    const costumeEntry = createWorldBibleEntry({
      kind: "character",
      title: "主人公アオイ（回想衣装設定）",
      scope: "project",
      projectId,
      summary: "学生ブレザー・濃紺リボン・旧マフラーを固定採用",
      rules: ["回想カットではトレンチコートを混入させない"],
    });
    const v1 = bibleVersionActions.ensureBaselineForEntry(costumeEntry, {
      changeReason: "第1話 回想パート承認版",
    });
    bibleVersionActions.registerAdoption({
      entryId: costumeEntry.entryId,
      scopeKind: "episode",
      scopeId: "ep_01_flashback",
      scopeTitle: "第1話 回想パート",
      adoptedVersionId: v1.versionId,
      pinned: true,
      approved: true,
    });

    // 2. 回想衣装へ切り替えて補間結果を検証（現在衣装の混入 0 件・#509 v1 承認固定を継承）
    inbetweenEvalActions.switchSceneCostume("flashback", projectId, "turnaround");
    let state = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    const flashbackInv = verifySceneInvariants(state.scenes.turnaround);
    expect(flashbackInv.costumeMismatchCount).toBe(0);
    expect(flashbackInv.costumeIntegrityPass).toBe(true);
    expect(flashbackInv.keyDrawingMatchPercent).toBe(100);
    expect(flashbackInv.bibleVersionPinned).toBe(true);
    expect(flashbackInv.adoptedBibleVersionLabel).toContain("v1");
    expect(flashbackInv.adoptedCostumeLabelJa).toContain("回想衣装");

    // 3. 仮に回想カットへ「現在衣装」ストロークが混入した場合、即座に costume_mismatch として検出される
    const wrongPresentStroke: InbetweenStroke = {
      strokeKey: "injected_wrong_present_hairpin",
      partRole: "costume_accent",
      depthLayer: 13,
      costumeVariant: "present",
      colorHex: "#047857",
      widthPx: 3,
      points: [
        { x: 0.56, y: 0.24 },
        { x: 0.62, y: 0.26 },
      ],
    };
    const driftAnomalies = auditCostumeDriftOnCandidate(
      state.scenes.turnaround,
      2,
      wrongPresentStroke,
    );
    expect(driftAnomalies.some((a) => a.kind === "costume_mismatch")).toBe(true);

    // 4. 現在衣装へ切り替えた場合も回想衣装の混入 0 件・固定原画 100% 維持
    inbetweenEvalActions.switchSceneCostume("present", projectId, "occlusion");
    state = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    const presentInv = verifySceneInvariants(state.scenes.occlusion);
    expect(presentInv.costumeMismatchCount).toBe(0);
    expect(presentInv.adoptedCostumeLabelJa).toContain("現在衣装");
    expect(presentInv.keyDrawingMatchPercent).toBe(100);

    // 5. 比較評価レポートへ条件 4 の検証結果（衣装取り違え 0 件・固定原画 100%・採用設定版維持）が含まれる
    const report = buildInbetweenEvaluationReport(state);
    expect(report.costumeAndVersionSummary.allCostumesMatched).toBe(true);
    expect(report.costumeAndVersionSummary.totalCostumeMismatches).toBe(0);
    expect(report.costumeAndVersionSummary.allKeyDrawingsPreserved).toBe(true);
    expect(report.costumeAndVersionSummary.allHoldSpansPreserved).toBe(true);
    expect(report.costumeAndVersionSummary.allBibleVersionsPreserved).toBe(true);
    expect(report.formattedMarkdownJa).toContain("回想衣装／現在衣装の取り違え件数: 0 件");
    expect(report.formattedMarkdownJa).toContain("固定原画の維持: 100% 維持");
    expect(report.formattedMarkdownJa).toContain("採用設定版の維持: 100% 維持");
    expect(report.formattedMarkdownJa).not.toContain("#509");

    // 6. UI 統合スモーク検証: OnionSkinPanel タブ統合・PhotoInspector・評価スタジオモーダルに
    //    日本語 UI が揃い、内部管理用の生 ID が一切露出しないこと
    const tabHtml = renderToStaticMarkup(
      createElement(OnionSkinPanel, { projectId, initialTab: "inbetween" }),
    );
    expect(tabHtml).toContain("inbetween-eval-panel");
    expect(tabHtml).toContain("ローカル専用評価（外部送信なし・原画と止めを分離保護）");
    expect(tabHtml).toContain("振り返り");
    expect(tabHtml).toContain("手が顔を横切る動き");
    expect(tabHtml).toContain("意図した止めを含む芝居");
    expect(tabHtml).toContain("回想衣装");
    expect(tabHtml).toContain("現在衣装");
    expect(tabHtml).not.toContain("ep_01_flashback");
    expect(tabHtml).not.toContain(costumeEntry.entryId);

    const mockStudio = {
      clientMode: "browser",
      project,
      selectedLayerId: project.layers[0]?.id ?? null,
      loadedImages: new Map(),
      errorMessage: null,
      busy: false,
    } as unknown as StudioStateController;

    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: mockStudio,
        initialOnionSkinOpen: true,
        initialOnionSkinTab: "inbetween",
      }),
    );
    expect(inspectorHtml).toContain("onion-skin-tab-inbetween");
    expect(inspectorHtml).toContain("inbetween-open-studio-btn");

    const modalHtml = renderToStaticMarkup(
      createElement(InbetweenEvalStudioModal, {
        open: true,
        projectId,
        onClose: () => {},
      }),
    );
    expect(modalHtml).toContain("inbetween-eval-studio-modal");
    expect(modalHtml).toContain("ローカル専用（外部送信 0 件）");
    expect(modalHtml).toContain("手描き版（基準）");
    expect(modalHtml).toContain("並置比較");
    expect(modalHtml).toContain("スプリット");
    expect(modalHtml).toContain("24fps");
    expect(modalHtml).toContain("12fps");
    expect(modalHtml).not.toContain("ep_01_flashback");
    expect(modalHtml).not.toContain("injected_wrong_present_hairpin");

    // 単独シーン生成の決定論性確認
    const deterministicA = createLicensedInbetweenScene("turnaround", "flashback");
    const deterministicB = createLicensedInbetweenScene("turnaround", "flashback");
    expect(deterministicA.fixedBaselineDigest).toBe(deterministicB.fixedBaselineDigest);
  });
});
