# 利用者シナリオ：字幕ドメインおよびタイムライン 3D モデル演出ドメインの境界・数値/文字列安全・後方互換 QA（Issue #1183）

## 対象者と目的
- **対象者**：映像制作者および AI エージェント（ヘッドレス CLI / MCP 経由の編集呼び出し元を含む）
- **状況**：タイムライン上の字幕（スタイル・配置・アニメーション・SRT 入出力・SVG 描画）および 3D モデル演出（ファイル種別判定・環境光プリセット・姿勢／カメラ／照明／色コード・キーフレーム補間と分割・部分更新パッチ）を編集・検証・書き出しする場面。
- **目的**：制御文字・特殊区切り文字・BOM・非 ASCII 空白・不正色コード・非有限数値（`NaN` / `±Infinity`）・負のゼロ（`-0.0`）・極端な座標／角度／倍率・ゼロ長ライト方向・ゼロ尺／逆転／オーバーフロー時刻が混入しても、文字崩れ・不正 XML/FFmpeg 式・描画破綻・異常終了を起こさず、既存の正常データの後方互換と決定論的動作を保った安全な結果または明確なエラーを返すこと。

## ボーイスカウト整理判断
- **判断**：本丸 2 ファイル（`subtitles.rs` / `model3d.rs`）に閉じた局所対応とし、公開 API 破壊・層移動・他ファイル編集は行わない。
- **別 Issue 切り出し候補（本丸スコープ外・既存負債）**：
  - `model3d.rs` 内の非公開 `resolve_segment_easing` と `timeline/domain/mod.rs` の公開 `resolve_segment_easing` で、`a=EaseIn, b=EaseOut` のような非 Linear 競合時の優先規則が異なる（変更すると既存 #1078 ベースラインや分割回帰契約へ波及し得るため、本丸では既存挙動を維持する）。
  - `subtitles.rs` と `karaoke.rs` の色正規化処理は別ファイルにまたがるため、今回は `subtitles.rs` 内で閉じた検証として実装し、共通化は別 Issue 候補とする。

## 検証シナリオ

### シナリオ 1：字幕スタイル・キューの文字列衛生・色コード検証・数値境界・後方互換
1. `SubtitleStyle::validate` および `SubtitleCue::validate` に対し、正常データ（日本語・英語・絵文字・複数行 `\n` / `\r\n` / `\t`・全角空白 `\u{3000}` を含む本文・3 桁／6 桁の色コード `#fff` / `#ffffff` / `0x12ab34` / `0XABCDEF` / 接頭辞なし 6 桁・境界 `font_size` 8 と 240・`font_weight` 100 と 900・`outline_width` 0.0 と 24.0・`background_opacity` 0.0 と 1.0・`offset_x`/`offset_y` ±1.0・`letter_spacing` -10.0 と 50.0・`typewriter_reveal_ms` 1〜表示尺）を渡すと受理されること。
2. `font_family` および `id` に空文字・空白のみ・制御文字（`\0`, `\n`, `\r`, `\t`, `\x07`, `\x1b`, `\x7f`, `\u{85}`）・行／段落区切り（`\u{2028}`, `\u{2029}`）・BOM（`\u{feff}`）が含まれると `InvalidSpec` で拒否されること。
3. `text` に `\n` / `\r` / `\t` 以外の制御文字（`\0`, `\x07`, `\x0b`, `\x0c`, `\x1b`, `\x7f`, `\u{85}`）・`\u{2028}`・`\u{2029}`・`\u{feff}` が含まれると `InvalidSpec` で拒否され、`\u{feff}` や制御文字・空白のみの不可視テキストでは `has_animated_typewriter()` が `false` を返すこと。
4. `color_hex`・`outline_color_hex`・`background_hex` に空文字・重複接頭辞（`##ff0000`, `0x0x00ff00`）・非 16 進文字・桁数不正（`#12`, `#12345`, `#12345678`）・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}`・非 ASCII 空白が含まれると `InvalidSpec` で拒否されること。
5. `font_size`（7, 241）・`font_weight`（99, 901）・`outline_width`（負値, 24.1, `NaN`, `±Inf`）・`background_opacity`（負値, 1.1, `NaN`, `±Inf`）・`offset_x`/`offset_y`（±1.01, `NaN`, `±Inf`）・`letter_spacing`（-10.1, 50.1, `NaN`, `±Inf`）・`typewriter_reveal_ms`（`Some(0)`, 表示尺超過）・`end_ms <= start_ms` がすべて `InvalidSpec` で拒否されること。
6. 旧形式 JSON（`font_weight`・`letter_spacing`・`typewriter_reveal_ms`・`karaoke` 欠落）が既定値付きで復元でき、現行形式の serde ラウンドトリップで全フィールドが一致すること。

### シナリオ 2：SRT 入出力の衛生・オーバーフロー防御・決定性・往復整合
1. 先頭 BOM（`\u{feff}`）・CRLF・小数秒 1〜2 桁・空白のみ区切り行（半角空白・タブ・全角空白）を含む有効 SRT が正しく複数キューへ分離・解釈され、ID に重複がなく決定論的順序で並ぶこと。
2. `export_cues_to_srt` は CR 除去・空行除去・非タブ/非改行制御文字と `\u{feff}` の除去・`\u{2028}`/`\u{2029}` の改行正規化を行い、正規化後に本文が空になるキューは出力せず、出力結果をそのまま `import_cues_from_srt` で再読込できること。
3. 同一時刻 `(start_ms, end_ms)` のタイブレークでも `export_cues_to_srt` の出力が決定論的（安定順）であること。
4. `import_cues_from_srt` は `u32::MAX` 超過・乗算/加算オーバーフロー・先頭 `+` 符号・時刻逆転・ゼロ尺・本文内の制御文字（`\0`, `\x07`, `\x1b` 等）・`\u{2028}`・`\u{2029}`・内部 `\u{feff}` を `InvalidSpec` で拒否すること。
5. 境界有効時刻 `1193:02:47,294 --> 1193:02:47,295`（`u32::MAX - 1 .. u32::MAX`）は受理されること。

### シナリオ 3：字幕モーション・SVG 出力・タイプライター計算の安全化と後方互換
1. `SubtitleMotionPlan::ffmpeg_offset_y_expr` は負の `start_sec` を `0.0` にクランプし、`at()` との整合性を保ちつつ `-0.0` を `0.0` に正規化するため、`t--` や `-0.000` / `-0.0000` を出力しないこと。
2. `SubtitleMotionPlan::ffmpeg_alpha_filters` は `0.0005` 未満の極小フェードをスキップし、`d=0.000` の退化フィルタを出力しないこと。
3. 通常の有限設定に対する `SubtitleMotionPlan` の評価値・整数オフセット・FFmpeg 表現が既存ベースライン（`0x07d7_114b_b004_05ac`）と完全一致すること。
4. 未検証の制御文字（`\0`, `\x07`, `\x0b`, `\x0c`, `\x1b`, `\x7f`）・`\u{feff}` を含む本文やフォント名、`-0.0` を含むオフセット／線幅／背景不透明度／字間、非有限値、`font_size = 0`、極小画面 `0x0` を `build_subtitle_overlay_svg*` へ直接渡しても、XML 禁止制御文字・`NaN`・`Inf`・`-0.0` を含まない整形式 SVG が返ること。
5. 不正色コードが未検証のまま `build_subtitle_overlay_svg*` に渡された場合は既定色（文字 `#ffffff`・縁取り `#000000`・背景 `#000000`）へ退避し、有効な 3 桁／6 桁／単一 `0X` 色は期待どおり描画されること。
6. `split_typewriter_graphemes`・`resolve_typewriter_visible_count_for_total`・`evaluate_typewriter_cue_visible_count` が結合濁点・肌色修飾子・ZWJ・国旗ペア・ゼロ尺・非有限字間・巨大文字数（`u128` 計算）で破綻しないこと。

### シナリオ 4：タイムライン 3D モデルの文字列衛生・拡張子判定・環境プリセット
1. `is_model3d_path` は通常パス・大文字拡張子・Windows パス・前後空白・タブ付き（`"  hero.OBJ\t"`）を受理する一方、トリム後に制御文字（`\0`, `\n`, `\r`, `\t`, `\x1b` 等）・`\u{2028}`・`\u{2029}`・`\u{feff}` を含むパス、拡張子なし、ドットファイル、別拡張子、末尾スラッシュを `false` と判定すること。
2. `Model3dEnvironmentPreset::from_str_key` は全 5 プリセット（エイリアス・大文字小文字・ASCII 前後空白含む）を正しく変換し、未知キー・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}`・非 ASCII 空白（`\u{3000}` 等）を含む文字列には `None` を返すこと。
3. `Model3dClipSpec::validate` は `key_light_color_hex`・`base_color_hex` の `#RRGGBB` / `#RRGGBBAA` を受理し、接頭辞欠落・桁数不正・非 16 進文字・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}`・非 ASCII 空白を `InvalidSpec` で拒否すること。

### シナリオ 5：タイムライン 3D モデルの数値安全・距離/ライト方向検査・パッチ・分割・後方互換
1. `Model3dClipSpec::validate` および各キーフレーム `validate` は、`position`・`rotation_deg`・`camera_position`・`camera_target`・`key_light_direction`・`camera_roll_deg`・`roll_deg` の非有限値および `|v| > 1e15` を `InvalidSpec` で拒否し、境界 `±1e15`（ただしカメラ位置・注視点が十分離れ、ライト方向長が `1e-6..=1e15` の場合）を受理すること。
2. `validate_camera_distance` は `hypot` を用いて、一致・距離 `<= 1e-5`・差分オーバーフローをすべて `InvalidSpec` で拒否し、十分離れた有限組を受理すること。
3. `key_light_direction` はゼロベクトル `[0.0, 0.0, 0.0]`・極小長（`< 1e-6`）・極大長（`> 1e15`）を `InvalidSpec` で拒否し、通常の単位／非単位有限方向を受理すること。
4. `scale`（本体およびキーフレーム）は `0.0`・`-0.0`・負値・極小サブノーマル（`< 1e-6`）・`1000.0` 超・非有限値を `InvalidSpec` で拒否し、境界 `1e-6` と `1000.0` を受理すること。
5. `Model3dClipMotionPatch::apply_to` は `yaw_start_deg`・`yaw_end_deg`・`add_yaw_deg` の非有限値・`|v| > 1e15`、加算結果のオーバーフロー／範囲外、`stop_facing_front` 時の非有限／範囲外既存 yaw を `InvalidSpec` で拒否し、`stop_facing_front` の `-0.0` 結果を `+0.0` に正規化すること。
6. `evaluate_transform_at_ms`・`evaluate_camera_at_ms`・`resolve_dof_focus_distance` は既存ベースライン（`0x67bb_0a80_6991_8aee`）と完全一致しつつ、非有限値・極端差オーバーフローで常に有限かつ範囲内の値を返すこと。
7. `split_at` は境界 `0`・中間・先頭前・末尾後・重複時刻（instant cut）・`u32::MAX` で破綻せず分割結果が `validate()` を通過し、`{}` 空 JSON デシリアライズと全フィールド serde ラウンドトリップが後方互換を保つこと。
