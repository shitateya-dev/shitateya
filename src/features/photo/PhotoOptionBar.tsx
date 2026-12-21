import { Check, Eye, Grid2x2, Plus, RotateCcw, Ruler } from "lucide-react";
import type { StudioStateController } from "../../app/useStudioState";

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

export function PhotoOptionBar({ studio }: PhotoOptionBarProps) {
  const project = studio.project;

  const applyRatioCrop = (ratio: number | null) => {
    if (!project) return;
    const cw = project.canvas.width;
    const ch = project.canvas.height;
    if (!ratio) {
      void studio.applyCrop({
        x: Math.round(cw * 0.08),
        y: Math.round(ch * 0.08),
        width: Math.round(cw * 0.84),
        height: Math.round(ch * 0.84),
        rotationDeg: 0,
      });
      return;
    }
    let w = cw;
    let h = Math.round(cw / ratio);
    if (h > ch) {
      h = ch;
      w = Math.round(ch * ratio);
    }
    const x = Math.round((cw - w) / 2);
    const y = Math.round((ch - h) / 2);
    void studio.applyCrop({ x, y, width: w, height: h, rotationDeg: 0 });
  };

  return (
    <div className="flex h-[30px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] text-[var(--text-secondary)]">
      <div className="flex min-w-0 items-center gap-2 overflow-x-auto">
        <span className="shrink-0 font-semibold text-[var(--text-primary)]">
          {studio.activeTool === "crop"
            ? "クロップ (C)"
            : studio.activeTool === "text"
              ? "テキスト (T)"
              : studio.activeTool === "hand"
                ? "手のひら (H)"
                : studio.activeTool === "zoom"
                  ? "ズーム (Z)"
                  : studio.activeTool === "eyedropper"
                    ? "スポイト (I)"
                    : studio.activeTool === "move"
                      ? "移動"
                      : "選択 (V)"}
        </span>

        <span className="h-3.5 w-[1px] shrink-0 bg-[var(--border-default)]" />

        {studio.activeTool === "crop" ? (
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
                if (project && !project.crop) {
                  applyRatioCrop(null);
                }
                studio.setActiveTool("select");
              }}
              className="ml-1 flex items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2 py-0.5 font-medium text-[#111318]"
            >
              <Check className="h-3 w-3" />
              確定
            </button>
            {project?.crop && (
              <button
                type="button"
                onClick={() => void studio.applyCrop(null)}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
                解除
              </button>
            )}
          </div>
        ) : studio.activeTool === "text" ? (
          <button
            type="button"
            onClick={() => void studio.addLayerOfKind("text", "新規タイトルテキスト")}
            className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3" />
            テキストレイヤーを追加
          </button>
        ) : (
          <span className="truncate text-[var(--text-muted)]">
            {project
              ? `${project.canvas.width} × ${project.canvas.height} px · Linear f32 非破壊合成`
              : "プロジェクト待機中"}
          </span>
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
          onMouseDown={() => studio.setCompareBefore(true)}
          onMouseUp={() => studio.setCompareBefore(false)}
          onMouseLeave={() => studio.setCompareBefore(false)}
          onClick={() => studio.setCompareBefore(!studio.compareBefore)}
          aria-pressed={studio.compareBefore}
          title="補正前後の一時比較 (\\ キー長押し)"
          className={`flex h-[22px] items-center gap-1 rounded-[2px] px-1.5 text-[11px] ${
            studio.compareBefore
              ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <Eye className="h-3 w-3" strokeWidth={1.6} />
          <span>{studio.compareBefore ? "補正前" : "前後比較"}</span>
        </button>
      </div>
    </div>
  );
}
