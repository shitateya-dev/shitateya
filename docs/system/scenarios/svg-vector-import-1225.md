# 利用者シナリオ: 非破壊 SVG ベクター読み込みと解像度非依存スケーリング（#1225）

## 対象範囲

- 対象:
  - 既存の画像・素材取り込みおよびレンダリング入口（`shared/image_io.rs`、メディアプローブ、共有素材ライブラリー、タイムライン静止画クリップ、Photo レイヤー描画・プレビュー・静止画書き出し PNG/JPEG/WebP/AVIF・多層 PSD 書き出し）での `.svg` / `.SVG` ネイティブ対応。
  - 同梱済み `usvg` / `resvg` / `tiny-skia` のみを用いた Pure-Rust 実装（新規クレート追加なし、MIT 互換）。
  - 厳格な SVG 入力検証・サニタイズ（サイズ上限、DTD/ENTITY・スクリプト・`foreignObject`・イベント属性・外部 URI 拒否、`usvg::Resolvers` での外部ファイル読込・再帰 SVG 展開の完全無効化、固有寸法および画素予算検査）。
  - 非破壊 SVG レイヤーのターゲット描画サイズ直接ラスタライズ（拡大・回転・反転・出力サイズ変更・縮小プレビューのすべてで中間バイリニア劣化を避ける）。
  - `.sht` プロジェクト保存・再読込後の非破壊保持（既存の `LayerKind::Image` と `source_path` による後方互換維持）。
  - `render/domain/svg_vector.rs` の純粋ドメイン公開 API（`rasterize_svg_rgba` 等）。
- 対象外:
  - 新規 MCP ツール・新規 Tauri IPC コマンド・`src/generated/bindings.ts` の変更（PR #1229 との競合を回避し、既存の `add_image_layer` / `add_media_assets` 等がそのまま `.svg` を扱える設計とする）。
  - SVG アニメーション（SMIL / CSS animation）のタイムライン再生。
  - 外部 HTTP/HTTPS 画像や外部フォントのネットワーク取得（セキュリティ上、完全拒否とする）。
  - 原本 `.svg` ファイルの自動変換や上書き（原本不改変を厳守）。

## 事前条件

- 検証は一時ディレクトリ内で完結し、既存の利用者ファイルや作品データに影響を与えないこと。
- `Cargo.toml` / `Cargo.lock` を変更せず、既存同梱の `resvg`（`usvg` / `tiny-skia`）のみでビルド・実行できること。
- macOS arm64 / Ubuntu x86_64 の双方で決定論的に安定する検証であること（フォント差異に依存しない図形 SVG を中心に検証する）。

## 一本道シナリオ

### 1. デザイナーが `.svg` ロゴを既存入口から原本不改変で取り込み、拡大・回転・色調整・書き出しできる

1. グラフィックデザイナーが、`64x64` の透過背景 `.svg` ロゴ（斜め線・円・塗り／線・`#id` 内部参照グラデーション等）および大文字拡張子 `.SVG` を用意し、Shitateya の既存素材プローブ・共有素材ライブラリー登録・Photo 画像レイヤー追加・タイムライン静止画判定へそのまま渡す。
2. メディアプローブは `kind: "image"`, `width: Some(64)`, `height: Some(64)`, `has_alpha: Some(true)`（全面不透明 SVG なら `Some(false)`）を返す。
3. 原本 `.svg` ファイルは取り込み前後・描画後・書き出し後・異常系失敗後のいずれでも 1 バイトも変更されない。
4. 共有素材ライブラリー登録およびサムネイル生成（`render_thumbnail_png`）は、プレースホルダー色カードではなく実 SVG の描画結果（透過背景・図形の色味）を返す。
5. `512x512` キャンバス上に当該 `64x64` SVG レイヤーを配置し、`scale_x = 8.0, scale_y = 8.0`（さらに回転 `33°`・反転・移動・色調調整・不透明度・ブレンドモード・角丸マスク・ドロップシャドウ）を適用する。
6. **鮮明度と透過保持の定量検証**:
   - 同一の `64x64` SVG をあらかじめ `64x64` ラスタ PNG に変換してから `scale = 8.0` で拡大した比較画像と並べ、斜め線・円弧エッジの遷移幅（10%→90% ピクセル幅）が明確に狭く、エッジ勾配の鋭さが大幅に上回ることを実画素で検証する。
   - 透過背景（α=0）が背景色をそのまま透過させ、不透明化・黒潰れ・白縁化を起こさないことを実画素で検証する。
   - 回転（例: `33°`）および非等方スケール・反転後も、エッジのシャープさと配置中心・向きが既存ラスタレイヤーのアフィン変換定義と一致する。
7. **プレビューと最終書き出しの一致**:
   - `render_retouch_rgba`（プレビュー合成）、`export_retouch_image`（PNG / JPEG / WebP / AVIF）、`export_retouch_psd`（多層 PSD の該当レイヤー画素および統合画像）のすべてが同一の非破壊 SVG 直接ラスタライズ経路で描画され、PNG と PSD 統合画像・プレビューが画素一致する（JPEG/AVIF は通常通り各形式の仕様範囲で一致）。
   - `scale` を `1.0 → 8.0 → 2.0 → 8.0` と変更しても、キャッシュ誤再利用や累積劣化が起きず、初回 `8.0` と 2 回目 `8.0` が画素一致する。
   - `export_retouch_image_with_options` で出力解像度（`scale` / `output_width` / `output_height`）を指定した際も、鮮明な出力が得られる（縮小プレビュー `max_edge` 指定時は縮小先サイズに応じて SVG を直接描画し、配置ずれを起こさない）。
   - `rasterize_svg_rgba(svg_bytes, target_w, target_h)` 単体でも、`64x64` SVG を `256x256`（4x）・`512x512`（8x）へ透過保持・アンチエイリアス鮮明描画できる。

**期待結果**: 外部ツールでの事前高解像度化なしに `.svg` をそのまま取り込み、拡大・回転・色調整・プレビュー・各種書き出し（PNG / JPEG / WebP / AVIF / PSD）のすべてでぼやけのない一貫した結果を得られる。

### 2. `.sht` 保存・再読込後も非破壊 SVG 情報が欠損せず、外部更新・欠損にも正しく反応する

1. `.svg` レイヤーを含む作品（`scale = 8.0`・色調調整・位置・回転あり）を `.sht` へ保存し、新しいアプリインスタンスで再読込する。
2. 再読込後のレイヤーは `source_path` に元の `.svg` パスを保持し、再拡大書き出し結果が保存前と画素一致する。
3. 元の `.svg` ファイルが外部で別の図形・色に更新された場合、合成フレームキャッシュおよび SVG ラスタライズキャッシュが古い結果を返さず、更新後の内容が即座に描画へ反映される。
4. 書き出し時に参照先 `.svg` ファイルが存在しない（移動・削除された）場合、プレースホルダー色カードで無言成功せず、欠損ファイルを含む明示エラーで失敗し、既存の出力ファイルを上書き・破壊しない。

**期待結果**: プロジェクトの往復保存で非破壊性が維持され、外部変更の反映漏れや欠損素材の無言通過が起きない。

### 3. 悪意ある・破損した・極端サイズの SVG を安全に拒否し、既存作品を破壊しない

以下の入力を `validate_and_sanitize_svg`・`rasterize_svg_rgba`・`decode_image_file`・`probe_media`・レイヤー合成／書き出しへ渡した際、パニックせず明示的なエラーで拒否し、既存のプロジェクト状態と既存出力ファイルを一切変更しないこと。

1. 入力サイズ上限（`4 MiB`）超過。
2. 空データ、NUL バイト混入、不正 UTF-8、破損 XML（未閉じタグ、不正構文、`<svg>` 以外のルート要素）。
3. DTD / エンティティ宣言（`<!DOCTYPE`、`<!ENTITY`、`<!ELEMENT`、`<!ATTLIST`、`<!NOTATION` — 大文字小文字混在を含む。XXE・Billion Laughs 防止）。
4. スクリプト・HTML 埋め込み要素（`<script>`、`<foreignObject>` — 大文字小文字混在・名前空間プレフィックス付きを含む）。
5. イベントハンドラ属性（`onload`、`onclick`、`onerror`、`onmouseover` 等 — 一方で `opacity`、`offset`、`xmlns`、`stroke-linejoin` 等の正当な SVG 属性は誤検知しない）。
6. 外部 URI 参照（`href` / `xlink:href` / `src` / `action` / `formaction` / `poster` / `data` における `http://`、`https://`、`file://`、`ftp://`、`//`、`javascript:`、`vbscript:`、相対ファイルパス、および数値文字参照 `&#x66;ile://` 等の難読化表現）。
7. CSS `<style>` および属性値内の `@import`、`expression(`、`javascript:`、`vbscript:`、外部 `url(...)`（`url(#internal-id)` は許可）。
8. 危険な `data:` URI（`data:image/svg+xml`、`data:text/html` — 再帰 SVG・スクリプト経路を遮断）。一方で安全なラスタ `data:image/(png|jpeg|jpg|webp|gif);base64,...` および内部フラグメント `#id` は許可する。
9. ゼロ・負・非有限・極端な寸法（`width="0"`、`height="0"`、`viewBox="0 0 0 0"`、`viewBox="0 0 -10 10"`、`width="20000"`、`height="20000"`、画素予算超過、および `rasterize_svg_rgba` の `target_w` / `target_h` が `0`・`> 16384`・画素予算超過）。
10. 二重防御の確認：`usvg::Resolvers` の `image_href.resolve_string` は常に `None` を返し、`resolve_data` は安全なラスタ形式以外（`image/svg+xml` を含む）を常に `None` とする。

**期待結果**: 悪意ある入力や異常ファイルによる情報漏洩・SSRF・メモリ枯渇・パニックを完全に防ぎ、正常な SVG 表現（図形・パス・グラデーション・内部 `#id` 参照・安全な埋め込みラスタ画像）を誤拒否しない。

## ボーイスカウト整理（初期調査結論）

- **結論**: 不要（構造変更なし）。
- **根拠**: `shared/image_io.rs`、`features/render/{domain,application,adapters}`、`features/project/adapters/media_probe.rs`、`features/asset_library/domain/mod.rs`、`features/timeline/domain/mod.rs` はすでに VSA 3 層で整理されており、新規純粋ドメインモジュール `render/domain/svg_vector.rs` の追加と既存入口への局所配線のみで完結できる。並行作業中の PR #1229 との競合を避けるためにも、`agent_bridge/domain/*` や公開契約・生成ファイルには触れず最小変更に留める。
