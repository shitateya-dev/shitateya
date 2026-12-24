# シナリオ: カスタムブラシ力学・筆圧カーブ・入り抜き・手ぶれ補正・散布＆二重ブラシ質感スタジオ (#1307)

## 対象 Issue
- Issue #1307: イラスト・漫画・写真レタッチ制作者がブラシの筆圧カーブ・入り抜き・手ぶれ補正・散布・質感合成を細かく調整し試し描き確認しながら作品へ使い回せない

## 対象利用者・状況・目的
- **利用者**: イラストレーター・漫画家・写真レタッチ担当者
- **状況**: Shitateya の Photo ワークスペース内「スポット修復・コピースタンプ」調整エリアで、ペン入れの入り抜き、筆圧に応じた太さ・濃さの変化、長曲線を滑らかに引く手ぶれ補正、木炭やスパッタ表現の散布・ジッター・二重ブラシ質感合成を細かく調整したい。
- **現状の困りごと**: 現状はブラシサイズ・硬さ・不透明度・なじませ強さといった基本項目のみで、外部ペイントソフトへの往復と線質のばらつきが発生している。
- **実現したい状態**: 既存の修復パネル末尾に初期折りたたみの「ブラシ力学・手ぶれ補正スタジオ」を追加し、6 種の代表ブラシ見本（Gペン・丸ペン・平筆・エアブラシ・木炭・散布スパッタ）を起点に、筆圧応答カーブ、入り抜きテーパー、手ぶれ補正（加重移動平均／ひも引き）、間隔・散布・ジッター・流量・扁平率・角度、二重ブラシ質感合成を調整しながら、リアルタイムの筆圧カーブ図・試し描きストローク見本図（生軌跡オーバーレイ比較付き）・線質指標カード・50 段 Undo/Redo・作品＆レイヤー単位の永続化・4 形式書き出し（JSON／CSV／Markdown／SVG）・厳格検証付き JSON 読込を一貫して完結できる。
- **対象外（明示）**: 実キャンバス上のラスター描画エンジン（Rust 側）へのピクセル焼き込み統合、および上位 `PhotoInspector.tsx` からの `projectId` / `layerId` 実配線は本 PR（ZERO-RUST・限定ファイル境界）の対象外とし、別フォローアップ課題として扱う。実運用では上位から `layerName` のみ渡るため同名レイヤー・作品切替間でスコープが共有され得る制約を明記し、テストでは明示的な `projectId`・`layerName` による完全分離を検証する。

## 前提条件と設計境界
- **ZERO-RUST 境界**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。
- **並行作業領域との非干渉**: `PhotoInspector.tsx` / `PhotoDetailDehaze*` / `PhotoRestoration*` / `TextWarp*` / `JapaneseTypography*` / `LutBrowser*` / `ColorTransfer*` / `Scene3D*` / `Keying*` / `RotoMatte*` / `SpeedRamp*` / `OpticalFlow*` / `Audio*` / `Fairlight*` / `TopBar.tsx` / `LayersPanel.tsx` は一切変更しない。
- **編集ファイル境界（6 ファイル限定）**:
  - `docs/system/scenarios/brush-dynamics-stabilizer-1307.md`（最初のコミット）
  - `src/features/photo/brushDynamicsEngine.ts`
  - `src/features/photo/brushDynamicsStore.ts`
  - `src/features/photo/BrushDynamicsStudioPanel.tsx`
  - `src/features/photo/RetouchHealPanel.tsx`（最小配線 +2〜6 行のみ：既存の `retouch-heal-clone-366.test.ts`・`photo-retouch-panels-qa-806.test.ts`・`retouch-heal-presets-1001.test.ts`・`ux-v23-polish-641.test.ts` を一切壊さない）
  - `src/scenarios/brush-dynamics-stabilizer-1307.test.ts`
- **初期表示・非副作用保証**: `RetouchHealPanel` 末尾の `<details data-testid="brush-dynamics-studio-disclosure">` は初期折りたたみ（`open={false}`）で、展開するまで `<BrushDynamicsStudioPanel />` をマウントせず、初期描画・未変更操作時に新規ストアが `localStorage.setItem` を **0 回**しか呼ばないことを保証する（`photo-retouch-panels-qa-806.test.ts` L900-924 および `retouch-heal-presets-1001.test.ts` 初期非表示契約の保護）。
- **ボーイスカウト整理の結論**: 不要（局所的な最小配線のみ）。既存 `RetouchHealPanel.tsx` は自己完結した構造であり、既存コードの微細なスタイル（`maxLength` や `truncate`）は回帰防止のため無改変とする。

## 業務ルール・検証境界・不変条件

### 1. 6 種代表ブラシ見本
以下の 6 種を初期プリセットとして提供し、ワンクリック切替で全パラメータ・プレビュー・指標が即座に更新され、Undo 1 手で直前状態へ戻る。
1. `g_pen`（Gペン）: 硬めの筆圧カーブ、強い入り抜き、密な間隔、加重移動平均手ぶれ補正
2. `maru_pen`（丸ペン）: 細身・ソフト筆圧カーブ、長めのテーパー、最小散布
3. `flat_oil`（平筆）: 低扁平率・角度付き平先、`multiply` 二重ブラシ質感、中流量
4. `soft_airbrush`（エアブラシ）: 低流量・広め軟調・テーパーなし
5. `charcoal_dry`（木炭）: `height` 二重ブラシ質感、サイズ・角度・不透明度ジッターと軽散布
6. `scatter_spatter`（散布スパッタ）: 広間隔・両軸散布（`scatterBothAxes: true`）・強ジッター・`darken` 二重ブラシ質感

### 2. パラメータ定義・丸め規則・厳格検証 vs クランプ境界
全パラメータは以下の **数値 20 項目＋真偽値 2 項目＋列挙値 3 項目（計 25 項目）** とする。
- **計算エンジン／UI 更新時（サニタイズ）**: `Number.isFinite` 検査を通し、`NaN` / `±Infinity` は既定値へ、範囲外値は `[min, max]` へ安全クランプする。`-0` は `0` へ正規化する。SVG / CSV / Markdown / JSON / HTML のいずれにも `NaN`・`Infinity`・`-Infinity` を一切漏洩させない。
- **外部 JSON 読込・永続化検証時（厳格拒否）**: 文字列数値（`"12"`）・`null`・`boolean`・非有限数・オーバーフロー無限大（`1e309` 等）・範囲外値・整数必須項目（`windowSize`, `seed`）の小数値（例: `3.5`, `-1`, `4294967296`）・未知キー・不正列挙値・必須キー欠損は **静かに既定値へフォールバックさせず明示エラーで拒否** する。

| パラメータ | 種別・範囲 | 既定値 | 丸め規則 |
| :--- | :--- | :--- | :--- |
| `sizePx` | 数値 `1..200` | `18` | 小数第1位 |
| `spacingPct` | 数値 `5..200` | `18` | 整数 |
| `startTaperPct` | 数値 `0..50` | `18` | 整数 |
| `endTaperPct` | 数値 `0..50` | `22` | 整数 |
| `minDiameterPct` | 数値 `0..100` | `12` | 整数 |
| `stabilizerMode` | `"none" \| "weighted_average" \| "lazy_string"` | `"weighted_average"` | 列挙 |
| `stabilizerStrengthPct` | 数値 `0..100` | `55` | 整数 |
| `windowSize` | 整数 `1..20` | `7` | 整数（外部 JSON 小数拒否） |
| `lazyRadiusPx` | 数値 `0..48` | `14` | 小数第1位 |
| `lazyCatchUp` | boolean | `true` | 真偽 |
| `scatterPx` | 数値 `0..80` | `0` | 小数第1位 |
| `scatterBothAxes` | boolean | `false` | 真偽 |
| `sizeJitterPct` | 数値 `0..100` | `0` | 整数 |
| `angleJitterDeg` | 数値 `0..180` | `0` | 整数 |
| `opacityJitterPct` | 数値 `0..100` | `0` | 整数 |
| `flowPct` | 数値 `1..100` | `100` | 整数 |
| `roundnessPct` | 数値 `10..100` | `100` | 整数 |
| `angleDeg` | 数値 `-180..180` | `0` | 整数 |
| `pressurePreset` | `"linear" \| "soft" \| "hard" \| "s_curve"` | `"hard"` | 列挙 |
| `pressureGamma` | 数値 `0.25..4` | `1` | 小数第2位 |
| `pressureControl` | 数値 `0..1` | `0.5` | 小数第2位 |
| `dualBrushMode` | `"off" \| "multiply" \| "darken" \| "height"` | `"off"` | 列挙 |
| `dualScalePct` | 数値 `25..250` | `100` | 整数 |
| `dualDensityPct` | 数値 `10..100` | `65` | 整数 |
| `seed` | 整数 `0..4294967295` | `1307` | uint32 整数（外部 JSON 負数/小数/超過拒否） |

（注: UI 表示名 `label` はオプション設定メタデータとして制御文字拒否・長さ `1..40` 文字で検証し、内部キーや汚染キーは受け付けない。）

### 3. 筆圧応答カーブ・入り抜きテーパー・手ぶれ補正
- **筆圧応答カーブ（`evaluatePressureCurve`）**:
  - 4 種プリセット `linear` / `soft` / `hard` / `s_curve` ＋ `pressureGamma`（`0.25..4`）・`pressureControl`（`0..1`、S字対照点ブレンド）に対応。
  - `[0, 1]` 全域（101 点サンプル、極値 `pressureGamma = 0.25 / 4` および `pressureControl = 0 / 1` を含む）で単調非減少を維持。
  - 端値は厳密一致（`Object.is(f(0), 0)`・`Object.is(f(1), 1)`、`-0` 排除）。
  - 既定ガンマ（`pressureGamma = 1`）で `soft(0.5) > linear(0.5) > hard(0.5)` を満たす。
  - 非有限入力は `NaN → 0`, `-Infinity → 0`, `+Infinity → 1` へ安全クランプする。
- **入り抜きテーパー（`evaluateTaperMultiplier`）**:
  - 正規化弧長 `s ∈ [0, 1]` に対し、smoothstep（`t²(3-2t)`）による立ち上がり（`startTaperPct`）・立ち下がり（`endTaperPct`）と最小径下限（`minDiameterPct / 100`）を返す。
  - `startTaperPct === 0` / `endTaperPct === 0` で 0 除算を起こさず該当側の乗数を `1` とする。
  - `startTaperPct + endTaperPct > 100` でも両端乗数の `Math.min` で連続・有限な値を保つ。
- **手ぶれ補正（`stabilizeStrokePoints`）**:
  - 空配列 → 空配列、1 点 → 同 1 点、全点同座標（弧長 0）や非有限座標を安全に除外・正規化して `NaN` を漏洩させない。
  - `"none"`、`windowSize === 1`、`stabilizerStrengthPct === 0`、`"lazy_string"` かつ `lazyRadiusPx === 0` のときはジッター低減率 `0%` とし入力軌跡を保つ。
  - `"weighted_average"`: ガウス/三角重み窓幅 `1..20` で平滑化し、`stabilizerStrengthPct` で生軌跡と補間ブレンド。
  - `"lazy_string"`: ひも引き半径 `0..48` px による追従遅れ・コーナー折り返し・終端追いつき（`lazyCatchUp: true` で終点座標が入力最終点と一致、`false` 時はひも引き残差が残る）。
  - 決定論的ノイズ付き見本曲線に対する**ジッター低減率（`0..100%`、ノイズ 0 直線や悪化時は `0%` へクランプして負値/`NaN` を防止）**および**平滑度スコア（`0..100`）**を算出し、強度 `0% → 50% → 100%` の上昇に応じて低減率・平滑度が非減少（かつノイズ曲線では厳密向上）することを確認する。

### 4. スタンプ展開・二重ブラシ・上限通知・プレビュー図・履歴
- 弧長等間隔サンプリング（`spacingPct`）と決定論的 PRNG（Mulberry32、固定シードで完全再現可能）により、散布（片軸／両軸）・サイズ/角度/不透明度ジッター・流量・扁平率・角度・二重ブラシ質感（`off` / `multiply` / `darken` / `height`・`dualScalePct`・`dualDensityPct`）を各スタンプへ適用する。
- **スタンプ安全上限 `MAX_STAMPS = 600`**: `spacingPct = 5`・`sizePx = 1` 等の高密度設定で上限に到達した場合は黙って切り捨てず、`stampCapReached: true` を返して指標カードに「上限」表示を明示する。
- **二重ブラシ反映の観測**: `dualBrushMode` / `dualScalePct` / `dualDensityPct` の変更がスタンプ質感係数・プレビュー SVG 属性・出力メタデータに反映されること。
- **最大/最小太さ比の 0 除算防御**: 最小有効太さが `0`（例: `minDiameterPct = 0` かつ `f(0) = 0`）またはスタンプ数 `0` の場合、`Infinity` / `NaN` を出さず `"—"`（数値フィールドは `null`）を返す。
- **線質指標カード**: 有効スタンプ数（上限到達時は上限表示）・補正平滑度・最大/最小太さ比・総弧長・ジッター低減率を即時表示する。
- **SVG 見本図**: 筆圧応答カーブ SVG、および生軌跡オーバーレイ比較トグル付きストローク見本 SVG をリアルタイム描画する。
- **50 段 Undo/Redo**: 同一値変更は無変更 no-op（履歴非追加）、新規変更時は Redo スタックを破棄、51 回目の追加時は最古履歴を破棄して 50 段を維持する。

### 5. 4 形式書き出し・厳格 JSON 読込・サニタイズ
- **JSON**（`format: "shitateya-brush-dynamics-pack"`, `version: 1`, `{ format, version, presetName, settings }` 単一ルートオブジェクト限定）:
  - 単一パック上限: UTF-8 **`1,048,576` B 許可 / `1,048,577` B 拒否**、ノード **`10,000` 許可 / `10,001` 拒否**、深さ **`16` 許可 / `17` 拒否**（`{` / `[` 突入時に `depth + 1 > maxDepth` 検査）。
  - 汚染キー（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`、`\\u005f\\u005fproto\\u005f\\u005f` エスケープ含む）および外部 JSON の `__quarantined`（エスケープ含む）拒否。
  - 復号後重複キー拒否、制御文字拒否、正当なサロゲートペアは許可しつつ孤立サロゲート（生・`\uD800` 単体・逆順）拒否、非有限数・オーバーフロー無限大（`1e309` 等）拒否、末尾ゴミ文字拒否。
  - 内部永続化用の `__quarantined` マーカーは 4 形式書き出し（特に JSON）へ一切漏洩させない。
- **CSV**:
  - 先頭単一 UTF-8 BOM（`\uFEFF`）。RFC 4180 準拠二重引用符クォート（値内 `"` は `""` 化、カンマ・改行保護）。
  - 不可視先頭空白（ASCII 空白・NBSP `\u00A0`・全角空白 `\u3000`・ゼロ幅 `\u200B-\u200D`・改行・制御文字・混入 BOM・`\t`・`\r` をスキップせず検知）をまたいだ数式開始文字（`=`, `+`, `-`, `@`, `\t`, `\r`）を単一引用符 `'` で無害化する。
  - 純数値の負数（例: `-45`, `-12.5`）は保持する一方、`"-1+cmd"` や `" -45"` のような先頭空白・非数値式は無害化する。
  - 単一パス正規表現で先頭 `https?://...` を保護しつつローカルパス（`file:///Users/alice/project v1.0` の拡張子なしパス、`/Users/...`, `/home/...`, `C:\...`, `\\server\share\...`）を除去する。`https://example.com` 直後に別トークンとして混在するローカルパスも除去する。
- **Markdown**:
  - 先にローカルパス除去 → 単一パスエスケープ（`|`, `[`, `]`, `<`, `>`, `*`, `_`, `` ` ``, `\`, `(`, `)`, `!`）、BOM／不可視空白・大文字小文字混合・文字参照を含む危険スキーム（`javascript:` / `vbscript:` / `data:` / `file:`）遮断、改行無害化、非有限値は `"—"`。
- **SVG**:
  - 書き出し用関数は決定論的 HEX 色テーブルへ解決（`var(--...)` 残留ゼロ）。UI 内のライブインライン SVG はテーマ追従のため `src/styles/theme.css` 定義済み `var(--...)` を使用する。
  - `xmlns="http://www.w3.org/2000/svg"` 必須、XML 5 文字エスケープ、XML 1.0 非許容制御文字除去、有限正数 `viewBox`、外部参照ゼロ（`href` / `xlink:href` / `@import` / `url(http...)` 禁止）。

### 6. 永続化・隔離・ロールバック
- 合算ストレージ上限（単一パックと厳密分離）: UTF-8 **`4,194,304` B（4 MiB）許可 / +1 拒否**、ノード **`100,000` 許可 / +1 拒否**、深さ **`16` 許可 / `17` 拒否**。
- `scopeKey` 生成は `undefined` / 空文字 / 空白のみを既定値へ正規化し、孤立サロゲートで `encodeURIComponent` が `URIError` を投げないよう事前サニタイズしたうえで `encodeURIComponent(projectId) + "::" + encodeURIComponent(layerName)` で生成する。
- `Map` + `Object.create(null)` + `Object.hasOwn` により汚染キーを安全に扱う。
- `useSyncExternalStore` による参照安定スナップショット、未ハイドレート書込保護（全変異前に `hydrateFromStorage()`）。
- `localStorage.getItem` 例外時もクラッシュせず読み取り安全フォールバックする。
- 破損スコープは無汚染 `__quarantined` マーカーで隔離保持し、他スコープの正常データ・保存処理を妨げず、隔離中スコープへの書込をブロックする。**利用者が隔離を明示解除できる確認付き UI 操作**を提供する。
- トップレベル破損時は解析不能な生データを別スコープ保存でサイレント上書き消去せず保護する。
- 容量超過・書込例外・読戻し不一致時は **3 点ロールバック**（メモリバケット・`lastKnownGoodRaw`・`localStorage`）を実行し、ロールバック中の `setItem` 失敗時にもメモリ状態と `lastKnownGoodRaw` を破損させない。

### 7. 本物の DOM 契約・テーマ規約
`if (typeof document === "undefined") return;` を一切使わず、ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋React 19 `createRoot` + `<StrictMode>` で以下を実実行検証する。
- **LIFO Escape**: 確認モーダル（`role="dialog"` + `aria-modal="true"`）表示中のみ `registerModalEscapeHandler` を登録し（`window.addEventListener("keydown")` 禁止）、2 重登録時の LIFO 順、IME 変換中（`isImeComposingKeyEvent`）・`repeat` 抑止、通常時・閉鎖時・折りたたみ閉鎖時・スコープ切替時・アンマウント時の `hasActiveModalEscapeHandler() === false` を検証。
- **単一 `role="alert"` と排他性**: スタジオ内の `role="alert"` は常に `<= 1` 要素。破損時の連続 2 回読取と `<StrictMode>` 下で警告を維持し、`info` 通知時は `role="alert"` が残らず `role="status"` へ切り替わること。
- **`FileReader` 防御**: `0B`・上限超過検査**より前**に進行中 `abortActiveReader()` を実行。生バイトサイズと UTF-8 復号後バイトサイズ（BOM 除去前後両方＋マルチバイト文字境界）を `1,048,576` B 許可 / `1,048,577` B 拒否で検証、0B / BOM のみ / 非文字列 / `onerror` / 同期例外、競合・スコープ切替・閉鎖・`disabled`・アンマウント時 `abort()`、自己 `abort` 無通知 vs 外部 `onabort` エラー分離、世代＋スコープ照合による遅着 `onload` 無視、`event.target.value = ""` による同ファイル再選択。
- **確認モーダル**: JSON 読込・リセット・隔離解除の破壊/上書き操作で表示し、キャンセルで状態完全不変、別 `nativeEvent` 2 連打を `WeakSet` で単回実行ガード、キャンセル後に再オープンした際は新規アクションとして再確定できること。
- **`blob:` URL 防御**: 全 4 形式の書き出しで 3 点検証（`typeof === "string"`・`startsWith("blob:")`・空白なし非空＋`new URL(url).protocol === "blob:"`）、`createObjectURL` / `anchor.click()` 例外の `try/finally` 回収、失敗時の成功通知抑止、アンマウント時の未回収 URL 全件解放（通常成功時はクリック完了後に安全なマイクロタスク／遅延解放方針または即時解放がテスト契約と整合すること）。
- **ボタンキーボード防御**: `Enter` / `" "` かつ `isComposing` / `nativeEvent.isComposing` / `keyCode === 229` / `nativeEvent.keyCode === 229` / `repeat` / `altKey` / `ctrlKey` / `metaKey` で `e.preventDefault()` 抑止、`Ctrl+S` / `Alt+1` / `Cmd+S` は非遮断。
- **テーマ・既存スタイル規約**: `src/styles/theme.css` 定義済み CSS 変数のみ使用。ハードコード色、`rgba(`、10px 未満、小数 px、`disabled:opacity-(!=100)`、透過クラス `opacity-(30|40|45|50|60|70|80|95)`、`bg-[var(--accent-tint)]`+`text-[var(--accent-focus)]`、`bg-[var(--accent-focus)]`+`text-white`、`enabled:border-transparent`+`hover:border-`、`disabled:border-` のベース `border` 欠落、`truncate`、`maxLength=`、`bg|border|text-(white|black)` ゼロ、`break-words`・`useId()` 使用。
- **既存回帰保護**: `retouch-heal-clone-366.test.ts`・`photo-retouch-panels-qa-806.test.ts`・`retouch-heal-presets-1001.test.ts`・`ux-v23-polish-641.test.ts` 全件通過。

## 利用者操作シナリオ（通し検証）
1. **代表見本切替・即時プレビュー・Undo/Redo**: 初期折りたたみ領域を展開し、6 種見本を切り替えて筆圧カーブ図・ストローク見本図・線質指標が即時更新され、Undo/Redo（50 段・無変更 no-op・Redo 破棄・51 件目最古破棄）で正確に往復できる。
2. **筆圧カーブ・入り抜き・手ぶれ補正の数理検証**: 全 4 プリセットの単調性・`Object.is(0,0)`・大小関係・非有限安全、テーパー連続性・0 除算回避・太さ比 `"—"`、手ぶれ補正の各モード・終端追いつき・強度上昇でのジッター低減率向上を確認する。
3. **決定論的散布・ジッター・二重ブラシ・上限通知**: 同一シード再現性、高密度スタンプ上限（600）到達時の明示表示、二重ブラシ 4 モードの反映を確認する。
4. **4 形式書き出し・サニタイズ**: JSON / CSV / Markdown / SVG 出力と全セキュリティ境界・`__quarantined` 非漏洩・`var(` ゼロ・`blob:` URL 例外回収を確認する。
5. **JSON 読込・確認モーダル・FileReader・Escape**: サイズ/BOM/マルチバイト境界、厳格型検証拒否、競合/閉鎖/切替 `abort()`、遅着無視、確認モーダルのキャンセル不変・再オープン再確定・2 連打単回実行・LIFO Escape・単一 `role="alert"` 排他性を実 DOM で確認する。
6. **スコープ分離・破損隔離・明示解除・3 点ロールバック**: `::`・汚染キー・孤立サロゲートを含む識別子、破損隔離保持と UI 明示解除、トップレベル破損保護、`getItem` 例外、書込失敗時の 3 点ロールバックを確認する。
7. **既存回帰・実画面 3 サイズ×両テーマ確認**: 上記既存 4 テスト全通過、禁止トークンゼロ、実 Chrome のスタジオ展開状態でダーク／ライト双方 × 3 サイズ（`1920x1080` / `1280x800` / `390x844`）で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認する（PR 添付は変更前ダーク 3 枚＋変更後ダーク 3 枚の計 6 枚）。
