# CLI / MCP からの高度な色調補正・作画タイムシート（XDTS）・強調字幕・複数画角リフレーム操作シナリオ（Issue #706）

## 目的と利用者

- **利用者**: 自動編集・仕上げ準備を行う外部 AI エージェント（`shitateya mcp` / `shitateya cli apply`）および、その `.sht` 作品ファイルを受け取って仕上げる人間の編集者・カラーリスト・作画進行担当者
- **背景と困りごと**:
  - Shitateya の Rust エンジン（`ShitateyaApp`）と GUI にはすでに **高度な色調補正（`ClipAdvancedColorSpec`: フィルムルック・ノードグラフ・HSL クオリファイア・色カーブ・パワーウィンドウ・カスタム LUT 参照）**、**作画セル・タイムシート（`CelTimesheetSpec` と東映 XDTS 互換入出力）**、**強調字幕／カラオケスイープ（`KaraokeSubtitleSpec`）**、および **複数画角リフレーム（`aspect_reframe`）** が備わっているが、ヘッドレス CLI / MCP からは読み書きできない。
  - そのため、自動編集パイプラインから SNS 縦長／正方形展開、強調字幕付与、映画調の細かな色調調整、アニメ作画タイムシートの受け渡しまでを一気通貫で自動化できず、手作業のやり直しと転記漏れが生じている。
- **達成したい状態**:
  - 同一の `.sht` プロジェクトに対し、CLI / MCP から GUI と同じデータ構造で 4 分野を安全に取得・設定・下見・解除でき、保存再読込後も欠落せず、Undo/Redo で往復できる。
  - 高度な色調補正（全 6 要素）・強調字幕（`sweep` および `word`/`char`）・複数画角リフレームは `render_timeline_frame`（確認用 PNG）で設定前と明確な画素差分が観測できること。
  - 作画タイムシートは `render_timeline_frame` / `export_video` には未接続であり、MCP の到達範囲は `get_cel_timesheet` の `evaluate_frame` および `include_xdts`（XDTS 往復）である。実画素合成の一致確認は `composite_cel_timesheet_frame_rgba` で検証する。
  - 誤入力・未存在対象・範囲外数値（レンダラ上限の無言クランプを許さない）・非有限値・未知キー・矛盾した指定では、メモリ状態・Undo/Redo 履歴・保存済み `.sht` を 1 バイトも変えずに日本語 `InvalidRequest`（必要に応じ候補 ID 付き）で拒否する。
  - 同一状態の再実行および未設定状態の解除（冪等な呼び出し）では、事前に `undo_project` を 1 回実行し `can_redo: true` の状態でも、空の Undo 履歴を積まず、`can_redo: true` を維持し、`.sht` バイト列を 1 バイトも変化させない。

## 対象ツール（新規 6 ツール、総数 132 → 138）

| ツール名 | 役割 |
| :--- | :--- |
| `get_clip_advanced_color` | 読み取り専用で、指定したトップレベル映像クリップ（`clip_id` 指定時）または作品全体（省略時）の `ClipAdvancedColorSpec`（6 要素: `film_look`, `node_graph`, `hsl_qualifier`, `color_curves`, `power_window`, `lut`）、有効フラグ、アニメーション粒状フラグ、LUT 参照解決状態（`lut_exists`, `lut_title`）を返す |
| `set_clip_advanced_color` | トップレベル映像クリップの `ClipAdvancedColorSpec` を部分更新、個別解除（`clear_*`）、または一括解除（`clear: true`）する。厳密な範囲検証・LUT 存在検証・ノードグラフ整合検証・未知キー拒否・空構造の自動除去・冪等無操作・Undo/Redo・`.sht` 保存を行う |
| `get_cel_timesheet` | 読み取り専用で、`CelTimesheetSpec`（FPS・総コマ数・レイヤー・セル表・露出区間）を返し、任意で東映 XDTS 互換テキスト（`include_xdts: true`）と指定コマのステップ評価結果（`evaluate_frame`）を返す |
| `set_cel_timesheet` | `CelTimesheetSpec` の直接設定（`timesheet`）、東映 XDTS 互換テキスト取り込み（`xdts_text` + 任意 `cell_assets`）、または解除（`clear: true`）を Undo/Redo 付きで反映・保存する。重複レイヤー ID・空 `layers`・空 `cell_key`／空 `asset_path`・重複区間・総コマ超過・未定義セル参照・不正 XDTS を拒否し、冪等無操作を守る |
| `set_subtitle_karaoke` | 単一字幕キュー（`scope: "cue"`）または作品全体の既定値（`scope: "default"`・任意 `apply_to_existing_cues`）に対し、`KaraokeSubtitleSpec` を部分更新または解除（`clear: true`）する。厳密な `#RRGGBB` 小文字正規化・レンダラ一致の数値範囲検証・未知キー拒否・冪等無操作・Undo/Redo・`.sht` 保存を行う |
| `apply_aspect_reframe` | `aspect_reframe.rs` を用い、プリセット（`16:9` / `9:16` / `1:1` / `4:5` / `custom`）または偶数正規化済み `width`/`height`、`reframe_mode`（`cover_crop` / `blur_fill` / `contain_letterbox`）、`subtitle_safe_reflow` を指定して、非破壊の下見（`dry_run: true`）または Undo/Redo 付きの適用・保存（`dry_run: false`）を行う。複合クリップ含有時の本適用は破壊防止のため明示拒否し、`edit_transactions` の保持と合成用背景／孤立ミラー `speed_ramps` の二重生成防止を保証する |

> **注記（カラーマッチの範囲）**: Rust バックエンドの `ClipAdvancedColorSpec` に永続化されるのは上記 6 要素である。カラーマッチは既存 UI 側でプライマリ `ClipColorAdjustment` を算出する仕組みであり、`ClipAdvancedColorSpec` には独立フィールドを持たないため、本シナリオでは永続化済み 6 要素をドリフトなく公開する。

## 利用者シナリオ

### シナリオ 1: 高度な色調補正（`get_clip_advanced_color` / `set_clip_advanced_color`）

1. 色味・輝度が均一でない背景画像または動画（鮮やかな青・赤・高輝度領域を含む）を `v1` に配置し、さらにプライマリ色調調整（例: `exposure: 0.6`）を付けた状態の `.sht` を用意し、基準状態の `render_timeline_frame`（PNG）を取得する。
2. `get_clip_advanced_color`（省略時・`clip_id` 指定時）を呼び、未設定（`advanced_color: null`・`has_active_effect: false`）であることと、呼び出し前後で `.sht` バイト列・`can_undo`・`can_redo` が不変であることを確認する。
3. **`film_look` / `power_window`（MCP）**: `set_clip_advanced_color` で `film_look`（`enabled: true, monochrome: true, vignette: 0.6, warmth: 0.35`）と `power_window`（`enabled: true, shape: "oval", grade: { exposure: 0.8 }`）を設定する。
   - `get_clip_advanced_color` で設定値・`has_active_effect: true` が取得できること。
   - `render_timeline_frame` の PNG が基準フレームから定量的に変化すること（`monochrome: true` 等による彩度／輝度変化）。
   - `clear_power_window: true` で `power_window` のみ解除され `film_look` が保持されること。
4. **`hsl_qualifier` / `color_curves` / `node_graph` / `lut`（CLI & MCP — 全ステージ実画素検証）**:
   - `hsl_qualifier`（対象色域を絞った `hue_shift_deg` / `saturation` 変更）を適用し、基準フレームから実画素が変化すること。
   - `color_curves`（非平坦な `hue_vs_sat` または `lum_vs_sat` カーブ）を適用し、基準フレームから実画素が変化すること。
   - `node_graph`: `primary` ノードを `bypassed: true` にするとプライマリ色調（`exposure: 0.6`）が無効化されて画素が変化すること、また `serial_custom` ノードの `grade_delta` を追加すると画素が変化すること。
   - `lut`: 組み込みスタジオ LUT（`kodak-2383`, `teal-orange`, `fuji-eterna`, `monochrome-noir`, `warm-golden`, `clean-commercial` のうち例として `kodak-2383`）および `upsert_custom_lut` で登録した独自 `.cube` LUT の両方で、適用後に `lut_exists: true` となり実画素が変化すること。
   - 部分更新で未指定の他ステージが保持されること。
   - 暗黙バイパス連動の注記: `node_graph` で `hsl_qualifier` ノードをバイパスすると `color_curves` も、`lut_film` ノードをバイパスすると `film_look` も無効化される既存エンジン挙動に従う。
5. **空構造の自動除去・冪等性・Undo/Redo・永続化・一括解除**:
   - 「空構造の自動除去」の定義: 6 フィールドすべてが `None`、または `lut` が `selected_lut_id: None` のみ残った場合（例: `delete_custom_lut` 後の再更新時や `clear_*` による全ステージ除去時）は `clip_advanced_color` マップから該当 `clip_id` エントリを削除する。
   - `undo_project` を 1 回実行して `can_redo: true` の状態で同一設定を再実行したとき、`changed: false`・`can_redo: true` 維持・`.sht` バイト列不変となること。
   - `redo_project` 後に新規 `ShitateyaApp` で `.sht` を再読込し、全設定が維持されていること。
   - `clear: true` で全解除でき、未設定時の再 `clear: true`（`can_redo: true` 維持下）が冪等無操作となること。

### シナリオ 2: 作画セル・タイムシートと XDTS 往復（`get_cel_timesheet` / `set_cel_timesheet`）

> **到達範囲の明記**: `cel_timesheet` は現在 `render_timeline_frame` および `export_video` には未接続である。MCP / CLI の到達範囲は `get_cel_timesheet` の `evaluate_frame`（ステップ評価）および `include_xdts`（XDTS 互換入出力）であり、画像合成の実画素検証はテスト内で `composite_cel_timesheet_frame_rgba` を直接呼んで確認する。

1. 赤・青・緑など色が明確に異なるセル PNG 画像を複数枚用意する。
2. `get_cel_timesheet` を呼び、初期状態で `cel_timesheet: null`・読み取り専用（`.sht` バイト列不変）であることを確認する。
3. `set_cel_timesheet`（MCP）で `timesheet`（`fps: 24, total_frames: 12`, 背景・体レイヤー、セル表、露出区間、`cell_key: null` の空白区間、`hold: true` の止め指定を含む）を設定する。
   - `get_cel_timesheet`（`include_xdts: true, evaluate_frame: 0`）で `xdts_text` が `exchangeDigitalTimeSheet Save Data` ヘッダ付き JSON v5 で返り、空白区間に `SYMBOL_NULL_CELL` が含まれ、指定コマのステップ評価結果が返ること。
   - `composite_cel_timesheet_frame_rgba` でフレームごとの画素が期待するセル色と一致すること（空白区間は下層のみ描画）。
4. `set_cel_timesheet`（CLI `shitateya cli apply`）で `clear: true` した後、書き出した `xdts_text` をそのまま再取り込み（往復）し、再読込後も `fps`・`total_frames`・レイヤー順・`cell_key: null` 空白区間・`hold` フラグ・`cells` アセットパスが復元され、`composite_cel_timesheet_frame_rgba` の出力画素が一致すること。
   - **`"NULL"` 空白表記の互換取り込み**: 素の外部 XDTS JSON（`shitateyaCelMeta` なし、`SYMBOL_NULL_CELL` の代わりに `"NULL"` を空白セルとして使用）＋明示 `cell_assets` 指定での取り込みでも、`"NULL"` が `cell_key: null` の空白区間として復元され、再書き出し時には標準の `SYMBOL_NULL_CELL` へ正規化されること。
   - 注記: `shitateyaCelMeta` を持たない外部 XDTS の `fps` は既定値 `24` へフォールバックする（`celXdtsBridge.ts` 互換）。また UI 専用の `cellLabels` / `exposure.id` は Rust `CelTimesheetSpec` に存在しないため往復で保持されない。
5. **冪等性・Undo/Redo・永続化**:
   - `undo_project` 後に `can_redo: true` 状態で同一 `timesheet` または同一 `xdts_text` を再適用したとき、`changed: false`・`can_redo: true` 維持・`.sht` バイト列不変となること。
   - `redo_project` 後、新規 `ShitateyaApp` で `.sht` を再読込して `cel_timesheet` が維持されていること。
   - 未設定時の `clear: true` が冪等無操作となること。

### シナリオ 3: 強調字幕／カラオケスイープ（`set_subtitle_karaoke`）

1. 映像クリップ（`v1`）と字幕キュー（`sub_1` 上に `cue_1`, `cue_2`）を持つ `.sht` を用意し、基準状態の `render_timeline_frame`（PNG、キュー表示時刻内）を取得する。
2. **`sweep` モード（MCP、`scope: "cue"`, `cue_id: "cue_1"`）**:
   - `karaoke_mode: "sweep"`, `active_highlight_color: "#ffea00"`, `unreached_opacity: 0.5` を設定する。
   - `cue_1` にのみ保存され、`cue_2` は未設定のままであること。
   - キュー前半・後半時刻の `render_timeline_frame`（PNG）で基準フレームから定量的に変化し、さらに前半と後半の間でスイープ進行に伴う画素差分が観測できること。
   - ※ `sweep` モードの描画は `active_pill_color`・`active_pill_opacity`・`passed_color`・`active_scale` を参照しないため、これらの実描画差分は次の `word` モードで検証する。
3. **`word` モードでの実描画検証（ピル色・通過色・拡大率）**:
   - `karaoke_mode: "word"`, `active_pill_color: "#2563eb"`, `active_pill_opacity: 0.9`, `passed_color: "#00ff88"`, `active_scale: 1.2` を設定し、`render_timeline_frame` の PNG で `active_pill_color`・`active_scale` 等による実画素変化を確認する。
   - 部分更新（例: `active_scale: 1.0` のみ）で未指定項目が維持され、かつ画素差分が生じること。
4. **個別 `clear: true` での基準フレーム復帰（既定値未設定状態）**:
   - `default_karaoke_subtitle` が未設定の状態で `cue_1` に `clear: true` を渡すと、描画が基準字幕フレームへ戻ること。
5. **作品既定値（CLI `shitateya cli apply`、`scope: "default"`）**:
   - `apply_to_existing_cues: false` では既存キュー個別設定は上書きせず、未設定キューへの解決値（`resolve_cue_karaoke`）として反映され、実描画にも反映されること。
   - `apply_to_existing_cues: true` では既存全字幕キューへ反映されること。
   - 既定値と個別設定の両方を解除したときに再び基準字幕フレームへ戻ること。
6. **色ケース正規化・冪等性・Undo/Redo・永続化**:
   - 厳密 `#RRGGBB` 形式の色文字列は小文字 `#rrggbb` へ正規化して保存・比較する。
   - `undo_project` 後の `can_redo: true` 状態で同一設定（大文字・小文字違いの `#FFEA00` 再指定を含む）および未設定時 `clear: true` を実行したとき、`changed: false`・`can_redo: true` 維持・`.sht` バイト列不変となること。
   - 新規 `ShitateyaApp` での `.sht` 再読込後も `cue.karaoke` および `default_karaoke_subtitle` が維持されること。

### シナリオ 4: 複数画角への自動リフレーム（`apply_aspect_reframe`）

- **プリセット基準解像度**: `16:9` = `1920×1080`、`9:16` = `1080×1920`、`1:1` = `1080×1080`、`4:5` = `1080×1350`。

1. 横長 `1920×1080`（16:9）の映像クリップ（`v1`、左右端と中央で色が異なる画像、`speed_ramps` 付きも検証）、長文日本語字幕キュー（`sub_1`）、および `edit_transactions` 履歴を 1 件以上持つ `.sht` を用意し、基準状態の `render_timeline_frame`（16:9 PNG）を取得する。
2. **`dry_run: true` 下見**: `apply_aspect_reframe`（`preset: "9:16", reframe_mode: "blur_fill", subtitle_safe_reflow: true, dry_run: true`）を実行する。
   - 戻り値に計画寸法（`1080×1920`）、`__reframe_blur_bg` 挿入予定、安全マージン再折り返し後テキストが含まれること。
   - `.sht` バイト列・`width`/`height`・`can_undo`・`can_redo` が一切変化しないこと。
3. **本適用 `9:16 blur_fill`（MCP、`dry_run: false`）**:
   - タイムライン解像度が `1080×1920` に変わり、`__reframe_blur_bg` がミュート状態で挿入され（音声二重化なし）、`edit_transactions` が消失せず保持され、字幕が安全マージン内へ折り返されること。
   - `render_timeline_frame` が縦長比率で描画され、上下余白が純黒ではなくぼかし背景で満たされていること。
4. **同一ターゲット再適用の冪等性（背景消失防止）**:
   - `9:16 blur_fill` 適用済みの状態で、`undo_project` 後の `can_redo: true` 状態で同一 `preset: "9:16", reframe_mode: "blur_fill"` を再実行したとき、**`__reframe_blur_bg` を外さずに同一判定**し、`__reframe_blur_bg` が消えず、`changed: false`・`can_redo: true` 維持・`.sht` バイト列不変となること。
5. **別モード・別比率への連続切替（孤立 `speed_ramps` 非残留）**:
   - `preset: "1:1", reframe_mode: "cover_crop"` および `preset: "custom", width: 1081, height: 1351, reframe_mode: "contain_letterbox"`（偶数 `1082×1352` へ正規化）を連続適用しても、`__reframe_blur_bg` トラックも `__reframe_blur_bg_*` ミラー `speed_ramps` も二重生成・孤立残留せず、解像度と `fit_mode` が正しく切り替わること。
   - `preset: "16:9"` と同値の `width: 1920, height: 1080` 同時指定は**許容**、異なる値は**拒否**すること。
6. **複合クリップ含有時の保護**:
   - `compound_definitions` が非空の作品に対して `dry_run: false` で `apply_aspect_reframe` を呼ぶと、複合クリップ定義・メタデータ・トランザクション履歴を平坦化破壊せずに日本語 `InvalidRequest` で拒否すること（`dry_run: true` は非破壊下見として許可）。
7. **Undo/Redo・永続化**:
   - `undo_project` を遡ることで元の `1920×1080`・元トラック構成（`__reframe_blur_bg` なし・ミラー `speed_ramps` なし）・元字幕テキスト・元 `edit_transactions` へ完全に復元でき、`redo_project` と再読込後も保持されること。

### シナリオ 5: 全 6 ツールの厳密入力検証と非破壊拒否（MCP & CLI）

1. **スキーマ検証（`mcp_strict_validation_scenarios` 全 138 ツール網羅スウィープ）**:
   - 全 6 ツールで未知トップレベルキー・型違い値が必ず拒否され、メモリ・履歴・`.sht` バイト列が変わらないこと。
2. **意味的検証（厳密日本語 `InvalidRequest`・英語原文漏れゼロ・非破壊）**:
   - `get_clip_advanced_color` / `set_clip_advanced_color`: 未存在／非映像／複合内部／空 `clip_id`、`clear: true` と他指定の同時指定、更新項目なし、`clear_*` と同名オブジェクト同時指定、各数値範囲外・非有限（`"NaN"` 等）、不正 `grain_size` / `shape` / `topology`、ノード数超過（`> 8`）・重複ノード ID・非空 `nodes` での `primary` ノード欠落・未存在 `selected_node_id`、`film_look.preset_id: "cinema_2383"` 単体（全数値 0・`monochrome: false` で実画素効果なしとなる指定）、`color_curves` 制御点の `x`（`0.0..=1.0` 外）／`y`（`-1.0..=1.0` 外）、`hsl_qualifier` の `sat_min > sat_max` / `lum_min > lum_max`、存在しない `selected_lut_id`、各ネストオブジェクト内の未知キー。
   - `get_cel_timesheet` / `set_cel_timesheet`: 範囲外 `evaluate_frame`、`clear: true` と `timesheet`/`xdts_text` 同時指定、`timesheet` と `xdts_text` 同時指定、指定なし、`fps: 0` / `total_frames: 0`、空 `layers`、空／空白レイヤー ID・名、重複レイヤー ID、空／空白 `cell_key`、空／空白 `asset_path`、`duration_frames: 0`、露出区間重複、総コマ超過、未定義 `cell_key`、不正 JSON／空 `cellTracks` の `xdts_text`、未知キー。
   - `set_subtitle_karaoke`: 不正 `scope`、`scope: "cue"` で `cue_id` 欠落・未存在トラック／未存在キュー・非字幕トラック、`scope: "default"` で `cue_id`/`track_id` 指定、`scope: "cue"` で `apply_to_existing_cues` 指定、`clear: true` と `karaoke` 同時指定、更新項目なし、不正 `karaoke_mode`、不正色文字列（`#RGB`, `#12345`, `red`, 空白等）、レンダラ一致の範囲外値（`active_pill_opacity`: `0.0..=1.0`、`active_scale`: `1.0..=1.25`、`unreached_opacity`: `0.2..=1.0`、`font_weight`: `100..=900`、`letter_spacing_em`: `-0.02..=0.3`、`box_border_radius_px`: `0..=20`、`custom_token_weights` 各要素: `0.1..=20.0` の有限値）、未知キー。
   - `apply_aspect_reframe`: 不正 `preset`、非 `custom` プリセットと異なる `width`/`height` 同時指定（同値は許容）、`preset: "custom"` での寸法欠落、`16..=7680` 範囲外寸法、不正 `reframe_mode`、複合クリップ含有時の `dry_run: false`。
   - CLI `shitateya cli apply` でも不正入力時に非ゼロ終了＋日本語エラーとなり `.sht` バイト列が 1 バイトも変わらないこと。

### シナリオ 6: ドキュメント・件数・ディスパッチ完全同期

- `default_mcp_tools()`、`src-tauri/src/headless/color_cel_karaoke.rs`（`mod.rs` から接続）、`docs/agent-guide.md` の全 138 ツール一覧・見出し、`README.md` の全 138 ツール表記、`scripts/arch-check.py`、`src/scenarios/mcp-docs-sync.test.ts` がすべて一致して通ること。
- ツール件数 `132 → 138` へ更新した既存スイート群（`audio_dsp_mcp_70_scenarios.rs`, `mcp_asset_library_362_scenarios.rs`, `mcp_blend_keyframes_310_scenarios.rs`, `mcp_keyer_tracking_scenarios.rs`, `mcp_mograph_r2_scenarios.rs`, `mcp_nested_lut_mask_scenarios.rs`, `mcp_scene3d_71_scenarios.rs`, `mcp_scene_presets_370_scenarios.rs`, `mcp_strict_validation_scenarios.rs`）＋新規 `mcp_color_cel_karaoke_scenarios.rs` がすべて通過すること。

## 維持すべき不変条件

- 既存 `.sht` プロジェクト（新規フィールド未設定）の読込・編集・書き出し・Undo/Redo に影響しないこと。
- テスト内で FFmpeg を呼ぶ際は `-fps_mode passthrough` のみを使用し、廃止済みの `-vsync` は使用しないこと。
- 進行中の他 PR と衝突するパス（`crates/shitateya-core/src/features/render/domain/*`、`crates/shitateya-core/src/features/timeline/adapters/ffmpeg_exporter.rs`、`subtitle_renderer.rs`、`crates/shitateya-core/src/features/timeline/domain/audio_dsp.rs`、`model3d.rs`、`src/features/*`）には一切触れないこと。
