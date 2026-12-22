# 利用者シナリオ: 演出プリセットと共有素材ライブラリーの境界・耐障害・衝突防止（Issue #615）

## 対象範囲・背景

- 対象 Issue: #615
- ボーイスカウト整理判断: 局所対応のみ（別 Issue による先行構造整理は不要。全変更は演出プリセット機能および共有素材ライブラリー機能内に閉じ、ファイル分割や層移動を伴わない）。
- 並行作業との分離: `timeline/`・`render/`・`audio_dsp/`・`scene3d/`・`agent_bridge/` のファイルには触れない。
- 関連する既存シナリオ（回帰確認対象）:
  - `crates/shitateya-core/tests/presets_macros_scenarios.rs`
  - `crates/shitateya-core/tests/presets_retouch_wiring_scenarios.rs`
  - `crates/shitateya-core/tests/scene_presets_370_scenarios.rs`
  - `crates/shitateya-core/tests/asset_library_362_scenarios.rs`

---

## 利用者像と目的

映像制作者（個人または複数セッションで並行作業する制作者）が、小さな確認プレビューや特殊なコマ割りのフィルム枠シーン構成、急な立ち上がりの緩急曲線、独自の保存プリセット、日本語名を含む共有素材を安全に作成・検索・再利用・確認できるようにする。

---

## シナリオ 1: 小寸法・高穴数フィルム枠オーバーレイの安全描画（S1）

### 状況と操作の流れ
1. 制作者が `SceneOverlaySpec::FilmStripFrame`（`TopBottom` および `LeftRight` の両方）を定義する。
2. 以下の境界条件で `render_scene_overlays_png` を呼び出す:
   - 高さ不足（`TopBottom`）: `width = 64, height = 8, hole_count = 6, bar_ratio = 0.25`
   - 幅不足（`LeftRight`）: `width = 8, height = 64, hole_count = 6, bar_ratio = 0.25`
   - 穴数過多（`TopBottom`）: `width = 192, height = 108, hole_count = 64, bar_ratio = 0.12`
   - 穴数過多（`LeftRight`）: `width = 108, height = 192, hole_count = 64, bar_ratio = 0.12`
   - 極小サイズ: `width = 2, height = 2, hole_count = 64, bar_ratio = 0.45`
   - 通常サイズ（回帰）: `width = 320, height = 180, hole_count = 10, bar_ratio = 0.12`（`TopBottom` / `LeftRight`）
3. さらに奇数サイズ（例: `width = 321, height = 181`）の `CinemaLetterbox`（2.35:1・1:1・9:16）も描画する。

### 期待する結果
- 全ケースでパニックせず `Ok(png_bytes)` を返し、デコード後の画像寸法が要求 `(width, height)` と一致する。
- 極小・高穴数でスプロケット穴が安全に収まらない場合も帯領域（フレーム色）は描画され、中央の透過領域を不必要に破壊しない（`height = 2, bar_ratio = 0.45` のように帯が最小 1px になる場合でもパニックしない）。
- 通常サイズ（`320×180`, `hole_count = 10`）では上下（または左右）のフィルム帯とスプロケット穴が従来どおり描画される。
- ゼロ寸法（`width = 0` または `height = 0`）は引き続き `Err(PresetError::InvalidSpec(_))` を返す。

---

## シナリオ 2: プリセット識別子検証・一覧からの消失防止・破損ファイル耐性（S2）

### 状況と操作の流れ
1. 制作者が `JsonFilePresetStore` および `JsonFileScenePresetStore` を使うワークフロー（`PresetLibraryFlows` / `ScenePresetFlows`）で、以下の識別子による保存・読み込みを試みる:
   - `"."`
   - `".hidden_preset"`
   - `"trailing_dot."`
   - `"../escape"`（回帰）
   - `"  padded_id  "`（`PresetLibraryFlows` / ストア直接）
2. 次に、正常な独自プリセット `custom_valid_a` と正常な独自シーン構成 `scene_valid_a` を保存したうえで、それぞれの保存ディレクトリに**壊れたファイル**を混在させる:
   - 途中切断された JSON（例: `broken_trunc.preset.json` / `broken_trunc.json`）
   - スキーマ不整合な JSON（例: 必須項目欠落や `duration_ms = 0` の `broken_invalid.preset.json` / `broken_invalid.json`）
   - 隠し一時ファイル（例: `.stale.preset.json.shitateya-tmp-1-1`）
3. その状態で以下を実行する:
   - `list_all()`
   - `search(...)`（テキスト・日本語タグ・`custom_only`）
   - `resolve_preset("暗所救済")` / `resolve_preset("縦3段・左右時間差フェードイン")`（日本語名での標準プリセット解決）
   - `get_preset("custom_valid_a")` / `get_preset("scene_valid_a")`
   - `get_preset("broken_trunc")` / `get_preset("broken_invalid")`（個別直接読み込み）
4. あわせて、`fs::write` が失敗する状況（例: 保存ルートと同名の通常ファイルが存在しない場合でも、書き込み先が一時ファイル作成後に失敗した場合）に一時ファイルが残らない設計であること（直接再現できない場合はコードレビュー観点として確認）。

### 期待する結果
- 先頭または末尾に `.` を含む識別子（`"."`, `".hidden_preset"`, `"trailing_dot."`）は `PresetError::InvalidSpec` で拒否され、隠しファイルがディスクに作成されない。
- 中央に単一の `.` を含む通常識別子（例: `"my_preset.v1"`）は従来どおり保存・一覧・検索・削除できる。
- 壊れたファイルが混在していても、`list_all()`・`search()`・日本語名 `resolve_preset()` が失敗せず、正常な独自プリセット（`custom_valid_a` / `scene_valid_a`）と全標準プリセットが欠落なく返される。
- 個別の `get_preset("broken_trunc")` は引き続きエラーを返し、破損を成功として偽装しない。
- 標準プリセットの保護（`BuiltinProtected`）は維持される。

---

## シナリオ 3: シーン構成スロットの到達不能タイミング検証（S3）

### 状況と操作の流れ
1. 制作者が `default_duration_ms = 2000` の `SceneCompositionPreset` を作成する。
2. スロットに以下のタイミングを設定し、`validate()` および `ScenePresetFlows::save_custom_preset` を呼ぶ:
   - ケース A: `start_offset_ms = 2000, duration_ms = Some(500)`（ちょうど終端から開始）
   - ケース B: `start_offset_ms = 3000, duration_ms = Some(500)`（既定長さより後に開始）
   - ケース C: `start_offset_ms = 2000, duration_ms = None`（既存拒否の回帰）
   - ケース D（正常）: `start_offset_ms = 1500, duration_ms = Some(500)`（既定長さ内に収まる）
   - ケース E（正常・既存互換）: `start_offset_ms = 1500, duration_ms = Some(800)`（既定長さ内に開始し、終了がやや超える場合は既存動作を維持し、`needs_proportional_time_scaling` / `resolve_timing` で制御）
3. `builtin_scene_staggered_3row_gallery` など標準 4 シーン構成についても `validate()` および短縮再生（`scene_duration_ms = 1000`）時の `resolve_timing` が全スロット `[0, scene_duration_ms]` 内に収まることを確認する。

### 期待する結果
- ケース A・B・C はすべて `Err(PresetError::InvalidSpec(_))` で拒否され、`default_duration_ms = 2000` で適用したときに末尾 1ms へ暗黙圧縮されない。
- ケース D・E および標準 4 シーン構成は `Ok(())` となり、`resolve_timing` の結果は常に `start_offset < scene_duration_ms` かつ `start_offset + duration <= scene_duration_ms`、`duration >= 1` を満たす。

---

## シナリオ 4: 3 次ベジェ緩急評価の微小時刻精度・境界・極端制御点（S4）

### 状況と操作の流れ
1. 制作者が立ち上がりの平坦な曲線 `CubicBezierCurve::new(0.0, 4.0, 0.0, 4.0)` および `CubicBezierCurve::new(0.0, 1.0, 0.0, 1.0)` に対し、冒頭の極小・境界時刻で `evaluate(t)` を呼び出す:
   - `t = 1e-12, 5e-11, 9e-11, 1.1e-10, 1e-6, 1e-3, 0.5, 0.999999`
   - これらでは $x(u) = u^3 = t$ のため解析解 $u = t^{1/3}$ が厳密に求まり、真値 $y(t^{1/3})$ と比較できる。
2. 終端付近が平坦な曲線 `CubicBezierCurve::new(1.0, 0.0, 1.0, 0.0)` についても `t = 1.0 - 1e-12, 1.0 - 5e-11, 1.0 - 9e-11, 1.0 - 1.1e-10` で解析解と比較する。
3. 以下の極端制御点と異常入力を検証する:
   - オーバーシュート・アンチシペーション: `(0.34, 1.56, 0.64, 1.0)`, `(0.5, -4.0, 0.5, 4.0)`
   - 急峻 S 字: `(1.0, 0.0, 0.0, 1.0)`, `(1.0, -4.0, 0.0, 4.0)`
   - 境界値: `t = 0.0 -> 0.0`, `t = 1.0 -> 1.0`, `t = -0.5 -> 0.0`, `t = 1.5 -> 1.0`, `t = NaN -> 0.0`, `t = +Inf -> 0.0`, `t = -Inf -> 0.0`
   - `validate()` 拒否: `x1/x2` 範囲外、`y1/y2` が `[-4.0, 4.0]` 外、`NaN`/`Inf` 混入

### 期待する結果
- 平坦立ち上がり曲線（`(0.0, 4.0, 0.0, 4.0)`・`(0.0, 1.0, 0.0, 1.0)`）および平坦終端曲線（`(1.0, 0.0, 1.0, 0.0)`）の全サンプルで、`evaluate(t)` と解析解の誤差が `1e-6` 未満となり、`t = 9e-11` と `t = 1.1e-10` の間に不自然な段差が生じない。
- 全有効曲線で `evaluate(0.0) == 0.0`, `evaluate(1.0) == 1.0`、かつ全サンプルが有限値で、`OVERSHOOT_POP` は `1.0` を超え、`(-4.0, 4.0)` 系は期待どおり `0.0` 未満／`1.0` 超えの挙動を示す。
- 不正な制御点はすべて `Err(PresetError::InvalidSpec(_))` で拒否される。

---

## シナリオ 5: 共有素材ライブラリーの衝突防止・余白識別子拒否・同一ファイル保護・整合・参照遮断（S5）

### 状況と操作の流れ
1. **日本語名・長大 ASCII 名の同時期マルチインスタンス保存（衝突防止）**:
   - 同じ共有ライブラリーディレクトリを指す **2 つの独立した `ShitateyaApp` インスタンス**（それぞれ独自の `SystemLibraryClock` を持つ）を用意する。
   - それぞれで日本語名のみのタイトル（`"赤背景スタジオ"` と `"青背景スタジオ"`）の画像素材を保存する。
   - さらに 24 文字以上が同じ接頭辞の ASCII タイトル（`"product_hero_shot_final_v1"` と `"product_hero_shot_final_v2"`）も保存する。
2. **余白付き識別子の拒否**:
   - `validate_entry_id("  lib_demo_1  ")`、`get_asset_library_entry("  lib_demo_1  ")`、`delete_asset_library_entry("  lib_demo_1  ")`、およびストアの `entry_dir` 経由操作を呼び出す。
3. **保存元と保存先が同一実ファイル時の内容保持**:
   - 既存の保存済みエントリーの `asset/<filename>` と同じパスを `source_asset_path` として同じ ID に再保存（`FsAssetLibraryStore::save`）したとき、実ファイルのバイト列が 0 バイトにならず元の内容を保持する。
4. **ディレクトリ名と内部識別子の食い違い除外**:
   - 保存済みエントリー `entry_a` のディレクトリを `entries/wrong_dir_name/` へ複製（中身の `metadata.json` は `id: entry_a.id` のまま）したうえで `search_assets` / `list` を呼ぶ。
5. **保管ディレクトリ外へのシンボリックリンク参照遮断（Unix）**:
   - ライブラリー外の秘密ファイルを作成し、エントリーの `asset/escape.png`（および `thumbnail.png`）を外部ファイルへのシンボリックリンクに差し替える。
   - `resolve_entry_asset_path`、`resolve_entry_thumbnail_path`、`copy_entry_assets_to_dir`（`import_into_project` 相当）を呼び出す。

### 期待する結果
- 2 つの独立インスタンスが同時期に保存した日本語名 2 件および長大 ASCII 名 2 件が **4 件すべて異なる ID** で保持され、`search_asset_library` で 4 件すべて取得でき、日本語キーワード・タグ・評価で個別検索できる。生成 ID は常に 80 文字以内。
- 前後空白を含む識別子は `Err(AssetLibraryError::InvalidSpec(_))` で拒否され、空白名ディレクトリが作成されない。
- 同一実ファイルからの再保存後もファイルサイズ・内容が変化せず 0 バイト化しない。
- ディレクトリ名と内部 `entry.id` が一致しない複製ディレクトリは `list()` / `search_assets()` から除外され、別エントリーの誤取得・誤削除を招かない。
- ライブラリー保管ディレクトリ外を指すシンボリックリンクへの `resolve_entry_asset_path` / `copy_entry_assets_to_dir` は `Err(AssetLibraryError::InvalidSpec(_))` または `Err(AssetLibraryError::Storage(_))` で遮断され、`resolve_entry_thumbnail_path` も外部ファイルのパスを返さない（`Ok(None)` または `Err`）。
- 既存の `asset_library_362_scenarios.rs`（GLB + レシピ、OBJ + MTL + テクスチャ同梱と `../` 遮断、STL / WAV サムネイル生成、削除）がすべて引き続き成功する。
