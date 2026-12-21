import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  FileImage,
  FolderInput,
  Image as ImageIcon,
  Lock,
  Plus,
  SlidersHorizontal,
  Square,
  Type,
  Unlock,
} from "lucide-react";
import { type ChangeEvent, useRef } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import type { StudioStateController } from "../../app/useStudioState";
import type { BlendModeDto, LayerDto_Serialize } from "../../generated/bindings";

export interface LayersPanelProps {
  studio: StudioStateController;
}

const BLEND_MODES: { value: BlendModeDto; label: string }[] = [
  { value: "normal", label: "通常 (Normal)" },
  { value: "multiply", label: "乗算 (Multiply)" },
  { value: "screen", label: "スクリーン (Screen)" },
  { value: "overlay", label: "オーバーレイ (Overlay)" },
  { value: "darken", label: "比較(暗) (Darken)" },
  { value: "lighten", label: "比較(明) (Lighten)" },
];

function LayerKindIcon({ kind }: { kind: LayerDto_Serialize["kind"] }) {
  switch (kind) {
    case "text":
      return <Type className="h-3.5 w-3.5 text-[#e0a84f]" strokeWidth={1.6} />;
    case "adjustment":
      return <SlidersHorizontal className="h-3.5 w-3.5 text-[#4b8df8]" strokeWidth={1.6} />;
    case "solid_fill":
      return <Square className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.6} />;
    default:
      return <ImageIcon className="h-3.5 w-3.5 text-[#ab87e3]" strokeWidth={1.6} />;
  }
}

export function LayersPanel({ studio }: LayersPanelProps) {
  const psdInputRef = useRef<HTMLInputElement>(null);
  const project = studio.project;

  const layers = project?.layers ?? [];
  // Display top-most layer first (Photoshop convention: last in array = top)
  const displayLayers = layers.slice().reverse();
  const selectedLayer =
    layers.find((item) => item.id === studio.selectedLayerId) ?? layers[layers.length - 1] ?? null;

  const handlePsdImportClick = () => {
    if (studio.clientMode === "tauri") {
      void studio.importPsdViaDialog();
    } else {
      psdInputRef.current?.click();
    }
  };

  const handlePsdFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void studio.importPsdFromFile(file);
    }
    e.target.value = "";
  };

  return (
    <section
      aria-label="レイヤーパネル"
      className="flex min-h-[180px] flex-1 flex-col overflow-hidden bg-[var(--bg-panel)]"
    >
      <input
        ref={psdInputRef}
        type="file"
        accept=".psd"
        className="hidden"
        onChange={handlePsdFileSelected}
      />

      {/* Panel Header */}
      <div className="flex h-[28px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5">
        <span className="text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)]">
          レイヤー ({layers.length})
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!selectedLayer}
            onClick={() => selectedLayer && void studio.moveLayerOrder(selectedLayer.id, "up")}
            title="選択レイヤーを前面へ移動"
            aria-label="レイヤーを上へ"
            className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
          >
            <ArrowUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={!selectedLayer}
            onClick={() => selectedLayer && void studio.moveLayerOrder(selectedLayer.id, "down")}
            title="選択レイヤーを背面へ移動"
            aria-label="レイヤーを下へ"
            className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
          >
            <ArrowDown className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Blend Mode & Opacity Controls */}
      <div className="shrink-0 space-y-1.5 border-b border-[var(--border-subtle)] px-2.5 py-2">
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">描画</span>
          <select
            aria-label="ブレンドモード"
            disabled={!selectedLayer}
            value={selectedLayer?.blendMode ?? "normal"}
            onChange={(e) => {
              if (!selectedLayer) return;
              void studio.updateLayer(selectedLayer.id, {
                blendMode: e.target.value as BlendModeDto,
              });
            }}
            className="h-[24px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          >
            {BLEND_MODES.map((mode) => (
              <option key={mode.value} value={mode.value}>
                {mode.label}
              </option>
            ))}
          </select>
        </div>

        <PrecisionSlider
          label="不透明度"
          value={Math.round((selectedLayer?.opacity ?? 1) * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={100}
          precision={0}
          unit="%"
          disabled={!selectedLayer}
          onChange={(pct) => {
            if (!selectedLayer) return;
            void studio.updateLayer(selectedLayer.id, { opacity: pct / 100 });
          }}
        />
      </div>

      {/* Layer Rows */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {displayLayers.map((layer) => {
          const isSelected = selectedLayer?.id === layer.id;
          return (
            <div
              key={layer.id}
              className={`flex h-[36px] items-center gap-2 border-b border-[var(--border-subtle)] px-2 text-[11px] ${
                isSelected
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <button
                type="button"
                aria-label={`${layer.name} の表示切替`}
                onClick={() => void studio.updateLayer(layer.id, { visible: !layer.visible })}
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] hover:bg-[var(--bg-active)] ${
                  layer.visible ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                }`}
              >
                {layer.visible ? (
                  <Eye className="h-3.5 w-3.5" strokeWidth={1.6} />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" strokeWidth={1.6} />
                )}
              </button>

              <button
                type="button"
                onClick={() => studio.setSelectedLayerId(layer.id)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                {/* 24x24 Checkerboard Thumbnail */}
                <div className="checkerboard-bg flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)]">
                  <LayerKindIcon kind={layer.kind} />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-[var(--text-primary)]">
                    {layer.name}
                  </div>
                  <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>{layer.blendMode}</span>
                    <span>·</span>
                    <span>{Math.round((layer.opacity ?? 1) * 100)}%</span>
                  </div>
                </div>
              </button>

              <button
                type="button"
                aria-label={`${layer.name} のロック切替`}
                onClick={() => void studio.updateLayer(layer.id, { locked: !layer.locked })}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
              >
                {layer.locked ? (
                  <Lock className="h-3 w-3 text-[var(--status-warn)]" />
                ) : (
                  <Unlock className="h-3 w-3 opacity-40" />
                )}
              </button>
            </div>
          );
        })}
      </div>

      {/* Footer Actions */}
      <div className="flex h-[30px] shrink-0 items-center justify-between gap-1 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void studio.addLayerOfKind("adjustment", "色調補正レイヤー")}
            title="新規調整レイヤーを追加"
            className="flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3" />
            <span>追加</span>
          </button>
          <button
            type="button"
            onClick={() => void studio.addLayerOfKind("text", "テキストレイヤー")}
            title="テキストレイヤーを追加"
            className="flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <FileImage className="h-3 w-3" />
            <span>文字</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handlePsdImportClick}
          title="PSD ファイルをレイヤーとして読み込む"
          className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
        >
          <FolderInput className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>PSD 読込</span>
        </button>
      </div>
    </section>
  );
}
