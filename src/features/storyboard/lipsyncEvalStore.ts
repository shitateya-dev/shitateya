import { useSyncExternalStore } from "react";
import {
  applyManualBlinkEdit,
  applyManualMouthEdit,
  type BlinkProposalParams,
  type BlinkState,
  type ChannelAdoptionStatus,
  cloneLipsyncEvalDocument,
  createStarterLipsyncEvalDocument,
  type DecisionVerdictCode,
  type LipsyncEvalDocument,
  type MouthProposalParams,
  type MouthViseme,
  recordEvaluationDecision,
  reproposeBlinkChannel,
  reproposeBothChannels,
  reproposeMouthChannel,
  selectCharacterOrExpression,
  setBlinkAdoptionStatus,
  setMouthAdoptionStatus,
  toggleLockedHoldFrame,
} from "./lipsyncEvalEngine";

export const LIPSYNC_EVAL_STORAGE_KEY = "shitateya.storyboard.lipsync_eval.v1";

export type LipsyncEvalSectionTab = "preview_sheet" | "character_isolation" | "metrics_report";

export interface LipsyncEvalBanner {
  readonly tone: "success" | "info" | "warning" | "danger";
  readonly message: string;
}

export interface LipsyncEvalStoreState {
  readonly document: LipsyncEvalDocument;
  readonly activeSection: LipsyncEvalSectionTab;
  readonly currentFrameIndex: number;
  readonly isPlaying: boolean;
  readonly rationaleDraftJa: string;
  readonly statusBanner: LipsyncEvalBanner | null;
  readonly revision: number;
}

type Listener = () => void;

const listeners = new Set<Listener>();

function getLocalStorageSafe(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function readPersistedDocument(): LipsyncEvalDocument | null {
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(LIPSYNC_EVAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LipsyncEvalDocument>;
    if (
      parsed &&
      parsed.version === 1 &&
      Array.isArray(parsed.mouthFrames) &&
      parsed.mouthFrames.length === 120 &&
      Array.isArray(parsed.blinkFrames) &&
      parsed.blinkFrames.length === 120
    ) {
      return cloneLipsyncEvalDocument(parsed as LipsyncEvalDocument);
    }
    return null;
  } catch {
    return null;
  }
}

function writePersistedDocument(doc: LipsyncEvalDocument): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(LIPSYNC_EVAL_STORAGE_KEY, JSON.stringify(doc));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function createInitialState(customDoc?: LipsyncEvalDocument): LipsyncEvalStoreState {
  const doc = customDoc ?? readPersistedDocument() ?? createStarterLipsyncEvalDocument();
  return {
    document: doc,
    activeSection: "preview_sheet",
    currentFrameIndex: 8,
    isPlaying: false,
    rationaleDraftJa: doc.decisionRecord?.rationaleJa ?? "",
    statusBanner: null,
    revision: 0,
  };
}

let state: LipsyncEvalStoreState = createInitialState();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitDocument(
  nextDoc: LipsyncEvalDocument,
  banner?: LipsyncEvalBanner | null,
  extra?: Partial<Pick<LipsyncEvalStoreState, "rationaleDraftJa">>,
): void {
  writePersistedDocument(nextDoc);
  state = {
    ...state,
    document: nextDoc,
    ...(extra ?? {}),
    statusBanner: banner === undefined ? state.statusBanner : banner,
    revision: state.revision + 1,
  };
  emit();
}

export function subscribeLipsyncEval(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLipsyncEvalState(): LipsyncEvalStoreState {
  return state;
}

export function useLipsyncEvalState(): LipsyncEvalStoreState {
  return useSyncExternalStore(subscribeLipsyncEval, getLipsyncEvalState, getLipsyncEvalState);
}

export const lipsyncEvalActions = {
  resetStore(customDoc?: LipsyncEvalDocument): void {
    const storage = getLocalStorageSafe();
    if (storage && !customDoc) {
      try {
        storage.removeItem(LIPSYNC_EVAL_STORAGE_KEY);
      } catch {
        // Ignore storage errors.
      }
    }
    state = createInitialState(customDoc ?? createStarterLipsyncEvalDocument());
    emit();
  },

  setActiveSection(activeSection: LipsyncEvalSectionTab): void {
    if (state.activeSection === activeSection) return;
    state = { ...state, activeSection };
    emit();
  },

  setCurrentFrameIndex(frameIndex: number): void {
    const maxFrame = state.document.sample.totalFrames - 1;
    const clamped = Math.max(0, Math.min(maxFrame, Math.round(frameIndex)));
    if (state.currentFrameIndex === clamped) return;
    state = { ...state, currentFrameIndex: clamped };
    emit();
  },

  stepFrame(delta: number): void {
    const total = state.document.sample.totalFrames;
    const next = (state.currentFrameIndex + delta + total) % total;
    state = { ...state, currentFrameIndex: next };
    emit();
  },

  setIsPlaying(isPlaying: boolean): void {
    if (state.isPlaying === isPlaying) return;
    state = { ...state, isPlaying };
    emit();
  },

  togglePlaying(): void {
    state = { ...state, isPlaying: !state.isPlaying };
    emit();
  },

  setRationaleDraft(rationaleDraftJa: string): void {
    state = { ...state, rationaleDraftJa };
    emit();
  },

  selectCharacter(characterId: string, expressionId?: string): void {
    const nextDoc = selectCharacterOrExpression(state.document, characterId, expressionId);
    const activeChar = nextDoc.characters.find(
      (c) => c.characterId === nextDoc.selectedCharacterId,
    );
    const activeExp = activeChar?.expressions.find(
      (e) => e.expressionId === nextDoc.selectedExpressionId,
    );
    commitDocument(nextDoc, {
      tone: "info",
      message: `${activeChar?.characterNameJa ?? "対象人物"}（${activeExp?.expressionNameJa ?? "許可表情"}）の口形・目セルだけに厳格限定して再計算しました。`,
    });
  },

  updateMouthParamsAndRepropose(params: Partial<MouthProposalParams>): void {
    const nextDoc = reproposeMouthChannel(state.document, params);
    const manualCount = Object.keys(nextDoc.manualEditedFrames.mouth).length;
    const lockedCount = Object.keys(nextDoc.lockedHoldFrames).length;
    commitDocument(nextDoc, {
      tone: "info",
      message: `口形候補を再提案しました（手動修正 ${manualCount} コマ・手決め止め ${lockedCount} コマを保護・目の候補は変更なし）。`,
    });
  },

  updateBlinkParamsAndRepropose(params: Partial<BlinkProposalParams>): void {
    const nextDoc = reproposeBlinkChannel(state.document, params);
    const manualCount = Object.keys(nextDoc.manualEditedFrames.blink).length;
    const lockedCount = Object.keys(nextDoc.lockedHoldFrames).length;
    commitDocument(nextDoc, {
      tone: "info",
      message: `まばたき候補を再提案しました（手動修正 ${manualCount} コマ・手決め止め ${lockedCount} コマを保護・口の候補は変更なし）。`,
    });
  },

  reproposeBoth(): void {
    const nextDoc = reproposeBothChannels(state.document);
    commitDocument(nextDoc, {
      tone: "info",
      message: "口形・まばたき候補を再提案しました（手動修正済みコマと手決めの止めはすべて保護）。",
    });
  },

  setMouthAdoption(status: ChannelAdoptionStatus): void {
    const nextDoc = setMouthAdoptionStatus(state.document, status);
    const msg =
      status === "adopted"
        ? "口（リップシンク）候補を採用し、セル露出指定へ変換しました（目の採否は独立維持）。"
        : status === "rejected"
          ? "口（リップシンク）候補を却下しました（目の採否はそのまま維持）。"
          : "口（リップシンク）候補を検討中へ戻しました。";
    commitDocument(nextDoc, { tone: status === "adopted" ? "success" : "info", message: msg });
  },

  setBlinkAdoption(status: ChannelAdoptionStatus): void {
    const nextDoc = setBlinkAdoptionStatus(state.document, status);
    const msg =
      status === "adopted"
        ? "目（まばたき）候補を採用し、セル露出指定へ変換しました（口の採否は独立維持）。"
        : status === "rejected"
          ? "目（まばたき）候補を却下しました（口の採否はそのまま維持）。"
          : "目（まばたき）候補を検討中へ戻しました。";
    commitDocument(nextDoc, { tone: status === "adopted" ? "success" : "info", message: msg });
  },

  manualEditMouth(frameIndex: number, viseme: MouthViseme): void {
    const nextDoc = applyManualMouthEdit(state.document, frameIndex, viseme);
    commitDocument(nextDoc, {
      tone: "success",
      message: `${frameIndex + 1} コマ目の口形を手動修正しました（再提案しても上書きされません）。`,
    });
  },

  manualEditBlink(frameIndex: number, blinkState: BlinkState): void {
    const nextDoc = applyManualBlinkEdit(state.document, frameIndex, blinkState);
    commitDocument(nextDoc, {
      tone: "success",
      message: `${frameIndex + 1} コマ目のまばたきを手動修正しました（再提案しても上書きされません）。`,
    });
  },

  toggleLockedHold(frameIndex: number, noteJa?: string): void {
    const wasLocked = Boolean(state.document.lockedHoldFrames[frameIndex]);
    const nextDoc = toggleLockedHoldFrame(state.document, frameIndex, noteJa);
    commitDocument(nextDoc, {
      tone: wasLocked ? "info" : "warning",
      message: wasLocked
        ? `${frameIndex + 1} コマ目の「手で決めた止め」ロックを解除しました。`
        : `${frameIndex + 1} コマ目を「手で決めた止め」にロックしました（再提案から絶対保護）。`,
    });
  },

  recordDecision(verdict: DecisionVerdictCode, rationaleJa?: string): void {
    const reason = rationaleJa ?? state.rationaleDraftJa;
    const nextDoc = recordEvaluationDecision(state.document, verdict, reason);
    commitDocument(
      nextDoc,
      {
        tone: verdict === "adopt" ? "success" : "warning",
        message:
          verdict === "adopt"
            ? "根拠付きで「採用」判断を記録しました。レポート出力から共有できます。"
            : "根拠付きで「見送り」判断を記録しました。手作業維持または再調整の記録として残ります。",
      },
      { rationaleDraftJa: nextDoc.decisionRecord?.rationaleJa ?? reason },
    );
  },

  setStatusBanner(banner: LipsyncEvalBanner | null): void {
    state = { ...state, statusBanner: banner };
    emit();
  },
};
