# 利用者シナリオ: 色調補正・部分補正・特定色補正・色カーブ・フィルム表現・並列合成の安全性と実画素品質の保証（Issue #784）

## 初期調査とボーイスカウト整理の判断

- **対象範囲**: `crates/shitateya-core/src/features/timeline/domain/color_pipeline.rs` および `crates/shitateya-core/src/features/timeline/domain/advanced_color.rs`（関連参照のみ `cube_lut.rs` および `src/features/timeline/filmLookEngine.ts`・`src/features/timeline/colorNodeGraphEngine.ts` を読取確認し、変更は対象 2 ファイルに限定）。
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - 両ファイルはいずれも `timeline/domain/` 配下の純粋な色計算・仕様判定ロジックであり、外部 I/O・アダプタ・他 feature への依存はない。
  - 特定した不具合はいずれも各関数内の境界検査（`checked_mul`・端数バッファ保護）・非有限値サニタイズ・`f32` ボックスブラーの負誤差クランプ・`cinema_2383` の非有限 `split_tone` 既定値一致に閉じており、ファイル分割・層移動・公開契約変更を伴わない。
  - JSON での `split_tone` 欠落は既存の `#[serde(default)]` および公開型・`bindings.ts` 不変契約（`advancedEffectsSync.ts` の `dto.splitTone ?? 0` と整合）を維持し、本 Issue では非数・無限大（`NaN`/`±Inf`）の破損値に対する既定値一致（`0.68`）を扱う。
  - オープン中の 10 本の PR（#755 / #767 / #770 / #771 / #773 / #774 / #775 / #776 / #778 / #780）と一切重複しない。
  - 既存の回帰テスト群（`cube_lut_title_hash_709_scenarios.rs`、`color_export_parity_571_scenarios.rs` 等）はすべて保持し、Issue #784 専用の結合シナリオテスト（`crates/shitateya-core/tests/color_science_engine_qa_784_scenarios.rs`）を新規追加する。

## 登場人物と目的

- **利用者**: 映像のカラーグレーディングにおいて、プライマリ色調補正・ノードグラフ（直列／並列）・パワーウィンドウ・HSL クオリファイア・セレクティブカラーカーブ・`.cube` 1D/3D LUT・フィルムルック（ハレーション・ブルーム・プリント仕上げ・シャドウフェード・ビネット・グレイン）を組み合わせてプレビュー確認と書き出しを行う映像制作者。
- **目的**: 破損・非有限・極端な設定値やサイズ不一致・端数バイト付きの画像データが渡されても、強制終了（パニック）・全画面黒潰れ・全画面誤適用・数値あふれ・応答停止・プレビュー／書き出し間の色味食い違いを起こさず、通常の編集操作では正確で再現性のある色変換結果が得られること。

## 共通前提と検証原則

- **非破壊・後方互換**: 正常な有限・範囲内パラメータでの色変換出力は従来と完全一致する。また `evaluate_effective_grade_with_node_graph` の最終 `exposure` クランプ範囲 `[-3.0, 3.0]` は `colorNodeGraphEngine.ts` と一致する既存契約として維持し、JSON 欠落時の `split_tone` `#[serde(default)]` 契約も変更しない。
- **非空虚・実画素検証（最重要）**: `u8` 出力では `f64::NAN as u8 == 0` により `NaN` 画素が黒に隠蔽されるため、全シナリオで **実 RGBA 画素値の変化方向・内外比較・重複領域での合成式一致・輝度／彩度／色相の実測シフト・アルファ不変・端数バイト不変・複数回実行の完全一致（決定論性）** を検証する。
- **実装前 Red → 実装後 Green**: 新設テストは実装前に期待した不具合理由（`Parallel` 端数バッファパニック、`NaN` 露出での黒潰れ、非有限 `rotation_deg` での全画面誤適用、極大寸法でのオーバーフロー／ハング、負のブルーム誤差による `.5` 境界での `u8` 下振れ、非有限値の `is_active` 誤判定、`cinema_2383` の非有限 `split_tone` 既定値不一致、`base` 非有限によるカスタム直列ノード 5 項目の消失）で失敗することを確認してから修正する。
- **外部通信なし・高速実行**: メモリ上のテスト用 RGBA バッファと `.cube` 文字列のみで完結し、全シナリオ合計 15 秒以内に完了する。

---

## シナリオ 1: 並列ノード合成における端数バッファ・異常寸法の安全性と重複領域の実合成結果（クローズ条件 1）

1. **端数バイト付きバッファでの並列合成（パニック防止・端数不変・アルファ不変）**:
   - `ColorNodeTopology::Parallel` でパワーウィンドウ（中央・露出上昇）と HSL クオリファイア（緑色域抽出・色相／彩度調整）を同時に有効化し、`width=4, height=2` に対して端数付きの `rgba.len() = 33, 34, 35`（`4 * 2 * 4 + 1..3`）および最小端数 `width=1, height=1, rgba.len() = 5, 6, 7` で `apply_clip_color_pipeline_rgba` を実行する。
   - **期待結果**:
     - パニックせず完了すること。
     - 末尾の端数バイト（例: `[0xAB]`, `[0xAB, 0xCD]`, `[0xAB, 0xCD, 0xEF]`）が 1 バイトも変更されないこと。
     - 有効画素のアルファ値が保持され、透明画素（`alpha == 0`）の RGB が変更されないこと。
2. **余剰画素付きバッファとゼロ寸法・オーバーフロー寸法**:
   - `width=2, height=2` に `rgba.len() = 20`（5 画素分）を渡した並列合成で、5 画素目（`16..20`）が変更されないこと。
   - `width=0, height=4`、`width=4, height=0`、`width=u32::MAX, height=u32::MAX`（短尺バッファ）でもパニックせず入力バッファが不変であること。
3. **重複画素を含む実画素での並列合成効果（`Serial`・片側排他との識別）**:
   - 8×8 画像に、(a) PW 内かつ緑（重複領域）、(b) PW 内かつグレー（PW のみ）、(c) PW 外かつ緑（HSL のみ）、(d) PW 外かつグレー（非対象）の 4 領域を配置する。
   - `ColorNodeTopology::Parallel` で PW（中央・露出上昇）と HSL（緑抽出・色相シフトまたは彩度低下）を適用し、単体結果 `a`（PW のみ）・`b`（HSL のみ）・`Serial` 結果と比較する。
   - **期待結果**:
     - 重複領域 (a) を含む全画素が `clamp(base + (a - base) + (b - base), 0, 255)` に完全一致すること。
     - 重複領域 (a) で `a` 単体・`b` 単体・`Serial` のいずれとも異なる結果（両差分が加算合成された状態）になること。
     - 非対象領域 (d) は無変更であること。

---

## シナリオ 2: 非有限値・極端値・異常ジオメトリに対する各ステージの耐性とノード保護（クローズ条件 2）

1. **基本色調補正（`apply_base_color_adjustment_rgba`）**:
   - 既知の中間色・有彩色画像（不透明・透明画素混在）に対し、`exposure` / `contrast` / `highlights` / `shadows` / `saturation` / `temperature` / `tint` の各項目に `f64::NAN`, `f64::INFINITY`, `f64::NEG_INFINITY`、および極端有限値（`1e6`, `-1e6`）を与える。
   - さらに **単一項目 `NaN` と有効項目の併存**（例: `exposure = f64::NAN, contrast = 0.5`）を検証し、1 項目が非有限でも他項目の有効な調整がスキップされないことを確認する。
   - **期待結果**:
     - 全項目が非有限値の場合、黒潰れ `(0, 0, 0)` にならず元画素値（中立 `0.0` 相当）がそのまま保持されること。
     - `exposure = 1e6 / -1e6` がそれぞれ境界値 `exposure = 5.0 / -5.0` の結果と完全一致し、他項目の `1e6 / -1e6` が `±1.0` の結果と完全一致すること。
     - `exposure = NaN, contrast = 0.5` が `exposure = 0.0, contrast = 0.5` の結果と完全一致すること。
     - 透明画素（`alpha == 0`）の RGB と全画素のアルファ値が保たれること。
2. **パワーウィンドウ（`apply_power_window_rgba`）**:
   - 非等方形状（`Rectangle`・`Linear`・`radius_x != radius_y` の `Oval`）で `rotation_deg = f64::NAN / ±f64::INFINITY` を与えた場合、全画面にマスク `1.0` が誤適用されず **`rotation_deg = 0.0` と全画素完全一致** すること（ウィンドウ外コーナー画素が不変であること）。
   - `radius_x/y = 0.0 / -1.0 / NaN / Inf`、`feather = 0.0 / -1.0 / NaN / Inf`、`center_x/y = NaN / Inf`、`grade` 各項目 `NaN / ±Inf` でもパニックや全画面黒潰れを起こさず安全にフォールバック・クランプされること。
   - `width = 0` / `height = 0` および極大寸法（`width = 1_000_000, height = 1_000_000`、`u32::MAX × u32::MAX`）と短尺バッファ（`16` バイト）でもハング・オーバーフローパニックせず即座に終了すること。
3. **HSL クオリファイア（`apply_hsl_qualifier_rgba`）**:
   - `hue_center_deg`, `hue_width_deg`, `hue_softness_deg`, `sat_min/max/softness`, `lum_min/max/softness`, `grade` 各項目に `NaN / ±Inf / 負値 / 過大値` を与える。
   - 逆転範囲（`sat_min = 0.9, sat_max = 0.2` および `lum_min = 0.8, lum_max = 0.2`）では、中間彩度画素（例: `s ≈ 0.5`）・低彩度画素（`s ≈ 0.05`）・高彩度画素（`s = 1.0`）を並べ、**正順範囲（`0.2..0.9` / `0.2..0.8`）と全画素完全一致** し、中間画素のみが変化し範囲外画素が不変であることを検証する。
   - `width = 0` / `height = 0` および極大寸法（`u32::MAX × u32::MAX`）と短尺バッファでもオーバーフローパニックせず即座に終了し、不透明度が保持されること。
4. **セレクティブカラーカーブ（`apply_color_curves_rgba`）**:
   - 非有限座標・値（`NaN`, `±Inf`）を含む制御点、単一点、重複近接点、極端な `y = ±100.0` を `hue_vs_hue` / `hue_vs_sat` / `hue_vs_lum` / `lum_vs_sat` に与え、さらに端数バイト付きバッファ（`rgba.len() = 19`）で実行する。
   - **期待結果**: パニック・黒潰れなし、端数バイトとアルファが不変、全非有限点のみのカーブでは画素が不変であること。
5. **フィルムルック（`apply_film_look_rgba`）**:
   - `halation_strength/threshold/spread/hue_shift`, `bloom_strength/radius`, `grain_amount`, `warmth`, `shadow_fade`, `vignette`, `split_tone` に `NaN / ±Inf / 負値 / 過大値` を与えても OOM・カーネル爆発・パニック・黒潰れが起きないこと。
   - `width = 0` / `height = 0` / 短尺バッファ / 極大寸法（`width = 1 << 31, height = 1 << 31` で 64bit の `pixel_count * 4` が `0` にラップする境界、および `u32::MAX × u32::MAX`）でもオーバーフローパニック・OOM せず即座に終了すること。
   - 透明画素（`alpha == 0`）の RGB と全画素のアルファ値が保持されること。
   - **負のブルーム誤差（実画素 Red→Green 検証）**: 明るい白帯に隣接する非ゼロ暗部を持つ横幅の広い画像（例: `512 × 32`）に対し、**暗部の出力値がちょうど `.5` の丸め境界上（または直上）に乗る `shadow_fade` / `warmth` 等との組み合わせ** を用いてブルームを適用し、未修正の `f32` スライディングボックスブラーの負丸め誤差による `u8` の `-1` 下振れ（Red）がクランプ修正後に完全に解消される（全暗部画素で `out_ch >= bloom_off_ch`）ことを確認する。
6. **ノードグラフ合成（`evaluate_effective_grade_with_node_graph`）**:
   - プライマリノード有効状態で `base` の全 5 項目（`exposure`, `contrast`, `saturation`, `temperature`, `tint`）に `f64::NAN` および `f64::INFINITY` を与え、それぞれに有効な `SerialCustom` ノード差分（例: `exposure = 1.0`, `contrast = 0.4`, `saturation = -0.3`, `temperature = 0.5`, `tint = -0.2`）を重ねる。
   - **期待結果**: いずれの項目も `NaN`/`Inf` に巻き込まれて `0.0` に消失せず、カスタムノードの有効差分値がそのまま保持されること。
   - 正常な有限 `base.exposure = 4.0` にデフォルト 4 ノードグラフを適用した場合は既存契約どおり `3.0` にクランプされること。

---

## シナリオ 3: 実画素色変換の正確性・決定論性・`cinema_2383` 非有限既定値一致（クローズ条件 3）

1. **`.cube` 1D / 3D LUT の検証と実画素変換（既存 `cube_lut` 契約の統合確認）**:
   - 異常系: `LUT_3D_SIZE 0 / 1 / 10000`、`LUT_1D_SIZE 0 / 1 / 1_000_000`、`DOMAIN_MIN >= DOMAIN_MAX`、`DOMAIN_MIN/MAX` やテーブル内の `NaN`/`Inf`、行数不足・行数超過がすべて `Err` で拒否されること。
   - 正常系: 恒等 3D LUT（2×2×2）が RGB 入力を最大誤差 1 以内で再現すること、色反転・ティント 3D LUT が赤／青／白を期待色へ反転・偏色させること、1D LUT および CRLF・UTF-8 BOM・`#` コメント・引用符付きタイトル内 `#` を含む `.cube` で `parsed.title` が途中で切り捨てられないこと・不透明度が保持されること。
2. **パワーウィンドウの内外・反転マスク（Oval / Rectangle / Linear）**:
   - 一様なグレー画像に対し露出上昇ウィンドウを適用した際、中心画素は確実に明るくなり、ウィンドウ外コーナー画素は元値を保つこと。`invert = true` では逆にコーナー画素が明るくなり中心画素が元値を保つこと。
3. **HSL クオリファイアの対象色域分離**:
   - 赤画素・緑画素・青画素を並べた画像で、緑（hue=120°）を対象に色相シフト（例: `+60°`）または彩度低下を適用し、緑画素のみが大きく変化し、赤・青画素は変化しないこと。`invert = true` で逆側が変化すること。
4. **フィルムルックのハレーション・モノクロ・決定的グレイン**:
   - 暗背景の中央に高輝度白ブロックを置いた画像にハレーションを適用し、白ブロック周辺の暗部画素が赤橙色（`R` の増加量 > `G` の増加量 > `B` の増加量）に持ち上がること。
   - 同一 `frame_seed` で 2 回実行した結果が全バイト完全一致し、異なる `frame_seed`（`film_grain_frame_seed` で異なる時刻）ではグレインパターンが変化すること。
5. **`cinema_2383` プリセットの非有限 `split_tone` 既定値一致**:
   - `preset_id = Some("cinema_2383")` かつ `split_tone = f64::NAN`（または `±f64::INFINITY`）を `FilmLookSpec::normalized()` に渡した場合、`filmLookEngine.ts` と同じ `0.68` にフォールバックすること（他プリセットでは `0.0`）。また有限の `split_tone = 0.0` は利用者の明示指定として `0.0` のまま保持されること。
   - `apply_film_look_rgba` に `preset_id = Some("cinema_2383")`・`split_tone = f64::NAN` を渡したとき、暗部はティール方向（`B > R`）、明部はウォーム方向（`R > B`）に実画素がシフトすること。

---

## シナリオ 4: 異常値のみを含む補正設定の有効判定の整合性（クローズ条件 4）

1. **`SerialCustomGradeDelta::is_modified()` / `HslQualifierGrade::is_active()` / `PowerWindowGrade::is_active()`**:
   - いずれも `NaN`・`+Inf`・`-Inf` のみを含む場合に `false` を返し、有限かつしきい値超の調整値を含む場合に `true` を返すこと。
2. **`ColorCurvesSpec::has_active_effect()`**:
   - `enabled = true` で 4 カーブ（`hue_vs_hue` / `hue_vs_sat` / `hue_vs_lum` / `lum_vs_sat`）それぞれにおいて、非平坦点が `(NaN, 0.8)`・`(Inf, 0.8)`・`(0.5, Inf)`・`(0.5, -Inf)`・`(0.5, NaN)` のみの場合は `false` を返し、有限な非平坦点（例: `(0.5, 0.6)`）を含む場合に `true` を返すこと。
3. **`ClipAdvancedColorSpec::is_active()`**:
   - 異常値のみの `power_window` / `hsl_qualifier` / `color_curves` / `SerialCustom` ノードでは `false` を返し、不要な再描画・キャッシュ無効化を起こさないこと。

---

## 検証コマンド一覧（クローズ条件 5）

- `python3 scripts/arch-check.py`
- `cargo fmt --all -- --check`
- `cargo clippy --workspace --all-targets -- -D warnings`
- `cargo test -p shitateya-core --test color_science_engine_qa_784_scenarios`
- 既存の色調・LUT・書き出し一致テスト群（`cube_lut_title_hash_709_scenarios`、`color_export_parity_571_scenarios` 等）
- `export_bindings` 実行後の `git diff --exit-code src/generated/bindings.ts`
