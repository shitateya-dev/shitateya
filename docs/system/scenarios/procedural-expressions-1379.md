# プロシージャル・エクスプレッション数式評価器＆実音声 3 帯域エンベロープ・オンセット連動キーフレーム合成エンジン（Issue #1379）

## 利用者と目的

動画編集者やモーショングラフィックス・MV 制作者が、テロップやカメラ・図形の位置や拡大率を音楽の低音・高音・ビート立ち上がりに合わせて自動連動させたり、自然な揺らぎ・反復ループ・滑らか補間・アニメ風コマ落としを数式指定で一括制御したりできるようにする。不正な数式や極端な音声入力による暴走・異常値混入を防ぎ、同一入力から常にビット単位で完全一致するフレーム数値列を決定論的に算出する。

## 対象スコープと境界

- **純粋 Rust ドメインモジュール（新規外部クレートゼロ）**: `crates/shitateya-core/src/features/timeline/domain/procedural_expressions.rs`（`mod.rs` の最小公開配線を含む）。
- **外部 I/O・UI・CLI 非接触**: `src/`・`src-tauri/`・`crates/shitateya-cli/`・`crates/shitateya-core/src/app/`・`crates/shitateya-core/src/features/render/`・`crates/shitateya-core/src/features/audio_dsp/`・`crates/shitateya-core/src/features/agent_bridge/` は一切変更しない。
- **ボーイスカウト確認**: 既存のタイムラインドメインにプロシージャル数式評価器や実音声 3 帯域エンベロープ・オンセット抽出処理は存在せず、重複テストや構造移動の対象もないため、先行の構造整理は不要（局所追加のみ）。

## 仕様・数値契約

### 1. 安全サンドボックス上限と入力予算

| 定数 | 値 | 役割 |
| :--- | ---: | :--- |
| `MAX_EXPRESSION_BYTES` | `4096` | 数式文字列の最大バイト長 |
| `MAX_EXPRESSION_TOKENS` | `512` | 字句解析トークン総数上限 |
| `MAX_EXPRESSION_NODES` | `256` | AST ノード総数上限 |
| `MAX_EXPRESSION_DEPTH` | `32` | 括弧・単項・関数・二項・三項の最大再帰入れ子深さ |
| `MAX_EXPRESSION_FRAMES` | `36_000` | 一括評価および音声エンベロープ出力の最大フレーム数 |
| `MAX_EXPRESSION_KEYFRAMES` | `4_096` | ベースキーフレーム列の上限件数 |
| `MIN_EXPRESSION_FPS` / `MAX_EXPRESSION_FPS` | `1.0` / `240.0` | フレームレート範囲 |
| `MIN_AUDIO_SAMPLE_RATE` / `MAX_AUDIO_SAMPLE_RATE` | `8_000` / `192_000` | PCM 音声サンプリングレート範囲（Hz） |
| `MAX_AUDIO_SAMPLES` | `32_000_000` | インターリーブ済み PCM `f32` 最大サンプル数（約 128 MiB） |
| `MAX_WIGGLE_OCTAVES` | `8` | `wiggle` の fBm オクターブ数上限 |
| `MAX_SMOOTH_SAMPLES` | `65` | `smooth` の移動平均サンプル点数上限 |
| `MAX_POSTERIZE_FPS` | `1000.0` | `posterizeTime` の目標 fps 上限 |

- 事前予算検証では `checked_mul` によるオーバーフロー検査を行い、上限超過・ゼロ件・非有限値・`NaN`・`±Infinity` をすべて `Err(TimelineError::InvalidSpec(_))` で安全拒否する。
- 全出力 `f64` は `v.is_finite() && v.to_bits() != (-0.0_f64).to_bits()` を満たす（`-0.0` は `+0.0` へ正規化）。

### 2. 数式言語仕様

- **演算子（優先順位順）**:
  - 括弧 `( ... )`、数値リテラル、文字列リテラル（`loopOut` のモード引数専用）、組込変数、関数呼び出し
  - 単項 `+`, `-`, `!`
  - 乗除剰余 `*`, `/`, `%`（ゼロ除算・ゼロ剰余は `Err`）
  - 加減 `+`, `-`
  - 比較 `<`, `<=`, `>`, `>=`（真 `1.0` / 偽 `0.0`）
  - 等値 `==`, `!=`（真 `1.0` / 偽 `0.0`）
  - 論理積 `&&`（短絡評価、非ゼロが真、`1.0` / `0.0`）
  - 論理和 `||`（短絡評価、非ゼロが真、`1.0` / `0.0`）
  - 三項条件 `cond ? a : b`（右結合・短絡評価）
- **組込変数**:
  - `time`（秒、`frame / fps`、コマ落とし指定時は量子化時刻）
  - `frame`（0-based フレーム番号、コマ落とし指定時は量子化フレーム番号）
  - `fps`、`duration`（秒）
  - `value`（ベースキーフレーム補間値、未指定時は `0.0`）
  - `pi`、`e`
  - 実音声連動変数: `audioLevel`, `audioBass`, `audioMid`, `audioTreble`, `audioOnset`（各 `[0.0, 1.0]`、音声未指定時は `0.0`）
- **組込関数**:
  - 基本数学: `sin`, `cos`, `tan`, `abs`, `sqrt`, `pow`, `exp`, `log`, `floor`, `ceil`, `round`, `min`, `max`
    - `sqrt(x)` は `x < 0.0` を拒否、`log(x)` は `x <= 0.0` を拒否、`pow`/`exp`/`tan` 等で非有限値（オーバーフロー・漸近線近傍）が生じた場合は `Err` 拒否。
  - `clamp(x, lo, hi)`: `lo > hi` を拒否し `[lo, hi]` へクランプ。
  - `linear(t, tMin, tMax, v1, v2)`: `tMax <= tMin` を拒否し、`u = clamp((t - tMin) / (tMax - tMin), 0, 1)` により `v1 + (v2 - v1) * u` を返す。
  - `ease(t, tMin, tMax, v1, v2)`: `tMax <= tMin` を拒否し、`u = clamp((t - tMin) / (tMax - tMin), 0, 1)` に対する Hermite S 字補間 `s = 3u^2 - 2u^3` で `v1 + (v2 - v1) * s` を返す。
  - `wiggle(freq, amp, octaves, seed)`（`octaves` 省略時 `1`、`seed` 省略時 `0`）:
    - **純オフセット仕様**: 決定論的 1D コヒーレント・バリューノイズ（C² 連続 Quintic Hermite 補間 `6f^5 - 15f^4 + 10f^3`）と fBm オクターブ合成により、常に **`|result| <= amp`** に厳密収束するオフセット値を返す（利用者は `value + wiggle(...)` としてベース値へ加算する）。
    - `freq < 0.0` / `amp < 0.0` / `octaves` が `1..=8` の整数でない場合 / `seed` が有限整数でない場合は `Err` 拒否。
    - `freq == 0.0` または `amp == 0.0` では常に `0.0`。同一 `(freq, amp, octaves, seed, time)` でビット完全一致、異なる `seed` で異なる揺らぎ軌道、微小時間差で連続変化を保証。
  - `loopOut(mode)`（引数省略時は `"cycle"`）:
    - `"cycle"`: キーフレーム最終時刻以降、`[t0, tN]` を周期的に循環評価。
    - `"pingpong"`: キーフレーム最終時刻以降、`[t0, tN]` を往復評価（偶数周回は正方向、奇数周回は逆方向）。
    - `"offset"`: キーフレーム最終時刻以降、周回数 × `(vN - v0)` を累積加算した循環評価。
    - `"continue"`: キーフレーム最終時刻以降、`tN` 直前の曲線傾き（非ゼロ長最終区間の右端点近傍差分）で線形外挿継続。
    - 未知のモード文字列は `Err` 拒否。
  - `posterizeTime(target_fps)`:
    - `target_fps <= 0.0` / `> 1000.0` / 非有限値を `Err` 拒否。
    - 先頭文形式 `posterizeTime(target_fps); <式>` では評価時刻を `t_q = floor(time * target_fps + 1e-9) / target_fps`（かつ `[0.0, duration]` クランプ）に量子化し、`time` / `frame` / `value` / 実音声連動変数をすべて保持時刻で評価する（アニメ 2 コマ・3 コマ打ち相当の階段保持）。
    - 単独式 `posterizeTime(target_fps)` は量子化時刻 `t_q`（秒）をそのまま返す。
  - `smooth(width_sec, samples)`（`samples` 省略時は `5`）:
    - `width_sec < 0.0` / `samples` が `1..=65` の整数でない場合は `Err` 拒否。
    - `[time - width_sec / 2, time + width_sec / 2]` 区間上でベースキーフレーム曲線を `samples` 点等間隔サンプリングして移動平均を返す（`width_sec == 0.0` または `samples == 1` のときは現在時刻の `value`）。

### 3. 実音声 3 帯域エンベロープ＆ビートオンセット抽出（`analyze_audio_reactive_envelopes`）

- モノラル／ステレオ（`channels` は `1` または `2`）インターリーブ PCM `f32`（全サンプル有限値、`samples.len() % channels == 0`）をモノラル平均化 `(L + R) * 0.5`。
- 2 次 RBJ バイカッド Butterworth フィルタ（`Q = 1 / sqrt(2)`）を 2 段縦続（4 次 Linkwitz-Riley、`-24 dB/oct`）で構成し、以下に分離:
  - **Low（Bass `< 250 Hz`）**: LPF 250 Hz × 2 段
  - **Mid（`250..2000 Hz`）**: HPF 250 Hz × 2 段 → LPF 2000 Hz × 2 段
  - **High（Treble `> 2000 Hz`）**: HPF 2000 Hz × 2 段
- フレーム `f` ごとの対応サンプル区間 `[floor(f * sr / fps), floor((f + 1) * sr / fps))` から全帯域・Low・Mid・High の生 RMS を算出。
- アタック／リリース指数平滑化（既定 `attack_ms = 8.0`, `release_ms = 80.0`）を各帯域へ適用後、**共通ピーク基準**（`max(max_level, max_bass, max_mid, max_treble)`、無音しきい値 `1e-6` 以下は全指標 `0.0`）で `[0.0, 1.0]` へ正規化する。これにより単帯域純音時に他帯域の微小数値残差が増幅されず、厳密な帯域分離を保つ。
- **`audioOnset`**: 各帯域＋全帯域の生 RMS 正方向差分（フラックス）の重み付き和を算出し、ピーク基準（無音しきい値 `1e-6` 以下は `0.0`）で `[0.0, 1.0]` へ正規化する。

## シナリオ一覧

### S1: 安全サンドボックス数式評価・演算子・数学関数・エラー拒否
1. 四則演算・剰余・単項・比較・論理短絡評価（`&&`, `||`）・三項短絡評価（`cond ? 1 / x : 0` が `x == 0` でも安全動作）・基本数学関数が期待値と一致する。
2. `clamp`・`linear`・`ease`（`u = 0.25` で `3u^2 - 2u^3 = 0.15625`、`u = 0.5` で `0.5`、端点クランプ）が厳密一致する。
3. 不正構文・未知識別子／関数・文字数超過・トークン超過・ノード超過・入れ子深さ `> 32`・ゼロ除算・ゼロ剰余・`sqrt(-1)`・`log(0)`・非有限オーバーフロー（`exp(1000)` 等）・不正引数範囲がすべて安全に `Err` で拒否される。

### S2: `wiggle` 決定論的揺らぎ・振幅境界・時間連続性・シード分離
1. 任意周波数・振幅・オクターブ・シードで全フレーム `|wiggle| <= amp` を厳密に満たす。
2. 同一入力で 2 回評価すると全フレーム出力ビットが完全一致し、シード変更時は異なる軌道となる。
3. 微小時間ステップで隣接フレーム差が滑らかに連続し、`freq == 0` または `amp == 0` では全フレーム `0.0`。
4. `value + wiggle(...)` によりベースキーフレーム値を中心として `±amp` 内に収まる。

### S3: `loopOut` 4 モード・`posterizeTime` コマ打ち・`smooth` 平滑化
1. `loopOut("cycle")` が `[t0, tN]` を周期的に繰り返し、`loopOut("pingpong")` が往復、`loopOut("offset")` が周回ごとに `(vN - v0)` を累積加算、`loopOut("continue")` が最終区間の傾きで線形継続することを定量検証する。
2. `posterizeTime(12); ...`（24 fps で 2 コマ打ち）と `posterizeTime(8); ...`（24 fps で 3 コマ打ち）で同一ステップ内のフレーム値が完全一致して階段状に保持され、単独式 `posterizeTime(12)` も量子化時刻の階段列を返す。
3. `smooth(width_sec, samples)` が急峻な段差キーフレーム曲線の変化幅・高周波スパイクを確実に緩和し、定数曲線を完全保持する。
4. 未知の `loopOut` モード・`posterizeTime(0)`・`smooth(-1, 5)` / `smooth(0.2, 0)` が安全拒否される。

### S4: 実音声 3 帯域エンベロープ分離・ビートオンセット検出・数式連動
1. 無音 PCM 入力で全フレームの `audioLevel`, `audioBass`, `audioMid`, `audioTreble`, `audioOnset` がすべて厳密に `0.0`。
2. `100 Hz` 純音パルス（モノラル・ステレオ両方）で `audioBass > audioTreble * 3.0` を大幅に満たし、`4000 Hz` 純音パルスで `audioTreble > audioBass * 3.0` を大幅に満たす。
3. 無音区間の直後に急峻に立ち上がるビートパルスを入力すると、立ち上がりフレーム付近で `audioOnset` が明確なピーク（`>= 0.8`）を発火し、無音区間では `0.0` を維持する。
4. `1.0 + audioBass * 0.5 + audioOnset * 0.25` のような数式評価で実音声の帯域強弱と立ち上がりがフレーム数値列へ正確に反映される。
5. 不正チャンネル数・範囲外サンプルレート・非有限 PCM（`NaN` / `Inf`）・長さ不一致・過大フレーム数／サンプル数が安全拒否される。

### S5: 事前予算検証・`-0.0` ビット排除・完全決定論性・境界非汚染
1. `frame_count == 0` / 上限超過、キーフレーム上限超過、音声サンプル上限超過が `checked_mul` 事前検証を含めて `Err` で拒否される。
2. 全シナリオの全出力 `f64` が `is_finite()` かつ `to_bits() != (-0.0_f64).to_bits()` を満たす（`-0.0` を生み得る式 `-0.0`、`0.0 * -1.0` も `+0.0` 正規化）。
3. 同一数式＋同一キーフレーム＋同一音声波形の 2 回実行で全出力 `f64` のビット表現が完全一致する。
