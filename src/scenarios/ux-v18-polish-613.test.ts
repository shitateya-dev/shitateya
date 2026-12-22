import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  handleStudioPriorityShortcutKeyDown,
  registerModalEscapeHandler,
  type ShortcutKeyboardEventLike,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { BibleSyncPanel } from "../features/bible/BibleSyncPanel";
import { bibleSyncActions } from "../features/bible/bibleSyncStore";
import { createEmptyBibleVersionDocument } from "../features/bible/bibleVersionEngine";
import { createStarterWorldBibleEntries } from "../features/bible/worldBibleEngine";
import { CelTimesheetStudioModal } from "../features/cel_timesheet/CelTimesheetStudioModal";
import {
  CEL_TIMESHEET_STORAGE_KEY,
  celTimesheetActions,
  getCelTimesheetState,
} from "../features/cel_timesheet/celTimesheetStore";
import { PortableAssetsModal } from "../features/timeline/PortableAssetsModal";
import { XdtsTimesheetStudioModal } from "../features/timesheet/XdtsTimesheetStudioModal";
import { applyXdtsEdit, applyXdtsEdits, parseXdts } from "../features/timesheet/xdtsEngine";
import { buildSampleXdtsText } from "../features/timesheet/xdtsSample";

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
    key: "Escape",
    code: "Escape",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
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

describe("Issue #613: 新設スタジオ・確認画面の視認性・開閉・やり直し改善シナリオ", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("シナリオ 1: BibleSyncPanel は見出し順が 1 → 2 → 3 で、未定義背景トークンおよび CLI・MCP 略称が出ない", () => {
    const context = {
      projectId: "proj-613",
      projectTitle: "テスト作品",
      seriesId: null,
      episodeId: null,
      episodeTitle: null,
    };
    const entries = createStarterWorldBibleEntries(context);
    const versionDoc = createEmptyBibleVersionDocument();

    // 提案元未指定の既定ラベルにも CLI・MCP が含まれないこと
    const target = entries[0];
    bibleSyncActions.proposeChange({
      operation: "update_entry",
      target: {
        entryId: target.entryId,
        title: target.title,
        disambiguationTag: target.disambiguationTag,
        summary: target.summary,
        details: target.details,
        rules: target.rules,
        adoptedVersionNumber: 1,
        adoptionSourceLabelJa: "最新改訂版",
        pinned: false,
        approved: false,
        belongsToActiveScope: true,
        projectLabel: "テスト作品",
        visibility: "public",
        revisionHash: "rev-1",
      },
      targetScopeLabelJa: "テスト作品",
      baseRevisionHash: "rev-1",
      proposedSummary: "更新候補テスト",
      reason: "表記確認",
    });

    const html = renderToStaticMarkup(
      createElement(BibleSyncPanel, {
        context,
        allEntries: entries,
        versionDocument: versionDoc,
      }),
    );

    const idx1 = html.indexOf("1. 有効な設定と採用版");
    const idx2 = html.indexOf("2. 外部送信の範囲選択");
    const idx3 = html.indexOf("3. 変更提案キュー");
    expect(idx1).toBeGreaterThan(-1);
    expect(idx2).toBeGreaterThan(idx1);
    expect(idx3).toBeGreaterThan(idx2);
    expect(html).not.toContain("--bg-app");
    expect(html).not.toContain("CLI・MCP");
    expect(html).toContain("外部連携ツール");
  });

  it("シナリオ 3: XdtsTimesheetStudioModal は重複列見出しを省き、9px/9.5px を含めず、直前1手取り消しで1回目の移動結果だけが残る", () => {
    const sampleText = buildSampleXdtsText();
    const html = renderToStaticMarkup(
      createElement(XdtsTimesheetStudioModal, {
        open: true,
        onClose: () => {},
        initialText: sampleText,
      }),
    );

    expect(html).not.toContain("text-[9px]");
    expect(html).not.toContain("text-[9.5px]");
    expect(html).not.toContain("体（体）");
    expect(html).not.toContain("目（目）");
    expect(html).not.toContain("口（口）");
    expect(html).toContain('data-testid="xdts-undo-last-btn"');

    // 2回連続移動（非変更移動を挟む）→ 直前1手取り消しで1回目の移動結果だけ残る
    const parsed = parseXdts(sampleText);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const orig = parsed.doc;
    const bodyTrack = orig.tables[0].cellTracks[0];
    const seg1 = bodyTrack.segments[1];
    const firstEdit = {
      tableIndex: 0,
      trackNo: bodyTrack.trackNo,
      segmentIndex: 1,
      newStartFrame: seg1.startFrame + 1,
    };
    const r1 = applyXdtsEdit(orig, firstEdit);
    expect(r1.ok && r1.changed).toBe(true);
    if (!r1.ok || !r1.changed) return;

    // 同じ位置への非変更移動は changed=false で履歴を増やさない前提
    const rNoop = applyXdtsEdit(r1.doc, firstEdit);
    expect(rNoop.ok && !rNoop.changed).toBe(true);

    const secondEdit = {
      tableIndex: 0,
      trackNo: bodyTrack.trackNo,
      segmentIndex: 1,
      newStartFrame: seg1.startFrame + 2,
    };
    const r2 = applyXdtsEdit(r1.doc, secondEdit);
    expect(r2.ok && r2.changed).toBe(true);

    const replayed = applyXdtsEdits(orig, [firstEdit, secondEdit].slice(0, -1));
    expect(replayed.applied).toHaveLength(1);
    expect(replayed.doc.tables[0].cellTracks[0].segments[1].startFrame).toBe(seg1.startFrame + 1);
  });

  it("シナリオ 4: celTimesheetActions.resetToDefault が口A・まばたき・速度・永続状態を初期状態へ戻し、無効クラス py-0.2 を含まない", () => {
    const storage = makeMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    expect(celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（別案テスト）").ok).toBe(true);
    // 隣接露出と重なる移動は既存契約どおり安全拒否される（他層は不変）
    expect(celTimesheetActions.shiftExposure("eye", "e_1", 1).ok).toBe(false);
    celTimesheetActions.setSpeedFactor(1.5);

    expect(getCelTimesheetState().speedFactor).toBe(1.5);
    expect(getCelTimesheetState().layers.find((l) => l.id === "mouth")?.cellLabels.M_a).toBe(
      "口A（別案テスト）",
    );
    expect(storage.getItem(CEL_TIMESHEET_STORAGE_KEY)).not.toBeNull();

    celTimesheetActions.resetToDefault();
    const after = getCelTimesheetState();
    expect(after.speedFactor).toBe(1.0);
    expect(after.currentFrame).toBe(0);
    expect(after.layers.find((l) => l.id === "mouth")?.cellLabels.M_a).toBe("口A（あ）");
    expect(
      after.layers.find((l) => l.id === "eye")?.exposures.find((e) => e.id === "e_1")?.startFrame,
    ).toBe(10);
    expect(after.statusMessage).toContain("初期状態に戻しました");

    const savedRaw = storage.getItem(CEL_TIMESHEET_STORAGE_KEY);
    expect(savedRaw).not.toBeNull();
    expect(savedRaw).toContain("口A（あ）");

    const html = renderToStaticMarkup(
      createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
    );
    expect(html).not.toContain("py-0.2");
    expect(html).not.toContain("text-[9.5px]");
    expect(html).toContain('data-testid="cel-reset-btn"');
  });

  it("シナリオ 5: PortableAssetsModal に極小文字 9.5px が残らず、共通 Esc スタックが IME 変換中を保護して最上位モーダルだけを閉じる", () => {
    const html = renderToStaticMarkup(
      createElement(PortableAssetsModal, { open: true, onClose: () => {} }),
    );
    expect(html).not.toContain("text-[9.5px]");

    const dummyStudio = {
      workspace: "timeline",
      exportModalOpen: false,
      setExportModalOpen: vi.fn(),
    } as unknown as StudioStateController;

    const lowerClose = vi.fn();
    const upperClose = vi.fn();
    const offLower = registerModalEscapeHandler(lowerClose);
    const offUpper = registerModalEscapeHandler(upperClose);
    try {
      // IME 変換中の Esc は閉じない
      const composing = makeKeyEvent({ key: "Escape", isComposing: true });
      expect(handleStudioPriorityShortcutKeyDown(composing, dummyStudio)).toBe(false);
      expect(upperClose).not.toHaveBeenCalled();
      expect(lowerClose).not.toHaveBeenCalled();

      // 通常 Esc は最上位のみ 1 回閉じる
      const normal = makeKeyEvent({ key: "Escape", isComposing: false });
      expect(handleStudioPriorityShortcutKeyDown(normal, dummyStudio)).toBe(true);
      expect(upperClose).toHaveBeenCalledTimes(1);
      expect(lowerClose).not.toHaveBeenCalled();
    } finally {
      offUpper();
      offLower();
    }
  });
});
