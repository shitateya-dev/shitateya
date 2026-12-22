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

1. 制作アシスタントが親クリップ（`parent_clip`、背景と識別しやすい色）と子クリップ（`child_clip`、別色）、さらに 3 段循環検証用の `grandchild_clip` を配置した `.sht` を用意し、親に回転・移動のキーフレームを設定する。基準状態のプレビュー PNG を出力する。
2. `set_clip_parent_anchor`（MCP）の単一変更と同時指定の契約を確認する：
   - **支点変更（位置維持補償あり）**: `child_clip` に `anchor_x: -0.5, anchor_y: 0.0, preserve_visual_position: true`（`at_time_ms` 省略時の既定は対象クリップの `start_ms`）を指定すると、支点値は更新されつつ `at_time_ms` 時点の見た目位置が飛ばず維持される（補償なし `preserve_visual_position: false` との違いも確認可能）。
   - **親子連動**: `parent_clip_id: "parent_clip"` を指定して連動させる。
   - **同時指定の契約**: 支点と親を同時に指定した場合、ヘッドレス層は変更前に**両方を全検証**（範囲・映像トラック・空白拒否・循環検査）し、片方でも不正なら支点も親も Undo 履歴も `.sht` も一切変えず拒否する。両方有効かつ両方変更ありの場合は「支点適用 → 親適用」の確定順で実行し（`ShitateyaApp` の公開 API を変更しないため Undo 履歴は最大 2 段、片方のみ変更時は 1 段）、単独の支点変更／親変更／連動解除は 1 回の `undo_project` で戻る。
   - **冪等性**: すでに同一の支点値（誤差 `<= 1e-9`）および同一の親（または親なし状態での `unparent_preserving_pose: true` / `parent_clip_id: null`）を再実行したとき、新しい Undo 履歴を積まず、既存の Redo 履歴を維持し、`.sht` ファイルのバイト列も変化しないこと（MCP・CLI 双方で確認）。
3. `get_mograph_state` および新規 `ShitateyaApp` インスタンスでの `.sht` 再読込で `clip_transform_hierarchy`（支点・親 ID）が欠落なく保持されることを確認する。
4. `render_timeline_frame`（プレビュー PNG）と `export_video`（MP4 を `ffmpeg` で同フレームへデコード）の双方で、**開始・途中・終了**の 3 時刻において子クリップが親の動きに追従して画素位置が変化し、かつ各時刻で PNG と MP4 フレームの平均絶対画素差（MAE）が小さく高い一致（PSNR >= 26dB 相当、符号化誤差内）を示すことを確認する。
5. 途中時刻（例: `at_time_ms: 500`）で `unparent_preserving_pose: true`（または `parent_clip_id: null, preserve_visual_pose: true`）を CLI（`shitateya cli apply`）または MCP で実行する。
   - 連動解除直前と直後の同フレーム PNG が見た目そのまま一致（**PSNR >= 45dB** かつ画素差分ほぼ 0）し、`parent_clip_id` が外れていること。
   - 別時刻（例: 開始・終了）では親に追従せず独立した位置に留まること。
   - `preserve_visual_pose: false` での解除では親の変形が焼き込まれない（ローカル変形がそのまま残る）ことも確認する。
   - `undo_project` / `redo_project` で親子連動状態が正しく復元・再解除されること。
6. 自己参照（`child -> child`）、2 段循環（`parent -> child`、すでに `child -> parent`）、**3 段循環**（`grandchild -> child -> parent` に対して `parent -> grandchild`）、および空文字／空白のみの `parent_clip_id`（コア層は空白を `None` 扱いするためヘッドレス層で明示拒否）が日本語の理由付きエラーで拒否され、既存 `.sht` バイト列・メモリ状態・Undo 履歴が一切変わらないことを確認する。

### シナリオ 2: パスのトリミング＋先端追従印（#485）を MCP / CLI で作成・更新・削除する

1. 背景クリップのみを配置した `.sht` を用意し、基準プレビュー PNG を出力する。
2. `upsert_trim_path`（MCP）で **3 次ベジェ曲線制御点（`handle_in_x/y`, `handle_out_x/y`）付き** アンカー列・`stroke_color_hex`（`#RRGGBB` / `#RRGGBBAA`）・`stroke_width_px`・`draw_duration_ms`（`< duration_ms`）・`easing: "cubic_bezier"` + `bezier: [0.42, 0.0, 0.58, 1.0]`・`closed`・`dashed`・`line_cap`・`line_join`・`opacity`・`trim_start_pct`・`trim_end_pct`・`marker: { kind: "arrow", color_hex: "#f97316", orient_to_path: true }` を持つパス演出を作成する。
3. `get_mograph_state` および `.sht` 再読込で全項目が欠落なく復元されることを確認する。
4. `render_timeline_frame`（プレビュー PNG）と `export_video`（MP4 デコードフレーム）の双方で、**開始・途中・終了・保持区間**を比較し、
   - 基準フレームとの明確な画素差分があること、
   - 開始 < 途中 < 終了の順で描画画素数が明確に増え描き進んでいること、
   - **直線の中点から外れた曲線上の領域に描画画素が現れること**（制御点が無視された直線描画では失敗する）、
   - `easing: "cubic_bezier"`（または `ease_in_out`）と `linear` で途中時刻の描画画素が異なること、
   - `draw_duration_ms < duration_ms` のとき描き切り完了時刻以降も保持区間として完了絵が維持されること、
   - 各時刻で PNG と MP4 フレームの画素が符号化誤差内で一致（PSNR >= 26dB）すること
   を確認する。
5. CLI（`shitateya cli apply`）から `upsert_trim_path` で `stroke_color_hex` のみ部分更新し、`name`・`anchors`・`easing`・`draw_duration_ms`・`marker` がすべて保持されることを確認する。
   - `marker: { kind: "circle" }` の部分更新で省略した `marker.size_px` 等が保持されること。
   - `draw_duration_ms: null` で `None`（尺全体を使って描き切る）へ戻り、描き切りタイミングが変化すること。
   - `marker: { kind: "image", image_path: "<実在PNG>" }` を指定したとき、**プレビュー PNG と MP4 上にカスタム画像印が実描画されること**。
   - `dashed: true` / `trim_start_pct > 0.0` の設定変更が描画画素に反映されること。
6. `remove_trim_path`（MCP または CLI）で削除すると `trim_paths: []` となり再描画 PNG が基準フレームへ戻ること、`undo_project` / `redo_project` で復元・再削除できること、存在しない ID の削除は候補 ID 付きの日本語エラーで拒否されること（`map_core_error` が拾わない `TimelineError::NotFound` を英語漏洩させずに変換すること）を確認する。

### シナリオ 3: 透過連番 PNG の読込・欠番処理・差替・書き出し（#489）を MCP / CLI で一貫実行する

1. 色・形状がはっきり異なる**桁跨ぎ**の連番 PNG（例: `cel_1.png`, `cel_2.png`, `cel_10.png` のように辞書順と数値順が異なる構成、または `cel_1.png, cel_2.png, cel_4.png, ..., cel_10.png` で欠番あり）および差替用 PNG（`sub.png`, `fix_3.png`, `replace_2.png`）を一時ディレクトリへ生成する。
2. `import_image_sequence`（MCP）で `dir_path` 指定による読み込みを行い、`get_mograph_state` で
   - **桁跨ぎの自然順（数値昇順）**で取り込まれ（`cel_2` が `cel_10` より前に配置される）、
   - `missing_indices` が正確に検出され、総スロット数 `end_number - start_number + 1`（欠番を詰めない）であることを確認する。
3. 別クリップで `paths` 指定（順不同 `[cel_10, cel_1, cel_2]` 等）および `start_frame > 0`・`placement_mode`（`append` / `overlay` / `exact`）・`transform` 指定でも数値昇順で取り込まれることを CLI（`shitateya cli apply`）経由で確認する。
4. 欠番スロットの描画を `render_timeline_frame` で比較する：
   - 既定 `leave_blank` では欠番コマが空白（背景のみ）、
   - `update_image_sequence` で `gap_policy: "hold_previous"` にすると直前の実在コマと一致、
   - `gap_policy: "substitute_path"` + `substitute_path: "sub.png"` にすると差替画像が描画される。
   - **仕様明記**: `set_gap_policy` のコア実装は `substitute_path` 省略時に既存パスを保持するため、`leave_blank` / `hold_previous` へ切り替えても既存 `substitute_path` は保持される（再度 `substitute_path` 方針へ戻す際に再利用可能）。一方、`gap_policy: "substitute_path"` かつ欠番ありの状態で `substitute_path: null` や未設定のままにすることは日本語 `InvalidRequest` で拒否する。
5. `update_image_sequence` で
   - 欠番スロットの補完（例: `replace_frame_number: 3, replace_frame_path: "fix_3.png"`）を実行すると、`missing_indices` から対象番号が除かれ、対象コマが `fix_3.png` の画素になり、他コマの番号・位置は一切ずれないこと、
   - **既存コマの差し替え**（例: `replace_frame_number: 2, replace_frame_path: "replace_2.png"`）でも他コマがずれず 2 コマ目だけが差し替わること、
   - **冪等性（MCP・CLI 双方）**: すでに同一の `gap_policy`（および同一 `substitute_path`）でコマ差替なしの `update_image_sequence` を再実行したとき、Undo 履歴を増やさず、既存の Redo 履歴も維持し、`.sht` バイト列も 1 バイトも変わらないこと
   を確認する。
6. `export_timeline_png_sequence`（MCP および CLI）で次の 3 条件を書き出す：
   - **欠番あり・透過背景（`transparent_background: true`）**: `leave_blank` の欠番コマを詰めずに総スロット数の枚数が出力され、欠番コマの背景未描画画素はアルファ `0` の RGBA8 透過を保つこと。
   - **補完後・透過背景（`transparent_background: true`）**: 指定した `prefix` / `start_number` / `pad_width` どおりのファイル名で、`frame_count`・`exported_paths.len()` が指定範囲（`start_frame`..`end_frame`）と厳密一致し、各コマが互いに異なり、背景未描画画素のアルファが `0` であること。
   - **不透明背景（`transparent_background: false, background_hex: "#112233"`）**: 出力画素の背景領域が `#112233` と一致し、同一背景条件で取得した `render_timeline_frame` PNG と一致すること。
7. `.sht` を保存再読込しても連番設定・差替済みコマ・欠番方針が欠落なく残り、`undo_project` / `redo_project` で変更を戻せる・やり直せることを確認する。

### シナリオ 4: 全 7 ツールの厳密日本語入力検証と非破壊拒否（MCP & CLI）

1. 全 7 ツールで未知パラメータ名・型違い（`mcp_strict_validation_scenarios` の全 119 ツール網羅スウィープ含む）が拒否され、メモリ状態・Undo 履歴・`.sht` バイト列が変化しないことを確認する。
2. `get_mograph_state` を空プロジェクト（初期状態）に対して呼ぶと空のマップ／配列が返り、未存在の `.sht` パスはエラーになることを確認する。
3. 次の意味的な不正入力が **英語原文（`"Trim path "`, `"Invalid trim path"`, `"TrimPathOverlay not found"`, `"Invalid image sequence gap policy"`, `"Clip id already exists"`, `"Cannot place media clip on subtitle track"`, `"Frame-based timing applies to video tracks only"`, `"parameter '"`, `"Invalid timeline specification"` など）を漏らさない日本語エラー** で拒否され、プロジェクト（メモリ・Undo 履歴・`.sht`）を 1 バイトも変更しないことを確認する（CLI 経路の非ゼロ終了＋日本語エラー＋`.sht` 不変も含む）。
   - `set_clip_parent_anchor`: 存在しない／音声 `clip_id`、存在しない／音声／空文字／空白のみ `parent_clip_id`、範囲外／非有限 `anchor_x` / `anchor_y`、`unparent_preserving_pose: true` と非 `null` の `parent_clip_id` 同時指定、自己参照・2 段循環・3 段循環、**支点と循環親の同時指定**（支点も不変）、変更対象項目なし（`project_path` + `clip_id` のみ）
   - `upsert_trim_path`: 新規作成時の `name` / `start_ms` / `duration_ms` / `anchors` 欠落、`duration_ms: 0`、`draw_duration_ms: 0` または `> duration_ms`、**部分更新でのクロスフィールド不整合**（既存 `draw_duration_ms` 未満への `duration_ms` 短縮、既存 `trim_end_pct` 超過への `trim_start_pct` 引き上げ等）、`trim_start_pct > trim_end_pct` または範囲外、`anchors` 2 点未満・座標範囲外（`-0.5..=1.5` 外）・未知キー、**3 桁 `#RGB` を含む**不正 `stroke_color_hex`・範囲外 `stroke_width_px`・`opacity`・不正 `line_cap`/`line_join`・不正 `easing`/`bezier`、`dashed: true` 時の `dash_length_px <= 0` / `dash_gap_px <= 0`、`marker` 未知キー・不正 `kind`・範囲外 `size_px`・不正色（`#RGB` 含む）・`kind: "image"` で `image_path` 欠落／未存在ファイル
   - `remove_trim_path`: 空白・存在しない `trim_path_id`（候補 ID 付き）
   - `import_image_sequence`: 存在しない／音声／字幕 `track_id`、重複 `clip_id`、空白 `name`、`paths` と `dir_path` の両方未指定または両方指定、空 `paths`、非 PNG ファイル、番号なし PNG（`abc.png`）、連番番号重複、未存在／空の `dir_path`、不正 `gap_policy`、欠番ありで `gap_policy: "substitute_path"` なのに `substitute_path` 未指定／未存在、不正 `placement_mode`、不正 `transform`（未知キー・範囲外）
   - `update_image_sequence`: 存在しない／非連番 `clip_id`、更新項目なし、`replace_frame_number` と `replace_frame_path` の片方のみ指定、範囲外 `replace_frame_number`、未存在 `replace_frame_path`、不正 `gap_policy`、未存在 `substitute_path`、欠番あり `substitute_path` 方針への `substitute_path: null`
   - `export_timeline_png_sequence`: 空白 `output_dir`、`prefix` の空文字／`/`／`\`／`..`、範囲外 `pad_width`（`13`）、`width`/`height` の片方のみ指定・範囲外、`end_frame <= start_frame`、`start_frame >= total_frames`（`end_frame` 省略時）、不正 `background_hex`

### シナリオ 5: ドキュメント・件数・ディスパッチ完全同期

- `default_mcp_tools()`、`src-tauri/src/headless/` のディスパッチ、`docs/agent-guide.md` の全 119 ツール一覧・見出し、`README.md` の全 119 ツール表記、`scripts/arch-check.py`、`src/scenarios/mcp-docs-sync.test.ts` がすべて一致して通ること。
- ツール件数 `119` をアサートする既存 6 ファイル（`audio_dsp_mcp_70_scenarios.rs`, `mcp_asset_library_362_scenarios.rs`, `mcp_blend_keyframes_310_scenarios.rs`, `mcp_scene3d_71_scenarios.rs`, `mcp_scene_presets_370_scenarios.rs`, `mcp_strict_validation_scenarios.rs`）＋新規 1 ファイル（`mcp_mograph_r2_scenarios.rs`）の計 7 ファイル、および `mcp_compositing_r5_scenarios.rs` を含めた**全 8 スイート**がすべて通過すること。

## 維持すべき不変条件

- 既存 `.sht` プロジェクト（対象フィールドなし）の読込・編集・書き出し・Undo/Redo に影響しないこと。
- `crates/shitateya-core/src/app/mod.rs`・`render/`・`project/`・`asset_library/`・`packaging/`・`src/features/` を変更せず、進行中の他 PR と衝突しないこと。
