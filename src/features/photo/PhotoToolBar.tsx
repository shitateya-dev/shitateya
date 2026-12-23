import {
  ArrowLeftRight,
  Bandage,
  BoxSelect,
  CircleDashed,
  Contrast,
  Crop,
  Hand,
  Lasso,
  MousePointer2,
  Paintbrush,
  PenTool,
  Pentagon,
  Pipette,
  Search,
  Shapes,
  Stamp,
  Type,
  Wand2,
} from "lucide-react";
import { useEffect } from "react";
import {
  isImeComposingKeyEvent,
  isStudioBlockingModalOpen,
  type ShortcutKeyboardEventLike,
} from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import {
  type ExtendedPhotoToolId,
  getPhotoProState,
  photoProActions,
  useEffectivePhotoTool,
  usePhotoProState,
} from "./photoProStore";

export interface PhotoToolBarProps {
  studio: StudioStateController;
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function normalizeColorInputHex(raw: string | null | undefined, fallback: string): string {
  const safeFallback = /^#[0-9a-fA-F]{6}$/.test(fallback) ? fallback.toLowerCase() : "#000000";
  if (!raw) return safeFallback;
  const trimmed = raw.trim();
  const candidate = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (/^#[0-9a-fA-F]{6}$/.test(candidate)) return candidate.toLowerCase();
  const shortMatch = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(candidate);
  if (shortMatch) {
    const [, r, g, b] = shortMatch;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return safeFallback;
}

export function handlePhotoToolBarKeyDown(
  event: Pick<
    ShortcutKeyboardEventLike,
    | "key"
    | "metaKey"
    | "ctrlKey"
    | "shiftKey"
    | "altKey"
    | "repeat"
    | "isComposing"
    | "keyCode"
    | "nativeEvent"
    | "defaultPrevented"
    | "target"
    | "preventDefault"
  >,
  studio: Pick<
    StudioStateController,
    "workspace" | "activeStudioMode" | "exportModalOpen" | "selectedLayerId"
  >,
  selectTool: (tool: ExtendedPhotoToolId) => void,
): boolean {
  if (event.defaultPrevented || event.repeat || isImeComposingKeyEvent(event)) return false;
  const effectiveMode = studio.activeStudioMode ?? studio.workspace;
  if (effectiveMode !== "photo") return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (isEditableKeyboardTarget(event.target)) return false;
  if (isStudioBlockingModalOpen(studio)) return false;

  const key = event.key.toLowerCase();
  if (key === "b" && !event.shiftKey) {
    event.preventDefault();
    selectTool("brush");
    return true;
  }
  if (key === "j" && !event.shiftKey) {
    event.preventDefault();
    selectTool("healing");
    return true;
  }
  if (key === "m" && !event.shiftKey) {
    event.preventDefault();
    selectTool("mask");
    return true;
  }
  if (key === "p" && !event.shiftKey) {
    event.preventDefault();
    selectTool("pen");
    return true;
  }
  if (key === "l") {
    event.preventDefault();
    if (event.shiftKey) {
      selectTool(
        getPhotoProState().extendedTool === "polygonal_lasso" ? "lasso" : "polygonal_lasso",
      );
    } else {
      selectTool("lasso");
    }
    return true;
  }
  if (key === "s" && !event.shiftKey) {
    event.preventDefault();
    selectTool("clone");
    return true;
  }
  if (key === "r") {
    event.preventDefault();
    if (event.shiftKey && getPhotoProState().extendedTool === "marquee") {
      photoProActions.setMarqueeShape(
        getPhotoProState().marqueeShape === "rect" ? "ellipse" : "rect",
      );
    } else {
      selectTool("marquee");
    }
    return true;
  }
  if (key === "u" && !event.shiftKey) {
    event.preventDefault();
    selectTool("shape");
    return true;
  }
  if (key === "w" && !event.shiftKey) {
    event.preventDefault();
    selectTool("magic_wand");
    return true;
  }
  if (key === "v" && !event.shiftKey) {
    photoProActions.setExtendedTool(null);
    return true;
  }
  if (key === "x" && !event.shiftKey) {
    event.preventDefault();
    if (getPhotoProState().extendedTool === "mask") {
      photoProActions.toggleMaskMode();
    } else {
      photoProActions.swapFgBgColors();
    }
    return true;
  }
  if (event.key === "\\" && !event.shiftKey) {
    if (studio.selectedLayerId) {
      event.preventDefault();
      photoProActions.toggleLayerMaskRubylith(studio.selectedLayerId);
      return true;
    }
    return false;
  }
  if (key === "d" && !event.shiftKey) {
    event.preventDefault();
    photoProActions.resetFgBgColors();
    return true;
  }
  if (key === "escape") {
    const current = getPhotoProState();
    if (
      !current.draftPenPath &&
      !current.draftLasso &&
      !current.committedPenPath &&
      !current.committedLasso &&
      current.selection
    ) {
      photoProActions.clearSelection();
      return true;
    }
  }
  return false;
}

export interface PhotoLayerShortcutCallbacks {
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}

/**
 * Photoshop-standard layer shortcuts in Photo workspace:
 * - Ctrl/Cmd+J: duplicate selected layer
 * - Delete / Backspace: remove selected unlocked layer
 */
export function handlePhotoLayerShortcutKeyDown(
  event: Pick<
    ShortcutKeyboardEventLike,
    | "key"
    | "metaKey"
    | "ctrlKey"
    | "shiftKey"
    | "altKey"
    | "repeat"
    | "isComposing"
    | "keyCode"
    | "nativeEvent"
    | "defaultPrevented"
    | "target"
    | "preventDefault"
  >,
  studio: Pick<StudioStateController, "workspace" | "activeStudioMode" | "exportModalOpen">,
  selectedLayer: { readonly id: string; readonly locked: boolean } | null | undefined,
  callbacks: PhotoLayerShortcutCallbacks,
): boolean {
  if (event.defaultPrevented || event.repeat || isImeComposingKeyEvent(event)) return false;
  const effectiveMode = studio.activeStudioMode ?? studio.workspace;
  if (effectiveMode !== "photo") return false;
  if (isEditableKeyboardTarget(event.target)) return false;
  if (isStudioBlockingModalOpen(studio)) return false;
  if (!selectedLayer) return false;

  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();

  if (mod && !event.shiftKey && !event.altKey && key === "j") {
    event.preventDefault();
    callbacks.onDuplicate();
    return true;
  }

  if (
    !mod &&
    !event.shiftKey &&
    !event.altKey &&
    (event.key === "Delete" || event.key === "Backspace")
  ) {
    if (selectedLayer.locked) return false;
    event.preventDefault();
    callbacks.onDelete();
    return true;
  }

  return false;
}

export function PhotoToolBar({ studio }: PhotoToolBarProps) {
  const proState = usePhotoProState();
  const { activeTool, selectTool } = useEffectivePhotoTool(studio);
  const widthClass = studio.density === "compact" ? "w-[36px]" : "w-[44px]";

  // Register extended single-key shortcuts (B, J, S, M, R, L, P, U, V, X, D, Esc) in Photo workspace
  // Note: [ / ], Cmd/Ctrl+D, Cmd/Ctrl+Shift+I and active path Esc/Enter are handled centrally in PhotoViewport to avoid duplicate triggers.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      handlePhotoToolBarKeyDown(event, studio, selectTool);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectTool, studio]);

  const MarqueeIcon = proState.marqueeShape === "ellipse" ? CircleDashed : BoxSelect;
  const marqueeLabel = proState.marqueeShape === "ellipse" ? "楕円選択範囲" : "矩形選択範囲";

  const toolGroups: {
    id: ExtendedPhotoToolId;
    label: string;
    shortcut: string;
    hint: string;
    icon: typeof MousePointer2;
    group: number;
  }[] = [
    {
      id: "select",
      label: "選択",
      shortcut: "V",
      hint: "ドラッグ移動・8方向リサイズ・Shift縦横比固定・回転15°スナップ",
      icon: MousePointer2,
      group: 0,
    },
    {
      id: "marquee",
      label: marqueeLabel,
      shortcut: "R",
      hint: "再クリック/Shift+Rで矩形・楕円切替・Cmd/Ctrl+D解除・Cmd/Ctrl+Shift+I反転",
      icon: MarqueeIcon,
      group: 0,
    },
    {
      id: "lasso",
      label: "自由なげなわ",
      shortcut: "L",
      hint: "ドラッグで自由な輪郭を描いて選択範囲・切り抜きマスクを作成 (Shift+Lで多角形切替)",
      icon: Lasso,
      group: 0,
    },
    {
      id: "polygonal_lasso",
      label: "多角形なげなわ",
      shortcut: "Shift+L",
      hint: "頂点クリックで直線選択・始点クリック/ダブルクリック/Enterで確定・Escで取消",
      icon: Pentagon,
      group: 0,
    },
    {
      id: "magic_wand",
      label: "マジックワンド",
      shortcut: "W",
      hint: "写真をクリックして同色領域を自動選択・背景透過 (Escで選択ツールへ戻る)",
      icon: Wand2,
      group: 0,
    },
    {
      id: "crop",
      label: "クロップ",
      shortcut: "C",
      hint: "Enterで確定・Escでキャンセル",
      icon: Crop,
      group: 0,
    },
    {
      id: "healing",
      label: "スポット修復ブラシ",
      shortcut: "J",
      hint: "ドラッグでゴミ・シミを周囲の質感へ自然になじませて非破壊消去 ([ / ] でサイズ変更)",
      icon: Bandage,
      group: 1,
    },
    {
      id: "clone",
      label: "コピースタンプ",
      shortcut: "S",
      hint: "Alt+クリックで参照元を指定し、ドラッグで質感をソフト転写 ([ / ] でサイズ変更)",
      icon: Stamp,
      group: 1,
    },
    {
      id: "brush",
      label: "ブラシ",
      shortcut: "B",
      hint: "[ / ] キーでブラシサイズ即時変更 (Shift併用で大きく変更)",
      icon: Paintbrush,
      group: 1,
    },
    {
      id: "mask",
      label: "マスク塗り",
      shortcut: "M",
      hint: "[ / ] キーでサイズ変更・Xで白黒切替",
      icon: Contrast,
      group: 1,
    },
    {
      id: "eyedropper",
      label: "スポイト",
      shortcut: "I",
      hint: "クリックで実ピクセル色 (HEX/RGB) を採取",
      icon: Pipette,
      group: 1,
    },
    {
      id: "pen",
      label: "ペンツール",
      shortcut: "P",
      hint: "クリックでアンカー追加・ドラッグでベジェ制御ハンドル・始点クリック/Enterで閉曲線確定・Escで取消",
      icon: PenTool,
      group: 2,
    },
    {
      id: "text",
      label: "テキスト",
      shortcut: "T",
      hint: "キャンバスクリックでテキストレイヤーを配置",
      icon: Type,
      group: 2,
    },
    {
      id: "shape",
      label: "シェイプ",
      shortcut: "U",
      hint: "キャンバスクリックでシェイプレイヤーを配置",
      icon: Shapes,
      group: 2,
    },
    {
      id: "hand",
      label: "手のひら",
      shortcut: "H",
      hint: "ドラッグでパン移動 (Space長押しで一時パン)",
      icon: Hand,
      group: 3,
    },
    {
      id: "zoom",
      label: "ズーム",
      shortcut: "Z",
      hint: "クリック拡大・Alt+クリック縮小・ダブルクリックでFit",
      icon: Search,
      group: 3,
    },
  ];

  return (
    <aside
      aria-label="Photo ツールバー"
      className={`flex ${widthClass} shrink-0 flex-col items-center justify-between border-r border-[var(--border-default)] bg-[var(--bg-panel)] py-2`}
    >
      <div className="flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto">
        {toolGroups.map((tool, index) => {
          const Icon = tool.icon;
          const prevGroup = index > 0 ? toolGroups[index - 1].group : tool.group;
          const active = activeTool === tool.id || (tool.id === "select" && activeTool === "move");
          return (
            <div key={tool.id} className="flex flex-col items-center">
              {prevGroup !== tool.group && (
                <div className="my-1 h-[1px] w-5 bg-[var(--border-default)]" />
              )}
              <button
                type="button"
                data-photo-tool={tool.id}
                data-tool-shortcut={tool.shortcut}
                aria-label={`${tool.label} (${tool.shortcut})`}
                aria-pressed={active}
                title={`${tool.label} (${tool.shortcut}) — ${tool.hint}`}
                onClick={() => {
                  if (tool.id === "marquee" && activeTool === "marquee") {
                    photoProActions.setMarqueeShape(
                      proState.marqueeShape === "rect" ? "ellipse" : "rect",
                    );
                  } else {
                    selectTool(tool.id);
                  }
                }}
                className={`flex h-[28px] w-[28px] items-center justify-center rounded-[3px] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)] focus-visible:outline-offset-[-1px] ${
                  active
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" strokeWidth={1.65} />
              </button>
            </div>
          );
        })}
      </div>

      {/* Bottom Interactive FG / BG Color Swatches */}
      <div className="mb-1 flex flex-col items-center gap-1">
        <button
          type="button"
          onClick={() => photoProActions.swapFgBgColors()}
          aria-label="前景色と背景色を入れ替え (X)"
          title="前景色と背景色を入れ替え (X)"
          className="flex h-4 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
        >
          <ArrowLeftRight className="h-2.5 w-2.5" />
        </button>
        <div
          title={`前景色: ${proState.foregroundHex} / 背景色: ${proState.backgroundHex} (D で初期化)`}
          className="relative h-7 w-7 shrink-0"
        >
          <input
            type="color"
            aria-label="背景色"
            value={normalizeColorInputHex(proState.backgroundHex, "#141518")}
            onChange={(e) => photoProActions.setBackgroundHex(e.target.value)}
            className="absolute bottom-0 right-0 h-4 w-4 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
          />
          <input
            type="color"
            aria-label="前景色"
            value={normalizeColorInputHex(proState.foregroundHex, "#e6e8ec")}
            onChange={(e) => photoProActions.setForegroundHex(e.target.value)}
            className="absolute left-0 top-0 h-4 w-4 cursor-pointer rounded-[2px] border border-[var(--text-secondary)] bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
          />
        </div>
      </div>
    </aside>
  );
}
