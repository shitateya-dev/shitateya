# CLI / MCP からの R2 モーショングラフィックス・連番画像操作シナリオ（Issue #633）

## 目的と利用者

- **利用者**: 映像制作の自動化・下準備を担う外部 AI エージェント（`shitateya mcp` / `shitateya cli apply`）および、その `.sht` 作品ファイルを受け取って仕上げる人間の編集者
- **背景と困りごと**:
  - Shitateya の Rust エンジンと GUI はすでに **親子関係・支点調整（#486）**・**パスのトリミング＋先端追従印（#485）**・**透過連番 PNG の読込・欠番処理・差替・書き出し（#489）** を備えているが、ヘッドレス CLI / MCP の操作口からは設定・確認・変更・書き出しができない。
  - 自動編集から人の仕上げへ一気通貫で引き継げず、手作業での作り直しや受け渡し時の確認漏れが発生する。
- **達成したい状態**:
  - 同じ `.sht` プロジェクトに対し、CLI / MCP から GUI と同一スキーマで 3 機能を設定・部分更新・一覧確認・解除・入出力でき、保存再読込後も欠落しない。
  - 確認用静止画（`render_timeline_frame`）・書き出し動画（`export_video`）・書き出し透過連番 PNG（`export_timeline_png_sequence`）の三経路で、同一の Rust 評価・描画経路による明確な画素変化と一致が確認できる。
  - 誤った入力・循環参照・存在しない対象ではメモリ状態・取り消し履歴・保存済み `.sht` を一切変えずに分かりやすい日本語（必要に応じ候補 ID 付き）で理由を返して拒否する。

## 対象ツール（新規 7 ツール、総数 112 → 119）

| ツール名 | 役割 |
| :--- | :--- |
| `get_mograph_state` | シーケンス上の `clip_transform_hierarchy` / `trim_paths` / `clip_image_sequences` を読み取り専用で取得 |
| `set_clip_parent_anchor` | 映像クリップの支点（`anchor_x` / `anchor_y`）・親クリップ（`parent_clip_id`）の設定・部分更新・見た目姿勢維持の連動解除（`unparent_preserving_pose: true` または `parent_clip_id: null`） |
| `upsert_trim_path` | 描き進む線と先端追従印（`TrimPathOverlay`）の作成・部分更新（直線／3 次ベジェ曲線頂点、描き切り時間、イージング、破線、先端印 `none`/`arrow`/`pin`/`circle`/`image`） |
| `remove_trim_path` | 指定 `trim_path_id` のパスのトリミング演出を削除 |
| `import_image_sequence` | 連番 PNG（`paths` または `dir_path` のどちらか一方）を自然順で数値ソート・欠番検出し、タイムライン上へフレーム精度の連番クリップとして配置 |
| `update_image_sequence` | 既存連番クリップの欠番処理方針（`gap_policy` / `substitute_path`）変更および指定番号 1 コマの差し替え・補完（`replace_frame_number` + `replace_frame_path`） |
| `export_timeline_png_sequence` | タイムライン（または指定フレーム区間）を透過 RGBA8 連番 PNG（任意背景色も可）として書き出し |

## 利用者シナリオ

### シナリオ 1: 親子関係・支点調整（#486）を MCP / CLI で設定・維持解除・復元する

1. 制作アシスタントが親クリップ（`parent_clip`、背景と識別しやすい色）と子クリップ（`child_clip`、別色）を配置した `.sht` を用意し、親に回転・移動のキーフレームを設定する。基準状態のプレビュー PNG を出力する。
2. `set_clip_parent_anchor`（MCP）で `child_clip` の支点を根元側（例: `anchor_x: -0.5, anchor_y: 0.0`）に設定し、続けて `parent_clip_id: "parent_clip"` を指定して親子連動させる。
   - **検証（同時指定の非破壊性）**: `anchor_x` 変更と循環する `parent_clip_id` を同時に渡した場合、支点も含めて一切変更されず日本語エラーで拒否されること。
   - **検証（冪等性）**: すでに同じ支点・同じ親（またはすでに親なしでの `unparent_preserving_pose: true` / `parent_clip_id: null`）を再実行したとき、新しい Undo 履歴が積まれず、既存の Redo 履歴が維持され、`.sht` ファイルのバイト列も変化しないこと。
3. `get_mograph_state` および新規 `ShitateyaApp` インスタンスでの `.sht` 再読込で `clip_transform_hierarchy`（支点・親 ID）が欠落なく保持されることを確認する。
4. `render_timeline_frame`（プレビュー PNG）と `export_video`（MP4 を `ffmpeg` で同フレームへデコード）の双方で、開始・途中・終了の各時刻において子クリップが親の動きに追従して画素位置が変化し、かつ各時刻で PNG と MP4 フレームの画素が符号化誤差内で一致することを確認する。
5. 途中時刻（例: `at_time_ms: 500`）で `unparent_preserving_pose: true` を CLI（`shitateya cli apply`）または MCP で実行する。
   - 連動解除直前と直後の同フレーム PNG が見た目そのまま一致（高 PSNR）し、`parent_clip_id` が外れていること。
   - その後、別の時刻では親に追従せず独立した位置に留まること。
   - `undo_project` / `redo_project` で親子連動状態が正しく復元・再解除されること。
6. 自己参照（`child -> child`）および 2 段循環（`parent -> child`、すでに `child -> parent` がある状態）が日本語の理由付きエラーで拒否され、既存 `.sht` バイト列・メモリ状態・Undo 履歴が一切変わらないことを確認する。

### シナリオ 2: パスのトリミング＋先端追従印（#485）を MCP / CLI で作成・更新・削除する

1. 背景クリップのみを配置した `.sht` を用意し、基準プレビュー PNG を出力する。
2. `upsert_trim_path`（MCP）で曲線制御点を含むアンカー列・`stroke_color_hex`・`stroke_width_px`・`draw_duration_ms`・`easing: "ease_in_out"`・`marker: { kind: "arrow", color_hex: "#f97316", orient_to_path: true }` を持つパス演出を作成する。
3. `get_mograph_state` および `.sht` 再読込で全項目が欠落なく復元されることを確認する。
4. `render_timeline_frame`（プレビュー PNG）と `export_video`（MP4 デコードフレーム）の双方で、**開始・途中・終了**の 3 時刻を比較し、
   - 基準フレームとの明確な画素差分があること、
   - 開始 < 途中 < 終了の順で描画画素数が明確に増え描き進んでいること、
   - 各時刻で PNG と MP4 フレームの画素が符号化誤差内で一致すること
   を確認する。
5. CLI（`shitateya cli apply`）から `upsert_trim_path` で `stroke_color_hex` のみ部分更新し、`name`・`anchors`・`easing`・`draw_duration_ms`・`marker` がすべて保持されることを確認する。さらに `marker: { kind: "circle" }` の部分更新で `marker.size_px` 等が保持されること、`draw_duration_ms: null` で `None`（尺全体）へ戻せること、`marker.kind: "image"` で実在 PNG ファイルを指定できることを確認する。
6. `remove_trim_path`（MCP または CLI）で削除すると `trim_paths: []` となり再描画 PNG が基準フレームへ戻ること、`undo_project` / `redo_project` で復元・再削除できること、存在しない ID の削除は候補 ID 付きの日本語エラーで拒否されることを確認する。

### シナリオ 3: 透過連番 PNG の読込・欠番処理・差替・書き出し（#489）を MCP / CLI で一貫実行する

1. 色・形状がはっきり異なる連番 PNG（例: `cel_1.png`, `cel_2.png`, `cel_4.png` — 3 番が欠番）および差替用 PNG（`sub.png`, `fix_3.png`）を一時ディレクトリへ生成する。
2. `import_image_sequence`（MCP）で `dir_path` 指定（または `paths` 指定）による読み込みを行い、`get_mograph_state` で
   - 自然順（数値昇順）で取り込まれ、
   - `missing_indices: [3]` が検出され、総スロット数が 4（欠番を詰めない）であることを確認する。
3. 別クリップで `paths` 指定（順不同 `[cel_4, cel_1, cel_2]`）でも同じく数値昇順＋`missing_indices: [3]` で取り込まれることを CLI（`shitateya cli apply`）経由で確認する。
4. 欠番スロット（3 コマ目）の描画を `render_timeline_frame` で比較する：
   - 既定 `leave_blank` では 3 コマ目が空白（背景のみ）、
   - `update_image_sequence` で `gap_policy: "hold_previous"` にすると 2 コマ目と一致、
   - `gap_policy: "substitute_path"` + `substitute_path: "sub.png"` にすると差替画像が描画される。
5. `update_image_sequence` で `replace_frame_number: 3, replace_frame_path: "fix_3.png"` を実行すると、`missing_indices: []` となり、3 コマ目が `fix_3.png` の画素になり、前後の 1・2・4 コマ目の位置・内容は一切ずれない。
   - **検証（冪等性）**: すでに同一の `gap_policy`（＋同一 `substitute_path`）でコマ差替なしの `update_image_sequence` を再実行したとき、Undo 履歴を増やさず `.sht` バイト列も変更しないこと。
6. `export_timeline_png_sequence`（MCP および CLI）で `transparent_background: true` と `transparent_background: false` の書き出しを行い、
   - `frame_count` と `exported_paths.len()` が指定フレーム範囲（例: `start_frame: 0, end_frame: 4` → 4 枚）に厳密一致すること、
   - 出力 PNG が実在・RGBA8 透過保持（背景未描画画素のアルファが `0`）であること、
   - 各コマの PNG 画素が互いに異なり（1 コマ目 ≠ 2 コマ目 ≠ 3 コマ目 ≠ 4 コマ目）、同フレームの `render_timeline_frame` と一致すること
   を確認する。
7. `.sht` を保存再読込しても連番設定・差替済みコマ・欠番方針が欠落なく残り、`undo_project` / `redo_project` で変更を戻せる・やり直せることを確認する。

### シナリオ 4: 全 7 ツールの厳密日本語入力検証と非破壊拒否（MCP & CLI）

1. 全 7 ツールで未知パラメータ名・型違い（`mcp_strict_validation_scenarios` の全 119 ツール網羅スウィープ含む）が拒否され、メモリ状態・Undo 履歴・`.sht` バイト列が変化しないことを確認する。
2. 次の意味的な不正入力が **英語原文を漏らさない日本語エラー** で拒否され、プロジェクト（メモリ・Undo 履歴・`.sht`）を 1 バイトも変更しないことを確認する（CLI 経路の非ゼロ終了＋日本語エラー＋`.sht` 不変も含む）。
   - `set_clip_parent_anchor`: 存在しない／音声 `clip_id`、存在しない／音声／空白 `parent_clip_id`、範囲外／非有限 `anchor_x` / `anchor_y`、`unparent_preserving_pose: true` と非 `null` の `parent_clip_id` 同時指定、自己参照・循環参照（2 段・3 段）、変更対象項目なし（`project_path` + `clip_id` のみで支点・親とも未指定）
   - `upsert_trim_path`: 新規作成時の `name` / `start_ms` / `duration_ms` / `anchors` 欠落、`duration_ms: 0`、`draw_duration_ms: 0` または `> duration_ms`、`trim_start_pct > trim_end_pct` または範囲外、`anchors` 2 点未満・座標範囲外（`-0.5..=1.5` 外）・未知キー、不正 `stroke_color_hex`・範囲外 `stroke_width_px`・`opacity`・不正 `line_cap`/`line_join`・不正 `easing`/`bezier`、`dashed: true` 時の `dash_length_px <= 0` / `dash_gap_px <= 0`、`marker` 未知キー・不正 `kind`・範囲外 `size_px`・不正色・`kind: "image"` で `image_path` 欠落／未存在ファイル
   - `remove_trim_path`: 空白・存在しない `trim_path_id`（候補 ID 付き）
   - `import_image_sequence`: 存在しない／音声 `track_id`、重複 `clip_id`、空白 `name`、`paths` と `dir_path` の両方未指定または両方指定、空 `paths`、未存在 `dir_path`、不正 `gap_policy`、欠番ありで `gap_policy: "substitute_path"` なのに `substitute_path` 未指定／未存在、不正 `placement_mode`、不正 `transform`（未知キー・範囲外）
   - `update_image_sequence`: 存在しない／非連番 `clip_id`、更新項目なし、`replace_frame_number` と `replace_frame_path` の片方のみ指定、範囲外 `replace_frame_number`、未存在 `replace_frame_path`、不正 `gap_policy`、未存在 `substitute_path`
   - `export_timeline_png_sequence`: 空白 `output_dir`、`prefix` にパス区切り／`..`、範囲外 `pad_width`（`13`）、`width`/`height` の片方のみ指定・範囲外、`end_frame <= start_frame`、`start_frame >= total_frames`（`end_frame` 省略時）、不正 `background_hex`

### シナリオ 5: ドキュメント・件数・ディスパッチ完全同期

- `default_mcp_tools()`、`src-tauri/src/headless/` のディスパッチ、`docs/agent-guide.md` の全 119 ツール一覧・見出し、`README.md` の全 119 ツール表記、`scripts/arch-check.py`、`src/scenarios/mcp-docs-sync.test.ts`、および全 8 本の Rust MCP シナリオテストスイート（件数アサーション 119）がすべて一致して通ること。

## 維持すべき不変条件

- 既存 `.sht` プロジェクト（対象フィールドなし）の読込・編集・書き出し・Undo/Redo に影響しないこと。
- `crates/shitateya-core/src/app/mod.rs`・`render/`・`project/`・`asset_library/`・`packaging/`・`src/features/` を変更せず、進行中の他 PR と衝突しないこと。
