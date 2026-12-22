import { ArrowLeft, ArrowRight, Film, Layers, RefreshCw, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  celTimesheetActions,
  countCellUsages,
  resolveSourceFrameAtOutput,
  useCelTimesheetState,
} from "./celTimesheetStore";

export interface CelTimesheetStudioModalProps {
  open: boolean;
  onClose: () => void;
}

const SPEED_OPTIONS = [0.5, 1.0, 1.5] as const;

export function CelTimesheetStudioModal({ open, onClose }: CelTimesheetStudioModalProps) {
  const sheet = useCelTimesheetState();
  const [mouthDraft, setMouthDraft] = useState("口A（修正版・笑顔）");
  const [feedback, setFeedback] = useState<string | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => onCloseRef.current());
  }, [open]);

  if (!open) return null;

  const mouthLayer = sheet.layers.find((l) => l.id === "mouth");
  const mouthAUsages = mouthLayer ? countCellUsages(mouthLayer, "M_a") : 0;
  const resolvedSource = resolveSourceFrameAtOutput(
    sheet.currentFrame,
    sheet.speedFactor,
    sheet.totalFrames,
  );

  const handleUpdateMouth = () => {
    const res = celTimesheetActions.updateCellLabel("mouth", "M_a", mouthDraft);
    setFeedback(res.ok ? null : (res.error ?? "更新に失敗しました"));
  };

  const handleShiftBlink = (delta: number) => {
    const res = celTimesheetActions.shiftExposure("eye", "e_1", delta);
    setFeedback(res.ok ? null : (res.error ?? "移動できませんでした"));
  };

  const handleReset = () => {
    celTimesheetActions.resetToDefault();
    setMouthDraft("口A（修正版・笑顔）");
    setFeedback(null);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="セル・タイムシート"
      data-testid="cel-timesheet-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-[920px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Film className="h-4 w-4 text-[var(--accent-focus)]" />
            <h2 className="text-[13px] font-semibold">セル・タイムシート</h2>
            <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums">
              {sheet.fps}fps / {sheet.totalFrames} コマ（5秒）
            </span>
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10.5px] tabular-nums text-[var(--text-secondary)]">
              表示コマ {resolvedSource + 1}（補間なし）
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 text-[10.5px]">
              <span className="text-[var(--text-secondary)]">速度:</span>
              {SPEED_OPTIONS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  data-testid={`cel-speed-${sp}`}
                  onClick={() => celTimesheetActions.setSpeedFactor(sp)}
                  className={`rounded-[2px] border px-1.5 py-0.5 font-semibold tabular-nums ${
                    sheet.speedFactor === sp
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>
            <button
              type="button"
              data-testid="cel-reset-btn"
              onClick={handleReset}
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>初期状態に戻す</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="閉じる"
              className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 text-[11px]">
          <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[var(--text-secondary)]">
            {sheet.statusMessage}
          </div>

          {feedback && (
            <div
              role="alert"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-1.5 text-[var(--btn-danger-fg)]"
            >
              {feedback}
            </div>
          )}

          {/* 4-Layer Timesheet Table */}
          <div
            data-testid="cel-timesheet-grid"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4"
          >
            {sheet.layers.map((layer) => (
              <section
                key={layer.id}
                data-testid={`cel-layer-${layer.id}`}
                className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
              >
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-1">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                    <Layers className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                    <span>{layer.name}</span>
                  </span>
                  <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                    {layer.exposures.length} 区間
                  </span>
                </div>
                <div className="flex flex-col gap-1">
                  {layer.exposures.map((run) => {
                    const label = run.cellKey
                      ? (layer.cellLabels[run.cellKey] ?? "未登録")
                      : "空セル（透過）";
                    return (
                      <div
                        key={run.id}
                        className={`flex flex-col gap-0.5 rounded-[2px] border px-2 py-1 text-[10.5px] ${
                          run.cellKey === null
                            ? "border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 tabular-nums">
                          <span className="font-semibold">
                            {run.startFrame + 1}〜{run.startFrame + run.durationFrames} コマ
                          </span>
                          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            {run.hold ? "止め" : `${run.durationFrames}コマ打ち`}
                          </span>
                        </div>
                        <div className="truncate text-[10px] text-[var(--text-secondary)]">
                          {label}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>

          {/* Quick Operations */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
              <div className="font-semibold text-[var(--text-primary)]">
                同じ口の絵を一括で更新（{mouthAUsages} 箇所に反映）
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={mouthDraft}
                  onChange={(e) => setMouthDraft(e.target.value)}
                  aria-label="口Aの新しい絵名"
                  className="min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="cel-update-mouth-btn"
                  onClick={handleUpdateMouth}
                  className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:opacity-90"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>一括反映</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
              <div className="font-semibold text-[var(--text-primary)]">
                まばたきを 1 コマだけ独立移動（体・口は不変）
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="cel-blink-prev-btn"
                  onClick={() => handleShiftBlink(-1)}
                  className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <ArrowLeft className="h-3 w-3" />
                  <span>1コマ前へ</span>
                </button>
                <button
                  type="button"
                  data-testid="cel-blink-next-btn"
                  onClick={() => handleShiftBlink(1)}
                  className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <span>1コマ後へ</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
