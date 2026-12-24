# 利用者シナリオ：カラーガイド付きアルファマッティング＆前景境界色かぶり除去の実画像 E2E 接続（Issue #1373）

## 目的と対象利用者

- **写真レタッチ担当者・合成担当者**: 人物の髪の毛や半透明の境界を含む実画像（PNG / JPEG / WebP / AVIF）と、前景・境界・背景の 3 領域を指定するトライマップ画像（PNG / JPEG / WebP / AVIF）から、コマンドライン一発で透過切り抜き RGBA8 PNG と任意のグレースケール L8 アルファマット PNG を書き出したい。さらに半透明境界の背景色漏れ（緑背景・青背景のスピル等）を除去したうえで、前景・背景・境界の画素数、半透明・色かぶり除去画素数、完全透明正規化数、平均境界アルファ、緑／青スピル指標、出力サイズ、処理時間の実測レポートを受け取りたい。
- **AI エージェント・自動バッチ処理担当者**: MCP ツール（`photo_alpha_matting`）経由で段階的発見（`search_tools` → `describe_tool` → `call_tool`）または直接呼び出しにより、同一の純 Rust エンジンを実行して透過切り抜き PNG・任意のマット PNG・定量レポートを取得したい。カタログは記念すべき **150 件同期**（全展開 **153 件**、`photo` 分類 **26 件**）として検索・参照・実行できることを保証する。
- **デスクトップアプリ利用者（フロントエンド呼び出し元）**: Tauri IPC コマンド（`photo_alpha_matting`）と自動生成型定義（`src/generated/bindings.ts`）を通じ、CLI・MCP と完全同一の検証契約・出力バイト列・定量レポートを受け取りたい。

## 対象範囲と非対象範囲

- **対象**:
  - `crates/shitateya-core/src/app/alpha_matting_bridge.rs` および `crates/shitateya-core/src/app/mod.rs`（実画像 PNG / JPEG / WebP / AVIF＋トライマップ読込、寸法一致検証、2 ファイル原子的書込＆完全ロールバック、Straight Alpha 正規化、スピル定量指標、前後実測レポート）
  - 既存の純 Rust MIT エンジン（`crates/shitateya-core/src/features/render/domain/alpha_matting.rs` の `extract_guided_alpha_matte` / `AlphaMattingConfig`）への接続（内部エンジン本体は変更しない）
  - `crates/shitateya-core/src/features/agent_bridge/domain/catalog_discovery.rs`・`mod.rs`（`photo_alpha_matting` を `photo` カテゴリへ追加し、カタログ `149 -> 150`・フル公開 `152 -> 153`・`photo` カテゴリ `25 -> 26` へ同期し、日本語検索語「マッティング」「アルファマット」「トライマップ」「色かぶり」「デコンタミネーション」「切り抜き」「髪の毛」「半透明」等で発見可能にする）
  - `src-tauri/src/contracts/alpha_matting.rs`・`mod.rs`、`src-tauri/src/commands/alpha_matting.rs`・`mod.rs`、`src-tauri/src/headless/alpha_matting.rs`・`cli.rs`・`mod.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/main.rs`
  - `src/generated/bindings.ts`（`export_bindings` による自動再生成）
  - `README.md`・`docs/agent-guide.md`・全既存 MCP ツール件数アサーションテスト（`149 -> 150`、`152 -> 153`、`--toolset photo` `28 -> 29`）
  - E2E シナリオテスト `src-tauri/tests/alpha_matting_e2e_1373_scenarios.rs`
- **非対象（並行 PR との非接触境界）**:
  - `crates/shitateya-core/src/features/render/domain/`（PR #1368 との衝突回避のため一切変更しない）
  - `crates/shitateya-core/src/features/audio_dsp/domain/`
  - `crates/shitateya-core/src/features/timeline/domain/`
  - `src/features/` 配下の全フロントエンドパネル（更新するのは自動生成 `src/generated/bindings.ts` のみ）
  - `Cargo.toml` / `Cargo.lock`（新規外部クレート追加なし・MIT 厳守）
  - 既存ブリッジ（`color_transfer_lut_bridge.rs` / `photo_restoration_bridge.rs` 等）の横断リファクタリング（本丸と混ぜず対象外とする）

## 共通契約（CLI・MCP・Tauri IPC で統一）

### 画像・トライマップ入出力・フォーマット契約

- **対応入力画像・トライマップ拡張子（ASCII 大文字・小文字を区別しない）**: `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif` のみ許可。無拡張子・非対応拡張子・偽装 SVG/SVGZ は明示エラーで拒否する。
- **トライマップ解釈契約**:
  - デコード済み RGBA8 から各画素のラベルを導出する。
  - 完全透明画素（`alpha == 0`）は隠し RGB 漏れを防ぐため `0`（背景）として扱う。
  - 可視画素（`alpha > 0`）は整数輝度 `((r * 77 + g * 150 + b * 29 + 128) >> 8).min(255) as u8` をラベルとする。グレースケール（`r == g == b == v`）では `v` とビット完全一致する。
  - `extract_guided_alpha_matte` の契約に従い、`0` = 確定背景、`1..=254` = 未知境界、`255` = 確定前景として処理する（PNG / 可逆 WebP トライマップは厳密な `0` / `1..=254` / `255` 境界を保持する）。非可逆形式（JPEG / AVIF）は圧縮誤差で境界付近が `1..=254` へ広がる場合があるため、確定領域が十分に広いマップを利用し、テストでは全画素 `unknown`（`foreground_pixels == 0 && background_pixels == 0` による全画面 `alpha=128` 破綻）に陥らないことを検証する。
  - `input_path` と `trimap_path` の寸法（`width x height`）が一致しない場合は明示エラーで拒否する。
- **出力ファイル形式契約**:
  - `output_path`: `.png` 拡張子（ASCII 大文字・小文字不問）のみ許可。Straight Alpha RGBA8 PNG として書き出す。
  - `output_matte_path`（任意）: `.png` 拡張子（ASCII 大文字・小文字不問）のみ許可。グレースケール `L8` PNG として書き出す。
- **サイズ・画素予算の事前拒否**:
  - 符号化済み入力ファイルサイズ上限: `128 MiB`（`134_217_728` bytes）を超過するファイルは読み込み・デコード前に拒否する（`input_path`・`trimap_path` 双方）。
  - 画素数上限: `MAX_ALPHA_MATTING_PIXELS`（`4096 * 4096 = 16_777_216` px）をヘッダー解析時点（PNG/JPEG/WebP は `ImageReader::into_dimensions`、AVIF は `heifer::Options::new().with_max_pixels(MAX_ALPHA_MATTING_PIXELS as u64)` を直接適用）で検証し、全画素展開前に拒否する。
  - 寸法 `0`、桁あふれ、拡張子と実フォーマット／マジックバイト不整合、破損データ、デコーダーパニック（`catch_unwind` で捕捉）はすべて明示エラーで拒否する。
- **Straight Alpha 正規化契約**:
  - 出力 RGBA8 の `alpha == 0` 画素はすべて `[0, 0, 0, 0]` に正規化されていること（隠し RGB の残留ゼロ）。
  - 確定背景画素（トライマップ `0`）は出力 `alpha == 0` かつ `[0, 0, 0, 0]`、確定前景画素（トライマップ `255`）は入力 `alpha > 0` のとき入力 RGB 保持・出力 `alpha == 255`、入力 `alpha == 0` のとき `[0, 0, 0, 255]`（`alpha_matting.rs` のハード制約契約）であること。
  - 入力画像の `alpha == 0` 画素に極端な隠し RGB が入っていても、ガイド画像生成時にマスクされるため出力画像・マット画像に影響を与えないこと。

### パラメータ契約（全入口共通）

| 項目 | CLI オプション | MCP / IPC キー | 既定値 | 有効範囲・拒否条件 |
| :--- | :--- | :--- | :--- | :--- |
| 入力画像 | `--input <path>` | `input_path` | 必須 | 空／空白のみ、`..`、不存在、末端シンボリックリンク、非通常ファイル、非対応拡張子、偽装 SVG、128 MiB 超過、16,777,216 px 超過、破損 |
| トライマップ画像 | `--trimap <path>` | `trimap_path` | 必須 | 入力画像と同一の安全性検証に加え、入力画像との寸法不一致を拒否 |
| 透過出力 PNG | `--output <path>` | `output_path` | 必須 | 空／空白のみ、`..`、`.png` 以外、親ディレクトリ不存在／非ディレクトリ、ディレクトリ、末端シンボリックリンク（ダングリング含む）、全入力・`output_matte_path` と同一ファイル（Unix `dev`/`ino` 一致含む）、`!overwrite` 時の既存ファイル |
| マット出力 PNG | `--output-matte <path>` | `output_matte_path` | `None` | 指定時（`""` や空白のみも暗黙に `None` へ丸めず明示エラー拒否）は `output_path` と同一の検証。`output_path` との同一ファイル（パス一致・`dev`/`ino` 一致）も拒否 |
| ガイド半径 | `--radius <n>` | `radius` | `6` | 整数 `1..=32` |
| 正則化 ε | `--epsilon <v>` | `epsilon` | `1e-4` | 有限数 `1e-8..=1.0` |
| 反復回数 | `--iterations <n>` | `iterations` | `3` | 整数 `1..=8` |
| 境界シフト | `--edge-shift <v>` | `edge_shift` | `0.0` | 有限数 `-1.0..=1.0`（`-0.0` は `+0.0` に正規化） |
| ぼかし半径 | `--feather-radius <n>` | `feather_radius` | `0` | 整数 `0..=16` |
| コントラスト強調 | `--contrast-boost <v>` | `contrast_boost` | `0.0` | 有限数 `0.0..=1.0`（`-0.0` は `+0.0` に正規化） |
| 色かぶり除去強度 | `--decontaminate-strength <v>` | `decontaminate_strength` | `1.0` | 有限数 `0.0..=1.0`（`-0.0` は `+0.0` に正規化） |
| 上書き許可 | `--overwrite` | `overwrite` | `false` | 真偽値以外を拒否。`true` でもディレクトリ・末端シンボリックリンク・同一ファイル衝突は拒否 |
| JSON 出力 | `--json` | — | `false` | CLI 専用。`true` 時は stdout に純粋な JSON レポートのみ出力 |

※ CLI では**重複フラグ**（値付き `--flag val` / `--flag=val` 混在および真偽フラグ `--overwrite`・`--json` とも）・**不明フラグ**・**想定外の位置引数**・**必須フラグ欠落**・**値不足／型不正**をすべて終了コード `2` で拒否し、検証・実行エラーは終了コード `1` を返す（`shitateya cli alpha-matting` および互換入口 `shitateya alpha-matting` の双方で統一）。

### 定量レポート契約

すべての浮動小数点値は有限値かつ `-0.0` を `+0.0` に正規化する（`NaN`・`Infinity`・`-0.0` ゼロ）。

- **決定論的フィールド（5 経路＝ブリッジ / CLI / MCP / IPC / 再実行 で完全一致必須。別パス出力時は `output_path` および `output_matte_path` を比較対象外とする）**:
  - `output_path`: `String`
  - `output_matte_path`: `Option<String>`
  - `width` / `height`: `u32`
  - `input_format` / `trimap_format`: `"png" | "jpeg" | "webp" | "avif"`
  - `output_format`: `"png"`
  - `radius`: `u32`
  - `epsilon`: `f64`
  - `iterations`: `u32`
  - `edge_shift`: `f64`
  - `feather_radius`: `u32`
  - `contrast_boost`: `f64`
  - `decontaminate_strength`: `f64`
  - `foreground_pixels`: `u64`
  - `background_pixels`: `u64`
  - `unknown_pixels`: `u64`
  - `semi_transparent_pixels`: `u64`
  - `decontaminated_pixels`: `u64`
  - `transparent_normalized_pixels`: `u64`（出力 `alpha == 0` かつ `[0, 0, 0, 0]` 正規化済み画素数）
  - `mean_unknown_alpha`: `f64`（`unknown_pixels == 0` のときは `0.0`）
  - `spill_green_mean_after`: `f64`（半透明画素 `0 < alpha < 255` の平均緑超過量 `max(0, G - max(R, B)) / 255.0`。半透明 0 件時は `0.0`）
  - `spill_blue_mean_after`: `f64`（半透明画素 `0 < alpha < 255` の平均青超過量 `max(0, B - max(R, G)) / 255.0`。半透明 0 件時は `0.0`）
  - `output_bytes`: `u64`
  - `matte_bytes`: `Option<u64>`
- **観測用フィールド（実行時間のため完全一致比較から除外）**:
  - `elapsed_ms`: `u64`
- **IPC DTO の整数型**: `width`, `height`, `radius`, `iterations`, `feather_radius`, `foreground_pixels`, `background_pixels`, `unknown_pixels`, `semi_transparent_pixels`, `decontaminated_pixels`, `transparent_normalized_pixels`, `output_bytes`, `elapsed_ms` は JS 安全な `u32`、`matte_bytes` は `Option<u32>`（飽和変換 `u32::try_from(...).unwrap_or(u32::MAX)`）。

### 安全性・2 ファイル原子的書き出し＆ロールバック契約

- すべての入出力パスで空／空白のみ・`Component::ParentDir`（`..`）・末端シンボリックリンク（ダングリング含む）・非通常ファイル（ディレクトリ・FIFO 等）を拒否する（`overwrite: true` 時も同様）。
- `output_path` と `output_matte_path` の双方について、正規化パス一致または Unix `dev`/`ino` 一致（ハードリンク含む）で入力 2 ファイルおよび互いとの同一性を `overwrite: true` 時でも拒否する。
- 出力 PNG バイト列（透過画像および任意のグレースケールマット）をメモリ上で全生成した後、それぞれの親ディレクトリ（別ディレクトリ指定可）内の排他一時ファイル（`.{file_name}.shitateya-matte-{tag}-{pid}-{seq}.tmp`）へ書き込み・`flush()`・`sync_all()` し、`TempFileGuard` で保護する。
- `fs::rename` 直前に双方の出力パスガードを再検証する。2 ファイル同時出力時は、既存の `output_path` を上書きする場合に同一ディレクトリ内の一時バックアップへ退避したうえで `output_path` → `output_matte_path` の順に置換する。1 つ目（`output_path`）の置換が失敗した場合はバックアップから復元し、`output_matte_path` は変更しない。2 つ目（`output_matte_path`）の置換が失敗した場合、新規作成だった `output_path` は削除し、上書きだった `output_path` はバックアップから元バイト列へ復元する（万一バックアップ復元の `rename` 自体が失敗した場合はバックアップファイルの自動削除を抑止して退避データを保全する）。両方の配置成功後にバックアップを削除する。
- どの段階が失敗しても、`output_path` および `output_matte_path` の**双方の親ディレクトリ**に `.shitateya-matte-` を含む一時ファイルが残らず、既存の `output_path` および `output_matte_path` の SHA-256 が不変であること。

## シナリオ一覧（受入条件）

### S1. 5 経路バイト一致（ブリッジ・CLI・MCP・Tauri IPC・再実行）と MCP 150 件同期

1. **CLI 経路**: `shitateya cli alpha-matting --json` および互換トップレベル入口 `shitateya alpha-matting --json` で実行し、終了コード `0` で純粋な JSON レポートのみが stdout に出力されること。重複フラグ・不明フラグ・位置引数・必須欠落・値不足／型不正は終了コード `2`、検証・実行エラーは終了コード `1` を返すこと。
2. **MCP 経路（記念すべき 150 件同期）**:
   - 既定 `compact` モードでは `photo_alpha_matting` を `tools/list` に露出させず（10 ツール常駐維持）、`search_tools`（日本語検索語「マッティング」「切り抜き」「色かぶり」等含む）→ `describe_tool` → `call_tool` の段階的発見および直接 `tools/call` の双方で実行できること。
   - `--tool-exposure full` が **153 ツール（カタログ 150 + メタ 3）**、`--toolset photo` が **29 ツール（メタ 3 + photo 26）**、`shitateya cli list-ops` が **150 件**、`search_tools` の `limit.maximum` が **150** へ同期していること。
   - `photo_alpha_matting` が `photo` カテゴリに所属し、`src-tauri/src/main.rs` に `"alpha-matting"` 互換入口が登録され、既存 MCP 件数検証テスト・`scripts/arch-check.py`・`src/scenarios/mcp-docs-sync.test.ts` がすべて通過すること。
3. **5 経路バイト完全一致**:
   - 同一入力・同一設定・`output_matte_path` 指定ありに対し、ブリッジ直接実行・CLI・MCP・Tauri IPC・再実行の 5 経路で、**出力透過 PNG の SHA-256 完全一致**、**出力マット PNG の SHA-256 完全一致**、および **`elapsed_ms`（別パス出力時は `output_path` / `output_matte_path` も含む）を除く全レポート項目（`matte_bytes` 含む）完全一致**を達成し、すべての浮動小数点項目に `NaN`・`Infinity`・`-0.0` が含まれないこと。
   - `output_matte_path` 省略時はマットファイルが生成されず、レポートの `output_matte_path` / `matte_bytes` がともに `None`（JSON `null`）であること。

### S2. 緑／青背景色かぶり除去の定量低下・Straight Alpha 正規化・多形式入力

1. **緑背景・青背景の色かぶり除去定量検証**: 確定背景に不透明画素（`input_alpha > 0`）を含む緑背景合成画像および青背景合成画像の半透明境界（髪の毛／軟らかいエッジ模擬）に対し、`decontaminate_strength: 0.0` と `decontaminate_strength: 1.0` を比較したとき：
   - 両方で `alpha_matte`（透過 PNG の `alpha` チャネルおよびマット PNG）が**ビット完全一致**し、`semi_transparent_pixels > 0` であること（半透明画素が `0`/`255` へ潰れた偽陽性を排除）。
   - `1.0` 側で `decontaminated_pixels > 0` となり、緑背景では `spill_green_mean_after(1.0) < spill_green_mean_after(0.0)`、青背景では `spill_blue_mean_after(1.0) < spill_blue_mean_after(0.0)` が成立すること。
   - さらに書き出し済み出力透過 PNG を再デコードした実画素から `spill_green_mean_after` / `spill_blue_mean_after` を独立に再計算し、レポート JSON の値と誤差 `<= 1e-12` で一致すること。
2. **Straight Alpha 正規化と隠し RGB 遮断**:
   - 出力 PNG の `alpha == 0` 全画素が `[0, 0, 0, 0]` に正規化されており、`transparent_normalized_pixels` が実画素数と一致すること。
   - 出力グレースケールマット PNG（`L8`）の各画素値が透過 PNG の `alpha` チャネルとビット完全一致すること。
   - 入力画像の `alpha == 0` 領域に極端な隠し RGB を書き換えて再実行しても、出力透過 PNG およびマット PNG がビット完全一致すること。
   - 確定前景（トライマップ `255`）で入力 `alpha == 0` の画素は `[0, 0, 0, 255]` として出力されること。
3. **境界調整パラメータの実効性**: 確定前景・確定背景のハード制約を壊さず、以下の期待変化を確認する。
   - `edge_shift > 0`（例：`+0.5`）は `0.0` より `mean_unknown_alpha` が増加し、`edge_shift < 0`（例：`-0.5`）は減少すること。
   - `feather_radius > 0`（例：`3`）は `0` と出力マットバイト列が変化し、`contrast_boost > 0`（例：`0.8`）は `0.0` と出力マットバイト列が変化すること。
   - `radius`（例：`2` vs `10`）、`epsilon`（例：`1e-6` vs `0.5`）、`iterations`（例：`1` vs `5`）のそれぞれで出力が変化し、サイレント無視されていないこと。
   - `unknown_pixels == 0` のトライマップでは `mean_unknown_alpha == 0.0` となること。
4. **多形式入力検証（PNG / JPEG / WebP / AVIF）**: PNG・JPEG・WebP・AVIF の各形式を `input_path` として正常に読み込み、透過 RGBA8 PNG およびグレースケール L8 マット PNG を出力できること。またトライマップ側も PNG・JPEG・WebP・AVIF で読み込み・寸法一致検証が機能し、確定領域が十分に広いマップでは `foreground_pixels > 0 && background_pixels > 0` を満たして全画面 `alpha=128` 破綻に陥らないこと。

### S3. 異常系・セキュリティ・2 ファイル原子ロールバックと一時残骸ゼロ

1. **入力不正（画像・トライマップ双方）**: 空／空白パス、`..` を含むパストラバーサル、不存在、末端シンボリックリンク、ディレクトリ、非対応拡張子、偽装 SVG、拡張子とマジックバイト不整合、破損画像、128 MiB 超過または画素予算（`4096 x 4096`）超過ヘッダー、`input_path` と `trimap_path` の寸法不一致を明示エラーで拒否すること。
2. **出力先不正（`output_path`・`output_matte_path` 双方）**: 空／空白パス（MCP/IPC での `output_matte_path: ""` / `"   "` を暗黙 `None` へ丸めず拒否すること含む）、`..`、`.png` 以外の拡張子、親ディレクトリ不存在／非ディレクトリ、ディレクトリ、末端シンボリックリンク（通常リンク・ダングリングとも `overwrite: true` でも拒否）、入力画像・トライマップ・2 出力同士の同一ファイル（パス一致および Unix ハードリンク `dev`/`ino` 一致、`overwrite: true` でも拒否）、`!overwrite` 時の既存ファイル（片方のみ既存のケースで、もう片方も含め一切新規作成しないこと）。
3. **パラメータ不正**: 未知 MCP キー、範囲外または非有限（`NaN` / `Infinity`）の `radius` / `epsilon` / `iterations` / `edge_shift` / `feather_radius` / `contrast_boost` / `decontaminate_strength`。CLI（`shitateya cli alpha-matting` および `shitateya alpha-matting` 双方）での重複フラグ（`--flag val` / `--flag=val` 混在・真偽フラグ含む）・不明フラグ・位置引数・必須欠落（終了コード `2`）。
4. **2 ファイル原子的ロールバック・非破壊保護**:
   - 1 つ目 `output_path` の退避後〜置換失敗時に、`output_path` がバックアップから元バイト列へ完全復元され、`output_matte_path` が未変更であること。
   - 2 つ目 `output_matte_path` 置換失敗時（新規同士・既存同士・`output_path` 既存＋`output_matte_path` 新規・`output_path` 新規＋`output_matte_path` 既存の全 4 組合せ）に、`output_path` が新規なら削除・上書きなら元バイト列へ完全復元され、`output_matte_path` も元状態（新規なら不存在・既存なら元バイト列）のまま維持されること。
   - `output_path` と `output_matte_path` を**別親ディレクトリ**に配置した失敗ケースでも、**双方の**親ディレクトリに `.shitateya-matte-` 一時ファイルが 0 件であること。
   - 不正入力・不正パラメータ＋`overwrite: true` で既存の `output_path` と `output_matte_path` の SHA-256 が不変であること。

### S4. 静的契約・品質ゲート・非接触境界

1. `src/generated/bindings.ts` が `export_bindings` で最新生成され、`npx tsc --noEmit` が 0 エラーで通ること。
2. `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`（`needless_range_loop` / `useless_vec` / `manual_is_multiple_of` ゼロ）、`python3 scripts/arch-check.py`、`npx vitest run src/scenarios/mcp-docs-sync.test.ts` がすべて通過すること。
3. 非接触境界（`crates/shitateya-core/src/features/render/domain/`、`crates/shitateya-core/src/features/audio_dsp/domain/`、`crates/shitateya-core/src/features/timeline/domain/`、`src/features/`、`Cargo.toml`、`Cargo.lock`）が未変更であること。
