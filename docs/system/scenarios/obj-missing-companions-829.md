# 利用者シナリオ：OBJ 3Dモデルの材質ファイル・貼り付け画像リンク切れ検知（Issue #829）

## 背景
3D モデルを作品へ取り込んだ制作者が、納品や持ち運びの前にリンク切れ確認（`list_missing_assets`）を実行する際、現行の `AssetLinkFlows::missing_assets()` は `.gltf` の外部バッファ・画像のみを検査しており、`.obj` 形式の付随ファイル（`.mtl` および `.mtl` 内から参照されるテクスチャ画像）を一切検査していない。

そのため、`.obj` 本体さえ残っていれば `.mtl` やテクスチャ画像が削除・欠落していてもリンク切れ一覧が空のまま見逃される。

## シナリオ手順と外部観測条件

### 1. `.mtl` 欠落の検知
- `scene.obj`（`mtllib missing.mtl` を参照）のみが存在し、`missing.mtl` が存在しない作品に対して `list_missing_assets` を実行する。
- 期待値：欠落した `missing.mtl` のパスが一覧に検出される（修正前は 0 件）。

### 2. テクスチャ画像欠落の検知（`.mtl` 基準／`.obj` 基準の双方不在）
- `scene2.obj` と `mat.mtl` が存在し、`mat.mtl` が `textures/albedo.png`（どちらの基準にも存在しない）と `obj_side.png`（`.obj` 基準には存在）を参照する作品に対して `list_missing_assets` を実行する。
- 期待値：`textures/albedo.png` のみが欠落として検出され、`obj_side.png` は誤検知されない（修正前は 0 件）。

### 3. 全付随ファイル揃い・非回帰
- `.obj`・`.mtl`・テクスチャがすべて揃った作品ではリンク切れが 0 件である。
- 既存の `collect_assets_480_scenarios` および `asset_links_hash_filenames_739_scenarios` が引き続き通過し、`arch-check.py`（VSA 境界・138 MCP ツール）も通過する。

## 検証方法
- Rust 結合シナリオテストを追加し、修正前にシナリオ 1・2 が再現失敗することを確認したうえで修正する。
- 非 GUI のリンク切れ検知ロジック修正であるため、証跡は前後実測比較表として Issue コメントおよび PR 本文に記録する。
