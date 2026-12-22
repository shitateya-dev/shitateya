import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  handleStudioPriorityShortcutKeyDown,
  handleStudioShortcutKeyDown,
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
import { SharedAssetReplacePanel } from "../features/library/SharedAssetReplacePanel";
import { PortableAssetsModal } from "../features/timeline/PortableAssetsModal";
import { portableAssetsActions } from "../features/timeline/portableAssetsStore";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import {
  parseStrictXdtsFrameInput,
  XdtsTimesheetStudioModal,
} from "../features/timesheet/XdtsTimesheetStudioModal";
import { applyXdtsEdit, applyXdtsEdits, parseXdts } from "../features/timesheet/xdtsEngine";
import { buildSampleXdtsText } from "../features/timesheet/xdtsSample";
import { OpenProjectModal } from "../features/topbar/OpenProjectModal";
import type { AssetLibraryEntryDto_Serialize } from "../generated/bindings";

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

function makeMinimalStudio(): StudioStateController {
  return {
    workspace: "timeline",
    exportModalOpen: false,
    setExportModalOpen: vi.fn(),
    project: {
      id: "proj-613",
      name: "テスト作品",
      width: 1920,
      height: 1080,
      fps: 30,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
    timeline: {
      activeMixPreset: "full_mix",
      tracks: [],
      duckingRules: [],
      markers: [],
      compounds: [],
      totalDurationMs: 3000,
    },
    selectedClipId: null,
    playheadMs: 0,
    loadedImages: new Map(),
    setPlayheadMs: vi.fn(),
    projectHubState: {
      defaultProjectsDir: "~/Documents/Shitateya/Projects",
      defaultProjectsDirIsCustom: false,
      registeredFolders: [],
      series: [],
      projects: [],
    },
  } as unknown as StudioStateController;
}

describe("Issue #613: 新設スタジオ・確認画面の視認性・開閉・やり直し改善シナリオ", () => {
  afterEach(() => {
    bibleSyncActions.resetForTest();
    celTimesheetActions.resetForTest();
    portableAssetsActions.resetForTest();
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

  it("シナリオ 2: SharedAssetReplacePanel の無効ボタンが高コントラスト文字色になり、極小文字 9.5px を含めない", () => {
    const asset: AssetLibraryEntryDto_Serialize = {
      id: "asset-logo",
      kind: "image",
      title: "番組ロゴ",
      originalFilename: "logo.png",
      storedRelPath: "assets/logo.png",
      sourcePath: "assets/logo.png",
      tags: ["ロゴ"],
      notes: "",
      prompt: "",
      scriptRecipe: "",
      rating: 5,
      projectCount: 1,
      updatedAt: "2026-01-01T00:00:00Z",
      metadata: {
        vertexCount: null,
        triangleCount: null,
        materialCount: null,
        boundsWidth: null,
        boundsHeight: null,
        boundsDepth: null,
        textureCount: null,
        widthPx: 640,
        heightPx: 360,
        durationMs: null,
        sampleRateHz: null,
        channels: null,
        formatLabel: "PNG",
      },
    } as unknown as AssetLibraryEntryDto_Serialize;

    const html = renderToStaticMarkup(
      createElement(SharedAssetReplacePanel, {
        asset,
        allAssets: [asset],
        studio: makeMinimalStudio(),
        bibleEntries: [],
        bibleVersionDoc: createEmptyBibleVersionDocument(),
      }),
    );

    expect(html).not.toContain("text-[9.5px]");
    expect(html).toContain("disabled:text-[var(--text-secondary)]");
    expect(html).not.toContain("disabled:text-[var(--text-muted)]");
    expect(html).not.toContain("disabled:opacity-40");
  });

  it("シナリオ 3: XdtsTimesheetStudioModal は重複列見出し・極小文字・低コントラスト無効文字を省き、厳密整数検証と直前1手戻しを保つ", () => {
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
    expect(html).not.toContain("disabled:text-[var(--text-muted)]");
    expect(html).toContain("disabled:text-[var(--text-secondary)]");

    // 厳密整数入力検証（空文字・非数値・部分数値・小数・負数・範囲外を拒否）
    for (const bad of ["", "   ", "abc", "12abc", "12.5", "0", "-1", "49"]) {
      expect(parseStrictXdtsFrameInput(bad, 48).ok).toBe(false);
    }
    expect(parseStrictXdtsFrameInput("1", 48)).toEqual({ ok: true, frame: 1 });
    expect(parseStrictXdtsFrameInput(" 48 ", 48)).toEqual({ ok: true, frame: 48 });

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

  it("シナリオ 4: celTimesheetActions.resetToDefault が口A・速度・現在コマ・永続状態を初期状態へ戻し、無効クラス py-0.2 を含まない", () => {
    const storage = makeMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    expect(celTimesheetActions.updateCellLabel("mouth", "M_a", "口A（別案テスト）").ok).toBe(true);
    expect(celTimesheetActions.shiftExposure("eye", "e_1", 1).ok).toBe(false);
    celTimesheetActions.setSpeedFactor(1.5);
    celTimesheetActions.setCurrentFrame(24);

    expect(getCelTimesheetState().speedFactor).toBe(1.5);
    expect(getCelTimesheetState().currentFrame).toBe(24);
    expect(getCelTimesheetState().layers.find((l) => l.id === "mouth")?.cellLabels.M_a).toBe(
      "口A（別案テスト）",
    );
    expect(storage.getItem(CEL_TIMESHEET_STORAGE_KEY)).not.toBeNull();

    celTimesheetActions.resetToDefault();
    const after = getCelTimesheetState();
    expect(after.speedFactor).toBe(1.0);
    expect(after.currentFrame).toBe(0);
    expect(after.layers.find((l) => l.id === "mouth")?.cellLabels.M_a).toBe("口A（あ）");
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

  it("シナリオ 5: PortableAssetsModal は不足素材表示時も 9.5px を含まず、共通 Esc スタックが IME 変換中・input・select 分岐を正しく扱う", () => {
    portableAssetsActions.setSnapshot(
      [
        {
          key: "missing-bg",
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
    expect(html).toContain("クリップ");
    expect(html).toContain("text-[10px]");
    expect(html).not.toContain("text-[9.5px]");

    const dummyStudio = makeMinimalStudio();

    // HTMLElement 模擬（input / select の分岐を Node 環境で確実に検証）
    class FakeHTMLElement {
      constructor(
        public tagName: string,
        public isContentEditable = false,
      ) {}
    }
    vi.stubGlobal("HTMLElement", FakeHTMLElement);
    const fakeInput = new FakeHTMLElement("INPUT") as unknown as EventTarget;
    const fakeSelect = new FakeHTMLElement("SELECT") as unknown as EventTarget;

    // モーダル不在時は input フォーカス中 Esc を奪わない
    expect(
      handleStudioPriorityShortcutKeyDown(makeKeyEvent({ target: fakeInput }), dummyStudio),
    ).toBe(false);

    const lowerClose = vi.fn();
    const upperClose = vi.fn();
    const offLower = registerModalEscapeHandler(lowerClose);
    const offUpper = registerModalEscapeHandler(upperClose);
    try {
      // IME 変換中の Esc は優先・バブルの両経路で閉じない
      expect(
        handleStudioPriorityShortcutKeyDown(makeKeyEvent({ isComposing: true }), dummyStudio),
      ).toBe(false);
      expect(handleStudioShortcutKeyDown(makeKeyEvent({ isComposing: true }), dummyStudio)).toBe(
        false,
      );
      expect(upperClose).not.toHaveBeenCalled();

      // select フォーカス中の Esc はネイティブ選択肢閉じを妨げない
      expect(
        handleStudioPriorityShortcutKeyDown(makeKeyEvent({ target: fakeSelect }), dummyStudio),
      ).toBe(false);
      expect(upperClose).not.toHaveBeenCalled();

      // モーダル表示中の非変換 input フォーカス Esc は最上位のみ 1 回閉じる
      expect(
        handleStudioPriorityShortcutKeyDown(
          makeKeyEvent({ target: fakeInput, isComposing: false }),
          dummyStudio,
        ),
      ).toBe(true);
      expect(upperClose).toHaveBeenCalledTimes(1);
      expect(lowerClose).not.toHaveBeenCalled();
    } finally {
      offUpper();
      offLower();
    }
  });

  it("シナリオ 6: OpenProjectModal に 9px/9.5px が残らず、TimelineInspector 上部音声設定名が省略されない配置になる", () => {
    const hubHtml = renderToStaticMarkup(
      createElement(OpenProjectModal, {
        open: true,
        studio: makeMinimalStudio(),
        onClose: () => {},
      }),
    );
    expect(hubHtml).not.toContain("text-[9px]");
    expect(hubHtml).not.toContain("text-[9.5px]");

    const inspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: makeMinimalStudio(),
      }),
    );
    expect(inspectorHtml).toContain("min-h-[28px]");
    expect(inspectorHtml).toContain("flex-wrap");
    expect(inspectorHtml).toContain("標準（現場音あり）");
    expect(inspectorHtml).not.toMatch(
      /data-testid="inspector-audio-mix-summary"[^>]*class="[^"]*truncate/,
    );
  });
});
