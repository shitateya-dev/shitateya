# 利用者シナリオ：セル・タイムシート作画画像の素材まとめ・リンク切れ検知・付け替え・持ち運び（Issue #823）

## 背景
アニメ作画やパーツ差し替えを行う制作者が、セル・タイムシート（`TimelineSequence.cel_timesheet`）の各層に作画画像（`layer.cells`）を登録した作品を別フォルダや別端末へ持ち運ぼうとすると、現行の `TimelineSequence::media_sources()` および `remap_media_sources()` が `cel_timesheet` を含めていないため、以下の問題が同時に起きていた。

1. `collect_project_assets` を実行しても作画画像が 1 枚もまとめ先へ複製されず、参照先も更新されない。
2. 元の作画画像を削除しても `list_missing_assets` が空のまま見逃される。
3. `relink_missing_assets` で別フォルダを指定しても作画画像の参照先が付け替えられない。
4. `.sht` 保存時の相対パス化・読込時の解決から作画画像が漏れる。

## シナリオ手順と外部観測条件

### 1. 素材まとめ（`collect_project_assets`）
- 2 層（例：`体`・`口`）と複数作画画像（例：`body_a.png`・`mouth_open.png`・`mouth_close.png`）を持つセル・タイムシートを作品へ設定・保存し、`collect_project_assets` を実行する。
- 期待値：`report.missing` が空で、まとめ先フォルダへ全作画画像が実際に複製され、タイムシート内の `layer.cells` がまとめ先の新しいパスへ更新される（修正前は 0 枚複製・旧パスのまま）。

### 2. リンク切れ検知（`list_missing_assets`）と再付け替え（`relink_missing_assets`）
- 元の作画画像を削除（または移動先フォルダへ退避）した状態で `list_missing_assets` を実行する。
- 期待値：欠落した作画画像が一覧にすべて検出される（修正前は 0 件）。
- 退避先フォルダを指定して `relink_missing_assets` を実行すると、タイムシート内の参照先が新しいパスへ更新され、再度の `list_missing_assets` が空になる。

### 3. `.sht` 持ち運び・非回帰
- 既存の `collect_assets_480_scenarios` および `cel_timesheet` 関連シナリオがすべて通過し、`arch-check.py`（VSA 境界・138 MCP ツール）も通過する。

## 検証方法
- Rust 結合シナリオテストを追加し、修正前にシナリオ 1・2 が再現失敗することを確認したうえで修正する。
- 非 GUI の素材管理・リンク管理ロジック修正であるため、証跡は前後実測比較表として Issue コメントおよび PR 本文に記録する。
