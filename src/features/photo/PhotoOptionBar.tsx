import {
  Check,
  Copy,
  Eye,
  Grid2x2,
  Paintbrush,
  Plus,
  RotateCcw,
  Ruler,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type { ShapeKindDto, TextAlignDto } from "../../generated/bindings";
import { getActiveDraftCrop, setActiveDraftCrop } from "./cropGeometry";
import { executeAddShapeLayer, executeAddTextLayer } from "./photoLayerCommands";
import {
  type ExtendedPhotoToolId,
  photoProActions,
  useEffectivePhotoTool,
  usePhotoProState,
} from "./photoProStore";

export interface PhotoOptionBarProps {
  studio: StudioStateController;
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

function formatToolTitle(tool: ExtendedPhotoToolId): string {
  switch (tool) {
    case "crop":
      return "クロップ (C)";
    case "marquee":
      return "選択範囲 (S)";
    case "brush":
      return "ブラシ (B)";
    case "mask":
      return "マスク塗り (M)";
    case "eyedropper":
      return "スポイト (I)";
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

export function PhotoOptionBar({ studio }: PhotoOptionBarProps) {
  const proState = usePhotoProState();
  const { activeTool, selectTool } = useEffectivePhotoTool(studio);
  const [copiedHex, setCopiedHex] = useState(false);

  const project = studio.project;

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
        <span className="shrink-0 font-semibold text-[var(--text-primary)]">
          {formatToolTitle(activeTool)}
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
              className="ml-1 flex items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 py-0.5 font-medium text-[#111318]"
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

            {proState.selection && (
              <>
                <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  X:{proState.selection.x} Y:{proState.selection.y} · {proState.selection.width}×
                  {proState.selection.height}
                </span>
                <button
                  type="button"
                  onClick={() => photoProActions.clearSelection()}
                  className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>選択解除</span>
                </button>
              </>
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
              <div className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                <button
                  type="button"
                  aria-pressed={proState.maskMode === "mask_hide"}
                  onClick={() => photoProActions.setMaskMode("mask_hide")}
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
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] ${
                    proState.maskMode === "mask_reveal"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  表示 (白)
                </button>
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
              className="flex h-[20px] items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[#111318] hover:opacity-90"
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
              className="flex h-[20px] items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[#111318] hover:opacity-90"
            >
              <Plus className="h-3 w-3" />
              <span>シェイプを追加</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="truncate text-[var(--text-muted)]">
              {project
                ? `${project.canvas.width} × ${project.canvas.height} px · Linear f32 非破壊合成`
                : "プロジェクト待機中"}
            </span>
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

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={() => studio.setShowRulers(!studio.showRulers)}
          aria-pressed={studio.showRulers}
          title="ルーラー表示切替"
          className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 text-[11px] ${
            studio.showRulers
              ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <Ruler className="h-3 w-3" strokeWidth={1.6} />
          <span className="hidden sm:inline">ルーラー</span>
        </button>

        <button
          type="button"
          onClick={() => studio.setShowSafeGuides(!studio.showSafeGuides)}
          aria-pressed={studio.showSafeGuides}
          title="安全枠・3分割ガイド表示"
          className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 text-[11px] ${
            studio.showSafeGuides
              ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <Grid2x2 className="h-3 w-3" strokeWidth={1.6} />
          <span className="hidden sm:inline">安全枠</span>
        </button>

        <button
          type="button"
          onClick={() => studio.setCompareBefore(!studio.compareBefore)}
          aria-pressed={studio.compareBefore}
          title="前後比較スプリットビュー切替 (\\ キー長押しで一時比較)"
          className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 text-[11px] ${
            studio.compareBefore
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <Eye className="h-3 w-3" strokeWidth={1.6} />
          <span>{studio.compareBefore ? "スプリット比較中" : "前後比較"}</span>
        </button>
      </div>
    </div>
  );
}
