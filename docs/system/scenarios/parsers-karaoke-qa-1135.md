# 利用者シナリオ：3Dモデル解析とカラオケ字幕計算の境界値・異常値耐性・仕様整合（Issue #1135）

## 背景

外部ツールや配布サイトから入手した 3D モデル素材（`.obj` / `.mtl` / `.stl` / `.gltf` / `.glb`）を取り込む場面、および音楽に合わせて文字単位・単語単位・スイープ演出で光るカラオケ字幕の時刻・文字割り・スタイルを組む場面において、既存の QA 修正（#727 / #785 / #808 / #879 / #947）後も以下の実不具合・境界欠陥が残存している。

### 3D モデル解析（`scene3d/domain/parsers.rs`）

1. **パストラバーサル・危険 URI 素通り（セキュリティ）**：
   - `extract_obj_mtllibs` / `extract_mtl_map_kd_paths` / `resolve_gltf_uri_bytes` が、`../` 親ディレクトリ脱出、`..\` バックスラッシュ脱出、絶対パス（`/etc/passwd`, `C:\...`, `C:/...`）、`file:/etc/passwd`・`http:example.com` のような `://` を含まない URI スキーム、NUL バイト・制御文字、パーセントエンコード後の脱出（`..%2fsecret.bin`）や不正 UTF-8 パーセントエンコード（`%FF%FE`）を拒否していない。
   - 呼び出し元の `scene3d_bridge.rs` は戻り値をそのまま `parent_dir.join(...)` して `fs::read` する（`scene3d/application/flows/mod.rs` も `join_relative_path` へ渡す）ため、悪意ある 3D 素材が任意ファイルを読み込む経路になる。
2. **制御文字入りモデル名の素通り**：
   - ASCII STL は制御文字を含む `solid` 名を除外しているが、OBJ（`o` / `g`）と glTF（`mesh.name` / `node.name`）では制御文字（`\0`, `\x1b`, `\x07` 等）を含む名前がそのまま `Mesh3D::name` に入る。また OBJ で最初に宣言した名前がたまたま `default_name` と一致すると後続の `g` / `o` で上書きされる。
   - glTF で `mesh.name` が空白のみ／制御文字入りで無効な場合、`node.name` へのフォールバックも行わない。
3. **極大座標での法線・巻き順反転計算オーバーフローと `-0.0` 残存**：
   - `parse_obj_str` / `parse_binary_stl_bytes` / `parse_ascii_stl_str` / `compute_crease_smooth_normals` / `recompute_normals_for_range` の面法線外積・角重み計算が `f32` のままのため、辺長 `1e20` 級の非退化三角形で `Inf`/`NaN` に溢れ、`Vec3::UNIT_Z` や宣言法線へ誤フォールバックする。
   - `build_mesh_from_gltf_doc` の `flip_winding` 行列式 `c0.dot(c1.cross(c2))` も `f32` 計算のため、行列式が `f32` で `Inf - Inf = NaN` に破綻する極大負行列（例：`c0 = [1e20, 1e20, 0], c1 = [2e20, 1e20, 0], c2 = [0, 0, 1e20]`、厳密値 `-1e60 < 0`）で巻き順反転を取りこぼす。
   - `parse_mtl_str`（`Kd`, `Ke`, `d`, `Tr`, `Pm`, `Pr`, `Ns`）、glTF `emissive_factor`、`base_color_factor`、`metallic_factor`、`roughness_factor`、`alpha_cutoff`、および float `COLOR_0` で `-0.0` が `+0.0` に正規化されず残る。
4. **glTF 2.0 / GLB 仕様違反・サイレント欠損・未検証テクスチャ混入**：
   - `parse_glb_bytes_with_texture_decoder` で `buffers[1..]` の `uri: None` が buffer #0 用の BIN チャンクを黙って再利用する。
   - `doc.scene` が存在しないシーン番号（`idx >= doc.scenes.len()`）を指すとき、黙って `scenes[0]` へフォールバックする。
   - `NORMAL` / `TEXCOORD_0` / `COLOR_0` の要素数が `POSITION` と不一致でも黙って既定値で穴埋めする。
   - `prim.material` が範囲外（`>= materials.len()`）でも黙って `None` にする。
   - `GLTF_MODE_TRIANGLES` のインデックス数が 3 の倍数でないとき余剰インデックスを黙って切り捨てる。
   - `parse_obj_str_with_materials_and_textures` に未検証（`validate()` 失敗）の `MeshTexture3D` が渡ると、`mesh.validate()` 全体が失敗する。
5. **`u32` インデックス変換・`checked_mul` 防御漏れ（防御実装）**：
   - `expand_gltf_primitive_indices` の `(raw.len() - 2) * 3` や、`as u32` キャストによる暗黙切り捨てが残り、`checked_mul` / `u32::try_from` / `checked_add` による明示エラー化が徹底されていない（※ 4GB〜70GB 級の入力を必要とするためシナリオテストでは未検証範囲として明記）。

### カラオケ字幕計算（`timeline/domain/karaoke.rs`）

1. **XML 1.0 禁止制御文字による SVG 消失**：
   - `escape_xml` が XML 1.0 で禁止される制御文字（`U+0000..=U+0008`, `U+000B`, `U+000C`, `U+000E..=U+001F`）を通過させるため、テキストやフォント名に含まれると SVG 全体がパースエラーとなり字幕が丸ごと消失する。
2. **`sanitize_f64` の `-0.0` 残存**：
   - `(-0.0_f64).clamp(0.0, 1.0)` が IEEE 754 仕様上 `-0.0` を返すため、正規化ヘルパを通しても符号ビットが負のゼロのまま残る。
3. **`KaraokeSubtitleSpec::is_active()` の `±Inf` 誤判定**：
   - `self.letter_spacing_em.abs() > 1e-4` が `±Inf` で `true` を返し、実質無効な `Off` スペックがアクティブ扱いになる。
4. **未検証の極端 `font_size` による SVG 破綻**：
   - `SubtitleStyle::validate()` の仕様は `font_size: 8..=240` だが、`compute_karaoke_layout` / `build_karaoke_subtitle_svg_with_font`（`Off` 含む）/ `reflow_karaoke_cue_for_safe_margin` が `font_size` を `8..=240` にクランプしておらず、`0` や `u32::MAX` が直渡しされると破綻した `font-size` が出力される。
5. **過長トークン再分割時の `custom_token_weights` 汚染・膨張**：
   - `reflow_karaoke_cue_for_safe_margin` の Step 3 で `orig_w` をサニタイズせずに引き継ぐため、未分割トークンに `NaN`/`Inf`/負値が残留し、`orig_w = 100.0`（上限 `20.0` 超）を分割すると分割後の重み和が上限を超えて時間配分が膨張する。負値や `0.0` も分割時は `0.1` に化けて未分割時の既定重みフォールバックと矛盾する。
   - さらに `orig_w = None`（重み配列がトークン数より短い場合）に 20 文字超のパートへ分割すると未クランプの `token_default_weight` がそのまま入り `20.0` を超え得る。
6. **`composite_karaoke_sweep_frame_rgba` の極端有限座標および近接逆転矩形**：
   - `left_x = -1e308, right_x = 1e308`（有限値）のとき `right_x - left_x` が `+Inf` になり、`progress = 0.5` で `sweep_x = +Inf -> x1 = w`（全画素ハイライト）へ破綻する（本来は `sweep_x = 0.0 -> x1 = 0`）。
   - 近接逆転矩形（例：`left_x = 4.9, right_x = 4.1, progress = 0.5`）では `sweep_x = 4.5` となり `x0 = floor(4.9) = 4, x1 = ceil(4.5) = 5` で 1px 描画され得る。
7. **`start_ms == end_ms == u32::MAX` 時の進捗矛盾**：
   - `evaluate_karaoke_cue_state` で全トークンが `Passed (progress = 1.0)` と評価されるのに、`cue_progress` と `line.sweep_progress` が `0.0` のまま矛盾する（`wrap_evaluated_karaoke_lines_for_width` 内の `sweep_progress` 再計算も同形のため併せて整合させる）。
8. **連続開き括弧の分断**：
   - `tokenize_line_word_mode` で `「「あ」」` のように開き括弧が連続すると、2 個目の開き括弧で直前を `flush` してしまい `「` だけの独立トークンが作られる。
9. **`push_styled_text_element` の `faux_bold_px` 非有限ガード漏れ（防御実装）**：
   - 念のため `faux_bold_px` も有限範囲 `[0.0, 48.0]` へ防御する（※ 現経路では `compute_karaoke_layout` が有限値を渡すため防御実装・未検証範囲として明記）。

## 対象範囲（厳密 4 ファイル）

- `docs/system/scenarios/parsers-karaoke-qa-1135.md`
- `crates/shitateya-core/src/features/scene3d/domain/parsers.rs`
- `crates/shitateya-core/src/features/timeline/domain/karaoke.rs`
- `crates/shitateya-core/tests/parsers_karaoke_qa_1135_scenarios.rs`

## ボーイスカウト整理判断

- **結論**：局所対応のみ（先行別 Issue 切り出し不要）。
- **根拠**：変更対象は上記 2 ドメインモジュール内に閉じた境界・数値安全・仕様整合・パストラバーサル防御であり、公開 API・serde 互換性・層構造を変えない。両ファイルの行数規模やアダプタ層でのパス検証二重化整理は本丸の不具合修正と独立した構造負債であるため本丸には混ぜない。

## シナリオ手順と外部観測条件

### S1. 3D 付属パス・外部 URI のパストラバーサル／危険参照拒否と正常相対パス保持
1. `extract_obj_mtllibs` と `extract_mtl_map_kd_paths` と `parse_mtl_str_with_textures` に対し、以下を混在させた `.obj` / `.mtl` を入力する：
   - 親脱出：`../secret.mtl`, `textures/../../secret.png`, `..\secret.mtl`, `dir\..\secret.png`
   - 絶対パス・ドライブレター：`/etc/passwd.mtl`, `\windows\win.ini.png`, `C:\secret.png`, `C:/secret.mtl`
   - URI スキーム：`file:/etc/passwd.mtl`, `file:///etc/passwd.png`, `http:example.com/a.png`
   - 制御文字：`bad\0name.mtl`, `bad\tname.png`, `bad\x1b.png`
   - 正常相対パス：`std.mtl`, `sub/mat.mtl`, `model..v2.mtl`, `prop #2.mtl`, `UPPER #3.MTL`, `textures/wood  #2.png`, `v1.png_pack/glow #4.png`, `./emit.png`
2. **観測結果**：危険パスはいずれも返却・`load_texture` コールバック呼び出しから完全に除外され、ファイル名中に `..` を含む `model..v2.mtl` や `#`・連続空白・大文字拡張子・サブディレクトリ・`./` を含む正常相対パスのみが正確に保持・ロードされること。
3. `parse_gltf_bytes_with_resolvers` に対し、バッファ URI および画像 URI に以下を指定する（リゾルバ呼び出し回数も記録する）：
   - `../secret.bin`, `..%2fsecret.bin`, `..%2F..%2Fetc%2Fpasswd`, `..\\secret.bin`, `/etc/passwd`, `C:/secret.bin`, `file:/etc/passwd`, `http:example.com/a.bin`, `buf%00.bin`, `bad%FF%FE.bin`
   - **観測結果**：バッファ URI はすべて `resolve_uri` が **0 回** 呼ばれたうえで `Err(Scene3DError::ParseError(_))` で拒否されること。画像 URI でも危険 URI では `resolve_uri` が **0 回** のまま安全に除外されること。
   - **非退行**：`sub/mesh.bin`、`./mesh.bin`、`model..v2.bin`、非 ASCII URI `あいう.bin`、有効な `data:` base64 URI は従来どおり `Ok` で解析できること。

### S2. 3D 形式パーサの制御文字名防御・極大座標法線・極大負行列巻き順・`-0.0` 正規化
1. **制御文字名防御と名前確定規則**：
   - OBJ で `o Bad\x07Name` の後に `g GoodName` が来た場合は制御文字入り `o` を無視し `default_name` を維持するか、最初の有効名 `GoodName` を採用する一貫したルールとし、本仕様では **制御文字を含まない最初の有効名を採用（すべて無効なら `default_name`）** する。また `o default`（有効名）の後に `g other` が来ても先に明示した `default` が上書きされないこと。
   - glTF で `mesh.name = "Bad\0Name"` かつ `node.name = "ValidNode"` の場合は制御文字を含まない `"ValidNode"` を採用し、両方制御文字入り（例：`"Bad\nName"`）の場合は `default_name` を維持すること。
2. **極大座標（`1e20`）非退化三角形の法線計算**：
   - 辺長 `1e20` 級の非退化三角形（XZ 平面で厳密法線向きが `+Y`）を OBJ・Binary STL・ASCII STL・法線なし glTF の各パーサで読み込む。
   - **偽グリーン防止**：Binary STL・ASCII STL の宣言法線は `+Y` 以外の **`(0, 0, 1)`** とする。単一三角形でも `compute_crease_smooth_normals` および `recompute_normals_for_range` の両方が `f64` で外積・角重みを計算すること。
   - **観測結果**：`+Z` フォールバックにならず、全頂点が有限・単位長（`|n| = 1.0 ± 1e-4`）かつ **`normal.y > 0.99`** の正確な `+Y` 法線が得られること。
3. **glTF 負の極大行列の巻き順反転**：
   - 行列式計算が `f32` で `Inf - Inf = NaN` へ破綻する `matrix`（`c0 = [1e20, 1e20, 0], c1 = [2e20, 1e20, 0], c2 = [0, 0, 1e20]`、厳密行列式 `-1e60 < 0`）をノードに設定し、`world_pos` が有限値に収まる頂点（例：`(0, 0, 0), (1, 0, 0), (0, 1, 0)`）で解析する。
   - **観測結果**：`flip_winding` が正しく `true` と判定され、正行列（例：単位行列）時の三角形頂点順 `[v0, v1, v2]` に対して反転した **`[v0, v2, v1]`** となること。
4. **`-0.0` の `+0.0` 正規化（上書きしない独立マテリアル検証）**：
   - `parse_mtl_str` に独立した `newmtl` ブロックでそれぞれ以下を渡す：
     - `m_kd`: `Kd -0.0 -0.0 -0.0`
     - `m_ke`: `Ke -0.0 -0.0 -0.0`
     - `m_d`: `d -0.0`（`base_color.a == 0.0` かつ `is_sign_positive()`）
     - `m_pm`: `Pm -0.0`
     - `m_tr`: `Tr -0.0`（非退行：`base_color.a == 1.0`）
     - `m_pr`: `Pr -0.0`（非退行：`roughness == 0.04`）
     - `m_ns`: `Ns -0.0`（非退行：`roughness == 0.95`）
   - glTF マテリアルに `baseColorFactor: [-0.0, -0.0, -0.0, -0.0]`、`metallicFactor: -0.0`、`roughnessFactor: -0.0`、`alphaMode: "MASK", alphaCutoff: -0.0`、`emissiveFactor: [-0.0, -0.0, -0.0]`、および float `COLOR_0` に `[-0.0, -0.0, -0.0, -0.0]` を渡す。
   - **観測結果**：結果の全該当 `f32` 成分が `is_sign_positive()`（`-0.0` が 0 件）であること。

### S3. glTF 2.0 / GLB 仕様整合・サイレント欠損防止・OBJ 未検証テクスチャ防御
1. GLB で `buffers: [{ byteLength: 36 }, { byteLength: 36 }]`（`buffers[1].uri` が `None`）の場合、buffer #0 用の BIN チャンクを黙って使い回さず `Err(Scene3DError::ParseError(_))` で拒否すること。
2. glTF で `scene: 5` のように `scenes` 配列範囲外のシーン番号を指定した場合、`scenes[0]` へ黙ってフォールバックせず `Err(Scene3DError::ParseError(_))` で拒否すること。
3. glTF プリミティブで `NORMAL` / `TEXCOORD_0` / `COLOR_0` の `count` が `POSITION` の `count` と不一致（少ない場合および多い場合の両方）の場合、既定値で穴埋めせず `Err(Scene3DError::ParseError(_))` で拒否すること。
4. glTF プリミティブで `material: 99`（`materials.len()` 以上）を指定した場合、黙って `None` にせず `Err(Scene3DError::ParseError(_))` で拒否すること。
5. glTF プリミティブの `mode: 4`（`TRIANGLES`）でインデックス数が 4（3 の倍数でない）の場合、余剰インデックスを黙って切り捨てず `Err(Scene3DError::ParseError(_))` で拒否すること。
6. `parse_obj_str_with_materials_and_textures` に対し、テクスチャ 0（1×1 なのに `pixels.len() == 1` の不正テクスチャ）を参照する `mat_bad` と、テクスチャ 1（有効な 1×1 RGBA テクスチャ）を参照する `mat_good` の両方を `usemtl` で三角形に適用した OBJ を渡す。
   - **観測結果**：`Ok` が返り、`mesh.textures.len() == 1`（正常テクスチャのみ残存）、`mat_bad` 側の `base_color_texture == None`、`mat_good` 側の `base_color_texture == Some(0)` へ正しくリマップされ、`mesh.validate().is_ok()` であること。

### S4. カラオケ字幕の XML 1.0 制御文字除去・`-0.0` 正規化・`is_active` 有限判定・`font_size` クランプ
1. 歌詞本文および `resolved_font_family` に XML 1.0 禁止制御文字（`\u{0000}`, `\u{0007}`, `\u{0008}`, `\u{000B}`, `\u{000C}`, `\u{001B}`, `\u{001F}`）を含め、`Off` / `Word` / `Char` / `Sweep` の各モードで `build_karaoke_subtitle_svg_with_font` および `build_karaoke_sweep_render_plan` を実行する。
   - **観測結果**：返却 SVG に XML 1.0 禁止制御文字が 1 文字も含まれず、通常の表示文字（例：`今日`, `晴れた`, `Sans`）が失われずに保持されること。
2. **`-0.0` 正規化の実経路検証**：
   - `karaoke.rs` 内の `sanitize_f64` 適用結果が `-0.0` にならないことを直接確認する（`karaoke.rs` のモジュール内確認または公開境界での観測：具体的には、`sanitize_f64(-0.0, fallback, 0.0, 1.0)` および `effective_karaoke_letter_spacing_px` に `letter_spacing_em = -0.0, style.letter_spacing = -0.0` を渡した値が `is_sign_positive()` であること）。
   - あわせて `style.offset_x = -0.0, style.offset_y = -0.0, style.outline_width = -0.0, style.background_opacity = -0.0, spec.letter_spacing_em = -0.0, spec.active_pill_opacity = -0.0, spec.unreached_opacity = -0.0` を渡した全 4 モード SVG に `"-0.0"` が出現せず、`offset_x`/`offset_y = -0.0` 時は `+0.0` 相当の有限座標で正常描画されること。
   - ※ 公開 SVG 経路では `> 0.01` 等の閾値により `-0.0` 属性自体が出ないため、`sanitize_f64` の符号ビットはモジュール境界で直接検証する。
3. `KaraokeSubtitleSpec { karaoke_mode: KaraokeMode::Off, letter_spacing_em: f64::INFINITY, .. }` および `f64::NEG_INFINITY` / `f64::NAN` で `is_active() == false` であること。一方、有限の `letter_spacing_em = 0.05` では `is_active() == true` であること。
4. **極端 `font_size` クランプ（`active_scale` との整合）**：
   - `style.font_size = 0` および `style.font_size = u32::MAX` を直接 `build_karaoke_subtitle_svg_with_font`（全 4 モード・`active_scale = 1.05` および `1.25`）と `build_karaoke_sweep_render_plan` へ渡す。
   - **観測結果**：全 SVG の `font-size="..."` 属性値をすべてパースし、以下を満たすこと（`font_size = 42` 等の通常値は無変更）：
     - `Off` / `Sweep` モード：`8.0 * scale ..= 240.0 * scale`（丸め誤差 `0.02` 許容）
     - `Word` / `Char` モード：非 Active トークンは `8.0 * scale ..= 240.0 * scale`、Active トークンを含む全要素は `8.0 * scale ..= 240.0 * scale * active_scale.clamp(1.0, 1.25)`（丸め誤差 `0.02` 許容）
   - `build_reframed_sequence_for_variant` 経由では `aspect_reframe.rs` が先に `8..=240` へクランプするため、公開経路での結果が `8..=240` に収まることも併せて非退行確認する（`reflow_karaoke_cue_for_safe_margin` 自体は `pub(crate)` のため、直接呼び出し時の防御は実装とモジュール境界で担保する）。

### S5. カラオケ再分割時の `custom_token_weights` 安全性・Sweep 極端座標・`u32::MAX` 時刻整合・連続開き括弧
1. 過長トークンを含み `build_reframed_sequence_for_variant` 経由で `reflow_karaoke_cue_for_safe_margin` の Step 3（トークン分割）が発動するケースで、以下の 2 パターンを実行する：
   - **パターン A（異常値混在）**：`custom_token_weights` に `[100.0, f64::NAN, -5.0, f64::INFINITY, 0.0]` を渡す。
     - **観測結果**：再分割後の `custom_token_weights` の全要素が有限かつ **`[0.1, 20.0]`** に収まること。上限超 `100.0` の過長トークン分割後の重み和が **`<= 20.0 + 1e-6`** であること（重み膨張防止）。未分割トークンの `NaN`/`-5.0`/`Inf`/`0.0` もデフォルト重み相当の正の有限値（`[0.5, 20.0]`）へ正規化されること。
   - **パターン B（重み配列短縮＋20 文字超トークン分割）**：`custom_token_weights` に 1 要素だけ渡し、2 番目の過長トークン（`orig_w == None`）が分割されるケースでも、追加された重み要素が有限かつ **`[0.1, 20.0]`** に収まること。
   - **非退行**：Step 3 未発動の通常重みはそのまま保持されること（`video_multiaspect_459_scenarios.rs` の契約維持）。
2. `composite_karaoke_sweep_frame_rgba` の極端座標・近接逆転矩形・非退行補間：
   - `left_x = -1e308, right_x = 1e308, progress = 0.5`（幅 `w = 8`）：オーバーフロー回避後の補間位置 `sweep_x == 0.0` となり `x1 == 0`、**全画素が `base_rgba` を維持**すること（修正前の `Inf -> x1 = w` 全画素ハイライトは NG）。
   - 逆転矩形（`left_x = 1e308, right_x = -1e308` **および** 近接逆転 `left_x = 4.9, right_x = 4.1`、`progress = 0.5`）：いずれも 1px も上書きせず**全画素が `base_rgba` を維持**すること。
   - 非退行のはみ出し矩形（`left_x = -4.0, right_x = 4.0, w = 8, progress = 0.5`）：先クランプせず `sweep_x == 0.0` となり、**`px(0, 0)` と `px(1, 0)` が `base_rgba` のまま**であること。
3. `cue.start_ms == u32::MAX && cue.end_ms == u32::MAX && playhead_ms == u32::MAX` のとき、`evaluate_karaoke_cue_state` の全トークンが `Passed (1.0)` であることに整合し、`cue_progress == 1.0` かつ全行の `sweep_progress == 1.0` であること。また長文折り返し（`wrap_evaluated_karaoke_lines_for_width` 発動）時も全行の `sweep_progress == 1.0` であること。
4. `tokenize_subtitle_for_karaoke("「「今日」」", KaraokeMode::Word, 0, 2_000, None)` において、`「` のみの孤立トークンが発生せず、開き括弧が後続語へ正しく結合されること。
