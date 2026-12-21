# 利用者シナリオ: AI エージェントが指定の書き方を誤っても黙って無視しない（Issue #79）

本書は、AI エージェント（MCP / `shitateya cli apply`）に写真・動画編集を任せた利用者が、エージェントが真偽値・数値・入れ子オブジェクト・パラメータ名の書き方を誤ったときに、黙って成功扱いにならず、その場で誤りの箇所と正しい書き方が返り、作品の中身と `.sht` ファイルが一切変わらないことを定義する。自動テスト（`src-tauri/tests/mcp_strict_validation_scenarios.rs`）と実装後レビューの基準とする。

## 登場人物と目的

- **利用者**: 写真レタッチやショート動画編集を AI エージェントに任せ、書き出しやプレビューで仕上がりを確認する人。
- **AI エージェント**: MCP サーバー（全 82 ツール）または `shitateya cli apply` 経由でプロジェクトを編集する。
- **目的**: エージェントが `"true"`・`"0.5"`・不正な `levels` / `hsl` / `style`・誤記したパラメータ名などを渡したとき、成功に見せて素通りさせず、誤りを即座に検知してやり直せるようにする。

## 通常の経過

1. エージェントがプロジェクトを作成し、画像レイヤー・テキストレイヤー・タイムラインクリップ（映像・BGM）・字幕キューを配置する。
2. **写真編集ツールの型・入れ子・誤記チェック**:
   - `update_layer` に `visible: "false"`（文字列の真偽値）や `opacity: "0.5"`（文字列の数値）、誤記キー `visble: false` を渡すと、`isError: true` で対象パラメータ名・期待型（または近い候補）を含むエラーが返る。
   - `apply_adjustment` や `update_layer` に不正な `levels`（`{"rgb": {"in_black": "bad"}}` やフラット誤記 `{"in_black": 10}`）や不正な `hsl`（`{"red": {"hue": "10"}}` や未定義バンド `{"cyan": {"hue": 10}}`）を渡すと、`levels` / `hsl` が黙って `null` に落ちたり既定値に戻ったりせず、エラーが返る。
   - `set_layer_transform`・`set_layer_locked`・`add_text_layer`・`add_shape_layer`・`add_layer_effect`・`apply_crop`・`set_tone_curve`・`set_color_wheels`・`set_selection`・`append_layer_brush_stroke`・`add_media_assets` でも同様に文字列の真偽値・数値・不正な入れ子・未知キーが拒否される。
3. **タイムライン・音声・字幕・プリセット・バッチツールの型・入れ子・誤記チェック**:
   - `add_timeline_clip`・`set_track_state`・`set_clip_audio_mix`・`set_track_audio_mix`・`update_clip_transform`・`update_clip_adjustment`・`set_clip_transition`・`upsert_clip_keyframe`・`add_clip_effect`・`upsert_ducking_rule`・`upsert_subtitle_cue`・`import_subtitles_srt`・`upsert_adjustment_clip`・`set_audio_split_edit`・`set_clip_speed_ramp`・`set_styled_transition`・`add_timeline_marker`・`snap_to_nearest_marker`・`detect_audio_beats_to_markers`・`export_video`・`relink_missing_assets`・`get_editing_recipes`・`list_presets`・`tune_preset`・`save_custom_macro`・`import_preset_json`・`batch_edit` で文字列の真偽値・数値・不正な入れ子・未知キーがすべて拒否される。
4. **全 82 ツール網羅検証**:
   - `tools/list` で公開されている全 82 ツールすべてに対し、未定義キーや宣言された型に反する値（真偽値に `"true"`、整数・数値に `"123"` 等）を渡しても、1 つも成功にならず誤ったパラメータ名を含むエラーが返る。
5. **無変更保証（メモリ状態＋保存ファイル）**:
   - 拒否された直後に `inspect_project` で確認してもリビジョン・レイヤー・タイムライン・色調補正が一切変わっておらず、ディスク上の `.sht` ファイルもバイト単位で完全に一致する。
   - `batch_edit` の途中手順で型誤りが起きた場合も、前の手順の変更を含めて完全にロールバックされ、メモリ状態と `.sht` ファイルのバイト列が変わらない。
6. **正しい書き方へのやり直し**:
   - エラー案内どおりに正しい型・正しい構造（`visible: false`、`opacity: 0.6`、`levels: { rgb: { in_black: 12, gamma: 1.1, in_white: 245 } }`、`muted: true`、明示的 `levels: null` による解除など）で呼び直すと成功し、`inspect_project` と開き直し後の `.sht` に正しく反映される。

## 外部から観測できる完了条件

- エージェントが「はい／いいえ」や数の指定を文字で渡すと、全 82 ツールいずれでも成功にならず、誤った指定名と期待される型を示すエラーが返る。
- エラー時、`inspect_project` の結果と保存された `.sht` ファイルのバイト列がいずれも呼び出し前と一致する。
- 正しい書き方でやり直したときはこれまでどおり成功し、編集が反映される。
