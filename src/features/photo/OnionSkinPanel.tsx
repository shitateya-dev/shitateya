import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  Layers,
  Pause,
  PenTool,
  Play,
  Plus,
  Redo2,
  Repeat,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { InbetweenEvalPanel } from "./InbetweenEvalPanel";
import {
  isHoldFrameAtIndex,
  ONION_SKIN_COUNT_MAX,
  ONION_SKIN_COUNT_MIN,
  ONION_SKIN_PEN_WIDTH_MAX,
  ONION_SKIN_PEN_WIDTH_MIN,
  ONION_SKIN_STABILIZATION_MAX,
  ONION_SKIN_STABILIZATION_MIN,
  resolveCurrentDrawing,
  resolveCurrentFrameSlot,
  resolveOnionSkinNeighbors,
} from "./onionSkinEngine";
import {
  getOnionSkinState,
  onionSkinActions,
  resolveProjectOnionSkin,
  resolveProjectOnionSkinHistory,
  useOnionSkinState,
} from "./onionSkinStore";

export type OnionSkinPanelTab = "onion" | "inbetween";

/** Return #000000 or #ffffff, whichever gives higher WCAG contrast against a hex background. */
export function contrastTextForHex(hex: string): "#000000" | "#ffffff" {
  const m = hex.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return "#ffffff";
  const h =
    m[1].length === 3
      ? m[1]
          .split("")
          .map((c) => c + c)
          .join("")
      : m[1];
  const chan = (offset: number) => {
    const n = Number.parseInt(h.slice(offset, offset + 2), 16) / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * chan(0) + 0.7152 * chan(2) + 0.0722 * chan(4);
  const crBlack = (lum + 0.05) / 0.05;
  const crWhite = 1.05 / (lum + 0.05);
  return crBlack >= crWhite ? "#000000" : "#ffffff";
}

export interface OnionSkinPanelProps {
  readonly projectId: string | null;
  readonly disabled?: boolean;
  readonly initialTab?: OnionSkinPanelTab;
}

const BEFORE_COLOR_PRESETS = [
  { label: "青", hex: "#3B82F6" },
  { label: "シアン", hex: "#06B6D4" },
  { label: "紫", hex: "#8B5CF6" },
] as const;

const AFTER_COLOR_PRESETS = [
  { label: "緑", hex: "#22C55E" },
  { label: "橙", hex: "#F97316" },
  { label: "桃", hex: "#EC4899" },
] as const;

const INK_COLOR_PRESETS = [
  { label: "墨黒", hex: "#111827" },
  { label: "青鉛筆", hex: "#1D4ED8" },
  { label: "赤鉛筆", hex: "#DC2626" },
  { label: "緑修正", hex: "#047857" },
] as const;

/**
 * オニオンスキン・止め区間スキップ・前後の絵めくり・筆圧ペン＆手ブレ補正・
 * 元の絵／修正後の切替比較を操作する Photo Studio 右インスペクタパネル（Issue #494）。
 */
export function OnionSkinPanel({
  projectId,
  disabled = false,
  initialTab = "onion",
}: OnionSkinPanelProps) {
  const [activeTab, setActiveTab] = useState<OnionSkinPanelTab>(initialTab);
  const storeState = useOnionSkinState();
  const projectState = resolveProjectOnionSkin(storeState, projectId);
  const history = resolveProjectOnionSkinHistory(storeState, projectId);
  const currentSlot = resolveCurrentFrameSlot(projectState);
  const currentDrawing = resolveCurrentDrawing(projectState);
  const sliderDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: cancelSliderDrag } = sliderDrafts;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const displayBeforeCount = sliderDrafts.getValue(
    "onion.beforeCount",
    projectState.config.beforeCount,
  );
  const displayAfterCount = sliderDrafts.getValue(
    "onion.afterCount",
    projectState.config.afterCount,
  );
  const displayStartOpacity = sliderDrafts.getValue(
    "onion.startOpacity",
    Math.round(projectState.config.startOpacity * 100),
  );
  const displayPenWidth = sliderDrafts.getValue("onion.penWidth", projectState.pen.baseWidthPx);
  const displayStabilization = sliderDrafts.getValue(
    "onion.stabilization",
    projectState.pen.stabilization,
  );

  // 無効化・案件切替・タブ切替・アンマウント時は未確定スライダードラッグを破棄する
  const prevProjectIdRef = useRef(projectId);
  useEffect(() => {
    const projectChanged = prevProjectIdRef.current !== projectId;
    prevProjectIdRef.current = projectId;
    if (projectChanged || disabled || activeTab !== "onion") {
      cancelSliderDrag();
    }
  }, [activeTab, cancelSliderDrag, disabled, projectId]);

  useEffect(() => {
    return () => {
      cancelSliderDrag();
    };
  }, [cancelSliderDrag]);

  const neighbors = useMemo(
    () =>
      resolveOnionSkinNeighbors(
        projectState.frames,
        projectState.currentFrameIndex,
        projectState.config,
      ),
    [projectState.frames, projectState.currentFrameIndex, projectState.config],
  );

  const neighborByFrameIndex = useMemo(() => {
    const map = new Map<number, (typeof neighbors)[number]>();
    for (const n of neighbors) {
      map.set(n.frameIndex, n);
    }
    return map;
  }, [neighbors]);

  const beforeNeighbors = neighbors.filter((n) => n.direction === "before");
  const afterNeighbors = neighbors.filter((n) => n.direction === "after");

  // 自動前後フリップ確認（前 → 現在 → 次 → 現在 を往復）
  useEffect(() => {
    if (!storeState.flipLoopActive || !getOnionSkinState().flipLoopActive) return;
    if (disabled || activeTab !== "onion") {
      onionSkinActions.setFlipLoopActive(false);
      return;
    }
    const anchorProject = resolveProjectOnionSkin(getOnionSkinState(), projectId);
    const baseIndex = anchorProject.currentFrameIndex;
    const anchorNeighbors = resolveOnionSkinNeighbors(anchorProject.frames, baseIndex, {
      ...anchorProject.config,
      enabled: true,
    });
    const prevNeighbor = anchorNeighbors.find((n) => n.direction === "before");
    const nextNeighbor = anchorNeighbors.find((n) => n.direction === "after");
    const sequence: number[] = [];
    if (prevNeighbor) sequence.push(prevNeighbor.frameIndex);
    sequence.push(baseIndex);
    if (nextNeighbor) sequence.push(nextNeighbor.frameIndex);
    if (sequence.length <= 1) {
      onionSkinActions.setFlipLoopActive(false);
      return;
    }

    let step = 0;
    const timer = window.setInterval(() => {
      step = (step + 1) % sequence.length;
      onionSkinActions.setCurrentFrameIndex(sequence[step], projectId);
    }, 340);

    return () => {
      window.clearInterval(timer);
      onionSkinActions.setCurrentFrameIndex(baseIndex, projectId);
      onionSkinActions.setFlipLoopActive(false);
    };
  }, [storeState.flipLoopActive, disabled, activeTab, projectId]);

  const strokeCount = currentDrawing?.strokes.length ?? 0;
  const baseStrokeCount = currentDrawing?.baseStrokes.length ?? 0;

  return (
    <div
      data-testid="onion-skin-panel"
      className="flex min-w-0 flex-col gap-2.5 bg-[var(--bg-panel)] px-2.5 py-2 text-[11px] text-[var(--text-primary)]"
    >
      {/* 作画・透過（#494） / 中割り評価（#502）タブ切替 */}
      <div
        role="tablist"
        aria-label="作画・中割り評価モード"
        className="grid grid-cols-2 gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "onion"}
          data-testid="onion-skin-tab-onion"
          onClick={() => {
            if (activeTab !== "onion") setActiveTab("onion");
          }}
          className={`rounded-[2px] border px-1.5 py-1 text-[10px] font-semibold transition-colors ${
            activeTab === "onion"
              ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
              : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          透過・作画
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "inbetween"}
          data-testid="onion-skin-tab-inbetween"
          onClick={() => {
            if (activeTab !== "inbetween") setActiveTab("inbetween");
          }}
          className={`rounded-[2px] border px-1.5 py-1 text-[10px] font-semibold transition-colors ${
            activeTab === "inbetween"
              ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
              : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          中割り評価
        </button>
      </div>

      {activeTab === "inbetween" ? (
        <div className="-mx-2.5 -mb-2">
          <InbetweenEvalPanel projectId={projectId} disabled={disabled} />
        </div>
      ) : (
        <>
          {/* 書き出し非混入の安心表示 + サンプル読込 */}
          <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
            <div
              data-testid="onion-skin-export-safe-notice"
              className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              <span className="min-w-0 leading-snug">
                プレビュー専用表示（書き出し時は前後の参照絵を自動除外）
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="onion-skin-enabled-toggle"
                disabled={disabled}
                onClick={() => onionSkinActions.toggleEnabled(projectId)}
                className={`flex min-w-[110px] flex-1 items-center justify-center gap-1 rounded-[3px] border px-2 py-1 text-[10.5px] font-medium transition-colors ${
                  projectState.config.enabled
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
              >
                {projectState.config.enabled ? (
                  <Eye className="h-3 w-3 shrink-0" />
                ) : (
                  <EyeOff className="h-3 w-3 shrink-0" />
                )}
                <span>{projectState.config.enabled ? "透過表示 ON" : "透過表示 OFF"}</span>
              </button>
              <button
                type="button"
                data-testid="onion-skin-load-sample-btn"
                disabled={disabled}
                onClick={() => onionSkinActions.loadTurnaroundSample(projectId)}
                title="振り返る人物の 3 姿勢（絵 A・B・C）と止め区間（6 コマ）を読み込みます"
                className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Sparkles className="h-3 w-3 shrink-0" />
                <span>作画サンプル</span>
              </button>
            </div>
          </div>

          {/* 連番コマ列＆クイック絵めくり */}
          <div className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="flex min-w-0 items-center gap-1 text-[10.5px] font-semibold text-[var(--text-secondary)]">
                <Layers className="h-3 w-3 shrink-0" />
                <span>
                  コマ {projectState.currentFrameIndex + 1}/{projectState.frames.length}・
                  {currentDrawing?.label ?? currentSlot?.drawingId ?? "—"}
                </span>
              </span>
              <div className="flex items-center gap-1 text-[10px]">
                {beforeNeighbors[0] && (
                  <span
                    data-testid="onion-skin-before-indicator"
                    className="rounded-[2px] px-1 py-0.5 font-mono"
                    style={{
                      backgroundColor: projectState.config.beforeColor,
                      color: contrastTextForHex(projectState.config.beforeColor),
                    }}
                  >
                    前:
                    {projectState.drawings[beforeNeighbors[0].drawingId]?.label ??
                      beforeNeighbors[0].drawingId}
                  </span>
                )}
                {afterNeighbors[0] && (
                  <span
                    data-testid="onion-skin-after-indicator"
                    className="rounded-[2px] px-1 py-0.5 font-mono"
                    style={{
                      backgroundColor: projectState.config.afterColor,
                      color: contrastTextForHex(projectState.config.afterColor),
                    }}
                  >
                    次:
                    {projectState.drawings[afterNeighbors[0].drawingId]?.label ??
                      afterNeighbors[0].drawingId}
                  </span>
                )}
              </div>
            </div>

            {/* 絵めくりバー */}
            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                data-testid="onion-skin-prev-drawing-btn"
                disabled={disabled}
                onClick={() => onionSkinActions.stepDistinctDrawing("before", projectId)}
                title="前の異なる絵へめくる（ショートカット: [）"
                className="flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <ChevronLeft className="h-3 w-3 shrink-0" />
                <span>前の絵</span>
              </button>
              <button
                type="button"
                data-testid="onion-skin-flip-loop-btn"
                disabled={disabled}
                onClick={() => onionSkinActions.toggleFlipLoopActive()}
                title="前後の絵を自動で素早く往復して輪郭の揺れを確認"
                className={`flex items-center justify-center gap-0.5 rounded-[3px] border px-1.5 py-1 text-[10px] transition-colors ${
                  storeState.flipLoopActive
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
              >
                {storeState.flipLoopActive ? (
                  <Pause className="h-3 w-3 shrink-0" />
                ) : (
                  <Play className="h-3 w-3 shrink-0" />
                )}
                <span className="whitespace-nowrap">フリップ</span>
              </button>
              <button
                type="button"
                data-testid="onion-skin-next-drawing-btn"
                disabled={disabled}
                onClick={() => onionSkinActions.stepDistinctDrawing("after", projectId)}
                title="次の異なる絵へめくる（ショートカット: ]）"
                className="flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <span>次の絵</span>
                <ChevronRight className="h-3 w-3 shrink-0" />
              </button>
            </div>

            {/* コマセル一覧 */}
            <div data-testid="onion-skin-frame-strip" className="grid grid-cols-3 gap-1 pt-0.5">
              {projectState.frames.map((frame, idx) => {
                const isCurrent = idx === projectState.currentFrameIndex;
                const isHold = isHoldFrameAtIndex(projectState.frames, idx);
                const neighbor = neighborByFrameIndex.get(idx);
                const drawing = projectState.drawings[frame.drawingId];
                return (
                  <button
                    key={frame.frameId}
                    type="button"
                    data-testid={`onion-skin-frame-btn-${idx}`}
                    disabled={disabled}
                    onClick={() => {
                      if (disabled || idx === projectState.currentFrameIndex) return;
                      onionSkinActions.setCurrentFrameIndex(idx, projectId);
                    }}
                    className={`flex min-w-0 items-center justify-between gap-1 rounded-[3px] border px-1.5 py-1 text-left text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      isCurrent
                        ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] font-semibold text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span className="truncate font-mono text-[10px]">
                      F{idx + 1} {(drawing?.label ?? frame.drawingId).replace(/\s+/g, "")}
                      {isHold ? "止" : ""}
                    </span>
                    {neighbor && (
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{
                          backgroundColor: neighbor.tintHex,
                          opacity: Math.max(0.35, neighbor.opacity),
                        }}
                        title={
                          neighbor.direction === "before"
                            ? `前 ${neighbor.distance} 枚目`
                            : `次 ${neighbor.distance} 枚目`
                        }
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {/* コマ追加操作 */}
            <div className="grid grid-cols-2 gap-1 pt-0.5">
              <button
                type="button"
                data-testid="onion-skin-add-drawing-btn"
                disabled={disabled}
                onClick={() => onionSkinActions.insertNewDrawingAfterCurrent(undefined, projectId)}
                className="flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Plus className="h-3 w-3 shrink-0" />
                <span>新しい絵を追加</span>
              </button>
              <button
                type="button"
                data-testid="onion-skin-add-hold-btn"
                disabled={disabled}
                onClick={() => onionSkinActions.insertHoldFrameAfterCurrent(projectId)}
                className="flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Repeat className="h-3 w-3 shrink-0" />
                <span>止めコマ追加</span>
              </button>
            </div>

            {/* タイムシート整理操作（複製・並替・削除） */}
            <div data-testid="onion-skin-frame-ops-bar" className="grid grid-cols-4 gap-1 pt-0.5">
              <button
                type="button"
                data-testid="onion-skin-duplicate-frame-btn"
                disabled={disabled}
                title="現在の絵の線画を引き継いで独立した新コマを直後へ複製"
                onClick={() => onionSkinActions.duplicateCurrentDrawingAfterCurrent(projectId)}
                className="flex min-w-0 items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Copy className="h-2.5 w-2.5 shrink-0" />
                <span className="whitespace-nowrap">複製</span>
              </button>
              <button
                type="button"
                data-testid="onion-skin-move-prev-btn"
                disabled={disabled || projectState.currentFrameIndex <= 0}
                title="現在のコマを 1 つ前へ移動"
                onClick={() => onionSkinActions.moveCurrentFrame("prev", projectId)}
                className="flex min-w-0 items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <ArrowLeft className="h-2.5 w-2.5 shrink-0" />
                <span className="whitespace-nowrap">前へ</span>
              </button>
              <button
                type="button"
                data-testid="onion-skin-move-next-btn"
                disabled={
                  disabled || projectState.currentFrameIndex >= projectState.frames.length - 1
                }
                title="現在のコマを 1 つ後ろへ移動"
                onClick={() => onionSkinActions.moveCurrentFrame("next", projectId)}
                className="flex min-w-0 items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <span className="whitespace-nowrap">後へ</span>
                <ArrowRight className="h-2.5 w-2.5 shrink-0" />
              </button>
              <button
                type="button"
                data-testid="onion-skin-delete-frame-btn"
                disabled={disabled || projectState.frames.length <= 1}
                title={
                  projectState.frames.length <= 1
                    ? "最後の 1 コマは削除できません"
                    : "現在選択中のコマを削除（元に戻すで復元可能）"
                }
                onClick={() => onionSkinActions.deleteCurrentFrame(projectId)}
                className="flex min-w-0 items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--btn-danger-fg)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Trash2 className="h-2.5 w-2.5 shrink-0" />
                <span className="whitespace-nowrap">削除</span>
              </button>
            </div>
          </div>

          {/* 透過設定（止め区間スキップ・枚数・色・濃さ） */}
          <div className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
            <label className="flex cursor-pointer items-center justify-between gap-2 text-[10.5px] text-[var(--text-primary)]">
              <span>同じ絵の止め区間を飛ばす</span>
              <input
                type="checkbox"
                data-testid="onion-skin-skip-holds-toggle"
                checked={projectState.config.skipHoldFrames}
                disabled={disabled}
                onChange={(e) =>
                  onionSkinActions.updateConfig({ skipHoldFrames: e.target.checked }, projectId)
                }
                className="accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span className="flex justify-between">
                  <span>前の枚数</span>
                  <span className="font-mono tabular-nums">{displayBeforeCount}枚</span>
                </span>
                <input
                  type="range"
                  data-testid="onion-skin-before-count-slider"
                  min={ONION_SKIN_COUNT_MIN}
                  max={ONION_SKIN_COUNT_MAX}
                  step={1}
                  value={displayBeforeCount}
                  disabled={disabled}
                  {...sliderDrafts.bindRange(
                    "onion.beforeCount",
                    projectState.config.beforeCount,
                    undefined,
                    (val) => {
                      if (disabledRef.current) return;
                      onionSkinActions.updateConfig({ beforeCount: val }, projectId);
                    },
                  )}
                  className="w-full accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                <span className="flex justify-between">
                  <span>次の枚数</span>
                  <span className="font-mono tabular-nums">{displayAfterCount}枚</span>
                </span>
                <input
                  type="range"
                  data-testid="onion-skin-after-count-slider"
                  min={ONION_SKIN_COUNT_MIN}
                  max={ONION_SKIN_COUNT_MAX}
                  step={1}
                  value={displayAfterCount}
                  disabled={disabled}
                  {...sliderDrafts.bindRange(
                    "onion.afterCount",
                    projectState.config.afterCount,
                    undefined,
                    (val) => {
                      if (disabledRef.current) return;
                      onionSkinActions.updateConfig({ afterCount: val }, projectId);
                    },
                  )}
                  className="w-full accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                />
              </label>
            </div>

            <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
              <span className="flex justify-between">
                <span>開始不透明度</span>
                <span className="font-mono tabular-nums">{displayStartOpacity}%</span>
              </span>
              <input
                type="range"
                data-testid="onion-skin-opacity-slider"
                min={10}
                max={85}
                step={5}
                value={displayStartOpacity}
                disabled={disabled}
                {...sliderDrafts.bindRange(
                  "onion.startOpacity",
                  Math.round(projectState.config.startOpacity * 100),
                  undefined,
                  (val) => {
                    if (disabledRef.current) return;
                    onionSkinActions.updateConfig({ startOpacity: val / 100 }, projectId);
                  },
                )}
                className="w-full accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>

            {/* 前後の透過色選択 */}
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <div className="flex flex-col gap-1">
                <span className="text-[10px] text-[var(--text-secondary)]">前の絵の色</span>
                <div className="flex flex-wrap items-center gap-1">
                  {BEFORE_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.hex}
                      type="button"
                      disabled={disabled}
                      title={`前の絵: ${preset.label}`}
                      onClick={() => {
                        if (
                          disabled ||
                          projectState.config.beforeColor.toLowerCase() === preset.hex.toLowerCase()
                        ) {
                          return;
                        }
                        onionSkinActions.updateConfig({ beforeColor: preset.hex }, projectId);
                      }}
                      className={`h-4 w-4 rounded-[2px] border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100 ${
                        projectState.config.beforeColor.toLowerCase() === preset.hex.toLowerCase()
                          ? "border-[var(--text-primary)] ring-1 ring-[var(--accent-focus)]"
                          : "border-[var(--border-default)]"
                      }`}
                      style={{ backgroundColor: preset.hex }}
                    />
                  ))}
                  <input
                    type="color"
                    aria-label="前の絵のカスタム色"
                    value={projectState.config.beforeColor}
                    disabled={disabled}
                    onChange={(e) => {
                      if (
                        disabled ||
                        projectState.config.beforeColor.toLowerCase() ===
                          e.target.value.toLowerCase()
                      ) {
                        return;
                      }
                      onionSkinActions.updateConfig({ beforeColor: e.target.value }, projectId);
                    }}
                    className="h-4 w-5 cursor-pointer border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-100"
                  />
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[10px] text-[var(--text-secondary)]">次の絵の色</span>
                <div className="flex flex-wrap items-center gap-1">
                  {AFTER_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.hex}
                      type="button"
                      disabled={disabled}
                      title={`次の絵: ${preset.label}`}
                      onClick={() => {
                        if (
                          disabled ||
                          projectState.config.afterColor.toLowerCase() === preset.hex.toLowerCase()
                        ) {
                          return;
                        }
                        onionSkinActions.updateConfig({ afterColor: preset.hex }, projectId);
                      }}
                      className={`h-4 w-4 rounded-[2px] border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100 ${
                        projectState.config.afterColor.toLowerCase() === preset.hex.toLowerCase()
                          ? "border-[var(--text-primary)] ring-1 ring-[var(--accent-focus)]"
                          : "border-[var(--border-default)]"
                      }`}
                      style={{ backgroundColor: preset.hex }}
                    />
                  ))}
                  <input
                    type="color"
                    aria-label="次の絵のカスタム色"
                    value={projectState.config.afterColor}
                    disabled={disabled}
                    onChange={(e) => {
                      if (
                        disabled ||
                        projectState.config.afterColor.toLowerCase() ===
                          e.target.value.toLowerCase()
                      ) {
                        return;
                      }
                      onionSkinActions.updateConfig({ afterColor: e.target.value }, projectId);
                    }}
                    className="h-4 w-5 cursor-pointer border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-100"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* 筆圧ペン・手ブレ補正・元の絵との比較 */}
          <div className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
            <button
              type="button"
              data-testid="onion-skin-pen-toggle-btn"
              disabled={disabled}
              onClick={() => onionSkinActions.togglePenDrawActive()}
              className={`flex items-center justify-center gap-1.5 rounded-[3px] border px-2 py-1.5 text-[10.5px] font-semibold transition-colors ${
                storeState.penDrawActive
                  ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
            >
              <PenTool className="h-3.5 w-3.5 shrink-0" />
              <span>
                {storeState.penDrawActive
                  ? `作画ペン終了（${currentDrawing?.label ?? "現在の絵"}へ描き込み中）`
                  : `${currentDrawing?.label ?? "現在の絵"}に筆圧ペンで描く`}
              </span>
            </button>

            <div className="text-[10px] text-[var(--text-muted)]">
              描き込み先:{" "}
              <strong className="text-[var(--text-secondary)]">
                {currentDrawing?.label ?? "—"}
              </strong>{" "}
              のみ（前後の参照絵は変更されません）
            </div>

            {/* ペン / 消しゴム + インク色 */}
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="onion-skin-tool-pen-btn"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled || projectState.pen.tool === "pen") return;
                    onionSkinActions.updatePenSettings({ tool: "pen" }, projectId);
                  }}
                  className={`flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    projectState.pen.tool === "pen"
                      ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  <PenTool className="h-3 w-3 shrink-0" />
                  <span>ペン</span>
                </button>
                <button
                  type="button"
                  data-testid="onion-skin-tool-eraser-btn"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled || projectState.pen.tool === "eraser") return;
                    onionSkinActions.updatePenSettings({ tool: "eraser" }, projectId);
                  }}
                  className={`flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    projectState.pen.tool === "eraser"
                      ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  <Eraser className="h-3 w-3 shrink-0" />
                  <span>消しゴム</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {INK_COLOR_PRESETS.map((ink) => (
                  <button
                    key={ink.hex}
                    type="button"
                    disabled={disabled}
                    title={ink.label}
                    onClick={() => {
                      if (
                        disabled ||
                        (projectState.pen.colorHex.toLowerCase() === ink.hex.toLowerCase() &&
                          projectState.pen.tool === "pen")
                      ) {
                        return;
                      }
                      onionSkinActions.updatePenSettings(
                        { colorHex: ink.hex, tool: "pen" },
                        projectId,
                      );
                    }}
                    className={`h-4 w-4 rounded-full border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100 ${
                      projectState.pen.colorHex.toLowerCase() === ink.hex.toLowerCase()
                        ? "border-[var(--text-primary)] ring-1 ring-[var(--accent-focus)]"
                        : "border-[var(--border-default)]"
                    }`}
                    style={{ backgroundColor: ink.hex }}
                  />
                ))}
              </div>
            </div>

            {/* 線幅 & 手ブレ補正 */}
            <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
              <span className="flex justify-between">
                <span>ペン線幅</span>
                <span className="font-mono tabular-nums">{displayPenWidth}px</span>
              </span>
              <input
                type="range"
                data-testid="onion-skin-pen-width-slider"
                min={ONION_SKIN_PEN_WIDTH_MIN}
                max={ONION_SKIN_PEN_WIDTH_MAX}
                step={1}
                value={displayPenWidth}
                disabled={disabled}
                {...sliderDrafts.bindRange(
                  "onion.penWidth",
                  projectState.pen.baseWidthPx,
                  undefined,
                  (val) => {
                    if (disabledRef.current) return;
                    onionSkinActions.updatePenSettings({ baseWidthPx: val }, projectId);
                  },
                )}
                className="w-full accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>

            <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
              <span className="flex justify-between">
                <span>手ブレ補正（線補正）</span>
                <span className="font-mono tabular-nums">{displayStabilization}%</span>
              </span>
              <input
                type="range"
                data-testid="onion-skin-stabilization-slider"
                min={ONION_SKIN_STABILIZATION_MIN}
                max={ONION_SKIN_STABILIZATION_MAX}
                step={5}
                value={displayStabilization}
                disabled={disabled}
                {...sliderDrafts.bindRange(
                  "onion.stabilization",
                  projectState.pen.stabilization,
                  undefined,
                  (val) => {
                    if (disabledRef.current) return;
                    onionSkinActions.updatePenSettings({ stabilization: val }, projectId);
                  },
                )}
                className="w-full accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
              <span>筆圧で線幅を変える</span>
              <input
                type="checkbox"
                data-testid="onion-skin-pressure-toggle"
                checked={projectState.pen.pressureSensitivity}
                disabled={disabled}
                onChange={(e) =>
                  onionSkinActions.updatePenSettings(
                    { pressureSensitivity: e.target.checked },
                    projectId,
                  )
                }
                className="accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>

            {/* 元の絵 / 修正後 切替比較 */}
            <button
              type="button"
              data-testid="onion-skin-compare-original-btn"
              disabled={disabled}
              onClick={() => onionSkinActions.toggleShowOriginalComparison(projectId)}
              className={`flex items-center justify-between gap-1.5 rounded-[3px] border px-2 py-1 text-[10px] font-medium transition-colors ${
                projectState.showOriginalComparison
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
            >
              <span>
                {projectState.showOriginalComparison
                  ? "元の絵を表示中（クリックで修正後へ）"
                  : "元の絵 / 修正後を切り替え比較"}
              </span>
              <span className="shrink-0 font-mono text-[10px] tabular-nums">
                元{baseStrokeCount}/追{strokeCount}
              </span>
            </button>

            {/* Undo / Redo / クリア */}
            <div className="grid grid-cols-3 gap-1 pt-0.5">
              <button
                type="button"
                data-testid="onion-skin-undo-btn"
                disabled={disabled || history.past.length === 0}
                onClick={() => onionSkinActions.undo(projectId)}
                className="flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-3 w-3" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="onion-skin-redo-btn"
                disabled={disabled || history.future.length === 0}
                onClick={() => onionSkinActions.redo(projectId)}
                className="flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-3 w-3" />
                <span>やり直す</span>
              </button>
              <button
                type="button"
                data-testid="onion-skin-clear-strokes-btn"
                disabled={disabled || strokeCount === 0}
                onClick={() => onionSkinActions.clearCurrentDrawingStrokes(projectId)}
                className="flex items-center justify-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Trash2 className="h-3 w-3" />
                <span>修正消去</span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
