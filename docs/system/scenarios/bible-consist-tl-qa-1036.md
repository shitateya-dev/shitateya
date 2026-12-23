# 利用者シナリオ：設定資料の整合性検査と物語年表の安全性・操作性・視認性 QA（Issue #1036）

## 対象者と目的
- **対象者**：シリーズ映像・物語制作者（監督・設定担当）
- **状況**：設定資料ワークスペースの「整合性検査」画面で指摘の確認・例外登録・比較評価記録・レポート書出／判断 JSON 共有を行う場面、および「物語年表」画面で出来事・状態履歴の追加・順序変更影響確認・カット時点確定・検索絞り込み・書出／共有を行う場面。
- **目的**：全角や範囲外の数値・不正名称入力、日本語変換中の確定や取消キー操作、連打や作品切替、書出・読込・保存失敗があっても、設定判断の取り違えや無言失敗、ショートカット封鎖なく、明暗どちらの画面テーマ・どの画面幅でも安心して作業を続けられること。

## ボーイスカウト整理判断
- 整合性検査画面・物語年表画面の双方に閉じた局所対応とし、ストア・エンジン・共通ヘルパー・Rust 側・他コンポーネントへの変更は行わない。

## 検証シナリオ

### シナリオ 1：比較評価フォームの数値・名称検証と全角正規化・復元
1. 整合性検査画面で「比較評価・採否」タブを開く。
2. 全 8 つの数値欄は `type="text"`・`inputMode="numeric"`（件数 4 欄）または `inputMode="decimal"`（時間 4 欄）の文字入力欄とし、既存の `htmlFor`/`id` 紐づけを維持し、下書き文字列を同ティック参照（`draftRef`）と同期する。
3. 全角数字・全角小数点・全角空白（例：`２`、`１２．５`）を入力して確定すると半角正規化され記録対象になる。
4. 以下の不正入力はエンジン側の無言補正に委ねず UI 層で拒否し、直前の有効値へ DOM 上の `input.value` を復元、記録件数を増やさず、`role="alert"`（`data-testid="consistency-eval-error"`）を表示する。同時に直前の成功通知バナー（`actionFeedback`）は消去し、成功と警告の同時表示を防ぐ。
   - 件数 4 欄：整数 `0`〜`99999` のみ許可。小数（`1.5`）・負値（`-1`）・範囲外（`100000`）は拒否。
   - 時間 4 欄：`0`〜`99999`、小数第 1 位まで許可。小数第 2 位以上（`12.56`）・負値・範囲外は拒否。
   - 全 8 欄共通：長音符（`ー`）・指数表記（`1e3`）・16 進表記（`0xff`）・末尾ゴミ（`12分`）・先頭 `+`・カンマ・`Infinity`・`NaN`・空白のみ・制御文字は拒否。
   - 不正時は該当欄に `aria-invalid="true"` を付与し、`aria-describedby="consistency-eval-error"` でエラー理由へ紐づける。
5. テキスト入力境界（両パネル共通）：
   - 整合性検査：対象見本名（必須・空白のみ拒否・既定名への無言フォールバック禁止・160 文字上限・制御文字拒否）、権利メモ（300 文字上限・制御文字拒否）、所見メモ（400 文字上限・制御文字拒否）、例外理由（必須・空白のみ拒否・400 文字上限・制御文字拒否）、判断メモ（400 文字上限・制御文字拒否）、カット名（必須・160 文字上限・制御文字拒否）、衣装／季節／映像／行動メモ（400 文字上限・制御文字拒否）、セリフ（2000 文字上限・改行／タブ以外の制御文字拒否）。
   - 物語年表：出来事タイトル（必須・160 文字上限・制御文字拒否）、作中の時期／時代（80 文字上限・制御文字拒否）、出来事概要（1000 文字上限・改行／タブ以外の制御文字拒否）、状態ラベル（必須・160 文字上限・制御文字拒否）、状態補足（500 文字上限・制御文字拒否）、迷い理由メモ（300 文字上限・制御文字拒否）。
   - `restricted` / `unlicensed` 指定での比較評価拒否時も、他欄の入力中下書きは保持する。記録成功時は `evalFormError` を消去し、`role="status"` の成功通知を表示する。
6. Enter で確定した直後にフォーカスアウトしても二重確定しない。Escape で編集を取り消すと直前有効値へ戻り、フォーカスアウト時に誤確定しない。日本語変換中（`isComposing` または `keyCode === 229`）とキー長押し（`event.repeat`）では確定・取消が誤発火しない。

### シナリオ 2：補助フォーム・共有引き出し・プレビューの LIFO Escape 整合とショートカット封鎖ゼロ
1. 対象オーバーレイ一覧：
   - 整合性検査：「レポート・共有」引き出し（`showExchangeDrawer`：`isConfigured && activeSubView === "findings"` 時のみ）、「検査対象カットを手動追加」フォーム（`showAddDraftForm`：`isConfigured && activeSubView === "cuts"` 時のみ）。
   - 物語年表：「書出・共有」引き出し（`showExchangeDrawer`：`scopedEvents.length > 0` 時のみ）、「出来事を追加」フォーム（`showAddEventForm`：空状態から開いた場合も含め表示中）、「状態・知識を追加」フォーム（`showAddFactForm`：`scopedEvents.length > 0 && inspectorTab === "event_facts"` 時のみ）、順序変更事前確認カード（`pendingReorder`：`scopedEvents.length > 0 && reorderPreview && !reorderPreview.isNoOp` 時のみ）。
2. いずれかが複数開いている間に Escape を押すと、`registerModalEscapeHandler` の LIFO 順で最も新しく登録された 1 枚のみ閉じる。同一キー長押し（`event.repeat`）による連続クローズを防ぐガードを各パネル内ハンドラにも備える。
3. 非表示状態・タブ切替後・別サブビュー／インスペクタタブ切替後・空状態切替後・`isNoOp` 順序変更後・アンマウント後に `hasActiveModalEscapeHandler()` が `false` に戻り、スタジオ全体のショートカットを封鎖しない。
4. 検索欄（整合性検査・物語年表）にフォーカスがあり文字が入っている状態で Escape（非変換中・非長押し）を押すと、`stopPropagation()` と `stopImmediatePropagation()`（ネイティブ）で上位ハンドラより先に検索条件をクリアする。検索欄が空のときは遮断せず、上位のオーバーレイ解除へ委譲する。
5. `window` の `blur` イベントでは編集中テキスト（比較評価数値／メモ、検索欄、例外理由・判断メモ、各追加フォーム、JSON 入力欄）を消去しない（個別欄の `onBlur` 確定とは明確に分離する）。

### シナリオ 3：処理中・無効状態・ファイル読込／書出・クリップボードの排他と失敗通知
1. レポート／年表のコピーは ref ロックで連打・多重送信を防ぎ、`navigator.clipboard` 自体が `undefined` の環境と `writeText` reject の双方で `role="alert"` の警告を表示する。
2. ファイル保存は二重起動を防止し、`URL.createObjectURL` 後の解放を遅延タイマーで実行し、アンマウント時にタイマーを清掃する（二重 `revoke`・例外・警告ゼロ）。保存処理中の例外発生時は `role="alert"` を表示する。
3. JSON ファイル読込は `event.currentTarget` を同期捕捉し、読込中の多重選択と「判断を反映／取り込み実行」ボタンの誤実行をロックする。`file.text` 未対応環境では `FileReader` へフォールバックする。容量上限（5 MB 超）や読込失敗時は `role="alert"` を表示し、直前に読み込んでいた古い `importJsonText` を消去して古い内容での誤取り込みを防ぐ。
4. 保存・反映アクション（カット手動追加、例外登録、出来事追加、状態追加、時点確定、JSON 取り込み）がストアから `null` や失敗を返した場合は、フォーム・下書きを消去せず `role="alert"` を表示する。
   - 物語年表には引き出し外にもトップレベル通知バナー（`data-testid="story-timeline-feedback-banner"`、`role="alert"` / `role="status"`）を設け、引き出しを閉じた状態での失敗・成功を可視化する。
   - JSON 取り込み（両パネル）でループ内の個別書き込みが一部または全件失敗した場合、無条件の `tone: "ok"` 表示を禁止し、失敗件数を含む `role="alert"` を表示する。
5. 無効状態のボタン（履歴なしの戻す／やり直す、先頭／末尾の順序移動、必須未入力時の送信、非同期処理中ロック）をクリックしてもストア更新・通知発生・例外が起きない。
6. 各パネル内の通知は単一状態で管理するかエラー／成功の同時残留を相互消去し、同一操作直後に `[role="alert"]` と `[role="status"]` が同時表示されない。

### シナリオ 4：作品切替・対象切替時の下書き清掃と古い非同期応答の遮断
1. 整合性検査は `scopeKey` および `context` の識別情報（`projectId` / `seriesId` / `sharedScopeId` / `episodeId`）の変化を検知した際（`WorldBibleWorkspace` 経由でなく単体マウントで `context` が変わった場合も含む）、以下を清掃し非同期世代トークンを進める。
   - 清掃対象：`exceptionReasonDraft`、`decisionNoteDraft`、`actionFeedback`、`searchQuery`、`dispositionFilter`、`showExchangeDrawer`、`exportFormat`、`importPolicy`、`importJsonText`、`importFileInputRef.current.value`、`exchangeFeedback`、`showAddDraftForm` とカット追加フォーム全項目、`evalFormError`、比較評価メモ、および **`lastSnapshotRef.current`**。
2. 物語年表も同様に `scopeKey` および `context` の識別情報変化を検知した際、以下を清掃し非同期世代トークンを進める。
   - 清掃対象：`showAddEventForm`、`showAddFactForm`、`newEvent*` / `newFact*` 全項目、`pendingReorder`、`confirmPhaseDraft`、`ambiguousCandidatesDraft`、`bindingNoteDraft`、`searchQuery`、`eventCategoryFilter`、`factKindFilter`、`showExchangeDrawer`、`exportFormat`、`importPolicy`、`importJsonText`、`importFileInputRef.current.value`、`exchangeFeedback`、`actionFeedback`。
3. 旧スコープで開始したクリップボードコピーやファイル読込（`file.text()` / `FileReader`）が切替後に遅延 **resolve しても reject しても**、新スコープの通知・`importJsonText`・busy ロック解除を汚染しない。
4. 対象切替時の混入防止：
   - 整合性検査：指摘の直接選択だけでなく、絞り込みや検索結果の変化によって `selectedFinding?.findingKey` が自動切替された場合も、`exceptionReasonDraft` と `decisionNoteDraft` を清掃する。
   - 物語年表：カットの直接選択だけでなく、削除・Undo によって `selectedCutResolved?.cut.clipId` が切り替わった場合も、`ambiguousCandidatesDraft` と `bindingNoteDraft` を清掃する。

### シナリオ 5：明暗テーマ・文字サイズ・無効状態・スマホ幅レイアウトと既存互換
1. 両パネルのソースに `10px` 未満・`10.5px`・`11.5px`、固定 hex / `rgba(...)`・`bg-[#...]`、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、`disabled:opacity-<100`、`var(--...)/<alpha>` が存在しない。
2. 両パネルの無効ボタンスタイル（`DISABLED_BTN_CLASS`）を `disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100` に統一し、`disabled` を持つ全ボタンに通常時の `border` を予約する。
3. 物語年表画面はデスクトップ／ノート PC（`lg` 以上）で 3 カラムを維持しつつ、390px スマートフォン幅では縦積み（`grid-cols-1`）へ切り替え、横はみ出しと極端な文字折り返しを解消する。通知バナーの「閉じる」ボタンに `shrink-0 whitespace-nowrap` を付与し折り返しを防ぐ。
4. 既存の整合性検査・物語年表・デザイン品質テスト（`story-consistency-514`、`consistency-tools-848`、`story-timeline-512`、`story-timeline-tools-858`、`ux-v25-polish-649`）がすべて退行せず通過する。

## 観測可能な完了条件（検証手段の役割分担）
- **最小 DOM ハーネス（`src/scenarios/bible-consist-tl-qa-1036.test.ts`、`dist/assets` 非依存・React 19 `createRoot` + `act`）**：シナリオ 1〜4 の全実イベント動作、数値・文字境界と復元、`aria-invalid` / `role="alert"` / `role="status"` 排他、LIFO Escape と `hasActiveModalEscapeHandler()` 残留ゼロ、検索 Escape 優先、`window` `blur` 非消去、非同期 resolve/reject 世代遮断・排他ロック・`FileReader` フォールバック・遅延解放タイマー清掃、作品／対象切替清掃、無効ボタン操作無影響、静的スタイル／トークン走査を検証し、全件 PASS・`act` 警告 0 件・Biome 0 エラー 0 警告であること。
- **実 Chrome 検証（1920・1280 Dark/Light・390）**：通常表示・整合性検査 3 タブ（特に比較評価表）・引き出し開閉・長文エラー表示・物語年表の空状態／順序変更プレビュー表示において、`scrollWidth <= clientWidth`、文字やボタンの縦崩れ・見切れなし、通常／選択／無効／警告／成功状態の算出コントラスト比（Dark / Light とも視認性破綻なし、本文・バッジは AA 4.5:1 基準確認）を実画面で目視・計測し、変更前後スクリーンショットを PR へ添付すること。
- **静的／全体検査**：`pnpm typecheck`、`python3 scripts/arch-check.py`、`pnpm build` が全 PASS すること。
