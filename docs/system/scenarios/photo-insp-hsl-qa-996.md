# 利用者シナリオ: レベル・特定色域補正と写真インスペクタの入力安全性・非同期保護・視認性保証（Issue #996）

## 対象者・利用状況

写真制作者・レタッチ担当者が、写真編集ワークスペースの「写真インスペクタ」および「レベル補正・HSL ミキサー」パネルを使って、基本色調・プリセット・トーンバランススポイト・切り抜き・各種セクション操作・レベル補正（入力黒点／ガンマ／入力白点／出力黒点／出力白点・自動レベル補正・RGB/R/G/B 切替・ヒストグラムドラッグ）・8色帯 HSL ミキサー・A/B 比較・コピー／貼付・専用 Undo/Redo・自作レシピ管理（保存／検索／お気に入り／適用／削除）・JSON パック書出／ファイル保存／取込を行う場面を対象とする。Dark / Light 両テーマ、および 1920×1080（大画面）・1280×800（ノート PC）・390×844（スマホ）の各画面幅で、誤確定・無言失敗・取り消し不能な乱れ・見づらさ・見切れなく作業を完結できることを保証する。

### 対象 2 ファイル（他 PR 競合ゼロ・Rust 変更ゼロ）

| 分類 | 対象ファイル |
| :--- | :--- |
| レベル・HSL 補正パネル | `src/features/inspector/PhotoLevelsHslPanel.tsx` |
| 写真インスペクタ | `src/features/inspector/PhotoInspector.tsx` |

※ 共通ヘルパー（`src/app/pointerImeGuards.ts`、`src/app/useStudioShortcuts.ts` 等）、ストア（`photoLevelsHslPresetStore.ts` 等）、他コンポーネント、Rust 側は変更しない。

### 調査で確認された実不具合（`origin/main` = `b29366d4` 時点）

1. **`PhotoLevelsHslPanel.tsx`**
   - **数値入力の緩い解析・負値クランプ黙認・不正フィードバック欠如**: `parseLevelsNumericDraft` が `Number.parseFloat` のみのため、`12abc`・`50px`・`1e2`・`0x10`・`1..2` 等の不正文字列を黙って数値化し、負値（`-5` 等）も警告なく下限値へ丸めて確定する。不正入力時の `role="alert"` 警告もない。（※既存 `precision-slider-inspector-qa-711.test.ts` 契約の `"1."`→`1`、`"３００"`→`255`、`"１２"`→`12`、`"１．５"`→`1.5`、`""`→`null` は維持する。）
   - **補助入力欄（レシピ名・メモ・検索・JSON テキスト）の IME・連打・Escape 整合不足**:
     - `levels-hsl-recipe-name`: `e.stopPropagation()`・`disabled` ガード・`event.repeat` 保護・非変換 `Escape` 取消がない。
     - `levels-hsl-recipe-memo` / `levels-hsl-recipe-search` / `levels-hsl-json-textarea`: `e.stopPropagation()`・IME・`repeat`・フォーカス中のみ有効な LIFO `Escape` クリアがない。
     - 数値入力欄の LIFO `Escape` ハンドラは下書きを消すがフォーカスを外さない場合があり、`disabled` 切替や別レイヤー／作品切替（外部 `controlledLevels` / `controlledHsl` 変化）時に `numericDraft`・アクティブドラッグ・古い `feedback` が残留しうる。
   - **無効化時の操作漏れ・JSON ドロワー無効欠落**:
     - `disabled={true}` でも JSON 書出／ファイル保存／重複モード `<select>`／JSON テキストエリア／JSON 取込が操作可能。
     - `levels-tone-eyedropper-*`・`handleCopyAll`・`handleStoreSnapshotA`・`handleSaveRecipe`・`handleDeleteRecipe`・`handleToggleFavorite`・`handleExportJson`・`handleDownloadJson`・`handleImportJson`・HSL スライダー `onChange` にハンドラ先頭の `if (disabled) return;` ガードがない。
     - `handleUndo`・`handleRedo`・`handlePasteAll`・`handleToggleAB`・`handleApplyRecipe` 実行前に進行中のドラッグ・数値下書きがキャンセルされない。
     - ※ 既存 `levels-hsl-presets-ab-760.test.ts` 契約に従い、隠し `<input type="file">` 自体には `disabled` 属性を付けず、トリガーボタンとハンドラ先頭で抑止する。
   - **非同期排他・React 19 参照・古い応答・URL・タイマー・A/B 整合**:
     - `handleImportFile` が `event.currentTarget` でなく `event.target` を参照し、多重読込ロック・`recipeStorage` 切替／アンマウント／連番トークンによる古い応答破棄がない。さらに `await file.text()` 後に古いクロージャの `recipeState` / `duplicateMode` を参照して最新状態を上書きしうる。`file.text` 非対応環境での `FileReader` フォールバックもない。
     - `handleExportJson` に多重実行ロックと古い応答破棄がなく、`navigator.clipboard.writeText` 失敗時でも通常成功（`ok`）として表示する。
     - `handleDownloadJson` が `try/catch` なしで同期 `URL.revokeObjectURL` を呼び、ダウンロード失敗の捕捉や遅延解放・アンマウント時清掃がない。
     - `dragControllerRef` の `onCommit` と `commitLevels`/`commitHsl` で `abView` が最新 ref を参照せず、案A表示中のドラッグ後に `abView` が案Bへ揃わない。
     - 出力レベルグラデーション `<linearGradient id="st-levels-output-grad">` が固定 ID で複数マウント時に衝突しうる。
   - **通知 `role` 混在**: `levels-hsl-feedback` が `error` / `warn` を含め常に `role="status" aria-live="polite"` となっており、失敗・警告が `role="alert"` で通知されない。
   - **明暗テーマ・最小文字サイズ・狭幅見切れ（実 Chrome 確認済み）**:
     - `bg-[var(--bg-surface)]/75`（CSS 変数透過修飾子）が 4 箇所残存。
     - `border-white/45`（白点スポイト見本がライトテーマで背景に溶ける）、`border-black/35`・`border-black/40` が残存。
     - ヒストグラム待機中 SVG テキストが `fontSize="9"` かつ低コントラスト `#555c6b` で非常に読みづらい。背景ウェルも `bg-[#141518]` 直書き。
     - **390×844 実画面で HSL ヘッダ行の `8色帯` が縦割れ、`色帯リセット`・`全リセット` が `h-[20px]` 固定のまま 2 行折り返ししてはみ出す**。

2. **`PhotoInspector.tsx`**
   - **無効化時の操作漏れ**:
     - 色調補正（マスター）の「初期化」ボタン・ワンクリック色調プリセット・マスター `InspectorSlider` 群・「枠編集」ボタンに `disabled={!project}` がなく、`updateField`・`applyPreset`・`handleApplyCropStraighten`・`handleLutChange`・`handleImportLut`・`handleColorMatchConfigChange`・`handleSmartFiltersChange`・`handleLevelsChange`・`handleHslChange`・`handleCropStraightenChange`・`handleLensPerspectiveChange`・`handleMagicWandChange`・`handleResetLayerStyle`・SNS 一括展開ボタン・トーンバランススポイトに `!project` ガードが不足。
   - **バックエンド非同期失敗・同期例外の無言無視と切替清掃**:
     - `studio.applyMasterAdjustment`・`studio.applyCrop`・`undoLastToneEyedropperSample` の拒否・同期例外を捕捉せず、失敗を知らせる `role="alert"` バナーが存在しない。
     - `project?.id` 切替時に古いエラー表示や `snsBatchModalOpen`、進行中非同期結果の世代トークンが清掃されない。
     - `onCaptureLayerBaseRgba` 内の `renderPhotoProToCanvas` 例外を捕捉していない。
     - `scrollSectionIntoView` の `requestAnimationFrame` がアンマウント時にキャンセルされない。
   - **テーマ・狭幅表示（実 Chrome 確認済み）**:
     - `photo-inspector-open-sns-batch-btn` に `hover:brightness-110` が残存。
     - **390×844 実画面で上部カテゴリタブ横の `全展開` ボタンが `全展` / `開` に縦折り返し**する。
     - `effects` カテゴリの変更ドットに `penCutoutModified`・`groundReflectionModified` が反映されていない。

## 通常の入口と一連の利用経過

### シナリオ 1: レベル補正の数値入力厳密検証・下書き保護・確定／取消・Escape LIFO
1. 全角数字・全角小数点・全角符号（例: `１２`、`１．５`、`＋２０`）を正規化して受け付ける。
2. 末尾ゴミ（`12abc`, `50px`）、指数表記（`1e2`）、16進（`0x10`）、多重小数点（`1..2`）、`NaN`・`Infinity`・`-Infinity`・負値（`-5`）・記号のみ（`+`/`-`/`.`）は拒否し、元の値を復元したうえで `role="alert"` 警告を表示する。（既存 #711 互換のため `parseLevelsNumericDraft` における正の上限クランプ `"３００"`→`255` および入力途中 `"1."`→`1` は維持する。）
3. 入力途中に無関係な再描画（同一スナップショット値の再供給）が起きても下書きを保持する。
4. 日本語 IME 変換中（`isComposing: true` / `keyCode: 229`）の `Enter`/`Escape` および `event.repeat === true` 連打で誤確定・誤破棄・誤保存が起きない。
5. 非変換 `Enter` 確定直後の `blur` で二重確定しない。非変換 `Escape` 取消直後の `blur` で誤保存しない。
6. チャンネル切替（RGB/R/G/B）や外部 `levels`/`hsl` 変更（別レイヤー／作品切替）時は、古い下書き・ドラッグ・古い通知を即座に破棄し、別チャンネル・別レイヤーへ誤反映しない。
7. 数値入力編集時・補助入力フォーカス時（値あり）かつ非 `disabled` 時のみ LIFO `Escape` ハンドラを登録し、`Escape`・`blur`・`disabled` 化・アンマウントで即時解除して `hasActiveModalEscapeHandler()` / `isStudioBlockingModalOpen()` の誤残留をゼロにする。

### シナリオ 2: レベル・HSL パネルのレシピ・非同期・無効・切替排他と通知分離
1. `disabled={true}` 時は全編集／書出／取込／保存／適用／削除／お気に入り／JSON ドロワー各操作が属性とハンドラ早期リターンの両方で遮断される（隠し `<input type="file">` 自体は既存 #760 契約通り `disabled` 属性なし）。
2. レシピ名・メモ・検索・JSON 欄の IME・`repeat`・非変換 `Escape` クリア・LIFO 解除が機能する。
3. JSON ファイル取込は `event.currentTarget` を同期確保して `value = ""` リセットし、多重読込ロック・`recipeStorage` 切替／アンマウント／連番トークンで古い応答を破棄する。`await file.text()` 後の適用では最新 ref の `recipeState` / `duplicateMode` を使う。読込失敗・破損 JSON は `role="alert"` で通知する。
4. JSON 書出は多重実行を防ぎ、クリップボード書込失敗時は成功（`ok`）誤報ではなく警告（`warn` / `role="alert"`）として通知する。ファイル保存は `try/catch` で例外を捕捉して `role="alert"` を返し、成功時は遅延 `URL.revokeObjectURL` とアンマウント時清掃を行う。
5. Undo/Redo・貼付・A↔B 切替・レシピ適用前は進行中ドラッグと数値下書きをキャンセルする。案A表示中のドラッグ確定後も `abView` が案Bへ整合する。
6. 成功通知は `role="status"`、失敗／警告通知は `role="alert"` で排他表示する。

### シナリオ 3: 写真インスペクタの無効ガード・バックエンド失敗通知・切替清掃
1. `project` 未設定時は色調マスター初期化・プリセット・マスタースライダー・枠編集・SNS 一括展開・スポイト・各変更ハンドラが属性と早期リターンで遮断される。
2. `studio.applyMasterAdjustment`・`studio.applyCrop`・スポイト元に戻す操作の Promise 拒否や同期例外を捕捉し、`role="alert"` の警告バナーで誠実に知らせる（`閉じる` ボタンで消去可能）。成功操作で自動消去する。
3. `project?.id` 切替時に古いエラー表示・`snsBatchModalOpen` を清掃し、旧作品の遅延失敗応答で新作品の画面へエラーを出さない。
4. `effects` カテゴリの変更ドットに透視変形・ペン切り抜き・接地影／床面反射を含めて反映し、アンマウント時に保留中の `requestAnimationFrame` を解放する。

### シナリオ 4: 明暗テーマ・最小文字サイズ・狭幅（390px）視認性
1. 対象 2 ファイルで不要な固定 UI 色 `rgba(...)`、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、`10px` 未満文字、`text-[10.5px]`、`disabled:opacity-<100`、`bg-[var(--...)]/<alpha>`、`border-white/...`・`border-black/...` を排除する（SVG ヒストグラムの光学プロット色・データ初期値除く）。
2. ヒストグラム待機表示は 10px 以上かつ高コントラストトークンで読みやすく表示する。
3. 1920×1080・1280×800（Dark & Light）・390×844 の実 Chrome 画面で、横はみ出しゼロ、白点スポイト枠が Light で視認可能、390px で HSL 見出し・`8色帯`・`色帯リセット`・`全リセット`・`全展開` が折り返し崩れ・見切れを起こさない。

## 既存テストとの整合・検証方針

- 既存関連テスト（`photo-levels-hsl-ui.test.ts`, `levels-hsl-presets-ab-760.test.ts`, `photo-inspector-levels-blend-wiring.test.ts`, `photo-inspector-subtabs-260.test.ts`, `precision-slider-inspector-qa-711.test.ts`, `theme-contrast-552.test.ts`）の全契約を破壊せず維持する。
- 新規 `src/scenarios/photo-insp-hsl-qa-996.test.ts` は `dist/assets` 非依存の React 19 `createRoot` + `act` 最小 DOM ハーネスで `PhotoLevelsHslPanel` と `PhotoInspector` の両方を実マウントし、実イベント（`focus` / `change` / `blur` / `keydown` / `click` / `pointer` / 非同期拒否・同期例外・切替）で `act` 警告ゼロのもと全シナリオを検証する。
