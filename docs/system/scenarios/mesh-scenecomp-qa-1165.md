# 利用者シナリオ：3Dモデル形状生成・検証とシーン構成プリセットの境界・数値/文字列安全・後方互換（Issue #1165）

## 背景

3D モデル形状（`scene3d/domain/mesh.rs`）の生成・検証・変形・法線計算・テクスチャサンプリング、および複数素材シーン構成プリセット（`presets/domain/scene_composition.rs`）の検証・時間解決・内蔵プリセット展開において、既存の QA 修正（#615 / #727 / #817 / #947）後も以下の実不具合・境界欠陥が残存している。

### 3D モデル形状（`scene3d/domain/mesh.rs`）

1. **`MeshTexture3D::sample_bilinear` の極小負 UV 丸め込み誤差と座標精度低下**：
   - `uv.x - uv.x.floor()` を `f32` で計算するため、極小負座標（例：`-1e-8_f32`）が `f32` 丸めにより `1.0_f32` へ化け、`[0.0, 1.0)` 契約を破る。
   - テクスチャ座標・小数補間係数も `f32` 計算のままで、幅・高さが大きいテクスチャでの精度低下や `x0_i`/`y0_i` の範囲外リスクがある。
2. **`MeshMaterial3D::validate` および `Mesh3D::validate` の負色・制御文字・インデックス変換漏れ**：
   - `MeshMaterial3D::validate` が `emissive_factor < 0.0` を拒否する一方、`base_color` の RGB 負値・`emissive` の RGB 負値を通過させる（HDR 値 `> 1.0` は後方互換のため維持する必要がある）。
   - `Mesh3D::validate` が `self.name` 内の制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を通過させ、また `v.color` の負値や `v.color.a > 1.0` も検証していない（HDR 値 `v.color.{r,g,b} > 1.0` および空の `self.name` は後方互換のため維持する）。
   - テクスチャ・頂点・三角形材質インデックスの `as usize` 変換を `usize::try_from` ベースの安全な境界検査に揃えていない（32bit 環境を含む整数安全性）。
3. **プリミティブ生成・境界正規化・法線再計算・立体文字の `-0.0` 残存**：
   - `create_cube_mesh`・`create_cylinder_mesh`・`create_extruded_text_mesh` が `-Vec3::UNIT_X` / `-Vec3::UNIT_Y` / `-Vec3::UNIT_Z` により `-0.0` 成分を含む法線を生成する。
   - `normalize_to_bounds`・`recompute_smooth_normals`・その他プリミティブビルダーでも `-0.0` が残留し得る。
4. **`create_extruded_text_mesh` の制御文字・不可視文字混入および極端字間による退化三角形**：
   - `config.text` に制御文字（`\0`, `\x07`, `\x1b`, `\n`, `\r`, `\t`, `\x7f`, C1 `\u{0080}..=\u{009f}`）・`\u{2028}`・`\u{2029}`・`\u{feff}` が含まれても `trim()` で除去・拒否されず、`mesh.name` への制御文字混入や不可視文字（`\u{feff}` 等）の塗りつぶしブロック生成が起きる。
   - 極端に大きい `letter_spacing`（例：`height = 1.0, letter_spacing = 1e35, text = "AB"`）では既存の有限値検査をすべて通過するが、`x0 + cell == x0` のように `f32` 精度が失われて面積ゼロの退化三角形へ崩壊する。
   - `config.letter_spacing = -0.0` も正のゼロへ正規化されていない。

### シーン構成プリセット（`presets/domain/scene_composition.rs`）

1. **文字列衛生の不備（制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` のすり抜け・未検証フィールド）**：
   - `SceneSlotSpec::validate` の `slot_key` / `label` と `SceneCompositionPreset::validate` の `name` は `'\0'` しか拒否しておらず、他の C0/C1/DEL 制御文字や `\u{2028}`・`\u{2029}`・`\u{feff}` が通過する。
   - `accepted_kinds`・`fit_mode`・`blend_mode`・`transition_in` は `.trim()` 後に許可リスト照合するため、前後へ `\n` / `\r` / `\t` / `\u{2028}` / `\u{2029}` を混ぜた値がすり抜ける。
   - `SceneCompositionPreset::description` と `SceneCompositionPreset::tags` は一切検証されておらず、制御文字・不可視文字・空／空白のみタグが通過する（空の `description`・空の `tags` 配列・正当な前後空白付き `name`/`label` は既存互換のため維持する）。
2. **`needs_proportional_time_scaling` の加算表現明確化**：
   - `slot.start_offset_ms.saturating_add(unscaled_dur)` を `checked_add` による明示的な桁溢れ／上限超過判定へ改め、極端な `u32` 入力でも意図が明確な overflow-free 判定を保証する。

## 対象範囲（厳密 4 ファイル）

- `docs/system/scenarios/mesh-scenecomp-qa-1165.md`
- `crates/shitateya-core/src/features/scene3d/domain/mesh.rs`
- `crates/shitateya-core/src/features/presets/domain/scene_composition.rs`
- `crates/shitateya-core/tests/mesh_scenecomp_qa_1165_scenarios.rs`

## ボーイスカウト整理判断

- **結論**：局所対応のみ（先行別 Issue 切り出し不要）。
- **根拠**：変更対象は上記 2 ドメインモジュール内に閉じた数値安全・文字列衛生・境界検査であり、公開 API・serde 互換性・層構造を変えない。両ファイルの行数規模や呼び出し側（bridge / adapter）との検証整理は本課題と独立した構造負債のため、本変更には混ぜない。

## シナリオ手順と外部観測条件

### S1. テクスチャ検証・極小負/非有限 UV バイリニアサンプリングと `-0.0` ゼロ化
1. `MeshTexture3D::validate` に対し、`width = 0`・`height = 0`・`width = u32::MAX, height = u32::MAX`（乗算溢れ）・画素長不一致を渡し、すべて `Err(Scene3DError::InvalidConfig(_))` で拒否されることを確認する。
2. 正常な 2×2 RGBA8 テクスチャに対し、以下の UV で `sample_bilinear` を実行する：
   - 極小負 UV：`(-1e-8_f32, -1e-8_f32)`（事前前提：`-1e-8_f32 - (-1e-8_f32).floor() == 1.0_f32` となる `f32` 丸め境界）。
   - 非有限 UV：`(f32::NAN, f32::INFINITY)`、`(-f32::INFINITY, -0.0_f32)`。
   - 極大有限 UV：`(f32::MAX, -f32::MAX)`、`(1e30_f32, -1e30_f32)`。
   - 通常ラップ UV：`(0.25, 0.25)`、`(1.25, -0.75)`（周期一致）。
3. **観測結果**：
   - 全結果の RGBA が有限かつ `[0.0, 1.0]` に収まり、全成分が `is_sign_positive()`（`-0.0` なし）であること。
   - `sample_bilinear((1.25, -0.75))` と `sample_bilinear((0.25, 0.25))` が一致し、`(0.0, 0.0)` と `(-1e-8, -1e-8)` が滑らかに連続する（`-1e-8` で異常値や panic を起こさない）こと。
   - 画素不足・幅 0 テクスチャでは安全に `ColorRgba::WHITE` を返すこと。

### S2. 材質・頂点・名前検証の負色拒否・制御文字拒否と HDR/既存互換維持
1. `MeshMaterial3D::validate(texture_count)` に対し、以下を拒否（`Err(Scene3DError::InvalidConfig(_))`）することを確認する：
   - `base_color` の `r`/`g`/`b` 負値（例：`-0.01`）、`base_color.a` の `< 0.0` / `> 1.0` / `NaN` / `±Inf`。
   - `emissive` の `r`/`g`/`b` 負値（例：`-0.01`）、`emissive_factor` の負値 / `NaN` / `±Inf`。
   - `metallic`・`roughness`・`AlphaMode3D::Mask(cutoff)` の範囲外・`NaN`・`±Inf`。
   - `base_color_texture` / `emissive_texture` が `texture_count` 以上（`u32::MAX` 含む）。
   - **後方互換（受理）**：HDR 値 `base_color = (2.5, 1.5, 0.5, 1.0)`・`emissive = (3.0, 0.0, 0.0)`・`emissive_factor = [2.0, 1.0, 0.0]` および `-0.0`（ゼロ等価）は `Ok(())` のまま受理されること。
2. `Mesh3D::validate` に対し、以下を拒否することを確認する：
   - `name` に `\0`・`\x07`・`\x1b`・`\n`・`\r`・`\t`・`\x7f`・`\u{0085}`・`\u{2028}`・`\u{2029}`・`\u{feff}` を含むケース。
   - `vertices` 空、`indices` 長 `< 3` または 3 の倍数でない、範囲外頂点インデックス（`u32::MAX` 含む）。
   - `v.position` / `v.normal` / `v.uv` / `v.color` の非有限値。
   - `v.color` の `r`/`g`/`b`/`a` 負値および `v.color.a > 1.0`。
   - `triangle_materials` 長不一致および範囲外マテリアル番号（`u32::MAX` 含む）。
   - **後方互換（受理）**：空の `name`、日本語 `name`、HDR 頂点カラー `v.color = (2.0, 1.0, 0.5, 1.0)`、および未計算のゼロ法線頂点を持つメッシュは `Ok(())` で受理されること。
3. 有効な `Mesh3D`（テクスチャ・材質・`AlphaMode3D::Mask`・`triangle_materials`・`has_vertex_colors` を含む）が `serde_json` ラウンドトリップで完全一致し、`validate().is_ok()` を保つこと。

### S3. プリミティブ生成・境界正規化・法線再計算の異常値耐性と `-0.0` ゼロ化
1. `create_primitive_mesh` の全 5 種（`Cube`/`Sphere`/`Plane`/`Cylinder`/`Torus`）、および極端値（`NaN`/`±Inf`/`-0.0`/`0.0`/`-2.0`/`1e30`・セグメント数 `0`/`u32::MAX`）で生成した全メッシュについて以下を確認する：
   - `validate().is_ok()` であること。
   - 全頂点の `position`・`normal`・`uv`・`color` の全成分が有限かつ **`is_sign_positive()`（`-0.0` が 0 件、ただし負値は正当に許容）** であること（`create_cube_mesh` と `create_cylinder_mesh` の `-X`/`-Y`/`-Z` 面法線に `-0.0` が残らないこと）。
   - すべての法線が単位長（`0.999 <= |n| <= 1.001`）であること。
   - `create_sphere_mesh` の極近傍を含む全三角形で面積が正（退化三角形なし）であること。
   - `create_cube_mesh(1.4)`・`create_sphere_mesh(0.85, 28, 18)`・`create_plane_mesh(2.4, 2.4, 4)`・`create_cylinder_mesh(0.7, 1.5, 28)`・`create_torus_mesh(0.85, 0.28, 32, 18)` の頂点数・三角形数・外接範囲が従来どおり一致すること。
2. `Mesh3D::normalize_to_bounds` に対し、`(-0.0, -0.0, -0.0)` を含むメッシュ・単一点メッシュ・非有限混在メッシュ・全非有限メッシュ・`target_extent`（`2.0`/`0.0`/`-0.0`/`-1.0`/`NaN`/`±Inf`/`f32::MAX`）を渡し、返却頂点位置がすべて有限かつゼロ成分が `is_sign_positive()` であること。
3. `Mesh3D::recompute_smooth_normals` に対し、退化三角形のみ・未参照頂点・範囲外インデックス・余剰インデックス（非 3 の倍数）・`NaN` 頂点三角形との共有頂点・極大座標三角形（`1e20`）を与え、異常終了せず全法線が有限・単位長・ゼロ成分 `is_sign_positive()`（フォールバックは `Vec3::UNIT_Z`）となること。

### S4. 押し出し立体文字の制御文字・不可視文字拒否と極端字間退化防止
1. `create_extruded_text_mesh` に対し、`config.text` に以下を含めて渡し、すべて `Err(Scene3DError::InvalidConfig(_))` で拒否されることを確認する：
   - `""`、`"   "`、`"   \u{2028}   "`
   - `"\0"`、`"HI\0BYE"`、`"HI\x07"`、`"HI\x1b[31m"`、`"HI\nBYE"`、`"HI\rBYE"`、`"HI\tBYE"`、`"HI\x7f"`、`"HI\u{0085}"`、`"HI\u{2028}X"`、`"HI\u{2029}X"`、`"\u{feff}"`、`"HI\u{feff}X"`
   - 513 文字超（`MAX_EXTRUDED_TEXT_CHARS + 1`）
2. 極端字間・極端寸法によりボクセル面が `f32` 精度喪失で面積ゼロへ退化するケース（例：`text = "AB", depth = 1.0, height = 1.0, letter_spacing = 1e35`、および `height = 1e-45`）が `Err(Scene3DError::InvalidConfig(_))` で拒否されることを確認する。
3. `depth`・`height` の `0.0`/`-0.0`/`-1.0`/`NaN`/`±Inf` および `letter_spacing` の `-1.0`/`NaN`/`±Inf` が拒否されることを確認する。
4. **後方互換・`-0.0` ゼロ化**：
   - `text = "  HI!  ", letter_spacing = -0.0`、英数字・記号 `"AZ09-+!.:#/"`、および日本語文字列 `"字幕"` が `Ok` を返し、`mesh.validate().is_ok()` であること。
   - 生成された全頂点の `position`・`normal`・`uv`・`color` が有限かつゼロ成分 `is_sign_positive()` であり、全三角形が非退化（外積長 `> 0.0`）であること。

### S5. シーン構成プリセットの文字列衛生・制御文字/不可視文字拒否・タグ検証・既存互換
1. `SceneCompositionPreset::validate` に対し、以下の各フィールドへ制御文字・不可視文字（`\0`, `\x07`, `\x1b`, `\n`, `\r`, `\t`, `\x7f`, `\u{0085}`, `\u{2028}`, `\u{2029}`, `\u{feff}`）を混入させてすべて `Err(PresetError::InvalidSpec(_))` で拒否されることを確認する：
   - `SceneCompositionPreset.name`
   - `SceneCompositionPreset.description`
   - `SceneCompositionPreset.tags`（空文字列 `""`・空白のみ `"   "` を含む）
   - `SceneSlotSpec.slot_key`（前後空白 `" key "`・重複 `"row_top"`/`"row_top"` を含む）
   - `SceneSlotSpec.label`
   - `SceneSlotSpec.accepted_kinds`（例：`"\nimage\t"`, `"video\u{2028}"`, `"\u{feff}any"`）
   - `SceneSlotSpec.fit_mode`（例：`" cover\r"`, `"contain\u{2029}"`）
   - `SceneSlotSpec.blend_mode`（例：`"\tmultiply\n"`, `"screen\u{feff}"`）
   - `SceneSlotSpec.transition_in`（例：`"\tfade\n"`, `"slide\u{2028}"`）
2. **後方互換（受理）**：
   - 4 つの内蔵プリセット（`builtin_scene_composition_presets()`）がすべて `validate().is_ok()` であり、`find_builtin_scene_preset` / `is_builtin_scene_preset_id` が従来どおり一致（`""`・`"\0"`・`"\u{feff}"`・未知 ID は `None`/`false`）すること。
   - 空の `description`、空の `tags`、日本語・絵文字を含まない通常多言語テキスト、前後空白のみの `name`/`label`（`import_json` 等の既存互換）、および `slot.duration_ms` が `default_duration_ms` をわずかに超える既存ケースが引き続き `validate().is_ok()` であること。
   - 全 4 内蔵プリセットが `serde_json` ラウンドトリップで完全一致すること。

### S6. シーン構成プリセットの数値境界・オーバーフロー安全時間解決・決定性
1. `SceneOverlaySpec`（`CinemaLetterbox` / `FilmStripFrame` / `SplitDivider`）の境界（`NaN`・`±Inf`・`-0.0`・範囲内端点・範囲外端点・`#RRGGBB`/`#RRGGBBAA`・不正色文字列・件数上限 64/65）を確認する。
2. `SceneSlotSpec` の `pos_x` / `pos_y` / `scale` / `rotation` / `opacity` に対する `NaN`・`±Inf`・`-0.0`（ゼロ等価で受理）・境界値（`scale = 0.1 / 10.0`、`opacity = 0.0 / 1.0`、`rotation = -3600.0 / 3600.0`）・範囲外を確認する。
3. **極端 `u32` 時刻での `checked_add` 安全性と決定性**：
   - `slot.start_offset_ms = u32::MAX - 5, slot.duration_ms = Some(100), default_duration_ms = u32::MAX` のような加算溢れ境界で `needs_proportional_time_scaling` が panic せず `true` を返すこと（`scene_duration_ms = u32::MAX - 1`）。
   - `default_duration_ms = 0`・`scene_duration_ms = 0 / 1 / 750 / 4_000 / 600_000 / u32::MAX`・`scale_timing = true / false` の全組み合わせで `resolve_timing` が panic せず、`start < scene_duration_ms.max(1)`・`dur >= 1`・`start.checked_add(dur).is_some_and(|e| e <= scene_duration_ms.max(1))` を満たし、同一入力で常に完全同一の結果を返すこと。
   - `resolved_duration_ms` が `duration_ms = Some(0)` や `start_offset_ms > scene_duration_ms` でも `>= 1` を返し panic しないこと。
4. 複数スロット（256 スロット境界）の検証・重複拒否・時間解決の決定性を確認する。
