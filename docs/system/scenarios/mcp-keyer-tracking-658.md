# CLI / MCP からの背景透過キーヤー・被写体追尾＆部分手動補正・手ぶれ補正操作シナリオ（Issue #658）

## 目的と利用者

- **利用者**: 映像制作の自動化や下準備を担う外部 AI エージェント（`shitateya mcp` / `shitateya cli apply`）および、その `.sht` 作品ファイルを受け取って仕上げる人間の編集者
- **背景と困りごと**:
  - Shitateya の Rust エンジン（`ShitateyaApp`）と GUI はすでに **クロマ／ルマキーヤー（#445）**・**被写体自動追尾／追尾モザイク／ピン追従／一部区間だけの手動位置補正（#450, #487）**・**手ぶれ解析／補正** を備えているが、ヘッドレス CLI / MCP の操作口からはこれらを設定・解析・確認・解除できない。
  - そのため自動編集から人の仕上げへ一気通貫でつなぐことができず、背景透過合成・プライバシー保護モザイク・手ぶれ補正を手作業でやり直す手間と確認漏れが発生している。
- **達成したい状態**:
  - 同じ `.sht` プロジェクトに対し、CLI / MCP から GUI と同一スキーマで 3 分野（キーヤー・追尾＆部分手動補正・手ぶれ補正）を安全に操作・解析・確認・解除でき、保存再読込後も欠落しない。
  - 確認用静止画（`render_timeline_frame`）と書き出し動画（`export_video` → FFmpeg デコードフレーム、`-fps_mode passthrough`）の双方で、同一の Rust 評価・描画による定量的に検証された変化と一致が確認できる。
  - 誤った入力・存在しない対象・映像以外の対象・複合クリップ内部クリップ・無効な色指定・範囲外／非有限数値・矛盾した指定では、メモリ状態・Undo/Redo 履歴・保存済み `.sht` を 1 バイトも変えずに拒否する。意味的な検証エラーはすべて日本語 `InvalidRequest`（必要に応じ親タイムラインの映像クリップ候補 ID 付き）で返し、ドメイン／アダプタの英語原文を一切漏らさない。
  - すでに同一状態となる再実行や未設定状態での解除（冪等な呼び出し）では、**事前に `undo_project` を 1 回実行し `can_redo: true` の状態**でも、空の Undo 履歴を積まず、`can_redo: true` を維持し、`.sht` ファイルのバイト列も 1 バイトも変化させない。

## 対象ツール（新規 5 ツール、総数 127 → 132）

| ツール名 | 役割 |
| :--- | :--- |
| `get_clip_keyer_tracking_state` | 読み取り専用で、指定クリップ（`clip_id` 指定時）または作品全体（省略時）のキーヤー・追尾・追尾モザイク・ピン追従・部分手動補正・手ぶれ補正状態と有効フラグ、`timeline.resolve_track_pin_for_clip` による解決済みピン情報（明示 `pin` および別クリップ `attachment.target_clip_id` 経由の逆解決を含む）を返す |
| `set_clip_keyer` | 映像クリップのクロマ／ルマキーヤーを設定・部分更新・解除（`clear: true`）する。`key_color_hex` は厳密に `#RRGGBB` 形式のみ受理（大小文字不問）し、範囲検証・`luma_mode: "band"` 時の `luma_min <= luma_max` 検証・既定値自動除去・冪等無操作を行う |
| `set_clip_motion_tracking` | 映像クリップの追尾データ・追尾モザイク／ぼかし・ピン追従・部分手動補正・手ぶれ補正設定を部分更新または個別／一括解除する。トップレベル `manual_overrides` は既存 `points` / `region` / `ref_width` / `ref_height` / `attachment` を維持したまま `motion_track.manual_overrides` を**全置換**する（`[]` で手動補正全解除、`motion_track` 内 `manual_overrides` との同時指定は拒否、重複 ID・空 ID・不正 `mode` はハンドラ側で拒否） |
| `analyze_clip_motion_track` | 既存映像クリップの実動画フレームを FFmpeg で復号して自動追尾解析を実行し、実動追尾サンプル `points` を `.sht` へ保存する（`search_radius` 受理範囲は `8..=128`。`flows/mod.rs` の仕様により既存の `motion_track`（`manual_overrides` 含む）は新しい解析結果で上書きされ、`stabilization` と `pin` は維持される） |
| `analyze_clip_stabilization` | 既存映像クリップの実動画フレームを FFmpeg で復号してカメラ揺れ解析を実行し、手ぶれ補正サンプルと `required_zoom` / `applied_zoom` を `.sht` へ保存する（既存の `motion_track` と `pin` は維持する） |

## 利用者シナリオ

### シナリオ 1: 背景透過キーヤー（クロマキー・ルマキー・漏れ色低減・境界調整・反転・解除）

1. 背景トラック（`v1`、例: 青単色 `#0044ff`）と前景トラック（`v2`、緑背景 `#00b140` の中に赤い被写体と緑かぶり縁を持つ映像または画像）を配置した `.sht` を用意し、基準状態の `render_timeline_frame`（PNG）と `export_video`（MP4 デコードフレーム、`-fps_mode passthrough`）を取得する。
   - 基準状態では緑背景領域が緑系で、下層の青背景が見えていないこと。
2. `set_clip_keyer`（MCP）で `v2` 前景クリップに `mode: "chroma"`, `key_color_hex: "#00b140"`, `similarity: 0.28`, `smoothness: 0.07`, `spill_suppression: 0.85` を適用する。
   - **透過・一致確認**: Preview PNG と Export MP4 デコードフレームの双方で、緑背景領域が下層の青系へ変化し、赤い被写体は保持され、PNG ↔ MP4 の画素が符号化誤差内で一致（PSNR >= 25dB 相当）すること。
   - **漏れ色低減（spill_suppression）確認**: `spill_suppression: 0.0` と `0.9` を比較し、緑かぶり被写体画素の緑超過量が明確に低減すること。
   - **境界調整（edge_choke / edge_feather）確認**: `edge_choke: 0.5`（前景収縮）と `edge_choke: -0.5`（前景膨張）、および `edge_feather: 0.5`（境界ぼかし）が受理・永続化され、被写体境界領域の画素が基準設定から明確に変化すること。
   - **状態取得確認**: `get_clip_keyer_tracking_state`（`clip_id` 指定および省略時）で `has_active_keyer: true` および保存されたパラメータが取得でき、呼び出し前後で `.sht` バイト列・`can_undo`・`can_redo` が変化しないこと。
3. `set_clip_keyer`（CLI `shitateya cli apply`）で部分更新（例: `invert: true` のみ指定）し、未指定の `key_color_hex`・`similarity`・`spill_suppression` が維持されたまま反転結果（元被写体領域が透過して青、元緑背景側が不透明残存）が Preview PNG と Export MP4 の双方に反映されること。さらに `bypassed: true` および `enabled: false` で `has_active_keyer: false` となり、基準フレームへ戻ること。
4. 別クリップ（黒背景・白背景・中間輝度帯の被写体）に対し以下を確認する。
   - `mode: "luma"`, `luma_mode: "black"`, `luma_min: 0.15`, `luma_softness: 0.05` を適用し、Preview PNG と Export MP4 の双方で黒背景が透過して下層の背景色が見えること。
   - `luma_mode: "white"`（明るい背景の透過）および `luma_mode: "band"` の設定も受理・永続化でき、少なくとも `white`（または `band`）で描画画素の明確な差分が確認できること。`band` で `luma_min > luma_max` を指定するとハンドラ側で日本語 `InvalidRequest` により拒否されること。
5. **冪等性・大文字 Hex 正規化・Undo/Redo・永続化**:
   - 事前に `undo_project` を 1 回実行して `can_redo: true` を作った状態で同一設定（`#00b140` に対して大文字 `#00B140` の再指定を含む）を再実行したとき、`changed: false` が返り `can_redo: true` が維持され `.sht` バイト列が 1 バイトも変わらないこと。
   - `redo_project` 後、新規 `ShitateyaApp` インスタンスで `.sht` を開き直してもキーヤー設定が完全に保持されていること。
   - `set_clip_keyer` に `clear: true` を渡すと解除されて基準フレームへ戻り、すでに未設定状態で再度 `clear: true` を渡したとき（`can_redo: true` 維持下）`changed: false` で `.sht` バイト列が変わらないこと。
   - 全項目が既定値（`enabled: false` 等）と等しくなる指定を行った場合も `clip_keyers` から自動除去されること。

### シナリオ 2: 自動被写体追尾解析・追尾モザイク・ピン追従・一部区間手動補正（#450, #487）

1. 手続き的に生成した「左側から右側へ明確に移動する高コントラスト矩形被写体」を持つ MP4（FFmpeg 生成、実動画ファイル）を `v1` に配置し、さらに `v2` に固有色（例: 鮮やかなマゼンタ／黄色）の小さな追従用オーバーレイクリップを配置した `.sht` を用意する。
2. `analyze_clip_motion_track`（MCP）で移動開始位置を囲う `region` と `search_radius` を指定して解析を実行する。
   - 返却および保存された `motion_track.points` に複数フレーム分のサンプルが含まれ、全フレームが `lost: true` ではなく、開始から終了にかけて `center_x` / `dx` が実際に右方向へ有意に移動していること（静止データでないこと）。
   - `get_clip_keyer_tracking_state` で `has_active_motion_track: true`・`point_count` 等が確認できること。
   - すでに `stabilization` と `pin` が設定済みのクリップに対して `analyze_clip_motion_track` を実行した場合、それら `stabilization` と `pin` が消失せず維持されること（再実行時の `motion_track` 上書き仕様と区別して確認）。
3. `set_clip_motion_tracking`（CLI `shitateya cli apply` または MCP）で `attachment` を `target_kind: "mosaic_blur"`, `mosaic_block_px: 10`, `blur_radius_px: 10.0`, `scale_multiplier: 1.4` に設定する。
   - Preview PNG と Export MP4 デコードフレームの双方で、移動後の被写体領域に基準フレームとの明確なモザイク／ぼかし差分が発生し、PNG ↔ MP4 が一致すること。
4. `set_clip_motion_tracking` のトップレベル `manual_overrides`（全置換）を使って、**一部区間だけ**の手動補正を確認する。
   - **RelativeOffset + 固定オフセット**: `start_ms: 400, end_ms: 900, offset_x: 50.0, offset_y: -25.0, mode: "relative_offset", feather_ms: 0.0, enabled: true, label: "遮蔽補正"` を適用し、解析済みの `points` が 1 点も書き換わらず維持され、区間外時刻（例: `100ms`）では補正前と画素一致し、区間内時刻（例: `600ms`）では補正前と比較して明確にモザイク位置が移動していることを Preview PNG と Export MP4 の双方で確認する。
   - **AbsoluteOffset + keyframes + feather_ms > 0**: `mode: "absolute_offset"`, `feather_ms: 100.0`, `keyframes: [{ time_ms: 400, offset_x: 10.0, offset_y: 0.0 }, { time_ms: 900, offset_x: 70.0, offset_y: -20.0 }]` を受理・永続化・再読込でき、区間内時刻でキーフレーム補間が反映された差分が生じること。
   - **`manual_overrides: []`**: 自動サンプル `points` を保ったまま手動補正のみ全解除され、区間内時刻も元の自動追尾位置に戻ること。
5. **別素材ピン追従確認（`v1` 移動との分離）**: `set_clip_motion_tracking`（`pin`）で `v2` の固有色オーバーレイクリップを `v1` の追尾対象へピン追従させる。
   - `get_clip_keyer_tracking_state` で `v2` の `has_pin: true` と `resolved_pin` が返り、さらに `v1` の `attachment.target_clip_id` 経由で逆解決される場合も `resolved_pin` が返ることを確認する。
   - `v1` 側の移動矩形による差分と分離するため、`t=0` と後半時刻（またはピン有無比較）における **`v2` オーバーレイ固有色領域の重心 X 座標**を Preview PNG と Export MP4 の双方で計測し、実際に追尾方向へ有意に移動していることを確認する。
6. **個別解除の相互保護・冪等性・Undo/Redo・永続化**:
   - `clear_motion_track: true` 実行時に `stabilization` と `pin` が維持されること。
   - `clear_pin: true` 実行時に `motion_track` と `stabilization` が維持されること。
   - 同一の `motion_track` / `manual_overrides` / `pin` 再実行および未設定状態での `clear: true` / `clear_motion_track: true` / `clear_pin: true` で、`can_redo: true` が維持され `.sht` バイト列が変わらないこと。
   - 新規 `ShitateyaApp` での `.sht` 再読込後も `points`・`attachment`・`manual_overrides`・`pin` が維持され、`undo_project` / `redo_project` で往復できること。

### シナリオ 3: 手ぶれ自動解析と滑らかな手ぶれ補正

1. 手続き的に生成した「フレームごとに明確な水平・垂直ジッター（カメラ揺れ）を持つテクスチャ付き MP4」を `v1` に配置した `.sht` を用意し、基準状態の Preview PNG と Export MP4 を取得する。
2. 事前に `v1` に追尾データ（`motion_track`）と別クリップ参照 `pin` が共存する状態（または追尾設定済み状態）で `analyze_clip_stabilization`（MCP）を実行し、`mode: "perspective"`, `smoothing_kernel: "gaussian"`, `strength: 85.0`, `auto_crop: true`, `max_zoom: 1.35` を指定する。
   - 保存された `stabilization.samples` に複数フレーム分のサンプルが含まれ、揺れに応じた非ゼロの `x`/`y` 変位と、`1.0 < applied_zoom <= max_zoom` および `required_zoom > 1.0` の算出結果が得られること。
   - `get_clip_keyer_tracking_state` で `has_active_stabilization: true` が確認でき、既存の `motion_track` と `pin` が消失せず維持されること。
   - Preview PNG と Export MP4 デコードフレームの双方で、基準フレームとの明確な補正差分（ズーム＋平行移動補正）が確認でき、PNG ↔ MP4 が一致すること。
3. `set_clip_motion_tracking`（CLI `shitateya cli apply`）で既存の `samples` を維持したまま `stabilization` の `strength`（例: `20.0` → `100.0`）を変更し、再計算された `required_zoom` / `applied_zoom` が変化すること。さらに `bypassed: true` で基準フレームと一致し、`bypassed: false` で補正後のフレームへ戻ること。
4. **冪等性・Undo/Redo・永続化**:
   - 同一設定（`recompute_zoom_metrics()` 後の値一致）を再実行した際、`changed: false` で `can_redo: true` が維持され `.sht` バイト列が変わらないこと。
   - `clear_stabilization: true` で手ぶれ補正のみ解除でき（追尾データやピンは保持）、未設定時の再解除は冪等無操作となること。
   - 新規 `ShitateyaApp` での `.sht` 再読込後も `stabilization` 曲線とズーム指標が維持され、`undo_project` / `redo_project` で往復できること。

### シナリオ 4: 全 5 ツールの厳密入力検証と非破壊拒否（MCP & CLI）

1. **スキーマ検証（`mcp_strict_validation_scenarios` 全 132 ツール網羅スウィープ）**:
   - 全 5 ツールで未知トップレベルキー・宣言型（`boolean` / `integer` / `number` / `string` / `array` / `object`）への型違い値が `execute_tool` 前のスキーマ検証で必ず拒否され、メモリ状態・Undo 履歴・`.sht` バイト列が変化しないことを確認する。
   - トップレベルの負整数・非有限数値などの型不整合は `validate_tool_arguments_against_schema` の既存契約に従うため、下記の意味的検証アサートとは分離して検証する。
2. **意味的検証（厳密日本語 `InvalidRequest`・英語原文漏れゼロ）**:
   - 次の意味的な不正入力（およびネストオブジェクト内の型違い／非有限文字列／負数）が、**英語原文（`"SyncFailure"`, `"Invalid timeline specification"`, `"parameter '"`, `"keyer."`, `"ClipKeyerSpec"`, `"ClipMotionTrackingSpec"`, `"ClipStabilizationSpec"`, `"CameraMotionSampleSpec"`, `"MotionTrack"`, `"TrackingRegionSpec"`, `"TrackPointSpec"`, `"MotionTrackAttachmentSpec"`, `"MotionTrackManualOverrideSpec"`, `"MotionTrackOverrideKeyframeSpec"`, `"MotionTrackPinSpec"`, `"StabilizationAnalysisOptions"`, `"MotionTrackAnalysisOptions"`, `"TrackNotFound"`, `"ClipNotFound"`, `"must be finite"`, `"must be within"`, `"must be at least"`, `"must not be empty"`, `"Chroma/Luma keyer applies to"`, `"Motion tracking & stabilization applies to"`, `"Stabilization analysis applies to"`, `"Motion track analysis applies to"`, `"Video source"`, `"Video source file does not exist"` 等）を漏らさない日本語 `InvalidRequest`** で拒否され、メモリ・Undo/Redo 履歴・`.sht` が 1 バイトも変わらないことを確認する（CLI `shitateya cli apply` の非ゼロ終了＋日本語エラー＋`.sht` 不変も含む）。
   - 共通: 未存在 `clip_id`（映像クリップ候補 ID 付き）、非映像トラック上の `clip_id`（映像クリップ候補 ID 付き）、複合クリップ内部クリップ（親映像クリップ候補 ID 付き）、空／空白 `clip_id`
   - `get_clip_keyer_tracking_state`: 未存在／非映像／複合内部の `clip_id`
   - `set_clip_keyer`: `clear: true` と他引数の同時指定、更新項目なし（または `null` のみ指定）、無効な `mode` / `luma_mode`、無効な `key_color_hex`（`#RGB`, `#RRGGBBAA`, `#` 欠落、16進以外、空白）、範囲外の `similarity` / `smoothness` / `spill_suppression` / `luma_min` / `luma_max` / `luma_softness` / `edge_choke`（`-1.0..=1.0` 外）/ `edge_feather`、`luma_mode: "band"` での `luma_min > luma_max`
   - `set_clip_motion_tracking`: `clear: true` と他引数の同時指定、更新項目なし（または `null` のみ）、`clear_motion_track` と `motion_track`/`manual_overrides` の同時指定、`clear_stabilization` と `stabilization` の同時指定、`clear_pin` と `pin` の同時指定、`motion_track` 内 `manual_overrides` とトップレベル `manual_overrides` の同時指定、未解析クリップへの非空トップレベル `manual_overrides`、`manual_overrides` の空／空白 `id`・重複 ID・不正 `mode`・`start_ms > end_ms`・負の `feather_ms`・区間外キーフレーム、ネスト内の非有限文字列 `"NaN"`、範囲外の `mosaic_block_px` / `blur_radius_px` / `scale_multiplier` / `strength` / `max_zoom` / `ref_width` / `ref_height` / `region.width` / `region.height`、未知キー、自己ピン／自己ターゲット・未存在／非映像／複合内部の `pin.source_clip_id` / `attachment.target_clip_id`
   - `analyze_clip_motion_track`: 存在しない動画ファイル・`compound://`・`model3d://` クリップ、`search_radius` の範囲外（`8..=128` 外: 例 `7` や `129`）、範囲外 `region` / `ref_width` / `ref_height` / `attachment`、未知キー、自己参照／未存在／非映像／複合内部の `attachment.target_clip_id`
   - `analyze_clip_stabilization`: 存在しない動画ファイル・`compound://`・`model3d://` クリップ、不正 `mode` / `smoothing_kernel`、範囲外 `strength` / `max_zoom`

### シナリオ 5: ドキュメント・件数・ディスパッチ完全同期

- `default_mcp_tools()`、`src-tauri/src/headless/` のディスパッチ、`docs/agent-guide.md` の全 132 ツール一覧・見出し、`README.md` の全 132 ツール表記、`scripts/arch-check.py`、`src/scenarios/mcp-docs-sync.test.ts` がすべて一致して通ること。
- ツール件数 `132` をアサートする既存 8 ファイル（`audio_dsp_mcp_70_scenarios.rs`, `mcp_asset_library_362_scenarios.rs`, `mcp_blend_keyframes_310_scenarios.rs`, `mcp_mograph_r2_scenarios.rs`, `mcp_nested_lut_mask_scenarios.rs`, `mcp_scene3d_71_scenarios.rs`, `mcp_scene_presets_370_scenarios.rs`, `mcp_strict_validation_scenarios.rs`）＋新規 1 ファイル（`mcp_keyer_tracking_scenarios.rs`）＋ `mcp_compositing_r5_scenarios.rs` の**全 10 スイート**がすべて通過すること。

## 維持すべき不変条件

- 既存 `.sht` プロジェクト（対象フィールドなし）の読込・編集・書き出し・Undo/Redo に影響しないこと。
- テスト内で FFmpeg を呼ぶ際は `-fps_mode passthrough` を使用し、廃止済みの `-vsync` は使用しないこと。
- `crates/shitateya-core/src/app/mod.rs`・`timeline/`・`render/`・`project/`・`asset_library/`・`packaging/`・`src/features/` を変更せず、進行中の他 PR と衝突しないこと。
