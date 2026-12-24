# 利用者シナリオ: 可変テンポマップ・拍子変更・スウィング拍グリッド＆音ハメキューシートスタジオ

- 関連 Issue: #1331
- 対象画面: タイムラインワークスペース「マーカー・拍パネル」末尾「可変テンポ・拍子グリッドスタジオ」
- 今回のスコープと境界（本 PR は `Closes #1331` で解決確定させる）:
  - **本 PR の責務**: 6 種楽曲展開見本、可変テンポマップ（瞬間切替 `step` および閉形式対数積分による連続加速・減速 `ramp`、最大 32 ノード）、拍子変更マップ（`4/4`・`3/4`・`6/8`・`5/4`・`7/8`・`2/4`、最大 16 点）、分割グリッド（`1/1`・`1/2`・`1/4`・`1/8`・`1/16`・`1/8T`）、スウィング量（`50%〜75%`）、開始オフセット（`-5000..5000 ms`）、総尺（`1..600 秒`）、フレームレート（`23.976` / `24` / `25` / `29.97` / `30` / `50` / `59.94` / `60` fps）、小節・拍・ティック（480 PPQ）↔ 絶対拍 ↔ 実時刻 `MM:SS.mmm` / フレーム番号の双方向変換、任意プローブ時刻の最寄り拍スナップ誤差 `snapDeltaMs`・最寄り小節拍表示、リアルタイム SVG テンポ変化曲線＆小節拍ルーラー図、指標カード（総小節数・総拍点数・平均/最小/最大 BPM・スナップ誤差）、4 形式書き出し（JSON / CSV 音ハメキューシート / Markdown キュー表 / SVG テンポ曲線図）、厳格 JSON 検証・確認モーダル付き再読込、`FileReader` 安全制御、50 段 Undo/Redo、スコープ分離永続化（`scopeKey`）、未ハイドレート保護、3 点ロールバック、トップレベル破損読取専用保護＋スコープ単位隔離（`__quarantined`）＋UI 明示解除、折りたたみ状態での破損・隔離 `role="alert"` バナーおよび解除確認モーダルの可視性維持、単一 `role="alert"` 排他制御、LIFO Escape 制御、テーマ規約、3 解像度（ダーク／ライト）対応。
  - **ZERO-RUST 境界と前提明示**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。フロントエンド完結の純粋音楽時間計算エンジンとローカル保存・書き出しによる設計スタジオである。
  - **既存契約の非退行**: `MarkersBeatPanel.tsx` への変更は末尾への初期折りたたみ統合（最小配線 2〜8 行、`disabled` 伝播含む）のみとし、既存の `MarkersBeatPanel` 関連シナリオ（`markers-batch-ops-662` / `timeline-markers-beat` / `timeline-edit-panels-qa-874`）および初期折りたたみ時 `localStorage.setItem` 0 回契約（破損・隔離データ存在時含む）を一切破壊しない。なお、上部既存の固定 BPM グリッド（`BPM 30..300`, `2/4・3/4・4/4・6/8`, `offsetMs` 上限なし）とは**独立した状態であり自動同期しない**。また、親の `MarkersBeatPanel` の `handlePanelKeyDown` が捕捉する `m`/`M` および `Escape` がスタジオ操作やモーダル `Escape` と誤競合しないよう、スタジオ内での該当キー処理時は `stopPropagation()` で隔離する（修飾キー `Ctrl/Meta/Alt` 併用時は非遮断）。親 `MultiTrackTimeline.tsx` からの `scopeKey` 明示受け渡しは本 PR の 6 ファイル境界外のため、既定スコープ `"__default__"` で動作しつつ、任意の `scopeKey` 受け渡しによる完全分離をパネル統合・ストア経由で検証する。
  - **ボーイスカウト整理の結論**: 不要。既存 `MarkersBeatPanel.tsx` の公開契約・振る舞い・テストに手を入れず、末尾への最小配線のみで統合できるため構造整理は行わない（`MarkersBeatPanel.tsx` の長大化自体は本丸目的と独立した既存負債のため別切り出し候補として記録）。

## 用語・数値定義（閉形式数学契約）

- **テンポノード（`TempoNode`）**: `{ id, beatPosition, bpm, transition, label, locked }`
  - `beatPosition`: `0..2048`（有限値）。先頭ノードは必ず `beatPosition === 0`。厳密単調昇順（重複・逆転拒否）。
  - `bpm`: `40..240`（有限値）。
  - `transition`: `"step"`（次のノードまで一定 BPM で瞬間切替）または `"ramp"`（次のノードの `bpm` まで拍位置に関して線形補間 `bpm(u) = bpm0 + k * u`, `k = (bpm1 - bpm0) / Δb`）。末尾ノード以降の区間は末尾の `bpm` を一定維持。
  - 上限 32 ノード。`locked === true` のノードは削除・位置/BPM/種別変更を拒否（ロック解除後に編集可能）。`beatPosition === 0` の先頭ノードは削除・拍位置移動を拒否。
- **厳密閉形式 `beatToTimeSec` / `timeSecToBeat` 双方向変換**:
  - 開始オフセット: `offsetSec = offsetMs / 1000`（`-5..5` 秒）。拍 `0` の実時刻は `offsetSec`。
  - `step` 区間（または `ramp` で `bpm1 === bpm0` / `|bpm1 - bpm0| < 1e-12` の極限）:
    - 順変換: `Δt = Δb * 60 / bpm0`
    - 逆変換: `Δb = Δt * bpm0 / 60`
  - `ramp` 区間（`bpm1 !== bpm0`、`d = bpm1 - bpm0`、`k = d / Δb`）:
    - 順変換（閉形式対数積分＋桁落ち回避）: `u = d / bpm0` とし、`|u| < 1e-12` のときは `Δt = Δb * 60 / bpm0`、それ以外は `Math.log1p` を用いた `Δt = 60 * Δb * Math.log1p(u) / d`
    - 逆変換（厳密逆関数＋桁落ち回避）: `x = k * t / 60` とし、`|x| < 1e-12` のときは `u = t * bpm0 / 60`、それ以外は `Math.expm1` を用いた `u = (bpm0 / k) * Math.expm1(x)`
    - 数値積分ドリフトゼロとし、微小差（例: `bpm1 - bpm0 = 1e-10`）を含む有効拍範囲全体（`0..2048`）で双方向往復誤差 **`|beat - timeSecToBeat(beatToTimeSec(beat))| < 1e-9` 拍** および **`|time - beatToTimeSec(timeSecToBeat(time))| < 1e-9` 秒** を保証する。範囲外（`beat < 0` または `beat > 2048`）の直接指定は UI / 変換 API で拒否またはクランプし明示通知する。
  - **プリロール・オフセット域の扱い**: `0 <= timeSec <= durationSec` に入る拍点のみをルーラー・キューシート・総拍点数へ含める（`offsetMs < 0` で `timeSec < 0` となる拍点は除外）。`offsetMs > 0` のとき `0 <= probeTimeSec < offsetSec` のプローブ時刻はプリロール域として拍 `0`（`bar 1:1:000`）へスナップし、符号付き誤差 `snapDeltaMs = (probeTimeSec - offsetSec) * 1000`（負値）を返す。
- **拍子変更ノード（`TimeSignatureNode`）**: `{ id, barNumber, numerator, denominator, locked }`
  - `barNumber`: `1..512` の整数。先頭ノードは必ず `barNumber === 1`。厳密単調昇順（重複・逆転拒否）。`durationSec` を超える位置の拍子ノードもマップ上は有効に保持・編集・書出でき、ルーラー生成範囲（`0..durationSec`）外なら描画・キューシートには現れない。
  - `numerator`: `2 | 3 | 4 | 5 | 6 | 7`、`denominator`: `4 | 8`。
  - 1 小節あたりの四分音符拍数: `beatsPerBar = numerator * (4 / denominator)`（例: `4/4` → `4` 拍、`3/4` → `3` 拍、`6/8` → `3` 拍、`7/8` → `3.5` 拍）。
  - 1 拍あたりのサブビート長と `tick` 範囲（480 PPQ 基準）: `denominator === 4` なら 1 四分音符（`tick: 0..479`）、`denominator === 8` なら 1 八分音符（`tick: 0..239`）。1 小節あたりの総ティック数は常に `beatsPerBar * 480`。
  - 上限 16 ノード。`barNumber === 1` の先頭ノードは削除・小節番号移動を拒否。`locked === true` は削除・編集拒否。
  - **双方向変換＆FPS 定義**: 小節・拍・ティック（`bar`, `beat`, `tick`）↔ 絶対拍（`beatPosition`）↔ 実時刻（秒 / `MM:SS.mmm`）↔ NDF 通算フレーム番号（`Math.round(timeSec * rationalFps)` / `timeSec = frame / rationalFps`）。`23.976` = `24000/1001`、`29.97` = `30000/1001`、`59.94` = `60000/1001`、他は厳密整数値を用い、`timeSec → frame → timeSec` 量子化許容誤差を **`<= 0.5 / rationalFps` 秒** とする。
- **分割グリッド＆スウィング**:
  - `subdivision`: `"1/1" | "1/2" | "1/4" | "1/8" | "1/16" | "1/8T"`（四分音符換算ステップ: `4`, `2`, `1`, `0.5`, `0.25`, `1/3`）。
  - `swingPct`: `50..75`（有限値）。**位相は小節先頭（ダウンビート）ごとにリセット**し、変拍子（`7/8`・`3/4`・`5/4`）でも2小節目以降の頭が絶対にずれないようにする。ペア（2 細分拍）が小節内に収まる奇数番インデックス（0 始まり `1, 3, 5...` かつ `(idx + 1) * stepBeats <= beatsPerBar + 1e-9`）のみを `shift = (swingPct / 50 - 1) * stepBeats` だけオフビート方向へシフトする（`50%` で均等 `0`、`66.67%` 付近で 2:1 ハネ、`75%` で 3:1）。**`"1/8T"`（3連符）と `"1/1"`（全音符）ではスウィングを無効化（実効 `50%`、シフト `0`）**し、UI でもその旨を明示する。
  - **平均 BPM の定義**: 指標カードの平均 BPM は**時間加重実効 BPM**（`totalBeatsInWindow * 60 / effectiveDurationSec`、`effectiveDurationSec = Math.max(0.001, durationSec - Math.max(0, offsetSec))`）とし、最小／最大 BPM は有効区間内の全ノード・終端値から算出する。
  - 任意プローブ時刻 `probeTimeSec`（`0..durationSec`）に対し、全有効グリッド拍点から最寄り拍点・`snapDeltaMs = (probeTimeSec - nearestTimeSec) * 1000`・最寄り小節拍（`bar:beat:tick`）・NDF フレーム番号を算出する。
- **設定パラメータ上限**:
  - `offsetMs`: `-5000..5000`、`durationSec`: `1..600`、`fps`: `23.976 | 24 | 25 | 29.97 | 30 | 50 | 59.94 | 60`、`probeTimeSec`: `0..durationSec`。全数値は `Number.isFinite` ガード・範囲クランプ・`-0` 正規化を行い、`NaN`/`±Infinity` を一切漏洩させない。
  - ラベル文字列は `trim()` 前に制御文字（`0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`）および孤立サロゲートを拒否する。

## シナリオ 1: 6 種楽曲展開見本と閉形式テンポ曲線・拍子・スウィング・双方向変換

1. タイムラインワークスペースで「マーカー・拍」パネルを開き、末尾に初期折りたたみで配置された「可変テンポ・拍子グリッドスタジオ」を展開する。
   - **初期折りたたみ時は `localStorage.setItem` を 0 回**とする（破損・隔離データ存在時も含め、読取専用ハイドレートで自動修復・自動書込を行わない）。
   - 外側コンテナは `<div data-testid="tempo-beat-grid-panel">` ＋ `<button aria-expanded>` 構成とし（`<details>` の内側に閉じ込めない）、**折りたたみ状態でも破損・隔離 `role="alert"` バナーおよび解除確認モーダルが可視・操作可能**であること。ただし、折りたたみ時に本体専用の確認モーダル（JSON 読込確認等）は自動閉鎖され、`hasActiveModalEscapeHandler() === false` を保つ。
2. 6 種楽曲展開見本をワンクリックで切り替えられ、テンポ変化曲線 SVG・小節拍ルーラー・指標カード（総小節数・総拍点数・平均/最小/最大 BPM・スナップ誤差）・双方向変換結果が即座に更新される。手動調整後は見本表示が「カスタム」へ遷移する。
   - `pop_128_steady`: ポップ定番 128 BPM・4/4 一定（総拍数・最小/最大/平均 BPM すべて `128`）
   - `anime_op_halftime`: アニメOP 176 BPM → サビ前ハーフタイム 88 BPM（`step` 切替、最小 `88` / 最大 `176` / 時間加重平均 `88 < avg < 176`）
   - `waltz_accelerando`: ワルツ 3/4・110 → 144 BPM 連続加速（`ramp`、閉形式対数積分と単純線形平均 BPM 近似で有意な時刻差）
   - `lofi_swung_88`: ローファイ 88 BPM・4/4・`1/8` 分割・スウィング `62%`（小節内偶数拍のみ正方向シフト）
   - `edm_drop_ramp`: EDM ビルドアップ 124 → 140 BPM 連続加速（`ramp`）＆ドロップ 140 BPM 瞬間固定（`step`）
   - `odd_meter_7_8`: 変拍子 7/8 → 4/4 展開・132 BPM（2 小節目以降も小節頭位相ズレ `0`）
3. **非ゼロ定量契約（ハリボテ防止）**:
   - `step` 120 BPM（`offsetMs = 0`）で `beat = 4` → `timeSec = 2.0`（誤差 `< 1e-9`）、`timeSecToBeat(2.0) = 4.0`（誤差 `< 1e-9`）。
   - `ramp` 60 BPM → 120 BPM（`Δb = 4` 拍）→ 閉形式積分 `Δt = 60 * 4 * ln(2) / 60 = 4 * ln(2) ≈ 2.772588722239781` 秒（線形平均 90 BPM 近似 `2.6667` 秒とは有意に異なる）。逆変換 `timeSecToBeat(4 * ln(2)) = 4.0`（誤差 `< 1e-9`）。
   - `swingPct = 50%` では `1/8` の偶数拍オフセット `0`、`swingPct = 62%` では正方向へシフトし、総拍点時刻が `50%` 時と有意に相違する。
   - 拍子 `7/8` と `4/4` で 1 小節の拍長・総小節数が変化し、`bar:beat:tick` ↔ `timeSec` ↔ `frame` が一致する。
   - `offsetMs` を `+500` にすると全拍時刻が正確に `+0.5` 秒移動する。
   - プローブ時刻を移動すると最寄り拍スナップ誤差 `snapDeltaMs` と最寄り小節拍表示が即座に変化する。
4. 一時的な無効入力（空文字・`"-"`・`"NaN"`・`"Infinity"`・範囲外・制御文字含むラベル）は該当欄の `aria-invalid="true"` と単一 `role="alert"` で通知し、直前の正常値を維持する。正常値入力・`blur`・見本切替・Undo/Redo・読込確定・スコープ切替時には古い無効状態が残留しない。

## シナリオ 2: テンポノード＆拍子変更ノード編集・制約検証・双方向変換カード

1. テンポノード（最大 32 点）の追加・拍位置/BPM/遷移種別(`step`/`ramp`)/ラベル編集・ロック切替・削除を行える。
   - 33 点目の追加、重複/逆転/範囲外拍位置、BPM 範囲外（`< 40` / `> 240`）、制御文字・孤立サロゲート含むラベル、先頭（`beatPosition === 0`）ノードの削除・拍位置変更、ロック済みノードの編集・削除をすべて拒否する。
2. 拍子変更ノード（最大 16 点）の追加・小節番号/分子(`2|3|4|5|6|7`)/分母(`4|8`)編集・ロック切替・削除を行える。
   - 17 点目の追加、重複/逆転/範囲外小節番号、許可外拍子、先頭（`barNumber === 1`）ノードの削除・小節番号移動、ロック済みノードの編集・削除をすべて拒否する。
3. 小節拍（`bar`, `beat`, `tick`）入力→実時刻 `MM:SS.mmm`・絶対拍・フレーム番号算出、および実時刻/フレーム入力→小節拍・絶対拍算出の双方向変換カードが即座に同期する。
4. すべての正常編集は 50 段 Undo/Redo 対象となり、テンポ曲線 SVG・拍ルーラー・指標カードへ即時反映される。

## シナリオ 3: 50 段 Undo/Redo・スコープ分離永続化・汚染キー 6 種安全・3 点ロールバック・隔離と明示解除

1. 50 段のメモリ内 Undo/Redo を持ち、51 段目で最古履歴を押し出す。新規編集時に Redo を破棄する。同一値 no-op・バリデーション拒否・確認モーダル Cancel は履歴を消費しない。
2. `scopeKey`（省略・空文字は `"__default__"`）ごとに `localStorage` 内で状態・履歴・通知・ドラフト・確認モーダルを完全分離する。
   - 内部メモリは `Map`、直列化レコードは `Object.create(null)` ＋ `Object.hasOwn` を使用し、**汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`）** をエントリ配列形式で保存→再ハイドレート復元まで完全保証し、`Object.prototype` を汚染しない。
3. 未ハイドレート／SSR／`localStorage` ゲッターまたは `getItem` 例外（`SecurityError` 等）時は `if (!storage) return;` で早期復帰し、`hydrated = true` へ誤遷移しない。
4. **単一パック上限（1 MiB / 10,000 JSON AST nodes / depth 16）** と **合算ストレージ上限（4 MiB / 100,000 JSON AST nodes / depth 16）** を厳密分離し（※音楽ノード上限 32/16 とは別）、合算上限は読込時・書込前の両方で `__quarantined` を含めて検査する。
5. **トップレベル破損（`readOnlyCacheCorrupted`）** と **スコープ単位破損（`__quarantined`）** を分離する。
   - トップレベル破損時は元生バイトを破壊せず読取専用保護し、通常書込および**メモリ上の状態変更を伴う編集操作**をすべてブロック（読取専用明示通知）して「再読込で消える偽の成功」を防ぐ。
   - 個別スコープ破損時は対象スコープのみを無汚染 `__quarantined` に隔離し、健全な他スコープの読み書きを可能にしつつ他スコープ保存時も `__quarantined` を保持する。隔離中スコープへの編集操作・通常書込はすべてブロック（読取専用明示通知）する。
   - UI の「隔離／破損を解除」操作（確認モーダル経由）を実行したときのみ明示解除する。
   - **全永続化書込パスでの 3 点ロールバック**: 通常保存・JSON 読込確定・隔離解除・トップレベル破損解除のいずれでも、書込例外・容量不足・合算上限超過・読み戻し不一致時は **メモリ状態・Undo/Redo 履歴・ストレージ（保存前キーなし→`removeItem`／正当文字列→直前文字列復元／破損生データ→元生バイト保持）の 3 点** を完全ロールバックする。トップレベル破損解除失敗時は確認モーダルを安全に再発行して再試行できる。
6. 連続読取（React `<StrictMode>` 二重評価含む）でも**スタジオ内**単一 `role="alert"`（親 `markers-ops-status` とは独立）を維持し、`info` 通知時は `role="status"` へ排他切替する。

## シナリオ 4: 4 形式書き出し・厳格 JSON 読込・`FileReader` 安全制御・確認モーダル

1. **厳格 O(N) JSON スキャナ（`JSON.parse` 前）**:
   - UTF-8 `1,048,576` B 受理 / `1,048,577` B 拒否（BOM 除去前に検査）、depth `16` 受理 / `17` 拒否、nodes `10,000` 受理 / `10,001` 拒否。
   - オブジェクトキー内の短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）、制御文字 `0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`、孤立サロゲート（生・`\uXXXX`）、重複復号キー、汚染キー 6 種（部分エスケープ含む）、`__quarantined`（エスケープ含む）、オーバーフロー数値（`1e309` / `-1e309`）、先頭ゼロ数値、末尾カンマ、未知キーを全面拒否。
2. **確認モーダル（`WeakSet<ConfirmAction>` 単回実行＆LIFO Escape）**:
   - `Cancel` で完全不変・再オープン再確定正常・失敗ロールバック後トークン再発行回復再確定・別 `nativeEvent` 2 連打で単回実行かつ `setItemCalls === 1`。
   - モーダル表示中のみ `registerModalEscapeHandler` へ登録（2 重登録 LIFO、通常時・閉鎖時・スコープ切替時・アンマウント時 `hasActiveModalEscapeHandler() === false`、`window.addEventListener("keydown")` 禁止）。
   - 表示中に `disabled` 化・`scopeKey` 切替・本体閉鎖（隔離解除モーダルを除く）・アンマウント時はモーダルを閉鎖し保留アクションを破棄。
3. **`FileReader` 安全制御**:
   - 0B・上限超過検査**より前**に進行中 `abortActiveReader()` を実行。
   - UTF-8 `1,048,576` B 受理 / `1,048,577` B 拒否、0B・BOM のみ・非文字列・復号後 UTF-8 超過を拒否。
   - 競合・スコープ切替・閉鎖・`disabled` 化・アンマウントで `abort()`、自己 `abort` 無通知 vs 外部 `onabort` エラー分離、遅着無視、`value = ""` リセット。
4. **CSV / Markdown / SVG 書き出し＆`blob:` URL 3 点検証**:
   - CSV: 先頭単一 BOM、RFC 4180 エスケープ、不可視先頭空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / 混入 BOM・`\t`/`\r` 非スキップ）をまたぐ数式防御、セル内 `\uFEFF` 除去、純負数保持、単一パス正規表現（先頭 `https?://...` 保護＋`file://(?:localhost)?/...`・`/Users/`・`/home/`・`[A-Za-z]:[\\/]` 除去しつつ後続 `v1.0`/`1/2` 保持）。
   - Markdown: 先パス除去→HTML 文字参照復号（二重参照・C0/C1 数値参照 `&#0;`/`&#1;`・名前付き参照含む）＋不可視文字（`0x00ad`/`0x034f`/`0x1680`/`0x180e`/`0x202a..0x202f`/`0x205f`/`0x2061..0x2064`）除去を最大 8 回反復引き継ぎ（危険スキーム検出または上限未収束時は fail-closed 遮断）→単一パスエスケープ（内部マーカー非二重エスケープ）・改行無害化・非有限 `"—"`。
   - SVG: 全色を HEX 解決（`var(--...)` 残留ゼロ・外部参照ゼロ）、XML 5 文字エスケープ・制御文字除去・有限正数 `viewBox`。
   - `blob:` URL 3 点検証（全 4 形式、`typeof === "string"`・`startsWith("blob:")`・空白なし非空＋`new URL(url).protocol === "blob:"`）・`anchor` 取り外し含む `try/finally`・失敗時成功通知抑止・アンマウント回収。

## シナリオ 5: キーボード防御・テーマ規約・本物 DOM 検証・3 サイズ両テーマ確認

1. ボタン上の `Enter` / `" "` は IME（`isComposing` / `keyCode === 229`）・`repeat`・`altKey`・`ctrlKey`・`metaKey` で `e.preventDefault()` 抑止し、`Ctrl+S` / `Alt+1` / `Cmd+S` を遮断しない。`disabled`・`ev.currentTarget.disabled`・`lockedScope` 時ガード。親 `MarkersBeatPanel` から `disabled={true}` が渡された場合はスタジオ内全操作コントロールへ伝播する。`<StrictMode>` 純粋性（`setState` updater 内副作用ゼロ）。
2. テーマは `src/styles/theme.css` 定義済み CSS 変数のみ使用し、ハードコード色・`rgba(`・`10px` 未満・小数 px・`disabled:opacity-*`（`disabled:opacity-100` 含む）・`opacity-(30|40|45|50|60|70|80|95)`・`truncate`・`maxLength=`・`bg|border|text-(white|black)` ゼロ、`break-words`・`useId()` を使用。
3. 自動テストは `if (typeof document === "undefined") return;` を禁止し、ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` で全契約および既存 `MarkersBeatPanel` 3 テスト全通過・初期折りたたみ `localStorage.setItem` 0 回を実実行検証する。
4. 実 Chrome にてダーク／ライト双方の 3 サイズ（`1920×1080`・`1280×800`・`390×844`）展開状態で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認する。
