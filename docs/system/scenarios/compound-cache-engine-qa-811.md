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
   - 自己参照（前後空白付き `"comp_a "` vs `"comp_a"` を含む）、間接循環（`A -> B -> C -> A`）、および数千段規模（例: `3,000` ノード）の深い連鎖を検査したとき、正確な循環経路を線形時間で返し、スタックオーバーフローや二次時間的な複製肥大を起こさないこと。
   - 既存の 1 段ネスト制約を保つため、`CompoundClipDefinition::validate` および `TimelineSequence::validate_compound_clips` は 2 段目以上の入れ子を拒否すること。
2. **空／空白のみの複合参照 URI**:
   - `source_path` が `"compound://"` または `"compound://   "` のクリップについて、`CompoundClipDefinition::validate`、`TimelineSequence::validate_compound_clips`、`insert_clip_into_compound` のいずれも無言で通過させず `Err` で拒否すること。
3. **他定義との重複クリップ ID と失敗時の原状回復**:
   - 別定義や親トラックに既に存在するクリップ ID での `insert_clip_into_compound` を拒否すること。
   - 既存の複合定義に不正が混入している状態で `place_compound_clip_reference`・`duplicate_compound_clip_independent`・`create_compound_clip` を呼び出して失敗した場合、親トラックやメタデータ・定義マップへ中途半端な変更が残らないこと。
   - 欠損した（定義に存在しない）`compound_id` を参照する親クリップが存在しても、`expanded_for_evaluation` / `flatten_compound_clips` はパニックせず安全にスキップし、`decompose_compound_clip` は親クリップを消さずに `Err` を返すこと。

### 2. 変形・色調整・音量・速度における非有限値とオーバーフローの無害化

1. `compose_clip_transform` に `NaN`・`+Inf`・`-Inf`・極大値（例: `1e308 * 1e308`）・`0.0 * +Inf` を渡したとき、返却された全フィールド（`crop_x`, `crop_y`, `crop_width`, `crop_height`, `zoom`, `pan_x`, `pan_y`, `rotation_deg`, `opacity`）が有限であり許容範囲内に収まり、`validate()` が成功すること。子の `crop_x` が `NaN` のときに親の有効なクロップまで壊さないこと。
2. `compose_clip_adjustment` に `NaN` や `+Inf + (-Inf)` を渡したとき、全フィールドが有限かつ `[-2.0, 2.0]` に収まること。
3. 親または子に非有限の `volume_db` / `audio_gain_db` を持つ状態で平坦化しても、`audio_gain_db` および合成音声トラックの `volume_db` / `gain_db` が `NaN` にならず `[MIN_AUDIO_GAIN_DB, MAX_AUDIO_GAIN_DB]` に収まること。
4. 速度エフェクト `intensity` が `NaN` の子クリップを先頭トリムした複合クリップで平坦化、または `slice_sequence_for_preview_segment` で先頭切り出ししても、`source_in_ms` が `0` へ潰れず既定速度 `1.0` 相当で前進すること。

### 3. 先頭トリム・キーフレーム・分解パリティ・トラック統合・フレーム尺同期

1. **先頭トリム時のキーフレーム補間と Hold 保持**:
   - 子クリップに `t=0 -> 0.0`, `t=500 -> 0.25`, `t=2000 -> 1.0`（Linear）のキーフレームを設定し、親プロキシを `source_in_ms = 1000` で先頭トリムして平坦化したとき、先頭 `t=0` に重複キーフレームが溜まらず、`t=0` の評価値が正確な補間値（`0.5`）であり、`t=1000` で `1.0` になること。
   - `EasingKind::Hold` 区間の途中で先頭トリムした場合も、`t=0` で保持値が維持され、次の切り替え時刻まで勝手に補間されないこと。
2. **分解（`decompose_compound_clip`）時の全属性とネスト要素の保持**:
   - 親プロキシにトリム（`source_in_ms > 0` や末尾短縮）、`transform`、`adjustment`、`muted`、`audio_gain_db`、`volume_db`、`fit_mode` を設定して分解した場合、復元された子クリップにすべて反映され、トリム範囲外の子クリップが復活しないこと。
   - 複合定義内にネスト字幕キュー（`upsert_compound_nested_subtitle_cue`）およびネスト調整クリップ（`adjustment_clips`）が存在する場合、分解後も衝突しない ID とシフト済み時刻で親シーケンスへ復元されること。
   - 一方、未トリムかつ親プロキシが既定値（端数付き `24000/1001` を含む）の場合は、従来どおり子クリップの `start_frame`・`duration_frames`・`source_in_frame`・`start_ms`・`duration_ms`・`keyframes`・`fade_in_ms`・`fade_out_ms`・`transition_in` が厳密に維持されること。
3. **平坦化時のトラック統合境界**:
   - ネスト映像トラックの `volume_db`・`gain_db`・`pan`・`solo` が親映像トラックと異なる場合、親トラックへ吸収されて設定が消えることなく、別トラックとして保持されること。
   - 親に `"bgm"` トラックがあり、ネスト音声トラックが `"sub_bgm"` の場合、末尾一致（`ends_with("_bgm")`）で誤って `"bgm"` へ統合されず、別トラックとして保持されること。
4. **未トリムのプロキシ尺同期とフレーム長**:
   - `duration_frames` を持つ未トリムのプロキシに対し、内部クリップ変更で複合定義の尺が変わった際、`duration_ms` と同時に `duration_frames` も新しい有理数フレーム長へ同期されること。
   - `create_compound_clip` のホストトラック重複判定が `effective_end_ms_rational(rate)` を用いること。

### 4. スマートレンダーキャッシュの整合性・依存追跡・再サンプリング・異常値防御

1. **拡張 `ftyp` MP4 見出し検証**:
   - `box_size == 1`（64 ビット拡張サイズ）かつ拡張サイズが `0` または `15`（`< 16`）の破損ヘッダを `is_valid_mp4_header_bytes` が `false` で拒否し、拡張サイズ `>= 16` の正常ヘッダを受理すること。
2. **遷移延長クリップの依存追跡と無効化分析**:
   - 同一トラック遷移（クロスフェード等）で直前クリップが次の 2 秒セグメントへ延長されるとき、`collect_segment_dependencies` が次のセグメントにも直前クリップの素材パスを含め、`analyze_invalidation` の `impacted_by_source` に両セグメントが記録され、`stale_hash_count == 0` となること。
   - `analyze_invalidation` が多数のセグメント（例: 200 区間以上）でも高速に完了すること。
3. **選択的無効化（漏れゼロ・過剰無効化抑制）**:
   - **字幕重なり順**: 同じ時間帯に重なる 2 本の字幕トラックの順序を入れ替えたとき、該当セグメントのハッシュが変化し、無関係なセグメントのハッシュは不変であること。
   - **粒子密度オーバーライド履歴**: `[0, 6000)` の粒子レイヤーに対し、`[0, 2000)` の `density_overrides` を変更したとき、後続の `[2000, 4000)`・`[4000, 6000)` セグメントのハッシュも変化すること（一方、まだ始まっていない未来区間 `[4000, 6000)` のオーバーライド変更は `[0, 2000)` を無効化しないこと）。
   - **深度平面のスコープ**: `depth_camera` が有効なとき、別セグメントにしか存在しないクリップの `clip_depth_planes` を変更しても、無関係なセグメントのハッシュが不変であること（該当クリップを含むセグメントは必ず変化すること）。
   - **極大値／フレーム終端・空フィンガープリント**: クリップ長・範囲・予算が極端でもオーバーフローやパニックを起こさないこと。
   - **有理数 FPS・素材変更**: 既存同様、`fps_num`/`fps_den` の変更や同名・同サイズ・同一 mtime 上書き（`content_hash` 変更）が確実に該当セグメントを無効化すること。
4. **Hold を含むキーフレームおよび 3D カメラの再サンプリング**:
   - クリップのキーフレームに別の `Hold` が含まれていても、切り出した `[window_start, window_end]` 内に元キーフレームが 1 つも無い非 `Hold` 区間（Linear 等）で、終端 `window_duration_ms` の評価サンプルが生成され末尾が凍結しないこと。
   - 3D カメラキーフレームの一部に `hold == true` が含まれていても、非保持の滑らかな移動区間が `KEYFRAME_RESAMPLE_STEP_MS` 間隔＋終端サンプルで再サンプリングされ、`hold == true` 区間の境界は保持されること。
5. **ベンチマーク評価の異常値防御**:
   - `evaluate_benchmark_report` に負の待ち時間（`after.display_wait_ms = -10.0`、`require_wait_improvement = false`）、`NaN`・`±Inf` の待ち時間／メモリ／書き出し時間／予算値／ヒット率下限を渡したとき、決して `passed == true` にならず、生成される `delta_value`・`improvement_ratio`・`before_value`・`after_value` に `NaN` や `±Inf` が混入しないこと。

---

## 非対象範囲

- 2 段ネスト以上の展開許可や `.sht` 永続化スキーマの変更。
- `timeline/adapters/**`、`timeline/domain/mod.rs`、フロントエンド UI、FFmpeg パイプラインの変更。
- 既存テスト契約を壊す公開型・API シグネチャの破壊的変更。

---

## 外部から観測できる完了条件

1. `crates/shitateya-core/tests/compound_cache_engine_qa_811_scenarios.rs` が上記 1〜4 の全シナリオを実ドメイン API 経由・高速（15 秒以内）かつ非空の検証で通過する（修正前に期待どおり失敗することを Red 確認済み）。
2. 既存の関連シナリオテスト（`compound_clip_477_scenarios`、`linked_compound_478_scenarios`、`compound_fractional_fps_723_scenarios`、`cache_integrity_504_scenarios`、`smart_render_cache_416_scenarios`、`preview_cache_source_fps_743_scenarios`）がすべて通過する。
3. `python3 scripts/arch-check.py`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、および `export_bindings`（`git diff --exit-code src/generated/bindings.ts` 差分なし）がすべて成功する。
4. 実装前・実装後の独立レビューで承認を得て、実 `Terminal.app` の確認画像（ユーザー名マスク＋赤枠・吹き出し付き）を PR 本文へ添付する。
