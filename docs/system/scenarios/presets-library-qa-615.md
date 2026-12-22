# 利用者シナリオ: 演出プリセットと共有素材ライブラリーの境界・耐障害・衝突防止（Issue #615）

## 対象範囲・背景

- 対象 Issue: #615
- ボーイスカウト整理判断: 局所対応のみ（別 Issue による先行構造整理は不要。全変更は演出プリセット機能および共有素材ライブラリー機能内に閉じ、ファイル分割や層移動を伴わない）。
- 並行作業との分離: `timeline/`・`render/`・`audio_dsp/`・`scene3d/`・`agent_bridge/` のファイルには触れない。既存エラー型および識別子長上限（共有素材 ID は 80 文字以内）などの公開契約互換性を維持する。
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
   - 極小サイズ・帯比率極値・枠線幅上限:
     - `width = 2, height = 2, hole_count = 64, bar_ratio = 0.45, border_px = 64`
     - `width = 64, height = 32, hole_count = 10, bar_ratio = 0.02, border_px = 64`
   - 通常サイズ（回帰）: `width = 320, height = 180, hole_count = 10, bar_ratio = 0.12, border_px = 2`（`TopBottom` / `LeftRight`）
3. さらに奇数サイズ（`width = 321, height = 181`）の `CinemaLetterbox`（2.35:1・1:1・9:16）を描画する。
4. ゼロ寸法（`width = 0` または `height = 0`）も呼び出す。

### 期待する結果
- 全有効ケースでパニックせず `Ok(png_bytes)` を返し、デコード後の画像寸法が要求 `(width, height)` と一致する。
- 帯画素（`TopBottom` は上下端、`LeftRight` は左右端）は `alpha > 0` でフレーム色系（`border_px` が帯幅を上回る極小時はレール色 `accent_color` を含む）が描画される。
- `192×108, hole_count = 64`（`TopBottom`）および `108×192, hole_count = 64`（`LeftRight`）では、中央画素の `alpha == 0`（透過領域保持）かつ、穴を省略した帯領域に穴色 `hole_color_hex` の画素が混入しない。
- `width = 2, height = 2, bar_ratio = 0.45, border_px = 64` でもパニックせず `2×2` の有効 PNG が返る（極小帯幅で `rail_h = border.min(bar_h / 2).max(1)` によりレール色が帯を覆う挙動を許容）。
- 通常サイズ（`320×180`, `hole_count = 10`）では上下（または左右）のフィルム帯とスプロケット穴（`hole_color_hex` 画素）の両方が描画され、中央画素は `alpha == 0` を保つ。
- 奇数サイズ（`321×181`）の `CinemaLetterbox` では:
  - 2.35:1（横長黒帯）で上下の帯が対称（同高さで不透明黒）・中央が `alpha == 0`。
  - 1:1 / 9:16（縦長ピラーボックス）で左右の帯が対称（同幅で不透明黒）・中央が `alpha == 0`。
- ゼロ寸法（`width = 0` または `height = 0`）は引き続き `Err(PresetError::InvalidSpec(_))` を返す。

---

## シナリオ 2: プリセット識別子検証・一覧からの消失防止・破損ファイル耐性（S2）

### 状況と操作の流れ
1. 制作者が `JsonFilePresetStore` および `JsonFileScenePresetStore` を使うワークフロー（`PresetLibraryFlows` / `ScenePresetFlows`）で、以下の識別子による保存・読み込みを試みる:
   - `"."`
   - `".hidden_preset"`
   - `"trailing_dot."`
   - `"../escape"`（回帰）
   - `"  padded_id  "`（ストア直接・`PresetLibraryFlows::save_custom_preset`・`ScenePresetFlows::save_custom_preset`）
   - `"my_preset.v1"`（中央に単一ドットを含む正常識別子）
2. 正常な独自プリセット `custom_valid_a`（日本語名 `"自作ハイライト強調"`）と正常な独自シーン構成 `scene_valid_a`（日本語名 `"自作シネマ3分割"`）を保存したうえで、それぞれの保存ディレクトリに以下を混在させる:
   - 途中切断された JSON（`broken_trunc.preset.json` / `broken_trunc.json`）
   - スキーマ不整合な JSON（`duration_ms = 0` の `broken_invalid.preset.json` / `broken_invalid.json`）
   - 隠し一時ファイル（`.stale.preset.json.shitateya-tmp-1-1` / `.stale.json.shitateya-tmp-1-1`）
3. その状態で以下を実行する:
   - `list_all()`
   - `search(...)`（テキスト・日本語タグ・`custom_only`）
   - `resolve_preset("暗所救済")` / `resolve_preset("縦3段・左右時間差フェードイン")`（日本語名での標準プリセット解決）
   - `resolve_preset("自作ハイライト強調")` / `resolve_preset("自作シネマ3分割")`（日本語名での独自プリセット解決）
   - `get_preset("custom_valid_a")` / `get_preset("scene_valid_a")`
   - `get_preset("broken_trunc")` / `get_preset("broken_invalid")`（個別直接読み込み）
4. 一時ファイル残骸の扱い: `fs::write` 失敗経路は自動テストでの決定的再現が困難なため、実装後コードレビュー観点として `JsonFilePresetStore::save_preset` および `JsonFileScenePresetStore::save_scene_preset` の両方で `fs::write` 失敗時にも `remove_file(&tmp_path)` が呼ばれることを確認する。

### 期待する結果
- 先頭または末尾に `.` を含む識別子（`"."`, `".hidden_preset"`, `"trailing_dot."`）および `"../escape"` は、全ストア・全フローで `Err(PresetError::InvalidSpec(_))` として拒否され、隠しファイルがディスクに作成されない。
- `"  padded_id  "` は、ストア直接呼び出しおよび `PresetLibraryFlows::save_custom_preset` では `Err(PresetError::InvalidSpec(_))` で拒否される。`ScenePresetFlows::save_custom_preset` は既存仕様どおり前後空白をトリムした `"padded_id"` として保存・一覧取得できる。
- 中央に単一の `.` を含む通常識別子（`"my_preset.v1"`）は従来どおり保存・一覧・検索・削除できる。
- 破損ファイル・一時ファイルが混在していても、`list_all()`・`search()`・標準および独自の日本語名 `resolve_preset()` が失敗せず、正常な独自プリセット（`custom_valid_a` / `scene_valid_a`）と全標準プリセットが欠落なく返され、かつ破損ファイル由来項目や隠し一時ファイル（`broken_trunc` / `broken_invalid` / `.stale...`）が一覧に混入しない。
- 個別の `get_preset("broken_trunc")` および `get_preset("broken_invalid")` はどちらもエラーを返し、破損を成功として偽装しない。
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
3. `builtin_scene_staggered_3row_gallery` など標準 4 シーン構成について `validate()` および短縮再生（`scene_duration_ms = 1000` および極小 `scene_duration_ms = 1`）時の `needs_proportional_time_scaling`・`resolve_timing`（`scale_timing = true` と `false` の両経路）を確認する。

### 期待する結果
- ケース A・B・C はすべて `Err(PresetError::InvalidSpec(_))` で拒否され、`default_duration_ms = 2000` で適用したときに末尾 1ms へ暗黙圧縮されない。
- ケース D は `Ok(())` となり、`resolve_timing(2000, 2000, false) == (1500, 500)` と厳密一致する。
- ケース E は `Ok(())` となり、`resolve_timing(2000, 2000, false)` が `(1500, 500)` に安全クランプされる。
- 標準 4 シーン構成は `validate()` が `Ok(())` であり、短縮再生（`1000ms`・`1ms`）かつ `scale_timing = true / false` の両経路で全スロットが `start_offset < scene_duration_ms`・`duration >= 1`・`start_offset + duration <= scene_duration_ms` を満たす。

---

## シナリオ 4: 3 次ベジェ緩急評価の微小時刻精度・境界・極端制御点（S4）

### 状況と操作の流れ
1. 制作者が立ち上がりの平坦な曲線 `CubicBezierCurve::new(0.0, 4.0, 0.0, 4.0)` および `CubicBezierCurve::new(0.0, 1.0, 0.0, 1.0)` に対し、冒頭の極小・境界時刻で `evaluate(t)` を呼び出す:
   - `t = 1e-12, 5e-11, 9e-11, 1.1e-10, 1e-6, 1e-3, 0.5, 0.999999`
   - これらでは $x(u) = u^3 = t$ のため解析解 $u = t^{1/3}$ が厳密に求まり、真値 $y(t^{1/3})$ と比較できる。
2. 終端付近が平坦な曲線 `CubicBezierCurve::new(1.0, 0.0, 1.0, 0.0)` についても `t = 1.0 - 1.1e-10, 1.0 - 9e-11, 1.0 - 5e-11, 1.0 - 1e-12` で解析解（$1 - u = (1 - t)^{1/3}$）と比較する。
3. 以下の極端制御点・単調性・境界値・異常入力を検証する:
   - 単調性確認（`y1, y2 ∈ [0, 1]` の曲線）: `(0.0, 1.0, 0.0, 1.0)`, `(1.0, 0.0, 1.0, 0.0)`, `EASE_IN`, `EASE_OUT`, `EASE_IN_OUT`, `WHIP_SNAP`, `(1.0, 0.0, 0.0, 1.0)` を冒頭・中間・終端を含む昇順サンプル（`t = 0.0, 1e-12, 5e-11, 9e-11, 1.1e-10, 1e-6, 0.01..0.99, 1.0 - 1e-6, 1.0 - 1.1e-10, 1.0 - 9e-11, 1.0 - 1e-12, 1.0`）で評価する。
   - オーバーシュート・アンチシペーション: `(0.34, 1.56, 0.64, 1.0)`, `(0.5, -4.0, 0.5, 4.0)`, `(1.0, -4.0, 0.0, 4.0)`。
   - 境界値: `t = 0.0 -> 0.0`, `t = 1.0 -> 1.0`, `t = -0.5 -> 0.0`, `t = 1.5 -> 1.0`, `t = NaN -> 0.0`, `t = +Inf -> 0.0`, `t = -Inf -> 0.0`。
   - `validate()` 有効境界: `(0.0, -4.0, 1.0, 4.0)`・`(0.0, 4.0, 1.0, -4.0)`。
   - `validate()` 拒否: `x1/x2` 範囲外、`y1/y2` が `[-4.0, 4.0]` 外、`NaN`/`Inf` 混入。

### 期待する結果
- 平坦立ち上がり曲線（`(0.0, 4.0, 0.0, 4.0)`・`(0.0, 1.0, 0.0, 1.0)`）および平坦終端曲線（`(1.0, 0.0, 1.0, 0.0)`）の全サンプルで、`evaluate(t)` と解析解の誤差が `1e-6` 未満となる（許容誤差は `min(target_x, 1.0 - target_x)` を考慮して `t -> 0` と `t -> 1` の両端で機能する）。
- `y1, y2 ∈ [0, 1]` の全対象曲線で、全昇順サンプルが単調非減少 `y(t_i) <= y(t_{i+1})` を満たす。
- 全有効曲線で `evaluate(0.0) == 0.0`, `evaluate(1.0) == 1.0`、全サンプル有限値、`OVERSHOOT_POP` は `1.0` 超え、`(-4.0, 4.0)` 系は `0.0` 未満と `1.0` 超えの両方を示す。
- 有効境界制御点は `Ok(())`、不正な制御点はすべて `Err(PresetError::InvalidSpec(_))` で拒否される。

---

## シナリオ 5: 共有素材ライブラリーの衝突防止・余白識別子拒否・同一ファイル保護・整合・参照遮断（S5）

### 状況と操作の流れ
1. **日本語名・長大 ASCII 名の同時期マルチインスタンス保存（衝突防止）**:
   - `SystemLibraryClock::default()` を **別々に 2 個生成**し、`std::sync::Barrier` で同期して同一瞬間に `generate_entry_id` を呼び出し、日本語名のみのタイトル（`"赤背景スタジオ"`・`"青背景スタジオ"`）および先頭 24 文字が一致する ASCII タイトル（`"product_hero_shot_final_v1"`・`"product_hero_shot_final_v2"`）の 4 件について、タイムスタンプ部分を除いた末尾（PID・プロセス共有連番等）でも一意な ID が生成されることを確認する。
   - 実際に同じ共有ライブラリーディレクトリを指す **2 つの独立した `ShitateyaApp` インスタンス**で上記 4 件を `save_asset_to_library`（並列保存）する。
2. **余白付き識別子の拒否**:
   - `validate_entry_id("  lib_demo_1  ")`、`get_asset_library_entry("  lib_demo_1  ")`、`delete_asset_library_entry("  lib_demo_1  ")`、およびストア経由の `get` / `update` / `delete` / `save` を呼び出す。
3. **保存元と保存先が同一実ファイル時の内容保持（主ファイル＋companion）**:
   - 画像エントリーの `asset/<filename>` と同じパスを `source_asset_path` として同一 ID に再保存する。
   - `.obj` + `.mtl` + テクスチャを持つ 3D エントリーについても、保存済み `asset/<obj>` を `source_asset_path` として同一 ID に再保存し、主ファイル・companion（`.mtl`・テクスチャ）の両方を検証する。
4. **ディレクトリ名と内部識別子の食い違い除外（`list` と `get` 両経路）**:
   - 保存済みエントリー `entry_a` のディレクトリを `entries/wrong_dir_name/` へ複製（中身の `metadata.json` は `id: entry_a.id` のまま）したうえで、`search_assets` / `list` および `get("wrong_dir_name")` を呼ぶ。
5. **保管ディレクトリ外へのシンボリックリンク参照遮断（Unix・全経路）**:
   - ライブラリー外の秘密ファイルを作成し、次の 4 経路で外部参照シンボリックリンクを仕込む:
     - 主ファイル `asset/escape.png` を外部ファイルへのシンボリックリンクに置換 -> `resolve_entry_asset_path` および `copy_entry_assets_to_dir`
     - サムネイル `thumbnail.png` を外部ファイルへのシンボリックリンクに置換 -> `resolve_entry_thumbnail_path` および `read_thumbnail_bytes`
     - companion `asset/escape.mtl` を外部ファイルへのシンボリックリンクに置換 -> `copy_entry_assets_to_dir`
     - エントリーディレクトリ自体 `entries/<id>` をライブラリー外ディレクトリへのシンボリックリンクに置換 -> `get` / `resolve_entry_asset_path` / `copy_entry_assets_to_dir`

### 期待する結果
- 2 つの独立クロック／`ShitateyaApp` インスタンスで同時生成・並列保存した 4 件が **4 件すべて異なる ID**（タイムスタンプを同一値に揃えた場合でも一意）で保持され、`search_asset_library` で 4 件すべて取得でき、日本語キーワード・タグ・評価で個別検索できる。生成 ID は常に 80 文字以内。
- 前後空白を含む識別子はすべて `Err(AssetLibraryError::InvalidSpec(_))` で拒否され、空白名ディレクトリが作成されない。
- 主ファイル・companion ともに同一実ファイルからの再保存後もバイト列・ファイルサイズ（`file_size_bytes > 0`）が変化せず 0 バイト化しない。
- ディレクトリ名と内部 `entry.id` が一致しない複製ディレクトリは `list()` / `search_assets()` から除外され、`get("wrong_dir_name")` も `Ok(None)` または `Err` となり不一致エントリーを返さない。
- ライブラリー保管ディレクトリ外を指すシンボリックリンク（主ファイル・サムネイル・companion・エントリーディレクトリの全 4 経路）について:
  - `resolve_entry_asset_path` / `copy_entry_assets_to_dir` は `Err(AssetLibraryError::InvalidSpec(_))` または `Err(AssetLibraryError::Storage(_))` で遮断し、`target_dir` に外部ファイルの内容が書き出されない。
  - `resolve_entry_thumbnail_path` / `read_thumbnail_bytes` は外部ファイルのパスや内容を返さない（`Ok(None)` または `Err`）。
  - `entries/<id>` 自体が外部ディレクトリへのシンボリックリンクである場合、`get` / `list` も外部メタデータを返さず遮断する。
- 既存の `asset_library_362_scenarios.rs`（GLB + レシピ、OBJ + MTL + テクスチャ同梱と `../` 遮断、STL / WAV サムネイル生成、削除）がすべて引き続き成功する。
