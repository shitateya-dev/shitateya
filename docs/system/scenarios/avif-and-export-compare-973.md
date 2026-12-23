# 利用者シナリオ: Pure-Rust AVIF フル対応と画質×容量の並列比較エンジン（#973 第 2 段階）

## 対象範囲

- 対象:
  - 外部 C ライブラリ（`libdav1d` / `libaom`）および `nasm` に依存しない 100% Pure-Rust 構成での AVIF デコード（透過 RGBA 含む）・エンコード。
  - `.avif` 素材の非破壊取り込み（原本不改変）・メディアプローブ・レイヤー描画・タイムライン静止画合成・共有素材ライブラリー登録およびサムネイル生成。
  - 静止画書き出し（`ExportFormat::Avif`、品質 `1..=100`・速度 `1..=10`・排他一時ファイルによる原子的差し替え）。
  - 複数形式・品質候補（PNG / JPEG / WebP / AVIF 等）を一括エンコード→実デコード往復検証し、実出力バイト数・元 PNG 比削減率・目標容量判定・PSNR・SSIM・最大画素誤差・透過保持一致度・透過喪失警告・クロップ比較用プレビュー・推奨候補を返す比較エンジン（Core / CLI / MCP / Tauri IPC）。
- 対象外:
  - 書き出し画面での並列拡大比較・明暗チェッカーボード表示・容量上限フィルタ UI（#973 第 3 段階で実装し、#973 をクローズ）。
  - 複数案の編集可能一式パッケージ化と重複排除（#973 第 1 段階 / PR #985 で対応）。
  - 取り込み時の原本自動変換（Discussion #974 承認方針により原本不改変を厳守）。

## 事前条件

- 検証は一時フォルダ内で完結し、既存の利用者ファイルや作品データに影響を与えないこと。
- ビルドは Ubuntu amd64 / Ubuntu arm64 / macOS arm64 いずれのリリース環境でも C ライブラリや `nasm` を必要としない Pure-Rust 依存木であること。

## 一本道シナリオ

### 1. AVIF 素材を原本不改変で取り込み、透過込みで描画・共有登録できる

1. 広告制作者が、完全透過（α=0）・半透明（例: α=128）・不透明（α=255）を含む `.avif` 素材を作品へ取り込む（原本バイト列は一切書き換えない）。
2. メディアプローブを実行すると、種別が `image`、幅・高さ・ファイルサイズ・透過の有無が正確に返る。
3. 背景色レイヤーの上に当該 `.avif` レイヤーを重ねて合成すると、透過領域は背景色がそのまま見え、半透明領域はアルファ合成され、不透明化や黒潰れが発生しない。
4. 同じ `.avif` 素材を共有素材ライブラリーへ取り込むと、種別 `image` として登録され、サムネイル PNG が正常に生成される。タイムライン静止画素材の拡張子判定でも `.avif` が静止画として認識される。
5. 破損したバイト列を `.avif` として読み込んだ場合は、パニックせず分かりやすいエラーで失敗する。

**期待結果**: 原本のバイト列・SHA 等が取り込み前後で不変のまま、プローブ・合成・タイムライン・共有ライブラリーのすべてで透過付き AVIF を扱える。

### 2. Pure-Rust AVIF 静止画書き出しで透過・品質境界・既存ファイル保護を満たす

1. 透過 RGBA を含む広告バナー作品を、`format = avif`・品質（例: `1` / `60` / `80` / `100`）・速度（例: `1..=10`）で書き出す。
2. 出力先には排他一時ファイル＋原子的差し替え（#967 規約）を使い、書き出し失敗時や既存一時ファイル衝突時にも既存出力ファイルを破損・削除しない。
3. 書き出した `.avif` ファイルを Shitateya で再読込し、画素レベルで完全透過（α=0）・半透明・不透明（α=255）のアルファチャンネルおよび色味が保持されていることを検証する。
4. 範囲外の品質（`0` / `101`）や範囲外の速度（`0` / `11`）、空パス・既存ディレクトリ指定は一時ファイルを作成せず明示エラーで拒否する。
5. 既存の PNG / JPEG / WebP 書き出し・リサイズ・JPEG の白背景マット処理は従来どおり動作する。

**期待結果**: 極端品質を含む全有効設定で有効な AVIF ファイルが原子的に書き出され、再読込後も透過情報が保持される。

### 3. 複数形式・品質候補を並列比較し、容量と劣化・透過喪失を根拠付きで判断できる

1. 透過・細かい文字・階調を含む広告バナー作品に対して、比較エンジン（`compare_image_export_candidates`）を呼び出す（既定候補セット: PNG / WebP q=85 / JPEG q=85 / AVIF q=60 / q=75 / q=85、または任意のカスタム候補一覧）。目標容量上限 `target_max_bytes` と、細部確認用の切り出し領域 `crop`（任意）および `require_alpha`（任意）を指定する。
2. エンジンは各候補を実際にエンコードし、さらに実際にデコードして元画像（RGBA8）と比較し、候補ごとに以下を返す。
   - `byte_size`（実出力バイト数）、`savings_vs_png_percent`（基準 PNG 比削減率 %）、`within_target_budget`（目標容量以内か）
   - `psnr_db`（PSNR dB、完全一致時は有限上限または `null` で表現し JSON 破壊する `Infinity`/`NaN` を出さない）、`ssim`（0.0〜1.0）、`max_pixel_error`（0〜255）
   - `alpha_match_rate`（透過チャンネル一致度 0.0〜1.0）、`alpha_lost`（元画像に透過があるのに JPEG 等の出力で透過が失われた場合に `true`）
   - `preview_png_base64`（または出力先ディレクトリ指定時のプレビュー PNG パス。`crop` 指定時は指定領域を実デコード画像から切り出した RGBA PNG）
3. 推奨候補 `recommended_index` は次の規則で決まる。
   - `require_alpha` が `true`、または元画像に透過があり透過維持を要求している場合は、`alpha_lost == false` の候補のみを対象にする。
   - `target_max_bytes` 指定時は `within_target_budget == true` の候補のみを対象にする。条件を満たす候補が 1 件も無い場合は `recommended_index: null` とし、予算超過の候補を誤って推奨しない。
   - 対象候補の中から画質（SSIM 優先、同率なら PSNR、さらに同率ならバイト数が小さい方）を優先して選ぶ。
4. 候補一覧が空、`crop` が幅・高さ 0 または画像範囲外、品質/速度が範囲外などの不正入力は明示エラーで拒否する。

**期待結果**: 容量だけでなく実デコード往復の客観画質・透過喪失警告・目標容量判定が 1 回の呼び出しで返り、条件未達時に偽の推奨を返さない。

### 4. CLI・MCP・Tauri IPC で同じ契約を利用できる

1. CLI で `shitateya cli export-image <project.sht> <out.avif> --format avif --quality 75 --speed 6` を実行すると、AVIF 書き出し結果の JSON が返り、有効な `.avif` が保存される。
2. CLI で `shitateya cli compare-export-candidates <project.sht> [--max-bytes N] [--crop x,y,w,h] [--require-alpha] [--out-dir <dir>] [--json]` を実行すると、各候補の容量・削減率・PSNR・SSIM・透過警告・推奨候補が出力され、`--out-dir` 指定時は候補画像とプレビュー PNG が保存される。
3. MCP の `export_image` ツールで `format: "avif"`・`quality`・`speed` が利用でき、`compare_image_export_candidates` ツールが `catalog_discovery.rs`・`docs/agent-guide.md`・`README.md`・ツール数検証テストと完全同期している。
4. Tauri IPC 契約（`ImageExportFormatDto::Avif`、`ExportImageInput.speed`、`compare_image_export_candidates` コマンド）が `src/generated/bindings.ts` に反映されている。

## ボーイスカウト整理（初期調査結論）

- `crates/shitateya-core/src/features/render/` は `domain/`・`application/`・`adapters/` の 3 層がすでに明確に分離されている。
- 複数 feature（`render`・`project`・`asset_library`）および `app/scene3d_bridge` から共通利用する Pure-Rust AVIF コーデック処理は、クロス feature 直接参照を避けるため `crates/shitateya-core/src/shared/avif_codec.rs` へ配置する（既存 `font_catalog.rs` と同じ規約）。
- 比較エンジンの純粋な計算（PSNR / SSIM / 最大画素誤差 / アルファ保持判定 / 予算フィルタ / 推奨候補選定 / クロップ検証）は `crates/shitateya-core/src/features/render/domain/export_compare.rs` へ配置する。
- 構造変更を伴う先行整理や別 Issue 切り出しは不要と判断した。
