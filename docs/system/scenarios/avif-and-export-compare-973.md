# 利用者シナリオ: Pure-Rust AVIF フル対応と画質×容量の並列比較エンジン（#973 第 2 段階）

## 対象範囲

- 対象:
  - 外部 C ライブラリ（`libdav1d` / `libaom`）および `nasm` に依存しない 100% Pure-Rust 構成での AVIF デコード（透過 RGBA 含む）・エンコード。
  - `.avif` / `.AVIF` 素材の非破壊取り込み（原本不改変）・メディアプローブ（透過有無 `has_alpha` を含む）・Photo レイヤー描画・タイムライン静止画の実フレーム描画・3D テクスチャ読込・共有素材ライブラリー登録および実画像サムネイル生成。
  - 静止画書き出し（`ExportFormat::Avif`、品質 `1..=100` 既定 `80`・速度 `1..=10` 既定 `6`・リサイズ併用・排他一時ファイルによる原子的差し替え）。
  - Photo プロジェクト合成結果に対する複数形式・品質候補の一括エンコード→実デコード往復比較エンジン（Core / CLI / MCP / Tauri IPC）。
- 対象外:
  - 書き出し画面での並列拡大比較・明暗チェッカーボード表示・容量上限フィルタ UI（#973 第 3 段階で実装し、#973 をクローズ）。
  - 複数案の編集可能一式パッケージ化と重複排除（#973 第 1 段階 / PR #985 で対応）。
  - タイムライン任意時刻のフレームに対する比較エンジン適用（本段階では Photo プロジェクト合成結果を対象とする）。
  - 3D モデル `.mtl` テクスチャの拡張子一覧（`MTL_TEXTURE_EXTENSIONS`）への `.avif` 追加。
  - 取り込み時の原本自動変換（Discussion #974 承認方針により原本不改変を厳守）。

## 事前条件

- 検証は一時フォルダ内で完結し、既存の利用者ファイルや作品データに影響を与えないこと。
- ビルドは Ubuntu amd64 / Ubuntu arm64 / macOS arm64 いずれのリリース環境でも C ライブラリや `nasm` を必要としない Pure-Rust 依存木であること。
  - `Cargo.lock` および `cargo tree` に `dav1d`・`libaom`・`aom-sys`・`avif-native`・`nasm-rs` が含まれず、デコードに `heifer`（`MIT OR Apache-2.0`、`unsafe_code = "forbid"`、推移依存 0 件）とエンコードに `ravif`（`asm` 無効）を用いる 100% Pure-Rust・MIT 互換ライセンス構成であることを確認する。

## 一本道シナリオ

### 1. AVIF 素材を原本不改変で取り込み、透過込みで描画・タイムライン・共有登録できる

1. 広告制作者が、完全透過（α=0）・半透明（α=128）・不透明（α=255）を含む `.avif`（および大文字 `.AVIF`）素材を作品へ取り込む。取り込み前後・書き出し後・比較後・異常系失敗後のいずれにおいても原本バイト列が 1 バイトも変わらないことを確認する。
2. メディアプローブを実行すると、`kind: "image"`、幅・高さ・ファイルサイズに加えて、`has_alpha: Some(true)`（不透明 AVIF なら `Some(false)`）が返る。既存 `ProbedMediaMetadata` への `has_alpha: Option<bool>` 追加は `#[serde(default, skip_serializing_if = "Option::is_none")]` として後方互換を保つ。
3. 背景色レイヤーの上に当該 `.avif` レイヤーを重ねて合成すると、透過領域は背景色がそのまま見え、半透明領域はアルファ合成され、不透明化や黒潰れ・白縁化が発生しない。
4. タイムラインの静止画クリップとして `.avif` を配置して実フレームを描画すると、拡張子判定だけでなく実際の画素合成結果に AVIF 画像が欠落せず描画される（無言ドロップしない）。
5. 同じ `.avif` 素材を共有素材ライブラリーへ取り込むと、種別 `image` として登録され、サムネイル PNG がプレースホルダーではなく実画像の色味（背景と透過合成された画素）を含んで生成される。
6. 破損したバイト列（途中切断・ヘッダ破損・PNG/JPEG を `.avif` に偽装したもの）をプローブ・レイヤー描画・タイムライン・共有登録・比較エンジンの各入口へ渡した場合、パニックせず明示エラーで失敗し、`.avif` を動画扱いへフォールバックしない。

**期待結果**: 原本バイト列が常に不変のまま、プローブ・レイヤー合成・タイムライン実フレーム描画・共有ライブラリー登録のすべてで透過付き AVIF を安全に扱える。

### 2. Pure-Rust AVIF 静止画書き出しで透過・品質/速度・リサイズ・既存ファイル保護を満たす

1. 透過 RGBA を含む広告バナー作品（通常寸法および奇数寸法 `63x47` など 4:2:0 境界含む）を、`format = avif`・品質（`1` / `20` / `60` / `80` / `95` / `100`）・速度（`1..=10`）で書き出す。
   - エンコーダ仕様を正直に定義する：PNG と WebP（現行純 Rust `image-webp` は可逆エンコード専用）は `quality` / `speed` を無視しエラーにしない。JPEG は `quality` を反映し `speed` を無視する。AVIF は `quality`（既定 `80`）と `speed`（既定 `6`）の両方を反映する。
   - リサイズオプション（`scale` / `output_width` / `output_height`）併用時も AVIF が指定寸法で書き出される。
2. 出力された `.avif` は ISO BMFF の `ftyp` ボックスを持ち、Shitateya で再読込すると幅・高さが一致する。
3. 透過 RGBA の往復保持基準（不可逆 AVIF 圧縮の現実的な許容範囲）:
   - 完全透過領域（元 α=0）: 再読込 α <= 2。
   - 不透明領域（元 α=255）: 再読込 α >= 253。
   - 半透明領域（元 α=128）: |再読込 α - 128| <= 8。
   - 不透明領域の色味（RGB 平均絶対誤差）が大きく破綻せず、straight/premultiplied 誤変換や黒縁化・透明画素からのゴミ色漏出がない。
4. 品質設定が実際に機能していることを確認する：階調とディテールを持つ同一画像で `quality = 20` と `quality = 95` を比較すると、`quality = 95` の方が容量が大きく、かつ客観画質（PSNR / SSIM）が高い。
5. 原子的差し替えと既存ファイル保護（#967 規約）:
   - 既存 `out.avif` が存在する状態で失敗（品質 `0`/`101`、速度 `0`/`11`、欠損素材、出力先が既存ディレクトリ、空パス）しても、既存 `out.avif` の内容・サイズが不変で、新たな `.shitateya-tmp-*` を残さず、事前配置した既存一時ファイルを上書き・削除しない。
6. 既存の PNG / JPEG / WebP 書き出し・リサイズ・JPEG の白背景マット処理は従来どおり動作する。
7. 後方互換性のため `ImageExportResult.byte_size` は `u32`（飽和変換）を維持し、比較エンジン側のバイト数は `u64` で扱う。

**期待結果**: 極端品質・奇数寸法・リサイズを含む有効設定で透過保持 AVIF が原子的に書き出され、異常系で既存ファイルが一切損なわれない。

### 3. 複数形式・品質候補を比較し、容量と実デコード劣化・透過喪失を根拠付きで判断できる

1. Photo プロジェクト合成結果に対し、`compare_image_export_candidates` を呼び出す。
   - 既定候補セットは実装と一致する正直なラベルで `PNG (lossless)`・`WebP (lossless)`・`JPEG q=85`・`AVIF q=60`・`AVIF q=75`・`AVIF q=85` とする（可逆 WebP を `WebP q=85` と偽装しない）。
   - カスタム候補一覧、`target_max_bytes: Option<u64>`、`crop: Option<{x, y, width, height}>`、`require_alpha: Option<bool>`、`include_preview_base64: bool`（既定 `true`）、`out_dir: Option<String>` を受け付ける。
2. PNG を含む全候補を実際にエンコードし、さらに実際にデコードして元画像（RGBA8）と比較する。デコード結果の寸法が元画像と一致しない場合は明示エラーにする。
   - `crop` 指定時は、**画質指標・透過判定・プレビュー PNG のすべてを `crop` 領域の同一矩形で算出**し、全体スコアで文字・髪先の潰れを隠さない。
   - 指標定義:
     - `byte_size: u64`: 実出力バイト数（画像全体の実ファイルサイズ）。
     - `baseline_png_bytes: u64`: 基準 PNG（カスタム候補に PNG が無くても必ず 1 回実エンコード）のバイト数。
     - `savings_vs_png_percent: f64`: `(1.0 - byte_size / baseline_png_bytes) * 100.0`。PNG より肥大化した場合は負の値をそのまま返し、`0` に丸めない。
     - `within_target_budget: bool`: `target_max_bytes` 指定時は `byte_size <= target_max_bytes`、未指定時は `true`。
     - `psnr_db: f64`: MSE ベース PSNR (dB)。完全一致（MSE == 0）時は有限上限 `99.0` に固定し、`NaN` / `Infinity` を返さない。
     - `ssim: f64`: 8×8 局所輝度ウィンドウ平均 SSIM（8px 未満の画像は単一ウィンドウ）、`0.0..=1.0`。完全透過（元・再読込とも α=0）の画素は隠れた RGB ゴミ色で不当にスコア低下しないよう誤差 0 扱いとし、片方のみ α>0 の画素は α 差と色差の両方を反映する。
     - `max_pixel_error: u8`: 比較領域内の全 4 チャンネル最大絶対誤差（元・再読込とも α=0 の画素の RGB は除外）。
     - `alpha_match_rate: f64`: `1.0 - sum(|src_a - dec_a|) / (pixel_count * 255.0)`（`0.0..=1.0`）。
     - `alpha_lost: bool`: **形式名ハードコード禁止（実デコード画素比較ベース）**。比較領域の元画像に `α < 255` の画素が 1 つ以上あり（`source_has_alpha == true`）、かつデコード結果で全画素が `α == 255` になった・`src_a < 255` 画素群の `|src_a - dec_a|` 平均が `16.0` を超えた・または元 α=0 画素の 90% 以上が `dec_a >= 250` になった場合に `true`。不透明画像での JPEG は `alpha_lost: false`、半透明のみ画像が α=255 化されたら `alpha_lost: true`。
3. 推奨候補 `recommended_index: Option<usize>`:
   - `require_alpha` が `None`（未指定）のときは `source_has_alpha` を自動適用し、透過あり画像では `alpha_lost == false` の候補のみを対象にする。`Some(false)` の明示指定時のみ透過喪失候補も対象に含め、`Some(true)` は常に `alpha_lost == false` のみ対象とする。
   - `target_max_bytes` 指定時は `within_target_budget == true` の候補のみを対象にする（`target_max_bytes: Some(0)` の場合は全件予算外となり `recommended_index: null`）。
   - 対象候補から、`ssim` 降順（差 `1e-6` 未満は同率）→ `psnr_db` 降順（差 `0.01` 未満は同率）→ `byte_size` 昇順で 1 件を選ぶ。条件を満たす候補が 0 件なら `null` を返す（予算超過や透過喪失の候補を誤って推奨しない）。
4. プレビュー PNG:
   - `crop` 指定時は指定領域、未指定時は全体画像を実デコード結果から切り出した RGBA PNG（JPEG は白マット済み α=255、PNG/WebP/AVIF は α 保持）として返す。元画像を流用しない。
   - `include_preview_base64: false` 指定時は base64 を省略し、応答サイズ肥大化を防げる。
   - `out_dir` 指定時は、非ディレクトリ（既存ファイル）衝突を明示エラーで拒否し、各候補の実出力ファイルとプレビュー PNG を排他一時ファイル＋原子的差し替えで保存してパスを返す。
5. 異常系:
   - 候補一覧が空、`crop` が幅・高さ 0 またはキャンバス範囲外、1 候補でも品質（0/101）または速度（0/11）が範囲外の場合は、全体を明示エラーで拒否する。

**期待結果**: 容量だけでなく実デコード往復の客観画質・透過喪失警告・目標容量判定が 1 回の呼び出しで返り、条件未達時に偽の推奨を返さない。

### 4. CLI・MCP・Tauri IPC で同じ契約を利用できる

1. CLI `export-image`:
   - `shitateya cli export-image <project.sht> <out.avif> [--format avif] [--quality 75] [--speed 6]` が動作する。
   - `--format` 省略時は出力拡張子（`.avif` / `.AVIF`）から `Avif` を推論し、PNG へ誤出力しない。
   - 範囲外の `--quality` / `--speed`・非整数値は非 0 終了で拒否する。
2. CLI `compare-export-candidates`:
   - `shitateya cli compare-export-candidates <project.sht> [--max-bytes N] [--crop x,y,w,h] [--require-alpha true|false] [--out-dir <dir>] [--no-preview-base64] [--json]` が比較結果を返す。
   - `--crop` のパース不正・範囲外・`--out-dir` 衝突は非 0 終了で拒否する。
3. MCP:
   - `export_image` の `format` 列挙へ `"avif"` と `quality`・`speed` を追加し、`format` 省略時は出力拡張子 `.avif` を推論する。
   - `compare_image_export_candidates` ツールをカタログ・`catalog_discovery.rs`・`docs/agent-guide.md`・`README.md`・ツール数検証テストへ同期する（ツール数は作業後半で PR #985 を含む最新 `origin/main` の正本へ合わせる）。
4. Tauri IPC:
   - `ImageExportFormatDto::Avif`、`ExportImageInput.speed`、`compare_image_export_candidates` コマンドを追加し、`just check-bindings` で `src/generated/bindings.ts` を同期する。

## ボーイスカウト整理（初期調査結論）

- `crates/shitateya-core/src/features/render/` は `domain/`・`application/`・`adapters/` の 3 層がすでに明確に分離されている。
- 複数 feature（`render`・`project`・`asset_library`・`timeline`・`scene3d`）および `app/scene3d_bridge` から共通利用する Pure-Rust AVIF 含む画像デコード/寸法プローブ/エンコード処理は、クロス feature 直接参照を避け無言ドロップを一掃するため `crates/shitateya-core/src/shared/image_io.rs` へ配置する（既存 `font_catalog.rs` と同じ規約）。
- 比較エンジンの純粋な計算（PSNR / 8×8 局所 SSIM / 最大画素誤差 / アルファ保持・喪失判定 / 予算フィルタ / 推奨候補選定 / クロップ検証）は `crates/shitateya-core/src/features/render/domain/export_compare.rs` へ配置する。
- 構造変更を伴う先行整理や別 Issue 切り出しは不要と判断した。
