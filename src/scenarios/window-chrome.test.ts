import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  detectDesktopPlatform,
  type ResizeDirection,
  resolveWindowChromeConfig,
  shouldToggleMaximizeOnHeaderDoubleClick,
  type WindowChromeController,
  WindowControlButtons,
  WindowResizeHandles,
} from "../app/WindowChrome";
import {
  formatProjectDisplayTitle,
  handleHeaderDoubleClick,
  TopBar,
} from "../features/topbar/TopBar";

function buildChromeController(params: {
  tauriRuntime: boolean;
  platform: "linux" | "macos" | "other";
  isMaximized: boolean;
}): {
  controller: WindowChromeController;
  spies: {
    minimizeWindow: ReturnType<typeof vi.fn>;
    toggleMaximizeWindow: ReturnType<typeof vi.fn>;
    closeWindow: ReturnType<typeof vi.fn>;
    startResize: ReturnType<typeof vi.fn>;
  };
} {
  const spies = {
    minimizeWindow: vi.fn(),
    toggleMaximizeWindow: vi.fn(),
    closeWindow: vi.fn(),
    startResize: vi.fn(),
  };
  return {
    controller: {
      config: resolveWindowChromeConfig(params),
      isMaximized: params.isMaximized,
      minimizeWindow: spies.minimizeWindow,
      toggleMaximizeWindow: spies.toggleMaximizeWindow,
      closeWindow: spies.closeWindow,
      startResize: spies.startResize,
    },
    spies,
  };
}

function findElementByTestId(
  node: ReactNode,
  testId: string,
): ReactElement<Record<string, unknown>> | null {
  if (!isValidElement(node)) return null;
  const props = node.props as Record<string, unknown>;
  if (props["data-testid"] === testId) {
    return node as ReactElement<Record<string, unknown>>;
  }
  const children = props.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const match = findElementByTestId(child as ReactNode, testId);
      if (match) return match;
    }
  } else if (children) {
    return findElementByTestId(children as ReactNode, testId);
  }
  return null;
}

function requireElementByTestId(
  node: ReactNode,
  testId: string,
): ReactElement<Record<string, unknown>> {
  const found = findElementByTestId(node, testId);
  if (!found) {
    throw new Error(`Expected element with data-testid="${testId}"`);
  }
  return found;
}

describe("カスタムウィンドウクローム & トップバー統合 利用者シナリオ (Issue #11)", () => {
  it("OS・実行環境別のウィンドウクローム方針を正しく解決する（Linux 非最大化/最大化・macOS・ブラウザ）", () => {
    expect(detectDesktopPlatform("Linux x86_64")).toBe("linux");
    expect(detectDesktopPlatform("MacIntel Mozilla/5.0 (Macintosh; Intel Mac OS X)")).toBe("macos");
    expect(detectDesktopPlatform("Win32")).toBe("other");

    // ブラウザ実行時: 余計なボタン・リサイズハンドル・外枠・macOS パディングを出さない
    expect(
      resolveWindowChromeConfig({ tauriRuntime: false, platform: "linux", isMaximized: false }),
    ).toEqual({
      platform: "linux",
      showCustomWindowControls: false,
      showCustomResizeHandles: false,
      showOuterFrameBorder: false,
      useMacOverlayPadding: false,
    });
    expect(
      resolveWindowChromeConfig({ tauriRuntime: false, platform: "macos", isMaximized: false }),
    ).toEqual({
      platform: "macos",
      showCustomWindowControls: false,
      showCustomResizeHandles: false,
      showOuterFrameBorder: false,
      useMacOverlayPadding: false,
    });

    // Tauri Linux（非最大化）: カスタムボタン・8方向リサイズハンドル・1px 外枠ボーダーを有効化
    expect(
      resolveWindowChromeConfig({ tauriRuntime: true, platform: "linux", isMaximized: false }),
    ).toEqual({
      platform: "linux",
      showCustomWindowControls: true,
      showCustomResizeHandles: true,
      showOuterFrameBorder: true,
      useMacOverlayPadding: false,
    });

    // Tauri Linux（最大化）: カスタムボタンは維持し、リサイズハンドルと外枠ボーダーを非表示
    expect(
      resolveWindowChromeConfig({ tauriRuntime: true, platform: "linux", isMaximized: true }),
    ).toEqual({
      platform: "linux",
      showCustomWindowControls: true,
      showCustomResizeHandles: false,
      showOuterFrameBorder: false,
      useMacOverlayPadding: false,
    });

    // Tauri macOS: Overlay トラフィックライト用左パディングのみ確保し、カスタムボタン類は隠す
    expect(
      resolveWindowChromeConfig({ tauriRuntime: true, platform: "macos", isMaximized: false }),
    ).toEqual({
      platform: "macos",
      showCustomWindowControls: false,
      showCustomResizeHandles: false,
      showOuterFrameBorder: false,
      useMacOverlayPadding: true,
    });
  });

  it("Linux カスタムウィンドウボタンと 8 方向リサイズハンドルが最小化・最大化/復元・閉じる・リサイズを実行できる", () => {
    const onMinimize = vi.fn();
    const onToggleMaximize = vi.fn();
    const onClose = vi.fn();

    const restoredTree = WindowControlButtons({
      isMaximized: false,
      onMinimize,
      onToggleMaximize,
      onClose,
    });
    const restoredHtml = renderToStaticMarkup(restoredTree);
    expect(restoredHtml).toContain('data-testid="window-controls"');
    expect(restoredHtml).toContain('data-testid="window-minimize-btn"');
    expect(restoredHtml).toContain('aria-label="ウィンドウを最大化"');
    expect(restoredHtml).toContain('data-testid="window-close-btn"');
    expect(restoredHtml).toContain('data-tauri-drag-region="false"');

    // 各ボタンのクリック操作が対応コールバックを呼び出す
    const minBtn = requireElementByTestId(restoredTree, "window-minimize-btn");
    const maxBtn = requireElementByTestId(restoredTree, "window-maximize-btn");
    const closeBtn = requireElementByTestId(restoredTree, "window-close-btn");
    (minBtn.props.onClick as () => void)();
    (maxBtn.props.onClick as () => void)();
    (closeBtn.props.onClick as () => void)();
    expect(onMinimize).toHaveBeenCalledTimes(1);
    expect(onToggleMaximize).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    // 最大化時は復元ラベルへ切り替わる
    const maximizedHtml = renderToStaticMarkup(
      createElement(WindowControlButtons, {
        isMaximized: true,
        onMinimize,
        onToggleMaximize,
        onClose,
      }),
    );
    expect(maximizedHtml).toContain('aria-label="ウィンドウを元のサイズに戻す"');

    // 8 方向リサイズハンドルと右端 3px 保護・左ボタンドラッグ開始
    const onStartResize = vi.fn();
    const resizeTree = WindowResizeHandles({ onStartResize });
    const resizeHtml = renderToStaticMarkup(resizeTree);
    const directions: ResizeDirection[] = [
      "North",
      "South",
      "West",
      "East",
      "NorthWest",
      "NorthEast",
      "SouthWest",
      "SouthEast",
    ];
    for (const dir of directions) {
      expect(resizeHtml).toContain(`data-testid="window-resize-${dir}"`);
    }
    expect(resizeHtml).toContain("w-[3px]");

    const eastHandle = requireElementByTestId(resizeTree, "window-resize-East");
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    (
      eastHandle.props.onMouseDown as (e: {
        button: number;
        preventDefault: () => void;
        stopPropagation: () => void;
      }) => void
    )({ button: 0, preventDefault, stopPropagation });
    expect(onStartResize).toHaveBeenCalledWith("East");
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("App と TopBar が Linux・macOS・ブラウザ各環境に応じたクローム描画・ドラッグ領域・ダブルクリックトグル・.sht 未保存表示を提供する", () => {
    const client = createBrowserStudioClient();

    const extractFrameClass = (html: string): string => {
      const match = html.match(/<div data-testid="app-window-frame" class="([^"]*)"/);
      if (!match) {
        throw new Error("Expected app-window-frame element in rendered HTML");
      }
      return match[1];
    };

    // 1. Tauri Linux（非最大化）: カスタムボタン + 8方向リサイズハンドル + 外枠 1px ボーダー + drag-region
    const linuxRestored = buildChromeController({
      tauriRuntime: true,
      platform: "linux",
      isMaximized: false,
    });
    const linuxRestoredHtml = renderToStaticMarkup(
      createElement(App, { client, windowChrome: linuxRestored.controller }),
    );
    expect(linuxRestoredHtml).toContain('data-tauri-drag-region="deep"');
    expect(linuxRestoredHtml).toContain('data-testid="window-controls"');
    expect(linuxRestoredHtml).toContain('data-testid="window-resize-handles"');
    expect(extractFrameClass(linuxRestoredHtml)).toContain("border border-[var(--border-default)]");
    expect(linuxRestoredHtml).not.toContain("pl-[76px]");

    // 2. Tauri Linux（最大化）: カスタムボタン維持、リサイズハンドル・外枠ボーダー非表示
    const linuxMaximized = buildChromeController({
      tauriRuntime: true,
      platform: "linux",
      isMaximized: true,
    });
    const linuxMaximizedHtml = renderToStaticMarkup(
      createElement(App, { client, windowChrome: linuxMaximized.controller }),
    );
    expect(linuxMaximizedHtml).toContain('data-testid="window-controls"');
    expect(linuxMaximizedHtml).toContain('aria-label="ウィンドウを元のサイズに戻す"');
    expect(linuxMaximizedHtml).not.toContain('data-testid="window-resize-handles"');
    expect(extractFrameClass(linuxMaximizedHtml)).not.toContain(
      "border border-[var(--border-default)]",
    );

    // 3. Tauri macOS: トラフィックライト用左パディング (pl-[76px]) を確保しカスタムボタン非表示
    const macOverlay = buildChromeController({
      tauriRuntime: true,
      platform: "macos",
      isMaximized: false,
    });
    const macHtml = renderToStaticMarkup(
      createElement(App, { client, windowChrome: macOverlay.controller }),
    );
    expect(macHtml).toContain("pl-[76px]");
    expect(macHtml).not.toContain('data-testid="window-controls"');
    expect(macHtml).not.toContain('data-testid="window-resize-handles"');
    expect(extractFrameClass(macHtml)).not.toContain("border border-[var(--border-default)]");

    // 4. ブラウザ実行時: 余計なボタン・リサイズハンドル・左パディングなし
    const browserChrome = buildChromeController({
      tauriRuntime: false,
      platform: "linux",
      isMaximized: false,
    });
    const browserHtml = renderToStaticMarkup(
      createElement(App, { client, windowChrome: browserChrome.controller }),
    );
    expect(browserHtml).not.toContain('data-testid="window-controls"');
    expect(browserHtml).not.toContain('data-testid="window-resize-handles"');
    expect(browserHtml).not.toContain("pl-[76px]");
    expect(extractFrameClass(browserHtml)).not.toContain("border border-[var(--border-default)]");

    // 5. .sht ファイル名（project.filePath 含む）と未保存ダーティ表示 (*) の整形と描画
    expect(
      formatProjectDisplayTitle({
        projectName: "Autumn",
        projectFilePath: "/Users/demo/works/autumn_reel_2026.sht",
        isDirty: true,
      }),
    ).toEqual({
      label: "autumn_reel_2026.sht",
      tooltip: "/Users/demo/works/autumn_reel_2026.sht (未保存)",
      isDirty: true,
    });

    const mockStudio = {
      clientMode: "browser",
      density: "desktop",
      workspace: "photo",
      isDirty: true,
      project: {
        name: "Autumn",
        filePath: "/home/user/projects/summer_trip.sht",
        revision: 2,
        canUndo: true,
        canRedo: false,
      },
      syncStatus: { liveSyncEnabled: true, lastRevision: 2 },
      syncEvents: [],
      createNewProject: vi.fn(),
      openExistingProject: vi.fn(),
      saveCurrentProject: vi.fn(),
      switchWorkspace: vi.fn(),
      addImageFromFile: vi.fn(),
      addImageViaDialog: vi.fn(),
      importPsdFromFile: vi.fn(),
      importPsdViaDialog: vi.fn(),
      setExportModalOpen: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
    } as unknown as Parameters<typeof TopBar>[0]["studio"];

    const dirtyTopBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio: mockStudio,
        windowChrome: linuxRestored.controller,
      }),
    );
    expect(dirtyTopBarHtml).toContain("summer_trip.sht");
    expect(dirtyTopBarHtml).toContain('data-testid="topbar-dirty-indicator"');
    expect(dirtyTopBarHtml).toContain("*");

    // 6. ヘッダー空白のダブルクリックで最大化/復元トグル、ボタン上や Tauri ネイティブ処理時は重複発火しない
    const blankTarget = { closest: () => null } as unknown as EventTarget;
    const buttonTarget = { closest: () => ({}) } as unknown as EventTarget;
    expect(shouldToggleMaximizeOnHeaderDoubleClick(blankTarget)).toBe(true);
    expect(shouldToggleMaximizeOnHeaderDoubleClick(buttonTarget)).toBe(false);

    expect(
      handleHeaderDoubleClick({
        target: blankTarget,
        windowChrome: linuxRestored.controller,
        tauriRuntime: false,
      }),
    ).toBe(true);
    expect(linuxRestored.spies.toggleMaximizeWindow).toHaveBeenCalledTimes(1);

    expect(
      handleHeaderDoubleClick({
        target: buttonTarget,
        windowChrome: linuxRestored.controller,
        tauriRuntime: false,
      }),
    ).toBe(false);
    expect(linuxRestored.spies.toggleMaximizeWindow).toHaveBeenCalledTimes(1);

    // Tauri 実環境では drag.js の internal_toggle_maximize と二重トグルにならないこと
    expect(
      handleHeaderDoubleClick({
        target: blankTarget,
        windowChrome: linuxRestored.controller,
        tauriRuntime: true,
      }),
    ).toBe(false);
    expect(linuxRestored.spies.toggleMaximizeWindow).toHaveBeenCalledTimes(1);
  });
});
