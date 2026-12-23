import { FolderOpen, HardDrive, Save, Settings2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { blurFocusedTextEntryInModal } from "../../app/modalFocusGuards";
import {
  isImeComposingStudioKey,
  useStudioBackdropCloseGuard,
} from "../../app/studioCanvasPointerGuards";
import { ensureShtExtension } from "../../app/studioTypes";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  ProductionDeliverableKindDto,
  ProjectHubSnapshotDto_Serialize,
  SeriesEpisodeRecordDto,
  SeriesRecordDto,
} from "../../generated/bindings";
import {
  SeriesAssignmentControls,
  type SeriesAssignmentDraft,
} from "../project/SeriesAssignmentControls";
import {
  DEFAULT_BROWSER_PROJECTS_DIR,
  joinPathWithFilename,
  sanitizeProjectFileStem,
} from "./projectHubModel";

export interface SaveProjectProductionAssignment {
  seriesId: string | null;
  episodeId: string | null;
  deliverableKind: ProductionDeliverableKindDto;
  shareSeriesSettings: boolean;
}

export interface SaveProjectModalProps {
  open: boolean;
  studio: StudioStateController;
  snapshot?: ProjectHubSnapshotDto_Serialize | null;
  onClose: () => void;
  onSaveToDefaultDir?: (
    fileName: string,
    productionAssignment?: SaveProjectProductionAssignment | null,
  ) => void | Promise<void>;
  onSaveOneOff?: (
    suggestedFileName: string,
    productionAssignment?: SaveProjectProductionAssignment | null,
  ) => void | Promise<void>;
  onChangeDefaultDir?: (dir: string) => void | Promise<void>;
  onCreateSeries?: (title: string) => Promise<SeriesRecordDto | null>;
  onAddSeriesEpisode?: (seriesId: string, title: string) => Promise<SeriesEpisodeRecordDto | null>;
  onPickDirectoryPath?: (options: {
    title: string;
    defaultPath?: string;
  }) => Promise<string | null>;
}

export function SaveProjectModal({
  open,
  studio,
  snapshot,
  onClose,
  onSaveToDefaultDir,
  onSaveOneOff,
  onChangeDefaultDir,
  onCreateSeries,
  onAddSeriesEpisode,
  onPickDirectoryPath,
}: SaveProjectModalProps) {
  const hub = snapshot ?? studio.projectHub;
  const defaultDir = hub?.defaultProjectsDir ?? DEFAULT_BROWSER_PROJECTS_DIR;
  const isCustomDefault = hub?.defaultProjectsDirIsCustom ?? false;
  const seriesList = hub?.series ?? [];

  const [fileNameDraft, setFileNameDraft] = useState("");
  const [editingDefaultDir, setEditingDefaultDir] = useState(false);
  const [defaultDirDraft, setDefaultDirDraft] = useState(defaultDir);
  const [assignmentDraft, setAssignmentDraft] = useState<SeriesAssignmentDraft>({
    mode: "standalone",
    seriesId: null,
    episodeId: null,
    deliverableKind: "standalone",
    shareSeriesSettings: false,
  });
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const modalRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const editingDefaultDirRef = useRef(editingDefaultDir);
  editingDefaultDirRef.current = editingDefaultDir;
  const backdropCloseRef = useRef(() => {
    if (busyRef.current) return;
    onCloseRef.current();
  });
  backdropCloseRef.current = () => {
    if (busyRef.current) return;
    onCloseRef.current();
  };
  const backdropGuard = useStudioBackdropCloseGuard(open, backdropCloseRef);

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (busyRef.current) return;
      if (editingDefaultDirRef.current) {
        setEditingDefaultDir(false);
        return;
      }
      if (blurFocusedTextEntryInModal(modalRef.current)) return;
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const baseName = studio.project?.name?.trim() || "Untitled Project";
    setFileNameDraft(`${sanitizeProjectFileStem(baseName)}.sht`);
    setDefaultDirDraft(defaultDir);
    setEditingDefaultDir(false);
    setErrorText(null);

    const existingCtx = studio.project?.productionContext;
    if (existingCtx?.seriesId) {
      setAssignmentDraft({
        mode: "series",
        seriesId: existingCtx.seriesId,
        episodeId: existingCtx.episodeId ?? null,
        deliverableKind: existingCtx.deliverableKind,
        shareSeriesSettings: Boolean(existingCtx.sharedScopeId),
      });
    } else {
      const demoParam =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("demo")
          : null;
      if (demoParam === "save-series" && seriesList.length > 0) {
        setAssignmentDraft({
          mode: "series",
          seriesId: seriesList[0].id,
          episodeId: seriesList[0].episodes[0]?.id ?? null,
          deliverableKind: "trailer",
          shareSeriesSettings: true,
        });
      } else {
        setAssignmentDraft({
          mode: "standalone",
          seriesId: null,
          episodeId: null,
          deliverableKind: "standalone",
          shareSeriesSettings: false,
        });
      }
    }
  }, [open, studio.project?.name, studio.project?.productionContext, defaultDir, seriesList]);

  if (!open) return null;

  const normalizedFileName = ensureShtExtension(
    fileNameDraft.trim() || `${sanitizeProjectFileStem(studio.project?.name ?? "project")}.sht`,
  );
  const fullPreviewPath = joinPathWithFilename(defaultDir, normalizedFileName);

  const buildSubmissionAssignment = (): SaveProjectProductionAssignment | null => {
    if (assignmentDraft.mode === "series") {
      if (!assignmentDraft.seriesId) {
        return null;
      }
      return {
        seriesId: assignmentDraft.seriesId,
        episodeId: assignmentDraft.episodeId,
        deliverableKind:
          assignmentDraft.deliverableKind === "standalone"
            ? "main"
            : assignmentDraft.deliverableKind,
        shareSeriesSettings: assignmentDraft.shareSeriesSettings,
      };
    }
    // If the project previously belonged to a series and user switched back to standalone, clear it.
    if (studio.project?.productionContext?.seriesId) {
      return {
        seriesId: null,
        episodeId: null,
        deliverableKind: "standalone",
        shareSeriesSettings: false,
      };
    }
    return null;
  };

  const handleSaveDefault = async () => {
    if (assignmentDraft.mode === "series" && !assignmentDraft.seriesId) {
      setErrorText("シリーズに紐づける場合はシリーズを選択するか新規作成してください。");
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      const assignment = buildSubmissionAssignment();
      if (onSaveToDefaultDir) {
        await onSaveToDefaultDir(normalizedFileName, assignment);
      } else if (studio.saveProjectToDefaultFolder) {
        await studio.saveProjectToDefaultFolder(normalizedFileName, assignment);
      }
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOneOff = async () => {
    if (assignmentDraft.mode === "series" && !assignmentDraft.seriesId) {
      setErrorText("シリーズに紐づける場合はシリーズを選択するか新規作成してください。");
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      const assignment = buildSubmissionAssignment();
      if (onSaveOneOff) {
        await onSaveOneOff(normalizedFileName, assignment);
      } else if (studio.saveProjectAsOneOff) {
        await studio.saveProjectAsOneOff(normalizedFileName, assignment);
      } else {
        await studio.saveProjectAs();
      }
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClickChangeDefault = async () => {
    setErrorText(null);
    const picker = onPickDirectoryPath ?? studio.pickProjectDirectory;
    if (studio.clientMode === "tauri" && picker) {
      const picked = await picker({
        title: "作品の既定の保存先フォルダを選択",
        defaultPath: defaultDir,
      });
      if (!picked) return;
      await applyDefaultDir(picked);
      return;
    }
    setDefaultDirDraft(defaultDir);
    setEditingDefaultDir((prev) => !prev);
  };

  const applyDefaultDir = async (nextDir: string) => {
    const trimmed = nextDir.trim();
    if (!trimmed) {
      setErrorText("既定の保存先フォルダを入力してください。");
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      if (onChangeDefaultDir) {
        await onChangeDefaultDir(trimmed);
      } else {
        await studio.setDefaultProjectsDir?.(trimmed);
      }
      setEditingDefaultDir(false);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSeries = async (title: string): Promise<SeriesRecordDto | null> => {
    if (onCreateSeries) return onCreateSeries(title);
    return (await studio.createProjectSeries?.(title)) ?? null;
  };

  const handleAddEpisode = async (
    seriesId: string,
    title: string,
  ): Promise<SeriesEpisodeRecordDto | null> => {
    if (onAddSeriesEpisode) return onAddSeriesEpisode(seriesId, title);
    return (await studio.addSeriesEpisode?.(seriesId, title)) ?? null;
  };

  return (
    <div
      ref={modalRef}
      data-testid="save-project-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="プロジェクトを保存"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busyRef.current) {
          backdropGuard.onMouseDown(event);
        }
      }}
      onPointerDown={(event) => {
        if (busyRef.current) {
          backdropGuard.reset();
          return;
        }
        backdropGuard.onPointerDown(event);
      }}
      onPointerUp={backdropGuard.onPointerUp}
      onPointerCancel={backdropGuard.onPointerCancel}
    >
      <div
        data-testid="save-project-modal"
        className="max-h-[calc(100vh-32px)] w-[min(580px,calc(100vw-32px))] overflow-y-auto rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Save className="h-4 w-4 text-[var(--accent-focus)]" strokeWidth={1.7} />
            <h2 className="text-[13px] font-semibold">新しい作品を保存</h2>
          </div>
          <button
            type="button"
            data-testid="save-project-modal-close"
            aria-label="保存ダイアログを閉じる"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            className="flex h-[24px] w-[24px] items-center justify-center rounded-[3px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-3 p-4">
          {/* File Name */}
          <div>
            <label
              htmlFor="save-project-filename-input"
              className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
            >
              ファイル名 (.sht)
            </label>
            <input
              id="save-project-filename-input"
              data-testid="save-project-filename-input"
              type="text"
              value={fileNameDraft}
              onChange={(e) => setFileNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingStudioKey(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSaveDefault();
                }
              }}
              className="h-[30px] w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>

          {/* Optional Series & Episode Membership (defaults to Standalone — zero friction!) */}
          <SeriesAssignmentControls
            seriesList={seriesList}
            value={assignmentDraft}
            onChange={setAssignmentDraft}
            onCreateSeries={handleCreateSeries}
            onAddEpisode={handleAddEpisode}
            disabled={busy}
          />

          {/* Default Save Folder */}
          <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                  既定の保存先
                </span>
                <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                  {isCustomDefault ? "カスタム" : "標準"}
                </span>
              </div>
              <button
                type="button"
                data-testid="save-project-change-default-btn"
                disabled={busy}
                onClick={() => void handleClickChangeDefault()}
                className="flex h-[24px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Settings2 className="h-3 w-3 text-[var(--text-secondary)]" />
                <span>変更</span>
              </button>
            </div>

            <div
              data-testid="save-project-default-dir"
              title={defaultDir}
              className="mt-1.5 truncate rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)]"
            >
              {defaultDir}
            </div>

            {editingDefaultDir && (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  data-testid="save-project-default-dir-input"
                  type="text"
                  value={defaultDirDraft}
                  onChange={(e) => setDefaultDirDraft(e.target.value)}
                  className="h-[26px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="save-project-default-dir-apply-btn"
                  disabled={busy}
                  onClick={() => void applyDefaultDir(defaultDirDraft)}
                  className="h-[26px] rounded-[3px] border enabled:border-transparent bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  適用
                </button>
              </div>
            )}

            <div className="mt-2 text-[10px] text-[var(--text-muted)]">
              保存フルパス:{" "}
              <span
                data-testid="save-project-full-preview"
                className="font-mono text-[var(--text-secondary)]"
              >
                {fullPreviewPath}
              </span>
            </div>
          </div>

          {errorText && (
            <div
              role="alert"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
            >
              {errorText}
            </div>
          )}

          {/* Actions */}
          <div className="flex flex-col gap-2 pt-1">
            <button
              type="button"
              data-testid="save-project-default-btn"
              disabled={busy}
              onClick={() => void handleSaveDefault()}
              className="flex h-[32px] w-full items-center justify-center gap-1.5 rounded-[4px] border enabled:border-transparent bg-[var(--accent-focus)] px-3 text-[12px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Save className="h-3.5 w-3.5" />
              <span>既定の保存先に保存</span>
            </button>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                data-testid="save-project-oneoff-btn"
                disabled={busy}
                onClick={() => void handleSaveOneOff()}
                className="flex h-[28px] items-center gap-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 text-[11px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>今回だけ別の場所に保存...</span>
              </button>
              <span className="text-[10px] text-[var(--text-muted)]">
                既定の保存先は変更されません
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
