import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  CheckCircle2,
  Clock,
  FileImage,
  GitCompareArrows,
  MapPin,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  Users,
  Volume2,
} from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
import type { MediaPoolItem } from "../../app/studioTypes";
import { CUT_VERSION_STATUS_LABELS, resolveActiveCutVersion } from "./cutReviewEngine";
import {
  formatDurationSecondsAndFrames,
  type StoryboardCharacterAppearance,
  type StoryboardCut,
  type StoryboardCutPatch,
  type StoryboardStoryContext,
} from "./storyboardEngine";

export type StoryboardInspectorTab = "cut" | "story";

export interface StoryboardCutEditorProps {
  cut: StoryboardCut | null;
  screeningOrder: number;
  fps: number;
  mediaPool: readonly MediaPoolItem[];
  mediaThumbUrls: ReadonlyMap<string, string>;
  onOpenReviewCompare?: () => void;
  onJumpToScriptSource?: (cutId: string) => void;
  onUpdateCut: (cutId: string, patch: StoryboardCutPatch, label?: string) => void;
  onSetDurationMs: (cutId: string, durationMs: number) => void;
  onNudgeDurationMs: (cutId: string, deltaMs: number) => void;
  onSetRoughBoard: (cutId: string, url: string, name: string) => void;
  onReplaceWithFinalMedia: (
    cutId: string,
    media: { path: string; name: string; assetId?: string | null },
  ) => void;
  onToggleFinalMedia: (cutId: string, useFinal?: boolean) => void;
  onClearFinalMedia: (cutId: string) => void;
  onUpdateStoryContext: (cutId: string, context: StoryboardStoryContext | null) => void;
}

function readImageFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("画像データの読み込みに失敗しました"));
      }
    };
    reader.onerror = () => reject(new Error("画像ファイルの読み込みに失敗しました"));
    reader.readAsDataURL(file);
  });
}

export function StoryboardCutEditor({
  cut,
  screeningOrder,
  fps,
  mediaPool,
  mediaThumbUrls,
  onOpenReviewCompare,
  onJumpToScriptSource,
  onUpdateCut,
  onSetDurationMs,
  onNudgeDurationMs,
  onSetRoughBoard,
  onReplaceWithFinalMedia,
  onToggleFinalMedia,
  onClearFinalMedia,
  onUpdateStoryContext,
}: StoryboardCutEditorProps) {
  const [activeTab, setActiveTab] = useState<StoryboardInspectorTab>("cut");
  const roughInputRef = useRef<HTMLInputElement>(null);
  const finalInputRef = useRef<HTMLInputElement>(null);

  if (!cut) {
    return (
      <aside
        data-testid="storyboard-cut-editor"
        className="flex w-[380px] shrink-0 flex-col items-center justify-center bg-[var(--bg-panel)] p-4 text-center text-[11px] text-[var(--text-muted)] xl:w-[440px]"
      >
        編集するカットを下段のボードから選択してください。
      </aside>
    );
  }

  const visualMediaItems = mediaPool.filter(
    (item) => item.kind === "video" || item.kind === "photo",
  );
  const audioMediaItems = mediaPool.filter((item) => item.kind === "audio");

  const handleDurationSecondsChange = (raw: string) => {
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    onSetDurationMs(cut.cutId, Math.round(parsed * 1000));
  };

  const handleRoughFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void readImageFileAsDataUrl(file).then((dataUrl) => {
      onSetRoughBoard(cut.cutId, dataUrl, file.name);
    });
    event.target.value = "";
  };

  const handleFinalFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void readImageFileAsDataUrl(file).then((dataUrl) => {
      onReplaceWithFinalMedia(cut.cutId, {
        path: dataUrl,
        name: file.name,
        assetId: null,
      });
    });
    event.target.value = "";
  };

  const handleSelectFinalMediaPoolItem = (assetId: string) => {
    if (!assetId) return;
    const item = visualMediaItems.find((candidate) => candidate.id === assetId);
    if (!item) return;
    const visualUrl = item.previewDataUrl ?? mediaThumbUrls.get(item.sourcePath) ?? item.sourcePath;
    onReplaceWithFinalMedia(cut.cutId, {
      path: visualUrl,
      name: item.name,
      assetId: item.id,
    });
  };

  const handleSelectAudioPoolItem = (assetId: string) => {
    if (!assetId) {
      onUpdateCut(
        cut.cutId,
        {
          audioAttachment: cut.audioAttachment
            ? {
                label: cut.audioAttachment.label,
                offsetMs: cut.audioAttachment.offsetMs,
              }
            : null,
        },
        "仮音声の素材紐づけを解除",
      );
      return;
    }
    const item = audioMediaItems.find((candidate) => candidate.id === assetId);
    if (!item) return;
    onUpdateCut(
      cut.cutId,
      {
        audioAttachment: {
          label: item.name,
          assetId: item.id,
          sourcePath: item.sourcePath,
          offsetMs: cut.audioAttachment?.offsetMs ?? 0,
        },
      },
      "仮音声素材を紐づけ",
    );
  };

  const ensureStoryContext = (): StoryboardStoryContext => {
    if (cut.storyContext) return cut.storyContext;
    return {
      scriptSceneId: `S-${String(screeningOrder).padStart(2, "0")}`,
      scriptSceneLabel: cut.title || `場面 ${screeningOrder}`,
      scriptExcerpt: cut.dialogue || "",
      storyTimeLabel: "現在・本編時系列",
      isFlashback: false,
      location: "",
      characters: [],
      continuityException: "",
    };
  };

  const patchStoryContext = (patch: Partial<StoryboardStoryContext>) => {
    const base = ensureStoryContext();
    onUpdateStoryContext(cut.cutId, {
      ...base,
      ...patch,
      characters: patch.characters ?? base.characters,
    });
  };

  const handleAddCharacter = () => {
    const base = ensureStoryContext();
    const nextChar: StoryboardCharacterAppearance = {
      id: `char_${Date.now().toString(36)}`,
      name: "登場人物",
      costume: "基本衣装",
      stateNote: "",
    };
    patchStoryContext({
      characters: [...base.characters, nextChar],
    });
  };

  const handleUpdateCharacter = (charId: string, patch: Partial<StoryboardCharacterAppearance>) => {
    const base = ensureStoryContext();
    patchStoryContext({
      characters: base.characters.map((ch) => (ch.id === charId ? { ...ch, ...patch } : ch)),
    });
  };

  const handleRemoveCharacter = (charId: string) => {
    const base = ensureStoryContext();
    patchStoryContext({
      characters: base.characters.filter((ch) => ch.id !== charId),
    });
  };

  return (
    <aside
      data-testid="storyboard-cut-editor"
      aria-label="選択カット詳細エディタ"
      className="flex min-h-0 w-[380px] shrink-0 flex-col overflow-hidden bg-[var(--bg-panel)] xl:w-[440px]"
    >
      {/* Hidden file inputs for rough/final media */}
      <input
        ref={roughInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleRoughFileChange}
      />
      <input
        ref={finalInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFinalFileChange}
      />

      {/* Inspector Tabs */}
      <div
        role="tablist"
        aria-label="カット詳細切替"
        className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2"
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            role="tab"
            data-testid="storyboard-inspector-tab-cut"
            aria-selected={activeTab === "cut"}
            onClick={() => setActiveTab("cut")}
            className={`h-[21px] rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
              activeTab === "cut"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            カット編集・素材
          </button>
          <button
            type="button"
            role="tab"
            data-testid="storyboard-inspector-tab-story"
            aria-selected={activeTab === "story"}
            onClick={() => setActiveTab("story")}
            className={`flex h-[21px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
              activeTab === "story"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <BookOpen className="h-3 w-3" />
            <span>脚本・設定参照</span>
            {cut.storyContext?.isFlashback && (
              <span className="rounded-[2px] bg-[var(--tone-amber-bg-strong)] px-1 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                回想
              </span>
            )}
          </button>
        </div>
        <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]">
          上映 #{screeningOrder} · {cut.cutCode}
        </span>
      </div>

      {/* Scrollable Editor Body */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
        {activeTab === "cut" ? (
          <>
            {/* Cut Code & Title */}
            <div className="grid grid-cols-[96px_1fr] gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                  カット番号
                </span>
                <input
                  type="text"
                  data-testid="cut-editor-code-input"
                  value={cut.cutCode}
                  onChange={(e) =>
                    onUpdateCut(cut.cutId, { cutCode: e.target.value }, "カット番号を変更")
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-semibold text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                  カット見出し
                </span>
                <input
                  type="text"
                  data-testid="cut-editor-title-input"
                  value={cut.title}
                  onChange={(e) =>
                    onUpdateCut(cut.cutId, { title: e.target.value }, "カット見出しを変更")
                  }
                  className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </label>
            </div>

            {/* Duration Controls */}
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
              <div className="mb-1.5 flex items-center justify-between text-[10px]">
                <span className="font-semibold text-[var(--text-primary)]">
                  カット尺（秒 / コマ）
                </span>
                <span
                  data-testid="cut-editor-duration-readout"
                  className="font-timecode text-[var(--tone-blue-fg)]"
                >
                  {formatDurationSecondsAndFrames(cut.durationMs, fps)}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="cut-duration-minus-500"
                  onClick={() => onNudgeDurationMs(cut.cutId, -500)}
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] tabular-nums text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  -0.5s
                </button>
                <button
                  type="button"
                  data-testid="cut-duration-minus-100"
                  onClick={() => onNudgeDurationMs(cut.cutId, -100)}
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] tabular-nums text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  -0.1s
                </button>
                <input
                  type="number"
                  data-testid="cut-editor-duration-input"
                  aria-label="カット尺（秒）"
                  min={0.3}
                  max={600}
                  step={0.1}
                  value={(cut.durationMs / 1000).toFixed(1)}
                  onChange={(e) => handleDurationSecondsChange(e.target.value)}
                  className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-center text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="cut-duration-plus-100"
                  onClick={() => onNudgeDurationMs(cut.cutId, 100)}
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] tabular-nums text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  +0.1s
                </button>
                <button
                  type="button"
                  data-testid="cut-duration-plus-500"
                  onClick={() => onNudgeDurationMs(cut.cutId, 500)}
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] tabular-nums text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  +0.5s
                </button>
              </div>
            </div>

            {/* Dialogue & Direction Notes */}
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                セリフ / ナレーション（本編字幕へ同期）
              </span>
              <textarea
                data-testid="cut-editor-dialogue-input"
                rows={2}
                value={cut.dialogue}
                onChange={(e) =>
                  onUpdateCut(cut.cutId, { dialogue: e.target.value }, "セリフを編集")
                }
                placeholder="このカットのセリフやナレーションを入力..."
                className="resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                演出指示（カメラワーク・演技・SE・間）
              </span>
              <textarea
                data-testid="cut-editor-direction-input"
                rows={2}
                value={cut.directionNotes}
                onChange={(e) =>
                  onUpdateCut(cut.cutId, { directionNotes: e.target.value }, "演出指示を編集")
                }
                placeholder="例: ゆっくりズームイン、0.5秒の間を置いて次カットへ..."
                className="resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </label>

            {/* Audio Attachment */}
            <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                  <Volume2 className="h-3 w-3 text-[var(--status-ok)]" />
                  仮音声 / BGM・SE 紐づけ
                </span>
                {cut.audioAttachment && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateCut(cut.cutId, { audioAttachment: null }, "仮音声メモをクリア")
                    }
                    className="text-[10px] text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                  >
                    解除
                  </button>
                )}
              </div>
              <input
                type="text"
                data-testid="cut-editor-audio-label-input"
                value={cut.audioAttachment?.label ?? ""}
                onChange={(e) => {
                  const text = e.target.value;
                  onUpdateCut(
                    cut.cutId,
                    {
                      audioAttachment: text.trim()
                        ? {
                            label: text,
                            assetId: cut.audioAttachment?.assetId,
                            sourcePath: cut.audioAttachment?.sourcePath,
                            offsetMs: cut.audioAttachment?.offsetMs ?? 0,
                          }
                        : null,
                    },
                    "仮音声メモを編集",
                  );
                }}
                placeholder="例: 朝の環境音・仮ナレーションA"
                className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              {audioMediaItems.length > 0 && (
                <select
                  aria-label="メディアプールから音声を紐づけ"
                  value={cut.audioAttachment?.assetId ?? ""}
                  onChange={(e) => handleSelectAudioPoolItem(e.target.value)}
                  className="h-[24px] w-full rounded-[2px] border px-2 text-[10px]"
                >
                  <option value="">メディアプールの音声ファイルを選択（任意）</option>
                  {audioMediaItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Rough -> Final Media Swap Card */}
            <div className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                  <RefreshCw className="h-3 w-3 text-[var(--accent-focus)]" />
                  仮絵 → 完成素材へ差し替え
                </span>
                <span
                  data-testid="cut-editor-media-status"
                  className={`rounded-[2px] px-1.5 py-0 text-[10px] font-semibold ${
                    cut.useFinalMedia
                      ? "bg-[var(--tone-emerald-bg-strong)] text-[var(--tone-emerald-fg)]"
                      : "border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  {cut.useFinalMedia ? "本番素材を採用中" : "仮絵を表示中"}
                </span>
              </div>

              <div className="text-[10px] leading-snug text-[var(--text-secondary)]">
                完成素材へ差し替えても、仮絵控え・カット順序・採用尺・セリフ・演出指示・音声はそのまま保たれます。
              </div>

              {visualMediaItems.length > 0 && (
                <select
                  data-testid="cut-editor-final-media-pool-select"
                  aria-label="メディアプールから完成素材を選択"
                  value={cut.finalMediaAssetId ?? ""}
                  onChange={(e) => handleSelectFinalMediaPoolItem(e.target.value)}
                  className="h-[25px] w-full rounded-[2px] border px-2 text-[10px]"
                >
                  <option value="">メディアプールから完成素材を選んで差し替え...</option>
                  {visualMediaItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="cut-editor-replace-final-file-btn"
                  onClick={() => finalInputRef.current?.click()}
                  className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Upload className="h-3 w-3" />
                  <span>完成素材ファイルを選択</span>
                </button>
                <button
                  type="button"
                  data-testid="cut-editor-upload-rough-btn"
                  onClick={() => roughInputRef.current?.click()}
                  className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <FileImage className="h-3 w-3" />
                  <span>仮絵を差し替え</span>
                </button>
                {cut.finalMediaPath && (
                  <>
                    <button
                      type="button"
                      data-testid="cut-editor-toggle-rough-final-btn"
                      onClick={() => onToggleFinalMedia(cut.cutId)}
                      className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg-strong)] px-2 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
                    >
                      <ArrowLeftRight className="h-3 w-3" />
                      <span>{cut.useFinalMedia ? "仮絵と比較" : "本番へ切替"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onClearFinalMedia(cut.cutId)}
                      className="h-[24px] rounded-[2px] px-1.5 text-[10px] text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                    >
                      本番解除
                    </button>
                  </>
                )}
              </div>

              {cut.finalMediaName && (
                <div className="flex items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
                  <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                  <span className="truncate">
                    本番:{" "}
                    <strong className="text-[var(--text-primary)]">{cut.finalMediaName}</strong> ／
                    仮絵控え: {cut.roughBoardName}
                  </span>
                </div>
              )}

              {/* Active Version & Quick Jump to Frame.io-grade Version Compare */}
              {(() => {
                const activeVer = resolveActiveCutVersion(cut);
                if (!activeVer) return null;
                return (
                  <div className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px]">
                    <div className="min-w-0 truncate text-[var(--text-secondary)]">
                      採用版:{" "}
                      <strong className="text-[var(--text-primary)]">
                        {activeVer.versionLabel}
                      </strong>{" "}
                      ({CUT_VERSION_STATUS_LABELS[activeVer.status]} · 全{cut.versions.length}版)
                    </div>
                    {onOpenReviewCompare && (
                      <button
                        type="button"
                        data-testid="cut-editor-open-review-compare-btn"
                        onClick={onOpenReviewCompare}
                        className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <GitCompareArrows className="h-3 w-3 text-[var(--accent-focus)]" />
                        <span>版比較・修正指示</span>
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>
          </>
        ) : (
          /* Tab 2: Script & Worldbuilding Reference (Optional!) */
          <div data-testid="storyboard-story-context-panel" className="space-y-2.5">
            {!cut.storyContext ? (
              <div className="space-y-2 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-center">
                <p className="text-[11px] font-medium text-[var(--text-primary)]">
                  脚本・設定参照なし（絵から制作中）
                </p>
                <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">
                  脚本がない段階でも絵コンテのまま仮再生・本編反映できます。必要になったタイミングで元の脚本や人物・衣装・物語上の時点を紐づけられます。
                </p>
                <button
                  type="button"
                  data-testid="cut-attach-story-context-btn"
                  onClick={() => onUpdateStoryContext(cut.cutId, ensureStoryContext())}
                  className="inline-flex h-[26px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-3 w-3" />
                  <span>脚本・設定をこのカットへ紐づける</span>
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]">
                  <span className="text-[var(--text-secondary)]">
                    上映順 <strong className="text-[var(--text-primary)]">#{screeningOrder}</strong>{" "}
                    と独立して物語上の時点・例外を保持します
                  </span>
                  <button
                    type="button"
                    data-testid="cut-detach-story-context-btn"
                    onClick={() => onUpdateStoryContext(cut.cutId, null)}
                    className="shrink-0 text-[10px] text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                  >
                    参照解除
                  </button>
                </div>

                {/* Story Time & Flashback Flag */}
                <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                      <Clock className="h-3 w-3 text-[var(--status-warn)]" />
                      物語上の時点
                    </span>
                    <label className="flex cursor-pointer items-center gap-1 text-[10px] text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        data-testid="story-context-flashback-checkbox"
                        checked={cut.storyContext.isFlashback}
                        onChange={(e) => patchStoryContext({ isFlashback: e.target.checked })}
                      />
                      <span>回想シーン</span>
                    </label>
                  </div>
                  <input
                    type="text"
                    data-testid="story-context-time-input"
                    value={cut.storyContext.storyTimeLabel}
                    onChange={(e) => patchStoryContext({ storyTimeLabel: e.target.value })}
                    placeholder="例: 3年前の夏（回想） / 第1話 夕方"
                    className="h-[25px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                </div>

                {/* Script Scene Reference */}
                <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                      <BookOpen className="h-3 w-3 text-[var(--accent-focus)]" />
                      元の脚本シーン
                    </span>
                    {cut.scriptLink && onJumpToScriptSource && (
                      <button
                        type="button"
                        data-testid="cut-editor-jump-script-source-btn"
                        onClick={() => onJumpToScriptSource(cut.cutId)}
                        className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)]"
                      >
                        <BookOpen className="h-2.5 w-2.5" />
                        <span>脚本の出典へ戻る</span>
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-[72px_1fr] gap-1.5">
                    <input
                      type="text"
                      value={cut.storyContext.scriptSceneId}
                      onChange={(e) => patchStoryContext({ scriptSceneId: e.target.value })}
                      placeholder="S-01"
                      className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)]"
                    />
                    <input
                      type="text"
                      value={cut.storyContext.scriptSceneLabel}
                      onChange={(e) => patchStoryContext({ scriptSceneLabel: e.target.value })}
                      placeholder="場面見出し"
                      className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)]"
                    />
                  </div>
                  <textarea
                    rows={2}
                    value={cut.storyContext.scriptExcerpt}
                    onChange={(e) => patchStoryContext({ scriptExcerpt: e.target.value })}
                    placeholder="元の脚本ト書き・セリフ抜粋..."
                    className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] leading-relaxed text-[var(--text-primary)]"
                  />
                  {cut.storyContext.scriptRevisionNote && (
                    <div className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg-strong)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]">
                      {cut.storyContext.scriptRevisionNote}
                    </div>
                  )}
                </div>

                {/* Location */}
                <label className="flex flex-col gap-1">
                  <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
                    <MapPin className="h-3 w-3" />
                    採用した場所
                  </span>
                  <input
                    type="text"
                    data-testid="story-context-location-input"
                    value={cut.storyContext.location}
                    onChange={(e) => patchStoryContext({ location: e.target.value })}
                    placeholder="例: 海辺の防波堤・夕方"
                    className="h-[25px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)]"
                  />
                </label>

                {/* Characters & Costumes */}
                <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
                      <Users className="h-3 w-3 text-[var(--accent-focus)]" />
                      採用した人物・衣装
                    </span>
                    <button
                      type="button"
                      onClick={handleAddCharacter}
                      className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Plus className="h-2.5 w-2.5" />
                      追加
                    </button>
                  </div>
                  {cut.storyContext.characters.length === 0 ? (
                    <p className="text-[10px] text-[var(--text-muted)]">登場人物は未登録です。</p>
                  ) : (
                    <div className="space-y-1.5">
                      {cut.storyContext.characters.map((ch) => (
                        <div
                          key={ch.id}
                          className="space-y-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
                        >
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={ch.name}
                              onChange={(e) =>
                                handleUpdateCharacter(ch.id, { name: e.target.value })
                              }
                              placeholder="人物名"
                              className="h-[22px] w-[110px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] font-semibold text-[var(--text-primary)]"
                            />
                            <input
                              type="text"
                              value={ch.costume}
                              onChange={(e) =>
                                handleUpdateCharacter(ch.id, { costume: e.target.value })
                              }
                              placeholder="採用衣装"
                              className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)]"
                            />
                            <button
                              type="button"
                              aria-label={`${ch.name}を削除`}
                              onClick={() => handleRemoveCharacter(ch.id)}
                              className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                          {ch.stateNote !== undefined && (
                            <input
                              type="text"
                              value={ch.stateNote}
                              onChange={(e) =>
                                handleUpdateCharacter(ch.id, { stateNote: e.target.value })
                              }
                              placeholder="髪型・表情・所持品などの状態メモ"
                              className="h-[20px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)]"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Continuity Exception */}
                <label className="flex flex-col gap-1">
                  <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                    <AlertTriangle className="h-3 w-3" />
                    この時点の例外・特記（並べ替えても保持）
                  </span>
                  <textarea
                    data-testid="story-context-exception-input"
                    rows={2}
                    value={cut.storyContext.continuityException ?? ""}
                    onChange={(e) => patchStoryContext({ continuityException: e.target.value })}
                    placeholder="例: 3年前のため傷跡・バッグなし"
                    className="resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] leading-relaxed text-[var(--text-primary)]"
                  />
                </label>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
