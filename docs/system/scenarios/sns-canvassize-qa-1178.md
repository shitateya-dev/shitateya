# 利用者シナリオ：SNS一括書き出し画面とキャンバスサイズ変更画面の安全性・操作性・視認性 QA（Issue #1178）

## 対象者と目的
- **対象者**：映像・画像作品の制作者（サムネイル・SNS告知・バナー展開を行う編集者・デザイナー）
- **状況**：
  - **SNS一括書き出し画面（`SnsBatchExportModal.tsx`）**：複数の SNS 媒体向けアスペクト比・画質・保存形式（ZIP / 個別）・カスタムサイズ・展開バンドル・2案比較・納品仕様書書出／JSON 共有パック読込を操作する場面。
  - **キャンバスサイズ変更画面（`CanvasSizeModal.tsx`）**：絶対サイズ（px）・余白追加（±px）・9点基準位置・縦横比維持・定番/独自規格・履歴・2案比較・余白の背景埋め・3形式仕様書書出／JSON 規格パック（テキスト貼付・ファイル選択）取込を操作する場面。
- **目的**：大画面デスクトップ（1920×1080）・ノートPC（1366×768）・スマートフォン（390×844）の各画面幅とライト／ダーク両表示において、配置崩れ・途切れ・縦潰れ・端数文字・低コントラスト表示がなく、不正な制御文字・非有限/全角/極端数値・容量超過や不正ファイル・コピー失敗・日本語 IME 変換中操作・Escape キー・連打・非同期競合に遭遇しても、無言失敗・誤閉鎖・下書き消失・古い結果による上書きが起きないこと。

## ボーイスカウト整理判断と範囲境界
- **局所対応**：計算・永続化・仕様書生成の純粋ロジックは既にエンジン／ストアへ分離済みのため、境界移動やファイル分割を伴う先行構造整理は不要。改善点はすべて `SnsBatchExportModal.tsx`・`CanvasSizeModal.tsx` の 2 ファイル（および本シナリオと対応テスト）に閉じる。
- **共通ショートカット基盤（`useStudioShortcuts.ts`）との制約**：
  - 既存契約テスト（`ux-v20-polish-625.test.ts`）により、両モーダル内での `window.addEventListener("keydown", ...)` は禁止されている。
  - 既存回帰テスト（`photo-modals-panels-qa-766.test.ts` / `photo-sns-batch-440.test.ts`）は、`keyup` を挟まない連続した `repeat` 未指定（falsy）の Escape `keydown` で LIFO 順（入力 blur → 小窓閉 → モーダル閉）に進む挙動を要求している。
  - 一方、現行の `useStudioShortcuts.ts` は `window` capture で Escape を処理する際に `event.repeat` を判定せずに `invokeTopModalEscapeHandler()` および `stopImmediatePropagation()` を実行する。したがって **全モーダル横断での統合 `repeat: true` 完全抑止は `useStudioShortcuts.ts` 側の別 Issue 候補**として切り分け、本 PR では対象 2 画面内で以下の両立策を実装する：
    1. `registerModalEscapeHandler` を唯一の Escape 登録正本とし、`window.addEventListener("keydown", ...)` は置かない。
    2. ダイアログ要素の `onKeyDownCapture` で非 IME の `event.repeat === true` を検知して `escapeKeyHeldRef` をラッチし、`registerModalEscapeHandler` 内で抑止する。
    3. `window` capture の `keyup`（`Escape`）・`window` の `blur`・`document` の `visibilitychange`（`hidden`）およびスコープ切替／アンマウントで `escapeKeyHeldRef` を必ず解除する。

## 検証シナリオ

### シナリオ 1：3画面幅（1920×1080 / 1366×768 / 390×844）・明暗両テーマの配置と視認性
1. **レスポンシブ収まりと縦方向圧迫防止**：
   - 両モーダルの通常表示および全ドロワー（SNS：比較・展開バンドル・納品仕様・カスタムフォーム／キャンバス：独自規格・仕様共有）展開状態において、ダイアログ外枠・主要内部コンテナで横溢れ（`scrollWidth <= clientWidth`）および主要操作ボタン・入力欄の左右端はみ出しがないこと。
   - **SNS の上部ドロワー（`compareOpen` / `bundlesOpen` / `shareOpen`）は相互排他（同時に 1 つのみ展開）** とし、さらにドロワー自体に高さ上限と内部縦スクロール（`max-h-[38vh] overflow-y-auto`）を設けることで、1366×768 / 390×844 で主プレビュー領域・操作ボタン・フッターが縦に押し潰されず到達可能であること。
   - 390×844 幅では、SNS 比較ドロワーが 1 列配置となり、展開バンドルの入力欄・検索欄・フッター案内（ステータス行を全幅折返し）、キャンバスサイズ変更の倍率指定／独自規格入力欄・背景色ヘッダーが重なりや極端な切り詰めなく折り返されること。
2. **フォント・配色・無効状態コントラスト・ライブ領域**：
   - 両ファイルで **10px 未満および小数 px（`10.5px` 等）のフォントサイズが存在しない** こと。
   - 既存契約テスト（`ux-v17-polish-604` / `ux-v20-polish-625` / `ux-v24-polish-645` / `canvas-size-presets-1040` / `sns-batch-presets-1054` / `theme-contrast-552`）をすべて維持すること（`CanvasSizeModal.tsx` の二重破線枠 `stroke="#0f172a"` / `stroke="#f8fafc"`、テーマ変数市松模様、全 CSS 変数が `theme.css` 定義済み、`text-[var(--text-muted)]` ゼロ、`disabled:opacity-100` 統一、`SnsBatchExportModal.tsx` の「重複時の扱い」単一出現など）。
   - `<select>` 要素（SNS の重複方針選択を含む）は `theme.css` の高コントラスト `--select-*` トークンを妨げる `bg-*` / `text-*` 上書きを持たないこと。
   - `hover:brightness-*` などの輝度依存ホバーを使わず、ダーク／ライト両テーマでホバー・無効状態・警告・成功・エラーが明瞭に識別できること。
   - ライブ領域の使い分けを統一すること：
     - エラー通知（入力検証エラー・コピー失敗・ファイル読込失敗・書出エラー・適用エラー・`sns-preset-feedback` の `tone === "error"`・`shareNotice.kind === "error"`）は `role="alert"`＋`aria-live="assertive"`。
     - 成功・状態・進行案内（`sns-batch-status` の `lastResult` 完了表示／進行表示、`sns-preset-feedback` の `ok`/`warn`、`storageNotice`、`shareNotice.kind === "ok"`）は `role="status"`＋`aria-live="polite"`。

### シナリオ 2：単行／複数行の入力検証・数値下書き・UTF-8 バイト長・制御文字検査
1. **単行テキスト入力（制御文字 C0/C1/DEL・`\u2028`/`\u2029`/`\ufeff` と UTF-8 バイト長・無言切り詰め禁止）**：
   - HTML の `maxLength` による無言切り詰めを防ぐため、`bundleName`・`bundleMemo` を含む対象単行入力に `maxLength` を付けず、変更／送信ハンドラ内で **制御文字検査 → UTF-8 バイト長検査** を行う。
   - 対象と上限（UTF-8 バイト長）：
     - SNS：出力ベースファイル名（120B）、カスタムサイズ名称（120B）、バンドル名（120B）、バンドルメモ（360B）、バンドル検索語（240B）。
     - キャンバス：独自規格名（下部・ドロワー共通 180B）、独自規格メモ（600B）、独自規格検索語（240B）。
   - 禁止制御文字（`0x00–0x1f`, `0x7f–0x9f`, `\u2028`, `\u2029`, `\ufeff`）または UTF-8 バイト長上限超過時は、下書きを保持したまま `role="alert"`＋`aria-invalid="true"` を表示し、保存／追加／書出を止めること。
   - 検索欄（`bundleSearch` / `specsQuery`）に不正文字列が入力された場合は、下書きを保持して `role="alert"` を表示し、**フィルタリングには直前の有効な検索語を維持**（または空クエリ時全件）して誤った 0 件表示を防ぎ、有効文字列または空文字へ修正した時点でエラーを自動解除すること。
   - `CanvasSizeModal.tsx` で独自規格ドロワー展開中に保存失敗した際も、ドロワー内で即座にエラーが視認できること。
2. **数値入力の文字列下書き管理（`type="text"`＋`inputMode`・全角・空文字・非有限・丸め前範囲判定・Escape 取消）**：
   - 実 Chrome では `<input type="number">` が `１２８０`・`－１００`・`abc` を空文字 `""` に握り潰して JS 側の全角正規化や非数値エラーが発火しないため、SNS のカスタム幅・高さ（`64..8192`）およびキャンバスの絶対幅・高さ（`64..8192`）・増減幅・増減高さ（現在サイズからの許容範囲）は **`type="text"`＋`inputMode="numeric"`**（増減欄も符号入力可）＋文字列下書きで管理する。
   - 空文字で即座に `0` や `1` へ強制置換されないこと。
   - 全角数字・全角記号（`０-９`、`＋`、`－`、`ー`、`．`）を正規化して解釈できること。
   - 非数値・`NaN`・`Infinity`・小数（`63.6` や `8192.4` のように **丸め前** に範囲外となる値を含む）は丸め前に範囲・整数判定して拒否し、`role="alert"`＋`aria-invalid="true"` を出して適用／追加を止めること。
   - **状態同期と Escape 取消**：
     - `CanvasSizeModal.tsx` では不正下書き中に「サイズを適用」を `disabled` にし、プリセット選択・倍率指定・縦横入替・モード切替・戻す／進む・A/B 呼出を実行した際は確定値へ文字列下書きを同期して古い `dimensionError` を解消すること。
     - キャンバスの数値入力で編集／エラー中に **Escape** を押すと、最後に確定していた有効値へ復元し、エラーを解除し、フォーカス離脱時の誤った `onBlur` 再検証・誤確定を起こさないこと。
     - SNS のカスタム幅・高さでも編集／エラー中に **Escape** を押すと、直前の有効な数値文字列へ復元し、`customError` をクリアして blur し（誤 `onBlur` なし）、フォーム・モーダル本体を閉じないこと。
3. **複数行 JSON 取込（`JSON.parse` デコード後反復検査・深さ上限・0 件／部分除外時の下書き保持）**：
   - UTF-8 バイト長上限（`512 KB` = `524,288` バイト）を `TextEncoder` で検証し、超過時は下書きを保持して `role="alert"` で拒否すること。
   - 先頭 `\ufeff`（UTF-8 BOM）および破損 JSON は `role="alert"` で拒否し、入力下書きを保持すること。
   - 改行（`\n`, `\r`）・タブ（`\t`）で整形された正規の JSON を取り込んでも、誤った制御文字警告が出ずに正常取り込みできること。
   - `JSON.parse` デコード後の値については、再帰スタック溢れを防ぐ **明示スタックによる反復走査＋深さ上限（`MAX_JSON_DEPTH = 32`）** で全オブジェクトキー・全文字列値の禁止制御文字（C0/C1/DEL・`\u2028`/`\u2029`/`\ufeff`）を検査し、検出または深さ超過時は `role="alert"` で拒否して下書きを保持すること。
   - 取り込み結果が **有効 0 件**（追加・上書き・別名保存がすべて 0 件）または **一部除外あり（`rejected > 0`）** の場合は、確認・修正できるよう **下書きテキストを保持** したまま `role="alert"` で件数を通知すること（全件問題なく取り込めた場合のみキャンバス側で入力欄をクリア）。

### シナリオ 3：ファイル読込・クリップボードコピー・Blob ダウンロードの安全化
1. **JSON ファイル読込（`CanvasSizeModal.tsx`）**：
   - 拡張子 `.json`（大小文字無視）以外、または MIME が非空かつ JSON 系（`application/json` / `text/json` / `application/*+json`）以外、0 バイト、または `512 KB` 超のファイルは読込前に拒否し、直前の `importText` 下書きを保持して `role="alert"` を表示すること。
   - 同期捕捉した `const inputEl = event.currentTarget` に対し、**拒否分岐・正常分岐・`busy` 早期 return を含む全分岐で `inputEl.value = ""`** を実行し、同一ファイルの再選択を許可すること。
   - `FileReader` に `onload`・`onerror`・`onabort` を備え、非文字列 `result` や例外も無言失敗にせず `role="alert"` を表示して既存下書きを保持すること。
   - 世代トークン（`fileReadRunIdRef`）と進行中リーダーの `abort()` を組み合わせ、**`onload`・`onerror`・`onabort` の全コールバックで世代トークン・`mountedRef`・`openRef`・`scopeEpochRef` を照合**し、読込 A の `abort()` に伴う遅延 `onabort` 等が読込 B の成功表示や閉鎖／切替／アンマウント後の状態を上書きしないこと。
2. **クリップボードコピー失敗通知・コピー世代管理・タイマー整理**：
   - `navigator.clipboard` 未定義・`writeText` 非関数・同期例外・Promise reject のいずれでも、偽の成功表示を出さず `role="alert"` で失敗を通知すること。
   - **コピー世代トークン（`copyRunIdRef`）** を持ち、コピー開始時に前回の成功タイマー／表示を即座にクリアすること。遅いコピー A が速いコピー B の完了後に resolve/reject しても B の表示やタイマーを上書きせず、閉鎖・プロジェクト切替・アンマウント後は状態を更新しないこと。
3. **一時オブジェクト URL の遅延解放とアンマウント回収**：
   - `URL.createObjectURL` 未定義・例外時は無言失敗せず `role="alert"` を表示すること。
   - `.remove()` 非依存（`anchor.parentNode?.removeChild(anchor)`）でアンカーを清掃し、`URL.revokeObjectURL` を遅延タイマー（`1500ms`）で実行すること。アンマウント時に未解放の URL を即時解放しタイマーを解除すること。

### シナリオ 4：IME / Escape LIFO / 背景誤閉鎖防止 / 処理中保護 / 連打・非同期競合 / 一意キー
1. **IME と Escape LIFO**：
   - 全テキスト・数値入力欄で `isComposing` または `keyCode === 229` 中の `Enter` / `Escape` が確定・追加・保存・クリア・閉鎖を発火しないこと。
   - Escape の LIFO 順：フォーカス中のテキスト入力欄 blur（数値欄は確定値へ復元＆誤 `onBlur` 抑止）→ **実開閉順 LIFO スタック** で最後に開いた小窓／ドロワー閉（SNS：`customFormOpen` / `bundlesOpen` / `compareOpen` / `shareOpen`、キャンバス：`specsDrawerOpen` / `shareDrawerOpen`）→ モーダル閉鎖。
   - `<select>` フォーカス時の Escape は上位へ素通しし、モーダルを誤閉鎖しないこと。
   - 処理中（`exporting` / `busy`）の Escape・背景クリック・各種操作は確実に抑止されること。
   - ダイアログの `onKeyDownCapture` で検知した `event.repeat === true` を `escapeKeyHeldRef` で抑止し、capture `keyup` / `blur` / `visibilitychange(hidden)` で解除すること。
2. **背景クリックガード**：
   - モーダル内側クリックや内側からのドラッグ離しで誤エラー表示や誤閉鎖を起こさないこと。左ボタンの背景押下→同一背景離しのみ 1 回閉じること。
3. **連打ロック（同期と非同期の厳密分離）**：
   - **同期操作**（保存・追加・削除・お気に入り・Undo/Redo・A/B 記録・適用・プリセット／倍率／モード切替・縦横入替・仕様書ダウンロード・JSON テキスト取込等）：操作種別キーごとに `try { ... } finally { queueMicrotask(...) }` のマイクロタスク解放ロックを持ち、同一 tick の二重クリックによる二重実行・履歴スキップを防ぐこと。
   - **非同期操作**（SNS 一括書き出し・キャンバスサイズ適用・クリップボードコピー・ファイル読込）：マイクロタスクで解放せず、処理完了まで継続する `exportingRef`/`busyRef` および世代トークン（`exportRunIdRef` / `applyRunIdRef` / `copyRunIdRef` / `fileReadRunIdRef`）で多重実行・競合を遮断すること。
4. **スコープ切替リセット・非同期競合・全操作無効化**：
   - プロジェクト切替／閉鎖再オープン（`activeScopeKey` / `scopeKey` 変化）時に、**SNS でも** `bundleName`・`bundleMemo`・`bundleSearch`・`shareText`・`snapshotA`・`snapshotB`・`history`・`customLabel`・`customWidthText`・`customHeightText`・`customError`・`presetFeedback` をリセットし、別プロジェクトへ下書き・比較案・古い通知を持ち越さないこと（コピー世代・ファイル読込世代を進めタイマーと進行中リーダーも中止）。
   - 処理中（`exporting` / `busy`）は、キャンバスの `<input type="file">`・`canvas-size-conflict-policy`・`specsQuery`・`importText`・`storageNotice` 閉じるボタンを含む **すべての操作コントロール** が `disabled` かつハンドラ側でもガードされること。
5. **一意 React key とスライダ下書きキー分離**：
   - 重複した ID を含む初期バリアント／展開バンドル／独自規格／プリセットが渡されても、出現カウンタ付きの一意キーにより React 重複 key 警告 0 件で描画し、`SnsVariantPreviewCard` の `sliderDrafts` キーもその一意キー（`sliderScopeKey`）を用いてカード間で衝突しないこと。

## 観測可能な完了条件
- `src/scenarios/sns-canvassize-qa-1178.test.ts` の実 DOM 操作シナリオテストが全 PASS し、`console.error`・`act` 警告・重複 key 警告が 0 件であること。
- **制約明記**：本 PR の自動テストが保証する `repeat: true` 抑止はモーダル要素 `onKeyDownCapture` 単体経路および `keyup`/`blur`/`visibilitychange(hidden)` 解除までであり、`useStudioShortcuts.ts` の先行 `stopImmediatePropagation()` 下での統合 `repeat: true` 完全抑止は別 Issue 完了まで未解決として記録すること。
- `pnpm exec biome check`（対象ファイル 0 error / 0 warning）、`pnpm typecheck`、`python3 scripts/arch-check.py`、関連既存回帰テスト（`photo-modals-panels-qa-766` / `photo-sns-batch-440` / `sns-batch-presets-1054` / `photo-canvas-size-347` / `canvas-size-presets-1040` / `theme-contrast-552` / `ux-v17-polish-604` / `ux-v20-polish-625` / `ux-v24-polish-645`）、`pnpm build` が全 PASS すること（`cargo` は実行しない）。
- 変更後の実 Chrome 画面（1920×1080 / 1366×768 / 390×844、ライト・ダーク）で通常表示およびドロワー展開状態を確認し、横溢れ 0 件・端数/10px 未満フォント 0 件・はみ出し 0 件・縦潰れによる到達不能ゼロを実測したうえで、赤枠・吹き出し付きの変更前後画像を PR 本文へ添付すること。
