import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  FileText,
  FileUp,
  Link2,
  Lock,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  Unlock,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { WorldBibleEntry } from "../bible/worldBibleEngine";
import {
  buildScriptBeatUsageMap,
  computeScriptRevisionImpacts,
  createSampleCafeScriptText,
  type ScriptCutApplyDecision,
  type ScriptDocument,
} from "./scriptStoryboardEngine";
import {
  collectScriptSpeakers,
  exportScriptBreakdownCsv,
  exportScriptBreakdownJson,
  exportScriptBreakdownMarkdown,
  filterScriptDocumentBeats,
  planScriptBreakdownImport,
  type ScriptBeatFilterKind,
  type ScriptImportDuplicatePolicy,
} from "./scriptStoryboardExport";
import type { StoryboardCut } from "./storyboardEngine";
import type { StoryboardHighlightedScriptTarget } from "./storyboardStore";

export type ScriptEditorSubMode = "structured" | "raw";

export interface ScriptStoryboardPanelProps {
  scriptDocument: ScriptDocument | null;
  cuts: readonly StoryboardCut[];
  selectedCutId: string | null;
  bibleEntries: readonly WorldBibleEntry[];
  highlightedTarget: StoryboardHighlightedScriptTarget | null;
  onImportScriptText: (
    rawText: string,
    options?: {
      title?: string;
      bibleEntries?: readonly WorldBibleEntry[];
      replaceExisting?: boolean;
    },
  ) => void;
  onReviseScriptText: (
    rawText: string,
    options?: {
      title?: string;
      bibleEntries?: readonly WorldBibleEntry[];
    },
  ) => void;
  onEditBeatText: (sceneId: string, beatId: string, nextText: string) => void;
  onEditSceneMeta: (sceneId: string, patch: { locationName?: string; timeOfDay?: string }) => void;
  onBindLocation: (sceneId: string, bibleEntryId?: string) => void;
  onBindCharacter: (sceneId: string, speakerName: string, bibleEntryId?: string) => void;
  onAutoBindBible: (bibleEntries: readonly WorldBibleEntry[]) => void;
  onAssignBeatsToNewCut: (
    sceneId: string,
    beatIds: readonly string[],
    bibleEntries: readonly WorldBibleEntry[],
  ) => void;
  onAssignBeatsToExistingCut: (
    cutId: string,
    sceneId: string,
    beatIds: readonly string[],
    bibleEntries: readonly WorldBibleEntry[],
  ) => void;
  onUnassignBeatFromCut: (cutId: string, beatId: string) => void;
  onSetCutDialogueApproved: (cutId: string, approved: boolean) => void;
  onApplyRevisionDecisions: (
    decisions: readonly ScriptCutApplyDecision[],
    bibleEntries: readonly WorldBibleEntry[],
  ) => void;
  onSelectCut: (cutId: string) => void;
  onJumpToCutSource: (cutId: string) => void;
  onClearHighlight: () => void;
}

interface CutDecisionUiState {
  decision: "apply" | "reject";
  allowOverwriteApproved: boolean;
}

const MAX_SCRIPT_BYTES = 1_048_576;
const MAX_JSON_DEPTH = 24;
const MAX_JSON_NODES = 10_000;
const MAX_TITLE_LEN = 80;
const MAX_SCENE_META_LEN = 120;
const MAX_BEAT_LEN = 2000;
const MAX_SEARCH_LEN = 200;
const MAX_RAW_TEXT_LEN = 200_000;
const POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const USE_ISO_LAYOUT_EFFECT = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const EMPTY_CUTS: readonly StoryboardCut[] = [];
const EMPTY_BIBLE_ENTRIES: readonly WorldBibleEntry[] = [];
const EMPTY_IMPACTS: readonly never[] = [];
const EMPTY_UNUSED: readonly never[] = [];

const OPAQUE_DISABLED_BTN =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return unescape(encodeURIComponent(text)).length;
}

function hasSingleLineControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function hasMultiLineControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function normalizeSearchQuery(raw: string): string {
  return raw.replace(/\u3000/g, " ").trim();
}

function validateScriptJsonPayload(rawText: string):
  | {
      readonly ok: true;
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly error: string;
    } {
  if (!rawText.trim()) {
    return { ok: false, error: "取り込む JSON データを入力してください。" };
  }
  if (utf8ByteLength(rawText) > MAX_SCRIPT_BYTES) {
    return { ok: false, error: "共有データが上限（UTF-8 1 MiB）を超えています。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "JSON の形式が正しくありません。" };
  }

  // 非再帰スタックで深さ・ノード数・プロトタイプ汚染・キー制御文字・非有限数値を検査する
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];
  let nodeCount = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    nodeCount += 1;
    if (nodeCount > MAX_JSON_NODES) {
      return { ok: false, error: `共有データの項目数が上限（${MAX_JSON_NODES}）を超えています。` };
    }
    const { value, depth } = current;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return {
          ok: false,
          error: "共有データに非有限数値（Infinity / NaN 相当）が含まれています。",
        };
      }
      continue;
    }
    if (value === null || typeof value !== "object") continue;
    if (depth >= MAX_JSON_DEPTH) {
      return {
        ok: false,
        error: `共有データの入れ子深さが上限（${MAX_JSON_DEPTH}）を超えています。`,
      };
    }
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1 });
      }
      continue;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const key = keys[i];
      if (POLLUTION_KEYS.has(key)) {
        return {
          ok: false,
          error: `安全でないキー「${key}」が含まれているため取り込みを拒否しました。`,
        };
      }
      if (hasSingleLineControlChars(key)) {
        return {
          ok: false,
          error: "共有データのキーに制御文字が含まれているため取り込みを拒否しました。",
        };
      }
      stack.push({ value: record[key], depth: depth + 1 });
    }
  }

  const warnings: string[] = [];
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const scenes = (parsed as Record<string, unknown>).scenes;
    if (Array.isArray(scenes)) {
      const seenCodes = new Set<string>();
      const dupCodes = new Set<string>();
      const seenLocs = new Set<string>();
      const dupLocs = new Set<string>();
      for (const item of scenes) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const sc = item as Record<string, unknown>;
        const code = typeof sc.sceneCode === "string" ? sc.sceneCode.trim() : "";
        const loc = typeof sc.locationName === "string" ? sc.locationName.trim().toLowerCase() : "";
        if (code) {
          if (seenCodes.has(code)) dupCodes.add(code);
          else seenCodes.add(code);
        }
        if (loc) {
          if (seenLocs.has(loc)) dupLocs.add(loc);
          else seenLocs.add(loc);
        }
      }
      if (dupCodes.size > 0) {
        warnings.push(`重複場面コード: ${[...dupCodes].join("・")}`);
      }
      if (dupLocs.size > 0) {
        warnings.push(`重複場所名: ${[...dupLocs].join("・")}`);
      }
    }
  }
  return { ok: true, warnings };
}

function withStableDupKeys<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): Array<{ readonly item: T; readonly key: string }> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = keyOf(item);
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    return { item, key: n === 1 ? base : `${base}::dup${n}` };
  });
}

function getEventRepeat(event: ReactKeyboardEvent | KeyboardEvent): boolean {
  return Boolean(event.repeat || ("nativeEvent" in event && event.nativeEvent?.repeat));
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

export function ScriptStoryboardPanel({
  scriptDocument = null,
  cuts = EMPTY_CUTS,
  selectedCutId = null,
  bibleEntries = EMPTY_BIBLE_ENTRIES,
  highlightedTarget = null,
  onImportScriptText,
  onReviseScriptText,
  onEditBeatText,
  onEditSceneMeta,
  onBindLocation,
  onBindCharacter,
  onAutoBindBible,
  onAssignBeatsToNewCut,
  onAssignBeatsToExistingCut,
  onUnassignBeatFromCut,
  onSetCutDialogueApproved,
  onApplyRevisionDecisions,
  onSelectCut,
  onJumpToCutSource,
  onClearHighlight,
}: ScriptStoryboardPanelProps) {
  const uid = useId();
  const titleInputId = `${uid}-title`;
  const titleErrId = `${uid}-title-err`;
  const rawTextId = `${uid}-raw`;
  const rawTextErrId = `${uid}-raw-err`;
  const searchId = `${uid}-search`;
  const searchErrId = `${uid}-search-err`;
  const exchangeTextId = `${uid}-exchange`;
  const exchangeErrId = `${uid}-exchange-err`;
  const beatInlineErrId = `${uid}-beat-inline-err`;

  const [subMode, setSubMode] = useState<ScriptEditorSubMode>(
    scriptDocument ? "structured" : "raw",
  );
  const [draftTitle, setDraftTitle] = useState(scriptDocument?.title ?? "本編脚本");
  const [draftText, setDraftText] = useState(
    scriptDocument?.rawText ?? createSampleCafeScriptText(),
  );
  const [sceneMetaDrafts, setSceneMetaDrafts] = useState<Record<string, string>>({});
  const [selectedBeatsByScene, setSelectedBeatsByScene] = useState<Record<string, string[]>>({});
  const [editingBeatKey, setEditingBeatKey] = useState<string | null>(null);
  const [editingBeatText, setEditingBeatText] = useState("");
  const [decisionMap, setDecisionMap] = useState<Record<string, CutDecisionUiState>>({});
  const [beatSearchQuery, setBeatSearchQuery] = useState("");
  const [beatKindFilter, setBeatKindFilter] = useState<ScriptBeatFilterKind>("all");
  const [beatSpeakerFilter, setBeatSpeakerFilter] = useState("");
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeText, setExchangeText] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<ScriptImportDuplicatePolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [globalAlert, setGlobalAlert] = useState<string | null>(null);
  const [focusedFieldKey, setFocusedFieldKey] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const fileLoadTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const opLocksRef = useRef(new Set<string>());
  const focusedFieldRef = useRef<string | null>(null);
  const revertingFieldRef = useRef<string | null>(null);
  const dirtyFieldsRef = useRef(new Set<string>());
  const lastValidRef = useRef<Record<string, string>>({});
  const prevScriptIdRef = useRef<string | null>(scriptDocument?.scriptId ?? null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fileLoadTokenRef.current += 1;
      if (activeReaderRef.current) {
        try {
          activeReaderRef.current.abort();
        } catch {
          // ignore abort errors
        }
        activeReaderRef.current = null;
      }
    };
  }, []);

  const setFieldError = useCallback((key: string, msg: string | null) => {
    setFieldErrors((prev) => {
      if (msg === null) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === msg) return prev;
      return { ...prev, [key]: msg };
    });
  }, []);

  const runLockedSync = useCallback((op: string, targetId: string, fn: () => void) => {
    const lockKey = `${op}:${targetId}`;
    if (opLocksRef.current.has(lockKey)) return;
    opLocksRef.current.add(lockKey);
    let threw = false;
    try {
      fn();
    } catch (err) {
      threw = true;
      opLocksRef.current.delete(lockKey);
      if (mountedRef.current) {
        setGlobalAlert(formatErrorMessage(err, "操作の実行中にエラーが発生しました。"));
      }
    } finally {
      if (!threw) {
        queueMicrotask(() => {
          opLocksRef.current.delete(lockKey);
        });
      }
    }
  }, []);

  // 脚本切替・null遷移時の全初期化と、同一脚本外部更新時の編集中下書き保護
  useEffect(() => {
    const nextScriptId = scriptDocument?.scriptId ?? null;
    if (nextScriptId !== prevScriptIdRef.current) {
      prevScriptIdRef.current = nextScriptId;
      fileLoadTokenRef.current += 1;
      if (activeReaderRef.current) {
        try {
          activeReaderRef.current.abort();
        } catch {
          // ignore
        }
        activeReaderRef.current = null;
      }
      dirtyFieldsRef.current.clear();
      lastValidRef.current = {};
      focusedFieldRef.current = null;
      setFocusedFieldKey(null);
      setSceneMetaDrafts({});
      setSelectedBeatsByScene({});
      setEditingBeatKey(null);
      setEditingBeatText("");
      setDecisionMap({});
      setBeatSearchQuery("");
      setBeatKindFilter("all");
      setBeatSpeakerFilter("");
      setExchangeText("");
      setExchangeFeedback(null);
      setFieldErrors({});
      setGlobalAlert(null);
      if (scriptDocument) {
        setDraftTitle(scriptDocument.title);
        setDraftText(scriptDocument.rawText);
      } else {
        setDraftTitle("本編脚本");
        setDraftText(createSampleCafeScriptText());
        setSubMode("raw");
      }
      return;
    }

    if (!scriptDocument) return;
    if (!dirtyFieldsRef.current.has("draft-title") && focusedFieldRef.current !== "draft-title") {
      setDraftTitle(scriptDocument.title);
    }
    if (!dirtyFieldsRef.current.has("draft-text") && focusedFieldRef.current !== "draft-text") {
      setDraftText(scriptDocument.rawText);
    }

    const validSceneIds = new Set(scriptDocument.scenes.map((s) => s.sceneId));
    const validBeatIds = new Set(
      scriptDocument.scenes.flatMap((s) => s.beats.map((b) => b.beatId)),
    );
    setSceneMetaDrafts((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        const sceneId = k.slice(0, k.lastIndexOf(":"));
        if (validSceneIds.has(sceneId)) {
          next[k] = v;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setSelectedBeatsByScene((prev) => {
      let changed = false;
      const next: Record<string, string[]> = {};
      for (const [sId, bIds] of Object.entries(prev)) {
        if (!validSceneIds.has(sId)) {
          changed = true;
          continue;
        }
        const filtered = bIds.filter((id) => validBeatIds.has(id));
        if (filtered.length !== bIds.length) changed = true;
        if (filtered.length > 0) next[sId] = filtered;
      }
      return changed ? next : prev;
    });
    setEditingBeatKey((prev) => {
      if (prev && !validBeatIds.has(prev)) {
        dirtyFieldsRef.current.delete("beat-inline");
        delete lastValidRef.current["beat-inline"];
        setEditingBeatText("");
        return null;
      }
      return prev;
    });
    for (const key of [...dirtyFieldsRef.current]) {
      if (key.endsWith(":loc") || key.endsWith(":time")) {
        const sId = key.slice(0, key.lastIndexOf(":"));
        if (!validSceneIds.has(sId)) {
          dirtyFieldsRef.current.delete(key);
          delete lastValidRef.current[key];
        }
      }
    }
    setFieldErrors((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [key, val] of Object.entries(prev)) {
        if (key.endsWith(":loc") || key.endsWith(":time")) {
          const sId = key.slice(0, key.lastIndexOf(":"));
          if (!validSceneIds.has(sId)) {
            changed = true;
            continue;
          }
        } else if (key === "beat-inline") {
          const curBeatId = editingBeatKey;
          if (!curBeatId || !validBeatIds.has(curBeatId)) {
            changed = true;
            continue;
          }
        }
        next[key] = val;
      }
      return changed ? next : prev;
    });
  }, [editingBeatKey, scriptDocument]);

  useEffect(() => {
    if (highlightedTarget && subMode === "raw") {
      setSubMode("structured");
    }
  }, [highlightedTarget, subMode]);

  const selectedCut = useMemo(
    () => cuts.find((c) => c.cutId === selectedCutId) ?? cuts[0] ?? null,
    [cuts, selectedCutId],
  );

  const locationBibleOptions = useMemo(() => {
    const locations = bibleEntries.filter((e) => e.kind === "location");
    const others = bibleEntries.filter((e) => e.kind !== "location");
    return [...locations, ...others];
  }, [bibleEntries]);

  const characterBibleOptions = useMemo(() => {
    const characters = bibleEntries.filter((e) => e.kind === "character");
    const others = bibleEntries.filter((e) => e.kind !== "character");
    return [...characters, ...others];
  }, [bibleEntries]);

  const bibleById = useMemo(
    () => new Map(bibleEntries.map((entry) => [entry.entryId, entry])),
    [bibleEntries],
  );

  const usageMap = useMemo(
    () => (scriptDocument ? buildScriptBeatUsageMap(scriptDocument, cuts) : {}),
    [scriptDocument, cuts],
  );

  const impactSummary = useMemo(
    () => (scriptDocument ? computeScriptRevisionImpacts(scriptDocument, cuts) : null),
    [scriptDocument, cuts],
  );

  const impactedCuts = impactSummary?.impactedCuts ?? EMPTY_IMPACTS;
  const unusedBeats = impactSummary?.unusedBeats ?? EMPTY_UNUSED;

  useEffect(() => {
    setDecisionMap((prev) => {
      const prevKeys = Object.keys(prev);
      if (impactedCuts.length === 0 && prevKeys.length === 0) return prev;
      let changed = impactedCuts.length !== prevKeys.length;
      const next: Record<string, CutDecisionUiState> = {};
      for (const impact of impactedCuts) {
        const existing = prev[impact.cutId];
        if (existing) {
          next[impact.cutId] = existing;
        } else {
          changed = true;
          next[impact.cutId] = {
            decision: impact.defaultSelectedForApply ? "apply" : "reject",
            allowOverwriteApproved: false,
          };
        }
      }
      return changed ? next : prev;
    });
  }, [impactedCuts]);

  const linkedCuts = useMemo(() => {
    if (!scriptDocument) return [];
    return cuts.filter((c) => c.scriptLink?.scriptId === scriptDocument.scriptId);
  }, [cuts, scriptDocument]);

  const handleFieldFocus = (fieldKey: string, currentValue: string) => {
    focusedFieldRef.current = fieldKey;
    setFocusedFieldKey(fieldKey);
    if (!(fieldKey in lastValidRef.current)) {
      lastValidRef.current[fieldKey] = currentValue;
    }
  };

  const handleFieldBlur = (fieldKey: string) => {
    if (focusedFieldRef.current === fieldKey) {
      focusedFieldRef.current = null;
      setFocusedFieldKey(null);
    }
  };

  const blurActiveDocumentElement = () => {
    if (typeof document !== "undefined") {
      const active = document.activeElement as { blur?: () => void } | null;
      if (active && typeof active.blur === "function") {
        active.blur();
      }
    }
  };

  const revertField = (fieldKey: string): boolean => {
    const isDirty = dirtyFieldsRef.current.has(fieldKey) || Boolean(fieldErrors[fieldKey]);
    if (!isDirty) return false;
    const fallback = lastValidRef.current[fieldKey];
    dirtyFieldsRef.current.delete(fieldKey);
    setFieldError(fieldKey, null);
    if (fieldKey === "draft-title") {
      setDraftTitle(fallback ?? scriptDocument?.title ?? "本編脚本");
    } else if (fieldKey === "draft-text") {
      setDraftText(fallback ?? scriptDocument?.rawText ?? createSampleCafeScriptText());
    } else if (fieldKey === "beat-search") {
      setBeatSearchQuery(fallback ?? "");
    } else if (fieldKey === "exchange-text") {
      setExchangeText(fallback ?? "");
      setExchangeFeedback(null);
    } else if (fieldKey === "beat-inline") {
      setEditingBeatText(fallback ?? "");
    } else if (fieldKey.includes(":loc") || fieldKey.includes(":time")) {
      setSceneMetaDrafts((prev) => {
        if (!(fieldKey in prev)) return prev;
        const next = { ...prev };
        delete next[fieldKey];
        return next;
      });
    } else {
      return false;
    }
    delete lastValidRef.current[fieldKey];
    focusedFieldRef.current = null;
    setFocusedFieldKey(null);
    revertingFieldRef.current = fieldKey;
    try {
      blurActiveDocumentElement();
    } finally {
      if (revertingFieldRef.current === fieldKey) {
        revertingFieldRef.current = null;
      }
    }
    return true;
  };

  // 毎レンダー更新して capture 経路 Escape での stale closure を排除する
  const revertActiveDraftRef = useRef<() => boolean>(() => false);
  revertActiveDraftRef.current = () => {
    const key = focusedFieldRef.current;
    if (!key) return false;
    return revertField(key);
  };

  const handleEscapeLayerRef = useRef<() => void>(() => {});
  handleEscapeLayerRef.current = () => {
    if (
      typeof window !== "undefined" &&
      (window.event as KeyboardEvent | undefined)?.repeat === true
    ) {
      return;
    }
    if (revertActiveDraftRef.current()) return;
    if (editingBeatKey !== null) {
      dirtyFieldsRef.current.delete("beat-inline");
      delete lastValidRef.current["beat-inline"];
      setFieldError("beat-inline", null);
      setEditingBeatKey(null);
      setEditingBeatText("");
      return;
    }
    if (exchangeOpen) {
      setExchangeOpen(false);
    }
  };

  const isFocusedFieldDirtyOrInvalid = Boolean(
    focusedFieldKey &&
      (dirtyFieldsRef.current.has(focusedFieldKey) || Boolean(fieldErrors[focusedFieldKey])),
  );
  // 不可視の exchangeFeedback（ドロワー閉時）は Escape 登録条件に含めない
  const hasDismissibleLayer =
    exchangeOpen || editingBeatKey !== null || isFocusedFieldDirtyOrInvalid;

  USE_ISO_LAYOUT_EFFECT(() => {
    if (!hasDismissibleLayer) return;
    return registerModalEscapeHandler(() => {
      handleEscapeLayerRef.current();
    });
  }, [hasDismissibleLayer]);

  const validateAndCommitTitle = (rawTitle: string): boolean => {
    if (hasSingleLineControlChars(rawTitle)) {
      setFieldError("draft-title", "脚本タイトルに制御文字は使用できません。");
      return false;
    }
    if (rawTitle.length > MAX_TITLE_LEN) {
      setFieldError(
        "draft-title",
        `脚本タイトルは ${MAX_TITLE_LEN} 文字以内で入力してください（現在 ${rawTitle.length} 文字）。`,
      );
      return false;
    }
    setFieldError("draft-title", null);
    return true;
  };

  const validateRawScriptText = (raw: string): string | null => {
    if (!raw.trim()) return "脚本本文を入力してください。";
    if (hasMultiLineControlChars(raw)) return "脚本本文に使用できない制御文字が含まれています。";
    if (raw.length > MAX_RAW_TEXT_LEN) {
      return `脚本本文は ${MAX_RAW_TEXT_LEN} 文字以内で入力してください（現在 ${raw.length} 文字）。`;
    }
    if (utf8ByteLength(raw) > MAX_SCRIPT_BYTES) {
      return "脚本本文が上限（UTF-8 1 MiB）を超えています。";
    }
    return null;
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_SCRIPT_BYTES) {
      setGlobalAlert("ファイルサイズが上限（UTF-8 1 MiB）を超えているため読み込みを中止しました。");
      return;
    }
    const token = fileLoadTokenRef.current + 1;
    fileLoadTokenRef.current = token;
    if (activeReaderRef.current) {
      try {
        activeReaderRef.current.abort();
      } catch {
        // ignore
      }
      activeReaderRef.current = null;
    }
    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (!mountedRef.current || fileLoadTokenRef.current !== token) return;
      activeReaderRef.current = null;
      if (typeof reader.result !== "string") {
        setGlobalAlert("ファイルをテキストとして読み込めませんでした。");
        return;
      }
      const textErr = validateRawScriptText(reader.result);
      if (textErr) {
        setGlobalAlert(`ファイル取込を中止しました: ${textErr}`);
        return;
      }
      const cleanTitle = file.name.replace(/\.(txt|md|fountain)$/i, "").trim() || "取込脚本";
      if (hasSingleLineControlChars(cleanTitle) || cleanTitle.length > MAX_TITLE_LEN) {
        setGlobalAlert(`ファイル名タイトルが不正または ${MAX_TITLE_LEN} 文字を超えています。`);
        return;
      }
      const prevTitle = draftTitle;
      const prevText = draftText;
      const prevMode = subMode;
      runLockedSync("import-file", cleanTitle, () => {
        try {
          onImportScriptText(reader.result as string, {
            title: cleanTitle,
            bibleEntries,
            replaceExisting: true,
          });
          dirtyFieldsRef.current.delete("draft-title");
          dirtyFieldsRef.current.delete("draft-text");
          setFieldError("draft-title", null);
          setFieldError("draft-text", null);
          setGlobalAlert(null);
          setDraftTitle(cleanTitle);
          setDraftText(reader.result as string);
          setSubMode("structured");
        } catch (err) {
          setDraftTitle(prevTitle);
          setDraftText(prevText);
          setSubMode(prevMode);
          throw err;
        }
      });
    };
    reader.onerror = () => {
      if (!mountedRef.current || fileLoadTokenRef.current !== token) return;
      activeReaderRef.current = null;
      setGlobalAlert("ファイルの読み込み中にエラーが発生しました。");
    };
    reader.onabort = () => {
      if (activeReaderRef.current === reader) {
        activeReaderRef.current = null;
      }
      if (mountedRef.current && fileLoadTokenRef.current === token) {
        setGlobalAlert("ファイルの読み込みが中断されました。");
      }
    };
    try {
      reader.readAsText(file);
    } catch {
      activeReaderRef.current = null;
      setGlobalAlert("ファイルの読み込みを開始できませんでした。");
    }
  };

  const handleLoadSample = () => {
    const sample = createSampleCafeScriptText();
    const prevTitle = draftTitle;
    const prevText = draftText;
    const prevMode = subMode;
    runLockedSync("load-sample", scriptDocument?.scriptId ?? "none", () => {
      try {
        onImportScriptText(sample, {
          title: "喫茶店と路地裏・サンプル脚本",
          bibleEntries,
          replaceExisting: true,
        });
        dirtyFieldsRef.current.delete("draft-title");
        dirtyFieldsRef.current.delete("draft-text");
        setFieldError("draft-title", null);
        setFieldError("draft-text", null);
        setGlobalAlert(null);
        setDraftTitle("喫茶店と路地裏・サンプル脚本");
        setDraftText(sample);
        setSubMode("structured");
      } catch (err) {
        setDraftTitle(prevTitle);
        setDraftText(prevText);
        setSubMode(prevMode);
        throw err;
      }
    });
  };

  const handleSaveRevision = () => {
    if (!validateAndCommitTitle(draftTitle)) {
      setGlobalAlert(
        `脚本タイトルの入力を確認してください（${MAX_TITLE_LEN} 文字以内・制御文字不可）。`,
      );
      return;
    }
    const textErr = validateRawScriptText(draftText);
    if (textErr) {
      setFieldError("draft-text", textErr);
      setGlobalAlert(textErr);
      return;
    }
    const prevMode = subMode;
    runLockedSync("save-revision", scriptDocument?.scriptId ?? "new", () => {
      try {
        onReviseScriptText(draftText, {
          title: draftTitle,
          bibleEntries,
        });
        dirtyFieldsRef.current.delete("draft-title");
        dirtyFieldsRef.current.delete("draft-text");
        delete lastValidRef.current["draft-title"];
        delete lastValidRef.current["draft-text"];
        setFieldError("draft-title", null);
        setFieldError("draft-text", null);
        setGlobalAlert(null);
        setSubMode("structured");
      } catch (err) {
        setSubMode(prevMode);
        throw err;
      }
    });
  };

  const handleImportAsNew = () => {
    if (!validateAndCommitTitle(draftTitle)) {
      setGlobalAlert(
        `脚本タイトルの入力を確認してください（${MAX_TITLE_LEN} 文字以内・制御文字不可）。`,
      );
      return;
    }
    const textErr = validateRawScriptText(draftText);
    if (textErr) {
      setFieldError("draft-text", textErr);
      setGlobalAlert(textErr);
      return;
    }
    const prevMode = subMode;
    runLockedSync("import-new", scriptDocument?.scriptId ?? "new", () => {
      try {
        onImportScriptText(draftText, {
          title: draftTitle,
          bibleEntries,
          replaceExisting: true,
        });
        dirtyFieldsRef.current.delete("draft-title");
        dirtyFieldsRef.current.delete("draft-text");
        delete lastValidRef.current["draft-title"];
        delete lastValidRef.current["draft-text"];
        setFieldError("draft-title", null);
        setFieldError("draft-text", null);
        setGlobalAlert(null);
        setSubMode("structured");
      } catch (err) {
        setSubMode(prevMode);
        throw err;
      }
    });
  };

  const commitSceneMetaField = (sceneId: string, field: "loc" | "time", currentValue: string) => {
    const key = `${sceneId}:${field}`;
    const raw = sceneMetaDrafts[key];
    if (raw === undefined) return;
    if (hasSingleLineControlChars(raw)) {
      setFieldError(key, "制御文字は使用できません。");
      return;
    }
    if (raw.length > MAX_SCENE_META_LEN) {
      setFieldError(
        key,
        `${MAX_SCENE_META_LEN} 文字以内で入力してください（現在 ${raw.length} 文字）。`,
      );
      return;
    }
    setFieldError(key, null);
    if (raw === currentValue) {
      dirtyFieldsRef.current.delete(key);
      delete lastValidRef.current[key];
      setSceneMetaDrafts((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }
    runLockedSync(`scene-meta-${field}`, sceneId, () => {
      onEditSceneMeta(sceneId, field === "loc" ? { locationName: raw } : { timeOfDay: raw });
      dirtyFieldsRef.current.delete(key);
      delete lastValidRef.current[key];
      setGlobalAlert(null);
      setSceneMetaDrafts((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    });
  };

  const commitInlineBeat = (sceneId: string, beatId: string) => {
    const raw = editingBeatText;
    if (!raw.trim()) {
      setFieldError("beat-inline", "セリフ・ト書きの本文を入力してください。");
      return;
    }
    if (hasSingleLineControlChars(raw)) {
      setFieldError("beat-inline", "制御文字は使用できません。");
      return;
    }
    if (raw.length > MAX_BEAT_LEN) {
      setFieldError(
        "beat-inline",
        `${MAX_BEAT_LEN} 文字以内で入力してください（現在 ${raw.length} 文字）。`,
      );
      return;
    }
    const prevKey = editingBeatKey;
    const prevText = editingBeatText;
    runLockedSync("edit-beat", beatId, () => {
      try {
        onEditBeatText(sceneId, beatId, raw);
        dirtyFieldsRef.current.delete("beat-inline");
        delete lastValidRef.current["beat-inline"];
        setFieldError("beat-inline", null);
        setGlobalAlert(null);
        setEditingBeatKey(null);
        setEditingBeatText("");
      } catch (err) {
        setEditingBeatKey(prevKey);
        setEditingBeatText(prevText);
        throw err;
      }
    });
  };

  const toggleBeatSelection = (sceneId: string, beatId: string) => {
    setSelectedBeatsByScene((prev) => {
      const current = prev[sceneId] ?? [];
      const exists = current.includes(beatId);
      return {
        ...prev,
        [sceneId]: exists ? current.filter((id) => id !== beatId) : [...current, beatId],
      };
    });
  };

  const clearSceneSelection = (sceneId: string) => {
    setSelectedBeatsByScene((prev) => {
      if (!prev[sceneId]?.length) return prev;
      const next = { ...prev };
      delete next[sceneId];
      return next;
    });
  };

  const setCutDecision = (cutId: string, patch: Partial<CutDecisionUiState>) => {
    setDecisionMap((prev) => {
      const current = prev[cutId] ?? { decision: "reject", allowOverwriteApproved: false };
      return {
        ...prev,
        [cutId]: {
          ...current,
          ...patch,
        },
      };
    });
  };

  const handleApplyAllDecisions = () => {
    const decisions: ScriptCutApplyDecision[] = impactedCuts.map((impact) => {
      const state = decisionMap[impact.cutId] ?? {
        decision: impact.defaultSelectedForApply ? "apply" : "reject",
        allowOverwriteApproved: false,
      };
      return {
        cutId: impact.cutId,
        decision: state.decision,
        allowOverwriteApproved: impact.isApprovedProtected ? state.allowOverwriteApproved : true,
        applyStageMeta: true,
      };
    });
    runLockedSync("apply-decisions", scriptDocument?.scriptId ?? "none", () => {
      onApplyRevisionDecisions(decisions, bibleEntries);
      setGlobalAlert(null);
    });
  };

  const applySelectedCount = impactedCuts.filter((impact) => {
    const state = decisionMap[impact.cutId];
    if (!state) return impact.defaultSelectedForApply;
    if (state.decision !== "apply") return false;
    return !impact.isApprovedProtected || state.allowOverwriteApproved;
  }).length;

  const rejectSelectedCount = impactedCuts.length - applySelectedCount;
  const totalBeatsCount =
    scriptDocument?.scenes.reduce((sum, scene) => sum + scene.beats.length, 0) ?? 0;

  const availableSpeakers = useMemo(() => collectScriptSpeakers(scriptDocument), [scriptDocument]);

  const filteredResult = useMemo(
    () =>
      scriptDocument
        ? filterScriptDocumentBeats(scriptDocument, usageMap, {
            query: normalizeSearchQuery(beatSearchQuery),
            kind: beatKindFilter,
            speaker: beatSpeakerFilter,
          })
        : null,
    [scriptDocument, usageMap, beatSearchQuery, beatKindFilter, beatSpeakerFilter],
  );

  const handleClearBeatFilters = () => {
    dirtyFieldsRef.current.delete("beat-search");
    delete lastValidRef.current["beat-search"];
    setFieldError("beat-search", null);
    setBeatSearchQuery("");
    setBeatKindFilter("all");
    setBeatSpeakerFilter("");
  };

  const handleExportMarkdown = () => {
    if (!scriptDocument) {
      setExchangeFeedback({ kind: "error", text: "書き出す脚本がまだ取り込まれていません。" });
      return;
    }
    runLockedSync("export-md", scriptDocument.scriptId, () => {
      setExchangeText(exportScriptBreakdownMarkdown(scriptDocument, usageMap));
      setFieldError("exchange-text", null);
      setExchangeFeedback({
        kind: "ok",
        text: "打ち合わせ向けの文書（Markdown）を書き出しました。",
      });
    });
  };

  const handleExportCsv = () => {
    if (!scriptDocument) {
      setExchangeFeedback({ kind: "error", text: "書き出す脚本がまだ取り込まれていません。" });
      return;
    }
    runLockedSync("export-csv", scriptDocument.scriptId, () => {
      setExchangeText(exportScriptBreakdownCsv(scriptDocument, usageMap));
      setFieldError("exchange-text", null);
      setExchangeFeedback({
        kind: "ok",
        text: "表計算ソフト向けの一覧表（CSV・UTF-8 BOM付・数式防御済）を書き出しました。",
      });
    });
  };

  const handleExportJson = () => {
    if (!scriptDocument) {
      setExchangeFeedback({ kind: "error", text: "書き出す脚本がまだ取り込まれていません。" });
      return;
    }
    runLockedSync("export-json", scriptDocument.scriptId, () => {
      setExchangeText(exportScriptBreakdownJson(scriptDocument, usageMap));
      setFieldError("exchange-text", null);
      setExchangeFeedback({
        kind: "ok",
        text: "共有データ（JSON・内部識別子なし）を書き出しました。",
      });
    });
  };

  const handleImportJson = () => {
    runLockedSync("import-json", scriptDocument?.scriptId ?? "none", () => {
      const guard = validateScriptJsonPayload(exchangeText);
      if (!guard.ok) {
        setFieldError("exchange-text", guard.error);
        setExchangeFeedback({ kind: "error", text: guard.error });
        return;
      }
      const plan = planScriptBreakdownImport(scriptDocument, exchangeText, duplicatePolicy);
      if (plan.error) {
        setFieldError("exchange-text", plan.error);
        setExchangeFeedback({ kind: "error", text: plan.error });
        return;
      }
      const warningParts = [...guard.warnings];
      if (!plan.shouldApply) {
        warningParts.unshift(
          "取り込める新規・更新場面が 0 件のため反映しませんでした（下書きを保持）",
        );
        const msg = `${warningParts.join(" / ")} / ${plan.summary}`;
        setFieldError("exchange-text", msg);
        setExchangeFeedback({ kind: "error", text: msg });
        return;
      }
      if (plan.rawText) {
        const prevMode = subMode;
        try {
          if (plan.mode === "revise" && scriptDocument) {
            onReviseScriptText(plan.rawText, { title: plan.title, bibleEntries });
          } else {
            onImportScriptText(plan.rawText, {
              title: plan.title,
              bibleEntries,
              replaceExisting: true,
            });
          }
          setSubMode("structured");
        } catch (err) {
          setSubMode(prevMode);
          const msg = formatErrorMessage(err, "共有データの反映中にエラーが発生しました。");
          setFieldError("exchange-text", msg);
          setExchangeFeedback({ kind: "error", text: msg });
          throw err;
        }
      }
      dirtyFieldsRef.current.delete("exchange-text");
      delete lastValidRef.current["exchange-text"];
      setFieldError("exchange-text", null);
      setGlobalAlert(null);
      const warnSuffix = warningParts.length > 0 ? `（注意: ${warningParts.join(" / ")}）` : "";
      setExchangeFeedback({ kind: "ok", text: `取込完了: ${plan.summary}${warnSuffix}` });
    });
  };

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
    if (event.key === "Enter") {
      event.stopPropagation();
      if (onEnter) {
        event.preventDefault();
        onEnter();
      }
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

  return (
    <div
      data-testid="script-storyboard-panel"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--bg-canvas)] text-[var(--text-primary)] lg:flex-row lg:overflow-hidden"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,text/plain,text/markdown"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Left Pane: Script Import / Structured Scenes / World Bible Binding / Beat Allocation */}
      <section
        data-testid="script-editor-pane"
        aria-label="脚本・場面構造と設定紐づけ"
        className="flex min-h-0 w-full min-w-0 flex-col overflow-hidden border-b border-[var(--border-default)] bg-[var(--bg-canvas)] lg:w-[55%] lg:border-r lg:border-b-0"
      >
        {/* Left Pane Toolbar */}
        <div className="flex min-h-[32px] shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px]">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
            <span className="min-w-0 break-words font-semibold text-[var(--text-primary)]">
              {scriptDocument ? scriptDocument.title : "脚本未取込"}
            </span>
            {scriptDocument && (
              <span
                data-testid="script-revision-badge"
                className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-1.5 py-0 text-[10px] font-bold tabular-nums text-[var(--tone-blue-fg)]"
              >
                rev.{scriptDocument.revisionNumber}
              </span>
            )}
            <div className="flex shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
              <button
                type="button"
                data-testid="script-submode-structured-btn"
                aria-pressed={subMode === "structured"}
                onKeyDown={guardButtonKeyDown}
                onClick={() => setSubMode("structured")}
                className={`min-h-[18px] rounded-[2px] px-1.5 text-[10px] font-semibold transition-colors ${
                  subMode === "structured"
                    ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                構造化・割当
              </button>
              <button
                type="button"
                data-testid="script-submode-raw-btn"
                aria-pressed={subMode === "raw"}
                onKeyDown={guardButtonKeyDown}
                onClick={() => setSubMode("raw")}
                className={`min-h-[18px] rounded-[2px] px-1.5 text-[10px] font-semibold transition-colors ${
                  subMode === "raw"
                    ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                原文編集・改訂
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="script-import-file-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={() => fileInputRef.current?.click()}
              className="flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <FileUp className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span>取込</span>
            </button>
            <button
              type="button"
              data-testid="script-load-sample-btn"
              onKeyDown={guardButtonKeyDown}
              onClick={handleLoadSample}
              className="flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--status-warn)]" />
              <span>サンプル</span>
            </button>
            {bibleEntries.length > 0 && scriptDocument && (
              <button
                type="button"
                data-testid="script-autobind-bible-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={() =>
                  runLockedSync("autobind", scriptDocument.scriptId, () => {
                    onAutoBindBible(bibleEntries);
                    setGlobalAlert(null);
                  })
                }
                title="場所・登場人物を既存の設定資料へ自動照合"
                className="flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Link2 className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                <span>設定照合</span>
              </button>
            )}
            <button
              type="button"
              data-testid="script-exchange-toggle-btn"
              aria-expanded={exchangeOpen}
              onKeyDown={guardButtonKeyDown}
              onClick={() => setExchangeOpen((prev) => !prev)}
              className={`flex min-h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                exchangeOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Share2 className="h-3 w-3 shrink-0" />
              <span>書出・共有</span>
            </button>
          </div>
        </div>

        {/* Always-Visible Alert Banner (file errors when drawer closed, callback failures) */}
        {globalAlert && (
          <div
            role="alert"
            data-testid="script-global-alert"
            className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
          >
            <span className="min-w-0 break-words">{globalAlert}</span>
            <button
              type="button"
              aria-label="エラー通知を閉じる"
              onKeyDown={guardButtonKeyDown}
              onClick={() => setGlobalAlert(null)}
              className="shrink-0 rounded-[2px] px-1 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Collapsible 3-Format Export & Safe JSON Import Drawer */}
        {exchangeOpen && (
          <div
            data-testid="script-exchange-drawer"
            className="shrink-0 space-y-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="script-export-md-btn"
                  onKeyDown={guardButtonKeyDown}
                  onClick={handleExportMarkdown}
                  className="flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>MD書出</span>
                </button>
                <button
                  type="button"
                  data-testid="script-export-csv-btn"
                  onKeyDown={guardButtonKeyDown}
                  onClick={handleExportCsv}
                  className="flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>CSV書出</span>
                </button>
                <button
                  type="button"
                  data-testid="script-export-json-btn"
                  onKeyDown={guardButtonKeyDown}
                  onClick={handleExportJson}
                  className="flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  <span>JSON書出</span>
                </button>
                <button
                  type="button"
                  data-testid="script-import-json-btn"
                  onKeyDown={guardButtonKeyDown}
                  onClick={handleImportJson}
                  className="flex min-h-[22px] items-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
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
                      data-testid={`script-dup-policy-${opt.id}`}
                      aria-pressed={selected}
                      onKeyDown={guardButtonKeyDown}
                      onClick={() => setDuplicatePolicy(opt.id)}
                      className={`min-h-[20px] rounded-[2px] border px-1.5 text-[10px] font-medium ${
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

            {exchangeFeedback &&
              (exchangeFeedback.kind === "error" ? (
                <div
                  role="alert"
                  id={exchangeErrId}
                  data-testid="script-exchange-feedback"
                  className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  {exchangeFeedback.text}
                </div>
              ) : (
                <output
                  data-testid="script-exchange-feedback"
                  className="block min-w-0 break-words rounded-[2px] border border-[var(--status-ok)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] text-[var(--status-ok)]"
                >
                  {exchangeFeedback.text}
                </output>
              ))}

            <textarea
              id={exchangeTextId}
              data-testid="script-exchange-textarea"
              aria-label="脚本分解データ（Markdown / CSV / JSON）"
              aria-invalid={Boolean(fieldErrors["exchange-text"]) || undefined}
              aria-describedby={
                exchangeFeedback?.kind === "error" && fieldErrors["exchange-text"]
                  ? exchangeErrId
                  : undefined
              }
              value={exchangeText}
              onFocus={() => handleFieldFocus("exchange-text", exchangeText)}
              onBlur={() => handleFieldBlur("exchange-text")}
              onChange={(e) => {
                dirtyFieldsRef.current.add("exchange-text");
                setExchangeText(e.currentTarget.value);
                if (fieldErrors["exchange-text"]) setFieldError("exchange-text", null);
              }}
              onKeyDown={(e) =>
                guardInputKeyDown(e, undefined, () => {
                  revertField("exchange-text");
                })
              }
              placeholder="書き出し結果、または読み込む JSON 共有データを貼り付け"
              rows={4}
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>
        )}

        {/* Highlight Banner when jumping from a Cut to Script Source */}
        {highlightedTarget && (
          <div
            data-testid="script-source-jump-banner"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2.5 py-1 text-[10px] text-[var(--text-primary)]"
          >
            <span className="min-w-0 break-words font-medium">
              出典表示中:{" "}
              <strong>
                {cuts.find((c) => c.cutId === highlightedTarget.cutId)?.cutCode ?? "選択カット"}
              </strong>{" "}
              に紐づく場面・{highlightedTarget.beatIds.length}ビートを強調表示しています
            </span>
            <button
              type="button"
              onKeyDown={guardButtonKeyDown}
              onClick={() =>
                runLockedSync("clear-highlight", highlightedTarget.cutId ?? "none", () => {
                  onClearHighlight();
                })
              }
              className="flex min-h-[18px] shrink-0 items-center gap-0.5 rounded-[2px] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-2.5 w-2.5" />
              解除
            </button>
          </div>
        )}

        {/* Left Pane Body */}
        {subMode === "raw" || !scriptDocument ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor={titleInputId}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-[10px]"
              >
                <span className="shrink-0 font-semibold text-[var(--text-secondary)]">
                  脚本タイトル
                </span>
                <input
                  id={titleInputId}
                  type="text"
                  data-testid="script-title-input"
                  aria-invalid={Boolean(fieldErrors["draft-title"]) || undefined}
                  aria-describedby={fieldErrors["draft-title"] ? titleErrId : undefined}
                  value={draftTitle}
                  onFocus={() => handleFieldFocus("draft-title", draftTitle)}
                  onBlur={() => {
                    if (revertingFieldRef.current !== "draft-title") {
                      validateAndCommitTitle(draftTitle);
                    }
                    handleFieldBlur("draft-title");
                  }}
                  onChange={(e) => {
                    dirtyFieldsRef.current.add("draft-title");
                    setDraftTitle(e.target.value);
                    if (fieldErrors["draft-title"]) validateAndCommitTitle(e.target.value);
                  }}
                  onKeyDown={(e) =>
                    guardInputKeyDown(e, undefined, () => {
                      revertField("draft-title");
                    })
                  }
                  placeholder="例: 第1話 喫茶店シーン"
                  className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </label>
              <span className="min-w-0 break-words text-[10px] text-[var(--text-muted)]">
                書式: ○ 場所・時間帯 / 話者「セリフ」 / （ト書き）
              </span>
            </div>
            {fieldErrors["draft-title"] && (
              <div
                id={titleErrId}
                role="alert"
                className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {fieldErrors["draft-title"]}
              </div>
            )}

            <textarea
              id={rawTextId}
              data-testid="script-raw-textarea"
              aria-label="脚本原文"
              aria-invalid={Boolean(fieldErrors["draft-text"]) || undefined}
              aria-describedby={fieldErrors["draft-text"] ? rawTextErrId : undefined}
              value={draftText}
              onFocus={() => handleFieldFocus("draft-text", draftText)}
              onBlur={() => handleFieldBlur("draft-text")}
              onChange={(e) => {
                dirtyFieldsRef.current.add("draft-text");
                setDraftText(e.target.value);
                if (fieldErrors["draft-text"]) {
                  setFieldError("draft-text", validateRawScriptText(e.target.value));
                }
              }}
              onKeyDown={(e) =>
                guardInputKeyDown(e, undefined, () => {
                  revertField("draft-text");
                })
              }
              placeholder={
                "○ 喫茶店・夕方\nアオイ「新しいコーヒー豆を試してみよう」\n（カウンター越しに笑顔を見せる）"
              }
              className="min-h-[160px] flex-1 resize-none rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            {fieldErrors["draft-text"] && (
              <div
                id={rawTextErrId}
                role="alert"
                className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {fieldErrors["draft-text"]}
              </div>
            )}

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words text-[10px] text-[var(--text-secondary)]">
                {scriptDocument
                  ? `改訂保存すると rev.${scriptDocument.revisionNumber + 1} になり、割当済みカットへの差分が右ペインへ表示されます。`
                  : "テキストを解析して場面・話者・セリフ・ト書きを構造化します。"}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {scriptDocument && (
                  <button
                    type="button"
                    data-testid="script-import-new-btn"
                    onKeyDown={guardButtonKeyDown}
                    onClick={handleImportAsNew}
                    className="flex min-h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <FileText className="h-3 w-3 shrink-0" />
                    <span>別脚本として新規取込</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="script-save-revision-btn"
                  disabled={!draftText.trim()}
                  onKeyDown={guardButtonKeyDown}
                  onClick={scriptDocument ? handleSaveRevision : handleImportAsNew}
                  className={`flex min-h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${OPAQUE_DISABLED_BTN}`}
                >
                  <RefreshCw className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                  <span>
                    {scriptDocument
                      ? `改訂を保存 (rev.${scriptDocument.revisionNumber + 1})`
                      : "場面・セリフを解析して取込"}
                  </span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
            {/* Compact Summary Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px]">
              <div className="flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                <span>
                  全{" "}
                  <strong className="text-[var(--text-primary)]">
                    {scriptDocument.scenes.length}
                  </strong>{" "}
                  場面
                </span>
                <span>·</span>
                <span>
                  全 <strong className="text-[var(--text-primary)]">{totalBeatsCount}</strong>{" "}
                  ビート
                </span>
                <span>·</span>
                <span>
                  未使用{" "}
                  <strong
                    className={
                      unusedBeats.length > 0
                        ? "text-[var(--status-warn)]"
                        : "text-[var(--status-ok)]"
                    }
                  >
                    {unusedBeats.length}
                  </strong>{" "}
                  件
                </span>
              </div>
              <button
                type="button"
                data-testid="script-open-raw-editor-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={() => setSubMode("raw")}
                className="flex min-h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Edit3 className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
                <span>原文を編集して改訂</span>
              </button>
            </div>

            {/* Beat Search / Kind / Speaker Filter Bar */}
            <div
              data-testid="script-beat-filter-bar"
              className="flex flex-wrap items-center gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[10px]"
            >
              <div className="relative min-w-[140px] flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
                />
                <input
                  id={searchId}
                  type="search"
                  data-testid="script-beat-search-input"
                  aria-label="セリフ・ト書き・場面を検索"
                  aria-invalid={Boolean(fieldErrors["beat-search"]) || undefined}
                  aria-describedby={fieldErrors["beat-search"] ? searchErrId : undefined}
                  value={beatSearchQuery}
                  onFocus={() => handleFieldFocus("beat-search", beatSearchQuery)}
                  onBlur={() => handleFieldBlur("beat-search")}
                  onChange={(e) => {
                    const next = e.currentTarget.value;
                    dirtyFieldsRef.current.add("beat-search");
                    setBeatSearchQuery(next);
                    if (hasSingleLineControlChars(next)) {
                      setFieldError("beat-search", "検索語に制御文字は使用できません。");
                    } else if (next.length > MAX_SEARCH_LEN) {
                      setFieldError(
                        "beat-search",
                        `検索語は ${MAX_SEARCH_LEN} 文字以内で入力してください。`,
                      );
                    } else {
                      setFieldError("beat-search", null);
                    }
                  }}
                  onKeyDown={(e) =>
                    guardInputKeyDown(e, undefined, () => {
                      revertField("beat-search");
                    })
                  }
                  placeholder="セリフ・ト書き・話者・場面で検索"
                  className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pr-2 pl-6 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
                {(
                  [
                    { id: "all", label: "すべて" },
                    { id: "dialogue", label: "セリフ" },
                    { id: "action", label: "ト書き" },
                    { id: "unused", label: "未割当" },
                  ] as const
                ).map((opt) => {
                  const selected = beatKindFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`script-beat-kind-filter-${opt.id}`}
                      aria-pressed={selected}
                      onKeyDown={guardButtonKeyDown}
                      onClick={() => setBeatKindFilter(opt.id)}
                      className={`min-h-[18px] rounded-[2px] px-1.5 text-[10px] font-medium transition-colors ${
                        selected
                          ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <select
                data-testid="script-beat-speaker-select"
                aria-label="話者で絞り込み"
                value={beatSpeakerFilter}
                onChange={(e) => setBeatSpeakerFilter(e.currentTarget.value)}
                className="h-[22px] min-w-0 max-w-full shrink-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                <option value="">すべての話者</option>
                {withStableDupKeys(availableSpeakers, (s) => s).map(({ item: speaker, key }) => (
                  <option key={key} value={speaker}>
                    {speaker}
                  </option>
                ))}
              </select>

              <span
                data-testid="script-beat-filter-count"
                className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
              >
                表示 {filteredResult?.matchedBeats ?? totalBeatsCount} /{" "}
                {filteredResult?.totalBeats ?? totalBeatsCount} 件
              </span>

              <button
                type="button"
                disabled={!filteredResult?.isFiltering}
                data-testid="script-beat-filter-clear-btn"
                onKeyDown={guardButtonKeyDown}
                onClick={handleClearBeatFilters}
                className={`min-h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${OPAQUE_DISABLED_BTN}`}
              >
                解除
              </button>
            </div>
            {fieldErrors["beat-search"] && (
              <div
                id={searchErrId}
                role="alert"
                className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
              >
                {fieldErrors["beat-search"]}
              </div>
            )}

            {/* Scene Cards */}
            {filteredResult?.isFiltering && filteredResult.matchedBeats === 0 ? (
              <div
                data-testid="script-beat-filter-empty"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-3 text-[10px] text-[var(--text-secondary)]"
              >
                <span className="min-w-0 break-words">
                  絞り込み条件に一致するセリフ・ト書きが見つかりませんでした。
                </span>
                <button
                  type="button"
                  onKeyDown={guardButtonKeyDown}
                  onClick={handleClearBeatFilters}
                  className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  絞り込み条件を解除
                </button>
              </div>
            ) : (
              withStableDupKeys(
                filteredResult?.scenes ??
                  scriptDocument.scenes.map((scene) => ({ scene, beats: scene.beats })),
                (s) => s.scene.sceneId,
              ).map(({ item: { scene, beats: visibleBeats }, key: sceneKey }) => {
                const selectedBeatIds = selectedBeatsByScene[scene.sceneId] ?? [];
                const isSceneHighlighted = highlightedTarget?.sceneId === scene.sceneId;
                const boundLocation = scene.locationBibleEntryId
                  ? bibleById.get(scene.locationBibleEntryId)
                  : undefined;
                const locKey = `${scene.sceneId}:loc`;
                const timeKey = `${scene.sceneId}:time`;
                const locVal = sceneMetaDrafts[locKey] ?? scene.locationName;
                const timeVal = sceneMetaDrafts[timeKey] ?? scene.timeOfDay;
                const locErrId = `${uid}-loc-err-${sceneKey}`;
                const timeErrId = `${uid}-time-err-${sceneKey}`;

                return (
                  <div
                    key={sceneKey}
                    data-testid={`script-scene-card-${scene.sceneCode}`}
                    className={`overflow-hidden rounded-[3px] border bg-[var(--bg-panel)] ${
                      isSceneHighlighted
                        ? "border-[var(--accent-focus)] ring-1 ring-[var(--accent-focus)]"
                        : "border-[var(--border-default)]"
                    }`}
                  >
                    {/* Scene Heading + Location / Time / Bible Binding */}
                    <div className="space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span className="shrink-0 rounded-[2px] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-blue-fg)]">
                            {scene.sceneCode}
                          </span>
                          <span className="min-w-0 break-words text-[11px] font-semibold text-[var(--text-primary)]">
                            {scene.heading}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                          <input
                            type="text"
                            aria-label={`${scene.sceneCode} の場所`}
                            aria-invalid={Boolean(fieldErrors[locKey]) || undefined}
                            aria-describedby={fieldErrors[locKey] ? locErrId : undefined}
                            value={locVal}
                            onFocus={() => handleFieldFocus(locKey, scene.locationName)}
                            onBlur={() => {
                              if (revertingFieldRef.current !== locKey) {
                                commitSceneMetaField(scene.sceneId, "loc", scene.locationName);
                              }
                              handleFieldBlur(locKey);
                            }}
                            onChange={(e) => {
                              const next = e.target.value;
                              dirtyFieldsRef.current.add(locKey);
                              setSceneMetaDrafts((prev) => ({ ...prev, [locKey]: next }));
                              if (fieldErrors[locKey]) setFieldError(locKey, null);
                            }}
                            onKeyDown={(e) =>
                              guardInputKeyDown(
                                e,
                                () =>
                                  commitSceneMetaField(scene.sceneId, "loc", scene.locationName),
                                () => revertField(locKey),
                              )
                            }
                            className="h-[20px] min-w-[84px] max-w-full flex-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] sm:w-[112px] sm:flex-none"
                            placeholder="場所"
                          />
                          <input
                            type="text"
                            aria-label={`${scene.sceneCode} の時間帯`}
                            aria-invalid={Boolean(fieldErrors[timeKey]) || undefined}
                            aria-describedby={fieldErrors[timeKey] ? timeErrId : undefined}
                            value={timeVal}
                            onFocus={() => handleFieldFocus(timeKey, scene.timeOfDay)}
                            onBlur={() => {
                              if (revertingFieldRef.current !== timeKey) {
                                commitSceneMetaField(scene.sceneId, "time", scene.timeOfDay);
                              }
                              handleFieldBlur(timeKey);
                            }}
                            onChange={(e) => {
                              const next = e.target.value;
                              dirtyFieldsRef.current.add(timeKey);
                              setSceneMetaDrafts((prev) => ({ ...prev, [timeKey]: next }));
                              if (fieldErrors[timeKey]) setFieldError(timeKey, null);
                            }}
                            onKeyDown={(e) =>
                              guardInputKeyDown(
                                e,
                                () => commitSceneMetaField(scene.sceneId, "time", scene.timeOfDay),
                                () => revertField(timeKey),
                              )
                            }
                            className="h-[20px] min-w-[68px] max-w-full flex-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] sm:w-[96px] sm:flex-none"
                            placeholder="時間帯"
                          />
                        </div>
                      </div>
                      {fieldErrors[locKey] && (
                        <div
                          id={locErrId}
                          role="alert"
                          className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                        >
                          {fieldErrors[locKey]}
                        </div>
                      )}
                      {fieldErrors[timeKey] && (
                        <div
                          id={timeErrId}
                          role="alert"
                          className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                        >
                          {fieldErrors[timeKey]}
                        </div>
                      )}

                      {/* World Bible Bindings Row */}
                      <div className="flex flex-wrap items-center gap-2 text-[10px]">
                        <label className="flex min-w-0 flex-wrap items-center gap-1">
                          <MapPin className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                          <span className="shrink-0 text-[var(--text-secondary)]">場所設定:</span>
                          <select
                            data-testid={`script-location-bible-select-${scene.sceneCode}`}
                            aria-label={`${scene.sceneCode} の場所設定資料`}
                            value={scene.locationBibleEntryId ?? ""}
                            onChange={(e) =>
                              runLockedSync("bind-location", scene.sceneId, () => {
                                onBindLocation(scene.sceneId, e.target.value || undefined);
                              })
                            }
                            className="h-[21px] min-w-0 max-w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
                          >
                            <option value="">（未紐づけ）</option>
                            {withStableDupKeys(locationBibleOptions, (e) => e.entryId).map(
                              ({ item: entry, key }) => (
                                <option key={key} value={entry.entryId}>
                                  {entry.title}
                                </option>
                              ),
                            )}
                          </select>
                          {boundLocation && (
                            <span className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-emerald-fg)]">
                              設定連携済
                            </span>
                          )}
                        </label>

                        {scene.characterBindings.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Users className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                            {withStableDupKeys(scene.characterBindings, (b) => b.speakerName).map(
                              ({ item: binding, key: bindKey }) => (
                                <label
                                  key={bindKey}
                                  className="flex min-w-0 flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5"
                                >
                                  <span className="min-w-0 break-words font-semibold text-[var(--text-primary)]">
                                    {binding.speakerName}
                                  </span>
                                  <select
                                    data-testid={`script-char-bible-select-${scene.sceneCode}-${binding.speakerName}`}
                                    aria-label={`${binding.speakerName} の人物設定資料`}
                                    value={binding.bibleEntryId ?? ""}
                                    onChange={(e) =>
                                      runLockedSync(
                                        "bind-character",
                                        `${scene.sceneId}:${binding.speakerName}`,
                                        () => {
                                          onBindCharacter(
                                            scene.sceneId,
                                            binding.speakerName,
                                            e.target.value || undefined,
                                          );
                                        },
                                      )
                                    }
                                    className="h-[19px] min-w-0 max-w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                                  >
                                    <option value="">（設定未紐づけ）</option>
                                    {withStableDupKeys(characterBibleOptions, (e) => e.entryId).map(
                                      ({ item: entry, key }) => (
                                        <option key={key} value={entry.entryId}>
                                          {entry.title}
                                        </option>
                                      ),
                                    )}
                                  </select>
                                </label>
                              ),
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Scene Beats List */}
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {withStableDupKeys(visibleBeats, (b) => b.beatId).map(
                        ({ item: beat, key: beatKey }) => {
                          const assignedCuts = usageMap[beat.beatId] ?? [];
                          const isUnused = assignedCuts.length === 0;
                          const isChecked = selectedBeatIds.includes(beat.beatId);
                          const isHighlighted =
                            highlightedTarget?.sceneId === scene.sceneId &&
                            highlightedTarget.beatIds.includes(beat.beatId);
                          const isEditing = editingBeatKey === beat.beatId;
                          const speakerBible = beat.speakerBibleEntryId
                            ? bibleById.get(beat.speakerBibleEntryId)
                            : undefined;

                          return (
                            <div
                              key={beatKey}
                              data-testid={`script-beat-row-${beat.beatId}`}
                              className={`flex flex-col gap-1 px-2.5 py-1.5 text-[10px] transition-colors ${
                                isHighlighted
                                  ? "bg-[var(--accent-tint)] ring-1 ring-inset ring-[var(--accent-focus)]"
                                  : isUnused
                                    ? "bg-[var(--tone-amber-bg)]"
                                    : "hover:bg-[var(--bg-hover)]"
                              }`}
                            >
                              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between">
                                <div className="flex min-w-0 flex-1 items-start gap-1.5">
                                  <input
                                    type="checkbox"
                                    aria-label={`${beat.text} を選択`}
                                    checked={isChecked}
                                    onChange={() => toggleBeatSelection(scene.sceneId, beat.beatId)}
                                    className="mt-0.5 shrink-0"
                                  />
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-1">
                                      <span
                                        className={`shrink-0 rounded-[2px] px-1 py-0 text-[10px] font-semibold ${
                                          beat.kind === "dialogue"
                                            ? "border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                                            : "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                        }`}
                                      >
                                        {beat.kind === "dialogue"
                                          ? beat.speakerName || "セリフ"
                                          : "ト書き"}
                                      </span>
                                      {speakerBible && (
                                        <span className="min-w-0 break-words rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1 py-0 text-[10px] font-medium text-[var(--tone-emerald-fg)]">
                                          {speakerBible.title}
                                        </span>
                                      )}
                                      {isHighlighted && (
                                        <span
                                          data-testid="script-beat-highlighted-badge"
                                          className="rounded-[2px] bg-[var(--accent-focus)] px-1 py-0 text-[10px] font-bold text-[var(--accent-on-solid)]"
                                        >
                                          出典箇所
                                        </span>
                                      )}
                                      {isUnused ? (
                                        <span
                                          data-testid={`script-beat-unused-badge-${beat.beatId}`}
                                          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                                        >
                                          未使用
                                        </span>
                                      ) : (
                                        withStableDupKeys(assignedCuts, (r) => r.cutId).map(
                                          ({ item: ref, key: refKey }) => (
                                            <span
                                              key={refKey}
                                              className="inline-flex flex-wrap items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] font-semibold text-[var(--text-primary)]"
                                            >
                                              <button
                                                type="button"
                                                data-testid={`script-beat-jump-cut-${beat.beatId}-${ref.cutId}`}
                                                title={`割当済みカット ${ref.cutCode} へ移動`}
                                                aria-label={`割当済みカット ${ref.cutCode} へ移動`}
                                                onKeyDown={guardButtonKeyDown}
                                                onClick={() =>
                                                  runLockedSync("select-cut", ref.cutId, () => {
                                                    onSelectCut(ref.cutId);
                                                  })
                                                }
                                                className="inline-flex items-center gap-0.5 hover:text-[var(--accent-focus)]"
                                              >
                                                <ArrowRight className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                                                <span>{ref.cutCode}へ移動</span>
                                              </button>
                                              {ref.dialogueApproved && (
                                                <Lock className="h-2.5 w-2.5 text-[var(--status-warn)]" />
                                              )}
                                              <button
                                                type="button"
                                                title={`${ref.cutCode} との割当を解除`}
                                                aria-label={`${ref.cutCode} との割当を解除`}
                                                onKeyDown={guardButtonKeyDown}
                                                onClick={() =>
                                                  runLockedSync(
                                                    "unassign-beat",
                                                    `${ref.cutId}:${beat.beatId}`,
                                                    () => {
                                                      onUnassignBeatFromCut(ref.cutId, beat.beatId);
                                                    },
                                                  )
                                                }
                                                className="ml-0.5 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                                              >
                                                ×
                                              </button>
                                            </span>
                                          ),
                                        )
                                      )}
                                      {beat.revisionNumber > 1 && (
                                        <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                                          rev.{beat.revisionNumber}
                                        </span>
                                      )}
                                    </div>

                                    {isEditing ? (
                                      <div className="space-y-1 pt-0.5">
                                        <div className="flex flex-wrap items-center gap-1">
                                          <input
                                            type="text"
                                            data-testid={`script-beat-inline-input-${beat.beatId}`}
                                            aria-label="ビート本文の改訂"
                                            aria-invalid={
                                              Boolean(fieldErrors["beat-inline"]) || undefined
                                            }
                                            aria-describedby={
                                              fieldErrors["beat-inline"]
                                                ? beatInlineErrId
                                                : undefined
                                            }
                                            value={editingBeatText}
                                            onFocus={() =>
                                              handleFieldFocus("beat-inline", beat.text)
                                            }
                                            onBlur={() => handleFieldBlur("beat-inline")}
                                            onChange={(e) => {
                                              dirtyFieldsRef.current.add("beat-inline");
                                              setEditingBeatText(e.target.value);
                                              if (fieldErrors["beat-inline"]) {
                                                setFieldError("beat-inline", null);
                                              }
                                            }}
                                            onKeyDown={(e) =>
                                              guardInputKeyDown(
                                                e,
                                                () => commitInlineBeat(scene.sceneId, beat.beatId),
                                                () => {
                                                  if (!revertField("beat-inline")) {
                                                    setEditingBeatKey(null);
                                                    setEditingBeatText("");
                                                  }
                                                },
                                              )
                                            }
                                            className="h-[22px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:outline-none"
                                          />
                                          <button
                                            type="button"
                                            data-testid={`script-beat-inline-save-${beat.beatId}`}
                                            onKeyDown={guardButtonKeyDown}
                                            onClick={() =>
                                              commitInlineBeat(scene.sceneId, beat.beatId)
                                            }
                                            className="flex min-h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)]"
                                          >
                                            <Check className="h-2.5 w-2.5" />
                                            改訂保存
                                          </button>
                                          <button
                                            type="button"
                                            onKeyDown={guardButtonKeyDown}
                                            onClick={() => {
                                              dirtyFieldsRef.current.delete("beat-inline");
                                              delete lastValidRef.current["beat-inline"];
                                              setFieldError("beat-inline", null);
                                              setEditingBeatKey(null);
                                              setEditingBeatText("");
                                            }}
                                            className="min-h-[22px] rounded-[2px] px-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                          >
                                            取消
                                          </button>
                                        </div>
                                        {fieldErrors["beat-inline"] && (
                                          <div
                                            id={beatInlineErrId}
                                            role="alert"
                                            className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
                                          >
                                            {fieldErrors["beat-inline"]}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <p className="min-w-0 break-words text-[11px] leading-snug text-[var(--text-primary)]">
                                        {beat.kind === "dialogue"
                                          ? `「${beat.text}」`
                                          : `（${beat.text}）`}
                                      </p>
                                    )}
                                  </div>
                                </div>

                                {/* Quick Per-Beat Actions */}
                                {!isEditing && (
                                  <div className="flex flex-wrap items-center gap-1 sm:shrink-0">
                                    <button
                                      type="button"
                                      data-testid={`script-beat-edit-btn-${beat.beatId}`}
                                      title="このセリフ・ト書きを直接改訂"
                                      onKeyDown={guardButtonKeyDown}
                                      onClick={() => {
                                        dirtyFieldsRef.current.delete("beat-inline");
                                        lastValidRef.current["beat-inline"] = beat.text;
                                        setFieldError("beat-inline", null);
                                        setEditingBeatKey(beat.beatId);
                                        setEditingBeatText(beat.text);
                                      }}
                                      className="min-h-[20px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                    >
                                      改訂
                                    </button>
                                    <button
                                      type="button"
                                      data-testid={`script-beat-create-cut-${beat.beatId}`}
                                      title="このビートから新規カットを作成"
                                      onKeyDown={guardButtonKeyDown}
                                      onClick={() =>
                                        runLockedSync("create-cut", beat.beatId, () => {
                                          onAssignBeatsToNewCut(
                                            scene.sceneId,
                                            [beat.beatId],
                                            bibleEntries,
                                          );
                                        })
                                      }
                                      className="flex min-h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                    >
                                      <Plus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                                      <span>新規カット</span>
                                    </button>
                                    {selectedCut &&
                                      (() => {
                                        const alreadyAssignedToSelected = assignedCuts.some(
                                          (ref) => ref.cutId === selectedCut.cutId,
                                        );
                                        if (alreadyAssignedToSelected) {
                                          return (
                                            <button
                                              type="button"
                                              disabled
                                              data-testid={`script-beat-assign-selected-${beat.beatId}`}
                                              title={`すでに選択中カット ${selectedCut.cutCode} へ割り当て済みです（二重割当防止）`}
                                              className="flex min-h-[20px] cursor-not-allowed items-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
                                            >
                                              <Check className="h-2.5 w-2.5" />
                                              <span>{selectedCut.cutCode} 割当済</span>
                                            </button>
                                          );
                                        }
                                        const hasOtherCutAssignment = assignedCuts.length > 0;
                                        const actionLabel = hasOtherCutAssignment
                                          ? `${selectedCut.cutCode}へ追加割当`
                                          : `${selectedCut.cutCode}へ割当`;
                                        return (
                                          <button
                                            type="button"
                                            data-testid={`script-beat-assign-selected-${beat.beatId}`}
                                            title={`現在選択中のカット ${selectedCut.cutCode} へ割り当て（割当済みカットへの移動は左の移動ボタンを使用）`}
                                            onKeyDown={guardButtonKeyDown}
                                            onClick={() =>
                                              runLockedSync(
                                                "assign-cut",
                                                `${selectedCut.cutId}:${beat.beatId}`,
                                                () => {
                                                  onAssignBeatsToExistingCut(
                                                    selectedCut.cutId,
                                                    scene.sceneId,
                                                    [beat.beatId],
                                                    bibleEntries,
                                                  );
                                                },
                                              )
                                            }
                                            className="flex min-h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-blue-fg)] enabled:hover:brightness-110"
                                          >
                                            <Plus className="h-2.5 w-2.5" />
                                            <span>{actionLabel}</span>
                                          </button>
                                        );
                                      })()}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        },
                      )}
                    </div>

                    {/* Multi-Beat Batch Assignment Footer */}
                    {selectedBeatIds.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2.5 py-1.5 text-[10px]">
                        <span className="min-w-0 break-words font-semibold text-[var(--text-primary)]">
                          {scene.sceneCode} で {selectedBeatIds.length} ビート選択中
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onKeyDown={guardButtonKeyDown}
                            onClick={() =>
                              runLockedSync("batch-new-cut", scene.sceneId, () => {
                                onAssignBeatsToNewCut(scene.sceneId, selectedBeatIds, bibleEntries);
                                clearSceneSelection(scene.sceneId);
                              })
                            }
                            className="flex min-h-[21px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            <Plus className="h-3 w-3" />
                            <span>まとめて新規カット作成</span>
                          </button>
                          {selectedCut && (
                            <button
                              type="button"
                              onKeyDown={guardButtonKeyDown}
                              onClick={() =>
                                runLockedSync(
                                  "batch-assign-cut",
                                  `${selectedCut.cutId}:${scene.sceneId}`,
                                  () => {
                                    onAssignBeatsToExistingCut(
                                      selectedCut.cutId,
                                      scene.sceneId,
                                      selectedBeatIds,
                                      bibleEntries,
                                    );
                                    clearSceneSelection(scene.sceneId);
                                  },
                                )
                              }
                              className="min-h-[21px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            >
                              {selectedCut.cutCode} へ割当
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>

      {/* Right Pane: Revision Diffs, Per-Cut Accept/Reject, Protected Cuts, Unused Beats & Provenance */}
      <aside
        data-testid="script-impact-pane"
        aria-label="改訂差分・影響カット採否と未使用ビート"
        className="flex min-h-0 w-full min-w-0 flex-col overflow-hidden bg-[var(--bg-panel)] lg:w-[45%]"
      >
        <div className="flex min-h-[32px] shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px]">
          <span className="min-w-0 break-words font-semibold text-[var(--text-primary)]">
            改訂差分・カット別採否＆未使用箇所
          </span>
          <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
            <span
              data-testid="script-impact-count-pill"
              className={`rounded-[2px] border px-1.5 py-0 text-[10px] font-bold ${
                impactedCuts.length > 0
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              影響 {impactedCuts.length}カット
            </span>
            <span
              data-testid="script-unused-count-pill"
              className={`rounded-[2px] border px-1.5 py-0 text-[10px] font-bold ${
                unusedBeats.length > 0
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              未使用 {unusedBeats.length}件
            </span>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5">
          {/* Section A: Impacted Cuts & Per-Cut Accept/Reject */}
          <div data-testid="script-revision-impacts-section" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h3 className="min-w-0 break-words text-[10px] font-bold text-[var(--text-primary)]">
                1. 脚本改訂の影響を受けるカット（カット単位で採否選択）
              </h3>
              {impactedCuts.length > 0 && (
                <span className="text-[10px] text-[var(--text-muted)]">独自演出指示は自動保護</span>
              )}
            </div>

            {impactedCuts.length === 0 ? (
              <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-[10px] leading-relaxed text-[var(--text-secondary)]">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                  <span className="min-w-0 break-words">未反映の脚本改訂はありません</span>
                </div>
                <p className="mt-1 min-w-0 break-words">
                  左ペインでセリフ・ト書き・舞台を改訂すると、影響するカットの変更前後差分と保護状態がここに一覧表示されます。
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2.5 py-1.5 text-[10px]">
                  <span className="text-[var(--text-primary)]">
                    反映 <strong>{applySelectedCount}</strong> 件 ／ 見送り{" "}
                    <strong>{rejectSelectedCount}</strong> 件
                  </span>
                  <button
                    type="button"
                    data-testid="script-apply-decisions-btn"
                    onKeyDown={guardButtonKeyDown}
                    onClick={handleApplyAllDecisions}
                    className="flex min-h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-panel)] px-2.5 text-[10px] font-bold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                    <span>選択した採否を確定して反映</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {withStableDupKeys(impactedCuts, (im) => im.cutId).map(
                    ({ item: impact, key: impactKey }) => {
                      const decisionState = decisionMap[impact.cutId] ?? {
                        decision: impact.defaultSelectedForApply ? "apply" : "reject",
                        allowOverwriteApproved: false,
                      };
                      const isApply = decisionState.decision === "apply";

                      return (
                        <div
                          key={impactKey}
                          data-testid={`script-impact-card-${impact.cutCode}`}
                          className={`space-y-1.5 rounded-[3px] border p-2 text-[10px] ${
                            impact.isApprovedProtected
                              ? "border-[var(--tone-amber-border)] bg-[var(--bg-surface)]"
                              : "border-[var(--border-default)] bg-[var(--bg-surface)]"
                          }`}
                        >
                          {/* Cut Impact Header */}
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onKeyDown={guardButtonKeyDown}
                                onClick={() =>
                                  runLockedSync("select-cut", impact.cutId, () => {
                                    onSelectCut(impact.cutId);
                                  })
                                }
                                className="rounded-[2px] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--text-primary)] hover:text-[var(--accent-focus)]"
                              >
                                {impact.cutCode}
                              </button>
                              <span className="min-w-0 break-words font-semibold text-[var(--text-primary)]">
                                {impact.cutTitle}
                              </span>
                              <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]">
                                {impact.sceneCode} · rev.{impact.syncedRevision} → rev.
                                {impact.latestRevision}
                              </span>
                            </div>
                            <button
                              type="button"
                              data-testid={`script-impact-jump-source-${impact.cutCode}`}
                              onKeyDown={guardButtonKeyDown}
                              onClick={() =>
                                runLockedSync("jump-source", impact.cutId, () => {
                                  onJumpToCutSource(impact.cutId);
                                })
                              }
                              className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                            >
                              出典へ戻る
                            </button>
                          </div>

                          {/* Protection Badges */}
                          {(impact.isApprovedProtected || impact.hasCustomDirectionNotes) && (
                            <div className="flex flex-wrap items-center gap-1">
                              {impact.isApprovedProtected && (
                                <span
                                  data-testid={`script-impact-protected-badge-${impact.cutCode}`}
                                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tone-amber-fg)]"
                                >
                                  <Lock className="h-2.5 w-2.5" />
                                  承認済み保護（初期見送り）
                                </span>
                              )}
                              {impact.hasCustomDirectionNotes && (
                                <span
                                  data-testid={`script-impact-direction-protected-badge-${impact.cutCode}`}
                                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
                                >
                                  <ShieldCheck className="h-2.5 w-2.5" />
                                  独自演出指示あり（上書き保護）
                                </span>
                              )}
                            </div>
                          )}

                          {/* Before vs After Diffs */}
                          <div className="space-y-1">
                            {withStableDupKeys(impact.diffs, (d) => d.field).map(
                              ({ item: diff, key: diffKey }) => (
                                <div
                                  key={diffKey}
                                  className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px]"
                                >
                                  <div className="mb-0.5 text-[10px] font-bold text-[var(--text-secondary)]">
                                    {diff.labelJa}の変更
                                  </div>
                                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                                    <div className="min-w-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[var(--text-secondary)] line-through">
                                      {diff.before}
                                    </div>
                                    <ArrowRight className="hidden h-3 w-3 shrink-0 text-[var(--text-muted)] sm:block" />
                                    <div className="min-w-0 break-words rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 font-medium text-[var(--text-primary)]">
                                      {diff.after}
                                    </div>
                                  </div>
                                </div>
                              ),
                            )}
                          </div>

                          {/* Preserved Direction Notes Preview */}
                          {impact.hasCustomDirectionNotes && (
                            <div className="min-w-0 break-words rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)]">
                              <span className="font-semibold text-[var(--status-ok)]">
                                保持される演出指示:
                              </span>{" "}
                              {impact.currentDirectionNotes}
                            </div>
                          )}

                          {/* Per-Cut Accept / Reject Toggle */}
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                            <div className="flex flex-wrap items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5">
                              <button
                                type="button"
                                data-testid={`script-decision-apply-${impact.cutCode}`}
                                aria-pressed={isApply}
                                onKeyDown={guardButtonKeyDown}
                                onClick={() => setCutDecision(impact.cutId, { decision: "apply" })}
                                className={`min-h-[20px] rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                                  isApply
                                    ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                このカットへ反映
                              </button>
                              <button
                                type="button"
                                data-testid={`script-decision-reject-${impact.cutCode}`}
                                aria-pressed={!isApply}
                                onKeyDown={guardButtonKeyDown}
                                onClick={() =>
                                  setCutDecision(impact.cutId, {
                                    decision: "reject",
                                    allowOverwriteApproved: false,
                                  })
                                }
                                className={`min-h-[20px] rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                                  !isApply
                                    ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                見送り（現状維持）
                              </button>
                            </div>

                            {impact.isApprovedProtected && isApply && (
                              <label className="flex cursor-pointer items-center gap-1 text-[10px] font-semibold text-[var(--status-warn)]">
                                <input
                                  type="checkbox"
                                  data-testid={`script-allow-overwrite-approved-${impact.cutCode}`}
                                  checked={decisionState.allowOverwriteApproved}
                                  onChange={(e) =>
                                    setCutDecision(impact.cutId, {
                                      allowOverwriteApproved: e.target.checked,
                                    })
                                  }
                                />
                                <span className="min-w-0 break-words">
                                  承認済みセリフの上書きを明示許可
                                </span>
                              </label>
                            )}
                          </div>
                        </div>
                      );
                    },
                  )}
                </div>
              </>
            )}
          </div>

          {/* Section B: Unused Script Beats */}
          <div data-testid="script-unused-beats-section" className="space-y-1.5">
            <h3 className="flex flex-wrap items-center gap-1 text-[10px] font-bold text-[var(--text-primary)]">
              <AlertTriangle className="h-3 w-3 shrink-0 text-[var(--status-warn)]" />
              <span className="min-w-0 break-words">
                2. 未割当（未使用）の脚本箇所（{unusedBeats.length}件）
              </span>
            </h3>
            {unusedBeats.length === 0 ? (
              <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px] text-[var(--status-ok)]">
                すべてのセリフ・ト書きが絵コンテへ割り当てられています。
              </div>
            ) : (
              <div className="space-y-1">
                {withStableDupKeys(unusedBeats, (en) => en.beat.beatId).map(
                  ({ item: entry, key: unusedKey }) => (
                    <div
                      key={unusedKey}
                      data-testid={`script-unused-item-${entry.beat.beatId}`}
                      className="flex flex-wrap items-start justify-between gap-2 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="rounded-[2px] bg-[var(--bg-canvas)] px-1 py-0 text-[10px] font-bold text-[var(--text-secondary)]">
                            {entry.sceneCode}
                          </span>
                          <span className="text-[10px] font-semibold text-[var(--accent-focus)]">
                            {entry.beat.kind === "dialogue"
                              ? entry.beat.speakerName || "セリフ"
                              : "ト書き"}
                          </span>
                          {entry.isNewInLatestRevision && (
                            <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 py-0 text-[10px] font-bold text-[var(--btn-danger-fg)]">
                              新規追加
                            </span>
                          )}
                        </div>
                        <p className="min-w-0 break-words text-[10px] text-[var(--text-primary)]">
                          {entry.beat.kind === "dialogue"
                            ? `「${entry.beat.text}」`
                            : `（${entry.beat.text}）`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onKeyDown={guardButtonKeyDown}
                        onClick={() =>
                          runLockedSync("create-cut-unused", entry.beat.beatId, () => {
                            onAssignBeatsToNewCut(entry.sceneId, [entry.beat.beatId], bibleEntries);
                          })
                        }
                        className="flex min-h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Plus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                        <span>カット作成</span>
                      </button>
                    </div>
                  ),
                )}
              </div>
            )}
          </div>

          {/* Section C: Linked Cuts Provenance & Approval Protection Controls */}
          <div data-testid="script-linked-cuts-section" className="space-y-1.5">
            <h3 className="min-w-0 break-words text-[10px] font-bold text-[var(--text-primary)]">
              3. 割当済みカットの承認保護・出典ジャンプ（{linkedCuts.length}カット）
            </h3>
            {linkedCuts.length === 0 ? (
              <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px] text-[var(--text-muted)]">
                左ペインのセリフ・ト書きからカットへ割り当てると、ここで承認保護と出典ジャンプを管理できます。
              </div>
            ) : (
              <div className="space-y-1">
                {withStableDupKeys(linkedCuts, (c) => c.cutId).map(({ item: cut, key: cutKey }) => {
                  const link = cut.scriptLink;
                  if (!link) return null;
                  const scene = scriptDocument?.scenes.find((s) => s.sceneId === link.sceneId);
                  const isApproved = Boolean(link.dialogueApproved || cut.approvedVersionId);

                  return (
                    <div
                      key={cutKey}
                      data-testid={`script-linked-cut-row-${cut.cutCode}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-[var(--text-primary)]">
                            {cut.cutCode}
                          </span>
                          <span className="min-w-0 break-words text-[var(--text-secondary)]">
                            {scene?.sceneCode ?? "別場面"} · {link.beatIds.length}ビート · rev.
                            {link.syncedRevision}
                          </span>
                        </div>
                        <p className="min-w-0 break-words text-[10px] text-[var(--text-muted)]">
                          {cut.dialogue || "（セリフなし）"}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          data-testid={`script-toggle-approve-${cut.cutCode}`}
                          onKeyDown={guardButtonKeyDown}
                          onClick={() =>
                            runLockedSync("toggle-approve", cut.cutId, () => {
                              onSetCutDialogueApproved(cut.cutId, !link.dialogueApproved);
                            })
                          }
                          title={
                            isApproved
                              ? "承認済みセリフ保護中（クリックでセリフ保護を切替）"
                              : "セリフを承認済み保護にする"
                          }
                          className={`flex min-h-[20px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-semibold ${
                            isApproved
                              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {isApproved ? (
                            <Lock className="h-2.5 w-2.5" />
                          ) : (
                            <Unlock className="h-2.5 w-2.5" />
                          )}
                          <span>{isApproved ? "承認保護" : "未承認"}</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`script-jump-source-${cut.cutCode}`}
                          onKeyDown={guardButtonKeyDown}
                          onClick={() =>
                            runLockedSync("jump-source", cut.cutId, () => {
                              onJumpToCutSource(cut.cutId);
                            })
                          }
                          className="min-h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                        >
                          出典へ戻る
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
