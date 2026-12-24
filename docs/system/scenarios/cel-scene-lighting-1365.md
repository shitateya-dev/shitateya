# 利用者シナリオ：環境光カラーモデル自動変換・1号影／2号影／リムハイライト生成・肌色保護＆CIELAB視認性監査スタジオ（Issue #1365）

## 対象と前提
- 対象利用者：アニメ仕上げ担当者・キャラクターイラスト制作者
- 対象画面：セル・タイムシート編集画面（`CelTimesheetStudioModal`）の「連動パレット」タブ（`CelPaletteStudioPanel`）末尾に初期折りたたみで配置する「環境光カラーモデル＆影生成スタジオ」パネル（`CelSceneLightingStudioPanel`）
- 対象変更範囲（計 6 ファイル限定・ZERO-RUST）：
  1. `docs/system/scenarios/cel-scene-lighting-1365.md`（本シナリオ定義）
  2. `src/features/cel_timesheet/celSceneLightingEngine.ts`（純粋色彩科学・環境光変換・CIELAB監査・リアルタイムSVG・4形式出力・厳格JSONスキャナ／サニタイズ）
  3. `src/features/cel_timesheet/celSceneLightingStore.ts`（`projectId`可逆タグ分離永続化・隔離分離・50段Undo/Redo・3点ロールバック）
  4. `src/features/cel_timesheet/CelSceneLightingStudioPanel.tsx`（初期折りたたみUI・確認モーダル・LIFO Escape・FileReader世代管理・Blob安全解放）
  5. `src/features/cel_timesheet/CelPaletteStudioPanel.tsx`（末尾への`<CelSceneLightingStudioPanel projectId={normProjectId} />`最小配置のみ）
  6. `src/scenarios/cel-scene-lighting-1365.test.ts`（React 19 `createRoot` + `<StrictMode>` + `act` 実テスト S1〜S7）
- 対象外・保護範囲：
  - Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。
  - 他PR作業領域（`src/features/photo/`・`src/features/scopes/`・`src/features/audio/`・`src/features/color/`・`src/features/timeline/`・`TopBar.tsx`・`LayersPanel.tsx`）は一切変更しない。
  - 既存の「連動パレット」「タイムシート」タブ機能および既存シナリオテスト（`cel-palette-shift-1240`・`script-cel-qa-1207`等）の全契約を維持する。
- ボーイスカウト確認結論：**不要（局所最小追加のみ）**。`CelPaletteStudioPanel.tsx` の既存振る舞い・公開契約・状態境界は変更せず、末尾に独立縦割りサブパネルを 1 要素マウントするのみで収まるため、先行の構造整理 Issue 切り出しは不要と判断する。

## シナリオ 1（S1）：物理色空間変換・6パーツ4階調カラーモデル自動生成
1. 担当者は「連動パレット」タブ末尾の「環境光カラーモデル＆影生成スタジオ」を展開する。
2. 既定のキャラクター基本色指定モデル（6 パーツ必須：`skin` 肌［`skinProtect: true`］、`hair` 髪、`sclera` 白目、`iris` 瞳、`outfit_main` 衣装主色、`outfit_accent` 衣装差し色）に対し、以下の環境光・影・ハイライト設定を操作できる。
   - 色温度 `ambientKelvin`: `1800..12000`
   - グリーン・マゼンタ偏り `ambientTint`: `-100..100`
   - 環境光強度 `ambientMixPct`: `0..100`
   - 全体露出シフト `exposureEv`: `-3.0..2.0`
   - 肌色保護率 `skinPreservePct`: `0..100`（`skin` パーツの色相変化および不自然な緑／青濁りを抑制）
   - 1号影暗化量 `shadow1DepthPct`: `5..65`
   - 2号影追加暗化量 `shadow2ExtraPct`: `5..45`
   - 影色相シフト `shadowHueShiftDeg`: `-60..60`（寒色影／暖色影）
   - リムハイライト強度 `rimHighlightPct`: `0..100`
   - リム光色温度 `rimKelvin`: `2000..12000`
   - 基本色 HEX は厳格 `#RRGGBB` のみ受理し、範囲外・非有限数値・文字列数値・制御文字・必須パーツ欠落・重複パーツ ID・未知キーは決定論的に拒否して既存状態を壊さない。
3. sRGB ↔ 線形 RGB ↔ CIELAB D65（および OkLCH 色相角）の物理色空間変換により、各パーツについて **変換後本色（Lit Base）・1号影（Shadow 1）・2号影（Shadow 2）・ハイライト（Rim Highlight）** の sRGB HEX、CIELAB $(L^*, a^*, b^*)$、本色↔1号影の符号付き明度差 $\Delta L^*_1 = L^*(\text{Lit Base}) - L^*(\text{Shadow 1})$・色差 $\Delta E^*_{76}$、1号影↔2号影の符号付き明度差 $\Delta L^*_2 = L^*(\text{Shadow 1}) - L^*(\text{Shadow 2})$、および肌色色相ずれ `skinHueDriftDeg`（基本色 `skin` と変換後本色 `skin` の OkLCH 最短色相角差 `0..180`）を決定論的に算出する。

## シナリオ 2（S2）：厳密単調性・物理保証・6種演出見本・視認性監査
1. **恒等変換保証（極端非中性条件でも完全一致）**：
   - `ambientKelvin = 1800, ambientTint = 100, ambientMixPct = 0, exposureEv = 0` および `ambientKelvin = 12000, ambientTint = -100, ambientMixPct = 0, exposureEv = 0` の両方において、全 6 パーツの変換後本色が基本色 HEX と完全一致し、`deltaEFromBase === 0` かつ `skinHueDriftDeg === 0` である。
2. **肌色保護の単調性保証（実質減少＋非肌非干渉）**：
   - 非中性照明見本（`golden_sunset` および `midnight_moonlight`）において、`skinPreservePct` を `0 → 50 → 100` へ引き上げると、`skinHueDriftDeg` は `d(0) > 0`（実際に色相ずれが発生）かつ `d(100) <= d(50) <= d(0)` かつ `d(100) < d(0)`（実質減少、`100` で最小化）となる。
   - 非肌パーツ（`hair` / `outfit_main`）の変換後本色 HEX は `skinPreservePct = 0` と `100` で変化しない（誤保護されない）。
3. **明度順序保証（厳密分離・符号向き検証）**：
   - 既定 6 パーツ基本色・`exposureEv` が `-1.0..1.0` の通常露出域かつ非クリップ条件（`daylight_normal` / `golden_sunset` / `midnight_moonlight` / `fluorescent_classroom`）において、全パーツで $L^*(\text{Highlight}) \ge L^*(\text{Lit Base}) > L^*(\text{Shadow 1}) > L^*(\text{Shadow 2})$（`rimHighlightPct > 0` 時は $L^*(\text{Highlight}) > L^*(\text{Lit Base})$）および $\Delta L^*_1 > 0$・$\Delta L^*_2 > 0$（影が本色より明るく反転しない）が成立する。
4. **視認性・潰れ監査（`"pass" | "warn" | "fail"`・各条件独立発火）**：
   - 最低本色↔1号影明度差 `minShadow1DeltaL`（符号付き $\Delta L^*_1$ の全パーツ最小値）：`< 6.0` で `fail`、`6.0 <= x < 10.0` で `warn`、`>= 10.0` で `pass`。
   - 白目（`sclera`）／瞳（`iris`）の変換後本色明度差 `eyeContrastDeltaL = |L*(sclera) - L*(iris)|`：`< 12.0` で `fail`、`12.0 <= x < 22.0` で `warn`、`>= 22.0` で `pass`。
   - 暗部潰れ：いずれかのパーツ変換後本色 `L* < 4.0` で `fail`。
   - 影白飛び：いずれかのパーツ 1 号影 `L* > 98.0` で `fail`。
   - テストでは上記 4 条件それぞれが独立に発火する専用入力ケース（例：他条件を `pass` に保ったまま `minShadow1DeltaL` のみ `< 6.0` / `6..10`、本色のみ `L* < 4.0`、影のみ `L* > 98.0`、`eyeContrastDeltaL` のみ `< 12.0` / `12..22`）を個別に検証する。
5. **6 種アニメ演出時間帯見本（単一確定期待値）**：
   - `daylight_normal`（昼間基準ノーマル）：`pass`
   - `golden_sunset`（夕焼けオレンジ逆光・暖色キー＋紫系影）：`pass`
   - `midnight_moonlight`（深夜月光・寒色青＋肌色保護）：`pass`
   - `fluorescent_classroom`（教室蛍光灯・わずかに緑寄り室内光）：`pass`
   - `neon_cyber_night`（ネオン街強対比・マゼンタ影＋シアンリム）：**`warn` 確定**（強彩度・低露出寄りのため、1号影明度差または瞳対比のいずれかが `warn` 域に入る実測結果へ固定し、回帰時に単一値で検証する）
   - `crushed_shadow_stress`（極端暗部潰れ・識別不能検証テスト）：**`fail` 確定**

## シナリオ 3（S3）：リアルタイムSVG 2種・4形式書き出し
1. パラメータ変更に連動し、パネル内の 2 種類のリアルタイム SVG が即座に再描画される。
   - **パーツ別 4 階調カラーモデル対比マトリクス図**：基本色 → 変換後本色 / 1号影 / 2号影 / リムハイライトのスウォッチと $\Delta L^*_1$ / $\Delta L^*_2$ 数値。
   - **CIELAB 明度（$L^*$）＆色相シフト散布プロット**：基本色 → 変換後本色の矢印ベクトル表示。
2. 4 形式の書き出し境界を厳密に検証する。
   - **JSON カラーモデルパック**：`format`・`version`・`presetId`・`settings`・`baseColors`・`parts`・`audit` を含む往復可能データ。
   - **CSV 仕上げ色指定表**：
     - 先頭に単一 UTF-8 BOM `\uFEFF` のみ付与（二重 BOM 禁止）、RFC4180 クォート。
     - 先頭数式中和：`=`, `+`, `-`, `@`, `\t`, `\r` および先行不可視文字（`\t`/`\r`/`\n` は**スキップせず**その場で危険判定する）＋危険文字を `'` で中和。ただし**純負数（例：`-12.34`）は保持**し、数式形（例：`-1+1`、`=1+1`）は中和する。
     - ローカルパス除去を**単一パス**（`file://[^\s"'<>]*`、Windows `C:\...`、UNC `\\server\share\...`、POSIX `/Users/...` `/home/...` `/tmp/...` `/var/...` `/etc/...`）で実施し、`https://`・`http://`・`v1.0`・`1/2`・`#RRGGBB` は非破壊で保持する。パス除去と数式中和の順序は **ローカルパス除去 → 数式中和**（除去後文字列が危険先頭になった場合も中和漏れゼロ）。
   - **Markdown 色指定仕様書**：
     - **先パス除去**（上記同一単一パス規則）→ **HTML 文字参照復号＋不可視文字除去の交互反復（最大 8 回）**（`&amp;` / `&colon;` / `&tab;` / `&newline;` / `&nbsp;` / 10・16進数値参照 / サロゲート参照 / 二重参照 / C0-C1 制御参照を復号・除去し、8 回超えて変化が収束しない多重参照は fail-closed で安全置換文字列へ置換）→ 復号後スキーム（`javascript:` / `data:` / `vbscript:`）を無害化 → Markdown テーブル `|`・改行・`<` をエスケープ → 非有限数値は `"—"`。
   - **SVG 書き出し**：
     - 全色を解決済み `#RRGGBB` HEX で出力し、`var(`・`url(`・`<clipPath`・`<script`・`<foreignObject`・`<image`・`<use`・`href=`・`xlink:href=`・`style=`・`on*=`・`<!DOCTYPE`・`<!ENTITY` をゼロにする。
     - XML 5 文字エスケープ（`&` `<` `>` `"` `'`）と XML 無効制御文字除去、ラベル文字列のローカルパス除去を行う。
     - テストでは `DOMParser` 不在時にスキップさせず、Node 環境でも実在 XML パーサまたは厳格検証フォールバックで整形式と禁止トークンゼロを必ず検査する（実ブラウザ確認では実 `DOMParser` `parsererror` ゼロを検証）。

## シナリオ 4（S4）：厳格JSON生テキストスキャナ・取り込み原子検証
1. 再取り込み（JSON パック）では `JSON.parse` より前に非再帰の生テキスト事前スキャナを実行し、以下をすべて厳格に検証する。
   - UTF-8 `TextEncoder` バイト長 `<= 1,048,576`（1 MiB）を **BOM 除去前に**検査（マルチバイト文字＋先頭 BOM 込みの 1,048,576 B 受理 / 1,048,577 B 拒否）。
   - 単一先頭 `\uFEFF` のみ除去。BOM のみ・二重 BOM（`\uFEFF\uFEFF`）・内部 BOM（先頭以外）を拒否。
   - 混合 `{}` / `[]` を含む入れ子深さ `<= 16`（深さ 16 の葉あり受理、深さ 17 拒否、未閉鎖の深さ超過は即拒否）。
   - 総ノード数 `<= 10,000`（10,000 受理 / 10,001 拒否）。非再帰ループで極端な深さでもスタックオーバーフローを起こさない。
   - 数値厳格検査：`1e309`・`-1e309`・先頭ゼロ `01`・末尾ドット `1.`・先頭プラス `+1`・`NaN`・`Infinity`・末尾ゴミを拒否。
   - 文字列／キー厳格検査：キー内の短縮エスケープ・値内の `\b` / `\f`、生制御文字（`< 0x20` / `0x7f`）、エスケープ制御文字（`\u0000`〜`\u001f` / `\u007f`）、高低孤立サロゲート・逆順サロゲートを拒否。
   - 復号後の同一オブジェクト内重複キー（正当サロゲートペアの `\uD83D\uDE00` と生絵文字の衝突含む）を拒否。
   - **汚染キー 6 種**（`__proto__` / `constructor` / `prototype` / `toString` / `valueOf` / `hasOwnProperty`）は、JSON ペイロード内の**全ネスト階層・`\uXXXX` エスケープ表記を含め一律「拒否」**する（ストア内部の `projectId` 文字列のみエントリ配列エンベロープで安全保存・共存）。
   - `__quarantined` 保護：通常データ名・ラベルとしての `__quarantined` は先頭エスケープで通常データ偽装を防止し、JSON パック取り込み時のオブジェクトキー `__quarantined` は隔離偽装防止のため拒否する。
   - 必須フィールド欠落・未知エンベロープ／未知キー・`parts` / `baseColors` 件数不一致／重複／必須 `skin` 欠落・文字列数値・範囲外数値・不正 HEX を拒否。
2. 1 箇所でも不正が含まれる場合、現在の状態と Undo/Redo 履歴を一切変更せず拒否し、単一 `role="alert"` で通知する。正常取り込みは単一の Undo ステップとして記録する。

## シナリオ 5（S5）：作品分離永続化・隔離分離・50段Undo/Redo・3点ロールバック
1. `projectId` は可逆タグ付きエンコード（例：`default`→`d:`、任意文字列→`p:<encodeURIComponent>`、これにより `null`/`undefined`/空文字/空白のみは `default` へ統一される一方、`default` と記号・既エンコード文字列・`__quarantined`・汚染キー 6 種を値として持つ `projectId` が互いに衝突しない）で分離保存し、未保存／未指定作品は既定バケット（`default`）を汚染しない。
   - `Map`・`Object.create(null)`・`Object.hasOwn` を徹底し、汚染キー 6 種の `projectId` でも通常作品と共存して保存・再読み込みできる。
   - `useSyncExternalStore` 購読・SSR ガード（`localStorage` 不在時も安全動作）を備える。
2. 通常キーと隔離キーを分離して管理する。
   - `hydrateFromStorage` は通常＋隔離の両キー存在／隔離キー単独存在のいずれからも非破壊でメモリへ復元する（ハイドレート中および折りたたみ中の `localStorage.setItem` と `localStorage.removeItem` はともに **0 回**）。
   - 隔離解除時に両キーを整合クリアし、リロード相当の再ハイドレート往復でも再隔離されない。
   - 未ハイドレート状態の更新・Undo・Redo・隔離解除はエラーを返して安全に拒否する。
   - 書込前に UTF-8 `4 MiB`（`4,194,304` B、マルチバイト文字込みの exact 境界）上限検査を行う。
3. **全書込経路の完全両キー 3 点ロールバック**：
   - 通常保存・Undo/Redo・初期化・隔離解除（`clearTopLevelCorruption()` における `removeItem` 部分失敗／サイレントリードバック不一致を含む）の全経路で、例外・容量超過・読み戻し不一致を検知した場合、① ストレージ通常キー＋隔離キーの両方、② メモリ状態、③ Undo/Redo 履歴、④ **`lastError` を `prevLastError`（非 `null` の既存値を含む）へ無条件復元**、⑤ **`prevRawCache` を直前値へ復元**、の 5 項目を完全復元する。
4. **50 段 Undo/Redo**：
   - 55 回連続変更時は最新 50 段を保持し、50 回 Undo で 5 回目変更直後の状態と一致、51 回目 Undo は拒否される。同値への再設定は no-op として Undo 履歴を消費しない。新規変更で Redo スタックをクリアする。隔離中／トップレベル破損中は通常編集・Undo・Redo を拒否する。

## シナリオ 6（S6）：折りたたみUI・隔離バナー常時可視・キーボード／FileReader／Blob安全性
1. 初期状態は **折りたたみ**（`aria-expanded="false"`）とし、折りたたみ表示および初期レンダリング時の `localStorage.setItem`・`removeItem` 呼び出しはともに **0 回**とする。
2. **既存 `cel-palette-shift-1240` との `role="alert"` 非衝突・単一排他契約**：
   - 通常無破損・無エラー状態では子パネルは `role="alert"` を **0 件**しか描画せず、親 `CelPaletteStudioPanel` 側の既存 `role="alert"` 単一性検証（0件／1件・`data-testid="cel-palette-alert"`）を一切阻害しない。
   - 子パネル自身がエラーまたは隔離／破損状態にあるときも、子パネル内の `role="alert"` は常に **単一排他 1 件**とし、通常成功・進行通知は `role="status"` へ分離する。
   - 隔離・破損バナーと隔離解除確認モーダルは折りたたみ中および親 `disabled={true}` 時も常時可視とし、`disabled={true}` 中は操作ボタンのみ無効化（開放中モーダルでの `false → true` 遷移時も確認実行不可）する。
3. 確認モーダルは同一バッチ 2 連打防止（`WeakSet` による閉鎖までのロック保持。失敗時・再オープン時は新アクションオブジェクトで再実行可能）を備え、LIFO Escape 積層（`registerModalEscapeHandler`）で最前面から 1 段ずつ閉じる。`window.addEventListener("keydown")` は使用しない。
4. **FileReader 安全性**：世代トークン管理を行い、0B ファイル・1 MiB 超過検知より先に `abortActiveReader()` を実行し、保護遷移（隔離・破損・`projectId` 切替・閉鎖）時は読み込みを中断する。`A → B → A` の遅延 `onload` を世代トークンで破棄し、`onload` 内で最新保護状態・`isOpenRef`・`typeof result === "string"` を再検査する。意図的中断時は偽のエラーアラートを出さない。
5. **Blob ダウンロード安全性**：`blob:` URL に対し 3 点検証（非空かつ `startsWith("blob:")`・空白／制御文字なし・`new URL(url).protocol === "blob:"`）を実施し、`try/finally` で確実に管理する。不正 URL（空白・制御文字・`javascript:`・`http:` 等）では `click()` も `revokeObjectURL()` も呼ばず、`click()` 例外時も `finally` で安全に回収し、アンマウント時に全タイマーと URL を回収する。
6. **ボタン・IME 安全性**：IME 変換中・`repeat`・修飾キーを非遮断（`defaultPrevented === false`）とし、`blockedKeyTargetRef`＋`consumeBlockedKeyClick` で実ボタン操作を抑止、`keyup` / `blur` / `pointerdown` で確実に解除して解除後の通常クリックは通す。`<StrictMode>` の二重マウント／アンマウント下でもリーク・二重実行が起きない。

## シナリオ 7（S7）：テーマトークン準拠・3サイズ×両テーマ実画面確認・既存非破壊
1. 静的検査（`cel-scene-lighting-1365.test.ts` で自動検証）：
   - `CelSceneLightingStudioPanel.tsx` の UI クロームは `src/styles/theme.css` に定義済みの CSS 変数のみを使用し、未定義変数・ハードコード色・`rgba(`・10px 未満フォント・禁止クラス（`truncate` / `line-clamp-1` / `text-white` / 100 以外の `disabled:opacity-*`）・`window.addEventListener("keydown")` がゼロであること（動的色見本スウォッチ背景・SVG 解決済みデータ色のみ例外）。
2. 実ブラウザ検証（vitest 単体検証とは別工程として実 Chrome で必ず実施）：
   - 展開状態でダーク 3 サイズ（`1920×1080`・`1280×800`・`390×844`）およびライト 3 サイズを検証し、`docOverflow: false`・`panelOverflow: false`・`smallFonts: 0`・コンソールエラー `0`・ページエラー `0` を確認し、変更前後 3 サイズの赤枠・吹き出し付き実画面を PR 本文へ添付する。
3. 既存非破壊：
   - 既存の `CelPaletteStudioPanel` / `CelTimesheetStudioModal` および `cel-palette-shift-1240`・`script-cel-qa-1207` の全テストが通過する。
