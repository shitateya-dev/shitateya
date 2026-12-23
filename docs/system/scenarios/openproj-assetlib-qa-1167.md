# 作品一覧モーダル・共有素材ライブラリー画面 UX・安全性・操作競合 QA シナリオ（Issue #1167）

## 対象範囲と変更境界

- **変更対象（許可 4 ファイル内）**:
  - 作品一覧モーダル（`src/features/topbar/OpenProjectModal.tsx`）
  - 共有素材ライブラリー画面（`src/features/library/SharedAssetLibraryModal.tsx`）
  - 本シナリオ定義（`docs/system/scenarios/openproj-assetlib-qa-1167.md`）
  - 利用者シナリオ自動テスト（`src/scenarios/openproj-assetlib-qa-1167.test.ts`）
- **変更許可外（別 Issue 境界として切り分け）**:
  - `AssetLibraryExchangePanel.tsx` 内部の独自 `handleCopy`（失敗時 `role="status"` 表示）・`handleFileChange`（`file.text()` による読込）・`triggerDownload`（`try/finally` 未適用）は変更許可外のため本 PR の保証外（別 Issue 切り出し対象）。本 PR では `SharedAssetLibraryModal.tsx` から渡す `onImportCatalogJson` 入口での検証を保証する。
  - `projectHubTemplatesStore.ts` 内部の `sanitizeTemplateText`（C1 / `\u2028` / `\u2029` 素通し・無言 `.slice()` 切り詰め）および `assetLibraryExchangeEngine.ts` は変更許可外のため、`OpenProjectModal.tsx` / `SharedAssetLibraryModal.tsx` が下位ストアやエンジンを呼ぶ**前**に入口検証を完結させる。
  - `useStudioShortcuts.ts` は変更許可外のため、`window.addEventListener("keydown")` を新規登録せず、既存の capture 処理（`repeat: true` を通す前提）と整合する長押しラッチ＋解除イベント（capture `keyup` / `window blur` / `visibilitychange(hidden)`）を両モーダル側で実装する。
- **保護する既存契約**:
  - `ux-v24-polish-645.test.ts` の `SharedAssetLibraryModal.tsx` 背景クリック契約文言（`backdropMouseDownRef.current = event.button === 0 && event.target === event.currentTarget && !state.mutating` および `onMouseUp` 形式）を維持し、`createDualBackdropCloseGuard` 等で `pointercancel`・`window blur`・二重閉鎖防止と両立させる。
  - `ux-v20-polish-625.test.ts`・`project-hub-templates-931.test.ts` の契約（`registerModalEscapeHandler` / `onCloseRef` / `busyRef` / `mutatingRef` / `window.addEventListener("keydown")` 禁止 / `enabled:hover:brightness-110` 維持）を壊さない。
  - 音声試聴プレビュー（Issue #988）の実音再生契約と停止・解放契約を維持する。

## ボーイスカウト整理の結論

構造整理（ファイル分割など）は**不要（局所対応のみ）**。既存回帰テストが対象画面を直接参照していること、および本 Issue の変更許可範囲が厳密に 4 ファイル限定であることから、本丸内の局所修正に留める。`AssetLibraryExchangePanel.tsx` / `projectHubTemplatesStore.ts` / `assetLibraryExchangeEngine.ts` 内の構造的改善は変更許可外のため別 Issue 切り出し境界とする。

## 利用者シナリオ

### S1: 3 画面幅・ライト／ダーク両表示での配置と視認性

- **状況**: 制作者がデスクトップ（1920×1080）・ノート（1366×768）・スマートフォン（390×844）の各画面幅で、ダーク／ライト両表示を切り替えて作品一覧モーダルおよび共有素材ライブラリー画面を開く。
- **操作と期待結果**:
  1. 3 画面幅すべてでドキュメント横溢れがないだけでなく、モーダル本体および主要内部コンテナで `scrollWidth <= clientWidth` が成立する。
  2. 主要操作コントロール（閉じるボタン、検索欄、並び順、タブ、取り込み・保存ボタン等）の `getBoundingClientRect` がモーダル表示領域内に収まり、重なりや右端切れがない。
  3. 390×844 のスマートフォン幅で、以下がすべて成立する（片側ペインの 0px 潰れ・見出し切れを禁止）:
     - `OpenProjectModal`: ヘッダー・操作ボタン群が折り返して全ボタン到達可能。左サイドバーと右一覧ペインが縦積みになり、双方とも最低高を確保してスクロール到達できる。
     - `SharedAssetLibraryModal`: 固定高ヘッダーを折り返し可能にし閉じるボタン含め全操作ボタンが収まる。左一覧グリッドと右詳細ペインが縦積みになり、双方とも最低高を確保して全主要ボタンへスクロール到達できる。
  4. ダーク／ライト両表示で、ハードコード固定色・10px 未満および端数 px フォント（`10.5px` / `11.5px` / `13.5px` 等）・半透明無効表現・未スコープの輝度依存ホバー・`enabled:border-transparent`（ベース `border border-transparent` へ統一）・`status-danger` 前景色（`text-[var(--btn-danger-fg)]` へ統一）が 0 件である。

### S2: 入力境界・制御文字・UTF-8 バイト長上限・共有ファイル読込安全

- **状況**: 制作者が作品一覧モーダルの検索・タグ・自作テンプレート・保存先／フォルダ／シリーズ入力・共有 JSON 読込、または共有素材ライブラリー画面の検索・一括タグ・登録・編集フォーム・カタログ JSON 読込入口に異常値を入力・選択する。
- **操作と期待結果**:
  1. **制御文字・文字種分離（呼び出し前入口検証）**:
     - 単行項目（検索語・タグ・テンプレート名・保存先／フォルダパス・フォルダ表示名・シリーズ名・タイトル・`sourcePath`・`tagsText` 等）は、C0（`\u0000`–`\u001F`、`\r`/`\n`/`\t` 含む）・DEL（`\u007F`）・C1（`\u0080`–`\u009F`）・`\u2028`/`\u2029` を含めば拒否または警告表示する（`role="alert"` / `aria-live="assertive"`）。
     - 複数行正規項目（`script`・`qualityNotes`・`prompt` 等）は正当な `\n`/`\r\n`/`\t` を誤拒否せず、`\u0000`–`\u0008`・`\u000B`・`\u000C`・`\u000E`–`\u001F`・`\u007F`–`\u009F`・`\u2028`・`\u2029` のみ拒否する。
     - 空白のみ・制御文字のみの編集タイトル（`SharedAssetLibraryModal`）で旧タイトルへ無言フォールバックして成功扱いせず、`role="alert"` で拒否し下書きを保持する。
  2. **文字数 / UTF-8 バイト長上限と下書き保持**:
     - `projectHubTemplatesStore.ts` の無言 `.slice()` が走る**前**に、文字数（テンプレート名 40 文字・メモ 160 文字・タグ 40 文字等）および UTF-8 バイト長上限（タグ 120B、テンプレート名 160B、メモ 640B、パス 1024B、タイトル 240B、`tagsText` 512B、`styleSummary` 1000B、`qualityNotes` 4000B、`prompt` 8000B、`script` 64000B、JSON 2MB 等）を検査し、超過時は `role="alert"` で拒否して入力下書きを保持する。
  3. **JSON デコード後検証・0 件取り込み時の下書き保持**:
     - `OpenProjectModal` の JSON 取り込みおよび `SharedAssetLibraryModal` の `onImportCatalogJson` 入口では、`JSON.parse` で解釈した**デコード済み文字列**に対して制御文字検査（単行/複数行の区別あり）とサイズ上限（2MB UTF-8）を適用するため、整形済み正規 JSON（インデント `\t` や改行 `\n`/`\r\n` を含む）で誤警告を出さない。
     - `OpenProjectModal` で取り込み反映件数（追加＋上書き＋別名）が 0 件のときは成功扱いで下書きを消さず、警告／案内を表示したまま `importDraft` を保持する（`sanitizedCount > 0` や既定保護件数も明示）。
  4. **アラート表現の厳格化**:
     - `SharedAssetLibraryModal` の `statusBanner` は `tone === "error"` 時に `role="alert"`＋`aria-live="assertive"`＋警告アイコン（緑 `<Check />` 固定を廃止）、それ以外は `role="status"`＋`aria-live="polite"` で表示する。
     - `OpenProjectModal` の `tagError`・`shareError`・`tplFormError`・`actionError` すべてに `role="alert"`＋`aria-live="assertive"` を付与する。
  5. **`FileReader` 読込境界と競合（`OpenProjectModal`）**:
     - 共有ファイル選択は拡張子 `.json` 必須、MIME 指定時は許可種別（`application/json` / `text/json` / `text/plain`、`application/octet-stream` は拡張子一致時許可）、`file.size` および読込後 UTF-8 バイト長の上限（2MB）を再検証する。
     - `FileReader` の `onerror`・`onabort`・非文字列 `result`・検証失敗時に既存 `importDraft` を消さず `role="alert"` で案内し、常に `input.value = ""` で同ファイル再選択を可能にする。
     - 連続でファイルを選択して逆順で読込完了した場合でも、世代管理により古い読込結果が新しい内容を上書きしない。

### S3: IME 変換中・Escape 長押し抑止・段階的閉鎖（LIFO）・背景クリック保護・処理中保護

- **状況**: 制作者が日本語入力変換中、サブ編集欄・削除確認・台帳入出力パネルを開いた状態、`<select>` フォーカス中、または保存／取込処理中に Escape キー（単押し・長押し `repeat: true`）や背景クリックを行う。
- **操作と期待結果**:
  1. 両モーダルは `window.addEventListener("keydown")` を新規登録せず、`registerModalEscapeHandler` 経由で先行 `useStudioShortcuts` の capture 段階処理と整合する。
  2. IME 変換中（`isComposing: true` または `keyCode === 229`）の Enter / Escape では確定・閉鎖されない。
  3. Escape キーの長押し（`useStudioShortcuts` が `repeat: true` を通す実順序を前提に、capture `keyup` / `window blur` / `visibilitychange(hidden)` が挟まらない連続発火）では 1 押下につき 1 段階のみ閉じ、背後のモーダルや本体まで連鎖閉鎖しない。解除イベント後に次の押下を受け付ける。
  4. `<select>` 要素にフォーカス中の Escape ではモーダルを閉じず、選択肢操作を妨げない。
  5. **LIFO 閉鎖順序**:
     - `OpenProjectModal`: 開いているサブ編集欄（`defaultDir` / `addFolder` / `addSeries` / `cardAssign` / `tagEditor` / `customTemplate` / `shareDrawer` の LIFO 順）→ テキスト入力フォーカス解除（`blurFocusedTextEntryInModal`）→ モーダル閉鎖。
     - `SharedAssetLibraryModal`: 削除確認（`confirmDeleteId` / `confirmBatchDelete`）→ 台帳入出力（`exchangeOpen`）→ 編集モード（`editing`）→ 登録フォーム（`registerFormOpen`）→ テキスト入力フォーカス解除（`blurFocusedTextEntryInModal`）→ モーダル閉鎖。
  6. 処理中（`busyRef` / `mutatingRef`）は Escape でも背景クリックでも閉じない。
  7. 背景クリック閉じは左主ボタンの背景押下→同一背景解放のみ有効とし、`SharedAssetLibraryModal` の既存契約文言を維持したうえで `createDualBackdropCloseGuard` により `pointercancel`・`window blur` 解放・二重閉鎖防止・内側クリックでの誤エラーゼロを担保する。

### S4: 音声試聴契約維持・非同期競合防止・コピー／ダウンロード安全・重複キーゼロ

- **状況**: 制作者が共有素材の試聴・レシピ／台帳コピー・台帳保存・連続操作（保存／更新／削除／Undo／Redo／作品取込）を行う。
- **操作と期待結果**:
  1. **音声試聴プレビュー（Issue #988 契約維持）**: `open=false`・`entry.id` 切替・`registerFormOpen=true`・`inspectorMode !== "detail"`・アンマウントの全 5 契機で停止・リソース解放され、非再生時は `data-audio-playing="false"`、未ロード時間は `--:-- / --:--`、異常時は `role="alert"` 表示を維持する。
  2. **コピー失敗通知の全経路**:
     - `OpenProjectModal` の `handleCopyShareExport`: `navigator.clipboard` 不在時もフォールバック（`execCommand("copy")`）を試み、両方失敗したら成功通知を出さず `role="alert"` でエラー通知する。
     - `SharedAssetLibraryModal` の `handleCopyHandoff` / `handleCopyScriptOnly` / `handleCopyStyleBible`: `copyTextSafe` の戻り値 `boolean` を必ず確認し、`false` なら `copiedMode` を立てず `tone: "error"`（`role="alert"`）で通知する。
     - `SharedAssetLibraryModal` の `StyleConsistencyPanel` へ渡す `onCopyText`: 成否を確認し、失敗を握り潰さず `tone: "error"`（`role="alert"`）で通知する。
     - コピー成功表示用 `setTimeout` は連打・モーダル閉鎖・アンマウント時に確実にクリアする。
  3. **`URL.revokeObjectURL` 解放（`OpenProjectModal`）**: `handleDownloadShareExport` は `try/finally` で一時アンカー要素を `a.parentNode?.removeChild(a)` で安全除去し、DOM `.remove()` に依存せず `URL.revokeObjectURL` で解放する（アンマウント時にも未解放 URL を即時解放する）。
  4. **同期連打ガード（二重実行防止）**: `busyRef` / `mutatingRef` を同期的に各操作入口（`handleUndoHub` / `handleRedoHub` / `handleDuplicateProject` / `handleOpenProjectPath` / `handleCreateFromTemplate` / `handleSaveEdit` / `handleRegisterSubmit` / `handleConfirmDelete` / `handleImportToCurrentProject` / `handleBatchImportToCurrentProject` 等）で検査し、同一 tick の連打で二重実行されない。
  5. **重複 React key ゼロ**: `OpenProjectModal` の `itemTags` および `SharedAssetLibraryModal` の `entry.recipe.tags`・`selectedEntry.recipe.tags`・`selectedEntry.usedInProjects` は重複値を含んでも出現カウンタ付きの一意 key とし、React の重複 key 警告・`console.error`・`act` 警告を 0 件にする。

## 検証方法

- Chrome ヘッドレス（Vite dev server）による 3 画面幅（1920×1080 / 1366×768 / 390×844）× ダーク／ライト両表示のスクリーンショット撮影および `scrollWidth <= clientWidth`・`getBoundingClientRect`・フォントサイズ・主要ペイン最低高の実測。
- 利用者シナリオ自動テスト（`src/scenarios/openproj-assetlib-qa-1167.test.ts`）で実 DOM 操作・境界入力・`FileReader` 異常系・IME/Escape/長押し/LIFO/背景保護・音声試聴 5 契機停止・コピー失敗通知全経路・`URL.revokeObjectURL` 解放・連打二重実行防止・重複 key ゼロを検証。
- 既存の回帰テスト、`biome check`、`typecheck`、`arch-check.py`、`vite build` の全通過。
