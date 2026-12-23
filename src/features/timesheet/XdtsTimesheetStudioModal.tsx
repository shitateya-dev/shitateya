import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileUp,
  Minus,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Table2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { blurFocusedTextEntryInModal } from "../../app/modalFocusGuards";
import {
  isImeComposingStudioKey,
  useStudioBackdropCloseGuard,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  applyXdtsEdit,
  applyXdtsEdits,
  diffXdts,
  findMissingDrawings,
  parseDrawingNumberSpec,
  parseXdts,
  resolveTrackCells,
  serializeXdts,
  trackRoleLabel,
  verifyXdtsRoundTrip,
  type XdtsDocument,
  type XdtsSwitchEdit,
} from "./xdtsEngine";
import { buildSampleXdtsText } from "./xdtsSample";
import {
  clearXdtsSession,
  loadXdtsSession,
  saveXdtsSession,
  type XdtsSessionStorageLike,
} from "./xdtsSession";
import {
  exportXdtsCsv,
  exportXdtsJson,
  exportXdtsMarkdown,
  filterXdtsGrid,
  formatXdtsImportSummary,
  loadSavedXdtsPacks,
  planXdtsPackImport,
  pushXdtsHistory,
  saveXdtsPacks,
  XDTS_FILTER_OPTIONS,
  XDTS_MAX_HISTORY,
  type XdtsExportFormat,
  type XdtsFilterMode,
  type XdtsImportConflictPolicy,
  type XdtsSavedPackSnapshot,
} from "./xdtsTimesheetExport";

export interface XdtsTimesheetStudioModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly storage?: XdtsSessionStorageLike | null;
  /** Test/preview hook: load this text as soon as the modal opens. */
  readonly initialText?: string;
  readonly fileBaseName?: string;
}

interface Notice {
  readonly tone: "ok" | "warn";
  readonly message: string;
}

interface BootState {
  readonly rawText: string;
  readonly original: XdtsDocument;
  readonly current: XdtsDocument;
  readonly edits: XdtsSwitchEdit[];
  readonly availableByLabel: Record<string, string>;
}

function bootstrapXdtsState(
  initialText: string | undefined,
  storage: XdtsSessionStorageLike | null | undefined,
): BootState | null {
  if (initialText) {
    const res = parseXdts(initialText);
    if (res.ok) {
      return {
        rawText: initialText,
        original: res.doc,
        current: res.doc,
        edits: [],
        availableByLabel: {},
      };
    }
  }
  return loadXdtsSession(storage);
}

export function parseStrictXdtsFrameInput(
  rawInput: string,
  duration: number,
):
  | { readonly ok: true; readonly frame: number }
  | { readonly ok: false; readonly message: string } {
  const trimmed = rawInput.trim();
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      message: `1〜${duration} の範囲の半角整数でコマ番号を入力してください`,
    };
  }
  const frame = Number(trimmed);
  if (!Number.isSafeInteger(frame) || frame < 1 || frame > duration) {
    return {
      ok: false,
      message: `コマは 1〜${duration} の範囲で指定してください`,
    };
  }
  return { ok: true, frame };
}

const MAX_XDTS_BYTES = 5 * 1024 * 1024;
const MAX_XDTS_SEARCH_LEN = 120;
const MAX_XDTS_AVAILABLE_LEN = 200;
const BLOB_REVOKE_DELAY_MS = 1000;
const utf8Encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function hasDisallowedControlChars(text: string, allowNewlines = false): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function readUtf8FileWithReader(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_XDTS_BYTES) {
      reject(new Error("ファイルサイズが上限（5 MB）を超えています"));
      return;
    }
    if (typeof FileReader === "undefined") {
      reject(new Error("この環境ではファイルを読み込めません"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("ファイル内容を文字列として読み込めませんでした"));
        return;
      }
      if (utf8ByteLength(reader.result) > MAX_XDTS_BYTES) {
        reject(new Error("ファイルサイズが上限（5 MB）を超えています"));
        return;
      }
      resolve(reader.result);
    };
    reader.onerror = () => {
      reject(new Error("ファイルの読み込み中にエラーが発生しました"));
    };
    reader.onabort = () => {
      reject(new Error("ファイルの読み込みが中断されました"));
    };
    try {
      reader.readAsText(file, "utf-8");
    } catch {
      reject(new Error("ファイルの読み込みを開始できませんでした"));
    }
  });
}

function makeDeduplicatedKeyFactory() {
  const seen = new Map<string, number>();
  return (base: string): string => {
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}#${count}`;
  };
}

function frameLabel(frame: number): string {
  return String(frame + 1);
}

export function XdtsTimesheetStudioModal({
  open,
  onClose,
  storage,
  initialText,
  fileBaseName = "timesheet",
}: XdtsTimesheetStudioModalProps) {
  const [boot] = useState(() => (open ? bootstrapXdtsState(initialText, storage) : null));
  const [rawText, setRawText] = useState<string | null>(boot?.rawText ?? null);
  const [original, setOriginal] = useState<XdtsDocument | null>(boot?.original ?? null);
  const [current, setCurrent] = useState<XdtsDocument | null>(boot?.current ?? null);
  const [edits, setEdits] = useState<XdtsSwitchEdit[]>(boot?.edits ?? []);
  const [availableByLabel, setAvailableByLabel] = useState<Record<string, string>>(
    boot?.availableByLabel ?? {},
  );
  const [pasteText, setPasteText] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ trackNo: number; segmentIndex: number } | null>(null);
  const [moveInput, setMoveInput] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [redoStack, setRedoStack] = useState<XdtsSwitchEdit[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<XdtsFilterMode>("all");
  const [exportFormat, setExportFormat] = useState<XdtsExportFormat>("markdown");
  const [copiedExport, setCopiedExport] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [importPolicy, setImportPolicy] = useState<XdtsImportConflictPolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [shareFeedback, setShareFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const [savedPacks, setSavedPacks] = useState<XdtsSavedPackSnapshot[]>(() => loadSavedXdtsPacks());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importFileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const openRef = useRef(open);
  openRef.current = open;
  const mountedRef = useRef(true);
  const copyGenRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const loadFileGenRef = useRef(0);
  const importFileGenRef = useRef(0);
  const pendingBlobUrlsRef = useRef<Map<string, number>>(new Map());
  const escapeRepeatActiveRef = useRef(false);
  const escapeKeyHeldRef = useRef(false);
  const discardedRef = useRef(false);
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const shareOpenRef = useRef(shareOpen);
  shareOpenRef.current = shareOpen;
  const backdropGuard = useStudioBackdropCloseGuard(open, onCloseRef);
  const tableIndex = 0;

  const clearCopyTimer = () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  const revokeBlobUrlOnce = (url: string) => {
    const timer = pendingBlobUrlsRef.current.get(url);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      pendingBlobUrlsRef.current.delete(url);
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures on unmount/cleanup.
        }
      }
    }
  };

  const scheduleBlobUrlRevoke = (url: string) => {
    const timerId = window.setTimeout(() => {
      revokeBlobUrlOnce(url);
    }, BLOB_REVOKE_DELAY_MS);
    pendingBlobUrlsRef.current.set(url, timerId);
  };

  const downloadBlobText = (
    content: string,
    mime: string,
    downloadName: string,
  ): { readonly ok: true } | { readonly ok: false; readonly error: string } => {
    if (
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function" ||
      typeof URL.revokeObjectURL !== "function"
    ) {
      return {
        ok: false,
        error: "この環境ではファイル保存機能を利用できません。",
      };
    }
    let url: string | null = null;
    let link: HTMLAnchorElement | null = null;
    try {
      const blob = new Blob([content], { type: mime });
      url = URL.createObjectURL(blob);
      pendingBlobUrlsRef.current.set(url, -1);
      link = document.createElement("a");
      link.href = url;
      link.download = downloadName;
      document.body.appendChild(link);
      link.click();
      scheduleBlobUrlRevoke(url);
      return { ok: true };
    } catch {
      if (url !== null) {
        revokeBlobUrlOnce(url);
      }
      return {
        ok: false,
        error: "ファイルの保存に失敗しました。ブラウザ設定をご確認ください。",
      };
    } finally {
      if (link?.parentNode) {
        link.remove();
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    const blobUrls = pendingBlobUrlsRef.current;
    return () => {
      mountedRef.current = false;
      copyGenRef.current += 1;
      loadFileGenRef.current += 1;
      importFileGenRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      for (const [url, timer] of blobUrls.entries()) {
        window.clearTimeout(timer);
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore revoke failures on unmount/cleanup.
          }
        }
      }
      blobUrls.clear();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      copyGenRef.current += 1;
      loadFileGenRef.current += 1;
      importFileGenRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      setCopiedExport(false);
      escapeRepeatActiveRef.current = false;
      escapeKeyHeldRef.current = false;
      discardedRef.current = false;
    }
  }, [open]);

  const loadText = (text: string) => {
    if (!text.trim()) {
      setLoadError("XDTS の内容が空です。ファイルを選ぶか内容を貼り付けてください");
      return false;
    }
    if (utf8ByteLength(text) > MAX_XDTS_BYTES) {
      setLoadError("入力サイズが上限（5 MB）を超えています。5 MB 以下のデータを使用してください");
      return false;
    }
    if (hasDisallowedControlChars(text, true)) {
      setLoadError("入力に制御文字が含まれています。不正な文字を取り除いてください");
      return false;
    }
    const res = parseXdts(text);
    if (!res.ok) {
      setLoadError(res.error);
      return false;
    }
    loadFileGenRef.current += 1;
    importFileGenRef.current += 1;
    copyGenRef.current += 1;
    clearCopyTimer();
    setCopiedExport(false);
    setLoadError(null);
    setRawText(text);
    setOriginal(res.doc);
    setCurrent(res.doc);
    setEdits([]);
    setRedoStack([]);
    setAvailableByLabel({});
    setSelected(null);
    setMoveInput("");
    setNotice(null);
    setSearchQuery("");
    setFilterMode("all");
    setShareFeedback(null);
    discardedRef.current = false;
    return true;
  };

  useLayoutEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isImeComposingStudioKey(event)) return;
      if (event.repeat) {
        escapeRepeatActiveRef.current = true;
        event.preventDefault();
        event.stopImmediatePropagation();
      } else {
        escapeRepeatActiveRef.current = false;
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        escapeRepeatActiveRef.current = false;
        escapeKeyHeldRef.current = false;
      }
    };
    const onBlur = () => {
      escapeRepeatActiveRef.current = false;
      escapeKeyHeldRef.current = false;
    };
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (escapeRepeatActiveRef.current || escapeKeyHeldRef.current) return;
      escapeKeyHeldRef.current = true;
      const active = typeof document !== "undefined" ? document.activeElement : null;
      if (active && active === searchInputRef.current && searchQueryRef.current.trim().length > 0) {
        setSearchQuery("");
        return;
      }
      if (blurFocusedTextEntryInModal(modalRef.current)) return;
      if (searchQueryRef.current.trim().length > 0) {
        setSearchQuery("");
        return;
      }
      if (shareOpenRef.current) {
        setShareOpen(false);
        return;
      }
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    if (!open || original || discardedRef.current) return;
    const restored = bootstrapXdtsState(initialText, storage);
    if (restored) {
      setRawText(restored.rawText);
      setOriginal(restored.original);
      setCurrent(restored.current);
      setEdits(restored.edits);
      setAvailableByLabel(restored.availableByLabel);
    }
  }, [open, original, initialText, storage]);

  useEffect(() => {
    if (!open || !rawText) return;
    saveXdtsSession({ rawText, edits, availableByLabel }, storage);
  }, [open, rawText, edits, availableByLabel, storage]);

  const table = current?.tables[tableIndex] ?? null;

  const specByLabel = useMemo(() => {
    const parsed: Record<string, ReturnType<typeof parseDrawingNumberSpec>> = {};
    for (const [label, spec] of Object.entries(availableByLabel)) {
      if (spec.trim()) parsed[label] = parseDrawingNumberSpec(spec);
    }
    return parsed;
  }, [availableByLabel]);

  const missing = useMemo(() => {
    if (!current) return [];
    const sets: Record<string, ReadonlySet<string> | undefined> = {};
    for (const [label, spec] of Object.entries(specByLabel)) sets[label] = spec.numbers;
    return findMissingDrawings(current, tableIndex, sets);
  }, [current, specByLabel]);

  const missingKeys = useMemo(
    () => new Set(missing.map((m) => `${m.trackLabel}:${m.startFrame}`)),
    [missing],
  );

  const diff = useMemo(
    () => (original && current ? diffXdts(original, current) : null),
    [original, current],
  );

  const frameNumbers = useMemo(
    () => (table ? Array.from({ length: table.duration }, (_, i) => i) : []),
    [table],
  );

  const resolved = useMemo(() => {
    if (!table) return [];
    const originalTable = original?.tables[tableIndex];
    return table.cellTracks.map((track) => {
      const origTrack = originalTable?.cellTracks.find((t) => t.trackNo === track.trackNo);
      return {
        track,
        cells: resolveTrackCells(track, table.duration),
        originalCells:
          track.edited && origTrack ? resolveTrackCells(origTrack, table.duration) : null,
        starts: new Map(track.segments.map((seg, idx) => [seg.startFrame, idx])),
      };
    });
  }, [table, original]);

  const filteredGrid = useMemo(
    () => filterXdtsGrid(resolved, table?.duration ?? 0, searchQuery, filterMode, missingKeys),
    [resolved, table, searchQuery, filterMode, missingKeys],
  );

  const formattedExportText = useMemo(() => {
    if (!original || !current) return "";
    if (exportFormat === "csv") return exportXdtsCsv(original, current, missing);
    if (exportFormat === "json") return exportXdtsJson(original, current, missing);
    return exportXdtsMarkdown(original, current, missing);
  }, [original, current, missing, exportFormat]);

  const searchHasControl = hasDisallowedControlChars(searchQuery, false);
  const searchTooLong = searchQuery.length > MAX_XDTS_SEARCH_LEN;
  const searchError = searchHasControl
    ? "検索語に制御文字が含まれています。"
    : searchTooLong
      ? `検索語は ${MAX_XDTS_SEARCH_LEN} 文字以内で入力してください（現在 ${searchQuery.length} 文字）。`
      : null;

  const availableErrors = useMemo(() => {
    if (!table) return [];
    const list: Array<{ label: string; messages: string[] }> = [];
    for (const track of table.cellTracks) {
      const raw = availableByLabel[track.label] ?? "";
      if (!raw) continue;
      const msgs: string[] = [];
      if (hasDisallowedControlChars(raw, false)) {
        msgs.push("制御文字が含まれています");
      }
      if (raw.length > MAX_XDTS_AVAILABLE_LEN) {
        msgs.push(
          `${MAX_XDTS_AVAILABLE_LEN} 文字以内で入力してください（現在 ${raw.length} 文字）`,
        );
      }
      const spec = specByLabel[track.label];
      if (spec && spec.invalidTokens.length > 0) {
        msgs.push(`読み取れない指定: ${spec.invalidTokens.join("、")}`);
      }
      if (msgs.length > 0) {
        list.push({ label: track.label, messages: msgs });
      }
    }
    return list;
  }, [table, availableByLabel, specByLabel]);

  if (!open) return null;

  const selectedTrack = table?.cellTracks.find((t) => t.trackNo === selected?.trackNo) ?? null;
  const selectedSegment =
    selectedTrack && selected ? (selectedTrack.segments[selected.segmentIndex] ?? null) : null;

  const handleFile = async (file: File | null | undefined) => {
    if (!file) return;
    const gen = ++loadFileGenRef.current;
    try {
      const text = await readUtf8FileWithReader(file);
      if (!mountedRef.current || !openRef.current || gen !== loadFileGenRef.current) return;
      loadText(text);
    } catch (err) {
      if (!mountedRef.current || !openRef.current || gen !== loadFileGenRef.current) return;
      setLoadError(err instanceof Error ? err.message : "ファイルを読み込めませんでした");
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    void handleFile(file);
  };

  const selectSwitch = (trackNo: number, segmentIndex: number, startFrame: number) => {
    setSelected({ trackNo, segmentIndex });
    setMoveInput(frameLabel(startFrame));
    setNotice(null);
  };

  const applyMove = (targetFrameOneBased: number) => {
    if (!current || !selectedTrack || !selected) return;
    const edit: XdtsSwitchEdit = {
      tableIndex,
      trackNo: selected.trackNo,
      segmentIndex: selected.segmentIndex,
      newStartFrame: targetFrameOneBased - 1,
    };
    const res = applyXdtsEdit(current, edit);
    if (!res.ok) {
      setNotice({ tone: "warn", message: res.error });
      return;
    }
    if (!res.changed) {
      setNotice({ tone: "ok", message: "同じ位置のため変更はありません" });
      return;
    }
    setCurrent(res.doc);
    setEdits((prev) => pushXdtsHistory(prev, edit, XDTS_MAX_HISTORY));
    setRedoStack([]);
    setMoveInput(String(targetFrameOneBased));
    setNotice({
      tone: "ok",
      message: `「${selectedTrack.label}」列の切替位置をコマ ${targetFrameOneBased} へ移動しました`,
    });
  };

  const syncSelectionFromDoc = (doc: XdtsDocument) => {
    if (!selected) return;
    const nextTrack = doc.tables[tableIndex]?.cellTracks.find(
      (t) => t.trackNo === selected.trackNo,
    );
    const nextSeg = nextTrack?.segments[selected.segmentIndex];
    if (nextSeg) {
      setMoveInput(frameLabel(nextSeg.startFrame));
    } else {
      setSelected(null);
      setMoveInput("");
    }
  };

  const handleUndoLastEdit = () => {
    if (!original || edits.length === 0) return;
    const undone = edits[edits.length - 1];
    const nextEdits = edits.slice(0, -1);
    const replayed = applyXdtsEdits(original, nextEdits);
    setCurrent(replayed.doc);
    setEdits(replayed.applied);
    if (undone) {
      setRedoStack((prev) => [undone, ...prev].slice(0, XDTS_MAX_HISTORY));
    }
    syncSelectionFromDoc(replayed.doc);
    setNotice({ tone: "ok", message: "直前の編集を 1 件取り消しました" });
  };

  const handleRedoEdit = () => {
    if (!original || redoStack.length === 0) return;
    const nextEdit = redoStack[0];
    if (!nextEdit) return;
    const nextEdits = pushXdtsHistory(edits, nextEdit, XDTS_MAX_HISTORY);
    const replayed = applyXdtsEdits(original, nextEdits);
    setCurrent(replayed.doc);
    setEdits(replayed.applied);
    setRedoStack((prev) => prev.slice(1));
    syncSelectionFromDoc(replayed.doc);
    setNotice({ tone: "ok", message: "取り消した編集を 1 件やり直しました" });
  };

  const handleMoveInputSubmit = () => {
    if (hasDisallowedControlChars(moveInput, false)) {
      setNotice({
        tone: "warn",
        message: "コマ番号に制御文字が含まれています。半角整数で入力してください",
      });
      return;
    }
    const parsed = parseStrictXdtsFrameInput(moveInput, table?.duration ?? 1);
    if (!parsed.ok) {
      setNotice({ tone: "warn", message: parsed.message });
      return;
    }
    applyMove(parsed.frame);
  };

  const handleResetEdits = () => {
    if (!original) return;
    setCurrent(original);
    setEdits([]);
    setRedoStack([]);
    if (selected) {
      const origSeg = original.tables[tableIndex]?.cellTracks.find(
        (t) => t.trackNo === selected.trackNo,
      )?.segments[selected.segmentIndex];
      if (origSeg) setMoveInput(frameLabel(origSeg.startFrame));
    }
    setNotice({ tone: "ok", message: "編集をすべて取り消し、原本の状態へ戻しました" });
  };

  const handleDiscard = () => {
    discardedRef.current = true;
    loadFileGenRef.current += 1;
    importFileGenRef.current += 1;
    copyGenRef.current += 1;
    clearCopyTimer();
    setCopiedExport(false);
    setRawText(null);
    setOriginal(null);
    setCurrent(null);
    setEdits([]);
    setRedoStack([]);
    setAvailableByLabel({});
    setSelected(null);
    setNotice(null);
    setLoadError(null);
    setPasteText("");
    setImportJsonText("");
    setMoveInput("");
    setSearchQuery("");
    setFilterMode("all");
    setShareOpen(false);
    setShareFeedback(null);
    clearXdtsSession(storage);
  };

  const handleCopyExport = async () => {
    const gen = ++copyGenRef.current;
    clearCopyTimer();
    if (
      typeof navigator === "undefined" ||
      !navigator.clipboard ||
      typeof navigator.clipboard.writeText !== "function"
    ) {
      setCopiedExport(false);
      setShareFeedback({
        tone: "error",
        text: "この環境ではクリップボードへのコピーを利用できません。",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(formattedExportText);
      if (!mountedRef.current || !openRef.current || gen !== copyGenRef.current) return;
      setCopiedExport(true);
      setShareFeedback({
        tone: "ok",
        text: `${
          exportFormat === "csv"
            ? "CSV（UTF-8 BOM）"
            : exportFormat === "json"
              ? "共有用 JSON"
              : "Markdown 差分レポート"
        }をコピーしました。`,
      });
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (!mountedRef.current || gen !== copyGenRef.current) return;
        setCopiedExport(false);
      }, 1600);
    } catch {
      if (!mountedRef.current || !openRef.current || gen !== copyGenRef.current) return;
      setCopiedExport(false);
      setShareFeedback({
        tone: "error",
        text: "クリップボードへのコピーに失敗しました。手動で選択してコピーしてください。",
      });
    }
  };

  const handleDownloadExport = () => {
    const ext = exportFormat === "csv" ? "csv" : exportFormat === "json" ? "json" : "md";
    const mime =
      exportFormat === "csv"
        ? "text/csv;charset=utf-8"
        : exportFormat === "json"
          ? "application/json;charset=utf-8"
          : "text/markdown;charset=utf-8";
    const res = downloadBlobText(formattedExportText, mime, `${fileBaseName}-diff.${ext}`);
    if (!res.ok) {
      setShareFeedback({ tone: "error", text: res.error });
      return;
    }
    setShareFeedback({ tone: "ok", text: `${ext.toUpperCase()} ファイルを保存しました。` });
  };

  const applyImportText = (rawJson: string) => {
    if (!original || !current) return;
    if (!rawJson.trim()) {
      setShareFeedback({
        tone: "error",
        text: "取り込む JSON を入力またはファイル選択してください。",
      });
      return;
    }
    if (utf8ByteLength(rawJson) > MAX_XDTS_BYTES) {
      setShareFeedback({
        tone: "error",
        text: "共有 JSON のサイズが上限（5 MB）を超えています。",
      });
      return;
    }
    if (hasDisallowedControlChars(rawJson, true)) {
      setShareFeedback({
        tone: "error",
        text: "共有 JSON に制御文字が含まれています。不正な文字を取り除いてください。",
      });
      return;
    }
    const plan = planXdtsPackImport(rawJson, current, edits, savedPacks, importPolicy, tableIndex);
    if (!plan.ok) {
      setShareFeedback({ tone: "error", text: plan.error });
      return;
    }
    const hasMatchingTrack = plan.pack.tracks.some((t) =>
      current.tables[tableIndex]?.cellTracks.some((ct) => ct.label === t.label),
    );
    if (
      plan.stats.added === 0 &&
      plan.stats.overwritten === 0 &&
      plan.stats.skipped === 0 &&
      (plan.stats.invalidEntries > 0 || !hasMatchingTrack)
    ) {
      setShareFeedback({
        tone: "error",
        text: `有効な取り込み対象がありませんでした（無効 ${plan.stats.invalidEntries}件）。比較案は保存していません。`,
      });
      return;
    }
    if (plan.editsToApply.length > 0) {
      let nextEdits = edits;
      for (const edit of plan.editsToApply) {
        nextEdits = pushXdtsHistory(nextEdits, edit, XDTS_MAX_HISTORY);
      }
      const replayed = applyXdtsEdits(original, nextEdits);
      setCurrent(replayed.doc);
      setEdits(replayed.applied);
      setRedoStack([]);
      syncSelectionFromDoc(replayed.doc);
    }
    setSavedPacks(plan.savedPacks);
    saveXdtsPacks(plan.savedPacks);
    setShareFeedback({ tone: "ok", text: formatXdtsImportSummary(plan.stats) });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const gen = ++importFileGenRef.current;
    try {
      const text = await readUtf8FileWithReader(file);
      if (!mountedRef.current || !openRef.current || gen !== importFileGenRef.current) return;
      setImportJsonText(text);
      applyImportText(text);
    } catch (err) {
      if (!mountedRef.current || !openRef.current || gen !== importFileGenRef.current) return;
      setShareFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "ファイルの読み込みに失敗しました。",
      });
    }
  };

  const handleDeleteSavedPack = (titleJa: string) => {
    const next = savedPacks.filter((p) => p.titleJa !== titleJa);
    setSavedPacks(next);
    saveXdtsPacks(next);
    setShareFeedback({ tone: "ok", text: `比較案「${titleJa}」を削除しました。` });
  };

  const handleExport = () => {
    if (!current) return;
    const check = verifyXdtsRoundTrip(current);
    if (!check.ok) {
      setNotice({ tone: "warn", message: `書き戻し内容の確認に失敗しました: ${check.mismatchJa}` });
      return;
    }
    const text = serializeXdts(current);
    const saveRes = downloadBlobText(
      text,
      "application/json;charset=utf-8",
      `${fileBaseName}.xdts`,
    );
    if (!saveRes.ok) {
      setNotice({
        tone: "warn",
        message: `書き戻し内容の一致確認は完了しましたが、ファイル保存に失敗しました: ${saveRes.error}`,
      });
      return;
    }
    setNotice({
      tone: "ok",
      message:
        "書き戻し内容を読み直して一致を確認し、別ファイルとして保存しました（原本は変更していません）",
    });
  };

  const modalNode = (
    <div
      ref={modalRef}
      data-testid="xdts-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="タイムシートスタジオ"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--bg-canvas)]/85 p-2 backdrop-blur-[2px] sm:p-3"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          backdropGuard.onMouseDown(event);
        }
      }}
      onPointerDown={backdropGuard.onPointerDown}
      onPointerUp={backdropGuard.onPointerUp}
      onPointerCancel={backdropGuard.onPointerCancel}
    >
      <div
        data-testid="xdts-modal"
        className="flex h-[min(720px,calc(100vh-16px))] w-[min(1240px,calc(100vw-16px))] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl sm:h-[min(720px,calc(100vh-24px))] sm:w-[min(1240px,calc(100vw-24px))]"
      >
        <div className="flex min-h-[42px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 sm:px-3.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Table2 className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <h2 className="m-0 truncate whitespace-nowrap text-[13px] font-semibold">
              タイムシートスタジオ
            </h2>
            <span className="hidden truncate text-[11px] text-[var(--text-secondary)] md:inline">
              外部の作画環境（XDTS）と絵の出し方・間を見比べて往復します
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {original && (
              <button
                type="button"
                data-testid="xdts-discard-btn"
                onClick={handleDiscard}
                className="h-[26px] whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                別のファイルを読み込む
              </button>
            )}
            <button
              type="button"
              aria-label="閉じる"
              onClick={onClose}
              className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {!original || !current || !table ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto p-4 sm:p-6">
            <div className="w-full max-w-[640px] space-y-2.5">
              <p className="m-0 text-[12px] font-semibold">XDTS ファイルを読み込みます</p>
              <p className="m-0 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                作画担当から受け取った XDTS（見出し行つき・JSON
                のみのどちらでも可）を選ぶか、中身を貼り付けてください。
                読み込んだ原本は編集しても変わりません。
              </p>
              <textarea
                data-testid="xdts-load-textarea"
                aria-label="XDTS の内容"
                rows={7}
                value={pasteText}
                onChange={(e) => {
                  setLoadError(null);
                  setPasteText(e.target.value);
                }}
                placeholder={'exchangeDigitalTimeSheet Save Data\n{"timeTables":[...]}'}
                className="w-full resize-none rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              {loadError && (
                <p
                  role="alert"
                  data-testid="xdts-load-error"
                  className="m-0 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
                >
                  {loadError}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="xdts-load-btn"
                  onClick={() => loadText(pasteText)}
                  className="h-[28px] rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:ring-1 enabled:hover:ring-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  貼り付けた内容を読み込む
                </button>
                <button
                  type="button"
                  data-testid="xdts-file-btn"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-[28px] items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <FileUp className="h-3.5 w-3.5" />
                  <span>ファイルを選ぶ</span>
                </button>
                <button
                  type="button"
                  data-testid="xdts-sample-btn"
                  onClick={() => loadText(buildSampleXdtsText())}
                  className="h-[28px] rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
                >
                  サンプルで試す
                </button>
                <input
                  ref={fileInputRef}
                  data-testid="xdts-file-input"
                  type="file"
                  accept=".xdts,.json,.txt"
                  aria-label="XDTS ファイルを選択"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
            {/* Time sheet grid */}
            <section className="flex min-h-[260px] min-w-0 flex-1 flex-col overflow-hidden border-b border-[var(--border-default)] md:min-h-0 md:border-r md:border-b-0">
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px]">
                <span
                  data-testid="xdts-total-frames"
                  className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-semibold tabular-nums"
                >
                  総コマ数 {table.duration}
                </span>
                <span className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 tabular-nums">
                  絵の列 {table.cellTracks.length}
                </span>
                <span
                  data-testid="xdts-original-badge"
                  className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[var(--tone-emerald-fg)]"
                >
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                  <span>原本は読み込んだまま保持中</span>
                </span>
                <span className="text-[var(--text-muted)]">
                  絵が切り替わるコマをクリックして選びます
                </span>
              </div>
              <div
                data-testid="xdts-filter-bar"
                className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[10px]"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  <div className="relative w-full min-w-0 sm:w-[190px] sm:max-w-full">
                    <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      data-testid="xdts-search-input"
                      aria-label="列名・絵番号・コマ番号で検索"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="列名・絵番号・コマ検索"
                      className="h-[24px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-5 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {XDTS_FILTER_OPTIONS.map((opt) => {
                      const active = filterMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`xdts-filter-${opt.id}`}
                          aria-pressed={active}
                          onClick={() => setFilterMode(opt.id)}
                          className={`h-[22px] rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    data-testid="xdts-filter-count"
                    className="whitespace-nowrap font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
                  >
                    表示 列 {filteredGrid.visibleTracks.length}/{resolved.length}・コマ{" "}
                    {filteredGrid.visibleFrames.length}/{frameNumbers.length}
                  </span>
                  {(searchQuery.trim().length > 0 || filterMode !== "all") && (
                    <button
                      type="button"
                      data-testid="xdts-filter-clear-btn"
                      onClick={() => {
                        setSearchQuery("");
                        setFilterMode("all");
                      }}
                      className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      解除
                    </button>
                  )}
                </div>
              </div>
              {searchError && (
                <p
                  role="alert"
                  data-testid="xdts-search-error"
                  className="m-0 shrink-0 border-b border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-3 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  {searchError}
                </p>
              )}
              <div
                data-testid="xdts-grid"
                className="min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)]"
              >
                {filteredGrid.visibleTracks.length === 0 ||
                filteredGrid.visibleFrames.length === 0 ? (
                  <div
                    data-testid="xdts-filter-empty"
                    className="flex h-full items-center justify-center p-6 text-[11px] text-[var(--text-secondary)]"
                  >
                    現在の検索・絞り込み条件に該当する列またはコマはありません。
                  </div>
                ) : (
                  <table className="w-full border-collapse text-[11px] tabular-nums">
                    <thead className="sticky top-0 z-10 bg-[var(--bg-surface)]">
                      <tr>
                        <th className="w-[46px] border-b border-r border-[var(--border-default)] px-1 py-1 text-right text-[10px] font-medium text-[var(--text-muted)]">
                          コマ
                        </th>
                        {filteredGrid.visibleTracks.map(({ track }) => (
                          <th
                            key={track.trackNo}
                            className="min-w-[76px] border-b border-r border-[var(--border-default)] px-1 py-1 text-center text-[11px] font-semibold"
                          >
                            <div>{track.label}</div>
                            {(() => {
                              const roleText = trackRoleLabel(track.role);
                              const showRole = roleText !== track.label;
                              if (!showRole && !track.edited) return null;
                              return (
                                <div className="text-[10px] font-normal text-[var(--text-muted)]">
                                  {showRole ? roleText : ""}
                                  {showRole && track.edited ? "・" : ""}
                                  {track.edited ? "編集済み" : ""}
                                </div>
                              );
                            })()}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredGrid.visibleFrames.map((frame) => (
                        <tr key={frame} className={frame % 2 === 0 ? "" : "bg-[var(--bg-subbar)]"}>
                          <td className="border-r border-[var(--border-subtle)] px-1 text-right text-[10px] text-[var(--text-muted)]">
                            {frameLabel(frame)}
                          </td>
                          {filteredGrid.visibleTracks.map(
                            ({ track, cells, originalCells, starts }) => {
                              const segIdx = starts.get(frame);
                              const isStart = segIdx !== undefined;
                              const seg = isStart ? track.segments[segIdx] : null;
                              const cell = cells[frame];
                              const isSelected =
                                selected?.trackNo === track.trackNo &&
                                selected.segmentIndex === segIdx;
                              const isMissing = missingKeys.has(`${track.label}:${frame}`);
                              const changed =
                                originalCells !== null && originalCells[frame] !== cell;
                              const clickable = isStart && (segIdx ?? 0) >= 1;
                              return (
                                <td
                                  key={track.trackNo}
                                  data-testid={`xdts-cell-${track.trackNo}-${frame}`}
                                  className={`h-[20px] border-r border-[var(--border-subtle)] px-1 text-center ${
                                    isSelected
                                      ? "bg-[var(--accent-tint)] ring-1 ring-inset ring-[var(--accent-focus)]"
                                      : changed
                                        ? "bg-[var(--tone-amber-bg)]"
                                        : ""
                                  }`}
                                >
                                  {isStart && seg ? (
                                    <button
                                      type="button"
                                      disabled={!clickable}
                                      onClick={() =>
                                        selectSwitch(track.trackNo, segIdx ?? 0, frame)
                                      }
                                      title={
                                        clickable
                                          ? `絵 ${seg.cell ?? "空白"} の切替位置（コマ ${frameLabel(frame)}）を選ぶ`
                                          : "最初の絵の開始位置は動かせません"
                                      }
                                      className={`w-full rounded-[2px] px-1 font-semibold ${
                                        seg.cell === null
                                          ? "text-[var(--text-muted)]"
                                          : isMissing
                                            ? "text-[var(--btn-danger-fg)] underline decoration-wavy"
                                            : "text-[var(--text-primary)]"
                                      } ${clickable ? "hover:bg-[var(--bg-hover)]" : "cursor-default"}`}
                                    >
                                      {seg.cell ?? "×"}
                                    </button>
                                  ) : (
                                    <span className="text-[var(--text-muted)]">
                                      {cell === null ? "" : "│"}
                                    </span>
                                  )}
                                </td>
                              );
                            },
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>

            {/* Inspector */}
            <aside className="flex w-full shrink-0 flex-col gap-2.5 bg-[var(--bg-panel)] p-3 md:w-[368px] md:overflow-y-auto">
              {/* Selected switch editor */}
              <div className="space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                <div className="text-[11px] font-semibold">切替位置の編集</div>
                {selectedTrack && selectedSegment ? (
                  <>
                    <p className="m-0 text-[11px] text-[var(--text-secondary)]">
                      「{selectedTrack.label}」列の絵 {selectedSegment.cell ?? "（空白）"}{" "}
                      は、現在コマ {frameLabel(selectedSegment.startFrame)} から{" "}
                      {selectedSegment.length} コマ続きます
                    </p>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        data-testid="xdts-move-minus"
                        aria-label="1 コマ前へ"
                        onClick={() => applyMove(selectedSegment.startFrame)}
                        className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <input
                        type="text"
                        inputMode="numeric"
                        data-testid="xdts-move-input"
                        aria-label="新しい開始コマ"
                        value={moveInput}
                        onChange={(e) => {
                          if (notice?.tone === "warn") setNotice(null);
                          setMoveInput(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (isImeComposingStudioKey(e) || e.repeat) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleMoveInputSubmit();
                          }
                        }}
                        className="h-[26px] w-[72px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-center text-[11px] tabular-nums outline-none focus:border-[var(--accent-focus)]"
                      />
                      <button
                        type="button"
                        data-testid="xdts-move-plus"
                        aria-label="1 コマ後ろへ"
                        onClick={() => applyMove(selectedSegment.startFrame + 2)}
                        className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        data-testid="xdts-move-apply"
                        onClick={handleMoveInputSubmit}
                        className="h-[26px] min-w-[96px] flex-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:ring-1 enabled:hover:ring-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                      >
                        この位置へ移動
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="m-0 text-[11px] text-[var(--text-muted)]">
                    左の表で、絵が切り替わるコマ（番号が書かれたセル）をクリックしてください。
                  </p>
                )}
                {notice && (
                  <p
                    role={notice.tone === "warn" ? "alert" : "status"}
                    data-testid="xdts-notice"
                    className={`m-0 text-[11px] leading-snug ${
                      notice.tone === "warn"
                        ? "text-[var(--status-warn)]"
                        : "text-[var(--status-ok)]"
                    }`}
                  >
                    {notice.message}
                  </p>
                )}
              </div>

              {/* Segment list per column */}
              <div className="space-y-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                <div className="text-[11px] font-semibold">各列の切替（開始・長さ・絵）</div>
                {table.cellTracks.map((track) => (
                  <div key={track.trackNo} className="text-[11px]">
                    <div className="font-medium text-[var(--text-secondary)]">
                      {trackRoleLabel(track.role) !== track.label
                        ? `${track.label}（${trackRoleLabel(track.role)}）`
                        : track.label}
                    </div>
                    <div className="flex flex-wrap gap-x-2 gap-y-0.5 tabular-nums text-[var(--text-primary)]">
                      {track.segments.map((seg) => (
                        <span key={seg.startFrame} className="whitespace-nowrap">
                          {frameLabel(seg.startFrame)}〜{seg.length}コマ:{" "}
                          <strong>{seg.cell ?? "空白"}</strong>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              {/* Missing drawings */}
              <div
                data-testid="xdts-missing-section"
                className="space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
              >
                <div className="text-[11px] font-semibold">絵の不足の確認</div>
                {table.cellTracks.map((track) => {
                  const spec = specByLabel[track.label];
                  return (
                    <label key={track.trackNo} className="flex items-center gap-1.5 text-[11px]">
                      <span className="w-[44px] shrink-0 text-[var(--text-secondary)]">
                        {track.label}
                      </span>
                      <input
                        type="text"
                        data-testid={`xdts-available-${track.trackNo}`}
                        aria-label={`${track.label} 列の用意済みの絵`}
                        value={availableByLabel[track.label] ?? ""}
                        onChange={(e) =>
                          setAvailableByLabel((prev) => ({
                            ...prev,
                            [track.label]: e.target.value,
                          }))
                        }
                        placeholder="用意済みの絵（例: 1-12, 15）"
                        className="h-[24px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[11px] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
                      />
                      {!spec && (
                        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                          未確認
                        </span>
                      )}
                    </label>
                  );
                })}
                {availableErrors.length > 0 && (
                  <div
                    role="alert"
                    data-testid="xdts-available-error"
                    className="m-0 space-y-0.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {availableErrors.map((entry) => (
                      <div key={entry.label}>
                        「{entry.label}」列: {entry.messages.join(" / ")}
                      </div>
                    ))}
                  </div>
                )}
                {Object.keys(specByLabel).length === 0 ? (
                  <p className="m-0 text-[10px] text-[var(--text-muted)]">
                    用意済みの絵の番号を入れると、指示にあって足りない絵を一覧にします。
                  </p>
                ) : missing.length === 0 && availableErrors.length === 0 ? (
                  <p
                    role="status"
                    data-testid="xdts-missing-none"
                    className="m-0 flex items-center gap-1 text-[11px] text-[var(--status-ok)]"
                  >
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                    <span>確認した列に不足している絵はありません</span>
                  </p>
                ) : missing.length === 0 ? null : (
                  <ul data-testid="xdts-missing-list" className="m-0 space-y-0.5 pl-0 text-[11px]">
                    {(() => {
                      const nextKey = makeDeduplicatedKeyFactory();
                      return missing.map((m) => (
                        <li
                          key={nextKey(`${m.trackLabel}-${m.startFrame}-${m.cell}`)}
                          className="flex items-start gap-1 text-[var(--btn-danger-fg)]"
                        >
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>
                            「{m.trackLabel}」列 コマ {frameLabel(m.startFrame)}（{m.length}コマ）:
                            絵 {m.cell} がありません
                          </span>
                        </li>
                      ));
                    })()}
                  </ul>
                )}
              </div>

              {/* Unsupported instructions */}
              <div
                data-testid="xdts-unsupported-section"
                className="space-y-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
              >
                <div className="text-[11px] font-semibold">引き継げない指示</div>
                {current.unsupported.length === 0 ? (
                  <p className="m-0 flex items-center gap-1 text-[11px] text-[var(--status-ok)]">
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                    <span>引き継げない指示はありません</span>
                  </p>
                ) : (
                  <ul
                    data-testid="xdts-unsupported-list"
                    className="m-0 space-y-0.5 pl-0 text-[11px]"
                  >
                    {(() => {
                      const nextKey = makeDeduplicatedKeyFactory();
                      return current.unsupported.map((item) => (
                        <li
                          key={nextKey(`${item.tableIndex}-${item.kind}-${item.label}`)}
                          className="flex items-start gap-1 text-[var(--tone-amber-fg)]"
                        >
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>{item.detailJa}</span>
                        </li>
                      ));
                    })()}
                  </ul>
                )}
              </div>

              {/* Change confirmation */}
              {diff && (
                <div
                  data-testid="xdts-diff-summary"
                  className="space-y-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[11px]"
                >
                  <div className="text-[11px] font-semibold">変更内容の確認</div>
                  {edits.length === 0 ? (
                    <p className="m-0 text-[var(--text-muted)]">
                      まだ編集していません（原本のままです）
                    </p>
                  ) : (
                    <>
                      <p className="m-0">
                        総コマ数 {diff.totalFramesBefore} → {diff.totalFramesAfter}（
                        {diff.totalFramesMatch ? "一致" : "不一致"}）
                      </p>
                      <p
                        role={diff.outsideEditsIdentical ? "status" : "alert"}
                        className={`m-0 ${diff.outsideEditsIdentical ? "text-[var(--status-ok)]" : "text-[var(--btn-danger-fg)]"}`}
                      >
                        {diff.outsideEditsIdentical
                          ? "変更箇所以外の指示はすべて原本と一致しています"
                          : "変更箇所以外にも差があります"}
                      </p>
                      <ul className="m-0 space-y-0.5 pl-0 tabular-nums">
                        {(() => {
                          const nextKey = makeDeduplicatedKeyFactory();
                          return diff.changedRanges.map((r) => (
                            <li
                              key={nextKey(
                                `${r.tableIndex}-${r.trackLabel}-${r.fromFrame}-${r.toFrame}`,
                              )}
                            >
                              「{r.trackLabel}」列 コマ {frameLabel(r.fromFrame)}
                              {r.toFrame > r.fromFrame ? `〜${frameLabel(r.toFrame)}` : ""}: 絵{" "}
                              {r.before ?? "空白"} → {r.after ?? "空白"}
                            </li>
                          ));
                        })()}
                      </ul>
                    </>
                  )}
                </div>
              )}

              {/* 3-format report export & JSON share */}
              <div className="space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="text-[11px] font-semibold">切替・差分レポート書出</div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="xdts-export-copy-btn"
                      onClick={() => void handleCopyExport()}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Copy className="h-2.5 w-2.5" />
                      <span>{copiedExport ? "コピー済" : "コピー"}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="xdts-export-download-btn"
                      onClick={handleDownloadExport}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="h-2.5 w-2.5" />
                      <span>保存</span>
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: "markdown", label: "Markdown" },
                      { id: "csv", label: "CSV" },
                      { id: "json", label: "JSON" },
                    ] as const
                  ).map((fmt) => (
                    <button
                      key={fmt.id}
                      type="button"
                      data-testid={`xdts-export-format-${fmt.id}`}
                      aria-pressed={exportFormat === fmt.id}
                      onClick={() => setExportFormat(fmt.id)}
                      className={`h-[22px] flex-1 rounded-[2px] border px-1.5 text-[10px] font-medium ${
                        exportFormat === fmt.id
                          ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {fmt.label}
                    </button>
                  ))}
                </div>
                <pre
                  data-testid="xdts-export-preview"
                  className="m-0 max-h-[104px] overflow-auto rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)] select-text"
                >
                  {formattedExportText}
                </pre>

                <details
                  open={shareOpen || undefined}
                  onToggle={(e) => setShareOpen((e.currentTarget as HTMLDetailsElement).open)}
                  data-testid="xdts-share-drawer"
                  className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)]"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                    <span>共有データ読込・比較案（{savedPacks.length}件）</span>
                    <span className="font-normal text-[var(--text-muted)]">開閉</span>
                  </summary>
                  <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-2">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <label className="inline-flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                        <span>重複時</span>
                        <select
                          data-testid="xdts-import-policy"
                          value={importPolicy}
                          onChange={(e) =>
                            setImportPolicy(e.target.value as XdtsImportConflictPolicy)
                          }
                          className="h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                        >
                          <option value="skip">スキップ</option>
                          <option value="overwrite">上書き</option>
                          <option value="rename">別名追加</option>
                        </select>
                      </label>
                      <div className="flex items-center gap-1">
                        <input
                          ref={importFileInputRef}
                          data-testid="xdts-import-file-input"
                          type="file"
                          accept=".json,application/json"
                          aria-label="共有 JSON ファイルを選択"
                          onChange={(e) => void handleImportFile(e)}
                          className="hidden"
                        />
                        <button
                          type="button"
                          data-testid="xdts-import-file-btn"
                          onClick={() => importFileInputRef.current?.click()}
                          className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <Upload className="h-2.5 w-2.5" />
                          <span>ファイル</span>
                        </button>
                        <button
                          type="button"
                          data-testid="xdts-import-apply-btn"
                          onClick={() => applyImportText(importJsonText)}
                          className="inline-flex h-[22px] items-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                        >
                          読込
                        </button>
                      </div>
                    </div>
                    <textarea
                      data-testid="xdts-import-textarea"
                      aria-label="共有 JSON"
                      rows={3}
                      value={importJsonText}
                      onChange={(e) => {
                        if (shareFeedback?.tone === "error") setShareFeedback(null);
                        setImportJsonText(e.target.value);
                      }}
                      placeholder="shitateya-xdts-timesheet-pack v1 の JSON…"
                      className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                    />
                    {savedPacks.length > 0 && (
                      <div data-testid="xdts-saved-packs-list" className="space-y-1">
                        {(() => {
                          const nextKey = makeDeduplicatedKeyFactory();
                          return savedPacks.map((pack) => (
                            <div
                              key={nextKey(pack.titleJa)}
                              className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px]"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium text-[var(--text-primary)]">
                                  {pack.titleJa}
                                </div>
                                <div className="truncate font-mono text-[10px] text-[var(--text-secondary)]">
                                  {pack.trackCount}列 / 差分 {pack.diffCount} / 不足{" "}
                                  {pack.missingCount}
                                </div>
                              </div>
                              <button
                                type="button"
                                aria-label={`${pack.titleJa} を削除`}
                                onClick={() => handleDeleteSavedPack(pack.titleJa)}
                                className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)]"
                              >
                                <Trash2 className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          ));
                        })()}
                      </div>
                    )}
                  </div>
                </details>

                {shareFeedback && (
                  <div
                    data-testid="xdts-share-feedback"
                    role={shareFeedback.tone === "error" ? "alert" : "status"}
                    className={`rounded-[3px] border px-2 py-1 text-[10px] font-medium ${
                      shareFeedback.tone === "error"
                        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    }`}
                  >
                    {shareFeedback.text}
                  </div>
                )}
              </div>

              <div className="mt-auto flex flex-col gap-1.5">
                <button
                  type="button"
                  data-testid="xdts-export-btn"
                  onClick={handleExport}
                  className="inline-flex min-h-[32px] items-center justify-center gap-1.5 rounded-[4px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 py-1.5 text-center text-[12px] leading-snug font-semibold text-[var(--accent-on-solid)] enabled:hover:ring-1 enabled:hover:ring-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" />
                  <span>XDTS として書き戻し（別ファイルで保存）</span>
                </button>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    data-testid="xdts-undo-last-btn"
                    disabled={edits.length === 0}
                    onClick={handleUndoLastEdit}
                    className="inline-flex h-[28px] flex-1 items-center justify-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--bg-active)] disabled:text-[var(--text-secondary)] disabled:opacity-100"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>直前を戻す</span>
                  </button>
                  <button
                    type="button"
                    data-testid="xdts-redo-btn"
                    disabled={redoStack.length === 0}
                    onClick={handleRedoEdit}
                    className="inline-flex h-[28px] flex-1 items-center justify-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--bg-active)] disabled:text-[var(--text-secondary)] disabled:opacity-100"
                  >
                    <Redo2 className="h-3 w-3" />
                    <span>やり直す</span>
                  </button>
                </div>
                <button
                  type="button"
                  data-testid="xdts-reset-edits-btn"
                  disabled={edits.length === 0}
                  onClick={handleResetEdits}
                  className="inline-flex h-[26px] items-center justify-center gap-1 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--bg-active)] disabled:text-[var(--text-secondary)] disabled:opacity-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>すべて取り消す</span>
                </button>
              </div>
            </aside>
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalNode, document.body) : modalNode;
}
