# 利用者シナリオ: 自動編集の安全な取り消し・先行描画の更新整合・型抜き遷移・時間基準・セル作画表検証（Issue #639）

- 関連 Issue: `#639`
- 対象範囲: `crates/shitateya-core/src/features/timeline/` 内の自動編集トランザクション・スマートレンダーキャッシュ・型抜き合成（トラックマット）と切り替え効果の共存・有理数時間基準／タイムコード／A/V 同期監査・セルタイムシート検証
- 検証テスト（次コミット以降で追加予定）: `crates/shitateya-core/tests/timeline_engine_qa_639_scenarios.rs`

## 1. 登場人物と目的

映像制作者および自動制作の担当者（CLI / MCP / GUI 利用者）が、自動編集の適用・取り消し、端数ありフレームレート（23.976 / 29.97 / 59.94 fps）と整数フレームレート（24 / 30 / 60 fps）をまたぐ確認再生、非表示トラックに置いたマット源の差し替え、型抜きクリップへの切り替え効果適用、長時間タイムコード表示と A/V 同期監査、セル作画割り当て表の編集を行う。

このとき、次の 5 つの約束が破られてはならない。

1. **自動編集の取り消しが、対象外の人の手直し・追加クリップ・共有部品を消さないこと（`force = false` / `force = true` ともに）**
2. **削除済み対象への古い依頼や別トラックへの重複クリップ登録が黙って通らないこと**
3. **端数あり／整数速度の切り替えや非表示マット源の差し替え時に古い確認映像が再利用されず、無関係区間は維持され、切り出し境界が有理数時間基準と一致すること**
4. **型抜き合成と切り替え効果（クロスディゾルブ・ディップ・スライド）が重なっても確認再生の全区間で型抜きが消えないこと**
5. **極端なコマ番号の時間表示で異常終了・折り返しが起きず、A/V 同期監査の NaN/Inf がゼロと誤報されず、セル作画表の重複段 ID が全更新入口で拒否されること**

## 2. 経過シナリオ

### シナリオ A: 自動編集トランザクションの選択的取り消し・削除済み競合・重複 ID 拒否

1. **前提**:
   - 映像トラック `v1` に `clip_a`（0〜3000ms）と `clip_b`（3000〜6000ms）、別トラック `v2` に空きを用意する。
   - 複合クリップ定義 `comp_1` を 1 件登録しておく。
   - `tx_1` として「`clip_a` の名前を `A_auto` に変更し、新規クリップ `clip_added` を `v2` に `EnsureClipOnTrack` で追加する」自動編集を実行し、成功（`applied == true`）を確認する。
2. **操作と観測（対象外の手直し保護：`force = false` および `force = true`）**:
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
   - さらに、`tx_force` で `clip_a` をリネームした後、人が `clip_a` と `clip_b` の両方を編集し（`clip_c_human` / `comp_human` も保持した状態で）、`undo_edit_transaction(seq, &tx_force.tx_id, true)` を実行する。
   - **期待結果**: 強制取り消し対象である `clip_a` は元の名前に戻るが、**対象外の `clip_b` の名前・`clip_scene_settings`、`clip_c_human`、`comp_human` は 1 件も消えずそのまま維持される**。
3. **操作と観測（対象そのものへの手直しは従来どおり拒否）**:
   - 別トランザクション `tx_2` で `clip_a` をリネームした後、人が `clip_a` を直接書き換えた場合、`undo_edit_transaction(seq, &tx_2.tx_id, false)` は競合エラーで拒否され、人の編集が保たれる。
   - また `tx_3`（`clip_a` と `clip_b` を編集）適用後に `comp_1` を `RenameCompoundClip` で変更する `tx_4` を実行し、`tx_4` を取り消したとき、`clip_a`・`clip_b`・`comp_human` を壊さず `comp_1` だけ元の名前に戻る。
4. **操作と観測（`EnsureClipOnTrack` の既存クリップ保護・重複 ID 拒否）**:
   - `clip_a` がすでに `v1` 上に存在する状態で、`EnsureClipOnTrack { track_id: "v1", clip: clip_a_copy }`（`clip_a_copy` は別名など内容が異なっていてもよい）を含む `tx_5` を適用する。`tx_5` 自体は `clip_a` を新規作成していないため、`undo_edit_transaction(seq, &tx_5.tx_id, false)` を実行しても `clip_a` は削除されず、`tx_5` 実行前の内容のまま不変であること。
   - 同じ `clip_a` の ID を別トラック `v2` へ `EnsureClipOnTrack` で追加しようとすると、シーケンス全体での重複 ID エラーで拒否され、`v2` に重複クリップが作られない。
   - 同一トランザクション内で新規 ID `clip_same` を `v1` と `v2` の両方へ `EnsureClipOnTrack` した場合も、2 ステップ目で重複 ID エラーによりロールバックされ、どちらのトラックにも残らない。
5. **操作と観測（削除済み対象への適用前競合検出）**:
   - `clip_x` の現在ハッシュ `hash_x` を控えた後、人が `clip_x` をシーケンスから削除する。
   - `expected_target_hashes: { "clip_x": hash_x }` を付けた `EnsureClipOnTrack` 依頼（`clip_x` の再作成を含む）を実行する。
   - **期待結果**: `clip_x` は復活せず、状態 `Conflicted` として停止する（`applied == false && conflicted == true`）。`seq.edit_transactions` に `Conflicted` 記録が残ること、`tracks` が無変更であること。
   - 複合クリップキー `"compound:comp_old"` が削除された場合も同様に `Conflicted` で停止し、`comp_old` が `compound_definitions` に復活しないこと。

### シナリオ B: 先行描画キャッシュの有理数 FPS・非表示マット源更新・境界計算

1. **有理数 FPS と整数 FPS のハッシュ分離および正規化同値性**:
   - 同一クリップ・同一解像度のシーケンスで `24 fps`（`24/1`）と `23.976 fps`（`24000/1001`）、`30 fps`（`30/1`）と `29.97 fps`（`30000/1001`）、`60 fps`（`60/1`）と `59.94 fps`（`60000/1001`）の `PreviewCachePlanner::build_plan` をそれぞれ生成する。
   - **期待結果**: いずれの組でも全セグメントのキャッシュハッシュが必ず異なること。
   - あわせて、`fps = 24, fps_num = None, fps_den = None`、`fps = 24, fps_num = Some(24), fps_den = Some(1)`、`fps = 24, fps_num = Some(48), fps_den = Some(2)` の 3 表現はすべて同じ既約有理数 `24/1` として**同一のキャッシュハッシュ**になること（生の `(fps_num, fps_den)` をそのまま混ぜていないこと）。
2. **非表示トラック上のマット源差し替え・設定変更の選択的無効化**:
   - 合計 6000ms（2 秒刻みでセグメント 0 `[0, 2000)`, 1 `[2000, 4000)`, 2 `[4000, 6000)`）のシーケンスを用意する。
   - `v1` に塗りクリップ `fill`（0〜2000ms、赤）と無関係クリップ `other`（4000〜6000ms、青）を配置する。
   - `v2` にマット源クリップ `matte`（0〜2000ms）を配置し、`fill` に `matte` を参照する有効なトラックマット（`hide_matte_source = true`）を設定する。
   - `v2` の状態として **(i) `visible = false`**、**(ii) `muted = true`**、**(iii) `visible = true, muted = false` かつ `hide_matte_source = true`** の各パターンで、`fingerprints` に `fill`・`other`・`matte` の内容ハッシュを渡して初回プラン `plan_before` を作成し、`matte` の内容ハッシュだけを変更（同一パス・同一サイズ・同一更新時刻を想定）した `plan_after` を作成する。
   - **期待結果**:
     - `collect_visual_source_paths` と `collect_segment_dependencies` の両方で、セグメント 0 に `matte` のパスが含まれ、無関係セグメント 2 には含まれないこと。
     - `analyze_invalidation` で `stale_hash_count == 0`、`impacted_by_source[matte_path] == [0]`、`invalidated_indices == [0]`、`reused_indices == [1, 2]`（無関係なセグメント 1・2 は過剰無効化されず再利用されること）。
   - さらに `matte` 側で以下を変更したときも、セグメント 0 のハッシュが変化し、無関係セグメント 2 は変化しないこと:
     - `clip_image_sequence`（その各コマ画像パスが依存一覧に入り、コマ画像ファイルの内容ハッシュ変更でも無効化されること）
     - `clip_blend_mode`、`clip_model3d`、`clip_motion_tracking`、`speed_ramp`、`styled_transition`
     - `matte` の `clip_advanced_color` が参照する `sequence.custom_luts` エントリの**内容変更**（`selected_lut_id` が同じまま LUT 本体を書き換えた場合）
3. **端数あり FPS のスライス境界（厳密フレーム番号検証）**:
   - `23.976 fps`（`24000/1001`）で長尺のクリップを配置し、`origin_ms < seg_start_ms` または終端がセグメント内に収まるクリップ（クランプされない位置）を含めて `slice_sequence_for_preview_segment` を呼ぶ。
   - 具体例:
     - `clip_long`: `start_ms = 1_796_000`, `duration_ms = 6_000`, `start_frame = Some(43_061)`, `duration_frames = Some(144)`（`1_796_000 * 24000 / 1001000 = 43_060.9` → `43_061`）。
     - セグメント `[1_800_000, 1_802_000)` を切り出したとき、頭カット後の `sliced_clip.start_frame` / `duration_frames` が、整数 `24 fps` 基準（`seg_sf = 43_200`）ではなく `RationalFps::FPS_23_976` 基準（`seg_sf = 43_157`）の厳密値（`rem_frames = (43_061 + 144) - 43_157 = 48`、`target_frames = min(frame_count(2120ms, 23.976), 48) = 48`、さらに `origin_ms = 1_799_000` の兄弟クリップがあるケースでは `sliced_clip.start_frame == Some(43_157 - 43_133) == Some(24)`）と一致すること。
     - 尾カットケースでも `duration_frames` が `RationalFps::FPS_23_976.duration_ms_to_frame_count(target_dur_ms)` と一致すること。

### シナリオ C: 型抜き合成と切り替え効果（CrossDissolve / DipToColor / Slide）共存時の確認再生

1. **前提**:
   - 200×120 のキャンバス、背景色 `#000000`。
   - `clip_prev`（0〜1000ms）は**全面緑**（`#00ff00`）、`clip_next`（1000〜2000ms）は**全面赤**（`#ff0000`）。
   - 非表示トラック `v2` にマット源 `matte`（0〜2000ms、**上半分のみ不透明・下半分が完全に透明**）を配置する。
2. **操作と観測（`clip_next` 側の全区間検証）**:
   - `clip_next` に `track_matte = matte`（Alpha・通常）を設定し、`transition_in` をそれぞれ `CrossDissolve`（400ms）、`DipToColor`（400ms）、`Slide`（400ms）に設定して、遷移開始直後（1050ms）・中間（1200ms）・終了直後（1450ms）の 3 点を `RealTimelineFrameRenderer` で描画する。
   - **期待結果**:
     - `CrossDissolve`（1050ms / 1200ms / 1450ms）および `Slide`（1200ms / 1450ms。1050ms はスライド開始直後の領域内を確認）および `DipToColor`（1050ms / 1200ms / 1450ms）のすべてにおいて、**上半分（マット内）に赤成分が確実に描画される**一方で、**下半分（マット外）には赤が漏れない**こと。
3. **操作と観測（`outgoing` 側型抜き＋`blend_with_previous: true` の `DipToColor` 直接経路）**:
   - `CrossDissolve` で **`clip_prev`（`outgoing`）側にも型抜き**（上半分のみ不透明のマット源・全面赤、`clip_next` は全面青）を付けたケースを 1050ms / 1200ms で描画し、**下半分に赤が漏れない**こと（上半分に赤成分が出ること）を確認する。
   - `TimelineFrameSpec` を直接組み立て、`incoming.transition` を `PreviewTransitionMode::DipToColor` かつ `blend_with_previous: true`、`incoming` に有効な `track_matte`（上半分のみ不透明・全面赤）を持たせて描画し、上半分に赤が出つつ下半分に赤が漏れないことを確認する。
4. **操作と観測（端数 FPS におけるマット源クリップのアクティブ判定）**:
   - `23.976 fps`（`24000/1001`）シーケンスで長尺時刻 `1_800_000 ms` 付近（整数 `24 fps` と `23.976 fps` で `frame_index` が約 43 コマずれる時刻）に `fill` と `matte` を配置する。
   - `matte` に部分フレーム指定（例: `start_ms = 1_800_000`, `duration_ms = 500`, `start_frame = None`, `duration_frames = Some(10)`）を与え、`23.976 fps` 基準（`sf = 43_157, ef = 43_167`）では `build_frame_spec_at_frame(43_157, ...)` に `matte` が含まれ、`43_167` では含まれないこと（整数 `24 fps` 基準の `sf = 43_200` では `43_157` が誤って非アクティブになること）を確認する。

### シナリオ D: ドロップフレーム時間表示の飽和防御と A/V 同期監査の NaN/Inf 伝播

1. **極端なフレーム番号と標準境界値**:
   - `format_timecode_for_frame(u64::MAX, RationalFps::FPS_29_97, TimecodeDisplayMode::DropFrame)`、`u64::MAX - 10`、`RationalFps::FPS_59_94` を呼び出す。
   - **期待結果**: デバッグビルドでもパニック（オーバーフロー）せず、かつ `wrapping_add` による `00;00;00;xx` への折り返しにならず（`hours > 0` かつ `u64::MAX - 10` と同じまたは大きい飽和値になること）、有効な `HH;MM;SS;FF` 形式を返すこと。
   - 通常の境界値として `29.97 DF`（`0`, `1799`=`00;00;59;29`, `1800`=`00;01;00;02`, `17982`=`00;10;00;00`）および `59.94 DF`（`0`, `3599`=`00;00;59;59`, `3600`=`00;01;00;04`, `35964`=`00;10;00;00`）が従来どおり厳密一致すること。
2. **A/V 同期監査の非有限値（順序非依存）**:
   - `audit_av_sync_cues` に以下の全パターンを渡す:
     - `[valid, NaN(video_flash_sec)]`
     - `[NaN(video_flash_sec), valid]`
     - `[valid, NaN(audio_beep_sec)]`
     - `[valid, INFINITY(video_flash_sec)]`
     - `[valid, INFINITY(audio_beep_sec)]`
   - **期待結果**: すべてのパターンで `all_within_one_frame == false`、`drift_free == false` に加え、`max_abs_offset_ms` および `max_abs_offset_frames` が `0.0` に丸め潰されず非有限（`!is_finite()`）として報告されること。

### シナリオ E: セルタイムシートの重複レイヤー ID 検証

1. **前提**:
   - 2 枚のレイヤーがともに `id: "layer_dup"`（名前は別々: `"体"` / `"腕"`）を持つ `CelTimesheetSpec` を組み立て、それぞれに別々の `cells` と `exposures` を持たせる。
2. **操作と観測**:
   - `sheet.validate()` を呼ぶと、重複レイヤー ID を理由に `Err(TimelineError::InvalidSpec(_))` で拒否されること。
   - `sheet.shift_exposure_start("layer_dup", 0, 1)` も拒否され、両レイヤーの `exposures` が実行前後で不変であること。
   - `sheet.update_cell_image("layer_dup", "A", "new.png".to_string())` も重複レイヤー ID のため拒否され、両レイヤーの `cells` が実行前後で不変であること。
   - 異なる `id` を持つ正常なシートは従来どおり検証・更新・移動を通過すること。

## 3. 維持すべき既存動作（回帰確認）

- `idempotent_auto_edit_481_scenarios`
- `cache_integrity_504_scenarios`
- `fractional_fps_sync_503_scenarios`
- `track_matte_497_scenarios`
- `cel_timesheet_490_scenarios`
- `timeline_cross_dissolve_scenarios` / `timeline_transition_parity_scenarios`
