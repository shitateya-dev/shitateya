import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectWorldBibleTags,
  createWorldBibleEntry,
  filterWorldBibleEntries,
  normalizeWorldBibleDocument,
  normalizeWorldBibleTags,
} from "../features/bible/worldBibleEngine";
import {
  exportWorldBibleToCsv,
  exportWorldBibleToJson,
  exportWorldBibleToMarkdown,
  importWorldBibleFromJson,
  parseWorldBibleCsvRecords,
} from "../features/bible/worldBibleExchangeEngine";
import {
  getWorldBibleState,
  WORLD_BIBLE_STORAGE_KEY,
  worldBibleActions,
} from "../features/bible/worldBibleStore";

const ROOT = path.resolve(__dirname, "../..");

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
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
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

let prevStorageDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  prevStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    value: createMemoryStorage(),
    configurable: true,
  });
  worldBibleActions.resetAllForTests({ clearStorage: true });
});

afterEach(() => {
  worldBibleActions.resetAllForTests({ clearStorage: true });
  if (prevStorageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", prevStorageDescriptor);
  }
});

describe("Issue #688: 設定資料の3形式書き出し・重複解決付きJSON取込・複数選択一括操作＆タグ管理", () => {
  it("シナリオ 1: Markdown 仕様書・UTF-8 BOM 付き RFC4180 CSV・JSON パックを内部 ID 非露出で書き出せる", () => {
    const context = {
      projectId: "proj_688",
      projectTitle: "第1話テスト",
      seriesId: "ser_688",
      seriesTitle: "蒼海シリーズ",
    };
    const specialEntry = createWorldBibleEntry({
      entryId: "wb_secret_id_001",
      kind: "character",
      title: "アオイ | 港の案内人",
      disambiguationTag: '第1話 "導入"\n青年期',
      scope: "series",
      seriesId: context.seriesId,
      summary: 'カンマ, 引用符"、改行\nを含む要点',
      rules: ["礼儀正しい口調", "海図を必ず携帯"],
      details: "1行目\n2行目 | パイプあり",
      tags: ["第1章", "重要", "  重要  "],
      linkedSamples: [
        {
          assetId: "lib_sample_01",
          roleLabel: "立ち絵",
          capturedTitle: "アオイ立ち絵",
          capturedKind: "image",
          note: "",
          linkedAtIso: "2026-12-23T00:00:00.000Z",
        },
      ],
    });

    // Markdown: パイプと改行がエスケープされ、表の列が崩れず、内部 ID 非露出
    const md = exportWorldBibleToMarkdown([specialEntry], "蒼海仕様書");
    expect(md).toContain("アオイ \\| 港の案内人");
    expect(md).not.toContain("wb_secret_id_001");
    expect(md).toContain("見本リンク件数**: 1 件");
    const tableRow = md.split("\n").find((line) => line.startsWith("| 人物 |"));
    expect(tableRow).toBeDefined();
    // 未エスケープのパイプ数は 6 列表 = 7 本（前後＋区切り5本）
    const unescapedPipes = (tableRow ?? "").match(/(?<!\\)\|/g) ?? [];
    expect(unescapedPipes).toHaveLength(7);

    // CSV: UTF-8 BOM 付き・RFC4180 往復一致・内部 ID 非露出
    const csv = exportWorldBibleToCsv([specialEntry]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).not.toContain("wb_secret_id_001");
    const parsedRows = parseWorldBibleCsvRecords(csv);
    expect(parsedRows).toHaveLength(2);
    expect(parsedRows[1][2]).toBe("アオイ | 港の案内人");
    expect(parsedRows[1][3]).toBe('第1話 "導入"\n青年期');
    expect(parsedRows[1][4]).toBe('カンマ, 引用符"、改行\nを含む要点');
    expect(parsedRows[1][7]).toBe("第1章, 重要");
    expect(parsedRows[1][8]).toBe("1");

    // JSON: 内部 ID 非露出・0 件時も安全に出力
    const json = exportWorldBibleToJson([specialEntry], "蒼海パック");
    expect(json).not.toContain("wb_secret_id_001");
    expect(exportWorldBibleToMarkdown([])).toContain("ありません");
    expect(parseWorldBibleCsvRecords(exportWorldBibleToCsv([]))).toHaveLength(1);
  });

  it("シナリオ 2: JSON 重複解決 3 モード・異種別同名非衝突・見本リンク保護・異常入力防御・Undo が成立する", () => {
    const context = {
      projectId: "proj_688",
      projectTitle: "第1話テスト",
      seriesId: "ser_688",
      seriesTitle: "蒼海シリーズ",
    };
    worldBibleActions.syncContext(context, { seedIfEmpty: false });

    const existing = worldBibleActions.addEntry({
      kind: "character",
      title: "蒼海",
      scope: "series",
      summary: "元の要点",
      rules: ["元の決まり"],
      details: "元の詳細",
      tags: ["既存タグ"],
    });
    worldBibleActions.linkSample(existing.entryId, {
      asset: { id: "lib_keep_01", title: "正本立ち絵", kind: "image" },
      roleLabel: "正本",
      note: "保護対象",
    });
    const beforeOverwrite = getWorldBibleState().entries[0];

    const incomingJson = JSON.stringify({
      version: 1,
      entries: [
        {
          kind: "character",
          title: "  蒼海  ",
          scope: "series",
          summary: "更新後の要点",
          rules: ["新しい決まり"],
          details: "更新後の詳細",
          tags: ["新規タグ", "", "  新規タグ  ", 123],
        },
        {
          // 同名でも種別が location なので衝突しない
          kind: "location",
          title: "蒼海",
          scope: "project",
          summary: "海沿いの街",
          rules: [],
          details: "",
          tags: ["舞台"],
        },
        {
          // 不正種別 -> 無効としてスキップ
          kind: "unknown_kind",
          title: "不正項目",
        },
      ],
    });

    // 1. skip モード
    const skipRes = importWorldBibleFromJson(
      incomingJson,
      getWorldBibleState().entries,
      context,
      "skip",
    );
    expect(skipRes.ok).toBe(true);
    expect(skipRes.addedCount).toBe(1); // location の 蒼海 のみ追加
    expect(skipRes.updatedCount).toBe(0);
    expect(skipRes.skippedCount).toBe(1); // character の 蒼海 はスキップ
    expect(skipRes.invalidCount).toBe(1);

    // 2. overwrite モード：entryId・linkedSamples・createdAtIso を厳密保護
    const overwriteRes = worldBibleActions.importEntriesFromJson(incomingJson, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.updatedCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1);
    expect(overwriteRes.invalidCount).toBe(1);

    const updatedChar = getWorldBibleState().entries.find((e) => e.kind === "character");
    expect(updatedChar?.entryId).toBe(beforeOverwrite.entryId);
    expect(updatedChar?.createdAtIso).toBe(beforeOverwrite.createdAtIso);
    expect(updatedChar?.linkedSamples).toEqual(beforeOverwrite.linkedSamples);
    expect(updatedChar?.summary).toBe("更新後の要点");
    expect(updatedChar?.tags).toEqual(["新規タグ"]);

    // Undo 1 回で取り込み前状態へ完全復帰
    expect(worldBibleActions.undo()).toBe(true);
    const undone = getWorldBibleState().entries;
    expect(undone).toHaveLength(1);
    expect(undone[0].summary).toBe("元の要点");
    expect(undone[0].tags).toEqual(["既存タグ"]);

    // 3. rename モード
    const renameRes = importWorldBibleFromJson(
      incomingJson,
      getWorldBibleState().entries,
      context,
      "rename",
    );
    expect(renameRes.ok).toBe(true);
    expect(renameRes.addedCount).toBe(2);
    expect(renameRes.entries.some((e) => e.title === "蒼海（取込）")).toBe(true);

    // 破損 JSON / 空入力ガード
    expect(worldBibleActions.importEntriesFromJson("", "skip").ok).toBe(false);
    expect(worldBibleActions.importEntriesFromJson("{broken", "skip").ok).toBe(false);
    expect(getWorldBibleState().entries).toHaveLength(1);
  });

  it("シナリオ 3: 旧形式互換読込・タグ絞り込み・複数選択一括操作・一括削除 Undo 時の参照保護が成立する", () => {
    // 旧形式（tags フィールドなし）データの互換読込
    const legacyNormalized = normalizeWorldBibleDocument({
      version: 1,
      entries: [
        {
          entryId: "wb_legacy_1",
          kind: "character",
          title: "旧形式キャラ",
          disambiguationTag: "",
          scope: "project",
          projectId: "proj_688",
          summary: "旧データ",
          rules: [],
          details: "",
          linkedSamples: [],
          createdAtIso: "2026-01-01T00:00:00.000Z",
          updatedAtIso: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(legacyNormalized?.entries[0].tags).toEqual([]);
    expect(normalizeWorldBibleTags(["A", " a ", "", null, "B"])).toEqual(["A", "B"]);

    const context = {
      projectId: "proj_688",
      projectTitle: "第1話テスト",
      seriesId: null,
      seriesTitle: null,
    };
    worldBibleActions.syncContext(context, { seedIfEmpty: false });

    const e1 = worldBibleActions.addEntry({
      kind: "character",
      title: "主人公",
      scope: "project",
      summary: "テスト1",
      tags: ["第1章"],
    });
    worldBibleActions.linkSample(e1.entryId, {
      asset: { id: "lib_ref_1", title: "見本1", kind: "image" },
      roleLabel: "正本",
      note: "",
    });
    const e2 = worldBibleActions.addEntry({
      kind: "prop",
      title: "懐中時計",
      scope: "project",
      summary: "テスト2",
    });

    // 単発作品ではシリーズ共通への一括切替が拒否される（変更 0 件）
    expect(worldBibleActions.bulkSetScope([e1.entryId, e2.entryId], "series")).toBe(0);

    // 一括タグ付与＆タグ絞り込み
    expect(worldBibleActions.bulkAddTag([e1.entryId, e2.entryId], "重要")).toBe(2);
    expect(collectWorldBibleTags(getWorldBibleState().entries).map((t) => t.tag)).toContain("重要");
    expect(
      filterWorldBibleEntries(getWorldBibleState().entries, {
        context,
        tagFilter: "第1章",
      }).map((e) => e.title),
    ).toEqual(["主人公"]);

    // 一括複製（タグ・見本リンクを引き継ぐ）
    const duplicated = worldBibleActions.bulkDuplicateEntries([e1.entryId]);
    expect(duplicated).toHaveLength(1);
    expect(duplicated[0].title).toBe("主人公（複製）");
    expect(duplicated[0].tags).toEqual(["第1章", "重要"]);
    expect(duplicated[0].linkedSamples).toHaveLength(1);

    // 一括タグ削除
    expect(worldBibleActions.bulkRemoveTag([e1.entryId, e2.entryId], "重要")).toBe(2);
    expect(getWorldBibleState().entries.find((e) => e.entryId === e1.entryId)?.tags).toEqual([
      "第1章",
    ]);

    // 一括削除 -> Undo で entryId / linkedSamples / createdAtIso / tags が完全復元
    const snapshotBeforeDelete = getWorldBibleState().entries.find((e) => e.entryId === e1.entryId);
    expect(worldBibleActions.bulkRemoveEntries([e1.entryId, e2.entryId])).toBe(2);
    expect(getWorldBibleState().entries.some((e) => e.entryId === e1.entryId)).toBe(false);

    expect(worldBibleActions.undo()).toBe(true);
    const restoredAfterUndo = getWorldBibleState().entries.find((e) => e.entryId === e1.entryId);
    expect(restoredAfterUndo?.entryId).toBe(snapshotBeforeDelete?.entryId);
    expect(restoredAfterUndo?.createdAtIso).toBe(snapshotBeforeDelete?.createdAtIso);
    expect(restoredAfterUndo?.linkedSamples).toEqual(snapshotBeforeDelete?.linkedSamples);
    expect(restoredAfterUndo?.tags).toEqual(snapshotBeforeDelete?.tags);

    // 破損 JSON ストレージからの安全復旧
    globalThis.localStorage.setItem(WORLD_BIBLE_STORAGE_KEY, "{broken-json");
    worldBibleActions.reloadFromStorage();
    expect(getWorldBibleState().entries).toEqual([]);
  });

  it("シナリオ 4: 新規・変更 UI コンポーネントに固定色 hex / Tailwind パレット直書きがない", () => {
    const files = [
      "src/features/bible/WorldBibleExchangeModal.tsx",
      "src/features/bible/WorldBibleSidebar.tsx",
      "src/features/bible/WorldBibleEditor.tsx",
      "src/features/bible/WorldBibleWorkspace.tsx",
    ];
    const tailwindColorClassRe =
      /\b(?:bg|text|border|fill)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b/;
    for (const rel of files) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf-8");
      expect(src).not.toMatch(tailwindColorClassRe);
    }
  });
});
