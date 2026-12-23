# 利用者シナリオ: タイムライン字幕編集とカラー LUT ブラウザの入力安全性・非同期保護・視認性保証（Issue #977）

## 対象者・利用状況

映像制作者・編集担当者が、タイムライン編集画面の字幕編集パネルおよびカラー LUT ブラウザパネルを使って、字幕の追加・開始／終了時刻と文字送り時間の調整・読みやすさ基準・一括オフセット・音声からの自動字幕配置・色指定・ファイル入出力、ならびに LUT の検索・並び替え・改名・用途メモ・複製・削除・読み込み・書き出し・コレクション共有・二案比較を行う場面を対象とする。Dark / Light 両テーマ、および 390×844（スマホ）・1280×800（ノート PC）・1920×1080（大画面）の各画面幅で、誤確定・反映漏れ・無言失敗・取り消し不能な乱れ・見づらさなく作業を完結できることを保証する。

### 対象 2 ファイル（進行中 PR と完全非重複・Rust 変更ゼロ）

| 分類 | 対象ファイル |
| :--- | :--- |
| 字幕編集パネル | `src/features/timeline/SubtitleInspectorTab.tsx` |
| カラー LUT ブラウザ | `src/features/color/LutBrowserPanel.tsx` |

※ 共通ヘルパー（`src/app/studioCanvasPointerGuards.ts`、`src/app/useStudioShortcuts.ts`、`src/app/PrecisionSlider.tsx` 等）および他コンポーネント・Rust 側は変更しない。

### 調査で確認された実不具合（`origin/main` = `6e320fc0` 時点）

1. **`SubtitleInspectorTab.tsx`**
   - **開始／終了時刻（秒）**: 下書き保持なしの `type="number"` 直結（`2412-2433`）で、全角数字・小数入力途中の編集が崩れ、`!Number.isNaN` のみで `Infinity` を通し、入力途中でも即座に相手側時刻を押し上げる。Enter / Blur 確定・Escape 取消・IME・連打ガードも未実装。
   - **文字送り完了時間 (ms)**: `876,941` が `Number(...)` のみで `1e3` / `0x10` / `Infinity` を許容し、全角数字が解釈されずエラーになり、フォーカス中のみの Escape 取消がない。
   - **全字幕オフセット (ms)**: `1984` が `parseInt` のため `"500abc"` を `500` として黙って採用する一方、全角数字 `"－５００"` を無視し、Enter 適用・Escape 復元・不正値フィードバックがない。
   - **音声自動字幕配置の 3 数値（`409,426,443`）・読みやすさ基準の 3 数値（`2116,2130,2145`）**: 全角非対応・`Infinity` 通過・上限クランプ欠如・下書き／確定／取消なし。
   - **新規字幕追加入力（`1820`）・検索（`2178-2187`）・置換（`2230-2238`）**: 新規字幕の `Enter` に日本語 IME 変換中ガード（`isComposing` / `keyCode === 229`）と `event.repeat` ガードがなく、漢字変換確定で未完成の字幕が登録される。検索・置換にも IME / `repeat` / フォーカス中 LIFO Escape クリアがない。ID 生成（`768`）も `Date.now()` 単独でReact反映前の同ティック連打時に衝突しうる。
   - **本文・尺・スタイル編集の誤ブロック**: `updateSelectedCue`（`814-838`）と `updateSelectedStyle`（`840-865`）が、不正／尺超過の `typewriterRevealMs` 中に字幕本文や尺拡張・色／フォント変更まで丸ごと破棄する。
   - **色指定（文字・縁取り・背景、`2641,2650,2659`）**: `#fff`・大文字・`#rgba`・`#rrggbbaa`・前後空白・不正文字列がそのまま `<input type="color">` に渡され、小文字 6 桁 `#rrggbb` 正規化・フォールバックがない。
   - **React 19 `event.currentTarget`・ファイル読込／Drop 排他・非同期無言失敗**: `handleFileInputChange`（`995-999`）・`handleAudioFileInputChange`（`1221-1225`）が `event.target` を参照している。`handleDropSubtitleFile`（`1001-1006`）に `batchBusy || autoCapBusy` 排他がない。実ソースは `file.text()`（`988`）・`file.arrayBuffer()`（`speechSubtitleAligner.ts:706`）を使用し、拒否・同期例外（および `FileReader` フォールバック時は `onerror`/`onabort`/同期例外）とバックエンドの `null`/`undefined` 失敗戻り値（`useStudioState.ts:5486-5568`）を無言無視する経路がある。
   - **非同期排他抜け・書出誤報・切替時残留**: `764,958,985,1008,1021,1033,1107,1185,1254,1277,2341` 等で `batchBusy`/`autoCapBusy` 排他抜けがある。`triggerTextDownload`（`748-762`）は `catch {}` で握りつぶし、`click()` 直後に同期 `revokeObjectURL` を呼び、失敗時でも `1017,1029` で「書き出しました」と誤表示する。作品切替時に `typewriterDraft`・`pendingAnimationError`・`srtBuffer`・`replaceOnImport`・`srtStatus`・`autoCapStatus`・`decodedAudio`・`seededAnalysis`・`karaokeStatus`・`batchEditNotice`・`titleInsertFeedback`・`offsetInputMs`・`batchStyleUndoRef`・`batchStyleRedoRef`・`batchStyleHistory` が残留する。
   - **通知 `role` 仕分け**: `srtStatus`（`1809`）に `role` がなく、`autoCapStatus`（`549`）・`batchEditNotice`（`2264`）・`KaraokeSubtitlePanel`（`1934`）で失敗／警告と成功が `role="alert"` / `role="status"` に分かれていない。
   - **テーマ・視認性・狭幅**: `hover:brightness-110` が 5 箇所、`hover:text-[var(--status-danger)]` が 1 箇所、`text-[10.5px]` が 2 箇所、`var(--...)/<alpha>` の半透明背景／枠（`509,1615,1628,1732,1786,2280,2590`）が残っている。削除ボタン `h-5 w-5` やオフセット行・サブタブ行の狭幅配慮が弱い。

2. **`LutBrowserPanel.tsx`**
   - **改名・用途メモ・検索入力**: Enter 確定（IME・連打ガード付き）とフォーカス中のみの LIFO Escape 取消（取消後の blur で誤保存しない）がない。`renaming` は `disabled` 化しても開いたまま残る。`useEffect`（`288-292`）が `[activeLut, presetState.usageNotes]` 依存のため、無関係なストア更新で `noteDraft` だけでなく `renameDraft` 上書きと `renaming=false` 強制終了が起きる。
   - **無効化時の操作漏れ・不透明無効色欠落**: `disabled={true}` でも検索欄・並び替え・お気に入りフィルタ・`lut-collection-toggle-btn`（`1103`）・隠し `<input type="file">` 2 箇所（`864,1232`）・共有パネルのタブ／コピー／保存／重複モード／ファイル読込／取込テキスト・改名欄／変更ボタン・用途メモ欄が操作可能であり、`handleCopyCollection`（`607`）・`handleCollectionFileChange`（`633`）に `if (disabled) return;` も欠如。また `disabled={disabled}` はあるが `DISABLED_BTN_CLASS` が欠落している箇所が 4 箇所ある（カテゴリタブ `1283-1295`、`data-lut-card="none"` `1306-1315`、`data-lut-card={lut.id}` `1338-1344`、`lut-fav-*` `1381-1395`）。※ エラー／通知の閉じるボタン（`912,932`）は利用者が表示を片付けられるよう抑止対象外とする。
   - **破損・空のプレビュー画像（`310-343`）**: `sourceImage` の幅／高さ 0 以下・`NaN`/`Infinity`・非整数・バイト長不足を検証せず描画ループへ入り、`createImageData` 例外や不正描画を起こしうる。
   - **非同期・タイマー・URL 後片付け・切替**: `.cube` / JSON ファイル読込（`file.text()`, `509,638`）と `handleCopyCollection`（`607`）に排他ロックと `scopeKey`・アンマウント・連番トークンによる古い応答破棄がない。`handleCopyCollection` の `setTimeout` が未清掃、`handleDownloadCollection` に `disabled` ガードがない。`handleExportActiveLut`（`559`）と `handleDownloadCollection` が同期 `revokeObjectURL` かつ失敗時も成功表示する。`scopeKey` 切替時に `localImportError`・`exportNotice`・`renaming`・`renameDraft`・`noteDraft`・`importJsonText`・`copiedCollection`（+タイマー）・`collectionOpen` が残留する。
   - **通知と固定色**: `lut-export-notice`（`920`）に `role="status"` がない。前後比較プレビュー中央分割線に固定色 `bg-[rgba(230,232,236,0.55)]`（`819`）が残存している。

## 通常の入口と一連の利用経過

### シナリオ 1: 字幕編集の数値・IME・確定／取消・本文回復・色正規化
1. **項目別の数値境界（全 5 群: 開始／終了・文字送り・オフセット・音声 3 数値・QC 3 数値）**:
   全角数字（`０-９`）・全角小数点（`．`）・全角符号（`＋`/`－`/`ー`）は正規化する。単位・ゴミ文字付き（`50px`, `100abc`）、指数表記（`1e3`）、16 進表記（`0x10`）、`NaN`/`Infinity` は全 5 群で拒否して元値維持（または警告表示）とする。
   - **開始／終了時刻 (秒)**: 負値・空欄は拒否して元値維持。開始＞終了の矛盾はキー入力ごとに相手を押し上げず確定時に整合（終了は `開始 + 200ms` 以上）。
   - **文字送り完了時間 (ms)**: 空欄のみ「自動=`null`」。`0`・負値・尺超過は既存 `typewriter-reveal-482.test.ts` と整合して**拒否＋`role="alert"` 警告**とし、不正値を確定しない。
   - **全字幕オフセット (ms)**: **負値を許可**する整数（例: `－５００`→`-500`）。空欄・`0`・不正値は実行せず警告（`role="alert"`）または元値維持。
   - **音声解析 3 数値**: `thresholdDb` は **負値を許可**し `[-70, -5]` クランプ、`minSilenceMs` は `[60, 5000]` クランプ、`maxCharsPerLine` は `[6, 60]` クランプ。空欄は元値復元。
   - **QC 3 数値**: `qcMaxCps` は `[1, 40]`、`qcMaxCharsPerLine` は `[4, 60]`、`qcMinDurationMs` は `[100, 5000]` へクランプ（負値・`0`・空欄は元値復元）。
2. **IME・連打ガード・対象入力欄**: 新規字幕追加、開始／終了時刻、文字送り、オフセット、音声 3 数値、QC 3 数値、検索、置換の各入力欄で、日本語 IME 変換中（`isComposing: true` / `keyCode: 229`）の `Enter` / `Escape` および `event.repeat === true` 連打時に誤確定・誤追加・誤破棄が起きないこと。
3. **確定・取消と LIFO Escape 優先制御**: 非変換 `Enter` 確定直後の `blur` で二重反映せず、非変換 `Escape` 取消直後の `blur` で誤保存しない（検索欄の非変換 `Escape` は検索語句のみ消去）。`registerModalEscapeHandler` による LIFO 優先登録は入力欄フォーカス中かつ非 `disabled` 時のみ保持し、`blur`・アンマウント・`disabled` 切替時に即座に解除して背後モーダル閉鎖を誤点灯させないこと。
4. **不正 `typewriterRevealMs` 中の回復操作**: `typewriterRevealMs` が不正／尺超過状態でも、字幕本文・開始／終了時刻（尺を広げて解消する操作）・フォント／色等の別スタイル変更がブロックされず回復できること。
5. **カラーピッカー `#rrggbb` 正規化**: 文字色・縁取り色・背景色に `#fff`（3 桁展開 `#f0a`→`#ff00aa`）、大文字、前後空白、アルファ付き（`#rgba` / `#rrggbbaa`）、不正文字列が渡されても、小文字 6 桁 `#rrggbb`（フォールバック: 文字 `#ffffff`、縁取り・背景 `#000000`）へ安全に正規化されること。

### シナリオ 2: 字幕編集の非同期排他・作品切替・失敗通知・後片付け
1. **ID 一意性**: 単調増加カウンタ等を併用し、React 再描画前の同ティック連続追加でも字幕 ID が衝突しないこと。
2. **React 19 参照確保・読込失敗・Drop 排他**: ファイル選択ハンドラは先頭で `const inputEl = event.currentTarget;` を同期確保し、`inputEl.value = ""` でリセットする。`file.text()` / `file.arrayBuffer()` の拒否・同期例外（および `FileReader` フォールバック時の `onerror`/`onabort`/同期例外）とバックエンド API の `null`/`undefined` 失敗戻り値を捕捉し、未捕捉拒否を起こさず正直な `role="alert"` エラーを表示する。処理中（`batchBusy || autoCapBusy`）は `dragOver`/`drop` を含む全変更入口を排他ロックで抑止する。
3. **書出失敗時の誤報防止・URL 後片付け**: `triggerTextDownload` の失敗（例外・非対応環境）時に「書き出しました」と誤表示せず `role="alert"` を返す。成功時の `URL.revokeObjectURL` は即時失効せず遅延解放し、アンマウント時にタイマーを含めて後片付けする。
4. **切替時の stale 破棄と状態リセット**: 読込・音声解析・一括処理中に `projectId` が変わった場合、古い応答を破棄して新作品へ反映しない。`projectId` 切替時に `typewriterDraft`・`pendingAnimationError`・`srtBuffer`・`replaceOnImport`・`srtStatus`・`autoCapStatus`・`decodedAudio`・`seededAnalysis`・`karaokeStatus`・`batchEditNotice`・`titleInsertFeedback`・`offsetInputMs`・`batchStyleUndoRef`・`batchStyleRedoRef`・`batchStyleHistory` をリセットし、`selectedCue?.id` 切替時は前字幕の `typewriterDraft`・`pendingAnimationError` を破棄する。
5. **通知 `role` 仕分け**: 成功は `role="status"`、失敗／警告は `role="alert"` として `srtStatus`・`autoCapStatus`・`batchEditNotice`・`karaokeStatus` を明確に分離する。

### シナリオ 3: LUT ブラウザの入力確定／取消・無効完全遮断・破損画像保護・切替
1. **改名・用途メモ・検索入力**: 日本語 IME 変換中・`event.repeat` 中の `Enter`/`Escape` が誤動作しないこと。非変換 `Enter` で確定保存（直後の `blur` で二重保存なし）、非変換 `Escape` で下書き破棄／編集終了（直後の `blur` で誤保存なし）。検索欄の非変換 `Escape` は検索語句のみ消去する。Escape 優先登録はフォーカス中かつ非 `disabled` 時のみ保持し、`blur`・アンマウント・`disabled` 切替で即解除する。
2. **下書き保護**: 無関係なストア更新（`presetState.usageNotes` 等の参照変化）が起きても、同一 `activeLut.id` に対して編集中の `noteDraft`・`renameDraft`・`renaming` 状態が上書き／強制終了されないこと。
3. **`disabled={true}` 完全遮断と不透明無効色**: `disabled` 化で `renaming` を自動閉鎖し、検索・並び替え・お気に入り・`lut-collection-toggle-btn`・隠し `<input type="file">` 2 箇所・共有パネル全操作・改名・メモ・カテゴリタブ・カード・お気に入りボタンすべてで `disabled` 属性（＋ハンドラ内早期リターン）と `DISABLED_BTN_CLASS` を適用する。エラー／通知の閉じるボタンは利用者の表示整理のため抑止対象外とする。
4. **破損 `sourceImage` 保護**: `width`/`height` が 0 以下・`NaN`/`Infinity`・非整数、または `data.length < width * height * 4` の場合、および `createImageData` 例外時は、`defaultPlate`（または無補正スキップ）へ安全にフォールバックして例外を起こさないこと。
5. **非同期排他・タイマー・URL・書出失敗・`scopeKey` 切替**: `.cube` / JSON ファイル読込（同期 `event.currentTarget` 確保・`value = ""`・`file.text()` 拒否／同期例外・`FileReader` フォールバック相当）と `handleCopyCollection`・`handleDownloadCollection` に排他／`disabled` ガード・`scopeKey`/アンマウント/連番トークンによる古い応答破棄を組み込む。`copiedCollection` タイマーと `URL.revokeObjectURL` 遅延タイマーはアンマウント時・再実行時に清掃し、書き出し失敗時は成功通知を出さず `role="alert"` とする。`scopeKey` 切替時に `localImportError`・`exportNotice`・`renaming`・`renameDraft`・`noteDraft`・`importJsonText`・`copiedCollection`（+タイマー）・`collectionOpen`・`slotA`/`slotB`/`activeSlot` をリセットする。

### シナリオ 4: テーマ視認性・最小文字サイズ・狭幅レイアウト保証
1. `SubtitleInspectorTab.tsx` と `LutBrowserPanel.tsx` の双方で、固定色 `rgba(...)`、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、`disabled:opacity-<100`、`10px` 未満文字、`text-[10.5px]`、および不必要な半透明修飾子 `var(--...)/<alpha>`（`SubtitleInspectorTab.tsx:509,1615,1628,1732,1786,2280,2590` 等）を残さないこと。
2. `lut-export-notice` が `role="status"`、失敗／警告バナーが `role="alert"` で識別できること。
3. Dark / Light 両テーマ、および 1920×1080・1280×800・390×844 の実 Chrome 画面で、`scrollWidth <= clientWidth`・見切れ／重なりゼロを確認する。畳まれたセクション（`templates`・`autoCapOpen`・`karaokeOpen`・`srtPanelOpen`・`qcSettingsOpen`・`collectionOpen` export/import・`renaming`・`slotA`）を展開した状態も確認する。

## 既存テストとの整合・追加方針

- 既存の字幕・LUT・テーマ回帰テスト 9 本（`subtitle-pro-workflow.test.ts`, `subtitle-batch-qc-582.test.ts`, `typewriter-reveal-482.test.ts`, `theme-contrast-552.test.ts`, `lut-browser-ops-699.test.ts`, `lut-hash-title-ab-822.test.ts`, `lut-color-grading.test.ts`, `title-templates-wire.test.ts`, `timeline-ux-polish-234.test.ts`）を維持したまま、`src/scenarios/subtitles-lut-qa-977.test.ts` を追加する。
- **CI 互換・実イベント検証**: 新規 Vitest は Ubuntu CI（`pnpm build` 前に `pnpm test` 実行）に合わせ **`dist/assets` に一切依存しない**構成とし、純粋関数・ガード状態機械・SSR 描画に加え、最小 DOM ハーネスで実イベント（`focus` / `blur` / `keydown` による IME・`repeat`・LIFO Escape・Enter→Blur・Esc→Blur、`disabled` 切替、非同期 reject / 同期 throw / `null` 戻り値 / stale 応答破棄）を発火させて検証する。
