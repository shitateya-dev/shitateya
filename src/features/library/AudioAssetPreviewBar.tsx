import { AlertCircle, Pause, Play, Square, Volume2 } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  type AssetLibraryEntryDto_Serialize,
  commands,
  type NativeAudioStatusDto_Serialize,
} from "../../generated/bindings";

export interface NativeAudioPreviewAdapter {
  start: (entryId: string, startMs: number) => Promise<NativeAudioStatusDto_Serialize>;
  seek: (positionMs: number) => Promise<NativeAudioStatusDto_Serialize>;
  pause: () => Promise<NativeAudioStatusDto_Serialize>;
  stop: () => Promise<NativeAudioStatusDto_Serialize>;
  getStatus: () => Promise<NativeAudioStatusDto_Serialize>;
}

const DEFAULT_NATIVE_AUDIO_ADAPTER: NativeAudioPreviewAdapter = {
  start: (entryId, startMs) =>
    commands.nativeAudioStartLibraryPreview({
      entryId,
      startMs,
    }),
  seek: (positionMs) => commands.nativeAudioSeekLibraryPreview({ positionMs }),
  pause: () => commands.nativeAudioPause(),
  stop: () => commands.nativeAudioStop(),
  getStatus: () => commands.getNativeAudioStatus(),
};

export interface AudioAssetPreviewBarProps {
  readonly entry: AssetLibraryEntryDto_Serialize;
  readonly active: boolean;
  readonly sourceUrl?: string | null;
  readonly useNativeAudio?: boolean;
  readonly nativeAudioAdapter?: NativeAudioPreviewAdapter;
  readonly initialDurationSec?: number | null;
  readonly initialError?: string | null;
}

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

export function formatPreviewSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return "--:--";
  }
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

export function AudioAssetPreviewBar({
  entry,
  active,
  sourceUrl,
  useNativeAudio = false,
  nativeAudioAdapter,
  initialDurationSec = null,
  initialError = null,
}: AudioAssetPreviewBarProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [durationSec, setDurationSec] = useState<number | null>(
    initialDurationSec !== null && Number.isFinite(initialDurationSec) && initialDurationSec > 0
      ? initialDurationSec
      : null,
  );
  const [playbackMode, setPlaybackMode] = useState<"idle" | "native" | "file">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const activeEntryIdRef = useRef<string>(entry.id);
  const requestGenRef = useRef<number>(0);
  const adapter = nativeAudioAdapter ?? DEFAULT_NATIVE_AUDIO_ADAPTER;

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(
    (notifyNative = true) => {
      requestGenRef.current += 1;
      clearPollTimer();
      if (audioRef.current) {
        try {
          audioRef.current.pause();
          audioRef.current.currentTime = 0;
        } catch {
          // Ignore media reset errors during teardown.
        }
        audioRef.current = null;
      }
      if (notifyNative && useNativeAudio) {
        void adapter.stop().catch(() => {
          // Ignore stop failures during teardown.
        });
      }
      setIsPlaying(false);
      setIsPaused(false);
      setElapsedSec(0);
      setPlaybackMode("idle");
    },
    [adapter, clearPollTimer, useNativeAudio],
  );

  // Automatically stop and cancel any pending load/decode when switching entries or closing modal.
  useEffect(() => {
    if (activeEntryIdRef.current !== entry.id || !active) {
      stopPlayback(true);
      setDurationSec(
        initialDurationSec !== null && Number.isFinite(initialDurationSec) && initialDurationSec > 0
          ? initialDurationSec
          : null,
      );
      setErrorMessage(initialError);
      activeEntryIdRef.current = entry.id;
    }
  }, [active, entry.id, initialDurationSec, initialError, stopPlayback]);

  useEffect(() => {
    return () => {
      stopPlayback(true);
    };
  }, [stopPlayback]);

  // Preload real duration metadata when using HTML5 <audio> outside native desktop mode.
  useEffect(() => {
    if (!active || useNativeAudio || entry.kind !== "audio" || !isPlayableAudioUrl(sourceUrl)) {
      return;
    }
    if (typeof Audio === "undefined") return;
    let cancelled = false;
    const probe = new Audio();
    probe.preload = "metadata";
    probe.src = sourceUrl?.trim() ?? "";
    const onMeta = () => {
      if (!cancelled && Number.isFinite(probe.duration) && probe.duration > 0) {
        setDurationSec(probe.duration);
        setErrorMessage(null);
      }
    };
    const onErr = () => {
      if (!cancelled) {
        setErrorMessage(
          "音声ファイルの情報を読み込めませんでした（配信先または形式を確認してください）。",
        );
      }
    };
    probe.addEventListener("loadedmetadata", onMeta);
    probe.addEventListener("error", onErr);
    return () => {
      cancelled = true;
      probe.removeEventListener("loadedmetadata", onMeta);
      probe.removeEventListener("error", onErr);
      probe.src = "";
    };
  }, [active, entry.kind, sourceUrl, useNativeAudio]);

  const startNativePolling = useCallback(
    (gen: number) => {
      clearPollTimer();
      pollTimerRef.current = window.setInterval(() => {
        if (requestGenRef.current !== gen) {
          clearPollTimer();
          return;
        }
        void adapter
          .getStatus()
          .then((status) => {
            if (requestGenRef.current !== gen) return;
            if (status.error) {
              clearPollTimer();
              setErrorMessage(status.error);
              setIsPlaying(false);
              setIsPaused(false);
              setPlaybackMode("idle");
              return;
            }
            if (status.durationMs > 0) {
              setDurationSec(status.durationMs / 1000);
            }
            setElapsedSec(status.positionMs / 1000);
            if (!status.isPlaying) {
              clearPollTimer();
              setIsPlaying(false);
              setIsPaused(false);
              setPlaybackMode("idle");
              if (status.durationMs > 0 && status.positionMs >= status.durationMs) {
                setElapsedSec(0);
              }
            }
          })
          .catch((err: unknown) => {
            if (requestGenRef.current !== gen) return;
            clearPollTimer();
            const message = err instanceof Error ? err.message : String(err);
            setErrorMessage(`音声再生状態の取得に失敗しました: ${message}`);
            setIsPlaying(false);
            setIsPaused(false);
            setPlaybackMode("idle");
          });
      }, 100);
    },
    [adapter, clearPollTimer],
  );

  const startNativePlayback = useCallback(
    async (startSec: number) => {
      // Ensure HTML5 audio is completely stopped to prevent double playback.
      if (audioRef.current) {
        try {
          audioRef.current.pause();
          audioRef.current.currentTime = 0;
        } catch {
          // Ignore teardown errors.
        }
        audioRef.current = null;
      }

      const gen = requestGenRef.current + 1;
      requestGenRef.current = gen;
      setErrorMessage(null);
      setIsPaused(false);

      try {
        const status = await adapter.start(entry.id, Math.max(0, Math.round(startSec * 1000)));
        if (requestGenRef.current !== gen) {
          // Ignore stale decode completion without stopping the newer asset's playback.
          return;
        }
        if (status.durationMs > 0) {
          setDurationSec(status.durationMs / 1000);
        }
        if (!status.deviceAvailable || status.error || !status.isPlaying) {
          setIsPlaying(false);
          setPlaybackMode("idle");
          setErrorMessage(
            status.error ??
              status.deviceError ??
              "音声出力デバイスが利用できないため試聴再生できません。",
          );
          return;
        }
        setElapsedSec(status.positionMs / 1000);
        setPlaybackMode("native");
        setIsPlaying(true);
        startNativePolling(gen);
      } catch (err: unknown) {
        if (requestGenRef.current !== gen) return;
        const message = err instanceof Error ? err.message : String(err);
        setIsPlaying(false);
        setPlaybackMode("idle");
        setErrorMessage(`実音源の再生に失敗しました: ${message}`);
      }
    },
    [adapter, entry.id, startNativePolling],
  );

  const startHtmlAudioPlayback = useCallback(
    (startSec: number) => {
      if (!isPlayableAudioUrl(sourceUrl)) {
        setIsPlaying(false);
        setPlaybackMode("idle");
        setErrorMessage("この音声素材の実ファイル配信先が設定されていないため試聴できません。");
        return;
      }
      if (typeof Audio === "undefined") {
        setIsPlaying(false);
        setPlaybackMode("idle");
        setErrorMessage("この実行環境では音声再生機能が利用できません。");
        return;
      }

      const gen = requestGenRef.current + 1;
      requestGenRef.current = gen;
      setErrorMessage(null);

      try {
        const audio = new Audio(sourceUrl?.trim());
        audioRef.current = audio;

        audio.addEventListener("loadedmetadata", () => {
          if (requestGenRef.current !== gen || audioRef.current !== audio) return;
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setDurationSec(audio.duration);
          }
          if (startSec > 0 && Number.isFinite(startSec)) {
            try {
              audio.currentTime = Math.min(startSec, audio.duration || startSec);
            } catch {
              // Ignore seek before buffer ready.
            }
          }
        });
        audio.addEventListener("timeupdate", () => {
          if (requestGenRef.current !== gen || audioRef.current !== audio) return;
          setElapsedSec(audio.currentTime || 0);
        });
        audio.addEventListener("ended", () => {
          if (requestGenRef.current !== gen || audioRef.current !== audio) return;
          stopPlayback(false);
        });
        audio.addEventListener("error", () => {
          if (requestGenRef.current !== gen || audioRef.current !== audio) return;
          audioRef.current = null;
          setIsPlaying(false);
          setIsPaused(false);
          setPlaybackMode("idle");
          setErrorMessage(
            "実音源ファイルの読み込みまたはデコードに失敗しました（ファイル欠損または非対応形式の可能性があります）。",
          );
        });

        setPlaybackMode("file");
        setIsPaused(false);
        setIsPlaying(true);
        const maybePromise = audio.play();
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch((err: unknown) => {
            if (requestGenRef.current !== gen || audioRef.current !== audio) return;
            audioRef.current = null;
            setIsPlaying(false);
            setIsPaused(false);
            setPlaybackMode("idle");
            const message = err instanceof Error ? err.message : String(err);
            setErrorMessage(`実音源の再生を開始できませんでした: ${message}`);
          });
        }
      } catch (err: unknown) {
        audioRef.current = null;
        setIsPlaying(false);
        setIsPaused(false);
        setPlaybackMode("idle");
        const message = err instanceof Error ? err.message : String(err);
        setErrorMessage(`実音源の再生初期化に失敗しました: ${message}`);
      }
    },
    [sourceUrl, stopPlayback],
  );

  const handleTogglePlay = () => {
    if (isPlaying) {
      stopPlayback(true);
      return;
    }
    const startSec = isPaused ? elapsedSec : 0;
    if (useNativeAudio) {
      void startNativePlayback(startSec);
    } else {
      startHtmlAudioPlayback(startSec);
    }
  };

  const handlePause = () => {
    if (!isPlaying) return;
    if (useNativeAudio) {
      clearPollTimer();
      void adapter.pause().catch(() => undefined);
    } else if (audioRef.current) {
      try {
        audioRef.current.pause();
      } catch {
        // Ignore pause error.
      }
    }
    setIsPlaying(false);
    setIsPaused(true);
  };

  const handleSeekRatio = (ratio: number) => {
    if (!durationSec || durationSec <= 0) return;
    const clampedRatio = Math.max(0, Math.min(1, ratio));
    const targetSec = clampedRatio * durationSec;
    setElapsedSec(targetSec);
    if (useNativeAudio) {
      if (isPlaying || isPaused) {
        void adapter
          .seek(Math.round(targetSec * 1000))
          .then((status) => {
            if (status.error) setErrorMessage(status.error);
          })
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err);
            setErrorMessage(`シークに失敗しました: ${message}`);
          });
      }
    } else if (audioRef.current && audioRef.current.readyState >= 1) {
      try {
        audioRef.current.currentTime = targetSec;
      } catch {
        // Ignore invalid seek range.
      }
    }
  };

  const handleWaveformClick = (event: MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    handleSeekRatio((event.clientX - rect.left) / rect.width);
  };

  if (entry.kind !== "audio") {
    return null;
  }

  const progressPct =
    durationSec !== null && durationSec > 0
      ? Math.min(100, Math.round((elapsedSec / durationSec) * 100))
      : 0;
  const activeBarCount = Math.round((progressPct / 100) * WAVEFORM_BARS.length);
  const statusLabel = errorMessage
    ? "再生エラー"
    : playbackMode === "native" && isPlaying
      ? "実音源をネイティブ再生中"
      : playbackMode === "file" && isPlaying
        ? "実音源を再生中"
        : isPaused
          ? "一時停止中"
          : "取り込み前に実音を確認できます";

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
        <span className="text-[10px] text-[var(--text-secondary)]">{statusLabel}</span>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="asset-library-audio-play-btn"
          aria-pressed={isPlaying}
          aria-label={isPlaying ? `${entry.title} の試聴を停止` : `${entry.title} を試聴再生`}
          onClick={handleTogglePlay}
          className={`flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] border px-3 text-[11px] font-semibold transition-colors ${
            isPlaying
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              : "border-transparent bg-[var(--accent-focus)] text-[var(--accent-on-solid)] hover:brightness-110"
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
              <span>{isPaused ? "再開" : "試聴再生"}</span>
            </>
          )}
        </button>

        {isPlaying && (
          <button
            type="button"
            data-testid="asset-library-audio-pause-btn"
            aria-label={`${entry.title} の試聴を一時停止`}
            onClick={handlePause}
            className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Pause className="h-3 w-3" />
          </button>
        )}

        <div className="min-w-0 flex-1 space-y-1">
          <div
            role="slider"
            tabIndex={durationSec && durationSec > 0 ? 0 : -1}
            aria-label="試聴シークバー"
            aria-valuemin={0}
            aria-valuemax={durationSec ? Math.round(durationSec) : 0}
            aria-valuenow={Math.round(elapsedSec)}
            data-testid="asset-library-audio-waveform-seek"
            onClick={handleWaveformClick}
            onKeyDown={(event) => {
              if (!durationSec || durationSec <= 0) return;
              if (event.key === "ArrowRight") {
                handleSeekRatio((elapsedSec + 1) / durationSec);
              } else if (event.key === "ArrowLeft") {
                handleSeekRatio((elapsedSec - 1) / durationSec);
              }
            }}
            className={`flex h-[24px] items-end gap-[3px] rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 ${
              durationSec && durationSec > 0 ? "cursor-pointer" : "cursor-default"
            }`}
          >
            {WAVEFORM_BARS.map((bar, idx) => (
              <span
                key={`${entry.id}-${bar.id}`}
                className={`flex-1 rounded-[1px] transition-colors ${
                  idx < activeBarCount && (isPlaying || isPaused)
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
              {formatPreviewSeconds(durationSec !== null ? elapsedSec : null)} /{" "}
              {formatPreviewSeconds(durationSec)}
            </span>
          </div>
        </div>
      </div>

      {errorMessage && (
        <div
          role="alert"
          data-testid="asset-library-audio-error"
          className="flex items-start gap-1.5 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1.5 text-[10.5px] leading-snug text-[var(--btn-danger-fg)]"
        >
          <AlertCircle className="mt-[1px] h-3.5 w-3.5 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}
    </div>
  );
}
