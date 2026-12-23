# 利用者シナリオ：3Dモデル読み込み時の記号（#）・連続空白付き材質・画像保持（Issue #808）

## 背景
作品内の素材まとめ機能（PR #740）および共有素材ライブラリ（PR #796）では、名前に記号（`#`）や連続空白・大文字拡張子を含む材質ファイル（`.mtl`）や貼り付け画像（`.png` 等）が欠落なく保持されるようになった。しかし実際の 3D 描画エンジン側（`scene3d/domain/parsers.rs`）の参照抽出は依然として以下の問題を抱えており、保持された付随ファイルを読み込めず色や質感が失われる。

1. `extract_obj_mtllibs` が行内の最初の `#` 以降を一律に切り捨てるため、`prop #2.mtl` が `prop` に欠落する。
2. `extract_mtl_map_kd_paths` が行内の最初の `#` 以降を切り捨て、さらに `parse_mtl_texture_path` が `split_whitespace().join(" ")` で連続空白を単一空白へ潰すため、`wood  #2.png` や `wood #1 #final.PNG` が見つからない。

## シナリオ手順と外部観測条件

### 1. `.obj` の `mtllib` 参照抽出（`extract_obj_mtllibs`）
- `prop #2.mtl`、`hero#1.mtl`、`UPPER #3.MTL`、`std.mtl # trailing comment` を含む `.obj` 内容を解析する。
- 期待値：`["prop #2.mtl", "hero#1.mtl", "UPPER #3.MTL", "std.mtl"]`。

### 2. `.mtl` の `map_Kd` 参照抽出（`extract_mtl_map_kd_paths`）
- 材質ごとに `map_Kd wood #1.png`、`map_Kd wood  #2.png`（連続空白）、`map_Kd -s 1 1 wood #1 #final.PNG`（2引数オプション＋複数`#`＋大文字拡張子）、`map_Kd v1.png_pack/glow #4.png # diffuse comment`、`map_Kd -o 0.5 0.5 -bm 1.0 emit.png` を含む `.mtl` 内容を解析する。
- 期待値：すべてのファイル名が `#`・連続空白・大文字拡張子・親ディレクトリごとそのまま抽出され、拡張子後の末尾コメントのみ除去される。

### 3. `parse_mtl_str_with_textures` 呼び出し連動
- `parse_mtl_str_with_textures` を呼び出し、`load_texture` へ渡される相対パスが `#` と連続空白を保持した正確な文字列であることを確認する。

### 4. 非回帰
- 既存の `scene3d` 関連シナリオが引き続き通過し、VSA 特徴境界違反（`arch-check.py`）がないこと。

## 検証方法
- Rust 結合シナリオテストを追加し、修正前にシナリオ 1〜3 が再現失敗することを確認してから修正する。
- 非 GUI の参照抽出ロジック修正であるため、証跡は前後実測比較表として Issue コメントおよび PR 本文に記録する。
