import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  FileJson,
  GitBranch,
  Layers,
  Plus,
  Power,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { readLutTextFileSafely } from "../color/LutBrowserPanel";
import { ColorSpaceTransformStudioPanel } from "./ColorSpaceTransformStudioPanel";
import {
  COLOR_NODE_TEMPLATES,
  type ColorNodeGraphSpec,
  type ColorNodeKind,
  type ColorNodeTemplateId,
  type ColorNodeTopology,
  type ColorPipelineNode,
  cloneColorNodeGraphWithFreshIds,
  computeColorNodeGraphLayout,
  isSerialCustomDeltaModified,
  MAX_COLOR_PIPELINE_NODES,
  type SerialCustomGradeDelta,
  summarizeColorNodePipeline,
  ZERO_SERIAL_CUSTOM_DELTA,
} from "./colorNodeGraphEngine";
import {
  type ColorNodeCustomPreset,
  type ColorNodeDuplicateMode,
  type ColorNodePresetState,
  copyColorNodeGraphToClipboard,
  countActiveColorNodeFavorites,
  deleteColorNodePreset,
  exportColorNodePresetPackJson,
  filterAndSortColorNodePresets,
  getColorNodeClipboard,
  getColorNodeClipboardSummary,
  importColorNodePresetPackJson,
  loadColorNodePresetState,
  saveColorNodePreset,
  saveColorNodePresetState,
  subscribeColorNodeClipboard,
  toggleColorNodePresetFavorite,
} from "./colorNodeGraphPresetStore";

const NODE_DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

type NodeFeedbackTone = "ok" | "warn" | "error";

const NODE_FEEDBACK_TONE_CLASS: Record<NodeFeedbackTone, string> = {
  ok: "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  warn: "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  error: "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
};

function deltasMatch(
  a: SerialCustomGradeDelta | undefined,
  b: SerialCustomGradeDelta | undefined,
): boolean {
  const da = a ?? ZERO_SERIAL_CUSTOM_DELTA;
  const db = b ?? ZERO_SERIAL_CUSTOM_DELTA;
  return (
    Math.abs(da.exposure - db.exposure) < 0.001 &&
    Math.abs(da.contrast - db.contrast) < 0.001 &&
    Math.abs(da.saturation - db.saturation) < 0.001 &&
    Math.abs(da.temperature - db.temperature) < 0.001 &&
    Math.abs(da.tint - db.tint) < 0.001
  );
}

export interface ColorNodeLiveStatus {
  readonly primaryModified: boolean;
  readonly hslEnabled: boolean;
  readonly powerWindowEnabled: boolean;
  readonly lutActive: boolean;
  readonly lutTitle?: string | null;
}

export interface ColorNodeGraphPanelProps {
  readonly graph: ColorNodeGraphSpec;
  readonly liveStatus: ColorNodeLiveStatus;
  readonly disabled?: boolean;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onToggleNodeBypass: (nodeId: string) => void;
  readonly onResetNode: (nodeId: string) => void;
  readonly onAddSerialNode: () => void;
  readonly onRemoveNode: (nodeId: string) => void;
  readonly onSetTopology: (topology: ColorNodeTopology) => void;
  readonly onApplyTemplate: (templateId: ColorNodeTemplateId) => void;
  readonly onUpdateSerialGrade: (nodeId: string, patch: Partial<SerialCustomGradeDelta>) => void;
  readonly onToggleAllBypass?: () => void;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  readonly onUndo?: () => void;
  readonly onRedo?: () => void;
  /** Optional atomic replacement callback (records a single Undo entry when connected). */
  readonly onReplaceGraph?: (next: ColorNodeGraphSpec) => void;
  /** Optional initial state for the JSON share pack drawer. */
  readonly defaultShareOpen?: boolean;
  /** Optional clip/track/project scope identifier used to reset drafts, feedback, and pending apply queues. */
  readonly clipScopeKey?: string;
  /** Optional storage override for isolated tests. */
  readonly presetStorage?: Storage | null;
}

function resolveNodeAccentColor(kind: ColorNodeKind): string {
  switch (kind) {
    case "primary":
      return "#4b8df8";
    case "hsl_qualifier":
      return "#ec4899";
    case "power_window":
      return "#38bdf8";
    case "lut_film":
      return "#f59e0b";
    case "serial_custom":
      return "#a78bfa";
  }
}

function isNodeLiveEngaged(node: ColorPipelineNode, liveStatus: ColorNodeLiveStatus): boolean {
  if (node.bypassed) return false;
  switch (node.kind) {
    case "primary":
      return liveStatus.primaryModified;
    case "hsl_qualifier":
      return liveStatus.hslEnabled;
    case "power_window":
      return liveStatus.powerWindowEnabled;
    case "lut_film":
      return liveStatus.lutActive;
    case "serial_custom":
      return isSerialCustomDeltaModified(node.gradeDelta);
  }
}

function describeNodeLiveSummary(node: ColorPipelineNode, liveStatus: ColorNodeLiveStatus): string {
  if (node.bypassed) return "バイパス中（処理を一時スキップ）";
  switch (node.kind) {
    case "primary":
      return liveStatus.primaryModified
        ? "基本色調・ホイール補正を適用中"
        : "有効（ホイール・露出の基準工程）";
    case "hsl_qualifier":
      return liveStatus.hslEnabled
        ? "特定色キー色補正が有効"
        : "待機中（バイパス切替または特定色キー欄で有効化）";
    case "power_window":
      return liveStatus.powerWindowEnabled
        ? "部分補正ウィンドウが有効"
        : "待機中（バイパス切替または部分補正欄で有効化）";
    case "lut_film":
      return liveStatus.lutActive
        ? `適用中: ${liveStatus.lutTitle || "フィルム表現"}`
        : "有効（LUT未選択時はそのまま通過）";
    case "serial_custom":
      return isSerialCustomDeltaModified(node.gradeDelta)
        ? "追加シリアル補正を合成中"
        : "有効（下のスライダーで追加調整できます）";
  }
}

export function ColorNodeGraphPanel({
  graph,
  liveStatus,
  disabled = false,
  onSelectNode,
  onToggleNodeBypass,
  onResetNode,
  onAddSerialNode,
  onRemoveNode,
  onSetTopology,
  onApplyTemplate,
  onUpdateSerialGrade,
  onToggleAllBypass,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onReplaceGraph,
  defaultShareOpen = false,
  clipScopeKey,
  presetStorage,
}: ColorNodeGraphPanelProps) {
  const layout = useMemo(() => computeColorNodeGraphLayout(graph), [graph]);
  const summary = useMemo(() => summarizeColorNodePipeline(graph), [graph]);

  // Persistent custom node-tree presets state.
  const [presetState, setPresetState] = useState<ColorNodePresetState>(() =>
    loadColorNodePresetState(presetStorage),
  );
  const [presetName, setPresetName] = useState("");
  const [presetMemo, setPresetMemo] = useState("");
  const [presetQuery, setPresetQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);

  // JSON pack exchange drawer state.
  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [jsonText, setJsonText] = useState("");
  const [duplicateMode, setDuplicateMode] = useState<ColorNodeDuplicateMode>("skip");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Cross-clip clipboard summary & feedback banner.
  const [clipboardSummary, setClipboardSummary] = useState(() => getColorNodeClipboardSummary());
  const [feedback, setFeedback] = useState<{ tone: NodeFeedbackTone; message: string } | null>(
    null,
  );

  // Stepwise reconciliation queue when parent does not provide atomic onReplaceGraph.
  const pendingApplyRef = useRef<{
    target: ColorNodeGraphSpec;
    stepsRemaining: number;
    successMessage: string;
    epoch: number;
  } | null>(null);
  const mountedRef = useRef(true);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const prevScopeKeyRef = useRef<string | undefined>(clipScopeKey);
  const renderPrevScopeKeyRef = useRef<string | undefined>(clipScopeKey);
  const scopeEpochRef = useRef(0);
  if (renderPrevScopeKeyRef.current !== clipScopeKey) {
    renderPrevScopeKeyRef.current = clipScopeKey;
    scopeEpochRef.current += 1;
  }
  const fileAbortRef = useRef<AbortController | null>(null);
  const fileTokenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fileTokenRef.current += 1;
      fileAbortRef.current?.abort();
      fileAbortRef.current = null;
      pendingApplyRef.current = null;
    };
  }, []);

  // Must run BEFORE runNextReconciliationStep effect so switching clips clears pendingApplyRef first.
  useEffect(() => {
    if (prevScopeKeyRef.current === clipScopeKey) return;
    prevScopeKeyRef.current = clipScopeKey;
    pendingApplyRef.current = null;
    fileTokenRef.current += 1;
    fileAbortRef.current?.abort();
    fileAbortRef.current = null;
    setPresetName("");
    setPresetMemo("");
    setPresetQuery("");
    setFavoritesOnly(false);
    setShareOpen(defaultShareOpen);
    setJsonText("");
    setDuplicateMode("skip");
    setFeedback(null);
  }, [clipScopeKey, defaultShareOpen]);

  useEffect(() => {
    if (disabled) {
      fileTokenRef.current += 1;
      fileAbortRef.current?.abort();
      fileAbortRef.current = null;
    }
  }, [disabled]);

  useEffect(() => {
    setClipboardSummary(getColorNodeClipboardSummary());
    return subscribeColorNodeClipboard(() => {
      setClipboardSummary(getColorNodeClipboardSummary());
    });
  }, []);

  useEffect(() => {
    if (presetStorage !== undefined) {
      setPresetState(loadColorNodePresetState(presetStorage));
    }
  }, [presetStorage]);

  const runNextReconciliationStep = useMemo(() => {
    return () => {
      const pending = pendingApplyRef.current;
      if (!pending) return;
      if (disabled || pending.stepsRemaining <= 0 || pending.epoch !== scopeEpochRef.current) {
        pendingApplyRef.current = null;
        return;
      }

      const target = pending.target;
      pending.stepsRemaining -= 1;

      if (Boolean(graph.allBypassed) !== Boolean(target.allBypassed) && onToggleAllBypass) {
        onToggleAllBypass();
        return;
      }

      if (graph.topology !== target.topology) {
        onSetTopology(target.topology);
        return;
      }

      const currentSerials = graph.nodes.filter((n) => n.kind === "serial_custom");
      const targetSerials = target.nodes.filter((n) => n.kind === "serial_custom");
      if (currentSerials.length > targetSerials.length) {
        const extra = currentSerials[currentSerials.length - 1];
        if (extra) {
          onRemoveNode(extra.id);
          return;
        }
      }
      if (
        currentSerials.length < targetSerials.length &&
        graph.nodes.length < MAX_COLOR_PIPELINE_NODES
      ) {
        onAddSerialNode();
        return;
      }

      for (const kind of ["primary", "hsl_qualifier", "power_window", "lut_film"] as const) {
        const curNode = graph.nodes.find((n) => n.kind === kind);
        const tgtNode = target.nodes.find((n) => n.kind === kind);
        if (curNode && tgtNode && curNode.bypassed !== tgtNode.bypassed) {
          onToggleNodeBypass(curNode.id);
          return;
        }
      }

      const pairCount = Math.min(currentSerials.length, targetSerials.length);
      for (let i = 0; i < pairCount; i += 1) {
        const cur = currentSerials[i];
        const tgt = targetSerials[i];
        if (cur && tgt) {
          if (cur.bypassed !== tgt.bypassed) {
            onToggleNodeBypass(cur.id);
            return;
          }
          if (!deltasMatch(cur.gradeDelta, tgt.gradeDelta)) {
            onUpdateSerialGrade(cur.id, { ...(tgt.gradeDelta ?? ZERO_SERIAL_CUSTOM_DELTA) });
            return;
          }
        }
      }

      const msg = pending.successMessage;
      pendingApplyRef.current = null;
      setFeedback({ tone: "ok", message: msg });
    };
  }, [
    disabled,
    graph,
    onAddSerialNode,
    onRemoveNode,
    onSetTopology,
    onToggleAllBypass,
    onToggleNodeBypass,
    onUpdateSerialGrade,
  ]);

  // Execute at most ONE callback per render cycle to prevent stale graph closure overwrites.
  useEffect(() => {
    runNextReconciliationStep();
  }, [runNextReconciliationStep]);

  const favoriteSet = useMemo(() => new Set(presetState.favoriteIds), [presetState.favoriteIds]);
  const favoriteCount = useMemo(() => countActiveColorNodeFavorites(presetState), [presetState]);
  const visiblePresets = useMemo(
    () => filterAndSortColorNodePresets(presetState, presetQuery, favoritesOnly),
    [presetState, presetQuery, favoritesOnly],
  );

  const persistPresets = (next: ColorNodePresetState) => {
    setPresetState(next);
    saveColorNodePresetState(next, presetStorage);
  };

  const applyGraphTarget = (target: ColorNodeGraphSpec, successMessage: string) => {
    if (disabled) return;
    const cloned = cloneColorNodeGraphWithFreshIds(target);
    if (onReplaceGraph) {
      onReplaceGraph(cloned);
      setFeedback({ tone: "ok", message: successMessage });
      return;
    }
    pendingApplyRef.current = {
      target: cloned,
      stepsRemaining: 32,
      successMessage,
      epoch: scopeEpochRef.current,
    };
    runNextReconciliationStep();
  };

  const handleCopyGraph = () => {
    const res = copyColorNodeGraphToClipboard(graph);
    const topo = res.topology === "parallel" ? "並列" : "直列";
    setFeedback({
      tone: "ok",
      message: `ノード構成（${topo}・${res.nodeCount}段）をコピーしました`,
    });
  };

  const handlePasteGraph = () => {
    if (disabled) return;
    const copied = getColorNodeClipboard();
    if (!copied) {
      setFeedback({ tone: "warn", message: "先にノード構成をコピーしてください" });
      return;
    }
    const topo = copied.topology === "parallel" ? "並列" : "直列";
    applyGraphTarget(copied, `コピー構成（${topo}・${copied.nodes.length}段）を貼り付けました`);
  };

  const handleSavePreset = () => {
    const res = saveColorNodePreset(presetState, {
      name: presetName,
      memo: presetMemo,
      graph,
    });
    if (!res.ok) {
      setFeedback({ tone: "error", message: res.error });
      return;
    }
    persistPresets(res.state);
    setPresetName("");
    setPresetMemo("");
    setFeedback({ tone: "ok", message: `ノード構成「${res.preset.name}」を保存しました` });
  };

  const handleApplyPreset = (preset: ColorNodeCustomPreset) => {
    applyGraphTarget(preset.graph, `ノード構成「${preset.name}」を適用しました`);
  };

  const handleDeletePreset = (preset: ColorNodeCustomPreset) => {
    persistPresets(deleteColorNodePreset(presetState, preset.id));
    setFeedback({ tone: "warn", message: `ノード構成「${preset.name}」を削除しました` });
  };

  const handleToggleFavorite = (presetId: string) => {
    persistPresets(toggleColorNodePresetFavorite(presetState, presetId));
  };

  const handleExportJson = async () => {
    const res = exportColorNodePresetPackJson(presetState.presets);
    if (!res.ok) {
      setFeedback({ tone: "warn", message: res.error });
      return;
    }
    setJsonText(res.json);
    setShareOpen(true);
    const startEpoch = scopeEpochRef.current;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.json);
      }
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
    if (!mountedRef.current || scopeEpochRef.current !== startEpoch) return;
    setFeedback({ tone: "ok", message: `自作ノード構成 ${res.count}件の JSON を書き出しました` });
  };

  const handleDownloadJson = () => {
    const res = exportColorNodePresetPackJson(presetState.presets);
    if (!res.ok) {
      setFeedback({ tone: "warn", message: res.error });
      return;
    }
    setJsonText(res.json);
    const blob = new Blob([res.json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "color-node-presets.json";
    anchor.click();
    URL.revokeObjectURL(url);
    setFeedback({ tone: "ok", message: `自作ノード構成 ${res.count}件をファイル保存しました` });
  };

  const handleImportJson = (raw: string) => {
    const res = importColorNodePresetPackJson(presetState, raw, duplicateMode);
    if (!res.ok) {
      setFeedback({ tone: "error", message: res.error ?? "取り込みに失敗しました" });
      return;
    }
    persistPresets(res.state);
    const truncNote = res.truncatedNodes > 0 ? ` / 超過段切詰 ${res.truncatedNodes}` : "";
    setFeedback({
      tone: res.rejected > 0 || res.truncatedNodes > 0 ? "warn" : "ok",
      message: `取込完了: 追加 ${res.added} / 上書 ${res.overwritten} / 省略 ${res.skipped} / 除外 ${res.rejected}${truncNote}`,
    });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || disabled) return;
    fileAbortRef.current?.abort();
    const controller = new AbortController();
    fileAbortRef.current = controller;
    const token = ++fileTokenRef.current;
    const startEpoch = scopeEpochRef.current;
    try {
      const read = await readLutTextFileSafely(file, { signal: controller.signal });
      if (
        !mountedRef.current ||
        disabledRef.current ||
        controller.signal.aborted ||
        fileTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch
      ) {
        return;
      }
      if (!read.ok) {
        if (!read.aborted) {
          setFeedback({ tone: "error", message: read.message });
        }
        return;
      }
      setJsonText(read.text);
      handleImportJson(read.text);
    } catch {
      if (
        !mountedRef.current ||
        disabledRef.current ||
        controller.signal.aborted ||
        fileTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch
      ) {
        return;
      }
      setFeedback({ tone: "error", message: "ファイルの読み込みに失敗しました" });
    } finally {
      if (fileAbortRef.current === controller) {
        fileAbortRef.current = null;
      }
    }
  };

  const selectedNode =
    graph.nodes.find((node) => node.id === graph.selectedNodeId) ?? graph.nodes[0] ?? null;
  const selectedIndex = selectedNode
    ? graph.nodes.findIndex((node) => node.id === selectedNode.id) + 1
    : 0;
  const canAddMore = graph.nodes.length < MAX_COLOR_PIPELINE_NODES;
  const selectedSerialDelta = selectedNode?.gradeDelta ?? ZERO_SERIAL_CUSTOM_DELTA;

  return (
    <div
      data-testid="color-node-graph-panel"
      className={`space-y-2 text-[10px] text-[var(--text-primary)]`}
    >
      {/* Top Status Bar + All-Bypass / Undo / Redo + Serial/Parallel Topology Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex min-w-0 items-center gap-1">
          <span
            data-testid="color-node-active-summary"
            className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums"
          >
            有効 {summary.activeCount}/{summary.totalCount}
          </span>
          {summary.allBypassed ? (
            <span
              data-testid="color-node-all-bypass-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
            >
              一括バイパス中
            </span>
          ) : (
            summary.bypassedCount > 0 && (
              <span
                data-testid="color-node-bypass-count"
                className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0.5 text-[10px] text-[var(--tone-amber-fg)] tabular-nums"
              >
                バイパス {summary.bypassedCount}
              </span>
            )
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onToggleAllBypass && (
            <button
              type="button"
              data-testid="color-node-all-bypass-btn"
              aria-pressed={summary.allBypassed}
              disabled={disabled}
              onClick={onToggleAllBypass}
              title="全ノード・全色調を一括バイパスして元映像と前後比較 (Shift+D)"
              className={`flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                summary.allBypassed
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Power className="h-2.5 w-2.5 shrink-0" />
              <span>{summary.allBypassed ? "比較解除" : "一括比較"}</span>
            </button>
          )}
          {onUndo && (
            <button
              type="button"
              data-testid="color-node-undo-btn"
              aria-label="ノード操作を元に戻す"
              disabled={disabled || !canUndo}
              onClick={onUndo}
              title="カラーノード操作を元に戻す"
              className="flex h-[20px] w-[20px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <Undo2 className="h-2.5 w-2.5" />
            </button>
          )}
          {onRedo && (
            <button
              type="button"
              data-testid="color-node-redo-btn"
              aria-label="ノード操作をやり直す"
              disabled={disabled || !canRedo}
              onClick={onRedo}
              title="カラーノード操作をやり直す"
              className="flex h-[20px] w-[20px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <Redo2 className="h-2.5 w-2.5" />
            </button>
          )}
        </div>

        <fieldset
          data-testid="color-node-topology-switch"
          aria-label="ノード接続方式の切替"
          className="m-0 inline-flex shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0"
        >
          <button
            type="button"
            data-testid="color-node-topology-serial"
            aria-pressed={graph.topology === "serial"}
            disabled={disabled}
            onClick={() => onSetTopology("serial")}
            title="全ノードを順番に直列接続します"
            className={`flex h-[20px] items-center gap-0.5 whitespace-nowrap px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
              graph.topology === "serial"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Layers className="h-2.5 w-2.5 shrink-0" />
            <span>直列</span>
          </button>
          <button
            type="button"
            data-testid="color-node-topology-parallel"
            aria-pressed={graph.topology === "parallel"}
            disabled={disabled}
            onClick={() => onSetTopology("parallel")}
            title="特定色キーと部分補正を並列ミキサーで合成します"
            className={`flex h-[20px] items-center gap-0.5 whitespace-nowrap border-l border-[var(--border-default)] px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
              graph.topology === "parallel"
                ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <GitBranch className="h-2.5 w-2.5 shrink-0" />
            <span>並列</span>
          </button>
        </fieldset>
      </div>

      {/* Interactive Theme-Adaptive SVG Node-Graph Canvas */}
      <div
        data-testid="color-node-graph-canvas-wrap"
        className="overflow-x-auto rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
      >
        <svg
          data-testid="color-node-graph-svg"
          data-topology={graph.topology}
          data-node-count={String(graph.nodes.length)}
          viewBox={`0 0 ${layout.viewBoxWidth} ${layout.viewBoxHeight}`}
          className="block h-auto w-full min-w-[236px] select-none"
          role="img"
          aria-label="カラーノードグラフ"
        >
          <defs>
            <pattern id="color-node-grid-dots" width="14" height="14" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="0.7" fill="var(--border-default)" />
            </pattern>
            <linearGradient id="color-node-hsl-bar" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#ef4444" />
              <stop offset="33%" stopColor="#eab308" />
              <stop offset="66%" stopColor="#22c55e" />
              <stop offset="100%" stopColor="#3b82f6" />
            </linearGradient>
          </defs>

          {/* Studio Micro-Dot Grid Background */}
          <rect
            x="0"
            y="0"
            width={layout.viewBoxWidth}
            height={layout.viewBoxHeight}
            fill="var(--bg-canvas)"
          />
          <rect
            x="0"
            y="0"
            width={layout.viewBoxWidth}
            height={layout.viewBoxHeight}
            fill="url(#color-node-grid-dots)"
          />

          {/* Smooth Cubic Bezier Signal Wires */}
          {layout.edges.map((edge) => {
            const stroke =
              edge.state === "bypassed"
                ? "#475569"
                : edge.state === "parallel"
                  ? "#f59e0b"
                  : "#34d399";
            return (
              <path
                key={edge.id}
                data-testid={`color-node-edge-${edge.fromId}-${edge.toId}`}
                data-edge-state={edge.state}
                d={edge.pathD}
                fill="none"
                stroke={stroke}
                strokeWidth={edge.state === "bypassed" ? 1.5 : 2}
                strokeDasharray={edge.state === "bypassed" ? "4 3" : undefined}
                strokeLinecap="round"
                opacity={edge.state === "bypassed" ? 0.6 : 0.92}
              />
            );
          })}

          {/* Input Port */}
          <g data-testid="color-node-input-port">
            <circle
              cx={layout.inputPort.x}
              cy={layout.inputPort.y}
              r="5"
              fill="#10b981"
              stroke="#064e3b"
              strokeWidth="1.5"
            />
            <text
              x={layout.inputPort.x}
              y={layout.inputPort.y + 16}
              textAnchor="middle"
              fill="var(--text-secondary)"
              fontSize="9"
              fontWeight="600"
            >
              {layout.inputPort.label}
            </text>
          </g>

          {/* Output Port */}
          <g data-testid="color-node-output-port">
            <circle
              cx={layout.outputPort.x}
              cy={layout.outputPort.y}
              r="5"
              fill="#10b981"
              stroke="#064e3b"
              strokeWidth="1.5"
            />
            <text
              x={layout.outputPort.x}
              y={layout.outputPort.y + 16}
              textAnchor="middle"
              fill="var(--text-secondary)"
              fontSize="9"
              fontWeight="600"
            >
              {layout.outputPort.label}
            </text>
          </g>

          {/* Parallel Mixer Node (only when in parallel topology) */}
          {layout.mixerNode && (
            <g data-testid="color-node-parallel-mixer">
              <rect
                x={layout.mixerNode.x}
                y={layout.mixerNode.y}
                width={layout.mixerNode.width}
                height={layout.mixerNode.height}
                rx="6"
                fill="var(--tone-amber-bg)"
                stroke="var(--tone-amber-border)"
                strokeWidth="1.5"
              />
              {/* Dual input + single output socket dots */}
              <circle cx={layout.mixerNode.x} cy={layout.mixerNode.cy - 7} r="2.4" fill="#f59e0b" />
              <circle cx={layout.mixerNode.x} cy={layout.mixerNode.cy + 7} r="2.4" fill="#f59e0b" />
              <circle
                cx={layout.mixerNode.x + layout.mixerNode.width}
                cy={layout.mixerNode.cy}
                r="2.4"
                fill="#34d399"
              />
              <text
                x={layout.mixerNode.cx}
                y={layout.mixerNode.cy - 2}
                textAnchor="middle"
                fill="var(--tone-amber-fg)"
                fontSize="10"
                fontWeight="700"
              >
                {layout.mixerNode.label}
              </text>
              <text
                x={layout.mixerNode.cx}
                y={layout.mixerNode.cy + 10}
                textAnchor="middle"
                fill="var(--tone-amber-fg)"
                fontSize="7.5"
                fontWeight="600"
              >
                合成
              </text>
            </g>
          )}

          {/* Numbered DaVinci Color Pipeline Node Cards */}
          {layout.cards.map((card) => {
            const isSelected = selectedNode?.id === card.node.id;
            const engaged = isNodeLiveEngaged(card.node, liveStatus);
            const accent = resolveNodeAccentColor(card.node.kind);
            const borderStroke = card.node.bypassed
              ? isSelected
                ? "#94a3b8"
                : "#334155"
              : isSelected
                ? "#60a5fa"
                : engaged
                  ? accent
                  : "#334155";
            const statusDotFill = card.node.bypassed ? "#64748b" : engaged ? "#34d399" : "#94a3b8";

            return (
              // biome-ignore lint/a11y/useSemanticElements: SVG node cards cannot use HTML <button> elements
              <g
                key={card.node.id}
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-label={`${card.code} ${card.node.label}${card.node.bypassed ? "（バイパス中）" : ""}`}
                aria-pressed={isSelected}
                data-testid={`color-node-card-${card.node.id}`}
                data-node-kind={card.node.kind}
                data-node-bypassed={card.node.bypassed ? "true" : "false"}
                data-node-selected={isSelected ? "true" : "false"}
                className={disabled ? "cursor-not-allowed" : "cursor-pointer"}
                onClick={() => {
                  if (!disabled) onSelectNode(card.node.id);
                }}
                onDoubleClick={() => {
                  if (!disabled) onToggleNodeBypass(card.node.id);
                }}
                onKeyDown={(e) => {
                  if (disabled) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectNode(card.node.id);
                  }
                }}
              >
                {/* Selection Glow Halo */}
                {isSelected && (
                  <rect
                    x={card.x - 2.5}
                    y={card.y - 2.5}
                    width={card.width + 5}
                    height={card.height + 5}
                    rx="6"
                    fill="none"
                    stroke="#4b8df8"
                    strokeWidth="1.5"
                    opacity="0.7"
                  />
                )}

                {/* Node Card Body */}
                <rect
                  x={card.x}
                  y={card.y}
                  width={card.width}
                  height={card.height}
                  rx="4"
                  fill={card.node.bypassed ? "var(--bg-subbar)" : "var(--bg-surface)"}
                  stroke={borderStroke}
                  strokeWidth={isSelected ? 1.6 : 1.1}
                  strokeDasharray={card.node.bypassed ? "3 2" : undefined}
                />

                {/* Input / Output Socket Dots */}
                <circle
                  cx={card.x}
                  cy={card.cy}
                  r="2.2"
                  fill={card.node.bypassed ? "#475569" : "#34d399"}
                />
                <circle
                  cx={card.x + card.width}
                  cy={card.cy}
                  r="2.2"
                  fill={card.node.bypassed ? "#475569" : "#34d399"}
                />

                {/* Number Badge + Status Dot */}
                <text
                  x={card.x + 6}
                  y={card.y + 12}
                  fill="var(--text-secondary)"
                  fontSize="8.5"
                  fontFamily="monospace"
                  fontWeight="700"
                >
                  {card.code}
                </text>
                <circle cx={card.x + card.width - 7} cy={card.y + 9} r="2.6" fill={statusDotFill} />

                {/* Node Label */}
                <text
                  x={card.cx}
                  y={card.y + 26}
                  textAnchor="middle"
                  fill={card.node.bypassed ? "var(--text-secondary)" : "var(--text-primary)"}
                  fontSize={card.shortLabel.length >= 6 ? "8.6" : "9.5"}
                  fontWeight="600"
                >
                  {card.shortLabel}
                </text>

                {/* Bottom Kind Color Bar or Bypass Badge */}
                {card.node.bypassed ? (
                  <>
                    <rect
                      x={card.x + 6}
                      y={card.y + card.height - 12}
                      width={card.width - 12}
                      height="9"
                      rx="2"
                      fill="var(--tone-amber-bg)"
                      stroke="var(--tone-amber-border)"
                      strokeWidth="0.6"
                    />
                    <text
                      x={card.cx}
                      y={card.y + card.height - 5}
                      textAnchor="middle"
                      fill="var(--tone-amber-fg)"
                      fontSize="6.8"
                      fontWeight="600"
                    >
                      バイパス
                    </text>
                  </>
                ) : (
                  <rect
                    x={card.x + 5}
                    y={card.y + card.height - 6}
                    width={card.width - 10}
                    height="2.5"
                    rx="1"
                    fill={card.node.kind === "hsl_qualifier" ? "url(#color-node-hsl-bar)" : accent}
                    opacity={engaged ? 0.95 : 0.45}
                  />
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Selected Node Inline Controls */}
      {selectedNode && (
        <div
          data-testid="color-node-selected-controls"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1.5"
        >
          <div className="flex items-center justify-between gap-1">
            <div className="min-w-0 truncate text-[10px] font-semibold text-[var(--text-primary)]">
              <span className="mr-1 font-mono text-[10px] text-[var(--text-muted)]">
                {String(selectedIndex).padStart(2, "0")}
              </span>
              <span>{selectedNode.label}</span>
            </div>
            <span
              data-testid="color-node-selected-status"
              className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                selectedNode.bypassed
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {selectedNode.bypassed ? "バイパス中" : "有効"}
            </span>
          </div>

          <div className="text-[10px] leading-snug text-[var(--text-muted)]">
            {describeNodeLiveSummary(selectedNode, liveStatus)}
          </div>

          {/* 4 Quick Node Operations (All concise whitespace-nowrap Japanese) */}
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="color-node-bypass-btn"
              aria-pressed={selectedNode.bypassed}
              disabled={disabled}
              onClick={() => onToggleNodeBypass(selectedNode.id)}
              title="選択中のノードの有効・バイパス（一時無効）を切り替えます"
              className={`flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                selectedNode.bypassed
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              }`}
            >
              <Power className="h-2.5 w-2.5 shrink-0" />
              <span>バイパス切替</span>
            </button>

            <button
              type="button"
              data-testid="color-node-reset-btn"
              disabled={disabled}
              onClick={() => onResetNode(selectedNode.id)}
              title="選択中のノードだけを初期状態に戻します"
              className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <RotateCcw className="h-2.5 w-2.5 shrink-0" />
              <span>このノードを初期化</span>
            </button>

            <button
              type="button"
              data-testid="color-node-add-serial-btn"
              disabled={disabled || !canAddMore}
              onClick={onAddSerialNode}
              title="LUT・出力の前に追加シリアル補正ノードを1段追加します"
              className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <Plus className="h-2.5 w-2.5 shrink-0 text-[var(--status-ok)]" />
              <span>直列ノード追加</span>
            </button>

            <button
              type="button"
              data-testid="color-node-remove-btn"
              disabled={disabled || !selectedNode.removable}
              onClick={() => onRemoveNode(selectedNode.id)}
              title={
                selectedNode.removable
                  ? "選択中の追加シリアルノードを削除します"
                  : "基本ノードは削除できません（バイパス切替で一時無効にできます）"
              }
              className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <Trash2 className="h-2.5 w-2.5 shrink-0" />
              <span>削除</span>
            </button>
          </div>

          {/* Inline Custom Serial Grade Sliders when a serial_custom node is selected */}
          {selectedNode.kind === "serial_custom" && (
            <div
              data-testid="color-node-serial-sliders"
              className="mt-1 space-y-0.5 border-t border-[var(--border-subtle)] pt-1.5"
            >
              <div className="text-[10px] text-[var(--text-muted)]">追加シリアル補正の値</div>
              <PrecisionSlider
                label="露出"
                value={selectedSerialDelta.exposure}
                min={-2}
                max={2}
                step={0.05}
                defaultValue={0}
                bipolar
                precision={2}
                disabled={disabled}
                onChange={(exposure) => onUpdateSerialGrade(selectedNode.id, { exposure })}
              />
              <PrecisionSlider
                label="コントラスト"
                value={selectedSerialDelta.contrast}
                min={-1}
                max={1}
                step={0.02}
                defaultValue={0}
                bipolar
                precision={2}
                disabled={disabled}
                onChange={(contrast) => onUpdateSerialGrade(selectedNode.id, { contrast })}
              />
              <PrecisionSlider
                label="彩度"
                value={selectedSerialDelta.saturation}
                min={-1}
                max={1}
                step={0.02}
                defaultValue={0}
                bipolar
                precision={2}
                disabled={disabled}
                onChange={(saturation) => onUpdateSerialGrade(selectedNode.id, { saturation })}
              />
              <PrecisionSlider
                label="色温度"
                value={selectedSerialDelta.temperature}
                min={-1}
                max={1}
                step={0.02}
                defaultValue={0}
                bipolar
                precision={2}
                disabled={disabled}
                onChange={(temperature) => onUpdateSerialGrade(selectedNode.id, { temperature })}
              />
            </div>
          )}
        </div>
      )}

      {/* 4 One-Click Curated Node Tree Templates */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span>定番ノード構成</span>
        </div>
        <div data-testid="color-node-templates" className="grid grid-cols-1 gap-1">
          {COLOR_NODE_TEMPLATES.map((template) => {
            const isActive =
              graph.activeTemplateId === template.id && graph.topology === template.topology;
            return (
              <button
                key={template.id}
                type="button"
                data-testid={`color-node-template-${template.id}`}
                aria-pressed={isActive}
                disabled={disabled}
                onClick={() => onApplyTemplate(template.id)}
                title={template.description}
                className={`flex h-[24px] w-full items-center justify-between gap-1.5 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                  isActive
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="whitespace-nowrap">{template.label}</span>
                <span
                  className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1 py-0.2 text-[10px] font-medium ${
                    template.topology === "parallel"
                      ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                  }`}
                >
                  {template.topology === "parallel" ? "並列" : "直列"}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Cross-clip Node Graph Copy / Paste Bar */}
      <div
        data-testid="color-node-clipboard-bar"
        className="flex flex-wrap items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 px-1.5 py-1"
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="color-node-copy-btn"
            onClick={handleCopyGraph}
            className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${NODE_DISABLED_BTN_CLASS}`}
          >
            <ClipboardCopy className="h-3 w-3 shrink-0" />
            <span>構成コピー</span>
          </button>
          <button
            type="button"
            disabled={disabled || !clipboardSummary}
            data-testid="color-node-paste-btn"
            onClick={handlePasteGraph}
            className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${NODE_DISABLED_BTN_CLASS}`}
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" />
            <span>貼付</span>
          </button>
        </div>
        {clipboardSummary && (
          <span
            data-testid="color-node-clipboard-badge"
            className="whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
          >
            {clipboardSummary.topology === "parallel" ? "並列" : "直列"}・
            {clipboardSummary.nodeCount}段
          </span>
        )}
      </div>

      {/* Inline Feedback Banner */}
      {feedback && (
        <div
          role="status"
          aria-live="polite"
          data-testid="color-node-feedback"
          className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${NODE_FEEDBACK_TONE_CLASS[feedback.tone]}`}
        >
          {feedback.message}
        </div>
      )}

      {/* Custom Node-Tree Presets Library (Built-in 4 templates remain protected) */}
      <div
        data-testid="color-node-custom-presets"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 p-1.5"
      >
        <div className="flex items-center justify-between gap-1">
          <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
            <span>自作ノード構成</span>
            <span
              data-testid="color-node-custom-count"
              className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] font-mono tabular-nums text-[var(--text-secondary)]"
            >
              {presetState.presets.length}
            </span>
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="color-node-fav-filter"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((v) => !v)}
            className={`flex h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${NODE_DISABLED_BTN_CLASS} ${
              favoritesOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Star className={`h-2.5 w-2.5 ${favoritesOnly ? "fill-current" : ""}`} />
            <span className="tabular-nums">{favoriteCount}</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          <input
            type="text"
            disabled={disabled}
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSavePreset();
              }
            }}
            placeholder="構成名（例：肌保護並列）"
            aria-label="保存するノード構成名"
            data-testid="color-node-preset-name"
            className={`h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${NODE_DISABLED_BTN_CLASS}`}
          />
          <button
            type="button"
            disabled={disabled}
            data-testid="color-node-preset-save"
            onClick={handleSavePreset}
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${NODE_DISABLED_BTN_CLASS}`}
          >
            <Save className="h-3 w-3 shrink-0" />
            <span>構成保存</span>
          </button>
        </div>

        <input
          type="text"
          disabled={disabled}
          value={presetMemo}
          onChange={(e) => setPresetMemo(e.target.value)}
          placeholder="用途メモ（任意：夜間ロケ・商品用など）"
          aria-label="ノード構成の用途メモ"
          data-testid="color-node-preset-memo"
          className={`h-[20px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${NODE_DISABLED_BTN_CLASS}`}
        />

        <label className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5">
          <Search className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]" />
          <input
            type="search"
            disabled={disabled}
            value={presetQuery}
            onChange={(e) => setPresetQuery(e.target.value)}
            placeholder="自作構成を検索"
            aria-label="自作ノード構成を検索"
            data-testid="color-node-preset-search"
            className={`min-w-0 flex-1 border border-transparent bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${NODE_DISABLED_BTN_CLASS}`}
          />
        </label>

        {visiblePresets.length === 0 ? (
          <div
            data-testid="color-node-custom-empty"
            className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
          >
            {presetState.presets.length === 0
              ? "保存済みの自作ノード構成はありません（既定4種は保護されます）。"
              : "条件に一致する自作構成がありません。"}
          </div>
        ) : (
          <div
            data-testid="color-node-custom-list"
            className="max-h-40 space-y-1 overflow-y-auto pr-0.5"
          >
            {visiblePresets.map((preset) => {
              const isFav = favoriteSet.has(preset.id);
              const isParallel = preset.graph.topology === "parallel";
              return (
                <div
                  key={preset.id}
                  data-testid="color-node-custom-item"
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px]"
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`${preset.name} のお気に入り切替`}
                        aria-pressed={isFav}
                        data-testid="color-node-custom-fav-btn"
                        onClick={() => handleToggleFavorite(preset.id)}
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent hover:bg-[var(--bg-hover)] ${NODE_DISABLED_BTN_CLASS} ${
                          isFav
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                      </button>
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="color-node-custom-apply"
                        onClick={() => handleApplyPreset(preset)}
                        className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${NODE_DISABLED_BTN_CLASS}`}
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`${preset.name} を削除`}
                        data-testid="color-node-custom-delete"
                        onClick={() => handleDeletePreset(preset)}
                        className={`rounded-[2px] border border-transparent p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${NODE_DISABLED_BTN_CLASS}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-1 pl-5 text-[10px] text-[var(--text-muted)]">
                    <span className="truncate">{preset.memo || "メモなし"}</span>
                    <span className="flex shrink-0 items-center gap-1 tabular-nums">
                      <span
                        className={`rounded-[2px] border px-1 text-[10px] ${
                          isParallel
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                        }`}
                      >
                        {isParallel ? "並列" : "直列"}
                      </span>
                      <span className="font-mono">{preset.graph.nodes.length}段</span>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* JSON Pack Exchange Drawer */}
        <div className="border-t border-[var(--border-subtle)] pt-1">
          <button
            type="button"
            aria-expanded={shareOpen}
            data-testid="color-node-json-toggle"
            onClick={() => setShareOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-1 rounded-[2px] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <span className="flex items-center gap-1">
              <FileJson className="h-3 w-3 shrink-0" />
              <span>構成パック共有（JSON）</span>
            </span>
            {shareOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0" />
            )}
          </button>

          {shareOpen && (
            <div
              data-testid="color-node-json-drawer"
              className="mt-1 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
            >
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  disabled={presetState.presets.length === 0}
                  data-testid="color-node-json-export"
                  onClick={() => {
                    void handleExportJson();
                  }}
                  className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${NODE_DISABLED_BTN_CLASS}`}
                >
                  <Copy className="h-3 w-3 shrink-0" />
                  <span>JSON 書出</span>
                </button>
                <button
                  type="button"
                  disabled={presetState.presets.length === 0}
                  data-testid="color-node-json-download"
                  onClick={handleDownloadJson}
                  className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${NODE_DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>ファイル保存</span>
                </button>
              </div>
              <div className="flex items-center gap-1">
                <label className="flex min-w-0 flex-1 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span className="shrink-0">重複時</span>
                  <select
                    value={duplicateMode}
                    onChange={(e) => setDuplicateMode(e.target.value as ColorNodeDuplicateMode)}
                    aria-label="重複ノード構成の取り込み方法"
                    data-testid="color-node-json-duplicate-mode"
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                  >
                    <option value="skip">スキップ</option>
                    <option value="rename">別名追加</option>
                    <option value="overwrite">上書き</option>
                  </select>
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  aria-label="ノード構成パック JSON ファイルを選択"
                  onChange={(e) => {
                    void handleImportFile(e);
                  }}
                />
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="color-node-json-file-btn"
                  onClick={() => fileInputRef.current?.click()}
                  className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${NODE_DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-3 w-3 shrink-0" />
                  <span>ファイル</span>
                </button>
              </div>
              <textarea
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
                rows={4}
                placeholder="書き出した JSON をコピー、またはここに貼り付けて取り込み"
                aria-label="ノード構成共有パック JSON テキスト"
                data-testid="color-node-json-textarea"
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <button
                type="button"
                disabled={jsonText.trim().length === 0}
                data-testid="color-node-json-import"
                onClick={() => handleImportJson(jsonText)}
                className={`flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${NODE_DISABLED_BTN_CLASS}`}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>JSON を取り込み</span>
              </button>
            </div>
          )}
        </div>
      </div>
      <ColorSpaceTransformStudioPanel clipScopeKey={clipScopeKey} disabled={disabled} />
    </div>
  );
}
