import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { SubtitleInspectorTab } from "../features/timeline/SubtitleInspectorTab";
import {
  analyzeSubtitleReadability,
  findNextCyclicCueId,
  mergeSubtitleCueWithNext,
  replaceAllSubtitleCuesText,
  replaceSubtitleCueText,
  searchSubtitleCues,
  splitSubtitleCue,
} from "../features/timeline/subtitleBatchEngine";
import type { SubtitleCueDto, TimelineSnapshotDto_Serialize } from "../generated/bindings";

function makeCue(id: string, startMs: number, endMs: number, text: string): SubtitleCueDto {
  return {
    id,
    startMs,
    endMs,
    text,
    style: { ...DEFAULT_SUBTITLE_STYLE },
  };
}

function findLegacyDarkColors(source: string): string[] {
  const banned = [
    "text-[#65b5ff]",
    "bg-[#1e3a2f]",
    "text-[#6ee7b7]",
    "bg-[#38bdf8]",
    "text-[#e0a84f]",
    "text-[#c78d36]",
    "text-[#34d399]",
    "text-[#f5b942]",
    "bg-[#5a3b18]",
    "text-[#ffd08a]",
  ];
  return banned.filter((token) => source.includes(token));
}

function buildMinimalStudio(cues: readonly SubtitleCueDto[]): StudioStateController {
  const timeline = {
    totalDurationMs: 20_000,
    playheadMs: 0,
    zoomPxPerSec: 80,
    tracks: [
      {
        id: "trk_sub_582",
        kind: "subtitle",
        name: "字幕 S1",
        muted: false,
        hidden: false,
        locked: false,
        volume: 1,
        clips: [],
        subtitleCues: [...cues],
        defaultSubtitleStyle: { ...DEFAULT_SUBTITLE_STYLE },
      },
    ],
  } as unknown as TimelineSnapshotDto_Serialize;

  return {
    project: {
      id: "proj_sub_582",
      name: "字幕仕上げ検証",
      canvas: { width: 1920, height: 1080 },
    },
    timeline,
    playheadMs: 1_500,
    selectedSubtitleCueId: cues[0]?.id ?? null,
    monitorAspectId: "landscape_16_9",
    setSelectedSubtitleCueId: () => undefined,
    setPlayheadMs: () => undefined,
    upsertSubtitleCue: async () => undefined,
    removeSubtitleCue: async () => undefined,
    importSubtitlesSrt: async () => undefined,
    exportSubtitlesSrt: async () => "",
    addTrack: async () => undefined,
  } as unknown as StudioStateController;
}

describe("Issue #582: 字幕横断検索・一括置換、分割・結合、読みやすさ品質チェック、暗色固定色統一", () => {
  it("横断検索と単件・一括置換が正規表現特殊文字を安全に処理し、空検索・0件・同一置換・空文字化を防ぐ", () => {
    const cues: SubtitleCueDto[] = [
      makeCue("c1", 0, 3000, "Shitateya [beta] の紹介です。Shitateya は便利です。"),
      makeCue("c2", 3200, 6200, "shitateya の書き出し機能を試します。"),
      makeCue("c3", 6400, 9400, "別のテロップ行です。"),
      makeCue("c4", 9600, 12000, "単独語"),
    ];

    // 負の検証: 空検索・空白のみは 0 件・置換拒否
    expect(searchSubtitleCues(cues, "   ").matchedCueCount).toBe(0);
    expect(replaceAllSubtitleCuesText(cues, "", "X").rejectedReason).toBe("empty_query");

    // 負の検証: 0 件一致は変更なし
    expect(replaceAllSubtitleCuesText(cues, "存在しない語句", "X").rejectedReason).toBe("no_match");

    // 大文字・小文字区別なし → c1(2箇所) + c2(1箇所) = 2件・3箇所
    const insens = searchSubtitleCues(cues, "Shitateya", { caseSensitive: false });
    expect(insens.matchedCueCount).toBe(2);
    expect(insens.totalMatches).toBe(3);
    expect(insens.matchedCueIds).toEqual(["c1", "c2"]);

    // 大文字・小文字区別あり → c1 のみ
    const sens = searchSubtitleCues(cues, "Shitateya", { caseSensitive: true });
    expect(sens.matchedCueCount).toBe(1);
    expect(sens.totalMatches).toBe(2);

    // 負の検証: 置換前後が同一（大文字小文字区別あり）
    expect(
      replaceSubtitleCueText(cues, "c1", "Shitateya", "Shitateya", { caseSensitive: true })
        .rejectedReason,
    ).toBe("no_change");

    // 正規表現特殊文字 [beta] をリテラル置換
    const escaped = replaceSubtitleCueText(cues, "c1", "[beta]", "正式版");
    expect(escaped.rejectedReason).toBeNull();
    expect(escaped.updatedCue?.text).toContain("Shitateya 正式版");
    // 他字幕は無変更
    expect(escaped.cues.find((c) => c.id === "c2")?.text).toBe(cues[1].text);

    // 全件一括置換
    const all = replaceAllSubtitleCuesText(cues, "shitateya", "仕立て屋", {
      caseSensitive: false,
    });
    expect(all.rejectedReason).toBeNull();
    expect(all.updatedCueCount).toBe(2);
    expect(all.totalReplacedCount).toBe(3);
    expect(all.cues.find((c) => c.id === "c1")?.text).toBe(
      "仕立て屋 [beta] の紹介です。仕立て屋 は便利です。",
    );
    expect(all.cues.find((c) => c.id === "c2")?.text).toBe("仕立て屋 の書き出し機能を試します。");
    expect(all.cues.find((c) => c.id === "c3")?.text).toBe("別のテロップ行です。");

    // 空文字置換で字幕が空になるケースは安全にスキップされる（負の検証）
    const wouldEmpty = replaceSubtitleCueText(cues, "c4", "単独語", "");
    expect(wouldEmpty.rejectedReason).toBe("would_become_empty");
    const batchEmpty = replaceAllSubtitleCuesText(cues, "単独語", "");
    expect(batchEmpty.rejectedReason).toBe("would_become_empty");
    expect(batchEmpty.skippedEmptyCount).toBe(1);
    expect(batchEmpty.cues.find((c) => c.id === "c4")?.text).toBe("単独語");

    // 次へ移動の循環
    expect(findNextCyclicCueId(["c1", "c2"], "c1")).toBe("c2");
    expect(findNextCyclicCueId(["c1", "c2"], "c2")).toBe("c1");
    expect(findNextCyclicCueId([], "c1")).toBeNull();
  });

  it("字幕の 2 分割（再生位置・句読点/中央）と隣接結合（時系列順・末尾/短尺ガード）が安全に動作する", () => {
    const c1 = makeCue("c1", 0, 4000, "前半の文章です。後半の文章です。");
    const c2 = makeCue("c2", 4200, 6200, "次の字幕");
    const shortCue = makeCue("c_short", 0, 350, "短い字幕");
    const oneCharCue = makeCue("c_one", 0, 2000, "あ");

    // 負の検証: 400ms 未満の短尺・1文字以下は分割拒否
    expect(splitSubtitleCue(shortCue, [shortCue]).rejectedReason).toBe("too_short");
    expect(splitSubtitleCue(oneCharCue, [oneCharCue]).rejectedReason).toBe("text_too_short");

    // 再生位置が区間内 → その時刻で分割、句読点で自然な区切り
    const splitByPlayhead = splitSubtitleCue(c1, [c1, c2], { playheadMs: 1800 });
    expect(splitByPlayhead.rejectedReason).toBeNull();
    expect(splitByPlayhead.splitMs).toBe(1800);
    expect(splitByPlayhead.first?.endMs).toBe(1800);
    expect(splitByPlayhead.second?.startMs).toBe(1800);
    expect(splitByPlayhead.first?.text).toBe("前半の文章です。");
    expect(splitByPlayhead.second?.text).toBe("後半の文章です。");
    expect(splitByPlayhead.second?.id).not.toBe(c1.id);

    // 再生位置が区間外 → 中央比例時刻へフォールバック
    const splitByMid = splitSubtitleCue(c1, [c1, c2], { playheadMs: 9999 });
    expect(splitByMid.splitMs).toBe(2000);

    // 時刻が逆順に並んでいても開始時刻順の隣接字幕と結合する
    const merged = mergeSubtitleCueWithNext([c2, c1], "c1");
    expect(merged.rejectedReason).toBeNull();
    expect(merged.removedCueId).toBe("c2");
    expect(merged.merged?.startMs).toBe(0);
    expect(merged.merged?.endMs).toBe(6200);
    expect(merged.merged?.text).toBe("前半の文章です。後半の文章です。\n次の字幕");
    expect(merged.cues).toHaveLength(1);

    // 負の検証: 末尾字幕・1件のみのときは結合拒否
    expect(mergeSubtitleCueWithNext([c1, c2], "c2").rejectedReason).toBe("no_next_cue");
    expect(mergeSubtitleCueWithNext([c1], "c1").rejectedReason).toBe("no_next_cue");
  });

  it("読みやすさ品質チェックが 4 種（CPS超過・1行長超過・短尺・重なり）を正確に検出し、正常字幕では誤検出 0 件になる", () => {
    // 負の検証: すべて適正基準内の字幕は誤検出 0 件
    const cleanCues = [
      makeCue("ok1", 0, 3000, "こんにちは、\nShitateyaです。"),
      makeCue("ok2", 3200, 6200, "字幕の読みやすさを\n確認します。"),
    ];
    const cleanReport = analyzeSubtitleReadability(cleanCues);
    expect(cleanReport.counts.totalIssueCues).toBe(0);
    expect(cleanReport.counts.cpsExceeded).toBe(0);
    expect(cleanReport.counts.lineTooLong).toBe(0);
    expect(cleanReport.counts.tooShort).toBe(0);
    expect(cleanReport.counts.overlap).toBe(0);

    // 正の検証: 4 種類すべての異常を検出
    const badCues = [
      makeCue("cps", 0, 1000, "一秒で読むには長すぎる字幕文章です。"), // 18字/秒 + overlap
      makeCue("line", 800, 4800, "あいうえおかきくけこさしすせそたちつてとなにぬねの"), // 25字/行 + overlap
      makeCue("short", 5000, 5400, "一瞬"), // 400ms
    ];
    const badReport = analyzeSubtitleReadability(badCues);
    expect(badReport.counts.cpsExceeded).toBe(1);
    expect(badReport.counts.lineTooLong).toBe(1);
    expect(badReport.counts.tooShort).toBe(1);
    expect(badReport.counts.overlap).toBe(1);
    expect(badReport.issueCueIds).toEqual(["cps", "line", "short"]);
    expect(badReport.issuesByCueId.cps.map((i) => i.code)).toContain("cps_exceeded");
    expect(badReport.issuesByCueId.line.map((i) => i.code)).toContain("line_too_long");
    expect(badReport.issuesByCueId.short.map((i) => i.code)).toContain("too_short");

    // 3件連続で重複しても中央の字幕には重なり警告が 1 つだけ付く（React key 重複防止）
    const tripleOverlap = [
      makeCue("t1", 0, 3000, "一つ目"),
      makeCue("t2", 1000, 4000, "二つ目"),
      makeCue("t3", 2000, 5000, "三つ目"),
    ];
    const tripleReport = analyzeSubtitleReadability(tripleOverlap);
    const midOverlaps = tripleReport.issuesByCueId.t2.filter((i) => i.code === "overlap");
    expect(midOverlaps).toHaveLength(1);
    expect(midOverlaps[0].detailJa).toBe("前後の字幕と重複");
  });

  it("字幕編集パネルに新機能 UI が描画され、暗色固定色 13 箇所が完全に排除されている（負の検証付き）", () => {
    // 負の検証: 旧固定色を渡すと必ず検出される
    expect(findLegacyDarkColors('class="bg-[#1e3a2f] text-[#65b5ff]"')).toEqual([
      "text-[#65b5ff]",
      "bg-[#1e3a2f]",
    ]);

    const src = readFileSync(
      resolve(process.cwd(), "src/features/timeline/SubtitleInspectorTab.tsx"),
      "utf8",
    );
    expect(findLegacyDarkColors(src)).toEqual([]);

    const cues = [
      makeCue("c1", 0, 3000, "あいうえおかきくけこさしすせそたちつてとな"),
      makeCue("c2", 3200, 6200, "次の字幕"),
    ];
    const html = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, {
        studio: buildMinimalStudio(cues),
      }),
    );

    expect(html).toContain('data-testid="subtitle-qc-bar"');
    expect(html).toContain('data-testid="subtitle-qc-filter-btn"');
    expect(html).toContain('data-testid="subtitle-qc-next-btn"');
    expect(html).toContain('data-testid="subtitle-search-replace-bar"');
    expect(html).toContain('data-testid="subtitle-replace-all-btn"');
    expect(html).toContain('data-testid="subtitle-split-btn"');
    expect(html).toContain('data-testid="subtitle-merge-next-btn"');
    expect(html).toContain("要確認 1 件");
    expect(html).toContain("行長すぎ");
  });
});
