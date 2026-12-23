# 利用者シナリオ: 非破壊 SVG ベクター読み込みと解像度非依存スケーリング（#1225）

## 対象範囲

- 対象:
  - 既存の画像・素材取り込みおよびレンダリング入口（`shared/image_io.rs`、メディアプローブ、共有素材ライブラリー登録・サムネイル生成、タイムライン静止画拡張子判定、Photo レイヤー描画・プレビュー・`max_edge` 縮小プレビュー・スポイトキャッシュ・静止画書き出し PNG/JPEG/WebP/AVIF・多層 PSD 書き出し）での `.svg` / `.SVG` ネイティブ対応。
  - 同梱済み `usvg` / `resvg` / `tiny-skia` のみを用いた Pure-Rust 実装（新規クレート追加なし、MIT 互換）。
  - 厳格な SVG 入力検証・サニタイズ（サイズ上限 `4 MiB`、`.svgz` 拒否、拡張子偽装拒否、`<?xml-stylesheet?>`・DTD/ENTITY・スクリプト・`foreignObject`・`<image>`/`<feImage>`・`on*` 属性・外部/難読化 URI・`data:` URI 全拒否、`<use>` 指数展開および XML ネスト深さ制限、`usvg::Resolvers` での外部ファイル読込および `resolve_data` の完全無効化、固有寸法 `1..=16_384`・画素予算 `64M px` 検査）。
  - Photo Retouch パイプライン（`render_retouch_rgba` / `render_retouch_preview` / `render_retouch_preview_bounded` / `export_retouch_image` / `export_retouch_image_with_options` / `export_retouch_psd`）における、非破壊 SVG レイヤーのターゲット解像度・アフィン変換直接ラスタライズ（拡大・回転・反転・出力解像度変更・縮小プレビューのすべてで中間バイリニア劣化を避ける）。
  - `.sht` プロジェクト保存・再読込後の非破壊保持（既存の `LayerKind::Image` と `source_path` による後方互換維持）。
  - `render/domain/svg_vector.rs` の純粋ドメイン公開 API（`validate_and_sanitize_svg`、`probe_svg_bytes`、`rasterize_svg_rgba`、`rasterize_svg_placement_rgba` 等）。
- 対象外:
  - 新規 MCP ツール・新規 Tauri IPC コマンド・`src/generated/bindings.ts` の変更（PR #1229 との競合を回避し、既存の `add_image_layer` / `add_media_assets` 等がそのまま `.svg` を扱える設計とする）。
  - 埋め込みラスタ画像 `<image>` / `data:image/*` の描画（同梱 `resvg` は `default-features = false` で `raster-images` が無効であり、`Cargo.toml` を変更しない前提の下では無言消失を防ぐため明示エラーで拒否する）。
  - タイムライン静止画クリップ描画および旧 `evaluate_scene` / `evaluate_pro_scene` 経路でのターゲット倍率別直接再ラスタライズ（これらは既存互換の `decode_image_file` 固有サイズ読込で `.svg` を安全に開く範囲に留め、非破壊ベクター再描画は Photo Retouch 経路およびサムネイル生成・`rasterize_svg_rgba` API を対象とする）。
  - SVG アニメーション（SMIL / CSS animation）のタイムライン再生。
  - 外部 HTTP/HTTPS 画像や外部フォントのネットワーク取得（セキュリティ上、完全拒否とする）。
  - 原本 `.svg` ファイルの自動変換や上書き（原本不改変を厳守）。

## 事前条件

- 検証は一時ディレクトリ内で完結し、既存の利用者ファイルや作品データに影響を与えないこと。
- `Cargo.toml` / `Cargo.lock` を変更せず、既存同梱の `resvg`（`usvg` / `tiny-skia`）のみでビルド・実行できること。
- macOS arm64 / Ubuntu x86_64 の双方で決定論的に安定する検証であること（フォント差異に依存しない図形 SVG を中心に検証する）。

## 一本道シナリオ

### 1. デザイナーが `.svg` ロゴを既存入口から原本不改変で取り込み、拡大・回転・色調整・書き出しできる

1. グラフィックデザイナーが、`64x64` の透過背景 `.svg` ロゴ（斜め線・円・塗り／線・`#id` 内部参照グラデーション等、UTF-8 BOM 付きケースも含む）および大文字拡張子 `.SVG` を用意し、Shitateya の既存素材プローブ・共有素材ライブラリー登録・Photo 画像レイヤー追加・タイムライン静止画判定へそのまま渡す。
2. メディアプローブは `kind: "image"`, `width: Some(64)`, `height: Some(64)`, `has_alpha: Some(true)`（全面不透明 SVG なら `Some(false)`）を返す。
3. 原本 `.svg` ファイルは取り込み前後・描画後・書き出し後・異常系失敗後のいずれでも 1 バイトも変更されない。
4. 共有素材ライブラリー登録およびサムネイル生成（`render_thumbnail_png` / ライブラリー `256x256` サムネイル）は、プレースホルダー色カードではなく実 SVG の描画結果（透過背景・図形の色味）を返し、`64x64` SVG の `256x256` サムネイルが `64x64` ラスタ拡大よりも鮮明に描画される。
5. `512x512` キャンバス上に当該 `64x64` SVG レイヤーを配置し、`scale_x = 8.0, scale_y = 8.0`（さらに回転 `33°`・反転・移動・色調調整・不透明度・ブレンドモード・角丸マスク・ドロップシャドウ）を適用する。
6. **鮮明度・透過保持・半透明色味・高倍率の定量検証**:
   - 同一の `64x64` SVG をあらかじめ `64x64` ラスタ PNG に変換してから `scale = 8.0` で拡大した比較画像と並べ、斜め線・円弧エッジの遷移幅（10%→90% ピクセル幅）が明確に狭く、エッジ勾配の鋭さが大幅に上回ることを実画素で検証する。
   - 透過背景（α=0）が背景色をそのまま透過させ、不透明化・黒潰れ・白縁化を起こさないことを実画素で検証する。
   - 半透明エッジおよび半透明塗り（`0 < α < 255`、例: 赤 `fill="#ff0000" fill-opacity="0.5"`）で、`tiny-skia` のプリマルチプライ値から `demultiply()` した結果に暗色縁・二重プリマルチプライによる黒化が発生せず、期待色（誤差 ±2 以内）になることを実画素で検証する。
   - 回転（例: `33°`）・非等方スケール・反転後も、エッジのシャープさと配置中心・向きが既存ラスタレイヤーのアフィン変換定義と一致し、角丸マスク（`RoundedMask`）は固有寸法（`64x64`）と元 `transform` を基準として破綻なく適用される。
   - 出力キャンバスを超える高倍率（例: `scale = 20.0` で `512x512` キャンバスへ配置）でも、`64 * 20` 等の過大な中間バッファを確保せずキャンバスサイズ上で直接描画し、OOM や画素予算エラーを起こさず鮮明に仕上がる。
7. **プレビュー・縮小プレビュー・最終書き出し・出力解像度変更の一致**:
   - `render_retouch_rgba`（プレビュー合成）、`export_retouch_image`（PNG / JPEG / WebP / AVIF）、`export_retouch_psd`（多層 PSD の該当レイヤー画素および統合画像）のすべてが同一の非破壊 SVG 直接ラスタライズ経路で描画され、PNG と PSD 統合画像・プレビューが画素一致する（JPEG/AVIF は各形式の仕様範囲で一致）。
   - `render_retouch_preview_bounded`（`max_edge` 縮小プレビュー）では、SVG レイヤーの配置中心・スケール・角丸マスクを縮小先サイズへ比例変換して直接ラスタライズし、フル解像度プレビューの縮小版と配置中心・エッジ位置が一致する。
   - `scale` を `1.0 → 8.0 → 2.0 → 8.0` と変更しても、キャッシュ誤再利用や累積劣化が起きず、初回 `8.0` と 2 回目 `8.0` が画素一致する。
   - `export_retouch_image_with_options` で出力解像度（例: `64x64` キャンバスに対し `scale = 8.0` または `output_width = 512`）を指定した際、SVG を含むシーンは最終出力解像度へスケールしたリクエストで直接再ラスタライズしてから書き出し、低解像度ラスタの Lanczos 拡大より鋭いエッジ遷移幅が得られる。
   - `rasterize_svg_rgba(svg_bytes, target_w, target_h)` 単体でも、`64x64` SVG を `256x256`（4x）・`512x512`（8x）へ透過保持・アンチエイリアス鮮明描画できる。

**期待結果**: 外部ツールでの事前高解像度化なしに `.svg` をそのまま取り込み、拡大・回転・角丸マスク・色調整・縮小プレビュー・出力解像度変更・各種書き出し（PNG / JPEG / WebP / AVIF / PSD）のすべてでぼやけや暗色縁のない一貫した結果を得られる。

### 2. `.sht` 保存・再読込後も非破壊 SVG 情報が欠損せず、外部更新・欠損にも正しく反応する

1. `.svg` レイヤーを含む作品（`scale = 8.0`・色調調整・位置・回転あり）を `.sht` へ保存し、新しいアプリインスタンスで再読込する。
2. 再読込後のレイヤーは `source_path` に元の `.svg` パスを保持し、再拡大書き出し結果が保存前と画素一致する。
3. 元の `.svg` ファイルが外部で**同一バイト長**（例: `fill="#ff0000"` → `fill="#0000ff"`）のまま高速上書き更新された場合でも、SVG 内容ハッシュ検証および `composite_cache` の SVG 内容指紋によって古い結果が返らず、スポイト（`sample_retouch_pixel`）・プレビュー・再書き出しのすべてで更新後の画素が即座に反映される。
4. 書き出し時に表示中の参照先 `.svg` ファイルが存在しない（移動・削除された）場合、プレースホルダー色カードで無言成功せず、欠損ファイルを含む明示エラーで失敗し、既存の出力ファイルを上書き・破壊しない（非表示レイヤーの欠損は既存 PSD 書き出し仕様どおり許容する）。

**期待結果**: プロジェクトの往復保存で非破壊性が維持され、同一バイト長の外部更新の反映漏れや表示中欠損素材の無言通過が起きない。

### 3. 悪意ある・破損した・極端サイズの SVG を安全に拒否し、既存作品を破壊しない

以下の入力を `validate_and_sanitize_svg`・`rasterize_svg_rgba`・`decode_image_file`・`probe_media`・共有素材ライブラリー登録（不正 `.svg` を保存先に残さず明示エラー拒否）・レイヤー合成／書き出しへ渡した際、パニックせず明示的なエラーで拒否し、既存のプロジェクト状態と既存出力ファイルを一切変更しないこと。

1. 入力サイズ上限（`4 MiB`）超過、および `.svgz` / gzip 圧縮データ（先頭マジック `0x1f 0x8b`）。
2. 空データ、NUL バイト混入、不正 UTF-8、破損 XML（未閉じタグ、不正構文、`<svg>` 以外のルート要素）。
3. 拡張子偽装（`.svg` に PNG バイトを入れたファイル、および `.png` 等非 SVG 拡張子に `<svg>` 本文を入れたファイル — `.avif` と同様に拡張子と内容の不一致を明示エラーで拒否）。
4. 処理命令 `<?xml-stylesheet ...?>`、および DTD / エンティティ宣言（`<!DOCTYPE`、`<!ENTITY`、`<!ELEMENT`、`<!ATTLIST`、`<!NOTATION` — 大文字小文字混在を含む。XXE・Billion Laughs 防止）。
5. スクリプト・埋め込み要素（`<script>`、`<foreignObject>`、`<image>`、`<feImage>` — 大文字小文字混在・名前空間プレフィックス付きを含む）。
6. イベントハンドラ属性（`onload`、`onclick`、`onerror`、`onmouseover` 等 — 一方で `opacity`、`offset`、`xmlns`、`stroke-linejoin` 等の正当な SVG 属性は誤検知しない）。
7. 外部・危険 URI 参照（`<a>`・`<set>`・`<animate>`・`<use>` 等あらゆる要素における、ローカル名が `href` / `src` / `action` / `formaction` / `poster` / `data` の属性——`xlink:href` や任意名前空間エイリアス `ns:href` を含む——で `#id` 内部フラグメント以外の値すべて。`http://`、`https://`、`file://`、`ftp://`、`//`、`javascript:`、`vbscript:`、相対パス、スキーム内制御文字／空白 `java\tscript:` / `file\n://`、数値文字参照難読化 `&#x66;ile://`、および **`data:` URI 全般**（`data:image/svg+xml`、`data:text/plain`、`data:;base64,...`、大文字、`;charset=` 付き、`data:image/png` 等を含む）を拒否）。
8. CSS `<style>` および `style="..."` 属性値内の `@import`、`expression(`、`javascript:`、`vbscript:`、外部 `url(...)`（CSS コメント `u/*x*/rl(...)`・バックスラッシュエスケープ `@\69mport`・XML 文字参照 `&#x75;rl(...)` を復号／除去した上で検査。正当な `url(#internal-id)` は許可）。
9. DTD なしの `<use>` 入れ子指数展開爆弾（`<use>` 要素総数およびネスト参照深さ・展開回数に上限を設け拒否）と XML ネスト深さ超過（`max_depth` を安全な上限 `64` に制限）。
10. ゼロ・負・非有限・極端な寸法（`width="0"`、`height="0"`、`viewBox="0 0 0 0"`、`viewBox="0 -10 10 10"`、`viewBox="0 0 1e30 1e30"`、`width="20000"`、`width="500in"` 等の物理単位換算後超過、`width`/`height`/`viewBox` 全欠落、画素予算 `MAX_SVG_PIXELS = 64 * 1024 * 1024` 超過、および `rasterize_svg_rgba` の `target_w` / `target_h` が `0`・`> 16384`・画素予算超過）。
11. 二重防御の確認：`usvg::Resolvers` の `image_href.resolve_string` と `image_href.resolve_data` は**常に `None`** を返し、仮に前段をすり抜ける入力があってもローカルファイル読込・再帰 SVG 展開・無言消失を発生させない。

**期待結果**: 悪意ある入力や異常ファイルによる情報漏洩・SSRF・メモリ／CPU 枯渇・拡張子偽装・埋め込み画像の無言消失・パニックを完全に防ぎ、正常な SVG 表現（図形・パス・グラデーション・内部 `#id` 参照・`<use>` の妥当な再利用）を誤拒否しない。

## ボーイスカウト整理（初期調査結論）

- **結論**: 不要（構造変更なし）。
- **根拠**: `shared/image_io.rs`、`features/render/{domain,application,adapters}`、`features/project/adapters/media_probe.rs`、`features/asset_library/{domain,adapters}`、`features/timeline/domain/mod.rs` はすでに VSA 3 層で整理されており、新規純粋ドメインモジュール `render/domain/svg_vector.rs` の追加と既存入口への局所配線のみで完結できる。並行作業中の PR #1229 との競合を避けるためにも、`agent_bridge/domain/*` や公開契約・生成ファイルには触れず最小変更に留める。
