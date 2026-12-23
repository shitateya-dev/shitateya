import { Bone, Maximize2, ShieldCheck } from "lucide-react";
import { useMemo } from "react";
import { BoneDeformArmCanvasSvg, BoneDeformEvalStudioModal } from "./BoneDeformEvalStudioModal";
import {
  BONE_METHOD_META,
  BONE_METHOD_ORDER,
  BONE_MOTION_PRESETS,
  buildBoneEvaluationReport,
  evaluateBoneDeformation,
} from "./boneDeformEvalEngine";
import {
  boneDeformEvalActions,
  resolveProjectBoneDeformEval,
  useBoneDeformEvalState,
} from "./boneDeformEvalStore";

export interface BoneDeformEvalPanelProps {
  readonly projectId: string | null;
  readonly disabled?: boolean;
}

/**
 * Photo Studio 右インスペクタの「切り絵ボーン・メッシュ変形評価」入口パネル（Issue #501）。
 * 狭いサイドバーには必要最小限の動作切替とサマリーだけを置き、
 * 3方式の並置比較・姿勢再利用・衣装違い比較・採否評価は広画面スタジオモーダルへ誘導する。
 */
export function BoneDeformEvalPanel({ projectId, disabled = false }: BoneDeformEvalPanelProps) {
  const storeState = useBoneDeformEvalState();
  const projectState = resolveProjectBoneDeformEval(storeState, projectId);
  const activeCostume = projectState.costumeCatalog[projectState.activeCostumeId];

  const activeGeometry = useMemo(
    () =>
      evaluateBoneDeformation(projectState.activeMethod, activeCostume, projectState.liveAngles),
    [projectState.activeMethod, activeCostume, projectState.liveAngles],
  );

  const report = useMemo(() => buildBoneEvaluationReport(projectState), [projectState]);
  const activeRow =
    report.methods.find((m) => m.method === projectState.activeMethod) ?? report.methods[0];

  return (
    <div
      data-testid="bone-deform-eval-panel"
      className="flex min-w-0 flex-col gap-2 bg-[var(--bg-panel)] px-2.5 py-2 text-[11px] text-[var(--text-primary)]"
    >
      {/* ローカル完結・非破壊保護表示 + 広画面スタジオ起動 */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div
          data-testid="bone-panel-safety-notice"
          className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
          <span className="min-w-0 leading-snug">
            ローカル完結評価（元の絵・採用姿勢・元衣装を分離保護）
          </span>
        </div>
        <button
          type="button"
          data-testid="bone-open-studio-btn"
          disabled={disabled}
          onClick={() => boneDeformEvalActions.setStudioModalOpen(true)}
          className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2 py-1.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
        >
          <Maximize2 className="h-3.5 w-3.5 shrink-0" />
          <span>広画面で切り絵ボーン比較スタジオを開く</span>
        </button>
      </div>

      {/* 変形方式クイック切替 */}
      <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
          <Bone className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>変形方式の比較対象</span>
        </span>
        <div className="grid grid-cols-3 gap-1">
          {BONE_METHOD_ORDER.map((method) => {
            const active = projectState.activeMethod === method;
            return (
              <button
                key={method}
                type="button"
                data-testid={`bone-panel-method-${method}`}
                disabled={disabled}
                onClick={() => {
                  if (disabled || projectState.activeMethod === method) return;
                  boneDeformEvalActions.setActiveMethod(method, projectId);
                }}
                className={`rounded-[3px] border px-1 py-1 text-center text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {BONE_METHOD_META[method].shortLabelJa}
              </button>
            );
          })}
        </div>
      </div>

      {/* 動作クイック切替 + コンパクト実キャンバス */}
      <div className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="grid grid-cols-3 gap-1">
          {BONE_MOTION_PRESETS.map((preset) => {
            const active = projectState.activeMotionPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`bone-panel-preset-${preset.id}`}
                disabled={disabled}
                onClick={() => {
                  if (disabled || projectState.activeMotionPreset === preset.id) return;
                  boneDeformEvalActions.applyMotionPreset(preset.id, projectId);
                }}
                className={`rounded-[3px] border px-1.5 py-1 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {preset.labelJa}
              </button>
            );
          })}
        </div>

        <BoneDeformArmCanvasSvg
          geometry={activeGeometry}
          costume={activeCostume}
          baseTorsoContour={projectState.baseArtwork.baseTorsoContour}
          labelJa={BONE_METHOD_META[projectState.activeMethod].labelJa}
          subLabelJa={activeCostume.shortLabelJa}
          showBoneOverlay={projectState.showBoneOverlay}
          showMeshGrid={projectState.showMeshGrid}
          showDefectOverlay={projectState.showDefectOverlay}
          compact
          testId="bone-panel-preview-canvas"
        />
      </div>

      {/* 再利用・保護・採否サマリー */}
      <div className="flex flex-col gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px]">
        <div className="flex flex-wrap items-center justify-between gap-1 font-semibold">
          <span className="min-w-0 text-[var(--text-secondary)]">現在の方式評価</span>
          <span className="min-w-0 text-[var(--text-primary)]">{activeRow.verdictLabelJa}</span>
        </div>
        <div className="grid grid-cols-2 gap-1 text-[10px] text-[var(--text-secondary)]">
          <span>実再利用: {projectState.actualReuseCount}回</span>
          <span>
            合計: {activeRow.totalMinutes}分 ({activeRow.timeReductionPercent >= 0 ? "+" : ""}
            {activeRow.timeReductionPercent}%)
          </span>
          <span>元絵保護: {report.invariants.baseArtworkMatchPercent}%</span>
          <span>衣装取り違え: {report.invariants.costumeMismatchCount}件</span>
        </div>
      </div>

      <BoneDeformEvalStudioModal
        open={storeState.studioModalOpen}
        projectId={projectId}
        onClose={() => boneDeformEvalActions.setStudioModalOpen(false)}
      />
    </div>
  );
}
