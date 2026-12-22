import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  handleStudioPriorityShortcutKeyDown,
  registerModalEscapeHandler,
  type ShortcutKeyboardEventLike,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { AutoEditTransactionsSection } from "../features/history/AutoEditTransactionsSection";
import {
  AUTO_EDIT_TX_STORAGE_KEY,
  autoEditTxActions,
  getAutoEditTxState,
} from "../features/history/autoEditTxStore";
import { HistoryPanel } from "../features/history/HistoryPanel";
import { createHistoryStore } from "../features/history/historyStore";
import { recoveryStoreActions } from "../features/recovery/recoveryStore";

const ROOT = path.resolve(__dirname, "../..");

function readSrc(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => map.clear(),
  };
}

function makeKeyEvent(
  overrides: Partial<ShortcutKeyboardEventLike> = {},
): ShortcutKeyboardEventLike & { prevented: boolean; stopped: boolean } {
  const state = {
    key: "?",
    code: "Slash",
    metaKey: false,
    ctrlKey: false,
    shiftKey: true,
    altKey: false,
    repeat: false,
    isComposing: false,
    target: null,
    prevented: false,
    stopped: false,
    preventDefault() {
      state.prevented = true;
    },
    stopImmediatePropagation() {
      state.stopped = true;
    },
  };
  return Object.assign(state, overrides);
}

function makeMinimalStudio(): StudioStateController {
  return {
    workspace: "photo",
    exportModalOpen: false,
    setExportModalOpen: vi.fn(),
  } as unknown as StudioStateController;
}

const TARGET_FILES = [
  "src/features/history/autoEditTxStore.ts",
  "src/features/history/AutoEditTransactionsSection.tsx",
  "src/features/history/HistoryPanel.tsx",
  "src/features/history/HistorySearchBar.tsx",
  "src/features/timeline/ParticleLayerPanel.tsx",
  "src/features/timeline/TrimPathPanel.tsx",
  "src/features/inspector/PhotoLevelsHslPanel.tsx",
  "src/features/timeline/ImageSequencePanel.tsx",
  "src/app/useStudioShortcuts.ts",
  "src/features/topbar/ProjectSettingsModal.tsx",
  "src/features/topbar/OpenProjectModal.tsx",
  "src/features/topbar/SaveProjectModal.tsx",
  "src/features/photo/CanvasSizeModal.tsx",
  "src/features/library/SharedAssetLibraryModal.tsx",
  "src/features/timeline/DepthCameraStudioModal.tsx",
  "src/features/photo/SnsBatchExportModal.tsx",
  "src/features/recovery/StudioOverlays.tsx",
  "src/features/presets/PresetTunerPanel.tsx",
  "src/features/timeline/ColorWheelsPanel.tsx",
  "src/features/timeline/PowerGradesGalleryPanel.tsx",
] as const;

describe("Issue #625: 自動編集履歴・設定小窓・演出/色調パネルの視認性と閉鎖統一", () => {
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;

  afterEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
    recoveryStoreActions.setShortcutsModalOpen(false);
    autoEditTxActions.resetForTest();
  });

  it("シナリオ1: 自動編集履歴の既定実行元および既存永続化データの CLI / MCP が外部連携へ正規化される", async () => {
    const storage = makeMemoryStorage();
    storage.setItem(
      AUTO_EDIT_TX_STORAGE_KEY,
      JSON.stringify({
        transactions: [
          {
            txId: "tx_legacy",
            idempotencyKey: "idem_legacy",
            requestDigest: "dg_legacy",
            label: "旧バージョンの一括調整",
            sourceLabel: "CLI / MCP",
            status: "applied",
            stepCount: 2,
            targetLabels: ["第1話 冒頭"],
            conflictDetail: null,
            note: null,
          },
        ],
        deduplicatedSkipCount: 0,
        nextSeq: 2,
      }),
    );
    (globalThis as { localStorage?: Storage }).localStorage = storage as unknown as Storage;

    // 読み込み経路（localStorage に残った旧 "CLI / MCP"）の正規化検証
    vi.resetModules();
    const freshMod = await import("../features/history/autoEditTxStore");
    expect(freshMod.getAutoEditTxState().transactions[0]?.sourceLabel).toBe("外部連携");
    expect(freshMod.getAutoEditTxState().transactions[0]?.sourceLabel).not.toContain("CLI");
    expect(freshMod.getAutoEditTxState().transactions[0]?.sourceLabel).not.toContain("MCP");

    // 新規記録時の既定値および表示層でのサニタイズ確認
    const added = autoEditTxActions.recordOrDeduplicate({
      idempotencyKey: "idem_default_src",
      requestDigest: "dg_default_src",
      label: "冒頭カット整備",
      stepCount: 1,
      targetLabels: ["第1話 導入"],
    });
    expect(added.item?.sourceLabel).toBe("外部連携");
    expect(getAutoEditTxState().transactions[0]?.sourceLabel).not.toContain("CLI");
    expect(getAutoEditTxState().transactions[0]?.sourceLabel).not.toContain("MCP");

    // 既存永続化レコードと同じ "CLI / MCP" を渡した場合も描画で非露出
    autoEditTxActions.recordOrDeduplicate({
      idempotencyKey: "idem_legacy_src",
      requestDigest: "dg_legacy_src",
      label: "既存保存データの調整",
      sourceLabel: "CLI / MCP",
      stepCount: 2,
      targetLabels: ["第1話 終盤"],
    });
    const html = renderToStaticMarkup(createElement(AutoEditTransactionsSection));
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toContain("CLI / MCP");
    expect(visibleText).toContain("元: 外部連携");
    expect(visibleText).not.toContain("idem_legacy_src");
    expect(visibleText).not.toContain("tx_1");
  });

  it("シナリオ1: HistoryPanel の無効ボタン・将来行・極小文字が改善されている", () => {
    const store = createHistoryStore({ maxEntries: 10 });
    store.pushEntry({ label: "操作1", workspace: "photo", snapshot: { step: 1 } });
    store.pushEntry({ label: "操作2", workspace: "timeline", snapshot: { step: 2 } });
    store.undo(); // 操作2 を future 行にする

    const html = renderToStaticMarkup(createElement(HistoryPanel, { store }));
    expect(html).not.toMatch(/disabled:opacity-(?:30|35|40|45|50)/);
    expect(html).not.toMatch(/text-\[(?:8|9|9\.5)px\]/);
    // 将来行が描画されつつ、過度な opacity-45 減光がないこと
    expect(html).toContain('data-history-status="future"');
    const src = readSrc("src/features/history/HistoryPanel.tsx");
    expect(src).not.toMatch(/opacity-45/);
    expect(src).not.toMatch(/text-\[(?:8|9|9\.5)px\]/);
  });

  it("シナリオ2: 他のモーダル表示中に ? キーでショートカット一覧が背後起動せず、非表示時は起動し、Esc は LIFO 順で最前面のみ閉じる", () => {
    const studio = makeMinimalStudio();
    // 正例: モーダル非表示時は ? でショートカット一覧が開く
    const openEv = makeKeyEvent();
    expect(handleStudioPriorityShortcutKeyDown(openEv, studio)).toBe(true);
    expect(openEv.prevented).toBe(true);
    recoveryStoreActions.setShortcutsModalOpen(false);

    // 負例 + LIFO 順検証
    const lowerClose = vi.fn();
    const upperClose = vi.fn();
    const offLower = registerModalEscapeHandler(lowerClose);
    const offUpper = registerModalEscapeHandler(upperClose);
    try {
      const ev = makeKeyEvent();
      const handled = handleStudioPriorityShortcutKeyDown(ev, studio);
      expect(handled).toBe(false);
      expect(ev.prevented).toBe(false);

      const esc1 = makeKeyEvent({ key: "Escape", code: "Escape", shiftKey: false });
      expect(handleStudioPriorityShortcutKeyDown(esc1, studio)).toBe(true);
      expect(upperClose).toHaveBeenCalledTimes(1);
      expect(lowerClose).not.toHaveBeenCalled();

      offUpper();
      const esc2 = makeKeyEvent({ key: "Escape", code: "Escape", shiftKey: false });
      expect(handleStudioPriorityShortcutKeyDown(esc2, studio)).toBe(true);
      expect(lowerClose).toHaveBeenCalledTimes(1);
    } finally {
      offUpper();
      offLower();
    }
  });

  it("シナリオ2: 対象 7 モーダルがすべて共通 Esc スタック・ref 参照・背景クリック閉じ・処理中保護を備える", () => {
    const modalFiles = [
      "src/features/topbar/ProjectSettingsModal.tsx",
      "src/features/topbar/OpenProjectModal.tsx",
      "src/features/topbar/SaveProjectModal.tsx",
      "src/features/photo/CanvasSizeModal.tsx",
      "src/features/library/SharedAssetLibraryModal.tsx",
      "src/features/timeline/DepthCameraStudioModal.tsx",
      "src/features/photo/SnsBatchExportModal.tsx",
    ];
    for (const rel of modalFiles) {
      const src = readSrc(rel);
      expect(src, `${rel} must use registerModalEscapeHandler`).toContain(
        "registerModalEscapeHandler",
      );
      expect(src, `${rel} must store latest onClose in ref`).toContain("onCloseRef");
      expect(src, `${rel} must NOT attach raw window keydown Escape listener`).not.toMatch(
        /window\.addEventListener\(\s*["']keydown["']/,
      );
    }

    // 背景 onMouseDown ガード（CanvasSizeModal は既存ボタンに busy ガードまたは onMouseDown 統一）
    for (const rel of [
      "src/features/topbar/ProjectSettingsModal.tsx",
      "src/features/topbar/OpenProjectModal.tsx",
      "src/features/topbar/SaveProjectModal.tsx",
      "src/features/library/SharedAssetLibraryModal.tsx",
      "src/features/timeline/DepthCameraStudioModal.tsx",
      "src/features/photo/SnsBatchExportModal.tsx",
      "src/features/recovery/StudioOverlays.tsx",
    ]) {
      const src = readSrc(rel);
      expect(src, `${rel} must guard backdrop mousedown target`).toMatch(
        /event\.target === event\.currentTarget|e\.target === e\.currentTarget/,
      );
    }

    // StudioOverlays: unsaved-guard-modal には誤った onMouseDown / setShortcutsModalOpen が無いこと、
    // shortcuts-help-modal には背景クリック閉鎖があること
    const overlaysSrc = readSrc("src/features/recovery/StudioOverlays.tsx");
    const unsavedBlock = overlaysSrc.slice(
      overlaysSrc.indexOf('data-testid="unsaved-guard-modal"'),
      overlaysSrc.indexOf('data-testid="shortcuts-help-modal"'),
    );
    const unsavedHeader = unsavedBlock.slice(0, unsavedBlock.indexOf(">"));
    expect(unsavedHeader).not.toContain("onMouseDown");
    expect(unsavedHeader).not.toContain("setShortcutsModalOpen");
    const shortcutsBlock = overlaysSrc.slice(
      overlaysSrc.indexOf('data-testid="shortcuts-help-modal"'),
    );
    const shortcutsHeader = shortcutsBlock.slice(0, shortcutsBlock.indexOf("onMouseDown") + 520);
    expect(shortcutsHeader).toMatch(/event\.target === event\.currentTarget/);
    expect(shortcutsHeader).toContain("setShortcutsModalOpen(false)");

    // 処理中ガードの存在確認
    expect(readSrc("src/features/photo/SnsBatchExportModal.tsx")).toMatch(/exportingRef/);
    expect(readSrc("src/features/library/SharedAssetLibraryModal.tsx")).toMatch(/mutatingRef/);
    expect(readSrc("src/features/topbar/ProjectSettingsModal.tsx")).toMatch(/busyRef/);
    expect(readSrc("src/features/topbar/OpenProjectModal.tsx")).toMatch(/busyRef/);
    expect(readSrc("src/features/topbar/SaveProjectModal.tsx")).toMatch(/busyRef/);
    expect(readSrc("src/features/photo/CanvasSizeModal.tsx")).toMatch(/busyRef/);
  });

  it("シナリオ3 & 4: Tailwind v4 カスケード競合ゼロ・二重減光ゼロ・選択中補助文コントラスト", () => {
    for (const rel of TARGET_FILES) {
      const src = readSrc(rel);
      // enabled:border-transparent (0,2,0) と hover:border-* (0,2,0) が同一 className で競合しないこと
      const classes = [...src.matchAll(/className="([^"]*)"/g)].map((m) => m[1]);
      for (const cls of classes) {
        if (cls.includes("enabled:border-transparent")) {
          expect(cls, `${rel} mixes enabled:border-transparent with hover:border-`).not.toMatch(
            /hover:border-/,
          );
        }
      }
    }

    // PhotoLevelsHslPanel 外枠に opacity-55 二重減光が残っていないこと
    expect(readSrc("src/features/inspector/PhotoLevelsHslPanel.tsx")).not.toContain("opacity-55");

    // CanvasSizeModal 選択中プリセット寸法に text-muted 固定が残っていないこと
    const canvasSrc = readSrc("src/features/photo/CanvasSizeModal.tsx");
    expect(canvasSrc).toContain(
      'selected ? "text-[var(--text-secondary)]" : "text-[var(--text-muted)]"',
    );
  });

  it("シナリオ3 & 4: 未定義 CSS 変数ゼロ・低コントラストハードコード解消・低 opacity 無効ボタン解消", () => {
    const themeCss = readSrc("src/styles/theme.css");
    const definedVars = new Set([...themeCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));
    for (const rel of TARGET_FILES) {
      const src = readSrc(rel);
      const refs = [...src.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)].map((m) => m[1]);
      const missing = refs.filter((name) => !definedVars.has(name));
      expect(missing, `${rel} has undefined CSS vars: ${missing.join(", ")}`).toEqual([]);
      expect(src, `${rel} still has dim disabled:opacity-30..50`).not.toMatch(
        /disabled:opacity-(?:30|35|40|45|50)\b/,
      );
    }

    // SaveProjectModal の text-white（Dark #4b8df8 上で 3.25:1）解消
    const saveSrc = readSrc("src/features/topbar/SaveProjectModal.tsx");
    expect(saveSrc).not.toMatch(/bg-\[var\(--accent-focus\)\][^"\n]*\btext-white\b/);

    // PowerGradesGalleryPanel のハードコード #fecaca 解消
    expect(readSrc("src/features/timeline/PowerGradesGalleryPanel.tsx")).not.toContain(
      "text-[#fecaca]",
    );

    // 対象小窓の < 10px 非幾何文字解消
    for (const rel of [
      "src/features/topbar/ProjectSettingsModal.tsx",
      "src/features/topbar/SaveProjectModal.tsx",
      "src/features/photo/CanvasSizeModal.tsx",
      "src/features/photo/SnsBatchExportModal.tsx",
    ]) {
      expect(readSrc(rel), `${rel} still has text-[9/9.5px]`).not.toMatch(
        /text-\[(?:8|9|9\.5)px\]/,
      );
    }
  });
});
