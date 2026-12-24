# シナリオ: カスタムブラシ力学・筆圧カーブ・入り抜き・手ぶれ補正・散布＆二重ブラシ質感スタジオ (#1307)

## 対象 Issue
- Issue #1307: イラスト・漫画・写真レタッチ制作者がブラシの筆圧カーブ・入り抜き・手ぶれ補正・散布・質感合成を細かく調整し試し描き確認しながら作品へ使い回せない

## 対象利用者・状況・目的
- **利用者**: イラストレーター・漫画家・写真レタッチ担当者
- **状況**: Shitateya の Photo ワークスペース内「スポット修復・コピースタンプ」調整エリアで、ペン入れの入り抜き、筆圧に応じた太さ・濃さの変化、長曲線を滑らかに引く手ぶれ補正、木炭やスパッタ表現の散布・ジッター・二重ブラシ質感合成を細かく調整したい。
- **現状の困りごと**: 現状はブラシサイズ・硬さ・不透明度・なじませ強さといった基本項目のみで、外部ペイントソフトへの往復と線質のばらつきが発生している。
- **実現したい状態**: 既存の修復パネル末尾に初期折りたたみの「ブラシ力学・手ぶれ補正スタジオ」を追加し、6 種の代表ブラシ見本（Gペン・丸ペン・平筆・エアブラシ・木炭・散布スパッタ）を起点に、筆圧応答カーブ、入り抜きテーパー、手ぶれ補正（加重移動平均／ひも引き）、間隔・散布・ジッター・流量・扁平率・角度、二重ブラシ質感合成を調整しながら、リアルタイムの筆圧カーブ図・試し描きストローク見本図（生軌跡オーバーレイ比較付き）・線質指標カード・50 段 Undo/Redo・作品＆レイヤー単位の永続化・4 形式書き出し（JSON／CSV／Markdown／SVG）・厳格検証付き JSON 読込を一貫して完結できる。
- **対象外（明示）**: 実キャンバス上のラスター描画エンジン（Rust 側）へのピクセル焼き込み統合、および上位 `PhotoInspector.tsx` からの `projectId` 実配線は本 PR（ZERO-RUST・限定ファイル境界）の対象外とし、別フォローアップ課題として扱う。

## 前提条件と設計境界
- **ZERO-RUST 境界**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。
- **並行作業領域との非干渉**: `PhotoInspector.tsx` / `PhotoDetailDehaze*` / `PhotoRestoration*` / `TextWarp*` / `JapaneseTypography*` / `LutBrowser*` / `ColorTransfer*` / `Scene3D*` / `Keying*` / `RotoMatte*` / `SpeedRamp*` / `OpticalFlow*` / `Audio*` / `Fairlight*` / `TopBar.tsx` / `LayersPanel.tsx` は一切変更しない。
- **編集ファイル境界（6 ファイル限定）**:
  - `docs/system/scenarios/brush-dynamics-stabilizer-1307.md`（最初のコミット）
  - `src/features/photo/brushDynamicsEngine.ts`
  - `src/features/photo/brushDynamicsStore.ts`
  - `src/features/photo/BrushDynamicsStudioPanel.tsx`
  - `src/features/photo/RetouchHealPanel.tsx`（最小配線 +2〜6 行のみ：既存の `retouch-heal-clone-366.test.ts` や純日本語 UI 契約を一切壊さない）
  - `src/scenarios/brush-dynamics-stabilizer-1307.test.ts`
- **上位 `projectId` 配線の明示**: `PhotoInspector.tsx` は変更境界外のため `RetouchHealPanel` に省略可能な `projectId?: string` プロップを追加し、未指定時は安全な既定プロジェクト名前空間へフォールバックする。テストでは明示的な `projectId`・`layerName`（`::` およびプロトタイプ汚染名を含む識別子）による完全分離を検証する。
- **ボーイスカウト整理の結論**: 不要（局所的な最小配線のみ）。既存 `RetouchHealPanel.tsx` は自己完結した構造であり、本件着手を妨げる境界の崩れはない。既存コードの微細なスタイル（`maxLength` や `truncate`）は回帰防止のため無改変とする。

## 業務ルール・検証境界・不変条件

### 1. 6 種代表ブラシ見本
以下の 6 種を初期プリセットとして提供し、ワンクリック切替で全パラメータ・プレビュー・指標が即座に更新され、Undo 1 手で直前状態へ戻る。
1. `g_pen`（Gペン）: 硬めの筆圧カーブ、強い入り抜き、密な間隔、加重移動平均手ぶれ補正
2. `maru_pen`（丸ペン）: 細身・ソフト筆圧カーブ、長めのテーパー、最小散布
3. `flat_oil`（平筆）: 低扁平率・角度付き平先、`multiply` 二重ブラシ質感、中流量
4. `soft_airbrush`（エアブラシ）: 低流量・広め軟調・テーパーなし
5. `charcoal_dry`（木炭）: `height` 二重ブラシ質感、サイズ・角度・不透明度ジッターと軽散布
6. `scatter_spatter`（散布スパッタ）: 広間隔・両軸散布・強ジッター・`darken` 二重ブラシ質感

### 2. 数値範囲バリデーション・非有限値安全クランプ
全 18 数値パラメータは `Number.isFinite` 検査を通し、`NaN` / `±Infinity` / 範囲外値を各パラメータの既定値または許容範囲へ安全クランプする。SVG / CSV / Markdown / JSON / HTML のいずれにも `NaN`・`Infinity`・`-Infinity` を一切漏洩させない。
- `sizePx`: `1..200`
- `spacingPct`: `5..200`
- `startTaperPct`: `0..50` / `endTaperPct`: `0..50` / `minDiameterPct`: `0..100`
- `stabilizerStrengthPct`: `0..100` / `windowSize`: 整数 `1..20` / `lazyRadiusPx`: `0..48`
- `scatterPx`: `0..80` / `sizeJitterPct`: `0..100` / `angleJitterDeg`: `0..180` / `opacityJitterPct`: `0..100`
- `flowPct`: `1..100` / `roundnessPct`: `10..100` / `angleDeg`: `-180..180`
- `pressureGamma`: `0.25..4` / `pressureControl`: `0..1`（S字対照点）
- `dualScalePct`: `25..250` / `dualDensityPct`: `10..100`
- `seed`: 符号なし 32bit 整数（`0..4294967295`）

### 3. 筆圧応答カーブ・入り抜きテーパー・手ぶれ補正
- **筆圧応答カーブ（`evaluatePressureCurve`）**:
  - 4 種プリセット `linear` / `soft` / `hard` / `s_curve` ＋ ガンマ・対照点パラメータに対応。
  - `[0, 1]` 区間上で単調非減少を維持し、端値は厳密に `f(0) === 0`・`f(1) === 1` を満たす。
  - 非有限入力は `NaN → 0`, `-Infinity → 0`, `+Infinity → 1` へ安全クランプする。
- **入り抜きテーパー（`evaluateTaperMultiplier`）**:
  - 正規化弧長 `s ∈ [0, 1]` に対し、smoothstep（`t²(3-2t)`）による滑らかな立ち上がり（`startTaperPct`）・立ち下がり（`endTaperPct`）と最小径下限（`minDiameterPct`）を返す。
  - 開始＋終了テーパー合計が 100% を超えても両端の `Math.min` で連続・有限な乗数を保つ。
- **手ぶれ補正（`stabilizeStrokePoints`）**:
  - `"none"`: 入力軌跡をそのまま返し、ジッター低減率 `0%`。
  - `"weighted_average"`: ガウス/三角重み窓幅 `1..20` で平滑化し、`stabilizerStrengthPct` で生軌跡と補間ブレンド。
  - `"lazy_string"`: ひも引き半径 `0..48` px による追従遅れ・コーナー折り返し・終端追いつき（`lazyCatchUp`）オプションに対応。
  - 決定論的ノイズ付き見本曲線に対する実測**ジッター低減率（`0..100%`）**および**平滑度スコア（`0..100`）**を算出し、補正強度上昇・有効モード切替に応じて低減率と平滑度が向上することを検証する。

### 4. スタンプ展開・二重ブラシ質感・プレビュー図
- 弧長等間隔サンプリング（`spacingPct`）と決定論的 PRNG（Mulberry32、固定シードで完全再現可能）により、散布（片軸／両軸）・サイズ/角度/不透明度ジッター・流量・扁平率・角度・二重ブラシ質感（`off` / `multiply` / `darken` / `height`・スケール・密度）を各スタンプへ適用する。
- 大量スタンプによるフリーズ防止のためスタンプ数に安全上限を設ける。
- 線質指標カードに **有効スタンプ数・補正平滑度・最大/最小太さ比・総弧長・ジッター低減率** を即時表示する。
- SVG ストローク見本は生軌跡オーバーレイ比較オプションを備え、筆圧応答カーブ図もリアルタイム SVG で描画する。

### 5. 4 形式書き出し・厳格 JSON 読込・サニタイズ
- **JSON**（`format: "shitateya-brush-dynamics-pack"`, `version: 1`）:
  - 単一パック上限: UTF-8 **`1,048,576` B 許可 / `1,048,577` B 拒否**、ノード **`10,000` 許可 / `10,001` 拒否**、深さ **`16` 許可 / `17` 拒否**。
  - 汚染キー（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`）拒否、復号後重複キー拒否、制御文字・生/`\uXXXX` 孤立サロゲート拒否、非有限数・オーバーフロー無限大拒否、外部 JSON の `__quarantined` 拒否、末尾ゴミ文字拒否。
- **CSV**:
  - 先頭単一 UTF-8 BOM（`\uFEFF`）。
  - 不可視先頭空白（ASCII 空白・NBSP `\u00A0`・全角空白 `\u3000`・ゼロ幅 `\u200B-\u200D`・改行・制御文字・混入 BOM・`\t`・`\r` をスキップせず検知）をまたいだ数式開始文字（`=`, `+`, `-`, `@`, `\t`, `\r`）を単一引用符 `'` で無害化。
  - 数値列の負数（例: `-45`）は破損させず保持する。
  - 単一パス正規表現で先頭 `https?://...` を保護しつつローカルパス（拡張子なし `file:///Users/alice/project v1.0` を含む）を除去する。
- **Markdown**:
  - 先にローカルパス除去 → 単一パスエスケープ、BOM／不可視空白混入の危険スキーム（`javascript:` / `vbscript:` / `data:`）遮断、改行無害化、非有限値は `"—"`。
- **SVG**:
  - 書き出し時は決定論的 HEX 色へ解決（`var(--...)` 残留ゼロ）、XML 5 文字エスケープ、XML 1.0 非許容制御文字除去、有限正数 `viewBox`、外部参照ゼロ。

### 6. 永続化・隔離・ロールバック
- 合算ストレージ上限（単一パックと厳密分離）: UTF-8 **`4,194,304` B（4 MiB）**、ノード **`100,000`**、深さ **`16`**。
- 作品・レイヤー単位の `scopeKey`（`encodeURIComponent(projectId) + "::" + encodeURIComponent(layerName)`）分離、`Map` + `Object.create(null)` + `Object.hasOwn` によりプロトタイプ汚染キー（`toString`/`__proto__`/`constructor`/`prototype`/`hasOwnProperty`/`valueOf`）を安全隔離。
- `useSyncExternalStore` による参照安定スナップショット、スコープ単位 50 段 Undo/Redo、未ハイドレート書込保護（変異前に必ず `hydrateFromStorage()`）。
- 破損スコープは無汚染 `__quarantined` マーカーで隔離保持し、他スコープの正常データ・保存処理を妨げず、隔離中スコープへの書込をブロックして明示解除時のみ回復する。トップレベル破損時も解析不能データをサイレント消去せず保護する。
- 容量超過・書込例外・読戻し不一致時は **3 点ロールバック**（メモリバケット・`lastKnownGoodRaw`・`localStorage`）を実行する。

### 7. 本物の DOM 契約・テーマ規約
`if (typeof document === "undefined") return;` を一切使わず、ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋React 19 `createRoot` + `<StrictMode>` で以下を実実行検証する。
- **LIFO Escape**: 確認モーダル表示中のみ `registerModalEscapeHandler` を登録し（`window.addEventListener("keydown")` 禁止）、2 重登録時の LIFO 順と通常時・閉鎖時・スコープ切替時・アンマウント時の `hasActiveModalEscapeHandler() === false` を検証。
- **単一 `role="alert"`**: スタジオ内の `role="alert"` は常に `<= 1` 要素に集約し、破損時の連続 2 回読取と `<StrictMode>` 下で警告を維持。
- **`FileReader` 防御**: `0B`・上限超過検査**より前**に進行中 `abortActiveReader()` を実行。`1,048,576` B 許可 / `1,048,577` B 拒否、0B / BOM のみ / 非文字列 / 復号後 UTF-8 境界検査、競合・スコープ切替・閉鎖・`disabled`・アンマウント時 `abort()`、自己 `abort` 無通知 vs 外部 `onabort` エラー分離、遅着 `onload` 無視。
- **確認モーダル**: キャンセルで状態完全不変、別 `nativeEvent` による 2 連打を `WeakSet` で単回実行ガード。
- **`blob:` URL 防御**: 3 点検証（`typeof === "string"`・`startsWith("blob:")`・空白なし非空＋`new URL(url).protocol === "blob:"`）、`createObjectURL`/`anchor.click()` 例外の `try/finally` 回収、失敗時の成功通知抑止、アンマウント回収。
- **ボタンキーボード防御**: `Enter` / `" "` かつ `isComposing` / `keyCode === 229` / `repeat` / `altKey` / `ctrlKey` / `metaKey` で `e.preventDefault()` 抑止、`Ctrl+S` / `Alt+1` / `Cmd+S` は非遮断。
- **テーマ規約**: `src/styles/theme.css` 定義済み CSS 変数のみ使用。ハードコード色、`rgba(`、10px 未満、小数 px、`disabled:opacity-(!=100)`、`truncate`、`maxLength=`、`bg|border|text-(white|black)` ゼロ、`break-words`・`useId()` 使用。
- **既存回帰保護**: `src/scenarios/retouch-heal-clone-366.test.ts` 全件通過。

## 利用者操作シナリオ（通し検証）
1. **代表見本切替・即時プレビュー・Undo/Redo**: 初期折りたたみ領域を展開し、6 種見本（Gペン→平筆→散布スパッタ等）を切り替えて筆圧カーブ図・ストローク見本図・線質指標が即時更新され、Undo/Redo（50 段）で正確に往復できる。
2. **筆圧カーブ・入り抜き・手ぶれ補正の数理検証**: 全 4 プリセットの単調性・端値一致・非有限安全、テーパー滑らかさ、加重移動平均／ひも引き補正のジッター低減率向上と終端追いつき、生軌跡オーバーレイ比較を確認する。
3. **決定論的散布・ジッター・二重ブラシ**: 同一シードでのビット再現性と、異なるシード・散布・ジッター・二重ブラシモードによるスタンプ変化を確認する。
4. **4 形式書き出し・サニタイズ**: JSON / CSV / Markdown / SVG 出力と全セキュリティ境界（BOM・不可視空白数式防御・負数保持・先頭 URL 保護と拡張子なしローカルパス除去・危険スキーム遮断・SVG HEX 解決・`var(` ゼロ）および `blob:` URL 例外回収を確認する。
5. **JSON 読込・確認モーダル・FileReader・Escape**: サイズ境界、0B/BOM、競合/閉鎖/切替 `abort()`、自己 abort vs 外部 abort、遅着無視、確認モーダルのキャンセル不変・2 連打単回実行・LIFO Escape・単一 `role="alert"` を本物の React 19 `createRoot` + `<StrictMode>` で確認する。
6. **スコープ分離・破損隔離・3 点ロールバック**: `::` や汚染キーを含むスコープ識別子の無衝突分離、破損スコープの `__quarantined` 保持と隔離中書込ブロック、健全スコープ無影響、書込失敗時の 3 点ロールバックを確認する。
7. **既存回帰・実画面 3 サイズ＆テーマ確認**: `retouch-heal-clone-366.test.ts` 全通過、禁止トークンゼロ、実 Chrome（ダーク 3 サイズ＋ライト `1280x800`）で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認する。
