# 利用者シナリオ: 覆い焼き・焼き込みパネルのエラー通知警告表示の修正（Issue #1065）

## 背景と目的
写真補正の担当者が「覆い焼き・焼き込み」パネルで独自レシピ保存や共有データ取り込みを行う際、エラー通知 2 箇所（操作通知欄・共有通知欄）が未定義の CSS 変数（`--tone-red-border` / `--tone-red-bg` / `--tone-red-fg`）を参照しており、ダーク・ライト両テーマで警告の枠線・背景・文字色が適用されない不具合がある。

対象パネルのエラー通知 2 箇所を実在する警告用トークン（`--btn-danger-border` / `--btn-danger-bg` / `--btn-danger-fg`）へ修正し、リポジトリ全体（`src/`）で未定義 CSS 変数を完全ゼロにする。

## シナリオ 1: エラー通知の実在テーマ変数統一と未定義 CSS 変数ゼロ
1. `DodgeBurnPanel.tsx` の操作通知欄（`dodge-burn-workflow-notice`）と共有通知欄（`dodge-burn-share-notice`）で、未定義の `--tone-red-*` がすべて実在する `--btn-danger-*` へ置換されている。
2. `DodgeBurnPanel.tsx` 全体で参照する CSS 変数がすべて `src/styles/theme.css` に定義済みであり、未定義 CSS 変数が 0 件である。
3. 既存の `dodge-burn-presets-980.test.ts`・`photo-dodge-burn-397.test.ts`・`photo-retouch-panels-qa-806.test.ts`・`ux-v23-polish-641.test.ts` の契約を一切壊さない。

## シナリオ 2: 実ブラウザ 4 面での変更前後エラー通知視認性確認
1. 変更前（`origin/main`）と変更後それぞれで、実ブラウザ（`1920×1080` / `1366×768` × ダーク / ライト）の「覆い焼き・焼き込み」パネルを開く。
2. レシピ名未入力での保存エラー通知（`dodge-burn-workflow-notice`）と不正 JSON 取り込みエラー通知（`dodge-burn-share-notice`）を実際に発生させる。
3. 変更前はエラー通知の背景色・枠線色・文字色が警告色に描画されないこと、変更後はダーク・ライト両テーマで明確な警告背景・枠線・文字色（`--btn-danger-*` 算出色）で描画されることを実画面と計測値で確認する。
4. 横はみ出し 0・文字切れ 0・コンソールエラー 0・未処理例外 0 を確認する。
5. 変更前 2 枚＋変更後 4 枚（計 6 枚）の注釈付き実画面スクリーンショットを PR 本文へ添付し、HTTP 200 を確認する。

## 対象外（非接触）
- 他のパネル、共通テーマ定義（`src/styles/theme.css`）、Rust 側（Cargo 非実行）、バージョン番号、MCP 140 ツール定義。
