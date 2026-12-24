# プロシージャル・エクスプレッション数式評価器＆実音声 3 帯域エンベロープ・オンセット連動キーフレーム合成エンジン（Issue #1379）

## 利用者と目的

動画編集者やモーショングラフィックス・MV 制作者が、テロップやカメラ・図形の位置や拡大率を音楽の低音・中音・高音・ビート立ち上がりに合わせて自動連動させたり、自然な揺らぎ・反復ループ・滑らか補間・アニメ風コマ落としを数式指定で一括制御したりできるようにする。不正な数式や極端な音声入力による暴走・異常値混入を防ぎ、同一入力から常にビット単位で完全一致するフレーム数値列を決定論的に算出する。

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
| `MAX_EXPRESSION_DEPTH` | `32` | 括弧・単項・関数・二項・三項の最大再帰入れ子深さ（パース時・評価時ともに強制） |
| `MAX_EXPRESSION_FRAMES` | `36_000` | 一括評価および音声エンベロープ出力の最大フレーム数 |
| `MAX_EXPRESSION_KEYFRAMES` | `4_096` | ベースキーフレーム列の上限件数 |
| `MIN_EXPRESSION_FPS` / `MAX_EXPRESSION_FPS` | `1.0` / `240.0` | フレームレート範囲 |
| `MIN_AUDIO_SAMPLE_RATE` / `MAX_AUDIO_SAMPLE_RATE` | `8_000` / `192_000` | PCM 音声サンプリングレート範囲（Hz） |
| `MAX_AUDIO_SAMPLES` | `32_000_000` | インターリーブ済み PCM `f32` 最大サンプル数（約 128 MiB） |
| `MIN_ATTACK_MS` / `MAX_ATTACK_MS` | `0.5` / `500.0` | エンベロープ アタック時間範囲（ms） |
| `MIN_RELEASE_MS` / `MAX_RELEASE_MS` | `1.0` / `2000.0` | エンベロープ リリース時間範囲（ms） |
| `MAX_WIGGLE_OCTAVES` | `8` | `wiggle` の fBm オクターブ数上限 |
| `MAX_WIGGLE_SEED_ABS` | `9_007_199_254_740_992` (`2^53`) | `wiggle` の `seed` 正確整数絶対値上限（`i64` 飽和衝突防止） |
| `MAX_SMOOTH_SAMPLES` | `65` | `smooth` の移動平均サンプル点数上限 |
| `MAX_POSTERIZE_FPS` | `1000.0` | `posterizeTime` の目標 fps 上限 |

- 事前予算検証では確保前に `checked_mul` によるオーバーフロー検査を行い、上限超過・ゼロ件・非有限値・`NaN`・`±Infinity`・数値リテラル溢れ（`1e500` 等）をすべて `Err(TimelineError::InvalidSpec(_))` で安全拒否する。
- 全出力 `f64`（数式結果および `AudioReactiveFrame` の全 5 フィールド・統計値 `min_value` / `max_value`）は `v.is_finite() && v.to_bits() != (-0.0_f64).to_bits()` を満たす（`-0.0` は `+0.0` へ正規化）。

### 2. 数式言語仕様

- **文構造**:
  - 通常の単一式 `<expr>`、または先頭ディレクティブ付きの `<posterizeTime(const_fps)>; <expr>` の 2 形式のみ受理する。
  - セミコロンは最大 1 個までとし、空式・末尾空式・複数文・非定数 `target_fps`（変数や非定数関数呼び出しを含むもの）・本体式内の二重 `posterizeTime(...)` 指定はパース時に `Err` 拒否する。
- **演算子（優先順位順）**:
  - 括弧 `( ... )`、数値リテラル（有限値のみ）、文字列リテラル（`loopOut` のモード引数専用。他文脈 `"cycle" + 1` や `cond ? "cycle" : "pingpong"` 等はパース時 `Err`）、組込変数、関数呼び出し
  - 単項 `+`, `-`, `!`
  - 乗除剰余 `*`, `/`, `%`（ゼロ除算・ゼロ剰余・演算結果オーバーフロー `1e308 / 1e-10` 等は `Err`）
  - 加減 `+`, `-`（結果非有限時は `Err`）
  - 比較 `<`, `<=`, `>`, `>=`（真 `1.0` / 偽 `0.0`）
  - 等値 `==`, `!=`（真 `1.0` / 偽 `0.0`）
  - 論理積 `&&`（短絡評価、非ゼロが真、`1.0` / `0.0`。`0 && (1 / 0)` は安全に `0.0`）
  - 論理和 `||`（短絡評価、非ゼロが真、`1.0` / `0.0`。`1 || sqrt(-1)` は安全に `1.0`）
  - 三項条件 `cond ? a : b`（**右結合**・短絡評価。`1 ? 0 ? 2 : 3 : 4 == 3`、`x != 0 ? 1 / x : 0` が `x == 0` でも安全に `0.0`）
- **組込変数**:
  - `time`（秒、`frame / fps`、コマ落とし指定時は量子化時刻 `t_q`）
  - `frame`（0-based フレーム番号、コマ落とし指定時は量子化フレーム番号 `held_frame`）
  - `fps`、`duration`（秒）
  - `value`（ベースキーフレーム補間値、未指定時は `0.0`）
  - `pi`、`e`
  - 実音声連動変数: `audioLevel`, `audioBass`, `audioMid`, `audioTreble`, `audioOnset`（各 `[0.0, 1.0]`、音声未指定時は `0.0`）
- **ベースキーフレーム補間規則**:
  - `ExpressionKeyframe { time_sec, value, easing: EasingKind }` は既存の `resolve_segment_easing` と `EasingKind::apply` を再利用して補間する。
  - 入力は `time_sec` の昇順で**安定ソート**し、同一時刻が複数ある場合は後方（入力順で最後）の値を採用する。
  - `time_sec < 0.0` や非有限値・`value` 非有限値・件数 `> MAX_EXPRESSION_KEYFRAMES` は `Err` 拒否。
  - 0 件時は常に `0.0`、1 件時は常に `k0.value`、`t < t0` は `k0.value`、`t > tN` は `kN.value`（`loopOut` 未使用時）。
- **組込関数**（引数個数不一致はパース時 `Err`）:
  - 基本数学: `sin(x)`, `cos(x)`, `tan(x)`, `abs(x)`, `sqrt(x)`, `pow(a, b)`, `exp(x)`, `log(x)`（自然対数 `ln`）, `floor(x)`, `ceil(x)`, `round(x)`, `min(a, b)`, `max(a, b)`
    - `sqrt(x)` は `x < 0.0` を拒否、`log(x)` は `x <= 0.0` を拒否、`pow(-1, 0.5)` / `pow(0, -1)` / `exp(1000)` / `tan` 漸近線近傍等の非有限値は `Err` 拒否。
  - `clamp(x, lo, hi)`: `lo > hi` を拒否し `[lo, hi]` へクランプ。
  - `linear(t, tMin, tMax, v1, v2)`: `tMax <= tMin` を拒否し、`u = clamp((t - tMin) / (tMax - tMin), 0, 1)` により `v1 + (v2 - v1) * u` を返す。
  - `ease(t, tMin, tMax, v1, v2)`: `tMax <= tMin` を拒否し、`u = clamp((t - tMin) / (tMax - tMin), 0, 1)` に対する Hermite S 字補間 `s = 3u^2 - 2u^3` で `v1 + (v2 - v1) * s` を返す。
  - `wiggle(freq, amp, octaves, seed)`（2〜4 引数、`octaves` 省略時 `1`、`seed` 省略時 `0`）:
    - **純オフセット仕様**: 決定論的 1D コヒーレント・バリューノイズ（C² 連続 Quintic Hermite 補間 `6f^5 - 15f^4 + 10f^3`）と fBm オクターブ合成（各オクターブ重み `0.5^i` の総和で正規化）により、常に **`|result| <= amp`** に厳密収束するオフセット値を返す（利用者は `value + wiggle(...)` としてベース値へ加算する）。
    - `freq < 0.0` / `amp < 0.0` / `octaves` が `1..=8` の整数でない場合 / `seed` が `[-2^53, 2^53]` 内の有限整数でない場合は `Err` 拒否。
    - `freq == 0.0` または `amp == 0.0` では常に `0.0`。同一 `(freq, amp, octaves, seed, time)` でビット完全一致、異なる `seed` で異なる軌道、格子境界（例: `t = 0.999 -> 1.001`）を跨いでも滑らかな連続性を保証。
  - `loopOut(mode)`（0〜1 引数、省略時は `"cycle"`）:
    - `t < t0` は `first.value`、`t0 <= t <= tN` は通常のベースキーフレーム補間値。
    - 0 件時は `0.0`、1 件時は `k0.value`、全キー同値時刻（`tN == t0`）時はゼロ除算せず `last.value`。
    - `t > tN` かつ `span = tN - t0 > 0`:
      - `"cycle"`: `rem = (t - t0).rem_euclid(span)` として `t0 + rem` で評価（厳密境界 `t = t0 + k * span` では `rem = 0` → `first.value`）。
      - `"pingpong"`: `phase = (t - t0).rem_euclid(2.0 * span)` として `phase <= span` なら `t0 + phase`、超過時は `tN - (phase - span)` で評価（`t = t0 + span` → `last.value`、`t = t0 + 2 * span` → `first.value`）。
      - `"offset"`: `elapsed = t - t0`, `cycles = (elapsed / span).floor()`, `rem = elapsed - cycles * span` として `eval(t0 + rem) + cycles * (last.value - first.value)`（`t = t0 + span` でも `first.value + (last.value - first.value) = last.value` となり連続）。
      - `"continue"`: 最終非ゼロ長区間 `[prev, last]` の右端点近傍差分 `eps = ((last.time_sec - prev.time_sec) * 1e-4).min(1e-4).max(1e-9)` から到達傾き `m = (eval(tN) - eval(tN - eps)) / eps` を求め、`last.value + m * (t - tN)` を返す（線形区間は厳密な区間傾き、イージング区間は到達速度を保存）。
    - 未知のモード文字列はパース時 `Err` 拒否。
  - `posterizeTime(target_fps)`（1 引数）:
    - `target_fps <= 0.0` / `> 1000.0` / 非有限値を `Err` 拒否。
    - 先頭文形式 `posterizeTime(const_fps); <式>` では評価時刻を `t_q = ((time * target_fps + 1e-9).floor() / target_fps).clamp(0.0, duration)` に量子化し、量子化フレーム番号 `held_frame = ((t_q * fps + 1e-9).floor() as usize).min(frame_count - 1)` を用いて `time = t_q` / `frame = held_frame as f64` / `value` / 実音声連動変数をすべて保持時刻で評価する（24 fps → 10 fps 等の非整数比でも一意に決定）。
    - 単独式 `posterizeTime(target_fps)` は量子化時刻 `t_q`（秒）をそのまま返す。
  - `smooth(width_sec, samples)`（1〜2 引数、`samples` 省略時は `5`）:
    - `width_sec < 0.0` / `samples` が `1..=65` の整数でない場合は `Err` 拒否。
    - `width_sec == 0.0` または `samples == 1` のときは現在時刻の `value` を返す。
    - `samples >= 2` のときは `[time - width_sec / 2, time + width_sec / 2]` 上の等間隔 `samples` 点（`ti = (time - width_sec / 2) + width_sec * i / (samples - 1)`）でベースキーフレーム曲線を評価（区間外は端点クランプ）した算術平均を返す。

### 3. 実音声 3 帯域エンベロープ＆ビートオンセット抽出（`analyze_audio_reactive_envelopes`）

- モノラル／ステレオ（`channels` は `1` または `2`）インターリーブ PCM `f32`（全サンプル有限値、`samples.len() % channels == 0`）をモノラル平均化 `(L + R) * 0.5`。
- `sample_rate` は `8_000..=192_000` Hz（`8_000 Hz` 時の Nyquist `4_000 Hz` に対し高域カットオフ `2_000 Hz` は `0.25 * sr < 0.45 * sr` で常に安定）。
- 任意指定の `attack_ms`（既定 `8.0`、範囲 `0.5..=500.0`）および `release_ms`（既定 `80.0`、範囲 `1.0..=2000.0`）は非有限・範囲外を `Err` 拒否。
- 2 次 RBJ バイカッド Butterworth フィルタ（`Q = 1 / sqrt(2)`）を 2 段縦続（4 次 Linkwitz-Riley、`-24 dB/oct`）で構成し、以下に分離:
  - **Low（Bass `< 250 Hz`）**: LPF 250 Hz × 2 段
  - **Mid（`250..2000 Hz`）**: HPF 250 Hz × 2 段 → LPF 2000 Hz × 2 段
  - **High（Treble `> 2000 Hz`）**: HPF 2000 Hz × 2 段
- フレーム `f` ごとの対応サンプル区間 `[floor(f * sr / fps), floor((f + 1) * sr / fps))` から全帯域・Low・Mid・High の生 RMS を算出。
  - **音声長不一致**: 音声が `frame_count / fps` より短い場合、末尾フレームはゼロ埋め（`RMS = 0.0`、リリース平滑化で自然に減衰）。長い場合、余剰末尾サンプルは切り詰めて無視する。
- アタック／リリース指数平滑化を各帯域へ適用後、**共通ピーク基準**（`max(max_level, max_bass, max_mid, max_treble)`、無音しきい値 `1e-6` 以下は全指標 `0.0`）で `[0.0, 1.0]` へ正規化する。
- **`audioOnset`**: 各フレーム（フレーム 0 の `prev_rms = 0.0`）の全帯域＋3 帯域生 RMS の**正方向差分のみ**（`max(0.0, rms[f] - rms[f - 1])`）の重み付き和を算出し、ピーク基準（無音しきい値 `1e-6` 以下は `0.0`）で `[0.0, 1.0]` へ正規化する。負方向差分（立ち下がり）は `0.0` に抑える。

## シナリオ一覧

### S1: 安全サンドボックス数式評価・演算子・短絡評価・数学関数・エラー拒否
1. 四則演算・剰余・単項・比較・`&&` 短絡（`0 && (1 / 0) == 0`）・`||` 短絡（`1 || sqrt(-1) == 1`）・三項短絡（`x != 0 ? 1 / x : 0` が `x == 0` で `0`）・三項右結合（`1 ? 0 ? 2 : 3 : 4 == 3`）・基本数学関数（`log` は自然対数）が期待値と厳密一致する。
2. `clamp`・`linear`・`ease`（`u = 0.25` で `0.15625`、`u = 0.5` で `0.5`、端点クランプ）が厳密一致する。
3. 不正構文・数値リテラル溢れ（`1e500`）・未知識別子／関数・引数個数不一致・`loopOut` 以外の文字列リテラル（`"cycle" + 1`, `1 ? "cycle" : "pingpong"`）・複数文／空式／非定数 `posterizeTime` ディレクティブ・二重 `posterizeTime`・文字数超過・トークン超過・ノード超過・入れ子深さ `> 32`・ゼロ除算・ゼロ剰余・`sqrt(-1)`・`log(0)`・`pow(-1, 0.5)`・`pow(0, -1)`・`exp(1000)`・`1e308 / 1e-10` がすべて安全に `Err` で拒否される。

### S2: `wiggle` 決定論的揺らぎ・振幅利用・周波数／オクターブ差・連続性・シード境界
1. 全フレームで `|wiggle| <= amp` を満たしつつ、マルチ秒スイープで正負双方が出現し最大絶対値が `>= 0.3 * amp` を満たす（微小定数・ゼロ返却の偽陽性防止）。
2. 同一入力 2 回実行で全出力ビット完全一致、異なる `seed` で異なる軌道となる。
3. 高周波数ほど隣接差分総和が大きくなり、`octaves = 1` と `octaves = 4` で明確な波形差が出る。
4. 格子境界（`t = 0.999 -> 1.001`）を跨いでも滑らかに連続し、`freq == 0` または `amp == 0` では全フレーム `0.0`、`seed` が `±(2^53 + 1)` や非整数なら `Err` 拒否。
5. `value + wiggle(...)` によりベースキーフレーム値を中心として `±amp` 内に収まる。

### S3: `loopOut` 4 モード・`posterizeTime` コマ打ち・`smooth` 平滑化
1. `loopOut` は `t < t0` で `first.value`、`t0 <= t <= tN` で通常補間（`EasingKind` 準拠）、0/1 件・`tN == t0`（ゼロ除算なし）・未ソート安定化・重複時刻（後方優先）を正しく処理する。
2. 整数倍境界（`t = t0 + k * span`）を含めて `"cycle"` 循環・`"pingpong"` 往復・`"offset"` 累積加算・`"continue"` 到達傾き線形継続（線形区間・イージング区間双方）を定量検証する。
3. `posterizeTime(12); ...`（24 fps 2 コマ打ち）と `posterizeTime(8); ...`（24 fps 3 コマ打ち）および非整数比 `posterizeTime(10); ...`（24 fps）で同一ステップ一致と**隣接ステップ間の変化**（`v[0] == v[1] && v[0] != v[2]`）、音声変数の保持フレーム一致、単独式 `posterizeTime(12)` の階段出力を検証する。
4. `smooth(width_sec, samples)` でウィンドウ外の元値一致、段差上の厳密平均値（例: 5 点中 3 点が `1.0`・2 点が `0.0` で厳密 `0.6`）、区間外端点クランプ、定数保持を検証する。
5. 未知の `loopOut` モード、`posterizeTime(0)` / `(-1)` / `(1001)`、`smooth(-1, 5)` / `(0.2, 0)` / `(0.2, 66)` / `(0.2, 2.5)` が安全拒否される。

### S4: 実音声 3 帯域分離・8 kHz 安定性・ステレオ処理・オンセット立ち上がり・数式連動
1. 無音 PCM 入力で全フレームの `audioLevel`, `audioBass`, `audioMid`, `audioTreble`, `audioOnset` がすべて厳密に `0.0`。
2. **3 帯域すべての相互分離と絶対ピーク検証**（48 kHz 定常区間）:
   - `100 Hz` 純音パルス: `audioLevel >= 0.7`, `audioBass >= 0.7`, `audioBass > audioMid * 3.0`, `audioBass > audioTreble * 3.0`。
   - `900 Hz` 純音パルス: `audioLevel >= 0.7`, `audioMid >= 0.7`, `audioMid > audioBass * 3.0`, `audioMid > audioTreble * 3.0`。
   - `4000 Hz` 純音パルス: `audioLevel >= 0.7`, `audioTreble >= 0.7`, `audioTreble > audioBass * 3.0`, `audioTreble > audioMid * 3.0`。
3. **ステレオ検証**: 右チャンネル単独（`L = 0, R = s`）で正常反応し、逆相ステレオ（`L = +s, R = -s`）では全 5 指標が `0.0` に打ち消される。
4. **低サンプルレート `8_000 Hz`**: `100 Hz`（低域）および `3_000 Hz`（Nyquist `4_000 Hz` 未満の高域）で帯域分離と数値安定性を確認する。
5. **音声長不一致**: 短い音声では末尾フレームがゼロ埋め減衰し、長い音声では余剰末尾が切り詰められる。
6. **`audioOnset` 厳密検証**: 無音後の急峻ビート立ち上がりで `audioOnset >= 0.8` がピーク発火し、無音区間および立ち下がり（負差分）区間では `0.0`、定常継続区間では `< 0.15` に減衰する。
7. `1.0 + audioBass * 0.5 + audioOnset * 0.25` のような数式評価で実音声の帯域強弱と立ち上がりがフレーム数値列へ正確に反映される。
8. 不正チャンネル数・範囲外サンプルレート・不正 `attack_ms` / `release_ms`・非有限 PCM（`NaN` / `Inf`）・長さ不一致・過大フレーム数／サンプル数が安全拒否される。

### S5: 事前予算検証・`-0.0` ビット排除・完全決定論性
1. `frame_count == 0` / 上限超過、キーフレーム上限超過、音声サンプル上限超過、および `usize::MAX` 近傍の `checked_mul` オーバーフロー境界が巨大メモリ確保なしで即 `Err` 拒否され、上限ちょうど（バイト数・深さ・フレーム数など）は正常受理される。
2. `ceil(-0.5)` / `round(-0.4)` / `0.0 / -1.0` / `(-0.0) % 1.0` / `-0.0` / `0.0 * -1.0` を含む数式結果および `AudioReactiveFrame` の全 5 フィールドすべてが `is_finite() && to_bits() != (-0.0_f64).to_bits()` を満たす。
3. 同一数式＋同一キーフレーム＋同一音声波形の 2 回実行で、数式出力値・統計値・全フレーム `AudioReactiveFrame` 全 5 フィールドのビット表現（`.to_bits()`）が完全一致する。
