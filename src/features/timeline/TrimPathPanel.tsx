import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Plus,
  Route,
  Spline,
  Trash2,
} from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import { renderTrimPathMarkerSvg } from "./TrimPathMonitorOverlay";
import {
  buildFullGuidePolyline,
  computeTrimPathCompletionFrame,
  effectiveDrawDurationMs,
  evaluateTrimPathAtTimeMs,
  polylineToSvgPoints,
  type TrimPathEasingPreset,
  type TrimPathMarkerKind,
  timeMsForFrameIndex,
} from "./trimPathMath";
import { trimPathStoreActions, useTrimPathState } from "./trimPathStore";

export interface TrimPathPanelProps {
  studio: StudioStateController;
}

const EASING_OPTIONS: Array<{ value: TrimPathEasingPreset; label: string }> = [
  { value: "linear", label: "等速（Linear）" },
  { value: "ease_in_out", label: "滑らかS字（EaseInOut）" },
  { value: "ease_out", label: "減速（EaseOut）" },
  { value: "ease_in", label: "加速（EaseIn）" },
  { value: "hold", label: "停止（Hold）" },
];

const MARKER_OPTIONS: Array<{ value: TrimPathMarkerKind; label: string }> = [
  { value: "arrow", label: "矢印" },
  { value: "pin", label: "ピン" },
  { value: "circle", label: "円" },
  { value: "image", label: "差し替え画像" },
  { value: "none", label: "印なし" },
];

export function TrimPathPanel({ studio }: TrimPathPanelProps) {
  const { trimPaths, selectedId, selectedAnchorIndex } = useTrimPathState();
  const [open, setOpen] = useState(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fps = Math.max(1, studio.timeline?.fps ?? 30);
  const selected = useMemo(
    () => trimPaths.find((tp) => tp.id === selectedId) ?? trimPaths[0] ?? null,
    [trimPaths, selectedId],
  );

  const previewW = 240;
  const previewH = 135;
  const evaluated = useMemo(() => {
    if (!selected) return null;
    return evaluateTrimPathAtTimeMs(selected, studio.playheadMs, fps, previewW, previewH);
  }, [selected, studio.playheadMs, fps]);

  const guidePolyline = useMemo(() => {
    if (!selected) return [];
    return buildFullGuidePolyline(selected.anchors, selected.closed, previewW, previewH);
  }, [selected]);

  const completionFrame = selected ? computeTrimPathCompletionFrame(selected, fps) : 0;
  const completionMs = selected ? timeMsForFrameIndex(completionFrame, fps) : 0;

  const handleMarkerImageFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selected) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : null;
      trimPathStoreActions.updateMarker(selected.id, {
        kind: "image",
        imagePath: file.name,
        imagePreviewUrl: dataUrl,
      });
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  return (
    <section
      data-testid="pro-trim-path-section"
      className="border-b border-[var(--border-default)]"
    >
      <button
        type="button"
        data-testid="trim-path-section-toggle"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-2 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          )}
          <Route className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">パスのトリミング・先端印</span>
        </span>
        <span
          data-testid="trim-path-count-badge"
          className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--text-secondary)] tabular-nums"
        >
          {trimPaths.length} 件
        </span>
      </button>

      {open && (
        <div className="space-y-2.5 bg-[var(--bg-panel)] px-2.5 py-2.5 text-[10px]">
          {/* Quick Preset Creation Row */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="trim-path-add-l-route-btn"
              onClick={() => trimPathStoreActions.addPreset("l_route", studio.playheadMs)}
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              <Plus className="h-3 w-3" />
              <span>L字ルート追加</span>
            </button>
            <button
              type="button"
              data-testid="trim-path-add-s-curve-btn"
              onClick={() => trimPathStoreActions.addPreset("s_curve", studio.playheadMs)}
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              <Spline className="h-3 w-3" />
              <span>曲線ルート追加</span>
            </button>
          </div>

          {trimPaths.length === 0 ? (
            <p
              data-testid="trim-path-empty-hint"
              className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-2 text-[10px] text-[var(--text-muted)]"
            >
              曲がり角や曲線を含む描き進む線と先端追従印を追加できます。経路や所要時間を変えても再キーフレーム不要で線と印が揃います。
            </p>
          ) : (
            <>
              {/* Trim Path List */}
              <div className="space-y-1">
                {trimPaths.map((tp) => {
                  const isSel = selected?.id === tp.id;
                  return (
                    <div
                      key={tp.id}
                      data-testid={`trim-path-item-${tp.id}`}
                      className={`flex items-center gap-1.5 rounded-[2px] border px-2 py-1 ${
                        isSel
                          ? "border-[var(--accent-focus)] bg-[var(--bg-surface)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`${tp.name} を${tp.enabled ? "非表示" : "表示"}`}
                        onClick={() =>
                          trimPathStoreActions.updateTrimPath(tp.id, (prev) => ({
                            ...prev,
                            enabled: !prev.enabled,
                          }))
                        }
                        className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        {tp.enabled ? (
                          <Eye className="h-3 w-3" />
                        ) : (
                          <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => trimPathStoreActions.selectTrimPath(tp.id)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-default)]"
                          style={{ backgroundColor: tp.strokeColorHex }}
                        />
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {tp.name}
                        </span>
                        <span className="ml-auto shrink-0 text-[9px] text-[var(--text-muted)] tabular-nums">
                          {tp.anchors.length}点 · {(effectiveDrawDurationMs(tp) / 1000).toFixed(1)}s
                        </span>
                      </button>
                      <button
                        type="button"
                        data-testid={`trim-path-delete-${tp.id}`}
                        aria-label={`${tp.name} を削除`}
                        onClick={() => trimPathStoreActions.removeTrimPath(tp.id)}
                        className="text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>

              {selected && (
                <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-2">
                  {/* Live Mini Path & Tip Preview */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[9px] text-[var(--text-secondary)]">
                      <span>経路＆先端追従プレビュー</span>
                      <span data-testid="trim-path-completion-readout" className="tabular-nums">
                        完了: F{completionFrame} ({(completionMs / 1000).toFixed(2)}s)
                      </span>
                    </div>
                    <svg
                      data-testid="trim-path-mini-canvas"
                      viewBox={`0 0 ${previewW} ${previewH}`}
                      role="img"
                      aria-label="パストリミングプレビュー"
                      className="h-[112px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                    >
                      {guidePolyline.length >= 2 && (
                        <polyline
                          fill="none"
                          stroke="var(--text-muted)"
                          strokeOpacity={0.35}
                          strokeDasharray="4 3"
                          strokeWidth={1.5}
                          points={polylineToSvgPoints(guidePolyline)}
                        />
                      )}
                      {evaluated && evaluated.polyline.length >= 2 && (
                        <polyline
                          data-testid="trim-path-mini-drawn-line"
                          fill="none"
                          stroke={selected.strokeColorHex}
                          strokeWidth={Math.max(2, selected.strokeWidthPx * 0.45)}
                          strokeLinecap={selected.lineCap}
                          strokeLinejoin={selected.lineJoin}
                          strokeOpacity={selected.opacity}
                          strokeDasharray={
                            selected.dashed
                              ? `${selected.dashLengthPx * 0.45} ${selected.dashGapPx * 0.45}`
                              : undefined
                          }
                          points={polylineToSvgPoints(evaluated.polyline)}
                        />
                      )}
                      {selected.anchors.map((a, idx) => {
                        const cx = a.x * previewW;
                        const cy = a.y * previewH;
                        const anchorKey = `${selected.id}-pt-${a.x.toFixed(4)}-${a.y.toFixed(4)}-${idx + 1}`;
                        const isCurved =
                          a.handleInX != null ||
                          a.handleInY != null ||
                          a.handleOutX != null ||
                          a.handleOutY != null;
                        return (
                          <g key={anchorKey}>
                            {a.handleInX != null && a.handleInY != null && (
                              <line
                                x1={cx}
                                y1={cy}
                                x2={a.handleInX * previewW}
                                y2={a.handleInY * previewH}
                                stroke="var(--accent-focus)"
                                strokeOpacity={0.5}
                                strokeWidth={1}
                              />
                            )}
                            {a.handleOutX != null && a.handleOutY != null && (
                              <line
                                x1={cx}
                                y1={cy}
                                x2={a.handleOutX * previewW}
                                y2={a.handleOutY * previewH}
                                stroke="var(--accent-focus)"
                                strokeOpacity={0.5}
                                strokeWidth={1}
                              />
                            )}
                            <circle
                              cx={cx}
                              cy={cy}
                              r={selectedAnchorIndex === idx ? 4 : 3}
                              fill={isCurved ? "var(--accent-focus)" : "var(--bg-surface)"}
                              stroke="var(--text-primary)"
                              strokeWidth={1.2}
                            />
                          </g>
                        );
                      })}
                      {evaluated?.showMarker &&
                        renderTrimPathMarkerSvg(
                          selected.marker,
                          evaluated.tip.x,
                          evaluated.tip.y,
                          evaluated.markerAngleRad,
                          selected.opacity,
                          0.5,
                          "mini-marker",
                        )}
                    </svg>
                    <div className="flex items-center justify-between text-[9px] text-[var(--text-muted)] tabular-nums">
                      <span data-testid="trim-path-progress-readout">
                        進捗:{" "}
                        {evaluated ? `${Math.round(evaluated.easedProgress * 100)}%` : "範囲外"}
                      </span>
                      <button
                        type="button"
                        data-testid="trim-path-jump-completion-btn"
                        onClick={() => studio.setPlayheadMs(completionMs)}
                        className="text-[var(--accent-focus)] hover:underline"
                      >
                        完了フレームへ移動
                      </button>
                    </div>
                  </div>

                  {/* Timing & Easing Controls */}
                  <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                    <div className="text-[10px] font-semibold text-[var(--text-primary)]">
                      タイミング・所要時間・緩急
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <label className="flex flex-col gap-0.5 text-[9px] text-[var(--text-secondary)]">
                        <span>開始 (ms)</span>
                        <input
                          type="number"
                          data-testid="trim-path-start-ms-input"
                          min={0}
                          step={100}
                          value={selected.startMs}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(selected.id, (prev) => ({
                              ...prev,
                              startMs: Math.max(0, Number(e.target.value) || 0),
                            }))
                          }
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[9px] text-[var(--text-secondary)]">
                        <span>表示尺 (ms)</span>
                        <input
                          type="number"
                          data-testid="trim-path-duration-ms-input"
                          min={100}
                          step={100}
                          value={selected.durationMs}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(selected.id, (prev) => ({
                              ...prev,
                              durationMs: Math.max(100, Number(e.target.value) || 100),
                            }))
                          }
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[9px] text-[var(--text-secondary)]">
                        <span>描き切り (ms)</span>
                        <input
                          type="number"
                          data-testid="trim-path-draw-duration-ms-input"
                          min={100}
                          max={selected.durationMs}
                          step={100}
                          value={effectiveDrawDurationMs(selected)}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(selected.id, (prev) => ({
                              ...prev,
                              drawDurationMs: Math.max(
                                100,
                                Math.min(prev.durationMs, Number(e.target.value) || 100),
                              ),
                            }))
                          }
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                        />
                      </label>
                    </div>
                    <label className="flex items-center justify-between gap-2 text-[9px] text-[var(--text-secondary)]">
                      <span>緩急イージング</span>
                      <select
                        data-testid="trim-path-easing-select"
                        value={selected.easing}
                        onChange={(e) =>
                          trimPathStoreActions.updateTrimPath(selected.id, (prev) => ({
                            ...prev,
                            easing: e.target.value as TrimPathEasingPreset,
                          }))
                        }
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                      >
                        {EASING_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* Path Anchors & Stroke Controls */}
                  <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                        経路頂点・曲がり方（{selected.anchors.length}点）
                      </span>
                      <button
                        type="button"
                        data-testid="trim-path-add-anchor-btn"
                        onClick={() => trimPathStoreActions.addAnchor(selected.id)}
                        className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                      >
                        <Plus className="h-2.5 w-2.5" />
                        <span>頂点追加</span>
                      </button>
                    </div>
                    <div className="space-y-1">
                      {selected.anchors.map((anchor, idx) => {
                        const rowKey = `${selected.id}-row-${anchor.x.toFixed(4)}-${anchor.y.toFixed(4)}-${idx + 1}`;
                        const isCurved =
                          anchor.handleInX != null ||
                          anchor.handleInY != null ||
                          anchor.handleOutX != null ||
                          anchor.handleOutY != null;
                        return (
                          <div
                            key={rowKey}
                            data-testid={`trim-path-anchor-row-${idx}`}
                            className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[9px]"
                          >
                            <span className="w-7 shrink-0 font-medium text-[var(--text-secondary)]">
                              P{idx + 1}
                            </span>
                            <label className="flex items-center gap-0.5 text-[var(--text-muted)]">
                              <span>X</span>
                              <input
                                type="number"
                                data-testid={`trim-path-anchor-x-${idx}`}
                                min={0}
                                max={100}
                                step={1}
                                value={Math.round(anchor.x * 100)}
                                onChange={(e) =>
                                  trimPathStoreActions.updateAnchor(selected.id, idx, {
                                    x: (Number(e.target.value) || 0) / 100,
                                  })
                                }
                                className="w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[9px] text-[var(--text-primary)] tabular-nums"
                              />
                            </label>
                            <label className="flex items-center gap-0.5 text-[var(--text-muted)]">
                              <span>Y</span>
                              <input
                                type="number"
                                data-testid={`trim-path-anchor-y-${idx}`}
                                min={0}
                                max={100}
                                step={1}
                                value={Math.round(anchor.y * 100)}
                                onChange={(e) =>
                                  trimPathStoreActions.updateAnchor(selected.id, idx, {
                                    y: (Number(e.target.value) || 0) / 100,
                                  })
                                }
                                className="w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[9px] text-[var(--text-primary)] tabular-nums"
                              />
                            </label>
                            <button
                              type="button"
                              data-testid={`trim-path-anchor-curve-${idx}`}
                              onClick={() =>
                                trimPathStoreActions.toggleAnchorSmoothCurve(selected.id, idx)
                              }
                              className={`ml-auto rounded-[2px] border px-1.5 py-0.5 text-[9px] ${
                                isCurved
                                  ? "border-[var(--accent-focus)] bg-[var(--bg-surface)] font-medium text-[var(--accent-focus)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {isCurved ? "曲線" : "角"}
                            </button>
                            {selected.anchors.length > 2 && (
                              <button
                                type="button"
                                data-testid={`trim-path-anchor-remove-${idx}`}
                                aria-label={`頂点 P${idx + 1} を削除`}
                                onClick={() => trimPathStoreActions.removeAnchor(selected.id, idx)}
                                className="text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                              >
                                <Trash2 className="h-2.5 w-2.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 pt-1">
                      <label className="flex items-center gap-1 text-[9px] text-[var(--text-secondary)]">
                        <span>線色</span>
                        <input
                          type="color"
                          data-testid="trim-path-stroke-color-input"
                          value={selected.strokeColorHex.slice(0, 7)}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(selected.id, (prev) => ({
                              ...prev,
                              strokeColorHex: e.target.value,
                            }))
                          }
                          className="h-5 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                        />
                      </label>
                      <label className="flex items-center gap-1 text-[9px] text-[var(--text-secondary)]">
                        <span>太さ</span>
                        <input
                          type="number"
                          data-testid="trim-path-stroke-width-input"
                          min={1}
                          max={80}
                          value={selected.strokeWidthPx}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(selected.id, (prev) => ({
                              ...prev,
                              strokeWidthPx: Math.max(1, Number(e.target.value) || 1),
                            }))
                          }
                          className="w-12 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                        />
                      </label>
                      <label className="flex items-center gap-1 text-[9px] text-[var(--text-secondary)]">
                        <input
                          type="checkbox"
                          data-testid="trim-path-dashed-checkbox"
                          checked={selected.dashed}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(selected.id, (prev) => ({
                              ...prev,
                              dashed: e.target.checked,
                            }))
                          }
                        />
                        <span>破線</span>
                      </label>
                    </div>
                  </div>

                  {/* Tip-Following Marker Controls */}
                  <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                    <div className="text-[10px] font-semibold text-[var(--text-primary)]">
                      先端追従印（アイコン・差し替え画像）
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {MARKER_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          data-testid={`trim-path-marker-kind-${opt.value}`}
                          onClick={() =>
                            trimPathStoreActions.updateMarker(selected.id, { kind: opt.value })
                          }
                          className={`rounded-[2px] border px-1 py-1 text-[9px] font-medium ${
                            selected.marker.kind === opt.value
                              ? "border-[var(--accent-focus)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {selected.marker.kind !== "none" && (
                      <>
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="flex items-center justify-between gap-1 text-[9px] text-[var(--text-secondary)]">
                            <span>サイズ (px)</span>
                            <input
                              type="number"
                              data-testid="trim-path-marker-size-input"
                              min={4}
                              max={256}
                              value={selected.marker.sizePx}
                              onChange={(e) =>
                                trimPathStoreActions.updateMarker(selected.id, {
                                  sizePx: Math.max(4, Number(e.target.value) || 4),
                                })
                              }
                              className="w-14 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                            />
                          </label>
                          {selected.marker.kind !== "image" && (
                            <label className="flex items-center justify-between gap-1 text-[9px] text-[var(--text-secondary)]">
                              <span>印の色</span>
                              <input
                                type="color"
                                data-testid="trim-path-marker-color-input"
                                value={selected.marker.colorHex.slice(0, 7)}
                                onChange={(e) =>
                                  trimPathStoreActions.updateMarker(selected.id, {
                                    colorHex: e.target.value,
                                  })
                                }
                                className="h-5 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                              />
                            </label>
                          )}
                        </div>

                        {selected.marker.kind === "image" && (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                data-testid="trim-path-marker-image-path-input"
                                placeholder="画像パス（例: /path/to/icon.png）"
                                value={selected.marker.imagePath ?? ""}
                                onChange={(e) =>
                                  trimPathStoreActions.updateMarker(selected.id, {
                                    imagePath: e.target.value,
                                  })
                                }
                                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[9px] text-[var(--text-primary)]"
                              />
                              <button
                                type="button"
                                data-testid="trim-path-marker-image-pick-btn"
                                onClick={() => fileInputRef.current?.click()}
                                className="flex shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[9px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                              >
                                <ImageIcon className="h-3 w-3" />
                                <span>選択</span>
                              </button>
                              <input
                                ref={fileInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                                onChange={handleMarkerImageFile}
                                className="hidden"
                              />
                            </div>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[9px] text-[var(--text-secondary)]">
                          <label className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              data-testid="trim-path-orient-checkbox"
                              checked={selected.marker.orientToPath}
                              onChange={(e) =>
                                trimPathStoreActions.updateMarker(selected.id, {
                                  orientToPath: e.target.checked,
                                })
                              }
                            />
                            <span>接線向き追従（進行方向へ回転）</span>
                          </label>
                          <label className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              data-testid="trim-path-visible-start-checkbox"
                              checked={selected.marker.visibleAtStart}
                              onChange={(e) =>
                                trimPathStoreActions.updateMarker(selected.id, {
                                  visibleAtStart: e.target.checked,
                                })
                              }
                            />
                            <span>始点から表示</span>
                          </label>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
