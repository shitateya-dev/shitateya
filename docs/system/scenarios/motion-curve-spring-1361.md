# 利用者シナリオ: 物理スプリング＆バウンス・Cubic Bézier 値／速度グラフエディタ＆アニメコマ打ちフレームベイク書き出しスタジオ

- 関連 Issue: #1361
- 対象画面: タイムラインワークスペース「スピードランプ / リタイム」パネル末尾「モーション曲線・物理バネ・コマ打ちスタジオ」
- 今回のスコープと境界（本 PR は `Closes #1361` で解決確定させる）:
  - **本 PR の責務**:
    - 4 種モーション方式（`cubic_bezier` / `spring_physics` / `elastic_bounce` / `stepped_koma`）の純粋物理・曲線・フレームベイク計算エンジン。
    - 6 種プロ演出見本（`ae_easy_ease` / `snappy_ui_spring` / `bouncy_pop_overshoot` / `heavy_cinema_decel` / `anime_koma_2s_hold` / `unstable_oscillation_warn`）。
    - リアルタイム SVG グラフ 2 種（① 値グラフ $x(t)$：目標 `1.0` 基準線・整定帯 `±0.5%`・オーバーシュート上限線・ベイクフレーム点・ベジェハンドル、② 速度グラフ $v(t)$：ピーク速度マーカー・ゼロ交差線・加減速プロファイル）。
    - 指標カード（オーバーシュート率 `overshootPct`、整定時間 `settlingTimeSec`、ピーク速度 `peakSpeed`、実効減衰比 $\zeta$［バネ時］、ユニーク段数・変化フレーム数、収束判定 `ok` / `warn` / `fail`）。
    - 4 形式書き出し（JSON / CSV フレーム数値表 / Markdown モーション仕様書 / SVG グラフ図）および厳格 JSON スキャナ・確認モーダル付き再読込、`FileReader` 安全制御、`blob:` 3 点検証。
    - `projectId` / `clipId` スコープ可逆分離 `localStorage` 永続化、`useSyncExternalStore`、50 段 Undo/Redo、未保存作品の既定バケット非汚染、`Map`＋`Object.create(null)`＋`Object.hasOwn`、汚染キー 6 種安全、4 MiB 合算上限、未ハイドレート保護、通常/隔離キー分離（`hydrateFromStorage` で隔離キーも非破壊復元・解除時クリア・リロード往復維持）、全書込経路＋`clearTopLevelCorruption()` サイレントリードバック不一致を含む完全 3 点ロールバック（`lastError = prevLastError` 無条件復元＋`prevRawCache` 復元）。
    - 初期折りたたみ（折りたたみ時 `localStorage.setItem` 0 回）・隔離/破損バナー＆解除確認モーダル常時可視（親 `disabled={true}` 時も表示維持＆ボタンのみ無効）、単一 `role="alert"` 排他＋`role="status"`、確認モーダル同一バッチ 2 連打防止（`WeakSet`／閉鎖までロック保持）・LIFO Escape・`window.addEventListener("keydown")` ゼロ、ボタン両側ガード＆IME/repeat/修飾キー非遮断（`blockedKeyTargetRef`＋`consumeBlockedKeyClick`）、テーマ規約遵守、3 解像度（ダーク／ライト）対応。
  - **ZERO-RUST 境界と前提明示**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。フロントエンド完結の純粋物理・モーション曲線・フレームベイク設計スタジオである。
  - **既存契約の非退行**: `SpeedRampPanel.tsx` への変更は末尾への初期折りたたみ統合（最小配線数行、`projectId` / `clipId` / `disabled` 伝播）のみとし、既存の `SpeedRampPanel` 関連テスト（`speed-ramp-presets-1004` / `speed-ramp-retime` / `speed-ramp-wire` / `speedramp-spatial-qa-1189` / `optical-flow-retime-ui-1292` / `ux-v22-polish-635`）を完全非破壊に保つ。なお、上部既存のクリップ速度カーブ・リタイム設定（`SpeedRampConfig`）とは**独立したローカル設計状態であり自動同期しない**。`ux-v22-polish-635` 契約に合わせ、無効化されるすべての `<button>` / `<input>` / `<select>` に `disabled:opacity-100` および `disabled:bg-[var(--select-bg-disabled)]` 等の明示トークンを付与する。
  - **ボーイスカウト整理の結論**: 不要。既存 `SpeedRampPanel.tsx` の公開契約・振る舞い・既存テストへ手を入れず、末尾への最小配線のみで統合できるため構造整理は行わない（`SpeedRampPanel.tsx` 自体の長大化は本丸目的と独立した既存負債のため別切り出し候補として記録）。

## 用語・数値定義（閉形式数学・フレームベイク契約）

- **共通出力パラメータ**:
  - `mode`: `"cubic_bezier" | "spring_physics" | "elastic_bounce" | "stepped_koma"`
  - `durationSec`: `0.1..5.0`（有限値、既定 `1.0`）
  - `fps`: `24 | 30 | 60`（既定 `24`）
  - `komaStep`: `1 | 2 | 3 | 4`（1=フルコマ、2=2コマ打ち、3=3コマ打ち、4=4コマ打ち、既定 `1`）
  - `label`: 最大 48 文字。`trim()` 前に制御文字（`0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`）および孤立サロゲートを拒否する。
  - 全数値は `Number.isFinite` ガード・厳格範囲検証（範囲外・`NaN`・`±Infinity`・全角不正文字・長音記号を拒否）・`-0` 正規化を行う。
- **`cubic_bezier`（ニュートン法＋二分法フォールバック）**:
  - 制御点 `x1, x2 ∈ [0, 1]`、`y1, y2 ∈ [-1.5, 2.5]`（オーバーシュート／アンティシペーション対応）。
  - $x(u) = 3(1-u)^2 u x_1 + 3(1-u) u^2 x_2 + u^3 = t$ をニュートン法＋二分法フォールバックで誤差 $|x(u) - t| < 10^{-7}$ で厳密求解する（端点 $t \le 0 \Rightarrow u=0$, $t \ge 1 \Rightarrow u=1$）。
  - 値 $y(t) = y(u)$、解析導関数速度 $v(t) = \frac{dy/du}{dx/du} \cdot \frac{1}{\text{durationSec}}$（$|dx/du| < 10^{-7}$ の垂直接線時は安全クランプし非有限値を漏洩させない）。
- **`spring_physics`（減衰調和振動子 3 領域解析閉形式解）**:
  - 運動方程式 $m\ddot{x} + c\dot{x} + k(x - 1) = 0$、初期条件 $x(0) = 0$, $\dot{x}(0) = v_0$。
  - 剛性 `stiffness` $k \in [10, 2000]$、減衰 `damping` $c \in [1, 200]$、質量 `mass` $m \in [0.1, 10]$、初速度 `initialVelocity` $v_0 \in [-20, 20]$。
  - 固有角振動数 $\omega_n = \sqrt{k / m}$、減衰比 $\zeta = c / (2\sqrt{km})$、初期偏差 $x_0 = -1$。
  - **不足減衰（$\zeta < 1 - 10^{-6}$）**: $\omega_d = \omega_n \sqrt{1 - \zeta^2}$, $B = (v_0 + \zeta\omega_n x_0) / \omega_d$ として
    $x(t) = 1 + e^{-\zeta\omega_n t}(x_0 \cos(\omega_d t) + B \sin(\omega_d t))$ および解析微分 $\dot{x}(t)$。
  - **臨界減衰（$|\zeta - 1| \le 10^{-6}$）**: $B = v_0 + \omega_n x_0$ として
    $x(t) = 1 + e^{-\omega_n t}(x_0 + B t)$ および解析微分 $\dot{x}(t)$。
  - **過減衰（$\zeta > 1 + 10^{-6}$）**: $s = \sqrt{\zeta^2 - 1}$, $r_1 = -\omega_n(\zeta - s)$, $r_2 = -\omega_n(\zeta + s)$ として
    $C_1 = (v_0 - r_2 x_0)/(r_1 - r_2)$, $C_2 = x_0 - C_1$, $x(t) = 1 + C_1 e^{r_1 t} + C_2 e^{r_2 t}$ および解析微分 $\dot{x}(t)$。
  - 3 領域の境界（$\zeta = 1 \pm 10^{-6}$）で値・速度ともに連続とする。
  - **単調性契約**: $v_0 = 0$・同一 $(k, m)$ で `damping` を増やすほど `overshootPct` が単調非増加（不足減衰域では厳密減少）、$\zeta \ge 1$ では `overshootPct === 0%`。
- **`elastic_bounce`（解析放物線バウンド曲線）**:
  - 重力反発係数 `restitution` $e \in [0.1, 0.92]$、バウンド回数 `bounceCount` $N \in [1, 8]$（整数）。
  - 落下と減衰放物線バウンド（各区間幅が $e$ 比例で減衰）の解析閉形式解から値 $x(t) \in [0, 1.2]$ 付近と速度 $v(t)$ を連続算出する。
- **`stepped_koma` および全方式へのアニメ コマ打ち量子化**:
  - 各フレーム $f = 0, 1, \dots, N$（$N = \max(1, \mathrm{round}(\mathrm{durationSec} \times \mathrm{fps}))$）をベイクし、`heldFrame = Math.floor(f / komaStep) * komaStep` の値で量子化保持する（`mode === "stepped_koma"` では `komaStep` に加え `komaStep === 1` でも明示的なステップ保持として `Math.max(2, komaStep)` ではなく指定 `komaStep` による厳密フレームホールド、または `cubic_bezier` 等で `komaStep > 1` 指定時も同じ量子化則を適用）。
  - 隣接フレーム値が階段状に保持されること、ユニーク段数 `uniqueStepCount`・変化フレーム数 `changedFrameCount` を算出する。
  - 例：`durationSec = 1.0`, `fps = 24`（25 フレーム `f = 0..24`）で `komaStep = 2` のとき、奇数フレーム `f = 2k+1` は直前偶数フレーム `f = 2k` と完全同値になる（`f = 0 === f = 1`, `f = 2 === f = 3`, ...）。`komaStep = 3` のとき 3 フレームごとに値が同値保持される。
- **指標・収束判定**:
  - `overshootPct = max(0, (maxValue - 1) * 100)`（全連続サンプルおよびフレームサンプルの最大値から算出）
  - `settlingTimeSec`: 初めてその時刻以降すべてのサンプルで $|x(t) - 1| \le 0.005$ を満たす時刻（未収束なら `null`）
  - `peakSpeed`: $\max |v(t)|$（単位: 値/秒）
  - `convergenceStatus`:
    - `fail`: `settlingTimeSec === null` かつ末尾振幅 $> 0.05$（または `spring_physics` で $\zeta < 0.15$ かつ未収束）
    - `warn`: `settlingTimeSec === null` かつ末尾振幅 $\le 0.05$、または `overshootPct > 35`
    - `ok`: 上記以外（`durationSec` 内に `±0.5%` 帯へ収束済み）
- **6 種プロ演出見本**:
  1. `ae_easy_ease`: 標準イージーイーズ（`cubic_bezier`, `0.33, 0, 0.67, 1`, `fps=24`, `komaStep=1`, `durationSec=1.0`）
  2. `snappy_ui_spring`: 俊敏スプリング（`spring_physics`, $\zeta \approx 0.65$, 例: `k=320, m=1.0, c=23.25`, `durationSec=1.0`）
  3. `bouncy_pop_overshoot`: 弾むオーバーシュート（`spring_physics`, $\zeta \approx 0.35$, 例: `k=280, m=1.0, c=11.7`, `durationSec=1.5`）
  4. `heavy_cinema_decel`: シネマ重厚減速（`cubic_bezier`, `0.16, 1, 0.3, 1`, `durationSec=1.5`, `fps=24`）
  5. `anime_koma_2s_hold`: 24fps・2 コマ打ちアニメ動き（`stepped_koma` または `cubic_bezier` + `komaStep=2`, `fps=24`, `durationSec=1.0`）
  6. `unstable_oscillation_warn`: 過振動・未収束警告テスト（`spring_physics`, `k=600, m=1.0, c=2.0`, `durationSec=1.0` → $\zeta \approx 0.041$, `settlingTimeSec === null`, `convergenceStatus === "fail"` または `"warn"`）

## シナリオ S1: 4 種モーション方式と 6 種見本・厳密物理計算・SVG 連動

1. タイムラインワークスペース「スピードランプ / リタイム」パネル末尾に初期折りたたみで配置された「モーション曲線・物理バネ・コマ打ちスタジオ」を開く。
   - **初期折りたたみ時は `localStorage.setItem` を 0 回**とする（破損・隔離データ存在時も含む）。
   - 外側コンテナは `<div data-testid="motion-curve-spring-panel">` ＋ `<button aria-expanded>` 構成とし、**折りたたみ状態でも破損・隔離 `role="alert"` バナーおよび解除確認モーダルが可視・操作可能**であること。
2. 6 種プロ演出見本をワンクリックで切り替えられ、値グラフ SVG・速度グラフ SVG・指標カード・フレームベイク表が即座に更新される。手動調整後は見本表示が「カスタム」へ遷移する。
3. **非ゼロ定量契約**:
   - `cubic_bezier` 求解誤差 $|x(u(t)) - t| < 10^{-7}$、垂直接線付近（`x1=0, x2=0` / `x1=1, x2=1`）でも非有限値を出さない。
   - `spring_physics` の不足減衰・臨界減衰・過減衰 3 領域境界の連続性、`damping` 増加に対する `overshootPct` の単調非増加（不足減衰域で厳密減少）、$\zeta \ge 1, v_0 = 0$ で `overshootPct === 0%`。
   - `elastic_bounce` で `restitution` / `bounceCount` に応じてバウンド山数と高さ減衰が変化する。
   - `unstable_oscillation_warn` で `settlingTimeSec === null` かつ `convergenceStatus` が `"fail"` または `"warn"` を返す。

## シナリオ S2: アニメ コマ打ち（1s / 2s / 3s / 4s）フレームベイク量子化

1. `fps`（`24 / 30 / 60`）および `komaStep`（`1 / 2 / 3 / 4`）を切り替えると、各フレーム $f = 0..N$ のベイク表・値グラフ上のベイク点・ユニーク段数・変化フレーム数が連動更新される。
2. `komaStep = 2`（2 コマ打ち）では隣接偶数・奇数フレームが完全同値、`komaStep = 3`（3 コマ打ち）では 3 フレームごとに同値保持され、`komaStep = 1` と比較してユニーク段数および変化フレーム数が厳密に減少する。
3. `anime_koma_2s_hold` 見本では `fps = 24`, `komaStep = 2` の階段状ホールドが即座に確認できる。

## シナリオ S3: リアルタイム SVG 2 種と 4 形式書き出し＆サニタイズ

1. 値グラフ SVG（目標 1.0 基準線、整定帯 `±0.5%`、オーバーシュート上限線、ベイクフレーム点、ベジェハンドル［ベジェ時］）と速度グラフ SVG（ピーク速度マーカー、ゼロ交差線、加減速プロファイル）が常時同期する。
2. 4 形式書き出し（JSON / CSV［フレーム番号・時刻・値・速度テーブル］/ Markdown モーション仕様書 / SVG［HEX 解決・`var(--` / `url(` / `<clipPath` ゼロ・XML 5 文字・`DOMParser` `parsererror` ゼロ］）をすべてサポートする。
3. **サニタイズ厳密契約**:
   - CSV: 先頭単一 BOM、RFC 4180 エスケープ、不可視先頭空白スキップで `\t`/`\r`/`\n` を**非スキップ**、純負数保持、単一パスローカルパス除去（`https?://` / `v1.0` / `1/2` 保持）。
   - Markdown: 先パス除去→HTML 文字参照復号（`amp` / `colon` / `tab` / `newline` / `nbsp` / サロゲート参照 / 二重参照 / C0-C1）＋不可視除去を最大 8 回反復、危険スキーム・未収束時は fail-closed、`<` エスケープ、非有限値は `"—"`。
   - SVG: HEX 解決、`var(--` / `url(` / `<clipPath` ゼロ、XML 5 文字エスケープ、有限正数 `viewBox`、`DOMParser` で `parsererror` ゼロ。
4. 全 4 形式の `blob:` URL ダウンロードは 3 点検証（非空 `string`・`startsWith("blob:")`・空白／制御文字なし・`new URL(url).protocol === "blob:"`）・`try/finally`・不正 URL 非 revoke・アンマウント回収を守る。

## シナリオ S4: 厳格 JSON スキャナ・`FileReader` 安全制御・確認モーダル

1. **厳格 JSON スキャナ**:
   - UTF-8 `1,048,576` B（1 MiB）を BOM 除去前に検査（`1,048,577` B 拒否）。単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・内部 BOM を拒否。
   - 深さ `16` 葉あり受理 / `17` 拒否、ノード `10,000` 受理 / `10,001` 拒否、極深入力でスタックオーバーフローを起こさない反復実装。
   - キー短縮エスケープおよび値 `\b` / `\f` 拒否、制御文字・孤立サロゲート（生・`\uXXXX`）、重複復号キー、汚染キー 6 種（部分 `\uXXXX` 含む）、`__quarantined`（エスケープ含む）、末尾ゴミ、`1e309` / `-1e309`、先頭ゼロ、末尾カンマ、未知キーをすべて拒否。
2. **`FileReader` 安全制御**:
   - 0B / 1 MiB 超過検査**より前**に進行中 `abortActiveReader()` を実行。
   - 世代管理・保護遷移（`disabled` / `readOnlyCacheCorrupted` / `quarantined` / スコープ切替 / 閉鎖 / アンマウント）時の中断、`onload` での最新保護状態・`isOpenRef`・`typeof result === "string"` 再検査、自己 abort 無通知 vs 外部 `onabort` エラー分離、`value = ""` リセット。
3. **確認モーダル**:
   - `WeakSet` による同一バッチ 2 連打防止（閉鎖までロック保持）、`Cancel` 完全不変、再オープン／ロールバック後再試行、表示中のみ LIFO Escape 登録（`window.addEventListener("keydown")` ゼロ）。

## シナリオ S5: `projectId` / `clipId` 分離永続化・50 段 Undo/Redo・隔離＆完全 3 点ロールバック

1. `projectId` と `clipId` を可逆分離した `scopeKey`（省略・空文字は未保存既定バケット汚染防止で専用既定扱いまたは明示分離）で状態・履歴・通知・ドラフトを完全分離する。`useSyncExternalStore` で購読し、`hydrateFromStorage` で通常スコープだけでなく隔離キーも非破壊復元する。
2. 50 段 Undo/Redo を持ち、51 段目で最古履歴を押し出し、新規編集で Redo を破棄する。
3. `Map`＋`Object.create(null)`＋`Object.hasOwn` を使用し、汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`）をエントリ配列形式で保存→再ハイドレートまで安全に往復させる。
4. 単一パック 1 MiB / 合算 4 MiB 書込前検査（`__quarantined` 含む）、未ハイドレート保護、重複/未知エンベロープ検知を実装する。
5. 通常書込・JSON 読込確定・隔離解除・`clearTopLevelCorruption()` を含む**全書込経路**で、例外・容量超過・サイレントリードバック不一致時にメモリ状態・Undo/Redo 履歴・ストレージ生値・`lastError = prevLastError`・`prevRawCache` の完全 3 点ロールバックを行う。
6. 隔離解除後はリロード往復でも解除状態が維持される。

## シナリオ S6: キーボード・通知・親 `disabled`・テーマ・実画面 3 サイズ×両テーマ確認

1. 親 `disabled={true}` 時も隔離/破損バナーは表示維持し、操作ボタンのみ無効化する。全無効コントロールは `disabled:opacity-100`＋`disabled:bg-[var(--select-bg-disabled)]` 等の明示トークンを持つ。
2. 単一 `role="alert"` 排他＋`role="status"`（情報通知時は `role="status"`、エラー・破損・隔離時は単一 `role="alert"`）。
3. ボタン上の `Enter` / `" "` は両側ガード（`disabled` / `ev.currentTarget.disabled` / 保護状態）＋IME（`isComposing` / `keyCode === 229`）・`repeat`・修飾キー非遮断（`blockedKeyTargetRef`＋`consumeBlockedKeyClick` で実ボタン操作も確実に抑止、`Ctrl+S` / `Alt+1` / `Cmd+S` は `defaultPrevented === false`）。
4. `src/styles/theme.css` 定義済み CSS 変数のみ使用し、ハードコード色・`rgba(`・10px 未満・禁止クラス（`truncate` / `maxLength=` / `disabled:opacity-(?!100)` 等）ゼロ、`useId()` 使用。
5. 実 Chrome（展開状態、ダーク 3 サイズ `1920×1080` / `1280×800` / `390×844` ＋ ライト 3 サイズ）で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認する。

## シナリオ S7: 既存 `SpeedRampPanel` 非破壊・全自動テスト通過

1. `src/scenarios/motion-curve-spring-1361.test.ts` で S1〜S7 の定量実テストを偽陽性ゼロで検証する（`if (typeof document === "undefined") return;` 禁止）。
2. 既存テスト（`speed-ramp-presets-1004.test.ts` / `speed-ramp-retime.test.ts` / `speed-ramp-wire.test.ts` / `speedramp-spatial-qa-1189.test.ts` / `optical-flow-retime-ui-1292.test.ts` / `ux-v22-polish-635.test.ts`）がすべて通過する。
