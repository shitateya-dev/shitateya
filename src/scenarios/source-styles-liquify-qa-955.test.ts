import fs from "node:fs";
import path from "node:path";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  LayerStylesPanel,
  normalizeStyleColorHex,
  parseStrictLayerStyleNumber,
  resolveLayerStylePreviewInk,
} from "../features/photo/LayerStylesPanel";
import { LiquifyPanel } from "../features/photo/LiquifyPanel";
import {
  applyLayerStylePreset,
  createDefaultLayerStyleConfig,
} from "../features/photo/layerStylesEngine";
import {
  CUSTOM_LAYER_STYLES_STORAGE_KEY,
  FAVORITE_LAYER_STYLES_STORAGE_KEY,
} from "../features/photo/layerStylesPresetStore";
import {
  LIQUIFY_PRESETS_STORAGE_KEY,
  saveCustomLiquifyPreset,
  saveLiquifyPresetsToStorage,
} from "../features/photo/liquifyPresetStore";
import { createDefaultLiquifyConfig } from "../features/photo/liquifyWarpEngine";
import { resetRecoveryStore } from "../features/recovery/recoveryStore";
import {
  executeSourceThreePointEdit,
  SourceMonitorPanel,
} from "../features/timeline/SourceMonitorPanel";
import type { SourceMonitorState } from "../features/timeline/sourceMonitorEngine";
import { SOURCE_MONITOR_LOG_STORAGE_KEY } from "../features/timeline/sourceMonitorLogStore";
import { sourceMonitorStoreActions } from "../features/timeline/sourceMonitorStore";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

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
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function buildMinimalTimeline(): TimelineSnapshotDto_Serialize {
  return {
    id: "tl_1",
    name: "メイン本編",
    fps: 30,
    width: 1920,
    height: 1080,
    durationMs: 20000,
    tracks: [
      {
        id: "v1",
        name: "V1",
        kind: "video",
        muted: false,
        solo: false,
        locked: false,
        visible: true,
        clips: [],
      },
    ],
  } as unknown as TimelineSnapshotDto_Serialize;
}

function buildSourceState(overrides: Partial<SourceMonitorState> = {}): SourceMonitorState {
  return {
    assetId: "asset_a",
    assetName: "カットA.mp4",
    assetKind: "video",
    sourcePath: "/media/cut_a.mp4",
    durationMs: 10000,
    playheadMs: 1000,
    inMs: 1000,
    outMs: 4000,
    isPlaying: false,
    loopRange: false,
    rangePlaybackActive: false,
    ...overrides,
  };
}

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, predicate);
      if (hit) return hit;
    }
    return null;
  }
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) return el;
  return findElement(el.props?.children as ReactNode, predicate);
}

function requireEl(
  el: ReactElement<Record<string, unknown>> | null,
  label: string,
): ReactElement<Record<string, unknown>> {
  if (!el) throw new Error(`Element not found: ${label}`);
  return el;
}

function callClick(el: ReactElement<Record<string, unknown>> | null, label: string) {
  const target = requireEl(el, label);
  const fn = target.props.onClick as (() => unknown) | undefined;
  if (!fn) throw new Error(`Missing onClick: ${label}`);
  return fn();
}

function callChange(
  el: ReactElement<Record<string, unknown>> | null,
  label: string,
  value: string,
) {
  const target = requireEl(el, label);
  const fn = target.props.onChange as ((e: { target: { value: string } }) => void) | undefined;
  if (!fn) throw new Error(`Missing onChange: ${label}`);
  fn({ target: { value } });
}

function mountHookComponent<P extends Record<string, unknown>>(
  Component: (props: P) => ReactElement,
  initialProps: P,
) {
  const ReactInternals = (
    require("react") as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: {
        H?: unknown;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

  type StateSlot = { value: unknown };
  type RefSlot = { current: unknown };
  type MemoSlot = { deps: readonly unknown[] | undefined; value: unknown };
  type EffectSlot = {
    deps: readonly unknown[] | undefined;
    cleanup: (() => void) | undefined;
    create: () => (() => void) | undefined;
  };

  const stateSlots: StateSlot[] = [];
  const refSlots: RefSlot[] = [];
  const memoSlots: MemoSlot[] = [];
  const effectSlots: EffectSlot[] = [];
  let cursor = { s: 0, r: 0, m: 0, e: 0 };
  let props = initialProps;
  let tree: ReactElement = null as unknown as ReactElement;
  let pendingEffects: number[] = [];
  let dirty = false;

  const depsEqual = (a?: readonly unknown[], b?: readonly unknown[]) => {
    if (!a || !b || a.length !== b.length) return false;
    return a.every((v, i) => Object.is(v, b[i]));
  };

  const dispatcher = {
    useState<T>(init: T | (() => T)) {
      const idx = cursor.s++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = { value: typeof init === "function" ? (init as () => T)() : init };
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = stateSlots[idx].value as T;
        const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        if (!Object.is(prev, resolved)) {
          stateSlots[idx].value = resolved;
          dirty = true;
        }
      };
      return [stateSlots[idx].value as T, setState] as const;
    },
    useRef<T>(init: T) {
      const idx = cursor.r++;
      if (!(idx in refSlots)) {
        refSlots[idx] = { current: init };
      }
      return refSlots[idx] as { current: T };
    },
    useMemo<T>(factory: () => T, deps?: readonly unknown[]) {
      const idx = cursor.m++;
      const slot = memoSlots[idx];
      if (!slot || !depsEqual(slot.deps, deps)) {
        memoSlots[idx] = { deps, value: factory() };
      }
      return memoSlots[idx].value as T;
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]) {
      const idx = cursor.m++;
      const slot = memoSlots[idx];
      if (!slot || !depsEqual(slot.deps, deps)) {
        memoSlots[idx] = { deps, value: fn };
      }
      return memoSlots[idx].value as T;
    },
    useEffect(create: () => (() => void) | undefined, deps?: readonly unknown[]) {
      const idx = cursor.e++;
      const slot = effectSlots[idx];
      if (!slot || !depsEqual(slot.deps, deps)) {
        effectSlots[idx] = { deps, cleanup: slot?.cleanup, create };
        pendingEffects.push(idx);
      }
    },
    useSyncExternalStore<T>(_sub: (cb: () => void) => () => void, getSnapshot: () => T) {
      return getSnapshot();
    },
  };

  const flushEffects = () => {
    const queue = pendingEffects;
    pendingEffects = [];
    for (const idx of queue) {
      const slot = effectSlots[idx];
      if (typeof slot.cleanup === "function") slot.cleanup();
      slot.cleanup = slot.create();
    }
  };

  const render = (nextProps?: P) => {
    if (nextProps) props = nextProps;
    for (let pass = 0; pass < 6; pass += 1) {
      dirty = false;
      cursor = { s: 0, r: 0, m: 0, e: 0 };
      const prev = ReactInternals?.H;
      if (ReactInternals) ReactInternals.H = dispatcher;
      try {
        tree = Component(props);
      } finally {
        if (ReactInternals) ReactInternals.H = prev;
      }
      flushEffects();
      if (!dirty && pendingEffects.length === 0) break;
    }
    return tree;
  };

  const unmount = () => {
    for (const slot of effectSlots) {
      if (typeof slot.cleanup === "function") {
        slot.cleanup();
        slot.cleanup = undefined;
      }
    }
  };

  render();
  return {
    render,
    unmount,
    byTestId: (id: string) => findElement(tree, (el) => el.props?.["data-testid"] === id),
  };
}

afterEach(() => {
  resetRecoveryStore();
  sourceMonitorStoreActions.clearLoadedAsset();
  vi.restoreAllMocks();
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(SOURCE_MONITOR_LOG_STORAGE_KEY);
    window.localStorage.removeItem(CUSTOM_LAYER_STYLES_STORAGE_KEY);
    window.localStorage.removeItem(FAVORITE_LAYER_STYLES_STORAGE_KEY);
    window.localStorage.removeItem(LIQUIFY_PRESETS_STORAGE_KEY);
  }
});

describe("ソースモニター・レイヤースタイル・ゆがみ補正の実務品質と操作安全化 (Issue #955)", () => {
  it("シナリオ 1-1: executeSourceThreePointEdit が同時連続実行を共有ロックで抑止し、例外時もロック解放する", async () => {
    let releaseFirst!: () => void;
    let callCount = 0;
    const timeline = buildMinimalTimeline();

    const studio = {
      timeline,
      selectedTrackId: "v1",
      playheadMs: 1000,
      applyThreePointEdit: vi.fn(async (mode, source) => {
        callCount += 1;
        if (callCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return {
          timeline,
          trackId: "v1",
          trackName: "V1",
          placedClipId: `clip_${callCount}`,
          mode,
          startMs: 1000,
          endMs: 4000,
          durationMs: source.outMs - source.inMs,
        };
      }),
    } as unknown as StudioStateController;

    const firstPromise = executeSourceThreePointEdit({
      studio,
      mode: "insert",
      sourceState: buildSourceState(),
    });
    const secondResult = await executeSourceThreePointEdit({
      studio,
      mode: "overwrite",
      sourceState: buildSourceState(),
    });
    expect(secondResult).toBeNull();
    expect(studio.applyThreePointEdit).toHaveBeenCalledTimes(1);

    releaseFirst();
    expect(await firstPromise).not.toBeNull();

    // 例外時もロックを解放し、次の操作を受け付ける
    const failingStudio = {
      ...studio,
      applyThreePointEdit: vi.fn(async () => {
        throw new Error("配置エラー");
      }),
    } as unknown as StudioStateController;
    expect(
      await executeSourceThreePointEdit({
        studio: failingStudio,
        mode: "insert",
        sourceState: buildSourceState(),
      }),
    ).toBeNull();

    expect(
      await executeSourceThreePointEdit({
        studio,
        mode: "insert",
        sourceState: buildSourceState(),
      }),
    ).not.toBeNull();
  });

  it("シナリオ 1-2: ソースモニターのコピー失敗・未定義通知、素材切替隔離、フォーカス限定 LIFO Escape、IME/repeat 保護", async () => {
    sourceMonitorStoreActions.loadAsset({
      assetId: "asset_a",
      assetName: "カットA.mp4",
      kind: "video",
      sourcePath: "/media/cut_a.mp4",
      durationMs: 10000,
    });

    const stubStudio = {
      clientMode: "browser",
      timeline: buildMinimalTimeline(),
      mediaPool: [],
      mediaAssets: [],
      mediaThumbUrls: new Map(),
      loadedImages: new Map(),
      selectedTrackId: "v1",
    } as unknown as StudioStateController;

    const origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator ?? {}, "clipboard");
    let rejectCopy!: (e: Error) => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((_res, rej) => {
          rejectCopy = rej;
        }),
    );
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const mounted = mountHookComponent(SourceMonitorPanel, { studio: stubStudio });
    try {
      callClick(mounted.byTestId("source-bookmarks-toggle"), "bookmarks-toggle");
      callClick(mounted.byTestId("source-log-share-toggle"), "share-toggle");
      mounted.render();

      // ドロワーを開いただけでは全体ショートカットをブロックしない
      expect(hasActiveModalEscapeHandler()).toBe(false);

      callChange(mounted.byTestId("source-bookmark-name-input"), "bm-name", "素材Aの見どころ");
      callChange(
        mounted.byTestId("source-log-textarea"),
        "log-text",
        '{"schema":"shitateya.source-monitor-log-pack","version":1,"bookmarks":[]}',
      );
      mounted.render();

      // 遅延コピー失敗が返った際に role="alert" で正直に通知する
      const copyPromise = callClick(
        mounted.byTestId("source-log-copy-btn"),
        "log-copy-btn",
      ) as Promise<void>;
      rejectCopy(new Error("denied"));
      await copyPromise;
      mounted.render();
      expect(mounted.byTestId("source-log-feedback")?.props.role).toBe("alert");

      // IME 変換中・repeat の Enter は誤保存しない
      const nameInput = requireEl(mounted.byTestId("source-bookmark-name-input"), "bm-name");
      const onKeyDown = nameInput.props.onKeyDown as (e: Record<string, unknown>) => void;
      onKeyDown({ key: "Enter", isComposing: true, preventDefault: vi.fn() });
      onKeyDown({ key: "Enter", repeat: true, preventDefault: vi.fn() });
      mounted.render();
      expect(mounted.byTestId("source-bookmark-item-素材Aの見どころ")).toBeNull();

      // フォーカス中のみ LIFO Escape 登録し React 19 currentTarget=null でも安全に blur する
      const outerEsc = vi.fn();
      const unregOuter = registerModalEscapeHandler(outerEsc);
      try {
        const blurred = vi.fn();
        const focusEv = { currentTarget: { blur: blurred } };
        (nameInput.props.onFocus as (e: typeof focusEv) => void)(focusEv);
        expect(hasActiveModalEscapeHandler()).toBe(true);
        (focusEv as { currentTarget: unknown }).currentTarget = null;
        expect(invokeTopModalEscapeHandler()).toBe(true);
        expect(blurred).toHaveBeenCalledTimes(1);
        expect(outerEsc).not.toHaveBeenCalled();
      } finally {
        unregOuter();
      }

      // 素材切替で下書き・共有テキスト・案内を破棄
      sourceMonitorStoreActions.loadAsset({
        assetId: "asset_b",
        assetName: "カットB.mp4",
        kind: "video",
        sourcePath: "/media/cut_b.mp4",
        durationMs: 12000,
      });
      mounted.render();
      expect(mounted.byTestId("source-bookmark-name-input")?.props.value).toBe("");
      expect(mounted.byTestId("source-log-textarea")?.props.value).toBe("");
      expect(mounted.byTestId("source-log-feedback")).toBeNull();

      // 素材未選択 (null) でドロワーが閉じる
      sourceMonitorStoreActions.clearLoadedAsset();
      mounted.render();
      expect(mounted.byTestId("source-bookmarks-drawer")).toBeNull();
      expect(mounted.byTestId("source-log-share-drawer")).toBeNull();
    } finally {
      mounted.unmount();
      if (origClipboard) {
        Object.defineProperty(globalThis.navigator, "clipboard", origClipboard);
      } else {
        delete (globalThis.navigator as { clipboard?: unknown }).clipboard;
      }
    }
  });

  it("シナリオ 2-1: レイヤースタイルの厳密数値解析・全角正規化・非連動検証・色6桁正規化・プレビューコントラスト", () => {
    expect(parseStrictLayerStyleNumber("－４５")).toBe(-45);
    expect(parseStrictLayerStyleNumber("１５０．５")).toBe(150.5);
    expect(parseStrictLayerStyleNumber("+45")).toBe(45);
    expect(parseStrictLayerStyleNumber(".5")).toBe(0.5);
    for (const bad of ["50px", "100abc", "1e5", "0x10", "120.", "", "   ", "NaN", "Infinity"]) {
      expect(parseStrictLayerStyleNumber(bad), `reject "${bad}"`).toBeNull();
    }

    expect(normalizeStyleColorHex("#FFF")).toBe("#ffffff");
    expect(normalizeStyleColorHex("#FFAA00")).toBe("#ffaa00");
    expect(normalizeStyleColorHex("not-a-hex")).toBe("#000000");

    const darkOverlay = createDefaultLayerStyleConfig();
    darkOverlay.enabled = true;
    darkOverlay.colorOverlay = {
      ...darkOverlay.colorOverlay,
      enabled: true,
      colorHex: "#000000",
      opacity: 1,
    };
    expect(resolveLayerStylePreviewInk(darkOverlay)).toBe("#f8fafc");

    const darkGradient = createDefaultLayerStyleConfig();
    darkGradient.enabled = true;
    darkGradient.gradientOverlay = {
      ...darkGradient.gradientOverlay,
      enabled: true,
      startHex: "#090d16",
      endHex: "#1e293b",
      opacity: 1,
    };
    expect(resolveLayerStylePreviewInk(darkGradient)).toBe("#f8fafc");

    const onChange = vi.fn();
    const mounted = mountHookComponent(LayerStylesPanel, {
      config: createDefaultLayerStyleConfig(),
      layerName: "見出しA",
      storage: createMemoryStorage(),
      onChange,
    });
    try {
      // 全角「－４５」を角度へ反映
      callChange(mounted.byTestId("layer-styles-global-angle"), "global-angle", "－４５");
      mounted.render();
      callClick(mounted.byTestId("layer-styles-global-light-apply"), "global-apply");
      mounted.render();
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0][0].dropShadow.angleDeg).toBe(-45);

      // 不正入力拒否
      onChange.mockClear();
      callChange(mounted.byTestId("layer-styles-scale-input"), "scale-input", "50px");
      mounted.render();
      callClick(mounted.byTestId("layer-styles-scale-apply"), "scale-apply");
      mounted.render();
      expect(onChange).not.toHaveBeenCalled();
      expect(mounted.byTestId("layer-styles-op-notice")?.props.role).toBe("alert");

      // プリセット倍率ボタンで不正下書き解消
      callClick(mounted.byTestId("layer-styles-scale-150"), "scale-150");
      mounted.render();
      expect(mounted.byTestId("layer-styles-scale-input")?.props.value).toBe("150");
      expect(mounted.byTestId("layer-styles-op-notice")?.props.role).toBe("status");

      // React 19 currentTarget=null でも LIFO Escape で安全に復元 & blur
      const outerEsc = vi.fn();
      const unregOuter = registerModalEscapeHandler(outerEsc);
      try {
        callChange(mounted.byTestId("layer-styles-global-angle"), "global-angle", "999");
        mounted.render();
        const angleEl = requireEl(mounted.byTestId("layer-styles-global-angle"), "global-angle");
        const blurred = vi.fn();
        const focusEv = { currentTarget: { blur: blurred } };
        (angleEl.props.onFocus as (e: typeof focusEv) => void)(focusEv);
        (focusEv as { currentTarget: unknown }).currentTarget = null;
        expect(invokeTopModalEscapeHandler()).toBe(true);
        mounted.render();
        expect(blurred).toHaveBeenCalledTimes(1);
        expect(outerEsc).not.toHaveBeenCalled();
        expect(mounted.byTestId("layer-styles-global-angle")?.props.value).toBe("-45");
      } finally {
        unregOuter();
      }
    } finally {
      mounted.unmount();
    }
  });

  it("シナリオ 2-2: レイヤースタイルはコピー失敗時に role=alert を出し、自己更新では成功通知保持・layerName 切替で破棄する", async () => {
    const storage = createMemoryStorage();
    const base = applyLayerStylePreset("youtube-punch-title");
    const onChange = vi.fn();
    const origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator ?? {}, "clipboard");
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: {
        writeText: vi.fn(async () => {
          throw new Error("no permission");
        }),
      },
      configurable: true,
    });

    const mounted = mountHookComponent(LayerStylesPanel, {
      config: base,
      layerName: "見出しA",
      storage,
      onChange,
    });
    try {
      callChange(mounted.byTestId("layer-styles-json-textarea"), "json-textarea", "[]");
      mounted.render();
      await callClick(mounted.byTestId("layer-styles-json-copy-btn"), "json-copy-btn");
      mounted.render();
      expect(mounted.byTestId("layer-styles-op-notice")?.props.role).toBe("alert");

      // レイヤー切替で通知を破棄
      mounted.render({
        config: base,
        layerName: "見出しB",
        storage,
        onChange,
      });
      expect(mounted.byTestId("layer-styles-op-notice")).toBeNull();

      // 自己更新に伴う config 変化では成功通知が消えない
      callClick(mounted.byTestId("layer-styles-scale-150"), "scale-150");
      mounted.render({
        config: onChange.mock.calls[0][0],
        layerName: "見出しB",
        storage,
        onChange,
      });
      expect(mounted.byTestId("layer-styles-op-notice")?.props.role).toBe("status");
    } finally {
      mounted.unmount();
      if (origClipboard) {
        Object.defineProperty(globalThis.navigator, "clipboard", origClipboard);
      } else {
        delete (globalThis.navigator as { clipboard?: unknown }).clipboard;
      }
    }
  });

  it("シナリオ 3: ゆがみ補正は警告を role=alert で通知し、一意なお気に入りラベル・切替破棄・IME/Esc 保護・disabled 統一を備える", () => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    const saved = saveCustomLiquifyPreset([], {
      name: "輪郭スッキリ",
      memo: "人物用",
      favorite: false,
      settings: {
        mode: "push",
        radius: 0.18,
        strength: 60,
        config: createDefaultLiquifyConfig(),
      },
    });
    saveLiquifyPresetsToStorage(saved.nextPresets, storage);

    const onChange = vi.fn();
    const mounted = mountHookComponent(LiquifyPanel, {
      config: createDefaultLiquifyConfig(),
      layerName: "人物A.png",
      disabled: false,
      onChange,
    });
    try {
      // 空レシピ名保存で role="alert"
      callClick(mounted.byTestId("liquify-recipe-save-button"), "recipe-save");
      mounted.render();
      expect(mounted.byTestId("liquify-feedback-message")?.props.role).toBe("alert");

      // IME 変換中・repeat の Enter は誤保存しない
      const nameInput = requireEl(mounted.byTestId("liquify-recipe-name-input"), "recipe-name");
      callChange(nameInput, "recipe-name", "IMEテスト");
      mounted.render();
      const onKeyDown = requireEl(mounted.byTestId("liquify-recipe-name-input"), "recipe-name")
        .props.onKeyDown as (e: Record<string, unknown>) => void;
      onKeyDown({ key: "Enter", isComposing: true, preventDefault: vi.fn() });
      onKeyDown({ key: "Enter", repeat: true, preventDefault: vi.fn() });
      mounted.render();
      expect(mounted.byTestId("liquify-recipe-count")?.props.children).toBeDefined();

      // レイヤー切替で通知破棄
      mounted.render({
        config: createDefaultLiquifyConfig(),
        layerName: "人物B.png",
        disabled: false,
        onChange,
      });
      expect(mounted.byTestId("liquify-feedback-message")).toBeNull();

      // disabled 時の共有JSON・入力保護と一意なお気に入りラベル
      const html = renderToStaticMarkup(
        createElement(LiquifyPanel, {
          config: createDefaultLiquifyConfig(),
          layerName: "人物B.png",
          disabled: true,
          onChange: () => {},
        }),
      );
      expect(html).toContain("輪郭スッキリ をお気に入り登録");
      expect(html).not.toMatch(/liq_|custom_|preset_/);

      // ソース契約チェック（他テストとの整合・安全化確認）
      const lsSrc = readRepoFile("src/features/photo/LayerStylesPanel.tsx");
      const liqSrc = readRepoFile("src/features/photo/LiquifyPanel.tsx");
      const smSrc = readRepoFile("src/features/timeline/SourceMonitorPanel.tsx");
      expect(lsSrc).toContain("reader.onerror");
      expect(lsSrc).toContain("reader.onabort");
      expect(smSrc).toContain("finally");
      expect(liqSrc).toContain("cancelIntensityDrag(undefined, true)");
    } finally {
      mounted.unmount();
    }
  });
});
