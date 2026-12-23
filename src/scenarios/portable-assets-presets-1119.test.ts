import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { PortableAssetsModal } from "../features/timeline/PortableAssetsModal";
import {
  cloneBuiltInPortablePresets,
  computePortableSnapshotDiff,
  createCustomPortablePreset,
  createPortableHistory,
  deletePortablePreset,
  exportPortableCsv,
  exportPortableJson,
  exportPortableMarkdown,
  filterPortablePresets,
  importPortableJson,
  loadPortablePresets,
  MAX_PORTABLE_HISTORY,
  PORTABLE_ASSETS_PACK_SCHEMA,
  PORTABLE_ASSETS_PACK_VERSION,
  PORTABLE_ASSETS_PRESETS_STORAGE_KEY,
  type PortableAssetPolicySnapshot,
  type PortableStorageLike,
  pushPortableHistory,
  redoPortableHistory,
  savePortablePresets,
  togglePortableFavorite,
  undoPortableHistory,
  validateRelativeFolderRule,
} from "../features/timeline/portableAssetsPresetStore";
import {
  type PortableMissingAssetItem,
  portableAssetsActions,
} from "../features/timeline/portableAssetsStore";

const ROOT = path.resolve(__dirname, "../..");

function createMemoryStorage(): PortableStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function makePolicy(overrides?: Partial<PortableAssetPolicySnapshot>): PortableAssetPolicySnapshot {
  return {
    usageKindFilter: "all",
    relinkBaseFolder: "archive/media",
    excludeUnused: true,
    visibleMissingCount: 2,
    totalMissingCount: 2,
    ...overrides,
  };
}

describe("Issue #1119: 素材収集・不足確認画面の収集方針管理・2案比較・履歴・安全な3形式検品台帳共有", () => {
  beforeEach(() => {
    portableAssetsActions.resetForTest();
  });

  it("シナリオ 1: text-muted 撤去・未定義 CSS 変数 0・既存再リンク安全規約維持・SSR 描画確認", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "src/features/timeline/PortableAssetsModal.tsx"),
      "utf-8",
    );
    const themeSrc = fs.readFileSync(path.join(ROOT, "src/styles/theme.css"), "utf-8");

    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toContain("--tone-red-");
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(src).not.toContain("text-white");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).toContain("--btn-danger-fg");
    expect(src).toContain("enabled:hover:brightness-110");
    expect(src).toContain("registerModalEscapeHandler");
    expect(src).toContain("blurFocusedTextEntryInModal");
    expect(src).toContain("isImeComposingKeyEvent");

    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(src.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    expect(Array.from(usedVars).filter((v) => !definedVars.has(v))).toEqual([]);

    portableAssetsActions.setSnapshot(
      [
        {
          key: "asset_key_secret_bg",
          displayName: "夕景背景.png",
          relinkedTo: null,
          usages: [{ kind: "timeline_clip", sceneName: "OP", name: "カット01" }],
        },
      ],
      null,
    );

    const html = renderToStaticMarkup(
      createElement(PortableAssetsModal, { open: true, onClose: () => {} }),
    );
    expect(html).toContain('data-testid="portable-assets-modal"');
    expect(html).toContain('data-testid="portable-policy-ops-bar"');
    expect(html).toContain('data-testid="portable-diff-badge"');
    expect(html).not.toContain("asset_key_secret_bg");
    expect(html).not.toContain("portable-duplicate-policy-row");
  });

  it("シナリオ 2: 独自収集方針保存・経路逸脱防御・既定保護・★先頭固定・検索・永続化と破損復旧", () => {
    const builtIns = cloneBuiltInPortablePresets();
    expect(builtIns).toHaveLength(4);
    expect(builtIns.every((p) => p.builtIn)).toBe(true);

    // 既定方針は削除不可
    expect(deletePortablePreset(builtIns, builtIns[0].id).ok).toBe(false);

    // 空名・パストラバーサル・絶対経路を防御
    expect(
      createCustomPortablePreset({
        name: "   ",
        policy: makePolicy(),
        existingPresets: builtIns,
      }).ok,
    ).toBe(false);
    expect(validateRelativeFolderRule("../secret").ok).toBe(false);
    expect(validateRelativeFolderRule("/home/user/assets").ok).toBe(false);
    expect(validateRelativeFolderRule("C:/Users/dev/assets").ok).toBe(false);
    expect(validateRelativeFolderRule("C:\\Users\\dev\\assets").ok).toBe(false);
    expect(validateRelativeFolderRule("file:///tmp/assets").ok).toBe(false);

    const created = createCustomPortablePreset({
      name: "外部編集パッケージ /home/alice/proj",
      note: "asset_key_999 と C:/secret/file.wav は伏せる",
      policy: makePolicy({
        usageKindFilter: "timeline_clip",
        relinkBaseFolder: "handoff/ep01",
        excludeUnused: false,
      }),
      existingPresets: builtIns,
      nowIso: "2026-12-23T13:30:00.000Z",
    });
    expect(created.ok).toBe(true);
    const customPreset = created.preset;
    if (!customPreset) throw new Error("expected custom preset");
    expect(customPreset.name).not.toContain("/home/alice");
    expect(customPreset.note).not.toContain("asset_key_999");
    expect(customPreset.note).not.toContain("C:/secret");

    let list = [...builtIns, customPreset];
    list = togglePortableFavorite(list, customPreset.id);
    expect(filterPortablePresets(list, "")[0].id).toBe(customPreset.id);
    expect(filterPortablePresets(list, "音声")).toHaveLength(1);

    const storage = createMemoryStorage();
    expect(savePortablePresets(list, storage)).toBe(true);
    const restored = loadPortablePresets(storage);
    expect(restored.recoveredFromCorruption).toBe(false);
    expect(restored.presets.some((p) => p.id === customPreset.id && p.favorite)).toBe(true);

    storage.setItem(PORTABLE_ASSETS_PRESETS_STORAGE_KEY, "{broken");
    const recovered = loadPortablePresets(storage);
    expect(recovered.recoveredFromCorruption).toBe(true);
    expect(recovered.presets).toHaveLength(4);

    expect(deletePortablePreset(list, customPreset.id).ok).toBe(true);
  });

  it("シナリオ 3: 専用履歴（50 段階上限・Undo/Redo）と 2 案（A/B）収集方針比較", () => {
    let history = createPortableHistory(makePolicy({ relinkBaseFolder: "v0" }));
    for (let i = 1; i <= 55; i += 1) {
      history = pushPortableHistory(
        history,
        makePolicy({
          relinkBaseFolder: `handoff/v${i}`,
          usageKindFilter: i % 2 === 0 ? "all" : "timeline_clip",
        }),
      );
    }
    expect(history.entries).toHaveLength(MAX_PORTABLE_HISTORY);
    const undone = undoPortableHistory(history);
    expect(undone.snapshot?.relinkBaseFolder).toBe("handoff/v54");
    expect(redoPortableHistory(undone.history).snapshot?.relinkBaseFolder).toBe("handoff/v55");
    expect(undoPortableHistory(createPortableHistory(makePolicy())).snapshot).toBeNull();

    const diff = computePortableSnapshotDiff(
      makePolicy({
        usageKindFilter: "all",
        relinkBaseFolder: "archive/media",
        excludeUnused: true,
        visibleMissingCount: 3,
      }),
      makePolicy({
        usageKindFilter: "audio_split_edit",
        relinkBaseFolder: "audio/stems",
        excludeUnused: false,
        visibleMissingCount: 1,
      }),
    );
    expect(diff.count).toBe(4);
  });

  it("シナリオ 4: 端末固有経路自動マスクの 3 形式共有（MD/BOM+数式防御CSV/0件ガードJSON）と安全取込", () => {
    const builtIns = cloneBuiltInPortablePresets();
    const missingItems: PortableMissingAssetItem[] = [
      {
        key: "asset_key_hidden_01",
        displayName: "=SUM(1,2) /home/alice/bg.png",
        relinkedTo: null,
        usages: [{ kind: "timeline_clip", sceneName: "導入", name: "カット1" }],
      },
    ];
    const restoredItems: PortableMissingAssetItem[] = [
      {
        key: "asset_key_hidden_02",
        displayName: "bgm.wav",
        relinkedTo: "C:/Users/bob/Music/bgm_final.wav",
        usages: [{ kind: "audio_split_edit", sceneName: null, name: "主題歌" }],
      },
    ];

    // 0 件時は JSON 書出ガード
    expect(exportPortableJson(builtIns).ok).toBe(false);

    const created = createCustomPortablePreset({
      name: "=HYPERLINK(1) 引き渡し",
      note: "/Users/carol/Desktop/notes.txt asset_key_hidden_03",
      policy: makePolicy(),
      existingPresets: builtIns,
      nowIso: "2026-12-23T13:35:00.000Z",
    });
    const customPreset = created.preset;
    if (!customPreset) throw new Error("expected custom preset");
    const list = [...builtIns, customPreset];

    const md = exportPortableMarkdown(makePolicy(), missingItems, restoredItems, list);
    const csv = exportPortableCsv(makePolicy(), missingItems, restoredItems, list);
    const json = exportPortableJson(list, "2026-12-23T13:35:00.000Z");

    for (const content of [md.content, csv.content, json.content]) {
      expect(content).not.toContain("/home/alice");
      expect(content).not.toContain("/Users/carol");
      expect(content).not.toContain("C:/Users/bob");
      expect(content).not.toContain("asset_key_hidden");
    }
    expect(csv.content.charCodeAt(0)).toBe(0xfeff);
    expect(csv.content).toContain("\"'=HYPERLINK(1)");

    // 破損・スキーマ違い・パストラバーサル・絶対経路防御
    expect(importPortableJson("{bad", list, "skip").ok).toBe(false);
    const dirtyPack = JSON.stringify({
      schema: PORTABLE_ASSETS_PACK_SCHEMA,
      version: PORTABLE_ASSETS_PACK_VERSION,
      exportedAt: "2026-12-23T13:40:00.000Z",
      presets: [
        {
          name: customPreset.name,
          note: "更新",
          category: "引き渡し",
          usageKindFilter: "invalid_kind",
          relinkBaseFolder: "handoff/v2",
          excludeUnused: false,
        },
        {
          name: "納品アーカイブ標準",
          note: "既定保護",
          category: "アーカイブ",
          usageKindFilter: "all",
          relinkBaseFolder: "safe/dir",
          excludeUnused: true,
        },
        {
          name: "トラバーサル攻撃",
          note: "",
          category: "カスタム",
          usageKindFilter: "all",
          relinkBaseFolder: "../../etc",
          excludeUnused: false,
        },
        {
          name: "絶対経路攻撃",
          note: "",
          category: "カスタム",
          usageKindFilter: "all",
          relinkBaseFolder: "C:/Windows/System32",
          excludeUnused: false,
        },
      ],
    });

    const skipRes = importPortableJson(dirtyPack, list, "skip");
    expect(skipRes.ok).toBe(false);
    expect(skipRes.skippedCount).toBe(4);

    const overwriteRes = importPortableJson(dirtyPack, list, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1); // 既定は上書きせず別名保存で保護
    expect(overwriteRes.skippedCount).toBe(2); // トラバーサル・絶対経路を除外
    expect(overwriteRes.sanitizedCount).toBeGreaterThanOrEqual(3);
    expect(overwriteRes.presets.find((p) => p.id === customPreset.id)?.usageKindFilter).toBe("all");

    const renameRes = importPortableJson(dirtyPack, list, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.addedCount).toBe(2);
    expect(renameRes.skippedCount).toBe(2);
  });
});
