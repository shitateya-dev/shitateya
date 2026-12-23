import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  BundleProjectsInput_Deserialize,
  ExtractBundleProjectInput,
  ExtractedBundleProjectReportDto_Deserialize,
  MultiProjectBundleReportDto_Deserialize,
} from "../../generated/bindings";
import {
  formatExactBytes,
  hasBundleReportWarnings,
  hasExtractReportWarnings,
  mergeUniquePaths,
  parsePathInputList,
  resolveSavingsKindLabel,
  sanitizeSinglePath,
} from "./exportCompareEngine";

export interface MultiProjectBundlePanelProps {
  readonly currentProjectFilePath: string | null;
  readonly isProjectDirty: boolean;
  readonly disabled?: boolean;
  readonly onPickProjectFiles?: () => Promise<string[]>;
  readonly onPickDirectory?: (options: {
    title: string;
    defaultPath?: string;
  }) => Promise<string | null>;
  readonly onBundleProjects?: (
    input: BundleProjectsInput_Deserialize,
  ) => Promise<MultiProjectBundleReportDto_Deserialize>;
  readonly onExtractBundleProject?: (
    input: ExtractBundleProjectInput,
  ) => Promise<ExtractedBundleProjectReportDto_Deserialize>;
  readonly onBusyChange?: (busy: boolean) => void;
}

type BundleFeedback =
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "status"; readonly tone: "ok" | "warn"; readonly message: string }
  | null;

export function MultiProjectBundlePanel({
  currentProjectFilePath,
  isProjectDirty,
  disabled = false,
  onPickProjectFiles,
  onPickDirectory,
  onBundleProjects,
  onExtractBundleProject,
  onBusyChange,
}: MultiProjectBundlePanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [projectFiles, setProjectFiles] = useState<string[]>([]);
  const [projectPathDraft, setProjectPathDraft] = useState("");
  const [outputDir, setOutputDir] = useState("");
  const [excludedPaths, setExcludedPaths] = useState<string[]>([]);
  const [excludedDraft, setExcludedDraft] = useState("");
  const [bundleRunning, setBundleRunning] = useState(false);
  const [bundleReport, setBundleReport] = useState<MultiProjectBundleReportDto_Deserialize | null>(
    null,
  );
  const [bundleFeedback, setBundleFeedback] = useState<BundleFeedback>(null);

  const [extractSourcePath, setExtractSourcePath] = useState("");
  const [extractOutputDir, setExtractOutputDir] = useState("");
  const [extractRunning, setExtractRunning] = useState(false);
  const [extractReport, setExtractReport] =
    useState<ExtractedBundleProjectReportDto_Deserialize | null>(null);
  const [extractFeedback, setExtractFeedback] = useState<BundleFeedback>(null);

  const bundleGenRef = useRef(0);
  const extractGenRef = useRef(0);
  const mountedRef = useRef(true);
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      bundleGenRef.current += 1;
      extractGenRef.current += 1;
      onBusyChangeRef.current?.(false);
    };
  }, []);

  const anyRunning = bundleRunning || extractRunning;
  useEffect(() => {
    onBusyChange?.(anyRunning);
  }, [anyRunning, onBusyChange]);

  const setExclusiveBundleFeedback = (next: BundleFeedback) => {
    setExtractFeedback(null);
    setBundleFeedback(next);
  };

  const setExclusiveExtractFeedback = (next: BundleFeedback) => {
    setBundleFeedback(null);
    setExtractFeedback(next);
  };

  const handleAddProjectPathsFromDraft = () => {
    const parsed = parsePathInputList(projectPathDraft);
    if (parsed.length === 0) return;
    setProjectFiles((prev) => mergeUniquePaths(prev, parsed));
    setProjectPathDraft("");
  };

  const handleAddCurrentProject = () => {
    if (!currentProjectFilePath?.trim()) {
      setExclusiveBundleFeedback({
        kind: "error",
        message: "現在の作品はまだファイル保存されていません。先に .sht として保存してください。",
      });
      return;
    }
    setProjectFiles((prev) => mergeUniquePaths(prev, [currentProjectFilePath]));
    if (isProjectDirty) {
      setExclusiveBundleFeedback({
        kind: "status",
        tone: "warn",
        message:
          "現在の作品に未保存の変更があります。バンドルにはディスク上の保存済み版が同梱されます。",
      });
    } else {
      setExclusiveBundleFeedback({
        kind: "status",
        tone: "ok",
        message: "現在の保存済み作品をバンドル対象へ追加しました。",
      });
    }
  };

  const handlePickProjects = async () => {
    if (!onPickProjectFiles) return;
    const picked = await onPickProjectFiles();
    if (picked.length > 0) {
      setProjectFiles((prev) => mergeUniquePaths(prev, picked));
    }
  };

  const handleAddExcludedPaths = () => {
    const parsed = parsePathInputList(excludedDraft);
    if (parsed.length === 0) return;
    setExcludedPaths((prev) => mergeUniquePaths(prev, parsed));
    setExcludedDraft("");
  };

  const handleRunBundle = async () => {
    if (disabled || bundleRunning) return;
    const effectiveProjects = projectPathDraft.trim()
      ? mergeUniquePaths(projectFiles, parsePathInputList(projectPathDraft))
      : projectFiles;
    const cleanOutputDir = sanitizeSinglePath(outputDir);
    if (effectiveProjects.length === 0) {
      setExclusiveBundleFeedback({
        kind: "error",
        message: "まとめる作品ファイル（.sht）を 1 件以上指定してください。",
      });
      return;
    }
    if (!cleanOutputDir) {
      setExclusiveBundleFeedback({
        kind: "error",
        message: "バンドルの出力先ディレクトリを指定してください。",
      });
      return;
    }
    if (!onBundleProjects) {
      setExclusiveBundleFeedback({
        kind: "error",
        message: "複数案の重複排除バンドルはデスクトップアプリ（Tauri）実行時のみ利用できます。",
      });
      return;
    }

    if (projectPathDraft.trim()) {
      setProjectFiles(effectiveProjects);
      setProjectPathDraft("");
    }
    const effectiveExcluded = excludedDraft.trim()
      ? mergeUniquePaths(excludedPaths, parsePathInputList(excludedDraft))
      : excludedPaths;
    if (excludedDraft.trim()) {
      setExcludedPaths(effectiveExcluded);
      setExcludedDraft("");
    }

    const gen = ++bundleGenRef.current;
    setBundleRunning(true);
    setExclusiveBundleFeedback(null);
    try {
      const report = await onBundleProjects({
        projectFiles: effectiveProjects,
        outputDir: cleanOutputDir,
        excludedNonRedistributablePaths: effectiveExcluded,
      });
      if (!mountedRef.current || gen !== bundleGenRef.current) return;
      setBundleReport(report);
      const hasWarnings = hasBundleReportWarnings(report);
      setExclusiveBundleFeedback({
        kind: "status",
        tone: hasWarnings ? "warn" : "ok",
        message: hasWarnings
          ? `警告付き完了: ${report.bundledProjects.length} 案をバンドルしました（除外 ${report.excludedNonRedistributable.length} 件 / 不足 ${report.missing.length} 件）。`
          : `${report.bundledProjects.length} 案の無劣化バンドル書き出しが完了しました。`,
      });
    } catch (err) {
      if (!mountedRef.current || gen !== bundleGenRef.current) return;
      const reason = err instanceof Error ? err.message : String(err);
      setExclusiveBundleFeedback({
        kind: "error",
        message: `バンドルの書き出しに失敗しました: ${reason}`,
      });
    } finally {
      if (mountedRef.current && gen === bundleGenRef.current) {
        setBundleRunning(false);
      }
    }
  };

  const handleRunExtract = async () => {
    if (disabled || extractRunning) return;
    const cleanSource = sanitizeSinglePath(extractSourcePath);
    const cleanOut = sanitizeSinglePath(extractOutputDir);
    if (!cleanSource) {
      setExclusiveExtractFeedback({
        kind: "error",
        message: "取り出すバンドル内の作品ファイル（.sht）パスを指定してください。",
      });
      return;
    }
    if (!cleanOut) {
      setExclusiveExtractFeedback({
        kind: "error",
        message: "個別案件の展開先ディレクトリを指定してください。",
      });
      return;
    }
    if (!onExtractBundleProject) {
      setExclusiveExtractFeedback({
        kind: "error",
        message:
          "バンドルからの個別案件取り出しはデスクトップアプリ（Tauri）実行時のみ利用できます。",
      });
      return;
    }

    const gen = ++extractGenRef.current;
    setExtractRunning(true);
    setExclusiveExtractFeedback(null);
    try {
      const report = await onExtractBundleProject({
        bundledProjectPath: cleanSource,
        outputDir: cleanOut,
      });
      if (!mountedRef.current || gen !== extractGenRef.current) return;
      setExtractReport(report);
      const hasWarnings = hasExtractReportWarnings(report);
      setExclusiveExtractFeedback({
        kind: "status",
        tone: hasWarnings ? "warn" : "ok",
        message: hasWarnings
          ? `警告付き完了: 「${report.projectName}」を展開しました（除外 ${report.excludedNonRedistributable.length} 件 / 不足 ${report.missing.length} 件）。`
          : `「${report.projectName}」の個別取り出しが完了しました。`,
      });
    } catch (err) {
      if (!mountedRef.current || gen !== extractGenRef.current) return;
      const reason = err instanceof Error ? err.message : String(err);
      setExclusiveExtractFeedback({
        kind: "error",
        message: `個別案件の取り出しに失敗しました: ${reason}`,
      });
    } finally {
      if (mountedRef.current && gen === extractGenRef.current) {
        setExtractRunning(false);
      }
    }
  };

  return (
    <section
      data-testid="multi-bundle-section"
      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
    >
      <button
        type="button"
        data-testid="multi-bundle-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Archive className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">複数案の無劣化バンドル（重複排除）</span>
        </span>
        <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-[var(--text-secondary)]">
          .sht 一式 / 単体展開
        </span>
      </button>

      {expanded && (
        <div className="space-y-3 border-t border-[var(--border-subtle)] p-2.5">
          {/* Bundle creation */}
          <div className="space-y-2">
            <p className="m-0 text-[10px] leading-relaxed text-[var(--text-secondary)]">
              複数案が使う同一内容の素材を共有フォルダへ 1
              回だけ集約します。同名でも中身が違う素材は別名で安全に分離されます。
            </p>

            {/* Project list */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                  対象作品（.sht） · {projectFiles.length} 件
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="bundle-add-current-btn"
                    disabled={disabled || bundleRunning}
                    onClick={handleAddCurrentProject}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Plus className="h-2.5 w-2.5 shrink-0" />
                    <span>現在の作品を追加</span>
                  </button>
                  {onPickProjectFiles && (
                    <button
                      type="button"
                      data-testid="bundle-pick-projects-btn"
                      disabled={disabled || bundleRunning}
                      onClick={() => void handlePickProjects()}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <FolderOpen className="h-2.5 w-2.5 shrink-0" />
                      <span>参照...</span>
                    </button>
                  )}
                </div>
              </div>

              {isProjectDirty && (
                <div
                  data-testid="bundle-dirty-warning"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  現在の作品に未保存の変更があります。同梱前に保存すると最新状態が入ります。
                </div>
              )}

              <div className="flex gap-1">
                <input
                  type="text"
                  data-testid="bundle-project-path-input"
                  aria-label="バンドル対象作品パス"
                  placeholder="/path/to/variant_a.sht"
                  value={projectPathDraft}
                  onChange={(e) => setProjectPathDraft(e.target.value)}
                  className="min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="bundle-add-path-btn"
                  disabled={disabled || bundleRunning}
                  onClick={handleAddProjectPathsFromDraft}
                  className="shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  追加
                </button>
              </div>

              {projectFiles.length > 0 && (
                <ul className="m-0 max-h-[96px] list-none space-y-1 overflow-y-auto p-0">
                  {projectFiles.map((filePath) => (
                    <li
                      key={filePath}
                      className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px]"
                    >
                      <span className="min-w-0 truncate font-mono text-[var(--text-primary)]">
                        {filePath}
                      </span>
                      <button
                        type="button"
                        aria-label={`${filePath}を削除`}
                        onClick={() =>
                          setProjectFiles((prev) => prev.filter((item) => item !== filePath))
                        }
                        className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Output dir */}
            <label className="block space-y-1">
              <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                バンドル出力先ディレクトリ
              </span>
              <div className="flex gap-1">
                <input
                  type="text"
                  data-testid="bundle-output-dir-input"
                  aria-label="バンドル出力先ディレクトリ"
                  placeholder="/path/to/delivery_bundle"
                  value={outputDir}
                  onChange={(e) => setOutputDir(e.target.value)}
                  className="min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                />
                {onPickDirectory && (
                  <button
                    type="button"
                    data-testid="bundle-pick-output-dir-btn"
                    disabled={disabled || bundleRunning}
                    onClick={() => {
                      void onPickDirectory({ title: "バンドル出力先を選択" }).then((picked) => {
                        if (picked) setOutputDir(picked);
                      });
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <FolderOpen className="h-3 w-3 shrink-0" />
                    <span>選択</span>
                  </button>
                )}
              </div>
            </label>

            {/* Non-redistributable exclusion list */}
            <div className="space-y-1">
              <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                再配布不可原本の除外パス（任意） · {excludedPaths.length} 件
              </span>
              <div className="flex gap-1">
                <input
                  type="text"
                  data-testid="bundle-exclude-input"
                  aria-label="再配布不可素材の除外パス"
                  placeholder="/path/to/licensed_stock.png"
                  value={excludedDraft}
                  onChange={(e) => setExcludedDraft(e.target.value)}
                  className="min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="bundle-add-exclude-btn"
                  disabled={disabled || bundleRunning}
                  onClick={handleAddExcludedPaths}
                  className="shrink-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  除外追加
                </button>
              </div>
              {excludedPaths.length > 0 && (
                <ul className="m-0 max-h-[72px] list-none space-y-1 overflow-y-auto p-0">
                  {excludedPaths.map((filePath) => (
                    <li
                      key={filePath}
                      className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-amber-fg)]"
                    >
                      <span className="min-w-0 truncate font-mono">{filePath}</span>
                      <button
                        type="button"
                        aria-label={`${filePath}を除外から解除`}
                        onClick={() =>
                          setExcludedPaths((prev) => prev.filter((item) => item !== filePath))
                        }
                        className="flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-surface)] text-[var(--tone-amber-fg)] hover:bg-[var(--bg-hover)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                data-testid="bundle-run-btn"
                disabled={disabled || bundleRunning}
                onClick={() => void handleRunBundle()}
                className="inline-flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:opacity-90 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Archive className="h-3 w-3 shrink-0" />
                <span>{bundleRunning ? "バンドル中..." : "重複排除バンドルを書き出す"}</span>
              </button>
            </div>

            {/* Exclusive feedback for bundle creation */}
            {bundleFeedback?.kind === "error" && (
              <div
                role="alert"
                data-testid="bundle-feedback-alert"
                className="flex items-start gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 break-words leading-relaxed">
                  {bundleFeedback.message}
                </span>
              </div>
            )}
            {bundleFeedback?.kind === "status" && (
              <div
                role="status"
                data-testid="bundle-feedback-status"
                data-tone={bundleFeedback.tone}
                className={`flex items-start gap-1.5 rounded-[3px] border px-2.5 py-1.5 text-[10px] ${
                  bundleFeedback.tone === "warn"
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {bundleFeedback.tone === "warn" ? (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span className="min-w-0 break-words leading-relaxed">
                  {bundleFeedback.message}
                </span>
              </div>
            )}

            {/* Bundle result report */}
            {bundleReport && (
              <div
                data-testid="bundle-report"
                className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span
                    data-testid="bundle-savings-kind"
                    className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)]"
                  >
                    {resolveSavingsKindLabel(bundleReport.savingsKind)}
                  </span>
                  {hasBundleReportWarnings(bundleReport) && (
                    <span
                      data-testid="bundle-warning-badge"
                      className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]"
                    >
                      警告付き完了
                    </span>
                  )}
                </div>

                <dl className="m-0 grid grid-cols-1 gap-y-0.5 tabular-nums sm:grid-cols-2 sm:gap-x-3">
                  <div className="flex justify-between gap-1">
                    <dt className="text-[var(--text-muted)]">同梱案件数</dt>
                    <dd className="m-0 font-medium text-[var(--text-primary)]">
                      {bundleReport.bundledProjects.length} 案
                    </dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-[var(--text-muted)]">ユニーク共有素材</dt>
                    <dd className="m-0 font-medium text-[var(--text-primary)]">
                      {bundleReport.uniqueSharedAssets} 点
                    </dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-[var(--text-muted)]">総参照数 / 重複排除</dt>
                    <dd className="m-0 font-medium text-[var(--text-primary)]">
                      {bundleReport.totalAssetReferences} /{" "}
                      {bundleReport.deduplicatedReferenceCount} 件
                    </dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-[var(--text-muted)]">削減バイト数</dt>
                    <dd className="m-0 font-medium text-[var(--tone-emerald-fg)]">
                      {formatExactBytes(bundleReport.dedupSavedBytes)}
                      {typeof bundleReport.dedupSavedPercent === "number" &&
                      Number.isFinite(bundleReport.dedupSavedPercent)
                        ? ` (${bundleReport.dedupSavedPercent.toFixed(1)}%)`
                        : " (-)"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-[var(--text-muted)]">個別同梱時</dt>
                    <dd className="m-0 font-medium text-[var(--text-primary)]">
                      {formatExactBytes(bundleReport.naiveIndividualBytes)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-1">
                    <dt className="text-[var(--text-muted)]">共有後容量</dt>
                    <dd className="m-0 font-medium text-[var(--text-primary)]">
                      {formatExactBytes(bundleReport.deduplicatedSharedBytes)}
                    </dd>
                  </div>
                </dl>

                {bundleReport.bundledProjects.length > 0 && (
                  <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
                    <span className="text-[10px] text-[var(--text-muted)]">
                      同梱された案件（クリックで取り出し元へ入力）:
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {bundleReport.bundledProjects.map((entry) => (
                        <button
                          key={entry.bundledProjectPath}
                          type="button"
                          onClick={() => setExtractSourcePath(entry.bundledProjectPath)}
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                        >
                          {entry.projectName}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {bundleReport.excludedNonRedistributable.length > 0 && (
                  <div
                    data-testid="bundle-excluded-list"
                    className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-1.5 text-[var(--tone-amber-fg)]"
                  >
                    <div className="font-semibold">
                      再配布不可として除外: {bundleReport.excludedNonRedistributable.length} 件
                    </div>
                    <ul className="m-0 mt-0.5 list-disc pl-4 font-mono">
                      {bundleReport.excludedNonRedistributable.map((item) => (
                        <li
                          key={`${item.path}-${item.reason}-${item.usedByProjects.join(",")}`}
                          className="break-all"
                        >
                          {item.path}
                          {item.reason ? ` (${item.reason})` : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {bundleReport.missing.length > 0 && (
                  <div
                    data-testid="bundle-missing-list"
                    className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1.5 text-[var(--btn-danger-fg)]"
                  >
                    <div className="font-semibold">
                      不足素材警告: {bundleReport.missing.length} 件
                    </div>
                    <ul className="m-0 mt-0.5 list-disc pl-4 font-mono">
                      {bundleReport.missing.map((item) => (
                        <li key={`${item.projectPath}-${item.path}`} className="break-all">
                          {item.projectPath}: {item.path}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Single-project extraction */}
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
            <div className="text-[11px] font-medium text-[var(--text-primary)]">
              バンドルから個別案件を取り出す
            </div>
            <label className="block space-y-1">
              <span className="text-[10px] text-[var(--text-secondary)]">
                バンドル内の作品ファイル (.sht) パス
              </span>
              <input
                type="text"
                data-testid="extract-source-input"
                aria-label="取り出すバンドル内作品パス"
                placeholder="/path/to/delivery_bundle/projects/variant_a.sht"
                value={extractSourcePath}
                onChange={(e) => setExtractSourcePath(e.target.value)}
                className="w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[10px] text-[var(--text-secondary)]">展開先ディレクトリ</span>
              <div className="flex gap-1">
                <input
                  type="text"
                  data-testid="extract-output-dir-input"
                  aria-label="個別案件の展開先ディレクトリ"
                  placeholder="/path/to/extracted_variant_a"
                  value={extractOutputDir}
                  onChange={(e) => setExtractOutputDir(e.target.value)}
                  className="min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                />
                {onPickDirectory && (
                  <button
                    type="button"
                    data-testid="extract-pick-output-dir-btn"
                    disabled={disabled || extractRunning}
                    onClick={() => {
                      void onPickDirectory({ title: "個別案件の展開先を選択" }).then((picked) => {
                        if (picked) setExtractOutputDir(picked);
                      });
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <FolderOpen className="h-3 w-3 shrink-0" />
                    <span>選択</span>
                  </button>
                )}
              </div>
            </label>
            <div className="flex justify-end">
              <button
                type="button"
                data-testid="extract-run-btn"
                disabled={disabled || extractRunning}
                onClick={() => void handleRunExtract()}
                className="inline-flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[10px] font-semibold text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <FolderOpen className="h-3 w-3 shrink-0" />
                <span>{extractRunning ? "取り出し中..." : "個別案件を取り出す"}</span>
              </button>
            </div>

            {extractFeedback?.kind === "error" && (
              <div
                role="alert"
                data-testid="extract-feedback-alert"
                className="flex items-start gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 break-words leading-relaxed">
                  {extractFeedback.message}
                </span>
              </div>
            )}
            {extractFeedback?.kind === "status" && (
              <div
                role="status"
                data-testid="extract-feedback-status"
                data-tone={extractFeedback.tone}
                className={`flex items-start gap-1.5 rounded-[3px] border px-2.5 py-1.5 text-[10px] ${
                  extractFeedback.tone === "warn"
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {extractFeedback.tone === "warn" ? (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span className="min-w-0 break-words leading-relaxed">
                  {extractFeedback.message}
                </span>
              </div>
            )}

            {extractReport && (
              <div
                data-testid="extract-report"
                className="space-y-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-semibold text-[var(--text-primary)]">
                    {extractReport.projectName}
                  </span>
                  {hasExtractReportWarnings(extractReport) && (
                    <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                      警告付き完了
                    </span>
                  )}
                </div>
                <div className="break-all font-mono text-[var(--text-secondary)]">
                  展開先: {extractReport.extractedProjectPath}
                </div>
                <div className="break-all font-mono text-[var(--text-secondary)]">
                  素材フォルダ: {extractReport.assetsDir}
                </div>
                <div className="tabular-nums text-[var(--text-primary)]">
                  展開容量: {formatExactBytes(extractReport.extractedBytes)} · コピー{" "}
                  {extractReport.copiedAssets.length} 件 / 再利用{" "}
                  {extractReport.reusedAssets.length} 件
                </div>
                {extractReport.excludedNonRedistributable.length > 0 && (
                  <div className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-1 text-[var(--tone-amber-fg)]">
                    再配布不可のため除外: {extractReport.excludedNonRedistributable.length} 件
                  </div>
                )}
                {extractReport.missing.length > 0 && (
                  <div className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1 text-[var(--btn-danger-fg)]">
                    不足素材: {extractReport.missing.length} 件
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
