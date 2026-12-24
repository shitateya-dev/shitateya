import {
  AlertTriangle,
  ClipboardCopy,
  Download,
  Lock,
  Palette,
  Plus,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Trash2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { CelSceneLightingStudioPanel } from "./CelSceneLightingStudioPanel";
import {
  buildCellColorMap,
  type CelCharacterPalette,
  computeDeltaE76,
  computeWcagContrastRatio,
  evaluatePairContrastWarnings,
  exportPaletteCsv,
  exportPaletteMarkdown,
  exportPalettePackJson,
  exportPaletteToGpl,
  interpolateVariationColors,
  isLightSurfaceHex,
  MAX_PALETTE_PAYLOAD_BYTES,
  MAX_PALETTE_VARIATIONS,
  type ResolvedSwatchColor,
  resolvePaletteVariation,
  utf8ByteLength,
} from "./celPaletteEngine";
import {
  celPaletteActions,
  normalizePaletteProjectId,
  useCelPaletteState,
} from "./celPaletteStore";

const USE_ISO_LAYOUT_EFFECT = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const OPAQUE_DISABLED_BTN =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

type ShareFormat = "json" | "gpl" | "csv" | "markdown";
type AuxDrawerId = "add-char" | "rename-char" | "delete-char" | "add-swatch" | "add-var" | "share";

export interface PaletteExternalFeedback {
  readonly seq: number;
  readonly tone: "ok" | "error";
  readonly message: string;
}

export interface CelPaletteStudioPanelProps {
  readonly projectId?: string | null;
  /** 現在のタイムシートに存在する全セルキー一覧（正規化済み照合用） */
  readonly existingCellKeys: readonly string[];
  /** セルキー -> 表示名（人間に読めるラベル） */
  readonly cellDisplayLabels: Readonly<Record<string, string>>;
  /** ヘッダ共通の元に戻す/やり直す/初期化から届く通知・エラー（単一 role="alert" 集約用） */
  readonly externalFeedback?: PaletteExternalFeedback | null;
}

interface PendingDownload {
  readonly timerId: ReturnType<typeof setTimeout>;
  readonly url: string;
}

function getEventRepeat(event: ReactKeyboardEvent | KeyboardEvent): boolean {
  return Boolean(event.repeat || ("nativeEvent" in event && event.nativeEvent?.repeat));
}

function swatchInkClass(hex: string): string {
  return isLightSurfaceHex(hex) ? "text-[var(--meter-well-bg)]" : "text-[var(--canvas-hud-fg)]";
}

function findSwatchHex(
  resolved: readonly ResolvedSwatchColor[],
  preferredNames: readonly string[],
  fallbackHex: string,
): string {
  for (const name of preferredNames) {
    const found = resolved.find((s) => s.swatch.name.includes(name));
    if (found) return found.hex;
  }
  return resolved[0]?.hex ?? fallbackHex;
}

function CharacterCelPreview({
  title,
  variationName,
  resolved,
  badge,
  testId,
}: {
  readonly title: string;
  readonly variationName: string;
  readonly resolved: readonly ResolvedSwatchColor[];
  readonly badge?: string;
  readonly testId: string;
}) {
  const hairBase = findSwatchHex(resolved, ["髪ベース", "髪"], "#3A5A8C");
  const hairShadow = findSwatchHex(resolved, ["髪影"], hairBase);
  const hairHi = findSwatchHex(resolved, ["髪ハイライト"], hairBase);
  const skinBase = findSwatchHex(resolved, ["肌ベース", "肌"], "#F2C9A8");
  const skinShadow = findSwatchHex(resolved, ["肌影"], skinBase);
  const clothMain = findSwatchHex(resolved, ["衣装メイン", "衣装"], "#2E6F68");
  const clothShadow = findSwatchHex(resolved, ["衣装影"], clothMain);
  const lineArt = findSwatchHex(resolved, ["線画"], "#1C2026");

  return (
    <div
      data-testid={testId}
      className="flex min-w-0 flex-1 flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-[var(--text-primary)]">{title}</span>
          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {variationName}
          </span>
        </div>
        {badge && (
          <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]">
            {badge}
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <div className="flex h-[108px] w-[108px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1">
          <svg
            viewBox="0 0 120 120"
            className="h-full w-full"
            role="img"
            aria-label={`${title} ${variationName} プレビュー`}
          >
            {/* 衣装ベース・影 */}
            <path
              d="M22 118 C24 88 38 78 60 78 C82 78 96 88 98 118 Z"
              fill={clothMain}
              stroke={lineArt}
              strokeWidth="2.5"
            />
            <path d="M22 118 C24 94 34 83 52 80 L48 118 Z" fill={clothShadow} />
            {/* 首・肌ベース・影 */}
            <rect
              x="50"
              y="66"
              width="20"
              height="18"
              fill={skinShadow}
              stroke={lineArt}
              strokeWidth="2"
            />
            <ellipse
              cx="60"
              cy="50"
              rx="22"
              ry="25"
              fill={skinBase}
              stroke={lineArt}
              strokeWidth="2.5"
            />
            <path d="M40 52 C42 66 50 74 60 75 C50 68 45 60 44 48 Z" fill={skinShadow} />
            {/* 髪後ろ・ベース・影・ハイライト */}
            <path
              d="M32 54 C30 26 44 12 60 12 C76 12 90 26 88 54 L94 74 C86 70 83 62 82 52 C80 34 72 28 60 28 C48 28 40 34 38 52 C37 62 34 70 26 74 Z"
              fill={hairBase}
              stroke={lineArt}
              strokeWidth="2.5"
            />
            <path d="M36 42 C36 22 48 15 62 15 C54 20 48 28 44 42 Z" fill={hairShadow} />
            <path
              d="M46 26 C54 22 66 22 74 27"
              fill="none"
              stroke={hairHi}
              strokeWidth="4"
              strokeLinecap="round"
            />
            {/* 目・口線画 */}
            <circle cx="52" cy="52" r="2.6" fill={lineArt} />
            <circle cx="68" cy="52" r="2.6" fill={lineArt} />
            <path
              d="M55 62 Q60 66 65 62"
              fill="none"
              stroke={lineArt}
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </div>
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
          {resolved.slice(0, 8).map((item) => (
            <div
              key={item.swatch.swatchId}
              className="flex min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5"
            >
              <span
                className="h-3 w-3 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                style={{ backgroundColor: item.hex }}
              />
              <span className="min-w-0 break-words text-[10px] text-[var(--text-primary)]">
                {item.swatch.name}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function CelPaletteStudioPanel({
  projectId,
  existingCellKeys,
  cellDisplayLabels,
  externalFeedback,
}: CelPaletteStudioPanelProps) {
  const normProjectId = normalizePaletteProjectId(projectId);
  const store = useCelPaletteState(normProjectId);
  const activePalette: CelCharacterPalette =
    store.palettes.find((p) => p.paletteId === store.activePaletteId) ?? store.palettes[0];

  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [compareVariationId, setCompareVariationId] = useState<string>("daylight");

  // Interpolation state
  const [interpFromId, setInterpFromId] = useState<string>("sunset");
  const [interpToId, setInterpToId] = useState<string>("night");
  const [interpPercent, setInterpPercent] = useState<number>(50);
  const [interpName, setInterpName] = useState<string>("黄昏（補間）");

  // Auxiliary drawer stack (LIFO Escape)
  const [drawerStack, setDrawerStack] = useState<AuxDrawerId[]>([]);
  const topDrawer = drawerStack[drawerStack.length - 1] ?? null;

  // Form drafts
  const [charNameDraft, setCharNameDraft] = useState("");
  const [swatchNameDraft, setSwatchNameDraft] = useState("");
  const [swatchHexDraft, setSwatchHexDraft] = useState("#6C8CD5");
  const [swatchOpacityDraft, setSwatchOpacityDraft] = useState("100");
  const [swatchCellsDraft, setSwatchCellsDraft] = useState("");
  const [swatchShadowOfDraft, setSwatchShadowOfDraft] = useState("");
  const [varNameDraft, setVarNameDraft] = useState("");
  const [varHueDraft, setVarHueDraft] = useState("0");
  const [varSatDraft, setVarSatDraft] = useState("1");
  const [varLumDraft, setVarLumDraft] = useState("0.9");
  const [varTintDraft, setVarTintDraft] = useState("#3B82F6");
  const [varStrengthDraft, setVarStrengthDraft] = useState("0.2");

  // Inline swatch draft map for strict editing
  const [editingSwatchId, setEditingSwatchId] = useState<string | null>(null);
  const [inlineHexDraft, setInlineHexDraft] = useState("");
  const [inlineOpacityDraft, setInlineOpacityDraft] = useState("100");
  const [inlineCellsDraft, setInlineCellsDraft] = useState("");
  const [inlineNameDraft, setInlineNameDraft] = useState("");

  // Share drawer state
  const [shareFormat, setShareFormat] = useState<ShareFormat>("json");
  const [shareText, setShareText] = useState("");

  const mountedRef = useRef(true);
  const opLockRef = useRef(false);
  const pendingDownloadsRef = useRef<PendingDownload[]>([]);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readerTokenRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevProjectIdRef = useRef(normProjectId);

  const runLocked = useCallback((fn: () => void) => {
    if (opLockRef.current) return;
    opLockRef.current = true;
    try {
      fn();
    } finally {
      opLockRef.current = false;
    }
  }, []);

  const clearFeedback = useCallback(() => {
    setAlertMessage(null);
    setStatusMessage(null);
  }, []);

  const clearAllTransient = useCallback(() => {
    readerTokenRef.current += 1;
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {
        // ignore
      }
      activeReaderRef.current = null;
    }
    setDrawerStack([]);
    setEditingSwatchId(null);
    setCharNameDraft("");
    setSwatchNameDraft("");
    setSwatchHexDraft("#6C8CD5");
    setSwatchOpacityDraft("100");
    setSwatchCellsDraft("");
    setSwatchShadowOfDraft("");
    setVarNameDraft("");
    setVarHueDraft("0");
    setVarSatDraft("1");
    setVarLumDraft("0.9");
    setVarTintDraft("#3B82F6");
    setVarStrengthDraft("0.2");
    setInlineNameDraft("");
    setInlineHexDraft("");
    setInlineOpacityDraft("100");
    setInlineCellsDraft("");
    setInterpFromId("sunset");
    setInterpToId("night");
    setInterpPercent(50);
    setInterpName("黄昏（補間）");
    setShareText("");
    setAlertMessage(null);
    setStatusMessage(null);
    setCompareVariationId("daylight");
  }, []);

  // Forward header Undo/Redo/Reset feedback into the single alert/status banner
  const lastExtSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (!externalFeedback) return;
    if (lastExtSeqRef.current === externalFeedback.seq) return;
    lastExtSeqRef.current = externalFeedback.seq;
    if (externalFeedback.tone === "error") {
      setStatusMessage(null);
      setAlertMessage(externalFeedback.message);
    } else {
      setAlertMessage(null);
      setStatusMessage(externalFeedback.message);
    }
  }, [externalFeedback]);

  // Lifecycle cleanup for StrictMode & unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      readerTokenRef.current += 1;
      if (activeReaderRef.current) {
        try {
          activeReaderRef.current.abort();
        } catch {
          // ignore
        }
        activeReaderRef.current = null;
      }
      for (const entry of pendingDownloadsRef.current) {
        clearTimeout(entry.timerId);
        try {
          URL.revokeObjectURL(entry.url);
        } catch {
          // ignore
        }
      }
      pendingDownloadsRef.current = [];
    };
  }, []);

  // Reset drafts, alerts, drawers on projectId change
  useEffect(() => {
    if (prevProjectIdRef.current !== normProjectId) {
      prevProjectIdRef.current = normProjectId;
      clearAllTransient();
    }
  }, [normProjectId, clearAllTransient]);

  const toggleDrawer = useCallback((id: AuxDrawerId) => {
    setDrawerStack((prev) => {
      if (prev[prev.length - 1] === id) return prev.slice(0, -1);
      return [...prev.filter((d) => d !== id), id];
    });
  }, []);

  const closeTopDrawer = useCallback(() => {
    setDrawerStack((prev) => prev.slice(0, -1));
  }, []);

  // LIFO Escape handler — only registered when an inner UI layer is open
  const hasInnerLayer = drawerStack.length > 0 || editingSwatchId !== null;
  const escapeActionRef = useRef<() => void>(() => {});
  escapeActionRef.current = () => {
    if (
      typeof window !== "undefined" &&
      (window.event as KeyboardEvent | undefined)?.repeat === true
    ) {
      return;
    }
    if (editingSwatchId !== null) {
      setEditingSwatchId(null);
      setAlertMessage(null);
      return;
    }
    if (drawerStack.length > 0) {
      closeTopDrawer();
    }
  };

  USE_ISO_LAYOUT_EFFECT(() => {
    if (!hasInnerLayer) return;
    return registerModalEscapeHandler(() => {
      escapeActionRef.current();
    });
  }, [hasInnerLayer]);

  const guardInputKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onEnter?: () => void,
    onEscape?: () => void,
  ) => {
    if (isImeComposingStudioKey(event)) {
      event.stopPropagation();
      return;
    }
    if (getEventRepeat(event)) {
      if (
        event.key === "Enter" ||
        event.key === "Escape" ||
        event.key === "Delete" ||
        event.key === "Backspace"
      ) {
        if (event.key === "Enter" || event.key === "Escape") event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape?.();
      return;
    }
    if (event.key === "Enter" && onEnter) {
      event.preventDefault();
      event.stopPropagation();
      onEnter();
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.stopPropagation();
    }
  };

  const guardButtonKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isImeComposingStudioKey(event)) {
      event.stopPropagation();
      return;
    }
    if (getEventRepeat(event) && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const resolvedActive = useMemo(
    () => resolvePaletteVariation(activePalette, activePalette.activeVariationId),
    [activePalette],
  );
  const resolvedCompare = useMemo(
    () => resolvePaletteVariation(activePalette, compareVariationId),
    [activePalette, compareVariationId],
  );
  const abMetrics = useMemo(() => {
    const compareMap = new Map(resolvedCompare.swatches.map((s) => [s.swatch.swatchId, s]));
    let sumDeltaE = 0;
    let maxDeltaE = 0;
    let count = 0;
    let minContrast: number | null = null;
    for (const itemB of resolvedActive.swatches) {
      const itemA = compareMap.get(itemB.swatch.swatchId);
      if (itemA) {
        const de = computeDeltaE76(itemA.effectiveHex, itemB.effectiveHex);
        sumDeltaE += de;
        if (de > maxDeltaE) maxDeltaE = de;
        count += 1;
      }
      if (itemB.swatch.shadowOfSwatchId) {
        const base = resolvedActive.swatches.find(
          (s) => s.swatch.swatchId === itemB.swatch.shadowOfSwatchId,
        );
        if (base) {
          const ratio = computeWcagContrastRatio(itemB.effectiveHex, base.effectiveHex);
          if (minContrast === null || ratio < minContrast) minContrast = ratio;
        }
      }
    }
    return {
      avgDeltaE: count > 0 ? sumDeltaE / count : 0,
      maxDeltaE,
      minPairContrast: minContrast,
    };
  }, [resolvedActive, resolvedCompare]);
  const contrastWarnings = useMemo(
    () => evaluatePairContrastWarnings(resolvedActive),
    [resolvedActive],
  );
  const warningsBySwatchId = useMemo(() => {
    const map = new Map<string, (typeof contrastWarnings)[number]>();
    for (const w of contrastWarnings) map.set(w.swatchId, w);
    return map;
  }, [contrastWarnings]);
  const cellBindings = useMemo(
    () => buildCellColorMap(resolvedActive, existingCellKeys),
    [resolvedActive, existingCellKeys],
  );
  const interpPreview = useMemo(
    () => interpolateVariationColors(activePalette, interpFromId, interpToId, interpPercent / 100),
    [activePalette, interpFromId, interpToId, interpPercent],
  );

  const buildShareOutput = useCallback(
    (fmt: ShareFormat): string => {
      if (fmt === "json") return exportPalettePackJson(store.palettes);
      if (fmt === "gpl") return exportPaletteToGpl(activePalette, activePalette.activeVariationId);
      if (fmt === "csv") {
        return exportPaletteCsv(activePalette, activePalette.activeVariationId, existingCellKeys);
      }
      return exportPaletteMarkdown(
        activePalette,
        activePalette.activeVariationId,
        existingCellKeys,
      );
    },
    [store.palettes, activePalette, existingCellKeys],
  );

  const triggerDownload = (filename: string, content: string, mime: string) => {
    if (
      typeof document === "undefined" ||
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      setAlertMessage("この環境ではファイル保存に対応していません。");
      return;
    }
    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([content], { type: mime });
      url = URL.createObjectURL(blob);
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      const createdUrl = url;
      const timerId = setTimeout(() => {
        try {
          URL.revokeObjectURL(createdUrl);
        } catch {
          // ignore
        }
        pendingDownloadsRef.current = pendingDownloadsRef.current.filter(
          (entry) => entry.url !== createdUrl,
        );
      }, 1000);
      pendingDownloadsRef.current.push({ timerId, url: createdUrl });
      clearFeedback();
      setStatusMessage(`${filename} を書き出しました。`);
    } catch {
      if (anchor) {
        try {
          anchor.remove();
        } catch {
          // ignore
        }
      }
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      setAlertMessage("ファイルの保存に失敗しました。");
    }
  };

  const applyResult = (
    res: { readonly ok: boolean; readonly error?: string; readonly summary?: string },
    successMsg?: string,
  ): boolean => {
    if (!res.ok) {
      setStatusMessage(null);
      setAlertMessage(res.error ?? "操作に失敗しました。");
      return false;
    }
    setAlertMessage(null);
    if (res.summary || successMsg) setStatusMessage(res.summary ?? successMsg ?? null);
    return true;
  };

  const handleOpenInlineEdit = (item: ResolvedSwatchColor) => {
    if (item.swatch.locked) {
      setStatusMessage(null);
      setAlertMessage(
        `「${item.swatch.name}」はロック保護中のため編集できません。先にロックを解除してください。`,
      );
      return;
    }
    clearFeedback();
    setEditingSwatchId(item.swatch.swatchId);
    setInlineNameDraft(item.swatch.name);
    setInlineHexDraft(item.hex);
    setInlineOpacityDraft(String(Math.round(item.swatch.opacity * 100)));
    setInlineCellsDraft(item.swatch.linkedCells.join(", "));
  };

  const handleCommitInlineEdit = (swatchId: string) => {
    runLocked(() => {
      const opPercent = Number(inlineOpacityDraft.trim());
      if (
        !inlineOpacityDraft.trim() ||
        !Number.isFinite(opPercent) ||
        opPercent < 0 ||
        opPercent > 100
      ) {
        setStatusMessage(null);
        setAlertMessage("不透明度は 0〜100% の数値で入力してください。");
        return;
      }
      const res = celPaletteActions.updateSwatchInlineAtomic(
        normProjectId,
        activePalette.activeVariationId,
        swatchId,
        {
          name: inlineNameDraft,
          hex: inlineHexDraft,
          opacity: opPercent / 100,
          linkedCellsText: inlineCellsDraft,
        },
      );
      if (!applyResult(res)) return;
      setEditingSwatchId(null);
    });
  };

  const handleSaveInterpolation = () => {
    runLocked(() => {
      const res = celPaletteActions.saveInterpolationSnapshot(
        normProjectId,
        interpFromId,
        interpToId,
        interpPercent / 100,
        interpName,
      );
      if (applyResult(res)) {
        setInterpName(`補間 ${interpPercent}%`);
      }
    });
  };

  const handleAddCharacter = () => {
    runLocked(() => {
      const res = celPaletteActions.addCharacterPalette(normProjectId, charNameDraft);
      if (applyResult(res, "キャラクターパレットを追加しました。")) {
        setCharNameDraft("");
        closeTopDrawer();
      }
    });
  };

  const handleRenameCharacter = () => {
    runLocked(() => {
      const res = celPaletteActions.renameCharacterPalette(normProjectId, charNameDraft);
      if (applyResult(res, "キャラクター名を更新しました。")) {
        setCharNameDraft("");
        closeTopDrawer();
      }
    });
  };

  const handleDeleteCharacter = () => {
    runLocked(() => {
      const res = celPaletteActions.deleteCharacterPalette(normProjectId, activePalette.paletteId);
      if (applyResult(res, "キャラクターパレットを削除しました。")) {
        closeTopDrawer();
      }
    });
  };

  const handleAddSwatch = () => {
    runLocked(() => {
      const opPercent = Number(swatchOpacityDraft.trim());
      if (
        !swatchOpacityDraft.trim() ||
        !Number.isFinite(opPercent) ||
        opPercent < 0 ||
        opPercent > 100
      ) {
        setStatusMessage(null);
        setAlertMessage("不透明度は 0〜100% の数値で入力してください。");
        return;
      }
      const res = celPaletteActions.addSwatch(normProjectId, {
        name: swatchNameDraft,
        baseHex: swatchHexDraft,
        opacity: opPercent / 100,
        linkedCellsText: swatchCellsDraft,
        shadowOfSwatchId: swatchShadowOfDraft || null,
      });
      if (applyResult(res, "部位スウォッチを追加しました。")) {
        setSwatchNameDraft("");
        setSwatchOpacityDraft("100");
        setSwatchCellsDraft("");
        setSwatchShadowOfDraft("");
        closeTopDrawer();
      }
    });
  };

  const handleAddVariation = () => {
    runLocked(() => {
      const hue = Number(varHueDraft);
      const sat = Number(varSatDraft);
      const lum = Number(varLumDraft);
      const strength = Number(varStrengthDraft);
      if (
        !Number.isFinite(hue) ||
        Math.abs(hue) > 180 ||
        !Number.isFinite(sat) ||
        sat < 0 ||
        sat > 2.5 ||
        !Number.isFinite(lum) ||
        lum < 0 ||
        lum > 2 ||
        !Number.isFinite(strength) ||
        strength < 0 ||
        strength > 1
      ) {
        setAlertMessage(
          "色変換パラメータが有効範囲外です（色相 -180〜180 / 彩度 0〜2.5 / 輝度 0〜2 / 強度 0〜1）。",
        );
        return;
      }
      const res = celPaletteActions.createCustomVariation(normProjectId, {
        name: varNameDraft,
        transform: {
          hueShiftDeg: hue,
          saturationFactor: sat,
          luminanceFactor: lum,
          tintHex: varTintDraft,
          tintStrength: strength,
        },
      });
      if (applyResult(res, "独自バリエーションを追加しました。")) {
        setVarNameDraft("");
        closeTopDrawer();
      }
    });
  };

  const handleImportText = (raw: string, fmt: ShareFormat) => {
    runLocked(() => {
      if (fmt === "json") {
        applyResult(celPaletteActions.importPackJson(normProjectId, raw));
      } else if (fmt === "gpl") {
        applyResult(celPaletteActions.applyGplImport(normProjectId, raw));
      } else {
        setAlertMessage(
          "CSV / Markdown は書き出し専用形式です。取り込みは JSON または .gpl を選択してください。",
        );
      }
    });
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_PALETTE_PAYLOAD_BYTES) {
      setAlertMessage("ファイルサイズが上限（UTF-8 1 MiB）を超えています。");
      return;
    }
    const isGpl = file.name.toLowerCase().endsWith(".gpl");
    const targetFmt: ShareFormat = isGpl ? "gpl" : "json";
    readerTokenRef.current += 1;
    const token = readerTokenRef.current;
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {
        // ignore
      }
    }
    const reader = new FileReader();
    activeReaderRef.current = reader;
    reader.onload = () => {
      if (!mountedRef.current || readerTokenRef.current !== token) return;
      activeReaderRef.current = null;
      const text = typeof reader.result === "string" ? reader.result : "";
      if (utf8ByteLength(text) > MAX_PALETTE_PAYLOAD_BYTES) {
        setAlertMessage("ファイル内容が上限（UTF-8 1 MiB）を超えています。");
        return;
      }
      setShareFormat(targetFmt);
      setShareText(text);
      handleImportText(text, targetFmt);
    };
    reader.onerror = () => {
      if (!mountedRef.current || readerTokenRef.current !== token) return;
      activeReaderRef.current = null;
      setAlertMessage("ファイルの読み込みに失敗しました。");
    };
    reader.onabort = () => {
      if (activeReaderRef.current === reader) activeReaderRef.current = null;
    };
    reader.readAsText(file);
  };

  const handleCopyShare = async () => {
    const content = shareText.trim() || buildShareOutput(shareFormat);
    if (!shareText.trim()) setShareText(content);
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setAlertMessage("クリップボードに非対応です。テキスト欄から手動コピーしてください。");
      return;
    }
    try {
      await navigator.clipboard.writeText(content);
      if (mountedRef.current) {
        clearFeedback();
        setStatusMessage("パレットデータをクリップボードへコピーしました。");
      }
    } catch {
      if (mountedRef.current) {
        setAlertMessage(
          "クリップボードへのコピーに失敗しました。手動で選択してコピーしてください。",
        );
      }
    }
  };

  return (
    <div
      data-testid="cel-palette-studio-panel"
      className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3 text-[11px]"
    >
      {/* Single unified alert banner for the entire palette panel */}
      {alertMessage && (
        <div
          role="alert"
          data-testid="cel-palette-alert"
          className="flex min-w-0 items-start justify-between gap-2 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[var(--btn-danger-fg)]"
        >
          <span className="min-w-0 break-words">{alertMessage}</span>
          <button
            type="button"
            aria-label="エラーを閉じる"
            onClick={() => setAlertMessage(null)}
            className="shrink-0 rounded-[2px] p-0.5 hover:bg-[var(--btn-danger-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {store.recoveryNotice && !alertMessage && (
        <div
          role="status"
          data-testid="cel-palette-recovery-notice"
          className="min-w-0 break-words rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-1.5 text-[var(--tone-amber-fg)]"
        >
          {store.recoveryNotice}
        </div>
      )}

      {statusMessage && !alertMessage && (
        <div
          role="status"
          data-testid="cel-palette-status"
          className="min-w-0 break-words rounded-[3px] border border-[var(--status-ok)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[var(--status-ok)]"
        >
          {statusMessage}
        </div>
      )}

      {/* Character Selector & Summary KPIs */}
      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Palette className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
            <label
              htmlFor="cel-pal-char-select"
              className="text-[11px] font-semibold text-[var(--text-primary)]"
            >
              キャラクター:
            </label>
            <select
              id="cel-pal-char-select"
              data-testid="cel-palette-char-select"
              value={activePalette.paletteId}
              onChange={(e) => {
                clearFeedback();
                setEditingSwatchId(null);
                celPaletteActions.selectCharacterPalette(normProjectId, e.target.value);
              }}
              className="rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 py-1 text-[11px] text-[var(--select-fg)]"
            >
              {store.palettes.map((p) => (
                <option key={p.paletteId} value={p.paletteId}>
                  {p.characterName}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="cel-palette-add-char-btn"
              aria-expanded={topDrawer === "add-char"}
              onKeyDown={guardButtonKeyDown}
              onClick={() => {
                setCharNameDraft("");
                toggleDrawer("add-char");
              }}
              className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
            >
              <Plus className="h-3 w-3" />
              新規キャラ
            </button>
            <button
              type="button"
              data-testid="cel-palette-rename-char-btn"
              aria-expanded={topDrawer === "rename-char"}
              onKeyDown={guardButtonKeyDown}
              onClick={() => {
                setCharNameDraft(activePalette.characterName);
                toggleDrawer("rename-char");
              }}
              className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
            >
              名前変更
            </button>
            <button
              type="button"
              data-testid="cel-palette-delete-char-btn"
              disabled={store.palettes.length <= 1}
              onKeyDown={guardButtonKeyDown}
              onClick={() => toggleDrawer("delete-char")}
              className={`inline-flex items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)] ${OPAQUE_DISABLED_BTN}`}
            >
              <Trash2 className="h-3 w-3" />
              削除
            </button>
          </div>
          <button
            type="button"
            data-testid="cel-palette-share-toggle"
            aria-expanded={topDrawer === "share"}
            onKeyDown={guardButtonKeyDown}
            onClick={() => {
              const opening = topDrawer !== "share";
              toggleDrawer("share");
              if (opening && !shareText.trim()) setShareText(buildShareOutput(shareFormat));
            }}
            className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
              topDrawer === "share"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Share2 className="h-3 w-3" />
            共有・.gpl・色指定表
          </button>
        </div>

        {/* KPI Bar */}
        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          <span
            data-testid="cel-palette-kpi-linked"
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 tabular-nums text-[var(--text-primary)]"
          >
            連動セル: {cellBindings.linkedCellCount} 件
          </span>
          <span
            data-testid="cel-palette-kpi-changed"
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 tabular-nums text-[var(--text-primary)]"
          >
            変更部位: {resolvedActive.changedSwatchCount} 部位
          </span>
          <span
            data-testid="cel-palette-kpi-locked"
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 tabular-nums text-[var(--text-secondary)]"
          >
            保護（ロック）: {resolvedActive.lockedProtectedCount} 部位
          </span>
          <span
            data-testid="cel-palette-kpi-warnings"
            className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-0.5 tabular-nums ${
              contrastWarnings.length > 0
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--status-ok)]"
            }`}
          >
            {contrastWarnings.length > 0 && <AlertTriangle className="h-3 w-3" />}
            コントラスト警告: {contrastWarnings.length} 件
          </span>
          {cellBindings.unregisteredCellKeys.length > 0 && (
            <span
              data-testid="cel-palette-unregistered-warning"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 text-[var(--tone-amber-fg)]"
            >
              未登録セル: {cellBindings.unregisteredCellKeys.length} 件
            </span>
          )}
        </div>

        {/* Auxiliary Drawers */}
        {(topDrawer === "add-char" || topDrawer === "rename-char") && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <input
              type="text"
              data-testid="cel-palette-char-name-input"
              aria-label="キャラクター名"
              placeholder="キャラクター名（例：サブキャラB）"
              value={charNameDraft}
              onChange={(e) => setCharNameDraft(e.target.value)}
              onKeyDown={(e) =>
                guardInputKeyDown(
                  e,
                  topDrawer === "add-char" ? handleAddCharacter : handleRenameCharacter,
                  closeTopDrawer,
                )
              }
              className="min-w-[160px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="cel-palette-char-confirm-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={topDrawer === "add-char" ? handleAddCharacter : handleRenameCharacter}
              className="rounded-[2px] bg-[var(--accent-focus)] px-2.5 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)]"
            >
              {topDrawer === "add-char" ? "追加" : "更新"}
            </button>
            <button
              type="button"
              onClick={closeTopDrawer}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
            >
              閉じる
            </button>
          </div>
        )}

        {topDrawer === "delete-char" && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-2 text-[var(--btn-danger-fg)]">
            <span>
              「{activePalette.characterName}」のパレットを削除しますか？（元に戻すで復帰可能）
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="cel-palette-delete-char-confirm"
                onKeyDown={guardButtonKeyDown}
                onClick={handleDeleteCharacter}
                className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)]"
              >
                削除を実行
              </button>
              <button
                type="button"
                onClick={closeTopDrawer}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
              >
                キャンセル
              </button>
            </div>
          </div>
        )}

        {topDrawer === "share" && (
          <div
            data-testid="cel-palette-share-drawer"
            className="flex flex-col gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["json", "JSON パック"],
                  ["gpl", "GIMP (.gpl)"],
                  ["csv", "CSV 色指定表"],
                  ["markdown", "Markdown"],
                ] as const
              ).map(([fmt, label]) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`cel-palette-fmt-${fmt}`}
                  aria-pressed={shareFormat === fmt}
                  onClick={() => {
                    setShareFormat(fmt);
                    setShareText(buildShareOutput(fmt));
                    clearFeedback();
                  }}
                  className={`rounded-[2px] border px-2 py-0.5 text-[10px] ${
                    shareFormat === fmt
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                data-testid="cel-palette-export-copy-btn"
                onClick={() => void handleCopyShare()}
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                <ClipboardCopy className="h-3 w-3" />
                コピー
              </button>
              <button
                type="button"
                data-testid="cel-palette-export-download-btn"
                onClick={() => {
                  const content = buildShareOutput(shareFormat);
                  const ext = shareFormat === "markdown" ? "md" : shareFormat;
                  const mime =
                    shareFormat === "json"
                      ? "application/json;charset=utf-8"
                      : shareFormat === "csv"
                        ? "text/csv;charset=utf-8"
                        : "text/plain;charset=utf-8";
                  triggerDownload(`cel-palette-${activePalette.paletteId}.${ext}`, content, mime);
                }}
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3" />
                保存
              </button>
            </div>
            <textarea
              data-testid="cel-palette-share-textarea"
              aria-label="共有パレットデータ"
              rows={5}
              value={shareText}
              onChange={(e) => setShareText(e.target.value)}
              onKeyDown={(e) => guardInputKeyDown(e, undefined, closeTopDrawer)}
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="cel-palette-import-btn"
                disabled={shareFormat === "csv" || shareFormat === "markdown"}
                onKeyDown={guardButtonKeyDown}
                onClick={() => handleImportText(shareText, shareFormat)}
                className={`inline-flex items-center gap-1 rounded-[2px] bg-[var(--accent-focus)] px-2.5 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${OPAQUE_DISABLED_BTN}`}
              >
                <Upload className="h-3 w-3" />
                {shareFormat === "gpl" ? ".gpl を取り込み" : "JSON パックを取り込み"}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] hover:bg-[var(--bg-hover)]"
              >
                ファイル選択 (.json / .gpl)
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.gpl,.txt"
                data-testid="cel-palette-file-input"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={closeTopDrawer}
                className="ml-auto rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
              >
                閉じる
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Time-of-Day Variation Strip */}
      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-[var(--text-primary)]">
              時間帯・演出バリエーション（{activePalette.variations.length} /{" "}
              {MAX_PALETTE_VARIATIONS}）
            </span>
          </div>
          <button
            type="button"
            data-testid="cel-palette-add-var-btn"
            aria-expanded={topDrawer === "add-var"}
            onClick={() => toggleDrawer("add-var")}
            className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3" />
            独自バリエーション追加
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {activePalette.variations.map((v) => {
            const isActive = v.variationId === activePalette.activeVariationId;
            return (
              <div key={v.variationId} className="inline-flex items-center">
                <button
                  type="button"
                  data-testid={`cel-palette-var-${v.variationId}`}
                  aria-pressed={isActive}
                  onKeyDown={guardButtonKeyDown}
                  onClick={() =>
                    runLocked(() => {
                      const res = celPaletteActions.selectVariation(normProjectId, v.variationId);
                      applyResult(res, `「${v.name}」を全連動セルへ一括反映しました。`);
                    })
                  }
                  className={`rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
                    isActive
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {v.name}
                </button>
                {!v.builtIn && (
                  <button
                    type="button"
                    aria-label={`${v.name} を削除`}
                    onClick={() =>
                      runLocked(() => {
                        applyResult(
                          celPaletteActions.deleteCustomVariation(normProjectId, v.variationId),
                          `「${v.name}」を削除しました。`,
                        );
                      })
                    }
                    className="ml-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {topDrawer === "add-var" && (
          <div className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2">
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
              <input
                type="text"
                data-testid="cel-palette-var-name-input"
                aria-label="バリエーション名"
                placeholder="名前（例：雨曇り）"
                value={varNameDraft}
                onChange={(e) => setVarNameDraft(e.target.value)}
                onKeyDown={(e) => guardInputKeyDown(e, handleAddVariation, closeTopDrawer)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
              />
              <input
                type="text"
                aria-label="色相シフト"
                placeholder="色相 (-180〜180)"
                value={varHueDraft}
                onChange={(e) => setVarHueDraft(e.target.value)}
                onKeyDown={(e) => guardInputKeyDown(e, handleAddVariation, closeTopDrawer)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] tabular-nums text-[var(--text-primary)]"
              />
              <input
                type="text"
                aria-label="彩度係数"
                placeholder="彩度 (0〜2.5)"
                value={varSatDraft}
                onChange={(e) => setVarSatDraft(e.target.value)}
                onKeyDown={(e) => guardInputKeyDown(e, handleAddVariation, closeTopDrawer)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] tabular-nums text-[var(--text-primary)]"
              />
              <input
                type="text"
                aria-label="輝度乗算"
                placeholder="輝度 (0〜2.0)"
                value={varLumDraft}
                onChange={(e) => setVarLumDraft(e.target.value)}
                onKeyDown={(e) => guardInputKeyDown(e, handleAddVariation, closeTopDrawer)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] tabular-nums text-[var(--text-primary)]"
              />
              <input
                type="text"
                aria-label="環境光ティント色"
                placeholder="#3B82F6"
                value={varTintDraft}
                onChange={(e) => setVarTintDraft(e.target.value)}
                onKeyDown={(e) => guardInputKeyDown(e, handleAddVariation, closeTopDrawer)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)]"
              />
              <input
                type="text"
                aria-label="環境光強度"
                placeholder="強度 (0〜1.0)"
                value={varStrengthDraft}
                onChange={(e) => setVarStrengthDraft(e.target.value)}
                onKeyDown={(e) => guardInputKeyDown(e, handleAddVariation, closeTopDrawer)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] tabular-nums text-[var(--text-primary)]"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="cel-palette-var-confirm-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={handleAddVariation}
                className="rounded-[2px] bg-[var(--accent-focus)] px-2.5 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)]"
              >
                追加して適用
              </button>
              <button
                type="button"
                onClick={closeTopDrawer}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
              >
                閉じる
              </button>
            </div>
          </div>
        )}
      </div>

      {/* A/B Split Preview (stacks cleanly on mobile 390px) */}
      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-[var(--text-primary)]">A/B 分割プレビュー比較</span>
            <span
              data-testid="cel-palette-ab-metrics"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              平均 ΔE {abMetrics.avgDeltaE.toFixed(1)} / 最大 ΔE {abMetrics.maxDeltaE.toFixed(1)}
              {abMetrics.minPairContrast !== null
                ? ` / 最小ペア比 ${abMetrics.minPairContrast.toFixed(2)}:1`
                : ""}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[10px]">
            <label htmlFor="cel-pal-compare-select" className="text-[var(--text-secondary)]">
              比較元 A:
            </label>
            <select
              id="cel-pal-compare-select"
              data-testid="cel-palette-compare-select"
              value={compareVariationId}
              onChange={(e) => setCompareVariationId(e.target.value)}
              className="rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-0.5 text-[10px] text-[var(--select-fg)]"
            >
              {activePalette.variations.map((v) => (
                <option key={v.variationId} value={v.variationId}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <CharacterCelPreview
            testId="cel-palette-preview-a"
            title="比較元 A"
            variationName={resolvedCompare.variation.name}
            resolved={resolvedCompare.swatches}
          />
          <CharacterCelPreview
            testId="cel-palette-preview-b"
            title="適用中 B"
            variationName={resolvedActive.variation.name}
            resolved={resolvedActive.swatches}
            badge={`変更 ${resolvedActive.changedSwatchCount}`}
          />
        </div>
        {/* Active Linked Cells Preview Strip */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
          <span className="text-[10px] text-[var(--text-secondary)]">実在連動セル反映状況:</span>
          {cellBindings.matchedCellKeys.length === 0 ? (
            <span className="text-[10px] text-[var(--text-muted)]">紐づいた実在セルなし</span>
          ) : (
            cellBindings.matchedCellKeys.map((key) => {
              const hex = cellBindings.cellColors[key];
              const label = cellDisplayLabels[key] ?? key;
              return (
                <span
                  key={key}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                    style={{ backgroundColor: hex }}
                  />
                  <span>{label}</span>
                  <span className="font-mono text-[var(--text-secondary)]">{hex}</span>
                </span>
              );
            })
          )}
        </div>
      </div>

      {/* Interpolation Studio (0% - 100%) */}
      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="font-semibold text-[var(--text-primary)]">
            2バリエーション中間補間（0%〜100%）
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="補間元バリエーション"
            data-testid="cel-palette-interp-from"
            value={interpFromId}
            onChange={(e) => setInterpFromId(e.target.value)}
            className="rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-1 text-[10px] text-[var(--select-fg)]"
          >
            {activePalette.variations.map((v) => (
              <option key={v.variationId} value={v.variationId}>
                {v.name}
              </option>
            ))}
          </select>
          <span className="text-[10px] text-[var(--text-secondary)]">→</span>
          <select
            aria-label="補間先バリエーション"
            data-testid="cel-palette-interp-to"
            value={interpToId}
            onChange={(e) => setInterpToId(e.target.value)}
            className="rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-1 text-[10px] text-[var(--select-fg)]"
          >
            {activePalette.variations.map((v) => (
              <option key={v.variationId} value={v.variationId}>
                {v.name}
              </option>
            ))}
          </select>
          <input
            type="range"
            aria-label="補間率"
            data-testid="cel-palette-interp-slider"
            min={0}
            max={100}
            value={interpPercent}
            onChange={(e) => setInterpPercent(Number(e.target.value))}
            className="min-w-[120px] flex-1 accent-[var(--accent-focus)]"
          />
          <span
            data-testid="cel-palette-interp-value"
            className="w-[42px] shrink-0 text-right font-mono text-[10px] font-semibold tabular-nums text-[var(--text-primary)]"
          >
            {interpPercent}%
          </span>
          <span
            data-testid="cel-palette-interp-locked-count"
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            保護（ロック）: {interpPreview.lockedProtectedCount} 部位
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {interpPreview.swatches.map((s) => (
            <span
              key={s.swatchId}
              className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px]"
            >
              <span
                className="h-3 w-3 shrink-0 rounded-[2px] border border-[var(--border-default)]"
                style={{ backgroundColor: s.hex }}
              />
              <span className="text-[var(--text-primary)]">{s.name}</span>
              <span className="font-mono text-[var(--text-secondary)]">{s.hex}</span>
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            aria-label="補間スナップショット保存名"
            data-testid="cel-palette-interp-name"
            value={interpName}
            onChange={(e) => setInterpName(e.target.value)}
            onKeyDown={(e) => guardInputKeyDown(e, handleSaveInterpolation)}
            className="min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
          />
          <button
            type="button"
            data-testid="cel-palette-interp-save-btn"
            onKeyDown={guardButtonKeyDown}
            onClick={handleSaveInterpolation}
            className="rounded-[2px] bg-[var(--accent-focus)] px-2.5 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
          >
            補間結果をバリエーション保存
          </button>
        </div>
      </div>

      {/* Swatch Table & Editor */}
      <div className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-[var(--text-primary)]">
            部位スウォッチ一覧（{resolvedActive.swatches.length} 部位）
          </span>
          <button
            type="button"
            data-testid="cel-palette-add-swatch-btn"
            aria-expanded={topDrawer === "add-swatch"}
            onClick={() => toggleDrawer("add-swatch")}
            className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3 w-3" />
            部位追加
          </button>
        </div>

        {topDrawer === "add-swatch" && (
          <div className="grid grid-cols-1 gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 sm:grid-cols-2">
            <input
              type="text"
              data-testid="cel-palette-new-swatch-name"
              aria-label="新しい部位名"
              placeholder="部位名（例：瞳ベース）"
              value={swatchNameDraft}
              onChange={(e) => setSwatchNameDraft(e.target.value)}
              onKeyDown={(e) => guardInputKeyDown(e, handleAddSwatch, closeTopDrawer)}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
            />
            <input
              type="text"
              data-testid="cel-palette-new-swatch-hex"
              aria-label="新しい部位の色 HEX"
              placeholder="#6C8CD5"
              value={swatchHexDraft}
              onChange={(e) => setSwatchHexDraft(e.target.value)}
              onKeyDown={(e) => guardInputKeyDown(e, handleAddSwatch, closeTopDrawer)}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)]"
            />
            <input
              type="text"
              data-testid="cel-palette-new-swatch-opacity"
              aria-label="新しい部位の不透明度（%）"
              placeholder="不透明度 0〜100 (%)"
              value={swatchOpacityDraft}
              onChange={(e) => setSwatchOpacityDraft(e.target.value)}
              onKeyDown={(e) => guardInputKeyDown(e, handleAddSwatch, closeTopDrawer)}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] tabular-nums text-[var(--text-primary)]"
            />
            <input
              type="text"
              aria-label="新しい部位の連動セル"
              placeholder="連動セル（例：E_open, B1）"
              value={swatchCellsDraft}
              onChange={(e) => setSwatchCellsDraft(e.target.value)}
              onKeyDown={(e) => guardInputKeyDown(e, handleAddSwatch, closeTopDrawer)}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
            />
            <select
              aria-label="コントラスト比較対象のベース部位"
              value={swatchShadowOfDraft}
              onChange={(e) => setSwatchShadowOfDraft(e.target.value)}
              className="rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-1 text-[10px] text-[var(--select-fg)]"
            >
              <option value="">比較対象ベースなし</option>
              {activePalette.swatches.map((sw) => (
                <option key={sw.swatchId} value={sw.swatchId}>
                  {sw.name} の影/ハイライト
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1.5 sm:col-span-2">
              <button
                type="button"
                data-testid="cel-palette-new-swatch-confirm"
                onKeyDown={guardButtonKeyDown}
                onClick={handleAddSwatch}
                className="rounded-[2px] bg-[var(--accent-focus)] px-2.5 py-1 text-[10px] font-semibold text-[var(--accent-on-solid)]"
              >
                追加
              </button>
              <button
                type="button"
                onClick={closeTopDrawer}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
              >
                閉じる
              </button>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          {resolvedActive.swatches.map((item) => {
            const { swatch } = item;
            const warn = warningsBySwatchId.get(swatch.swatchId);
            const isEditing = editingSwatchId === swatch.swatchId;
            return (
              <div
                key={swatch.swatchId}
                data-testid={`cel-palette-swatch-${swatch.swatchId}`}
                className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex h-6 min-w-[66px] items-center justify-center rounded-[2px] border border-[var(--border-default)] px-1.5 font-mono text-[10px] font-semibold ${swatchInkClass(
                        item.hex,
                      )}`}
                      style={{ backgroundColor: item.hex }}
                    >
                      {item.hex}
                    </span>
                    <span className="font-semibold text-[var(--text-primary)]">{swatch.name}</span>
                    <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {Math.round(swatch.opacity * 100)}%
                    </span>
                    {item.isOverride && (
                      <span className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-0.5 text-[10px] text-[var(--text-primary)]">
                        手動上書き
                      </span>
                    )}
                    {swatch.locked && (
                      <span className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        <Lock className="h-2.5 w-2.5" />
                        ロック保護
                      </span>
                    )}
                    {item.changedFromBase && (
                      <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                        ΔE {item.deltaEFromBase.toFixed(1)}
                      </span>
                    )}
                    {warn && (
                      <span
                        data-testid={`cel-palette-warn-${swatch.swatchId}`}
                        className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-amber-fg)]"
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        {warn.reason}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      data-testid={`cel-palette-lock-${swatch.swatchId}`}
                      aria-pressed={swatch.locked}
                      onKeyDown={guardButtonKeyDown}
                      onClick={() =>
                        runLocked(() => {
                          applyResult(
                            celPaletteActions.toggleSwatchLock(normProjectId, swatch.swatchId),
                            swatch.locked
                              ? `「${swatch.name}」のロックを解除しました。`
                              : `「${swatch.name}」をロック保護しました。`,
                          );
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
                    >
                      {swatch.locked ? (
                        <Unlock className="h-3 w-3" />
                      ) : (
                        <Lock className="h-3 w-3" />
                      )}
                      {swatch.locked ? "解除" : "ロック"}
                    </button>
                    {item.isOverride && !swatch.locked && (
                      <button
                        type="button"
                        onClick={() =>
                          runLocked(() => {
                            applyResult(
                              celPaletteActions.clearVariationOverride(
                                normProjectId,
                                activePalette.activeVariationId,
                                swatch.swatchId,
                              ),
                              `「${swatch.name}」の手動上書きを解除しました。`,
                            );
                          })
                        }
                        className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
                      >
                        <RotateCcw className="h-2.5 w-2.5" />
                        自動復帰
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid={`cel-palette-edit-${swatch.swatchId}`}
                      onClick={() => handleOpenInlineEdit(item)}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] hover:bg-[var(--bg-hover)]"
                    >
                      編集
                    </button>
                    <button
                      type="button"
                      aria-label={`${swatch.name} を削除`}
                      onClick={() =>
                        runLocked(() => {
                          applyResult(
                            celPaletteActions.deleteSwatch(normProjectId, swatch.swatchId),
                            `「${swatch.name}」を削除しました。`,
                          );
                        })
                      }
                      className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>基準:</span>
                  <span className="font-mono text-[var(--text-primary)]">{swatch.baseHex}</span>
                  <span className="ml-1">連動セル:</span>
                  {swatch.linkedCells.length === 0 ? (
                    <span className="text-[var(--text-muted)]">なし</span>
                  ) : (
                    swatch.linkedCells.map((ck) => {
                      const registered = existingCellKeys.includes(ck);
                      return (
                        <span
                          key={ck}
                          className={`rounded-[2px] border px-1 py-0.5 ${
                            registered
                              ? "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          }`}
                        >
                          {registered ? (cellDisplayLabels[ck] ?? ck) : `${ck}（未登録）`}
                        </span>
                      );
                    })
                  )}
                </div>

                {isEditing && (
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
                    <input
                      type="text"
                      aria-label="部位名"
                      value={inlineNameDraft}
                      onChange={(e) => setInlineNameDraft(e.target.value)}
                      onKeyDown={(e) =>
                        guardInputKeyDown(
                          e,
                          () => handleCommitInlineEdit(swatch.swatchId),
                          () => setEditingSwatchId(null),
                        )
                      }
                      className="w-[120px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                    />
                    <input
                      type="text"
                      data-testid={`cel-palette-inline-hex-${swatch.swatchId}`}
                      aria-label="色 HEX"
                      value={inlineHexDraft}
                      onChange={(e) => setInlineHexDraft(e.target.value)}
                      onKeyDown={(e) =>
                        guardInputKeyDown(
                          e,
                          () => handleCommitInlineEdit(swatch.swatchId),
                          () => setEditingSwatchId(null),
                        )
                      }
                      className="w-[82px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]"
                    />
                    <input
                      type="text"
                      data-testid={`cel-palette-inline-opacity-${swatch.swatchId}`}
                      aria-label="不透明度（%）"
                      placeholder="100"
                      value={inlineOpacityDraft}
                      onChange={(e) => setInlineOpacityDraft(e.target.value)}
                      onKeyDown={(e) =>
                        guardInputKeyDown(
                          e,
                          () => handleCommitInlineEdit(swatch.swatchId),
                          () => setEditingSwatchId(null),
                        )
                      }
                      className="w-[52px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-center text-[10px] tabular-nums text-[var(--text-primary)]"
                    />
                    <input
                      type="text"
                      aria-label="連動セル"
                      placeholder="連動セル（カンマ区切り）"
                      value={inlineCellsDraft}
                      onChange={(e) => setInlineCellsDraft(e.target.value)}
                      onKeyDown={(e) =>
                        guardInputKeyDown(
                          e,
                          () => handleCommitInlineEdit(swatch.swatchId),
                          () => setEditingSwatchId(null),
                        )
                      }
                      className="min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      data-testid={`cel-palette-inline-save-${swatch.swatchId}`}
                      onKeyDown={guardButtonKeyDown}
                      onClick={() => handleCommitInlineEdit(swatch.swatchId)}
                      className="rounded-[2px] bg-[var(--accent-focus)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-on-solid)]"
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingSwatchId(null)}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px]"
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <CelSceneLightingStudioPanel projectId={normProjectId} />
    </div>
  );
}
