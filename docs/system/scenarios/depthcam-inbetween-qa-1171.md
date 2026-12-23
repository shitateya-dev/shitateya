# 利用者シナリオ: 多層カメラ・ピントスタジオと中割り補間評価スタジオの視認性・入力/ファイル安全・IME/Escape・非同期競合保証（Issue #1171）

## 対象者・利用状況

演出・作画担当者が、タイムライン編集画面の「多層カメラ・ピントスタジオ」で 2.5D 視差・被写界深度の調整と独自設定・撮影指示表の入出力を行う場面、および写真編集画面の「中割り補間・輪郭/隠れ不整合 評価スタジオ」で手描き基準版と中割り候補版の同速比較・手直し・時間記録・採否レポート共有を行う場面を対象とする。

大画面デスクトップ（1920×1080）・ノート PC（1366×768）・スマートフォン（390×844）の各画面幅およびダーク／ライト両表示において、配置崩れ・見切れ・端数文字サイズ・無言失敗・誤閉鎖・多重実行・古い非同期応答の上書きなく安全に作業を完結できることを保証する。

### 対象 4 ファイル（Rust 変更ゼロ・他 PR と完全非重複）

| 分類 | 対象ファイル |
| :--- | :--- |
| 多層カメラ・ピントスタジオ | `src/features/timeline/DepthCameraStudioModal.tsx` |
| 中割り補間評価スタジオ | `src/features/photo/InbetweenEvalStudioModal.tsx` |
| 利用者シナリオ正本 | `docs/system/scenarios/depthcam-inbetween-qa-1171.md` |
| 実 DOM シナリオ検証 | `src/scenarios/depthcam-inbetween-qa-1171.test.ts` |

※ 共通ヘルパー（`src/app/useStudioShortcuts.ts`、`src/app/modalFocusGuards.ts`、`src/app/pointerImeGuards.ts`、`src/app/studioCanvasPointerGuards.ts`）、各ストア（`depthCameraStore.ts`、`depthCameraPresetStore.ts`、`inbetweenEvalStore.ts`、`inbetweenEvalExport.ts`）、`App.tsx`、Rust 側、`package.json`、`Cargo.lock` は変更しない。

### ボーイスカウト整理の判断

不要（局所対応のみ）。構造変更・ファイル分割・共通層移動を伴わず、対象 2 モーダル内部の入力検証・通知分離・変換中／長押し Escape 保護・非同期競合防止・リソース解放・テーマトークン統一・端数文字解消に閉じた修正で安全に解決できる。

※ 実 Chrome での検証中に、画面幅を 390×844 へリサイズした際に外側レイアウト（`App.tsx` の `isCompact` 分岐）がインスペクタごと差し替わり、開いていたモーダルがアンマウントされる既存の挙動を確認した。ただし `App.tsx` は本 Issue の許可範囲外のため変更せず、各画面幅で正しくモーダルを開いた状態の表示・内部収まりを検証し、外側リサイズ挙動は別課題候補として切り分ける。

### 既存テストとの互換契約（厳守）

1. **`DepthCameraStudioModal.tsx`**
   - `registerModalEscapeHandler` と `onCloseRef` を使用し、`window.addEventListener("keydown", ...)` を直接追加しない（`ux-v20-polish-625.test.ts` / `studio-canvas-manip-qa-692.test.ts`）。
   - `studioCanvasPointerGuards` の利用を維持する（`studio-canvas-manip-qa-692.test.ts`）。
   - 背景誤閉じガードで `event.target === event.currentTarget` と二重背景ガード（`createDualBackdropCloseGuard`）を維持する。
   - `hover:bg-[var(--tone-blue-bg-hover)]` を維持し、裸 `hover:brightness-\d+` や `var(--text-muted)` を含めない（`depth-camera-presets-1014.test.ts`）。
   - `disabled:opacity-(30..50)` や `enabled:border-transparent` と `hover:border-` の同一 `className` 混在を含めない（`ux-v20-polish-625.test.ts`）。
   - 上面奥行き図の `depth-map-plane-${idx}` ピル矩形が `viewBox` `0..520` 内に収まり、SVG `<text>` `font-size` が 10 以上（`ux-v17-polish-604.test.ts` / `ae-premiere-studio-qa-831.test.ts`）。
   - 「重複時の扱い:」ラベルが 1 箇所のみ。
2. **`InbetweenEvalStudioModal.tsx`**
   - `onCloseRef`・`backdropMouseDownRef`・`e.button === 0 && e.target === e.currentTarget` を維持し、`registerModalEscapeHandler` を登録する `useEffect` は依存配列 `[open]` かつ正規表現 `/registerModalEscapeHandler[\s\S]{0,220}\},\s*\[open\]\)/` を満たすため、判定本体は `useEffect` 外の `escapeActionRef` へ逃がす（`ux-v21-polish-630.test.ts`）。
   - 固定色（`border-slate-200` / `bg-slate-100/95` / `text-slate-800` / `text-slate-600` / `bg-blue-600`）、裸 `hover:brightness-\d+`、`text-[9px]` / `text-[9.5px]`、`disabled:opacity-` を含めない（`inbetween-eval-tools-884.test.ts` / `ux-v21-polish-630.test.ts`）。
   - `重複時` ラベルがレポートタブ表示時に 1 箇所のみ（`inbetween-eval-tools-884.test.ts`）。
   - 可視テキストに `/#[0-9]{2,4}/` を含めない（`ux-v16-polish-553-554.test.ts`）。
   - SVG 不整合ラベルの `fontSize >= 10`、エラーバッジ `#dc2626`（幅 70 以上）、警告バッジ `#b45309` を維持する（`photo-modals-panels-qa-766.test.ts`）。
   - アンマウントおよび `open: true -> false` でグローバル `playing` を停止する（`photo-modals-panels-qa-766.test.ts`）。
   - 隠し `<input type="file">` のリセットは `e.currentTarget.value = ""` を `await` より前に同期実行する。

### Escape 長押し抑止とラッチ設計（共通層無変更で成立する契約）

`src/app/useStudioShortcuts.ts` は `useIsomorphicLayoutEffect` で capture `keydown` を先行登録し、最前面ハンドラを**引数なし**（`event.repeat` 非伝達）で呼び出した直後に `event.stopImmediatePropagation()` する。またスライダードラッグ中は `src/app/studioCanvasPointerGuards.ts` がモーダルより**上に**独自の `registerModalEscapeHandler`（`cancelDrag`）を積むため、1 回目の Escape ではモーダルのハンドラ自体が呼ばれずスライダー登録が外れる。

共通層無変更のままこの実順序で誤閉鎖を確実に防ぐため、両モーダルは以下のラッチ設計を採る：

1. **ラッチ設定（`escapeHoldConsumedRef.current = true`）の契機**:
   - モーダル側 Escape ハンドラが「テキスト／下書き入力の離脱・取消」「スライダードラッグ中断」「処理中ガード」のいずれかを処理した直後。
   - スライダードラッグ中（`sliderDrafts.isAnyDragging()` が `true`）のまま、`pointerup` / `pointercancel` / `lostpointercapture` / `window blur` / モーダル明示 `cancelActive` のいずれも経ずにドラッグが終了したこと（＝ `studioCanvasPointerGuards` 側の Escape 先取りでキャンセルされたこと）を検知した時点。
     - 具体的には各 `<input type="range">` に渡す `onPointerDown` / `onPointerUp` / `onPointerCancel` / `onLostPointerCapture` をラップし、正常終了・ポインター中断・`window blur`・明示キャンセル時は `sliderNormalEndRef` を立てて区別する。ドラッグ開始時に `sliderNormalEndRef = false` とし、`onDraftChange` が来ないまま（または `useEffect` / Escape 到着時に `wasDraggingRef.current && !sliderNormalEndRef.current && !sliderDrafts.isAnyDragging()` を検知して）ラッチする。
     - 補助として `window` の `keydown` は**登録禁止契約**のため使わず、`registerModalEscapeHandler` の実行時点でも `wasSliderDraggingRef.current && !sliderNormalEndRef.current && !sliderDrafts.isAnyDragging()` を再確認してラッチを即座に立てて `return` する。
     - **注意**: `DepthCameraStudioModal` と `InbetweenEvalStudioModal` のいずれも、ドラッグ中に `studioCanvasPointerGuards` が Escape を消費してドラッグを終了した直後の「2 回目の Escape（長押し `repeat: true`）」がモーダル側 `registerModalEscapeHandler` に届いた時点で、もし `useEffect` より前に届いても `wasSliderDraggingRef` が `true` のままなので確実に `return` してラッチできる！
2. **ラッチ解除の契機**:
   - capture 段階 `window.addEventListener("keyup", ..., true)`（`event.key === "Escape"`）。
   - `window.addEventListener("blur", ...)`。
   - `document.addEventListener("visibilitychange", ...)`（`document.visibilityState === "hidden"`）。
   - モーダル閉鎖・再表示・`projectId` 切替・アンマウント。
3. **トレードオフの明記**: `event.repeat` がモーダル側へ届かない制約上、ラッチ中（Escape 解放前）は `repeat` なしの連続押下も解除まで抑止される。通常の単発操作では押下ごとに `keyup("Escape")` が発火して解除されるため、1 回目で入力離脱／ドラッグ取消・2 回目で閉鎖の期待通り動作する。
4. **処理中の定義**:
   - `DepthCameraStudioModal`: 非同期クリップボードコピー実行中（`copyInFlightRef.current`）。
   - `InbetweenEvalStudioModal`: 非同期ファイル読込実行中（`importFileInFlightRef.current`）および非同期クリップボードコピー実行中（`copyInFlightRef.current`）。
   - いずれも `open` / `projectId` 切替時に同期解除し、古い非同期処理の `finally` は世代一致時のみ解除する。

### 初期調査で確認された実不具合（`origin/main` = `bda5b8f9` 時点）

1. **`DepthCameraStudioModal.tsx`**
   - **端数フォント・ライト表示ホバー・狭い幅折り返し**: `text-[10.5px]` が 8 箇所（実 DOM 5 要素）残存。削除ボタン 2 箇所が `hover:text-[var(--status-danger)]`。スマートフォン幅（390×844）で上面奥行きマップ凡例の「緑帯＝ピントが合う範囲」が途中改行（「合 / う範囲」）される。
   - **単行入力の制御文字・バイト長検証漏れ**: `presetNameInput` / `presetMemoInput` が `sanitizeDepthCameraText` で黙って制御文字を削り、C1（`0x80..0x9f`）・`\u2028`・`\u2029`・`\uFEFF`・UTF-8 バイト長超過を拒否せず警告も出さない。
   - **JSON 取込の容量上限・デコード後検査・0 件取込時の扱い**: `handleImportJson` に UTF-8 バイト上限と `JSON.parse` デコード後の制御文字検査がなく、すべてスキップ／拒否／上限満杯（100 件）で実効取り込み 0 件でも `tone: "ok"` を返す場合がある。
   - **通知 `role` 分離欠如**: `toolFeedback` が警告時でも常に `role="status" aria-live="polite"` で描画され、`role="alert" aria-live="assertive"` にならない。
   - **コピー成功偽装・タイマー清掃欠如**: `await navigator.clipboard?.writeText(shareText)` は `navigator.clipboard` 未定義時でも成功通知を出してしまう。再入ロック・世代確認・成功タイマーの失敗時クリア・アンマウント解放がない。
   - **ダウンロード仮 URL 即時解放**: `URL.revokeObjectURL(url)` を `anchor.click()` 直後に同期実行している。要素除去非依存の遅延解放タイマーとアンマウント時の一括解放がない。
   - **Escape 長押し・`<select>` フォーカス・処理中保護・IME**: 上記ラッチと `<select>` 保護・処理中保護・単行入力 Enter の `isComposing`/`keyCode === 229`/`repeat` 保護が未実装。
   - **React key 一意性・同期連打ガード**: カメラ／ピント変化点の `key={kf.timeMs}` 等に出現カウンタがなく、重複時に衝突警告リスクがある。保存・削除・書出・コピー・読込に操作種別ごとの同期再入ガード（マイクロタスク解放）がない。
   - **スライダー数値境界**: 再生ヘッドスライダー `onChange` で空文字チェックがない。

2. **`InbetweenEvalStudioModal.tsx`**
   - **端数フォント大量残存**: `text-[10.5px]` / `text-[11.5px]` が実 DOM で 27 要素残存。
   - **時間入力欄の `type="number"` 乖離・厳密検証・下書き管理欠如**: `type="number"` かつ `Number.parseFloat` 直結で、実ブラウザでは全角数字や末尾ゴミ文字が入力欄で黙って弾かれ、丸め前境界（`-0.04` / `0.96` / `1200.04`）や `"-0"` / 空白のみ / 制御文字 / 指数 / 16進の拒否＋復元＋`role="alert"` 通知・Escape 取消（誤 `onBlur` 抑止）・未変更 blur 無更新・切替時下書き破棄がない。Enter 時の `repeat` ガードがない。
   - **ファイル読込の MIME/拡張子・容量・`FileReader`・下書き上書き・非同期競合**: `handleImportFile` に拡張子・MIME の厳密検証、0 バイト・512 KB 上限、読込後 UTF-8 バイト上限がない。`file.text()` のみで `FileReader` フォールバック（`onload` 非文字列・`onerror`・`onabort`・二重発火抑止・`FileReader` 未定義・中断時 `reader.abort()`）がない。検証前に `setImportJsonText(text)` で既存下書きを上書きしている。読込中ロック・世代確認がない。
   - **JSON 取込のデコード後制御文字・0 件取込**: `JSON.parse` デコード後の制御文字検査がなく、`policy !== "rename"` で実効変更 0 件（`savedReportAction === "added"` を含む）や `policy === "rename"` で全シーン有効コマ 0 件でも `savedReports` 汚染＋`tone: "ok"` を返す。
   - **コピー失敗の無言化**: `handleCopyReport` の `catch` 節で `copiedReport` を戻すだけで `shareFeedback` にエラー（`role="alert"`）を出さない。`navigator.clipboard?.writeText` 存在確認と同期ロックもない。
   - **ダウンロード仮 URL 即時解放**: `link.click()`・`link.remove()` 直後に同期 `URL.revokeObjectURL(url)` しており、要素除去非依存の遅延解放＋アンマウント清掃・例外捕捉がない。
   - **Escape 長押し・スライダー中断・処理中保護・`<select>`**: 上記ラッチ・スライダー中断検知・処理中保護・`<select>` フォーカス保護がない。
   - **通知 `aria-live` と `role` 分離**: `shareFeedback` に `aria-live` がなく、`inbetween-studio-notice` の警告時が `role="alert"` になっていない（両バナーは独立管理し互いを消さない）。
   - **React key 一意性**: `savedReports`・SVG 不整合 `<g>`・不整合カードに出現カウンタがない。

## 通常の入口と一連の利用経過

### シナリオ 1: 3 画面幅・明暗両表示の配置整合と文字視認性
1. 両モーダルをデスクトップ（1920×1080）・ノート PC（1366×768）・スマートフォン（390×844）、およびダーク・ライト両表示で開く。
2. 主要内部コンテナで `scrollWidth <= clientWidth` を満たし、主要ボタン・入力欄・タブがダイアログ境界内に収まる。
3. 実 DOM 上の可視テキストに 10px 未満および端数 px（`10.5px` / `11.5px` 等）が 0 件である。
4. `DepthCameraStudioModal` のスマートフォン幅（390×844）で上面奥行きマップ凡例が不自然に途中改行されない。
5. `DepthCameraStudioModal` の削除ボタンが `hover:text-[var(--btn-danger-fg)]` を使い、`InbetweenEvalStudioModal` も含め既存配色契約に違反しない。

### シナリオ 2: 多層カメラ・ピントスタジオの入力/JSON/コピー/書出/IME/Escape/連打保護
1. **独自設定の単行入力境界**: 空白のみ、C0（`0x00..0x1f`）/DEL（`0x7f`）/C1（`0x80..0x9f`）/ `\u2028` / `\u2029` / `\uFEFF` を含む名前・メモ、UTF-8 バイト長上限超過（名前 192 バイト・メモ 640 バイト）・文字長上限超過（名前 48 文字・メモ 160 文字）を入力して保存すると、下書きを保持したまま `role="alert" aria-live="assertive"` でエラー通知し、保存されない。変換中（`isComposing`/`keyCode === 229`）や `repeat: true` の Enter では保存されない。
2. **共有 JSON 取込境界**:
   - 整形済み（構造上の改行 `\n`・`\r`・タブ `\t`・空白を含む）正規 JSON は制御文字の誤警告を出さず正常に取り込める。
   - UTF-8 バイト上限（512 KB）超過・破損 JSON・`JSON.parse` デコード後のオブジェクトキーおよび文字列値（再帰）に C0/DEL/C1/`\u2028`/`\u2029`/`\uFEFF` を含む JSON・実効 0 件取込（`added + overwritten + renamed === 0`、100 件満杯時の全スキップを含む）では、`shareText` の下書きを保持したまま `role="alert" aria-live="assertive"` でエラーを通知し、既存プリセットを破壊しない。
3. **スライダー境界**: 再生ヘッドスライダーで空文字・`NaN`・`Infinity` を渡しても状態が壊れず、有効値のみ反映される。
4. **コピー失敗・書出遅延解放・操作別同期連打ガード**:
   - `navigator.clipboard` 未定義または `writeText` reject 時に成功表示・成功タイマーをクリアして `role="alert"` で失敗を通知する（成功を偽装しない）。
   - ダウンロード時は `anchor.remove()` に依存せず遅延 `URL.revokeObjectURL` を予約し、アンマウント時に未実行タイマーと残存 URL を確実に解放する。同期例外時は `role="alert"` を表示する。
   - 保存・書出・コピー・読込・削除は**操作種別ごと**のロック（マイクロタスク解放）で同一ティック二重実行を 1 回へ抑止しつつ、「書出→コピー」のような同一ティック正当連続操作は妨げない。
5. **IME・Escape 長押し・`<select>`・処理中・背景ガード**:
   - **実 `useStudioShortcuts`（capture + `stopImmediatePropagation()`）＋実 `useStudioRangeSliderDrafts`** 経由で、テキスト欄フォーカス中の 1 回目 Escape（`repeat: false`）は入力欄のみ離脱してラッチされ、そのまま長押しされた 2 回目（`repeat: true`）ではモーダルを閉じない。capture `keyup("Escape")`・`window blur`・`document visibilitychange("hidden")` で解除後の Escape ではモーダルが閉じる。
   - スライダードラッグ中の Escape（`studioCanvasPointerGuards` 先取り）でドラッグのみキャンセルし、直後の長押し 2 回目でもモーダルを閉じず、解除後の Escape で閉じる。
   - `<select>` フォーカス中や処理中（非同期コピー中）は Escape・背景クリックで誤閉鎖しない。ダイアログ内側クリックでは閉じずエラーも出ない。
6. **一意 React key**: 同一時刻のカメラ／ピント変化点・重複 ID プリセット・`videoEntries`・`diagramPlanes`・`dofFocusTargetClipId` `<option>` 等でも出現カウンタ付きキーで重複 key 警告・`console.error`・`act` 警告が発生しない。

### シナリオ 3: 中割り補間評価スタジオの時間入力/ファイル安全/IME/Escape/非同期競合保護
1. **時間入力の厳密検証と下書き復元（`type="text" inputMode="decimal"`）**:
   - 全角数字（例: `１２．５`）は正規化して反映できる。
   - 空文字・空白のみ・`"-0"`・負値・制御文字（C0/DEL/C1/`\u2028`/`\u2029`/`\uFEFF`）・非有限（`NaN`/`Infinity`）・末尾ゴミ（`12abc`）・指数（`1e4`）・16進（`0x10`）・**丸め前境界外**（確認/修正時間: `-0.04`・`1200.04`、手描き時間: `0.96`・`1200.04`）を確定（Enter/blur）すると、丸め前に拒否して直前の有効値へ復元し、`role="alert" aria-live="assertive"` で案内を表示する。
   - 編集中に Escape（非 IME・非 repeat）を押すと下書きを直前値へ戻して同期 `blur()`（誤確定・誤アラート抑止）し、モーダルは閉じない。未変更 blur ではストア更新 0 回とする。`motionKind` / `projectId` / `open` 切替時は下書きとエラーを破棄する。変換中（`isComposing`/`keyCode === 229`）や `repeat: true` の Enter では確定しない。
2. **ファイル読込の MIME/拡張子・容量・`FileReader`・下書き保持・非同期競合**:
   - `e.currentTarget.value = ""` を `await` や早期リターンより前に同期実行し、同一ファイル再選択を保証する。
   - 拡張子（大文字・小文字不問で `.json` のみ許可）および MIME（`""` / `application/json` / `text/json` / `application/x-json` のみ許可、`charset` パラメータ許容）を厳密検証する。`text/plain`・`.txt`+JSON MIME・`.png` 等は拒否して `role="alert"`＋既存下書き保持とする。
   - 0 バイトファイル・`file.size > 512 KB` は読込前に拒否し、読込後も UTF-8 バイト長上限（512 KB）を再検査する。
   - `typeof file.text === "function"` の場合は `file.text()` を用い、reject/throw 時は `FileReader` へ再試行せず `role="alert"`＋下書き保持とする。`typeof file.text !== "function"` の場合は `FileReader`（未定義なら即 `role="alert"`）を用い、`onload`（非文字列結果拒否）・`onerror`・`onabort` の二重発火を抑止する。`open=false` / `projectId` 切替 / アンマウント時は実行中 `reader.abort()` を呼び、stale 応答を破棄する。
   - `setImportJsonText(text)` はファイル読込・容量・JSON 形式・デコード後制御文字検査・実効件数検証のすべてが成功し世代一致した場合のみ更新し、失敗時は既存下書きを保持する。
   - 整形済み正規 JSON は誤警告なく取り込める。デコード後オブジェクトキーおよび文字列値（再帰）に C0/DEL/C1/`\u2028`/`\u2029`/`\uFEFF` を含む JSON は拒否し `role="alert"`＋下書き保持とする。
   - 0 件取込: `policy !== "rename"` で実効変更（`added` / `overwritten` / `costumeUpdates` / `timingUpdates` / `frameActions`）がすべて 0 件（`savedReportAction === "added"` を含む）の場合、および `policy === "rename"` で全シーンの有効コマ数が 0 件の場合、`savedReports` を更新せず `role="alert"`＋下書き保持とする。
3. **コピー失敗・ダウンロード遅延解放・操作別同期連打ガード・通知排他**:
   - `navigator.clipboard` 未定義／reject 時は成功表示・成功タイマーをクリアし、`role="alert" aria-live="assertive"` で失敗を通知する（無言失敗ゼロ）。
   - ダウンロードは例外を捕捉し、`link.remove()` に依存せず遅延 `URL.revokeObjectURL`＋アンマウント一括解放を行う。ダウンロード・コピー・JSON 読込適用・ファイル読込・保存済みレポート削除に操作種別ごとの同期再入ガード（マイクロタスク解放）を設ける。
   - 通知バナー（`inbetween-studio-notice` / `shareFeedback`）は互いの状態を消さず、それぞれ成功を `role="status" aria-live="polite"`、警告・失敗を `role="alert" aria-live="assertive"` で排他表示する。
4. **IME・Escape 長押し・スライダー中断・`<select>`・処理中・背景ガード**:
   - **実 `useStudioShortcuts`（capture + `stopImmediatePropagation()`）＋実 `useStudioRangeSliderDrafts`** 経由で、入力欄フォーカス中の初回 Escape（`repeat: false`）で離脱・下書き取消しラッチされ、長押し反復（`repeat: true`）では閉じず、capture `keyup` / `blur` / `visibilitychange(hidden)` 後の Escape で閉じる。
   - スライダードラッグ中の Escape（`studioCanvasPointerGuards` 先取り）、`<select>` フォーカス中、処理中（ファイル読込・非同期コピー中）は誤閉鎖しない。ダイアログ内側クリックで閉じずエラーも出ない。
5. **一意 React key**: 重複する `savedReports` 名・SVG 不整合 `<g>`・不整合カードがあっても出現カウンタ付きキーで重複 key 警告・`console.error`・`act` 警告が発生しない。

## 検証方針

- 既存関連 Vitest 全件（`depth-camera-496` / `depth-camera-presets-1014` / `inbetween-eval-502` / `inbetween-eval-tools-884` / `ux-v16-polish-553-554` / `ux-v17-polish-604` / `ux-v20-polish-625` / `ux-v21-polish-630` / `ae-premiere-studio-qa-831` / `photo-modals-panels-qa-766` / `studio-canvas-manip-qa-692`）を維持する。
- `src/scenarios/depthcam-inbetween-qa-1171.test.ts` で実 DOM（React 19 `createRoot` + `act`）＋実 `useStudioShortcuts`＋実 `useStudioRangeSliderDrafts` による上記シナリオ全件・`console.error` / `act` / 重複 key 警告ゼロを検証する。
- Zero-Rust 作業のため `cargo` は実行せず、`pnpm biome check`（0 error / 0 warning）・`pnpm typecheck`・`python3 scripts/arch-check.py`・関連 Vitest・`pnpm build`・実 Chrome ヘッドレス 3 サイズ（ダーク／ライト）目視確認を行う。
