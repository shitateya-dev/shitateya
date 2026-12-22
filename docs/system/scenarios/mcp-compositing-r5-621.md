# CLI / MCP からの R5 合成・モーショングラフィックス操作シナリオ（Issue #621）

## 目的と利用者

- **利用者**: 映像制作の自動化・下準備を担う外部 AI エージェント（`shitateya mcp` / `shitateya cli apply`）および、その `.sht` 作品ファイルを受け取って仕上げる人間の編集者
- **背景と困りごと**:
  - Shitateya の Rust エンジンと GUI はすでに **2.5D 奥行きカメラ（#496）**・**トラックマット合成（#497）**・**決定論的パーティクル（#499）** を備えているが、ヘッドレス CLI / MCP の操作口からは設定・確認・解除ができない。
  - 自動編集から人の仕上げへ一気通貫で引き継げず、手戻りが発生する。
- **達成したい状態**:
  - 同じ `.sht` プロジェクトに対し、CLI / MCP から GUI と同一スキーマで 3 機能を設定・部分更新・一覧確認・解除でき、保存再読込後も欠落しない。
  - 確認用静止画（`render_timeline_frame`）と書き出し動画（`export_video`）の双方で、同一の Rust 評価・描画経路による明確な画素変化と一致が確認できる。
  - 誤った入力や不整合指定ではメモリ状態も保存済み `.sht` も一切変えずに分かりやすい日本語で理由を返して拒否する。

## 対象ツール（新規 6 ツール、総数 106 → 112）

| ツール名 | 役割 |
| :--- | :--- |
| `get_compositing_state` | シーケンス上の `depth_camera` / `clip_depth_planes` / `clip_track_mattes` / `particle_layers` / `has_active_depth_camera` を読み取り専用で取得 |
| `set_depth_camera` | シーケンス全体の 2.5D カメラ姿勢・画角・傾き・被写界深度・カメラ／ピントキーフレームを作成・部分更新・解除（`clear: true`） |
| `set_clip_depth_plane` | 映像クリップ単位の奥行き面（`depth_z` / `offset_x` / `offset_y` / `scale` / `rotation_{x,y,z}_deg` / `auto_scale_for_depth`）を作成・部分更新・解除（`clear: true`） |
| `set_clip_track_matte` | 映像クリップ単位のトラックマット（`matte_clip_id` / `mode`: `alpha`\|`alpha_inverted`\|`luma`\|`luma_inverted` / `hide_matte_source` / `feather_px` / `enabled`）を作成・部分更新・解除（`clear: true`） |
| `upsert_particle_layer` | 決定論的パーティクル（`kind`: `rain`\|`confetti`、`depth`: `behind`\|`front`、`seed` / `density` / `angle_deg` / `wind_speed` / `size_px` / `speed` / `opacity` / `color_hex` / `density_overrides`）を作成・部分更新 |
| `remove_particle_layer` | 指定 `particle_layer_id` のパーティクルレイヤーを削除 |

> **パリティ範囲の明記**: 現行 Rust エンジンおよび GUI の `ParticleKind` は `rain`（雨）と `confetti`（紙吹雪）の 2 種のみ実装されている。本シナリオでは実在する 2 種をそのまま公開し、未実装の種別は扱わない。

## 利用者シナリオ

### シナリオ 1: 2.5D 奥行きカメラとクリップ奥行き面（#496）を MCP / CLI で設定・確認・解除する

1. 制作アシスタントが背景クリップ（`v1`、奥に置く）・前景クリップ（`v2`、手前に置く、背景と判別できる色）を配置した `.sht` を用意し、設定前の基準プレビュー PNG を出力する。
2. `set_clip_depth_plane`（MCP および `shitateya cli apply`）で背景クリップを奥（`depth_z: -2.0`）、前景クリップを手前（`depth_z: 1.5`）へ配置する。さらに一方のクリップに対して `offset_x` のみ部分更新し、`depth_z`・`scale` 等が消えず保持されることを確認する。
3. まず `enabled: false` で `set_depth_camera` を設定し、`get_compositing_state` で設定は保存されているが `has_active_depth_camera: false` であることを確認する。続いて `enabled: true` へ部分更新し、`has_active_depth_camera: true` に切り替わることを確認する。
   - **ピントモード検証（`focus_keyframes` なし）**: `focus_keyframes` を設定しない状態で `dof_focus_mode: "follow_clip"` + `dof_focus_target_clip_id` を指定し、`get_compositing_state` で保持され描画に効くことを確認する。
   - **キーフレーム検証（`camera_keyframes` + `focus_keyframes`）**: 複数時刻（例: `0ms` / `1000ms` / `2000ms`）でカメラがオフアクシス移動し、`focus_keyframes` も遷移する設定を保存する（`focus_keyframes` が非空のときは `dof_focus_mode` より `focus_keyframes` が優先されるエンジン仕様を前提として分離検証する）。
4. `set_depth_camera` を部分更新する際、**省略した項目は保持**・**明示的な `null`（`dof_focus_target_clip_id`）や `[]`（`camera_keyframes` / `focus_keyframes`）は消去**される境界を確認する（例: `camera_roll_deg` のみ変更してキーフレームと被写界深度設定が全項目保持されること）。
5. `get_compositing_state` および新規 `ShitateyaApp` インスタンスでの `.sht` 再読込で、`depth_camera`・`clip_depth_planes`・`has_active_depth_camera: true` が欠落なく復元されることを確認する。
6. `render_timeline_frame`（プレビュー PNG）と `export_video`（MP4 を `ffmpeg` で同フレームへデコード）の双方で、**複数時刻（開始・中間・終了）** において基準フレームおよび時刻間で明確な視差・移動変化があり、かつ各時刻でプレビュー PNG と MP4 フレームの画素差が符号化誤差の範囲で一致することを確認する。あわせて前景・背景の前後遮蔽と、`auto_scale_for_depth: false` / オフアクシスカメラ時の投影変化も確認する。
7. `set_clip_depth_plane`（`clear: true`）を 2 本中 1 本のみ実行して他方が残ること、`set_depth_camera`（`clear: true`）で `depth_camera: null`・`has_active_depth_camera: false` となることを確認する。残りの奥行き面も解除後、再描画 PNG が基準フレームへ戻ることを確認する。また、設定変更直後の `undo_project` / `redo_project` で奥行きカメラ状態が正しく戻る・やり直せることを確認する（CLI 経路での `set_depth_camera` / `get_compositing_state` 呼び出し含む）。

### シナリオ 2: トラックマット合成（#497）を MCP / CLI で設定・モード切替・異常拒否・解除する

1. 映像クリップ（対象 `v1`、赤系など判別しやすい色）と、左半分だけ不透明・右半分が透明な型素材クリップ（`v2`、対象・背景のどちらとも異なる緑／青系色）および輝度グラデーション型素材を配置し、基準プレビュー PNG を出力する。
2. `set_clip_track_matte` で `mode: "alpha"`, `hide_matte_source: true`, `feather_px: 0.0`, `enabled: true` を設定し、`get_compositing_state` および `.sht` 再読込で一致を確認する。
3. プレビュー PNG と書き出し MP4 の双方で、型素材の不透明側のみ対象映像が表示され、透明側では背景が見えること、かつマット源クリップ自身の色が最終映像へ出ていないことを確認し、PNG↔MP4 画素一致も検証する。
   - あわせて `hide_matte_source: false` へ部分更新したとき、マット源クリップ自身が最終映像へ描画されること、および `enabled: false` へ部分更新したとき設定（`matte_clip_id` 等）を保持したまま型抜きが一時解除されることを確認する。
4. `enabled: true`, `hide_matte_source: true`, `mode: "alpha_inverted"` へ部分更新（`matte_clip_id`・`feather_px` 省略）すると、省略項目がすべて保持されたまま表示側と抜き側が反転することをプレビュー PNG・MP4 双方で確認する。
5. 輝度グラデーション型素材で `mode: "luma"` / `"luma_inverted"` をプレビュー PNG と書き出し MP4 の双方で確認（PNG↔MP4 一致含む）し、`feather_px: 6.0` が `feather_px: 0.0` と比べて境界領域に中間画素（ぼかし）を生むこと、および `.sht` 永続化を確認する。
6. 次の不正指定がすべて **英語原文を漏らさない分かりやすい日本語エラー** で拒否され、直前の有効なトラックマット設定・Undo 履歴・`.sht` ファイルが 1 バイトも変わらないことを確認する（MCP と CLI 双方の異常経路を含む）。
   - 自己参照（`matte_clip_id == clip_id`）
   - 2 段循環（A → B 済みの状態で B → A）および 3 段循環（A → B, B → C 済みの状態で C → A）
   - 存在しない対象 `clip_id`、存在しない `matte_clip_id`、空白のみの `matte_clip_id`
   - 音声トラック上のクリップを対象またはマット源に指定
   - `feather_px` の範囲外（`-1.0` や `40.1`）
   - 新規作成時の `matte_clip_id` 省略
7. `set_clip_track_matte`（`clear: true`）を CLI または MCP で実行し、2 本中 1 本だけ解除したときは他方が残ること、全解除時は `clip_track_mattes: {}` となり再描画 PNG で型抜きが解除されること、さらに `undo_project` / `redo_project` で復帰・再解除できることを確認する。

### シナリオ 3: 決定論的パーティクル演出（#499）を MCP / CLI で作成・再現確認・削除する

1. 背景クリップ（`v1`）と画面一部（中央など）を覆う不透明な前景クリップ（`v2`）の 2 トラック構成の `.sht` を用意し、基準プレビュー PNG を出力する。
2. `upsert_particle_layer`（MCP）で `id` を明示して `kind: "rain"`, `depth: "front"`, `seed: 1234`, `density: 120`, `angle_deg: 18.0`, `wind_speed: 0.6`, `size_px: 16.0`, `speed: 1.5`, `opacity: 0.9`, `color_hex: "#bfe8ff"`, `density_overrides: [{ id: "burst", start_ms: 500, end_ms: 1500, density: 400 }]` を作成する。
   - 補足: 現行エンジンは `layer.id` のハッシュを `seed` に混ぜる仕様（`particle.rs`）のため、別作品での完全再現検証では同一 `id` と同一 `seed` を明示指定する。また `confetti` は固定パレットで描画され `color_hex` を描画色へ使わないが、保存データ上は保持する。
3. 同一 `id`・同一 `seed`・同一パラメータで別作品に再作成した場合、および `.sht` を保存再読込した場合に、同一時刻の `render_timeline_frame` PNG が完全一致することを確認する。
   - **`density_overrides` の時刻効果**: 区間外（例: `200ms` / `1600ms`）と区間内（例: `800ms`）を比較し、区間内で粒子画素が明確に増加していることを確認する（区間外の粒数がベース `density` に戻っていることも検証）。
   - **前後遮蔽（`depth: "front"` vs `"behind"`）**: `kind` を変えずに `depth` だけ `"front"` → `"behind"` へ切り替えたとき、不透明な前景クリップ（`v2`）の内側領域から粒子が隠れ、背景領域には描画され続けることをプレビュー PNG と書き出し MP4 の双方で確認する。
4. `upsert_particle_layer` を CLI（`shitateya cli apply`）で部分更新して `kind: "confetti"` へ切り替え、**指定しなかった全項目**（`name`, `enabled`, `depth`, `start_ms`, `duration_ms`, `seed`, `density`, `angle_deg`, `wind_speed`, `size_px`, `speed`, `opacity`, `color_hex`, `density_overrides`）が保持されること、さらに `density_overrides: []` の明示指定で上書き区間が消去されることを確認する。雨・紙吹雪それぞれについてプレビュー PNG と書き出し MP4 の画素一致も確認する。
5. `remove_particle_layer`（CLI または MCP）で削除すると `particle_layers: []` となり、再描画 PNG が基準フレームへ戻ること、`undo_project` / `redo_project` で復元・再削除できること、同じ ID の再削除は候補 ID 付きの日本語エラーで拒否されることを確認する。

### シナリオ 4: 全 6 ツールの厳密入力検証と非破壊拒否

1. 全 6 ツールで未知パラメータ名・型違い（`mcp_strict_validation_scenarios` の全 112 ツール網羅スウィープを含む）が拒否され、メモリ状態・Undo 履歴・`.sht` バイト列が変化しないことを確認する。
2. 次の意味的な不正入力が **英語原文をそのまま漏らさない日本語エラー** で拒否され、プロジェクト（メモリ・Undo 履歴・`.sht`）を変更しないことを確認する（CLI 経由では非ゼロ終了ステータス＋日本語エラー＋`.sht` 不変も確認する）。
   - `set_depth_camera`: 要素数が 3 以外の `camera_position`、`camera_position == camera_target`、範囲外 `camera_fov_y_deg`（`0.5` / `180.0`）・`dof_blur_radius`（`-1.0` / `25.0`）・`dof_focus_distance` / `dof_focus_range`、非有限相当または不正型 `camera_roll_deg`、不正 `dof_focus_mode`、`dof_focus_mode: "follow_clip"` で対象クリップ未指定、存在しない／音声／空白の `dof_focus_target_clip_id`、不正 `camera_keyframes` / `focus_keyframes`（未知キー・不正 `easing`・要素数不正ベクトル・重複 `time_ms`・存在しない／音声の `focus_target_clip_id`）、`clear: true` と他項目の同時指定
   - `set_clip_depth_plane`: 範囲外 `depth_z`（`51.0`）・`offset_x`（`21.0`）・`scale`（`0.01`）・`rotation_x_deg`（`90.0`）・`rotation_y_deg`（`-90.0`）・`rotation_z_deg`（`361.0`）、存在しない `clip_id`、音声クリップ指定（`clear: true` 時含む）、`clear: true` と他項目の同時指定
   - `set_clip_track_matte`: 不正 `mode`、`clear: true` と他項目の同時指定、存在しないまたは音声クリップへの `clear: true`、シナリオ 2.6 の全不整合
   - `upsert_particle_layer`: 新規作成時の `name` / `start_ms` / `duration_ms` 欠落、`duration_ms: 0`、不正 `kind`（例: `"snow"`）・不正 `depth`、範囲外 `density`（`2001`）・`angle_deg`（`80.0`）・`wind_speed`（`3.0`）・`size_px`（`0.5`）・`speed`（`7.0`）・`opacity`（`1.2`）、不正 `color_hex`（`#` なし、長さ不正、16 進外文字）、不正 `density_overrides`（未知キー・`end_ms <= start_ms`・範囲外 `density`・空 ID）
   - `remove_particle_layer`: 空白・存在しない `particle_layer_id`（既存 ID がある場合は候補 ID 付き日本語エラー）
   - 補足: 未設定の既存クリップ／シーケンスへの `clear: true` は安全な無変更解除（idempotent）として扱い、存在しない／音声クリップへの `clear: true` は日本語エラーで拒否する。

### シナリオ 5: ドキュメント・件数・ディスパッチ完全同期

- `default_mcp_tools()`、`src-tauri/src/headless/` のディスパッチ、`docs/agent-guide.md` の全 112 ツール一覧・見出し、`README.md` の全 112 ツール表記、`scripts/arch-check.py`、`src/scenarios/mcp-docs-sync.test.ts`、および既存 `src-tauri/tests/*mcp*scenarios.rs`・`audio_dsp_mcp_70_scenarios.rs` の件数アサーションがすべて 112 で一致して通ること。

## 維持すべき不変条件

- 既存 `.sht` プロジェクト（R5 フィールドなし）の読込・編集・書き出し・Undo/Redo に影響しないこと。
- フロントエンド・`presets/`・`asset_library/`・`project/` の変更を行わず、進行中の他 PR と衝突しないこと。
