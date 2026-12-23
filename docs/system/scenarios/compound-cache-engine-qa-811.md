# 利用者シナリオ: 複合クリップとスマートレンダーキャッシュの境界値・整合性・性能堅牢化（Issue #811）

本書は Issue #811 の利用者体験・エッジケース・外部観測条件を定義し、自動化シナリオテスト（`crates/shitateya-core/tests/compound_cache_engine_qa_811_scenarios.rs`）および実装前後の独立レビューの正本とする。

---

## 登場人物と目的

- **長尺・複雑構成を扱う映像制作者**: 複数トラック・字幕・調整クリップ・粒子演出・3D カメラ・端数付きフレームレート（`24000/1001`）・トランジション・キーフレームを備えた作品で、複合クリップのまとめ編集／切り詰め／分解と、スマートレンダーキャッシュ（2 秒区画）の再利用を行う制作者。
- **目的**:
  1. 想定外の数値（`NaN`・`±Inf`・浮動小数点オーバーフロー・負のベンチマーク計測値）、空の複合参照 URI（`compound://`・`compound://   `）、深い連鎖・ダイヤモンド DAG・直接／間接循環、破損した拡張 `ftyp` MP4 見出しが混入しても、計算破損・極端な処理停滞・無言の見逃し・誤った合格判定が起きないこと。
  2. 先頭トリムされた複合クリップの平坦化展開や、親プロキシにトリム／変形／色調整／消音／音量／表示モードを持つ複合クリップの分解、ネスト字幕・ネスト調整クリップを含む複合クリップの分解、および層ごとの音量／パン／ソロや似た ID を持つトラックの統合において、位置・見た目・音量・動き・端数付きコマレートの時刻・層設定が損なわれないこと。
  3. 字幕トラックの重なり順変更・粒子密度オーバーライドの前半変更・同一トラック遷移で延長された直前素材の変更が漏れなく検知・無効化され、一方で無関係なクリップの深度平面や無関係なセグメントのキャッシュ再利用が維持されること。また `Hold` キーフレームや 3D カメラの `Hold` を含む区間を切り出しても、非保持区間の動きや終端サンプルが失われないこと。

---

## 一本道シナリオと期待する外部観測結果

### 1. 複合クリップの循環・ダイヤモンド DAG・深い連鎖・空参照・重複 ID の防御

1. **ダイヤモンド DAG と深い連鎖（循環なし／循環あり）**:
   - 分岐・合流するダイヤモンド構造（`A -> B`, `A -> C`, `B -> D`, `C -> D`）を `detect_compound_cycle` で検査しても、循環として誤検知されず `None` を返すこと。
   - 自己参照（前後空白付き `"comp_a "` vs `"comp_a"` を含む）、間接循環（前後空白付き `"comp_a "` -> `"comp_b"` -> `"comp_a"` を含む）、および標的ノードを含まない閉路（`target = A`, `candidate = B`, `B -> C -> B` は無限ループせず `None` を返す）を正しく判定すること。
   - `3,000` ノードの深い連鎖について、非循環鎖は `None` を返し、循環鎖は `Some(path)`（`path.len() == 3001`, `path[0] == path[3000] == target`, 全隣接辺が実定義に存在）を線形時間（各ケース単体で 200ms 未満）で返すこと。
   - 既存の 1 段ネスト制約を保つため、`CompoundClipDefinition::validate` および `TimelineSequence::validate_compound_clips` は 2 段目以上の入れ子を拒否すること。
2. **空／空白のみの複合参照 URI**:
   - `source_path` が `"compound://"` または `"compound://   "` のクリップについて、**複合定義内部**だけでなく**親トラック上**に置かれた場合も含め、`CompoundClipDefinition::validate`・`TimelineSequence::validate_compound_clips`・`insert_clip_into_compound` のいずれも無言で通過させず `Err` で拒否すること。
3. **他定義との重複クリップ ID と失敗時の原状回復**:
   - 親トラック上だけでなく**別の複合定義内**に既に存在するクリップ ID での `insert_clip_into_compound` を拒否すること。
   - 失敗時の非変更（`assert_eq!(seq_after, seq_before)`）を以下の全ケースで厳密に検証すること:
     - 既存の複合定義に不正が混入している状態での `place_compound_clip_reference`・`duplicate_compound_clip_independent`・`create_compound_clip`（`audio_split_edits`/`speed_ramps`/`styled_transitions` を含む）。
     - `def.validate(compound_id)` が失敗するケースでの `insert_clip_into_compound`・`upsert_compound_nested_subtitle_cue`・`update_compound_nested_clip`（更新前の定義と完全一致すること）。
     - 欠損した（定義に存在しない）`compound_id` を参照する親クリップに対する `decompose_compound_clip`（親クリップが残ったまま `Err`）。
   - 欠損した `compound_id` を参照する親クリップが存在しても、`expanded_for_evaluation` / `flatten_compound_clips` はパニックせず安全にスキップすること。

### 2. 変形・色調整・音量・速度における非有限値とオーバーフローの無害化

1. **`compose_clip_transform` の厳密なフォールバック値**:
   - `NaN`・`+Inf`・`-Inf`・極大値（`1e308 * 1e308` -> クランプ上限 `10.0`）・`0.0 * +Inf` を渡したとき、返却された全フィールドが有限かつ許容範囲内に収まり `validate()` が成功すること。
   - 子の `crop_x = NaN, crop_width = 0.5`（および `crop_width = NaN`）と親の有効な `crop_x = 0.25, crop_width = 0.6` を合成したとき、親の有効なクロップ（`crop_x == 0.25, crop_width == 0.6`）が保持されること（`y`/`height` も同様）。
   - 子の `zoom = NaN` × 親の `zoom = 2.0` は中立値 `1.0` を用いて `2.0`、子の `opacity = NaN` × 親の `opacity = 0.5` は中立値 `1.0` を用いて `0.5`、双方 `NaN` なら `zoom == 1.0`, `opacity == 1.0`, `pan_x == 0.0`, `pan_y == 0.0`, `rotation_deg == 0.0` へ戻り、無言で `0.0` や `0.1` に潰れないこと。
2. **`compose_clip_adjustment` の厳密なフォールバック値**:
   - `(child.exposure = NaN, compound.exposure = 0.5)` は `0.5`、`(child.exposure = +Inf, compound.exposure = -Inf)` は `0.0`、極大有限値同士は `ClipColorAdjustment::validate()` の許容範囲（`exposure` は `[-5.0, 5.0]`、その他 6 項目は `[-1.0, 1.0]`）へクランプされ、全フィールドが有限かつ `validate()` が成功すること。
3. **音声ゲイン・音量・トラック値の非有限防御**:
   - 親または子に `NaN`・`+Inf`・`-Inf` の `volume_db` / `audio_gain_db`（特に `host.volume_db = +Inf, host.audio_gain_db = -Inf` の相殺ケースを含む）を持つ状態で平坦化しても、`flat_clip.volume_db`・`flat_clip.audio_gain_db` および合成音声トラックの `volume_db`・`gain_db` がすべて有限かつ `[MIN_AUDIO_GAIN_DB, MAX_AUDIO_GAIN_DB]` に収まること。
4. **速度 `NaN` 時の厳密な `source_in_ms` 前進量**:
   - 初期 `child.source_in_ms = 500`、速度エフェクト `intensity = NaN` の子クリップを `head_cut_ms = 1000` で先頭トリムして平坦化（`compound.rs`）および `slice_sequence_for_preview_segment`（`preview_cache.rs`）したとき、双方で厳密に `source_in_ms == 1500`（`500 + 1000 * 1.0`）になること。

### 3. 先頭トリム・キーフレーム・分解パリティ・トラック統合・フレーム尺同期

1. **先頭トリム時のキーフレーム補間と Hold 保持**:
   - 子クリップに `Linear` の `t=0 -> 0.0`, `t=500 -> 0.25`, `t=2000 -> 1.0` を設定し、親プロキシを `source_in_ms = 1000` で先頭トリムして平坦化したとき、該当プロパティで `t == 0` のキーフレームがちょうど `1` 件のみであり、評価値が `t=0 -> 0.5`、`t=500 -> 0.75`、`t=1000 -> 1.0` となること。
   - 同一クリップに別プロパティの `EasingKind::Hold` キーフレーム（例: `t=0 (Hold, 0.2)`, `t=2000 (Linear, 0.8)`）を含め、`source_in_ms = 1000` で先頭トリムしたとき、`t=0` のイージングが `EasingKind::Hold` を維持し、評価値が `t=0 -> 0.2`, `t=500 -> 0.2`, `t=999 -> 0.2`, `t=1000 -> 0.8` となること（`Linear` プロパティとは独立に動作）。
2. **分解（`decompose_compound_clip`）時の平坦化パリティとネスト要素の保持**:
   - 親プロキシにトリム（`source_in_ms > 0` と末尾短縮）・非既定の `transform`・`adjustment`・`muted = true`・`volume_db`・`audio_gain_db`・`fit_mode` を設定し、子クリップにも別個の `transform`・`adjustment`・`fit_mode`・`audio_gain_db` を設定して分解したとき、復元された子クリップの各属性が `flatten_compound_clips` の結果と完全一致（`compose_clip_transform`・`compose_clip_adjustment`・`child.muted || proxy.muted`・`child.fit_mode.or(proxy.fit_mode)`・`child.audio_gain_db + proxy.effective_audio_gain_db()` のクランプ値）し、トリム範囲外の子クリップが復活しないこと。
   - トリム範囲外へ外れた子クリップに紐づくサイドテーブル（`audio_split_edits`・`speed_ramps`・`styled_transitions` 等）も孤児として親へ復元されないこと。
   - 複合定義内のネスト字幕キュー（`upsert_compound_nested_subtitle_cue`）およびネスト調整クリップ（`adjustment_clips`）について、トリム範囲 `[win_start, win_end)` 外のものは除外され、一部重なるものはクランプのうえ `proxy.start_ms - win_start` 相当でシフトされ、親側に同一 ID が既にある場合は衝突しない ID へリマップされて親・子の双方が残ること。
   - 一方、未トリムかつ親プロキシが既定値（端数付き `24000/1001` を含む）の場合は、従来どおり子クリップの `start_frame`・`duration_frames`・`source_in_frame`・`start_ms`・`duration_ms`・`keyframes`・`fade_in_ms`・`fade_out_ms`・`transition_in` が厳密に維持されること。
3. **平坦化時のトラック統合境界**:
   - ネスト映像トラックと親映像トラックで、`volume_db`・`gain_db`・`pan`・`solo` の各項目を **1 項目ずつ単独で** 異ならせた 4 ケースすべてにおいて、親トラックへ吸収されず別トラックとして保持されること（設定が消えないこと）。
   - 音声トラック統合で、ネスト音声トラック ID が `"sub_bgm"`（末尾だけ親 `"bgm"` と一致）のときは別トラックとして保持される一方、ネスト音声トラック ID が親と完全一致する `"bgm"`（全属性一致・非重複）のときは従来どおり親 `"bgm"` へ統合されること。
4. **未トリムのプロキシ尺同期とフレーム長・有理数重複境界**:
   - `24000/1001` のタイムラインで `duration_frames` を持つ未トリムのプロキシに対し、内部クリップを**伸長・短縮の両方**で変更した際、`duration_ms` と同時に `duration_frames` も期待する有理数フレーム数（`rate.duration_ms_to_frame_count(next_def_duration).max(1)`）へ同期されること（一方 `duration_frames: None` のプロキシは `None` のまま）。
   - `create_compound_clip` のホストトラック重複判定で、`existing.end_ms() <= min_start_ms < existing.effective_end_ms_rational(rate)` となる未選択クリップが候補トラック上にあるとき、重複と判定されてそのトラックをホストに選ばない（代替トラックがなければ `Err`）こと。

### 4. スマートレンダーキャッシュの整合性・依存追跡・再サンプリング・異常値防御

1. **拡張 `ftyp` MP4 見出し検証**:
   - `box_size == 1`（64 ビット拡張サイズ）かつ拡張サイズが `0` または `15`（`< 16`）の破損ヘッダを `is_valid_mp4_header_bytes` が `false` で拒否し、境界値 `size64 == 16`（`header.len() == 16`）の正常ヘッダを受理すること。また非拡張 `box_size == 15` も `false` で拒否すること。
2. **遷移延長クリップの依存追跡と無効化分析**:
   - 直前クリップの元の `end_ms()` が `<= 2000`（例: `1800ms` または `2000ms`）で、同一トラック遷移（クロスフェード等）により `window_end_ms` がセグメント 1（`[2000, 4000)`）へ延びる構成で、直前クリップの `content_hash` を変更した `before` / `after` 計画を作成する。
   - `collect_segment_dependencies` がセグメント 0・1 の双方に直前クリップの素材パスを含めること（また `compound_ranges` も `effective_end_ms_rational(rate)` を考慮すること）。
   - `analyze_invalidation` でセグメント 0・1 がともに `impacted_by_source` と `invalidated_indices` の双方に入り、`reused_indices` に無関係なセグメント 2 が入り、`stale_hash_count == 0` となること。
   - 多数セグメントかつ再利用対象が多い最悪ケース（例: `1,000` セグメント以上）でも `analyze_invalidation` が集合検索により高速（500ms 未満）に完了すること。
3. **選択的無効化（漏れゼロ・過剰無効化抑制）**:
   - **字幕重なり順**: 同一時刻・異なる ID を持つ 2 本の字幕トラックの順序を入れ替えたとき、重なるセグメントのハッシュが変化し、無関係なセグメントのハッシュは不変であること。
   - **粒子密度オーバーライド履歴**: `[0, 6000)` の粒子レイヤーに対し、`[0, 2000)` の `density_overrides` を変更したとき、後続の `[2000, 4000)`・`[4000, 6000)` セグメントのハッシュも変化すること。一方、`[4000, 6000)` のオーバーライド変更は `[0, 2000)` および `[2000, 4000)` のハッシュを変化させないこと。
   - **深度平面のスコープ**: `depth_camera` が有効なとき、別セグメントにしか存在しないクリップの `clip_depth_planes` を変更しても無関係なセグメントのハッシュが不変であること（該当クリップを含むセグメント、および遷移延長で重なるセグメントは必ず変化すること）。
   - **極大値・空フィンガープリント**: `start_ms = u32::MAX - 10, duration_ms = 100` のクリップや `segment_duration_ms = u32::MAX` でもパニック・オーバーフローしないこと。`content_hash: ""` のフィンガープリントでも `byte_len` または `modified_unix_ms` が変われば該当セグメントが無効化されること。
   - **有理数 FPS・素材上書き**: `fps_num`/`fps_den` の変更や同名・同サイズ・同一 mtime 上書き（`content_hash` 変更）が確実に該当セグメントを無効化すること。
4. **Hold を含むキーフレームおよび 3D カメラの再サンプリング**:
   - クリップのキーフレームに別の `Hold` が含まれていても、切り出した `[window_start, window_end]` 内に元キーフレームが 1 つも無い非 `Hold` 区間（Linear 等）で、`time_ms == window_duration_ms` のサンプルが生成され、評価値が元の `clip.evaluate_property(prop, window_end_local_ms)` と `1e-6` 以内で一致すること。また逆に、元キーフレームが窓内に無い真の `Hold` 区間では値が勝手に補間・にじまないこと。
   - 3D カメラキーフレームに別の `hold == true` が含まれていても、窓内の非保持の曲線移動区間（例: `EaseInOut` または窓境界で途中切断された区間）が `KEYFRAME_RESAMPLE_STEP_MS` 間隔＋終端 `window_duration_ms` サンプルで再サンプリングされ、開始・中間・終端で元の `evaluate_camera_at_ms` と一致すること。同時に `hold == true` 区間は `t_switch - 1ms` で保持値を保ち `t_switch` で切り替わること。
5. **ベンチマーク評価の異常値防御**:
   - `evaluate_benchmark_report` に以下を渡したとき、決して `passed == true` にならず、全 `verdict` の `before_value`・`after_value`・`budget_limit`・`delta_value`・`improvement_ratio` がすべて有限（`is_finite()`）であること:
     - 負の待ち時間（`after.display_wait_ms = -10.0`, `require_wait_improvement = false`）
     - 負の `before.display_wait_ms` / `before.peak_memory_mb` / `before.export_duration_ms`
     - `NaN`・`+Inf`・`-Inf` の `before.*`・`after.*`・`budgets.*`（負の予算値 `-1.0` や `min_cache_hit_ratio_after_edit > 1.0` を含む）。

---

## 非対象範囲

- 2 段ネスト以上の展開許可や `.sht` 永続化スキーマの変更。
- `timeline/adapters/**`、`timeline/domain/mod.rs`、フロントエンド UI、FFmpeg パイプラインの変更（`TimelineClip::effective_speed()`・`TimelineSequence::clip_id_exists()`・`TimelineTrack::has_overlap()` は `domain/mod.rs` にあるため本 Issue では `compound.rs` と `preview_cache.rs` 側で局所保護し、他の呼び出し元は対象外とする）。
- `StableSegmentHasher::update_json` は通常 JSON シリアライズ可能型のみを扱う既存動作を維持し、構造体スキーマ変更は行わない（`Err` 時の識別タグ追記のみ局所的に実施し、Issue #811 の主要受け入れ条件には含めない）。
- 既存テスト契約を壊す公開型・API シグネチャの破壊的変更。

---

## 外部から観測できる完了条件

1. `crates/shitateya-core/tests/compound_cache_engine_qa_811_scenarios.rs` が上記 1〜4 の全シナリオを実ドメイン API 経由・高速（15 秒以内）かつ非空の検証で通過する（修正前に期待どおり失敗することを Red 確認済み）。
2. 既存の関連シナリオテスト（`compound_clip_477_scenarios`、`linked_compound_478_scenarios`、`compound_fractional_fps_723_scenarios`、`cache_integrity_504_scenarios`、`smart_render_cache_416_scenarios`、`preview_cache_source_fps_743_scenarios`）がすべて通過する。
3. `python3 scripts/arch-check.py`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、および `export_bindings`（`git diff --exit-code src/generated/bindings.ts` 差分なし）がすべて成功する。
4. 実装前・実装後の独立レビューで承認を得て、実 `Terminal.app` の確認画像（ユーザー名マスク＋赤枠・吹き出し付き）を PR 本文へ添付する。
