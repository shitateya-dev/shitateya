# デジタルタイムシート編集画面・カット版比較レビュー画面 全面 UX・安全性・視認性 QA 利用者シナリオ (Issue #1154)

## 目的

作画・演出担当者がデジタルタイムシート編集画面（`XdtsTimesheetStudioModal`）およびカット版比較レビュー画面（`CutReviewComparePanel`）を利用する場面で、実画面で観測された表示重なり・狭幅レイアウト崩壊・誤入力・無言失敗・非同期競合・資源解放漏れを解消し、すべての画面幅（1920px / 1280px / 390px）と両テーマ（ダーク／ライト）で安全に操作できる状態にする。

## 変更許可ファイル（厳密 4 ファイル）

- `docs/system/scenarios/xdts-review-qa-1154.md`
- `src/features/timesheet/XdtsTimesheetStudioModal.tsx`
- `src/features/storyboard/CutReviewComparePanel.tsx`
- `src/scenarios/xdts-review-qa-1154.test.ts`

非接触: `TopBar.tsx`、`StoryboardWorkspace.tsx`、`xdtsEngine.ts`、`xdtsTimesheetExport.ts`、`xdtsSession.ts`、`cutReviewEngine.ts`、`cutReviewExport.ts`、`theme.css`、Rust 側全般。

## ボーイスカウト整理判断

- **結論**: 局所対応（先行別 Issue 切り出しなし）
- **根拠**: 2 画面内の安全な修正に限定する。巨大画面のコンポーネント分割、親ヘッダーからのモーダル配置移動、共有パック永続化失敗の公開契約拡張は本丸の取り消し単位に含めると波及が大きいため将来別 Issue 候補とする。親ヘッダーの重ね合わせ文脈によるサブバー被りは、タイムシートモーダル側でブラウザ実行時のみ `createPortal(..., document.body)` を使うことで局所的に解消する（SSR 環境では通常ツリーを返し互換性を維持する）。

## 既存テストとの互換制約（事前確認済み）

1. `xdts-timesheet-tools-900.test.ts`: 裸の `hover:brightness-\d+` 0 件、`text-[9px]` / `text-[9.5px]` / `disabled:text-[var(--text-muted)]` 0 件、`重複時` 単一出現、`disabled:text-[var(--text-secondary)]` および `disabled:opacity-100` 維持。
2. `xdts-roundtrip-491.test.ts`: `SYMBOL_NULL_CELL` / `fieldId` / `bg-[#` / `text-[#` / `text-white` 非露出、主要 `data-testid` と日本語ラベル維持。
3. `ux-v18-polish-613.test.ts`: `parseStrictXdtsFrameInput` の公開契約維持、重複列見出し（`体（体）` 等）なし。
4. `cut-review-tools-881.test.ts`: `(?<!enabled:)hover:brightness-` 0 件、`disabled:opacity-\d+` 0 件、10px 未満文字 0 件、`text-white` / `border-white` / `bg-black/75` 非使用、`idAliasMapRef` 維持、`重複時:` 単一出現。
5. `ux-v21-polish-630.test.ts`: `CutReviewComparePanel` の描画 HTML に `enabled:hover:brightness-110` が含まれること（既存回帰契約として維持し、他箇所では不要な明度ホバーを増やさない）。
6. `studio-canvas-manip-qa-692.test.ts`: `CutReviewComparePanel` で生の `window.addEventListener("keydown", ...)` を使わないこと、3 比較ステージすべてに `onPointerCancel=` / `onLostPointerCapture=` を保持すること、`isImeComposingStudioKey` を 3 箇所以上で使うこと。

## 利用者シナリオ

### シナリオ 1: 最前面表示と 3 サイズ（1920px / 1280px / 390px）・両テーマ（ダーク／ライト）のレイアウト・視認性

- **操作**:
  1. デジタルタイムシート編集画面を 1920px ダーク・1280px ダーク／ライト・390px ダークで開き、サンプルを読み込んでヘッダーの閉じるボタン・検索欄・表・各操作欄を確認する。
  2. カット版比較レビュー画面を同 4 条件で開き、並べて比較／スプリット／交互切替・修正指示一覧・新規登録欄を確認する。
  3. 比較画面で読み込みに失敗する壊れた画像 URL を持つ版を表示し、続いて別の正常な版または別 URL へ切り替える。
- **期待結果**:
  - デジタルタイムシートモーダルのヘッダー・タイトル・閉じるボタンが背面のサブバーに隠れず、クリック可能（`elementFromPoint` がモーダル内の閉じるボタン自身または子要素に一致）。
  - 両画面の全 4 条件で `document.documentElement.scrollWidth - clientWidth === 0` かつ、横スクロール専用コンテナ（表本体・書出プレビュー）以外の内部クリップ・親外はみ出し 0px、コンソールエラー／ページエラー 0 件。
  - 390px でタイムシート表およびカット比較ビューアーが縦積み＋1 列構成で十分な幅を確保し、縦 1 文字崩れ・0px 潰れが起きない。
  - 固定色（`bg-black` / `bg-white` / `text-white`）と端数・極小フォントを排除し、無効化されうる全主要ボタンに境界線が常時予約されている。
  - 壊れた比較画像は無限ループせず日本語の読み込み失敗代替表示になり、別版・別 URL 切替時に代替状態がリセットされて再試行される。
- **偽グリーン防止**:
  - 文字列検索やクラス名確認だけで終わらせず、実 Chrome 上の `getBoundingClientRect()`・`elementFromPoint()`・`scrollWidth` および実 DOM での画像 `error` イベント発火後の再表示を検証する。

### シナリオ 2: 入力検証・下書き保持・通知ロール排他・エラー解除

- **操作**:
  1. タイムシート画面で「空白のみ」「制御文字入り」「5 MB UTF-8 境界ちょうど（`5,242,880` バイト）および 1 バイト超過（`5,242,881` バイト、日本語マルチバイト含む）」を貼り付け読込・共有 JSON 読込・ファイル選択へ入力する。
  2. コマ番号入力（`type="text"`＋`inputMode="numeric"`）に空文字・非数値（`12abc`）・小数（`12.5`）・範囲外（`0` / `999`）・制御文字を入力して適用・Enter 確定し、その後有効値へ書き換える。
  3. 用意済みの絵入力欄・検索欄に制御文字や長さ上限超過の文字列を入力する（`maxLength` による無言切り捨ては使わない）。
  4. 比較画面で新規修正指示・インライン編集・返信（担当者・本文）・新版登録（タイトル・メモ・参照設定版・参照脚本版）・検索欄・共有 JSON 欄に空白のみ・制御文字・長さ超過・5 MB UTF-8 超過を入力し、エラー表示後に修正して再入力する。
- **期待結果**:
  - 不正入力はすべて無言無視・サイレント補正せず、日本語の明示的な警告を表示し、入力中の下書きが保持される。
  - 警告／エラーは `role="alert"`、成功／案内は `role="status"` を用い、同一メッセージが両方のロールを同時保持しない。エラー訂正・該当欄の編集開始で `role="alert"` が即解除される。
  - 5 MB UTF-8 境界ちょうど（`5,242,880` バイト）はサイズ超過で拒否されず、`5,242,881` バイト（マルチバイト文字によるバイト超過含む）は読み込み前に確実に拒否される。
  - `FileReader` によるファイル読み込みで `onerror` / `onabort` / 非文字列結果 / サイズ超過が発生しても無言失敗せず `role="alert"` で案内し、既存下書きと編集済み状態を壊さない。
  - 比較画面の新版登録で画像ファイルを添付後に解除（「画像解除」）でき、無効データ・非画像 MIME・サイズ超過も明示警告される。
  - タイムシートの共有 JSON 取込で有効件数 0 件かつ無効件数のみ（`added === 0 && overwritten === 0 && skipped === 0 && invalidEntries > 0`）のときは成功ではなく警告として案内する。
- **偽グリーン防止**:
  - JavaScript の文字列 `.length` ではなく `TextEncoder().encode(...).byteLength` で日本語マルチバイト境界を検証する。
  - `maxLength` 属性が入力欄に存在しないことを確認し、超過文字列がそのまま下書きに残ったうえで警告が出ることを実 DOM で確認する。

### シナリオ 3: 日本語変換中（IME）・キーリピート保護・Escape 後入れ先出し（LIFO）・背景クリック厳密ガード

- **操作**:
  1. タイムシートのコマ番号欄、比較画面の検索欄・インライン編集欄・返信欄・新規指示欄で `isComposing: true` または `keyCode: 229` の Enter / Escape および `repeat: true` の Enter を送信する。
  2. タイムシートモーダルで、検索語句あり＋共有ドロワー開＋入力欄フォーカス状態から Escape を順番に押す。
  3. タイムシートモーダルの背景に対し、モーダル内押下→背景解放、右ボタン押下→解放、`pointercancel`、異なる `pointerId` の押下／解放を行い、最後に背景押下→同一 `pointerId` 背景解放を行う。
  4. 比較画面で検索語句入力中に Escape を押し、インライン編集欄・返信欄でも Escape を押す。
- **期待結果**:
  - IME 変換中（`isComposing` または `keyCode: 229`）と `repeat: true` では確定・閉じる・検索クリアのいずれも発火しない。
  - タイムシートモーダルは登録済み `window` capture phase の Escape LIFO を通じて、①検索欄にフォーカス中かつ検索語ありなら検索クリア、②その他の入力欄にフォーカス中ならフォーカス解除（下書き保持）、③検索語が残っていれば検索クリア、④共有ドロワーが開いていれば閉鎖、⑤最後にモーダル閉鎖の順で処理される。
  - 背景クリックガードは左主ボタンでの背景押下＋同一 `pointerId` の背景解放のみで閉じ、内側からのドラッグ解放・右クリック・`pointercancel`・別 `pointerId` では閉じない。
  - 比較画面は生の `window.addEventListener("keydown", ...)` を使わず、各入力欄の `onKeyDown` で検索クリア・インライン編集取消・返信欄閉鎖を下書き保持のまま安全に行う。

### シナリオ 4: 非同期連打・世代トークン分離・クリップボード障害・一時 URL 遅延解放・アンマウント清掃

- **操作**:
  1. タイムシート画面と比較画面の両方で `navigator.clipboard` が未定義・`writeText` 非関数・Promise 拒否の 3 パターンを順に試す。
  2. クリップボードコピーを 2 回連続実行し、1 回目の Promise が 2 回目の完了後に遅れて解決・拒否するように制御する。
  3. タイムシートのファイル読込・共有 JSON ファイル読込・比較画面の新版画像ファイル読込を A（遅延）→ B（先行完了）の順で連続実行し、続いてモーダル閉鎖またはアンマウント後に A を完了させる。
  4. タイムシートの差分レポート保存および XDTS 書き戻しを実行し、`URL.createObjectURL` / `URL.revokeObjectURL` の呼び出しタイミング、失敗時のエラー通知、およびアンマウント時の 1 回限り解放を検証する。
- **期待結果**:
  - クリップボード未定義・非関数・拒否のいずれでも無言失敗せず、`role="alert"` で失敗理由を表示する。
  - 世代トークンにより、遅れて返った 1 回目のコピー結果・ファイル読込 A・画像読込 A が 2 回目や閉鎖後の状態を上書きしない。
  - 書き出し用一時 URL はクリック直後に同期解放せず遅延タイマーで解放し、アンマウント時に未解放分を 1 回だけ確実に `revokeObjectURL` する。`Blob` / `URL.createObjectURL` が例外を投げた場合は「保存しました」と誤表示せず `role="alert"` で失敗を案内する。
  - 非表示（`open: false`）遷移時・アンマウント時にコピー表示タイマーと保留読込世代が確実に清掃され、アンマウント後の state 更新・`act` 警告が発生しない。

### シナリオ 5: React key・SVG マーカー ID 一意性・自己更新カウンター整合・回帰非退行

- **操作**:
  1. タイムシートで複数テーブル由来の同種・同名未対応項目、同一 `titleJa` を含む保存比較案、複数の変更差分行を描画する。
  2. 比較画面で比較 A・比較 B（およびスプリットの左・右）に**同一の版**を選択し、図形注釈・矢印マーカーを描画する。
  3. 比較画面で新規登録コールバックや文面編集コールバックが失敗（`null` / `false`）を返した直後に、親から外部差し替えの `annotations` を渡して Undo スタックが正しくリセットされることを確認する。また JSON 一括取込で複数件が 1 レンダーにまとめて反映された直後の外部差し替えでも正しくリセットされることを確認する。
  4. 実 DOM テスト全体の `afterEach` で React の `act(...)` 警告・重複 key 警告・予期しない `console.error` が 0 件であることを確認する。
- **期待結果**:
  - 重複 React key 警告が 0 件。
  - 同一版を比較 A/B に選んだ場合も、SVG `<marker id>` がDOM内で重複しない。
  - `selfMutationPendingRef` がコールバック失敗や同期一括取込で残留せず、次の外部差し替えで履歴が安全にリセットされる。
  - 既存の timesheet / cut-review / storyboard 関連回帰テストおよび静的検査（Biome・TypeScript・`arch-check.py`・`pnpm build`）がすべて PASS。
