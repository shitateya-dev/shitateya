# 利用者シナリオ：写真修復（NLM 輝度・色差ノイズ除去・かすみ除去・明瞭度・輪郭強調）の E2E 接続（Issue #1315）

## 目的と対象利用者

- **写真編集・レタッチ担当者**: 暗所撮影でざらついた写真や、逆光・霧で白っぽくかすんだ素材画像（PNG / JPEG / WebP / AVIF）に対し、コマンドラインから 6 種の用途別プリセットまたは各パラメータを手動指定して一括修復し、修復済み画像ファイルと前後改善指標（ノイズ低減量・鮮明度変化・かすみ除去コントラスト改善量・透過画素数等）を受け取りたい。
- **AI エージェント・自動バッチ処理担当者**: MCP ツール（`shitateya_restore_photo`）経由で段階的発見（`search_tools` → `describe_tool` → `call_tool`）または直接呼び出しにより、同一の純 Rust 修復エンジンを実行して修復画像と定量レポートを取得したい。破損・欠損・パストラバーサル・シンボリックリンク・上限超過・不正パラメータに対して既存ファイルを破壊せず、一時残骸も残さずに確実に拒否されることを機械検証したい。
- **デスクトップアプリ利用者（フロントエンド呼び出し元）**: Tauri IPC コマンド（`shitateya_restore_photo`）と自動生成型定義（`src/generated/bindings.ts`）を通じ、CLI・MCP と完全同一の検証契約・処理結果・定量レポートを受け取りたい。

## 対象範囲と非対象範囲

- **対象**:
  - `crates/shitateya-core/src/app/photo_restoration_bridge.rs` および `crates/shitateya-core/src/app/mod.rs`（実画像 PNG / JPEG / WebP / AVIF 入出力・安全性検証・前後実測レポート・原子的書き出しブリッジ）
  - 既存の純 Rust MIT エンジン（`crates/shitateya-core/src/features/render/domain/photo_restoration.rs` の `restore_photo_rgba`）への接続
  - `crates/shitateya-core/src/features/agent_bridge/domain/catalog_discovery.rs`・`mod.rs`（`shitateya_restore_photo` を `photo` カテゴリへ追加し、カタログ `146 -> 147`・フル公開 `149 -> 150` へ同期）
  - `src-tauri/src/contracts/photo_restoration.rs`・`mod.rs`、`src-tauri/src/commands/photo.rs`、`src-tauri/src/headless/`（CLI サブコマンド `photo-restore` および MCP ツール `shitateya_restore_photo`）、`src-tauri/src/lib.rs`、`src-tauri/src/main.rs`
  - `src/generated/bindings.ts`（`tauri-specta` による自動再生成）
  - `docs/agent-guide.md`・`README.md`・全既存 MCP ツール件数アサーションテスト（`146 -> 147`、`149 -> 150`）
  - E2E シナリオテスト `src-tauri/tests/photo_restoration_e2e_1315_scenarios.rs`
- **非対象（並行 PR との非接触境界）**:
  - `crates/shitateya-core/src/features/render/domain/mod.rs` および `photo_restoration.rs`
  - `crates/shitateya-core/src/features/audio_dsp/domain/mod.rs`
  - `src/features/` 配下の全フロントエンドパネル（更新するのは自動生成 `src/generated/bindings.ts` のみ）
  - `Cargo.toml` / `Cargo.lock`（新規クレート追加なし・MIT 厳守）
  - 既存ブリッジ（`content_aware_fill_bridge.rs` / `spectral_denoise_bridge.rs`）の横断リファクタリング（本丸と混ぜず対象外とする）

## 共通契約（CLI・MCP・Tauri IPC で統一）

### 画像入出力・フォーマット契約

- **対応拡張子（ASCII 大文字・小文字を区別しない）**: `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif` のみ許可。無拡張子・非対応拡張子・偽装 SVG/SVGZ は明示エラーで拒否する。
- **サイズ・画素予算の事前拒否**:
  - 符号化済みファイルサイズ上限: `128 MiB`（`134_217_728` bytes）を超過するファイルは読み込み・デコード前に拒否する。
  - 画素数上限: `MAX_PHOTO_RESTORATION_PIXELS`（`4096 * 4096 = 16_777_216` px）をヘッダー解析時点（PNG/JPEG/WebP は `ImageReader::into_dimensions`、AVIF は既存 `shared/image_io.rs::decode_avif_bytes` の `16_384^2` 上限を使わず `heifer::Options::new().with_max_pixels(MAX_PHOTO_RESTORATION_PIXELS as u64)` を直接適用）で検証し、全画素展開前に拒否する。
  - 寸法 `0`、桁あふれ、全 4 形式（`.png` / `.jpg`・`.jpeg` / `.webp` / `.avif`）の拡張子と実フォーマット／マジックバイト不整合、破損データ、デコーダーパニック（`catch_unwind` で捕捉）はすべて明示エラーで拒否する。
- **出力フォーマット（`output_format` / `--format`）**:
  - 省略時（`auto`）: 出力パス拡張子から自動判定（`png` / `jpeg` / `webp` / `avif`）。
  - 明示指定時: `png` / `jpeg`（`jpg` 可） / `webp` / `avif` のみ受理し、出力ファイル拡張子と不整合の場合は明示エラーで拒否する。
  - 透過保持: PNG・WebP（可逆）・AVIF は Straight Alpha を保持して出力（`alpha_preserved = true`）。JPEG は透過非対応のため Photoshop 標準の白マット合成（`flatten_rgba_on_white` 相当）で出力（`alpha_preserved = false`）。
- **品質・速度オプション**:
  - `quality`: 省略時 JPEG=`90` / AVIF=`80`。指定時は整数 `1..=100` のみ受理（PNG/WebP 指定時でも範囲外は拒否）。
  - `speed`: 省略時 AVIF=`6`。指定時は整数 `1..=10` のみ受理（他形式指定時でも範囲外は拒否）。

### 6 種の用途別プリセット契約（スタジオ UI と同一 ID・値）

| プリセット ID | 用途 | `luma_denoise` | `chroma_denoise` | `patch_radius` | `search_radius` | `dehaze` | `clarity` | `sharpen_amount` | `sharpen_radius` | `sharpen_threshold` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `night_iso` | 高感度夜景 | `0.68` | `0.82` | `2` | `6` | `0.18` | `0.12` | `0.45` | `1.1` | `0.12` |
| `portrait_skin` | ポートレート美肌 | `0.42` | `0.55` | `2` | `6` | `0.06` | `-0.18` | `0.38` | `0.9` | `0.14` |
| `haze_backlight` | 逆光・霧のかすみ除去 | `0.16` | `0.24` | `1` | `6` | `0.65` | `0.32` | `0.72` | `1.5` | `0.06` |
| `arch_sharp` | 建築シャープ | `0.12` | `0.20` | `1` | `6` | `0.28` | `0.44` | `1.25` | `1.0` | `0.08` |
| `product_macro` | 商品マクロ | `0.22` | `0.35` | `1` | `6` | `0.20` | `0.38` | `1.10` | `0.8` | `0.10` |
| `film_clean` | フィルムクリーン | `0.32` | `0.74` | `3` | `6` | `0.14` | `0.16` | `0.58` | `1.8` | `0.09` |

- `preset` 指定時に手動パラメータを併用した場合、個別指定した項目（`0.0` の明示指定を含む）のみがプリセット値を上書きし、`applied_preset` には指定したプリセット ID をそのまま返す。
- 未指定の項目は `preset` なし時にエンジン既定値（`luma_denoise=0.35, chroma_denoise=0.55, patch_radius=2, search_radius=6, dehaze=0.0, clarity=0.0, sharpen_amount=0.0, sharpen_radius=1.2, sharpen_threshold=0.02`、`applied_preset: None`）を用いる。
- 未知の `preset` 名（空文字・大文字混じりの未定義語等）は明示エラーで拒否する。

### パラメータ契約（全入口共通）

| 項目 | CLI オプション | MCP / IPC キー | 既定値 | 有効範囲・拒否条件 |
| :--- | :--- | :--- | :--- | :--- |
| 入力画像 | `--input <path>` | `input_path` | 必須 | 空／空白のみ、`..`（親ディレクトリ参照）、不存在、末端シンボリックリンク、非通常ファイル、非対応拡張子、上限超過、破損 |
| 出力画像 | `--output <path>` | `output_path` | 必須 | 空／空白のみ、`..`（親ディレクトリ参照）、非対応拡張子、親ディレクトリ不存在／非ディレクトリ、ディレクトリ、末端シンボリックリンク（ダングリング含む）、入力と同一ファイル（dev/ino 含む）、`!overwrite` 時の既存ファイル |
| 上書き許可 | `--overwrite` | `overwrite` | `false` | 真偽値以外を拒否。`true` でもディレクトリ・末端シンボリックリンク・入出力同一パスは拒否 |
| プリセット | `--preset <id>` | `preset` | `None` | 上記 6 種 ID のみ |
| 輝度ノイズ除去 | `--luma-denoise <v>` | `luma_denoise` | プリセット/既定 | 有限数 `0.0..=1.0` |
| 色差ノイズ除去 | `--chroma-denoise <v>` | `chroma_denoise` | プリセット/既定 | 有限数 `0.0..=1.0` |
| NLM パッチ半径 | `--patch-radius <n>` | `patch_radius` | プリセット/既定 | 整数 `1..=3` |
| NLM 探索半径 | `--search-radius <n>` | `search_radius` | プリセット/既定 | 整数 `2..=10` |
| かすみ除去 | `--dehaze <v>` | `dehaze` | プリセット/既定 | 有限数 `0.0..=1.0` |
| 明瞭度 | `--clarity <v>` | `clarity` | プリセット/既定 | 有限数 `-1.0..=1.0` |
| 輪郭強調量 | `--sharpen-amount <v>` | `sharpen_amount` | プリセット/既定 | 有限数 `0.0..=2.0` |
| 輪郭強調半径 | `--sharpen-radius <v>` | `sharpen_radius` | プリセット/既定 | 有限数 `0.5..=5.0` |
| 輪郭強調しきい値 | `--sharpen-threshold <v>` | `sharpen_threshold` | プリセット/既定 | 有限数 `0.0..=0.25` |
| 全体適用強度 | `--strength <v>` | `strength` | `1.0` | 有限数 `0.0..=1.0`（有効画素 RGB の原画↔修復画像線形ブレンド。`alpha` と `alpha==0` の隠し RGB は常に不変） |
| 出力形式 | `--format <fmt>` | `output_format` | 拡張子判定 | `png` / `jpeg` / `webp` / `avif`（出力拡張子と整合必須） |
| 出力品質 | `--quality <1-100>` | `quality` | JPEG=90 / AVIF=80 | 整数 `1..=100` |
| AVIF 速度 | `--speed <1-10>` | `speed` | AVIF=6 | 整数 `1..=10` |

※ `strength == 0.0` または全効果強度 `0.0` の場合であっても、全パラメータ検証・パス検証・デコード検証は一切スキップせず実行する。

### 前後実測レポート契約

すべての画質比較指標は**入力 RGBA8 と最終 RGBA8（`strength` ブレンド後・出力エンコード前）**の比較で算出し（`estimated_atmospheric_light` と `mean_transmission` のみ dehaze 段の推定値とし、`strength == 0.0`・`dehaze == 0.0`・`active_pixels == 0` 時は `[0.0, 0.0, 0.0]` / `1.0` に正規化）、全浮動小数点値は有限値かつ `-0.0` を `+0.0` に正規化する。

- **決定論的フィールド（CLI・MCP・Tauri IPC 間で完全一致必須。別パス出力時は `output_path` のみ比較対象外）**:
  - `output_path`（文字列）、`width` / `height`（`u32`）、`input_format` / `output_format`（`"png" | "jpeg" | "webp" | "avif"`）、`applied_preset`（`Option<String>`）、`strength`（`f64`）
  - `active_pixels`（`alpha > 0` の画素数）、`transparent_pixels`（`alpha < 255` の入力画素数。半透明画素 `0 < alpha < 255` は両方に計上）、`alpha_preserved`（`bool`）
  - `luma_noise_reduction_score` / `chroma_noise_reduction_score`（`0.0..=1.0`、`strength` ブレンド後の最終 RGBA8 vs 入力 RGBA8 の高周波ラプラシアン残差エネルギー低減率。該当ノイズ除去強度 `0.0`・`strength == 0.0`・`active_pixels == 0`・`width < 2 || height < 2`・`e_in <= 1e-12` 時は `0.0`）
  - `noise_reduction_db`（`f64`: 有効画素かつ有効 4 近傍 1 個以上の画素上で Rec.709 Y/Cb/Cr 高周波ラプラシアン残差エネルギー合計 `e = e_y + e_cb_cr` を計測し、`10.0 * log10(e_in / e_out)` を `[-60.0, 60.0]` にクランプして算出。ノイズ除去非活性［`luma_denoise == 0.0 && chroma_denoise == 0.0`］・`strength == 0.0`・`active_pixels == 0`・`width < 2 || height < 2`・`e_in <= 1e-12` 時は `0.0`、`e_out <= 1e-12` 時は `+60.0`、エネルギー増加時は負値のまま返す）
  - `sharpness_delta`（`f64`: 有効画素上の Rec.709 輝度 RMS Sobel 勾配強度（`sqrt(mean(gx^2 + gy^2))`）の前後差 `after - before`。`width < 3 || height < 3`・`active_pixels == 0`・`strength == 0.0` 時は `0.0`）
  - `dehaze_contrast_gain`（`f64`: 有効画素上の Rec.709 輝度母標準偏差の前後差 `std_after - std_before`、`[0.0, 1.0]` スケール。`active_pixels == 0`・`strength == 0.0` 時は `0.0`）
  - `estimated_atmospheric_light`（`[f64; 3]`）、`mean_transmission`（`f64`）、`mean_abs_delta_rgb`（`f64`: 最終 RGBA8 vs 入力 RGBA8 の有効画素平均絶対 RGB 差）
  - `output_bytes`（出力ファイル実バイト数）
- **観測用フィールド（実行時間のため 3 経路完全一致比較から除外）**:
  - `elapsed_ms`（処理所要ミリ秒、非負整数）
- **IPC DTO の整数型**: `width`, `height`, `active_pixels`, `transparent_pixels`, `output_bytes`, `elapsed_ms` は JS 安全な非 nullable `u32`（飽和変換 `u32::try_from(...).unwrap_or(u32::MAX)`）。

### 安全性・原子的書き出し契約

- 入力・出力ともに `Component::ParentDir`（`..`）を含むパスを拒否し、ディレクトリトラバーサルを防ぐ。
- 入力・出力ともに末端シンボリックリンク（ダングリング含む）および非通常ファイル（ディレクトリ・FIFO 等）を拒否する（`overwrite: true` 時も同様）。
- 入力と出力が同一ファイル（正規化パス一致または Unix ハードリンク等の `dev`/`ino` 一致）の場合は `overwrite: true` でも拒否する。
- 出力は同一親ディレクトリ内の排他一時ファイル（`.{file_name}.shitateya-restore-{pid}-{seq}.tmp`）へ全バイト書き出し・`flush()`・`sync_all()`（エラー時は握りつぶさず伝播）した後、`fs::rename` 直前に出力先パスガードを再検証してから確定配置する。
- 検証・デコード・処理・エンコード・書き込み・同期・置換のいずれが失敗しても、`TempFileGuard` により一時ファイルを確実に削除し、既存出力ファイルの SHA-256 を変更しない。

## シナリオ一覧（受入条件）

### S1. 3 経路完全一致（CLI・MCP・Tauri IPC）とカタログ 147 件同期

1. **CLI 経路**: `shitateya cli photo-restore --json` および互換入口 `shitateya photo-restore --json` でノイズ混入 PNG を修復し、終了コード `0` で純粋な JSON レポートのみが stdout に出力されること。CLI 構文エラーは終了コード `2`、検証・実行エラーは終了コード `1` を返すこと。
2. **MCP 経路**: 既定 `compact` モードでは `shitateya_restore_photo` を `tools/list` に露出させず（10 ツール常駐維持）、`search_tools` → `describe_tool` → `call_tool` の段階的発見および直接 `tools/call` の双方で実行できること。
   - `--tool-exposure full` が **150 ツール（カタログ 147 + メタ 3）**、`--toolset photo` が **28 ツール（メタ 3 + photo 25）**、`shitateya cli list-ops` が **147 件**、`search_tools` の `limit.maximum` が **147** へ同期していること。
   - `shitateya_restore_photo` が `photo` カテゴリに所属し、`src-tauri/src/main.rs` の互換入口分岐に `"photo-restore"` が登録され、既存の全件数アサーションテスト・`scripts/arch-check.py`・`src/scenarios/mcp-docs-sync.test.ts` が通過すること。
3. **Tauri IPC 経路**: `shitateya_restore_photo` コマンド経由で同一入力・同一設定を実行できること。
4. **3 経路完全一致**: 同一 PNG 入力・同一設定（例：`night_iso` プリセットまたは手動指定）で CLI・MCP・Tauri IPC の 3 経路が**出力 PNG の SHA-256 完全一致**および**`elapsed_ms`（別パス出力時は `output_path` も含む）を除く全レポート項目完全一致**を達成すること。

### S2. 画質改善の定量検証・6 種プリセット・多形式 I/O

1. **高ノイズ画像（輝度＋色差ノイズ）**: `luma_denoise=0.75, chroma_denoise=0.85` 適用後、`luma_noise_reduction_score > 0.0`、`chroma_noise_reduction_score > 0.0`、`noise_reduction_db > 1.0` となり、出力画像の実測高周波残差エネルギーが元画像より明確に低減すること。
2. **かすみ画像（非純白大気光合成）**: `dehaze=0.75, clarity=0.25` 適用後、`0.0 < mean_transmission < 1.0`、`dehaze_contrast_gain > 0.0` となり、出力画像の実測輝度標準偏差が元画像より明確に増加すること。
3. **輪郭強調画像**: `sharpen_amount=1.5, sharpen_radius=2.0, sharpen_threshold=0.005`（ノイズ除去なし）適用後、`sharpness_delta > 0.0` となり、出力画像の実測 RMS Sobel 勾配が元画像より増加すること。
4. **6 種プリセット全件・部分上書き・既定値**:
   - `night_iso` / `portrait_skin` / `haze_backlight` / `arch_sharp` / `product_macro` / `film_clean` の全 6 プリセットが正常完了し、`applied_preset` に各 ID が返り、`mean_abs_delta_rgb > 0.0` となること。
   - `preset="night_iso"` に `luma_denoise=0.0, chroma_denoise=0.0` を明示上書きしたとき、`applied_preset == "night_iso"` かつ `luma_noise_reduction_score == 0.0`・`chroma_noise_reduction_score == 0.0`・`noise_reduction_db == 0.0` となること。
   - `preset` なし・全効果パラメータ省略時にエンジン既定値で実行され、`applied_preset == None` となること。
5. **全体強度ブレンド（`strength`）**: `d(1.0) > 0.0` となる入力で、`strength=0.0` は無変更（PNG では全画素ビット一致、全画質比較指標 `== 0.0`、JPEG/AVIF 等の非可逆出力でもエンコード前算出の全画質比較指標 `== 0.0`）、`strength=0.5` の出力画素が `strength=0.0` と `strength=1.0` の画素単位線形ブレンドと一致（丸め誤差 `<= 1`）し、`mean_abs_delta_rgb` も `d(1.0) * 0.5` 付近（差 `<= 1.0`）になること。
6. **多形式ラウンドトリップ**: PNG・JPEG・WebP・AVIF の各入力を読み込んで出力（同形式および異形式変換）でき、出力ファイルが正しいマジックバイト・寸法で再デコード可能であること。JPEG 出力時は `alpha_preserved == false` かつ完全透明赤 `(255, 0, 0, 0)` 領域が白マット合成（白付近）になること。PNG / WebP（可逆）/ AVIF 出力時は `alpha_preserved == true` となり、透過 WebP（可逆）再デコード後の全 `alpha` と `alpha == 0` 画素の隠し RGB が元画像と一致すること。
7. **極小画像境界値**: `1x1` 画像および全画素 `alpha == 0` 画像で `NaN` / `Inf` / `-0.0` が発生せず、`noise_reduction_db == 0.0`・`sharpness_delta == 0.0`・`dehaze_contrast_gain == 0.0` となること。

### S3. 透過 PNG の Straight Alpha 完全保持

1. `alpha == 0`（任意の隠し RGB を持つ完全透明領域）と `alpha == 128`（半透明領域）と `alpha == 255`（不透明領域）を含む PNG に `night_iso` 等の複合処理を実行する。
2. 出力 PNG の全画素 `alpha` チャネルが入力と**ビット完全一致**し、`alpha == 0` 画素の隠し RGB も**ビット完全一致**で保持され、半透明画素（`alpha == 128`）が **`active_pixels`（`alpha > 0`）と `transparent_pixels`（`alpha < 255`）の両方**に正確に計上され、`alpha_preserved == true` であること。

### S4. 異常系・セキュリティ・非破壊拒否と一時残骸ゼロ

CLI・MCP・Tauri IPC で以下すべてがエラー拒否され、既存出力ファイルの SHA-256 が不変であり、親ディレクトリに `.shitateya-restore-` を含む一時ファイルが 0 件であること。

1. **入力不正**: 不存在ファイル、空／空白パス、`..` を含むパストラバーサル、末端シンボリックリンク、ディレクトリ、非対応拡張子（`.txt` 等）、偽装 SVG、拡張子とマジックバイト不整合（`.png` に JPEG、`.jpg` に PNG、`.webp` に PNG、`.avif` に PNG 等）、破損 PNG / 不正 `.avif`、画素予算超過ヘッダー（例：5000x5000）。
2. **出力先不正**: 空／空白パス、`..` を含むパストラバーサル、非対応拡張子、`output_format` と拡張子の不整合、存在しない親ディレクトリ、ディレクトリ、末端シンボリックリンク（通常リンク・ダングリングとも `overwrite: true` でも拒否）、入力と同一パスおよび Unix ハードリンクによる同一ファイル（`dev`/`ino` 一致、`overwrite: true` でも拒否）、`!overwrite` 時の既存ファイル。
3. **パラメータ不正**: 未知 MCP キー、未知プリセット名、範囲外／非有限の `luma_denoise` / `chroma_denoise` / `dehaze` / `clarity` / `sharpen_amount` / `sharpen_radius` / `sharpen_threshold` / `strength`、範囲外の `patch_radius` / `search_radius` / `quality` / `speed`（`strength == 0.0` 時も拒否）。
4. **`overwrite: true` 保護**: 既存出力ファイルを上書き許可した状態で不正パラメータ・破損入力を実行した場合、既存出力ファイルの SHA-256 が不変で一時ファイルが残らないこと。

### S5. 静的契約・品質ゲート・非接触境界

1. `src/generated/bindings.ts` が `export_bindings` で最新生成されており、CI 同等の差分ゼロ確認と `npx tsc --noEmit` が 0 エラーで通ること。
2. `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`（`clippy::needless_range_loop` / `clippy::manual_is_multiple_of` ゼロ）、`python3 scripts/arch-check.py`、`npx vitest run src/scenarios/mcp-docs-sync.test.ts` がすべて通過すること。
3. 並行 PR 非接触領域（`crates/shitateya-core/src/features/render/domain/mod.rs`、`crates/shitateya-core/src/features/audio_dsp/domain/mod.rs`、`src/features/`）および `Cargo.toml` / `Cargo.lock` が未変更であること。
