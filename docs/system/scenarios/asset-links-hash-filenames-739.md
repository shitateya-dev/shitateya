# 記号（#）を含む3D材質・テクスチャ参照の収集シナリオ（Issue #739）

## 背景・目的

3D制作者が外部ツールで作成した `.obj` モデルをプロジェクト一式へまとめて別環境へ受け渡す際、材質定義ファイル（`.mtl`）や貼り付け画像ファイルの名前に `#` が含まれていても、通常の注釈行・末尾コメントと正しく区別し、欠落なく収集・複製できることを確認する。

## 前提条件

- 一時ディレクトリ配下に、以下の `.obj` / `.mtl` / テクスチャ画像を配置する。
  - 3Dモデル：`scene.obj`
    - `mtllib prop #2.mtl`（空白＋`#` 付きファイル名）
    - `mtllib hero#1.mtl # primary material`（空白なし `#` ＋ 末尾コメント）
    - `# mtllib ignored.mtl`（先頭コメント行）
    - `mtllib std.mtl`（通常ファイル名）
  - 材質ファイル `prop #2.mtl`：
    - `map_Kd textures/wood #1.png`（空白＋`#` 付きテクスチャ）
    - `map_Ka -s 1 1 1 textures/wood  #2.png # ambient`（オプション＋連続空白＋`#` ＋ 末尾コメント）
    - `map_Bump textures/brick#3.png # bump map`（空白なし `#` ＋ 末尾コメント）
    - `# map_Kd ignored.png`（先頭コメント行）
    - `map_Ks textures/metal.png # specular note`（通常ファイル名＋末尾コメント）
  - 実在する `.mtl` と各 `.png` をそれぞれ対応パスへ配置する。

## 検証手順

### 1. 参照抽出の境界検証（`.obj` / `.mtl`）

1. `extract_obj_mtllib_uris` を `scene.obj` のバイト列に対して呼び出す。
   - 期待結果：`["prop #2.mtl", "hero#1.mtl", "std.mtl"]` が返り、`ignored.mtl` は含まれず、末尾コメントも混入しないこと。
2. `extract_mtl_texture_uris` を `prop #2.mtl` のバイト列に対して呼び出す。
   - 期待結果：`["textures/wood #1.png", "textures/wood  #2.png", "textures/brick#3.png", "textures/metal.png"]` が返り、`ignored.png` は含まれず、末尾コメントも混入せず、連続空白も維持されること。

### 2. プロジェクト素材収集（`collect_assets`）のエンドツーエンド検証

1. `scene.obj` をタイムラインの 3D クリップとして登録したプロジェクトを作成する。
2. プロジェクト素材収集を実行し、収集先フォルダ配下に `.obj` とその関連ファイルが複製されることを確認する。
3. 収集先フォルダに `prop #2.mtl`・`hero#1.mtl`・`std.mtl` および `textures/wood #1.png`・`textures/wood  #2.png`・`textures/brick#3.png`・`textures/metal.png` がすべて実在することを確認する。
4. `ignored.mtl`・`ignored.png` が収集されないことを確認する。

### 3. 安全性・通常動作の回帰確認

1. 既存の `../` パストラバーサル拒否、絶対パス拒否、`data:` URI 拒否がこれまでどおり維持されること。
2. 既存の素材収集・プロジェクト整合性シナリオテストがすべて通過すること。

## 受け入れ基準

| 項目 | 期待結果 |
| --- | --- |
| 空白＋`#`・空白なし `#` を含む `.mtl` 参照 | 切り捨てられず完全なファイル名で抽出・複製される |
| オプション付き・連続空白＋`#` を含むテクスチャ参照 | 切り捨てられず完全なファイル名で抽出・複製される |
| 先頭 `#` 注釈行・拡張子後の ` # コメント` | 注釈として除外され、ファイル名へ混入しない |
| 通常ファイル名・安全性検証 | 既存動作と完全一致（回帰全 PASS） |
