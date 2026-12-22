import { ChevronDown, ChevronRight, Layers2, Maximize2, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import {
  collectTrackMatteVideoClipEntries,
  findTrackMatteModeMeta,
  isTrackMatteActive,
  type TrackMatteMode,
} from "./trackMatteMath";
import { trackMatteStoreActions, useTrackMatteState } from "./trackMatteStore";

export interface TrackMattePanelProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
}

export function TrackMattePanel({ studio, selectedClip }: TrackMattePanelProps) {
  const [open, setOpen] = useState(true);
  const matteState = useTrackMatteState();
  const timeline = studio.timeline;

  const videoEntries = useMemo(() => collectTrackMatteVideoClipEntries(timeline), [timeline]);

  const activeEntry = useMemo(() => {
    if (selectedClip && videoEntries.some((e) => e.clip.id === selectedClip.id)) {
      return videoEntries.find((e) => e.clip.id === selectedClip.id) ?? null;
    }
    return videoEntries[0] ?? null;
  }, [selectedClip, videoEntries]);

  const activeSpec = activeEntry ? (matteState.clipMattes[activeEntry.clip.id] ?? null) : null;
  const isActive = isTrackMatteActive(activeSpec);
  const activeModeMeta = activeSpec ? findTrackMatteModeMeta(activeSpec.mode) : null;
  const matteSourceEntry = activeSpec
    ? (videoEntries.find((e) => e.clip.id === activeSpec.matteClipId) ?? null)
    : null;

  const activeCount = useMemo(
    () => Object.values(matteState.clipMattes).filter((spec) => isTrackMatteActive(spec)).length,
    [matteState.clipMattes],
  );

  const badgeText = isActive
    ? (activeModeMeta?.shortLabel ?? "適用中")
    : activeCount > 0
      ? `${activeCount} 件適用`
      : "なし";

  const handleQuickMode = (mode: TrackMatteMode) => {
    if (!activeEntry || !activeSpec) return;
    trackMatteStoreActions.setClipTrackMatte(
      activeEntry.clip.id,
      { ...activeSpec, mode, enabled: true },
      timeline,
    );
  };

  return (
    <section data-testid="pro-track-matte-section">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >
        <span className="flex items-center gap-1">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
          <Layers2 className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>トラックマット（型抜き・反転）</span>
        </span>
        <span
          className={`shrink-0 rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium ${
            isActive || activeCount > 0
              ? "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              : "text-[var(--text-muted)]"
          }`}
        >
          {badgeText}
        </span>
      </button>

      {open && (
        <div className="space-y-2 bg-[var(--bg-panel)] px-2.5 py-2 text-[11px]">
          <p className="text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
            動く文字や図形を型にして、内側または外側だけに別映像を表示します。形と映像は独立して差し替えできます。
          </p>

          {activeEntry && isActive && activeSpec && (
            <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
              <div className="flex items-center justify-between gap-2 text-[10.5px]">
                <span className="truncate font-semibold text-[var(--text-primary)]">
                  {activeEntry.displayName}
                </span>
                <button
                  type="button"
                  data-testid="track-matte-panel-clear-btn"
                  onClick={() =>
                    trackMatteStoreActions.setClipTrackMatte(activeEntry.clip.id, null, timeline)
                  }
                  className="flex shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  <span>解除</span>
                </button>
              </div>
              <div className="truncate text-[10px] text-[var(--text-secondary)]">
                型にする素材: {matteSourceEntry ? matteSourceEntry.displayName : "未選択"}
              </div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="track-matte-quick-alpha"
                  onClick={() => handleQuickMode("alpha")}
                  className={`rounded-[3px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                    activeSpec.mode === "alpha"
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  内側のみ（通常）
                </button>
                <button
                  type="button"
                  data-testid="track-matte-quick-alpha-inv"
                  onClick={() => handleQuickMode("alpha_inverted")}
                  className={`rounded-[3px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                    activeSpec.mode === "alpha_inverted"
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  外側のみ（反転）
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            data-testid="track-matte-open-studio-btn"
            onClick={() => trackMatteStoreActions.openStudioModal(activeEntry?.clip.id ?? null)}
            className="flex w-full items-center justify-center gap-1.5 rounded-[3px] bg-[var(--accent-focus)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span>広画面でトラックマットスタジオを開く</span>
          </button>
        </div>
      )}
    </section>
  );
}
