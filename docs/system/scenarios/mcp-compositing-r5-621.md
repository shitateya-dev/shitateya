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

1. 制作アシスタントが背景クリップ（`v1`）・前景クリップ（`v2`）を配置した `.sht` を用意し、まず設定前の基準プレビュー PNG を出力する。
2. `set_clip_depth_plane`（MCP および `shitateya cli apply` の両経路）で背景クリップを奥（`depth_z: -2.0`）、前景クリップを手前（`depth_z: 1.5`）へ配置する。
3. `set_depth_camera` で `camera_position`・`camera_target`・`camera_fov_y_deg`・被写界深度（`dof_enabled`, `dof_focus_distance`, `dof_focus_range`, `dof_blur_radius`, `dof_focus_mode`）・`camera_keyframes`・`focus_keyframes` を設定する。
4. `set_depth_camera` を部分更新（例: `camera_roll_deg` のみ変更）したとき、先に設定した `camera_keyframes` や被写界深度設定が消えず保持されることを確認する。
5. `get_compositing_state` および新規 `ShitateyaApp` インスタンスでの `.sht` 再読込で、`depth_camera`・`clip_depth_planes`・`has_active_depth_camera: true` が欠落なく復元されることを確認する。
6. `render_timeline_frame`（プレビュー PNG）と `export_video`（MP4 を `ffmpeg` で同フレームへデコード）の双方で、基準フレームに対して明確な視差・描画変化があり、かつプレビュー PNG と MP4 該当フレームの画素差が符号化誤差の範囲で一致することを確認する。
7. `set_depth_camera`（`clear: true`）と `set_clip_depth_plane`（`clear: true`）で解除後、`get_compositing_state` で `depth_camera: null`・`clip_depth_planes: {}`・`has_active_depth_camera: false` となり、再描画 PNG が基準フレームへ戻ることを確認する。

### シナリオ 2: トラックマット合成（#497）を MCP で設定・モード切替・異常拒否・解除する

1. 映像クリップ（対象 `v1`）と、左半分だけ不透明・右半分が透明な型素材クリップ（`v2`、または輝度差のあるマット素材）を配置し、基準プレビュー PNG を出力する。
2. `set_clip_track_matte` で `mode: "alpha"`, `hide_matte_source: true`, `feather_px: 0.0` を設定し、`get_compositing_state` および `.sht` 再読込で一致を確認する。
3. プレビュー PNG と書き出し MP4 の双方で、型素材の不透明側のみ対象映像が表示され、透明側では対象映像が抜けて背景が見えること、かつマット源クリップ自体は最終映像へ出ていないことを確認する。
4. `mode: "alpha_inverted"` へ部分更新（`matte_clip_id` 省略）すると、`matte_clip_id` が保持されたまま表示側と抜き側が反転することをプレビュー PNG・MP4 双方で確認する。
5. `mode: "luma"` / `"luma_inverted"` と `feather_px: 6.0` を輝度グラデーション型素材で設定し、明るい側／暗い側の切り替わりと `.sht` 永続化を確認する。
6. 次の不正指定がすべて分かりやすい日本語エラーで拒否され、直前の有効なトラックマット設定および `.sht` ファイルが 1 バイトも変わらないことを確認する。
   - 自己参照（`matte_clip_id == clip_id`）
   - 循環参照（A → B 済みの状態で B → A を指定）
   - 存在しないマット源クリップ ID
   - 音声トラック上のクリップを対象またはマット源に指定
   - `feather_px` の範囲外（`-1.0` や `40.1`）
   - 新規作成時の `matte_clip_id` 省略
7. `set_clip_track_matte`（`clear: true`）で解除すると `clip_track_mattes: {}` に戻り、再描画 PNG で型抜きが解除されることを確認する。

### シナリオ 3: 決定論的パーティクル演出（#499）を MCP / CLI で作成・再現確認・削除する

1. ベース映像のみの `.sht` で基準プレビュー PNG を出力する。
2. `upsert_particle_layer`（MCP）で `kind: "rain"`, `depth: "front"`, `seed: 1234`, `density: 120`, `angle_deg: 18.0`, `wind_speed: 0.6`, `size_px: 16.0`, `speed: 1.5`, `opacity: 0.9`, `color_hex: "#bfe8ff"`, `density_overrides: [{ id: "burst", start_ms: 500, end_ms: 1500, density: 400 }]` を作成する。
3. 同一 `seed`・同一パラメータで別作品に再作成した場合、および `.sht` を保存再読込した場合に、同一時刻の `render_timeline_frame` PNG が完全一致することを確認する。
4. `upsert_particle_layer` の部分更新（`depth: "behind"`, `kind: "confetti"`）を CLI（`shitateya cli apply`）で実行し、指定しなかった項目（`seed`, `start_ms`, `duration_ms` 等）が保持されたまま変更が反映され、プレビュー PNG と書き出し MP4 双方で紙吹雪の画素変化（および雨レイヤーとの違い）を確認する。
5. `remove_particle_layer` で削除すると `particle_layers: []` となり、再描画 PNG が基準フレームへ戻ること、同じ ID の再削除は候補 ID 付きの日本語エラーで拒否されることを確認する。

### シナリオ 4: 全 6 ツールの厳密入力検証と非破壊拒否

1. 全 6 ツールで未知パラメータ名・型違い（`mcp_strict_validation_scenarios` の全 112 ツール網羅スウィープを含む）が拒否され、メモリ状態と `.sht` バイト列が変化しないことを確認する。
2. 意味的な不正入力が日本語エラーで拒否され、プロジェクトを変更しないことを確認する。
   - `set_depth_camera`: 要素数が 3 以外の `camera_position`、`camera_position == camera_target`、範囲外 `camera_fov_y_deg`（`0.5` / `180.0`）・`dof_blur_radius`（`-1.0` / `25.0`）、不正 `dof_focus_mode`、不正 `camera_keyframes` / `focus_keyframes`（未知キー・不正 `easing`・要素数不正ベクトル）、`clear: true` と他項目の同時指定、空白のみの `dof_focus_target_clip_id`
   - `set_clip_depth_plane`: 範囲外 `depth_z`（`51.0`）・`scale`（`0.01`）・`rotation_x_deg`（`90.0`）、存在しない `clip_id`、音声クリップ指定、`clear: true` と他項目の同時指定
   - `set_clip_track_matte`: 不正 `mode`、`clear: true` と他項目の同時指定、シナリオ 2.6 の全不整合
   - `upsert_particle_layer`: 新規作成時の `name` / `start_ms` / `duration_ms` 欠落、`duration_ms: 0`、不正 `kind`（例: `"snow"`）・不正 `depth`、範囲外 `density`（`2001`）・`angle_deg`（`80.0`）・`wind_speed`（`3.0`）・`size_px`（`0.5`）・`speed`（`7.0`）・`opacity`（`1.2`）、不正 `color_hex`、不正 `density_overrides`（未知キー・`end_ms <= start_ms`・範囲外 `density`）
   - `remove_particle_layer`: 空白・存在しない `particle_layer_id`

### シナリオ 5: ドキュメント・件数・ディスパッチ完全同期

- `default_mcp_tools()`、`src-tauri/src/headless/` のディスパッチ、`docs/agent-guide.md` の全 112 ツール一覧・見出し、`README.md` の全 112 ツール表記、`scripts/arch-check.py`、`src/scenarios/mcp-docs-sync.test.ts`、および既存 `src-tauri/tests/*mcp*scenarios.rs`・`audio_dsp_mcp_70_scenarios.rs` の件数アサーションがすべて 112 で一致して通ること。

## 維持すべき不変条件

- 既存 `.sht` プロジェクト（R5 フィールドなし）の読込・編集・書き出し・Undo/Redo に影響しないこと。
- フロントエンド・`presets/`・`asset_library/`・`project/` の変更を行わず、進行中の他 PR と衝突しないこと。
