import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BoneDeformEvalStudioModal } from "../features/photo/BoneDeformEvalStudioModal";
import {
  buildBoneEvaluationReport,
  createDefaultBoneDeformProjectState,
} from "../features/photo/boneDeformEvalEngine";
import {
  BONE_EVAL_FAVORITES_STORAGE_KEY,
  BONE_EVAL_HISTORY_LIMIT,
  BONE_EVAL_SHARE_SCHEMA,
  type BoneEvalStorageLike,
  captureBoneHistorySnapshot,
  captureComparisonSnapshot,
  clampSleeveCorrection,
  countAbDifferences,
  createEmptyBoneHistory,
  detectBoneEvalLeak,
  exportBoneEvalCsv,
  exportBoneEvalJson,
  exportBoneEvalMarkdown,
  filterAndSortSavedPoses,
  loadFavoritePoseNamesByProject,
  parseBoneEvalImportJson,
  pushBoneHistory,
  redoBoneHistory,
  saveFavoritePoseNamesByProject,
  toggleFavoritePoseName,
  undoBoneHistory,
} from "../features/photo/boneDeformEvalExport";

function createMemoryStorage(): BoneEvalStorageLike & { setRaw(key: string, value: string): void } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    setRaw: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("Issue #942: 切り絵ボーン比較評価スタジオ（2 案比較・専用履歴・姿勢お気に入り／検索・3 形式共有）", () => {
  it("S1: A/B 比較の差分項目数計算が肩・ひじ・手首・場面ひじ・場面袖補正を正確にカウントし同一時は 0 を返す", () => {
    const base = createDefaultBoneDeformProjectState();
    const snapA = captureComparisonSnapshot(base);
    expect(countAbDifferences(snapA, snapA)).toBe(0);
    expect(countAbDifferences(snapA, null)).toBe(0);

    const snapB = {
      liveAngles: {
        shoulderDeg: snapA.liveAngles.shoulderDeg - 20,
        elbowDeg: snapA.liveAngles.elbowDeg - 15,
        wristDeg: snapA.liveAngles.wristDeg,
      },
      sceneIndex: snapA.sceneIndex,
      sceneElbowDeg: snapA.sceneElbowDeg - 10,
      sceneSleeveCorrection: Math.min(1, snapA.sceneSleeveCorrection + 0.3),
    };
    expect(countAbDifferences(snapA, snapB)).toBe(4);
  });

  it("S2: 専用 Undo/Redo が最大 50 段で往復し、元絵・採用済み姿勢・元衣装の不変保護を一切破壊しない", () => {
    const base = createDefaultBoneDeformProjectState();
    const s0 = captureBoneHistorySnapshot(base);
    let stack = createEmptyBoneHistory();

    // 負の検証: 空履歴での Undo/Redo は null
    expect(undoBoneHistory(stack, s0).snapshot).toBeNull();
    expect(redoBoneHistory(stack, s0).snapshot).toBeNull();

    const s1 = {
      ...s0,
      liveAngles: { shoulderDeg: -60, elbowDeg: -80, wristDeg: 10 },
      sceneSleeveCorrection: 0.4,
    };
    stack = pushBoneHistory(stack, s0);

    const u = undoBoneHistory(stack, s1);
    expect(u.snapshot).toEqual(s0);
    const r = redoBoneHistory(u.stack, s0);
    expect(r.snapshot).toEqual(s1);

    // 50 段上限
    let capped = createEmptyBoneHistory();
    for (let i = 0; i < BONE_EVAL_HISTORY_LIMIT + 12; i += 1) {
      capped = pushBoneHistory(capped, {
        ...s0,
        liveAngles: { ...s0.liveAngles, shoulderDeg: -10 - (i % 50) },
      });
    }
    expect(capped.past).toHaveLength(BONE_EVAL_HISTORY_LIMIT);

    // 不変保護は常に 100%
    const report = buildBoneEvaluationReport(base);
    expect(report.invariants.baseArtworkMatchPercent).toBe(100);
    expect(report.invariants.savedPosesMatchPercent).toBe(100);
    expect(report.invariants.baseCostumeMatchPercent).toBe(100);
  });

  it("S3: 採用済み姿勢の★お気に入り先頭固定・語句検索・0 件表示・永続化・破損 JSON 復旧が動作する", () => {
    const storage = createMemoryStorage();
    const base = createDefaultBoneDeformProjectState();
    const poses = [
      ...base.savedPoses,
      {
        poseId: "pose_extra_demo",
        nameJa: "走る前の構え",
        angles: { shoulderDeg: -45, elbowDeg: -95, wristDeg: 12 },
        noteJa: "躍動感テスト用",
        locked: true,
        digest: "sha256:extra",
      },
    ];

    let favs: string[] = [];
    favs = toggleFavoritePoseName(favs, "走る前の構え");
    const sorted = filterAndSortSavedPoses(poses, favs, "");
    expect(sorted[0].nameJa).toBe("走る前の構え");

    // 検索（メモ対象）
    expect(filterAndSortSavedPoses(poses, favs, "躍動感").map((p) => p.nameJa)).toEqual([
      "走る前の構え",
    ]);
    // 負の検証: 0 件時は空配列を返す
    expect(filterAndSortSavedPoses(poses, favs, "該当しない語句")).toHaveLength(0);

    // 永続化と再読込復元
    saveFavoritePoseNamesByProject({ proj_a: favs }, storage);
    expect(loadFavoritePoseNamesByProject(storage).proj_a).toEqual(["走る前の構え"]);

    // 負の検証: 破損 JSON から安全に空オブジェクトへ復旧
    storage.setRaw(BONE_EVAL_FAVORITES_STORAGE_KEY, "{broken json!!!");
    expect(loadFavoritePoseNamesByProject(storage)).toEqual({});
  });

  it("S4: 3 形式書き出し（MD/CSV BOM＋数式防御/JSON）・重複 3 方針・範囲補正・既存保護・内部 ID/絶対パス非露出", () => {
    const base = createDefaultBoneDeformProjectState();
    const evilState = {
      ...base,
      savedPoses: [
        ...base.savedPoses,
        {
          poseId: "pose_evil_id",
          nameJa: '=HYPERLINK("http://evil","x")',
          angles: { shoulderDeg: -30, elbowDeg: -50, wristDeg: 5 },
          noteJa: "+CMD('calc') /Users/secret/file.png",
          locked: true,
          digest: "sha256:evil",
        },
      ],
    };
    const favs = ['=HYPERLINK("http://evil","x")'];

    // 1. Markdown
    const md = exportBoneEvalMarkdown(evilState, favs);
    expect(md).toContain("# 切り絵ボーン・重み付きメッシュ変形 評価レポート");
    expect(detectBoneEvalLeak(md)).toEqual([]);

    // 2. CSV (UTF-8 BOM + 数式無害化 + 絶対パス除去)
    const csv = exportBoneEvalCsv(evilState, favs);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'+CMD('calc')");
    expect(detectBoneEvalLeak(csv)).toEqual([]);

    // 3. JSON (内部 ID・digest・絶対パス非露出)
    const json = exportBoneEvalJson(evilState, favs, { nowIso: "2026-12-23T08:00:00.000Z" });
    expect(detectBoneEvalLeak(json)).toEqual([]);
    const parsed = JSON.parse(json) as {
      schema: string;
      poses: Record<string, unknown>[];
      scenes: Record<string, unknown>[];
    };
    expect(parsed.schema).toBe(BONE_EVAL_SHARE_SCHEMA);
    expect(parsed.poses[0].poseId).toBeUndefined();
    expect(parsed.poses[0].digest).toBeUndefined();
    expect(parsed.scenes[0].sceneId).toBeUndefined();

    // 4. 破損 JSON / 空 / スキーマ違い
    expect(parseBoneEvalImportJson(base.savedPoses, "", "skip").ok).toBe(false);
    expect(parseBoneEvalImportJson(base.savedPoses, "{broken", "skip").ok).toBe(false);
    expect(parseBoneEvalImportJson(base.savedPoses, '{"poses":[]}', "skip").ok).toBe(false);

    // 5. 重複 3 方針 + 角度/袖補正クランプ + 非有限値防御 + 制御文字除去 + locked 保護
    const existingPoseName = base.savedPoses[0].nameJa;
    const incoming = JSON.stringify({
      schema: BONE_EVAL_SHARE_SCHEMA,
      version: 1,
      poses: [
        {
          nameJa: existingPoseName,
          noteJa: "上書き試行",
          angles: { shoulderDeg: -999, elbowDeg: 999, wristDeg: "bad" },
          favorite: false,
        },
        {
          nameJa: "新規ジャンプ姿勢\u0007",
          noteJa: "テスト\t/home/secret/a.png",
          angles: { shoulderDeg: -999, elbowDeg: -45, wristDeg: 999 },
          favorite: true,
        },
      ],
      scenes: [
        {
          titleJa: base.scenes[0].titleJa,
          angles: { shoulderDeg: 20, elbowDeg: -999, wristDeg: 0 },
          sleeveCorrection: 5.5,
        },
      ],
    });

    const skipRes = parseBoneEvalImportJson(base.savedPoses, incoming, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.addedCount).toBe(1);
    expect(skipRes.skippedCount).toBe(1);
    expect(skipRes.posesToAdd[0].nameJa).toBe("新規ジャンプ姿勢");
    expect(skipRes.posesToAdd[0].angles.shoulderDeg).toBe(-115);
    expect(skipRes.posesToAdd[0].angles.wristDeg).toBe(45);
    expect(skipRes.posesToAdd[0].noteJa).not.toContain("/home/");
    expect(skipRes.scenesNormalized[0].angles.elbowDeg).toBe(-135);
    expect(skipRes.scenesNormalized[0].sleeveCorrection).toBe(1);

    const owRes = parseBoneEvalImportJson(base.savedPoses, incoming, "overwrite");
    expect(owRes.ok).toBe(true);
    expect(owRes.protectedLockedCount).toBe(1);
    expect(owRes.skippedCount).toBe(1);
    expect(owRes.addedCount).toBe(1);

    const renameRes = parseBoneEvalImportJson(base.savedPoses, incoming, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(1);
    expect(renameRes.addedCount).toBe(1);
    expect(renameRes.posesToAdd.some((p) => p.nameJa === `${existingPoseName} (2)`)).toBe(true);

    // 袖補正ヘルパー非有限値防御
    expect(clampSleeveCorrection(Number.NaN)).toEqual({ value: 0, clamped: true });
    expect(clampSleeveCorrection(-0.5)).toEqual({ value: 0, clamped: true });
    expect(clampSleeveCorrection(2.0)).toEqual({ value: 1, clamped: true });
  });

  it("S5: ux-v21-polish-630 契約（disabled:opacity- 不使用・onCloseRef・Esc [open]）と SSR 新 UI 描画を維持", () => {
    const src = readFileSync(resolve("src/features/photo/BoneDeformEvalStudioModal.tsx"), "utf8");
    expect(src).not.toContain("disabled:opacity-");
    expect(src).not.toMatch(/\btext-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/(?<![a-z]:)hover:brightness-\d+/);
    expect(src).not.toMatch(/(?<![a-z]:)hover:opacity-\d+/);
    expect(src).toMatch(/onCloseRef/);
    expect(src).toMatch(/registerModalEscapeHandler[\s\S]{0,220}\},\s*\[open\]\)/);

    const html = renderToStaticMarkup(
      createElement(BoneDeformEvalStudioModal, {
        open: true,
        projectId: "proj-942",
        onClose: () => {},
      }),
    );
    expect(html).toContain('data-testid="bone-undo-btn"');
    expect(html).toContain('data-testid="bone-redo-btn"');
    expect(html).toContain('data-testid="bone-share-toggle-btn"');
    expect(html).toContain('data-testid="bone-ab-slot-a-btn"');
    expect(html).toContain('data-testid="bone-ab-slot-b-btn"');
    expect(html).toContain('data-testid="bone-ab-diff-badge"');
    expect(html).toContain('data-testid="bone-pose-search-input"');
    expect(html).toContain('data-testid="bone-pose-count"');
    expect(html).not.toContain("disabled:opacity-");
  });
});
