import {
  ChevronDown,
  ChevronRight,
  CloudRain,
  Eye,
  EyeOff,
  Plus,
  Shuffle,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import {
  effectiveDensityAtMs,
  MAX_PARTICLE_DENSITY,
  type ParticleKind,
  type ParticleLayerDepth,
} from "./particleMath";
import { particleStoreActions, useParticleLayerState } from "./particleStore";

export interface ParticleLayerPanelProps {
  studio: StudioStateController;
}

const KIND_LABELS: Record<ParticleKind, string> = {
  rain: "雨",
  confetti: "紙吹雪",
};

const DEPTH_LABELS: Record<ParticleLayerDepth, string> = {
  behind: "人物の奥（背面）",
  front: "人物の手前（前面）",
};

export function ParticleLayerPanel({ studio }: ParticleLayerPanelProps) {
  const { particleLayers, selectedId, canUndo, lastError } = useParticleLayerState();
  const [open, setOpen] = useState(true);
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<{ layerId: string; value: string } | null>(null);

  const selected = useMemo(
    () => particleLayers.find((p) => p.id === selectedId) ?? particleLayers[0] ?? null,
    [particleLayers, selectedId],
  );

  const displayedName =
    selected && nameDraft && nameDraft.layerId === selected.id
      ? nameDraft.value
      : (selected?.name ?? "");

  const commitNameDraft = (layerId: string) => {
    if (nameDraft && nameDraft.layerId === layerId) {
      particleStoreActions.updateLayer(
        layerId,
        (prev) => ({
          ...prev,
          name: nameDraft.value,
        }),
        { gestureKey: `name:${layerId}` },
      );
      setNameDraft(null);
    }
    particleStoreActions.endHistoryGesture(`name:${layerId}`);
  };

  const defaultDurationMs = Math.max(3000, studio.timeline?.totalDurationMs ?? 3000);
  const currentDensity = selected ? effectiveDensityAtMs(selected, studio.playheadMs) : 0;

  return (
    <section
      data-testid="pro-particle-layer-section"
      className="border-b border-[var(--border-default)]"
    >
      <button
        type="button"
        data-testid="particle-section-toggle"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-2 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          )}
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">雨・紙吹雪（パーティクル）</span>
        </span>
        <span
          data-testid="particle-count-badge"
          className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--text-secondary)] tabular-nums"
        >
          {particleLayers.length} 件
        </span>
      </button>

      {open && (
        <div className="space-y-2.5 bg-[var(--bg-panel)] px-2.5 py-2.5 text-[10px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="particle-add-rain-btn"
              onClick={() =>
                particleStoreActions.addPreset(
                  "rain",
                  "behind",
                  studio.playheadMs,
                  defaultDurationMs,
                )
              }
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              <CloudRain className="h-3 w-3" />
              <span>雨を追加</span>
            </button>
            <button
              type="button"
              data-testid="particle-add-confetti-btn"
              onClick={() =>
                particleStoreActions.addPreset(
                  "confetti",
                  "front",
                  studio.playheadMs,
                  defaultDurationMs,
                )
              }
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              <Plus className="h-3 w-3" />
              <span>紙吹雪を追加</span>
            </button>
            <button
              type="button"
              data-testid="particle-undo-btn"
              disabled={!canUndo}
              onClick={() => particleStoreActions.undo()}
              title="直前のパーティクル変更を取り消す"
              className="ml-auto flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Undo2 className="h-3 w-3" />
              <span>元に戻す</span>
            </button>
          </div>

          {lastError && (
            <div
              role="alert"
              data-testid="particle-save-error"
              className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[9.5px] text-[var(--btn-danger-fg)]"
            >
              <span>{lastError}</span>
              <button
                type="button"
                data-testid="particle-save-error-dismiss"
                aria-label="保存エラーを閉じる"
                onClick={() => particleStoreActions.clearLastError()}
                className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] px-1 py-0.5 text-[9px] font-medium hover:bg-[var(--btn-danger-bg-hover)]"
              >
                閉じる
              </button>
            </div>
          )}

          {particleLayers.length === 0 ? (
            <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[10px] leading-relaxed text-[var(--text-muted)]">
              同じコマに戻れば必ず同じ位置・回転・色で雨や紙吹雪を再現できます。人物の奥と手前に分けて重ねられます。
            </div>
          ) : (
            <div className="space-y-1">
              {particleLayers.map((layer) => {
                const isSelected = selected?.id === layer.id;
                return (
                  <div
                    key={layer.id}
                    data-testid="particle-layer-row"
                    className={`flex items-center gap-1.5 rounded-[2px] border px-2 py-1 ${
                      isSelected
                        ? "border-[var(--accent-focus)] bg-[var(--bg-elevated)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    }`}
                  >
                    <button
                      type="button"
                      data-testid="particle-layer-toggle-enabled"
                      aria-label={`${layer.name} の表示を切替`}
                      onClick={() =>
                        particleStoreActions.updateLayer(layer.id, (prev) => ({
                          ...prev,
                          enabled: !prev.enabled,
                        }))
                      }
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      {layer.enabled ? (
                        <Eye className="h-3 w-3 text-[var(--accent-focus)]" />
                      ) : (
                        <EyeOff className="h-3 w-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => particleStoreActions.selectLayer(layer.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {layer.name}
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-[9px] text-[var(--text-secondary)]">
                        {layer.depth === "behind" ? "奥" : "手前"}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="particle-layer-remove-btn"
                      aria-label={`${layer.name} を削除`}
                      onClick={() => particleStoreActions.removeLayer(layer.id)}
                      className="text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {selected && (
            <div className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
              <div className="grid grid-cols-[64px_1fr] items-center gap-1.5">
                <label htmlFor="particle-name-input" className="text-[var(--text-secondary)]">
                  名前
                </label>
                <input
                  id="particle-name-input"
                  data-testid="particle-name-input"
                  type="text"
                  value={displayedName}
                  onFocus={() => {
                    particleStoreActions.beginHistoryGesture(`name:${selected.id}`);
                    setNameDraft({ layerId: selected.id, value: selected.name });
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setNameDraft({ layerId: selected.id, value: nextVal });
                    // Defer empty-string fallback until blur/Enter so select-all + delete does not snap to default name.
                    if (nextVal.trim().length > 0) {
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          name: nextVal,
                        }),
                        { gestureKey: `name:${selected.id}` },
                      );
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={() => commitNameDraft(selected.id)}
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {(["rain", "confetti"] as ParticleKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    data-testid={`particle-kind-${kind}`}
                    onClick={() =>
                      particleStoreActions.updateLayer(selected.id, (prev) => ({
                        ...prev,
                        kind,
                      }))
                    }
                    className={`rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
                      selected.kind === kind
                        ? "border-[var(--accent-focus)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {KIND_LABELS[kind]}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {(["behind", "front"] as ParticleLayerDepth[]).map((depth) => (
                  <button
                    key={depth}
                    type="button"
                    data-testid={`particle-depth-${depth}`}
                    onClick={() =>
                      particleStoreActions.updateLayer(selected.id, (prev) => ({
                        ...prev,
                        depth,
                      }))
                    }
                    className={`rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
                      selected.depth === depth
                        ? "border-[var(--accent-focus)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {DEPTH_LABELS[depth]}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5 pt-1">
                <label className="block space-y-0.5">
                  <span className="flex justify-between text-[var(--text-secondary)]">
                    <span>向き（角度）</span>
                    <span className="tabular-nums text-[var(--text-primary)]">
                      {selected.angleDeg.toFixed(0)}°
                    </span>
                  </span>
                  <input
                    type="range"
                    data-testid="particle-angle-slider"
                    min={-75}
                    max={75}
                    step={1}
                    value={selected.angleDeg}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`angle:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`angle:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`angle:${selected.id}`)
                    }
                    onKeyUp={() => particleStoreActions.endHistoryGesture(`angle:${selected.id}`)}
                    onBlur={() => particleStoreActions.endHistoryGesture(`angle:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          angleDeg: Number(e.target.value),
                        }),
                        { gestureKey: `angle:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className="flex justify-between text-[var(--text-secondary)]">
                    <span>横風</span>
                    <span className="tabular-nums text-[var(--text-primary)]">
                      {selected.windSpeed.toFixed(2)}
                    </span>
                  </span>
                  <input
                    type="range"
                    data-testid="particle-wind-slider"
                    min={-2}
                    max={2}
                    step={0.05}
                    value={selected.windSpeed}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`wind:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`wind:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`wind:${selected.id}`)
                    }
                    onKeyUp={() => particleStoreActions.endHistoryGesture(`wind:${selected.id}`)}
                    onBlur={() => particleStoreActions.endHistoryGesture(`wind:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          windSpeed: Number(e.target.value),
                        }),
                        { gestureKey: `wind:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </label>

                <div className="block space-y-0.5">
                  <span className="flex items-center justify-between gap-1 text-[var(--text-secondary)]">
                    <span>基本の量（現在位置: {currentDensity} 粒）</span>
                    <input
                      type="number"
                      aria-label="基本の粒数"
                      data-testid="particle-density-input"
                      min={0}
                      max={MAX_PARTICLE_DENSITY}
                      step={5}
                      value={selected.density}
                      onChange={(e) =>
                        particleStoreActions.updateLayer(selected.id, (prev) => ({
                          ...prev,
                          density: Number(e.target.value),
                        }))
                      }
                      className="w-16 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-right text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </span>
                  <input
                    type="range"
                    data-testid="particle-density-slider"
                    min={0}
                    max={MAX_PARTICLE_DENSITY}
                    step={5}
                    value={selected.density}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`density:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`density:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`density:${selected.id}`)
                    }
                    onKeyUp={() => particleStoreActions.endHistoryGesture(`density:${selected.id}`)}
                    onBlur={() => particleStoreActions.endHistoryGesture(`density:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          density: Number(e.target.value),
                        }),
                        { gestureKey: `density:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </div>

                <label className="block space-y-0.5">
                  <span className="flex justify-between text-[var(--text-secondary)]">
                    <span>大きさ</span>
                    <span className="tabular-nums text-[var(--text-primary)]">
                      {selected.sizePx.toFixed(0)} px
                    </span>
                  </span>
                  <input
                    type="range"
                    data-testid="particle-size-slider"
                    min={2}
                    max={64}
                    step={1}
                    value={selected.sizePx}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`size:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`size:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`size:${selected.id}`)
                    }
                    onKeyUp={() => particleStoreActions.endHistoryGesture(`size:${selected.id}`)}
                    onBlur={() => particleStoreActions.endHistoryGesture(`size:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          sizePx: Number(e.target.value),
                        }),
                        { gestureKey: `size:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className="flex justify-between text-[var(--text-secondary)]">
                    <span>落下速度</span>
                    <span className="tabular-nums text-[var(--text-primary)]">
                      {selected.speed.toFixed(2)}
                    </span>
                  </span>
                  <input
                    type="range"
                    data-testid="particle-speed-slider"
                    min={0.1}
                    max={4}
                    step={0.05}
                    value={selected.speed}
                    onPointerDown={() =>
                      particleStoreActions.beginHistoryGesture(`speed:${selected.id}`)
                    }
                    onPointerUp={() =>
                      particleStoreActions.endHistoryGesture(`speed:${selected.id}`)
                    }
                    onPointerCancel={() =>
                      particleStoreActions.endHistoryGesture(`speed:${selected.id}`)
                    }
                    onKeyUp={() => particleStoreActions.endHistoryGesture(`speed:${selected.id}`)}
                    onBlur={() => particleStoreActions.endHistoryGesture(`speed:${selected.id}`)}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(
                        selected.id,
                        (prev) => ({
                          ...prev,
                          speed: Number(e.target.value),
                        }),
                        { gestureKey: `speed:${selected.id}` },
                      )
                    }
                    className="w-full accent-[var(--accent-focus)]"
                  />
                </label>

                <div className="grid grid-cols-[64px_1fr_auto] items-center gap-1.5 pt-0.5">
                  <label htmlFor="particle-seed-input" className="text-[var(--text-secondary)]">
                    シード値
                  </label>
                  <input
                    id="particle-seed-input"
                    data-testid="particle-seed-input"
                    type="number"
                    min={0}
                    max={2147483647}
                    value={selected.seed}
                    onChange={(e) =>
                      particleStoreActions.updateLayer(selected.id, (prev) => ({
                        ...prev,
                        seed: Math.max(0, Math.round(Number(e.target.value) || 0)),
                      }))
                    }
                    className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="particle-seed-randomize-btn"
                    onClick={() =>
                      particleStoreActions.updateLayer(selected.id, (prev) => ({
                        ...prev,
                        seed: (prev.seed * 1103515245 + 12345) & 0x7fffffff,
                      }))
                    }
                    title="別の初期値で配置を変える"
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                  >
                    <Shuffle className="h-3 w-3" />
                  </button>
                </div>

                {selected.kind === "rain" && (
                  <div className="grid grid-cols-[64px_1fr] items-center gap-1.5">
                    <label htmlFor="particle-color-input" className="text-[var(--text-secondary)]">
                      雨の色
                    </label>
                    <input
                      id="particle-color-input"
                      type="color"
                      value={selected.colorHex}
                      onChange={(e) =>
                        particleStoreActions.updateLayer(selected.id, (prev) => ({
                          ...prev,
                          colorHex: e.target.value,
                        }))
                      }
                      className="h-6 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                    />
                  </div>
                )}
              </div>

              {/* Density override intervals */}
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--text-primary)]">途中区間の量変更</span>
                  <button
                    type="button"
                    data-testid="particle-add-override-btn"
                    onClick={() => particleStoreActions.addDensityOverride(selected.id)}
                    className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    <span>区間追加</span>
                  </button>
                </div>
                <p className="text-[9px] leading-relaxed text-[var(--text-muted)]">
                  変更前の区間の粒は位置・番号を変えずに維持されます。
                </p>
                {overrideError && (
                  <div
                    role="alert"
                    data-testid="particle-override-error"
                    className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[9px] text-[var(--btn-danger-fg)]"
                  >
                    {overrideError}
                  </div>
                )}
                {selected.densityOverrides.length === 0 ? (
                  <div className="text-[9px] text-[var(--text-muted)]">
                    全体で同じ量（{selected.density} 粒）です。
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div
                      aria-hidden="true"
                      className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-1 px-1 text-[9px] text-[var(--text-secondary)]"
                    >
                      <span>開始 (ms)</span>
                      <span>終了 (ms)</span>
                      <span>粒数</span>
                      <span className="w-3" />
                    </div>
                    {selected.densityOverrides.map((ov) => (
                      <div
                        key={ov.id}
                        data-testid="particle-override-row"
                        className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
                      >
                        <input
                          type="number"
                          aria-label="開始ミリ秒"
                          data-testid="particle-override-start"
                          min={0}
                          step={100}
                          value={ov.startMs}
                          onChange={(e) => {
                            const res = particleStoreActions.updateDensityOverride(
                              selected.id,
                              ov.id,
                              { startMs: Number(e.target.value) },
                            );
                            setOverrideError(res.ok ? null : (res.error ?? null));
                          }}
                          className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[9px] tabular-nums text-[var(--text-primary)]"
                        />
                        <input
                          type="number"
                          aria-label="終了ミリ秒"
                          data-testid="particle-override-end"
                          min={100}
                          step={100}
                          value={ov.endMs}
                          onChange={(e) => {
                            const res = particleStoreActions.updateDensityOverride(
                              selected.id,
                              ov.id,
                              { endMs: Number(e.target.value) },
                            );
                            setOverrideError(res.ok ? null : (res.error ?? null));
                          }}
                          className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[9px] tabular-nums text-[var(--text-primary)]"
                        />
                        <input
                          type="number"
                          aria-label="区間の粒数"
                          data-testid="particle-override-density"
                          min={0}
                          max={MAX_PARTICLE_DENSITY}
                          step={5}
                          value={ov.density}
                          onChange={(e) => {
                            const res = particleStoreActions.updateDensityOverride(
                              selected.id,
                              ov.id,
                              { density: Number(e.target.value) },
                            );
                            setOverrideError(res.ok ? null : (res.error ?? null));
                          }}
                          className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[9px] tabular-nums text-[var(--text-primary)]"
                        />
                        <button
                          type="button"
                          data-testid="particle-override-remove"
                          aria-label="区間を削除"
                          onClick={() => {
                            setOverrideError(null);
                            particleStoreActions.removeDensityOverride(selected.id, ov.id);
                          }}
                          className="text-[var(--text-muted)] hover:text-[var(--btn-danger-fg)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
