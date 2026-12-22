import {
  GitBranch,
  Layers,
  Plus,
  Power,
  Redo2,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import { useMemo } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  COLOR_NODE_TEMPLATES,
  type ColorNodeGraphSpec,
  type ColorNodeKind,
  type ColorNodeTemplateId,
  type ColorNodeTopology,
  type ColorPipelineNode,
  computeColorNodeGraphLayout,
  isSerialCustomDeltaModified,
  MAX_COLOR_PIPELINE_NODES,
  type SerialCustomGradeDelta,
  summarizeColorNodePipeline,
  ZERO_SERIAL_CUSTOM_DELTA,
} from "./colorNodeGraphEngine";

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
}: ColorNodeGraphPanelProps) {
  const layout = useMemo(() => computeColorNodeGraphLayout(graph), [graph]);
  const summary = useMemo(() => summarizeColorNodePipeline(graph), [graph]);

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
            const isActive = graph.activeTemplateId === template.id;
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
    </div>
  );
}
