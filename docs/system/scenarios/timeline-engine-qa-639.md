# 利用者シナリオ: 自動編集の安全な取り消し・先行描画の更新整合・型抜き遷移・時間基準・セル作画表検証（Issue #639）

- 関連 Issue: `#639`
- 対象範囲: `crates/shitateya-core/src/features/timeline/` 内の自動編集トランザクション・スマートレンダーキャッシュ・型抜き合成（トラックマット）と切り替え効果の共存・有理数時間基準／タイムコード／A/V 同期監査・セルタイムシート検証
- 検証テスト（次コミット以降で追加予定）: `crates/shitateya-core/tests/timeline_engine_qa_639_scenarios.rs`

## 1. 登場人物と目的

映像制作者および自動制作の担当者（CLI / MCP / GUI 利用者）が、自動編集の適用・取り消し、端数ありフレームレート（23.976 / 29.97 / 59.94 fps）と整数フレームレート（24 / 30 / 60 fps）をまたぐ確認再生、非表示トラックに置いたマット源の差し替え、型抜きクリップへの切り替え効果適用、長時間タイムコード表示と A/V 同期監査、セル作画割り当て表の編集を行う。

このとき、次の 5 つの約束が破られてはならない。

1. **自動編集の取り消しが、対象外の人の手直し・追加クリップ・共有部品を消さないこと**
2. **削除済み対象への古い依頼や別トラックへの重複クリップ登録が黙って通らないこと**
3. **端数あり／整数速度の切り替えや非表示マット源の差し替え時に古い確認映像が再利用されず、切り出し境界が有理数時間基準と一致すること**
4. **型抜き合成と切り替え効果（クロスディゾルブ・ディップ・スライド）が重なっても確認再生で型抜きが消えないこと**
5. **極端なコマ番号の時間表示で異常終了せず、A/V 同期監査の NaN/Inf がゼロと誤報されず、セル作画表の重複段 ID が拒否されること**

## 2. 経過シナリオ

### シナリオ A: 自動編集トランザクションの選択的取り消し・削除済み競合・重複 ID 拒否

1. **前提**:
   - 映像トラック `v1` に `clip_a`（0〜3000ms）と `clip_b`（3000〜6000ms）、別トラック `v2` に空きを用意する。
   - 複合クリップ定義 `comp_1` を 1 件登録しておく。
   - `tx_1` として「`clip_a` の名前を `A_auto` に変更し、新規クリップ `clip_added` を `v2` に `EnsureClipOnTrack` で追加する」自動編集を実行し、成功（`applied == true`）を確認する。
2. **操作と観測（対象外の手直し保護）**:
   - `tx_1` 適用後、人が以下を行う。
     - `clip_b` の名前を `B_human` へ変更する。
     - `clip_b` に `clip_scene_settings` を設定する。
     - `v1` に新規クリップ `clip_c_human` を追加する。
     - 新規複合クリップ定義 `comp_human` を登録する。
   - この状態で `undo_edit_transaction(seq, &tx_1.tx_id, false)` を実行する。
   - **期待結果**:
     - `tx_1` が触った `clip_a` は元の名前に戻り、`tx_1` が新規追加した `clip_added` は `v2` から除去される。
     - **人が後から編集・追加した `clip_b` の名前 `B_human`、`clip_b` の `clip_scene_settings`、`clip_c_human`、`comp_human` は 1 件も失われずそのまま残る。**
     - `tx_1` の状態は `Undone` になる。
3. **操作と観測（対象そのものへの手直しは従来どおり拒否）**:
   - 別トランザクション `tx_2` で `clip_a` をリネームした後、人が `clip_a` を直接書き換えた場合、`undo_edit_transaction(seq, &tx_2.tx_id, false)` は競合エラーで拒否され、人の編集が保たれる。
   - また `tx_3`（`clip_a` と `clip_b` を編集）適用後に `comp_1` を `RenameCompoundClip` で変更する `tx_4` を実行し、`tx_4` を取り消したとき、`clip_a`・`clip_b`・`comp_human` を壊さず `comp_1` だけ元の名前に戻る。
4. **操作と観測（`EnsureClipOnTrack` の既存クリップ保護・取り消し時の維持）**:
   - `clip_a` がすでに `v1` 上に存在する状態で、`EnsureClipOnTrack { track_id: "v1", clip: clip_a_copy }` を含む `tx_5` を適用する。`tx_5` 自体は `clip_a` を新規作成していないため、`undo_edit_transaction(seq, &tx_5.tx_id, false)` を実行しても `clip_a` は削除されず残る。
   - 同じ `clip_a` の ID を別トラック `v2` へ `EnsureClipOnTrack` で追加しようとすると、シーケンス全体での重複 ID エラーで拒否され、`v2` に重複クリップが作られない。
5. **操作と観測（削除済み対象への適用前競合検出）**:
   - `clip_x` の現在ハッシュ `hash_x` を控えた後、人が `clip_x` をシーケンスから削除する。
   - `expected_target_hashes: { "clip_x": hash_x }` を付けた `EnsureClipOnTrack` 依頼（`clip_x` の再作成を含む）を実行する。
   - **期待結果**: `clip_x` は復活せず、状態 `Conflicted` として停止する（`applied == false && conflicted == true`）。複合クリップキー `"compound:comp_old"` が削除された場合も同様に `Conflicted` で停止する。

### シナリオ B: 先行描画キャッシュの有理数 FPS・非表示マット源更新・境界計算

1. **有理数 FPS と整数 FPS のハッシュ分離**:
   - 同一クリップ・同一解像度のシーケンスで `24 fps`（`24/1`）と `23.976 fps`（`24000/1001`）、`30 fps`（`30/1`）と `29.97 fps`（`30000/1001`）、`60 fps`（`60/1`）と `59.94 fps`（`60000/1001`）の `PreviewCachePlanner::build_plan` をそれぞれ生成する。
   - **期待結果**: いずれの組でも全セグメントのキャッシュハッシュが必ず異なること。
2. **非表示トラック上のマット源差し替え・設定変更の無効化**:
   - `v1` に塗りクリップ `fill`（赤）、`v2`（`visible = false` または `muted = true`）にマット源クリップ `matte`（PNG ファイル、左半分不透明・右半分透明）を配置し、`fill` に `matte` を参照する有効なトラックマットを設定する。
   - `fingerprints` に `fill` と `matte` の内容ハッシュを渡して初回プラン `plan_before` を作成する。
   - 次に `matte` のファイル内容ハッシュだけを書き換えた（同一パス・同一サイズ・同一更新時刻を想定）`fingerprints` で `plan_after` を作成する。
   - **期待結果**: `fill` が重なるセグメントのハッシュが必ず変化し、`collect_visual_source_paths` と `collect_segment_dependencies` の両方に `matte` のパスが含まれること。`analyze_invalidation` で `stale_hash_count == 0` となること。
   - また `matte` 側の `clip_image_sequence`（その各コマ画像ファイルハッシュを含む）、`clip_blend_mode`、`clip_model3d`、`clip_motion_tracking`、`speed_ramp`、`styled_transition`、`custom_lut` を変更した場合にも、該当セグメントのハッシュが変化すること。
3. **端数あり FPS のスライス境界**:
   - `23.976 fps`（`24000/1001`）で長尺（例: 30 分 = `1_800_000 ms` 付近）までフレーム指定（`start_frame` / `duration_frames`）のクリップを配置し、`slice_sequence_for_preview_segment` で後半セグメントを切り出す。
   - **期待結果**: 切り出し後の `start_frame` / `duration_frames` が整数 `24 fps` 基準ではなく `RationalFps::FPS_23_976`（`24000/1001`）基準のフレーム番号と一致し、1.8 秒規模の累積ズレが起きないこと。

### シナリオ C: 型抜き合成と切り替え効果（CrossDissolve / DipToColor / Slide）共存時の確認再生

1. **前提**:
   - 200×120 のキャンバスに、背景色 `#000000`、右半分が赤（塗り）・左半分が緑（前クリップ）、マット源は**上半分のみ不透明・下半分が透明**のアルファマットを設定する。
   - トラック `v1` に `clip_prev`（0〜1000ms、緑）と `clip_next`（1000〜2000ms、赤・`track_matte = matte`）を配置し、非表示トラック `v2` に `matte`（0〜2000ms）を配置する。
2. **操作と観測（CrossDissolve / DipToColor / Slide）**:
   - `clip_next` の `transition_in` をそれぞれ `CrossDissolve`（400ms）、`DipToColor`（400ms）、`Slide`（400ms）に設定し、遷移中間時刻（1200ms）を `RealTimelineFrameRenderer` で描画する。
   - **期待結果**: いずれの切り替え効果でも、**下半分（マット外領域）に赤の塗りクリップが漏れない**こと（CrossDissolve・DipToColor では `clip_next` 自身の型抜きが保たれ、Slide でもスライド中の `clip_next` の型抜きが保たれること）。`clip_next` に `start_frame` / `duration_frames` を付けた `23.976 fps` シーケンスでもマット源のアクティブ判定が `RationalFps` 基準で行われること。

### シナリオ D: ドロップフレーム時間表示の飽和防御と A/V 同期監査の NaN/Inf 伝播

1. **極端なフレーム番号**:
   - `format_timecode_for_frame(u64::MAX, RationalFps::FPS_29_97, TimecodeDisplayMode::DropFrame)`、`u64::MAX - 10`、`FPS_59_94` を呼び出す。
   - **期待結果**: デバッグビルドでもパニック（オーバーフロー）せず、有効な `HH;MM;SS;FF` 形式を返すこと。通常の境界値（`0`, `1799`=`00;00;59;29`, `1800`=`00;01;00;02`, `17982`=`00;10;00;00`）は従来どおり厳密一致すること。
2. **A/V 同期監査の非有限値**:
   - `audit_av_sync_cues` に `video_flash_sec: f64::NAN` を含むサンプル、または `f64::INFINITY` を含むサンプルを渡す。
   - **期待結果**: `all_within_one_frame == false`、`drift_free == false` に加え、`max_abs_offset_ms` および `max_abs_offset_frames` が `0.0` に丸め潰されず非有限（`!is_finite()`）として報告されること。

### シナリオ E: セルタイムシートの重複レイヤー ID 検証

1. **前提**:
   - 2 枚のレイヤーがともに `id: "layer_dup"`（名前は別々: `"体"` / `"腕"`）を持つ `CelTimesheetSpec` を組み立てる。
2. **操作と観測**:
   - `sheet.validate()` を呼ぶと、重複レイヤー ID を理由に `Err(TimelineError::InvalidSpec(_))` で拒否されること。
   - 同様に `sheet.shift_exposure_start("layer_dup", 0, 1)` も事前検証経由で拒否され、片方だけ書き換わった状態が生じないこと。
   - 異なる `id` を持つ正常なシートは従来どおり検証を通過すること。

## 3. 維持すべき既存動作（回帰確認）

- `idempotent_auto_edit_481_scenarios`
- `cache_integrity_504_scenarios`
- `fractional_fps_sync_503_scenarios`
- `track_matte_497_scenarios`
- `cel_timesheet_490_scenarios`
- `timeline_cross_dissolve_scenarios` / `timeline_transition_parity_scenarios`
