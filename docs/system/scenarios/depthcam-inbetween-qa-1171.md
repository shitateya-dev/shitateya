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
   - 背景誤閉じガードで `event.target === event.currentTarget` と二重背景ガード（`createDualBackdropCloseGuard`）を維持する。
   - `hover:bg-[var(--tone-blue-bg-hover)]` を維持し、裸 `hover:brightness-\d+` や `var(--text-muted)` を含めない（`depth-camera-presets-1014.test.ts`）。
   - 上面奥行き図の `depth-map-plane-${idx}` ピル矩形が `viewBox` `0..520` 内に収まり、SVG `<text>` `font-size` が 10 以上（`ux-v17-polish-604.test.ts` / `ae-premiere-studio-qa-831.test.ts`）。
   - 「重複時の扱い:」ラベルが 1 箇所のみ。
2. **`InbetweenEvalStudioModal.tsx`**
   - `onCloseRef`・`backdropMouseDownRef`・`e.button === 0 && e.target === e.currentTarget` を維持し、`registerModalEscapeHandler` を登録する `useEffect` は依存配列 `[open]` かつ正規表現 `/registerModalEscapeHandler[\s\S]{0,220}\},\s*\[open\]\)/` を満たす（`ux-v21-polish-630.test.ts`）。
   - 固定色（`border-slate-200` / `bg-slate-100/95` / `text-slate-800` / `text-slate-600` / `bg-blue-600`）、裸 `hover:brightness-\d+`、`text-[9px]` / `text-[9.5px]`、`disabled:opacity-` を含めない（`inbetween-eval-tools-884.test.ts` / `ux-v21-polish-630.test.ts`）。
   - SVG 不整合ラベルの `fontSize >= 10`、エラーバッジ `#dc2626`（幅 70 以上）、警告バッジ `#b45309` を維持する（`photo-modals-panels-qa-766.test.ts`）。
   - アンマウントおよび `open: true -> false` でグローバル `playing` を停止する（`photo-modals-panels-qa-766.test.ts`）。
   - 隠し `<input type="file">` のリセットは `e.currentTarget.value = ""` を使う。

### 初期調査で確認された実不具合（`origin/main` = `bda5b8f9` 時点）

1. **`DepthCameraStudioModal.tsx`**
   - **端数フォント・ライト表示ホバー・狭い幅折り返し**: `text-[10.5px]` が 8 箇所（実 DOM 5 要素）残存。削除ボタン 2 箇所が `hover:text-[var(--status-danger)]`。スマートフォン幅（390×844）で上面奥行きマップ凡例の「緑帯＝ピントが合う範囲」が途中改行（「合 / う範囲」）される。
   - **単行入力の制御文字・バイト長検証漏れ**: `presetNameInput` / `presetMemoInput` が `sanitizeDepthCameraText` で黙って制御文字を削り、C1（`0x80..0x9f`）・`\u2028`・`\u2029`・UTF-8 バイト長超過を拒否せず警告も出さない。
   - **JSON 取込の容量上限・デコード後検査・0 件取込時の扱い**: `handleImportJson` に UTF-8 バイト上限と `JSON.parse` デコード後の制御文字検査がなく、すべてスキップ／拒否で実効取り込み 0 件でも `tone: "ok"` を返す場合がある。
   - **通知 `role` 分離欠如**: `toolFeedback` が警告時でも常に `role="status" aria-live="polite"` で描画され、`role="alert" aria-live="assertive"` にならない。
   - **コピー成功偽装・タイマー清掃欠如**: `await navigator.clipboard?.writeText(shareText)` は `navigator.clipboard` 未定義時でも成功通知を出してしまう。再入ロック・世代確認・成功タイマーの失敗時クリア・アンマウント解放がない。
   - **ダウンロード仮 URL 即時解放**: `URL.revokeObjectURL(url)` を `anchor.click()` 直後に同期実行しており、ダウンロード完了前に破棄される恐れがある。遅延解放タイマーとアンマウント時の一括解放がない。
   - **Escape 長押し・`<select>` フォーカス・処理中保護・IME**: `repeat: true` 長押しで 1 回目のテキスト離脱やスライダー中断の直後にモーダル本体が閉じ得る。`<select>` フォーカス保護・処理中保護の明示がない。単行入力 Enter 時の `isComposing`/`keyCode === 229`/`repeat` 保護がない。
   - **React key 一意性・同期連打ガード**: カメラ／ピント変化点の `key={kf.timeMs}` 等に出現カウンタがなく、重複時に衝突警告リスクがある。保存・削除・書出・取込に同期再入ガードがない。
   - **スライダー数値境界**: 再生ヘッドスライダー `onChange` で空文字チェックがない。

2. **`InbetweenEvalStudioModal.tsx`**
   - **端数フォント大量残存**: `text-[10.5px]` / `text-[11.5px]` が実 DOM で 27 要素残存。
   - **時間入力欄の厳密検証・下書き管理欠如**: 確認・修正・手描き時間が `Number.parseFloat` 直結で、空文字・負値・末尾ゴミ（`"12abc"`）・指数表記（`"1e5"`）・上限超過（`> 1200`）を明確に拒否して復元＋`role="alert"` 通知する仕組みと下書きキャンセルがない。Enter 時の `repeat` ガードがない。
   - **ファイル読込の MIME/拡張子・容量・`FileReader`・非同期競合**: `handleImportFile` に拡張子・MIME の厳密検証と UTF-8 バイト長上限がない。`file.text()` のみで `FileReader` フォールバック（`onerror`/`onabort`/非文字列結果）がない。読込中の二重実行ロック・世代確認（プロジェクト切替・モーダル閉鎖・アンマウント後の stale 反映破棄）・エラー時の既存下書き保持がない。
   - **JSON 取込のデコード後制御文字・0 件取込**: `JSON.parse` デコード後の制御文字検査がなく、実効変更なし＋`skipped` の 0 件取込でも `tone: "ok"` を返す場合がある。
   - **コピー失敗の無言化**: `handleCopyReport` の `catch` 節で `copiedReport` を戻すだけで `shareFeedback` にエラー（`role="alert"`）を出さない。`navigator.clipboard?.writeText` 存在確認と同期ロックもない。
   - **ダウンロード仮 URL 即時解放**: `link.click()`・`link.remove()` 直後に同期 `URL.revokeObjectURL(url)` しており、要素除去非依存の遅延解放＋アンマウント清掃・例外捕捉がない。
   - **Escape 長押し・スライダー中断・処理中保護・`<select>`**: `sliderDrafts.isAnyDragging()` 中断・`repeat: true` 長押し抑止（capture `keyup`/`blur`/`visibilitychange(hidden)` 解除）・処理中保護・`<select>` フォーカス保護がない。
   - **通知 `aria-live` と `role` 分離**: `shareFeedback` に `aria-live` がなく、`inbetween-studio-notice` の警告時が `role="alert"` になっていない。
   - **React key 一意性**: 不整合カード・SVG 不整合枠・保存済み比較案一覧で重複時に衝突し得るキーに出現カウンタがない。

## 通常の入口と一連の利用経過

### シナリオ 1: 3 画面幅・明暗両表示の配置整合と文字視認性
1. 両モーダルをデスクトップ（1920×1080）・ノート PC（1366×768）・スマートフォン（390×844）、およびダーク・ライト両表示で開く。
2. 主要内部コンテナで `scrollWidth <= clientWidth` を満たし、主要ボタン・入力欄・タブがダイアログ境界内に収まる。
3. 実 DOM 上の可視テキストに 10px 未満および端数 px（`10.5px` / `11.5px` 等）が 0 件である。
4. `DepthCameraStudioModal` のスマートフォン幅（390×844）で上面奥行きマップ凡例が不自然に途中改行されない。
5. `DepthCameraStudioModal` の削除ボタンが `hover:text-[var(--btn-danger-fg)]` を使い、`InbetweenEvalStudioModal` も含め既存配色契約に違反しない。

### シナリオ 2: 多層カメラ・ピントスタジオの入力/JSON/コピー/書出/IME/Escape/連打保護
1. **独自設定の単行入力境界**: 空白のみ、C0/C1/DEL・`\u2028`/`\u2029` を含む名前・メモ、UTF-8 バイト長／文字長超過を入力して保存すると、下書きを保持したまま `role="alert" aria-live="assertive"` でエラー通知し、保存されない。変換中（`isComposing`/`keyCode === 229`）や `repeat: true` の Enter では保存されない。
2. **共有 JSON 取込境界**:
   - 整形済み（改行 `\n`・タブ `\t`・空白を含む）正規 JSON は制御文字の誤警告を出さず正常に取り込める。
   - UTF-8 バイト上限（512 KB）超過・破損 JSON・デコード後文字列に C0/C1/DEL・`\u2028`/`\u2029` を含む JSON・実効 0 件取込（すべてスキップ／拒否／空配列）では、`shareText` の下書きを保持したまま `role="alert" aria-live="assertive"` でエラーを通知し、既存プリセットを破壊しない。
3. **スライダー境界**: 再生ヘッドスライダーで空文字・`NaN`・`Infinity` を渡しても状態が壊れず、有効値のみ反映される。
4. **コピー失敗・書出遅延解放・同期連打ガード**:
   - `navigator.clipboard` 未定義または `writeText` reject 時に成功表示・成功タイマーをクリアして `role="alert"` で失敗を通知する（成功を偽装しない）。
   - ダウンロード時は `anchor.remove()` に依存せず遅延 `URL.revokeObjectURL` を予約し、アンマウント時に未実行タイマーと残存 URL を確実に解放する。同期例外時は `role="alert"` を表示する。
   - 保存・書出・コピー・読込・削除を同一ティックで二重実行しても 1 回のみ実行される。
5. **IME・Escape 長押し・`<select>`・処理中・背景ガード**:
   - 先行 `useStudioShortcuts` capture + `stopImmediatePropagation()` の実順序で、テキスト欄フォーカス中の 1 回目 Escape（`repeat: false`）は入力欄のみ離脱し、そのまま長押しされた 2 回目（`repeat: true`）ではモーダルを閉じない。capture `keyup("Escape")`・`window blur`・`document visibilitychange("hidden")` 後に再度 Escape を押すとモーダルが閉じる。
   - スライダードラッグ中の Escape はドラッグのみキャンセルし、長押し反復で閉じない。
   - `<select>` フォーカス中や処理中は Escape・背景クリックで誤閉鎖しない。ダイアログ内側クリックでは閉じずエラーも出ない。
6. **一意 React key**: 同一時刻のカメラ／ピント変化点等を渡しても React の重複 key 警告・`console.error`・`act` 警告が発生しない。

### シナリオ 3: 中割り補間評価スタジオの時間入力/ファイル安全/IME/Escape/非同期競合保護
1. **時間入力の厳密検証と下書き復元**:
   - 全角数字（例: `１２．５`）は正規化して反映できる。
   - 空文字・負値（`-1`）・非有限（`NaN`/`Infinity`）・末尾ゴミ（`12abc`）・指数（`1e4`）・16進（`0x10`）・上限超過（`1201`）・手描き時間下限未満（`0.5`）を確定（Enter/blur）すると、丸め前に拒否して直前の有効値へ復元し、`role="alert" aria-live="assertive"` で案内を表示する。
   - 編集中に Escape（非 IME・非 repeat）を押すと下書きを直前値へ戻してフォーカスを外し、モーダルは閉じない。変換中（`isComposing`/`keyCode === 229`）や `repeat: true` の Enter では確定しない。
2. **ファイル読込の MIME/拡張子・容量・`FileReader`・下書き保持・非同期競合**:
   - 不正拡張子（`.txt` / `.png` 等）や不正 MIME、512 KB 超過ファイルは拒否して `role="alert"` を表示し、既存の `importJsonText` 下書きを保持する。
   - 同一ファイル再選択時に `e.currentTarget.value = ""` で確実にリセットされる。
   - 整形済み正規 JSON は誤警告なく取り込める。デコード後制御文字・破損 JSON・実効 0 件取込（`rename` 以外で全スキップ/変更なし）は `role="alert"` を表示し、下書きを保持する。
   - `file.text` がない環境やフォールバック経路で `FileReader` の `onload`（正常文字列）・`onload`（非文字列結果）・`onerror`・`onabort`・同期 throw をすべて捕捉し、無言失敗なく `role="alert"` と下書き保持を保証する。
   - 読込中に別ファイル選択・プロジェクト切替・モーダル閉鎖・アンマウントが起きても、二重実行せず、古い応答で新状態やアンマウント後状態を上書きしない。
3. **コピー失敗・ダウンロード遅延解放・通知排他**:
   - `navigator.clipboard` 未定義／reject 時は成功表示・成功タイマーをクリアし、`role="alert" aria-live="assertive"` で失敗を通知する（無言失敗ゼロ）。
   - ダウンロードは例外を捕捉し、`link.remove()` に依存せず遅延 `URL.revokeObjectURL`＋アンマウント一括解放を行う。
   - 通知バナー（`inbetween-studio-notice` / `shareFeedback`）は成功を `role="status" aria-live="polite"`、警告・失敗を `role="alert" aria-live="assertive"` で排他表示する。
4. **IME・Escape 長押し・スライダー中断・`<select>`・処理中・背景ガード**:
   - 先行 `useStudioShortcuts` capture + `stopImmediatePropagation()` の実順序で、入力欄フォーカス中の初回 Escape（`repeat: false`）で離脱し、長押し反復（`repeat: true`）では閉じず、capture `keyup` / `blur` / `visibilitychange(hidden)` 後の Escape で閉じる。
   - スライダードラッグ中の Escape、`<select>` フォーカス中、処理中（ファイル読込中等）は誤閉鎖しない。ダイアログ内側クリックで閉じずエラーも出ない。
5. **一意 React key**: 重複する不整合情報・保存済みレポート名があっても React の重複 key 警告・`console.error`・`act` 警告が発生しない。

## 検証方針

- 既存関連 Vitest 全件（`depth-camera-496` / `depth-camera-presets-1014` / `inbetween-eval-502` / `inbetween-eval-tools-884` / `ux-v17-polish-604` / `ux-v20-polish-625` / `ux-v21-polish-630` / `ae-premiere-studio-qa-831` / `photo-modals-panels-qa-766` / `studio-canvas-manip-qa-692`）を維持する。
- `src/scenarios/depthcam-inbetween-qa-1171.test.ts` で実 DOM（React 19 `createRoot` + `act`）による上記シナリオ全件・実 `useStudioShortcuts` capture 順序・`console.error` / `act` / 重複 key 警告ゼロを検証する。
- Zero-Rust 作業のため `cargo` は実行せず、`pnpm biome check`（0 error / 0 warning）・`pnpm typecheck`・`python3 scripts/arch-check.py`・関連 Vitest・`pnpm build`・実 Chrome ヘッドレス 3 サイズ（ダーク／ライト）目視確認を行う。
