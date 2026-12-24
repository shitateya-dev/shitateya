import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Play,
  Redo2,
  Square,
  Undo2,
  Upload,
  Waves,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { AudioBufferSourceNodeLike, AudioContextLike } from "./fairlightWebAudioEngine";
import {
  computeSpectralRestoration,
  exportSpectralReportCsv,
  exportSpectralReportMarkdown,
  exportSpectralReportSvg,
  formatFiniteOrDash,
  getHumHarmonicFrequencies,
  getSpectralPreset,
  getSpectrogramCanvasPalette,
  SPECTRAL_DEFAULT_SAMPLE_RATE_HZ,
  SPECTRAL_DURATION_SEC,
  SPECTRAL_MAX_HARMONICS,
  SPECTRAL_MIN_HARMONICS,
  SPECTRAL_MIN_LEARN_SPAN_SEC,
  SPECTRAL_PRESETS,
  SPECTRAL_SIMULATION_LABEL,
  type SpectralAbMode,
  type SpectralHumMode,
  type SpectralLearnMode,
  type SpectralPresetId,
  type SpectralRestorationParams,
  spectrogramDbToHex,
  synthesizeSpectralPreviewPcm,
} from "./spectralRestorationEngine";
import {
  exportSpectralPackJson,
  MAX_SPECTRAL_PACK_BYTES,
  spectralRestorationActions,
  useSpectralRestorationState,
  validateSpectralPackJson,
} from "./spectralRestorationStore";

type SpectralAudioSourceLike = AudioBufferSourceNodeLike & {
  onended?: (() => void) | null;
};

export interface SpectralRestorationPanelProps {
  projectId?: string;
  projectName?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
  sampleRateHz?: number;
  inputSamples?: Float32Array | null;
  audioContextFactory?: () => AudioContextLike | null;
  compact?: boolean;
  className?: string;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const BTN_CLASS = `inline-flex h-[24px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`;

const PRIMARY_BTN_CLASS = `inline-flex h-[24px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] transition-colors hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLASS}`;

const ACTIVE_TAB_CLASS =
  "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]";

const INPUT_CLASS = `h-[24px] min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_BTN_CLASS}`;

const URL_REVOKE_DELAY_MS = 1_500;

function createDefaultAudioContext(): AudioContextLike | null {
  try {
    const g = globalThis as {
      AudioContext?: new () => AudioContextLike;
      webkitAudioContext?: new () => AudioContextLike;
    };
    const Ctor = g.AudioContext ?? g.webkitAudioContext;
    if (!Ctor) return null;
    return new Ctor();
  } catch {
    return null;
  }
}

function detectTheme(el: HTMLElement | null): "dark" | "light" {
  try {
    const host = el?.closest?.("[data-theme]");
    if (host?.getAttribute("data-theme") === "light") return "light";
    if (typeof document !== "undefined") {
      if (document.documentElement?.getAttribute("data-theme") === "light") return "light";
    }
  } catch {
    // ignore in minimal harnesses
  }
  return "dark";
}

function parseStrictDraftNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed === "-" || trimmed === "." || trimmed === "+") return null;
  if (/^(?:nan|[+-]?infinity)$/i.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return null;
  return Object.is(n, -0) ? 0 : n;
}

/**
 * Only intercepts plain Enter/Space on custom button-like elements.
 * Never blocks Ctrl+S, Alt+1, Meta combos, repeated keys, or IME composition.
 */
function shouldActivateButtonKey(ev: ReactKeyboardEvent<HTMLElement>): boolean {
  if (isImeComposingKeyEvent(ev)) return false;
  if (ev.repeat || ev.altKey || ev.ctrlKey || ev.metaKey) return false;
  return ev.key === "Enter" || ev.key === " ";
}

function clampMeterPct(value: number, maxDb: number): number {
  if (!Number.isFinite(value) || maxDb <= 0) return 0;
  return Math.max(0, Math.min(100, (value / maxDb) * 100));
}

function resolveCanvasPaletteFromTheme(
  el: HTMLElement | null,
  theme: "dark" | "light",
): { bg: string; fg: string; muted: string; grid: string; accent: string; learn: string } {
  const fallback = getSpectrogramCanvasPalette(theme);
  try {
    if (typeof getComputedStyle !== "function") return fallback;
    const host = el ?? (typeof document !== "undefined" ? document.documentElement : null);
    if (!host) return fallback;
    const style = getComputedStyle(host);
    const read = (name: string, fb: string) => {
      const val = style.getPropertyValue(name)?.trim();
      return val && val.length > 0 ? val : fb;
    };
    return {
      bg: read("--meter-well-bg", fallback.bg),
      fg: read("--text-primary", fallback.fg),
      muted: read("--text-muted", fallback.muted),
      grid: read("--border-default", fallback.grid),
      accent: read("--accent-focus", fallback.accent),
      learn: read("--tone-cyan-fg", fallback.learn),
    };
  } catch {
    return fallback;
  }
}

export function SpectralRestorationPanel({
  projectId,
  projectName = "Shitateya作品",
  disabled = false,
  defaultOpen = false,
  sampleRateHz = SPECTRAL_DEFAULT_SAMPLE_RATE_HZ,
  inputSamples = null,
  audioContextFactory,
  compact = false,
  className = "",
}: SpectralRestorationPanelProps) {
  const effectiveProjectId =
    typeof projectId === "string" && projectId.trim().length > 0 ? projectId.trim() : "__default__";
  const { params, canUndo, canRedo, historyCount, recoveryNotice, readOnlyCacheCorrupted } =
    useSpectralRestorationState(projectId);

  const [open, setOpen] = useState(defaultOpen);
  const [wipePct, setWipePct] = useState(50);
  const [abMode, setAbMode] = useState<SpectralAbMode>("after");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [pendingImport, setPendingImport] = useState<{
    rawJson: string;
    previewParams: SpectralRestorationParams;
  } | null>(null);

  // Draft input state for strict temporary-input protection (never corrupts stored params)
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [invalidFields, setInvalidFields] = useState<Record<string, boolean>>({});

  // Refs for lifecycle & race protection
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const prevProjectIdRef = useRef(projectId);
  const playGenRef = useRef(0);
  const activeSourceRef = useRef<SpectralAudioSourceLike | null>(null);
  const activeCtxRef = useRef<AudioContextLike | null>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const confirmLockRef = useRef(false);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const revokeTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const controlsDisabled = disabled || readOnlyCacheCorrupted;

  const clearAllDrafts = useCallback(() => {
    setDrafts({});
    setInvalidFields({});
  }, []);

  const stopPreview = useCallback(() => {
    playGenRef.current += 1;
    const src = activeSourceRef.current;
    activeSourceRef.current = null;
    if (src) {
      try {
        src.onended = null;
      } catch {
        // ignore
      }
      try {
        src.stop();
      } catch {
        // ignore already stopped
      }
      try {
        src.disconnect?.();
      } catch {
        // ignore disconnect errors
      }
    }
    const ctx = activeCtxRef.current;
    activeCtxRef.current = null;
    if (ctx) {
      try {
        Promise.resolve(ctx.close?.()).catch(() => {});
      } catch {
        // ignore close errors
      }
    }
    if (mountedRef.current) {
      setIsPlaying(false);
    }
  }, []);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      try {
        reader.abort();
      } catch {
        // ignore abort errors
      }
    }
  }, []);

  const revokeAllBlobResources = useCallback(() => {
    for (const timer of revokeTimersRef.current) {
      clearTimeout(timer);
    }
    revokeTimersRef.current.clear();
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      for (const url of blobUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
    }
    blobUrlsRef.current.clear();
  }, []);

  // Track mount/unmount cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPreview();
      abortActiveReader();
      revokeAllBlobResources();
    };
  }, [abortActiveReader, revokeAllBlobResources, stopPreview]);

  // Reset per-project ephemeral state on projectId change
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      stopPreview();
      abortActiveReader();
      clearAllDrafts();
      setPendingImport(null);
      confirmLockRef.current = false;
      setErrorMsg(null);
      setNoticeMsg(null);
    }
  }, [abortActiveReader, clearAllDrafts, projectId, stopPreview]);

  // Auto-close modal, stop preview, abort reader when collapsed or disabled
  useEffect(() => {
    if (!open || disabled) {
      stopPreview();
      abortActiveReader();
      setPendingImport(null);
      confirmLockRef.current = false;
    }
  }, [abortActiveReader, disabled, open, stopPreview]);

  // Register LIFO Escape handler while confirm modal is open
  useEffect(() => {
    if (!pendingImport) return;
    return registerModalEscapeHandler(() => {
      confirmLockRef.current = false;
      setPendingImport(null);
      setNoticeMsg("レシピ読み込みをキャンセルしました。");
    });
  }, [pendingImport]);

  // Watch theme changes (dark/light) so canvas redraws cleanly
  useEffect(() => {
    const syncTheme = () => {
      const next = detectTheme(rootRef.current);
      setTheme((prev) => (prev === next ? prev : next));
    };
    syncTheme();
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    try {
      const observer = new MutationObserver(syncTheme);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
      return () => observer.disconnect();
    } catch {
      return;
    }
  }, []);

  const result = useMemo(
    () => computeSpectralRestoration(params, inputSamples, SPECTRAL_DURATION_SEC),
    [inputSamples, params],
  );

  // Draw split Before/After spectrogram onto canvas buffer
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas || typeof canvas.getContext !== "function") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width || 640;
    const height = canvas.height || 180;
    const padL = 38;
    const padR = 50;
    const padT = 18;
    const padB = 22;
    const plotW = Math.max(10, width - padL - padR);
    const plotH = Math.max(10, height - padT - padB);

    const palette = resolveCanvasPaletteFromTheme(rootRef.current, theme);
    const bgHex = theme === "light" ? getSpectrogramCanvasPalette("light").bg : palette.bg;
    const fgHex = palette.fg;
    const mutedHex = palette.muted;
    const gridHex = palette.grid;
    const accentHex = palette.accent;
    const learnHex = palette.learn;

    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, width, height);

    const frames = result.before.timeFrames;
    const bins = result.before.freqBins;
    const cellW = plotW / frames;
    const cellH = plotH / bins;
    const effectiveWipe = abMode === "before" ? 100 : wipePct;
    const splitX = padL + (plotW * Math.max(0, Math.min(100, effectiveWipe))) / 100;

    for (let t = 0; t < frames; t += 1) {
      const x = padL + t * cellW;
      const useBefore = x + cellW * 0.5 < splitX;
      const matrix = useBefore ? result.before.combinedDb : result.after.combinedDb;
      for (let b = 0; b < bins; b += 1) {
        const y = padT + plotH - (b + 1) * cellH;
        ctx.fillStyle = spectrogramDbToHex(matrix[t][b], theme);
        ctx.fillRect(x, y, Math.ceil(cellW + 0.5), Math.ceil(cellH + 0.5));
      }
    }

    // Noise learning region overlay
    const dur = Math.max(0.1, result.before.durationSec);
    if (params.learnMode === "manual") {
      const lx0 = padL + (result.noiseProfile.startSec / dur) * plotW;
      const lx1 = padL + (result.noiseProfile.endSec / dur) * plotW;
      ctx.strokeStyle = learnHex;
      ctx.lineWidth = 2;
      ctx.strokeRect(lx0, padT + 1, Math.max(2, lx1 - lx0), plotH - 2);
      ctx.fillStyle = fgHex;
      ctx.font = "10px sans-serif";
      ctx.fillText("ノイズ学習区間", Math.min(width - padR - 74, lx0 + 4), padT + 12);
    } else {
      ctx.fillStyle = learnHex;
      for (const fi of result.noiseProfile.frameIndices) {
        const fx = padL + fi * cellW;
        ctx.fillRect(fx, padT + plotH - 4, Math.max(2, cellW), 4);
      }
      ctx.fillStyle = fgHex;
      ctx.font = "10px sans-serif";
      ctx.fillText("自動推定フレーム", padL + 6, padT + 12);
    }

    // Split wipe divider
    if (abMode !== "before") {
      ctx.strokeStyle = accentHex;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(splitX, padT);
      ctx.lineTo(splitX, padT + plotH);
      ctx.stroke();
    }

    // Border & axes labels
    ctx.strokeStyle = gridHex;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = mutedHex;
    ctx.font = "10px sans-serif";
    ctx.textAlign = "right";
    ctx.fillText("20k", padL - 4, padT + 8);
    ctx.fillText("1k", padL - 4, padT + plotH * 0.5 + 3);
    ctx.fillText("20Hz", padL - 4, padT + plotH);
    ctx.textAlign = "left";
    ctx.fillText("0.0s", padL, height - 6);
    ctx.fillText(`${(dur / 2).toFixed(1)}s`, padL + plotW * 0.5 - 10, height - 6);
    ctx.fillText(`${dur.toFixed(1)}s`, padL + plotW - 22, height - 6);
    ctx.fillText(abMode === "before" ? "原音 (A) 固定表示" : "処理前 ← | → 処理後", padL + 4, 12);

    // Color scale legend
    for (let i = 0; i < 18; i += 1) {
      const db = -90 + (i / 17) * 90;
      const ly = padT + plotH - ((i + 1) / 18) * plotH;
      ctx.fillStyle = spectrogramDbToHex(db, theme);
      ctx.fillRect(width - padR + 8, ly, 10, Math.ceil(plotH / 18 + 1));
    }
    ctx.fillStyle = mutedHex;
    ctx.fillText("0dB", width - padR + 22, padT + 8);
    ctx.fillText("-90", width - padR + 22, padT + plotH);
  }, [abMode, open, params.learnMode, result, theme, wipePct]);

  const startPreviewWith = useCallback(
    async (targetParams: SpectralRestorationParams, targetAb: SpectralAbMode) => {
      if (controlsDisabled) return;
      stopPreview();
      const myGen = playGenRef.current;

      let ctx: AudioContextLike | null = null;
      try {
        ctx = (audioContextFactory ?? createDefaultAudioContext)();
      } catch (err) {
        if (mountedRef.current) {
          setErrorMsg(
            `音声試聴コンテキストの初期化に失敗しました（${err instanceof Error ? err.message : "AudioContext unavailable"}）。`,
          );
        }
        return;
      }
      if (!ctx) {
        if (mountedRef.current) {
          setErrorMsg("この環境では Web Audio 試聴再生を利用できません。");
        }
        return;
      }

      activeCtxRef.current = ctx;
      try {
        if (typeof ctx.resume === "function") {
          await ctx.resume();
        }
      } catch (err) {
        if (activeCtxRef.current === ctx) {
          activeCtxRef.current = null;
          try {
            Promise.resolve(ctx.close?.()).catch(() => {});
          } catch {
            // ignore
          }
        }
        if (mountedRef.current && playGenRef.current === myGen) {
          setIsPlaying(false);
          setErrorMsg(
            `音声試聴の開始に失敗しました（${err instanceof Error ? err.message : "resume rejected"}）。`,
          );
        }
        return;
      }

      // Generation guard after await ctx.resume()
      if (!mountedRef.current || playGenRef.current !== myGen) {
        if (activeCtxRef.current === ctx) {
          activeCtxRef.current = null;
          try {
            Promise.resolve(ctx.close?.()).catch(() => {});
          } catch {
            // ignore
          }
        }
        return;
      }

      try {
        const pcm = synthesizeSpectralPreviewPcm(targetParams, targetAb, sampleRateHz);
        const buf = ctx.createBuffer(2, pcm.left.length, pcm.sampleRateHz);
        buf.getChannelData(0).set(pcm.left);
        buf.getChannelData(1).set(pcm.right);

        const src = ctx.createBufferSource() as SpectralAudioSourceLike;
        src.buffer = buf;
        src.connect(ctx.destination);
        activeSourceRef.current = src;

        src.onended = () => {
          if (playGenRef.current !== myGen) return;
          activeSourceRef.current = null;
          activeCtxRef.current = null;
          try {
            src.disconnect?.();
          } catch {
            // ignore
          }
          try {
            Promise.resolve(ctx?.close?.()).catch(() => {});
          } catch {
            // ignore
          }
          if (mountedRef.current) setIsPlaying(false);
        };

        src.start(0);
        if (mountedRef.current && playGenRef.current === myGen) {
          setErrorMsg(null);
          setIsPlaying(true);
        }
      } catch (err) {
        stopPreview();
        if (mountedRef.current) {
          setErrorMsg(
            `試聴音声バッファの生成・再生に失敗しました（${err instanceof Error ? err.message : "createBuffer failed"}）。`,
          );
        }
      }
    },
    [audioContextFactory, controlsDisabled, sampleRateHz, stopPreview],
  );

  const commitPatch = useCallback(
    (patch: Partial<SpectralRestorationParams>, successNotice?: string) => {
      if (controlsDisabled) return;
      const res = spectralRestorationActions.updateParams(projectId, patch);
      if (!res.ok) {
        setErrorMsg(res.error ?? "設定の更新に失敗しました。");
        return;
      }
      setErrorMsg(null);
      if (successNotice) setNoticeMsg(successNotice);
      // Clear stale drafts for fields other than the currently valid change
      clearAllDrafts();
    },
    [clearAllDrafts, controlsDisabled, projectId],
  );

  const handleApplyPreset = (presetId: Exclude<SpectralPresetId, "custom">) => {
    if (controlsDisabled) return;
    const preset = getSpectralPreset(presetId);
    if (!preset) return;
    const wasPlaying = isPlaying;
    stopPreview();
    const res = spectralRestorationActions.applyPreset(projectId, presetId);
    if (!res.ok) {
      setErrorMsg(res.error ?? "プリセットの適用に失敗しました。");
      return;
    }
    clearAllDrafts();
    setErrorMsg(null);
    setNoticeMsg(`プリセット「${preset.labelJa}」を適用しました。`);
    if (wasPlaying) {
      void startPreviewWith(preset.params, abMode);
    }
  };

  const handleToggleAb = (nextMode: SpectralAbMode) => {
    setAbMode(nextMode);
    if (isPlaying) {
      void startPreviewWith(params, nextMode);
    }
  };

  const handleUndo = () => {
    if (controlsDisabled || !canUndo) return;
    stopPreview();
    const res = spectralRestorationActions.undo(projectId);
    if (!res.ok) {
      setErrorMsg(res.error ?? "取り消しに失敗しました。");
      return;
    }
    clearAllDrafts();
    setErrorMsg(null);
    setNoticeMsg("直前の設定を取り消しました。");
  };

  const handleRedo = () => {
    if (controlsDisabled || !canRedo) return;
    stopPreview();
    const res = spectralRestorationActions.redo(projectId);
    if (!res.ok) {
      setErrorMsg(res.error ?? "やり直しに失敗しました。");
      return;
    }
    clearAllDrafts();
    setErrorMsg(null);
    setNoticeMsg("取り消した設定をやり直しました。");
  };

  const handleNumericDraftChange = (
    key: keyof SpectralRestorationParams,
    raw: string,
    label: string,
    min: number,
    max: number,
    requireInt = false,
  ) => {
    setDrafts((prev) => ({ ...prev, [key]: raw }));
    const parsed = parseStrictDraftNumber(raw);
    if (
      parsed === null ||
      (requireInt && !Number.isInteger(parsed)) ||
      parsed < min ||
      parsed > max
    ) {
      setInvalidFields((prev) => ({ ...prev, [key]: true }));
      setErrorMsg(`${label}は ${min}〜${max} の有効な数値で入力してください（直前値を維持中）。`);
      return;
    }
    // Check cross-field learning span invariant
    if (key === "learnStartSec" && params.learnEndSec - parsed < SPECTRAL_MIN_LEARN_SPAN_SEC) {
      setInvalidFields((prev) => ({ ...prev, [key]: true }));
      setErrorMsg(
        `学習開始時刻は終了時刻より ${SPECTRAL_MIN_LEARN_SPAN_SEC.toFixed(2)} 秒以上前にしてください（直前値を維持中）。`,
      );
      return;
    }
    if (key === "learnEndSec" && parsed - params.learnStartSec < SPECTRAL_MIN_LEARN_SPAN_SEC) {
      setInvalidFields((prev) => ({ ...prev, [key]: true }));
      setErrorMsg(
        `学習終了時刻は開始時刻より ${SPECTRAL_MIN_LEARN_SPAN_SEC.toFixed(2)} 秒以上後にしてください（直前値を維持中）。`,
      );
      return;
    }
    const res = spectralRestorationActions.updateParams(projectId, {
      [key]: parsed,
    } as Partial<SpectralRestorationParams>);
    if (!res.ok) {
      setInvalidFields((prev) => ({ ...prev, [key]: true }));
      setErrorMsg(res.error ?? `${label}の更新に失敗しました。`);
      return;
    }
    clearAllDrafts();
    setErrorMsg(null);
  };

  const handleDraftBlur = (key: keyof SpectralRestorationParams) => {
    setDrafts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setInvalidFields((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setErrorMsg((prev) => (prev?.includes("直前値を維持中") ? null : prev));
  };

  const triggerDownload = (content: string, mimeType: string, filename: string) => {
    try {
      if (
        typeof Blob === "undefined" ||
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function"
      ) {
        setErrorMsg("この環境ではファイル書き出しを利用できません。");
        return;
      }
      if (typeof document === "undefined" || typeof document.createElement !== "function") {
        setErrorMsg("ダウンロードリンクの生成に失敗しました。");
        return;
      }
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      blobUrlsRef.current.add(url);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = "none";
      document.body?.appendChild?.(anchor);
      try {
        anchor.click();
      } finally {
        try {
          anchor.remove?.();
        } catch {
          // ignore
        }
        const timer = setTimeout(() => {
          revokeTimersRef.current.delete(timer);
          if (blobUrlsRef.current.delete(url)) {
            try {
              URL.revokeObjectURL(url);
            } catch {
              // ignore
            }
          }
        }, URL_REVOKE_DELAY_MS);
        revokeTimersRef.current.add(timer);
      }
      setErrorMsg(null);
      setNoticeMsg(`${filename} を書き出しました。`);
    } catch (err) {
      setErrorMsg(
        `ファイルの書き出しに失敗しました（${err instanceof Error ? err.message : "export error"}）。`,
      );
    }
  };

  const handleExportJson = () => {
    const json = exportSpectralPackJson(effectiveProjectId, projectName);
    triggerDownload(
      json,
      "application/json;charset=utf-8",
      `spectral-rx-${effectiveProjectId}.json`,
    );
  };

  const handleExportCsv = () => {
    const csv = exportSpectralReportCsv({
      projectId: effectiveProjectId,
      projectName,
      params,
      result,
      theme,
    });
    triggerDownload(csv, "text/csv;charset=utf-8", `spectral-rx-report-${effectiveProjectId}.csv`);
  };

  const handleExportMarkdown = () => {
    const md = exportSpectralReportMarkdown({
      projectId: effectiveProjectId,
      projectName,
      params,
      result,
      theme,
    });
    triggerDownload(
      md,
      "text/markdown;charset=utf-8",
      `spectral-rx-report-${effectiveProjectId}.md`,
    );
  };

  const handleExportSvg = () => {
    const svg = exportSpectralReportSvg({
      projectId: effectiveProjectId,
      projectName,
      params,
      result,
      theme,
    });
    triggerDownload(
      svg,
      "image/svg+xml;charset=utf-8",
      `spectral-rx-spectrogram-${effectiveProjectId}.svg`,
    );
  };

  const handleFileChange = (ev: ChangeEvent<HTMLInputElement>) => {
    const input = ev.currentTarget;
    const file = input.files?.[0] ?? null;
    // Allow re-selecting the exact same file immediately
    try {
      input.value = "";
    } catch {
      // ignore in restricted harnesses
    }
    if (!file || controlsDisabled) return;

    abortActiveReader();

    if (file.size === 0) {
      setErrorMsg("空のファイルは読み込めません。");
      return;
    }
    if (file.size > MAX_SPECTRAL_PACK_BYTES) {
      setErrorMsg(
        `ファイルサイズが上限（${MAX_SPECTRAL_PACK_BYTES.toLocaleString("en-US")} bytes）を超えています。`,
      );
      return;
    }

    if (typeof FileReader === "undefined") {
      setErrorMsg("この環境ではファイル読み込みを利用できません。");
      return;
    }

    const myGen = readerGenRef.current;
    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (
        !mountedRef.current ||
        readerGenRef.current !== myGen ||
        activeReaderRef.current !== reader
      ) {
        return;
      }
      activeReaderRef.current = null;
      if (typeof reader.result !== "string") {
        setErrorMsg("テキスト形式以外のファイル結果は読み込めません。");
        return;
      }
      if (reader.result.trim().length === 0) {
        setErrorMsg("ファイル内容が空です。");
        return;
      }
      const checked = validateSpectralPackJson(reader.result);
      if (!checked.ok) {
        setErrorMsg(checked.error);
        return;
      }
      setErrorMsg(null);
      confirmLockRef.current = false;
      setPendingImport({ rawJson: reader.result, previewParams: checked.value });
    };

    reader.onerror = () => {
      if (
        !mountedRef.current ||
        readerGenRef.current !== myGen ||
        activeReaderRef.current !== reader
      ) {
        return;
      }
      activeReaderRef.current = null;
      setErrorMsg("ファイルの読み込み中にエラーが発生しました。");
    };

    reader.onabort = () => {
      if (
        !mountedRef.current ||
        readerGenRef.current !== myGen ||
        activeReaderRef.current !== reader
      ) {
        return;
      }
      activeReaderRef.current = null;
      setErrorMsg("ファイルの読み込みが中断されました。");
    };

    try {
      reader.readAsText(file);
    } catch (err) {
      activeReaderRef.current = null;
      setErrorMsg(
        `ファイルの読み込み開始に失敗しました（${err instanceof Error ? err.message : "read error"}）。`,
      );
    }
  };

  const handleConfirmImport = () => {
    if (!pendingImport || controlsDisabled || confirmLockRef.current) return;
    confirmLockRef.current = true;
    stopPreview();
    const res = spectralRestorationActions.updateParams(projectId, pendingImport.previewParams, {
      keepPresetId: true,
    });
    setPendingImport(null);
    if (!res.ok) {
      setErrorMsg(res.error ?? "レシピの反映に失敗しました。");
      return;
    }
    clearAllDrafts();
    setErrorMsg(null);
    setNoticeMsg("スペクトル修復レシピを読み込みました。");
  };

  const handleCancelImport = () => {
    confirmLockRef.current = false;
    setPendingImport(null);
    setNoticeMsg("レシピ読み込みをキャンセルしました。");
  };

  const activePresetDef = getSpectralPreset(params.presetId);
  const alertText =
    errorMsg && recoveryNotice
      ? `${errorMsg} ／ ${recoveryNotice}`
      : (errorMsg ?? recoveryNotice ?? null);
  const humFreqs = getHumHarmonicFrequencies(params.humMode, params.humHarmonics);
  const draftVal = (key: keyof SpectralRestorationParams): string =>
    Object.hasOwn(drafts, key) ? drafts[key] : String(params[key]);

  return (
    <div
      ref={rootRef}
      data-testid="spectral-restoration-panel"
      data-open={open ? "true" : "false"}
      data-ab-mode={abMode}
      data-preset-id={params.presetId}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] ${className}`}
    >
      {/* Header (visible even when collapsed) */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-1.5">
        <button
          type="button"
          data-testid="spectral-rx-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          onKeyDown={(ev) => {
            if (shouldActivateButtonKey(ev)) {
              ev.preventDefault();
              setOpen((v) => !v);
            }
          }}
          className="flex min-w-0 flex-wrap items-center gap-1.5 text-left text-[10px] font-semibold tracking-[0.03em] text-[var(--text-primary)]"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <Waves className="h-3.5 w-3.5 shrink-0 text-[var(--tone-cyan-fg)]" />
          <span className="truncate">スペクトル修復・前後比較スペクトログラム</span>
          <span className="rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-cyan-fg)]">
            {SPECTRAL_SIMULATION_LABEL}
          </span>
        </button>

        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-0.5 text-[var(--text-secondary)]">
            {activePresetDef ? activePresetDef.labelJa : "カスタム"}
          </span>
          <span
            data-testid="spectral-rx-snr-pill"
            className="tabular-nums rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 font-medium text-[var(--tone-emerald-fg)]"
          >
            SNR改善 +{formatFiniteOrDash(result.snrImprovementDb, 1, " dB")}
          </span>
        </div>
      </div>

      {/* Single unified role="alert" (visible even when collapsed!) */}
      {alertText && (
        <div
          role="alert"
          data-testid="spectral-rx-alert"
          className="flex items-start gap-1.5 border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{alertText}</span>
        </div>
      )}

      {open && (
        <div className="flex flex-col gap-2.5 border-t border-[var(--border-subtle)] p-2.5">
          {noticeMsg && !alertText && (
            <div
              data-testid="spectral-rx-notice"
              className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] px-2 py-1 text-[10px] text-[var(--tone-blue-fg)]"
            >
              {noticeMsg}
            </div>
          )}

          {/* Top toolbar: A/B, preview play, presets, undo/redo */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="spectral-rx-ab-before"
                aria-pressed={abMode === "before"}
                onClick={() => handleToggleAb("before")}
                className={`${BTN_CLASS} ${abMode === "before" ? ACTIVE_TAB_CLASS : ""}`}
              >
                原音 (A)
              </button>
              <button
                type="button"
                data-testid="spectral-rx-ab-after"
                aria-pressed={abMode === "after"}
                onClick={() => handleToggleAb("after")}
                className={`${BTN_CLASS} ${abMode === "after" ? ACTIVE_TAB_CLASS : ""}`}
              >
                修復後 (B)
              </button>
              <button
                type="button"
                data-testid="spectral-rx-preview-btn"
                disabled={controlsDisabled}
                onClick={() => {
                  if (isPlaying) stopPreview();
                  else void startPreviewWith(params, abMode);
                }}
                className={PRIMARY_BTN_CLASS}
              >
                {isPlaying ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                <span>{isPlaying ? "停止" : "試聴再生"}</span>
              </button>
              {abMode === "before" && (
                <span
                  data-testid="spectral-rx-ab-badge"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
                >
                  原音 (A) 固定表示中
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="spectral-rx-undo-btn"
                disabled={controlsDisabled || !canUndo}
                onClick={handleUndo}
                className={BTN_CLASS}
              >
                <Undo2 className="h-3 w-3" />
                <span>戻す ({historyCount})</span>
              </button>
              <button
                type="button"
                data-testid="spectral-rx-redo-btn"
                disabled={controlsDisabled || !canRedo}
                onClick={handleRedo}
                className={BTN_CLASS}
              >
                <Redo2 className="h-3 w-3" />
                <span>やり直す</span>
              </button>
            </div>
          </div>

          {/* 4 Studio Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
              収録環境プリセット:
            </span>
            {SPECTRAL_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                data-testid={`spectral-rx-preset-${preset.id}`}
                disabled={controlsDisabled}
                aria-pressed={params.presetId === preset.id}
                onClick={() => handleApplyPreset(preset.id)}
                className={`${BTN_CLASS} ${params.presetId === preset.id ? ACTIVE_TAB_CLASS : ""}`}
              >
                {preset.labelJa}
              </button>
            ))}
          </div>

          {/* Spectrogram Canvas + Wipe Slider */}
          <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <canvas
              ref={canvasRef}
              width={compact ? 640 : 960}
              height={compact ? 160 : 210}
              data-testid="spectral-rx-canvas"
              aria-label="処理前後スペクトログラム分割比較表示"
              className="h-[168px] w-full max-w-full rounded-[2px] sm:h-[200px]"
            />
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor="spectral-rx-wipe"
                className="shrink-0 text-[10px] text-[var(--text-secondary)]"
              >
                比較ワイプ位置
              </label>
              <input
                id="spectral-rx-wipe"
                data-testid="spectral-rx-wipe-slider"
                type="range"
                min={0}
                max={100}
                step={1}
                value={wipePct}
                aria-valuenow={wipePct}
                aria-valuetext={`${wipePct}%`}
                onChange={(ev) => setWipePct(Number(ev.currentTarget.value))}
                className="st-range min-w-[120px] flex-1"
              />
              <span className="w-[38px] shrink-0 text-right tabular-nums text-[10px] font-medium text-[var(--text-primary)]">
                {wipePct}%
              </span>
            </div>
          </div>

          {/* Live SNR & Band Reduction Meters */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {[
              {
                label: "処理前 SNR",
                value: formatFiniteOrDash(result.snrBeforeDb, 1, " dB"),
                pct: clampMeterPct(result.snrBeforeDb, 60),
              },
              {
                label: "処理後 SNR",
                value: formatFiniteOrDash(result.snrAfterDb, 1, " dB"),
                pct: clampMeterPct(result.snrAfterDb, 60),
              },
              {
                label: "定常ノイズ低減",
                value: `-${formatFiniteOrDash(result.bandReductions.stationaryDb, 1, " dB")}`,
                pct: clampMeterPct(result.bandReductions.stationaryDb, 36),
              },
              {
                label: "ハム低減",
                value: `-${formatFiniteOrDash(result.bandReductions.humDb, 1, " dB")}`,
                pct: clampMeterPct(result.bandReductions.humDb, 24),
              },
              {
                label: "デプロッシブ",
                value: `-${formatFiniteOrDash(result.bandReductions.dePlosiveDb, 1, " dB")}`,
                pct: clampMeterPct(result.bandReductions.dePlosiveDb, 24),
              },
              {
                label: "ディエッサー",
                value: `-${formatFiniteOrDash(result.bandReductions.deEsserDb, 1, " dB")}`,
                pct: clampMeterPct(result.bandReductions.deEsserDb, 24),
              },
            ].map((meter) => (
              <div
                key={meter.label}
                className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
              >
                <div className="flex items-center justify-between gap-1 text-[10px]">
                  <span className="truncate text-[var(--text-muted)]">{meter.label}</span>
                  <span className="shrink-0 tabular-nums font-semibold text-[var(--text-primary)]">
                    {meter.value}
                  </span>
                </div>
                <div className="h-[4px] w-full overflow-hidden rounded-[1px] bg-[var(--meter-track-bg)]">
                  <div
                    className="h-full bg-[var(--accent-focus)]"
                    style={{ width: `${meter.pct}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Controls grid */}
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {/* Noise learn + stationary denoise */}
            <div className="flex flex-col gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                  ノイズ学習・定常ノイズ除去
                </span>
                <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                  床平均 {formatFiniteOrDash(result.noiseProfile.averageFloorDb, 1, " dB")}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(["manual", "auto"] as const satisfies readonly SpectralLearnMode[]).map(
                  (mode) => (
                    <button
                      key={mode}
                      type="button"
                      data-testid={`spectral-rx-learn-${mode}`}
                      disabled={controlsDisabled}
                      aria-pressed={params.learnMode === mode}
                      onClick={() => commitPatch({ learnMode: mode })}
                      className={`${BTN_CLASS} ${params.learnMode === mode ? ACTIVE_TAB_CLASS : ""}`}
                    >
                      {mode === "manual" ? "区間指定" : "自動推定"}
                    </button>
                  ),
                )}
                <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    data-testid="spectral-rx-stereo-link"
                    disabled={controlsDisabled}
                    checked={params.stereoLink}
                    onChange={(ev) => commitPatch({ stereoLink: ev.currentTarget.checked })}
                  />
                  <span>ステレオリンク</span>
                </label>
                <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                  差分 {formatFiniteOrDash(result.stereoLinkDeltaDb, 3, " dB")}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>学習開始 (秒)</span>
                  <input
                    type="number"
                    step="0.05"
                    data-testid="spectral-rx-learn-start"
                    disabled={controlsDisabled || params.learnMode !== "manual"}
                    aria-invalid={invalidFields.learnStartSec ? "true" : "false"}
                    value={draftVal("learnStartSec")}
                    onChange={(ev) =>
                      handleNumericDraftChange(
                        "learnStartSec",
                        ev.currentTarget.value,
                        "学習開始時刻",
                        0,
                        SPECTRAL_DURATION_SEC,
                      )
                    }
                    onBlur={() => handleDraftBlur("learnStartSec")}
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>学習終了 (秒)</span>
                  <input
                    type="number"
                    step="0.05"
                    data-testid="spectral-rx-learn-end"
                    disabled={controlsDisabled || params.learnMode !== "manual"}
                    aria-invalid={invalidFields.learnEndSec ? "true" : "false"}
                    value={draftVal("learnEndSec")}
                    onChange={(ev) =>
                      handleNumericDraftChange(
                        "learnEndSec",
                        ev.currentTarget.value,
                        "学習終了時刻",
                        0,
                        SPECTRAL_DURATION_SEC,
                      )
                    }
                    onBlur={() => handleDraftBlur("learnEndSec")}
                    className={INPUT_CLASS}
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>抑圧量: {formatFiniteOrDash(params.reductionDb, 1, " dB")}</span>
                  <input
                    type="range"
                    data-testid="spectral-rx-reduction"
                    min={0}
                    max={36}
                    step={0.5}
                    disabled={controlsDisabled}
                    value={params.reductionDb}
                    aria-valuenow={params.reductionDb}
                    aria-valuetext={`${params.reductionDb} dB`}
                    onChange={(ev) => commitPatch({ reductionDb: Number(ev.currentTarget.value) })}
                    className="st-range w-full"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>感度: {formatFiniteOrDash(params.sensitivity, 2)}</span>
                  <input
                    type="range"
                    data-testid="spectral-rx-sensitivity"
                    min={0.1}
                    max={3.0}
                    step={0.05}
                    disabled={controlsDisabled}
                    value={params.sensitivity}
                    aria-valuenow={params.sensitivity}
                    aria-valuetext={`${params.sensitivity}`}
                    onChange={(ev) => commitPatch({ sensitivity: Number(ev.currentTarget.value) })}
                    className="st-range w-full"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>フロア下限: {Math.round(params.spectralFloorPct)}%</span>
                  <input
                    type="range"
                    data-testid="spectral-rx-floor"
                    min={0}
                    max={100}
                    step={1}
                    disabled={controlsDisabled}
                    value={params.spectralFloorPct}
                    aria-valuenow={params.spectralFloorPct}
                    aria-valuetext={`${params.spectralFloorPct}%`}
                    onChange={(ev) =>
                      commitPatch({ spectralFloorPct: Number(ev.currentTarget.value) })
                    }
                    className="st-range w-full"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>時間平滑化: {Math.round(params.smoothingPct)}%</span>
                  <input
                    type="range"
                    data-testid="spectral-rx-smoothing"
                    min={0}
                    max={100}
                    step={1}
                    disabled={controlsDisabled}
                    value={params.smoothingPct}
                    aria-valuenow={params.smoothingPct}
                    aria-valuetext={`${params.smoothingPct}%`}
                    onChange={(ev) => commitPatch({ smoothingPct: Number(ev.currentTarget.value) })}
                    className="st-range w-full"
                  />
                </label>
              </div>
            </div>

            {/* Hum, De-plosive, De-esser */}
            <div className="flex flex-col gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                  電源ハム・デプロッシブ・ディエッサー
                </span>
                <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                  {humFreqs.length > 0 ? `${humFreqs.join("/")}Hz` : "ハム切"}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(["off", "50hz", "60hz"] as const satisfies readonly SpectralHumMode[]).map(
                  (hm) => (
                    <button
                      key={hm}
                      type="button"
                      data-testid={`spectral-rx-hum-${hm}`}
                      disabled={controlsDisabled}
                      aria-pressed={params.humMode === hm}
                      onClick={() => commitPatch({ humMode: hm })}
                      className={`${BTN_CLASS} ${params.humMode === hm ? ACTIVE_TAB_CLASS : ""}`}
                    >
                      {hm === "off" ? "切" : hm === "50hz" ? "50Hz 東日本" : "60Hz 西日本"}
                    </button>
                  ),
                )}
                <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>倍音本数（基音含む）</span>
                  <input
                    type="number"
                    min={SPECTRAL_MIN_HARMONICS}
                    max={SPECTRAL_MAX_HARMONICS}
                    step={1}
                    data-testid="spectral-rx-hum-harmonics"
                    disabled={controlsDisabled || params.humMode === "off"}
                    aria-invalid={invalidFields.humHarmonics ? "true" : "false"}
                    value={draftVal("humHarmonics")}
                    onChange={(ev) =>
                      handleNumericDraftChange(
                        "humHarmonics",
                        ev.currentTarget.value,
                        "ハム倍音本数",
                        SPECTRAL_MIN_HARMONICS,
                        SPECTRAL_MAX_HARMONICS,
                        true,
                      )
                    }
                    onBlur={() => handleDraftBlur("humHarmonics")}
                    className={`${INPUT_CLASS} w-[46px]`}
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>
                    吹かれ音 しきい値: {formatFiniteOrDash(params.dePlosiveThresholdDb, 0, " dB")}
                  </span>
                  <input
                    type="range"
                    data-testid="spectral-rx-plosive-thresh"
                    min={-48}
                    max={0}
                    step={1}
                    disabled={controlsDisabled}
                    value={params.dePlosiveThresholdDb}
                    aria-valuenow={params.dePlosiveThresholdDb}
                    aria-valuetext={`${params.dePlosiveThresholdDb} dB`}
                    onChange={(ev) =>
                      commitPatch({ dePlosiveThresholdDb: Number(ev.currentTarget.value) })
                    }
                    className="st-range w-full"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>
                    吹かれ音 最大低減:{" "}
                    {formatFiniteOrDash(params.dePlosiveMaxReductionDb, 0, " dB")}
                  </span>
                  <input
                    type="range"
                    data-testid="spectral-rx-plosive-max"
                    min={0}
                    max={24}
                    step={1}
                    disabled={controlsDisabled}
                    value={params.dePlosiveMaxReductionDb}
                    aria-valuenow={params.dePlosiveMaxReductionDb}
                    aria-valuetext={`${params.dePlosiveMaxReductionDb} dB`}
                    onChange={(ev) =>
                      commitPatch({ dePlosiveMaxReductionDb: Number(ev.currentTarget.value) })
                    }
                    className="st-range w-full"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>
                    歯擦音 しきい値: {formatFiniteOrDash(params.deEsserThresholdDb, 0, " dB")}
                  </span>
                  <input
                    type="range"
                    data-testid="spectral-rx-deesser-thresh"
                    min={-48}
                    max={0}
                    step={1}
                    disabled={controlsDisabled}
                    value={params.deEsserThresholdDb}
                    aria-valuenow={params.deEsserThresholdDb}
                    aria-valuetext={`${params.deEsserThresholdDb} dB`}
                    onChange={(ev) =>
                      commitPatch({ deEsserThresholdDb: Number(ev.currentTarget.value) })
                    }
                    className="st-range w-full"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>
                    歯擦音 最大低減: {formatFiniteOrDash(params.deEsserMaxReductionDb, 0, " dB")}
                  </span>
                  <input
                    type="range"
                    data-testid="spectral-rx-deesser-max"
                    min={0}
                    max={24}
                    step={1}
                    disabled={controlsDisabled}
                    value={params.deEsserMaxReductionDb}
                    aria-valuenow={params.deEsserMaxReductionDb}
                    aria-valuetext={`${params.deEsserMaxReductionDb} dB`}
                    onChange={(ev) =>
                      commitPatch({ deEsserMaxReductionDb: Number(ev.currentTarget.value) })
                    }
                    className="st-range w-full"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Export / Import footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="spectral-rx-export-json"
                onClick={handleExportJson}
                className={BTN_CLASS}
              >
                <Download className="h-3 w-3" />
                <span>レシピ JSON 保存</span>
              </button>
              <button
                type="button"
                data-testid="spectral-rx-import-json-btn"
                disabled={controlsDisabled}
                onClick={() => fileInputRef.current?.click()}
                className={BTN_CLASS}
              >
                <Upload className="h-3 w-3" />
                <span>レシピ JSON 読込</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                data-testid="spectral-rx-import-file"
                disabled={controlsDisabled}
                onChange={handleFileChange}
                className="hidden"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="spectral-rx-export-csv"
                onClick={handleExportCsv}
                className={BTN_CLASS}
              >
                <FileSpreadsheet className="h-3 w-3" />
                <span>CSV 検品書</span>
              </button>
              <button
                type="button"
                data-testid="spectral-rx-export-md"
                onClick={handleExportMarkdown}
                className={BTN_CLASS}
              >
                <FileText className="h-3 w-3" />
                <span>Markdown 検品書</span>
              </button>
              <button
                type="button"
                data-testid="spectral-rx-export-svg"
                onClick={handleExportSvg}
                className={BTN_CLASS}
              >
                <ImageIcon className="h-3 w-3" />
                <span>SVG 比較図</span>
              </button>
            </div>
          </div>

          {/* Replace confirmation modal (LIFO Escape registered) */}
          {pendingImport && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="レシピ置換の確認"
              data-testid="spectral-rx-confirm-modal"
              className="flex flex-col gap-2 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] p-2.5 text-[10px] text-[var(--text-primary)]"
            >
              <p className="font-semibold">
                現在のスペクトル修復設定を読み込んだレシピで置き換えますか？
              </p>
              <p className="text-[var(--text-secondary)]">
                抑圧量 {formatFiniteOrDash(pendingImport.previewParams.reductionDb, 1, " dB")} ／
                ハム{" "}
                {pendingImport.previewParams.humMode === "off"
                  ? "切"
                  : `${pendingImport.previewParams.humMode}（${pendingImport.previewParams.humHarmonics}本）`}
              </p>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <button
                  type="button"
                  data-testid="spectral-rx-confirm-cancel"
                  onClick={handleCancelImport}
                  className={BTN_CLASS}
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  data-testid="spectral-rx-confirm-apply"
                  disabled={controlsDisabled}
                  onClick={handleConfirmImport}
                  className={PRIMARY_BTN_CLASS}
                >
                  置き換える
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
