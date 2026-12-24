# 利用者シナリオ：2Dアニメ・ライトテーブル（ずらしトレース）＆多段オニオンスキン＆パラパラめくり検品スタジオ（Issue #1267）

## 対象と前提
- 対象利用者：2D アニメーションの原画・動画（中割り）制作者・作画検品担当者
- 対象画面：セル・タイムシート編集画面（`CelTimesheetStudioModal`）内に追加する「ライトテーブル」タブ（既存の「タイムシート」「連動パレット」タブと切替）
- 対象変更範囲（フロントエンド完結・Rust 変更なし）：
  - `src/features/cel_timesheet/celLightTableEngine.ts`（純粋計算・検証・書き出しエンジン）
  - `src/features/cel_timesheet/celLightTableStore.ts`（単一エンベロープ `shitateya.cel_lighttable.v1` 配下の作品別永続化・`useSyncExternalStore`・50 段 Undo/Redo・3 点ロールバック・単一パック vs 合算復元上限分離＆作品単位破損隔離）
  - `src/features/cel_timesheet/CelLightTablePanel.tsx`（視覚プレビューキャンバス・オニオンスキン設定・ピン留め／ずらしトレース編集・中間軌跡ガイド＆新規ピン作成・パラパラめくり再生・削除確認モーダル・JSON/CSV/Markdown/SVG 入出力 UI）
  - `src/features/cel_timesheet/CelTimesheetStudioModal.tsx`（3 タブ配線：`activeTab: "timesheet" | "palette" | "lighttable"`、切替時の `recipesOpen`/`shareOpen` 閉鎖および既存 `isPlaying` 停止、ヘッダ共通 Undo/Redo/初期状態リセット分岐と `lightTableExtFeedback` 受け渡し、`projectId` 受け渡しの最小配線のみ）
  - `src/scenarios/cel-light-table-1267.test.ts`（ゼロ依存実 DOM ハーネス + React 19 `createRoot` + `<StrictMode>` シナリオテスト）
- 対象外・保護範囲：
  - Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。
  - 既存の「タイムシート」「連動パレット」「定番レシピ」「進行表書出・共有」「XDTS 双方向変換」および既存シナリオテスト（`cel-palette-shift-1240`・`cel-timesheet-490`・`cel-timesheet-tools-915`・`cel-xdts-bridge-661`・`script-cel-qa-1207`・`xdts-review-qa-1154`・`xdts-roundtrip-491`・`xdts-timesheet-tools-900`）の全契約を維持する。
  - 他 PR 並行領域（`Photo*` / `Scene3D*` / `LayersPanel.tsx` / `MediaPool*` / `Timeline*` / `Fairlight*` / `Subtitle*` / `Storyboard*`）は一切変更しない。

## シナリオ 1：多段オニオンスキン重ね表示（基準コマ・前後範囲・減衰カーブ・原画抽出・ループ折り返し・前後色分け）
1. 制作者は「セル・タイムシート」を開き、上部モード切替タブから「ライトテーブル」を選択する。タブ切替時はタイムシート共通再生バーの `isPlaying` を自動停止し、開いていた `recipesOpen` / `shareOpen` ドロワーを閉じる。
2. **基準コマ座標**：オニオンスキンの基準コマは `resolveSourceFrameAtOutput(currentFrame, speedFactor, totalFrames)` で算出した **0 始まり `sourceFrame`**（画面表示は 1 始まり「コマ N」）とする。
3. 以下のオニオンスキン設定を変更し、視覚プレビューキャンバスに即座に反映されることを確認する。
   - **前後コマ数**：前 `0〜8` コマ・後 `0〜8` コマ（既定：前 `2`・後 `2`）。スライダー操作は `0〜8` 範囲内、直接数値コミットでの範囲外・非有限数はエラー拒否する。
   - **基本透過率**：`5%〜100%`（既定：`60%`）。
   - **減衰カーブ**：`線形（linear）` と `指数（exponential）` の切替。距離 `d = 1..range`（実コマ差、ループ有効時は最短円環距離）に対し、
     - 線形：`baseOpacityPct * (1 - d / (range + 1))`
     - 指数：`baseOpacityPct * Math.pow(0.45, d)`
     を採用し、**全 `range ∈ [1..8]`・全 `d ∈ [1..range]` において単調減少かつ `exponential <= linear`** を数学的に保証する（小数第 1 位へ丸め、下限 0）。
   - **抽出モード**：`全コマ（all）` と `原画のみ（keyframes）`。`keyframes` は全レイヤーを通じて「非空セルの露出区間開始コマ（`run.startFrame === f` かつ `run.cellKey !== null`）」を原画変化点として抽出し、全層空セルのみのコマは除外する。距離 `d` は抽出後も実コマ差のまま維持する。
   - **ループ端折り返し（`loopWrap`）**：ON 時は先頭コマ手前が末尾側へ、末尾コマ先が先頭側へ modulo 折り返しされる。OFF 時は `0..totalFrames-1` の範囲外コマを表示しない。
   - **前後色分け（`tintEnabled`）**：ON 時は前コマ群（過去側）・現在コマ・後コマ群（未来側）を役割トークン（`prev` / `current` / `next`）で明確に区別する。
4. **非破壊保証**：オニオンスキン設定を変更しても、`celTimesheetStore` のレイヤー・セルラベル・露出区間・`currentFrame` は一切変更されない。

## シナリオ 2：ライトテーブルへのピン留め＆ずらしトレース（Shift-and-Trace）と中間軌跡スナップ
1. 制作者は任意の `sourceFrame`（内部 0 始まり、表示 1 始まり）をライトテーブルへピン留めする。同一コマの複数ピン留め（比較複製）を許可する。
   - **上限契約**：最大 **12 件**。13 件目の追加は既存状態を壊さず単一 `role="alert"` で拒否する。
   - 初期値：一意安定 ID、`sourceFrame`、ラベル（`<= 60` 文字・制御文字拒否）、`offsetX: 0`, `offsetY: 0`, `rotationDeg: 0`, `scalePct: 100`, `opacityPct: 70`, `tintRole: "prev" | "next" | "neutral"`, `visible: true`, `locked: false`。
   - `totalFrames` 短縮や XDTS 読込でピンが範囲外化した場合はクラッシュ・自動削除せず、「範囲外」バッジで明示する。
2. 選択ピンの **ずらしトレース変換**（`offsetX/Y`: `-400..400`、`rotationDeg`: `-180..180°`、`scalePct`: `25%..300%`、`opacityPct`: `0%..100%`、`tintRole`、`visible`）を編集し、キャンバス描画が即座に変化することを確認する。
   - **ロック保護**：`locked: true` のピンに対する変換値変更・ラベル変更・削除実行・一括リセットは拒否／保護し、単一 `role="alert"` で通知する。`locked` トグル自体と一時確認用の `visible` 切替は常に許可する。
   - **非破壊保証**：ピンの移動・回転・拡縮・削除は `celTimesheetStore` に一切影響しない。
3. **中間軌跡スナップ（Arc Midpoint / 1/3・1/2・2/3 トレース位置）**：
   - 異なる 2 点のピン（始点 A・終点 B）と比率（`1/3`・`1/2`・`2/3`）を選択すると、キャンバス上に A→M→B 軌跡ガイドと補間マーカーを表示する。
   - **適用先**：明示操作「中間位置を新規ピン作成」により、補間済みの新しい未ロックピンを 1 件追加する。`sourceFrame` は `Math.round(A.sourceFrame + (B.sourceFrame - A.sourceFrame) * ratio)`、`offsetX/Y`・`scalePct` は線形補間、`rotationDeg` は **最短円弧方向**（`delta = ((B - A + 540) % 360) - 180`）で補間する。
   - 2 点未満・同一ピン・片方不在・非有限入力・ピン 12 件上限到達時は既存状態を壊さず単一 `role="alert"` で拒否する。
4. **一括リセットと削除確認モーダル**：
   - 「変換一括リセット」は未ロックピンの `offsetX/Y`・`rotationDeg`・`scalePct` のみを初期値（`0 / 0 / 0 / 100`）へ戻し、`opacityPct`・`tintRole`・`visible`・`locked` は維持する。ロック中ピンは保護して件数を通知し、**実変更が 0 件のときは空 Undo を積まない**。
   - ピン削除は確認モーダル（`data-testid="cel-lt-delete-confirm"`）を経由し、キャンセル／Escape では削除せず確定でのみ削除する。
   - 確認モーダル表示中に対象ピンが外部操作（Undo/Redo・作品切替・初期化・JSON 読込）で消失した場合は確認状態を自動クリアして Escape ハンドラを解除する。表示中に対象ピンがロックされた場合の確定は拒否して単一 `role="alert"` で通知する。

## シナリオ 3：パラパラめくり往復再生（Flipbook Review）と排他・ライフサイクル安全性
1. **シーケンス定義**：表示中（`visible: true`）かつ範囲内のピンを `sourceFrame` 昇順（同コマは登録順）に並べ、現在作業コマ（`sourceFrame`）と統合した配列からシーケンスを生成する。
   - `pingpong`（往復）：端点重複なし（例：`[A, Cur, B]` → `[A, Cur, B, Cur]`、`[A, B]` → `[A, B]`）。
   - `roll`（巡回）：`[f0, f1, ..., fk]` を先頭へ折り返す。
   - 表示中ピンが 0 件で現在コマのみ（要素 1 件）の場合は、安全に再生を開始せず案内表示または停止維持とする（クラッシュゼロ）。
2. **非破壊・排他再生**：
   - 再生は `requestAnimationFrame`（`rAF`）と設定 FPS（`2..24` fps、既定 `6` fps）で駆動し、タブ復帰時等の巨大経過時間は `dt = Math.min(rawDt, 250)` ms へクランプして多段スキップを防ぐ。
   - パラパラ再生中の表示ステップは**パネル内の一時状態のみ**であり、`celTimesheetActions.setCurrentFrame()` を呼ばずタイムシート永続化領域を書き換えない。
   - ライトテーブル再生中に共通バーの再生・スクラバー操作や設定変更・ピン削除・手動ステップを行った場合はパラパラ再生を安全に停止する。
3. **停止・解放契約**：
   - `document.visibilitychange` で `document.hidden === true` 時は即座に `cancelAnimationFrame` して停止する。
   - タブ離脱・モーダル閉鎖・アンマウント時に `rAF` キャンセルと `visibilitychange` リスナー解除を確実に行う。`<StrictMode>` 下で二重登録・残留ゼロ。

## シナリオ 4：単一エンベロープ作品分離・未ハイドレート保護・破損隔離・50 段 Undo/Redo・3 点ロールバック
1. **保存方式（1 方式へ確定）**：
   - 単一 `localStorage` キー `shitateya.cel_lighttable.v1` にエンベロープ `{ schema: "shitateya.cel-lighttable-store", version: 1, projects: { [normalizedProjectId]: LightTableProjectRecord } }` を保存する。
   - `projectId`（未指定・`null`・空白のみは `"default"`）ごとにメモリ状態・50 段 Undo/Redo 履歴を完全分離し、切替時は下書き・エラー・確認モーダル・共有パネル・再生状態をクリアする。
2. **未ハイドレート保護＆読み取り非破壊＆破損時の書き込み方針**：
   - `commitMutation` / `undo` / `redo` / `reset` / `importJson` の先頭で必ず `hydrateFromStorage()` 完了後に `prevBuckets` を取得する。
   - 読み取り関数（`getLightTableSnapshot` 等）で内部 `buckets` を破壊変更しない。`readOnlyCacheCorrupted` キャッシュにより、破損データへの連続 2 回以上の読取、作品往復（破損 A → 正常 B → 破損 A）、および `<StrictMode>` 描画でも `loadCorrupted: true` と単一 `role="alert"` が安定維持される。
   - **破損時の書き込み保護方針**：現在作品またはエンベロープ全体が `loadCorrupted: true` の間、通常の小変更（オニオンスキン設定変更・ピン追加・変換等）は**元データの破損原因を静かに上書き消去しないよう拒否**し、明示的な復旧操作（「初期状態に戻す」または有効な JSON パック読込）を案内する。破損通知は通常の閉じるボタン等で消去させない。
3. **50 段 Undo/Redo・3 点ロールバック**：
   - 55 回連続編集時は 50 段保持・新規編集時 Redo クリア。タブ表示中、モーダルヘッダの Undo/Redo/`Ctrl+Z`/`Ctrl+Shift+Z`/初期状態に戻すはライトテーブルの現在作品のみを操作し、タイムシート・連動パレット側には一切影響しない。
   - 全変更操作（`undo`/`redo`/`reset`/`importJson` 含む）で書き込み直後に読み戻し照合を行い、例外・容量超過・読み戻し不一致時は `prevBuckets`・履歴・`prevRaw`（`prevRaw === null` 時は `removeItem`）を `try/catch` 付きで 3 点ロールバックし単一 `role="alert"` を表示する。
4. **単一パック vs 合算ストレージ復元上限分離＆作品単位破損隔離**：
   - **単一パック JSON 読込上限**：UTF-8 `1,048,576` B（1 MiB）/ `10,000` nodes / 深さ `16` / 単一ルート / 末尾文字・配列ルート・汚染キー（`__proto__` / `constructor` / `prototype` および `\uXXXX` 表現）・同一オブジェクト内重複復号キー・制御文字・生＆`\uXXXX` 孤立サロゲート・非有限数を拒否。`schema: "shitateya.cel-lighttable-pack"` かつ `version: 1` の完全一致を必須とし、成功時は現在作品のみを原子置換して Undo 1 ステップを記録する。
   - **合算ストレージ復元上限**：UTF-8 `4,194,304` B（4 MiB）/ `100,000` nodes / 深さ `16`。複数作品の正常合算が 1 MiB 超でも 4 MiB 以内であれば復元可能。
   - **作品単位破損隔離**：エンベロープは健全だが 1 作品のみ汚染キー・スキーマ違反等で破損している場合、破損作品だけを隔離（`loadCorrupted: true`＋既定値メモリ表示）し、他作品の正常データと `knownGoodRaw` は保持する（全面破損時のみ全隔離）。

## シナリオ 5：SVG 比較オーバーレイ＆JSON・CSV・Markdown 書き出し／安全な JSON 読込
1. **JSON 読込安全性**：`FileReader` 読込は `file.size > 1,048,576` を読込前に事前拒否（`1,048,576` 許可、`1,048,577` 拒否）。読込中の競合・作品切替・disabled 化・アンマウント時は `abort()` を呼んで遅着結果を無視し、`input.value = ""` をリセットする。空ファイル・読込失敗・不正 JSON は単一 `role="alert"` で通知し既存状態を壊さない。
2. **CSV 書き出し**：単一 UTF-8 BOM（`\uFEFF`）・RFC4180 エスケープ。**文字列列**に対して先頭空白（ASCII 空白・タブ・改行・NBSP `\u00A0`・制御文字・混入 BOM）を読み飛ばした後の数式文字（`=`, `+`, `-`, `@`）を `'` で中和する。**数値列**（例：`offsetX = -120`）は有限値確認後に素の数値文字列として出力する（非有限時は空文字 `""`）。ローカルパス除去は `file://localhost/`・スペース含有 `file:///`（拡張子境界まで）・Unix/Linux/Windows/UNC パスを除去し、後続通常文や `1/3`・`1/2`・`2/3`・日付は誤削除しない。
3. **Markdown 検品シート書き出し**：単一パスエスケープで制御文字・Markdown 特殊記号・ローカルパスを無害化し、全数値表示を有限値ガードする（非有限時は `"—"`、`NaN` / `Infinity` 漏洩ゼロ）。
4. **SVG 書き出し vs 画面 SVG の境界**：
   - **画面内プレビュー SVG**：`src/styles/theme.css` の CSS 変数のみを使用（ハードコード色・`rgba(` ゼロ）。
   - **書き出し用スタンドアロン SVG**：外部ビューアで色を再現するため、エンジン内の専用書き出しパレット（HEX 定数）へ解決して出力し、XML 特殊文字エスケープ・非有限数排除・ローカルパス除去を行う。
5. **`blob:` URL 安全性**：`URL.createObjectURL` 未実装環境（Node 等）を安全ガードし、発行した URL を追跡して `1000ms` 猶予タイマー後に解放する。生成・クリック例外時は `try/finally` で即時解放し、**モーダルを開いたままのタブ離脱（アンマウント）時**にも全未回収タイマーと URL を解放する。

## シナリオ 6：キーボード操作性・LIFO Escape・単一 `role="alert"`・テーマ準拠・3 サイズ実画面
1. IME 変換中（`isComposing` / `keyCode === 229`）・キーリピート（`repeat`）・修飾キー（`altKey` / `ctrlKey` / `metaKey` 誤爆）をガードする。
2. **LIFO Escape 登録契約**：`CelLightTablePanel` は `registerModalEscapeHandler` がスタック末尾のみを呼ぶ前提に合わせ、**パネル内の一時レイヤーが存在するときのみ**（`deleteConfirmId !== null || shareOpen || hasActiveDraft`）登録する。閉鎖順序は `削除確認モーダル → 共有／読込ドロワー → 入力下書き復帰` とし、すべて閉じ終わったら即座に解除するため、次の Escape は親モーダル `CelTimesheetStudioModal` へ素直に渡りモーダルが閉じる。外部操作で削除確認対象が消失した際も即座に解除される。
3. エラー表示はパネル内の単一 `role="alert"`（`data-testid="cel-lt-alert"`）へ集約し、親ヘッダ由来の `lightTableExtFeedback` もここへ集約する。
4. 画面 UI（`.tsx`）は `src/styles/theme.css` 定義済みの CSS 変数のみを使用する。ハードコード色・`rgba(`・`10px` 未満フォント・`disabled:opacity-*`（100 以外）はゼロ。
5. 実 Chrome においてダーク 3 サイズ（`1920×1080`・`1280×800`・`390×844`）およびライト `1280×800` で `docOverflow: false`、`panelOverflow: false`、`smallFonts: 0`、コンソール／ページエラー 0 を確認する。
6. **実 DOM 自動検証**：Vitest `node` 環境下でスキップせず、ゼロ依存の `MiniDoc` / `MiniElement` ハーネスに本物の React 19 `createRoot` + `<StrictMode>` をマウントして全ライフサイクルを実実行検証する。
