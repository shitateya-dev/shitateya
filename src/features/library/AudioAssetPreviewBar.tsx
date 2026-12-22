import { Play, Square, Volume2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";

export interface AudioAssetPreviewBarProps {
  readonly entry: AssetLibraryEntryDto_Serialize;
  readonly active: boolean;
  readonly sourceUrl?: string | null;
}

const DEFAULT_PREVIEW_DURATION_SEC = 6;
const WAVEFORM_BARS: readonly { readonly id: string; readonly heightPct: number }[] = [
  { id: "w01", heightPct: 32 },
  { id: "w02", heightPct: 54 },
  { id: "w03", heightPct: 78 },
  { id: "w04", heightPct: 46 },
  { id: "w05", heightPct: 92 },
  { id: "w06", heightPct: 68 },
  { id: "w07", heightPct: 40 },
  { id: "w08", heightPct: 84 },
  { id: "w09", heightPct: 62 },
  { id: "w10", heightPct: 36 },
  { id: "w11", heightPct: 74 },
  { id: "w12", heightPct: 52 },
  { id: "w13", heightPct: 88 },
  { id: "w14", heightPct: 44 },
  { id: "w15", heightPct: 66 },
  { id: "w16", heightPct: 30 },
];

export function formatPreviewSeconds(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function isPlayableAudioUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  return (
    trimmed.startsWith("data:audio/") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("shitateya-media://")
  );
}

interface SynthSession {
  stop: () => void;
}

function tryStartSynthesizedPreview(durationSec: number): SynthSession | null {
  try {
    const AudioCtx =
      globalThis.AudioContext ||
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    masterGain.gain.exponentialRampToValueAtTime(0.09, ctx.currentTime + 0.12);
    masterGain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + durationSec);
    masterGain.connect(ctx.destination);

    // Gentle felt-piano triad progression suitable for quick auditioning.
    const freqs = [261.63, 329.63, 392.0, 493.88];
    const oscillators: OscillatorNode[] = freqs.map((freq, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? "sine" : "triangle";
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      osc.connect(masterGain);
      osc.start();
      return osc;
    });

    let stopped = false;
    return {
      stop() {
        if (stopped) return;
        stopped = true;
        try {
          for (const osc of oscillators) {
            osc.stop();
          }
          void ctx.close();
        } catch {
          // Ignore teardown errors when browser suspends audio context.
        }
      },
    };
  } catch {
    return null;
  }
}

export function AudioAssetPreviewBar({ entry, active, sourceUrl }: AudioAssetPreviewBarProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [durationSec, setDurationSec] = useState(DEFAULT_PREVIEW_DURATION_SEC);
  const [playbackMode, setPlaybackMode] = useState<"idle" | "file" | "synth" | "silent">("idle");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const synthRef = useRef<SynthSession | null>(null);
  const timerRef = useRef<number | null>(null);
  const activeEntryIdRef = useRef<string>(entry.id);

  const stopPlayback = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (synthRef.current) {
      synthRef.current.stop();
      synthRef.current = null;
    }
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {
        // Ignore media reset errors in restricted environments.
      }
      audioRef.current = null;
    }
    setIsPlaying(false);
    setElapsedSec(0);
    setPlaybackMode("idle");
  }, []);

  // Automatically stop when switching entries, leaving detail mode, or closing modal.
  useEffect(() => {
    if (activeEntryIdRef.current !== entry.id || !active) {
      stopPlayback();
      activeEntryIdRef.current = entry.id;
    }
  }, [active, entry.id, stopPlayback]);

  useEffect(() => {
    return () => {
      stopPlayback();
    };
  }, [stopPlayback]);

  const startTimerFallback = useCallback(
    (mode: "synth" | "silent", targetDuration: number) => {
      setDurationSec(targetDuration);
      setPlaybackMode(mode);
      setIsPlaying(true);
      setElapsedSec(0);
      const startedAt = Date.now();
      timerRef.current = window.setInterval(() => {
        const elapsed = (Date.now() - startedAt) / 1000;
        if (elapsed >= targetDuration) {
          stopPlayback();
          return;
        }
        setElapsedSec(elapsed);
      }, 100);
    },
    [stopPlayback],
  );

  const handleTogglePlay = () => {
    if (isPlaying) {
      stopPlayback();
      return;
    }

    stopPlayback();

    if (isPlayableAudioUrl(sourceUrl) && typeof Audio !== "undefined") {
      try {
        const audio = new Audio(sourceUrl?.trim());
        audioRef.current = audio;
        audio.addEventListener("loadedmetadata", () => {
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setDurationSec(audio.duration);
          }
        });
        audio.addEventListener("timeupdate", () => {
          setElapsedSec(audio.currentTime || 0);
        });
        audio.addEventListener("ended", () => {
          stopPlayback();
        });
        audio.addEventListener("error", () => {
          if (audioRef.current === audio) {
            audioRef.current = null;
            const synth = tryStartSynthesizedPreview(DEFAULT_PREVIEW_DURATION_SEC);
            synthRef.current = synth;
            startTimerFallback(synth ? "synth" : "silent", DEFAULT_PREVIEW_DURATION_SEC);
          }
        });
        setPlaybackMode("file");
        setIsPlaying(true);
        const maybePromise = audio.play();
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch(() => {
            if (audioRef.current === audio) {
              audioRef.current = null;
              const synth = tryStartSynthesizedPreview(DEFAULT_PREVIEW_DURATION_SEC);
              synthRef.current = synth;
              startTimerFallback(synth ? "synth" : "silent", DEFAULT_PREVIEW_DURATION_SEC);
            }
          });
        }
        return;
      } catch {
        audioRef.current = null;
      }
    }

    const synth = tryStartSynthesizedPreview(DEFAULT_PREVIEW_DURATION_SEC);
    synthRef.current = synth;
    startTimerFallback(synth ? "synth" : "silent", DEFAULT_PREVIEW_DURATION_SEC);
  };

  if (entry.kind !== "audio") {
    return null;
  }

  const progressPct =
    durationSec > 0 ? Math.min(100, Math.round((elapsedSec / durationSec) * 100)) : 0;
  const activeBarCount = Math.round((progressPct / 100) * WAVEFORM_BARS.length);

  return (
    <div
      data-testid="asset-library-audio-preview"
      data-audio-playing={isPlaying ? "true" : "false"}
      data-audio-mode={playbackMode}
      className="space-y-2 rounded-[6px] border border-[var(--tone-emerald-border)] bg-[var(--bg-panel)] p-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
          <Volume2 className="h-3.5 w-3.5 shrink-0 text-[var(--tone-emerald-fg)]" />
          <span>音声試聴プレビュー</span>
        </span>
        <span className="text-[10px] text-[var(--text-secondary)]">
          {playbackMode === "file"
            ? "実音源を再生中"
            : playbackMode === "synth"
              ? "プレビュー音を再生中"
              : playbackMode === "silent"
                ? "波形プレビュー再生中"
                : "取り込み前に音を確認できます"}
        </span>
      </div>

      <div className="flex items-center gap-2.5">
        <button
          type="button"
          data-testid="asset-library-audio-play-btn"
          aria-pressed={isPlaying}
          aria-label={isPlaying ? `${entry.title} の試聴を停止` : `${entry.title} を試聴再生`}
          onClick={handleTogglePlay}
          className={`flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-3 text-[11px] font-semibold transition-colors ${
            isPlaying
              ? "border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              : "bg-[var(--accent-focus)] text-[var(--accent-on-solid)] hover:brightness-110"
          }`}
        >
          {isPlaying ? (
            <>
              <Square className="h-3 w-3 fill-current" />
              <span>停止</span>
            </>
          ) : (
            <>
              <Play className="h-3 w-3 fill-current" />
              <span>試聴再生</span>
            </>
          )}
        </button>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex h-[24px] items-end gap-[3px] rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1">
            {WAVEFORM_BARS.map((bar, idx) => (
              <span
                key={`${entry.id}-${bar.id}`}
                className={`flex-1 rounded-[1px] transition-colors ${
                  isPlaying && idx < activeBarCount
                    ? "bg-[var(--accent-focus)]"
                    : "bg-[var(--border-default)]"
                }`}
                style={{ height: `${bar.heightPct}%` }}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            <div
              role="progressbar"
              aria-label="試聴再生の進行"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct}
              className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--bg-canvas)]"
            >
              <div
                className="h-full bg-[var(--accent-focus)] transition-all duration-100"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <span
              data-testid="asset-library-audio-time"
              className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {formatPreviewSeconds(elapsedSec)} / {formatPreviewSeconds(durationSec)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
