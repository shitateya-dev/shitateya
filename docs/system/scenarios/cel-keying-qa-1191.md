# 利用者シナリオ: デジタルタイムシートとクロマ・ルマキー抜きの境界安全・決定性・後方互換（Issue #1191）

## 初期調査とボーイスカウト整理の判断

- **対象範囲**: タイムライン機能ドメイン層のデジタルタイムシート検証・評価・XDTS 変換、およびクロマ・ルマキー抜きの検証・正規化・2D マット処理。
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - 検出した不具合・境界不足はすべて純粋ドメインロジック 2 ファイル内部の入力検査・整数オーバーフロー防止・`-0.0` 正規化・非有限値防御に閉じており、公開契約・層境界・他機能ファイルへの波及はない。
  - 単独で取り消しても他機能に影響しない局所改善であるため、別 Issue 切り出しや先行整理は行わない。
- **色指定形式の事前確認**:
  - キー抜きドメインの `key_color` は 16 進文字列ではなく 0〜255 の RGB 3 要素配列として保持されており、コントラスト調整項目や 16 進色コード文字列の解析処理はこのモジュールには存在しない（`key_color_hex` の厳密解析は別層 `src-tauri/src/headless/keyer_tracking.rs` に存在するため本 Issue の対象外）。そのため仮の文字列解析は追加せず、RGB 数値・しきい値・許容幅・スピル抑制・エッジ処理・プレビュー倍率の数値安全と serde 往復互換を対象とする。

## 登場人物と目的

- **利用者**: デジタルタイムシートのセル指定・コマ打ち・XDTS 入出力や、クロマキー・ルマキーによる背景切り抜きを行う作画・合成担当者および AI エージェント。
- **目的**: 制御文字・不可視文字・非 ASCII 空白・前後空白による重複衝突・整数オーバーフロー・非有限値・`-0.0`・範囲外設定が混入しても、セル配置崩れ・XDTS 往復破損・キー抜き破綻・異常終了が起きず、既存正常データの後方互換を保った決定的な結果または明確なエラー案内を得られること。

## 一本道シナリオと外部観測条件

### シナリオ 1: セル・タイムシートの文字列衛生（`trim()` 前生文字列検査）と前後空白・重複防止

1. レイヤー ID・レイヤー名・セルキー・画像パス・露出参照セルキー・差し替え画像パスに対し、ASCII 制御文字（NUL・改行・タブ・DEL 等）、C1 制御文字、行区切り（U+2028）・段落区切り（U+2029）、BOM（U+FEFF）、非 ASCII 空白（NBSP U+00A0・全角空白 U+3000 等）を含めた入力で `validate()`・`update_cell_image()` を実行する。
2. 前後 ASCII 空白だけが異なりトリム後に衝突するレイヤー ID（`"bg"` と `" bg "`）およびセルキー（`"A1"` と `" A1 "`）、さらに**単独の**前後 ASCII 空白付き `layer.id = " bg "`・`cell_key = " A1 "`（および `run.cell_key = " A1 "`）を含むタイムシートで `validate()` を実行する。
3. ASCII スペースを含む通常の画像パスやレイヤー名（例: `"My Drawings/A1.png"`・`"セル列 1"`）で `validate()` を実行する。
4. **期待結果**:
   - 不正文字を含む入力はすべて `trim()` 前に検出され、エラーとして拒否されること。
   - `update_cell_image()` が失敗したとき、元のタイムシートが変更されないこと。
   - トリム後に衝突する重複レイヤー ID・重複セルキーに加え、単独であっても前後 ASCII 空白を持つ `layer.id`・`cell_key`（XDTS 往復で黙ってトリム変化する値）は `validate()` でエラーとして拒否されること（一方、XDTS 読み込み入口では Issue #855 互換のため生文字列検査後に前後 ASCII 空白をトリムしてから `CelTimesheetSpec` を構築する）。
   - 通常の ASCII スペースを含む有効データは従来どおり受理されること。

### シナリオ 2: セル・タイムシートのコマ番号・尺・FPS・速度変換の整数安全

1. `fps == 0`、`total_frames == 0`、`duration_frames == 0`、`start_frame + duration_frames` の `u32` オーバーフロー、重複区間、総コマ数超過、未登録セルキーを検証する。
2. `validate()` を通さずに `evaluate_frame()` へ `start_frame + duration_frames` が `u32` を超える露出を渡し、先行フレーム（例: `frame_index = 0`）と対象開始以降フレーム（`frame_index >= start_frame`）の双方で評価する。
3. `map_output_frame_to_source_frame()` に `total_frames == 0`・`0.0`・`-0.0`・負値・`NaN`・`±Inf`、および `output_frame > 0` かつ `speed_factor = f64::MAX` 等の乗算オーバーフロー条件を渡す。
4. `shift_exposure_start()` に負方向アンダーフロー・`u32` オーバーフロー条件を渡す。
5. Issue #717 後方互換として、`total_frames = u32::MAX` の有効シートに対する `validate()` と、`25 × 1.16 = 29` 等の小数倍率整数到達コマ算出を確認する。
6. **期待結果**:
   - ゼロ・負値・重複・範囲外・オーバーフローはサイレント丸めやパニックを起こさずエラーとして拒否され、失敗時の状態は不変であること。
   - `evaluate_frame()` は先行フレーム評価時であっても短絡評価でオーバーフローを見逃さず、`checked_add` によりエラーとして拒否すること。
   - `map_output_frame_to_source_frame()` の乗算オーバーフローは `NaN` を経由せず `total_frames - 1` へ安全に収まること。
   - Issue #717 の既存契約（`u32::MAX` 総コマ数の `validate()` 成功および整数到達精度）が維持されること。

### シナリオ 3: XDTS 変換往復の決定性・文字列衛生・範囲検証・後方互換

1. `cel_timesheet_to_xdts_text()` に上限超過（`total_frames = 1_000_001`・`fps = 241`）および上限境界ちょうど（`total_frames = 1_000_000`・`fps = 1`・`fps = 240`）を渡す。
2. XDTS テキストの先頭単一 BOM（U+FEFF）＋CRLF/CR 改行、および前後 ASCII 空白付きセルキー（`" A1 "` 等、Issue #855 互換）を読み込む。
3. 以下のすべての文字列入口に、制御文字・U+2028/U+2029・U+FEFF（ファイル先頭単一 BOM を除く）・非 ASCII 空白（単体／前後混入／空白のみを含む）を混ぜて読み込む。
   - ヘッダー行（二重 BOM・非 ASCII 空白等）
   - `timeTableHeaders[].names[]`（実際に参照される要素・**未使用要素**の双方）
   - `shitateyaCelMeta.layers[].id` および **`shitateyaCelMeta.layers[].name`**
   - `cellAssets` のキー・パス（非文字列値・空/空白のみキー・パスを含む）
   - 外部 `cell_assets` の**外側マップキー（`layer_id`）**・内側セルキー・パス
   - フレーム `values[0]` の文字列
4. 同一マップ内でトリム後に衝突する重複セルキー（`cellAssets` 内 `"A1"` と `" A1 "`、外部 `cell_assets` 内 `"A2"` と `" A2 "`）を含めて読み込む一方、`cellAssets` と外部 `cell_assets` を跨ぐ正規キー上書きも確認する。
5. 以下を検証する：
   - `shitateyaCelMeta` が非オブジェクト・非 null（配列・文字列・数値等）
   - `shitateyaCelMeta.fps` が明示存在かつ非 null で範囲外・非整数（`0`・`-1`・`241`・`12.5`・`"24"`）
   - `zOrder` が明示存在かつ非 null で `i32` 範囲外・非整数・文字列（`1.5`・`"1"`・`i64::MAX`）
   - 明示 `trackNo` が負数・非整数・`usize` 範囲外（64bit でも確実に溢れる `u64::MAX + 1` を JSON 数値として渡す）
   - 対照群として `shitateyaCelMeta` 省略/null、`fps` 省略/null（既定 `24`）、`zOrder` 省略/null（既定 `idx as i32`）、`trackNo` 省略/null（既定 `idx`）
6. 露出順序が順不同な有効タイムシートに対し、XDTS 書き出し→再読込→再書き出しを複数回繰り返す。
7. **期待結果**:
   - 上限超過（`1_000_001`・`241`）は拒否され、上限ちょうど（`1_000_000`・`1`・`240`）は受理されること。
   - 先頭単一 BOM・CRLF/CR・前後 ASCII 空白セルキー（Issue #855）およびメタデータ/`fps`/`zOrder`/`trackNo` 省略・null 時の既定挙動は従来どおり受理されること。
   - 上記 3 の全入口は `trim()` / `filter()` / `is_empty()` / フォールバック処理より**前**に生文字列検査（および `cellAssets` 非文字列・空/空白のみ拒否）を行い、`slug_xdts_layer_id` や `"セル列 N"` への黙った退避・値破棄を起こさずエラーとして拒否すること。
   - 同一マップ内のトリム重複キー、非オブジェクトの `shitateyaCelMeta`、不正明示 `fps`/`zOrder`/`trackNo` はすべてエラーとして拒否され、マップ跨ぎ上書きは従来どおり反映されること。
   - 往復変換を複数回繰り返しても出力 XDTS テキストがバイト単位で一致し、全フレーム評価結果・`hold`・空セル・`cellAssets` が完全に保持されること。

### シナリオ 4: クロマ・ルマキー抜きの境界・非有限値・`-0.0`・ゼロ除算・極端サイズ防御

1. `ClipKeyerSpec::validate()` に対し、全 8 数値項目（`similarity`/`smoothness`/`spill_suppression`/`luma_min`/`luma_max`/`luma_softness`/`edge_feather` は `[0.0, 1.0]`、`edge_choke` は `[-1.0, 1.0]`）へ `NaN`・`±Inf`・範囲外値および境界値（`0.0`・`-0.0`・`1.0`・`-1.0`）を与える。
2. `validate()` を経由しない不正設定（`NaN`・`±Inf`・`-5.0`・`99.0`・`-0.0`）を `apply_clip_keyer_rgba` / `apply_clip_keyer_rgba_scaled` に直接渡し、Chroma（緑・青・赤優位）と Luma（Black / White / Band、`luma_min > luma_max` 逆転含む）を実行する。
3. ゼロ除算境界（`similarity = 0.0`・`smoothness = 0.0`・`luma_softness = 0.0`・`spill_suppression = 0.0/1.0`・`edge_choke = -1.0/-0.0/1.0`・`edge_feather = 0.0/1.0`・`invert = true`）および `preview_scale` 極端値（`NaN`・`±Inf`・`0.0`・`-0.0`・負値・`1e-9`・`100.0`）で実行する。
4. ゼロ幅・ゼロ高さ・巨大寸法（`u32::MAX × 2`）・バッファ不足・`1×1` 極小画像（最大チョーク/フェザー）・`enabled = false`・`bypassed = true` で実行する。
5. 内部純粋関数（`clamp01`・`rgb_to_ycbcr709`・`compute_rec709_luma`・`apply_spill_suppression_rgb`・`compute_chroma_matte_alpha`・`apply_matte_choke_2d`・`apply_matte_feather_2d`・`box_blur_2d`）について、`-0.0` の `+0.0` 正規化（`to_bits() == 0.0_f64.to_bits()`）と非有限 `scale`・非有限キー色座標・running-sum 境界の防御を確認する。
6. **期待結果**:
   - `validate()` は非有限・範囲外を拒否し、有効境界値（`-0.0` 含む）を受理すること。
   - 不正設定の直接評価は、対応するクランプ値／既定値（`NaN`/`±Inf` → `0.0`、範囲外 → 端点 `0.0`/`1.0`/`-1.0`）の基準設定と**バイト単位で完全一致**すること。
   - 極端 `preview_scale` は、`NaN`/`±Inf`/`0.0`/`-0.0`/負値 → `1.0`、`1e-9` → `0.1`、`100.0` → `1.0` の基準出力と**バイト単位で完全一致**すること。
   - `1×1` 極小画像は最大チョーク／フェザー時も非チョーク・非フェザー基準と一致（不透明維持）すること。
   - ゼロ幅・ゼロ高さ・巨大寸法・バッファ不足・`enabled = false`・`bypassed = true` では、入力バッファが**バイト単位で完全に不変**であること。
   - 内部純粋関数で `-0.0` が `to_bits() == 0.0_f64.to_bits()` へ正規化され、非有限 `scale` でもマットが `NaN` 汚染されず、`box_blur_2d` の出力が `[+0.0, 1.0]` に収まること。

### シナリオ 5: キー抜き設定の serde 往復・通常出力ハッシュ不変（後方互換）

1. `{}`（空 JSON）からのデシリアライズ、`{"edge_choke": -0.0}` を含む JSON、および Chroma / Luma（Black・White・Band）・`invert`・`bypassed`・`edge_choke`・`edge_feather` を含む設定の JSON 往復を検証する。
2. 通常の有限パラメータで以下を含む組を実行し、出力 RGBA バイト列の FNV-1a ハッシュを `origin/main` の実測ベースラインと照合する。
   - Chroma（緑・青・赤優位＋スピル抑制＋チョーク＋フェザー）
   - Luma（Black・White・Band）
   - `invert = true`
   - 非 `1.0` の `preview_scale`（例: `0.5`）
   - 小数半径による補間経路（`frac` ブレンドが働く `edge_choke` / `edge_feather`）
3. **期待結果**:
   - 空 JSON は既定値と一致し、`validate()` が成功し、`is_active() == false`・`is_default() == true` であること。
   - `{"edge_choke": -0.0}` はデシリアライズ・`validate()` に成功し、`is_default() == true` かつ出力 RGBA が `0.0` 指定とバイト単位で一致すること（JSON 上の符号付きゼロの保持自体は標準 serde 挙動のままとする）。
   - 全設定の JSON 往復が一致し、上記全組み合わせの出力 RGBA バイト列ハッシュが変更前（`origin/main`）とビット単位で完全一致すること。
