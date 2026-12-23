# 利用者シナリオ正本: 音声クロスフェード自動補完のサンプル単位開始位置一致（Issue #679）

本書は、同一オーディオトラック上で重なり合う音声クリップへ等電力クロスフェードを自動補完する際、`23.976fps` / `29.97fps` / `59.94fps` のコマ境界揃え等で設定されるサンプル単位の再生開始位置（`start_sample_override`）に対して、重なり判定・フェード長算出・実ミキシング波形が完全に一致することを検証する正本である。

## 対象と前提
- **対象 Issue**: #679
- **入口**: Rust の統一音声ミキシングエンジン（確認再生と実動画書き出しが共有する `mix_audio_window` / `AudioMixPlan`）。既存 MCP / GUI 契約変更なし、新規 MCP ツール追加なし、バージョン番号変更なし。
- **初期調査と構造整理の判断**:
  - `origin/main`（`ee0932c`）の `crates/shitateya-core/src/features/timeline/domain/audio_mix.rs` において、`clips_overlapping_window`（94 行目）と `mix_audio_window`（332 行目）は `clip.start_sample_override.unwrap_or_else(|| ms_to_frames(clip.start_ms))` を参照しているのに対し、`resolve_track_crossfade_frames`（247・251 行目）のみ `ms_to_frames(clip.start_ms)` を参照していた。
  - ボーイスカウト整理として、クリップ開始サンプル位置を求める共通ヘルパー `clip_start_frame` を同ファイル内に 1 箇所抽出し、3 箇所すべてから呼ぶ最小変更で再発を構造的に防ぐ。全進行中 PR（`#659` / `#660` / `#673`）とはファイル非重複で競合ゼロ。

---

## シナリオ 1: `start_sample_override` のみで重なる境界配置でも等電力クロスフェードが自動補完される
1. 同一トラック上に 2 つの連続一定振幅音声クリップ（左: 末尾 `crossfade_out_ms = 200`、右: `crossfade_in_ms = 0`）を配置し、`start_ms` 上は非重複だが、実際の再生開始位置 `start_sample_override` 上は `150ms`（`7,200` サンプル）重なり合う状態を作る。
2. 修正前は重なりが見落とされ、右クリップが先頭からフル振幅で重なって継ぎ目で `2.0` 付近への急激な音量段差（クリック／レベル飛び）が生じる。
3. 修正後は実際の重なり区間（`150ms`）に対して右クリップ先頭にも等電力フェードインが自動補完され、重なり区間中央の RMS / 振幅が滑らかに遷移し、継ぎ目端の最大サンプル差分（段差）が大幅に低減すること。

## シナリオ 2: `start_sample_override` がある重なり配置で逆方向（左のみ／右のみ指定）とも整合する
1. 左クリップの `crossfade_out_ms = 0`・右クリップの `crossfade_in_ms = 200` の逆向き指定でも、実際の `start_sample_override` 重なり幅に応じて左クリップ末尾へ等電力フェードアウトが自動補完されること。
2. `clips_overlapping_window` と `mix_audio_window` の参照位置と完全に一致し、確認再生のウィンドウ分割取得と一括書き出しの PCM がビット完全一致すること。

## シナリオ 3: 実 FFmpeg 波形画像（`showwavespic`）による修正前・修正後の目視検証
1. 実 PCM（`f32le` 48kHz ステレオ）を実 FFmpeg で WAV 化し、`showwavespic` フィルタで生成した修正前（段差あり）と修正後（滑らかな等電力遷移）の波形画像を並列比較する。

## 負の検証・回帰確認
- `start_sample_override = None` の従来ミリ秒基準配置および非重複クリップの挙動・波形が一切変わらないこと。
- 既存の `audio_dsp_backend_70_scenarios` および `fractional_fps_sync_503_scenarios` がすべて通ること。
