import { describe, expect, it } from "vitest";
import {
  adjustCostumeComparisonSlot,
  BONE_MOTION_PRESETS,
  clampJointAngles,
  computePoseDigest,
  createDefaultBoneDeformProjectState,
  createDefaultCostumeCatalog,
  editSceneIndependently,
  evaluateBoneDeformation,
  saveAdoptedPose,
  verifyBoneDeformInvariants,
} from "../features/photo/boneDeformEvalEngine";
import {
  createDefaultInbetweenProjectState,
  resolveComparisonFrameStrokes,
} from "../features/photo/inbetweenEvalEngine";
import { updateCutVersionStatus } from "../features/storyboard/cutReviewEngine";
import {
  applyManualBlinkEdit,
  applyManualMouthEdit,
  classifyAcousticMouthViseme,
  createStarterLipsyncEvalDocument,
  DEFAULT_BLINK_PARAMS,
  DEFAULT_MOUTH_PARAMS,
  generateBlinkProposal,
  generateMouthProposal,
  reproposeBlinkChannel,
  reproposeMouthChannel,
  resolveActiveCharacterAndExpression,
  toggleLockedHoldFrame,
  verifyCharacterMouthIsolation,
} from "../features/storyboard/lipsyncEvalEngine";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";
import { parseXdts } from "../features/timesheet/xdtsEngine";

describe("Issue #643: R3/R4/R6 creative studio engine safety scenarios", () => {
  it("S3: XDTS rejects huge durations, duplicate cell trackNo, and invalid fieldId/trackNo", () => {
    const validOneMillion = JSON.stringify({
      timeTables: [
        {
          name: "c001",
          duration: 1_000_000,
          timeTableHeaders: [{ fieldId: 0, names: ["A"] }],
          fields: [{ fieldId: 0, tracks: [{ trackNo: 0, frames: [] }] }],
        },
      ],
    });
    expect(parseXdts(validOneMillion).ok).toBe(true);

    for (const hugeDuration of [1_000_001, 1e20]) {
      const res = parseXdts(
        JSON.stringify({
          timeTables: [{ name: "huge", duration: hugeDuration, fields: [] }],
        }),
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain("総コマ数");
        expect(res.error).toContain("上限");
      }
    }

    // Second table with huge duration must also be rejected.
    const secondTableHuge = parseXdts(
      JSON.stringify({
        timeTables: [
          { name: "ok", duration: 24, fields: [] },
          { name: "bad", duration: 1_000_001, fields: [] },
        ],
      }),
    );
    expect(secondTableHuge.ok).toBe(false);
    if (!secondTableHuge.ok) {
      expect(secondTableHuge.error).toContain("上限");
    }

    // Duplicate trackNo within same table (explicit, omitted-default, and across two fieldId: 0 blocks).
    const dupExplicit = parseXdts(
      JSON.stringify({
        timeTables: [
          {
            name: "dup",
            duration: 24,
            timeTableHeaders: [{ fieldId: 0, names: ["A", "B"] }],
            fields: [
              {
                fieldId: 0,
                tracks: [
                  { trackNo: 0, frames: [] },
                  { trackNo: 0, frames: [] },
                ],
              },
            ],
          },
        ],
      }),
    );
    expect(dupExplicit.ok).toBe(false);
    if (!dupExplicit.ok) {
      expect(dupExplicit.error).toContain("重複");
      expect(dupExplicit.error).toContain("列");
    }

    const dupOmitted = parseXdts(
      JSON.stringify({
        timeTables: [
          {
            name: "dup_omit",
            duration: 24,
            fields: [{ fieldId: 0, tracks: [{ frames: [] }, { frames: [] }] }],
          },
        ],
      }),
    );
    expect(dupOmitted.ok).toBe(false);
    if (!dupOmitted.ok) {
      expect(dupOmitted.error).toContain("重複");
    }

    const dupAcrossFieldBlocks = parseXdts(
      JSON.stringify({
        timeTables: [
          {
            name: "dup_blocks",
            duration: 24,
            fields: [
              { fieldId: 0, tracks: [{ trackNo: 1, frames: [] }] },
              { fieldId: 0, tracks: [{ trackNo: 1, frames: [] }] },
            ],
          },
        ],
      }),
    );
    expect(dupAcrossFieldBlocks.ok).toBe(false);
    if (!dupAcrossFieldBlocks.ok) {
      expect(dupAcrossFieldBlocks.error).toContain("重複");
    }

    // Same trackNo across DIFFERENT timeTables is allowed.
    const crossTableSameTrack = parseXdts(
      JSON.stringify({
        timeTables: [
          {
            name: "t1",
            duration: 24,
            fields: [{ fieldId: 0, tracks: [{ trackNo: 0, frames: [] }] }],
          },
          {
            name: "t2",
            duration: 24,
            fields: [{ fieldId: 0, tracks: [{ trackNo: 0, frames: [] }] }],
          },
        ],
      }),
    );
    expect(crossTableSameTrack.ok).toBe(true);

    // Invalid fieldId / trackNo types & values.
    for (const badFieldId of ["0", null, true, 1.5, -1]) {
      const res = parseXdts(
        JSON.stringify({
          timeTables: [
            { name: "bad_fid", duration: 24, fields: [{ fieldId: badFieldId, tracks: [] }] },
          ],
        }),
      );
      expect(res.ok).toBe(false);
    }

    for (const badTrackNo of ["0", null, true, 1.5, -1]) {
      const res = parseXdts(
        JSON.stringify({
          timeTables: [
            {
              name: "bad_tno",
              duration: 24,
              fields: [{ fieldId: 0, tracks: [{ trackNo: badTrackNo, frames: [] }] }],
            },
          ],
        }),
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain("列番号");
      }
    }
  });

  it("S4: updateCutVersionStatus preserves single-approved invariant and rejects missing versions", () => {
    const baseCuts = createDefaultStoryboardCuts();
    const targetCut = baseCuts[1]; // C-002 has v1 (changes_requested) and v2 (in_review)
    const v1Id = targetCut.versions[0].versionId;
    const v2Id = targetCut.versions[1].versionId;
    const otherCut = baseCuts[0];
    const otherApprovedBefore = otherCut.approvedVersionId;

    // 1. Approve v1, then approve v2 -> v1 must be demoted to in_review.
    const afterV1 = updateCutVersionStatus(baseCuts, targetCut.cutId, v1Id, "approved");
    const afterV2 = updateCutVersionStatus(afterV1, targetCut.cutId, v2Id, "approved");
    const updatedV2Cut = afterV2.find((c) => c.cutId === targetCut.cutId);
    expect(updatedV2Cut).toBeDefined();
    if (!updatedV2Cut) throw new Error("target cut missing");
    expect(updatedV2Cut.approvedVersionId).toBe(v2Id);
    expect(
      updatedV2Cut.versions.filter((v) => v.status === "approved").map((v) => v.versionId),
    ).toEqual([v2Id]);
    expect(updatedV2Cut.versions.find((v) => v.versionId === v1Id)?.status).toBe("in_review");
    expect(afterV2.find((c) => c.cutId === otherCut.cutId)?.approvedVersionId).toBe(
      otherApprovedBefore,
    );

    // 2. Non-existent version (approved or in_review) leaves cut completely unchanged.
    const afterMissingApprove = updateCutVersionStatus(
      afterV2,
      targetCut.cutId,
      "missing_ver",
      "approved",
    );
    expect(afterMissingApprove.find((c) => c.cutId === targetCut.cutId)).toEqual(updatedV2Cut);
    const afterMissingReview = updateCutVersionStatus(
      afterV2,
      targetCut.cutId,
      "missing_ver",
      "in_review",
    );
    expect(afterMissingReview.find((c) => c.cutId === targetCut.cutId)).toEqual(updatedV2Cut);

    // 3. Changing a non-approved version to draft keeps approvedVersionId.
    const afterDraftV1 = updateCutVersionStatus(afterV2, targetCut.cutId, v1Id, "draft");
    const draftCut = afterDraftV1.find((c) => c.cutId === targetCut.cutId);
    expect(draftCut).toBeDefined();
    if (!draftCut) throw new Error("draft cut missing");
    expect(draftCut.approvedVersionId).toBe(v2Id);
    expect(draftCut.versions.find((v) => v.versionId === v2Id)?.status).toBe("approved");

    // 4. Re-approving the already approved version keeps it approved.
    const afterReapprove = updateCutVersionStatus(afterDraftV1, targetCut.cutId, v2Id, "approved");
    expect(afterReapprove.find((c) => c.cutId === targetCut.cutId)?.approvedVersionId).toBe(v2Id);

    // 5. Demoting the approved version clears approvedVersionId to null.
    const afterUnapprove = updateCutVersionStatus(
      afterReapprove,
      targetCut.cutId,
      v2Id,
      "in_review",
    );
    expect(afterUnapprove.find((c) => c.cutId === targetCut.cutId)?.approvedVersionId).toBeNull();

    // 6. Legacy multi-approved recovery: approving v3 demotes BOTH v1 and v2.
    const multiApprovedCuts = baseCuts.map((c) => {
      if (c.cutId !== targetCut.cutId) return c;
      return {
        ...c,
        versions: [
          { ...c.versions[0], status: "approved" as const },
          { ...c.versions[1], status: "approved" as const },
          {
            ...c.versions[1],
            versionId: "ver_extra_v3",
            versionLabel: "v3",
            status: "in_review" as const,
          },
        ],
        approvedVersionId: v1Id,
      };
    });
    const recovered = updateCutVersionStatus(
      multiApprovedCuts,
      targetCut.cutId,
      "ver_extra_v3",
      "approved",
    );
    const recCut = recovered.find((c) => c.cutId === targetCut.cutId);
    expect(recCut).toBeDefined();
    if (!recCut) throw new Error("recovered cut missing");
    expect(recCut.approvedVersionId).toBe("ver_extra_v3");
    expect(recCut.versions.filter((v) => v.status === "approved").map((v) => v.versionId)).toEqual([
      "ver_extra_v3",
    ]);
    expect(recCut.versions.find((v) => v.versionId === v1Id)?.status).toBe("in_review");
    expect(recCut.versions.find((v) => v.versionId === v2Id)?.status).toBe("in_review");
  });

  it("S5: boneDeformEvalEngine prevents NaN/Infinity poisoning of geometry, defects, and saved poses", () => {
    const catalog = createDefaultCostumeCatalog();
    const jacket = catalog.standard_jacket;
    const bendAngles = BONE_MOTION_PRESETS[1].angles;

    // 1. All non-finite angles safely fall back to rest (0, 0, 0).
    expect(
      clampJointAngles({
        shoulderDeg: Number.NaN,
        elbowDeg: Number.POSITIVE_INFINITY,
        wristDeg: Number.NEGATIVE_INFINITY,
      }),
    ).toEqual({ shoulderDeg: 0, elbowDeg: 0, wristDeg: 0 });

    const restFromNan = evaluateBoneDeformation("parent_child", jacket, {
      shoulderDeg: Number.NaN,
      elbowDeg: Number.POSITIVE_INFINITY,
      wristDeg: Number.NEGATIVE_INFINITY,
    });
    expect(Number.isFinite(restFromNan.elbow.x)).toBe(true);
    expect(Number.isFinite(restFromNan.contourGapPx)).toBe(true);
    expect(restFromNan.restRestoreMatchPercent).toBe(100);
    expect(restFromNan.remainingDefectCount).toBe(0);

    // 2. Partial non-finite on bend pose must STILL detect defects (never drop to 0 via NaN comparison).
    const normalBend = evaluateBoneDeformation("parent_child", jacket, {
      shoulderDeg: bendAngles.shoulderDeg,
      elbowDeg: bendAngles.elbowDeg,
      wristDeg: 0,
    });
    expect(normalBend.remainingDefectCount).toBeGreaterThan(0);

    const partialNanBend = evaluateBoneDeformation(
      "parent_child",
      jacket,
      { shoulderDeg: bendAngles.shoulderDeg, elbowDeg: bendAngles.elbowDeg, wristDeg: Number.NaN },
      {
        pivotOffsetX: Number.NaN,
        pivotOffsetY: Number.POSITIVE_INFINITY,
        sleeveCorrection: Number.NaN,
      },
    );
    expect(Number.isFinite(partialNanBend.elbow.x)).toBe(true);
    expect(Number.isFinite(partialNanBend.contourGapPx)).toBe(true);
    expect(Number.isFinite(partialNanBend.unnaturalStretchPercent)).toBe(true);
    expect(Number.isFinite(partialNanBend.sleeveCrushPercent)).toBe(true);
    expect(partialNanBend.remainingDefectCount).toBe(normalBend.remainingDefectCount);
    expect(partialNanBend.remainingDefectCount).toBeGreaterThan(0);

    // 3. saveAdoptedPose with non-finite angles produces finite pose whose digest survives JSON roundtrip.
    const state = createDefaultBoneDeformProjectState();
    const saved = saveAdoptedPose(state, "異常値テスト", "メモ", {
      shoulderDeg: Number.NaN,
      elbowDeg: Number.POSITIVE_INFINITY,
      wristDeg: -10,
    });
    expect(saved.ok).toBe(true);
    const reloadedState = JSON.parse(JSON.stringify(saved.state));
    const addedPose = reloadedState.savedPoses[reloadedState.savedPoses.length - 1];
    expect(addedPose.angles).toEqual({ shoulderDeg: 0, elbowDeg: 0, wristDeg: -10 });
    expect(computePoseDigest(addedPose)).toBe(addedPose.digest);
    expect(verifyBoneDeformInvariants(reloadedState).savedPosesIntact).toBe(true);

    // 4. editSceneIndependently & adjustCostumeComparisonSlot keep previous valid values on non-finite patches.
    const sceneEdited = editSceneIndependently(state, 0, {
      angles: { shoulderDeg: -30, elbowDeg: -60, wristDeg: -10 },
      sleeveCorrection: 0.4,
    });
    const sceneAfterNan = editSceneIndependently(sceneEdited.state, 0, {
      angles: { shoulderDeg: Number.NaN, elbowDeg: Number.POSITIVE_INFINITY },
      sleeveCorrection: Number.NaN,
    });
    expect(sceneAfterNan.state.scenes[0].angles).toEqual({
      shoulderDeg: -30,
      elbowDeg: -60,
      wristDeg: -10,
    });
    expect(sceneAfterNan.state.scenes[0].sleeveCorrection).toBe(0.4);

    const slotEdited = adjustCostumeComparisonSlot(state, "long_coat", {
      trialPivotOffsetX: 3.5,
      trialPivotOffsetY: -2.0,
      sleeveCorrection: 0.5,
    });
    const slotAfterNan = adjustCostumeComparisonSlot(slotEdited.state, "long_coat", {
      trialPivotOffsetX: Number.NaN,
      trialPivotOffsetY: Number.NEGATIVE_INFINITY,
      sleeveCorrection: Number.POSITIVE_INFINITY,
    });
    expect(slotAfterNan.state.costumeSlots.long_coat.trialPivotOffsetX).toBe(3.5);
    expect(slotAfterNan.state.costumeSlots.long_coat.trialPivotOffsetY).toBe(-2.0);
    expect(slotAfterNan.state.costumeSlots.long_coat.sleeveCorrection).toBe(0.5);
  });

  it("S6: lipsyncEvalEngine & inbetweenEvalEngine guard non-finite params and invalid frame indices", () => {
    const doc = createStarterLipsyncEvalDocument();
    const { character, expression } = resolveActiveCharacterAndExpression(
      doc.characters,
      doc.selectedCharacterId,
      doc.selectedExpressionId,
    );

    // 1. Non-finite mouth/blink params fall back to DEFAULT_* and match all 120 frames exactly.
    const expectedMouth = generateMouthProposal(
      doc.sample,
      character,
      expression,
      DEFAULT_MOUTH_PARAMS,
      doc.manualEditedFrames,
      doc.lockedHoldFrames,
    );
    const nanMouth = generateMouthProposal(
      doc.sample,
      character,
      expression,
      { silenceGateThreshold: Number.NaN, vowelSensitivity: Number.NaN, minHoldFrames: Number.NaN },
      doc.manualEditedFrames,
      doc.lockedHoldFrames,
    );
    expect(nanMouth).toEqual(expectedMouth);
    expect(
      classifyAcousticMouthViseme(doc.sample.frames[0], {
        silenceGateThreshold: Number.NaN,
        vowelSensitivity: Number.NaN,
        minHoldFrames: Number.NaN,
      }),
    ).toBe("closed");

    const expectedBlink = generateBlinkProposal(
      doc.sample,
      character,
      expression,
      DEFAULT_BLINK_PARAMS,
      doc.manualEditedFrames,
      doc.lockedHoldFrames,
    );
    const nanBlink = generateBlinkProposal(
      doc.sample,
      character,
      expression,
      {
        minPauseFrames: Number.NaN,
        blinkCadenceFrames: Number.POSITIVE_INFINITY,
        blinkDurationFrames: Number.NaN,
        blinkSensitivity: Number.NEGATIVE_INFINITY,
      },
      doc.manualEditedFrames,
      doc.lockedHoldFrames,
    );
    expect(nanBlink).toEqual(expectedBlink);

    // 2. reproposeMouthChannel / reproposeBlinkChannel preserve previous value for non-finite fields.
    const customMouthDoc = reproposeMouthChannel(doc, {
      silenceGateThreshold: 0.12,
      vowelSensitivity: 1.3,
      minHoldFrames: 3,
    });
    const partialNanMouthDoc = reproposeMouthChannel(customMouthDoc, {
      silenceGateThreshold: 0.15,
      vowelSensitivity: Number.NaN,
      minHoldFrames: Number.POSITIVE_INFINITY,
    });
    expect(partialNanMouthDoc.mouthParams).toEqual({
      silenceGateThreshold: 0.15,
      vowelSensitivity: 1.3,
      minHoldFrames: 3,
    });

    const customBlinkDoc = reproposeBlinkChannel(doc, {
      minPauseFrames: 12,
      blinkCadenceFrames: 30,
      blinkDurationFrames: 3,
      blinkSensitivity: 1.2,
    });
    const partialNanBlinkDoc = reproposeBlinkChannel(customBlinkDoc, {
      minPauseFrames: Number.NaN,
      blinkCadenceFrames: 28,
      blinkDurationFrames: Number.NEGATIVE_INFINITY,
      blinkSensitivity: Number.NaN,
    });
    expect(partialNanBlinkDoc.blinkParams).toEqual({
      minPauseFrames: 12,
      blinkCadenceFrames: 28,
      blinkDurationFrames: 3,
      blinkSensitivity: 1.2,
    });

    // 3. Invalid frameIndex values never pollute manualEditedFrames / lockedHoldFrames keys.
    const mouthKeysBefore = Object.keys(doc.manualEditedFrames.mouth);
    const blinkKeysBefore = Object.keys(doc.manualEditedFrames.blink);
    const lockedKeysBefore = Object.keys(doc.lockedHoldFrames);

    let afterInvalid = doc;
    for (const badFrame of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1.5,
      -1,
      120,
    ]) {
      afterInvalid = applyManualMouthEdit(afterInvalid, badFrame, "a");
      afterInvalid = applyManualBlinkEdit(afterInvalid, badFrame, "closed");
      afterInvalid = toggleLockedHoldFrame(afterInvalid, badFrame, "不正");
    }
    expect(Object.keys(afterInvalid.manualEditedFrames.mouth)).toEqual(mouthKeysBefore);
    expect(Object.keys(afterInvalid.manualEditedFrames.blink)).toEqual(blinkKeysBefore);
    expect(Object.keys(afterInvalid.lockedHoldFrames)).toEqual(lockedKeysBefore);
    expect(verifyCharacterMouthIsolation(afterInvalid).passed).toBe(true);

    // 4. inbetweenEvalEngine resolveComparisonFrameStrokes handles NaN / -Infinity / Infinity deterministically.
    const inbetween = createDefaultInbetweenProjectState();
    const scene = inbetween.scenes.turnaround;
    expect(resolveComparisonFrameStrokes(scene, Number.NaN).frame.frameIndex).toBe(0);
    expect(resolveComparisonFrameStrokes(scene, Number.NEGATIVE_INFINITY).frame.frameIndex).toBe(0);
    expect(resolveComparisonFrameStrokes(scene, Number.POSITIVE_INFINITY).frame.frameIndex).toBe(
      scene.frames.length - 1,
    );
  });
});
