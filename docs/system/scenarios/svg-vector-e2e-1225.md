# 利用者シナリオ: 非破壊 SVG ベクター読み込み・拡大合成・書き出し E2E ＆ UI 明示表示（#1225 Part 2）

## 対象範囲

- 対象:
  - デスクトップアプリ（Tauri ファイル選択ダイアログ）およびブラウザ版ファイル入力（`<input type="file" accept=...>`）からの `.svg` / `.SVG` 取り込み受理と、破損／悪意ある `.svg` 選択時の安全拒否・日本語エラー案内（`addImageViaDialog` およびブラウザ版 `addImageFromFile` の双方で `addMediaAssets` 失敗時にレイヤー追加とブラウザ画像キャッシュ登録を中断し、既存プロジェクト状態を維持すること）。
  - レイヤーパネルおよびメディアプール上での `.svg` / `.SVG` ベクター素材の明示表示（テーマ CSS 変数準拠の「SVG」バッジ、`title` による非破壊再ラスタライズ案内、レイヤー検索キーワード `svg` / `ベクター` / `vector` 対応）。
  - タイムライン静止画判定の `.svg` 配色整合（`MultiTrackTimeline` の静止画拡張子一覧へ `svg` を追加）。
  - エラー診断での `.svg` パス認識と分類整合（`photoErrorDiagnostics` の画像パス正規表現へ `svg` を追加し、SVG 破損・欠損・検証拒否エラーを `corrupt_or_missing_asset` として明確に分類・対処案内すること）。
  - CLI および stdio MCP 経由での `.svg` / `.SVG` 往復 E2E 検証（既存の 9 ツール `create_project` / `add_media_assets` / `add_layer` / `set_layer_transform` / `apply_adjustment` / `export_image`（PNG / JPEG / WebP / AVIF） / `export_psd` / `inspect_project` / `preflight_project`）：
    - 拡大配置（`64x64` SVG を `800x800` 等へ 12.5 倍拡大配置）・回転（`33°` 等）・色調整後の書き出し鮮明さ定量検証（低解像度ラスタ引き伸ばし比較でエッジ遷移幅が明確に狭いこと）。
    - `.sht` 保存・再読込後の非破壊 `source_path` 保持と再書き出し一致。
    - 破損・悪意ある SVG（`<script>`、`<!ENTITY`、外部 URI / `data:` URI、拡張子偽装、サイズ上限 `4 MiB` 超過、`.svgz`、破損 XML）の安全拒否、および取り込み済み正常 `.svg` の外部破損上書き後の再書き出し拒否と、既存 `.sht`／既存出力ファイルの不破壊。
- 対象外:
  - 新規クレートの追加（`Cargo.toml` / `Cargo.lock` 変更なし）。
  - 新規 MCP ツール・新規 Tauri IPC コマンド・`src/generated/bindings.ts` の変更（既存ツール・コマンド総数を維持する）。
  - 並行作業中の PR と競合する画面・モジュール（`src/features/photo/PhotoViewport.tsx`、`src/features/inspector/PhotoInspector.tsx`、`src/features/scene3d/`、`src/features/audio/`、`src/features/timeline/Subtitle*`、`crates/shitateya-core/src/features/render/domain/content_aware_fill.rs`、`crates/shitateya-core/src/features/timeline/domain/optical_flow.rs`）。
  - 既存 Part 1（PR #1233）で完了済みの純 Rust コア SVG 検証・再ラスタライズ仕様の再実装。

## 事前条件

- 検証はすべて一時ディレクトリまたはインメモリ環境で完結し、既存の利用者ファイルや作品データを変更しないこと。
- Part 1（PR #1233）が `main` にマージ済みであり、既存同梱の `usvg` / `resvg` / `tiny-skia` で動作すること。
- macOS arm64 / Ubuntu x86_64 の双方で決定論的に再現すること（フォント差異に依存しない図形 SVG を使用）。

## 一本道シナリオ

### 1. デザイナーがデスクトップ／ブラウザ画面から `.svg` ロゴを取り込み、ベクターレイヤーとして識別・管理できる

1. グラフィックデザイナーが Shitateya のトップバー「画像追加」またはメディアプール「追加」を開く。
2. Tauri ファイル選択ダイアログ（`addImageViaDialog` / `addMediaAssetsViaDialog`）の拡張子フィルタおよびブラウザ `<input type="file">` の `accept` 属性（`TopBar` は `image/svg+xml,.svg`、`MediaPool` は `.svg` を明示）に `.svg` が含まれており、事前変換なしにクライアント支給の `brand-logo.svg` および大文字拡張子 `BRAND-MARK.SVG` を選択できる。
3. 取り込み成功後、メディアプールの該当アイテムとレイヤーパネルの該当レイヤー行の双方に、テーマ CSS 変数に準拠した「SVG」ベクターバッジ（`data-testid="media-svg-badge-<id>"` / `data-layer-svg-badge="<id>"`）と非破壊再ラスタライズを示すツールチップが表示される（`.svg` と大文字 `.SVG` の双方で表示される）。
4. `.svg`・`.SVG`・通常ラスタ画像（`.png`）・`.svgz` を混在させた状態で、`.png` や `.svgz` のレイヤー／素材には「SVG」ベクターバッジが表示されない。
5. 上記の混在状態でレイヤーパネルの検索欄へ `SVG`、`ベクター`、`vector` のいずれかを入力すると、`.svg` と `.SVG` のベクターレイヤーだけが残り、`.png` および `.svgz` は除外される。
6. デザイナーが破損または悪意ある `.svg`（例: 不正 XML や `<script>` 混入）をデスクトップ `addImageViaDialog` またはブラウザ版 `addImageFromFile` で選択し、`addMediaAssets` が拒否エラーを返した場合：
   - エラーを握りつぶさず `addLayer` 呼び出しを中断する。
   - `registerBrowserImage` によるブラウザ画像キャッシュ登録も行わない（残骸なし）。
   - 分かりやすい日本語エラー案内が画面状態（`lastError` / `statusMessage`）に残る。
   - 既存プロジェクトのレイヤー数・メディア数・既存 `sourcePath` が一切変化しない。
7. デザイナーが `.svg` の読み込み／書き出しでエラーを受けた際（`code === "invalid_input"` やコードなしを含む破損・検証拒否・欠損エラー）、`photoErrorDiagnostics` が `.svg` ファイルパスを正しく抽出し、`corrupt_or_missing_asset` カテゴリとして利用者向けの対処案内を返す。
8. デザイナーがタイムライン上へ `.svg` 静止画クリップを配置すると、既存の静止画クリップ（`.png` 等）と同じ写真トラック配色で表示される。

**期待結果**: デスクトップ・ブラウザ双方の通常入口から `.svg` / `.SVG` を直接選択・識別・検索でき、破損 SVG 選択時にも無言で壊れたレイヤーが追加されず明確なエラー案内が返る。

### 2. AI エージェントと自動化担当者が CLI / MCP 往復で `.svg` を 12.5 倍拡大合成・回転・色調整・書き出しし、鮮明さを定量確認できる

1. CLI（`shitateya cli init` / `apply` / `export-image` / `export-psd` / `inspect`）および stdio MCP（`create_project` / `add_media_assets` / `add_layer` / `set_layer_transform` / `apply_adjustment` / `export_image` / `export_psd` / `inspect_project` / `preflight_project`）を使い、`64x64` の透過背景 `.svg` ロゴ（円・斜め線・内部 `#id` グラデーション）を `800x800` キャンバスへ取り込む。
2. `add_media_assets` が返す素材メタデータで `kind: "image"`, `width: 64`, `height: 64` を確認し、`preflight_project` がエラー 0 件・SVG 起因の誤警告なしで正常通過し、`.svg` 原本が 1 バイトも改変されないことを確認する。
3. 当該 `.svg` レイヤーを `scale_x: 12.5, scale_y: 12.5` に拡大し、さらに回転（例: `rotation_deg: 33`）および色調整（明度・彩度・露出等）を適用したケースも含めて PNG・JPEG・WebP・AVIF・PSD へ書き出す。
4. 定量・品質検証：
   - 同じ `64x64` SVG をあらかじめ `64x64` PNG にラスタライズして `12.5` 倍に拡大書き出しした比較画像と比べ、円弧左エッジの水平遷移幅（10%→90% α ピクセル幅）が `svg_transition < raster_transition * 0.55` かつ `svg_transition <= 2.5` px と明確に狭いこと。
   - 透過背景（ロゴ外側の四隅画素）が `α == 0` を保持し、黒潰れ・白縁化がないこと。
   - 色調整適用前後で SVG 図形領域の画素が実際に変化していること。
   - JPEG・WebP・AVIF 出力がいずれも非空・`800x800` であり、ラスタ拡大版より高いエッジ勾配（シャープさ）を持つこと。
   - PNG 出力と PSD 統合画像（`800x800`）が一致（最大画素差分 `<= 1`）すること。
5. プロジェクト `.sht` を再読込（別セッション `inspect`）しても `source_path` が元の `.svg` を保持し、再書き出し結果が一致（PNG 画素完全一致）することを確認する。
6. 大文字拡張子 `.SVG` も同じ経路で `kind: "image"`, `width: 64`, `height: 64` かつ鮮明な拡大書き出しで正常処理できることを確認する。

**期待結果**: CLI・MCP いずれの既存入口からでも `.svg` / `.SVG` の取り込み・`preflight_project` 通過・12.5 倍拡大配置・回転・色調整・全形式書き出し・再読込が一貫して鮮明に完結する。

### 3. CLI / MCP へ破損・悪意ある `.svg` を渡した際に安全に拒否され、既存作品と既存出力を破壊しない

1. 有効な `.svg` レイヤーを含む作品 `.sht` と、既存の `output.png` および `output.psd` を用意し、事前に各ファイルの SHA-256 と `inspect_project` 上のメディアプール／レイヤー一覧を記録した状態で、以下を CLI / MCP の `add_media_assets` へ渡す：
   - `<script>` 要素を含む `.svg`
   - `<!ENTITY`（XXE / Billion Laughs）宣言を含む `.svg`
   - 外部 URI（`https://example.com/a.png`）や `data:` URI を参照する `.svg`
   - 拡張子偽装（PNG バイトに `.svg` 拡張子、および `<svg>` 本文に `.png` 拡張子）
   - サイズ上限 `4 MiB` を超える `.svg`
   - gzip 圧縮データ（`.svgz` 相当マジックバイト）
   - 破損 XML（未閉じタグ）
2. さらに、取り込み済みの正常 `.svg` ファイルを外部で破損／`<script>` 混入内容へ上書きした状態で、既存 `output.png` と**同一パス**を出力先にした `export_image`、および既存 `output.psd` と**同一パス**を出力先にした `export_psd` を実行する。
3. すべてのケースで異常終了（パニック）せず、非ゼロ終了ステータス（CLI）または `isError: true`（MCP）で失敗し、エラーメッセージに SVG 検証・セキュリティ拒否・構文／サイズ／圧縮／拡張子偽装の明確な理由が含まれる（CLI 引数エラー等の無関係な失敗ではないこと）。
4. 失敗後も以下がすべて不変であることを検証する：
   - 既存 `.sht` ファイルのバイト列（SHA-256）および `inspect_project` 上のメディアプール・レイヤー一覧。
   - 既存 `output.png` および `output.psd` のバイト列（SHA-256）。
   - 出力ディレクトリに一時ファイル（`.tmp` 等）が残らないこと。

**期待結果**: 不正・悪意ある SVG が取り込み入口と書き出し入口（PNG / PSD）の双方で明確な理由付きで拒否され、既存作品・既存出力・作業ディレクトリが一切損なわれない。

## ボーイスカウト整理（初期調査結論）

- **結論**: 不要（構造変更なし）。
- **根拠**: 既存の `src/app/useStudioState.ts`、`src/features/layers/LayersPanel.tsx`、`src/features/timeline/MediaPool.tsx`、`src/features/timeline/MultiTrackTimeline.tsx`、`src/features/photo/photoErrorDiagnostics.ts`、`src-tauri/src/headless/` は機能単位で整理されており、SVG 判定の小関数追加と既存拡張子フィルタ・バッジ・エラー伝播・診断分類の局所改修、および CLI/MCP・React 19 実 DOM シナリオテスト追加のみで完結できる。並行 PR 競合対象には触れない。
