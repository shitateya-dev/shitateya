import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { AutoEditTransactionsSection } from "../features/history/AutoEditTransactionsSection";
import { autoEditTxActions, getAutoEditTxState } from "../features/history/autoEditTxStore";

describe("Issue #481: 自動編集のやり直し重複防止・手直し保護・一括取り消し", () => {
  beforeEach(() => {
    autoEditTxActions.resetForTest();
  });

  it("同じ依頼の再実行は重複追加せずスキップし、同一キーで異内容はエラーで検知する", () => {
    const first = autoEditTxActions.recordOrDeduplicate({
      idempotencyKey: "idem_prep_ep1_a",
      requestDigest: "digest_aaa",
      label: "導入シーン A の下準備",
      sourceLabel: "外部連携",
      stepCount: 3,
      targetLabels: ["導入シーン（第1話）", "ロゴ重ね"],
    });
    expect(first.deduplicated).toBe(false);
    expect(first.item?.status).toBe("applied");

    // 同一キー・同一内容 -> 重複防止スキップ
    const retry = autoEditTxActions.recordOrDeduplicate({
      idempotencyKey: "idem_prep_ep1_a",
      requestDigest: "digest_aaa",
      label: "導入シーン A の下準備",
      sourceLabel: "外部連携",
      stepCount: 3,
      targetLabels: ["導入シーン（第1話）", "ロゴ重ね"],
    });
    expect(retry.deduplicated).toBe(true);
    expect(getAutoEditTxState().transactions).toHaveLength(1);
    expect(getAutoEditTxState().deduplicatedSkipCount).toBe(1);

    // 同一キー・異内容 -> 誤スキップ防止エラー
    const mismatch = autoEditTxActions.recordOrDeduplicate({
      idempotencyKey: "idem_prep_ep1_a",
      requestDigest: "digest_bbb",
      label: "別内容の上書き",
      stepCount: 1,
      targetLabels: ["導入シーン（第1話）"],
    });
    expect(mismatch.error).toBeDefined();
    expect(getAutoEditTxState().transactions).toHaveLength(1);
  });

  it("適用前競合停止・適用後人手修正時の安全停止・確認後一括取り消し・二重取り消し防止が機能する", () => {
    const tx = autoEditTxActions.recordOrDeduplicate({
      idempotencyKey: "idem_scene_b",
      requestDigest: "digest_scene_b",
      label: "導入シーン B の整備",
      stepCount: 2,
      targetLabels: ["導入シーン（第2話）"],
    }).item;
    expect(tx).toBeDefined();
    if (!tx) return;

    // 適用前競合は Conflicted として記録され通常取り消し不可
    const conflictTx = autoEditTxActions.recordOrDeduplicate({
      idempotencyKey: "idem_stale",
      requestDigest: "digest_stale",
      label: "古い基準からの上書き候補",
      stepCount: 1,
      targetLabels: ["導入シーン（第2話）"],
      preApplyConflict: true,
    }).item;
    expect(conflictTx?.status).toBe("conflicted");
    if (conflictTx) {
      expect(autoEditTxActions.undoTransaction(conflictTx.txId).ok).toBe(false);
    }

    // 適用後に人が対象場面を手直し -> force=false では停止する
    autoEditTxActions.markPostApplyHumanEdited(tx.txId);
    expect(autoEditTxActions.undoTransaction(tx.txId, false).ok).toBe(false);

    // 明示 force=true で一括取り消し -> 二重取り消し拒否
    expect(autoEditTxActions.undoTransaction(tx.txId, true).ok).toBe(true);
    expect(autoEditTxActions.undoTransaction(tx.txId, true).ok).toBe(false);
  });

  it("画面表示で状態バッジ・対象場面・競合警告を描画し、内部識別子を露出しない", () => {
    autoEditTxActions.recordOrDeduplicate({
      idempotencyKey: "idem_secret_ui_1",
      requestDigest: "digest_secret_ui_1",
      label: "導入シーン A の整備",
      sourceLabel: "外部連携",
      stepCount: 3,
      targetLabels: ["導入シーン（第1話）", "ロゴ重ね"],
    });
    autoEditTxActions.recordOrDeduplicate({
      idempotencyKey: "idem_secret_ui_2",
      requestDigest: "digest_secret_ui_2",
      label: "古い基準からの上書き候補",
      sourceLabel: "外部連携",
      stepCount: 1,
      targetLabels: ["導入シーン（第2話）"],
      preApplyConflict: true,
    });

    const html = renderToStaticMarkup(createElement(AutoEditTransactionsSection));
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).toContain("自動編集履歴");
    expect(visibleText).toContain("適用済み 1");
    expect(visibleText).toContain("要再確認 1");
    expect(visibleText).toContain("導入シーン A の整備");
    expect(visibleText).toContain("一括で取り消す");
    expect(visibleText).not.toContain("idem_secret_ui_1");
    expect(visibleText).not.toContain("digest_secret_ui_1");
    expect(visibleText).not.toContain("tx_1");
  });
});
