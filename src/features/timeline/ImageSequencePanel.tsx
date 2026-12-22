import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  Images,
  RefreshCw,
} from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import {
  createSampleGapSequencePaths,
  extractBaseName,
  type ImageSequenceGapPolicy,
  listAllResolvedSequenceSlots,
} from "./imageSequenceEngine";
import { imageSequenceStoreActions, useImageSequenceState } from "./imageSequenceStore";

export interface ImageSequencePanelProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
  initialOpen?: boolean;
}

const GAP_POLICY_OPTIONS: ReadonlyArray<{
  value: ImageSequenceGapPolicy;
  label: string;
  hint: string;
}> = [
  { value: "leave_blank", label: "空ける（透明）", hint: "欠番を透明コマのまま維持" },
  { value: "hold_previous", label: "直前の絵で補う", hint: "直前にある絵を保持表示" },
  { value: "substitute_path", label: "指定画像で補う", hint: "指定PNGを欠番へ表示" },
];

export function ImageSequencePanel({
  studio,
  selectedClip,
  initialOpen = true,
}: ImageSequencePanelProps) {
  const { sequences, selectedClipId, lastError, lastExportSummary } = useImageSequenceState();
  const [open, setOpen] = useState(initialOpen);
  const [substituteDraft, setSubstituteDraft] = useState("gap_placeholder.png");
  const [exportDirDraft, setExportDirDraft] = useState("./exported_png_sequence");
  const [exportPrefixDraft, setExportPrefixDraft] = useState("take_");
  const [exportPadWidth, setExportPadWidth] = useState(4);
  const [transparentBg, setTransparentBg] = useState(true);
  const [replacingFrameNumber, setReplacingFrameNumber] = useState<number | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const replaceFileRef = useRef<HTMLInputElement | null>(null);
  const substituteFileRef = useRef<HTMLInputElement | null>(null);

  const activeSequence = useMemo(() => {
    if (selectedClip) {
      const matched = sequences.find((s) => s.clipId === selectedClip.id);
      if (matched) return matched;
    }
    return sequences.find((s) => s.clipId === selectedClipId) ?? sequences[0] ?? null;
  }, [selectedClip, sequences, selectedClipId]);

  const resolvedSlots = useMemo(
    () => (activeSequence ? listAllResolvedSequenceSlots(activeSequence) : []),
    [activeSequence],
  );

  const fps = Math.max(1, studio.timeline?.fps ?? 24);
  const activeTrackId = useMemo(() => {
    const tracks = studio.timeline?.tracks ?? [];
    const overlayTrack = tracks.find((t) => t.kind === "video" && t.id !== "v1");
    const mainVideo = tracks.find((t) => t.kind === "video");
    return overlayTrack?.id ?? mainVideo?.id ?? "v2";
  }, [studio.timeline?.tracks]);

  const handleImportFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const names = Array.from(files).map((f) => f.name);
    imageSequenceStoreActions.importFromPaths(names, {
      trackId: activeTrackId,
      gapPolicy: "leave_blank",
    });
    e.target.value = "";
  };

  const handleLoadSampleSequence = () => {
    imageSequenceStoreActions.importFromPaths(createSampleGapSequencePaths(), {
      trackId: activeTrackId,
      name: "作画セル連番（1〜10）",
      gapPolicy: "leave_blank",
    });
  };

  const handleSelectGapPolicy = (policy: ImageSequenceGapPolicy) => {
    if (!activeSequence) return;
    const subPath =
      policy === "substitute_path"
        ? activeSequence.substitutePath || substituteDraft.trim() || "gap_placeholder.png"
        : undefined;
    imageSequenceStoreActions.setGapPolicy(activeSequence.clipId, policy, subPath);
  };

  const handleSubstituteFilePicked = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeSequence) return;
    setSubstituteDraft(file.name);
    imageSequenceStoreActions.setGapPolicy(activeSequence.clipId, "substitute_path", file.name);
    e.target.value = "";
  };

  const handleReplaceFilePicked = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeSequence || replacingFrameNumber === null) return;
    imageSequenceStoreActions.replaceFrame(activeSequence.clipId, replacingFrameNumber, file.name);
    setReplacingFrameNumber(null);
    e.target.value = "";
  };

  const handleExportSequence = () => {
    if (!activeSequence) return;
    void imageSequenceStoreActions.exportTransparentSequence(activeSequence.clipId, {
      outputDir: exportDirDraft,
      prefix: exportPrefixDraft,
      startNumber: 1,
      padWidth: exportPadWidth,
      transparentBackground: transparentBg,
    });
  };

  const badgeText = activeSequence
    ? activeSequence.missingIndices.length > 0
      ? `${activeSequence.totalSlots}コマ · 欠番${activeSequence.missingIndices.length}`
      : `${activeSequence.totalSlots}コマ`
    : "未読込";

  return (
    <section
      data-testid="image-sequence-section"
      className="border-b border-[var(--border-subtle)]"
    >
      <button
        type="button"
        data-testid="image-sequence-section-toggle"
        onClick={() => setOpen((v) => !v)}
        className="flex h-[26px] w-full items-center justify-between gap-1.5 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >
        <span className="flex min-w-0 items-center gap-1">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <Images className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">透過PNG連番</span>
        </span>
        <span
          data-testid="image-sequence-badge"
          className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[9px] font-medium tabular-nums ${
            activeSequence && activeSequence.missingIndices.length > 0
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
          }`}
        >
          {badgeText}
        </span>
      </button>

      {open && (
        <div className="space-y-2 bg-[var(--bg-panel)] px-2.5 py-2 text-[10px]">
          <input
            ref={importFileRef}
            type="file"
            accept=".png,image/png"
            multiple
            data-testid="image-sequence-file-input"
            onChange={handleImportFiles}
            className="hidden"
          />
          <input
            ref={replaceFileRef}
            type="file"
            accept=".png,image/png"
            data-testid="image-sequence-replace-file-input"
            onChange={handleReplaceFilePicked}
            className="hidden"
          />
          <input
            ref={substituteFileRef}
            type="file"
            accept=".png,image/png"
            data-testid="image-sequence-substitute-file-input"
            onChange={handleSubstituteFilePicked}
            className="hidden"
          />

          {/* Import Action Bar */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="image-sequence-import-btn"
              onClick={() => importFileRef.current?.click()}
              className="flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
            >
              <FolderOpen className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span>連番PNGを読込</span>
            </button>
            <button
              type="button"
              data-testid="image-sequence-load-sample-btn"
              onClick={handleLoadSampleSequence}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            >
              欠番サンプルを試す
            </button>
          </div>

          {lastError && (
            <div
              role="alert"
              data-testid="image-sequence-error"
              className="rounded-[2px] border border-[var(--status-danger)]/50 bg-[var(--status-danger)]/10 px-2 py-1 text-[9.5px] text-[var(--status-danger)]"
            >
              {lastError}
            </div>
          )}

          {!activeSequence ? (
            <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-2 text-[9.5px] text-[var(--text-muted)]">
              番号付きの透過PNG群を読み込むと、自然数値順（1, 2, …,
              10）で並べ、欠番を詰めずに透過と描画位置を保ってタイムラインへ配置します。
            </p>
          ) : (
            <div className="space-y-2">
              {/* Summary Header */}
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-[var(--text-primary)]">
                    {activeSequence.name}
                  </span>
                  <span
                    data-testid="image-sequence-span-summary"
                    className="shrink-0 text-[9.5px] text-[var(--text-secondary)] tabular-nums"
                  >
                    #{activeSequence.startNumber}〜#{activeSequence.endNumber}（全
                    {activeSequence.totalSlots}コマ / {fps}fps）
                  </span>
                </div>
                <div className="mt-0.5 text-[9px] text-[var(--text-muted)] tabular-nums">
                  実在 {activeSequence.frames.length} 枚 · 透過・位置保持モード
                </div>
              </div>

              {/* Missing Frame Alert */}
              {activeSequence.missingIndices.length > 0 && (
                <div
                  data-testid="image-sequence-missing-banner"
                  className="flex items-start gap-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1.5 text-[9.5px] text-[var(--tone-amber-fg)]"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold">
                      欠番を検知: {activeSequence.missingIndices.map((n) => `#${n}`).join(", ")}
                    </div>
                    <div className="text-[9px] opacity-90">
                      無断で詰めずに総尺 {activeSequence.totalSlots}{" "}
                      コマを保っています。扱いを選んでください。
                    </div>
                  </div>
                </div>
              )}

              {/* Gap Policy Selector */}
              <div className="space-y-1">
                <div className="text-[9.5px] font-medium text-[var(--text-secondary)]">
                  欠番の扱い
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {GAP_POLICY_OPTIONS.map((opt) => {
                    const selected = activeSequence.gapPolicy === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-testid={`gap-policy-${opt.value}`}
                        aria-pressed={selected}
                        title={opt.hint}
                        onClick={() => handleSelectGapPolicy(opt.value)}
                        className={`rounded-[2px] border px-1.5 py-1 text-center text-[9.5px] font-medium transition-colors ${
                          selected
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {activeSequence.gapPolicy === "substitute_path" && (
                  <div className="flex items-center gap-1 pt-0.5">
                    <input
                      type="text"
                      aria-label="欠番の指定画像パス"
                      data-testid="gap-substitute-path-input"
                      value={activeSequence.substitutePath ?? substituteDraft}
                      onChange={(e) => {
                        setSubstituteDraft(e.target.value);
                        if (e.target.value.trim()) {
                          imageSequenceStoreActions.setGapPolicy(
                            activeSequence.clipId,
                            "substitute_path",
                            e.target.value,
                          );
                        }
                      }}
                      placeholder="例: gap_placeholder.png"
                      className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[9.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <button
                      type="button"
                      data-testid="gap-substitute-pick-btn"
                      onClick={() => substituteFileRef.current?.click()}
                      className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[9px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                    >
                      選択
                    </button>
                  </div>
                )}
              </div>

              {/* Numeric Frame List + Single-Frame Replacement */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[9.5px] text-[var(--text-secondary)]">
                  <span className="font-medium">連番コマ一覧（数値順・1枚差替）</span>
                  <span className="text-[9px] text-[var(--text-muted)]">他コマ位置不変</span>
                </div>
                <div
                  data-testid="image-sequence-slot-list"
                  className="max-h-[144px] space-y-1 overflow-y-auto pr-0.5"
                >
                  {resolvedSlots.map((slot) => {
                    const statusLabel =
                      slot.kind === "image"
                        ? "実絵"
                        : slot.kind === "blank"
                          ? "欠番・透明"
                          : slot.kind === "hold_previous"
                            ? `直前#${slot.heldFromNumber}保持`
                            : "指定画像";
                    const fileLabel =
                      slot.kind === "blank" ? "（透明コマ）" : extractBaseName(slot.path);

                    return (
                      <div
                        key={slot.number}
                        data-testid={`sequence-slot-${slot.number}`}
                        data-slot-kind={slot.kind}
                        className={`flex items-center gap-1.5 rounded-[2px] border px-1.5 py-1 text-[9.5px] ${
                          slot.isMissingSlot
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)]/50"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                        }`}
                      >
                        <span className="w-7 shrink-0 font-timecode font-semibold text-[var(--text-primary)] tabular-nums">
                          #{slot.number}
                        </span>
                        <span
                          className={`shrink-0 rounded-[2px] px-1 py-0.5 text-[8.5px] font-medium ${
                            slot.isMissingSlot
                              ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                              : "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {statusLabel}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                          {fileLabel}
                        </span>
                        <button
                          type="button"
                          data-testid={`replace-slot-btn-${slot.number}`}
                          title={`#${slot.number} のみ別の透過PNGへ差し替え`}
                          onClick={() => {
                            setReplacingFrameNumber(slot.number);
                            replaceFileRef.current?.click();
                          }}
                          className="flex h-5 shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[8.5px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                        >
                          <RefreshCw className="h-2.5 w-2.5" />
                          <span>差替</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Transparent PNG Sequence Export */}
              <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                <div className="text-[9.5px] font-semibold text-[var(--text-primary)]">
                  透過PNG連番として書き戻し
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="space-y-0.5">
                    <span className="block text-[9px] text-[var(--text-muted)]">
                      ファイル接頭辞
                    </span>
                    <input
                      type="text"
                      data-testid="png-seq-export-prefix-input"
                      value={exportPrefixDraft}
                      onChange={(e) => setExportPrefixDraft(e.target.value)}
                      className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[9.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="block text-[9px] text-[var(--text-muted)]">ゼロ埋め桁数</span>
                    <select
                      data-testid="png-seq-export-pad-select"
                      value={exportPadWidth}
                      onChange={(e) => setExportPadWidth(Number.parseInt(e.target.value, 10))}
                      className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[9.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    >
                      <option value={0}>なし（1, 2, 10）</option>
                      <option value={3}>3桁（001）</option>
                      <option value={4}>4桁（0001）</option>
                    </select>
                  </label>
                </div>
                <label className="block space-y-0.5">
                  <span className="block text-[9px] text-[var(--text-muted)]">
                    書き出し先フォルダ
                  </span>
                  <input
                    type="text"
                    data-testid="png-seq-export-dir-input"
                    value={exportDirDraft}
                    onChange={(e) => setExportDirDraft(e.target.value)}
                    className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[9.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                </label>
                <label className="flex items-center justify-between gap-2 text-[9.5px] text-[var(--text-secondary)]">
                  <span>背景を外して透過PNG連番で書き出す</span>
                  <input
                    type="checkbox"
                    data-testid="png-seq-export-transparent-checkbox"
                    checked={transparentBg}
                    onChange={(e) => setTransparentBg(e.target.checked)}
                    className="accent-[var(--accent-focus)]"
                  />
                </label>
                <button
                  type="button"
                  data-testid="png-seq-export-btn"
                  onClick={handleExportSequence}
                  className="flex w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
                >
                  <Download className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                  <span>透過PNG連番を書き出す</span>
                </button>
                {lastExportSummary && (
                  <p
                    data-testid="png-seq-export-summary"
                    className="text-[9px] text-[var(--status-success)]"
                  >
                    {lastExportSummary}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
