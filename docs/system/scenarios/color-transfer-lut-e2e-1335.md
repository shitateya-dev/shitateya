# 利用者シナリオ：CIELAB 最適輸送カラーマッチ転写＆33³ `.cube` 3D LUT 自動蒸留・四面体補間エンジンの E2E 接続（Issue #1335）

## 目的と対象利用者

- **カラーリスト・写真編集担当者**: 手元の参照スチール画像（PNG / JPEG / WebP / AVIF）の色味とコントラストの雰囲気を、別の写真や動画フレーム（PNG / JPEG / WebP / AVIF）へコマンドラインから一括転写したい。さらに、その変換特性を DaVinci Resolve / Photoshop 等でも再利用できる `.cube` 3D LUT ファイル（既定 `33³`、`2..=65`）として同時に書き出し、別の素材画像へ `.cube` ファイルを直接適用（6 四面体補間）できることも確認したい。処理結果として転写済み画像ファイル（および任意の `.cube` ファイル）に加え、処理前後の知覚色差（`ΔE`）・低減率・共分散フロベニウス距離・透過保持・サイズ・処理時間などの実測レポートを受け取りたい。
- **AI エージェント・自動バッチ処理担当者**: MCP ツール（`shitateya_color_transfer_lut`）経由で段階的発見（`search_tools` → `describe_tool` → `call_tool`）または直接呼び出しにより、同一の純 Rust エンジンを実行して色味転写・`.cube` 蒸留書き出し・既存 `.cube` 適用と定量レポートを取得したい。破損・欠損・パストラバーサル・シンボリックリンク・ハードリンク・非通常ファイル・上限超過・不正パラメータに対して既存ファイルを破壊せず、一時残骸も残さずに確実に拒否されることを機械検証したい。
- **デスクトップアプリ利用者（フロントエンド呼び出し元）**: Tauri IPC コマンド（`shitateya_color_transfer_lut`）と自動生成型定義（`src/generated/bindings.ts`）を通じ、CLI・MCP と完全同一の検証契約・処理結果・定量レポートを受け取りたい。

## 対象範囲と非対象範囲

- **対象**:
  - `crates/shitateya-core/src/app/color_transfer_lut_bridge.rs` および `crates/shitateya-core/src/app/mod.rs`（実画像 PNG / JPEG / WebP / AVIF および `.cube` ファイルの入出力・安全性検証・前後実測レポート・原子的書き出しブリッジ）
  - 既存の純 Rust MIT エンジン（`crates/shitateya-core/src/features/render/domain/color_transfer_lut.rs` の `fit_color_transfer_model` / `transfer_color_look` / `generate_color_transfer_cube_lut` / `serialize_cube_lut` / `parse_cube_lut` / `apply_cube_lut_tetrahedral`）への接続
  - `crates/shitateya-core/src/features/agent_bridge/domain/catalog_discovery.rs`・`mod.rs`（`shitateya_color_transfer_lut` を `color` カテゴリへ追加し、カタログ `147 -> 148`・フル公開 `150 -> 151`・`color` カテゴリ `8 -> 9` へ同期）
  - `src-tauri/src/contracts/color_transfer_lut.rs`・`mod.rs`、`src-tauri/src/commands/color_transfer_lut.rs`・`mod.rs`、`src-tauri/src/headless/`（CLI サブコマンド `color-transfer` および MCP ツール `shitateya_color_transfer_lut`）、`src-tauri/src/lib.rs`、`src-tauri/src/main.rs`
  - `src/generated/bindings.ts`（`tauri-specta` による自動再生成）
  - `docs/agent-guide.md`・`README.md`・全既存 MCP ツール件数アサーションテスト（`147 -> 148`、`150 -> 151`、`color` `8 -> 9`、`--toolset core,color` `18 -> 19`）
  - E2E シナリオテスト `src-tauri/tests/color_transfer_lut_e2e_1335_scenarios.rs`
- **非対象（並行 PR との非接触境界）**:
  - `crates/shitateya-core/src/features/render/domain/mod.rs` および `color_transfer_lut.rs`
  - `crates/shitateya-core/src/features/timeline/domain/mod.rs`
  - `crates/shitateya-core/src/features/audio_dsp/domain/mod.rs`
  - `src/features/` 配下の全フロントエンドパネル（更新するのは自動生成 `src/generated/bindings.ts` のみ）
  - `Cargo.toml` / `Cargo.lock`（新規クレート追加なし・MIT 厳守）
  - 既存ブリッジ（`photo_restoration_bridge.rs` / `content_aware_fill_bridge.rs` / `spectral_denoise_bridge.rs`）の横断リファクタリング（本丸と混ぜず対象外とする）

## 共通契約（CLI・MCP・Tauri IPC で統一）

### 2 つの実行モード（相互排他）

1. **カラーマッチ転写モード（`reference_path` 指定）**:
   - `source_path` と `reference_path` を指定し、`color_transfer_lut.rs` の `transfer_color_look`（および `output_cube_lut_path` 指定時は `fit_color_transfer_model` + `generate_color_transfer_cube_lut` + `serialize_cube_lut`）を実行する。
   - `apply_cube_lut_path` との同時指定は明示エラーで拒否する。
   - `output_cube_lut_path` を省略した場合に `lut_grid_size` または `lut_title` だけを指定した場合は、サイレント無視を防ぐため明示エラーで拒否する。
   - `output_cube_lut_path` を指定して `lut_grid_size` を省略した場合、DaVinci Resolve 標準の `33`（`DEFAULT_CUBE_LUT_SIZE`）を使用する。
2. **既存 `.cube` 3D LUT 適用モード（`apply_cube_lut_path` 指定）**:
   - `source_path` と `apply_cube_lut_path` を指定し、`.cube` ファイルを厳格パース（`parse_cube_lut`）したうえで `apply_cube_lut_tetrahedral` により 6 四面体補間で適用する。
   - 意図の曖昧さ・サイレント無視を防ぐため、`reference_path` / `method` / `preserve_luminance` / `max_gain` / `covariance_eps` / `lut_grid_size` / `output_cube_lut_path` / `lut_title` との併用は明示エラーで拒否する。
3. **どちらも未指定 / 両方指定**: 明示エラーで拒否する。

### 画像・`.cube` ファイル入出力・フォーマット契約

- **対応画像拡張子（ASCII 大文字・小文字を区別しない）**: `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif` のみ許可。無拡張子・非対応拡張子・偽装 SVG/SVGZ は明示エラーで拒否する。
- **対応 `.cube` 拡張子（ASCII 大文字・小文字を区別しない）**: `.cube` のみ許可（入力 `apply_cube_lut_path`・出力 `output_cube_lut_path` の双方）。
- **サイズ・画素予算の事前拒否**:
  - 符号化済み画像ファイルサイズ上限: `128 MiB`（`134_217_728` bytes）を超過するファイルは読み込み・デコード前に拒否する。
  - `.cube` 入力テキスト上限: `MAX_CUBE_LUT_TEXT_BYTES`（`32 MiB` = `33_554_432` bytes）を超過するファイルは読み込み・パース前に拒否する。非 UTF-8 テキスト・不正ヘッダー・`LUT_1D_SIZE`・制御文字・重複ヘッダー・要素数不一致・範囲外値・退化ドメインもすべて明示エラーで拒否する。
  - 画素数上限: `MAX_COLOR_TRANSFER_PIXELS`（`4096 * 4096 = 16_777_216` px）をヘッダー解析時点（PNG/JPEG/WebP は `ImageReader::into_dimensions`、AVIF は既存 `shared/image_io.rs::decode_avif_bytes` の `16_384^2` 上限を使わず `heifer::Options::new().with_max_pixels(MAX_COLOR_TRANSFER_PIXELS as u64)` を直接適用）で検証し、全画素展開前に拒否する（`source_path`・`reference_path` 双方）。
  - 寸法 `0`、桁あふれ、全 4 形式（`.png` / `.jpg`・`.jpeg` / `.webp` / `.avif`）の拡張子と実フォーマット／マジックバイト不整合、破損データ、デコーダーパニック（`catch_unwind` で捕捉）はすべて明示エラーで拒否する。
- **出力画像フォーマット（`output_format` / `--format`）**:
  - 省略時（`auto`）: `output_path` 拡張子から自動判定（`png` / `jpeg` / `webp` / `avif`）。
  - 明示指定時: `png` / `jpeg`（`jpg` 可） / `webp` / `avif` のみ受理し、`output_path` 拡張子と不整合の場合は明示エラーで拒否する。
  - 透過保持契約（`color_transfer_lut.rs` の Straight Alpha 契約に準拠）:
    - 入力 `alpha` チャネルは全画素でビット完全一致保持する。
    - 完全透明画素（`alpha == 0`）は `strength == 0.0` を含め全 API で `[0, 0, 0, 0]` に正規化する（隠し RGB を統計にも出力にも混入させない）。
    - 可視画素（`alpha > 0`）は `strength == 0.0` 時にビット完全一致で返す。
    - PNG・WebP（可逆）・AVIF は Straight Alpha を保持して出力（`alpha_preserved = true`）。JPEG は透過非対応のため白マット合成（`flatten_rgba_on_white`）で出力（`alpha_preserved = false`）。
    - 全画素 `alpha == 0` の `source_path` または `reference_path` はエンジン契約により明示エラーで拒否する。
- **品質・速度オプション**:
  - `quality`: 省略時 JPEG=`90` / AVIF=`80`。指定時は整数 `1..=100` のみ受理（PNG/WebP 指定時でも範囲外は拒否）。
  - `speed`: 省略時 AVIF=`6`。指定時は整数 `1..=10` のみ受理（他形式指定時でも範囲外は拒否）。

### パラメータ契約（全入口共通）

| 項目 | CLI オプション | MCP / IPC キー | 既定値 | 有効範囲・拒否条件 |
| :--- | :--- | :--- | :--- | :--- |
| 元画像 | `--source <path>` | `source_path` | 必須 | 空／空白のみ、`..`、不存在、末端シンボリックリンク、非通常ファイル、非対応拡張子、偽装 SVG、上限超過、破損、全透過 |
| 参照画像 | `--reference <path>` | `reference_path` | 条件付き必須 | 転写モードで必須（`.cube` 適用モードと併用不可）。入力検証は元画像と同一 |
| 既存 `.cube` 入力 | `--apply-cube <path>` | `apply_cube_lut_path` | `None` | `.cube` 適用モードで必須（転写モード系オプションと併用不可）。空／空白のみ、`..`、不存在、末端シンボリックリンク、非通常ファイル、`.cube` 以外、32 MiB 超過、非 UTF-8、不正 `.cube` 構文 |
| 出力画像 | `--output <path>` | `output_path` | 必須 | 空／空白のみ、`..`、非対応拡張子、親ディレクトリ不存在／非ディレクトリ、ディレクトリ、末端シンボリックリンク（ダングリング含む）、全入力・出力 `.cube` と同一ファイル（Unix `dev`/`ino` 一致含む）、`!overwrite` 時の既存ファイル |
| 転写方式 | `--method <m>` | `method` | `"optimal_transport"` | `"optimal_transport"` または `"reinhard_diagonal"` のみ（`.cube` 適用モード時は拒否） |
| 適用強度 | `--strength <v>` | `strength` | `1.0` | 有限数 `0.0..=1.0` |
| 輝度保持 | `--preserve-luminance` | `preserve_luminance` | `false` | 真偽値（`true` 時 `L*` 保持・`a*, b*` のみ転写。`.cube` 適用モード時は拒否） |
| 最大ゲイン | `--max-gain <v>` | `max_gain` | `4.0` | 有限数 `1.0..=16.0`（`.cube` 適用モード時は拒否） |
| 共分散正則化 ε | `--covariance-eps <v>` | `covariance_eps` | `1e-4` | 有限数 `1e-12..=100.0`（`.cube` 適用モード時は拒否） |
| LUT 格子サイズ | `--lut-grid-size <n>` | `lut_grid_size` | `.cube` 出力時 `33` | 整数 `2..=65`（`output_cube_lut_path` なし時・`.cube` 適用モード時は拒否） |
| `.cube` 出力先 | `--output-cube <path>` | `output_cube_lut_path` | `None` | 空／空白のみ、`..`、`.cube` 以外、親ディレクトリ不存在／非ディレクトリ、ディレクトリ、末端シンボリックリンク（ダングリング含む）、全入力・`output_path` と同一ファイル（Unix `dev`/`ino` 一致含む）、`!overwrite` 時の既存ファイル（`.cube` 適用モード時は拒否） |
| LUT タイトル | `--lut-title <s>` | `lut_title` | `"Shitateya Color Transfer"` | 文字列（制御文字・改行はエンジン側で安全サニタイズ。`output_cube_lut_path` なし時・`.cube` 適用モード時は拒否） |
| 出力形式 | `--format <fmt>` | `output_format` | 拡張子判定 | `png` / `jpeg` / `webp` / `avif`（出力拡張子と整合必須） |
| 出力品質 | `--quality <1-100>` | `quality` | JPEG=90 / AVIF=80 | 整数 `1..=100` |
| AVIF 速度 | `--speed <1-10>` | `speed` | AVIF=6 | 整数 `1..=10` |
| 上書き許可 | `--overwrite` | `overwrite` | `false` | 真偽値以外を拒否。`true` でもディレクトリ・末端シンボリックリンク・入出力同一ファイル（画像・`.cube` 全組）は拒否 |

※ `strength == 0.0` の場合であっても、全パラメータ検証・パス検証・デコード検証・（指定時は）`.cube` 蒸留・原子的書き出しを一切スキップせず実行する。

### 前後実測レポート契約

すべての浮動小数点値は有限値かつ `-0.0` を `+0.0` に正規化する。

- **決定論的フィールド（CLI・MCP・Tauri IPC 間で完全一致必須。別パス出力時は `output_path` および `output_cube_lut_path` のみ比較対象外）**:
  - `operation`: `"transfer" | "apply_cube_lut"`
  - `output_path`: 出力画像パス文字列
  - `width` / `height`: `u32`
  - `source_format` / `output_format`: `"png" | "jpeg" | "webp" | "avif"`
  - `reference_format`: `Option<String>`（転写モード時のみ `Some(...)`）
  - `method`: `Option<String>`（`"optimal_transport" | "reinhard_diagonal"`、`.cube` 適用モード時は `None`）
  - `strength`: `f64`
  - `preserve_luminance`: `bool`（`apply_cube_lut` モードでは常に `false` 固定）
  - `max_gain`: `Option<f64>`（転写モード時のみ `Some(...)`）
  - `covariance_eps`: `Option<f64>`（転写モード時のみ `Some(...)`）
  - `valid_src_pixels`: `u64`（`alpha > 0` の入力画素数）
  - `valid_ref_pixels`: `Option<u64>`（転写モード時のみ `Some(...)`）
  - `transparent_pixels`: `u64`（`alpha < 255` の入力画素数。半透明画素 `0 < alpha < 255` は `valid_src_pixels` と `transparent_pixels` の両方に計上）
  - `alpha_preserved`: `bool`
  - `delta_e_before` / `delta_e_after`: `Option<f64>`（転写モード時のみ `Some(...)`、`ColorTransferReport` の値）
  - `delta_e_reduction_pct`: `Option<f64>`（転写モード時のみ。`delta_e_before > 1e-12` のとき `((before - after) / before * 100.0).clamp(-1000.0, 1000.0)`、それ以外は `0.0`）
  - `cov_frobenius_before` / `cov_frobenius_after`: `Option<f64>`（転写モード時のみ）
  - `mean_abs_delta_rgb`: `f64`（エンコード前の入力 RGBA8 vs 最終 RGBA8 の可視画素 `alpha > 0` 平均絶対 RGB 差）
  - `lut_generated`: `bool`（`.cube` 書き出し時 `true`）
  - `lut_applied`: `bool`（既存 `.cube` 適用時 `true`）
  - `lut_grid_size`: `Option<u32>`（`.cube` 書き出し／適用時 `Some(n)`）
  - `lut_bytes`: `Option<u64>`（`.cube` 書き出し／適用時のバイト数）
  - `output_cube_lut_path`: `Option<String>`
  - `lut_title`: `Option<String>`（`.cube` 書き出し時はサニタイズ後タイトル、`.cube` 適用時はパース済みタイトル、`.cube` 未使用時は `None`）
  - `output_bytes`: `u64`（出力画像ファイル実バイト数）
- **観測用フィールド（実行時間のため 3 経路完全一致比較から除外）**:
  - `elapsed_ms`: `u64`
- **IPC DTO の整数型**: `width`, `height`, `valid_src_pixels`, `valid_ref_pixels`, `transparent_pixels`, `lut_grid_size`, `lut_bytes`, `output_bytes`, `elapsed_ms` は JS 安全な `u32`（飽和変換 `u32::try_from(...).unwrap_or(u32::MAX)`）。

### 安全性・原子的書き出し契約（画像 & `.cube` の 2 ファイル原子ステージング）

- すべての入出力パス（`source_path` / `reference_path` / `apply_cube_lut_path` / `output_path` / `output_cube_lut_path`）で `Component::ParentDir`（`..`）を拒否する。
- すべての入出力パスで末端シンボリックリンク（ダングリング含む）および非通常ファイル（ディレクトリ・FIFO 等）を拒否する（`overwrite: true` 時も同様）。
- `output_path` および `output_cube_lut_path` のそれぞれについて、正規化パス一致または Unix `dev`/`ino` 一致（ハードリンク含む）で入力ファイル群および互いとの同一性を `overwrite: true` 時でも拒否する。
- 出力バイト列（画像および任意の `.cube` テキスト）をメモリ上で全生成した後、それぞれ同一親ディレクトリ内の排他一時ファイル（`.{file_name}.shitateya-lut-{pid}-{seq}.tmp`）へ書き込み・`flush()`・`sync_all()`（エラー時は握りつぶさず伝播）して `TempFileGuard` で保護する。
- `fs::rename` 直前にすべての出力パスガードを再検証する。2 ファイル同時出力時は、既存の `.cube` ファイルを上書きする場合（`overwrite: true`）に同一ディレクトリ内の一時バックアップへ退避したうえで `.cube` → 画像の順に配置する。2 つ目（画像）の `rename` が失敗した場合、新規作成だった `.cube` は削除し、上書きだった `.cube` はバックアップから復元する。両方の配置成功後にバックアップを削除し、`TempFileGuard` により失敗時の一時残骸を残さない。
- 検証・デコード・処理・エンコード・書き込み・同期・置換のいずれが失敗しても、`TempFileGuard` とバックアップ復元により一時ファイルを確実に削除し、既存出力画像および既存 `.cube` ファイルの SHA-256 を変更しない。

## シナリオ一覧（受入条件）

### S1. 3 経路完全一致（CLI・MCP・Tauri IPC）とカタログ 148 件同期

1. **CLI 経路**: `shitateya cli color-transfer --json` および互換入口 `shitateya color-transfer --json` で寒色→暖色の色味転写＋`33³ .cube` 書き出しを実行し、終了コード `0` で純粋な JSON レポートのみが stdout に出力されること。CLI 構文エラーは終了コード `2`、検証・実行エラーは終了コード `1` を返すこと。
2. **MCP 経路**: 既定 `compact` モードでは `shitateya_color_transfer_lut` を `tools/list` に露出させず（10 ツール常駐維持）、`search_tools` → `describe_tool` → `call_tool` の段階的発見および直接 `tools/call` の双方で実行できること。
   - `--tool-exposure full` が **151 ツール（カタログ 148 + メタ 3）**、`--toolset color` が **12 ツール（メタ 3 + color 9）**、`--toolset core,color` が **19 ツール（メタ 3 + core 7 + color 9）**、`shitateya cli list-ops` が **148 件**、`search_tools` の `limit.maximum` が **148** へ同期していること。
   - `shitateya_color_transfer_lut` が `color` カテゴリに所属し、`src-tauri/src/main.rs` の互換入口分岐に `"color-transfer"` が登録され、既存の全件数アサーションテスト・`scripts/arch-check.py`・`src/scenarios/mcp-docs-sync.test.ts` が通過すること。
3. **Tauri IPC 経路**: `shitateya_color_transfer_lut` コマンド経由で同一入力・同一設定を実行できること。
4. **3 経路完全一致**:
   - 転写＋`33³ .cube` 書き出しモード（`optimal_transport`）で CLI・MCP・Tauri IPC の 3 経路が**出力 PNG の SHA-256 完全一致**、**出力 `.cube` の SHA-256 完全一致**、および**`elapsed_ms`（別パス出力時は `output_path` / `output_cube_lut_path` も含む）を除く全レポート項目完全一致**を達成すること。
   - 既存 `.cube` 適用モード（`apply_cube_lut_path`）でも CLI・MCP・Tauri IPC の 3 経路が**出力 PNG の SHA-256 完全一致**および**`elapsed_ms`（別パス出力時は `output_path` も含む）を除く全レポート項目完全一致**を達成すること。

### S2. 寒色→暖色 `ΔE` 大幅低減・方式差・`33³ .cube` 四面体再適用一致・多形式 I/O

1. **寒色→暖色実画像転写（`optimal_transport` & `reinhard_diagonal`）**: 青み・低暖色の寒色シーン画像へ暖色（夕景・琥珀トーン）参照画像を転写したとき、両方式とも `delta_e_after < delta_e_before` かつ `delta_e_reduction_pct >= 50.0`、`cov_frobenius_after < cov_frobenius_before`（有効な分散差を持つ入力）となり、出力画像の実測平均 CIELAB が参照側へ大きく近づくこと。
2. **`33³ .cube` 蒸留・厳格パース・四面体再適用一致・`lut_title` 反映**:
   - `lut_grid_size: 33` と制御文字・改行を含むカスタム `lut_title` で書き出した `.cube` ファイルが `parse_cube_lut` で厳格パース成功し、`grid_size == 33`・`entries.len() == 35_937`（`33^3`）・サニタイズ済みタイトルがレポートの `lut_title` と `.cube` の `TITLE` 行の両方に一致反映されていること。
   - 書き出した `.cube` ファイルを `apply_cube_lut_path` モードで同じ元画像へ再適用した出力が、直接転写出力と高精度に一致（可視画素の平均絶対 RGB 差 `<= 2.0`、最大チャネル差 `<= 16`）すること。
   - 適用モードのレポートが `operation == "apply_cube_lut"`、`lut_applied == true`、`lut_generated == false`、`lut_grid_size == Some(33)`、`lut_bytes == Some(実ファイルサイズ)`、`lut_title == Some(パース済みタイトル)`、`preserve_luminance == false`、転写専用項目（`reference_format` / `method` / `max_gain` / `covariance_eps` / `valid_ref_pixels` / `delta_e_*` / `cov_frobenius_*`）がすべて `None` であること。
   - `lut_grid_size: 17` でも正常に蒸留・再適用でき、`entries.len() == 4_913`（`17^3`）であること。
3. **`preserve_luminance`・`strength`・`max_gain`・`covariance_eps`**:
   - `preserve_luminance: true` では `preserve_luminance: false` と比べて輝度変化が大幅に抑えられ、色度（`a*, b*`）のみが参照側へ近づくこと。
   - `strength == 0.0` ではエンジンをバイパスせず実行し、転写モードでは全可視画素ビット完全一致（`mean_abs_delta_rgb == 0.0`）・`alpha == 0` の `[0, 0, 0, 0]` 正規化・`output_cube_lut_path` 指定時は恒等 `.cube`（各格子点が入力 `(r, g, b)` と誤差 `<= 1e-5` で一致）が出力されること。`.cube` 適用モードの `strength == 0.0` でも全可視画素ビット完全一致かつ `alpha == 0` の `[0, 0, 0, 0]` 正規化が維持されること。
   - 低分散の元画像＋高分散の参照画像に対し、`max_gain == 1.0` と `max_gain == 16.0` でともに有限出力を返し、`16.0` 側が `1.0` 側より大きく参照側の共分散へ近づくこと（`cov_frobenius_after(16.0) < cov_frobenius_after(1.0)` かつ `mean_abs_delta_rgb` に有意差）。
   - `covariance_eps == 1e-4` と `covariance_eps == 100.0` の比較で、出力画像・`.cube` LUT に明確な差が生じること（パラメータがサイレント無視されていないこと）。
4. **多形式ラウンドトリップ・実デコード透過検証**: PNG・JPEG・WebP・AVIF の各入力（`source_path` / `reference_path`）を読み込んで同形式・異形式で出力でき、正しいマジックバイト・寸法で再デコード可能であること。JPEG 出力時は `alpha_preserved == false` かつ完全透明赤 `(255, 0, 0, 0)` 領域が白マット合成（白付近）になること。PNG / WebP（可逆）/ AVIF 出力時は `alpha_preserved == true` かつ再デコード後の実 `alpha` チャネルが入力と整合（PNG・可逆 WebP はビット完全一致、AVIF は透過領域 `alpha <= 8`・不透明領域 `alpha >= 247`）すること。

### S3. 透過 PNG の Straight Alpha 保持契約

1. `alpha == 0`（非ゼロの隠し RGB 例：`[255, 0, 128, 0]` を持つ完全透明領域）、`alpha == 128`（半透明領域）、`alpha == 255`（不透明領域）を含む PNG を `source_path` とし、同様に `alpha == 0` に極端な隠し RGB（例：`[0, 255, 0, 0]`）を持つ PNG を `reference_path` として転写する。
2. 出力 PNG の全画素 `alpha` チャネルが入力と**ビット完全一致**し、`alpha == 0` 画素が **`[0, 0, 0, 0]` に正規化**され、半透明画素（`alpha == 128`）が **`valid_src_pixels` と `transparent_pixels` の両方**に正確に計上され、`alpha_preserved == true` であること。
3. 参照画像の `alpha == 0` 領域の隠し RGB を大きく書き換えて再実行しても、出力 PNG と `.cube` ファイルが**ビット完全一致**すること（透明画素の統計混入ゼロ）。
4. 既存 `.cube` 適用モードでも（`strength == 0.0` を含め）同様に全 `alpha` ビット一致・`alpha == 0` の `[0, 0, 0, 0]` 正規化が維持されること。

### S4. 異常系・セキュリティ・非破壊拒否と一時残骸ゼロ

CLI・MCP・Tauri IPC で以下すべてがエラー拒否され、既存出力画像・既存 `.cube` ファイルの SHA-256 が不変であり、親ディレクトリに `.shitateya-lut-` を含む一時ファイルが 0 件であること。

1. **入力不正（画像）**: 不存在ファイル、空／空白パス、`..` を含むパストラバーサル、末端シンボリックリンク、ディレクトリ、非対応拡張子（`.txt` 等）、偽装 SVG、拡張子とマジックバイト不整合（`.png` に JPEG、`.jpg` に PNG、`.webp` に PNG、`.avif` に PNG 等）、破損 PNG / 不正 `.avif`、画素予算超過ヘッダー（例：5000x5000）、全画素 `alpha == 0` 画像（`source_path`・`reference_path` 両方、`strength == 0.0` 時も含む）。
2. **入力不正（`.cube`）**: 不存在、空／空白、`..`、末端シンボリックリンク、ディレクトリ、`.cube` 以外、サイズ超過（`MAX_CUBE_LUT_TEXT_BYTES` = 32 MiB 超過）、非 UTF-8、`LUT_1D_SIZE`、制御文字（`\t` 以外）／セパレータ（`\u{2028}` / `\u{2029}` / 行中 `\u{feff}`）、未知キーワード、データ行後ヘッダー、要素数不足／過剰、範囲外値（`< 0.0` または `> 1.0`）、退化・逆転・非有限ドメイン（`DOMAIN_MIN >= DOMAIN_MAX` 等）、重複ヘッダー。
3. **出力先不正（画像 & `.cube` 双方）**: 空／空白パス、`..`、非対応拡張子、`output_format` と拡張子の不整合、存在しない親ディレクトリ、ディレクトリ、末端シンボリックリンク（通常リンク・ダングリングとも `overwrite: true` でも拒否）、全入力および出力同士の同一ファイル（パス一致および Unix ハードリンク `dev`/`ino` 一致、`overwrite: true` でも拒否）、`!overwrite` 時の既存ファイル。
4. **パラメータ・モード不正**: 未知 MCP キー、`reference_path` と `apply_cube_lut_path` の両方指定／両方欠落、`.cube` 適用モードへの転写系パラメータ混入、`output_cube_lut_path` なしでの `lut_grid_size` / `lut_title` 指定、未知 `method`、範囲外／非有限の `strength` / `max_gain` / `covariance_eps`、範囲外の `lut_grid_size`（`1` / `66`）/ `quality` / `speed`（`strength == 0.0` 時も拒否）。
5. **`overwrite: true` 保護・2 ファイル原子的ロールバック**: 既存出力画像・既存 `.cube` を上書き許可した状態で不正パラメータ・破損入力を実行した場合、両ファイルの SHA-256 が不変で一時ファイルが残らないこと。また 2 ファイル同時出力（新規／上書きとも）で片方（画像）の置換が失敗した場合に、もう片方（`.cube`）が新規なら削除・上書きなら元内容へ復元され、部分書き込み状態が残らないこと（E2E シナリオテストまたはブリッジ検証）。

### S5. 静的契約・品質ゲート・非接触境界

1. `src/generated/bindings.ts` が `export_bindings` で最新生成されており、CI 同等の差分ゼロ確認と `npx tsc --noEmit` が 0 エラーで通ること。
2. `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`（`clippy::needless_range_loop` / `clippy::manual_is_multiple_of` / `clippy::useless_vec` ゼロ）、`python3 scripts/arch-check.py`、`npx vitest run src/scenarios/mcp-docs-sync.test.ts` がすべて通過すること。
3. 並行 PR 非接触領域（`crates/shitateya-core/src/features/render/domain/mod.rs`、`crates/shitateya-core/src/features/timeline/domain/mod.rs`、`crates/shitateya-core/src/features/audio_dsp/domain/mod.rs`、`src/features/`）および `Cargo.toml` / `Cargo.lock` が未変更であること。
