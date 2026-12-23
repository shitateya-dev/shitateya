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
  - 既存テストで要求される単一ラベル（「方針重複時の扱い」1 回のみ、「重複時:」1 回のみ、「重複時の扱い」0 回）および `--text-muted` / 裸 `hover:brightness-` / 10px 未満 / `disabled:opacity-<100` / 直色 / `text-white` 禁止を厳守する。

## 検証シナリオ

### シナリオ 1：狭幅（390px / 1280px）・大画面（1920px）とライト・ダーク両テーマの視認性・はみ出しゼロ
1. 実 Chrome（Vite dev server）で、レンダーキュー管理画面（複数ジョブ・運用方針ドロワー展開・2案比較記録済み）および見本統一・整合性評価パネル（書出・共有ドロワー展開）を、1920×1080・1280×800・390×844 の 3 サイズ × ライト・ダーク両テーマで表示する。
2. 全条件で以下を外部から観測できること。
   - 文書ルートおよび対象 2 パネルで横はみ出しがないこと（`scrollWidth <= clientWidth`）。
   - 主要ボタン・タブ・入力欄・`<select>` の矩形がパネル境界から飛び出さないこと。
   - 実描画フォントサイズに 10px 未満および端数 px（`10.5px` / `11.5px` 等）が **0 件**であること。
   - コンソールエラー・未処理例外が **0 件**であること。
3. 対象 2 画面のソースにおいて、以下が **0 件**であること。
   - 10px 未満・端数 px フォント（`text-[10.5px]`、`text-[11.5px]`、`text-[9px]` 等）。
   - 直書き固定色（`#[0-9a-fA-F]{3,8}`、`text-white` 等）、`--text-muted`、半透明背景／境界修飾（`/[0-9]+` の透明度付きトークン）。
   - `disabled:opacity-100` 以外の `disabled:opacity-*`、`hover:opacity-*`、裸 `hover:brightness-*`。
   - `truncate` クラス（すべて `break-words` と `min-w-0` で折り返し可能にする）。
   - 狭幅グリッドの固定多列（390px で窮屈になる `grid-cols-2` / `grid-cols-3` / `grid-cols-4` には `grid-cols-1 sm:...` または `grid-cols-2 sm:...` のレスポンシブ段階を適用する）。

### シナリオ 2：IME 変換保護・キー長押し保護・Escape 優先順位（LIFO 1 枚閉鎖）
1. **IME 変換保護**：すべてのテキスト入力・数値入力・検索欄・textarea・タブ・ボタンにおいて、`isComposing: true` / `nativeEvent.isComposing: true` / `keyCode === 229` 中の `Enter` / `Escape` / `Delete` / `Backspace` で確定・適用・削除・取消・閉鎖が誤発火しないこと。
2. **キー長押し保護**：`e.repeat === true` のとき、すべての入力欄・textarea・タブ・ボタン・Escape 処理で重複実行や連続閉鎖を抑止すること。
3. **Escape 処理と非消費**：
   - 新規の `window.addEventListener("keydown")` は増やさず、既存のモーダル Escape スタック（`registerModalEscapeHandler`）またはパネルの `onKeyDown` と協調させる。
   - ドロワーも可視通知も閉じた状態のときは `Escape` を登録・消費しないこと（上位モーダルがそのまま閉じる）。
   - 複数ドロワー／通知が開いているときは **LIFO 順で 1 回につき 1 枚だけ**閉じること。
   - `<select>` フォーカス中や IME 変換中・長押し時は `Escape` を素通りさせること。
   - 数値・テキスト下書き編集中に `Escape` を押した場合は、直前有効値へ復帰しエラー表示を消去し、直後の `blur` を抑止した上で次回以降の正当な `blur` 確定を妨げないこと。

### シナリオ 3：生文字列下書き保持・全角正規化・厳密検証・エラー可視化・直前有効値復帰
1. **入力欄共通**：`maxLength` 属性を付けず、UTF-16 `.length` で長さ検査する。制御文字（C0 `0x00-0x1f` / C1 `0x80-0x9f` / DEL `0x7f` / `\u2028` / `\u2029` / `\ufeff`）を拒否する（単行入力・検索・出力名）。違反時は無言切り詰め・無言保存せず、対象入力欄へ `aria-invalid="true"` + 有効な `aria-describedby`（非エラー時は未付与）を付与し、`role="alert"` + `aria-live="assertive"` で理由を表示する。
2. **レンダーキュー管理画面の入力欄**：
   - 運用方針名（必須・1〜48 文字・制御文字拒否）、運用方針メモ（任意・0〜160 文字・制御文字拒否）、一括命名ルール（必須・1〜80 文字・制御文字拒否）。
   - インライン出力ファイル名（各ジョブ別下書き保持・必須・1〜200 文字・制御文字拒否・パストラバーサル `..` 拒否）。不正値では `onChangeJobs` を呼ばず、Escape / blur で直前有効値へ復帰する。
   - 検索欄（キュー検索・運用方針検索）：制御文字拒否時に `aria-invalid="true"` + `role="alert"`、全角空白正規化。
3. **見本統一・整合性評価パネルの入力欄**：
   - 評価記録フォームの 8 つの数値欄（準備・手直し・見落とし・誤指摘の各通常／支援）：`type="text"` + `inputMode="numeric"` に変更し、生文字列下書きを保持する（`"12."` や `"０"` などの途中入力を破壊しない）。全角数字・全角符号・全角小数点を半角正規化し、厳密正規表現で非負有限整数（`0`〜`1_000_000`）を判定する。空文字・`"12.5"`・`"-1"`・`"1e3"`・`"12abc"`・`NaN`・`Infinity` は個別 `aria-invalid="true"` + `role="alert"` で送信を阻止し、Escape / blur で直前有効値へ復帰する。
   - 評価記録フォームのテキスト欄（場面名・使用見本名・対象人物/商品名）：必須・1〜120 文字・制御文字拒否。
   - 採用・取消理由（任意・0〜500 文字・制御文字拒否）、4観点確認メモ（場面／観点ごとの下書き・0〜500 文字・制御文字拒否・不正時はストア未反映＋Escape 復帰）、場面検索欄（制御文字拒否）。
4. **通知ロール切替**：エラー・警告時は `role="alert"` + `aria-live="assertive"`、成功・案内時は `role="status"` + `aria-live="polite"` を動的に切り替える。

### シナリオ 4：JSON 読み込み・書き出し・永続化失敗・クリップボード・Blob URL の厳密防御
1. **JSON 取込共通検証（構成テンプレート JSON・運用方針パック JSON・検品共有 JSON）**：
   - UTF-8 バイト長上限（`1_048_576` バイト = 1 MiB）超過を拒否する。
   - 非再帰スタック走査で深さ上限（64）・ノード数上限（10,000）超過を拒否する。
   - プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`）を拒否する。
   - **オブジェクトキーの制御文字は拒否**し、**文字列値は既存のサニタイズ互換**（`#899` / `#1144` の Dirty 値サニタイズ契約を壊さない）を維持する。
   - 非有限数値（`Infinity` / `-Infinity` / `NaN` になる極端値）を拒否する。
   - 重複 `id` / `name` / 場面名 / 評価キーを検出した場合に警告し、複数警告があるときは**全件を連結表示**する。
   - **0 件取込**（追加・上書き・改名がいずれも 0 件）時はエラー扱いとし、**入力中の下書きテキストを保持**したまま `aria-invalid="true"` + `role="alert"` を表示する。
2. **ファイル読込（`RenderQueuePanel` の構成 JSON・方針パック JSON）**：
   - キャンセル（`files.length === 0`）時は既存下書き・通知を保持する。
   - 拡張子 `.json`（大小不問）以外・非 JSON MIME・0 バイト・1 MiB 超を拒否し、既存下書きを保護する。
   - 読込世代トークンで、手動編集・別ファイル選択・プロジェクト切替・アンマウント後の遅延解決結果を完全に破棄する。
3. **永続化失敗検知＆ロールバック**：
   - `localStorage.setItem` が例外（`QuotaExceededError` 等）を投げた場合、無言で状態を進めず直前状態へロールバックし、`role="alert"` で失敗理由を表示する（`RenderQueuePanel` の方針保存・お気に入り・削除・取込、および `StyleConsistencyPanel` の更新・採否・評価追加・取込）。
4. **クリップボードコピー**：
   - `navigator.clipboard?.writeText` 不在・同期例外・非同期拒否・`onCopyText` 例外のすべてで成功誤表示せず、既存成功タイマーをクリアした上で `role="alert"` を表示する。世代トークンにより過去の成功タイマーが最新エラー表示を消去しないこと。
5. **ダウンロード Blob URL**：
   - クリック／生成例外時は即座に `URL.revokeObjectURL` を実行し、`role="alert"` で通知する。正常時は遅延タイマーで解放し、連続実行でも個別追跡し、アンマウント時に未解放分をすべて `clearTimeout` + `revokeObjectURL` する。

### シナリオ 5：`(op, targetId)` 操作別マイクロタスクロック・例外ロールバック・`<StrictMode>` Undo/Redo 耐性・状態初期化
1. **`(op, targetId)` マイクロタスクロック**：同一ティック内の同じ `(op, targetId)` の連打は 2 回目を抑止し Undo 二重積載を防ぐ。同一ティック内の別操作または別 `targetId` は非干渉で実行できること。例外発生時は `finally` でロックを即時解放し恒久ロックさせないこと。
2. **コールバック例外ロールバック**：`onChangeJobs` / `onStartBatch` / `onCancelBatch` / `onRetryFailed` / `onCopyText` が例外を投げた場合、UI 内部状態と専用 Undo/Redo 履歴を更新前へロールバックし、`role="alert"` で可視化すること。
3. **`<StrictMode>` 下の Undo/Redo 耐性**：React `<StrictMode>` の二重実行および複数ストア操作を伴う `applySnapshot` / JSON 取込後でも、専用 Undo/Redo 履歴が消失・二重積載されないこと。
4. **`useId()` 一意化と重複耐性 React key**：複数インスタンス同時マウントでも `id` / `aria-describedby` が重複せず、重複 `id` や重複警告パスを含む一覧描画でも React 重複 key 警告（`console.error`）が 0 件であること。
5. **対象切替時の全初期化＆同一対象外部更新時の下書き保護**：
   - `RenderQueuePanel`：`projectId` 切替時に全下書き・エラー・履歴・選択・進行中読込世代・コピータイマーを完全初期化する。同一 `projectId` での外部 `jobs` 更新時は編集中の下書きを破壊しない。
   - `StyleConsistencyPanel`：`selectedSceneKey` 切替時に場面固有下書き（採用理由・確認メモ・エラー）・コピータイマーを初期化する。同一場面の外部更新時は編集中の下書き・評価フォーム下書きを保護する。

## 観測可能な完了条件
- **実 DOM シナリオテスト（`src/scenarios/renderq-style-qa-1202.test.ts`）**：React 19 `createRoot` + `act`（`<StrictMode>` テスト含む）でシナリオ 1〜5 を網羅し全件 PASS・`console.error` / 重複 key 警告 0 件であること。
- **既存回帰契約テスト（9 ファイル）**：`render-queue-presets-1144`、`style-consistency-tools-899`、`render-queue-ops-713`、`render-queue-220`、`style-consistency-515`、`library-renderqueue-577`、`theme-contrast-552`、`ux-v19-polish-617`、`ux-v22-polish-635` がすべて PASS であること。
- **静的検査・ビルド（ZERO-RUST）**：対象ファイルの `npx biome check`、`npx tsc --noEmit`、`python3 scripts/arch-check.py`、`npx vite build` がすべて PASS であること。
- **実画面検証**：変更後の 3 サイズ × ライト・ダークで `scrollWidth <= clientWidth`、はみ出しゼロ、端数・10px 未満フォントゼロ、コンソールエラーゼロを確認し、変更前後を比較した赤枠・吹き出し付き画像を PR 本文へ添付すること。
