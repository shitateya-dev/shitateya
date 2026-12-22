import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Maximize2,
  Pause,
  Play,
  ShieldCheck,
  SplitSquareHorizontal,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo } from "react";
import {
  InbetweenEvalStudioModal,
  InbetweenFrameCanvasSvg,
  InbetweenSplitCompareStage,
} from "./InbetweenEvalStudioModal";
import {
  buildInbetweenEvaluationReport,
  computeSceneEvaluationMetrics,
  INBETWEEN_COSTUME_PRESETS,
  INBETWEEN_MOTION_LABELS,
  INBETWEEN_MOTION_ORDER,
  type InbetweenCostumeVariant,
  resolveComparisonFrameStrokes,
  verifySceneInvariants,
} from "./inbetweenEvalEngine";
import {
  inbetweenEvalActions,
  resolveProjectInbetweenEval,
  useInbetweenEvalState,
} from "./inbetweenEvalStore";

export interface InbetweenEvalPanelProps {
  readonly projectId: string | null;
  readonly disabled?: boolean;
}

/**
 * Photo Studio 右インスペクタ「オニオンスキン・連番作画」内の「中割り評価」タブパネル（Issue #502）。
 * コンパクトな同速比較・コマ別手直し/採否・回想/現在衣装＆設定版(#509)確認に加え、
 * 広画面の詳細比較スタジオモーダルをワンクリックで開ける。
 */
export function InbetweenEvalPanel({ projectId, disabled = false }: InbetweenEvalPanelProps) {
  const storeState = useInbetweenEvalState();
  const projectState = resolveProjectInbetweenEval(storeState, projectId);
  const activeScene = projectState.scenes[projectState.activeMotionKind];

  const comparison = useMemo(
    () => resolveComparisonFrameStrokes(activeScene, projectState.currentFrameIndex),
    [activeScene, projectState.currentFrameIndex],
  );
  const metrics = useMemo(() => computeSceneEvaluationMetrics(activeScene), [activeScene]);
  const invariants = useMemo(() => verifySceneInvariants(activeScene), [activeScene]);
  const report = useMemo(() => buildInbetweenEvaluationReport(projectState), [projectState]);

  // インライン小窓再生（モーダルが閉じているときだけここでタイマーを駆動）
  useEffect(() => {
    if (!storeState.playing || storeState.studioModalOpen || disabled) return;
    const intervalMs = Math.round(1000 / projectState.fps);
    const timer = window.setInterval(() => {
      inbetweenEvalActions.stepFrame(1, projectId);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [storeState.playing, storeState.studioModalOpen, disabled, projectState.fps, projectId]);

  const currentFrame = comparison.frame;
  const candidate = currentFrame.candidate;
  const isProtectedFrame = currentFrame.role === "key" || currentFrame.role === "hold";

  return (
    <div
      data-testid="inbetween-eval-panel"
      className="flex min-w-0 flex-col gap-2 bg-[var(--bg-panel)] px-2.5 py-2 text-[11px] text-[var(--text-primary)]"
    >
      {/* ローカル専用＆候補分離の安全表示 + 広画面スタジオ起動 */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div
          data-testid="inbetween-panel-safety-notice"
          className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
          <span className="min-w-0 leading-snug">
            ローカル専用評価（外部送信なし・原画と止めを分離保護）
          </span>
        </div>
        <button
          type="button"
          data-testid="inbetween-open-studio-btn"
          disabled={disabled}
          onClick={() => inbetweenEvalActions.setStudioModalOpen(true)}
          className="flex w-full items-center justify-center gap-1.5 rounded-[3px] bg-[var(--accent-focus)] px-2 py-1.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
        >
          <Maximize2 className="h-3.5 w-3.5 shrink-0" />
          <span>広画面で同速比較スタジオを開く</span>
        </button>
      </div>

      {/* 3 種類の動き切替 */}
      <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
          許諾済み検証素材（3 種類の動き）
        </span>
        <div className="grid grid-cols-1 gap-1">
          {INBETWEEN_MOTION_ORDER.map((kind) => {
            const active = projectState.activeMotionKind === kind;
            const m = report.scenes.find((item) => item.motionKind === kind);
            return (
              <button
                key={kind}
                type="button"
                data-testid={`inbetween-motion-btn-${kind}`}
                disabled={disabled}
                onClick={() => inbetweenEvalActions.selectMotionKind(kind, projectId)}
                className={`flex items-center justify-between gap-1 rounded-[3px] border px-2 py-1 text-left text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate">{INBETWEEN_MOTION_LABELS[kind]}</span>
                {m && (
                  <span className="shrink-0 font-mono text-[10px] tabular-nums">
                    {m.verdictLabelJa}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* インライン同速比較プレビュー */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="inbetween-inline-side-btn"
              onClick={() => inbetweenEvalActions.setCompareMode("side_by_side", projectId)}
              className={`flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                projectState.compareMode === "side_by_side"
                  ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              <Columns2 className="h-3 w-3" />
              <span>並置</span>
            </button>
            <button
              type="button"
              data-testid="inbetween-inline-split-btn"
              onClick={() => inbetweenEvalActions.setCompareMode("split", projectId)}
              className={`flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                projectState.compareMode === "split"
                  ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
              }`}
            >
              <SplitSquareHorizontal className="h-3 w-3" />
              <span>スプリット</span>
            </button>
          </div>
          <div className="flex items-center gap-1">
            {([24, 12] as const).map((fpsOpt) => (
              <button
                key={fpsOpt}
                type="button"
                onClick={() => inbetweenEvalActions.setFps(fpsOpt, projectId)}
                className={`rounded-[2px] border px-1 py-0.5 font-mono text-[10px] tabular-nums ${
                  projectState.fps === fpsOpt
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                {fpsOpt}fps
              </button>
            ))}
          </div>
        </div>

        {projectState.compareMode === "side_by_side" ? (
          <div className="grid grid-cols-2 gap-1">
            <InbetweenFrameCanvasSvg
              strokes={comparison.handDrawnStrokes}
              showAnomalies={false}
              labelJa="手描き版"
              compact
            />
            <InbetweenFrameCanvasSvg
              strokes={comparison.candidateStrokes}
              anomalies={comparison.activeAnomalies}
              showAnomalies={projectState.showAnomalyOverlay}
              labelJa="候補版"
              compact
            />
          </div>
        ) : (
          <InbetweenSplitCompareStage
            handDrawnStrokes={comparison.handDrawnStrokes}
            candidateStrokes={comparison.candidateStrokes}
            anomalies={comparison.activeAnomalies}
            showAnomalies={projectState.showAnomalyOverlay}
            splitPercent={projectState.splitPercent}
            frameSummaryJa={`F${currentFrame.frameNumber}`}
            compact
          />
        )}

        {/* コマ送り & 再生 */}
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={disabled}
            onClick={() => inbetweenEvalActions.stepFrame(-1, projectId)}
            className="flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            <ChevronLeft className="h-3 w-3" />
            <span>前</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => inbetweenEvalActions.togglePlaying()}
            className="flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] px-1 py-1 text-[10px] font-semibold text-[var(--tone-blue-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            {storeState.playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            <span>{storeState.playing ? "停止" : "再生"}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => inbetweenEvalActions.stepFrame(1, projectId)}
            className="flex items-center justify-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            <span>次</span>
            <ChevronRight className="h-3 w-3" />
          </button>
        </div>

        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span className="truncate">
            コマ {currentFrame.frameNumber}/12 ・ {currentFrame.displayLabelJa}
          </span>
          {comparison.activeAnomalies.length > 0 && (
            <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-[var(--btn-danger-fg)]">
              <AlertTriangle className="h-3 w-3" />
              <span>不整合 {comparison.activeAnomalies.length}</span>
            </span>
          )}
        </div>

        {/* コマ別クイック操作（原画・止めは保護表示） */}
        {isProtectedFrame ? (
          <div className="rounded-[3px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-2 py-1 text-[10px] text-[var(--tone-purple-fg)]">
            {currentFrame.role === "key"
              ? "決定済みの原画コマは不変保護されています"
              : "意図した止め区間は補間から自動除外されています"}
          </div>
        ) : (
          candidate && (
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  inbetweenEvalActions.setFrameDecision(
                    currentFrame.frameIndex,
                    "adopted",
                    projectId,
                  )
                }
                className={`flex items-center justify-center gap-1 rounded-[3px] border px-1.5 py-1 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                  candidate.decision === "adopted"
                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Check className="h-3 w-3" />
                <span>このコマ採用</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  inbetweenEvalActions.setFrameDecision(
                    currentFrame.frameIndex,
                    "rejected",
                    projectId,
                  )
                }
                className={`flex items-center justify-center gap-1 rounded-[3px] border px-1.5 py-1 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                  candidate.decision === "rejected"
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <XCircle className="h-3 w-3" />
                <span>取り消し</span>
              </button>
            </div>
          )
        )}
      </div>

      {/* 回想衣装 vs 現在衣装 ＆ 固定原画・採用設定版確認 */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]">
        <div className="flex items-center justify-between font-semibold text-[var(--text-secondary)]">
          <span>採用衣装・設定版 固定</span>
          <span className="text-[var(--status-ok)]">
            取り違え {invariants.costumeMismatchCount}件
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1">
          {(["flashback", "present"] as readonly InbetweenCostumeVariant[]).map((variant) => {
            const active = activeScene.costumeBinding.adoptedCostume === variant;
            return (
              <button
                key={variant}
                type="button"
                disabled={disabled}
                onClick={() => inbetweenEvalActions.switchSceneCostume(variant, projectId)}
                className={`disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] rounded-[3px] border px-1.5 py-1 text-[10px] font-medium ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {INBETWEEN_COSTUME_PRESETS[variant].shortLabelJa}
              </button>
            );
          })}
        </div>
        <div className="text-[10px] leading-snug text-[var(--text-secondary)]">
          固定原画 {invariants.keyDrawingMatchPercent}% 維持 ／ 版:{" "}
          {invariants.adoptedBibleVersionLabel}
        </div>
      </div>

      {/* 品質・時間サマリー */}
      <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]">
        <div className="flex items-center justify-between font-semibold">
          <span className="text-[var(--text-secondary)]">現在の動き評価</span>
          <span className="text-[var(--text-primary)]">{metrics.verdictLabelJa}</span>
        </div>
        <div className="grid grid-cols-2 gap-1 text-[10px] text-[var(--text-secondary)]">
          <span>輪郭崩れ: {metrics.initialContourBreakCount}件</span>
          <span>隠れ誤り: {metrics.initialOcclusionErrorCount}件</span>
          <span>修正枚数: {metrics.editedFrameCount}枚</span>
          <span>
            短縮率: {metrics.timeReductionPercent >= 0 ? "+" : ""}
            {metrics.timeReductionPercent}%
          </span>
        </div>
      </div>

      <InbetweenEvalStudioModal
        open={storeState.studioModalOpen}
        projectId={projectId}
        onClose={() => inbetweenEvalActions.setStudioModalOpen(false)}
      />
    </div>
  );
}
