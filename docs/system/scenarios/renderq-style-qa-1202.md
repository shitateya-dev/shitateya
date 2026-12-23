# 利用者シナリオ：レンダーキュー管理画面と見本統一・整合性評価パネルの UI/UX 品質強化（Issue #1202）

## 対象者と目的
- **対象者**：映像の書き出し納品担当者、およびシリーズ全体の作風・見本の統一性を検品する担当者
- **状況**：
  - 書き出し設定モーダルのレンダーキュー管理画面（`RenderQueuePanel`）で、運用方針の保存・検索・★固定・2案比較・一括命名・インライン出力名編集・複数選択一括操作・構成テンプレートおよび運用方針パックの共有・取り込み・専用取り消しを行う場面。
  - 共有素材ライブラリー内の見本統一・整合性評価パネル（`StyleConsistencyPanel`）で、場面検索・比較表示切替・4観点チェック・場面別採用／取消・外部持ち出し同意ゲート・効果測定記録の追加・検品表3形式の共有と JSON 取り込み・専用取り消しを行う場面。
- **目的**：大画面から狭幅画面・明暗両テーマまで崩れや文字切れ・視認性低下なく操作でき、誤入力・破損データ・連続操作・日本語入力・保存や出力の失敗が起きても理由が明確に可視化され、直前の正しい状態と専用取り消し履歴を壊さず安心して作業を継続できること。

## ボーイスカウト整理判断
- **判断**：局所対応（先行別 Issue 切り出し不要）
- **根拠**：修正対象は `src/features/topbar/RenderQueuePanel.tsx` と `src/features/library/StyleConsistencyPanel.tsx` の 2 画面に閉じており、ストア・エンジン・永続化形式・他画面・Rust 側・既存公開契約への波及はない。本丸の取り消しに巻き込まれても他機能へ支障しない。
- **変更許可外の前提・制約**：
  - `renderQueuePolicyStore.ts` / `renderQueueExchangeEngine.ts` / `styleConsistencyExport.ts` / `styleConsistencyStore.ts` は編集対象外とする。既存の直呼び契約（`#1144` / `#899` 等）を維持したまま、**UI 層で事前厳密検証・0 件取込エラー判定・永続化失敗検知＆ロールバック**を行う。
  - `RenderQueuePanel` の `createRenderQueuePanelActions` 等の公開エクスポート契約および `data-testid` 契約（`#1148` / `#906` / `#713` / `#635` / `#617` / `#552` / `#515` / `#220`）を維持する。
  - 既存テスト契約の正確な差分を厳守する：
    - `RenderQueuePanel.tsx`：単一ラベル「方針重複時の扱い」1 回のみ、`--text-muted` 禁止、裸 `hover:brightness-` 禁止、10px 未満禁止、無効状態は **`disabled:opacity-100` ＋ `--select-*-disabled` トークン明示**（`disabled:opacity-100` 以外の `disabled:opacity-*` は禁止）。
    - `StyleConsistencyPanel.tsx`：単一ラベル「重複時:」1 回のみ（「重複時の扱い」0 回）、10px 未満禁止、直書き固定色・`text-white` 禁止、`hover:opacity-*`・裸 `hover:brightness-*` 禁止、**`disabled:opacity-*` は `disabled:opacity-100` を含め一切禁止**（`style-consistency-tools-899.test.ts` の `/disabled:opacity-\d+/` 契約のため、`DISABLED_BTN_CLASS` で色トークンのみを統一）。

## 検証シナリオ

### シナリオ 1：狭幅（390px / 1280px）・大画面（1920px）とライト・ダーク両テーマの視認性・はみ出しゼロ
1. 実 Chrome（Vite dev server）で、レンダーキュー管理画面（複数ジョブ・運用方針ドロワー展開・2案比較記録済み）および見本統一・整合性評価パネル（書出・共有ドロワー展開・比較画面）を、1920×1080・1280×800・390×844 の 3 サイズ × ライト・ダーク両テーマで表示する。
2. 全条件で以下を外部から観測できること。
   - 文書ルートおよび対象 2 パネルと、`overflow-hidden` 配下を含む内側スクロール領域・比較表・`<pre>`・バッジにおいて、横はみ出し・クリップによる文字切れがないこと（`scrollWidth <= clientWidth` および矩形検査）。
   - 主要ボタン・タブ・入力欄・`<select>` の矩形がパネル境界から飛び出さないこと。
   - 実描画フォントサイズに 10px 未満および端数 px（`10.5px` / `11.5px` 等）が **0 件**であること。
   - コンソールエラー・未処理例外が **0 件**であること。
3. 対象 2 画面のソースにおいて、以下が **0 件**であること。
   - 10px 未満・端数 px フォント（`text-[10.5px]`、`text-[11.5px]`、`text-[9px]` 等）。
   - 直書き固定色（`#[0-9a-fA-F]{3,8}`、`text-white` 等）、`--text-muted`、半透明背景／境界修飾（`/[0-9]+` の透明度付きトークン）。
   - `RenderQueuePanel.tsx` の `disabled:opacity-100` 以外の `disabled:opacity-*`、`StyleConsistencyPanel.tsx` の一切の `disabled:opacity-*`。両ファイルの `hover:opacity-*` および裸 `hover:brightness-*`。
   - `truncate` クラス（すべて `break-words` と `min-w-0` で折り返し可能にする）。
   - 無トークン `<select>` や非折返し固定幅行（`StyleConsistencyPanel` の対象人物入力 `w-[180px]` 非 `flex-wrap`、`RenderQueuePanel` のジョブ Row 1 非 `flex-wrap`・`<select>` の disabled トークン欠如を解消し、390px 対応レスポンシブ列へ切替）。

### シナリオ 2：IME 変換保護・キー長押し保護・Escape 優先順位（LIFO 1 枚閉鎖）
1. **IME 変換保護**：すべてのテキスト入力・数値入力・検索欄・textarea・タブ・ボタンにおいて、`isComposing: true` / `nativeEvent.isComposing: true` / `keyCode === 229` 中の `Enter` / `Escape` / `Delete` / `Backspace` で確定・適用・削除・取消・閉鎖が誤発火しないこと。
2. **キー長押し保護**：`e.repeat === true` のとき、すべての入力欄・textarea・タブ・ボタン・Escape 処理で重複実行や連続閉鎖を抑止すること。
3. **Escape 優先順位とフォールスルー／非消費設計**：
   - 新規の `window.addEventListener("keydown")` は増やさず、パネルの `onKeyDown`（キャプチャ不要、バブリング段階 `stopPropagation()` で消費）と、**ドロワー／可視通知が開いている間だけ**登録する `registerModalEscapeHandler` を協調させる。
   - **重要制約（`useStudioShortcuts.ts` の仕様）**：`registerModalEscapeHandler` は最上位ハンドラが存在すると無条件で消費扱いとなるため、以下の厳密ルールを守る：
     - **下書き編集中**の `Escape` は各入力の `onKeyDown` で `stopPropagation()` し、**下書き復帰のみ実行してドロワー閉鎖や通知消去と同時発火させない**（直後の `blur` を抑止するフラグを立て、次回の正当な `blur` 確定は妨げない）。
     - `<select>` フォーカス中・IME 変換中・長押し時は `Escape` を消費せず早期 return する（モーダル閉鎖等へ誤波及させない）。
     - ドロワーも可視通知もすべて閉じた状態のときは `registerModalEscapeHandler` へ一切登録せず、上位モーダルへそのまま Escape を譲る。
   - **LIFO 1 枚閉鎖順**（`onKeyDown` / モーダルスタック共通）：
     - `RenderQueuePanel`：① 編集中入力の下書き復帰（`stopPropagation`） → ② ローカル通知（`policyNotice` / `namingNotice` の最新順） → ③ 開中ドロワー／交換パネル（`policyDrawer` / `exchangeOpen` を開いた LIFO 順で 1 枚だけ） → ④ 上位モーダル。
     - `StyleConsistencyPanel`：① 編集中入力の下書き復帰（`stopPropagation`） → ② ローカル通知（`exchangeFeedback` / エラー） → ③ ストア `statusBanner` → ④ 開中ドロワー（`exchangeOpen`） → ⑤ 上位モーダル。

### シナリオ 3：生文字列下書き保持・全角正規化・厳密検証・エラー可視化・直前有効値復帰
1. **入力欄共通**：`maxLength` 属性を付けず、UTF-16 `.length` で長さ検査する。単行入力・検索・出力名では制御文字（C0 `0x00-0x1f` / C1 `0x80-0x9f` / DEL `0x7f` / `\u2028` / `\u2029` / `\ufeff`）を拒否する。違反時は無言切り詰め・無言保存せず、対象入力欄へ `aria-invalid="true"` + 有効な `aria-describedby`（非エラー時は未付与で dangling ID ゼロ）を付与し、`role="alert"` + `aria-live="assertive"` で理由を表示する。
2. **レンダーキュー管理画面の入力欄**：
   - 運用方針名（必須・1〜48 文字・制御文字拒否）。**保存失敗時（検証エラー・永続化失敗とも）は `policyName` / `policyMemo` の下書きをクリアせず保持**する。
   - 運用方針メモ（任意・0〜160 文字・制御文字拒否）。
   - 一括命名ルール（必須・1〜80 文字・制御文字拒否）。**トークンボタン追記（`handleInsertNamingToken`）で 80 文字超になる場合は無言切り詰めせず拒否し、`aria-invalid="true"` + `role="alert"` で警告**する。
   - インライン出力ファイル名（各ジョブ別下書き保持・必須・1〜200 文字・制御文字拒否）。パストラバーサル拒否はパス区切り境界の `..` セグメント（例: `../a`, `a/../b`, `..`）および先頭絶対パス（`/` や `\` や Windows ドライブ `C:\`）を拒否し、通常のファイル名内の連続ドットではない名称（例: `cut.01.mp4`）は誤拒否しない。不正値では `onChangeJobs` を呼ばず、Escape で直前有効値へ復帰（`blur` 時は直前有効値へ復帰するか警告を維持しつつ不正値を確定しない）。
   - 検索欄（キュー検索・運用方針検索）：語中を含む全角空白 `\u3000` を半角空白へ正規化して検索し、制御文字混入時は `aria-invalid="true"` + `role="alert"` を表示する。
3. **見本統一・整合性評価パネルの入力欄**：
   - 評価記録フォームの 8 つの数値欄（準備・手直し・見落とし・誤指摘の各通常／支援）：`type="text"` + `inputMode="numeric"` に変更し、生文字列下書きを保持する（`"12."` や `"０"` などの途中入力を破壊しない）。全角数字（`０-９`）・全角符号（`＋`/`－`/`ー`）・全角小数点（`．`）を半角正規化し、厳密正規表現で非負有限整数（`0`〜`1_000_000`）を判定する。空文字・`"12.5"`・`"-1"`・`"1e3"`・`"12abc"`・`NaN`・`Infinity` は個別 `aria-invalid="true"` + `role="alert"` で送信を阻止する。**重要：`blur` で無言復帰させない**（不正値入力直後に送信ボタンをクリックした場合に `blur`→`click` の順で直前有効値が誤送信されるのを防ぐため）。明示 `Escape` または再入力でのみ直前有効値へ復帰／エラー解除する。
   - 評価記録フォームのテキスト欄（場面名・使用見本名・対象人物/商品名）：必須・1〜120 文字・制御文字拒否。
   - 採用・取消理由（任意・0〜500 文字・制御文字拒否）。
   - 4観点確認メモ（`style-aspect-note-*`）：場面×観点ごとの生文字列下書きを保持。有効値は既存 UX 互換で即座に反映（ただし同一確認メモの連続入力で履歴を過剰積載せず、不正値［制御文字・500 文字超］のときだけストア反映を止めて `aria-invalid="true"` + `role="alert"` を表示し、Escape で直前有効値へ復帰する。未確定の不正下書きがある状態での場面／タブ切替時は場面固有下書きをリセットし、書出時は確定済みストア値のみを使う）。
   - 場面検索欄：語中を含む全角空白 `\u3000` を半角正規化して検索し、制御文字混入時は `aria-invalid="true"` + `role="alert"` を表示する。
4. **通知ロール切替**：エラー・警告時は `role="alert"` + `aria-live="assertive"`、成功・案内時は `role="status"` + `aria-live="polite"` を動的に切り替える。

### シナリオ 4：JSON 読み込み・書き出し・永続化失敗・クリップボード・Blob URL の厳密防御
1. **JSON 取込共通検証（構成テンプレート JSON・運用方針パック JSON・検品共有 JSON）**：
   - 先頭 UTF-8 BOM（`\uFEFF`）は**除去せず**明確に正規処理するか判定を統一する（**本実装では先頭 `\uFEFF` を 1 文字だけ安全除去してパース許可**し、文中 `\uFEFF` はオブジェクトキーなら制御文字拒否する）。
   - UTF-8 バイト長上限（`1_048_576` バイト = 1 MiB）超過を拒否する。
   - 非再帰スタック走査で深さ上限（64）・ノード数上限（10,000）超過を拒否する。
   - プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`）を拒否する。
   - **オブジェクトキーの制御文字は拒否**し、**文字列値は既存サニタイズ互換**（`#899` / `#1144` の Dirty 値サニタイズ契約を維持）とする。
   - **非有限数値**：`!Number.isFinite(n)` のみ UI 事前拒否する（`#899` で契約済みの負数 `-10`・小数 `12.6` の安全補正互換は維持する）。
   - **重複検出と警告全件連結**：配列要素内の重複（運用方針パックの `name`［trim・大小無視］、構成テンプレートの `outputPath`［trim・大小無視］、検品共有 JSON の場面 `sceneTitle` および評価 `(category, sceneTitle)`［trim・大小無視］、および任意 `id` がある場合の重複 `id`）をすべて検出し、複数警告があるときは**1 件目で打ち切らず全件を連結表示**する。
   - **0 件取込**（追加・上書き・改名・更新がいずれも 0 件）時はエラー扱いとし、**入力中の下書きテキストを保持**したまま `aria-invalid="true"` + `role="alert"` を表示する。1 件以上の実取込成功時のみ通知を成功ロールにする。
2. **ファイル読込（`RenderQueuePanel` の構成 JSON・方針パック JSON）**：
   - キャンセル（`files.length === 0`）時は既存下書き・通知を保持する。
   - 拡張子 `.json`（大小不問）以外・明らかな非 JSON MIME・0 バイト・1 MiB 超を拒否し、既存下書きを保護する。
   - 非同期ファイル読込は**世代トークン方式**（マイクロタスクロックの対象外）とし、手動編集・別ファイル選択・プロジェクト切替・アンマウント後の遅延解決結果を完全に破棄する。
3. **永続化失敗検知＆ロールバック**：
   - 対象外ストアが `setItem` 例外を握りつぶすため、**UI 層で対象ストレージキーへ直接 `try/catch` で永続化成否を確認する**（`localStorage` 自体が存在しない環境は失敗扱いしないが、`setItem` が `QuotaExceededError` / `SecurityError` 等を投げた場合は失敗検知する）。
   - `RenderQueuePanel`：方針保存・お気に入り切替・削除・パック取込の失敗時、`policies` を更新前へロールバックし、方針保存時は `policyName`/`policyMemo` 下書きを保持し、`role="alert"` を表示する。
   - `StyleConsistencyPanel`：観点更新・場面採用・場面取消（`rollbackScene`）・外部送信実行（`executeExternalHandoff`）・評価記録追加・**JSON 取込（`handleImportJson` は `resetStore` が未永続化のため UI 層で明示永続化）** のすべてで永続化失敗を検知し、失敗時は更新前スナップショットへ `resetStore` ロールバック＋**Undo/Redo 積載を取り消し**＋`role="alert"` を表示する。
4. **クリップボードコピー**：
   - `navigator.clipboard?.writeText` 不在・同期例外・非同期拒否・`onCopyText` 例外のすべてで成功誤表示せず、既存成功タイマーをクリアした上で `role="alert"` を表示する。世代トークンにより過去の成功タイマーが最新エラー表示を消去しないこと。
   - `StyleConsistencyPanel` の `handleExecuteHandoff` で `onCopyText` が例外／Promise 拒否を投げた場合、送信記録（`externalHandoffLog`・永続化）自体は成功確定のまま維持し、**「送信記録は保存しましたがコピーに失敗しました」の `role="alert"` 警告**を表示する。
5. **ダウンロード Blob URL**：
   - クリック／生成例外時は `try/finally` で `link.remove()` を実行して孤立 `<a>` を残さず、即座に `URL.revokeObjectURL` を実行して `role="alert"` で通知する。正常時は遅延タイマーで解放し、連続実行でも `Set`/`Map` で個別追跡し、アンマウント時に未解放分をすべて `clearTimeout` + `revokeObjectURL` する。

### シナリオ 5：`(op, targetId)` 操作別マイクロタスクロック・例外ロールバック・`<StrictMode>` Undo/Redo 耐性・状態初期化
1. **`(op, targetId)` マイクロタスクロック**：同期操作（保存・削除・お気に入り・適用・一括操作・取込・Undo/Redo・コピー等）は同一ティック内の同じ `(op, targetId)` 連打で 2 回目を抑止し Undo 二重積載を防ぐ。同一ティック内の別操作または別 `targetId` は非干渉で実行できること。例外発生時は `finally` でロックを即時解放し恒久ロックさせないこと。
2. **コールバック例外ロールバック**：`onChangeJobs` / `onStartBatch` / `onCancelBatch` / `onRetryFailed` / `onCopyText` が例外を投げた場合、UI 内部状態と専用 Undo/Redo 履歴を更新前へロールバックし、`role="alert"` で可視化すること。
3. **`<StrictMode>` 下の Undo/Redo 耐性・履歴整合**：
   - React `<StrictMode>` の二重実行および複数ストア操作を伴う `applySnapshot` / `handleImportJson` 後でも、専用 Undo/Redo 履歴が消失・二重積載されないこと（カウンタ `selfMutationPendingRef` に依存せず「自分が適用した `document` 参照」で識別する）。
   - **拒否された操作（例：未許可素材の `addEvaluationRecord` で `ok: false`）では `undoStack` へスナップショットを積まず、`redoStack` を消さず、外部更新検知フラグをリークさせないこと**。
   - **`applySnapshot` の完全復元**：`selectedDestinationId`・`includedExtraItemIds`・`splitPercent` も含めて欠落なく復元し、復元時は Undo/Redo の案内バナーを明確に表示すること。
4. **`useId()` 一意化と重複耐性 React key**：複数インスタンス同時マウントでも `id` / `aria-describedby` が重複しないこと。一覧描画（`duplicateWarnings` / `visibleJobs` / `visiblePolicies` / `filteredScenes` / `cutExceptions` / `handoffPreflight.items` / `externalHandoffLog`）では**一意時は素の ID を保ち、重複時のみ出現連番を付与する**方式で React 重複 key 警告（`console.error`）を 0 件にしつつ並び替え時のフォーカス維持と両立させる。
5. **対象切替時の全初期化＆同一対象外部更新時の下書き保護**：
   - `RenderQueuePanel`：`projectId` 切替時に全下書き・エラー・履歴・選択・`slotA`/`slotB`・進行中読込世代・コピータイマー・Escape 抑止フラグを完全初期化する。同一 `projectId` での外部 `jobs` 更新時は編集中の下書きを保護し、**外部で削除されたジョブの下書き・エラーのみ破棄**する。
   - `StyleConsistencyPanel`：`selectedSceneKey` 切替時は場面固有下書き（採用理由 `adoptionReasonInput`・確認メモ `aspectNoteDrafts`・場面エラー・コピータイマー・Escape 抑止フラグ）を初期化する。一方、文書単位の状態（評価記録フォーム下書き `eval*`・`exchangeText`・`sceneSearchQuery`・`sceneStatusFilter`）は場面切替で保持し、同一場面の外部更新時にも編集中の下書きを保護する。

## 観測可能な完了条件
- **実 DOM シナリオテスト（`src/scenarios/renderq-style-qa-1202.test.ts`）**：React 19 `createRoot` + `act`（`<StrictMode>` テスト含む）でシナリオ 1〜5 を網羅し全件 PASS・`console.error` / 重複 key 警告 0 件であること。
- **既存回帰契約テスト（9 ファイル）**：`render-queue-presets-1144`、`style-consistency-tools-899`、`render-queue-ops-713`、`render-queue-220`、`style-consistency-515`、`library-renderqueue-577`、`theme-contrast-552`、`ux-v19-polish-617`、`ux-v22-polish-635` がすべて PASS であること。
- **静的検査・ビルド（ZERO-RUST）**：対象ファイルの `npx biome check`、`npx tsc --noEmit`、`python3 scripts/arch-check.py`、`npx vite build` がすべて PASS であること。
- **実画面検証**：変更後の 3 サイズ × ライト・ダークで `scrollWidth <= clientWidth`、はみ出しゼロ、端数・10px 未満フォントゼロ、コンソールエラーゼロを確認し、変更前後を比較した赤枠・吹き出し付き画像を PR 本文へ添付すること。
