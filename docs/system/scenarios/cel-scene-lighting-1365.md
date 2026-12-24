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
2. 既定のキャラクター基本色指定モデル（6 パーツ：`skin` 肌［肌色保護対象フラグ `true`］、`hair` 髪、`sclera` 白目、`iris` 瞳、`outfit_main` 衣装主色、`outfit_accent` 衣装差し色）に対し、以下の環境光・影・ハイライト設定を操作できる。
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
   - 基本色の各パーツ HEX（`#RRGGBB`）および設定範囲外・非有限数値・制御文字は決定論的に拒否し、既存状態を壊さない。
3. sRGB ↔ 線形 RGB ↔ CIELAB D65（および OkLCH 色相角）の物理色空間変換により、各パーツについて **変換後本色（Lit Base）・1号影（Shadow 1）・2号影（Shadow 2）・ハイライト（Rim Highlight）** の sRGB HEX、CIELAB $(L^*, a^*, b^*)$、本色↔1号影の明度差 $\Delta L^*_1$・色差 $\Delta E^*_{76}$、1号影↔2号影の明度差 $\Delta L^*_2$、および肌色色相ずれ `skinHueDriftDeg` を決定論的に算出する。
   - 同じ入力であれば常に完全に同じ出力色を返す。

## シナリオ 2（S2）：厳密単調性・物理保証・6種演出見本・視認性監査
1. **恒等変換保証**：`ambientMixPct = 0` かつ `exposureEv = 0` のとき、全パーツの変換後本色は基本色と完全一致（$\Delta E^*_{76} = 0$、HEX 完全一致）する。
2. **肌色保護の単調性保証**：非中性照明下（`golden_sunset` 夕焼け・`midnight_moonlight` 深夜月光）において、`skinPreservePct` を `0 → 50 → 100` へ引き上げると、`skinHueDriftDeg` は単調非増加（`d(100) <= d(50) <= d(0)`、`100` で最小化）となる。
3. **明度順序保証**：通常露出域において全パーツで $L^*(\text{Highlight}) \ge L^*(\text{Lit Base}) \ge L^*(\text{Shadow 1}) \ge L^*(\text{Shadow 2})$ が成立する。
4. **視認性・潰れ監査（`"pass" | "warn" | "fail"`）**：
   - 最低本色↔1号影明度差 `minShadow1DeltaL`：`< 6.0` で `fail`、`6.0 <= x < 10.0` で `warn`、`>= 10.0` で `pass`。
   - 白目（`sclera`）／瞳（`iris`）の変換後本色コントラスト比・明度差を監査し、識別低下時は `warn` / `fail` へ反映する。
   - 暗部潰れ（いずれかのパーツ本色 `L* < 4.0`）または影白飛び（いずれかのパーツ影 `L* > 98.0`）を `fail` として定量検出する。
5. **6 種アニメ演出時間帯見本**を 1 操作で切り替えられる。
   - `daylight_normal`（昼間基準ノーマル：`pass`）
   - `golden_sunset`（夕焼けオレンジ逆光・暖色キー＋紫系影：`pass`）
   - `midnight_moonlight`（深夜月光・寒色青＋肌色保護：`pass`）
   - `fluorescent_classroom`（教室蛍光灯・わずかに緑寄り室内光：`pass`）
   - `neon_cyber_night`（ネオン街強対比・マゼンタ影＋シアンリム：`pass` または `warn` の確定値）
   - `crushed_shadow_stress`（極端暗部潰れ・識別不能検証テスト：必ず `fail`）

## シナリオ 3（S3）：リアルタイムSVG 2種・4形式書き出し
1. パラメータ変更に連動し、パネル内の 2 種類のリアルタイム SVG が即座に再描画される。
   - **パーツ別 4 階調カラーモデル対比マトリクス図**：基本色 → 変換後本色 / 1号影 / 2号影 / リムハイライトのスウォッチと $\Delta L^*_1$ / $\Delta L^*_2$ 数値。
   - **CIELAB 明度（$L^*$）＆色相シフト散布プロット**：基本色 → 変換後本色の矢印ベクトル表示。
2. 4 形式で書き出し・コピー・ダウンロード・SVG 生成検証できる。
   - **JSON カラーモデルパック**：設定・算出結果・監査要約・スキーマ情報を含む往復可能データ。
   - **CSV 仕上げ色指定表**：単一 UTF-8 BOM・RFC4180 エスケープ・数式中和（不可視文字スキップで `\t` / `\r` / `\n` をスキップしない・純負数は保持）・単一パスローカルパス除去（`file://[^\s"'<>]*` 含む、`https?://`・`v1.0`・`1/2` 保持）。
   - **Markdown 色指定仕様書**：先パス除去 → HTML 参照復号（`amp`/`colon`/`tab`/`newline`/`nbsp`/サロゲート参照/二重参照/C0-C1）＋不可視除去最大 8 回反復（fail-closed）→ `<` エスケープ → 非有限数値は `"—"`。
   - **SVG 書き出し**：全色を解決済み `#RRGGBB` HEX で出力し、`var(` / `url(` / `<clipPath` / `<script` / イベント属性ゼロ、XML 5 文字エスケープ済み、`DOMParser` で `parsererror` ゼロ。

## シナリオ 4（S4）：厳格JSON生テキストスキャナ・取り込み原子検証
1. 再取り込み（JSON パック）では `JSON.parse` より前に生テキスト事前スキャナを実行し、以下をすべて厳格に検証する。
   - UTF-8 `TextEncoder` バイト長 `<= 1,048,576`（1 MiB）を **BOM 除去前に**検査。
   - 単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・内部 BOM を拒否。
   - 入れ子深さ `<= 16`（深さ 16 の葉ありを受理、深さ 17 を拒否、未閉鎖の深さ超過は即拒否）。
   - 総ノード数 `<= 10,000`、非再帰スタック走査で極端な深さでもスタックオーバーフローを起こさない。
   - キー内の短縮エスケープや値内の `\b` / `\f`、生制御文字（`< 0x20` / `0x7f`）、孤立サロゲートを拒否。
   - 復号後の同一オブジェクト内重複キー、末尾ゴミ、非有限相当数値（例：`1e309`）を拒否。
   - 汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `valueOf` / `hasOwnProperty`、`\uXXXX` エスケープ含む）を安全に拒否・無害化する。
   - 必須フィールド欠落・未知エンベロープ・範囲外数値・不正 HEX を拒否し、`__quarantined` は通常のデータ名として偽装されないようエスケープする。
2. 1 箇所でも不正が含まれる場合、現在の状態と Undo/Redo 履歴を一切変更せず拒否し、単一 `role="alert"` で通知する。正常取り込みは単一の Undo ステップとして記録する。

## シナリオ 5（S5）：作品分離永続化・隔離分離・50段Undo/Redo・3点ロールバック
1. `projectId` は可逆タグ付きエンコードで正規化・分離保存し、未保存／未指定作品は既定バケット（`default`）を汚染しない。
   - `Map`・`Object.create(null)`・`Object.hasOwn` を徹底し、汚染キー 6 種の `projectId` でも通常作品と共存して保存・再読み込みできる。
   - `useSyncExternalStore` 購読・SSR ガード（`localStorage` 不在時も安全動作）を備える。
2. 通常キーと隔離キーを分離して管理する。
   - `hydrateFromStorage` は隔離キーも非破壊でメモリへ復元し（ハイドレート中の `localStorage.setItem` は 0 回）、隔離解除時に両キーを整合クリアしてリロード往復でも維持される。
   - 未ハイドレート状態の更新・Undo・Redo・解除要求を安全に保護する。
   - 書込前に UTF-8 `4 MiB` 上限検査を行う。
3. **全書込経路の完全両キー 3 点ロールバック**：
   - 通常保存・Undo/Redo・初期化・隔離解除（`clearTopLevelCorruption()` のサイレントリードバック不一致を含む）の全経路で、例外・容量超過・読み戻し不一致を検知した場合、ストレージ（通常キー＋隔離キーの両方）・メモリ状態・Undo/Redo 履歴に加えて `lastError` を `prevLastError` へ無条件復元し、`prevRawCache` も直前値へ戻す。
4. **50 段 Undo/Redo**：55 回連続変更時は最新 50 段を保持し、新規変更で Redo スタックをクリアする。隔離中／トップレベル破損中は通常編集・Undo・Redo を拒否する。

## シナリオ 6（S6）：折りたたみUI・隔離バナー常時可視・キーボード／FileReader／Blob安全性
1. 初期状態は **折りたたみ**（`aria-expanded="false"`）とし、折りたたみ表示および初期レンダリング時の `localStorage.setItem` 呼び出しは **0 回**とする。
2. 隔離・破損バナー（単一排他 `role="alert"`）と隔離解除確認モーダルは折りたたみ中も常時可視とし、親から `disabled={true}` を渡された場合もバナー表示は維持したまま操作ボタンのみ無効化する。通常通知は `role="status"` へ分離する。
3. 確認モーダルは同一バッチ 2 連打防止（`WeakSet` による閉鎖までのロック保持）を備え、LIFO Escape 積層（`registerModalEscapeHandler`）で最前面から 1 段ずつ閉じる。`window.addEventListener("keydown")` は使用しない。
4. **FileReader 安全性**：世代トークン管理を行い、0B ファイル・1 MiB 超過検知より先に `abortActiveReader()` を実行し、保護遷移（隔離・破損・`projectId` 切替・閉鎖）時は読み込みを中断する。`onload` 内で最新保護状態・`isOpenRef`・`typeof result === "string"` を再検査する。
5. **Blob ダウンロード安全性**：`blob:` URL に対し 3 点検証（非空かつ `startsWith("blob:")`・空白／制御文字なし・`new URL(url).protocol === "blob:"`）を実施し、`try/finally` で確実に管理、不正 URL には `revokeObjectURL` を呼ばず、アンマウント時に全タイマーと URL を回収する。
6. **ボタン・IME 安全性**：IME 変換中・`repeat`・修飾キーを非遮断とし、`blockedKeyTargetRef`＋`consumeBlockedKeyClick` で実ボタン操作を抑止（`defaultPrevented === false`）、`keyup` / `blur` / `pointerdown` で確実に解除する。`<StrictMode>` の二重マウント／アンマウント下でもリーク・二重実行が起きない。

## シナリオ 7（S7）：テーマトークン準拠・3サイズ×両テーマ実画面確認・既存非破壊
1. UI クロームは `src/styles/theme.css` に定義済みの CSS 変数のみを使用し、ハードコード色・`rgba(`・10px 未満フォント・禁止クラス（`truncate` / `line-clamp-1` / `text-white` / 100 以外の `disabled:opacity-*`）を含めない（動的色見本スウォッチ背景・SVG 解決済みデータ色のみ例外）。
2. 実 Chrome で展開状態をダーク 3 サイズ（`1920×1080`・`1280×800`・`390×844`）およびライト 3 サイズで検証し、`docOverflow: false`・`panelOverflow: false`・`smallFonts: 0`・コンソールエラー `0`・ページエラー `0` を満たす。
3. 既存の `CelPaletteStudioPanel` / `CelTimesheetStudioModal` および `cel-palette-shift-1240`・`script-cel-qa-1207` の全テストが通過し、通常無破損時に余計な `role="alert"` を出さない。

## 実装前確認で検証する観点
本シナリオに対して「利用者が目的を果たせていなくても成功に見えるケース（偽陽性・抜け穴）」がないか、特に以下を実装前独立レビューで確認する。
- `ambientMixPct = 0, exposureEv = 0` や `skinPreservePct: 0 → 50 → 100` の単調性が全演出見本で真に満たされ、逆光・月光でもテストが意味のある非ゼロずれから減少すること。
- 隔離・破損時の 3 点ロールバック（通常キー＋隔離キー＋`lastError`＋`prevRawCache`）がサイレントリードバック不一致でも漏れなく復旧すること。
- JSON スキャナの BOM・エスケープ・深さ 16/17・重複キー・汚染キー・非有限数値の境界にすり抜けがないこと。
- 折りたたみ時ゼロ書込・常時可視隔離バナー・単一排他 `role="alert"` が既存テスト（`cel-palette-shift-1240` 等）を壊さないこと。
