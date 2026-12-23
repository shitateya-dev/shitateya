# Issue #1158 利用者シナリオ: 複合クリップ異常速度契約と設定資料入出力モーダル Escape 単一正本の整合

## 背景・ボーイスカウト整理判断
- 2 本の独立した改善 PR（PR #1076 複合クリップ QA と PR #1140 `TimelineClip::effective_speed()` の全非有限値 `1.0` 中立退避、および PR #1110 設定資料ワークスペースと PR #1127 入出力モーダル Escape 処理中ガード）が `main` へ合流したことで、以下 2 点の不整合が生じた。
  1. `crates/shitateya-core/tests/compound_tracking_qa_1073_scenarios.rs` と `docs/system/scenarios/compound-tracking-qa-1073.md` が旧仕様（`-Inf -> 0.1`、`+Inf -> 8.0`）の期待値（`100` / `8000`）のまま残り、最新 `main` の `effective_speed()` 契約（`NaN / ±Inf -> 1.0`、期待値 `1000`）と衝突して自動検査が失敗している。
  2. `src/features/bible/WorldBibleWorkspace.tsx` の `exchangeOpen` 用無条件 `registerModalEscapeHandler`（PR #1110）と `src/features/bible/WorldBibleExchangeModal.tsx` の処理中ガード付き `registerModalEscapeHandler`（PR #1127）が二重登録され、React の子→親 `useEffect` 実行順により親側の無条件クローズが LIFO 最上位となって処理中ガードを貫通する。
- ボーイスカウト整理判断：構造変更は不要であり、最小限の局所修正（テスト／シナリオ期待値の整合と親側重複登録 1 箇所の除去）で完結する。

## 利用者シナリオ

### シナリオ 1: 複合クリップの異常な再生速度が最新の等倍退避仕様で自動検証を通過する
- **前提**: 複合クリップ内部の子クリップに `EffectKind::Speed` を設定し、`intensity` に `NaN`・`0.0`・`-Inf`・`+Inf` を与えて `flatten_compound_clips()` を実行する（親プロキシ `source_in_ms = 1000`）。
- **期待結果**:
  - `NaN` / `-Inf` / `+Inf` はすべて等倍（`1.0`）へ安全退避し、`source_in_ms == 1000` となること。
  - 有限値 `0.0` は引き続き下限 `0.1` へクランプされ、`source_in_ms == 100` となること。
  - `docs/system/scenarios/compound-tracking-qa-1073.md` の記述も最新契約（`NaN / ±Inf -> 1.0`、`0.0 -> 0.1`）へ整合していること。

### シナリオ 2: 設定資料ワークスペース上の入出力モーダルで処理中 Escape が貫通せず通常時のみ LIFO 閉じする
- **前提**: `WorldBibleWorkspace` をマウントし、記事編集中に他オーバーレイ（例: `pickerOpen`）と `WorldBibleExchangeModal`（`exchangeOpen = true`）を開く。
- **期待結果**:
  - `WorldBibleWorkspace.tsx` 側には `exchangeOpen` 用の重複 `registerModalEscapeHandler` が存在せず、`WorldBibleExchangeModal.tsx` が唯一の Escape ハンドラ正本となること。
  - 入出力モーダル内で非同期コピー処理が保留中のとき、`Escape` を押してもモーダルが閉じないこと（親側の無条件クローズによる貫通が起きないこと）。
  - コピー処理完了後（非処理中）の通常時に `Escape` を押すと、最前面の入出力モーダルのみが閉じ、背面の他オーバーレイは LIFO 順で維持されること。
  - 既存の `world-bible-core-qa-1104.test.ts` および `bible-side-exch-qa-1126.test.ts` がすべて退行なく通過すること。

### シナリオ 3: 高負荷な Linux CI 実行環境でも継続 CPU プロファイル送信検証が初回初期化遅延で空振りしない
- **前提**: `app_lgtmp_instrumentation_989_scenarios` の継続 CPU プロファイル送信検証を、初回シンボル／アンワインダ初期化に 1.5 秒超を要し得る 2 vCPU 環境で実行する。
- **期待結果**:
  - 最初のアップロードを受信次第ただちに終了する早期脱出を維持しつつ、上限待機時間を 10 秒へ確保し、CPU 負荷ループの合間にスレッド譲渡を行ってプロファイラスレッドの初期化・送信を飢餓させないこと。
  - Pyroscope `/ingest` 形式（`format=folded`・`units=nanoseconds`・`aggregationType=sum`・非空ナノ秒値）の検証が安定して通過すること。
