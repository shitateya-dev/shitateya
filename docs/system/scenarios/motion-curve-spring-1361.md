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
    - `projectId` / `clipId` タグ付き可逆分離 `localStorage` 永続化、`useSyncExternalStore`、50 段 Undo/Redo、未保存作品の既定バケット非汚染、`Map`＋`Object.create(null)`＋`Object.hasOwn`、汚染キー 6 種安全、通常/隔離 2 キー分離、4 MiB 合算上限、未ハイドレート保護、`hydrateFromStorage` での隔離キー非破壊復元・解除時クリア＆リロード往復維持、全書込経路＋`clearTopLevelCorruption()` サイレントリードバック不一致を含む両キー完全 3 点ロールバック（`lastError = prevLastError` 無条件復元＋`prevRawCache` 復元）。
    - 初期折りたたみ（折りたたみ時 `localStorage.setItem` 0 回）・隔離/破損バナー＆解除確認モーダル常時可視（親 `disabled={true}` 時も表示維持＆ボタンのみ無効）、単一 `role="alert"` 排他＋`role="status"`、確認モーダル同一バッチ 2 連打防止（`WeakSet`／閉鎖までロック保持）・LIFO Escape・`window.addEventListener("keydown")` ゼロ、ボタン両側ガード＆IME/repeat/修飾キー非遮断（`blockedKeyTargetRef`＋`consumeBlockedKeyClick`）、テーマ規約遵守、3 解像度（ダーク／ライト）対応。
  - **ZERO-RUST 境界と前提明示**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。フロントエンド完結の純粋物理・モーション曲線・フレームベイク設計スタジオである。
  - **既存契約の非退行**: `SpeedRampPanel.tsx` への変更は末尾への初期折りたたみ統合（最小配線数行、`projectId` / `clipId` / `disabled` 伝播）のみとし、既存の `SpeedRampPanel` 関連テスト（`speed-ramp-presets-1004` / `speed-ramp-retime` / `speed-ramp-wire` / `speedramp-spatial-qa-1189` / `optical-flow-retime-ui-1292` / `ux-v22-polish-635`）を完全非破壊に保つ。なお、上部既存のクリップ速度カーブ・リタイム設定（`SpeedRampConfig`）とは**独立したローカル設計状態であり自動同期しない**。
  - **ボーイスカウト整理の結論**: 不要。既存 `SpeedRampPanel.tsx` の公開契約・振る舞い・既存テストへ手を入れず、末尾への最小配線のみで統合できるため構造整理は行わない（`SpeedRampPanel.tsx` 自体の長大化は本丸目的と独立した既存負債のため別切り出し候補として記録）。

## 用語・数値定義（閉形式数学・フレームベイク契約）

- **共通出力パラメータ**:
  - `mode`: `"cubic_bezier" | "spring_physics" | "elastic_bounce" | "stepped_koma"`
  - `durationSec`: `0.1..5.0`（有限値、既定 `1.0`）
  - `fps`: `24 | 30 | 60`（既定 `24`）
  - `komaStep`: `1 | 2 | 3 | 4`（1=フルコマ、2=2コマ打ち、3=3コマ打ち、4=4コマ打ち、既定 `1`）
  - `label`: Unicode コードポイント数（`Array.from(label).length`）で最大 `48` 文字。`trim()` 前に制御文字（`0x00..0x1F` / `0x7F..0x9F` / `0xFEFF` / `U+2028` / `U+2029`）および孤立サロゲートを拒否する。
  - 全数値は `Number.isFinite` ガード・厳格範囲検証（範囲外・`NaN`・`±Infinity`・全角不正文字・長音記号を拒否）・`-0` 正規化を行う。
- **`cubic_bezier`（ニュートン法＋二分法フォールバック）**:
  - 制御点 `x1, x2 ∈ [0, 1]`、`y1, y2 ∈ [-1.5, 2.5]`（オーバーシュート／アンティシペーション対応）。
  - $x(u) = 3(1-u)^2 u x_1 + 3(1-u) u^2 x_2 + u^3 = t / T$（端点 $t \le 0 \Rightarrow u=0$, $t \ge T \Rightarrow u=1$）を、ニュートン法（最大 12 反復）＋区間維持の二分法フォールバック（最大 64 反復）で誤差 $|x(u) - t/T| < 10^{-7}$ にて厳密求解する。
  - 値 $y(t) = y(u)$、解析導関数速度 $v(t) = \frac{dy/du}{dx/du} \cdot \frac{1}{T}$。
  - **垂直接線・`0/0` 安全クランプ**: $|dx/du| < 10^{-7}$ のとき、$|dy/du| < 10^{-7}$ なら `0` を返し、それ以外は `sign(dy/du) * 1000` 相当の上限 `±1000`（単位: 値/秒）へ安全クランプする。計算結果も `[-1000, 1000]` に有限クランプし非有限値を漏洩させない。
- **`spring_physics`（減衰調和振動子 3 領域解析閉形式解）**:
  - 運動方程式 $m\ddot{x} + c\dot{x} + k(x - 1) = 0$、初期条件 $x(0) = 0$, $\dot{x}(0) = v_0$。
  - 剛性 `stiffness` $k \in [10, 2000]$、減衰 `damping` $c \in [1, 200]$、質量 `mass` $m \in [0.1, 10]$、初速度 `initialVelocity` $v_0 \in [-20, 20]$。
  - 固有角振動数 $\omega_n = \sqrt{k / m}$、減衰比 $\zeta = c / (2\sqrt{km})$、初期偏差 $x_0 = -1$。
  - **不足減衰（$\zeta < 1 - 10^{-6}$）**: $\omega_d = \omega_n \sqrt{1 - \zeta^2}$, $B = (v_0 + \zeta\omega_n x_0) / \omega_d$ として
    $x(t) = 1 + e^{-\zeta\omega_n t}(x_0 \cos(\omega_d t) + B \sin(\omega_d t))$、$\dot{x}(t) = e^{-\zeta\omega_n t}\bigl((B\omega_d - \zeta\omega_n x_0)\cos(\omega_d t) - (x_0\omega_d + \zeta\omega_n B)\sin(\omega_d t)\bigr)$。
  - **臨界減衰（$|\zeta - 1| \le 10^{-6}$）**: $B = v_0 + \omega_n x_0$ として
    $x(t) = 1 + e^{-\omega_n t}(x_0 + B t)$、$\dot{x}(t) = e^{-\omega_n t}\bigl(B - \omega_n(x_0 + B t)\bigr)$。
  - **過減衰（$\zeta > 1 + 10^{-6}$）**: $s = \sqrt{\zeta^2 - 1}$, $r_1 = -\omega_n(\zeta - s)$, $r_2 = -\omega_n(\zeta + s)$ として
    $C_1 = (v_0 - r_2 x_0)/(r_1 - r_2)$, $C_2 = x_0 - C_1$, $x(t) = 1 + C_1 e^{r_1 t} + C_2 e^{r_2 t}$、$\dot{x}(t) = C_1 r_1 e^{r_1 t} + C_2 r_2 e^{r_2 t}$。
  - **3 領域境界連続性の許容誤差**: $\zeta = 1 - 2\times 10^{-6}$・$1$・$1 + 2\times 10^{-6}$ 間（同一 $k, m, v_0, t$）で値差 $< 10^{-4}$ かつ速度差 $< 10^{-3}$。
  - **単調性・初速度契約**: $v_0 = 0$・同一 $(k, m)$ で `damping` を増やすほど `overshootPct` が単調非増加。さらに `durationSec >= Math.PI / ωd`（第 1 ピークを含む尺）のとき不足減衰域（$\zeta < 1$）では厳密減少、臨界減衰以上（$\zeta \ge 1, v_0 = 0$）で `overshootPct === 0%`。一方 $v_0 > 0$（例: $\zeta = 1.0, k = 100, m = 1, c = 20, v_0 = 15$）では臨界減衰でも目標 `1.0` を超過し `overshootPct > 0%` となり得ることを検証する。
- **`elastic_bounce`（解析放物線バウンド曲線）**:
  - 重力反発係数 `restitution` $e \in [0.1, 0.92]$、バウンド回数 `bounceCount` $N \in [1, 8]$（整数）。
  - 落下と $N$ 回の放物線バウンドの時間重み: 初回落下 $w_0 = 1$、第 $j$ 回バウンド（$j = 1..N$）の対称放物線時間幅 $w_j = 2 e^j$、総重み $W = 1 + \sum_{j=1}^{N} 2 e^j$。
  - 正規化座標 $\tau = (t / T) \cdot W \in [0, W]$ に対し:
    - 初回落下（$\tau \in [0, 1]$）: $x(t) = \tau^2$、$v(t) = \frac{2\tau W}{T}$。
    - 第 $j$ 回バウンド（開始時刻 $s_j = 1 + \sum_{i=1}^{j-1} 2e^i$、局所変数 $p = (\tau - s_j) / e^j \in [0, 2]$、跳ね返り高さ $h_j = e^{2j}$）:
      $x(t) = 1 - e^{2j} p(2 - p)$（頂点で $1 - e^{2j}$、両端着地で $1$）、区間内の速度は解析微分 $v(t) = \frac{-2 e^j (1 - p) W}{T}$。
    - 端点（$t \le 0 \Rightarrow x=0, v=0$、$t \ge T \Rightarrow x=1, v=0$）。
  - 位置 $x(t)$ は $[0, T]$ 全体で連続（$x(0)=0, x(T)=1, 0 \le x(t) \le 1$）。各着地節点での速度不連続（$v^- \to -e v^-$ の符号反転・減衰）を物理契約として明示し、節点では右微分値を採る。
- **`stepped_koma` および全方式へのアニメ コマ打ち量子化**:
  - `stepped_koma` のベース曲線は設定中の `cubic_bezier` 制御点 `(x1, y1, x2, y2)`（既定 `(0.33, 0, 0.67, 1)`）とする。値グラフ上は水平ホールド＋垂直立ち上がりの階段線として描画し、速度グラフ上は隣接フレーム差分の離散速度 $(x_f - x_{f-1}) \cdot \mathrm{fps}$ バーを重畳表示する。
  - 全 4 方式に対し、各フレーム $f = 0, 1, \dots, N$（$N = \max(1, \mathrm{round}(T \times \mathrm{fps}))$）をベイクし、`heldFrame = Math.floor(f / komaStep) * komaStep`、`value = baseX(heldFrame / fps)` で量子化保持する（`komaStep = 1` は 1 コマ打ち＝毎フレーム評価、`komaStep = 2/3/4` は 2/3/4 コマ打ち階段保持）。
  - **連続指標と量子化指標の分離**:
    - 物理・曲線指標（`overshootPct`, `settlingTimeSec`, `peakSpeed`, `tailWindowMax`, `convergenceStatus`）は**連続ベース曲線**から算出するため、正常な 2s/3s/4s コマ打ち（例: `fps=30, T=1.0, komaStep=4` で最終 `f=30` が `heldFrame=28` を保持）が誤って `fail` にならない。
    - コマ打ち指標（`totalFrames`, `uniqueStepCount`, `changedFrameCount`）は**量子化後ベイクフレーム配列**から隣接差 `> 1e-9` で厳密算出する。
- **適応密サンプリングと一意な指標・収束判定**:
  - 連続指標のサンプル数: `naturalCycles = mode === "spring_physics" ? (durationSec * sqrt(k / m)) / (2 * Math.PI) : 0` とし、`sampleCount = Math.min(8192, Math.max(512, Math.ceil(Math.max(durationSec * 240, naturalCycles * 64))))`（`elastic_bounce` では各バウンドの頂点・着地節点時刻も明示的にサンプル点へ追加）。高剛性・軽量・長尺（例: `k=2000, m=0.1, T=5.0` → 112.5 周期 → 7,201 サンプル）でもエイリアシングを起こさない。
  - `overshootPct = Math.max(0, (maxValue - 1) * 100)`
  - `settlingTimeSec`: その時刻以降すべての連続サンプルで $|x(t) - 1| \le 0.005$ を満たす最初の時刻（未収束なら `null`）
  - `peakSpeed`: 全連続サンプルにおける $\max |v(t)|$（単位: 値/秒）
  - `tailWindowMax`: 末尾 10% 区間 $t \in [0.9 T, T]$ における $\max |x(t) - 1|$
  - `convergenceStatus`（一意決定）:
    - `"fail"`: `settlingTimeSec === null && (tailWindowMax > 0.05 || (mode === "spring_physics" && zeta < 0.15))`
    - `"warn"`: `"fail"` でなく `settlingTimeSec === null || overshootPct > 35`
    - `"ok"`: 上記以外
- **6 種プロ演出見本（全パラメータ確定）**:
  1. `ae_easy_ease`: `cubic_bezier`, `(0.33, 0, 0.67, 1)`, `durationSec=1.0`, `fps=24`, `komaStep=1`
  2. `snappy_ui_spring`: `spring_physics`, `k=320, c=23.25, m=1.0, v0=0`（$\zeta \approx 0.65$）, `durationSec=1.0`, `fps=60`, `komaStep=1`
  3. `bouncy_pop_overshoot`: `spring_physics`, `k=280, c=11.7, m=1.0, v0=0`（$\zeta \approx 0.35$, overshoot $\approx 31\% < 35\%$）, `durationSec=1.5`, `fps=60`, `komaStep=1`
  4. `heavy_cinema_decel`: `cubic_bezier`, `(0.16, 1, 0.3, 1)`, `durationSec=1.5`, `fps=24`, `komaStep=1`
  5. `anime_koma_2s_hold`: `stepped_koma`, `(0.33, 0, 0.67, 1)`, `durationSec=1.0`, `fps=24`, `komaStep=2`
  6. `unstable_oscillation_warn`: `spring_physics`, `k=600, c=2.0, m=1.0, v0=0`（$\zeta \approx 0.041$, `settlingTimeSec === null`, `tailWindowMax ≈ 0.407`, `convergenceStatus === "fail"` 固定）
  - （`elastic_bounce` は 4 種モーション方式切替から直接操作・調整でき、`restitution=0.6`, `bounceCount=4` を既定値とする。）

## シナリオ S1: 4 種モーション方式と 6 種見本・厳密物理計算・SVG 連動

1. タイムラインワークスペース「スピードランプ / リタイム」パネル末尾に初期折りたたみで配置された「モーション曲線・物理バネ・コマ打ちスタジオ」を開く。
   - **初期折りたたみ時は `localStorage.setItem` を 0 回**とする（破損・隔離データ存在時も含む）。
   - 外側コンテナは `<div data-testid="motion-curve-spring-panel">` ＋ `<button aria-expanded>` 構成とし、**折りたたみ状態でも破損・隔離 `role="alert"` バナーおよび解除確認モーダルが可視・操作可能**であること。
2. 6 種プロ演出見本をワンクリックで切り替えられ、値グラフ SVG・速度グラフ SVG・指標カード・フレームベイク表が即座に更新される。手動調整後は見本表示が「カスタム」へ遷移する。
3. **非ゼロ定量契約**:
   - `cubic_bezier` 求解誤差 $|x(u(t)) - t/T| < 10^{-7}$、垂直接線・`0/0` でも非有限値ゼロ。
   - `spring_physics` の 3 領域境界連続性（値差 `< 1e-4`・速度差 `< 1e-3`）、`v0=0`・第 1 ピーク包含尺での `damping` 単調性（不足減衰域厳密減少・$\zeta \ge 1$ で `0%`）、`v0 > 0` での臨界減衰オーバーシュート（`> 0%`）。
   - 高剛性・軽量・長尺（`k=2000, m=0.1, T=5.0`）で適応密サンプリングによりエイリアシングせず未収束を正しく検出する。
   - `elastic_bounce` で `restitution` / `bounceCount` に応じてバウンド山数と高さ $e^{2j}$ が厳密一致し、位置連続・着地節点速度減衰を満たす。
   - `unstable_oscillation_warn` で `settlingTimeSec === null` かつ `convergenceStatus === "fail"` を厳密に返す。

## シナリオ S2: アニメ コマ打ち（1s / 2s / 3s / 4s）フレームベイク量子化

1. `fps`（`24 / 30 / 60`）および `komaStep`（`1 / 2 / 3 / 4`）を切り替えると、各フレーム $f = 0..N$ のベイク表・値グラフ上のベイク点・ユニーク段数・変化フレーム数が連動更新される。
2. `komaStep = 2`（2 コマ打ち）では隣接偶数・奇数フレームが完全同値、`komaStep = 3`（3 コマ打ち）では 3 フレームごとに同値保持され、`komaStep = 1` と比較してユニーク段数および変化フレーム数が厳密に減少する。
3. `anime_koma_2s_hold` 見本では `mode = "stepped_koma"`, `fps = 24`, `komaStep = 2` の階段状ホールドが即座に確認でき、連続ベース曲線由来の `convergenceStatus` は `"ok"` を維持する。

## シナリオ S3: リアルタイム SVG 2 種と 4 形式書き出し＆サニタイズ

1. 値グラフ SVG（目標 1.0 基準線、整定帯 `±0.5%`、オーバーシュート上限線、ベイクフレーム点、ベジェハンドル［ベジェ/コマ打ち時］）と速度グラフ SVG（ピーク速度マーカー、ゼロ交差線、加減速プロファイル）が常時同期する。
2. 4 形式書き出し（JSON / CSV / Markdown モーション仕様書 / SVG）をすべてサポートする。
3. **サニタイズ厳密契約**:
   - CSV: 先頭単一 BOM、RFC 4180 エスケープ、不可視先頭空白スキップで `\t`/`\r`/`\n` を**非スキップ**（先頭が `\t`/`\r`/`\n` のセルにも `'` 付与）。純負数正規表現 `/^-(?:\d+(?:\.\d+)?|\.\d+)$/` に一致する純負数のみ保持し、`"-1+1"` / `"-cmd"` / `" -1"` は数式防御（`'` 付与）。単一パスローカルパス除去（`https?://` / `v1.0` / `1/2` 保持）。
   - Markdown: 先パス除去→HTML 文字参照復号（`amp` / `colon` / `tab` / `newline` / `nbsp` / サロゲート参照 / 二重参照 / C0-C1）＋不可視除去を最大 8 回反復、危険スキーム・未収束時は fail-closed、`<`・`|`・改行・リンク構文記号をセル内で無害化、非有限値は `"—"`。
   - SVG: HEX 解決（ダーク／ライト両テーマ検査）、`var(` / `url(` / `<clipPath` / `<script>` / `<foreignObject>` / `on*=` イベント属性 / `NaN` / `Infinity` ゼロ、XML 5 文字エスケープ、有限正数 `viewBox`、`DOMParser` で `parsererror` ゼロ。
4. 全 4 形式の `blob:` URL ダウンロードは 3 点検証（非空 `string`・`startsWith("blob:")`・空白／制御文字なし・`new URL(url).protocol === "blob:"`）・`try/finally`・不正 URL 非 revoke・アンマウント回収を守る。

## シナリオ S4: 厳格 JSON スキャナ・`FileReader` 安全制御・確認モーダル

1. **厳格 JSON スキャナ**:
   - UTF-8 `1,048,576` B（1 MiB）を BOM 除去前に検査（`1,048,577` B 拒否）。単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・内部 BOM を拒否。
   - 深さ `16` 葉あり受理 / `17` 拒否（未閉鎖 `"[".repeat(17)` も突入時点で即拒否）、ノード `10,000` 受理 / `10,001` 拒否、極深入力でスタックオーバーフローを起こさない反復実装。
   - キー短縮エスケープおよび値 `\b` / `\f` 拒否、制御文字・`U+2028`/`U+2029`・孤立サロゲート（生・`\uXXXX`）、重複復号キー、汚染キー 6 種（部分 `\uXXXX` 含む）、`__quarantined`（エスケープ含む）、末尾ゴミ、`1e309` / `-1e309`（オーバーフロー）、非ゼロ仮数の `0` アンダーフロー（`1e-309` 等）、先頭ゼロ、末尾カンマ、未知キーをすべて拒否し、`-0` は `0` へ正規化する。
2. **`FileReader` 安全制御**:
   - `files.length === 0`（選択キャンセル）時は `value = ""` リセットのみでエラー通知しない。
   - 0B / 1 MiB 超過検査**より前**に進行中 `abortActiveReader()` を実行。
   - 世代管理・保護遷移（`disabled` / `readOnlyCacheCorrupted` / `quarantined` / スコープ切替 / 閉鎖 / アンマウント）時の中断、`onload` での最新保護状態・`isOpenRef`・`typeof result === "string"` 再検査、自己 abort 無通知 vs 外部 `onabort` / `onerror` エラー分離、`value = ""` リセット。
3. **確認モーダル**:
   - `WeakSet` による同一バッチ 2 連打防止（閉鎖までロック保持）。`WeakSet` 要素は削除不可のため、ロールバック失敗時はモーダルを閉じるか新規トークンオブジェクトを再発行して再試行を安全に行えるようにする。
   - 確定実行時は最新 `scopeKey` を再照合し、不一致なら実行せず破棄する。
   - スコープ切替・`disabled` 化・隔離／全体破損遷移・パネル閉鎖（隔離解除／破損解除モーダルを除く）・アンマウント時はモーダルを自動閉鎖し保留アクションを破棄、LIFO Escape 登録を解除する（`window.addEventListener("keydown")` ゼロ）。

## シナリオ S5: タグ付き可逆分離永続化・50 段 Undo/Redo・隔離＆両キー完全 3 点ロールバック

1. `scopeKey` は衝突不能なタグ付き可逆形式 `proj=<tag>|clip=<tag>`（`undefined`→`"u:"`, `""`→`"e:"`, 実文字列 `s`→`"s:" + encodeURIComponent(s)`）で生成する。`"default-project"` や `"a::b"` や汚染キー 6 種と未指定・空文字が絶対に衝突せず、未保存作品（`u:` / `e:`）は既定バケットへ分離され他作品を汚染しない。
2. 通常キー（`shitateya.timeline.motionCurveSpring.v1`）と隔離キー（`shitateya.timeline.motionCurveSpring.quarantine.v1`）の **2 キー分離**構成とし、`hydrateFromStorage` で両キーを非破壊読取復元する（SSR / storage ゲッター・`getItem` 例外時は `hydrated = false` のまま早期復帰）。
3. 50 段 Undo/Redo を持ち、51 段目で最古履歴を押し出し、新規編集で Redo を破棄する。
4. `Map`＋`Object.create(null)`＋`Object.hasOwn` を使用し、汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`）をエントリ配列形式で保存→再ハイドレートまで安全に往復させる。
5. **単一パック上限（1 MiB / 10,000 AST nodes / depth 16）** と **合算ストレージ上限（4 MiB / 100,000 AST nodes / depth 16）** を厳密分離し、合算 1.5 MiB 等の正当な複数スコープ保存データを誤破損にしない。書込前検査は隔離キー含め 4 MiB 上限を検査する。
6. 全体破損（`readOnlyCacheCorrupted`）時は生バイトを非破壊保持し、通常書込・JSON 読込確定・個別隔離解除による生データ上書きをすべて拒否する。
7. 通常書込・JSON 読込確定・隔離解除・`clearTopLevelCorruption()` を含む**全書込経路**で、例外・容量超過・サイレントリードバック不一致時に**通常キー・隔離キーの双方**（初回 `prevReadOk && prevRaw === null`→`removeItem`、`prevReadOk && prevRaw !== null`→元値復元、`!prevReadOk`→非破壊）＋メモリ状態＋Undo/Redo 履歴＋`lastError = prevLastError`＋`prevRawCache` / `prevQuarantineRawCache` の完全 3 点ロールバックを行う。
8. 隔離解除後はリロード往復でも解除状態が維持される。

## シナリオ S6: キーボード・通知・親 `disabled`・テーマ・実画面 3 サイズ×両テーマ確認

1. 親 `disabled={true}` 時も隔離/破損バナーは表示維持し、操作ボタンのみ無効化する。
2. 単一 `role="alert"` 排他＋`role="status"`（情報通知時は `role="status"`、エラー・破損・隔離時は単一 `role="alert"`）。
3. ボタン上の `Enter` / `" "` は両側ガード（`disabled` / `ev.currentTarget.disabled` / 保護状態）＋IME（`isComposing` / `keyCode === 229`）・`repeat`・修飾キー非遮断（`blockedKeyTargetRef`＋`consumeBlockedKeyClick` で実ボタン操作を抑止し、`keyup` / `blur` / スコープ切替 / アンマウントでクリアして後続の正規クリックを誤抑止しない。`Ctrl+S` / `Alt+1` / `Cmd+S` は `defaultPrevented === false`）。
4. テーマは `src/styles/theme.css` 定義済み CSS 変数のみ使用し、ハードコード色・`rgba(`・10px 未満・禁止クラス（`truncate` / `maxLength=` / `disabled:opacity-(?!100\b)\d+` / `bg-[var(--accent-focus)]`+`text-white` / `bg-[var(--accent-tint)]`+`text-[var(--accent-focus)]` / `bg-[var(--status-danger)]/N`+`text-[var(--status-danger)]` / `opacity-60`+`pointer-events-none`）ゼロ、`useId()` 使用。**折りたたみ時・破損バナー表示時を含め、全無効 `<button>` / `<input>` / `<select>` に `disabled:opacity-100` および `disabled:bg-[var(--select-bg-disabled)]` を必須付与**する（`ux-v22-polish-635.test.ts` 準拠）。
5. 実 Chrome（展開状態、ダーク 3 サイズ `1920×1080` / `1280×800` / `390×844` ＋ ライト 3 サイズ）で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認する。

## シナリオ S7: 既存 `SpeedRampPanel` 非破壊・全自動テスト通過

1. `src/scenarios/motion-curve-spring-1361.test.ts` で S1〜S7 の定量実テストを偽陽性ゼロで検証する（`if (typeof document === "undefined") return;` 禁止）。
2. 既存テスト（`speed-ramp-presets-1004.test.ts` / `speed-ramp-retime.test.ts` / `speed-ramp-wire.test.ts` / `speedramp-spatial-qa-1189.test.ts` / `optical-flow-retime-ui-1292.test.ts` / `ux-v22-polish-635.test.ts`）がすべて通過する。
