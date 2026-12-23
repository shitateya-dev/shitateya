import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  Loader2,
  Play,
  Redo2,
  RotateCcw,
  Save,
  Share2,
  Square,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  AUDIO_STEM_DEFINITIONS,
  AUDIO_STEM_IDS,
  type AudioStemId,
  BUILT_IN_STEM_DELIVERY_PRESETS,
  buildStemDeliveryManifest,
  DEFAULT_STEM_SAMPLE_RATE_HZ,
  INDIVIDUAL_STEM_IDS,
  type IndividualStemId,
  inspectMixerExportConflicts,
  isTrackActiveForExport,
  type PartialBusMap,
  renderAudioStemsBatch,
  resolveStemAssignments,
  resolveStemOutputFilenames,
  type StemBatchRenderResult,
  type StemBitDepth,
  type StemDuckingMode,
  type StemManifestFormat,
  type StemQcStatus,
  type StemSoloPolicy,
  type StemTrackLike,
  type StereoPcmBuffer,
  validateNamingTemplate,
} from "./audioStemsEngine";
import {
  audioStemsActions,
  exportAudioStemsPackJson,
  importAudioStemsPackJson,
  MAX_STEMS_JSON_BYTES,
  useAudioStemsProjectState,
} from "./audioStemsStore";
import type { SidechainDuckingConfig } from "./fairlightMixerModel";
import type { AudioBufferSourceNodeLike, AudioContextLike } from "./fairlightWebAudioEngine";

export interface AudioStemsExportPanelProps {
  projectId?: string;
  projectName?: string;
  tracks: readonly StemTrackLike[];
  buses?: PartialBusMap;
  masterGainDb?: number;
  masterMuted?: boolean;
  ducking?: SidechainDuckingConfig;
  sampleRateHz?: number;
  durationSec?: number;
  trackPcm?: Readonly<Record<string, StereoPcmBuffer>>;
  audioContextFactory?: () => AudioContextLike | null;
  defaultOpen?: boolean;
  compact?: boolean;
  className?: string;
  onBatchExported?: (result: StemBatchRenderResult) => void;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const ACTION_BTN_CLASS = `flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`;

const SELECT_CLASS = `h-[24px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none hover:border-[var(--select-border-hover)] focus:border-[var(--accent-focus)] ${DISABLED_BTN_CLASS}`;

const URL_REVOKE_DELAY_MS = 1_500;

function formatDbShort(value: number): string {
  if (!Number.isFinite(value)) return "-∞";
  return `${value.toFixed(1)}`;
}

function lufsToPct(lufs: number): number {
  if (!Number.isFinite(lufs)) return 0;
  return Math.max(0, Math.min(100, ((lufs + 48) / 48) * 100));
}

function statusBadgeClasses(status: StemQcStatus | "excluded"): string {
  if (status === "pass") {
    return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
  }
  if (status === "warn") {
    return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
  }
  if (status === "fail") {
    return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
  }
  return "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)]";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function AudioStemsExportPanel({
  projectId = "default",
  projectName = "Shitateya作品",
  tracks,
  buses,
  masterGainDb = 0,
  masterMuted = false,
  ducking,
  sampleRateHz = DEFAULT_STEM_SAMPLE_RATE_HZ,
  durationSec = 1.2,
  trackPcm,
  audioContextFactory,
  defaultOpen = false,
  compact = false,
  className = "",
  onBatchExported,
}: AudioStemsExportPanelProps) {
  const { config, canUndo, canRedo, customPresets } = useAudioStemsProjectState(projectId);
  const [open, setOpen] = useState(defaultOpen);
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [manifestFormat, setManifestFormat] = useState<StemManifestFormat>("markdown");
  const [newPresetName, setNewPresetName] = useState("");
  const [jsonText, setJsonText] = useState("");
  const [namingDraft, setNamingDraft] = useState(config.namingTemplate);
  const [auditionStemId, setAuditionStemId] = useState<AudioStemId | null>(null);
  const [lastBatch, setLastBatch] = useState<StemBatchRenderResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"ok" | "warn">("ok");

  const exportLockRef = useRef(false);
  const mountedRef = useRef(true);
  const projectGenRef = useRef(0);
  const prevProjectIdRef = useRef(projectId);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const revokeTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const activeReaderRef = useRef<FileReader | null>(null);
  const auditionCtxRef = useRef<AudioContextLike | null>(null);
  const auditionSourceRef = useRef<AudioBufferSourceNodeLike | null>(null);
  const auditionStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  const stopAudition = useCallback(() => {
    if (auditionStopTimerRef.current !== null) {
      clearTimeout(auditionStopTimerRef.current);
      auditionStopTimerRef.current = null;
    }
    if (auditionSourceRef.current) {
      try {
        auditionSourceRef.current.disconnect?.();
      } catch {
        // ignore disconnect failure
      }
      try {
        auditionSourceRef.current.stop();
      } catch {
        // ignore stop failure
      }
      auditionSourceRef.current = null;
    }
    if (auditionCtxRef.current) {
      const ctx = auditionCtxRef.current;
      auditionCtxRef.current = null;
      try {
        Promise.resolve(ctx.close?.()).catch(() => {});
      } catch {
        // ignore close failure
      }
    }
    if (mountedRef.current) {
      setAuditionStemId(null);
    }
  }, []);

  const cleanupTransientResources = useCallback(() => {
    stopAudition();
    for (const timer of revokeTimersRef.current) {
      clearTimeout(timer);
    }
    revokeTimersRef.current.clear();
    for (const url of blobUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore revoke failure
      }
    }
    blobUrlsRef.current.clear();
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {
        // ignore abort failure
      }
      activeReaderRef.current = null;
    }
  }, [stopAudition]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cleanupTransientResources();
    };
  }, [cleanupTransientResources]);

  // Strict per-project isolation: abort pending FileReader, stop audition, reset all transient state.
  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      projectGenRef.current += 1;
      stopAudition();
      if (activeReaderRef.current) {
        try {
          activeReaderRef.current.abort();
        } catch {
          // ignore abort failure
        }
        activeReaderRef.current = null;
      }
      setLastBatch(null);
      setErrorMsg(null);
      setNoticeMsg(null);
      setNoticeTone("ok");
      setShareOpen(false);
      setMatrixOpen(false);
      setJsonText("");
      setNewPresetName("");
    }
  }, [projectId, stopAudition]);

  // Keep naming draft synced when Undo/Redo or preset switches update store value.
  useEffect(() => {
    setNamingDraft(config.namingTemplate);
  }, [config.namingTemplate]);

  // Independent LIFO Escape registration so opening matrix -> share or share -> matrix unwinds in exact order.
  useEffect(() => {
    if (!matrixOpen) return undefined;
    return registerModalEscapeHandler(() => {
      if (exportLockRef.current) return;
      setMatrixOpen(false);
    });
  }, [matrixOpen]);

  useEffect(() => {
    if (!shareOpen) return undefined;
    return registerModalEscapeHandler(() => {
      if (exportLockRef.current) return;
      setShareOpen(false);
    });
  }, [shareOpen]);

  const assignments = useMemo(
    () => resolveStemAssignments(tracks, config.manualAssignments),
    [tracks, config.manualAssignments],
  );
  const conflicts = useMemo(() => inspectMixerExportConflicts(tracks, buses), [tracks, buses]);
  const namingValidation = useMemo(() => validateNamingTemplate(namingDraft), [namingDraft]);
  const selectedStemIds = useMemo(
    () => AUDIO_STEM_IDS.filter((id) => config.includeStems[id]),
    [config.includeStems],
  );
  const hasAnySelectedStem = selectedStemIds.length > 0;
  const hasRealPcm = Boolean(trackPcm && Object.keys(trackPcm).length > 0);

  const previewFilenames = useMemo(
    () =>
      resolveStemOutputFilenames({
        stemIds: selectedStemIds,
        projectName,
        namingTemplate: namingDraft,
        targetLufs: config.targetLufs,
        bitDepth: config.bitDepth,
        sampleRateHz,
      }),
    [selectedStemIds, projectName, namingDraft, config.targetLufs, config.bitDepth, sampleRateHz],
  );

  // Fast non-encoding preview levels per stem role (shares `isTrackActiveForExport` with renderer)
  const previewLevels = useMemo(() => {
    const result = new Map<AudioStemId, { trackCount: number; peakDb: number; estLufs: number }>();
    for (const def of AUDIO_STEM_DEFINITIONS) {
      const owned =
        def.id === "full_mix" ? tracks : tracks.filter((t) => assignments[t.id] === def.id);
      const active = owned.filter((t) =>
        isTrackActiveForExport(t, config.soloPolicy, conflicts.hasSoloConflict, buses),
      );
      if (active.length === 0) {
        result.set(def.id, {
          trackCount: owned.length,
          peakDb: Number.NEGATIVE_INFINITY,
          estLufs: Number.NEGATIVE_INFINITY,
        });
        continue;
      }
      let linearSum = 0;
      for (const t of active) {
        const g = Math.max(-48, Math.min(12, t.gainDb));
        linearSum += 10 ** ((g - 12) / 20);
      }
      const rmsDb = linearSum > 1e-6 ? 20 * Math.log10(linearSum) : Number.NEGATIVE_INFINITY;
      const clampedPeak = Number.isFinite(rmsDb)
        ? Math.min(config.limiterEnabled ? config.maxTruePeakDbtp : 6, rmsDb + 3.0)
        : Number.NEGATIVE_INFINITY;
      result.set(def.id, {
        trackCount: owned.length,
        peakDb: clampedPeak,
        estLufs: Number.isFinite(rmsDb) ? Math.max(-48, rmsDb - 1.5) : Number.NEGATIVE_INFINITY,
      });
    }
    return result;
  }, [
    tracks,
    assignments,
    buses,
    conflicts.hasSoloConflict,
    config.soloPolicy,
    config.limiterEnabled,
    config.maxTruePeakDbtp,
  ]);

  const scheduleBlobRevoke = useCallback((url: string) => {
    blobUrlsRef.current.add(url);
    const timer = setTimeout(() => {
      revokeTimersRef.current.delete(timer);
      if (blobUrlsRef.current.has(url)) {
        blobUrlsRef.current.delete(url);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore revoke error
        }
      }
    }, URL_REVOKE_DELAY_MS);
    revokeTimersRef.current.add(timer);
  }, []);

  const triggerBlobDownload = useCallback(
    (
      bytes: BlobPart,
      mimeType: string,
      filename: string,
    ): { ok: boolean; error: string | null } => {
      if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
        return { ok: false, error: "この実行環境ではファイルダウンロードを利用できません。" };
      }
      let url: string | null = null;
      try {
        const blob = new Blob([bytes], { type: mimeType });
        url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        scheduleBlobRevoke(url);
        return { ok: true, error: null };
      } catch {
        if (url) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
          blobUrlsRef.current.delete(url);
        }
        return { ok: false, error: `「${filename}」のダウンロード起動に失敗しました。` };
      }
    },
    [scheduleBlobRevoke],
  );

  const reportStoreResult = useCallback(
    (res: { ok: boolean; error: string | null }, okMsg?: string) => {
      if (!res.ok) {
        if (res.error) setErrorMsg(res.error);
        setNoticeMsg(null);
        return false;
      }
      setErrorMsg(null);
      if (okMsg) setNoticeMsg(okMsg);
      return true;
    },
    [],
  );

  const handleAuditionStem = useCallback(
    (stemId: AudioStemId) => {
      if (auditionStemId === stemId) {
        stopAudition();
        return;
      }
      stopAudition();
      setErrorMsg(null);
      const rendered = renderAudioStemsBatch({
        projectName,
        tracks,
        manualAssignments: config.manualAssignments,
        includeStems: {
          dialogue: stemId === "dialogue",
          bgm: stemId === "bgm",
          sfx: stemId === "sfx",
          ambience: stemId === "ambience",
          full_mix: stemId === "full_mix",
        },
        buses,
        masterGainDb,
        masterMuted,
        ducking,
        duckingMode: config.duckingMode,
        soloPolicy: config.soloPolicy,
        sampleRateHz,
        bitDepth: config.bitDepth,
        durationSec: Math.min(durationSec, 1.0),
        targetLufs: config.targetLufs,
        maxTruePeakDbtp: config.maxTruePeakDbtp,
        toleranceLu: config.toleranceLu,
        limiterEnabled: config.limiterEnabled,
        normalizeToTarget: config.normalizeToTarget,
        namingTemplate: namingDraft,
        trackPcm,
        allowProbeFallback: true,
      });
      const item = rendered.stems.find((s) => s.stemId === stemId);
      if (!rendered.ok || !item?.pcm || item.isSilent) {
        setErrorMsg(rendered.error ?? "選択したステムは現在無音のため試聴できません。");
        return;
      }
      try {
        const factory = audioContextFactory;
        const ctx: AudioContextLike | null = factory
          ? factory()
          : typeof globalThis !== "undefined" && "AudioContext" in globalThis
            ? (new (
                globalThis.AudioContext as typeof AudioContext
              )() as unknown as AudioContextLike)
            : null;
        if (!ctx) {
          setNoticeMsg("音声出力デバイスが利用できないため、数値計測プレビューのみ更新しました。");
          return;
        }
        auditionCtxRef.current = ctx;
        if (ctx.state === "suspended") {
          Promise.resolve(ctx.resume?.()).catch(() => {});
        }
        const pcm = item.pcm;
        const buffer = ctx.createBuffer(2, pcm.left.length, pcm.sampleRateHz);
        buffer.getChannelData(0).set(pcm.left);
        buffer.getChannelData(1).set(pcm.right);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = false;
        const gain = ctx.createGain();
        gain.gain.value = 0.6;
        source.connect(gain);
        gain.connect(ctx.destination);
        auditionSourceRef.current = source;
        source.start();
        setAuditionStemId(stemId);
        const playMs = Math.max(
          200,
          Math.min(2000, Math.round((pcm.left.length / pcm.sampleRateHz) * 1000)),
        );
        const timer = setTimeout(() => {
          stopAudition();
        }, playMs);
        auditionStopTimerRef.current = timer;
      } catch {
        stopAudition();
        setErrorMsg("試聴再生を開始できませんでした。");
      }
    },
    [
      auditionStemId,
      audioContextFactory,
      buses,
      config,
      durationSec,
      ducking,
      masterGainDb,
      masterMuted,
      namingDraft,
      projectName,
      sampleRateHz,
      stopAudition,
      trackPcm,
      tracks,
    ],
  );

  const handleBatchExport = useCallback(
    (overrideStemId?: AudioStemId) => {
      if (exportLockRef.current) return;
      setErrorMsg(null);
      setNoticeMsg(null);

      if (!overrideStemId && !hasAnySelectedStem) {
        setErrorMsg("出力するステムを 1 つ以上選択してください。");
        return;
      }
      if (!namingValidation.valid) {
        setErrorMsg(namingValidation.error ?? "命名テンプレートを見直してください。");
        return;
      }

      exportLockRef.current = true;
      setExporting(true);
      const genAtStart = projectGenRef.current;

      try {
        const includeStems: Record<AudioStemId, boolean> = overrideStemId
          ? {
              dialogue: overrideStemId === "dialogue",
              bgm: overrideStemId === "bgm",
              sfx: overrideStemId === "sfx",
              ambience: overrideStemId === "ambience",
              full_mix: overrideStemId === "full_mix",
            }
          : { ...config.includeStems };

        const result = renderAudioStemsBatch({
          projectName,
          tracks,
          manualAssignments: config.manualAssignments,
          includeStems,
          buses,
          masterGainDb,
          masterMuted,
          ducking,
          duckingMode: config.duckingMode,
          soloPolicy: config.soloPolicy,
          sampleRateHz,
          bitDepth: config.bitDepth,
          durationSec,
          targetLufs: config.targetLufs,
          maxTruePeakDbtp: config.maxTruePeakDbtp,
          toleranceLu: config.toleranceLu,
          limiterEnabled: config.limiterEnabled,
          normalizeToTarget: config.normalizeToTarget,
          namingTemplate: namingValidation.normalized,
          trackPcm,
          allowProbeFallback: true,
        });

        if (!mountedRef.current || projectGenRef.current !== genAtStart) return;

        if (!result.ok && result.stems.length === 0) {
          setLastBatch(result);
          onBatchExported?.(result);
          setErrorMsg(result.error ?? "一括書き出しを実行できませんでした。");
          return;
        }

        const dlFailedByStem = new Map<AudioStemId, string>();
        const failedNames: string[] = [];
        for (const item of result.stems) {
          if (!item.included) continue;
          if (!item.wavBytes) {
            const msg = item.error ?? "WAV データ生成に失敗しました。";
            dlFailedByStem.set(item.stemId, msg);
            failedNames.push(item.labelJa);
            continue;
          }
          const copy = new Uint8Array(item.wavBytes);
          const dl = triggerBlobDownload(copy, "audio/wav", item.filename);
          if (!dl.ok) {
            dlFailedByStem.set(item.stemId, dl.error ?? "ダウンロード起動に失敗しました。");
            failedNames.push(item.filename);
          }
        }

        let manifestDlError: string | null = null;
        if (dlFailedByStem.size === 0) {
          const manifestText = buildStemDeliveryManifest(result, manifestFormat);
          const ext = manifestFormat === "markdown" ? "md" : manifestFormat;
          const mime =
            manifestFormat === "json"
              ? "application/json;charset=utf-8"
              : manifestFormat === "csv"
                ? "text/csv;charset=utf-8"
                : "text/markdown;charset=utf-8";
          const mdl = triggerBlobDownload(manifestText, mime, `stems_manifest.${ext}`);
          if (!mdl.ok) {
            manifestDlError = mdl.error ?? "納品チェックシートのダウンロードに失敗しました。";
          }
        }

        const hasDlFailure = dlFailedByStem.size > 0 || manifestDlError !== null;
        const finalResult: StemBatchRenderResult = hasDlFailure
          ? {
              ...result,
              ok: false,
              batchStatus: "failed",
              batchStatusJa: "一部失敗",
              error: manifestDlError ?? `ダウンロード失敗: ${failedNames.join(" / ")}`,
              stems: result.stems.map((s) => {
                const err = dlFailedByStem.get(s.stemId);
                if (!err) return s;
                return {
                  ...s,
                  status: "fail",
                  statusJa: "不合格",
                  error: err,
                  notesJa: err,
                };
              }),
            }
          : result;

        setLastBatch(finalResult);
        onBatchExported?.(finalResult);

        if (dlFailedByStem.size > 0) {
          setErrorMsg(
            `一部ファイルのダウンロードに失敗しました（${failedNames.join(" / ")}）。各行から再試行してください。`,
          );
          setNoticeTone("warn");
        } else if (manifestDlError) {
          setErrorMsg(manifestDlError);
          setNoticeTone("warn");
        } else if (finalResult.batchStatus === "needs_review") {
          setNoticeTone("warn");
          setNoticeMsg(
            "書き出しは完了しましたが、要確認または無音・音割れのステムが含まれます。一覧を確認してください。",
          );
        } else {
          setNoticeTone("ok");
          setNoticeMsg(
            `${finalResult.stems.filter((s) => s.included).length} ステムの WAV と納品チェックシートを書き出しました。`,
          );
        }
      } catch {
        if (mountedRef.current && projectGenRef.current === genAtStart) {
          setErrorMsg("書き出し処理中にエラーが発生しました。設定を見直して再試行してください。");
        }
      } finally {
        exportLockRef.current = false;
        if (mountedRef.current && projectGenRef.current === genAtStart) {
          setExporting(false);
        }
      }
    },
    [
      buses,
      config,
      durationSec,
      ducking,
      hasAnySelectedStem,
      manifestFormat,
      masterGainDb,
      masterMuted,
      namingValidation,
      onBatchExported,
      projectName,
      sampleRateHz,
      trackPcm,
      tracks,
      triggerBlobDownload,
    ],
  );

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (exportLockRef.current || e.repeat || isImeComposingKeyEvent(e)) return;
    if (isEditableTarget(e.target)) return;
    const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.stopPropagation();
      const res = e.shiftKey
        ? audioStemsActions.redo(projectId)
        : audioStemsActions.undo(projectId);
      if (res.error) setErrorMsg(res.error);
    }
  };

  const handleCommitNaming = () => {
    if (!namingValidation.valid) {
      setErrorMsg(namingValidation.error);
      return;
    }
    const ok = reportStoreResult(
      audioStemsActions.patchConfig(projectId, { namingTemplate: namingValidation.normalized }),
      "命名テンプレートを更新しました",
    );
    if (!ok) {
      // Explicitly restore draft & filename preview when persistence rolled back store state.
      setNamingDraft(config.namingTemplate);
    }
  };

  const handleImportJson = () => {
    const res = importAudioStemsPackJson(jsonText, projectId);
    if (reportStoreResult(res, "設定 JSON パックを読み込みました")) {
      setJsonText("");
    }
  };

  const handleImportFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_STEMS_JSON_BYTES) {
      setErrorMsg("JSON ファイルサイズが上限（1 MiB）を超えています。");
      return;
    }
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {
        // ignore abort failure
      }
      activeReaderRef.current = null;
    }
    const reader = new FileReader();
    activeReaderRef.current = reader;
    const gen = projectGenRef.current;
    reader.onload = () => {
      if (activeReaderRef.current !== reader) return;
      activeReaderRef.current = null;
      if (!mountedRef.current || projectGenRef.current !== gen) return;
      const text = typeof reader.result === "string" ? reader.result : "";
      const res = importAudioStemsPackJson(text, projectId);
      reportStoreResult(res, "ファイルから設定パックを読み込みました");
    };
    reader.onerror = () => {
      if (activeReaderRef.current !== reader) return;
      activeReaderRef.current = null;
      if (mountedRef.current && projectGenRef.current === gen) {
        setErrorMsg("JSON ファイルの読み込みに失敗しました。");
      }
    };
    reader.onabort = () => {
      if (activeReaderRef.current === reader) {
        activeReaderRef.current = null;
      }
    };
    reader.readAsText(file, "utf-8");
  };

  const handleExportManifestOnly = () => {
    if (!lastBatch || lastBatch.stems.length === 0) {
      setErrorMsg("先に一括書き出しを実行して結果を作成してください。");
      return;
    }
    const text = buildStemDeliveryManifest(lastBatch, manifestFormat);
    const ext = manifestFormat === "markdown" ? "md" : manifestFormat;
    const mime =
      manifestFormat === "json"
        ? "application/json;charset=utf-8"
        : manifestFormat === "csv"
          ? "text/csv;charset=utf-8"
          : "text/markdown;charset=utf-8";
    const dl = triggerBlobDownload(text, mime, `stems_manifest.${ext}`);
    if (!dl.ok) setErrorMsg(dl.error);
    else setNoticeMsg(`納品チェックシート（${manifestFormat.toUpperCase()}）を書き出しました。`);
  };

  const allPresets = useMemo(
    () => [...BUILT_IN_STEM_DELIVERY_PRESETS, ...customPresets],
    [customPresets],
  );

  return (
    <section
      data-testid="audio-stems-panel"
      aria-label="音声ステム一括書き出し・分離納品"
      onKeyDown={handlePanelKeyDown}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Header / Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5">
        <button
          type="button"
          data-testid="audio-stems-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 items-center gap-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent-focus)]"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">音声ステム一括書き出し・分離納品</span>
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {selectedStemIds.length} 本選択 / {config.bitDepth}-bit /{" "}
            {(sampleRateHz / 1000).toFixed(0)}kHz
          </span>
          <span
            data-testid="audio-stems-source-badge"
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
              hasRealPcm
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
            }`}
          >
            {hasRealPcm ? "実音源" : "試聴テスト波形"}
          </span>
          <span
            data-testid="audio-stems-ducking-badge"
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
          >
            {config.duckingMode === "post" ? "ダッキング反映" : "素の素材（プリ）"}
          </span>
          {open && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="audio-stems-undo-btn"
                disabled={!canUndo || exporting}
                onClick={() => reportStoreResult(audioStemsActions.undo(projectId))}
                aria-label="ステム設定を元に戻す"
                className={ACTION_BTN_CLASS}
              >
                <Undo2 className="h-3 w-3 shrink-0" />
                {!compact && <span>戻す</span>}
              </button>
              <button
                type="button"
                data-testid="audio-stems-redo-btn"
                disabled={!canRedo || exporting}
                onClick={() => reportStoreResult(audioStemsActions.redo(projectId))}
                aria-label="ステム設定をやり直す"
                className={ACTION_BTN_CLASS}
              >
                <Redo2 className="h-3 w-3 shrink-0" />
                {!compact && <span>やり直し</span>}
              </button>
            </div>
          )}
        </div>
      </div>

      {open && (
        <div className="flex flex-col gap-2.5 p-2.5">
          {/* Single live alert region for errors */}
          {errorMsg && (
            <div
              role="alert"
              data-testid="audio-stems-alert"
              className="flex items-start gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">{errorMsg}</span>
            </div>
          )}

          {noticeMsg && !errorMsg && (
            <div
              data-testid="audio-stems-notice"
              data-notice-tone={noticeTone}
              className={`flex items-start gap-1.5 rounded-[2px] border px-2.5 py-1.5 text-[10px] ${
                noticeTone === "warn"
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {noticeTone === "warn" ? (
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span className="min-w-0 break-words">{noticeMsg}</span>
            </div>
          )}

          {conflicts.warningJa && (
            <div
              data-testid="audio-stems-conflict-warning"
              className="flex items-start gap-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-1.5 text-[10px] text-[var(--tone-amber-fg)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">{conflicts.warningJa}</span>
            </div>
          )}

          {/* Delivery Presets */}
          <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                納品プリセット
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <input
                  type="text"
                  value={newPresetName}
                  disabled={exporting}
                  onChange={(e) => setNewPresetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) return;
                    if (e.key === "Enter" && !e.repeat) {
                      const res = audioStemsActions.saveCustomPreset(projectId, newPresetName);
                      if (reportStoreResult(res, "独自プリセットを保存しました")) {
                        setNewPresetName("");
                      }
                    }
                  }}
                  placeholder="独自プリセット名"
                  aria-label="独自プリセット名"
                  className="h-[22px] w-[132px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="audio-stems-save-preset-btn"
                  disabled={exporting}
                  onClick={() => {
                    const res = audioStemsActions.saveCustomPreset(projectId, newPresetName);
                    if (reportStoreResult(res, "独自プリセットを保存しました")) {
                      setNewPresetName("");
                    }
                  }}
                  className={ACTION_BTN_CLASS}
                >
                  <Save className="h-3 w-3 shrink-0" />
                  <span>保存</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {allPresets.map((preset) => {
                const active = config.activePresetId === preset.id;
                return (
                  <div key={preset.id} className="flex items-center gap-0.5">
                    <button
                      type="button"
                      data-testid={`audio-stems-preset-${preset.id}`}
                      aria-pressed={active}
                      disabled={exporting}
                      onClick={() =>
                        reportStoreResult(
                          audioStemsActions.applyPreset(projectId, preset),
                          `「${preset.name}」を適用しました`,
                        )
                      }
                      title={preset.description}
                      className={`flex h-[24px] shrink-0 items-center whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                        active
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      {preset.shortLabel}
                    </button>
                    {!preset.builtIn && (
                      <button
                        type="button"
                        disabled={exporting}
                        aria-label={`「${preset.name}」を削除`}
                        onClick={() =>
                          reportStoreResult(
                            audioStemsActions.deleteCustomPreset(preset.id),
                            "独自プリセットを削除しました",
                          )
                        }
                        className={`flex h-[24px] items-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Export Policies & DSP Options */}
          <div className="grid grid-cols-1 gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2 sm:grid-cols-2 xl:grid-cols-5">
            <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>ビット深度</span>
              <select
                data-testid="audio-stems-bitdepth"
                value={String(config.bitDepth)}
                disabled={exporting}
                onChange={(e) => {
                  const nextBit: StemBitDepth = Number(e.target.value) === 16 ? 16 : 24;
                  reportStoreResult(
                    audioStemsActions.patchConfig(projectId, { bitDepth: nextBit }),
                  );
                }}
                className={SELECT_CLASS}
              >
                <option value="24">24-bit（納品標準）</option>
                <option value="16">16-bit（軽量）</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>ソロ状態の扱い</span>
              <select
                data-testid="audio-stems-solo-policy"
                value={config.soloPolicy}
                disabled={exporting}
                onChange={(e) => {
                  const val: StemSoloPolicy =
                    e.target.value === "respect_solo" ? "respect_solo" : "ignore_solo";
                  reportStoreResult(audioStemsActions.patchConfig(projectId, { soloPolicy: val }));
                }}
                className={SELECT_CLASS}
              >
                <option value="ignore_solo">ソロ無視（全ステム分離）</option>
                <option value="respect_solo">ソロ状態を反映</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>自動ダッキング</span>
              <select
                data-testid="audio-stems-ducking-mode"
                value={config.duckingMode}
                disabled={exporting}
                onChange={(e) => {
                  const val: StemDuckingMode = e.target.value === "pre" ? "pre" : "post";
                  reportStoreResult(audioStemsActions.patchConfig(projectId, { duckingMode: val }));
                }}
                className={SELECT_CLASS}
              >
                <option value="post">ポスト（ダッキング反映）</option>
                <option value="pre">プリ（素の素材）</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>目標 LUFS / 天井 dBTP</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  step="0.5"
                  min={-48}
                  max={-5}
                  value={config.targetLufs}
                  disabled={exporting}
                  aria-label="目標 LUFS"
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) {
                      reportStoreResult(
                        audioStemsActions.patchConfig(projectId, {
                          targetLufs: Math.max(-48, Math.min(-5, n)),
                          activePresetId: "custom",
                        }),
                      );
                    }
                  }}
                  className="h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <input
                  type="number"
                  step="0.5"
                  min={-12}
                  max={0}
                  value={config.maxTruePeakDbtp}
                  disabled={exporting}
                  aria-label="トゥルーピーク天井 dBTP"
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) {
                      reportStoreResult(
                        audioStemsActions.patchConfig(projectId, {
                          maxTruePeakDbtp: Math.max(-12, Math.min(0, n)),
                          activePresetId: "custom",
                        }),
                      );
                    }
                  }}
                  className="h-[24px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
              </div>
            </label>

            <div className="flex flex-col justify-end gap-1 text-[10px] text-[var(--text-primary)]">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  data-testid="audio-stems-limiter-toggle"
                  checked={config.limiterEnabled}
                  disabled={exporting}
                  onChange={(e) =>
                    reportStoreResult(
                      audioStemsActions.patchConfig(projectId, {
                        limiterEnabled: e.target.checked,
                      }),
                    )
                  }
                />
                <span>音割れ防止リミッター</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  data-testid="audio-stems-normalize-toggle"
                  checked={config.normalizeToTarget}
                  disabled={exporting}
                  onChange={(e) =>
                    reportStoreResult(
                      audioStemsActions.patchConfig(projectId, {
                        normalizeToTarget: e.target.checked,
                      }),
                    )
                  }
                />
                <span>目標 LUFS へ自動正規化</span>
              </label>
            </div>
          </div>

          {/* Stem Role Rows */}
          <fieldset
            data-testid="audio-stems-selection-group"
            aria-label="出力するステム選択"
            aria-invalid={!hasAnySelectedStem}
            className="m-0 flex min-w-0 flex-col gap-1 overflow-x-auto border-0 p-0"
          >
            {AUDIO_STEM_DEFINITIONS.map((def) => {
              const checked = Boolean(config.includeStems[def.id]);
              const preview = previewLevels.get(def.id) ?? {
                trackCount: 0,
                peakDb: Number.NEGATIVE_INFINITY,
                estLufs: Number.NEGATIVE_INFINITY,
              };
              const rendered = lastBatch?.stems.find((s) => s.stemId === def.id) ?? null;
              const isAuditioning = auditionStemId === def.id;

              return (
                <div
                  key={def.id}
                  data-testid={`audio-stem-row-${def.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
                >
                  <div className="flex min-w-[190px] items-center gap-2">
                    <input
                      type="checkbox"
                      data-testid={`audio-stem-include-${def.id}`}
                      checked={checked}
                      disabled={exporting}
                      aria-label={`${def.labelJa}を書き出す`}
                      onChange={() =>
                        reportStoreResult(audioStemsActions.toggleStem(projectId, def.id))
                      }
                    />
                    <span
                      className="inline-flex min-w-[34px] justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1 py-0.5 text-[10px] font-semibold"
                      style={{ color: def.toneVar }}
                    >
                      {def.shortLabel}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                        {def.labelJa}
                      </div>
                      <div className="truncate text-[10px] text-[var(--text-muted)]">
                        {preview.trackCount} TRK ・ {previewFilenames[def.id]}
                      </div>
                    </div>
                  </div>

                  {/* Predicted Peak / LUFS Bar */}
                  <div className="flex min-w-[140px] flex-1 items-center gap-2">
                    <div className="h-[8px] min-w-[80px] flex-1 overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]">
                      <div
                        className="h-full bg-[var(--status-ok)] transition-all"
                        style={{
                          width: `${lufsToPct(rendered ? rendered.integratedLufs : preview.estLufs)}%`,
                        }}
                      />
                    </div>
                    <span className="min-w-[84px] text-right text-[10px] text-[var(--text-secondary)]">
                      {formatDbShort(rendered ? rendered.integratedLufs : preview.estLufs)} LUFS /{" "}
                      {formatDbShort(rendered ? rendered.truePeakDbtp : preview.peakDb)} dB
                    </span>
                  </div>

                  {/* Audition & QC Status */}
                  <div className="flex items-center gap-1.5">
                    {rendered?.included && (
                      <span
                        data-testid={`audio-stem-status-${def.id}`}
                        className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadgeClasses(rendered.status)}`}
                      >
                        {rendered.statusJa}
                      </span>
                    )}
                    <button
                      type="button"
                      data-testid={`audio-stem-audition-${def.id}`}
                      aria-label={`${def.labelJa}を試聴`}
                      disabled={exporting}
                      onClick={() => handleAuditionStem(def.id)}
                      className={ACTION_BTN_CLASS}
                    >
                      {isAuditioning ? (
                        <Square className="h-2.5 w-2.5 shrink-0" />
                      ) : (
                        <Play className="h-2.5 w-2.5 shrink-0" />
                      )}
                      <span>{isAuditioning ? "停止" : "試聴"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </fieldset>

          {/* Expandable Track Assignment Matrix */}
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)]">
            <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5">
              <button
                type="button"
                data-testid="audio-stems-matrix-toggle"
                aria-expanded={matrixOpen}
                onClick={() => setMatrixOpen((v) => !v)}
                className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {matrixOpen ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
                <span>トラック役割割当マトリクス（{tracks.length} TRK）</span>
              </button>
              {matrixOpen && (
                <button
                  type="button"
                  data-testid="audio-stems-reset-assign-btn"
                  disabled={exporting}
                  onClick={() =>
                    reportStoreResult(
                      audioStemsActions.resetTrackAssignments(projectId),
                      "自動分類に戻しました",
                    )
                  }
                  className={ACTION_BTN_CLASS}
                >
                  <RotateCcw className="h-3 w-3 shrink-0" />
                  <span>自動分類に戻す</span>
                </button>
              )}
            </div>

            {matrixOpen && (
              <div className="flex flex-col gap-1 border-t border-[var(--border-subtle)] p-2">
                {tracks.map((track) => {
                  const assigned = assignments[track.id] ?? "dialogue";
                  return (
                    <div
                      key={track.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
                    >
                      <div className="flex min-w-0 items-center gap-1.5 text-[10px]">
                        <span className="truncate font-semibold text-[var(--text-primary)]">
                          {track.name}
                        </span>
                        {track.muted && (
                          <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 text-[10px] text-[var(--btn-danger-fg)]">
                            ミュート除外
                          </span>
                        )}
                        {track.solo && (
                          <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 text-[10px] text-[var(--tone-amber-fg)]">
                            ソロ中
                          </span>
                        )}
                        {!track.muted && track.gainDb <= -60 && (
                          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1 text-[10px] text-[var(--text-muted)]">
                            下限カット
                          </span>
                        )}
                      </div>
                      <select
                        data-testid={`audio-stem-assign-${track.id}`}
                        aria-label={`${track.name}の役割`}
                        value={assigned}
                        disabled={exporting}
                        onChange={(e) => {
                          const nextRole = e.target.value as IndividualStemId;
                          if (INDIVIDUAL_STEM_IDS.includes(nextRole)) {
                            reportStoreResult(
                              audioStemsActions.assignTrackStem(projectId, track.id, nextRole),
                            );
                          }
                        }}
                        className={SELECT_CLASS}
                      >
                        <option value="dialogue">セリフ・ナレーション</option>
                        <option value="bgm">BGM・音楽</option>
                        <option value="sfx">効果音</option>
                        <option value="ambience">環境音</option>
                      </select>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Naming Template & Batch Export Controls */}
          <div className="flex flex-col gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2">
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>命名テンプレート（{`{project} {stem} {date} {lufs} {bits} {sr}`}）</span>
                <input
                  type="text"
                  data-testid="audio-stems-naming-input"
                  value={namingDraft}
                  aria-invalid={!namingValidation.valid}
                  disabled={exporting}
                  onChange={(e) => setNamingDraft(e.target.value)}
                  onBlur={() => {
                    if (namingDraft !== config.namingTemplate && namingValidation.valid) {
                      handleCommitNaming();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) return;
                    if (e.key === "Enter" && !e.repeat) handleCommitNaming();
                  }}
                  className={`h-[26px] w-full rounded-[2px] border bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] outline-none ${
                    namingValidation.valid
                      ? "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                      : "border-[var(--btn-danger-border)]"
                  }`}
                />
              </label>

              <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>納品一覧形式</span>
                <select
                  data-testid="audio-stems-manifest-format"
                  value={manifestFormat}
                  disabled={exporting}
                  onChange={(e) => setManifestFormat(e.target.value as StemManifestFormat)}
                  className={SELECT_CLASS}
                >
                  <option value="markdown">Markdown (.md)</option>
                  <option value="csv">CSV (.csv)</option>
                  <option value="json">JSON (.json)</option>
                </select>
              </label>

              <button
                type="button"
                data-testid="audio-stems-export-btn"
                disabled={exporting}
                onClick={() => handleBatchExport()}
                className={`flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 text-[10px] font-semibold text-[var(--accent-on-solid)] hover:border-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                {exporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                ) : (
                  <Download className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>選択ステムを一括書き出し（WAV＋納品一覧）</span>
              </button>

              <button
                type="button"
                data-testid="audio-stems-manifest-btn"
                disabled={exporting || !lastBatch}
                onClick={handleExportManifestOnly}
                className={ACTION_BTN_CLASS}
              >
                {manifestFormat === "csv" ? (
                  <FileSpreadsheet className="h-3 w-3 shrink-0" />
                ) : (
                  <FileText className="h-3 w-3 shrink-0" />
                )}
                <span>一覧のみ保存</span>
              </button>

              <button
                type="button"
                data-testid="audio-stems-share-toggle"
                aria-expanded={shareOpen}
                onClick={() => setShareOpen((v) => !v)}
                className={ACTION_BTN_CLASS}
              >
                <Share2 className="h-3 w-3 shrink-0" />
                <span>設定 JSON 共有</span>
              </button>
            </div>
          </div>

          {/* JSON Share Drawer */}
          {shareOpen && (
            <div
              data-testid="audio-stems-share-drawer"
              className="flex flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  ステム設定パック JSON 共有（最大 1 MiB / 原子検証）
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="audio-stems-export-json-btn"
                    disabled={exporting}
                    onClick={() => setJsonText(exportAudioStemsPackJson(projectId))}
                    className={ACTION_BTN_CLASS}
                  >
                    <Download className="h-3 w-3 shrink-0" />
                    <span>現在の設定を生成</span>
                  </button>
                  <button
                    type="button"
                    data-testid="audio-stems-import-json-btn"
                    disabled={exporting}
                    onClick={handleImportJson}
                    className={ACTION_BTN_CLASS}
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>JSON を読み込み</span>
                  </button>
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => jsonFileInputRef.current?.click()}
                    className={ACTION_BTN_CLASS}
                  >
                    <span>ファイル選択</span>
                  </button>
                  <input
                    ref={jsonFileInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) => {
                      handleImportFile(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </div>
              </div>
              <textarea
                data-testid="audio-stems-json-textarea"
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
                rows={4}
                aria-label="設定パック JSON"
                placeholder="JSON を貼り付けるか「現在の設定を生成」を押してください"
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
            </div>
          )}

          {/* Post-Export Verification Table */}
          {lastBatch && lastBatch.stems.length > 0 && (
            <div
              data-testid="audio-stems-result-table"
              className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                  書き出し検証結果
                </span>
                <span
                  data-testid="audio-stems-batch-status"
                  className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadgeClasses(
                    lastBatch.batchStatus === "ok"
                      ? "pass"
                      : lastBatch.batchStatus === "needs_review"
                        ? "warn"
                        : "fail",
                  )}`}
                >
                  {lastBatch.batchStatusJa}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[600px] border-collapse text-left text-[10px]">
                  <thead>
                    <tr className="border-b border-[var(--border-default)] text-[var(--text-secondary)]">
                      <th className="py-1 pr-2 font-medium">役割</th>
                      <th className="py-1 pr-2 font-medium">ファイル名</th>
                      <th className="py-1 pr-2 text-right font-medium">LUFS</th>
                      <th className="py-1 pr-2 text-right font-medium">TP dBTP</th>
                      <th className="py-1 pr-2 text-right font-medium">RMS</th>
                      <th className="py-1 pr-2 font-medium">音漏れ</th>
                      <th className="py-1 pr-2 font-medium">音割れ</th>
                      <th className="py-1 pr-2 font-medium">判定</th>
                      <th className="py-1 font-medium">備考 / 再試行</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lastBatch.stems
                      .filter((item) => item.included)
                      .map((item) => (
                        <tr
                          key={item.stemId}
                          className="border-b border-[var(--border-subtle)] text-[var(--text-primary)]"
                        >
                          <td className="py-1 pr-2 whitespace-nowrap font-medium">
                            {item.labelJa}
                          </td>
                          <td className="py-1 pr-2 whitespace-nowrap text-[var(--text-secondary)]">
                            {item.filename}
                          </td>
                          <td className="py-1 pr-2 text-right whitespace-nowrap">
                            {formatDbShort(item.integratedLufs)}
                          </td>
                          <td className="py-1 pr-2 text-right whitespace-nowrap">
                            {formatDbShort(item.truePeakDbtp)}
                          </td>
                          <td className="py-1 pr-2 text-right whitespace-nowrap">
                            {formatDbShort(item.rmsDb)}
                          </td>
                          <td className="py-1 pr-2 whitespace-nowrap">
                            {item.leakageMaxAbs.toFixed(1)}
                          </td>
                          <td className="py-1 pr-2 whitespace-nowrap">
                            {item.isClipping ? "あり" : "なし"}
                          </td>
                          <td className="py-1 pr-2 whitespace-nowrap">
                            <span
                              className={`rounded-[2px] border px-1 py-0.5 text-[10px] font-semibold ${statusBadgeClasses(item.status)}`}
                            >
                              {item.statusJa}
                            </span>
                          </td>
                          <td className="py-1 flex items-center gap-1.5 whitespace-nowrap text-[var(--text-secondary)]">
                            <span>{item.notesJa}</span>
                            {(item.status === "fail" || item.error !== null) && (
                              <button
                                type="button"
                                data-testid={`audio-stem-retry-${item.stemId}`}
                                disabled={exporting}
                                onClick={() => handleBatchExport(item.stemId)}
                                className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                              >
                                再試行
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
