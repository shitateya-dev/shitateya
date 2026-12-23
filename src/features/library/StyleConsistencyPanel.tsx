import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  Eye,
  FileText,
  Layers,
  Lock,
  Redo2,
  RotateCcw,
  Search,
  Send,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { BibleVersionDocument } from "../bible/bibleVersionEngine";
import type { ShotCastingDocument } from "../bible/shotCastingEngine";
import type { WorldBibleContext, WorldBibleEntry } from "../bible/worldBibleEngine";
import {
  ADOPTION_VERDICT_META,
  ASPECT_VERDICT_META,
  type AspectVerdict,
  type AssetLicenseStatus,
  buildEvaluationSummaryMarkdown,
  buildExternalHandoffItemsForScene,
  buildSceneStyleReferencePack,
  buildStyleComparisonPreviewUri,
  CONSISTENCY_ASPECT_META,
  CONSISTENCY_ASPECT_ORDER,
  type CompareViewMode,
  type ConsistencyAspectKey,
  EXTERNAL_DESTINATION_META,
  type ExternalDestinationId,
  evaluateConsistencyBenchmark,
  evaluateExternalHandoffPreflight,
  getSelectedCandidate,
  LICENSE_STATUS_META,
  resolveSceneTargetWithBibleAndCasting,
  SCENE_CATEGORY_META,
  type SceneConsistencyCategory,
  type SceneStyleTarget,
  type StyleConsistencyDocument,
} from "./styleConsistencyEngine";
import {
  applyStyleConsistencyImport,
  cloneStyleDocument,
  exportStyleConsistencyCsv,
  exportStyleConsistencyJson,
  exportStyleConsistencyMarkdown,
  filterStyleScenes,
  STYLE_CONSISTENCY_UNDO_LIMIT,
  type StyleImportDuplicatePolicy,
  type StyleSceneFilterStatus,
} from "./styleConsistencyExport";
import {
  getStyleConsistencyState,
  STYLE_CONSISTENCY_STORAGE_KEY,
  type StyleConsistencySectionTab,
  styleConsistencyActions,
  useStyleConsistencyState,
} from "./styleConsistencyStore";

export interface StyleConsistencyPanelProps {
  readonly bibleEntries?: readonly WorldBibleEntry[];
  readonly bibleVersionDoc?: BibleVersionDocument | null;
  readonly castingDoc?: ShotCastingDocument | null;
  readonly bibleContext?: WorldBibleContext | null;
  readonly onCopyText?: (text: string, successMessage: string) => void | Promise<void>;
}

const SECTION_TABS: readonly {
  readonly id: StyleConsistencySectionTab;
  readonly labelJa: string;
}[] = [
  { id: "compare_brief", labelJa: "場面比較・制作指示書" },
  { id: "inspect_consent", labelJa: "4観点チェック・採否＆外部同意" },
  { id: "evaluation", labelJa: "効果測定・採用範囲" },
];

const COMPARE_MODE_OPTIONS: readonly {
  readonly id: CompareViewMode;
  readonly labelJa: string;
}[] = [
  { id: "side_by_side", labelJa: "並置比較" },
  { id: "split_wipe", labelJa: "スプリット比較" },
  { id: "diff_inspect", labelJa: "差分確認" },
];

const VERDICT_OPTIONS: readonly AspectVerdict[] = [
  "unreviewed",
  "match",
  "intentional_change",
  "needs_fix",
];

const EVAL_NUMERIC_FIELDS = [
  { key: "baselinePrepMinutes", label: "準備・通常(分)", initial: "40" },
  { key: "assistedPrepMinutes", label: "準備・支援(分)", initial: "14" },
  { key: "baselineReworkMinutes", label: "手直し・通常(分)", initial: "50" },
  { key: "assistedReworkMinutes", label: "手直し・支援(分)", initial: "18" },
  { key: "baselineMissedIssues", label: "見落とし・通常", initial: "3" },
  { key: "assistedMissedIssues", label: "見落とし・支援", initial: "0" },
  { key: "baselineFalsePositives", label: "誤指摘・通常", initial: "1" },
  { key: "assistedFalsePositives", label: "誤指摘・支援", initial: "1" },
] as const;

type EvalNumericFieldKey = (typeof EVAL_NUMERIC_FIELDS)[number]["key"];

const INITIAL_EVAL_DRAFTS: Record<EvalNumericFieldKey, string> = {
  baselinePrepMinutes: "40",
  assistedPrepMinutes: "14",
  baselineReworkMinutes: "50",
  assistedReworkMinutes: "18",
  baselineMissedIssues: "3",
  assistedMissedIssues: "0",
  baselineFalsePositives: "1",
  assistedFalsePositives: "1",
};

const MAX_SHORT_TEXT_LEN = 120;
const MAX_NOTE_TEXT_LEN = 500;
const MAX_EVAL_INT_VALUE = 1_000_000;
const MAX_JSON_BYTES = 1_048_576;
const MAX_JSON_DEPTH = 64;
const MAX_JSON_NODES = 10_000;
const FORBIDDEN_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const STRICT_NON_NEG_INT_REGEX = /^\d+$/;

// Note: style-consistency-tools-899 forbids any disabled:opacity-* class here.
const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const SELECT_CLASS =
  "rounded-[4px] border border-[var(--select-border)] bg-[var(--select-bg)] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const utf8Encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

function normalizeSearchInput(raw: string): string {
  return raw.replace(/\u3000/g, " ");
}

function normalizeNumericWidth(raw: string): string {
  return raw
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/[＋]/g, "+")
    .replace(/[－ー−]/g, "-")
    .replace(/\u3000/g, " ")
    .trim();
}

function validateSingleLineText(
  raw: string,
  options: { label: string; required: boolean; maxLen: number },
): string | null {
  if (hasControlChar(raw)) {
    return `${options.label}に制御文字は使用できません`;
  }
  const trimmed = raw.replace(/\u3000/g, " ").trim();
  if (options.required && trimmed.length === 0) {
    return `${options.label}を入力してください`;
  }
  if (raw.length > options.maxLen) {
    return `${options.label}は ${options.maxLen} 文字以内で入力してください（現在 ${raw.length} 文字）`;
  }
  return null;
}

function parseEvalNonNegInt(
  raw: string,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (hasControlChar(raw)) {
    return { ok: false, error: `${label}に制御文字は使用できません` };
  }
  const norm = normalizeNumericWidth(raw);
  if (norm.length === 0) {
    return { ok: false, error: `${label}を入力してください` };
  }
  if (!STRICT_NON_NEG_INT_REGEX.test(norm)) {
    return { ok: false, error: `${label}は 0 以上の整数で入力してください` };
  }
  const num = Number(norm);
  if (!Number.isFinite(num) || !Number.isSafeInteger(num) || num < 0) {
    return { ok: false, error: `${label}は有限の 0 以上の整数で入力してください` };
  }
  if (num > MAX_EVAL_INT_VALUE) {
    return {
      ok: false,
      error: `${label}は ${MAX_EVAL_INT_VALUE.toLocaleString("ja-JP")} 以下で入力してください`,
    };
  }
  return { ok: true, value: num };
}

function inspectStyleJsonSafety(
  rawText: string,
): { ok: true; cleanText: string; warnings: string[] } | { ok: false; error: string } {
  const withoutBom = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  if (withoutBom.trim().length === 0) {
    return { ok: false, error: "取り込む JSON データを入力してください。" };
  }
  const byteLen = utf8ByteLength(rawText);
  if (byteLen > MAX_JSON_BYTES) {
    return { ok: false, error: `JSON データが上限（1 MiB）を超えています（${byteLen} バイト）。` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutBom);
  } catch {
    return { ok: false, error: "JSON の形式が正しくありません。" };
  }

  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    visited += 1;
    if (visited > MAX_JSON_NODES) {
      return { ok: false, error: `JSON の要素数が上限（${MAX_JSON_NODES} 件）を超えています。` };
    }
    if (current.depth > MAX_JSON_DEPTH) {
      return { ok: false, error: `JSON の入れ子が深すぎます（上限 ${MAX_JSON_DEPTH} 階層）。` };
    }
    const { value, depth } = current;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return { ok: false, error: "JSON 内に非有限の数値（Infinity / NaN）が含まれています。" };
      }
      continue;
    }
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1 });
      }
      continue;
    }
    const keys = Object.keys(value as Record<string, unknown>);
    for (const key of keys) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        return { ok: false, error: `許可されていないキー「${key}」が含まれています。` };
      }
      if (hasControlChar(key)) {
        return { ok: false, error: "JSON オブジェクトのキーに制御文字が含まれています。" };
      }
      stack.push({ value: (value as Record<string, unknown>)[key], depth: depth + 1 });
    }
  }

  const warnings: string[] = [];
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const root = parsed as Record<string, unknown>;
    if (Array.isArray(root.scenes)) {
      const seenTitles = new Map<string, number>();
      const seenIds = new Map<string, number>();
      for (const item of root.scenes) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.sceneTitle === "string") {
          const norm = rec.sceneTitle.trim().toLowerCase();
          if (norm) {
            const count = (seenTitles.get(norm) ?? 0) + 1;
            seenTitles.set(norm, count);
            if (count === 2) {
              warnings.push(`重複場面名「${rec.sceneTitle.trim()}」を検出しました`);
            }
          }
        }
        if (typeof rec.id === "string") {
          const normId = rec.id.trim().toLowerCase();
          if (normId) {
            const count = (seenIds.get(normId) ?? 0) + 1;
            seenIds.set(normId, count);
            if (count === 2) {
              warnings.push(`重複ID「${rec.id.trim()}」を検出しました`);
            }
          }
        }
      }
    }
    if (Array.isArray(root.evaluationRecords)) {
      const seenEvals = new Map<string, number>();
      const seenIds = new Map<string, number>();
      for (const item of root.evaluationRecords) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.sceneTitle === "string") {
          const trimmedTitle = rec.sceneTitle.trim();
          if (trimmedTitle) {
            const cat = typeof rec.category === "string" ? rec.category.trim().toLowerCase() : "";
            const norm = `${cat}|${trimmedTitle.toLowerCase()}`;
            const count = (seenEvals.get(norm) ?? 0) + 1;
            seenEvals.set(norm, count);
            if (count === 2) {
              warnings.push(`重複評価記録「${trimmedTitle}」を検出しました`);
            }
          }
        }
        if (typeof rec.id === "string") {
          const normId = rec.id.trim().toLowerCase();
          if (normId) {
            const count = (seenIds.get(normId) ?? 0) + 1;
            seenIds.set(normId, count);
            if (count === 2) {
              warnings.push(`重複評価ID「${rec.id.trim()}」を検出しました`);
            }
          }
        }
      }
    }
  }

  return { ok: true, cleanText: withoutBom, warnings };
}

function persistStyleDocumentChecked(
  doc: StyleConsistencyDocument,
): { ok: true } | { ok: false; error: string } {
  let storage: Storage | null = null;
  try {
    storage =
      typeof globalThis !== "undefined"
        ? ((globalThis as { localStorage?: Storage }).localStorage ?? null)
        : null;
  } catch {
    return {
      ok: false,
      error: "保存領域へアクセスできないため、直前の状態へ戻しました。",
    };
  }
  if (!storage) return { ok: true };
  try {
    storage.setItem(STYLE_CONSISTENCY_STORAGE_KEY, JSON.stringify(doc));
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: "ブラウザ保存領域への書き込みに失敗したため、直前の状態へ戻しました。",
    };
  }
}

function createUniqueKeyMaker(): (base: string) => string {
  const counts = new Map<string, number>();
  return (base: string) => {
    const count = (counts.get(base) ?? 0) + 1;
    counts.set(base, count);
    return count === 1 ? base : `${base}__dup_${count}`;
  };
}

function isSelectTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.tagName === "SELECT";
}

function guardInteractiveKeyDown(e: ReactKeyboardEvent<HTMLElement>): void {
  if (isImeComposingKeyEvent(e)) {
    if (e.key === "Enter" || e.key === "Escape" || e.key === "Delete" || e.key === "Backspace") {
      e.stopPropagation();
    }
    return;
  }
  if (e.repeat && (e.key === "Enter" || e.key === " " || e.key === "Escape")) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return `${fallback}（${err.message.trim()}）`;
  }
  return fallback;
}

function toneBadgeClass(
  tone: "neutral" | "emerald" | "amber" | "danger" | "blue" | "purple",
): string {
  switch (tone) {
    case "emerald":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "amber":
      return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
    case "danger":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
    case "blue":
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
    case "purple":
      return "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]";
  }
}

function licenseTone(status: AssetLicenseStatus): "emerald" | "amber" | "danger" {
  if (status === "licensed") return "emerald";
  if (status === "restricted") return "amber";
  return "danger";
}

function adoptionStatusBadge(scene: SceneStyleTarget): {
  readonly labelJa: string;
  readonly tone: "neutral" | "emerald" | "amber";
} {
  if (scene.adoptionState.status === "adopted") {
    return { labelJa: "採用済み", tone: "emerald" };
  }
  if (scene.adoptionState.status === "rolled_back") {
    return { labelJa: "取消済み", tone: "amber" };
  }
  return { labelJa: "未採用", tone: "neutral" };
}

function formatDeltaSign(value: number, unit: string): string {
  if (value === 0) return `±0${unit}`;
  return `${value > 0 ? "+" : ""}${value}${unit}`;
}

interface PanelHistorySnapshot {
  readonly document: StyleConsistencyDocument;
  readonly selectedSceneKey: string;
  readonly activeSection: StyleConsistencySectionTab;
  readonly compareMode: CompareViewMode;
  readonly splitPercent: number;
  readonly selectedDestinationId: ExternalDestinationId;
  readonly includedExtraItemIds: readonly string[];
  readonly consentAgreed: boolean;
}

export function StyleConsistencyPanel({
  bibleEntries = [],
  bibleVersionDoc = null,
  castingDoc = null,
  bibleContext = null,
  onCopyText,
}: StyleConsistencyPanelProps) {
  const uid = useId();
  const idFor = (name: string) => `${uid}-${name}`;

  const state = useStyleConsistencyState();
  const [adoptionReasonInput, setAdoptionReasonInput] = useState("");
  const [adoptionReasonError, setAdoptionReasonError] = useState<string | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);

  // Per-scene/aspect note drafts and errors
  const [aspectNoteDrafts, setAspectNoteDrafts] = useState<Record<string, string>>({});
  const [aspectNoteErrors, setAspectNoteErrors] = useState<Record<string, string>>({});

  // Scene search/status filter, dedicated Undo/Redo & 3-format export/share drawer
  const [sceneSearchQuery, setSceneSearchQuery] = useState("");
  const [sceneSearchError, setSceneSearchError] = useState<string | null>(null);
  const [sceneStatusFilter, setSceneStatusFilter] = useState<StyleSceneFilterStatus>("all");
  const [undoStack, setUndoStack] = useState<PanelHistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<PanelHistorySnapshot[]>([]);
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeText, setExchangeText] = useState("");
  const [exchangeError, setExchangeError] = useState<string | null>(null);
  const [duplicatePolicy, setDuplicatePolicy] = useState<StyleImportDuplicatePolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  // Evaluation form local state (raw string drafts for numeric inputs)
  const [evalCategory, setEvalCategory] = useState<SceneConsistencyCategory>("character_flashback");
  const [evalSceneTitle, setEvalSceneTitle] = useState("回想場面（追加検証カット）");
  const [evalSceneTitleError, setEvalSceneTitleError] = useState<string | null>(null);
  const [evalSubjectName, setEvalSubjectName] = useState("主人公 アオイ");
  const [evalSubjectNameError, setEvalSubjectNameError] = useState<string | null>(null);
  const [evalAssetTitle, setEvalAssetTitle] = useState("アオイ 回想用基準シート（承認済み）");
  const [evalAssetTitleError, setEvalAssetTitleError] = useState<string | null>(null);
  const [evalTextLastValid, setEvalTextLastValid] = useState({
    sceneTitle: "回想場面（追加検証カット）",
    subjectName: "主人公 アオイ",
    assetTitle: "アオイ 回想用基準シート（承認済み）",
  });
  const [evalLicenseStatus, setEvalLicenseStatus] = useState<AssetLicenseStatus>("licensed");
  const [evalNumericDrafts, setEvalNumericDrafts] =
    useState<Record<EvalNumericFieldKey, string>>(INITIAL_EVAL_DRAFTS);
  const [evalNumericLastValid, setEvalNumericLastValid] =
    useState<Record<EvalNumericFieldKey, string>>(INITIAL_EVAL_DRAFTS);
  const [evalNumericErrors, setEvalNumericErrors] = useState<
    Partial<Record<EvalNumericFieldKey, string>>
  >({});

  // Refs for operation locks, StrictMode-safe history identity tracking, timers, unmount
  const opLocksRef = useRef<Set<string>>(new Set());
  const selfDocsRef = useRef<WeakSet<StyleConsistencyDocument>>(new WeakSet());
  const prevDocRef = useRef<StyleConsistencyDocument>(state.document);
  const lastNoteHistoryKeyRef = useRef<string | null>(null);
  const copyGenRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipBlurResetRef = useRef<Set<string>>(new Set());
  const prevSceneKeyRef = useRef(state.selectedSceneKey);
  const prevSectionRef = useRef(state.activeSection);
  const panelRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copyGenRef.current += 1;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  // StrictMode-safe external update detector: clears history only for external document replacements.
  useEffect(() => {
    if (prevDocRef.current !== state.document) {
      const nextDoc = state.document;
      prevDocRef.current = nextDoc;
      if (!selfDocsRef.current.has(nextDoc)) {
        setUndoStack([]);
        setRedoStack([]);
        lastNoteHistoryKeyRef.current = null;
      }
    }
  }, [state.document]);

  // Reset scene-scoped drafts/errors/copy timer on selectedSceneKey change; preserve document-scoped drafts.
  useEffect(() => {
    if (prevSceneKeyRef.current === state.selectedSceneKey) return;
    prevSceneKeyRef.current = state.selectedSceneKey;
    copyGenRef.current += 1;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopiedReport(false);
    skipBlurResetRef.current.clear();
    lastNoteHistoryKeyRef.current = null;
    setAdoptionReasonInput("");
    setAdoptionReasonError(null);
    setAspectNoteDrafts({});
    setAspectNoteErrors({});
  }, [state.selectedSceneKey]);

  // Reset scene-scoped drafts on tab switch so uncommitted invalid drafts never leak.
  useEffect(() => {
    if (prevSectionRef.current === state.activeSection) return;
    prevSectionRef.current = state.activeSection;
    lastNoteHistoryKeyRef.current = null;
    setAspectNoteDrafts({});
    setAspectNoteErrors({});
    setAdoptionReasonError(null);
  }, [state.activeSection]);

  const markSelfDoc = (doc: StyleConsistencyDocument) => {
    selfDocsRef.current.add(doc);
  };

  const runLocked = (op: string, targetId: string, fn: () => void): boolean => {
    const lockKey = `${op}::${targetId}`;
    if (opLocksRef.current.has(lockKey)) return false;
    opLocksRef.current.add(lockKey);
    let threw = false;
    try {
      fn();
    } catch (err) {
      threw = true;
      opLocksRef.current.delete(lockKey);
      throw err;
    } finally {
      if (!threw) {
        queueMicrotask(() => {
          opLocksRef.current.delete(lockKey);
        });
      }
    }
    return true;
  };

  const captureSnapshot = (source = getStyleConsistencyState()): PanelHistorySnapshot => ({
    document: cloneStyleDocument(source.document),
    selectedSceneKey: source.selectedSceneKey,
    activeSection: source.activeSection,
    compareMode: source.compareMode,
    splitPercent: source.splitPercent,
    selectedDestinationId: source.selectedDestinationId,
    includedExtraItemIds: [...source.includedExtraItemIds],
    consentAgreed: source.consentAgreed,
  });

  const applySnapshot = (
    snap: PanelHistorySnapshot,
    banner?: { readonly tone: "success" | "info" | "warning" | "danger"; readonly message: string },
  ) => {
    const cloned = cloneStyleDocument(snap.document);
    markSelfDoc(cloned);
    styleConsistencyActions.resetStore(cloned);
    styleConsistencyActions.setActiveSection(snap.activeSection);
    styleConsistencyActions.selectScene(snap.selectedSceneKey);
    styleConsistencyActions.setCompareMode(snap.compareMode);
    styleConsistencyActions.setSplitPercent(snap.splitPercent);
    styleConsistencyActions.setDestination(snap.selectedDestinationId);
    // Restore included extra items exactly
    const currentExtras = getStyleConsistencyState().includedExtraItemIds;
    for (const id of currentExtras) {
      if (!snap.includedExtraItemIds.includes(id)) {
        styleConsistencyActions.toggleExtraExternalItem(id);
      }
    }
    for (const id of snap.includedExtraItemIds) {
      if (!getStyleConsistencyState().includedExtraItemIds.includes(id)) {
        styleConsistencyActions.toggleExtraExternalItem(id);
      }
    }
    styleConsistencyActions.setConsentAgreed(snap.consentAgreed);
    if (banner) {
      styleConsistencyActions.setStatusBanner(banner);
    }
  };

  const commitDocumentMutation = (params: {
    readonly execute: () => boolean;
    readonly recordHistory: boolean;
    readonly successNote?: string;
    readonly historyKey?: string;
  }): boolean => {
    const beforeDoc = getStyleConsistencyState().document;
    const beforeSnap = captureSnapshot();
    const shouldPushHistory =
      params.recordHistory &&
      (!params.historyKey || lastNoteHistoryKeyRef.current !== params.historyKey);

    let accepted = false;
    try {
      accepted = params.execute();
    } catch (err) {
      const msg = formatErrorMessage(err, "操作に失敗したため直前の状態へ戻しました");
      applySnapshot(beforeSnap, { tone: "danger", message: msg });
      if (exchangeOpen) setExchangeFeedback({ kind: "error", text: msg });
      return false;
    }

    if (!accepted) {
      // Rejected action: never push undo snapshot or clear redo stack.
      return false;
    }

    const afterState = getStyleConsistencyState();
    const docChanged = afterState.document !== beforeDoc;
    const persisted = persistStyleDocumentChecked(afterState.document);
    if (!persisted.ok) {
      applySnapshot(beforeSnap, { tone: "danger", message: persisted.error });
      if (exchangeOpen) setExchangeFeedback({ kind: "error", text: persisted.error });
      return false;
    }

    markSelfDoc(afterState.document);
    if (shouldPushHistory && docChanged) {
      lastNoteHistoryKeyRef.current = params.historyKey ?? null;
      setUndoStack((prev) => [...prev.slice(-(STYLE_CONSISTENCY_UNDO_LIMIT - 1)), beforeSnap]);
      setRedoStack([]);
    }
    if (params.successNote && exchangeOpen) {
      setExchangeFeedback({ kind: "ok", text: params.successNote });
    }
    return true;
  };

  const handleUndo = () => {
    runLocked("undo", "style", () => {
      if (undoStack.length === 0) return;
      const target = undoStack[undoStack.length - 1];
      const current = captureSnapshot();
      const persisted = persistStyleDocumentChecked(target.document);
      if (!persisted.ok) {
        styleConsistencyActions.setStatusBanner({ tone: "danger", message: persisted.error });
        setExchangeFeedback({ kind: "error", text: persisted.error });
        return;
      }
      lastNoteHistoryKeyRef.current = null;
      setAspectNoteDrafts({});
      setAspectNoteErrors({});
      setUndoStack((prev) => prev.slice(0, -1));
      setRedoStack((prev) => [...prev.slice(-(STYLE_CONSISTENCY_UNDO_LIMIT - 1)), current]);
      applySnapshot(target, { tone: "info", message: "直前の検品・採否操作を元に戻しました。" });
      if (exchangeOpen) {
        setExchangeFeedback({ kind: "ok", text: "直前の検品・採否操作を元に戻しました。" });
      }
    });
  };

  const handleRedo = () => {
    runLocked("redo", "style", () => {
      if (redoStack.length === 0) return;
      const target = redoStack[redoStack.length - 1];
      const current = captureSnapshot();
      const persisted = persistStyleDocumentChecked(target.document);
      if (!persisted.ok) {
        styleConsistencyActions.setStatusBanner({ tone: "danger", message: persisted.error });
        if (exchangeOpen) setExchangeFeedback({ kind: "error", text: persisted.error });
        return;
      }
      lastNoteHistoryKeyRef.current = null;
      setAspectNoteDrafts({});
      setAspectNoteErrors({});
      setRedoStack((prev) => prev.slice(0, -1));
      setUndoStack((prev) => [...prev.slice(-(STYLE_CONSISTENCY_UNDO_LIMIT - 1)), current]);
      applySnapshot(target, {
        tone: "info",
        message: "取り消した検品・採否操作をやり直しました。",
      });
      if (exchangeOpen) {
        setExchangeFeedback({ kind: "ok", text: "取り消した検品・採否操作をやり直しました。" });
      }
    });
  };

  // LIFO Escape stack: only count visible exchange feedback so hidden state never swallows Escape.
  const hasVisibleExchangeFeedback = Boolean(exchangeOpen && exchangeFeedback);
  const hasOpenLayer = Boolean(hasVisibleExchangeFeedback || state.statusBanner || exchangeOpen);
  const dismissTopLayerRef = useRef<() => boolean>(() => false);
  dismissTopLayerRef.current = () => {
    if (exchangeOpen && exchangeFeedback) {
      setExchangeFeedback(null);
      return true;
    }
    if (state.statusBanner) {
      styleConsistencyActions.clearStatusBanner();
      return true;
    }
    if (exchangeOpen) {
      setExchangeOpen(false);
      setExchangeFeedback(null);
      return true;
    }
    return false;
  };

  const revertActiveDraftRef = useRef<() => boolean>(() => false);
  revertActiveDraftRef.current = () => {
    if (typeof document === "undefined") return false;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    if (panelRef.current && !panelRef.current.contains(active)) return false;
    const testId = active.getAttribute("data-testid") ?? "";
    const ariaLabel = active.getAttribute("aria-label") ?? "";
    if (
      testId === "style-scene-search-input" &&
      (sceneSearchQuery.length > 0 || sceneSearchError)
    ) {
      setSceneSearchQuery("");
      setSceneSearchError(null);
      return true;
    }
    if (testId === "style-exchange-textarea" && (exchangeText.length > 0 || exchangeError)) {
      setExchangeText("");
      setExchangeError(null);
      return true;
    }
    if (
      testId === "style-adoption-reason-input" &&
      (adoptionReasonInput.length > 0 || adoptionReasonError)
    ) {
      setAdoptionReasonInput("");
      setAdoptionReasonError(null);
      return true;
    }
    if (testId.startsWith("style-aspect-note-")) {
      const aspectKey = testId.slice("style-aspect-note-".length) as ConsistencyAspectKey;
      const draftKey = `${activeScene.sceneKey}::${aspectKey}`;
      if (draftKey in aspectNoteDrafts || draftKey in aspectNoteErrors) {
        skipBlurResetRef.current.add(draftKey);
        revertAspectNoteDraft(aspectKey);
        return true;
      }
    }
    if (testId.startsWith("style-eval-input-")) {
      const fieldKey = testId.slice("style-eval-input-".length) as EvalNumericFieldKey;
      if (
        fieldKey in evalNumericDrafts &&
        (evalNumericDrafts[fieldKey] !== evalNumericLastValid[fieldKey] ||
          evalNumericErrors[fieldKey])
      ) {
        setEvalNumericDrafts((prev) => ({
          ...prev,
          [fieldKey]: evalNumericLastValid[fieldKey],
        }));
        setEvalNumericErrors((prev) => {
          if (!(fieldKey in prev)) return prev;
          const next = { ...prev };
          delete next[fieldKey];
          return next;
        });
        return true;
      }
    }
    if (
      ariaLabel === "場面名" &&
      (evalSceneTitle !== evalTextLastValid.sceneTitle || evalSceneTitleError)
    ) {
      setEvalSceneTitle(evalTextLastValid.sceneTitle);
      setEvalSceneTitleError(null);
      return true;
    }
    if (
      ariaLabel === "使用見本名" &&
      (evalAssetTitle !== evalTextLastValid.assetTitle || evalAssetTitleError)
    ) {
      setEvalAssetTitle(evalTextLastValid.assetTitle);
      setEvalAssetTitleError(null);
      return true;
    }
    if (
      ariaLabel === "対象人物または商品名" &&
      (evalSubjectName !== evalTextLastValid.subjectName || evalSubjectNameError)
    ) {
      setEvalSubjectName(evalTextLastValid.subjectName);
      setEvalSubjectNameError(null);
      return true;
    }
    return false;
  };

  useEffect(() => {
    if (!hasOpenLayer) return;
    return registerModalEscapeHandler(() => {
      const activeEvent =
        typeof window !== "undefined"
          ? (window as { event?: { repeat?: boolean } }).event
          : undefined;
      if (activeEvent?.repeat) return;
      if (typeof document !== "undefined" && isSelectTarget(document.activeElement)) return;
      if (revertActiveDraftRef.current()) return;
      dismissTopLayerRef.current();
    });
  }, [hasOpenLayer]);

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isImeComposingKeyEvent(e)) {
      if (e.key === "Escape") e.stopPropagation();
      return;
    }
    if (e.key !== "Escape") return;
    if (e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (isSelectTarget(e.target)) return;
    if (!hasOpenLayer) return;
    if (dismissTopLayerRef.current()) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const resolvedScenes = useMemo(
    () =>
      state.document.scenes.map((scene) =>
        resolveSceneTargetWithBibleAndCasting(scene, {
          bibleEntries,
          bibleVersionDoc,
          castingDoc,
          context: bibleContext,
        }),
      ),
    [bibleContext, bibleEntries, bibleVersionDoc, castingDoc, state.document.scenes],
  );

  const activeScene = useMemo(
    () =>
      resolvedScenes.find((scene) => scene.sceneKey === state.selectedSceneKey) ??
      resolvedScenes[0],
    [resolvedScenes, state.selectedSceneKey],
  );

  const activeCandidate = useMemo(() => getSelectedCandidate(activeScene), [activeScene]);

  const referencePack = useMemo(
    () => buildSceneStyleReferencePack(activeScene, activeCandidate),
    [activeCandidate, activeScene],
  );

  const handoffItems = useMemo(
    () =>
      buildExternalHandoffItemsForScene(
        activeScene,
        state.document.extraExternalItems,
        state.includedExtraItemIds,
      ),
    [activeScene, state.document.extraExternalItems, state.includedExtraItemIds],
  );

  const handoffPreflight = useMemo(
    () => evaluateExternalHandoffPreflight(state.selectedDestinationId, handoffItems),
    [handoffItems, state.selectedDestinationId],
  );

  const benchmarkSummary = useMemo(
    () => evaluateConsistencyBenchmark(state.document.evaluationRecords),
    [state.document.evaluationRecords],
  );

  const refImageUri = useMemo(
    () => buildStyleComparisonPreviewUri(activeScene.referenceAsset.previewVariant),
    [activeScene.referenceAsset.previewVariant],
  );
  const candImageUri = useMemo(
    () => buildStyleComparisonPreviewUri(activeCandidate.previewVariant),
    [activeCandidate.previewVariant],
  );

  const runCopySafe = (
    text: string,
    successMessage: string,
    options: { showCopiedBadge: boolean; failurePrefix: string },
  ) => {
    copyGenRef.current += 1;
    const gen = copyGenRef.current;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (options.showCopiedBadge) setCopiedReport(false);

    const onSuccess = () => {
      if (!mountedRef.current || copyGenRef.current !== gen) return;
      if (options.showCopiedBadge) {
        setCopiedReport(true);
        copyTimerRef.current = setTimeout(() => {
          if (!mountedRef.current || copyGenRef.current !== gen) return;
          setCopiedReport(false);
          copyTimerRef.current = null;
        }, 2000);
      }
      setExchangeFeedback({ kind: "ok", text: successMessage });
    };

    const onFail = (err?: unknown) => {
      if (!mountedRef.current || copyGenRef.current !== gen) return;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      setCopiedReport(false);
      const msg = formatErrorMessage(err, options.failurePrefix);
      styleConsistencyActions.setStatusBanner({ tone: "danger", message: msg });
      setExchangeFeedback({ kind: "error", text: msg });
    };

    if (onCopyText) {
      try {
        const res = onCopyText(text, successMessage);
        if (res && typeof (res as Promise<void>).then === "function") {
          void (res as Promise<void>).then(onSuccess, onFail);
        } else {
          onSuccess();
        }
      } catch (err) {
        onFail(err);
      }
      return;
    }

    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== "function") {
      onFail(new Error("この環境ではクリップボード操作に対応していません"));
      return;
    }
    try {
      void Promise.resolve(clipboard.writeText(text)).then(onSuccess, onFail);
    } catch (err) {
      onFail(err);
    }
  };

  const handleExecuteHandoff = () => {
    runLocked("executeHandoff", activeScene.sceneKey, () => {
      let exportedPack: string | null = null;
      let handoffMessage = "";
      const ok = commitDocumentMutation({
        recordHistory: true,
        execute: () => {
          const result = styleConsistencyActions.executeExternalHandoff({
            sceneKey: activeScene.sceneKey,
            destinationId: state.selectedDestinationId,
            items: handoffItems,
            agreedByUser: state.consentAgreed,
          });
          if (result.ok) {
            exportedPack = result.exportedPackMarkdown ?? null;
            handoffMessage = result.messageJa;
          }
          return result.ok;
        },
      });
      if (ok && exportedPack) {
        // Record stays committed even if copy fails; show alert warning for copy failure.
        runCopySafe(exportedPack, handoffMessage, {
          showCopiedBadge: false,
          failurePrefix: "送信記録は保存しましたがコピーに失敗しました",
        });
      }
    });
  };

  const handleCopyEvaluationReport = () => {
    runLocked("copyEvalReport", "evaluation", () => {
      const md = buildEvaluationSummaryMarkdown(benchmarkSummary);
      runCopySafe(md, "比較評価・採用範囲判定レポートをコピーしました", {
        showCopiedBadge: true,
        failurePrefix: "評価レポートのコピーに失敗しました",
      });
    });
  };

  const filteredScenes = useMemo(
    () =>
      filterStyleScenes(resolvedScenes, normalizeSearchInput(sceneSearchQuery), sceneStatusFilter),
    [resolvedScenes, sceneSearchQuery, sceneStatusFilter],
  );
  const isSceneFiltering = sceneSearchQuery.trim().length > 0 || sceneStatusFilter !== "all";

  const handleClearSceneFilters = () => {
    runLocked("clearSceneFilter", "scenes", () => {
      setSceneSearchQuery("");
      setSceneSearchError(null);
      setSceneStatusFilter("all");
    });
  };

  const handleExportMarkdown = () => {
    runLocked("export", "md", () => {
      setExchangeError(null);
      setExchangeText(exportStyleConsistencyMarkdown(state.document, resolvedScenes));
      setExchangeFeedback({ kind: "ok", text: "検品レポート（Markdown）を書き出しました。" });
    });
  };

  const handleExportCsv = () => {
    runLocked("export", "csv", () => {
      setExchangeError(null);
      setExchangeText(exportStyleConsistencyCsv(state.document, resolvedScenes));
      setExchangeFeedback({
        kind: "ok",
        text: "一覧表（CSV・UTF-8 BOM付・数式防御済）を書き出しました。",
      });
    });
  };

  const handleExportJson = () => {
    runLocked("export", "json", () => {
      setExchangeError(null);
      setExchangeText(exportStyleConsistencyJson(state.document, resolvedScenes));
      setExchangeFeedback({
        kind: "ok",
        text: "共有データ（JSON・内部識別子なし）を書き出しました。",
      });
    });
  };

  const handleImportJson = () => {
    runLocked("import", "json", () => {
      const safety = inspectStyleJsonSafety(exchangeText);
      if (!safety.ok) {
        setExchangeError(safety.error);
        setExchangeFeedback({ kind: "error", text: safety.error });
        return;
      }
      const res = applyStyleConsistencyImport(state.document, safety.cleanText, duplicatePolicy);
      if (res.error) {
        setExchangeError(res.error);
        setExchangeFeedback({ kind: "error", text: res.error });
        return;
      }
      const warnParts = [...safety.warnings];
      if (res.addedCount + res.overwrittenCount + res.renamedCount === 0) {
        warnParts.push(`取り込める有効なデータが 0 件でした（スキップ ${res.skippedCount}件）`);
        const msg = warnParts.join(" ／ ");
        setExchangeError(msg);
        setExchangeFeedback({ kind: "error", text: msg });
        return;
      }

      const prevSnap = captureSnapshot();
      const persisted = persistStyleDocumentChecked(res.nextDocument);
      if (!persisted.ok) {
        setExchangeError(persisted.error);
        setExchangeFeedback({ kind: "error", text: persisted.error });
        return;
      }
      markSelfDoc(res.nextDocument);
      setUndoStack((prev) => [...prev.slice(-(STYLE_CONSISTENCY_UNDO_LIMIT - 1)), prevSnap]);
      setRedoStack([]);
      lastNoteHistoryKeyRef.current = null;
      applySnapshot(
        {
          ...prevSnap,
          document: res.nextDocument,
        },
        {
          tone: warnParts.length > 0 ? "warning" : "success",
          message:
            warnParts.length > 0
              ? `取込完了: ${res.summary} ／ 警告: ${warnParts.join(" ／ ")}`
              : `取込完了: ${res.summary}`,
        },
      );
      setExchangeError(null);
      setExchangeText("");
      setExchangeFeedback({
        kind: warnParts.length > 0 ? "error" : "ok",
        text:
          warnParts.length > 0
            ? `取込完了: ${res.summary} ／ 警告: ${warnParts.join(" ／ ")}`
            : `取込完了: ${res.summary}`,
      });
    });
  };

  const handleSubmitEvaluation = () => {
    runLocked("submitEvaluation", "evaluation", () => {
      const titleErr = validateSingleLineText(evalSceneTitle, {
        label: "場面名",
        required: true,
        maxLen: MAX_SHORT_TEXT_LEN,
      });
      const assetErr = validateSingleLineText(evalAssetTitle, {
        label: "使用見本名",
        required: true,
        maxLen: MAX_SHORT_TEXT_LEN,
      });
      const subjectErr = validateSingleLineText(evalSubjectName, {
        label: "対象人物・商品名",
        required: true,
        maxLen: MAX_SHORT_TEXT_LEN,
      });
      setEvalSceneTitleError(titleErr);
      setEvalAssetTitleError(assetErr);
      setEvalSubjectNameError(subjectErr);

      const numErrors: Partial<Record<EvalNumericFieldKey, string>> = {};
      const parsedNums = {} as Record<EvalNumericFieldKey, number>;
      for (const field of EVAL_NUMERIC_FIELDS) {
        const res = parseEvalNonNegInt(evalNumericDrafts[field.key], field.label);
        if (!res.ok) {
          numErrors[field.key] = res.error;
        } else {
          parsedNums[field.key] = res.value;
        }
      }
      setEvalNumericErrors(numErrors);

      const allErrors = [titleErr, assetErr, subjectErr, ...Object.values(numErrors)].filter(
        Boolean,
      ) as string[];
      if (allErrors.length > 0) {
        styleConsistencyActions.setStatusBanner({
          tone: "danger",
          message: allErrors.join(" ／ "),
        });
        return;
      }

      const ok = commitDocumentMutation({
        recordHistory: true,
        execute: () => {
          const result = styleConsistencyActions.addEvaluationRecord({
            category: evalCategory,
            sceneTitle: evalSceneTitle.replace(/\u3000/g, " ").trim(),
            subjectName: evalSubjectName.replace(/\u3000/g, " ").trim(),
            assetTitle: evalAssetTitle.replace(/\u3000/g, " ").trim(),
            licenseStatus: evalLicenseStatus,
            baselinePrepMinutes: parsedNums.baselinePrepMinutes,
            assistedPrepMinutes: parsedNums.assistedPrepMinutes,
            baselineReworkMinutes: parsedNums.baselineReworkMinutes,
            assistedReworkMinutes: parsedNums.assistedReworkMinutes,
            baselineMissedIssues: parsedNums.baselineMissedIssues,
            assistedMissedIssues: parsedNums.assistedMissedIssues,
            baselineFalsePositives: parsedNums.baselineFalsePositives,
            assistedFalsePositives: parsedNums.assistedFalsePositives,
            memo: "評価パネルから記録",
          });
          return result.ok;
        },
      });
      if (ok) {
        setEvalNumericLastValid({ ...evalNumericDrafts });
        setEvalTextLastValid({
          sceneTitle: evalSceneTitle,
          subjectName: evalSubjectName,
          assetTitle: evalAssetTitle,
        });
      }
    });
  };

  const handleAspectNoteChange = (aspectKey: ConsistencyAspectKey, raw: string) => {
    const draftKey = `${activeScene.sceneKey}::${aspectKey}`;
    skipBlurResetRef.current.delete(draftKey);
    const err = validateSingleLineText(raw, {
      label: `${CONSISTENCY_ASPECT_META[aspectKey].labelJa}の確認メモ`,
      required: false,
      maxLen: MAX_NOTE_TEXT_LEN,
    });
    if (err) {
      setAspectNoteDrafts((prev) => ({ ...prev, [draftKey]: raw }));
      setAspectNoteErrors((prev) => ({ ...prev, [draftKey]: err }));
      return;
    }
    const currentCheck = activeScene.aspectChecks[aspectKey];
    const ok = commitDocumentMutation({
      recordHistory: true,
      historyKey: `note::${draftKey}`,
      execute: () => {
        styleConsistencyActions.updateAspectCheck({
          sceneKey: activeScene.sceneKey,
          aspect: aspectKey,
          verdict: currentCheck.verdict,
          note: raw,
        });
        return true;
      },
    });
    if (!ok) {
      setAspectNoteDrafts((prev) => ({ ...prev, [draftKey]: raw }));
      return;
    }
    // Clear draft on valid commit so Undo/Redo and JSON overwrite remain visible.
    setAspectNoteDrafts((prev) => {
      if (!(draftKey in prev)) return prev;
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
    setAspectNoteErrors((prev) => {
      if (!(draftKey in prev)) return prev;
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
  };

  const revertAspectNoteDraft = (aspectKey: ConsistencyAspectKey) => {
    const draftKey = `${activeScene.sceneKey}::${aspectKey}`;
    lastNoteHistoryKeyRef.current = null;
    setAspectNoteDrafts((prev) => {
      if (!(draftKey in prev)) return prev;
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
    setAspectNoteErrors((prev) => {
      if (!(draftKey in prev)) return prev;
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
  };

  const makeSceneKey = createUniqueKeyMaker();
  const makeExceptionKey = createUniqueKeyMaker();
  const makeExtraKey = createUniqueKeyMaker();
  const makeHandoffItemKey = createUniqueKeyMaker();
  const makeAuditLogKey = createUniqueKeyMaker();
  const makeCategoryKey = createUniqueKeyMaker();

  const sceneSearchErrId = idFor("scene-search-err");
  const exchangeErrId = idFor("exchange-err");
  const adoptionReasonErrId = idFor("adoption-reason-err");
  const evalTitleErrId = idFor("eval-title-err");
  const evalAssetErrId = idFor("eval-asset-err");
  const evalSubjectErrId = idFor("eval-subject-err");

  return (
    <section
      ref={panelRef}
      aria-label="見本統一・整合性評価"
      data-testid="style-consistency-panel"
      onKeyDown={handlePanelKeyDown}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)] text-[var(--text-primary)]"
    >
      {/* Top Sub-Header & 3-Section Switcher */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" strokeWidth={1.8} />
          <span className="min-w-0 break-words text-[12px] font-semibold text-[var(--text-primary)]">
            見本統一支援・整合性評価
          </span>
          <span
            data-testid="style-consistency-protection-badge"
            className={`inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("emerald")}`}
          >
            <Lock className="h-2.5 w-2.5" />
            <span>原画・承認済み保護</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={undoStack.length === 0}
              data-testid="style-undo-btn"
              onKeyDown={guardInteractiveKeyDown}
              onClick={handleUndo}
              title="直前の検品・採否操作を元に戻す"
              className={`flex h-[24px] items-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Undo2 className="h-3 w-3 shrink-0" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              disabled={redoStack.length === 0}
              data-testid="style-redo-btn"
              onKeyDown={guardInteractiveKeyDown}
              onClick={handleRedo}
              title="取り消した検品・採否操作をやり直す"
              className={`flex h-[24px] items-center gap-0.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Redo2 className="h-3 w-3 shrink-0" />
              <span>進む</span>
            </button>
            <button
              type="button"
              data-testid="style-exchange-toggle-btn"
              aria-expanded={exchangeOpen}
              onKeyDown={guardInteractiveKeyDown}
              onClick={() =>
                runLocked("toggleExchange", "style", () => {
                  setExchangeOpen((prev) => {
                    if (prev) setExchangeFeedback(null);
                    return !prev;
                  });
                })
              }
              className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium transition-colors ${
                exchangeOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Share2 className="h-3 w-3 shrink-0" />
              <span>書出・共有</span>
            </button>
          </div>

          <div
            role="tablist"
            aria-label="見本統一・評価セクション"
            className="flex flex-wrap items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
          >
            {SECTION_TABS.map((tab) => {
              const active = state.activeSection === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`style-consistency-tab-${tab.id}`}
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={() =>
                    runLocked("switchTab", tab.id, () =>
                      styleConsistencyActions.setActiveSection(tab.id),
                    )
                  }
                  className={`min-h-[24px] shrink-0 break-words rounded-[3px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tab.labelJa}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Collapsible 3-Format Export & Safe JSON Import Drawer */}
      {exchangeOpen && (
        <div
          data-testid="style-exchange-drawer"
          className="shrink-0 space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-3 py-2 text-[10px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="style-export-md-btn"
                onKeyDown={guardInteractiveKeyDown}
                onClick={handleExportMarkdown}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>MD書出</span>
              </button>
              <button
                type="button"
                data-testid="style-export-csv-btn"
                onKeyDown={guardInteractiveKeyDown}
                onClick={handleExportCsv}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>CSV書出</span>
              </button>
              <button
                type="button"
                data-testid="style-export-json-btn"
                onKeyDown={guardInteractiveKeyDown}
                onClick={handleExportJson}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>JSON書出</span>
              </button>
              <button
                type="button"
                data-testid="style-import-json-btn"
                onKeyDown={guardInteractiveKeyDown}
                onClick={handleImportJson}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
              >
                <Upload className="h-2.5 w-2.5 shrink-0" />
                <span>JSON読込</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-[var(--text-secondary)]">重複時:</span>
              {(
                [
                  { id: "skip", label: "スキップ" },
                  { id: "overwrite", label: "上書き" },
                  { id: "rename", label: "別名追加" },
                ] as const
              ).map((opt) => {
                const selected = duplicatePolicy === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`style-dup-policy-${opt.id}`}
                    aria-pressed={selected}
                    onKeyDown={guardInteractiveKeyDown}
                    onClick={() => setDuplicatePolicy(opt.id)}
                    className={`h-[20px] whitespace-nowrap rounded-[3px] border px-1.5 text-[10px] font-medium ${
                      selected
                        ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {exchangeFeedback && (
            <div
              role={exchangeFeedback.kind === "error" ? "alert" : "status"}
              aria-live={exchangeFeedback.kind === "error" ? "assertive" : "polite"}
              data-testid="style-exchange-feedback"
              className={`block break-words rounded-[3px] border px-2 py-1 text-[10px] ${
                exchangeFeedback.kind === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
              }`}
            >
              {exchangeFeedback.text}
            </div>
          )}

          <textarea
            data-testid="style-exchange-textarea"
            aria-label="検品レポート共有データ（Markdown / CSV / JSON）"
            aria-invalid={exchangeError ? "true" : undefined}
            aria-describedby={exchangeError ? exchangeErrId : undefined}
            value={exchangeText}
            onChange={(e) => {
              setExchangeText(e.target.value);
              if (exchangeError) setExchangeError(null);
            }}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e)) {
                if (
                  e.key === "Enter" ||
                  e.key === "Escape" ||
                  e.key === "Delete" ||
                  e.key === "Backspace"
                ) {
                  e.stopPropagation();
                }
                return;
              }
              if (e.repeat && e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
              if (e.key === "Escape" && (exchangeText.length > 0 || exchangeError)) {
                e.preventDefault();
                e.stopPropagation();
                setExchangeText("");
                setExchangeError(null);
              }
            }}
            placeholder="書き出し結果、または取り込む JSON 共有データを貼り付け"
            rows={4}
            className={`w-full resize-y rounded-[3px] border bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:outline-none ${
              exchangeError
                ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
            }`}
          />
          {exchangeError && (
            <p
              id={exchangeErrId}
              role="alert"
              aria-live="assertive"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {exchangeError}
            </p>
          )}
        </div>
      )}

      {/* Inline Status / Guard Banner */}
      {state.statusBanner && (
        <div
          role={
            state.statusBanner.tone === "danger" || state.statusBanner.tone === "warning"
              ? "alert"
              : "status"
          }
          aria-live={
            state.statusBanner.tone === "danger" || state.statusBanner.tone === "warning"
              ? "assertive"
              : "polite"
          }
          data-testid="style-consistency-banner"
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] font-medium ${
            state.statusBanner.tone === "success"
              ? "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]"
              : state.statusBanner.tone === "danger"
                ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
                : state.statusBanner.tone === "warning"
                  ? "border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] text-[var(--tone-blue-fg)]"
          }`}
        >
          <span className="min-w-0 flex-1 break-words">{state.statusBanner.message}</span>
          <button
            type="button"
            onKeyDown={guardInteractiveKeyDown}
            onClick={() => styleConsistencyActions.clearStatusBanner()}
            className="shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            閉じる
          </button>
        </div>
      )}

      {/* Scene Selector Bar (visible in Compare/Brief & Inspect/Consent sections) */}
      {state.activeSection !== "evaluation" && (
        <div
          data-testid="style-consistency-scene-selector"
          className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-subbar)] px-3 py-2"
        >
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="min-w-0 break-words font-semibold">
              対象場面を切替（採用版・カット例外で採用見本を自動絞り込み）
            </span>
            <span className="min-w-0 break-words">
              現在:{" "}
              <strong className="text-[var(--text-primary)]">{activeScene.subjectName}</strong> ／{" "}
              {activeScene.episodeCutLabel}
            </span>
          </div>
          {/* Scene Search & Status Filter Bar */}
          <div
            data-testid="style-scene-filter-bar"
            className="mb-2 flex flex-wrap items-center gap-1.5 text-[10px]"
          >
            <div className="relative min-w-[140px] flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]"
              />
              <input
                type="search"
                data-testid="style-scene-search-input"
                aria-label="場面名・採用理由・評価メモを検索"
                aria-invalid={sceneSearchError ? "true" : undefined}
                aria-describedby={sceneSearchError ? sceneSearchErrId : undefined}
                value={sceneSearchQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setSceneSearchQuery(val);
                  setSceneSearchError(
                    hasControlChar(val) ? "検索語に制御文字は使用できません" : null,
                  );
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) {
                    if (
                      e.key === "Enter" ||
                      e.key === "Escape" ||
                      e.key === "Delete" ||
                      e.key === "Backspace"
                    ) {
                      e.stopPropagation();
                    }
                    return;
                  }
                  if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                  if (e.key === "Escape" && (sceneSearchQuery.length > 0 || sceneSearchError)) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSceneSearchQuery("");
                    setSceneSearchError(null);
                  }
                }}
                placeholder="場面名・対象・採用理由・例外・メモで検索"
                className={`h-[22px] w-full rounded-[3px] border bg-[var(--bg-canvas)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] focus:outline-none ${
                  sceneSearchError
                    ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                    : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                }`}
              />
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
              {(
                [
                  { id: "all", label: "すべて" },
                  { id: "adopted", label: "採用済み" },
                  { id: "pending", label: "未採用" },
                  { id: "has_exceptions", label: "例外あり" },
                ] as const
              ).map((opt) => {
                const active = sceneStatusFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`style-scene-filter-${opt.id}`}
                    aria-pressed={active}
                    onKeyDown={guardInteractiveKeyDown}
                    onClick={() => setSceneStatusFilter(opt.id)}
                    className={`h-[18px] whitespace-nowrap rounded-[2px] px-1.5 text-[10px] font-medium transition-colors ${
                      active
                        ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <span
              data-testid="style-scene-filter-count"
              className="shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              表示 {filteredScenes.length} / {resolvedScenes.length} 件
            </span>
            <button
              type="button"
              disabled={!isSceneFiltering}
              data-testid="style-scene-filter-clear-btn"
              onKeyDown={guardInteractiveKeyDown}
              onClick={handleClearSceneFilters}
              className={`h-[22px] shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              解除
            </button>
          </div>
          {sceneSearchError && (
            <p
              id={sceneSearchErrId}
              role="alert"
              aria-live="assertive"
              className="mb-1.5 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {sceneSearchError}
            </p>
          )}

          {filteredScenes.length === 0 ? (
            <div
              data-testid="style-scene-filter-empty"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px] text-[var(--text-secondary)]"
            >
              <span>条件に一致する場面が見つかりませんでした。</span>
              <button
                type="button"
                onKeyDown={guardInteractiveKeyDown}
                onClick={handleClearSceneFilters}
                className="shrink-0 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                絞り込みを解除
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {filteredScenes.map((scene) => {
                const selected = scene.sceneKey === activeScene.sceneKey;
                const statusBadge = adoptionStatusBadge(scene);
                const catMeta = SCENE_CATEGORY_META[scene.category];
                return (
                  <button
                    key={makeSceneKey(scene.sceneKey)}
                    type="button"
                    data-testid={`style-scene-btn-${scene.category}`}
                    aria-pressed={selected}
                    onKeyDown={guardInteractiveKeyDown}
                    onClick={() =>
                      runLocked("selectScene", scene.sceneKey, () =>
                        styleConsistencyActions.selectScene(scene.sceneKey),
                      )
                    }
                    className={`flex min-w-0 flex-col gap-1 rounded-[5px] border px-2.5 py-1.5 text-left transition-colors ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] ring-1 ring-inset ring-[var(--accent-focus)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span
                        className={`shrink-0 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                          scene.subjectKind === "character" ? "purple" : "blue",
                        )}`}
                      >
                        {catMeta.shortLabelJa}
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        {scene.cutExceptions.length > 0 && (
                          <span
                            className={`rounded-[3px] border px-1 py-0.5 text-[10px] font-semibold ${toneBadgeClass("amber")}`}
                          >
                            例外 {scene.cutExceptions.length}
                          </span>
                        )}
                        <span
                          data-testid={`style-scene-status-${scene.category}`}
                          className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(statusBadge.tone)}`}
                        >
                          {statusBadge.labelJa}
                        </span>
                      </div>
                    </div>
                    <div className="min-w-0 break-words text-[11px] font-semibold text-[var(--text-primary)]">
                      {scene.sceneTitle}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Scrollable Main Content */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {state.activeSection === "compare_brief" && (
          <>
            {/* Active Scene Adoption & Cut Exceptions Context */}
            <div
              data-testid="style-scene-filter-context"
              className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span
                    data-testid="style-adopted-version-badge"
                    className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("blue")}`}
                  >
                    {activeScene.referenceAsset.adoptedVersionLabel}
                  </span>
                  <span
                    className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                      licenseTone(activeScene.referenceAsset.licenseStatus),
                    )}`}
                  >
                    {LICENSE_STATUS_META[activeScene.referenceAsset.licenseStatus].labelJa}
                  </span>
                  <span className="min-w-0 break-words text-[11px] font-medium text-[var(--text-secondary)]">
                    {activeScene.adoptedVersionReason}
                  </span>
                </div>

                {/* Compare Mode Switcher */}
                <div
                  role="tablist"
                  aria-label="比較表示モード"
                  className="flex flex-wrap items-center gap-0.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-[2px]"
                >
                  {COMPARE_MODE_OPTIONS.map((opt) => {
                    const active = state.compareMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`style-compare-mode-${opt.id}`}
                        onKeyDown={guardInteractiveKeyDown}
                        onClick={() => styleConsistencyActions.setCompareMode(opt.id)}
                        className={`h-[22px] whitespace-nowrap rounded-[3px] px-2 text-[10px] font-medium transition-colors ${
                          active
                            ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.labelJa}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Cut Exceptions Strip */}
              {activeScene.cutExceptions.length > 0 ? (
                <div
                  data-testid="style-cut-exceptions-list"
                  className="space-y-1 rounded-[4px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-2 text-[11px] text-[var(--tone-amber-fg)]"
                >
                  <div className="font-semibold">
                    このカットに適用されている例外条件（採用見本へ反映済み）
                  </div>
                  <ul className="space-y-0.5">
                    {activeScene.cutExceptions.map((ex) => (
                      <li
                        key={makeExceptionKey(`${ex.fieldLabelJa}-${ex.valueJa}`)}
                        className="break-words"
                      >
                        ・<strong>{ex.fieldLabelJa}</strong>（{ex.sourceLevelJa}）: {ex.valueJa} —{" "}
                        {ex.reasonJa}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="break-words rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
                  このカットに個別例外はありません。採用版の基準見本をそのまま比較基準にします。
                </div>
              )}
            </div>

            {/* Visual Comparison Stage */}
            {state.compareMode === "side_by_side" && (
              <div
                data-testid="style-compare-side-by-side"
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              >
                {/* Reference Column */}
                <div className="flex min-w-0 flex-col gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span
                      className={`inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("emerald")}`}
                    >
                      <Lock className="h-2.5 w-2.5" />
                      <span>採用見本（保護）</span>
                    </span>
                    <span className="min-w-0 break-words text-[10px] text-[var(--text-secondary)]">
                      {activeScene.referenceAsset.protectionLevel === "original"
                        ? "原画"
                        : "承認済み見本"}
                    </span>
                  </div>
                  <div className="aspect-[16/10] w-full overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                    <img
                      src={refImageUri}
                      alt={activeScene.referenceAsset.displayName}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="break-words text-[12px] font-semibold text-[var(--text-primary)]">
                      {activeScene.referenceAsset.displayName}
                    </div>
                    <div className="break-all font-mono text-[10px] text-[var(--text-secondary)]">
                      {activeScene.referenceAsset.filename}
                    </div>
                    <p className="break-words text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {activeScene.referenceAsset.styleSummary}
                    </p>
                  </div>
                </div>

                {/* Candidate Column */}
                <div className="flex min-w-0 flex-col gap-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span
                      className={`inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("purple")}`}
                    >
                      <Layers className="h-2.5 w-2.5" />
                      <span>候補層（分離保持）</span>
                    </span>
                    <span className="min-w-0 break-words text-[10px] text-[var(--text-secondary)]">
                      {activeCandidate.generatedByLabel}
                    </span>
                  </div>
                  <div className="aspect-[16/10] w-full overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                    <img
                      src={candImageUri}
                      alt={activeCandidate.displayName}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="break-words text-[12px] font-semibold text-[var(--text-primary)]">
                      {activeCandidate.displayName}
                    </div>
                    <div className="break-all font-mono text-[10px] text-[var(--text-secondary)]">
                      {activeCandidate.filename}
                    </div>
                    <p className="break-words text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {activeCandidate.styleNotes}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {state.compareMode === "split_wipe" && (
              <div
                data-testid="style-compare-split-wipe"
                className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                    <SplitSquareHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                    <span>スプリット比較（左: 採用見本 ／ 右: 候補層）</span>
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                    分割位置 {state.splitPercent}%
                  </span>
                </div>
                <div className="relative h-[220px] w-full overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] xl:h-[250px]">
                  <img
                    src={candImageUri}
                    alt={activeCandidate.displayName}
                    className="absolute inset-0 h-full w-full object-contain"
                  />
                  <div
                    className="absolute inset-0 overflow-hidden"
                    style={{ clipPath: `inset(0 ${100 - state.splitPercent}% 0 0)` }}
                  >
                    <img
                      src={refImageUri}
                      alt={activeScene.referenceAsset.displayName}
                      className="h-full w-full object-contain"
                    />
                  </div>
                  <div
                    className="pointer-events-none absolute inset-y-0 w-[2px] bg-[var(--accent-focus)] shadow"
                    style={{ left: `${state.splitPercent}%` }}
                  />
                </div>
                <label className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                  <span className="shrink-0">採用見本</span>
                  <input
                    type="range"
                    min={5}
                    max={95}
                    value={state.splitPercent}
                    data-testid="style-split-slider"
                    aria-label="採用見本と候補のスプリット境界"
                    onChange={(event) =>
                      styleConsistencyActions.setSplitPercent(Number(event.target.value))
                    }
                    className="st-range min-w-[120px] flex-1"
                  />
                  <span className="shrink-0">候補層</span>
                </label>
              </div>
            )}

            {state.compareMode === "diff_inspect" && (
              <div
                data-testid="style-compare-diff-inspect"
                className="space-y-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                    <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                    <span>4 観点の差分ハイライト確認（意図した変化と要修正ズレを区別）</span>
                  </span>
                </div>
                <div className="relative h-[220px] w-full overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] xl:h-[250px]">
                  <img
                    src={candImageUri}
                    alt={activeCandidate.displayName}
                    className="h-full w-full object-contain"
                  />
                  {CONSISTENCY_ASPECT_ORDER.map((aspectKey, index) => {
                    const hint = activeCandidate.diffHints[aspectKey];
                    const tone =
                      hint.statusHint === "aligned"
                        ? "emerald"
                        : hint.statusHint === "intentional"
                          ? "amber"
                          : "danger";
                    return (
                      <div
                        key={aspectKey}
                        style={{ left: `${hint.markerX}%`, top: `${hint.markerY}%` }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border px-1.5 py-0.5 text-[10px] font-bold shadow ${toneBadgeClass(tone)}`}
                      >
                        {index + 1}. {CONSISTENCY_ASPECT_META[aspectKey].shortLabelJa}
                      </div>
                    );
                  })}
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {CONSISTENCY_ASPECT_ORDER.map((aspectKey, index) => {
                    const hint = activeCandidate.diffHints[aspectKey];
                    const tone =
                      hint.statusHint === "aligned"
                        ? "emerald"
                        : hint.statusHint === "intentional"
                          ? "amber"
                          : "danger";
                    const label =
                      hint.statusHint === "aligned"
                        ? "一致"
                        : hint.statusHint === "intentional"
                          ? "意図した変化"
                          : "要確認ズレ";
                    return (
                      <div
                        key={aspectKey}
                        className="min-w-0 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-[11px]"
                      >
                        <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
                          <span className="break-words font-semibold text-[var(--text-primary)]">
                            {index + 1}. {CONSISTENCY_ASPECT_META[aspectKey].labelJa}
                          </span>
                          <span
                            className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(tone)}`}
                          >
                            {label}
                          </span>
                        </div>
                        <p className="break-words text-[10px] leading-snug text-[var(--text-secondary)]">
                          {hint.summaryJa}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Scene-Conditional Unified Style Reference Pack */}
            <div
              data-testid="style-reference-pack-card"
              className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  <span className="break-words text-[11px] font-semibold text-[var(--text-primary)]">
                    場面条件付き 統一制作指示書（スタイル参照パック）
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="style-open-consent-gate-btn"
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={() => styleConsistencyActions.setActiveSection("inspect_consent")}
                  className="inline-flex h-[24px] items-center gap-1 rounded-[4px] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:ring-1 enabled:hover:ring-inset enabled:hover:ring-[var(--text-primary)]"
                >
                  <Send className="h-3 w-3" />
                  <span>外部持ち出し同意ゲートへ</span>
                </button>
              </div>
              <pre
                data-testid="style-reference-pack-markdown"
                className="max-h-[190px] select-text overflow-auto whitespace-pre-wrap break-words rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]"
              >
                {referencePack.markdown}
              </pre>
            </div>
          </>
        )}

        {state.activeSection === "inspect_consent" && (
          <>
            {/* 4-Aspect Consistency Inspection */}
            <div
              data-testid="style-four-aspects-section"
              className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                  <ClipboardCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  <span className="break-words">
                    4 観点の差異チェック（{activeScene.sceneTitle}）
                  </span>
                </span>
                <span className="text-[10px] text-[var(--text-secondary)]">
                  意図した変化を残し、不要なズレだけ修正指示できます
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {CONSISTENCY_ASPECT_ORDER.map((aspectKey) => {
                  const meta = CONSISTENCY_ASPECT_META[aspectKey];
                  const check = activeScene.aspectChecks[aspectKey];
                  const verdictMeta = ASPECT_VERDICT_META[check.verdict];
                  const draftKey = `${activeScene.sceneKey}::${aspectKey}`;
                  const noteVal =
                    draftKey in aspectNoteDrafts ? aspectNoteDrafts[draftKey] : check.note;
                  const noteErr = aspectNoteErrors[draftKey] ?? null;
                  const noteErrId = idFor(`aspect-note-err-${aspectKey}`);
                  return (
                    <div
                      key={aspectKey}
                      data-testid={`style-aspect-card-${aspectKey}`}
                      className="min-w-0 space-y-1.5 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="break-words text-[11px] font-semibold text-[var(--text-primary)]">
                          {meta.labelJa}
                        </span>
                        <span
                          className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(verdictMeta.tone)}`}
                        >
                          {verdictMeta.labelJa}
                        </span>
                      </div>
                      <select
                        aria-label={`${meta.labelJa}の判定`}
                        data-testid={`style-aspect-verdict-${aspectKey}`}
                        value={check.verdict}
                        onChange={(event) => {
                          const nextVerdict = event.target.value as AspectVerdict;
                          runLocked("aspectVerdict", aspectKey, () => {
                            commitDocumentMutation({
                              recordHistory: true,
                              execute: () => {
                                styleConsistencyActions.updateAspectCheck({
                                  sceneKey: activeScene.sceneKey,
                                  aspect: aspectKey,
                                  verdict: nextVerdict,
                                  note: check.note,
                                });
                                return true;
                              },
                            });
                          });
                        }}
                        className={`h-[26px] w-full px-2 text-[11px] ${SELECT_CLASS}`}
                      >
                        {VERDICT_OPTIONS.map((v) => (
                          <option key={v} value={v}>
                            {ASPECT_VERDICT_META[v].labelJa}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        aria-label={`${meta.labelJa}の確認メモ`}
                        aria-invalid={noteErr ? "true" : undefined}
                        aria-describedby={noteErr ? noteErrId : undefined}
                        data-testid={`style-aspect-note-${aspectKey}`}
                        value={noteVal}
                        onChange={(event) => handleAspectNoteChange(aspectKey, event.target.value)}
                        onKeyDown={(e) => {
                          if (isImeComposingKeyEvent(e)) {
                            if (
                              e.key === "Enter" ||
                              e.key === "Escape" ||
                              e.key === "Delete" ||
                              e.key === "Backspace"
                            ) {
                              e.stopPropagation();
                            }
                            return;
                          }
                          if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                            e.preventDefault();
                            e.stopPropagation();
                            return;
                          }
                          if (e.key === "Escape") {
                            if (draftKey in aspectNoteDrafts || draftKey in aspectNoteErrors) {
                              e.preventDefault();
                              e.stopPropagation();
                              skipBlurResetRef.current.add(draftKey);
                              revertAspectNoteDraft(aspectKey);
                            }
                          }
                        }}
                        onBlur={() => {
                          if (skipBlurResetRef.current.delete(draftKey)) return;
                          lastNoteHistoryKeyRef.current = null;
                          if (aspectNoteErrors[draftKey]) {
                            revertAspectNoteDraft(aspectKey);
                          }
                        }}
                        placeholder="確認結果・修正メモを入力"
                        className={`h-[26px] w-full rounded-[4px] border bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                          noteErr
                            ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                            : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                        }`}
                      />
                      {noteErr && (
                        <p
                          id={noteErrId}
                          role="alert"
                          aria-live="assertive"
                          className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                        >
                          {noteErr}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Per-Scene Selective Adoption & Rollback + Protected Reference Guard */}
              <div
                data-testid="style-scene-adoption-controls"
                className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--tone-emerald-fg)]" />
                    <span className="break-words text-[11px] font-semibold text-[var(--text-primary)]">
                      場面別の選択採用・取り消し（原画・承認済み見本は上書きしません）
                    </span>
                  </div>
                  <span
                    data-testid="style-active-scene-adoption-status"
                    className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                      adoptionStatusBadge(activeScene).tone,
                    )}`}
                  >
                    この場面: {adoptionStatusBadge(activeScene).labelJa}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label="採用・取消の理由"
                    aria-invalid={adoptionReasonError ? "true" : undefined}
                    aria-describedby={adoptionReasonError ? adoptionReasonErrId : undefined}
                    data-testid="style-adoption-reason-input"
                    value={adoptionReasonInput}
                    onChange={(event) => {
                      const val = event.target.value;
                      setAdoptionReasonInput(val);
                      setAdoptionReasonError(
                        validateSingleLineText(val, {
                          label: "採用・取消の理由",
                          required: false,
                          maxLen: MAX_NOTE_TEXT_LEN,
                        }),
                      );
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) {
                        if (
                          e.key === "Enter" ||
                          e.key === "Escape" ||
                          e.key === "Delete" ||
                          e.key === "Backspace"
                        ) {
                          e.stopPropagation();
                        }
                        return;
                      }
                      if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      if (
                        e.key === "Escape" &&
                        (adoptionReasonInput.length > 0 || adoptionReasonError)
                      ) {
                        e.preventDefault();
                        e.stopPropagation();
                        setAdoptionReasonInput("");
                        setAdoptionReasonError(null);
                      }
                    }}
                    placeholder="採用・取消の理由（任意・例: 回想場面の衣装例外と色調を確認済み）"
                    className={`h-[28px] min-w-[160px] flex-1 rounded-[4px] border bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                      adoptionReasonError
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  <button
                    type="button"
                    data-testid="style-adopt-scene-btn"
                    onKeyDown={guardInteractiveKeyDown}
                    onClick={() =>
                      runLocked("adoptScene", activeScene.sceneKey, () => {
                        const err = validateSingleLineText(adoptionReasonInput, {
                          label: "採用・取消の理由",
                          required: false,
                          maxLen: MAX_NOTE_TEXT_LEN,
                        });
                        if (err) {
                          setAdoptionReasonError(err);
                          styleConsistencyActions.setStatusBanner({ tone: "danger", message: err });
                          return;
                        }
                        const ok = commitDocumentMutation({
                          recordHistory: true,
                          execute: () => {
                            styleConsistencyActions.adoptScene({
                              sceneKey: activeScene.sceneKey,
                              candidateId: activeCandidate.candidateId,
                              reason: adoptionReasonInput.replace(/\u3000/g, " "),
                            });
                            return true;
                          },
                        });
                        if (ok) {
                          setAdoptionReasonInput("");
                          setAdoptionReasonError(null);
                        }
                      })
                    }
                    className="inline-flex h-[28px] shrink-0 items-center gap-1 rounded-[4px] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:ring-1 enabled:hover:ring-inset enabled:hover:ring-[var(--text-primary)]"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>この場面のみ候補を採用</span>
                  </button>
                  <button
                    type="button"
                    data-testid="style-rollback-scene-btn"
                    disabled={activeScene.adoptionState.status !== "adopted"}
                    onKeyDown={guardInteractiveKeyDown}
                    onClick={() =>
                      runLocked("rollbackScene", activeScene.sceneKey, () => {
                        const err = validateSingleLineText(adoptionReasonInput, {
                          label: "採用・取消の理由",
                          required: false,
                          maxLen: MAX_NOTE_TEXT_LEN,
                        });
                        if (err) {
                          setAdoptionReasonError(err);
                          styleConsistencyActions.setStatusBanner({ tone: "danger", message: err });
                          return;
                        }
                        const ok = commitDocumentMutation({
                          recordHistory: true,
                          execute: () => {
                            styleConsistencyActions.rollbackScene({
                              sceneKey: activeScene.sceneKey,
                              reason: adoptionReasonInput.replace(/\u3000/g, " "),
                            });
                            return true;
                          },
                        });
                        if (ok) {
                          setAdoptionReasonInput("");
                          setAdoptionReasonError(null);
                        }
                      })
                    }
                    className={`inline-flex h-[28px] shrink-0 items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>この場面だけ取り消す</span>
                  </button>
                </div>
                {adoptionReasonError && (
                  <p
                    id={adoptionReasonErrId}
                    role="alert"
                    aria-live="assertive"
                    className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {adoptionReasonError}
                  </p>
                )}

                {/* Protected Asset Immutability Reminder */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-emerald-fg)]">
                  <span className="min-w-0 break-words">
                    保護対象: <strong>{activeScene.referenceAsset.displayName}</strong>（
                    {activeScene.referenceAsset.protectionLevel === "original"
                      ? "原画・直接上書き禁止"
                      : "承認済み見本・直接上書き禁止"}
                    ）
                  </span>
                  <button
                    type="button"
                    data-testid="style-verify-overwrite-guard-btn"
                    onKeyDown={guardInteractiveKeyDown}
                    onClick={() =>
                      runLocked("overwriteGuard", activeScene.sceneKey, () =>
                        styleConsistencyActions.attemptProtectedOverwrite(activeScene.sceneKey),
                      )
                    }
                    className="rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    保護ロック状態を確認
                  </button>
                </div>
              </div>
            </div>

            {/* External Handoff Consent Gate */}
            <div
              data-testid="style-external-consent-gate"
              className="space-y-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--tone-amber-fg)]" />
                  <span className="break-words">
                    外部送信・持ち出し同意ゲート（事前明示・明示同意必須）
                  </span>
                </span>
                <span
                  data-testid="style-consent-gate-status"
                  className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                    handoffPreflight.canProceedWithConsent ? "emerald" : "danger",
                  )}`}
                >
                  {handoffPreflight.canProceedWithConsent
                    ? `送信前確認可（許可済み ${handoffPreflight.licensedCount} 件）`
                    : `送信ブロック中（未許可・制限 ${handoffPreflight.blockedItems.length} 件）`}
                </span>
              </div>

              {/* Destination Selector */}
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                {(Object.keys(EXTERNAL_DESTINATION_META) as ExternalDestinationId[]).map(
                  (destId) => {
                    const meta = EXTERNAL_DESTINATION_META[destId];
                    const selected = state.selectedDestinationId === destId;
                    return (
                      <button
                        key={destId}
                        type="button"
                        data-testid={`style-dest-${destId}`}
                        aria-pressed={selected}
                        onKeyDown={guardInteractiveKeyDown}
                        onClick={() => styleConsistencyActions.setDestination(destId)}
                        className={`min-w-0 rounded-[4px] border px-2 py-1.5 text-left text-[10px] transition-colors ${
                          selected
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <div className="break-words font-semibold text-[var(--text-primary)]">
                          {meta.labelJa}
                        </div>
                        <div className="mt-0.5 break-words text-[10px] text-[var(--text-secondary)]">
                          {meta.transportLabelJa}
                        </div>
                      </button>
                    );
                  },
                )}
              </div>

              {/* Optional Extra Assets to Verify Unlicensed Blocking */}
              <div className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  追加添付の候補（未許可・社内限定素材を含めた場合の送信ブロック確認）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {state.document.extraExternalItems.map((extra) => {
                    const checked = state.includedExtraItemIds.includes(extra.itemId);
                    return (
                      <label
                        key={makeExtraKey(extra.itemId)}
                        className="inline-flex min-w-0 cursor-pointer flex-wrap items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
                      >
                        <input
                          type="checkbox"
                          data-testid={`style-extra-item-${extra.itemId}`}
                          checked={checked}
                          onChange={() =>
                            styleConsistencyActions.toggleExtraExternalItem(extra.itemId)
                          }
                        />
                        <span className="break-words">{extra.displayName}</span>
                        <span
                          className={`rounded-[3px] border px-1 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                            licenseTone(extra.licenseStatus),
                          )}`}
                        >
                          {LICENSE_STATUS_META[extra.licenseStatus].labelJa}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Pre-Disclosure List of Items to Send */}
              <div className="space-y-1">
                <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  送信先「{handoffPreflight.destinationLabelJa}」へ渡す対象ファイル・項目（
                  {handoffPreflight.items.length} 件）
                </div>
                <div className="space-y-1">
                  {handoffPreflight.items.map((item) => (
                    <div
                      key={makeHandoffItemKey(item.itemId)}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="break-words font-semibold text-[var(--text-primary)]">
                          {item.displayName}
                        </div>
                        <div className="break-all text-[10px] text-[var(--text-secondary)]">
                          {item.roleLabelJa} · <span className="font-mono">{item.filename}</span>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                          licenseTone(item.licenseStatus),
                        )}`}
                      >
                        {LICENSE_STATUS_META[item.licenseStatus].labelJa}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Unlicensed Block Message OR Consent Checkbox */}
              {!handoffPreflight.canProceedWithConsent && handoffPreflight.blockedSummaryJa && (
                <div
                  role="alert"
                  aria-live="assertive"
                  data-testid="style-consent-unlicensed-block"
                  className="flex items-start gap-2 rounded-[4px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-2 text-[11px] text-[var(--btn-danger-fg)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 break-words">{handoffPreflight.blockedSummaryJa}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-[11px] text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    data-testid="style-consent-checkbox"
                    disabled={!handoffPreflight.canProceedWithConsent}
                    checked={state.consentAgreed}
                    onChange={(event) => {
                      const nextVal = event.target.checked;
                      const prevSnap = captureSnapshot();
                      setUndoStack((prev) => [
                        ...prev.slice(-(STYLE_CONSISTENCY_UNDO_LIMIT - 1)),
                        prevSnap,
                      ]);
                      setRedoStack([]);
                      styleConsistencyActions.setConsentAgreed(nextVal);
                    }}
                  />
                  <span className="break-words">
                    送信先・送信対象・利用許可ステータスを確認し、外部送信／持ち出しに明示的に同意します
                  </span>
                </label>
                <button
                  type="button"
                  data-testid="style-execute-handoff-btn"
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={handleExecuteHandoff}
                  className={`inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded-[4px] px-3 text-[11px] font-semibold transition-colors ${
                    handoffPreflight.canProceedWithConsent && state.consentAgreed
                      ? "bg-[var(--accent-focus)] text-[var(--accent-on-solid)] enabled:hover:ring-1 enabled:hover:ring-inset enabled:hover:ring-[var(--text-primary)]"
                      : "border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>同意して外部送信を実行</span>
                </button>
              </div>

              {state.document.externalHandoffLog.length > 0 && (
                <div
                  data-testid="style-handoff-audit-log"
                  className="space-y-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-[10px]"
                >
                  <div className="font-semibold text-[var(--text-secondary)]">
                    直近の同意済み外部送信記録（{state.document.externalHandoffLog.length} 件）
                  </div>
                  {state.document.externalHandoffLog.slice(0, 3).map((rec) => (
                    <div
                      key={makeAuditLogKey(rec.id)}
                      className="flex flex-wrap items-center justify-between gap-1 text-[var(--text-primary)]"
                    >
                      <span className="break-words">
                        {rec.destinationLabelJa} ／ {rec.sceneTitle}（{rec.itemTitles.length} 件）
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {rec.consentedAtIso.slice(0, 16).replace("T", " ")}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {state.activeSection === "evaluation" && (
          <>
            {/* Licensed-Only Evaluation Header & KPI Strip */}
            <div
              data-testid="style-evaluation-panel"
              className="space-y-2.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <BarChart3 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                    通常制作との比較評価＆採用範囲判定
                  </span>
                  <span
                    className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass("emerald")}`}
                  >
                    使用許可済み素材のみ対象（{benchmarkSummary.licensedCaseCount} 件）
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="style-copy-eval-report-btn"
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={handleCopyEvaluationReport}
                  className="inline-flex h-[24px] items-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  {copiedReport ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedReport ? "レポートをコピー済み" : "評価レポートをコピー"}</span>
                </button>
              </div>

              {/* 4 KPI Cards */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                    見本準備時間
                  </div>
                  <div className="mt-0.5 text-[14px] font-bold tabular-nums text-[var(--tone-emerald-fg)]">
                    -{benchmarkSummary.prepReductionPct}%
                  </div>
                  <div className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    通常 {benchmarkSummary.totalBaselinePrepMinutes}分 →{" "}
                    {benchmarkSummary.totalAssistedPrepMinutes}分
                  </div>
                </div>
                <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                    手直し時間
                  </div>
                  <div className="mt-0.5 text-[14px] font-bold tabular-nums text-[var(--tone-emerald-fg)]">
                    -{benchmarkSummary.reworkReductionPct}%
                  </div>
                  <div className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    通常 {benchmarkSummary.totalBaselineReworkMinutes}分 →{" "}
                    {benchmarkSummary.totalAssistedReworkMinutes}分
                  </div>
                </div>
                <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                    見落とし件数
                  </div>
                  <div className="mt-0.5 text-[14px] font-bold tabular-nums text-[var(--tone-emerald-fg)]">
                    -{benchmarkSummary.missedReductionPct}%
                  </div>
                  <div className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    通常 {benchmarkSummary.totalBaselineMissedIssues}件 →{" "}
                    {benchmarkSummary.totalAssistedMissedIssues}件
                  </div>
                </div>
                <div className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
                  <div className="text-[10px] font-medium text-[var(--text-secondary)]">
                    誤指摘件数
                  </div>
                  <div className="mt-0.5 text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                    {formatDeltaSign(benchmarkSummary.falsePositiveDelta, "件")}
                  </div>
                  <div className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    通常 {benchmarkSummary.totalBaselineFalsePositives}件 →{" "}
                    {benchmarkSummary.totalAssistedFalsePositives}件
                  </div>
                </div>
              </div>

              {/* Adoption Scope Verdict Card */}
              <div
                data-testid="style-adoption-scope-verdict"
                className="space-y-1 rounded-[5px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                    採用推奨範囲の判定結果
                  </span>
                  <span
                    className={`rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold ${toneBadgeClass(
                      ADOPTION_VERDICT_META[benchmarkSummary.overallVerdict].tone,
                    )}`}
                  >
                    総合判定: {ADOPTION_VERDICT_META[benchmarkSummary.overallVerdict].labelJa}
                  </span>
                </div>
                <p className="break-words text-[11px] leading-relaxed text-[var(--text-primary)]">
                  {benchmarkSummary.recommendedScopeSummaryJa}
                </p>
              </div>

              {/* Per-Category Breakdown */}
              <div className="space-y-1.5">
                {benchmarkSummary.byCategory.map((cat) => {
                  const vMeta = ADOPTION_VERDICT_META[cat.verdict];
                  return (
                    <div
                      key={makeCategoryKey(cat.category)}
                      data-testid={`style-eval-cat-${cat.category}`}
                      className="rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[11px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="break-words font-semibold text-[var(--text-primary)]">
                          {cat.labelJa}（{cat.caseCount} 件）
                        </span>
                        <span
                          className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold ${toneBadgeClass(vMeta.tone)}`}
                        >
                          {vMeta.labelJa}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                        <span>
                          準備: {cat.baselinePrepMinutes}→{cat.assistedPrepMinutes}分 (-
                          {cat.prepReductionPct}%)
                        </span>
                        <span>
                          手直し: {cat.baselineReworkMinutes}→{cat.assistedReworkMinutes}分 (-
                          {cat.reworkReductionPct}%)
                        </span>
                        <span>
                          見落とし: {cat.baselineMissedIssues}→{cat.assistedMissedIssues}件
                        </span>
                        <span>
                          誤指摘: {cat.baselineFalsePositives}→{cat.assistedFalsePositives}件
                        </span>
                      </div>
                      <p className="mt-1 break-words text-[10px] text-[var(--text-secondary)]">
                        {cat.rationaleJa}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Add Evaluation Record Form (Licensed-Only Guarded) */}
            <div
              data-testid="style-add-evaluation-form"
              className="space-y-2 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                比較評価記録を追加（使用許可済み素材のみ受付）
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>場面カテゴリ</span>
                  <select
                    data-testid="style-eval-input-category"
                    value={evalCategory}
                    onChange={(e) => setEvalCategory(e.target.value as SceneConsistencyCategory)}
                    className={`h-[26px] w-full px-2 text-[11px] ${SELECT_CLASS}`}
                  >
                    {(Object.keys(SCENE_CATEGORY_META) as SceneConsistencyCategory[]).map((key) => (
                      <option key={key} value={key}>
                        {SCENE_CATEGORY_META[key].labelJa}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>素材の利用許可ステータス</span>
                  <select
                    data-testid="style-eval-input-license"
                    value={evalLicenseStatus}
                    onChange={(e) => setEvalLicenseStatus(e.target.value as AssetLicenseStatus)}
                    className={`h-[26px] w-full px-2 text-[11px] ${SELECT_CLASS}`}
                  >
                    <option value="licensed">使用許可済み（評価対象）</option>
                    <option value="restricted">社内限定（評価対象外・ブロック）</option>
                    <option value="unlicensed">未許可（評価対象外・ブロック）</option>
                  </select>
                </label>
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>場面名</span>
                  <input
                    type="text"
                    aria-label="場面名"
                    aria-invalid={evalSceneTitleError ? "true" : undefined}
                    aria-describedby={evalSceneTitleError ? evalTitleErrId : undefined}
                    value={evalSceneTitle}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEvalSceneTitle(val);
                      setEvalSceneTitleError(
                        validateSingleLineText(val, {
                          label: "場面名",
                          required: true,
                          maxLen: MAX_SHORT_TEXT_LEN,
                        }),
                      );
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) {
                        if (
                          e.key === "Enter" ||
                          e.key === "Escape" ||
                          e.key === "Delete" ||
                          e.key === "Backspace"
                        ) {
                          e.stopPropagation();
                        }
                        return;
                      }
                      if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      if (e.key === "Escape") {
                        if (
                          evalSceneTitle !== evalTextLastValid.sceneTitle ||
                          evalSceneTitleError
                        ) {
                          e.preventDefault();
                          e.stopPropagation();
                          setEvalSceneTitle(evalTextLastValid.sceneTitle);
                          setEvalSceneTitleError(null);
                        }
                      }
                    }}
                    className={`h-[26px] w-full rounded-[4px] border bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:outline-none ${
                      evalSceneTitleError
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  {evalSceneTitleError && (
                    <span
                      id={evalTitleErrId}
                      role="alert"
                      aria-live="assertive"
                      className="block break-words text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {evalSceneTitleError}
                    </span>
                  )}
                </label>
                <label className="space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  <span>使用見本名</span>
                  <input
                    type="text"
                    aria-label="使用見本名"
                    aria-invalid={evalAssetTitleError ? "true" : undefined}
                    aria-describedby={evalAssetTitleError ? evalAssetErrId : undefined}
                    value={evalAssetTitle}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEvalAssetTitle(val);
                      setEvalAssetTitleError(
                        validateSingleLineText(val, {
                          label: "使用見本名",
                          required: true,
                          maxLen: MAX_SHORT_TEXT_LEN,
                        }),
                      );
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) {
                        if (
                          e.key === "Enter" ||
                          e.key === "Escape" ||
                          e.key === "Delete" ||
                          e.key === "Backspace"
                        ) {
                          e.stopPropagation();
                        }
                        return;
                      }
                      if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      if (e.key === "Escape") {
                        if (
                          evalAssetTitle !== evalTextLastValid.assetTitle ||
                          evalAssetTitleError
                        ) {
                          e.preventDefault();
                          e.stopPropagation();
                          setEvalAssetTitle(evalTextLastValid.assetTitle);
                          setEvalAssetTitleError(null);
                        }
                      }
                    }}
                    className={`h-[26px] w-full rounded-[4px] border bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:outline-none ${
                      evalAssetTitleError
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  {evalAssetTitleError && (
                    <span
                      id={evalAssetErrId}
                      role="alert"
                      aria-live="assertive"
                      className="block break-words text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {evalAssetTitleError}
                    </span>
                  )}
                </label>
              </div>

              <div className="grid grid-cols-2 gap-1.5 text-[10px] text-[var(--text-secondary)] sm:grid-cols-4">
                {EVAL_NUMERIC_FIELDS.map((field) => {
                  const err = evalNumericErrors[field.key] ?? null;
                  const errId = idFor(`eval-num-err-${field.key}`);
                  return (
                    <label key={field.key} className="space-y-0.5">
                      <span>{field.label}</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        data-testid={`style-eval-input-${field.key}`}
                        aria-invalid={err ? "true" : undefined}
                        aria-describedby={err ? errId : undefined}
                        value={evalNumericDrafts[field.key]}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setEvalNumericDrafts((prev) => ({ ...prev, [field.key]: raw }));
                          const parsed = parseEvalNonNegInt(raw, field.label);
                          setEvalNumericErrors((prev) => {
                            if (parsed.ok) {
                              if (!(field.key in prev)) return prev;
                              const next = { ...prev };
                              delete next[field.key];
                              return next;
                            }
                            return { ...prev, [field.key]: parsed.error };
                          });
                        }}
                        onKeyDown={(e) => {
                          if (isImeComposingKeyEvent(e)) {
                            if (
                              e.key === "Enter" ||
                              e.key === "Escape" ||
                              e.key === "Delete" ||
                              e.key === "Backspace"
                            ) {
                              e.stopPropagation();
                            }
                            return;
                          }
                          if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                            e.preventDefault();
                            e.stopPropagation();
                            return;
                          }
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleSubmitEvaluation();
                          } else if (e.key === "Escape") {
                            // Explicit Escape reverts to last valid value; blur intentionally never auto-reverts.
                            e.preventDefault();
                            e.stopPropagation();
                            setEvalNumericDrafts((prev) => ({
                              ...prev,
                              [field.key]: evalNumericLastValid[field.key],
                            }));
                            setEvalNumericErrors((prev) => {
                              if (!(field.key in prev)) return prev;
                              const next = { ...prev };
                              delete next[field.key];
                              return next;
                            });
                          }
                        }}
                        className={`h-[26px] w-full rounded-[4px] border bg-[var(--bg-canvas)] px-2 tabular-nums text-[11px] text-[var(--text-primary)] focus:outline-none ${
                          err
                            ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                            : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                        }`}
                      />
                      {err && (
                        <span
                          id={errId}
                          role="alert"
                          aria-live="assertive"
                          className="block break-words text-[10px] text-[var(--btn-danger-fg)]"
                        >
                          {err}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="min-w-[140px] flex-1 space-y-0.5">
                  <input
                    type="text"
                    aria-label="対象人物または商品名"
                    aria-invalid={evalSubjectNameError ? "true" : undefined}
                    aria-describedby={evalSubjectNameError ? evalSubjectErrId : undefined}
                    value={evalSubjectName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEvalSubjectName(val);
                      setEvalSubjectNameError(
                        validateSingleLineText(val, {
                          label: "対象人物・商品名",
                          required: true,
                          maxLen: MAX_SHORT_TEXT_LEN,
                        }),
                      );
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) {
                        if (
                          e.key === "Enter" ||
                          e.key === "Escape" ||
                          e.key === "Delete" ||
                          e.key === "Backspace"
                        ) {
                          e.stopPropagation();
                        }
                        return;
                      }
                      if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      if (e.key === "Escape") {
                        if (
                          evalSubjectName !== evalTextLastValid.subjectName ||
                          evalSubjectNameError
                        ) {
                          e.preventDefault();
                          e.stopPropagation();
                          setEvalSubjectName(evalTextLastValid.subjectName);
                          setEvalSubjectNameError(null);
                        }
                      }
                    }}
                    placeholder="対象人物・商品名"
                    className={`h-[26px] w-full rounded-[4px] border bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:outline-none ${
                      evalSubjectNameError
                        ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                        : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                  {evalSubjectNameError && (
                    <span
                      id={evalSubjectErrId}
                      role="alert"
                      aria-live="assertive"
                      className="block break-words text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {evalSubjectNameError}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="style-eval-submit-btn"
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={handleSubmitEvaluation}
                  className="inline-flex h-[28px] shrink-0 items-center gap-1 rounded-[4px] bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:ring-1 enabled:hover:ring-inset enabled:hover:ring-[var(--text-primary)]"
                >
                  <span>評価記録を追加して再判定</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
