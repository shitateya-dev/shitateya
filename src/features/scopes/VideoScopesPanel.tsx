import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bookmark,
  CheckCircle2,
  Compass,
  Copy,
  Download,
  GitCompare,
  Grid2x2,
  Redo2,
  Search,
  Share2,
  SlidersHorizontal,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  isImeComposingStudioKey,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { CieFalseColorScopePanel } from "./CieFalseColorScopePanel";
import {
  analyzeVideoScopes,
  buildHistogramSvgPath,
  buildVectorscopeTraceLayers,
  buildWaveformEnvelopePaths,
  buildWaveformTraceLayers,
  clampNumber,
  generateGradedSampleFrame,
  IRE_GRID_TICKS,
  type LumaWaveformData,
  type ParadeDominantCast,
  type RgbParadeData,
  SAFE_HIGH_IRE,
  SAFE_LOW_IRE,
  type ScopeColorGradeParams,
  type ScopeHistogramData,
  type ScopePlotRect,
  type ScopeRgbaFrame,
  VECTORSCOPE_SKIN_TONE_ANGLE_DEG,
  type VectorscopeData,
  type VideoScopeAnalysis,
} from "./scopeMath";
import {
  addScopePreset,
  buildScopeCsvReport,
  buildScopeJsonPack,
  buildScopeMarkdownReport,
  captureScopeSnapshot,
  computeScopeAbDiff,
  createScopeHistory,
  deleteScopePreset,
  filterAndSortScopePresets,
  formatScopeSettingsSummary,
  importScopeJsonPack,
  loadScopePresets,
  MAX_SCOPE_HISTORY,
  MAX_SCOPE_MEMO_LEN,
  MAX_SCOPE_NAME_LEN,
  pushScopeHistory,
  redoScopeHistory,
  SCOPE_GAIN_MAX,
  SCOPE_GAIN_MIN,
  SCOPE_PACK_SCHEMA,
  SCOPE_PACK_VERSION,
  type ScopeExportFormat,
  type ScopeImportPolicy,
  saveScopePresets,
  toggleFavoriteScopePreset,
  undoScopeHistory,
  type VideoScopeMonitorSettings,
  type VideoScopePreset,
  type VideoScopeSnapshot,
} from "./videoScopesPresetsStore";

export type VideoScopeMode = "quad" | "waveform" | "parade" | "vectorscope";

export interface VideoScopesPanelProps {
  /** 直接渡す RGBA フレーム。未指定時は colorGrade からリアルタイム合成フレームを生成する */
  frame?: ScopeRgbaFrame | null;
  /** 現在の色補正パラメータ（露出・彩度・色温度など） */
  colorGrade?: ScopeColorGradeParams;
  /** 既に解析済みのスコープデータを受け取る場合 */
  analysis?: VideoScopeAnalysis | null;
  /** 初期表示モード（既定: "quad" = 4-Up 並置） */
  initialMode?: VideoScopeMode;
  /** 外部制御用の表示モード */
  mode?: VideoScopeMode;
  onModeChange?: (mode: VideoScopeMode) => void;
  /** 初期ゲイン倍率（輝度強調: 0.5〜3.0、既定 1.5） */
  initialGain?: number;
  /** スコープ対象ラベル（例: "Rec.709 / Photo Canvas"） */
  targetLabel?: string;
  /** 肌色 I-Line 基準線表示の初期値（既定 true） */
  initialShowSkinToneLine?: boolean;
  /** 安全域ガイド線（10 / 90 IRE）表示の初期値（既定 true） */
  initialShowSafeGuides?: boolean;
  /** コンパクト表示モード */
  compact?: boolean;
  /** 作品別の永続化名前空間 ID（未指定時は "default"） */
  projectId?: string;
  /** CIE・露出検品スタジオの初期展開状態（既定 false） */
  defaultCieScopeOpen?: boolean;
}

export const VIDEO_SCOPE_MODE_OPTIONS: readonly {
  id: VideoScopeMode;
  label: string;
  shortLabel: string;
}[] = [
  { id: "quad", label: "4-Up 並置", shortLabel: "4-Up" },
  { id: "waveform", label: "Waveform", shortLabel: "WFM" },
  { id: "parade", label: "RGB Parade", shortLabel: "Parade" },
  { id: "vectorscope", label: "Vectorscope", shortLabel: "Vec" },
];

const CAST_LABELS: Record<ParadeDominantCast, string> = {
  neutral: "中立",
  red: "赤寄り",
  green: "緑寄り",
  blue: "青寄り",
  yellow: "黄寄り",
  cyan: "シアン寄り",
  magenta: "マゼンタ寄り",
};

const OPS_BTN_CLS =
  "inline-flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const OPS_BTN_ACTIVE_CLS =
  "inline-flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-blue-fg)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const MAX_IMPORT_JSON_BYTES = 1_048_576;
const MAX_IMPORT_JSON_DEPTH = 16;
const MAX_IMPORT_JSON_NODES = 10_000;
const PROTO_POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function normalizeFullwidthAscii(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x3000) {
      out += " ";
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x2212 || code === 0x30fc) {
      out += "-";
    } else {
      out += raw[i];
    }
  }
  return out;
}

function parseScopeGainDraft(
  raw: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (hasControlChars(raw)) {
    return { ok: false, error: "ゲイン値に制御文字が含まれています。" };
  }
  const normalized = normalizeFullwidthAscii(raw).trim();
  if (!normalized) {
    return {
      ok: false,
      error: `ゲイン値を ${SCOPE_GAIN_MIN.toFixed(1)}〜${SCOPE_GAIN_MAX.toFixed(1)} の範囲で入力してください。`,
    };
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) {
    return { ok: false, error: "ゲイン値は有限な数値で入力してください。" };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: "ゲイン値は有限な数値で入力してください。" };
  }
  if (parsed < SCOPE_GAIN_MIN || parsed > SCOPE_GAIN_MAX) {
    return {
      ok: false,
      error: `ゲイン値は ${SCOPE_GAIN_MIN.toFixed(1)}〜${SCOPE_GAIN_MAX.toFixed(1)} の範囲で指定してください。`,
    };
  }
  return { ok: true, value: Number(parsed.toFixed(1)) };
}

function measureUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return Buffer.byteLength(text, "utf8");
}

function validateScopeImportJson(rawText: string): { ok: true } | { ok: false; error: string } {
  if (!rawText?.trim()) {
    return { ok: false, error: "取り込む JSON データを貼り付けてください。" };
  }
  if (measureUtf8Bytes(rawText) > MAX_IMPORT_JSON_BYTES) {
    return { ok: false, error: "JSON データが上限（1 MiB）を超えています。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "JSON の形式が破損しているため取り込めませんでした。" };
  }

  // 非再帰スタック走査: 深さ / ノード数 / プロトタイプ汚染キー / キー制御文字 / 非有限数値
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    nodes += 1;
    if (nodes > MAX_IMPORT_JSON_NODES) {
      return {
        ok: false,
        error: `JSON の要素数が上限（${MAX_IMPORT_JSON_NODES}）を超えています。`,
      };
    }
    if (current.depth > MAX_IMPORT_JSON_DEPTH) {
      return {
        ok: false,
        error: `JSON の入れ子深さが上限（${MAX_IMPORT_JSON_DEPTH}）を超えています。`,
      };
    }
    const val = current.value;
    if (typeof val === "number" && !Number.isFinite(val)) {
      return { ok: false, error: "JSON 内に有限でない数値が含まれています。" };
    }
    if (Array.isArray(val)) {
      for (let i = val.length - 1; i >= 0; i -= 1) {
        stack.push({ value: val[i], depth: current.depth + 1 });
      }
    } else if (val !== null && typeof val === "object") {
      const keys = Object.keys(val as Record<string, unknown>);
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i];
        if (PROTO_POLLUTION_KEYS.has(key)) {
          return { ok: false, error: `許可されていないキー「${key}」が含まれています。` };
        }
        if (hasControlChars(key)) {
          return { ok: false, error: "JSON のキーに制御文字が含まれています。" };
        }
        stack.push({ value: (val as Record<string, unknown>)[key], depth: current.depth + 1 });
      }
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "共有パックの形式が正しくありません。" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== SCOPE_PACK_SCHEMA || obj.version !== SCOPE_PACK_VERSION) {
    return { ok: false, error: "未対応の共有パック形式またはバージョンです。" };
  }
  if (!Array.isArray(obj.presets)) {
    return { ok: false, error: "共有パックに監視基準一覧が含まれていません。" };
  }
  if (obj.presets.length === 0) {
    return { ok: false, error: "取り込む監視基準が 0 件のため、下書きを保持して中止しました。" };
  }

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (let i = 0; i < obj.presets.length; i += 1) {
    const item = obj.presets[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id === "string" && rec.id.trim().length > 0) {
      const idKey = rec.id.trim();
      if (seenIds.has(idKey)) {
        return { ok: false, error: `取り込みデータ内に重複した ID「${idKey}」が含まれています。` };
      }
      seenIds.add(idKey);
    }
    if (typeof rec.name === "string") {
      const normName = rec.name.trim().toLowerCase();
      if (normName.length > 0) {
        if (seenNames.has(normName)) {
          return {
            ok: false,
            error: `取り込みデータ内に重複した名前「${rec.name.trim()}」が含まれています。`,
          };
        }
        seenNames.add(normName);
      }
    }
  }
  return { ok: true };
}

function safeRevokeObjectUrl(url: string | null | undefined): void {
  if (!url || typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // 既に解放済みの例外を吸収
  }
}

function guardButtonKeyRepeat(event: ReactKeyboardEvent<HTMLButtonElement>): void {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function isEditableElementFocused(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  if (!active || typeof (active as HTMLElement).tagName !== "string") return false;
  const tag = (active as HTMLElement).tagName.toUpperCase();
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    Boolean((active as HTMLElement).isContentEditable)
  );
}

function ireToY(ire: number, plot: ScopePlotRect): number {
  return plot.y + plot.height - (clampNumber(ire, 0, 100) / 100) * plot.height;
}

function formatPct(ratio: number): string {
  return `${(clampNumber(ratio, 0, 1) * 100).toFixed(1)}%`;
}

function triggerDownload(
  filename: string,
  content: string,
  mime: string,
  activeUrls: Set<string>,
): { ok: true } | { ok: false; error: string } {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return { ok: false, error: "この環境ではファイル書き出しを利用できません。" };
  }
  let url: string | null = null;
  let anchor: HTMLAnchorElement | null = null;
  try {
    const blob = new Blob([content], { type: mime });
    url = URL.createObjectURL(blob);
    activeUrls.add(url);
    anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    return { ok: true };
  } catch (err) {
    const reason = err instanceof Error && err.message ? `（${err.message}）` : "";
    return { ok: false, error: `ファイルの書き出しに失敗しました${reason}。` };
  } finally {
    if (anchor?.parentNode) {
      try {
        anchor.parentNode.removeChild(anchor);
      } catch {
        // 既に切断済みの要素は無視
      }
    }
    if (url) {
      activeUrls.delete(url);
      safeRevokeObjectUrl(url);
    }
  }
}

function renderModeIcon(mode: VideoScopeMode) {
  switch (mode) {
    case "quad":
      return <Grid2x2 className="h-3 w-3" strokeWidth={1.75} />;
    case "waveform":
      return <Activity className="h-3 w-3" strokeWidth={1.75} />;
    case "parade":
      return <BarChart3 className="h-3 w-3" strokeWidth={1.75} />;
    case "vectorscope":
      return <Compass className="h-3 w-3" strokeWidth={1.75} />;
  }
}

interface WaveformSvgProps {
  waveform: LumaWaveformData;
  gain: number;
  showSafeGuides: boolean;
  expanded: boolean;
}

function LumaWaveformSvg({ waveform, gain, showSafeGuides, expanded }: WaveformSvgProps) {
  const svgWidth = expanded ? 520 : 280;
  const svgHeight = expanded ? 220 : 148;
  const plot = useMemo<ScopePlotRect>(
    () => ({
      x: 30,
      y: 12,
      width: svgWidth - 40,
      height: svgHeight - 24,
    }),
    [svgWidth, svgHeight],
  );

  const traceLayers = useMemo(
    () => buildWaveformTraceLayers(waveform.density, waveform.columns, waveform.rows, plot, gain),
    [waveform.density, waveform.columns, waveform.rows, plot, gain],
  );
  const envelope = useMemo(
    () => buildWaveformEnvelopePaths(waveform.columnStats, plot),
    [waveform.columnStats, plot],
  );

  const safeHighY = ireToY(SAFE_HIGH_IRE, plot);
  const safeLowY = ireToY(SAFE_LOW_IRE, plot);

  return (
    <div
      data-testid="scope-card-waveform"
      className="flex min-w-0 flex-col rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[10px]">
        <span className="font-semibold tracking-[0.04em] text-[var(--tone-emerald-fg)]">
          LUMA WAVEFORM
        </span>
        <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
          Avg {waveform.avgIre.toFixed(1)} / Peak {waveform.maxIre.toFixed(0)} IRE
        </span>
      </div>

      <svg
        role="img"
        aria-label="ルマ波形モニター (Luma Waveform)"
        data-testid="scope-waveform-svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="block h-auto w-full rounded-[2px] bg-[var(--bg-panel)]"
      >
        <title>Luma Waveform (Rec.709 IRE 0-100)</title>

        {/* プロット枠背景（テーマ連動） */}
        <rect
          x={plot.x}
          y={plot.y}
          width={plot.width}
          height={plot.height}
          fill="var(--bg-canvas)"
          stroke="var(--border-default)"
          strokeWidth={1}
        />

        {/* 縦の 4 分割ガイド */}
        {[0.25, 0.5, 0.75].map((ratio) => {
          const gx = plot.x + plot.width * ratio;
          return (
            <line
              key={`wfm-v-${ratio}`}
              x1={gx}
              y1={plot.y}
              x2={gx}
              y2={plot.y + plot.height}
              stroke="var(--border-subtle)"
              strokeWidth={1}
            />
          );
        })}

        {/* 精密 IRE 目盛（0 / 20 / 40 / 60 / 80 / 100） */}
        {IRE_GRID_TICKS.map((ire) => {
          const y = ireToY(ire, plot);
          const isExtreme = ire === 0 || ire === 100;
          return (
            <g key={`wfm-ire-${ire}`} data-ire-tick={ire}>
              <line
                x1={plot.x}
                y1={y}
                x2={plot.x + plot.width}
                y2={y}
                stroke={isExtreme ? "var(--border-default)" : "var(--border-subtle)"}
                strokeWidth={isExtreme ? 1 : 0.8}
              />
              <text
                x={plot.x - 4}
                y={y + 3.5}
                textAnchor="end"
                fill={isExtreme ? "var(--text-primary)" : "var(--text-secondary)"}
                fontSize={10}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {ire}
              </text>
            </g>
          );
        })}

        {/* 安全域ガイド線（10 IRE / 90 IRE） */}
        {showSafeGuides && (
          <g data-testid="waveform-safe-guides">
            <line
              x1={plot.x}
              y1={safeHighY}
              x2={plot.x + plot.width}
              y2={safeHighY}
              stroke="var(--tone-amber-border)"
              strokeOpacity={0.7}
              strokeWidth={0.9}
              strokeDasharray="3 3"
            />
            <line
              x1={plot.x}
              y1={safeLowY}
              x2={plot.x + plot.width}
              y2={safeLowY}
              stroke="var(--accent-focus)"
              strokeOpacity={0.7}
              strokeWidth={0.9}
              strokeDasharray="3 3"
            />
            <text
              x={plot.x + plot.width - 3}
              y={safeHighY - 3}
              textAnchor="end"
              fill="var(--tone-amber-fg)"
              fillOpacity={1}
              fontSize={10}
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              SAFE 90
            </text>
            <text
              x={plot.x + plot.width - 3}
              y={safeLowY - 3}
              textAnchor="end"
              fill="var(--accent-focus)"
              fillOpacity={1}
              fontSize={10}
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              SAFE 10
            </text>
          </g>
        )}

        {/* エンベロープ帯（min-max レンジ） */}
        {envelope.bandPath && (
          <path d={envelope.bandPath} fill="var(--status-ok)" fillOpacity={0.14} stroke="none" />
        )}

        {/* 4 階調リン光トレース層（明暗高コントラスト） */}
        {traceLayers.map((layer) => (
          <path
            key={layer.id}
            d={layer.path}
            stroke={layer.id === "tier-3" ? "var(--tone-emerald-fg)" : "var(--status-ok)"}
            strokeOpacity={layer.opacity}
            strokeWidth={expanded ? 2.1 : 1.7}
            strokeLinecap="square"
            fill="none"
          />
        ))}

        {/* 平均ルマ軌跡 */}
        {envelope.meanPath && (
          <path
            d={envelope.meanPath}
            stroke="var(--text-primary)"
            strokeOpacity={0.45}
            strokeWidth={1}
            fill="none"
          />
        )}
      </svg>
    </div>
  );
}

interface ParadeSvgProps {
  parade: RgbParadeData;
  gain: number;
  showSafeGuides: boolean;
  expanded: boolean;
}

function RgbParadeSvg({ parade, gain, showSafeGuides, expanded }: ParadeSvgProps) {
  const svgWidth = expanded ? 520 : 280;
  const svgHeight = expanded ? 220 : 148;
  const padLeft = 30;
  const padRight = 10;
  const padTop = 12;
  const padBottom = 18;
  const gap = 6;
  const totalPlotW = svgWidth - padLeft - padRight;
  const channelW = (totalPlotW - gap * 2) / 3;
  const plotH = svgHeight - padTop - padBottom;

  const fullRect: ScopePlotRect = { x: padLeft, y: padTop, width: totalPlotW, height: plotH };
  const safeHighY = ireToY(SAFE_HIGH_IRE, fullRect);
  const safeLowY = ireToY(SAFE_LOW_IRE, fullRect);

  const channelTraces = useMemo(() => {
    const channelConfigs = [
      {
        key: "r" as const,
        label: "R",
        data: parade.r,
        stroke: "var(--status-danger)",
        peakStroke: "var(--btn-danger-fg)",
        fill: "var(--status-danger)",
        x: padLeft,
      },
      {
        key: "g" as const,
        label: "G",
        data: parade.g,
        stroke: "var(--status-ok)",
        peakStroke: "var(--tone-emerald-fg)",
        fill: "var(--status-ok)",
        x: padLeft + channelW + gap,
      },
      {
        key: "b" as const,
        label: "B",
        data: parade.b,
        stroke: "var(--accent-focus)",
        peakStroke: "var(--tone-blue-fg)",
        fill: "var(--accent-focus)",
        x: padLeft + (channelW + gap) * 2,
      },
    ];
    return channelConfigs.map((cfg) => {
      const rect: ScopePlotRect = { x: cfg.x, y: padTop, width: channelW, height: plotH };
      return {
        ...cfg,
        rect,
        layers: buildWaveformTraceLayers(
          cfg.data.density,
          cfg.data.columns,
          cfg.data.rows,
          rect,
          gain,
        ),
        envelope: buildWaveformEnvelopePaths(cfg.data.columnStats, rect),
      };
    });
  }, [parade.r, parade.g, parade.b, channelW, plotH, gain]);

  return (
    <div
      data-testid="scope-card-parade"
      className="flex min-w-0 flex-col rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[10px]">
        <span className="font-semibold tracking-[0.04em] text-[var(--text-primary)]">
          RGB PARADE
        </span>
        <span className="font-timecode flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-[var(--text-primary)]">
          <span className="inline-flex items-center gap-0.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--status-danger)]" />R{" "}
            {parade.r.avgIre.toFixed(1)}
          </span>
          <span className="inline-flex items-center gap-0.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--status-ok)]" />G{" "}
            {parade.g.avgIre.toFixed(1)}
          </span>
          <span className="inline-flex items-center gap-0.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-focus)]" />B{" "}
            {parade.b.avgIre.toFixed(1)}
          </span>
          <span className="text-[var(--text-secondary)]">({CAST_LABELS[parade.dominantCast]})</span>
        </span>
      </div>

      <svg
        role="img"
        aria-label="RGB パレード (RGB Parade)"
        data-testid="scope-parade-svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="block h-auto w-full rounded-[2px] bg-[var(--bg-panel)]"
      >
        <title>RGB Parade (Rec.709 R / G / B IRE 0-100)</title>

        {/* 各チャンネル背景スロット */}
        {channelTraces.map((ch) => (
          <g key={`parade-bg-${ch.key}`} data-parade-channel={ch.key}>
            <rect
              x={ch.rect.x}
              y={ch.rect.y}
              width={ch.rect.width}
              height={ch.rect.height}
              fill="var(--bg-canvas)"
              stroke="var(--border-default)"
              strokeWidth={1}
            />
            <text
              x={ch.rect.x + ch.rect.width * 0.5}
              y={svgHeight - 4}
              textAnchor="middle"
              fill={ch.stroke}
              fontSize={10}
              fontWeight={600}
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              {ch.label} {ch.data.avgIre.toFixed(0)}
            </text>
          </g>
        ))}

        {/* 精密 IRE 目盛（0 / 20 / 40 / 60 / 80 / 100） */}
        {IRE_GRID_TICKS.map((ire) => {
          const y = ireToY(ire, fullRect);
          const isExtreme = ire === 0 || ire === 100;
          return (
            <g key={`parade-ire-${ire}`} data-ire-tick={ire}>
              <line
                x1={padLeft}
                y1={y}
                x2={padLeft + totalPlotW}
                y2={y}
                stroke={isExtreme ? "var(--border-default)" : "var(--border-subtle)"}
                strokeWidth={isExtreme ? 1 : 0.8}
              />
              <text
                x={padLeft - 4}
                y={y + 3.5}
                textAnchor="end"
                fill={isExtreme ? "var(--text-primary)" : "var(--text-secondary)"}
                fontSize={10}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {ire}
              </text>
            </g>
          );
        })}

        {/* 安全域ガイド線（10 / 90 IRE） */}
        {showSafeGuides && (
          <g data-testid="parade-safe-guides">
            <line
              x1={padLeft}
              y1={safeHighY}
              x2={padLeft + totalPlotW}
              y2={safeHighY}
              stroke="var(--tone-amber-border)"
              strokeOpacity={0.65}
              strokeWidth={0.9}
              strokeDasharray="3 3"
            />
            <line
              x1={padLeft}
              y1={safeLowY}
              x2={padLeft + totalPlotW}
              y2={safeLowY}
              stroke="var(--accent-focus)"
              strokeOpacity={0.65}
              strokeWidth={0.9}
              strokeDasharray="3 3"
            />
          </g>
        )}

        {/* 各チャンネルのエンベロープ & 4 階調リン光トレース */}
        {channelTraces.map((ch) => (
          <g key={`parade-trace-${ch.key}`}>
            {ch.envelope.bandPath && (
              <path d={ch.envelope.bandPath} fill={ch.fill} fillOpacity={0.14} stroke="none" />
            )}
            {ch.layers.map((layer) => (
              <path
                key={`${ch.key}-${layer.id}`}
                d={layer.path}
                stroke={layer.id === "tier-3" ? ch.peakStroke : ch.stroke}
                strokeOpacity={layer.opacity}
                strokeWidth={expanded ? 1.9 : 1.5}
                strokeLinecap="square"
                fill="none"
              />
            ))}
          </g>
        ))}
      </svg>
    </div>
  );
}

interface VectorscopeSvgProps {
  vectorscope: VectorscopeData;
  gain: number;
  showSkinToneLine: boolean;
  expanded: boolean;
}

function VectorscopeSvg({ vectorscope, gain, showSkinToneLine, expanded }: VectorscopeSvgProps) {
  const svgWidth = expanded ? 360 : 280;
  const svgHeight = expanded ? 260 : 148;
  const cx = svgWidth * 0.5;
  const cy = svgHeight * 0.5;
  const radius = Math.min(svgWidth, svgHeight) * 0.43;

  const traceLayers = useMemo(
    () => buildVectorscopeTraceLayers(vectorscope, cx, cy, radius, gain),
    [vectorscope, cx, cy, radius, gain],
  );

  const skinRad = (VECTORSCOPE_SKIN_TONE_ANGLE_DEG * Math.PI) / 180;
  const skinEndX = cx + Math.cos(skinRad) * radius;
  const skinEndY = cy - Math.sin(skinRad) * radius;

  const meanNormX = clampNumber(vectorscope.meanCb / 0.62, -1, 1);
  const meanNormY = clampNumber(vectorscope.meanCr / 0.62, -1, 1);
  const centroidX = cx + meanNormX * radius;
  const centroidY = cy - meanNormY * radius;

  const boxSize = expanded ? 12 : 8.5;

  return (
    <div
      data-testid="scope-card-vectorscope"
      className="flex min-w-0 flex-col rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[10px]">
        <span className="font-semibold tracking-[0.04em] text-[var(--tone-amber-fg)]">
          VECTORSCOPE (Rec.709)
        </span>
        <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
          MaxSat {vectorscope.maxSaturation.toFixed(0)}% / I-Line{" "}
          {vectorscope.skinToneAlignment.toFixed(0)}%
        </span>
      </div>

      <svg
        role="img"
        aria-label="肌色基準線付きベクトルスコープ (Vectorscope)"
        data-testid="scope-vectorscope-svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="block h-auto w-full rounded-[2px] bg-[var(--bg-panel)]"
      >
        <title>Vectorscope (Rec.709 75% Targets &amp; 123 deg Skin-Tone I-Line)</title>

        {/* 外円・同心円グリッド（25% / 50% / 75% / 100%） */}
        <circle
          cx={cx}
          cy={cy}
          r={radius}
          fill="var(--bg-canvas)"
          stroke="var(--border-default)"
          strokeWidth={1.1}
        />
        {[0.25, 0.5, 0.75].map((ring) => (
          <circle
            key={`vec-ring-${ring}`}
            cx={cx}
            cy={cy}
            r={radius * ring}
            fill="none"
            stroke="var(--border-subtle)"
            strokeWidth={0.8}
            strokeDasharray={ring === 0.75 ? "3 2" : undefined}
          />
        ))}

        {/* Cb / Cr 十字軸 */}
        <line
          x1={cx - radius}
          y1={cy}
          x2={cx + radius}
          y2={cy}
          stroke="var(--border-default)"
          strokeOpacity={0.75}
          strokeWidth={0.85}
        />
        <line
          x1={cx}
          y1={cy - radius}
          x2={cx}
          y2={cy + radius}
          stroke="var(--border-default)"
          strokeOpacity={0.75}
          strokeWidth={0.85}
        />

        {/* 肌色基準 I-Line 軸（123°） */}
        {showSkinToneLine && (
          <g
            data-testid="vectorscope-skin-tone-line"
            data-skin-angle={VECTORSCOPE_SKIN_TONE_ANGLE_DEG}
          >
            <line
              x1={cx}
              y1={cy}
              x2={skinEndX}
              y2={skinEndY}
              stroke="var(--tone-amber-border)"
              strokeOpacity={0.9}
              strokeWidth={1.2}
              strokeDasharray="4 2.5"
            />
            <text
              x={skinEndX - 3}
              y={skinEndY - 3}
              textAnchor="end"
              fill="var(--tone-amber-fg)"
              fontSize={10}
              fontWeight={600}
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              I-LINE 123°
            </text>
          </g>
        )}

        {/* 75% 6 原色ターゲットボックス（R / Mg / B / Cy / G / Yl） */}
        {vectorscope.targets.map((target) => {
          const tx = cx + target.normX * radius;
          const ty = cy - target.normY * radius;
          const labelOffset = expanded ? 12 : 11;
          const lx = tx + Math.cos((target.angleDeg * Math.PI) / 180) * labelOffset;
          const ly = ty - Math.sin((target.angleDeg * Math.PI) / 180) * labelOffset;
          return (
            <g key={`vec-target-${target.id}`} data-vectorscope-target={target.id}>
              <rect
                x={tx - boxSize * 0.5}
                y={ty - boxSize * 0.5}
                width={boxSize}
                height={boxSize}
                fill="none"
                stroke={target.colorHex}
                strokeOpacity={0.9}
                strokeWidth={1.1}
              />
              <circle cx={tx} cy={ty} r={1.3} fill={target.colorHex} />
              <text
                x={lx}
                y={ly + 3.5}
                textAnchor="middle"
                fill="var(--text-primary)"
                fontSize={10}
                fontWeight={600}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {target.id}
              </text>
            </g>
          );
        })}

        {/* 色相別プロット層 */}
        {traceLayers.map((layer) => (
          <path
            key={layer.id}
            d={layer.path}
            stroke={layer.color}
            strokeOpacity={layer.opacity}
            strokeWidth={expanded ? 2.4 : 1.9}
            strokeLinecap="round"
            fill="none"
          />
        ))}

        {/* 平均彩度重心レティクル（テーマ連動高コントラスト） */}
        {vectorscope.chromaticPixelRatio > 0.005 && (
          <g data-testid="vectorscope-centroid">
            <line
              x1={cx}
              y1={cy}
              x2={centroidX}
              y2={centroidY}
              stroke="var(--text-primary)"
              strokeOpacity={0.45}
              strokeWidth={0.9}
            />
            <circle
              cx={centroidX}
              cy={centroidY}
              r={2.8}
              fill="none"
              stroke="var(--text-primary)"
              strokeWidth={1.2}
            />
          </g>
        )}
      </svg>
    </div>
  );
}

interface HistogramQuadSvgProps {
  histogram: ScopeHistogramData;
  waveform: LumaWaveformData;
  parade: RgbParadeData;
}

function ScopeHistogramQuadCard({ histogram, waveform, parade }: HistogramQuadSvgProps) {
  const svgWidth = 280;
  const svgHeight = 148;
  const plot = useMemo<ScopePlotRect>(
    () => ({ x: 24, y: 12, width: svgWidth - 40, height: svgHeight - 28 }),
    [],
  );

  const paths = useMemo(
    () => ({
      luma: buildHistogramSvgPath(histogram.luma, plot),
      r: buildHistogramSvgPath(histogram.r, plot),
      g: buildHistogramSvgPath(histogram.g, plot),
      b: buildHistogramSvgPath(histogram.b, plot),
    }),
    [histogram, plot],
  );

  return (
    <div
      data-testid="scope-card-histogram"
      className="flex min-w-0 flex-col rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[10px]">
        <span className="font-semibold tracking-[0.04em] text-[var(--text-secondary)]">
          HISTOGRAM &amp; BALANCE
        </span>
        <span className="font-timecode text-[10px] text-[var(--text-secondary)]">
          R-B {parade.redBlueBalance >= 0 ? "+" : ""}
          {parade.redBlueBalance.toFixed(1)} IRE
        </span>
      </div>

      <svg
        role="img"
        aria-label="RGB・ルマ ヒストグラム (Histogram)"
        data-testid="scope-histogram-svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="block h-auto w-full rounded-[2px] bg-[var(--bg-panel)]"
      >
        <title>RGB &amp; Luma Histogram (IRE 0-100)</title>
        <rect
          x={plot.x}
          y={plot.y}
          width={plot.width}
          height={plot.height}
          fill="var(--bg-canvas)"
          stroke="var(--border-default)"
          strokeWidth={1}
        />

        {IRE_GRID_TICKS.map((ire) => {
          const x = plot.x + (ire / 100) * plot.width;
          return (
            <g key={`hist-ire-${ire}`}>
              <line
                x1={x}
                y1={plot.y}
                x2={x}
                y2={plot.y + plot.height}
                stroke="var(--border-subtle)"
                strokeWidth={0.8}
              />
              <text
                x={x}
                y={svgHeight - 4}
                textAnchor="middle"
                fill="var(--text-secondary)"
                fontSize={10}
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {ire}
              </text>
            </g>
          );
        })}

        {paths.luma.fillPath && (
          <path
            d={paths.luma.fillPath}
            fill="var(--text-secondary)"
            fillOpacity={0.14}
            stroke="none"
          />
        )}
        {paths.r.fillPath && (
          <path
            d={paths.r.fillPath}
            fill="var(--status-danger)"
            fillOpacity={0.2}
            stroke="var(--status-danger)"
            strokeWidth={1}
          />
        )}
        {paths.g.fillPath && (
          <path
            d={paths.g.fillPath}
            fill="var(--status-ok)"
            fillOpacity={0.18}
            stroke="var(--status-ok)"
            strokeWidth={1}
          />
        )}
        {paths.b.fillPath && (
          <path
            d={paths.b.fillPath}
            fill="var(--accent-focus)"
            fillOpacity={0.2}
            stroke="var(--accent-focus)"
            strokeWidth={1}
          />
        )}
        {paths.luma.strokePath && (
          <path
            d={paths.luma.strokePath}
            fill="none"
            stroke="var(--text-primary)"
            strokeOpacity={0.62}
            strokeWidth={1}
          />
        )}

        {/* クリップ状況オーバーレイ */}
        {waveform.highlightClipped && (
          <rect
            x={plot.x + plot.width - 3}
            y={plot.y}
            width={3}
            height={plot.height}
            fill="var(--status-danger)"
            fillOpacity={0.78}
          />
        )}
        {waveform.shadowClipped && (
          <rect
            x={plot.x}
            y={plot.y}
            width={3}
            height={plot.height}
            fill="var(--accent-focus)"
            fillOpacity={0.78}
          />
        )}
      </svg>
    </div>
  );
}

export function VideoScopesPanel({
  frame = null,
  colorGrade,
  analysis: providedAnalysis = null,
  initialMode = "quad",
  mode: controlledMode,
  onModeChange,
  initialGain = 1.5,
  targetLabel = "Rec.709 映像計器",
  initialShowSkinToneLine = true,
  initialShowSafeGuides = true,
  compact = false,
  projectId = "default",
  defaultCieScopeOpen = false,
}: VideoScopesPanelProps) {
  const [internalMode, setInternalMode] = useState<VideoScopeMode>(initialMode);
  const [isCieStudioOpen, setIsCieStudioOpen] = useState<boolean>(defaultCieScopeOpen);
  const handleCloseCieStudio = useCallback(() => setIsCieStudioOpen(false), []);
  const [gain, setGain] = useState<number>(() => clampNumber(initialGain, 0.5, 3.0));
  const [showSkinToneLine, setShowSkinToneLine] = useState<boolean>(initialShowSkinToneLine);
  const [showSafeGuides, setShowSafeGuides] = useState<boolean>(initialShowSafeGuides);

  const sliderDrafts = useStudioRangeSliderDrafts();
  const modeTabRefs = useRef<Partial<Record<VideoScopeMode, HTMLButtonElement | null>>>({});
  const idBase = useId();
  const gainInputId = `${idBase}-gain-input`;
  const gainErrorId = `${idBase}-gain-error`;
  const presetNameId = `${idBase}-preset-name`;
  const presetMemoId = `${idBase}-preset-memo`;
  const presetSearchId = `${idBase}-preset-search`;
  const presetFeedbackId = `${idBase}-preset-feedback`;
  const sharePolicyId = `${idBase}-share-policy`;
  const shareTextareaId = `${idBase}-share-textarea`;
  const shareFeedbackId = `${idBase}-share-feedback`;
  const presetsDrawerId = `${idBase}-presets-drawer`;
  const shareDrawerId = `${idBase}-share-drawer`;
  const compareDrawerId = `${idBase}-compare-drawer`;
  const cieStudioDrawerId = `${idBase}-cie-studio-drawer`;

  const mountedRef = useRef(true);
  const activeObjectUrlsRef = useRef<Set<string>>(new Set());
  const actionLocksRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    const urls = activeObjectUrlsRef.current;
    const locks = actionLocksRef.current;
    return () => {
      mountedRef.current = false;
      for (const url of urls) {
        safeRevokeObjectUrl(url);
      }
      urls.clear();
      locks.clear();
    };
  }, []);

  const runLockedSync = (lockKey: string, action: () => void, onError?: (msg: string) => void) => {
    if (actionLocksRef.current.has(lockKey)) return;
    actionLocksRef.current.add(lockKey);
    try {
      action();
    } catch (err) {
      const msg =
        err instanceof Error && err.message ? err.message : "予期しないエラーが発生しました。";
      onError?.(`操作に失敗しました（${msg}）。`);
    } finally {
      queueMicrotask(() => {
        actionLocksRef.current.delete(lockKey);
      });
    }
  };

  const runLockedAsync = async (
    lockKey: string,
    action: () => Promise<void>,
    onError?: (msg: string) => void,
  ) => {
    if (actionLocksRef.current.has(lockKey)) return;
    actionLocksRef.current.add(lockKey);
    try {
      await action();
    } catch (err) {
      if (mountedRef.current) {
        const msg =
          err instanceof Error && err.message ? err.message : "予期しないエラーが発生しました。";
        onError?.(`操作に失敗しました（${msg}）。`);
      }
    } finally {
      actionLocksRef.current.delete(lockKey);
    }
  };

  const activeMode = controlledMode ?? internalMode;
  const clampedInitialGain = clampNumber(initialGain, SCOPE_GAIN_MIN, SCOPE_GAIN_MAX);

  const [history, setHistory] = useState(() =>
    createScopeHistory<VideoScopeMonitorSettings>({
      mode: controlledMode ?? initialMode,
      showSafeGuides: initialShowSafeGuides,
      showSkinToneLine: initialShowSkinToneLine,
      gain: clampedInitialGain,
    }),
  );
  const historyRef = useRef(history);
  historyRef.current = history;

  // Gain numeric direct input draft & validation
  const [gainDraft, setGainDraft] = useState<string>(() => clampedInitialGain.toFixed(1));
  const [gainError, setGainError] = useState<string | null>(null);
  const gainDirtyRef = useRef(false);

  // Presets & Drawers
  const [presets, setPresets] = useState<VideoScopePreset[]>(() => loadScopePresets());
  const presetsRef = useRef(presets);
  presetsRef.current = presets;
  const [isPresetsOpen, setIsPresetsOpen] = useState<boolean>(false);
  const [presetNameDraft, setPresetNameDraft] = useState<string>("");
  const [presetMemoDraft, setPresetMemoDraft] = useState<string>("");
  const [presetSearch, setPresetSearch] = useState<string>("");
  const [presetNameInvalid, setPresetNameInvalid] = useState<boolean>(false);
  const [presetMemoInvalid, setPresetMemoInvalid] = useState<boolean>(false);
  const [presetFeedback, setPresetFeedback] = useState<{ text: string; isError: boolean } | null>(
    null,
  );

  // A/B measurement snapshots
  const [snapshotA, setSnapshotA] = useState<VideoScopeSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<VideoScopeSnapshot | null>(null);
  const [isCompareOpen, setIsCompareOpen] = useState<boolean>(false);

  // 3-format Share drawer
  const [isShareOpen, setIsShareOpen] = useState<boolean>(false);
  const [exportFormat, setExportFormat] = useState<ScopeExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<ScopeImportPolicy>("skip");
  const [shareText, setShareText] = useState<string>("");
  const [shareInvalid, setShareInvalid] = useState<boolean>(false);
  const [shareFeedback, setShareFeedback] = useState<{ text: string; isError: boolean } | null>(
    null,
  );

  const [panelAlert, setPanelAlert] = useState<string | null>(null);

  const reportError = (text: string) => {
    if (!mountedRef.current) return;
    setPanelAlert(text);
  };

  // Sync gain text draft when gain changes externally (only when not actively editing invalid draft)
  useEffect(() => {
    if (!gainDirtyRef.current && !gainError) {
      setGainDraft(gain.toFixed(1));
    }
  }, [gain, gainError]);

  // Reset transient state & drafts when targetLabel switches (preserve presets list)
  const prevTargetLabelRef = useRef(targetLabel);
  useEffect(() => {
    if (prevTargetLabelRef.current === targetLabel) return;
    prevTargetLabelRef.current = targetLabel;
    sliderDrafts.cancelActive(undefined, false);
    gainDirtyRef.current = false;
    setGainError(null);
    setGainDraft(gain.toFixed(1));
    setPresetNameInvalid(false);
    setPresetMemoInvalid(false);
    setPresetFeedback(null);
    setShareInvalid(false);
    setShareFeedback(null);
    setPanelAlert(null);
  }, [targetLabel, gain, sliderDrafts]);

  // Register Escape handler ONLY while at least one drawer is open (LIFO: share -> presets -> compare)
  useEffect(() => {
    if (!isShareOpen && !isPresetsOpen && !isCompareOpen) return;
    return registerModalEscapeHandler(() => {
      if (sliderDrafts.isKeyDragging("scope-gain")) return;
      if (isEditableElementFocused()) return;
      if (isShareOpen) {
        setIsShareOpen(false);
      } else if (isPresetsOpen) {
        setIsPresetsOpen(false);
      } else if (isCompareOpen) {
        setIsCompareOpen(false);
      }
    });
  }, [isShareOpen, isPresetsOpen, isCompareOpen, sliderDrafts]);

  const currentSettings: VideoScopeMonitorSettings = {
    mode: activeMode,
    showSafeGuides,
    showSkinToneLine,
    gain,
  };

  const applySettings = (
    next: VideoScopeMonitorSettings,
    recordHistory: boolean,
    explicitHistory?: typeof history,
  ): boolean => {
    const prevSnapshot: VideoScopeMonitorSettings = {
      mode: activeMode,
      showSafeGuides,
      showSkinToneLine,
      gain,
    };
    const prevHistory = historyRef.current;
    const clampedGain = clampNumber(next.gain, SCOPE_GAIN_MIN, SCOPE_GAIN_MAX);
    const normalizedNext: VideoScopeMonitorSettings = { ...next, gain: clampedGain };

    if (normalizedNext.mode !== activeMode) {
      if (onModeChange) {
        try {
          onModeChange(normalizedNext.mode);
        } catch (err) {
          const msg = err instanceof Error && err.message ? err.message : "モード切替エラー";
          reportError(`表示モードの切り替えに失敗しました（${msg}）。直前の状態を維持します。`);
          // Roll back any optimistic state
          if (!controlledMode) setInternalMode(prevSnapshot.mode);
          setShowSafeGuides(prevSnapshot.showSafeGuides);
          setShowSkinToneLine(prevSnapshot.showSkinToneLine);
          setGain(prevSnapshot.gain);
          setGainDraft(prevSnapshot.gain.toFixed(1));
          historyRef.current = prevHistory;
          setHistory(prevHistory);
          return false;
        }
      }
      if (!controlledMode) {
        setInternalMode(normalizedNext.mode);
      }
    }
    setPanelAlert(null);
    setShowSafeGuides(normalizedNext.showSafeGuides);
    setShowSkinToneLine(normalizedNext.showSkinToneLine);
    setGain(clampedGain);
    gainDirtyRef.current = false;
    setGainError(null);
    setGainDraft(clampedGain.toFixed(1));

    if (explicitHistory) {
      historyRef.current = explicitHistory;
      setHistory(explicitHistory);
    } else if (recordHistory) {
      const pushed = pushScopeHistory(historyRef.current, normalizedNext, MAX_SCOPE_HISTORY);
      historyRef.current = pushed;
      setHistory(pushed);
    }
    return true;
  };

  const selectMode = (nextMode: VideoScopeMode) => {
    if (nextMode === activeMode) return;
    runLockedSync(
      "select-mode",
      () => {
        const nextSettings = { ...currentSettings, mode: nextMode };
        applySettings(nextSettings, true);
      },
      reportError,
    );
  };

  const handleToggleSafeGuides = () => {
    runLockedSync(
      "toggle-safe-guides",
      () => {
        const next = !showSafeGuides;
        setShowSafeGuides(next);
        const pushed = pushScopeHistory(
          historyRef.current,
          { ...currentSettings, showSafeGuides: next },
          MAX_SCOPE_HISTORY,
        );
        historyRef.current = pushed;
        setHistory(pushed);
      },
      reportError,
    );
  };

  const handleToggleSkinLine = () => {
    runLockedSync(
      "toggle-skin-line",
      () => {
        const next = !showSkinToneLine;
        setShowSkinToneLine(next);
        const pushed = pushScopeHistory(
          historyRef.current,
          { ...currentSettings, showSkinToneLine: next },
          MAX_SCOPE_HISTORY,
        );
        historyRef.current = pushed;
        setHistory(pushed);
      },
      reportError,
    );
  };

  const handleCommitGain = (nextGain: number, syncDraft = true) => {
    if (!Number.isFinite(nextGain)) {
      setGainError("ゲイン値は有限な数値で入力してください。");
      return;
    }
    const clamped = Number(clampNumber(nextGain, SCOPE_GAIN_MIN, SCOPE_GAIN_MAX).toFixed(1));
    setGain(clamped);
    setGainError(null);
    if (syncDraft) {
      gainDirtyRef.current = false;
      setGainDraft(clamped.toFixed(1));
    }
    const pushed = pushScopeHistory(
      historyRef.current,
      { ...currentSettings, gain: clamped },
      MAX_SCOPE_HISTORY,
    );
    historyRef.current = pushed;
    setHistory(pushed);
  };

  const handleGainDraftChange = (rawValue: string) => {
    gainDirtyRef.current = true;
    setGainDraft(rawValue);
    const parsed = parseScopeGainDraft(rawValue);
    if (!parsed.ok) {
      setGainError(parsed.error);
      return;
    }
    setGainError(null);
    handleCommitGain(parsed.value, false);
  };

  const revertGainDraft = () => {
    gainDirtyRef.current = false;
    setGainError(null);
    setGainDraft(gain.toFixed(1));
  };

  const handleGainInputBlur = () => {
    const parsed = parseScopeGainDraft(gainDraft);
    if (!parsed.ok) {
      revertGainDraft();
      return;
    }
    gainDirtyRef.current = false;
    setGainError(null);
    setGainDraft(parsed.value.toFixed(1));
  };

  const handleUndo = () => {
    runLockedSync(
      "undo",
      () => {
        const prevHist = historyRef.current;
        const nextHist = undoScopeHistory(prevHist);
        if (nextHist === prevHist) return;
        applySettings(nextHist.present, false, nextHist);
      },
      reportError,
    );
  };

  const handleRedo = () => {
    runLockedSync(
      "redo",
      () => {
        const prevHist = historyRef.current;
        const nextHist = redoScopeHistory(prevHist);
        if (nextHist === prevHist) return;
        applySettings(nextHist.present, false, nextHist);
      },
      reportError,
    );
  };

  const handleTextInputKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onEscape?: () => void,
  ) => {
    if (isImeComposingStudioKey(event)) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape?.();
      event.currentTarget.blur();
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.stopPropagation();
      return;
    }
    if (event.key === "Enter") {
      if (event.repeat) {
        event.preventDefault();
      }
      event.stopPropagation();
    }
  };

  const handleModeTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (isImeComposingStudioKey(event) || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % VIDEO_SCOPE_MODE_OPTIONS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + VIDEO_SCOPE_MODE_OPTIONS.length) % VIDEO_SCOPE_MODE_OPTIONS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = VIDEO_SCOPE_MODE_OPTIONS.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    const nextMode = VIDEO_SCOPE_MODE_OPTIONS[nextIndex].id;
    selectMode(nextMode);
    modeTabRefs.current[nextMode]?.focus();
  };

  const displayGain = sliderDrafts.getValue("scope-gain", gain);

  const analysis = useMemo<VideoScopeAnalysis>(() => {
    if (providedAnalysis) return providedAnalysis;
    const resolvedFrame =
      frame && frame.width > 0 && frame.height > 0 && frame.data.length >= 4
        ? frame
        : generateGradedSampleFrame(colorGrade);
    return analyzeVideoScopes(resolvedFrame.data, resolvedFrame.width, resolvedFrame.height);
  }, [providedAnalysis, frame, colorGrade]);

  const { waveform, parade, vectorscope, histogram } = analysis;
  const visiblePresets = useMemo(
    () => filterAndSortScopePresets(presets, presetSearch),
    [presets, presetSearch],
  );
  const customPresetCount = useMemo(() => presets.filter((p) => !p.builtIn).length, [presets]);
  const abDiff = useMemo(() => computeScopeAbDiff(snapshotA, snapshotB), [snapshotA, snapshotB]);

  const persistPresets = (next: VideoScopePreset[]): boolean => {
    const prev = presetsRef.current;
    presetsRef.current = next;
    setPresets(next);
    const ok = saveScopePresets(next);
    if (!ok) {
      presetsRef.current = prev;
      setPresets(prev);
      return false;
    }
    return true;
  };

  const handleSavePreset = () => {
    runLockedSync(
      "save-preset",
      () => {
        if (hasControlChars(presetNameDraft)) {
          setPresetNameInvalid(true);
          setPresetMemoInvalid(false);
          setPresetFeedback({ text: "監視基準名に制御文字を含められません。", isError: true });
          return;
        }
        if (hasControlChars(presetMemoDraft)) {
          setPresetNameInvalid(false);
          setPresetMemoInvalid(true);
          setPresetFeedback({ text: "用途メモに制御文字を含められません。", isError: true });
          return;
        }
        const trimmedName = presetNameDraft.trim();
        if (!trimmedName) {
          setPresetNameInvalid(true);
          setPresetMemoInvalid(false);
          setPresetFeedback({ text: "監視基準名を入力してください。", isError: true });
          return;
        }
        if (trimmedName.length > MAX_SCOPE_NAME_LEN) {
          setPresetNameInvalid(true);
          setPresetMemoInvalid(false);
          setPresetFeedback({
            text: `監視基準名は ${MAX_SCOPE_NAME_LEN} 文字以内で入力してください。`,
            isError: true,
          });
          return;
        }
        if (presetMemoDraft.trim().length > MAX_SCOPE_MEMO_LEN) {
          setPresetNameInvalid(false);
          setPresetMemoInvalid(true);
          setPresetFeedback({
            text: `用途メモは ${MAX_SCOPE_MEMO_LEN} 文字以内で入力してください。`,
            isError: true,
          });
          return;
        }
        const res = addScopePreset(presetsRef.current, {
          name: presetNameDraft,
          memo: presetMemoDraft,
          settings: currentSettings,
        });
        if (!res.ok) {
          setPresetNameInvalid(true);
          setPresetMemoInvalid(false);
          setPresetFeedback({ text: res.message, isError: true });
          return;
        }
        if (!persistPresets(res.presets)) {
          setPresetNameInvalid(false);
          setPresetMemoInvalid(false);
          setPresetFeedback({
            text: "監視基準の保存に失敗しました（ストレージ書込エラー）。直前の状態に戻しました。",
            isError: true,
          });
          return;
        }
        setPresetNameInvalid(false);
        setPresetMemoInvalid(false);
        setPresetNameDraft("");
        setPresetMemoDraft("");
        setPresetFeedback({ text: res.message, isError: false });
      },
      (msg) => setPresetFeedback({ text: msg, isError: true }),
    );
  };

  const handleToggleFavorite = (id: string) => {
    runLockedSync(
      `fav-preset-${id}`,
      () => {
        const res = toggleFavoriteScopePreset(presetsRef.current, id);
        if (!res.ok) {
          setPresetFeedback({ text: res.message, isError: true });
          return;
        }
        if (!persistPresets(res.presets)) {
          setPresetFeedback({
            text: "固定状態の保存に失敗しました（ストレージ書込エラー）。直前の状態に戻しました。",
            isError: true,
          });
          return;
        }
        setPresetFeedback({ text: res.message, isError: false });
      },
      (msg) => setPresetFeedback({ text: msg, isError: true }),
    );
  };

  const handleApplyPreset = (preset: VideoScopePreset) => {
    runLockedSync(
      "apply-preset",
      () => {
        const applied = applySettings(preset.settings, true);
        if (applied) {
          setPresetFeedback({ text: `「${preset.name}」を適用しました。`, isError: false });
        } else {
          setPresetFeedback({
            text: `「${preset.name}」の適用に失敗しました。`,
            isError: true,
          });
        }
      },
      (msg) => setPresetFeedback({ text: msg, isError: true }),
    );
  };

  const handleDeletePreset = (id: string) => {
    runLockedSync(
      `delete-preset-${id}`,
      () => {
        const res = deleteScopePreset(presetsRef.current, id);
        if (!res.ok) {
          setPresetFeedback({ text: res.message, isError: true });
          return;
        }
        if (!persistPresets(res.presets)) {
          setPresetFeedback({
            text: "監視基準の削除保存に失敗しました（ストレージ書込エラー）。直前の状態に戻しました。",
            isError: true,
          });
          return;
        }
        setPresetFeedback({ text: res.message, isError: false });
      },
      (msg) => setPresetFeedback({ text: msg, isError: true }),
    );
  };

  const handleCaptureA = () => {
    runLockedSync(
      "capture-a",
      () => {
        setSnapshotA(captureScopeSnapshot("案A", analysis, currentSettings));
        setIsCompareOpen(true);
      },
      reportError,
    );
  };

  const handleCaptureB = () => {
    runLockedSync(
      "capture-b",
      () => {
        setSnapshotB(captureScopeSnapshot("案B", analysis, currentSettings));
        setIsCompareOpen(true);
      },
      reportError,
    );
  };

  const buildShareContent = (fmt: ScopeExportFormat) => {
    const input = {
      analysis,
      settings: currentSettings,
      presets: presetsRef.current,
      snapshotA,
      snapshotB,
    };
    if (fmt === "markdown") {
      return {
        text: buildScopeMarkdownReport(input),
        filename: "video-scopes-report.md",
        mime: "text/markdown;charset=utf-8",
        warning: null as string | null,
      };
    }
    if (fmt === "csv") {
      return {
        text: buildScopeCsvReport(input),
        filename: "video-scopes-report.csv",
        mime: "text/csv;charset=utf-8",
        warning: null as string | null,
      };
    }
    const pack = buildScopeJsonPack(input);
    return {
      text: pack.json,
      filename: "video-scopes-pack.json",
      mime: "application/json;charset=utf-8",
      warning: pack.warning,
    };
  };

  const handleGenerateExport = (fmt: ScopeExportFormat, download: boolean) => {
    runLockedSync(
      download ? "share-export-download" : `share-fmt-${fmt}`,
      () => {
        setExportFormat(fmt);
        const built = buildShareContent(fmt);
        setShareInvalid(false);
        setShareText(built.text);
        if (download) {
          const dl = triggerDownload(
            built.filename,
            built.text,
            built.mime,
            activeObjectUrlsRef.current,
          );
          if (!dl.ok) {
            setShareFeedback({ text: dl.error, isError: true });
            return;
          }
        }
        setShareFeedback({
          text:
            built.warning ??
            `${fmt.toUpperCase()} を${download ? "書き出しました" : "生成しました"}。`,
          isError: false,
        });
      },
      (msg) => setShareFeedback({ text: msg, isError: true }),
    );
  };

  const handleCopyShare = () =>
    runLockedAsync(
      "share-copy",
      async () => {
        const content = shareText || buildShareContent(exportFormat).text;
        if (!shareText) setShareText(content);
        if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
          if (mountedRef.current) {
            setShareFeedback({
              text: "クリップボード非対応のためテキスト欄からコピーしてください。",
              isError: true,
            });
          }
          return;
        }
        try {
          await navigator.clipboard.writeText(content);
          if (mountedRef.current) {
            setShareFeedback({ text: "クリップボードへコピーしました。", isError: false });
          }
        } catch {
          if (mountedRef.current) {
            setShareFeedback({
              text: "コピーに失敗しました。手動でコピーしてください。",
              isError: true,
            });
          }
        }
      },
      (msg) => setShareFeedback({ text: msg, isError: true }),
    );

  const handleImportJson = () => {
    runLockedSync(
      "share-import",
      () => {
        const precheck = validateScopeImportJson(shareText);
        if (!precheck.ok) {
          setShareInvalid(true);
          setShareFeedback({ text: precheck.error, isError: true });
          return;
        }
        const res = importScopeJsonPack(shareText, presetsRef.current, importPolicy);
        if (!res.ok) {
          setShareInvalid(true);
          setShareFeedback({ text: res.message, isError: true });
          return;
        }
        if (res.added + res.overwritten + res.renamed === 0) {
          setShareInvalid(true);
          setShareFeedback({
            text: `取り込み反映件数が 0 件のため下書きを保持しました（${res.message}）。`,
            isError: true,
          });
          return;
        }
        if (!persistPresets(res.presets)) {
          setShareInvalid(true);
          setShareFeedback({
            text: "取り込み結果の保存に失敗しました（ストレージ書込エラー）。直前の状態に戻しました。",
            isError: true,
          });
          return;
        }
        setShareInvalid(false);
        const detail = res.warnings.length > 0 ? `（${res.warnings[0]}）` : "";
        setShareFeedback({ text: `${res.message}${detail}`, isError: false });
      },
      (msg) => {
        setShareInvalid(true);
        setShareFeedback({ text: msg, isError: true });
      },
    );
  };

  const hasClipping = waveform.highlightClipped || waveform.shadowClipped;
  const clippingLabel =
    waveform.highlightClipped && waveform.shadowClipped
      ? `白飛び ${formatPct(waveform.highlightClipRatio)} / 黒つぶれ ${formatPct(waveform.shadowClipRatio)}`
      : waveform.highlightClipped
        ? `白飛び警告 ${formatPct(waveform.highlightClipRatio)}`
        : waveform.shadowClipped
          ? `黒つぶれ警告 ${formatPct(waveform.shadowClipRatio)}`
          : "クリップなし";

  const skinAlignmentTone =
    vectorscope.chromaticPixelRatio < 0.01
      ? "text-[var(--text-secondary)]"
      : vectorscope.skinToneAlignment >= 75
        ? "text-[var(--status-ok)]"
        : vectorscope.skinToneAlignment >= 45
          ? "text-[var(--status-warn)]"
          : "text-[var(--text-secondary)]";

  return (
    <section
      aria-label="DaVinci スタイル映像計器パネル"
      data-testid="video-scopes-panel"
      data-scope-active-mode={activeMode}
      data-highlight-clipped={waveform.highlightClipped ? "true" : "false"}
      data-shadow-clipped={waveform.shadowClipped ? "true" : "false"}
      className={`flex min-w-0 max-w-full flex-col gap-2 overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${
        compact ? "p-2" : "p-2.5"
      }`}
    >
      {/* ヘッダー：タイトル + 4 モード切替 + ガイドトグル + ゲインスライダー */}
      <header className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex h-2 w-2 shrink-0 rounded-full bg-[var(--status-ok)]" />
          <h2 className="m-0 text-[11px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            VIDEO SCOPES
          </h2>
          <span className="truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {targetLabel}
          </span>
        </div>

        {/* 表示モード切替（4-Up 並置 / Waveform / RGB Parade / Vectorscope） */}
        <div
          role="tablist"
          aria-label="映像計器表示モード"
          className="flex flex-wrap items-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
        >
          {VIDEO_SCOPE_MODE_OPTIONS.map((opt, idx) => {
            const active = activeMode === opt.id;
            return (
              <button
                key={opt.id}
                ref={(el) => {
                  modeTabRefs.current[opt.id] = el;
                }}
                type="button"
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                data-scope-mode={opt.id}
                onClick={() => selectMode(opt.id)}
                onKeyDown={(event) => handleModeTabKeyDown(event, idx)}
                className={`flex items-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                  active
                    ? "bg-[var(--accent-tint)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {renderModeIcon(opt.id)}
                <span>{compact ? opt.shortLabel : opt.label}</span>
              </button>
            );
          })}
        </div>

        {/* ゲイン（輝度強調）スライダー & 補助ガイド切替 */}
        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          <button
            type="button"
            aria-pressed={showSafeGuides}
            data-testid="scope-toggle-safe-guides"
            onClick={handleToggleSafeGuides}
            onKeyDown={guardButtonKeyRepeat}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
              showSafeGuides
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            安全域
          </button>
          <button
            type="button"
            aria-pressed={showSkinToneLine}
            data-testid="scope-toggle-skin-line"
            onClick={handleToggleSkinLine}
            onKeyDown={guardButtonKeyRepeat}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
              showSkinToneLine
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            I-Line
          </button>

          <div className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5">
            <SlidersHorizontal
              className="h-3 w-3 shrink-0 text-[var(--text-secondary)]"
              strokeWidth={1.75}
            />
            <label
              htmlFor={gainInputId}
              className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
            >
              ゲイン
            </label>
            <input
              type="range"
              min={0.5}
              max={3.0}
              step={0.1}
              value={displayGain}
              aria-label="スコープ輝度ゲイン"
              data-testid="scope-gain-slider"
              title="ドラッグで輝度強調調整 / Escで取消 / ダブルクリックで1.5xへ戻す"
              onDoubleClick={() => {
                if (Math.abs(gain - 1.5) > 1e-9) {
                  handleCommitGain(1.5);
                }
              }}
              {...sliderDrafts.bindRange("scope-gain", gain, undefined, (next) =>
                handleCommitGain(next),
              )}
              className="st-range w-14"
            />
            <input
              id={gainInputId}
              type="text"
              inputMode="decimal"
              aria-label="ゲイン数値入力"
              aria-invalid={Boolean(gainError)}
              aria-describedby={gainError ? gainErrorId : undefined}
              data-testid="scope-gain-input"
              value={gainDraft}
              onChange={(e) => handleGainDraftChange(e.target.value)}
              onBlur={handleGainInputBlur}
              onKeyDown={(e) => handleTextInputKeyDown(e, revertGainDraft)}
              className={`h-[18px] w-10 rounded-[2px] border bg-[var(--bg-panel)] px-1 text-right font-timecode text-[10px] text-[var(--text-primary)] focus:outline-none ${
                gainError
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            <span
              data-testid="scope-gain-value"
              className="font-timecode w-7 text-right text-[10px] text-[var(--text-primary)]"
            >
              {displayGain.toFixed(1)}x
            </span>
          </div>
        </div>
      </header>

      {gainError && (
        <div
          id={gainErrorId}
          role="alert"
          aria-live="assertive"
          data-testid="scope-gain-error"
          className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {gainError}
        </div>
      )}

      {panelAlert && (
        <div
          role="alert"
          aria-live="assertive"
          data-testid="scopes-panel-alert"
          className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          {panelAlert}
        </div>
      )}

      {/* Ops Bar: Undo/Redo, A/B Snapshot Compare, Presets, 3-Format Share (260px safe wrapping) */}
      <div
        data-testid="video-scopes-ops-bar"
        className="flex min-w-0 max-w-full flex-wrap items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-1"
      >
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="scopes-undo-btn"
            aria-label="監視設定をひとつ戻す"
            disabled={history.past.length === 0}
            onClick={handleUndo}
            onKeyDown={guardButtonKeyRepeat}
            className={OPS_BTN_CLS}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="scopes-redo-btn"
            aria-label="監視設定をやり直す"
            disabled={history.future.length === 0}
            onClick={handleRedo}
            onKeyDown={guardButtonKeyRepeat}
            className={OPS_BTN_CLS}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span>進む</span>
          </button>
          <span
            data-testid="scopes-history-count"
            className="font-timecode text-[10px] text-[var(--text-secondary)]"
          >
            {history.past.length}/{MAX_SCOPE_HISTORY}
          </span>
          <button
            type="button"
            data-testid="scopes-capture-a-btn"
            onClick={handleCaptureA}
            onKeyDown={guardButtonKeyRepeat}
            className={snapshotA ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
          >
            <span>{snapshotA ? "A更新" : "A記録"}</span>
          </button>
          <button
            type="button"
            data-testid="scopes-capture-b-btn"
            onClick={handleCaptureB}
            onKeyDown={guardButtonKeyRepeat}
            className={snapshotB ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
          >
            <span>{snapshotB ? "B更新" : "B記録"}</span>
          </button>
          <button
            type="button"
            data-testid="scopes-compare-toggle"
            aria-expanded={isCompareOpen}
            aria-controls={compareDrawerId}
            onClick={() => setIsCompareOpen((v) => !v)}
            onKeyDown={guardButtonKeyRepeat}
            className={isCompareOpen ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
          >
            <GitCompare className="h-2.5 w-2.5 shrink-0" />
            <span>比較</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <span
            data-testid="scopes-ab-diff-badge"
            className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
          >
            {abDiff
              ? `差${abDiff.avgIreDelta >= 0 ? "+" : ""}${abDiff.avgIreDelta.toFixed(1)} IRE`
              : "未比較"}
          </span>
          <button
            type="button"
            data-testid="scopes-presets-toggle"
            aria-expanded={isPresetsOpen}
            aria-controls={presetsDrawerId}
            onClick={() => {
              setIsPresetsOpen((v) => !v);
              setIsShareOpen(false);
            }}
            onKeyDown={guardButtonKeyRepeat}
            className={isPresetsOpen ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
          >
            <Bookmark className="h-2.5 w-2.5 shrink-0" />
            <span>基準({customPresetCount})</span>
          </button>
          <button
            type="button"
            data-testid="scopes-share-toggle"
            aria-expanded={isShareOpen}
            aria-controls={shareDrawerId}
            onClick={() => {
              const next = !isShareOpen;
              setIsShareOpen(next);
              setIsPresetsOpen(false);
              if (next && !shareText) {
                setShareText(buildShareContent(exportFormat).text);
              }
            }}
            onKeyDown={guardButtonKeyRepeat}
            className={isShareOpen ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span>共有</span>
          </button>
          <button
            type="button"
            data-testid="scopes-cie-studio-toggle"
            aria-expanded={isCieStudioOpen}
            aria-controls={cieStudioDrawerId}
            onClick={() => setIsCieStudioOpen((v) => !v)}
            onKeyDown={guardButtonKeyRepeat}
            className={isCieStudioOpen ? OPS_BTN_ACTIVE_CLS : OPS_BTN_CLS}
          >
            <Compass className="h-2.5 w-2.5 shrink-0" />
            <span>CIE検品</span>
          </button>
        </div>
      </div>

      {/* Collapsible A/B Compare Drawer */}
      {isCompareOpen && (
        <div
          id={compareDrawerId}
          data-testid="video-scopes-compare-panel"
          className="grid min-w-0 grid-cols-1 gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
        >
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="font-semibold text-[var(--text-primary)]">案A（調整前）</div>
            <div className="font-timecode text-[var(--text-secondary)]">
              {snapshotA
                ? `Avg ${snapshotA.avgIre.toFixed(1)} / Peak ${snapshotA.peakIre.toFixed(0)} / 肌${snapshotA.skinToneAlignment}%`
                : "未記録（「A記録」で保存）"}
            </div>
          </div>
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="font-semibold text-[var(--text-primary)]">案B（調整後）</div>
            <div className="font-timecode text-[var(--text-secondary)]">
              {snapshotB
                ? `Avg ${snapshotB.avgIre.toFixed(1)} / Peak ${snapshotB.peakIre.toFixed(0)} / 肌${snapshotB.skinToneAlignment}%`
                : "未記録（「B記録」で保存）"}
            </div>
          </div>
          <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="font-semibold text-[var(--text-primary)]">差分（A → B）</div>
            <div className="font-timecode text-[var(--text-secondary)]">
              {abDiff
                ? `Avg ${abDiff.avgIreDelta >= 0 ? "+" : ""}${abDiff.avgIreDelta.toFixed(1)} / Peak ${abDiff.peakIreDelta >= 0 ? "+" : ""}${abDiff.peakIreDelta.toFixed(1)} / 肌${abDiff.skinAlignmentDelta >= 0 ? "+" : ""}${abDiff.skinAlignmentDelta}% / 設定差${abDiff.settingsDiffCount}`
                : "案A・B両方の記録で差分を表示します。"}
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Monitoring Presets Drawer */}
      {isPresetsOpen && (
        <div
          id={presetsDrawerId}
          data-testid="video-scopes-presets-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
        >
          <div className="flex flex-col gap-1">
            <input
              id={presetNameId}
              data-testid="scopes-preset-name-input"
              type="text"
              aria-label="監視基準名"
              aria-invalid={presetNameInvalid}
              aria-describedby={presetFeedback ? presetFeedbackId : undefined}
              value={presetNameDraft}
              onChange={(e) => {
                setPresetNameDraft(e.target.value);
                if (presetNameInvalid) setPresetNameInvalid(false);
              }}
              onKeyDown={(e) => handleTextInputKeyDown(e)}
              placeholder="基準名（例：人物CM検品）"
              className={`h-[22px] w-full rounded-[2px] border bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                presetNameInvalid
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            <div className="flex items-center gap-1">
              <input
                id={presetMemoId}
                data-testid="scopes-preset-memo-input"
                type="text"
                aria-label="用途メモ"
                aria-invalid={presetMemoInvalid}
                aria-describedby={presetFeedback ? presetFeedbackId : undefined}
                value={presetMemoDraft}
                onChange={(e) => {
                  setPresetMemoDraft(e.target.value);
                  if (presetMemoInvalid) setPresetMemoInvalid(false);
                }}
                onKeyDown={(e) => handleTextInputKeyDown(e)}
                placeholder="用途メモ（任意）"
                className={`h-[22px] min-w-0 flex-1 rounded-[2px] border bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                  presetMemoInvalid
                    ? "border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                }`}
              />
              <button
                type="button"
                data-testid="scopes-preset-save-btn"
                onClick={handleSavePreset}
                onKeyDown={guardButtonKeyRepeat}
                className={OPS_BTN_ACTIVE_CLS}
              >
                <Bookmark className="h-2.5 w-2.5 shrink-0" />
                <span>保存</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search className="pointer-events-none absolute left-1.5 h-2.5 w-2.5 text-[var(--text-secondary)]" />
              <input
                id={presetSearchId}
                data-testid="scopes-preset-search-input"
                type="text"
                aria-label="監視基準検索"
                value={presetSearch}
                onChange={(e) => setPresetSearch(e.target.value)}
                onKeyDown={(e) => handleTextInputKeyDown(e)}
                placeholder="名前・メモ検索"
                className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-5 pr-5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              {presetSearch && (
                <button
                  type="button"
                  aria-label="監視基準検索をクリア"
                  data-testid="scopes-preset-search-clear-btn"
                  onClick={() => setPresetSearch("")}
                  onKeyDown={guardButtonKeyRepeat}
                  className="absolute right-1 inline-flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              )}
            </div>
            <span
              data-testid="scopes-preset-count"
              className="shrink-0 whitespace-nowrap font-timecode text-[var(--text-secondary)]"
            >
              {visiblePresets.length}/{presets.length}
            </span>
          </div>

          {presetFeedback && (
            <div
              id={presetFeedbackId}
              role={presetFeedback.isError ? "alert" : "status"}
              aria-live={presetFeedback.isError ? "assertive" : "polite"}
              data-testid="scopes-preset-feedback"
              className={`min-w-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] ${
                presetFeedback.isError
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {presetFeedback.text}
            </div>
          )}

          <div className="max-h-[190px] space-y-1 overflow-y-auto">
            {(() => {
              const seen = new Map<string, number>();
              return visiblePresets.map((preset) => {
                const occ = seen.get(preset.id) ?? 0;
                seen.set(preset.id, occ + 1);
                return (
                  <div
                    key={`${preset.id}::${occ}`}
                    data-testid="scopes-preset-card"
                    data-preset-favorite={preset.favorite ? "true" : "false"}
                    data-preset-builtin={preset.builtIn ? "true" : "false"}
                    className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-semibold text-[var(--text-primary)]">
                        {preset.favorite ? "★ " : ""}
                        {preset.name}
                      </span>
                      {preset.builtIn && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-[1px] text-[10px] text-[var(--text-secondary)]">
                          既定
                        </span>
                      )}
                    </div>
                    {preset.memo && (
                      <div className="truncate text-[var(--text-secondary)]">{preset.memo}</div>
                    )}
                    <div className="font-timecode text-[var(--text-secondary)]">
                      {formatScopeSettingsSummary(preset.settings)}
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => handleToggleFavorite(preset.id)}
                        onKeyDown={guardButtonKeyRepeat}
                        className={OPS_BTN_CLS}
                      >
                        <Star className="h-2.5 w-2.5 shrink-0" />
                        <span>{preset.favorite ? "解除" : "固定"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyPreset(preset)}
                        onKeyDown={guardButtonKeyRepeat}
                        className={OPS_BTN_ACTIVE_CLS}
                      >
                        <span>適用</span>
                      </button>
                      <button
                        type="button"
                        disabled={preset.builtIn}
                        title={preset.builtIn ? "既定基準は削除できません" : "この基準を削除"}
                        onClick={() => handleDeletePreset(preset.id)}
                        onKeyDown={guardButtonKeyRepeat}
                        className={OPS_BTN_CLS}
                      >
                        <Trash2 className="h-2.5 w-2.5 shrink-0" />
                        <span>削除</span>
                      </button>
                    </div>
                  </div>
                );
              });
            })()}
            {visiblePresets.length === 0 && (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-2 text-center text-[var(--text-secondary)]">
                該当する監視基準がありません。
              </div>
            )}
          </div>
        </div>
      )}

      {/* Collapsible 3-Format Share & Safe JSON Import Drawer */}
      {isShareOpen && (
        <div
          id={shareDrawerId}
          data-testid="video-scopes-share-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  ["markdown", "MD"],
                  ["csv", "CSV"],
                  ["json", "JSON"],
                ] as const
              ).map(([fmt, label]) => (
                <button
                  key={fmt}
                  type="button"
                  data-testid={`scopes-share-fmt-${fmt}`}
                  aria-pressed={exportFormat === fmt}
                  onClick={() => handleGenerateExport(fmt, false)}
                  onKeyDown={guardButtonKeyRepeat}
                  className={`h-[18px] whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium ${
                    exportFormat === fmt
                      ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <label
              htmlFor={sharePolicyId}
              className="inline-flex items-center gap-1 whitespace-nowrap text-[var(--text-secondary)]"
            >
              <span>重複時の扱い</span>
              <select
                id={sharePolicyId}
                data-testid="scopes-import-policy-select"
                value={importPolicy}
                onChange={(e) => setImportPolicy(e.target.value as ScopeImportPolicy)}
                className="h-[20px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名保存</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="scopes-share-export-btn"
              onClick={() => handleGenerateExport(exportFormat, true)}
              onKeyDown={guardButtonKeyRepeat}
              className={OPS_BTN_CLS}
            >
              <Download className="h-2.5 w-2.5 shrink-0" />
              <span>書出</span>
            </button>
            <button
              type="button"
              data-testid="scopes-share-copy-btn"
              onClick={() => void handleCopyShare()}
              onKeyDown={guardButtonKeyRepeat}
              className={OPS_BTN_CLS}
            >
              <Copy className="h-2.5 w-2.5 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              data-testid="scopes-share-import-btn"
              onClick={handleImportJson}
              onKeyDown={guardButtonKeyRepeat}
              className={OPS_BTN_ACTIVE_CLS}
            >
              <Upload className="h-2.5 w-2.5 shrink-0" />
              <span>読込</span>
            </button>
          </div>

          <textarea
            id={shareTextareaId}
            data-testid="scopes-share-textarea"
            aria-label="検品表・JSON 共有パック"
            aria-invalid={shareInvalid}
            aria-describedby={shareFeedback ? shareFeedbackId : undefined}
            rows={4}
            value={shareText}
            onChange={(e) => {
              setShareText(e.target.value);
              if (shareInvalid) setShareInvalid(false);
            }}
            onKeyDown={(e) => handleTextInputKeyDown(e)}
            placeholder="検品表・JSON 共有パックのプレビューまたは貼付"
            className={`w-full rounded-[2px] border bg-[var(--bg-surface)] px-1.5 py-1 font-timecode text-[10px] text-[var(--text-primary)] focus:outline-none ${
              shareInvalid
                ? "border-[var(--btn-danger-border)]"
                : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
            }`}
          />

          {shareFeedback && (
            <div
              id={shareFeedbackId}
              role={shareFeedback.isError ? "alert" : "status"}
              aria-live={shareFeedback.isError ? "assertive" : "polite"}
              data-testid="scopes-share-feedback"
              className={`min-w-0 break-words rounded-[2px] border px-1.5 py-1 text-[10px] ${
                shareFeedback.isError
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {shareFeedback.text}
            </div>
          )}
        </div>
      )}

      {/* 計器ビューポート */}
      {activeMode === "quad" && (
        <div
          data-testid="scope-quad-grid"
          className={`grid gap-2 ${compact ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2"}`}
        >
          <LumaWaveformSvg
            waveform={waveform}
            gain={displayGain}
            showSafeGuides={showSafeGuides}
            expanded={false}
          />
          <RgbParadeSvg
            parade={parade}
            gain={displayGain}
            showSafeGuides={showSafeGuides}
            expanded={false}
          />
          <VectorscopeSvg
            vectorscope={vectorscope}
            gain={displayGain}
            showSkinToneLine={showSkinToneLine}
            expanded={false}
          />
          <ScopeHistogramQuadCard histogram={histogram} waveform={waveform} parade={parade} />
        </div>
      )}

      {activeMode === "waveform" && (
        <LumaWaveformSvg
          waveform={waveform}
          gain={displayGain}
          showSafeGuides={showSafeGuides}
          expanded={true}
        />
      )}

      {activeMode === "parade" && (
        <RgbParadeSvg
          parade={parade}
          gain={displayGain}
          showSafeGuides={showSafeGuides}
          expanded={true}
        />
      )}

      {activeMode === "vectorscope" && (
        <VectorscopeSvg
          vectorscope={vectorscope}
          gain={displayGain}
          showSkinToneLine={showSkinToneLine}
          expanded={true}
        />
      )}

      {isCieStudioOpen && (
        <div id={cieStudioDrawerId} className="min-w-0 max-w-full">
          <CieFalseColorScopePanel
            frame={frame}
            colorGrade={colorGrade}
            targetLabel={targetLabel}
            projectId={projectId}
            compact={compact}
            onClose={handleCloseCieStudio}
          />
        </div>
      )}

      {/* 数値テレメトリバー（Avg IRE / Peak / Shadow / Clipping 警告 / Skin-Tone Alignment） */}
      <footer
        data-testid="scope-telemetry-bar"
        className={`grid gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px] ${
          compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-5"
        }`}
      >
        <div data-testid="telemetry-avg-ire" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-secondary)]">
            Avg IRE
          </span>
          <span className="font-timecode text-[11px] font-semibold text-[var(--text-primary)]">
            {waveform.avgIre.toFixed(1)} IRE
          </span>
        </div>

        <div data-testid="telemetry-peak-ire" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-secondary)]">
            Peak
          </span>
          <span
            className={`font-timecode text-[11px] font-semibold ${
              waveform.highlightClipped
                ? "text-[var(--status-danger)]"
                : "text-[var(--text-primary)]"
            }`}
          >
            {waveform.maxIre.toFixed(1)} IRE
          </span>
        </div>

        <div data-testid="telemetry-shadow-ire" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-secondary)]">
            Shadow
          </span>
          <span
            className={`font-timecode text-[11px] font-semibold ${
              waveform.shadowClipped ? "text-[var(--accent-focus)]" : "text-[var(--text-primary)]"
            }`}
          >
            {waveform.minIre.toFixed(1)} IRE
          </span>
        </div>

        <div data-testid="telemetry-clipping-status" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-secondary)]">
            Clipping
          </span>
          <span
            className={`font-timecode flex items-center gap-1 text-[10px] font-semibold ${
              hasClipping ? "text-[var(--status-danger)]" : "text-[var(--status-ok)]"
            }`}
          >
            {hasClipping ? (
              <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={2} />
            ) : (
              <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={2} />
            )}
            <span className="truncate">{clippingLabel}</span>
          </span>
        </div>

        <div data-testid="telemetry-skin-alignment" className="flex flex-col">
          <span className="text-[10px] uppercase tracking-[0.04em] text-[var(--text-secondary)]">
            Skin-Tone Alignment
          </span>
          <span className={`font-timecode text-[11px] font-semibold ${skinAlignmentTone}`}>
            {vectorscope.skinToneAlignment.toFixed(0)}%{" "}
            <span className="text-[10px] font-normal text-[var(--text-secondary)]">
              (±{vectorscope.skinToneAngularErrorDeg.toFixed(1)}°)
            </span>
          </span>
        </div>
      </footer>
    </section>
  );
}
