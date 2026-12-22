import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { worldBibleActions } from "../features/bible";
import {
  buildScriptBeatUsageMap,
  computeScriptRevisionImpacts,
  findUnusedScriptBeats,
  resolveCutScriptSource,
  StoryboardWorkspace,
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

afterEach(() => {
  storyboardActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("Toon Boom Storyboard Pro 級 脚本取り込み・複数カット割当・改訂差分と選択反映 利用者シナリオ (Issue #513)", () => {
  it("シナリオ 1（クローズ条件1）: 日本語脚本を取り込み、場面ごとの話者・セリフ・ト書き・場所・時間帯・登場人物が構造化され、既存の設定資料（人物・場所）へ結び付けられる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_script_513_s1";
    worldBibleActions.syncContext(
      { projectId, projectTitle: "珈琲と夕暮れ", seriesId: null },
      { seedIfEmpty: false },
    );

    const aoiEntry = worldBibleActions.addEntry({
      kind: "character",
      title: "主人公 アオイ",
      disambiguationTag: "現在・24歳",
      summary: "落ち着いた声色。コーヒー焙煎士見習い。",
    });
    const renEntry = worldBibleActions.addEntry({
      kind: "character",
      title: "バリスタ レン",
      disambiguationTag: "喫茶店マスター",
      summary: "穏やかな笑顔で周囲を見守る。",
    });
    const cafeEntry = worldBibleActions.addEntry({
      kind: "location",
      title: "喫茶店",
      disambiguationTag: "夕暮れの木造カウンター",
      summary: "西日が斜めに差し込む落ち着いた内装。",
    });
    const alleyEntry = worldBibleActions.addEntry({
      kind: "location",
      title: "雨上がりの路地裏",
      disambiguationTag: "夜景背景",
      summary: "濡れた路面に街灯が反射する。",
    });
    const bibleEntries = [aoiEntry, renEntry, cafeEntry, alleyEntry];

    storyboardActions.setActiveProject(projectId);

    const rawScript = [
      "○ 喫茶店・夕方",
      "アオイ「新しいコーヒー豆を試してみよう」",
      "（カウンター越しに笑顔を見せる）",
      "レン「いい香りだね。夕方の光にちょうど合うよ」",
      "",
      "○ 路地裏・夜",
      "（濡れた路面に街灯が滲む）",
      "アオイ「明日はもっと早く店を開けよう」",
    ].join("\n");

    const parsed = storyboardActions.importScriptFromText(rawScript, {
      title: "第1話 夕暮れの喫茶店",
      bibleEntries,
      replaceExisting: true,
    });

    expect(parsed).not.toBeNull();
    if (!parsed) return;

    expect(parsed.title).toBe("第1話 夕暮れの喫茶店");
    expect(parsed.revisionNumber).toBe(1);
    expect(parsed.scenes).toHaveLength(2);

    // 第1場: 自動解析＋設定資料への自動紐づけ
    const scene1 = parsed.scenes[0];
    expect(scene1.sceneCode).toBe("S-01");
    expect(scene1.heading).toBe("○ 喫茶店・夕方");
    expect(scene1.locationName).toBe("喫茶店");
    expect(scene1.timeOfDay).toBe("夕方");
    expect(scene1.locationBibleEntryId).toBe(cafeEntry.entryId);
    expect(scene1.characterBindings).toEqual([
      { speakerName: "アオイ", bibleEntryId: aoiEntry.entryId },
      { speakerName: "レン", bibleEntryId: renEntry.entryId },
    ]);
    expect(scene1.beats).toHaveLength(3);
    expect(scene1.beats[0]).toMatchObject({
      kind: "dialogue",
      speakerName: "アオイ",
      speakerBibleEntryId: aoiEntry.entryId,
      text: "新しいコーヒー豆を試してみよう",
      revisionNumber: 1,
    });
    expect(scene1.beats[1]).toMatchObject({
      kind: "action",
      text: "カウンター越しに笑顔を見せる",
      revisionNumber: 1,
    });
    expect(scene1.beats[2]).toMatchObject({
      kind: "dialogue",
      speakerName: "レン",
      speakerBibleEntryId: renEntry.entryId,
      text: "いい香りだね。夕方の光にちょうど合うよ",
      revisionNumber: 1,
    });

    // 第2場: 手動で場所設定を既存設定資料へ結び付けられること
    const scene2 = parsed.scenes[1];
    expect(scene2.sceneCode).toBe("S-02");
    expect(scene2.locationName).toBe("路地裏");
    expect(scene2.timeOfDay).toBe("夜");
    storyboardActions.bindScriptLocation(scene2.sceneId, alleyEntry.entryId);

    const afterManualBind = storyboardActions.setActiveProject(projectId).scriptDocument;
    expect(afterManualBind?.scenes[1].locationBibleEntryId).toBe(alleyEntry.entryId);
  });

  it("シナリオ 2（クローズ条件2）: 1場面の3ビートを2カットへ割り当てると残り1ビートが未使用として検出され、セリフ改訂時に影響カットと未使用箇所を正確に突き合わせ確認できる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_script_513_s2";
    storyboardActions.setActiveProject(projectId);

    const rev1Text = [
      "○ 喫茶店・夕方",
      "アオイ「新しいコーヒー豆を試してみよう」",
      "レン「いい香りだね。夕方の光にちょうど合うよ」",
      "（カウンター越しに笑顔を見せる）",
    ].join("\n");

    const scriptRev1 = storyboardActions.importScriptFromText(rev1Text, {
      title: "喫茶店ワンシーン",
      replaceExisting: true,
    });
    expect(scriptRev1).not.toBeNull();
    if (!scriptRev1) return;

    const scene = scriptRev1.scenes[0];
    expect(scene.beats).toHaveLength(3);
    const [beatAoi, beatRen, beatActionUnused] = scene.beats;

    // 1場面の3ビートのうち、2ビートを別々の2カットへ割り当て、残り1ビートを未割当にする
    const cutA = storyboardActions.assignScriptBeatsToNewCut(scene.sceneId, [beatAoi.beatId], {
      title: "喫茶店・アオイの提案",
    });
    const cutB = storyboardActions.assignScriptBeatsToNewCut(scene.sceneId, [beatRen.beatId], {
      title: "喫茶店・レンの返答",
    });
    expect(cutA).not.toBeNull();
    expect(cutB).not.toBeNull();
    if (!cutA || !cutB) return;

    const sessionBeforeRevision = storyboardActions.setActiveProject(projectId);
    const usage = buildScriptBeatUsageMap(scriptRev1, sessionBeforeRevision.cuts);
    expect(usage[beatAoi.beatId].map((u) => u.cutCode)).toEqual([cutA.cutCode]);
    expect(usage[beatRen.beatId].map((u) => u.cutCode)).toEqual([cutB.cutCode]);
    expect(usage[beatActionUnused.beatId]).toEqual([]);

    // 残り1ビートが未使用として検出されること
    const unusedBefore = findUnusedScriptBeats(scriptRev1, sessionBeforeRevision.cuts);
    expect(unusedBefore).toHaveLength(1);
    expect(unusedBefore[0].beat.beatId).toBe(beatActionUnused.beatId);
    expect(unusedBefore[0].beat.text).toBe("カウンター越しに笑顔を見せる");

    // 脚本のセリフを改訂（アオイとレンのセリフを書き換え、さらに新セリフを1行追記）
    const rev2Text = [
      "○ 喫茶店・夕方",
      "アオイ「今朝焙煎した深煎り豆で淹れてみよう」",
      "レン「すごく深い香りだね。夕焼けにぴったりだ」",
      "（カウンター越しに笑顔を見せる）",
      "アオイ「ゆっくり飲んでいってよ」",
    ].join("\n");

    const scriptRev2 = storyboardActions.reviseScriptFromText(rev2Text);
    expect(scriptRev2).not.toBeNull();
    if (!scriptRev2) return;
    expect(scriptRev2.revisionNumber).toBe(2);

    // 不変 sceneId / beatId が維持され、影響カット2件と未使用2件（既存未使用1＋新規追加1）が突き合わせ表示されること
    const sessionAfterRevision = storyboardActions.setActiveProject(projectId);
    const summary = computeScriptRevisionImpacts(scriptRev2, sessionAfterRevision.cuts);

    expect(summary.impactedCuts).toHaveLength(2);
    const impactA = summary.impactedCuts.find((item) => item.cutId === cutA.cutId);
    const impactB = summary.impactedCuts.find((item) => item.cutId === cutB.cutId);
    expect(impactA?.dialogueChanged).toBe(true);
    expect(impactA?.currentDialogue).toBe("新しいコーヒー豆を試してみよう");
    expect(impactA?.proposedDialogue).toBe("今朝焙煎した深煎り豆で淹れてみよう");
    expect(impactB?.dialogueChanged).toBe(true);
    expect(impactB?.currentDialogue).toBe("いい香りだね。夕方の光にちょうど合うよ");
    expect(impactB?.proposedDialogue).toBe("すごく深い香りだね。夕焼けにぴったりだ");

    expect(summary.unusedBeats).toHaveLength(2);
    expect(summary.unusedBeats.some((u) => u.beat.beatId === beatActionUnused.beatId)).toBe(true);
    const newlyAddedUnused = summary.unusedBeats.find(
      (u) => u.beat.text === "ゆっくり飲んでいってよ",
    );
    expect(newlyAddedUnused?.isNewInLatestRevision).toBe(true);
  });

  it("シナリオ 3（クローズ条件3）: 承認済み保護・独自演出指示付きカットと反映対象カットを選択反映したとき、選択カットのみ新セリフへ更新され承認済みセリフと独自演出指示は1文字も上書きされず、保存・再読込後も出典へ戻れる", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_script_513_s3";
    storyboardActions.setActiveProject(projectId);

    const rev1Text = [
      "○ 喫茶店・夕方",
      "アオイ「新しいコーヒー豆を試してみよう」",
      "レン「いい香りだね。夕方の光にちょうど合うよ」",
      "（カップから立ち昇る湯気を捉える）",
    ].join("\n");

    const scriptRev1 = storyboardActions.importScriptFromText(rev1Text, {
      title: "喫茶店保護検証脚本",
      replaceExisting: true,
    });
    expect(scriptRev1).not.toBeNull();
    if (!scriptRev1) return;

    const scene = scriptRev1.scenes[0];
    const [beat1, beat2] = scene.beats;

    // 2カットへ分割割当
    const approvedCut = storyboardActions.assignScriptBeatsToNewCut(scene.sceneId, [beat1.beatId], {
      title: "承認済みカット（アオイ）",
    });
    const editableCut = storyboardActions.assignScriptBeatsToNewCut(scene.sceneId, [beat2.beatId], {
      title: "改訂反映対象カット（レン）",
    });
    expect(approvedCut).not.toBeNull();
    expect(editableCut).not.toBeNull();
    if (!approvedCut || !editableCut) return;

    // 両カットに演出担当者の独自の演出指示を記入し、approvedCut は承認済み保護にする
    const approvedCustomDirection =
      "バストアップから緩やかに寄り。西日の逆光リムライトを残し、2拍ためてから喋り出す。";
    const editableCustomDirection =
      "肩越しショット。カップの湯気にピントを合わせてからレンの笑顔へフォーカス送り。";

    storyboardActions.updateCut(approvedCut.cutId, { directionNotes: approvedCustomDirection });
    storyboardActions.updateCut(editableCut.cutId, { directionNotes: editableCustomDirection });
    storyboardActions.setCutDialogueApproved(approvedCut.cutId, true);

    // 脚本を rev.2 へ改訂
    const rev2Text = [
      "○ 喫茶店・夜",
      "アオイ「今夜限定の浅煎りブレンドを淹れてみよう」",
      "レン「爽やかな香りだね。夜の落ち着いた灯りに合うよ」",
      "（カップから立ち昇る湯気を捉える）",
    ].join("\n");
    const scriptRev2 = storyboardActions.reviseScriptFromText(rev2Text);
    expect(scriptRev2?.revisionNumber).toBe(2);
    if (!scriptRev2) return;

    // 影響解析: 承認済みカットは保護ON＆初期チェックOFF、未承認カットは初期チェックON、両カットとも独自演出指示保護フラグON
    const sessionBeforeApply = storyboardActions.setActiveProject(projectId);
    const impacts = computeScriptRevisionImpacts(scriptRev2, sessionBeforeApply.cuts);
    const approvedImpact = impacts.impactedCuts.find((i) => i.cutId === approvedCut.cutId);
    const editableImpact = impacts.impactedCuts.find((i) => i.cutId === editableCut.cutId);

    expect(approvedImpact?.isApprovedProtected).toBe(true);
    expect(approvedImpact?.hasCustomDirectionNotes).toBe(true);
    expect(approvedImpact?.defaultSelectedForApply).toBe(false);

    expect(editableImpact?.isApprovedProtected).toBe(false);
    expect(editableImpact?.hasCustomDirectionNotes).toBe(true);
    expect(editableImpact?.defaultSelectedForApply).toBe(true);

    // 誤って allowOverwriteApproved なしで approvedCut へ apply を試みても、承認保護で上書き拒否されること
    const guardedResult = storyboardActions.applyScriptRevisionDecisions([
      { cutId: approvedCut.cutId, decision: "apply" },
    ]);
    expect(guardedResult.skippedProtectedCutIds).toContain(approvedCut.cutId);
    expect(
      storyboardActions.setActiveProject(projectId).cuts.find((c) => c.cutId === approvedCut.cutId)
        ?.dialogue,
    ).toBe("新しいコーヒー豆を試してみよう");

    // 演出担当者が「approvedCut は見送り、editableCut のみ反映」を確定実行
    const applyResult = storyboardActions.applyScriptRevisionDecisions([
      { cutId: approvedCut.cutId, decision: "reject" },
      { cutId: editableCut.cutId, decision: "apply" },
    ]);
    expect(applyResult.appliedCutIds).toEqual([editableCut.cutId]);
    expect(applyResult.rejectedCutIds).toEqual([approvedCut.cutId]);

    const afterApply = storyboardActions.setActiveProject(projectId);
    const approvedAfter = afterApply.cuts.find((c) => c.cutId === approvedCut.cutId);
    const editableAfter = afterApply.cuts.find((c) => c.cutId === editableCut.cutId);

    // 1. 選択したカットだけ新セリフへ更新され、その独自演出指示は1文字も上書きされないこと
    expect(editableAfter?.dialogue).toBe("爽やかな香りだね。夜の落ち着いた灯りに合うよ");
    expect(editableAfter?.directionNotes).toBe(editableCustomDirection);
    expect(editableAfter?.storyContext?.storyTimeLabel).toBe("夜");

    // 2. 承認済みカットのセリフと独自演出指示は1文字も上書きされないこと
    expect(approvedAfter?.dialogue).toBe("新しいコーヒー豆を試してみよう");
    expect(approvedAfter?.directionNotes).toBe(approvedCustomDirection);

    // 3. Undo / Redo でも整合性を保って復元できること
    expect(storyboardActions.undo()).toBe(true);
    expect(
      storyboardActions.setActiveProject(projectId).cuts.find((c) => c.cutId === editableCut.cutId)
        ?.dialogue,
    ).toBe("いい香りだね。夕方の光にちょうど合うよ");
    expect(storyboardActions.redo()).toBe(true);
    expect(
      storyboardActions.setActiveProject(projectId).cuts.find((c) => c.cutId === editableCut.cutId)
        ?.dialogue,
    ).toBe("爽やかな香りだね。夜の落ち着いた灯りに合うよ");

    // 4. 保存→再読込（プロジェクト再開）後も、すべてのカットから脚本の出典箇所（場面・該当ビート）へ戻れること
    const reloaded = storyboardActions.reloadFromStorage(projectId);
    expect(reloaded.scriptDocument?.revisionNumber).toBe(2);

    const reloadedApproved = reloaded.cuts.find((c) => c.cutId === approvedCut.cutId);
    const reloadedEditable = reloaded.cuts.find((c) => c.cutId === editableCut.cutId);
    expect(reloadedApproved?.dialogue).toBe("新しいコーヒー豆を試してみよう");
    expect(reloadedApproved?.directionNotes).toBe(approvedCustomDirection);
    expect(reloadedEditable?.dialogue).toBe("爽やかな香りだね。夜の落ち着いた灯りに合うよ");
    expect(reloadedEditable?.directionNotes).toBe(editableCustomDirection);

    const sourceApproved = storyboardActions.jumpToCutScriptSource(approvedCut.cutId);
    expect(sourceApproved?.isAvailable).toBe(true);
    expect(sourceApproved?.scene?.sceneCode).toBe("S-01");
    expect(sourceApproved?.beats.map((b) => b.beatId)).toEqual([beat1.beatId]);

    expect(reloadedEditable).toBeDefined();
    if (!reloadedEditable) return;
    const sourceEditable = resolveCutScriptSource(reloadedEditable, reloaded.scriptDocument);
    expect(sourceEditable?.isAvailable).toBe(true);
    expect(sourceEditable?.scene?.sceneCode).toBe("S-01");
    expect(sourceEditable?.beats.map((b) => b.beatId)).toEqual([beat2.beatId]);

    const jumpedState = storyboardActions.setActiveProject(projectId);
    expect(jumpedState.highlightedScriptTarget).toEqual({
      sceneId: scene.sceneId,
      beatIds: [beat1.beatId],
      cutId: approvedCut.cutId,
    });
  });

  it("シナリオ 4（UI 統合検証）: 絵コンテワークスペースの「脚本・改訂連動」タブで設定紐づけ・未使用ビート・改訂差分と承認保護バッジ・出典ジャンプが描画される", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const projectId = "proj_script_513_s4";
    storyboardActions.setActiveProject(projectId);

    // デフォルト脚本の S-01 (C-001 承認済み保護) と S-02 (C-002 未承認) を改訂して差分を出す
    const initialScript = storyboardActions.setActiveProject(projectId).scriptDocument;
    expect(initialScript).not.toBeNull();
    if (!initialScript) return;

    storyboardActions.editScriptBeatText(
      "scene_default_s01",
      "beat_default_s01_02",
      "眩しい朝が、いま静かに始まる。",
    );
    storyboardActions.editScriptBeatText(
      "scene_default_s02",
      "beat_default_s02_02",
      "今日こそ、あの約束を自分の手で果たそう。",
    );

    const html = renderToStaticMarkup(
      createElement(StoryboardWorkspace, {
        projectId,
        fps: 30,
        initialViewMode: "script",
        mediaPool: [],
        mediaThumbUrls: new Map(),
        onSyncToTimeline: async () => null,
      }),
    );

    expect(html).toContain('data-testid="storyboard-mode-script-btn"');
    expect(html).toContain("脚本・改訂連動");
    expect(html).toContain('data-testid="script-storyboard-panel"');
    expect(html).toContain('data-testid="script-impact-card-C-001"');
    expect(html).toContain('data-testid="script-impact-protected-badge-C-001"');
    expect(html).toContain('data-testid="script-impact-direction-protected-badge-C-001"');
    expect(html).toContain('data-testid="script-impact-card-C-002"');
    expect(html).toContain('data-testid="script-unused-item-beat_default_s02_03"');
    expect(html).toContain("選択した採否を確定して反映");
    expect(html).toContain("出典へ戻る");
  });
});
