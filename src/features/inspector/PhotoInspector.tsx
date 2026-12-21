import { ChevronDown, ChevronRight, Crop, RotateCcw } from "lucide-react";
import { useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { ZERO_COLOR_ADJUSTMENT } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import type { ColorAdjustmentDto } from "../../generated/bindings";

export interface PhotoInspectorProps {
  studio: StudioStateController;
}

export function PhotoInspector({ studio }: PhotoInspectorProps) {
  const [gradeOpen, setGradeOpen] = useState(true);
  const [cropOpen, setCropOpen] = useState(true);

  const project = studio.project;
  const adj = project?.masterAdjustment ?? ZERO_COLOR_ADJUSTMENT;

  const updateField = (key: keyof ColorAdjustmentDto, value: number) => {
    void studio.applyMasterAdjustment({
      ...adj,
      [key]: value,
    });
  };

  const cropX = project?.crop?.x ?? 0;
  const cropY = project?.crop?.y ?? 0;
  const cropW = project?.crop?.width ?? project?.canvas.width ?? 1920;
  const cropH = project?.crop?.height ?? project?.canvas.height ?? 1080;

  const updateCropField = (field: "x" | "y" | "width" | "height", nextVal: number) => {
    if (!project) return;
    const safe = Math.max(field === "width" || field === "height" ? 16 : 0, Math.round(nextVal));
    void studio.applyCrop({
      x: field === "x" ? safe : cropX,
      y: field === "y" ? safe : cropY,
      width: field === "width" ? Math.min(project.canvas.width, safe) : cropW,
      height: field === "height" ? Math.min(project.canvas.height, safe) : cropH,
      rotationDeg: project.crop?.rotationDeg ?? 0,
    });
  };

  return (
    <section
      aria-label="色調＆クロップインスペクタ"
      className="min-h-0 flex-1 overflow-y-auto border-b border-[var(--border-default)] bg-[var(--bg-panel)]"
    >
      {/* Color Grading Section */}
      <div className="border-b border-[var(--border-subtle)]">
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            onClick={() => setGradeOpen((o) => !o)}
            className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {gradeOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>色調補正 (マスター)</span>
          </button>

          <button
            type="button"
            onClick={() => void studio.applyMasterAdjustment({ ...ZERO_COLOR_ADJUSTMENT })}
            title="色調補正をすべてリセット"
            className="flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>リセット</span>
          </button>
        </div>

        {gradeOpen && (
          <div className="space-y-1 px-2.5 py-2">
            <PrecisionSlider
              label="露出 (EV)"
              value={adj.exposure ?? 0}
              min={-3}
              max={3}
              step={0.05}
              bipolar
              precision={2}
              onChange={(v) => updateField("exposure", v)}
            />
            <PrecisionSlider
              label="コントラスト"
              value={adj.contrast ?? 0}
              min={-1}
              max={1}
              step={0.02}
              bipolar
              precision={2}
              onChange={(v) => updateField("contrast", v)}
            />
            <PrecisionSlider
              label="ハイライト"
              value={adj.highlights ?? 0}
              min={-1}
              max={1}
              step={0.02}
              bipolar
              precision={2}
              onChange={(v) => updateField("highlights", v)}
            />
            <PrecisionSlider
              label="シャドウ"
              value={adj.shadows ?? 0}
              min={-1}
              max={1}
              step={0.02}
              bipolar
              precision={2}
              onChange={(v) => updateField("shadows", v)}
            />
            <PrecisionSlider
              label="彩度"
              value={adj.saturation ?? 0}
              min={-1}
              max={1}
              step={0.02}
              bipolar
              precision={2}
              onChange={(v) => updateField("saturation", v)}
            />
            <PrecisionSlider
              label="色温度"
              value={adj.temperature ?? 0}
              min={-1}
              max={1}
              step={0.02}
              bipolar
              precision={2}
              onChange={(v) => updateField("temperature", v)}
            />
            <PrecisionSlider
              label="ティント"
              value={adj.tint ?? 0}
              min={-1}
              max={1}
              step={0.02}
              bipolar
              precision={2}
              onChange={(v) => updateField("tint", v)}
            />
            <PrecisionSlider
              label="シャープ"
              value={adj.sharpness ?? 0}
              min={0}
              max={1}
              step={0.02}
              precision={2}
              onChange={(v) => updateField("sharpness", v)}
            />
            <PrecisionSlider
              label="ビネット"
              value={adj.vignette ?? 0}
              min={0}
              max={1}
              step={0.02}
              precision={2}
              onChange={(v) => updateField("vignette", v)}
            />
          </div>
        )}
      </div>

      {/* Crop Section */}
      <div>
        <div className="flex h-[28px] items-center justify-between bg-[var(--bg-surface)] px-2.5">
          <button
            type="button"
            onClick={() => setCropOpen((o) => !o)}
            className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.03em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {cropOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>クロップ (X / Y / W / H)</span>
          </button>

          <button
            type="button"
            onClick={() => studio.setActiveTool("crop")}
            className="flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Crop className="h-2.5 w-2.5" />
            <span>枠編集</span>
          </button>
        </div>

        {cropOpen && (
          <div className="space-y-2 px-2.5 py-2">
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { key: "x", label: "X", value: cropX },
                  { key: "y", label: "Y", value: cropY },
                  { key: "width", label: "W", value: cropW },
                  { key: "height", label: "H", value: cropH },
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]"
                >
                  <span className="text-[var(--text-muted)]">{item.label}</span>
                  <input
                    type="number"
                    value={item.value}
                    aria-label={`クロップ ${item.label}`}
                    onChange={(e) =>
                      updateCropField(item.key, Number.parseInt(e.target.value, 10) || 0)
                    }
                    className="w-16 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none"
                  />
                </label>
              ))}
            </div>

            {project?.crop && (
              <button
                type="button"
                onClick={() => void studio.applyCrop(null)}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                クロップを解除して元サイズへ戻す
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
