import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { BoneDeformEvalPanel } from "../features/photo/BoneDeformEvalPanel";
import { BoneDeformEvalStudioModal } from "../features/photo/BoneDeformEvalStudioModal";
import {
  BONE_MOTION_PRESETS,
  type BoneDeformProjectState,
  buildBoneEvaluationReport,
  evaluateBoneDeformation,
  verifyBoneDeformInvariants,
} from "../features/photo/boneDeformEvalEngine";
import {
  boneDeformEvalActions,
  getBoneDeformEvalState,
  PHOTO_BONE_DEFORM_EVAL_STORAGE_KEY,
  resolveProjectBoneDeformEval,
} from "../features/photo/boneDeformEvalStore";
import { getPhotoProState, photoProActions } from "../features/photo/photoProStore";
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
    name: "切り絵ボーン変形評価カット",
    canvas: {
      width: 1280,
      height: 720,
      fps: 24,
      backgroundHex: "#FFFFFF",
    },
  });
  const withLayer = await client.addLayer({
    projectId: base.id,
    name: "切り絵ベース",
    kind: "solid_fill",
    fillHex: "#FFFFFF",
  });
  return {
    ...withLayer,
    id: projectId,
  };
}

describe("Issue #501 利用者シナリオ: 切り絵ボーン・重み付きメッシュ変形の比較と姿勢再利用評価", () => {
  const originalLocalStorage = globalThis.localStorage;

  afterEach(() => {
    boneDeformEvalActions.resetAllForTest(true);
    photoProActions.resetPhotoProState();
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("シナリオ 1（クローズ条件 1）: 肩・ひじ・手首の伸ばす・曲げる・元へ戻す動作で3方式の輪郭隙間と不自然な伸び・復帰一致率を比較できる", () => {
    const projectId = "proj_bone_501_s1";
    const state0 = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    const costume = state0.costumeCatalog.standard_jacket;

    // 1. 「曲げる」動作: 親子連動 > ボーン変形 > 重み付きメッシュ変形の順で隙間・袖つぶれ・伸びが改善する
    boneDeformEvalActions.applyMotionPreset("bend", projectId);
    const bendState = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    expect(bendState.activeMotionPreset).toBe("bend");
    expect(bendState.liveAngles).toEqual(BONE_MOTION_PRESETS[1].angles);

    const bendParent = evaluateBoneDeformation("parent_child", costume, bendState.liveAngles);
    const bendBone = evaluateBoneDeformation("bone", costume, bendState.liveAngles);
    const bendMesh = evaluateBoneDeformation("weighted_mesh", costume, bendState.liveAngles);

    expect(bendParent.contourGapPx).toBeGreaterThan(bendBone.contourGapPx);
    expect(bendBone.contourGapPx).toBeGreaterThan(bendMesh.contourGapPx);
    expect(bendParent.sleeveCrushPercent).toBeGreaterThan(bendBone.sleeveCrushPercent);
    expect(bendBone.sleeveCrushPercent).toBeGreaterThan(bendMesh.sleeveCrushPercent);
    expect(bendParent.unnaturalStretchPercent).toBeGreaterThan(bendMesh.unnaturalStretchPercent);
    expect(bendParent.defects.some((d) => d.kind === "contour_gap")).toBe(true);
    expect(bendParent.defects.some((d) => d.kind === "sleeve_crush")).toBe(true);
    expect(bendMesh.remainingDefectCount).toBe(0);

    // 2. 「伸ばす」動作: 輪郭の伸び率と袖ラインの差を3方式で見比べられる
    boneDeformEvalActions.applyMotionPreset("extend", projectId);
    const extendState = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    expect(extendState.activeMotionPreset).toBe("extend");

    const extParent = evaluateBoneDeformation("parent_child", costume, extendState.liveAngles);
    const extBone = evaluateBoneDeformation("bone", costume, extendState.liveAngles);
    const extMesh = evaluateBoneDeformation("weighted_mesh", costume, extendState.liveAngles);
    expect(extParent.unnaturalStretchPercent).toBeGreaterThan(extBone.unnaturalStretchPercent);
    expect(extBone.unnaturalStretchPercent).toBeGreaterThan(extMesh.unnaturalStretchPercent);

    // 3. 「元へ戻す」動作: 3方式すべてで輪郭の隙間 0px・伸び 0%・元絵復帰一致率 100%
    boneDeformEvalActions.applyMotionPreset("rest", projectId);
    const restState = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    expect(restState.liveAngles).toEqual({ shoulderDeg: 0, elbowDeg: 0, wristDeg: 0 });
    for (const method of ["parent_child", "bone", "weighted_mesh"] as const) {
      const restGeom = evaluateBoneDeformation(method, costume, restState.liveAngles);
      expect(restGeom.contourGapPx).toBe(0);
      expect(restGeom.unnaturalStretchPercent).toBe(0);
      expect(restGeom.sleeveCrushPercent).toBe(0);
      expect(restGeom.restRestoreMatchPercent).toBe(100);
      expect(restGeom.remainingDefectCount).toBe(0);
    }

    // 4. 個別関節スライダー操作・比較モード切替（3方式並置 / スプリット / 単一）
    boneDeformEvalActions.setLiveAngles(
      { shoulderDeg: -60, elbowDeg: -95, wristDeg: -15 },
      projectId,
    );
    boneDeformEvalActions.setCompareViewMode("split", projectId);
    boneDeformEvalActions.setSplitPercent(65, projectId);
    const customState = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    expect(customState.activeMotionPreset).toBe("custom");
    expect(customState.liveAngles).toEqual({ shoulderDeg: -60, elbowDeg: -95, wristDeg: -15 });
    expect(customState.compareViewMode).toBe("split");
    expect(customState.splitPercent).toBe(65);
    expect(customState.externalTransmissionCount).toBe(0);
  });

  it("シナリオ 2（クローズ条件 2）: 保存姿勢の別場面再利用と片方独立修正で元の絵・採用姿勢・他場面が不変保護され、改変時は負の検証で検知される", () => {
    const projectId = "proj_bone_501_s2";
    const photoProBefore = JSON.stringify(getPhotoProState());

    // 1. 腕上げ姿勢を調整して採用済み姿勢として保護保存
    boneDeformEvalActions.setLiveAngles(
      { shoulderDeg: -54, elbowDeg: -102, wristDeg: -20 },
      projectId,
    );
    const saveRes = boneDeformEvalActions.saveCurrentPose(
      "高く手を振る姿勢",
      "登校・舞台どちらでも使い回す採用姿勢",
      projectId,
    );
    expect(saveRes.ok).toBe(true);

    const afterSave = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    const savedPose = afterSave.savedPoses.find((p) => p.nameJa === "高く手を振る姿勢");
    expect(savedPose).toBeDefined();
    if (!savedPose) return;

    const baseArtworkSnapshotBefore = JSON.stringify(afterSave.baseArtwork);
    const savedPoseSnapshotBefore = JSON.stringify(savedPose);

    // 2. 場面 A（index 0）と場面 B（index 1）へ順に再利用適用
    expect(boneDeformEvalActions.applyPoseToScene(savedPose.poseId, 0, projectId).ok).toBe(true);
    expect(boneDeformEvalActions.applyPoseToScene(savedPose.poseId, 1, projectId).ok).toBe(true);

    const afterApply = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    expect(afterApply.actualReuseCount).toBe(2);
    const sceneASnapshotBefore = JSON.stringify(afterApply.scenes[0]);

    // 3. 場面 B の片方だけを独立修正（ひじ・手首・袖補正・メモ）
    const editRes = boneDeformEvalActions.editScenePose(
      1,
      {
        angles: { elbowDeg: -84, wristDeg: -8 },
        sleeveCorrection: 0.7,
        localNoteJa: "場面 B だけひじを少し緩めて袖口を手直し",
      },
      projectId,
    );
    expect(editRes.ok).toBe(true);

    const afterEdit = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    expect(afterEdit.scenes[1].independentlyModified).toBe(true);
    expect(afterEdit.scenes[1].angles.elbowDeg).toBe(-84);
    expect(afterEdit.scenes[1].angles.wristDeg).toBe(-8);
    expect(afterEdit.scenes[1].sleeveCorrection).toBe(0.7);

    // 元の絵・採用済み姿勢・場面 A・既存編集ストアは 1 バイトも変わらない
    expect(JSON.stringify(afterEdit.baseArtwork)).toBe(baseArtworkSnapshotBefore);
    expect(JSON.stringify(afterEdit.savedPoses.find((p) => p.poseId === savedPose.poseId))).toBe(
      savedPoseSnapshotBefore,
    );
    expect(JSON.stringify(afterEdit.scenes[0])).toBe(sceneASnapshotBefore);
    expect(JSON.stringify(getPhotoProState())).toBe(photoProBefore);

    // 4. 採用済み姿勢の直接上書き試行は保護ガードで拒否される
    const guardRes = boneDeformEvalActions.attemptOverwriteSavedPose(savedPose.poseId, projectId);
    expect(guardRes.ok).toBe(false);
    expect(guardRes.reasonCode).toBe("adopted_pose_immutable");

    // 正常状態の不変監査は 100% 合格
    const cleanAudit = verifyBoneDeformInvariants(afterEdit);
    expect(cleanAudit.allPassed).toBe(true);
    expect(cleanAudit.baseArtworkMatchPercent).toBe(100);
    expect(cleanAudit.savedPosesMatchPercent).toBe(100);

    // 5. 空振り防止の負の検証: 元の絵や採用済み姿勢が意図せず改変された場合、確実に維持率 < 100% で検知される
    const tamperedArtworkState: BoneDeformProjectState = {
      ...afterEdit,
      baseArtwork: {
        ...afterEdit.baseArtwork,
        baseUpperContour: afterEdit.baseArtwork.baseUpperContour.map((pt, idx) =>
          idx === 0 ? { x: pt.x + 5, y: pt.y } : pt,
        ),
      },
    };
    const tamperedArtworkAudit = verifyBoneDeformInvariants(tamperedArtworkState);
    expect(tamperedArtworkAudit.allPassed).toBe(false);
    expect(tamperedArtworkAudit.baseArtworkIntact).toBe(false);
    expect(tamperedArtworkAudit.baseArtworkMatchPercent).toBeLessThan(100);
    expect(tamperedArtworkAudit.warningsJa.length).toBeGreaterThan(0);

    const tamperedPoseState: BoneDeformProjectState = {
      ...afterEdit,
      savedPoses: afterEdit.savedPoses.map((p) =>
        p.poseId === savedPose.poseId
          ? { ...p, angles: { ...p.angles, elbowDeg: p.angles.elbowDeg + 3 } }
          : p,
      ),
    };
    const tamperedPoseAudit = verifyBoneDeformInvariants(tamperedPoseState);
    expect(tamperedPoseAudit.allPassed).toBe(false);
    expect(tamperedPoseAudit.savedPosesIntact).toBe(false);
    expect(tamperedPoseAudit.savedPosesMatchPercent).toBeLessThan(100);
    expect(tamperedPoseAudit.warningsJa.length).toBeGreaterThan(0);
  });

  it("シナリオ 3（クローズ条件 3）: 実再利用回数の連動と試算切替で手作業との合計時間・損益分岐・残る崩れ・採否理由を比較し、衣装状態含め永続化復元できる", () => {
    const memoryStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });

    const projectId = "proj_bone_501_s3";

    // 1. 姿勢保存 → 場面 A・B 適用（2回）＋ 衣装違い A 適用（1回）→ 実再利用回数 3 回が自動連動する
    boneDeformEvalActions.saveCurrentPose("舞台あいさつ姿勢", "再利用検証用", projectId, {
      shoulderDeg: -50,
      elbowDeg: -105,
      wristDeg: -18,
    });
    const poseId =
      resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId).savedPoses.at(-1)?.poseId ??
      "";
    boneDeformEvalActions.applyPoseToScene(poseId, 0, projectId);
    boneDeformEvalActions.applyPoseToScene(poseId, 1, projectId);
    boneDeformEvalActions.applyPoseToCostume(poseId, "long_coat", projectId);
    boneDeformEvalActions.adjustCostumeTrial(
      "long_coat",
      { trialPivotOffsetX: 3, sleeveCorrection: 0.4, trialNoteJa: "長袖コート袖口を微調整" },
      projectId,
    );

    const syncedReport = buildBoneEvaluationReport(
      resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId),
    );
    expect(syncedReport.actualReuseCount).toBe(3);
    expect(syncedReport.effectiveReuseCount).toBe(3);
    expect(syncedReport.isSimulationOverride).toBe(false);

    // 2. 試算モード: 再利用 1 回のみ → 重み付きメッシュは初期準備が重く手作業（22分）より長い（38分・見送り）
    boneDeformEvalActions.setSimulationReuseCount(1, projectId);
    const onceReport = buildBoneEvaluationReport(
      resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId),
    );
    const onceMesh = onceReport.methods.find((m) => m.method === "weighted_mesh");
    expect(onceReport.effectiveReuseCount).toBe(1);
    expect(onceReport.manualHandworkTotalMinutes).toBe(22);
    expect(onceMesh?.totalMinutes).toBe(38);
    expect(onceMesh?.timeReductionPercent).toBeLessThan(0);
    expect(onceMesh?.verdict).toBe("defer_reject");
    expect(onceMesh?.breakEvenReuseCount).toBe(2);

    // 3. 試算モード: 再利用 6 回 → 重み付きメッシュは 58分 vs 手作業 132分（+56.1%短縮・残る崩れ0件・採用推奨）
    boneDeformEvalActions.setSimulationReuseCount(6, projectId);
    const sixReport = buildBoneEvaluationReport(
      resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId),
    );
    const sixParent = sixReport.methods.find((m) => m.method === "parent_child");
    const sixBone = sixReport.methods.find((m) => m.method === "bone");
    const sixMesh = sixReport.methods.find((m) => m.method === "weighted_mesh");

    expect(sixReport.manualHandworkTotalMinutes).toBe(132);
    expect(sixParent?.totalMinutes).toBe(94);
    expect(sixParent?.remainingDefectCount).toBeGreaterThan(0);
    expect(sixParent?.verdict).toBe("defer_reject");

    expect(sixBone?.totalMinutes).toBe(60);
    expect(sixBone?.verdict).toBe("adopt_conditional");

    expect(sixMesh?.totalMinutes).toBe(58);
    expect(sixMesh?.timeReductionPercent).toBeGreaterThan(50);
    expect(sixMesh?.remainingDefectCount).toBe(0);
    expect(sixMesh?.verdict).toBe("adopt_recommended");

    // 4. 制作者が現場判断の採否理由を追記し、日本語レポートへ反映・内部 ID 非露出を確認
    boneDeformEvalActions.setMethodDecision(
      "bone",
      {
        verdictOverride: "adopt_conditional",
        reasonOverrideJa:
          "小物の持ち替えが少ないモブ人物では初期準備の軽いボーン変形を条件付き採用",
      },
      projectId,
    );
    const editedReport = buildBoneEvaluationReport(
      resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId),
    );
    expect(editedReport.formattedMarkdownJa).toContain("親子連動（基準）");
    expect(editedReport.formattedMarkdownJa).toContain("ボーン変形");
    expect(editedReport.formattedMarkdownJa).toContain("重み付きメッシュ変形");
    expect(editedReport.formattedMarkdownJa).toContain("小物の持ち替えが少ないモブ人物では");
    expect(editedReport.formattedMarkdownJa).not.toContain("pose_saved_");
    expect(editedReport.formattedMarkdownJa).not.toContain("scene_a_greeting");
    expect(editedReport.formattedMarkdownJa).not.toContain("fnv1a_");
    expect(editedReport.externalTransmissionCount).toBe(0);

    // 5. localStorage 保存 → ストア初期化 → 再読込（ハイドレート）後も全状態（衣装違い試調整含む）が復元される
    expect(memoryStorage.getItem(PHOTO_BONE_DEFORM_EVAL_STORAGE_KEY)).toBeTruthy();
    boneDeformEvalActions.resetAllForTest(false);
    boneDeformEvalActions.hydrateFromStorage();

    const reloaded = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    expect(reloaded.actualReuseCount).toBe(3);
    expect(reloaded.simulationReuseCount).toBe(6);
    expect(reloaded.savedPoses.some((p) => p.nameJa === "舞台あいさつ姿勢")).toBe(true);
    expect(reloaded.scenes[0].appliedPoseNameJa).toBe("舞台あいさつ姿勢");
    expect(reloaded.costumeSlots.long_coat.appliedPoseNameJa).toBe("舞台あいさつ姿勢");
    expect(reloaded.costumeSlots.long_coat.trialAdjusted).toBe(true);
    expect(reloaded.costumeSlots.long_coat.trialPivotOffsetX).toBe(3);
    expect(reloaded.costumeSlots.long_coat.sleeveCorrection).toBe(0.4);
    expect(reloaded.methodDecisions.bone.reasonOverrideJa).toContain("小物の持ち替えが少ない");
  });

  it("シナリオ 4（クローズ条件 4）: 衣装違いへの姿勢再利用と支点・袖試調整で元衣装・採用姿勢が保護され、混入・改変時は負の検証で検知される", async () => {
    const projectId = "proj_bone_501_s4";
    const project = await createMinimalProject(projectId);

    const initial = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    // 1. 3 衣装がそれぞれ固有の素材パーツと衣装別支点を持つ
    expect(initial.costumeCatalog.standard_jacket.pivots.shoulder).not.toEqual(
      initial.costumeCatalog.long_coat.pivots.shoulder,
    );
    expect(initial.costumeCatalog.standard_jacket.style.upperSleeveWidth).not.toEqual(
      initial.costumeCatalog.long_coat.style.upperSleeveWidth,
    );
    expect(initial.costumeCatalog.short_sleeve.style.sleeveCoverageRatio).toBeLessThan(0.5);

    const baseCostumeBefore = JSON.stringify(initial.costumeCatalog.standard_jacket);
    const adoptedPose = initial.savedPoses[0];
    const adoptedPoseBefore = JSON.stringify(adoptedPose);

    // 2. 採用済み姿勢を衣装違い A（長袖コート）と衣装違い B（半袖シャツ）へ再利用
    expect(
      boneDeformEvalActions.applyPoseToCostume(adoptedPose.poseId, "long_coat", projectId).ok,
    ).toBe(true);
    expect(
      boneDeformEvalActions.applyPoseToCostume(adoptedPose.poseId, "short_sleeve", projectId).ok,
    ).toBe(true);

    // 衣装違い A 側だけで肩支点と袖ゆとりを試調整
    expect(
      boneDeformEvalActions.adjustCostumeTrial(
        "long_coat",
        { trialPivotOffsetX: -4, trialPivotOffsetY: 2, sleeveCorrection: 0.5 },
        projectId,
      ).ok,
    ).toBe(true);

    const afterCostume = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projectId);
    // 元の衣装（標準衣装）と採用済み姿勢は 1 点も変わらない
    expect(JSON.stringify(afterCostume.costumeCatalog.standard_jacket)).toBe(baseCostumeBefore);
    expect(JSON.stringify(afterCostume.savedPoses[0])).toBe(adoptedPoseBefore);

    const report = buildBoneEvaluationReport(afterCostume);
    expect(report.invariants.allPassed).toBe(true);
    expect(report.invariants.baseCostumeMatchPercent).toBe(100);
    expect(report.invariants.savedPosesMatchPercent).toBe(100);
    expect(report.invariants.costumeMismatchCount).toBe(0);

    // 衣装ごとの崩れ差が比較レポートへ反映される
    const coatMetrics = report.costumeComparisons.find((c) => c.costumeId === "long_coat");
    const shortMetrics = report.costumeComparisons.find((c) => c.costumeId === "short_sleeve");
    expect(coatMetrics?.appliedPoseNameJa).toBe(adoptedPose.nameJa);
    expect(coatMetrics?.trialAdjusted).toBe(true);
    expect(shortMetrics?.appliedPoseNameJa).toBe(adoptedPose.nameJa);
    expect(report.formattedMarkdownJa).toContain("衣装違い A（長袖ロングコート）");
    expect(report.formattedMarkdownJa).toContain("衣装違い B（半袖サマーシャツ）");
    expect(report.formattedMarkdownJa).toContain("衣装パーツ／支点の取り違え件数: 0 件");

    // 3. 空振り防止の負の検証: 別衣装パーツ／支点の混入、および標準衣装定義の改変を確実に検知する
    const contaminatedState: BoneDeformProjectState = {
      ...afterCostume,
      costumeSlots: {
        ...afterCostume.costumeSlots,
        long_coat: {
          ...afterCostume.costumeSlots.long_coat,
          partOwnershipTag: "standard_jacket",
          pivotOwnershipTag: "short_sleeve",
        },
      },
    };
    const contaminatedAudit = verifyBoneDeformInvariants(contaminatedState);
    expect(contaminatedAudit.allPassed).toBe(false);
    expect(contaminatedAudit.costumeMismatchCount).toBeGreaterThanOrEqual(2);
    expect(contaminatedAudit.warningsJa.length).toBeGreaterThanOrEqual(2);

    const tamperedBaseCostumeState: BoneDeformProjectState = {
      ...afterCostume,
      costumeCatalog: {
        ...afterCostume.costumeCatalog,
        standard_jacket: {
          ...afterCostume.costumeCatalog.standard_jacket,
          pivots: {
            ...afterCostume.costumeCatalog.standard_jacket.pivots,
            shoulder: { x: 130, y: 92 },
          },
        },
      },
    };
    const tamperedBaseCostumeAudit = verifyBoneDeformInvariants(tamperedBaseCostumeState);
    expect(tamperedBaseCostumeAudit.allPassed).toBe(false);
    expect(tamperedBaseCostumeAudit.baseCostumeIntact).toBe(false);
    expect(tamperedBaseCostumeAudit.baseCostumeMatchPercent).toBeLessThan(100);

    // 4. UI 統合スモーク検証: PhotoInspector・パネル・広画面スタジオに自然な日本語 UI があり内部 ID 非露出
    const panelHtml = renderToStaticMarkup(createElement(BoneDeformEvalPanel, { projectId }));
    expect(panelHtml).toContain("bone-deform-eval-panel");
    expect(panelHtml).toContain("広画面で切り絵ボーン比較スタジオを開く");
    expect(panelHtml).toContain("親子連動");
    expect(panelHtml).toContain("ボーン変形");
    expect(panelHtml).toContain("重み付きメッシュ");
    expect(panelHtml).not.toContain("pose_greet_bend");
    expect(panelHtml).not.toContain("scene_a_greeting");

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
        initialBoneDeformOpen: true,
      }),
    );
    expect(inspectorHtml).toContain("photo-inspector-bone-deform-section");
    expect(inspectorHtml).toContain("切り絵ボーン・メッシュ変形評価");
    expect(inspectorHtml).toContain("bone-open-studio-btn");

    const modalHtml = renderToStaticMarkup(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId,
        onClose: () => {},
      }),
    );
    expect(modalHtml).toContain("bone-deform-eval-studio-modal");
    expect(modalHtml).toContain("切り絵ボーン・重み付きメッシュ変形 比較評価スタジオ");
    expect(modalHtml).toContain("ローカル完結・元絵保護（外部送信 0 件）");
    expect(modalHtml).toContain("伸ばす");
    expect(modalHtml).toContain("曲げる");
    expect(modalHtml).toContain("元へ戻す");
    expect(modalHtml).toContain("姿勢再利用");
    expect(modalHtml).toContain("衣装違い比較");
    expect(modalHtml).toContain("時間・採否評価");
    expect(modalHtml).not.toContain("pose_greet_bend");
    expect(modalHtml).not.toContain("scene_a_greeting");
    expect(modalHtml).not.toContain("fnv1a_");
  });
});
