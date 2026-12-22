import {
  Check,
  Columns2,
  Contrast,
  Copy,
  Crosshair,
  Eye,
  Maximize2,
  Paintbrush,
  Plus,
  RotateCcw,
  Rows2,
  Ruler,
  Scissors,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type { ShapeKindDto, TextAlignDto } from "../../generated/bindings";
import { AlignDistributePopover } from "./AlignDistributePopover";
import { CanvasSizeModal } from "./CanvasSizeModal";
import { getActiveDraftCrop, setActiveDraftCrop } from "./cropGeometry";
import {
  photoCompareEyedropperActions,
  usePhotoCompareEyedropperState,
} from "./photoCompareEyedropperStore";
import {
  executeAddShapeLayer,
  executeAddTextLayer,
  executeSetLayerTransform,
} from "./photoLayerCommands";
import { DEFAULT_LAYER_MASK_DISPLAY_STATE } from "./photoLayerMaskEngine";
import {
  type ExtendedPhotoToolId,
  isDefaultMagicWandConfig,
  photoProActions,
  resolveEffectiveLayerTransform,
  resolveProjectMagicWand,
  useEffectivePhotoProject,
  useEffectivePhotoTool,
  usePhotoProState,
} from "./photoProStore";
import {
  createResetLayerTransform,
  executeClearSelection,
  executeInvertSelection,
  isDefaultLayerTransform,
  useSelectionInverted,
} from "./photoTransformHandles";
import {
  cycleSplitCompareMode,
  getSplitCompareModeMeta,
  type SplitCompareMode,
} from "./toneBalanceEyedropper";

export interface PhotoOptionBarProps {
  studio: StudioStateController;
  initialGuidesPopoverOpen?: boolean;
  initialCanvasSizeModalOpen?: boolean;
}

const CROP_RATIOS: { label: string; ratio: number | null }[] = [
  { label: "自由", ratio: null },
  { label: "1:1", ratio: 1 },
  { label: "4:5", ratio: 4 / 5 },
  { label: "16:9", ratio: 16 / 9 },
  { label: "9:16", ratio: 9 / 16 },
];

const SHAPE_KIND_OPTIONS: readonly { id: ShapeKindDto; label: string }[] = [
  { id: "rectangle", label: "矩形" },
  { id: "ellipse", label: "楕円" },
  { id: "rounded_rect", label: "角丸" },
  { id: "line", label: "直線" },
];

const TEXT_ALIGN_OPTIONS: readonly { id: TextAlignDto; label: string }[] = [
  { id: "left", label: "左" },
  { id: "center", label: "中" },
  { id: "right", label: "右" },
];

export function formatPhotoOptionBarToolTitle(tool: ExtendedPhotoToolId): string {
  switch (tool) {
    case "crop":
      return "クロップ (C)";
    case "marquee":
      return "選択範囲 (R)";
    case "lasso":
      return "自由なげなわ (L)";
    case "polygonal_lasso":
      return "多角形なげなわ (Shift+L)";
    case "magic_wand":
      return "マジックワンド (W)";
    case "healing":
      return "スポット修復ブラシ (J)";
    case "clone":
      return "コピースタンプ (S)";
    case "brush":
      return "ブラシ (B)";
    case "mask":
      return "マスク塗り (M)";
    case "eyedropper":
      return "スポイト (I)";
    case "pen":
      return "ペンツール (P)";
    case "text":
      return "テキスト (T)";
    case "shape":
      return "シェイプ (U)";
    case "hand":
      return "手のひら (H)";
    case "zoom":
      return "ズーム (Z)";
    case "move":
      return "移動 (V)";
    default:
      return "選択 (V)";
  }
}

export function formatPhotoStatusBarToolLabel(tool: ExtendedPhotoToolId): string {
  switch (tool) {
    case "crop":
      return "クロップ";
    case "marquee":
      return "選択範囲";
    case "lasso":
      return "自由なげなわ";
    case "polygonal_lasso":
      return "多角形なげなわ";
    case "magic_wand":
      return "マジックワンド";
    case "healing":
      return "スポット修復";
    case "clone":
      return "コピースタンプ";
    case "brush":
      return "ブラシ";
    case "mask":
      return "マスク塗り";
    case "eyedropper":
      return "スポイト";
    case "pen":
      return "ペン";
    case "text":
      return "テキスト";
    case "shape":
      return "シェイプ";
    case "hand":
      return "手のひら";
    case "zoom":
      return "ズーム";
    case "move":
      return "移動";
    default:
      return "選択";
  }
}

export function PhotoOptionBar({
  studio,
  initialGuidesPopoverOpen = false,
  initialCanvasSizeModalOpen = false,
}: PhotoOptionBarProps) {
  const proState = usePhotoProState();
  const compareEyedropperState = usePhotoCompareEyedropperState();
  const { activeTool, selectTool } = useEffectivePhotoTool(studio);
  const [copiedHex, setCopiedHex] = useState(false);
  const [canvasSizeOpen, setCanvasSizeOpen] = useState(initialCanvasSizeModalOpen);

  const effectiveSplitMode: SplitCompareMode =
    compareEyedropperState.splitMode !== "off"
      ? compareEyedropperState.splitMode
      : studio.compareBefore
        ? "vertical"
        : "off";
  const splitModeMeta = getSplitCompareModeMeta(effectiveSplitMode);
  const isSplitCompareActive = effectiveSplitMode !== "off";

  const handleCycleSplitCompareMode = () => {
    const nextMode = cycleSplitCompareMode(effectiveSplitMode);
    photoCompareEyedropperActions.setSplitMode(nextMode);
    studio.setCompareBefore(nextMode !== "off");
  };

  const project = useEffectivePhotoProject(studio.project, proState);
  const isSelectionInverted = useSelectionInverted(Boolean(proState.selection));
  const selectedLayer = useMemo(() => {
    if (!project || project.layers.length === 0) return null;
    if (studio.selectedLayerId) {
      const found = project.layers.find((layer) => layer.id === studio.selectedLayerId);
      if (found) return found;
    }
    return project.layers[project.layers.length - 1] ?? null;
  }, [project, studio.selectedLayerId]);
  const selectedTransform = selectedLayer
    ? resolveEffectiveLayerTransform(selectedLayer, proState)
    : null;
  const isTransformDefault = selectedTransform ? isDefaultLayerTransform(selectedTransform) : true;
  const activeMagicWand = useMemo(
    () => resolveProjectMagicWand(proState, project?.id ?? null),
    [proState, project?.id],
  );
  const magicWandHasNonDefault = !isDefaultMagicWandConfig(activeMagicWand);

  const applyRatioCrop = (ratio: number | null) => {
    if (!project) return;
    const cw = project.canvas.width;
    const ch = project.canvas.height;
    let nextCrop: { x: number; y: number; width: number; height: number; rotationDeg: number };
    if (!ratio) {
      nextCrop = {
        x: Math.round(cw * 0.08),
        y: Math.round(ch * 0.08),
        width: Math.round(cw * 0.84),
        height: Math.round(ch * 0.84),
        rotationDeg: 0,
      };
    } else {
      let w = cw;
      let h = Math.round(cw / ratio);
      if (h > ch) {
        h = ch;
        w = Math.round(ch * ratio);
      }
      const x = Math.round((cw - w) / 2);
      const y = Math.round((ch - h) / 2);
      nextCrop = { x, y, width: w, height: h, rotationDeg: 0 };
    }
    setActiveDraftCrop(nextCrop);
    void studio.applyCrop(nextCrop);
  };

  const handleCopySampledHex = () => {
    const hex = proState.sampledColor?.hex;
    if (!hex) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(hex).catch(() => {});
    }
    setCopiedHex(true);
    setTimeout(() => setCopiedHex(false), 1200);
  };

  const handleApplySampledToBrush = () => {
    const hex = proState.sampledColor?.hex;
    if (!hex) return;
    photoProActions.setForegroundHex(hex);
  };

  return (
    <div
      data-testid="photo-option-bar"
      className="flex h-[30px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] text-[var(--text-secondary)]"
    >
      <div className="flex min-w-0 items-center gap-2 overflow-x-auto whitespace-nowrap">
        <span
          data-testid="photo-option-bar-tool-title"
          data-active-tool={activeTool}
          className="shrink-0 font-semibold text-[var(--text-primary)]"
        >
          {formatPhotoOptionBarToolTitle(activeTool)}
        </span>

        <span className="h-3.5 w-[1px] shrink-0 bg-[var(--border-default)]" />

        {activeTool === "crop" ? (
          <div className="flex items-center gap-1">
            {CROP_RATIOS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => applyRatioCrop(preset.ratio)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                {preset.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                const liveDraft = getActiveDraftCrop();
                if (liveDraft) {
                  void studio.applyCrop(liveDraft);
                  setActiveDraftCrop(null);
                } else if (project && !project.crop) {
                  applyRatioCrop(null);
                }
                selectTool("select");
              }}
              className="ml-1 flex items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 py-0.5 font-medium text-[var(--accent-on-solid)]"
            >
              <Check className="h-3 w-3" />
              確定
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveDraftCrop(null);
                selectTool("select");
              }}
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
              キャンセル
            </button>
            {project?.crop && (
              <button
                type="button"
                onClick={() => {
                  setActiveDraftCrop(null);
                  void studio.applyCrop(null);
                }}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
                解除
              </button>
            )}
          </div>
        ) : activeTool === "eyedropper" ? (
          <div data-testid="eyedropper-option-controls" className="flex items-center gap-2">
            {proState.sampledColor ? (
              <>
                <span
                  role="img"
                  aria-label="採取カラーチップ"
                  className="inline-block h-4 w-4 shrink-0 rounded-[2px] border border-[var(--text-secondary)]"
                  style={{ backgroundColor: proState.sampledColor.hex }}
                />
                <span className="font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums">
                  {proState.sampledColor.hex}
                </span>
                <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                  RGB({proState.sampledColor.r}, {proState.sampledColor.g},{" "}
                  {proState.sampledColor.b})
                </span>
                <button
                  type="button"
                  onClick={handleCopySampledHex}
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Copy className="h-2.5 w-2.5" />
                  <span>{copiedHex ? "コピー済" : "HEXコピー"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleApplySampledToBrush}
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Paintbrush className="h-2.5 w-2.5" />
                  <span>ブラシ色へ設定</span>
                </button>
              </>
            ) : (
              <span className="text-[var(--text-muted)]">
                キャンバスをクリックして実ピクセル色 (HEX / RGB) を採取
              </span>
            )}
          </div>
        ) : activeTool === "marquee" ? (
          <div data-testid="marquee-option-controls" className="flex items-center gap-2">
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: "rect", label: "矩形" },
                  { id: "ellipse", label: "楕円" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={proState.marqueeShape === item.id}
                  onClick={() => photoProActions.setMarqueeShape(item.id)}
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] font-medium ${
                    proState.marqueeShape === item.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <label className="flex items-center gap-1 text-[10px]">
              <span className="text-[var(--text-muted)]">フェザー</span>
              <input
                type="number"
                aria-label="選択範囲フェザー (px)"
                min={0}
                max={100}
                value={proState.marqueeFeatherPx}
                onChange={(e) => {
                  const v = Number.parseInt(e.target.value, 10);
                  if (!Number.isNaN(v)) photoProActions.setMarqueeFeatherPx(v);
                }}
                className="h-[20px] w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
              />
              <span className="text-[var(--text-muted)]">px</span>
            </label>

            <button
              type="button"
              data-testid="invert-selection-button"
              aria-label="選択範囲を反転"
              aria-pressed={isSelectionInverted}
              title="選択範囲を反転 (Cmd/Ctrl+Shift+I)"
              onClick={() => {
                if (!project) return;
                void executeInvertSelection(studio, project.canvas.width, project.canvas.height);
              }}
              className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                isSelectionInverted
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Contrast className="h-2.5 w-2.5" />
              <span>{isSelectionInverted ? "反転中" : "選択反転"}</span>
            </button>

            {proState.selection && (
              <>
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  X:{proState.selection.x} Y:{proState.selection.y} · {proState.selection.width}×
                  {proState.selection.height}
                  {isSelectionInverted ? " (反転)" : ""}
                </span>
                <button
                  type="button"
                  data-testid="clear-selection-button"
                  title="選択解除 (Cmd/Ctrl+D / Esc)"
                  onClick={() => void executeClearSelection(studio)}
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>選択解除</span>
                </button>
              </>
            )}
          </div>
        ) : activeTool === "lasso" || activeTool === "polygonal_lasso" ? (
          <div data-testid="lasso-option-controls" className="flex items-center gap-2">
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: "lasso", label: "自由" },
                  { id: "polygonal_lasso", label: "多角形" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={activeTool === item.id}
                  onClick={() => selectTool(item.id)}
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] font-medium ${
                    activeTool === item.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <label className="flex items-center gap-1 text-[10px]">
              <span className="text-[var(--text-muted)]">フェザー</span>
              <input
                type="number"
                aria-label="なげなわフェザー (px)"
                min={0}
                max={100}
                value={proState.pathFeatherPx}
                onChange={(e) => {
                  const v = Number.parseInt(e.target.value, 10);
                  if (!Number.isNaN(v)) photoProActions.setPathFeatherPx(v);
                }}
                className="h-[20px] w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
              />
              <span className="text-[var(--text-muted)]">px</span>
            </label>

            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: "nonzero", label: "標準" },
                  { id: "evenodd", label: "中抜き" },
                ] as const
              ).map((rule) => (
                <button
                  key={rule.id}
                  type="button"
                  aria-pressed={proState.pathFillRule === rule.id}
                  onClick={() => photoProActions.setPathFillRule(rule.id)}
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] ${
                    proState.pathFillRule === rule.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {rule.label}
                </button>
              ))}
            </div>

            {proState.draftLasso && (
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  頂点 {proState.draftLasso.points.length}点
                </span>
                {proState.draftLasso.mode === "polygonal" &&
                  proState.draftLasso.points.length >= 3 && (
                    <button
                      type="button"
                      onClick={() => photoProActions.commitPolygonalLasso()}
                      className="flex h-[20px] items-center gap-0.5 rounded-[2px] bg-[var(--accent-focus)] px-1.5 text-[10px] font-medium text-[var(--accent-on-solid)]"
                    >
                      <Check className="h-2.5 w-2.5" />
                      <span>確定</span>
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => photoProActions.cancelDraftPath()}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>取消</span>
                </button>
              </div>
            )}

            {proState.committedLasso && project && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    photoProActions.convertCommittedPathToSelectionMask(
                      project.canvas.width,
                      project.canvas.height,
                    )
                  }
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] text-[var(--text-primary)]"
                >
                  <Scissors className="h-2.5 w-2.5" />
                  <span>選択範囲へ変換</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearVectorPaths()}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>クリア</span>
                </button>
              </div>
            )}

            {!proState.draftLasso && !proState.committedLasso && (
              <span className="hidden text-[10px] text-[var(--text-muted)] lg:inline">
                {activeTool === "lasso"
                  ? "ドラッグで自由な輪郭を描画して選択"
                  : "頂点クリックで直線選択・Enter / 始点クリックで確定"}
              </span>
            )}
          </div>
        ) : activeTool === "magic_wand" ? (
          <div data-testid="magic-wand-option-controls" className="flex items-center gap-2">
            <span
              className={`rounded-[2px] border px-1.5 py-0 text-[10px] font-medium ${
                activeMagicWand.enabled
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
              }`}
            >
              {activeMagicWand.enabled ? "適用中" : "待機中"}
            </span>
            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">許容値</span>
              <input
                type="range"
                aria-label="マジックワンド許容値"
                min={0}
                max={255}
                value={activeMagicWand.tolerance}
                onChange={(e) =>
                  photoProActions.patchMagicWand(
                    { tolerance: Number(e.target.value) },
                    project?.id ?? null,
                  )
                }
                className="st-range w-16"
              />
              <span className="w-6 text-right text-[var(--text-primary)]">
                {activeMagicWand.tolerance}
              </span>
            </label>
            <label className="flex cursor-pointer items-center gap-1 text-[10px]">
              <input
                type="checkbox"
                aria-label="隣接ピクセルのみ"
                checked={activeMagicWand.contiguous}
                onChange={(e) =>
                  photoProActions.patchMagicWand(
                    { contiguous: e.target.checked },
                    project?.id ?? null,
                  )
                }
                className="h-3 w-3 accent-[var(--accent-focus)]"
              />
              <span className="text-[var(--text-secondary)]">隣接のみ</span>
            </label>
            <span className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
              <span
                className="inline-block h-2.5 w-2.5 rounded-[1px] border border-[var(--border-default)]"
                style={{ backgroundColor: activeMagicWand.targetColorHex }}
              />
              {activeMagicWand.targetColorHex}
            </span>
            {magicWandHasNonDefault && (
              <button
                type="button"
                onClick={() => photoProActions.resetMagicWand(project?.id ?? null)}
                className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                <span>リセット</span>
              </button>
            )}
            <span className="hidden text-[10px] text-[var(--text-muted)] xl:inline">
              写真をクリックして背景色・開始点を指定
            </span>
          </div>
        ) : activeTool === "healing" ? (
          <div data-testid="healing-option-controls" className="flex items-center gap-2.5">
            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">半径</span>
              <input
                type="range"
                aria-label="スポット修復半径"
                min={2}
                max={120}
                value={proState.brushRadiusPx}
                onChange={(e) =>
                  photoProActions.setBrushSettings({ radiusPx: Number(e.target.value) })
                }
                className="st-range w-14"
              />
              <span className="w-8 text-right text-[var(--text-primary)]">
                {proState.brushRadiusPx}px
              </span>
              <span
                title="[ キーで縮小 / ] キーで拡大 (Shift 併用で大きく変更)"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] text-[var(--text-muted)]"
              >
                [ / ]
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">不透明度</span>
              <input
                type="range"
                aria-label="スポット修復不透明度"
                min={5}
                max={100}
                value={Math.round(proState.brushOpacity * 100)}
                onChange={(e) =>
                  photoProActions.setBrushSettings({ opacity: Number(e.target.value) / 100 })
                }
                className="st-range w-14"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {Math.round(proState.brushOpacity * 100)}%
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">硬さ</span>
              <input
                type="range"
                aria-label="スポット修復ハードネス"
                min={0}
                max={100}
                value={Math.round(proState.brushHardness * 100)}
                onChange={(e) =>
                  photoProActions.setBrushSettings({ hardness: Number(e.target.value) / 100 })
                }
                className="st-range w-12"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {Math.round(proState.brushHardness * 100)}%
              </span>
            </label>

            {proState.healingPatches.length > 0 ? (
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  修復 {proState.healingPatches.length}件
                </span>
                <button
                  type="button"
                  onClick={() => photoProActions.undoHealingPatch()}
                  title="直前のスポット修復を取り消す"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearHealingPatches()}
                  title="全スポット修復を消去"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--status-danger)]"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>消去</span>
                </button>
              </div>
            ) : (
              <span className="hidden text-[10px] text-[var(--text-muted)] lg:inline">
                ドラッグでゴミ・シミを周囲質感へなじませて非破壊消去
              </span>
            )}
          </div>
        ) : activeTool === "clone" ? (
          <div data-testid="clone-option-controls" className="flex items-center gap-2.5">
            <span
              data-testid="clone-source-status"
              className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] tabular-nums ${
                proState.cloneSource
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
              }`}
            >
              <Crosshair className="h-2.5 w-2.5" />
              <span>
                {proState.cloneSource
                  ? `参照元 X:${Math.round(proState.cloneSource.x)} Y:${Math.round(proState.cloneSource.y)}`
                  : "Alt+クリックで参照元を指定"}
              </span>
            </span>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">半径</span>
              <input
                type="range"
                aria-label="コピースタンプ半径"
                min={2}
                max={120}
                value={proState.brushRadiusPx}
                onChange={(e) =>
                  photoProActions.setBrushSettings({ radiusPx: Number(e.target.value) })
                }
                className="st-range w-14"
              />
              <span className="w-8 text-right text-[var(--text-primary)]">
                {proState.brushRadiusPx}px
              </span>
              <span
                title="[ キーで縮小 / ] キーで拡大 (Shift 併用で大きく変更)"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] text-[var(--text-muted)]"
              >
                [ / ]
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">不透明度</span>
              <input
                type="range"
                aria-label="コピースタンプ不透明度"
                min={5}
                max={100}
                value={Math.round(proState.brushOpacity * 100)}
                onChange={(e) =>
                  photoProActions.setBrushSettings({ opacity: Number(e.target.value) / 100 })
                }
                className="st-range w-14"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {Math.round(proState.brushOpacity * 100)}%
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">硬さ</span>
              <input
                type="range"
                aria-label="コピースタンプハードネス"
                min={0}
                max={100}
                value={Math.round(proState.brushHardness * 100)}
                onChange={(e) =>
                  photoProActions.setBrushSettings({ hardness: Number(e.target.value) / 100 })
                }
                className="st-range w-12"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {Math.round(proState.brushHardness * 100)}%
              </span>
            </label>

            {proState.cloneStrokes.length > 0 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => photoProActions.undoCloneStroke()}
                  title="直前のスタンプ転写を取り消す"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearCloneStrokes()}
                  title="全スタンプ転写を消去"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--status-danger)]"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>消去</span>
                </button>
              </div>
            )}
          </div>
        ) : activeTool === "pen" ? (
          <div data-testid="pen-option-controls" className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-[10px]">
              <span className="text-[var(--text-muted)]">フェザー</span>
              <input
                type="number"
                aria-label="ペンパスフェザー (px)"
                min={0}
                max={100}
                value={proState.pathFeatherPx}
                onChange={(e) => {
                  const v = Number.parseInt(e.target.value, 10);
                  if (!Number.isNaN(v)) photoProActions.setPathFeatherPx(v);
                }}
                className="h-[20px] w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-focus)]"
              />
              <span className="text-[var(--text-muted)]">px</span>
            </label>

            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: "nonzero", label: "標準" },
                  { id: "evenodd", label: "中抜き" },
                ] as const
              ).map((rule) => (
                <button
                  key={rule.id}
                  type="button"
                  aria-pressed={proState.pathFillRule === rule.id}
                  onClick={() => photoProActions.setPathFillRule(rule.id)}
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] ${
                    proState.pathFillRule === rule.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {rule.label}
                </button>
              ))}
            </div>

            {proState.draftPenPath ? (
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  アンカー {proState.draftPenPath.anchors.length}点
                </span>
                <button
                  type="button"
                  disabled={proState.draftPenPath.anchors.length < 3}
                  onClick={() => photoProActions.commitPenPath()}
                  className="border border-transparent flex h-[20px] items-center gap-0.5 rounded-[2px] bg-[var(--accent-focus)] px-1.5 text-[10px] font-medium text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Check className="h-2.5 w-2.5" />
                  <span>パス確定</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.cancelDraftPath()}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>取消</span>
                </button>
              </div>
            ) : proState.committedPenPath && project ? (
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  確定パス {proState.committedPenPath.anchors.length}点
                </span>
                <button
                  type="button"
                  onClick={() =>
                    photoProActions.convertCommittedPathToSelectionMask(
                      project.canvas.width,
                      project.canvas.height,
                    )
                  }
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] text-[var(--text-primary)]"
                >
                  <Scissors className="h-2.5 w-2.5" />
                  <span>選択範囲へ変換</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearVectorPaths()}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>クリア</span>
                </button>
              </div>
            ) : (
              <span className="hidden text-[10px] text-[var(--text-muted)] lg:inline">
                クリックでアンカー追加・ドラッグで曲線・Enter / 始点クリックで確定
              </span>
            )}
          </div>
        ) : activeTool === "brush" || activeTool === "mask" ? (
          <div data-testid="brush-option-controls" className="flex items-center gap-2.5">
            {activeTool === "brush" ? (
              <label className="flex items-center gap-1 text-[10px]">
                <span className="text-[var(--text-muted)]">色</span>
                <input
                  type="color"
                  aria-label="ブラシ色"
                  value={proState.foregroundHex}
                  onChange={(e) => photoProActions.setForegroundHex(e.target.value)}
                  className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                />
                <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                  {proState.foregroundHex}
                </span>
              </label>
            ) : (
              <div className="flex items-center gap-1">
                <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                  <button
                    type="button"
                    aria-pressed={proState.maskMode === "mask_hide"}
                    onClick={() => photoProActions.setMaskMode("mask_hide")}
                    title="塗った箇所を対象レイヤーから隠す (X キーで白黒切替)"
                    className={`rounded-[2px] px-1.5 py-0 text-[10px] ${
                      proState.maskMode === "mask_hide"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    隠す (黒)
                  </button>
                  <button
                    type="button"
                    aria-pressed={proState.maskMode === "mask_reveal"}
                    onClick={() => photoProActions.setMaskMode("mask_reveal")}
                    title="隠した箇所を元へ塗り戻す (X キーで白黒切替)"
                    className={`rounded-[2px] px-1.5 py-0 text-[10px] ${
                      proState.maskMode === "mask_reveal"
                        ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    表示 (白)
                  </button>
                </div>
                {(() => {
                  const targetMaskLayerId = studio.selectedLayerId;
                  const maskOpt = targetMaskLayerId
                    ? (proState.layerMaskOptions[targetMaskLayerId] ??
                      DEFAULT_LAYER_MASK_DISPLAY_STATE)
                    : DEFAULT_LAYER_MASK_DISPLAY_STATE;
                  const hasLayerMask = Boolean(
                    targetMaskLayerId &&
                      proState.strokes.some(
                        (s) =>
                          s.layerId === targetMaskLayerId &&
                          (s.mode === "mask_hide" || s.mode === "mask_reveal"),
                      ),
                  );
                  return (
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        data-testid="mask-disable-toggle-btn"
                        disabled={!hasLayerMask}
                        aria-pressed={maskOpt.disabled}
                        onClick={() =>
                          targetMaskLayerId &&
                          photoProActions.toggleLayerMaskDisabled(targetMaskLayerId)
                        }
                        title="マスクを一時無効にして元の絵と比較 (レイヤー行のマスク印クリックでも切替)"
                        className={`flex h-[20px] items-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          maskOpt.disabled
                            ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        一時無効
                      </button>
                      <button
                        type="button"
                        data-testid="mask-invert-toggle-btn"
                        disabled={!hasLayerMask}
                        aria-pressed={maskOpt.inverted}
                        onClick={() =>
                          targetMaskLayerId &&
                          photoProActions.toggleLayerMaskInverted(targetMaskLayerId)
                        }
                        title="マスクの隠す側と残す側を反転"
                        className={`flex h-[20px] items-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          maskOpt.inverted
                            ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        反転
                      </button>
                      <button
                        type="button"
                        data-testid="mask-rubylith-toggle-btn"
                        disabled={!hasLayerMask}
                        aria-pressed={maskOpt.overlayRubylith}
                        onClick={() =>
                          targetMaskLayerId &&
                          photoProActions.toggleLayerMaskRubylith(targetMaskLayerId)
                        }
                        title="隠れているマスク範囲を赤い半透明で重ね点検 (\\ キー)"
                        className={`flex h-[20px] items-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          maskOpt.overlayRubylith
                            ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        赤表示
                      </button>
                    </div>
                  );
                })()}
              </div>
            )}

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">半径</span>
              <input
                type="range"
                aria-label="ブラシ半径"
                min={2}
                max={120}
                value={proState.brushRadiusPx}
                onChange={(e) =>
                  photoProActions.setBrushSettings({ radiusPx: Number(e.target.value) })
                }
                className="st-range w-14"
              />
              <span className="w-8 text-right text-[var(--text-primary)]">
                {proState.brushRadiusPx}px
              </span>
              <span
                data-testid="brush-size-shortcut-hint"
                title="[ キーで縮小 / ] キーで拡大 (Shift 併用で大きく変更)"
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 font-mono text-[10px] text-[var(--text-muted)]"
              >
                [ / ]
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">不透明度</span>
              <input
                type="range"
                aria-label="ブラシ不透明度"
                min={5}
                max={100}
                value={Math.round(proState.brushOpacity * 100)}
                onChange={(e) =>
                  photoProActions.setBrushSettings({ opacity: Number(e.target.value) / 100 })
                }
                className="st-range w-14"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {Math.round(proState.brushOpacity * 100)}%
              </span>
            </label>

            <label className="flex items-center gap-1 text-[10px] tabular-nums">
              <span className="text-[var(--text-muted)]">硬さ</span>
              <input
                type="range"
                aria-label="ブラシハードネス"
                min={0}
                max={100}
                value={Math.round(proState.brushHardness * 100)}
                onChange={(e) =>
                  photoProActions.setBrushSettings({ hardness: Number(e.target.value) / 100 })
                }
                className="st-range w-12"
              />
              <span className="w-7 text-right text-[var(--text-primary)]">
                {Math.round(proState.brushHardness * 100)}%
              </span>
            </label>

            {proState.selection && project && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    void executeInvertSelection(studio, project.canvas.width, project.canvas.height)
                  }
                  title="選択範囲を反転 (Cmd/Ctrl+Shift+I)"
                  className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] ${
                    isSelectionInverted
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Contrast className="h-2.5 w-2.5" />
                  <span>{isSelectionInverted ? "選択反転中" : "選択反転"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void executeClearSelection(studio)}
                  title="選択解除 (Cmd/Ctrl+D)"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>解除</span>
                </button>
              </div>
            )}

            {proState.strokes.length > 0 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => photoProActions.undoBrushStroke()}
                  title="直前のストロークを取り消す"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  onClick={() => photoProActions.clearBrushStrokes()}
                  title="全ストロークを消去"
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--status-danger)]"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>消去</span>
                </button>
              </div>
            )}
          </div>
        ) : activeTool === "text" ? (
          <div data-testid="text-option-controls" className="flex items-center gap-1.5">
            <input
              type="text"
              aria-label="テキスト内容"
              value={proState.textDraft.text}
              onChange={(e) => photoProActions.setTextDraft({ text: e.target.value })}
              placeholder="表示するテキスト"
              className="h-[20px] w-32 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />
            <label className="flex items-center gap-1 text-[10px]">
              <span className="text-[var(--text-muted)]">サイズ</span>
              <input
                type="number"
                aria-label="フォントサイズ"
                min={12}
                max={320}
                value={proState.textDraft.fontSize ?? 64}
                onChange={(e) => {
                  const v = Number.parseInt(e.target.value, 10);
                  if (!Number.isNaN(v)) photoProActions.setTextDraft({ fontSize: v });
                }}
                className="h-[20px] w-12 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none"
              />
            </label>
            <input
              type="color"
              aria-label="文字色"
              value={proState.textDraft.colorHex}
              onChange={(e) => photoProActions.setTextDraft({ colorHex: e.target.value })}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
            />
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {TEXT_ALIGN_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={proState.textDraft.align === opt.id}
                  onClick={() => photoProActions.setTextDraft({ align: opt.id })}
                  className={`rounded-[2px] px-1 text-[10px] ${
                    proState.textDraft.align === opt.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() =>
                void executeAddTextLayer(
                  studio,
                  proState.textDraft.text || "新規タイトルテキスト",
                  proState.textDraft,
                )
              }
              className="flex h-[20px] items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:opacity-90"
            >
              <Plus className="h-3 w-3" />
              <span>テキストレイヤーを追加</span>
            </button>
          </div>
        ) : activeTool === "shape" ? (
          <div data-testid="shape-option-controls" className="flex items-center gap-1.5">
            <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {SHAPE_KIND_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={proState.shapeDraft.kind === opt.id}
                  onClick={() => photoProActions.setShapeDraft({ kind: opt.id })}
                  className={`rounded-[2px] px-1.5 text-[10px] ${
                    proState.shapeDraft.kind === opt.id
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1 text-[10px]">
              <span className="text-[var(--text-muted)]">塗り</span>
              <input
                type="color"
                aria-label="シェイプ塗り色"
                value={proState.shapeDraft.fillHex ?? "#4b8df8"}
                onChange={(e) => photoProActions.setShapeDraft({ fillHex: e.target.value })}
                className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
              />
            </label>
            <label className="flex items-center gap-1 text-[10px]">
              <span className="text-[var(--text-muted)]">枠線</span>
              <input
                type="color"
                aria-label="シェイプ枠線色"
                value={proState.shapeDraft.strokeHex ?? "#e6e8ec"}
                onChange={(e) => photoProActions.setShapeDraft({ strokeHex: e.target.value })}
                className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                const label =
                  SHAPE_KIND_OPTIONS.find((item) => item.id === proState.shapeDraft.kind)?.label ??
                  "シェイプ";
                void executeAddShapeLayer(studio, `${label}シェイプ`, proState.shapeDraft);
              }}
              className="flex h-[20px] items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] hover:opacity-90"
            >
              <Plus className="h-3 w-3" />
              <span>シェイプを追加</span>
            </button>
          </div>
        ) : (
          <div data-testid="transform-option-controls" className="flex items-center gap-2">
            {selectedLayer && selectedTransform ? (
              <>
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  X:{Math.round(selectedTransform.offsetX ?? 0)} Y:
                  {Math.round(selectedTransform.offsetY ?? 0)} ·{" "}
                  {Math.round((selectedTransform.scaleX ?? 1) * 100)}%×
                  {Math.round((selectedTransform.scaleY ?? 1) * 100)}% ·{" "}
                  {Math.round(selectedTransform.rotationDeg ?? 0)}°
                </span>
                <button
                  type="button"
                  data-testid="quick-reset-transform-button"
                  aria-label="自由変形をリセット"
                  disabled={selectedLayer.locked || isTransformDefault}
                  title={
                    selectedLayer.locked
                      ? "ロック中のレイヤーは変形リセットできません"
                      : "選択レイヤーの位置・拡大縮小・回転を初期化"
                  }
                  onClick={() =>
                    void executeSetLayerTransform(
                      studio,
                      selectedLayer,
                      createResetLayerTransform(),
                    )
                  }
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  <span>変形リセット</span>
                </button>
                <span className="hidden text-[10px] text-[var(--text-muted)] xl:inline">
                  Shift: 縦横比固定 / 15°回転
                </span>
              </>
            ) : (
              <span
                data-testid="photo-option-bar-canvas-summary"
                className="truncate text-[var(--text-muted)]"
              >
                {project
                  ? `${project.canvas.width} × ${project.canvas.height} px · 32bit 高精度 非破壊合成`
                  : "プロジェクト待機中"}
              </span>
            )}
            {proState.selection && project && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="invert-selection-button"
                  aria-label="選択範囲を反転"
                  aria-pressed={isSelectionInverted}
                  title="選択範囲を反転 (Cmd/Ctrl+Shift+I)"
                  onClick={() =>
                    void executeInvertSelection(studio, project.canvas.width, project.canvas.height)
                  }
                  className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] ${
                    isSelectionInverted
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Contrast className="h-2.5 w-2.5" />
                  <span>{isSelectionInverted ? "反転中" : "選択反転"}</span>
                </button>
                <button
                  type="button"
                  data-testid="clear-selection-button"
                  title="選択解除 (Cmd/Ctrl+D)"
                  onClick={() => void executeClearSelection(studio)}
                  className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>選択解除</span>
                </button>
              </div>
            )}
            {proState.sampledColor && (
              <span className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-[1px] border border-[var(--border-default)]"
                  style={{ backgroundColor: proState.sampledColor.hex }}
                />
                {proState.sampledColor.hex}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="relative flex shrink-0 items-center gap-1">
        <button
          type="button"
          data-testid="photo-canvas-size-button"
          onClick={() => setCanvasSizeOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={canvasSizeOpen}
          title="キャンバスサイズ・余白変更（9点基準アンカー・SNSサイズ変換）"
          className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] ${
            canvasSizeOpen
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Maximize2 className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          <span>キャンバスサイズ</span>
        </button>

        <AlignDistributePopover
          studio={studio}
          project={project}
          selectedLayer={selectedLayer}
          initialOpen={initialGuidesPopoverOpen}
        />

        <button
          type="button"
          onClick={() => studio.setShowRulers(!studio.showRulers)}
          aria-pressed={studio.showRulers}
          title="ルーラー表示切替"
          className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] ${
            studio.showRulers
              ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <Ruler className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          <span className="hidden sm:inline">ルーラー</span>
        </button>

        <button
          type="button"
          data-testid="photo-split-compare-toggle"
          data-split-mode={effectiveSplitMode}
          onClick={handleCycleSplitCompareMode}
          aria-pressed={isSplitCompareActive}
          aria-label={`前後比較・比較カーテン切替 (${splitModeMeta.label})`}
          title="前後比較・比較カーテン切替（オフ → 左右分割 → 上下分割 / \ キー長押しで一時比較）"
          className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px] ${
            isSplitCompareActive
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          {effectiveSplitMode === "horizontal" ? (
            <Rows2 className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          ) : effectiveSplitMode === "vertical" ? (
            <Columns2 className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          ) : (
            <Eye className="h-3 w-3 shrink-0" strokeWidth={1.6} />
          )}
          <span>{splitModeMeta.buttonLabel}</span>
        </button>
      </div>

      <CanvasSizeModal
        open={canvasSizeOpen}
        studio={studio}
        project={project}
        onClose={() => setCanvasSizeOpen(false)}
      />
    </div>
  );
}
