import { Camera, ChevronDown, ChevronRight, Focus, Maximize2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import { DepthCameraStudioModal } from "./DepthCameraStudioModal";
import {
  DEPTH_PLANE_ROLE_PRESETS,
  evaluateDepthCameraAtMs,
  formatDepthRoleLabel,
} from "./depthCameraMath";
import { depthCameraStoreActions, useDepthCameraState } from "./depthCameraStore";

export interface DepthCameraPanelProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
}

/**
 * タイムライン「演出」タブ内の「多層カメラ（2.5D 奥行き・ピント移動）」セクション（Issue #496）。
 * 狭いサイドバーでは有効切替・選択素材の奥行きプリセット・状態要約だけに絞り、
 * 詳細な上面奥行きマップやカメラ＆ピント変化点の編集は広画面モーダルで快適に操作できる。
 */
export function DepthCameraPanel({ studio, selectedClip }: DepthCameraPanelProps) {
  const depthState = useDepthCameraState();
  const [open, setOpen] = useState(true);

  const timeline = studio.timeline;
  const activePlaneCount = useMemo(
    () => Object.values(depthState.clipPlanes).filter((p) => p.enabled).length,
    [depthState.clipPlanes],
  );
  const selectedPlane = selectedClip ? (depthState.clipPlanes[selectedClip.id] ?? null) : null;

  const evaluated = useMemo(
    () =>
      evaluateDepthCameraAtMs(
        depthState.camera,
        studio.playheadMs,
        depthState.clipPlanes,
        timeline?.width ?? 1280,
        timeline?.height ?? 720,
      ),
    [
      depthState.camera,
      depthState.clipPlanes,
      studio.playheadMs,
      timeline?.height,
      timeline?.width,
    ],
  );

  const safeFocusDistanceLabel = Number.isFinite(evaluated.focusDistance)
    ? evaluated.focusDistance.toFixed(1)
    : "—";
  const selectedDepthZ = selectedPlane?.depthZ;
  const hasFiniteSelectedDepth =
    typeof selectedDepthZ === "number" && Number.isFinite(selectedDepthZ);

  return (
    <section
      data-testid="pro-depth-camera-section"
      className="border-b border-[var(--border-default)]"
    >
      <button
        type="button"
        data-testid="depth-camera-section-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-2 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          )}
          <Camera className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">多層カメラ・ピント移動</span>
        </span>
        <span
          data-testid="depth-camera-status-badge"
          className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
            depthState.camera.enabled
              ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
          }`}
        >
          {depthState.camera.enabled ? `有効 · ${activePlaneCount} 層` : "平面"}
        </span>
      </button>

      {open && (
        <div className="space-y-2 bg-[var(--bg-panel)] px-2.5 py-2.5 text-[10.5px]">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
            <label className="flex min-w-0 cursor-pointer items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <input
                type="checkbox"
                data-testid="depth-camera-enable-checkbox"
                checked={depthState.camera.enabled}
                onChange={(e) => depthCameraStoreActions.setEnabled(e.target.checked)}
              />
              <span className="truncate">多層カメラを有効にする</span>
            </label>
            <span className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-secondary)] tabular-nums">
              <Focus className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
              <span>距離 {safeFocusDistanceLabel}</span>
            </span>
          </div>

          {selectedClip ? (
            <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className="min-w-0 truncate font-medium text-[var(--text-primary)]">
                  {selectedClip.name.trim() || "選択中の素材"}
                </span>
                <span className="shrink-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
                  {selectedPlane?.enabled && hasFiniteSelectedDepth
                    ? `${formatDepthRoleLabel(selectedDepthZ)} (Z=${selectedDepthZ.toFixed(1)})`
                    : selectedPlane?.enabled
                      ? "奥行き未定"
                      : "平面合成"}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {DEPTH_PLANE_ROLE_PRESETS.map((preset) => {
                  const isActive =
                    Boolean(selectedPlane?.enabled) &&
                    hasFiniteSelectedDepth &&
                    Math.abs(selectedDepthZ - preset.depthZ) < 0.05;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`depth-quick-${preset.id}`}
                      aria-pressed={isActive}
                      onClick={() => {
                        if (isActive && depthState.camera.enabled) {
                          return;
                        }
                        depthCameraStoreActions.setClipPlane(selectedClip.id, {
                          enabled: true,
                          depthZ: preset.depthZ,
                        });
                        if (!depthState.camera.enabled) {
                          depthCameraStoreActions.setEnabled(true);
                        }
                      }}
                      className={`min-h-[26px] rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                        isActive
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {preset.id === "foreground"
                        ? "前景"
                        : preset.id === "subject"
                          ? "人物"
                          : "背景"}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
              前景・人物・背景の各素材に奥行きを付け、1 台の視点とピントで撮影できます。
            </p>
          )}

          <button
            type="button"
            data-testid="depth-camera-open-studio-btn"
            onClick={() => depthCameraStoreActions.setStudioModalOpen(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-[3px] bg-[var(--accent-focus)] px-2.5 py-1.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110"
          >
            <Maximize2 className="h-3.5 w-3.5 shrink-0" />
            <span>広画面で多層カメラスタジオを開く</span>
          </button>
        </div>
      )}

      <DepthCameraStudioModal
        studio={studio}
        open={depthState.studioModalOpen}
        onClose={() => depthCameraStoreActions.setStudioModalOpen(false)}
      />
    </section>
  );
}
