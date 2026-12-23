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
  - `karaoke.rs` の `has_visible_karaoke_text` は `trim()` のみのため、`\u{feff}|` 等の不可視文字＋区切り文字のみを含む場合に `has_animated_karaoke()` が `true` を返し得る（別ファイルのため本丸スコープ外）。

## 検証シナリオ

### シナリオ 1：字幕スタイル・キューの文字列衛生・色コード検証・数値境界・後方互換
1. `SubtitleStyle::validate` および `SubtitleCue::validate` に対し、正常データ（日本語・英語・絵文字・複数行 `\n` / `\r\n` / `\t`・全角空白 `\u{3000}` を含む本文・3 桁／6 桁の色コード `#fff` / `fff` / `0xfff` / `#ffffff` / `0x12ab34` / `0XABCDEF` / 接頭辞なし 6 桁・ASCII 半角スペース `' '` 前後空白付き・境界 `font_size` 8 と 240・`font_weight` 100 と 900・`outline_width` 0.0 と 24.0・`background_opacity` 0.0 と 1.0・`offset_x`/`offset_y` ±1.0・`letter_spacing` -10.0 と 50.0・`typewriter_reveal_ms` 1〜表示尺）を渡すと受理されること。なお、単体 `SubtitleCue::validate()` は他キューを見えないため、キュー間の重複識別子検査は SRT 採番（シナリオ 2）の責務とし、本丸の単体検証スコープ外とする。
2. `font_family` および `id` は **`trim()` より前の生文字列**で検査し、空文字・空白のみに加え、前後・内部を問わず制御文字（`\0`, `\n`, `\r`, `\t`, `\x07`, `\x0b`, `\x0c`, `\x1b`, `\x7f`, `\u{85}` 等の C0/C1 制御文字）・行／段落区切り（`\u{2028}`, `\u{2029}`）・BOM（`\u{feff}`）が含まれると `InvalidSpec` で拒否されること。
3. `text` は `\n` / `\r` / `\t` 以外の制御文字（`\0`, `\x07`, `\x0b`, `\x0c`, `\x1b`, `\x7f`, `\u{85}` 等）・`\u{2028}`・`\u{2029}`・`\u{feff}` を含めば前後・内部を問わず `InvalidSpec` で拒否され、`karaoke: None` の条件下で `\u{feff}` や制御文字・`\u{2028}`・`\u{2029}`・空白のみの不可視テキストでは `has_animated_typewriter()` が `false` を返すこと。
4. `color_hex`・`outline_color_hex`・`background_hex` は **`trim()` より前の生文字列**で検査し、制御文字（`\n`/`\r`/`\t`/`\x0b`/`\x0c`/`\u{85}` 等）・`\u{2028}`・`\u{2029}`・`\u{feff}`・非 ASCII 空白（`\u{3000}` 等）が前後・内部にある場合を拒否し、ASCII 半角スペース `' '` のみ前後トリムを許した上で、空文字・単体接頭辞（`#`, `0x`）・重複接頭辞（`##ff0000`, `0x0x00ff00`）・非 16 進文字・桁数不正（`#12`, `0x12345`, `#12345`, `#12345678`）を `InvalidSpec` で拒否すること（接頭辞なし 3 桁 `fff` や `0xfff` を含む有効 3 桁／6 桁は受理）。
5. `font_size`（0, 7, 241）・`font_weight`（0, 99, 901）・`outline_width`（負値, 24.1, `NaN`, `±Inf`）・`background_opacity`（負値, 1.1, `NaN`, `±Inf`）・`offset_x`/`offset_y`（±1.01, `NaN`, `±Inf`）・`letter_spacing`（-10.1, 50.1, `NaN`, `±Inf`）・`typewriter_reveal_ms`（アニメーション種別を問わず `Some(0)`、および `Typewriter` 時の表示尺超過）・`end_ms <= start_ms` がすべて `InvalidSpec` で拒否されること。非 `Typewriter` 時は `typewriter_reveal_ms = Some(ms >= 1)` の表示尺超過を許容する既存契約を維持し、`-0.0` は有限かつ範囲内のため `validate()` で受理されること。
6. 旧形式 JSON（`SubtitleStyle` の `font_weight`・`letter_spacing`・`typewriter_reveal_ms` 欠落、および `SubtitleCue` の `style`・`karaoke` 欠落）が既定値付きで復元でき、現行形式の serde ラウンドトリップで全フィールドが一致すること。

### シナリオ 2：SRT 入出力の衛生・オーバーフロー防御・決定性・往復整合
1. 先頭 BOM（`\u{feff}`）・CRLF・小数秒 1〜2 桁・空白のみ区切り行（半角空白・タブ・全角空白 `\u{3000}`）を含む有効 SRT が `(start_ms, end_ms)` 昇順で複数キューへ正しく分離・解釈され、採番される ID（`sub_srt_NNNN`）に重複がないこと。
2. `export_cues_to_srt` は `\u{2028}`/`\u{2029}` を `\n` に変換し、`\r\n`/`\r` を `\n` に統一し、非タブ/非改行の制御文字（`\0`, `\x07`, `\x0b`, `\x0c`, `\x1b`, `\x7f`, `\u{85}` 等）と `\u{feff}` を**除去した後に**各行を `trim()` して空行を除き、正規化後に本文が空になるキューを出力せず、残ったキューへ `1` からの連続番号を振ること。全件空のときは `""` を返し（非空キューを含む前提で再読込可能）、`end_ms <= start_ms` を未検証で渡した場合も時刻自体は改変せず出力する（再読込側で拒否される）。
3. 同一時刻 `(start_ms, end_ms)` のタイブレークでは `export_cues_to_srt` が安定ソートで入力順を維持し、出力が決定論的であること。
4. `import_cues_from_srt` は先頭 BOM 除去・`\r\n`/`\r` 正規化後、**各行の `trim()` より前の生行**で禁止文字（`\n`/`\r`/`\t` 以外の制御文字・`\u{85}`・`\u{2028}`・`\u{2029}`・内部 `\u{feff}`）を検出し、連番行・時刻行・区切り行・本文行のいずれに混入していても（本文先頭・末尾 `\u{feff}` を含む）`InvalidSpec` で拒否すること（`\u{3000}`・`' '`・`'\t'` のみの空白区切り行は後方互換として許容）。また、終了時刻トークンの後ろに不正制御文字が付いた行も拒否し、`millis_carry_overflow` / `hours_mul_overflow` では副次エラー（`end_ms <= start_ms`）ではなく時刻超過／オーバーフローの `InvalidSpec` を返すこと（#879 準拠）。先頭 `+` 符号・時刻逆転・ゼロ尺も拒否すること。
5. 境界有効時刻 `1193:02:47,294 --> 1193:02:47,295`（`u32::MAX - 1 .. u32::MAX`）は受理されること。

### シナリオ 3：字幕モーション・SVG 出力・タイプライター計算の安全化と後方互換
1. `SubtitleMotionPlan::ffmpeg_offset_y_expr` は負の `start_sec` を `0.0` にクランプして `at()` と整合させ、`shift.duration_sec < 0.0005`（例：`0.0004`）では `/0.000` のゼロ除算式を出さず `"0"` へ退避し、`start_sec` / `distance_px` / `height_px` の `-0.0` および丸め後に `-0.000` / `-0.0000` となる微小負値（例：`-1e-6`）を `0.0` へ正規化すること。
2. `SubtitleMotionPlan::ffmpeg_alpha_filters` は `0.0005` 未満の極小フェードをスキップし、`d=0.000` の退化フィルタを出力しないこと。
3. 通常の有限設定に対する `SubtitleMotionPlan` の評価値・整数オフセット・FFmpeg 表現が既存ベースライン（`0x07d7_114b_b004_05ac`）と完全一致すること。
4. `build_subtitle_overlay_svg`・`build_subtitle_overlay_svg_with_font`・`build_subtitle_overlay_svg_at_ms_with_font`（Typewriter `<tspan>` 分割経路を含む）の**全 3 入口**に対し、未検証の禁止文字（`\0`, `\x07`, `\x0b`, `\x0c`, `\x1b`, `\x7f`, `\u{85}`, `\u{2028}`, `\u{2029}`, `\u{feff}`）を含む本文・フォント名（禁止文字のみ時は先頭カンマ `", ..."` を出さず既定フォールバックへ退避）、`-0.0` を含む各数値、非有限値、`font_size = 0`、極小画面 `0x0` を直接渡しても、禁止文字・非有限トークン（単語境界付きで `"nan"` / `"inf"` を検査し `"info"` 等を誤検知しない）・`-0.0` 数値（数値境界で検査し `letter-spacing="-0.02"` 等を誤検知しない）を含まない整形式 SVG が返ること。
5. 未検証不正色コード（重複接頭辞・制御文字・`\u{feff}`・`\u{2028}`・`\u{2029}`・`\u{3000}` 混入含む）が `build_subtitle_overlay_svg*` に渡された場合は既定色（文字 `#ffffff`・縁取り `#000000`・背景 `#000000`）へ退避し、有効な `#f0a` → `#ff00aa`、`0X12ab34` → `#12ab34`、`#FFF` → `#FFFFFF`（大文字維持・#879 準拠）は期待どおり描画されること。
6. `split_typewriter_graphemes`（空文字・単独/末尾 ZWJ・奇数国旗ペア・結合濁点・肌色修飾子・ZWJ 家族・国旗ペア）、`resolve_typewriter_visible_graphemes`、`resolve_typewriter_visible_count_for_total`（`u128` 巨大文字数）、`evaluate_typewriter_cue_visible_count`（ゼロ尺・時刻逆転・`font_size = 0`・非有限字間・`0x0` 出力）が破綻せず有限かつ整合した結果を返すこと。

### シナリオ 4：タイムライン 3D モデルの文字列衛生・拡張子判定・環境プリセット
1. `is_model3d_path` は **`' '` と `'\t'` のみ前後トリム**し（#888 互換 `"  hero.OBJ\t"` を受理）、それ以外の前後・内部の制御文字（`\0`, `\n`, `\r`, `\x0b`, `\x0c`, `\u{85}`, 内部 `'\t'`, `\x1b` 等）・`\u{2028}`・`\u{2029}`・`\u{feff}`・非 ASCII 空白（`\u{3000}` 等）を含むパス、拡張子なし、ドットファイル、別拡張子、末尾スラッシュを `false` と判定すること。
2. `Model3dEnvironmentPreset::from_str_key` は **`' '` と `'\t'` のみ前後トリム**（制御文字を含む `is_ascii_whitespace()` は使わない）し、全 5 プリセット（エイリアス・大文字小文字含む）を正しく変換する一方、未知キー・前後／内部の制御文字（`\n`/`\r`/`\x0b`/`\x0c`/`\u{85}`/内部 `'\t'` 等）・`\u{2028}`・`\u{2029}`・`\u{feff}`・非 ASCII 空白（`\u{3000}` 等）を含む文字列には `None` を返すこと。
3. `Model3dClipSpec::validate` の `validate_hex_color`（`key_light_color_hex`・`base_color_hex`）は**トリム前の生文字列**で制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}`・`\t`・`\n`・非 ASCII 空白（`\u{3000}` 等）を拒否し、ASCII 半角スペース `' '` のみ前後トリムを許して `#RRGGBB` / `#RRGGBBAA` のみ受理すること（`#fff` や `0x112233` や接頭辞欠落・桁数不正・非 16 進は `InvalidSpec` で拒否）。

### シナリオ 5：タイムライン 3D モデルの数値安全・距離/ライト方向検査・パッチ・分割・後方互換
1. `Model3dClipSpec::validate` および各キーフレーム `validate` は、`position`・`rotation_deg`・`camera_position`・`camera_target`・`key_light_direction`・`camera_roll_deg`・`roll_deg` の非有限値および `|v| > 1e15` を `InvalidSpec` で拒否し、境界 `±1e15` を受理すること。あわせて既存スカラー境界（`camera_fov_y_deg` `1..=175`、`ambient_intensity`/`key_light_intensity` `0..=10`、`metallic`/`roughness`/`ground_shadow_*` `0..=1`、`supersample` `1|2`、`environment_intensity`/`rim_light_intensity` `0..=2`、`dof_focus_distance` `0.1..=500`、`dof_focus_range` `0.05..=200`、`dof_blur_radius` `0..=24`、`easing.validate()`）の境界違反・非有限値も拒否すること。
2. `validate_camera_distance` は `hypot` を用いて一致・距離 `<= 1e-5`（および非公開関数内の防御として差分オーバーフロー）を `InvalidSpec` で拒否し、十分離れた有限組を受理すること（公開 `validate()` 経由では `validate_vec3` の `|v| <= 1e15` 検査が先に `1e200`/`f64::MAX` を拒否する）。
3. `key_light_direction` はゼロベクトル `[0.0, 0.0, 0.0]`・極小長（`< 1e-6`）・成分は `<= 1e15` でもノルムが `> 1e15`（例：`[1e15, 1e15, 1e15]`）・極大長を `InvalidSpec` で拒否し、境界長 `1e-6` と `1e15` を受理すること。
4. `scale`（本体およびキーフレーム）は `0.0`・`-0.0`・負値・極小サブノーマル（`< 1e-6`）・`1000.0` 超・非有限値を `InvalidSpec` で拒否し、境界 `1e-6` と `1000.0` を受理すること。
5. `Model3dClipMotionPatch::apply_to` は `yaw_start_deg`・`yaw_end_deg`・`add_yaw_deg` の非有限値・`|v| > 1e15`、加算結果のオーバーフロー／範囲外、`scale_start`/`scale_end` の `< 1e-6`、および **`transform_keyframes.len() < 2` のときに `evaluate_transform_at_ms` による無言 `0.0` 退避へ入る前**に既存 `rotation_deg[1]`（または 1 件キーフレームの `rotation_deg[1]`）の非有限性・`|v| > 1e15` を検査して `stop_facing_front` / `add_yaw_deg` 時の偽グリーンを防ぐこと。`stop_facing_front` の `-0.0` 結果（例：`yaw = -10.0`）は `is_sign_positive()` / `to_bits() == 0.0_f64.to_bits()` で `+0.0` 正規化を確認し、カメラパッチ・明示 KF 置換・`clip_duration_ms = 0` / `u32::MAX` も検証すること。
6. `evaluate_transform_at_ms`・`evaluate_camera_at_ms`・`resolve_dof_focus_distance` は既存ベースライン（`0x67bb_0a80_6991_8aee`）と完全一致すること。なお `evaluate_*_at_ms` は非有限値のみ既定値へ退避（有限値の範囲外はそのまま返す）し、`resolve_dof_focus_distance` は常に `[0.1, 500.0]` 内の有限値を返すこと。
7. `split_at` は境界 `0`・中間・先頭前・末尾後・重複時刻（instant cut）・`u32::MAX` で分割結果が `validate()` を通過し、かつ境界姿勢／カメラの連続性（`left.eval(split) == orig.eval(split) == right.eval(0)`）を保つこと。`Model3dClipSpec`・`Model3dClipMotionPatch` の `{}` 空 JSON デシリアライズ、各キーフレームの最小 JSON（必須項目のみ）デシリアライズ、および全フィールド serde ラウンドトリップが後方互換を保つこと。
