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
- **根拠**: 2 画面内の安全な修正に限定する。巨大画面のコンポーネント分割、親ヘッダーからのモーダル配置移動、共有パック永続化失敗の公開契約拡張は本丸の取り消し単位に含めると波及が大きいため将来別 Issue 候補とする。親ヘッダー（`z-30`）の重ね合わせ文脈によるサブバー被り・ドロップダウン（`z-[80]`）重なりは、タイムシートモーダル側でブラウザ実行時のみ `createPortal(..., document.body)` かつ `z-[90]` を使うことで局所的に解消する（SSR 環境では通常ツリーを返し互換性を維持する）。

## 既存テストとの互換制約（事前確認済み）

1. `xdts-timesheet-tools-900.test.ts`: 裸の `hover:brightness-\d+` 0 件、`text-[9px]` / `text-[9.5px]` / `disabled:text-[var(--text-muted)]` 0 件、`重複時` 単一出現、`disabled:text-[var(--text-secondary)]` および `disabled:opacity-100` 維持。
2. `xdts-roundtrip-491.test.ts`: `SYMBOL_NULL_CELL` / `fieldId` / `bg-[#` / `text-[#` / `text-white` 非露出、主要 `data-testid` と日本語ラベル維持。
3. `ux-v18-polish-613.test.ts`: `parseStrictXdtsFrameInput` の公開契約維持、重複列見出し（`体（体）` 等）なし。
4. `bezier-modals-manip-qa-735.test.ts`: `XdtsTimesheetStudioModal` の SSR 互換描画（`data-testid="xdts-modal"`）維持。
5. `cut-review-tools-881.test.ts`: `(?<!enabled:)hover:brightness-` 0 件、`disabled:opacity-\d+` 0 件、10px 未満文字 0 件、`text-white` / `border-white` / `bg-black/75` 非使用、`idAliasMapRef` 維持、`重複時:` 単一出現。
6. `cut-review-workflow-562.test.ts`: 3 比較モード・`0f / 90f`・`annotation-form-frame-input` の `max="89"` 属性・図形注釈・返信スレッド・内部 ID 非露出の維持。
7. `ux-v21-polish-630.test.ts`: `CutReviewComparePanel` の描画 HTML に `enabled:hover:brightness-110` が含まれること（既存回帰契約として維持し、他箇所では不要な明度ホバーを増やさない）。
8. `studio-canvas-manip-qa-692.test.ts`: `CutReviewComparePanel` で生の `window.addEventListener("keydown", ...)` を使わないこと、3 比較ステージすべてに `onPointerCancel=` / `onLostPointerCapture=` を保持すること、`isImeComposingStudioKey` を 3 箇所以上で使うこと。

## 利用者シナリオ

### シナリオ 1: 最前面表示と 3 サイズ（1920px / 1280px / 390px）・両テーマ（ダーク／ライト）のレイアウト・視認性

- **操作**:
  1. デジタルタイムシート編集画面を 1920px ダーク・1280px ダーク／ライト・390px ダークで開き、①読込前画面、②サンプル読込後の通常編集画面、③`xdts-share-drawer` 展開時、④エラー表示時の各状態でヘッダー（見出し・`xdts-discard-btn`・閉じるボタン）・検索欄・表・フッター主要ボタンを確認する。
  2. カット版比較レビュー画面を同 4 条件で開き、①並べて比較、②スプリット、③交互切替、④新版登録ドロワー展開時、⑤書出・共有ドロワー展開時、⑥範囲外警告バナー表示時、⑦インライン編集・返信欄展開時を確認する。
  3. 比較画面の全 4 箇所の `<img>`（並べて比較 A/B・スプリット右/左・交互切替）で、「片側のみ破損 URL＋もう片側は正常」「同一 `versionId` のまま `mediaUrl` 変更時」「別版切替時」の挙動を確認する。
- **期待結果**:
  - デジタルタイムシートモーダルが `document.body` 直下の `z-[90]` オーバーレイとして描画され、`TopBar` の `z-30` サブバーおよび `z-[80]` メニュー群より前面に表示される。`elementFromPoint()` が閉じるボタン・`xdts-discard-btn`・ヘッダー見出し・フッター主要操作（表示領域内）に対してモーダル自身の要素を返す。
  - 両画面の全 4 条件で `document.documentElement.scrollWidth - clientWidth === 0` かつ、横スクロール専用コンテナ（表本体・書出プレビュー）以外の内部クリップ・親外はみ出し 0px、コンソールエラー／ページエラー 0 件。
  - 390px でタイムシート表およびカット比較ビューアーが縦積み＋1 列構成で全幅を確保し、縦 1 文字崩れ・0px 潰れが起きない。
  - 固定色（`bg-black` / `bg-white` / `text-white`）と端数・極小フォントを排除する（`createRevisedBoardVariantDataUrl` へ渡すプレースホルダー生成用の `accentHex: "#67e8f9"` は UI 配色ではないため対象外）。ライト表示で主要見出し・本文・バッジ・警告・主要／無効ボタンの境界線と文字コントラスト（WCAG AA 相当: 通常文字 4.5:1 以上）を維持し、無効化されうる全主要ボタンに境界線が常時予約されている。
  - 壊れた比較画像は `versionId:mediaUrl` 単位で管理され、片側の破損がもう片側の正常表示へ波及しない。`onError` は無限ループせず日本語の代替表示へ切り替わり、同一 `versionId` でも `mediaUrl` が変われば代替状態がリセットされて再試行される。
- **偽グリーン防止**:
  - 文字列検索やクラス名確認だけで終わらせず、実 Chrome 上の `getBoundingClientRect()`・`elementFromPoint()`・`scrollWidth`・ライト表示コントラスト実測、および実 DOM での画像 `error` イベント発火後の片側維持／URL 変更時リセットを検証する。

### シナリオ 2: 入力検証・下書き保持・通知ロール排他・エラー解除

- **操作**:
  1. タイムシート画面で「空白のみ」「制御文字入り」「5 MB UTF-8 境界ちょうど（`5,242,880` バイト：有効データ／無効形式の両方）」「1 バイト超過（`5,242,881` バイト、日本語マルチバイト含む）」を貼り付け読込・共有 JSON 読込・ファイル選択（`FileReader` 経路）へ入力する。
  2. タイムシートのコマ番号入力（`type="text"`＋`inputMode="numeric"`）に空文字・非数値（`12abc`）・小数（`12.5`）・範囲外（`0` / `999`）・制御文字を入力して適用・Enter 確定し、その後有効値へ書き換える。
  3. 用意済みの絵入力欄（複数列のうち 1 列を不正、もう 1 列を不正→片方だけ修正）・検索欄に制御文字や長さ上限超過を入力する（`maxLength` 属性および `onChange` での `.slice()` 無言切り捨ては使わない）。
  4. 比較画面でコマ番号入力（`annotation-form-frame-input`、既存互換のため `max` 属性は維持しつつ下書き文字列と厳密検証で `|| 0` 無言補正を排除）、新規修正指示、インライン編集、返信（担当者・本文）、新版登録（タイトル・メモ・参照設定版・参照脚本版：未入力任意と空白のみ／制御文字／長さ超過を明確に分離）、検索欄、共有 JSON 欄（`planCutReviewImport` 前にコンポーネント側でサイズ・制御文字・長さ超過を検査）を検証する。
  5. 比較画面の新版画像ファイル選択で非画像 MIME・空 MIME（拡張子／データ URL 検証）・5 MB 超過・`FileReader` 異常系（`onerror` / `onabort` / 非文字列結果）を試し、さらに正常画像添付後に無効ファイルを選んだ場合と「画像解除」ボタンの動作を確認する。
- **期待結果**:
  - 不正入力はすべて無言無視・サイレント補正せず、日本語の明示的な警告（`role="alert"`）を表示し、入力中の下書きがそのまま保持される。
  - 警告／エラーは `role="alert"`、成功／案内は `role="status"` を用い、同一メッセージが両方のロールを同時保持しない。対象欄の訂正・編集開始で該当の `role="alert"` が解除される。用意済みの絵の不正トークン警告は列単位で判定され、1 列だけ直しても別列の不正警告は消えない。
  - 5 MB UTF-8 境界ちょうど（`5,242,880` バイト）はサイズ超過にならず、有効データなら成功、無効形式なら形式エラーとなる。`5,242,881` バイト（日本語マルチバイト含む）は読み込み・解析前に確実に拒否される。
  - 両画面のファイル読み込み（`FileReader`）でサイズ事前検査・`onerror`・`onabort`・非文字列結果のいずれが発生しても無言失敗せず `role="alert"` で案内し、既存下書き・編集状態・正常添付済み画像を壊さない。
  - タイムシートの共有 JSON 取込で有効件数 0 件かつ無効件数のみ（`added === 0 && overwritten === 0 && skipped === 0 && invalidEntries > 0`）のときは成功ではなく `role="alert"` の警告として表示し、`savedPacks` / `localStorage` へ無効パックを保存・上書きしない。
  - 比較画面の新版登録では、タイトル／メモ／参照版の**完全空文字（`""`）は任意未入力として既定値を許容**し、**空白のみ（`"   "`）・制御文字・長さ超過**は `role="alert"` で拒否して下書きを保持する。
  - すべてのテキスト入力に `maxLength` 属性も `onChange` での `.slice()` 無言切り捨ても存在しない。
- **偽グリーン防止**:
  - JavaScript の文字列 `.length` ではなく `TextEncoder().encode(...).byteLength` で日本語マルチバイト境界を検証する。
  - 超過文字列が下書きにそのまま残ったうえで `role="alert"` が出ること、`max` 属性互換を保ったまま `annotation-form-frame-input` の不正入力が `0` へ無言補正されないことを実 DOM で確認する。

### シナリオ 3: 日本語変換中（IME）・キーリピート保護・Escape 後入れ先出し（LIFO）・背景クリック厳密ガード

- **操作**:
  1. タイムシートのコマ番号欄、比較画面の検索欄・インライン編集欄・返信欄・新規指示欄で `isComposing: true` または `keyCode: 229` の Enter / Escape、および `repeat: true` の Enter / Escape を送信する。
  2. タイムシートモーダルで `window` capture phase 経由の Escape を以下の各状態から順に検証する：①検索欄フォーカス中かつ検索語あり、②検索欄フォーカス中かつ検索語が空／空白のみ、③他入力欄フォーカス中＋検索語あり＋共有ドロワー開、④`<select>` フォーカス中（native 動作優先）、⑤最後にモーダル閉鎖。
  3. タイムシートモーダルの背景に対し、①モーダル内押下→背景解放、②右ボタン押下→左解放、③背景押下→`pointercancel`、④背景押下→`window blur`、⑤背景押下→モーダル内解放、⑥別 `pointerId` の押下／解放を行い、その直後に正常な⑦背景押下→同一 `pointerId` 背景解放を行う。
  4. 比較画面で検索語句入力中に Escape を押し、インライン編集欄・返信欄でも Escape を押す。さらに別指示の返信欄へ切り替えた際の返信下書き残留も確認する。
- **期待結果**:
  - IME 変換中（`isComposing` または `keyCode: 229`）と `repeat: true`（Enter / Escape 双方）では確定・検索クリア・サブ編集閉鎖・モーダル閉鎖のいずれも発火せず、長押しで複数段が一気に閉じない。
  - タイムシートモーダルの Escape LIFO 順序：①検索欄フォーカス中かつ非空の検索語ありなら検索クリア（モーダル継続）、②その他の文字入力欄（検索欄が空／空白のみの場合含む）にフォーカス中ならフォーカス解除（下書き保持）、③検索語が残っていれば検索クリア、④共有ドロワーが開いていれば閉鎖、⑤最後にモーダル閉鎖。`<select>` フォーカス時はネイティブ閉じる動作を妨げない。
  - 背景クリックガードは①〜⑥では閉じず、直後の⑦（正常な左主ボタン背景押下→同一 `pointerId` 背景解放）で固着せず確実に閉じる。
  - 比較画面は生の `window.addEventListener("keydown", ...)` を使わず、各入力欄の `onKeyDown` で検索クリア・インライン編集取消（元指示文面を壊さず編集終了）・返信欄閉鎖（別指示へ切り替えた際は返信本文下書きをクリアして他指示への誤送信を防止）を安全に行う。

### シナリオ 4: 非同期連打・世代トークン分離・クリップボード障害・一時 URL 遅延解放・アンマウント清掃

- **操作**:
  1. タイムシート画面と比較画面の両方で `navigator.clipboard` が未定義・`writeText` 非関数・Promise 拒否の 3 パターンを順に試す。
  2. クリップボードコピーを 2 回連続実行し、1 回目の Promise が 2 回目の完了後に遅れて解決・拒否するように制御する。また 1 回目成功後すぐ 2 回目成功を行い、1 回目タイマーで表示が早消えしないこと、`open: false` / アンマウント後に 1 回目が返っても state 更新しないことを検証する。
  3. タイムシートのファイル読込・共有 JSON ファイル読込・比較画面の新版画像ファイル読込を A（遅延）→ B（先行完了）の順で連続実行し、さらに比較画面では読込中に「カット切替」「フォーム閉鎖」「画像解除」、タイムシートでは「`open: false` 遷移／アンマウント」を行った後に古い読込 A を完了／失敗させる。
  4. タイムシートの差分レポート保存および XDTS 書き戻しで、①クリック直後に同期 `revokeObjectURL` されないこと、②2 回連続書出後にアンマウントしても未解放の両方が 1 回ずつ解放されること、③遅延タイマー発火後のアンマウントで二重解放しないこと、④`link.click()` 例外時も URL が解放され `role="alert"` が出ること、⑤`URL.createObjectURL` が未定義／非関数の場合も「保存しました」と誤表示せず `role="alert"` が出ることを検証する。
- **期待結果**:
  - クリップボード未定義・非関数・拒否のいずれでも無言失敗せず、`role="alert"` で失敗理由を表示する。
  - 世代トークンにより、遅れて返った 1 回目のコピー・ファイル読込・画像読込が最新状態や別カット／閉鎖後の状態を上書きしない。
  - 書き出し用一時 URL は遅延解放タイマーと保留 `Set` で追跡し、エラー時・アンマウント時に未解放分だけ 1 回限り確実に `revokeObjectURL` する。
  - 非表示（`open: false`）遷移時・アンマウント時にコピー表示タイマーと保留読込世代が確実に清掃され、アンマウント後の state 更新・`act` 警告が発生しない。

### シナリオ 5: React key・SVG マーカー ID 一意性・自己更新カウンター整合・回帰非退行

- **操作**:
  1. タイムシートで複数テーブル由来の同種・同名未対応項目、同一 `trackLabel`・`startFrame` が重複するデータも含む不足絵一覧、同一 `titleJa` を含む保存比較案、複数の変更差分行を描画する。
  2. 比較画面で比較 A・比較 B（およびスプリットの左・右）に**同一の版**を選択し、図形注釈・矢印マーカーを描画する。
  3. 比較画面で ①`onAddAnnotation` が `null`、②`onEditAnnotationInstruction` が未提供／`false`、③Undo/Redo 時の `restoreFromSnapshot` が `null` を返した直後の外部差し替え `annotations` で Undo 履歴がリセットされること、④JSON 一括取込（複数件が 1 レンダーにまとめて反映）直後の外部差し替えでリセットされること、⑤逆に正常な自己更新（追加→編集→Undo）では**誤リセットされず Undo が維持される**ことを確認する。
  4. 実 DOM テスト全体の `afterEach` で React の `act(...)` 警告・重複 key 警告・予期しない `console.error` が 0 件であることを確認する。
- **期待結果**:
  - 重複 React key 警告が 0 件。
  - 同一版を比較 A/B に選んだ場合も SVG `<marker id>` が DOM 内で重複せず、各ペインの `markerEnd="url(#...)"` が自ペインの一意かつ SSR 安定した ID を参照している。
  - `selfMutationPendingRef` が失敗時・同期一括取込時に残留せず、かつ正常な自己更新時には Undo 履歴を維持する。
  - 既存の関連回帰テスト（`xdts-timesheet-tools-900`・`xdts-roundtrip-491`・`ux-v18-polish-613`・`bezier-modals-manip-qa-735`・`cut-review-tools-881`・`cut-review-compare-493`・`cut-review-workflow-562`・`ux-v21-polish-630`・`studio-canvas-manip-qa-692`）および静的検査（Biome・TypeScript・`arch-check.py`・`pnpm build`）がすべて PASS。
