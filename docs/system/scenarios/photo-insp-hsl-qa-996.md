# 利用者シナリオ: レベル・特定色域補正と写真インスペクタの入力安全性・非同期保護・視認性保証（Issue #996）

## 対象者・利用状況

写真制作者・レタッチ担当者が、写真編集ワークスペースの「写真インスペクタ」および「レベル補正・HSL ミキサー」パネルを使って、基本色調・プリセット・トーンバランススポイト・切り抜き・各種セクション操作・レベル補正（入力黒点／ガンマ／入力白点／出力黒点／出力白点・自動レベル補正・RGB/R/G/B 切替・ヒストグラムドラッグ）・8色帯 HSL ミキサー・A/B 比較・コピー／貼付・専用 Undo/Redo・自作レシピ管理（保存／検索／お気に入り／適用／削除）・JSON パック書出／ファイル保存／取込を行う場面を対象とする。Dark / Light 両テーマ、および 1920×1080（大画面）・1280×800（ノート PC）・390×844（スマホ）の各画面幅で、誤確定・無言失敗・取り消し不能な乱れ・見づらさ・見切れなく作業を完結できることを保証する。

### 対象 2 ファイル（他 PR 競合ゼロ・Rust 変更ゼロ）

| 分類 | 対象ファイル |
| :--- | :--- |
| レベル・HSL 補正パネル | `src/features/inspector/PhotoLevelsHslPanel.tsx` |
| 写真インスペクタ | `src/features/inspector/PhotoInspector.tsx` |

※ 共通ヘルパー（`src/app/pointerImeGuards.ts`、`src/app/useStudioShortcuts.ts` 等）、ストア（`photoLevelsHslPresetStore.ts`・`photoCompareEyedropperStore.ts` 等）、他コンポーネント、Rust 側は変更しない。

### 調査で確認された実不具合（`origin/main` = `b29366d4` 時点）

1. **`PhotoLevelsHslPanel.tsx`**
   - **数値入力の緩い解析・負値／ガンマ下限未満黙認・不正フィードバック欠如**: `parseLevelsNumericDraft` が `Number.parseFloat` のみのため、`12abc`・`50px`・`1e2`・`0x10`・`1..2` 等の不正文字列を黙って数値化し、負値（`-5` 等）や `-0`、ガンマの正の下限未満（`0`, `0.05`）も警告なく下限値へ丸めて確定する。不正入力時の `role="alert"` 警告もない。（※既存 `precision-slider-inspector-qa-711.test.ts` 契約の `"1."`→`1`、`"３００"`→`255`、`"１２"`→`12`、`"１．５"`→`1.5`、`""`→`null` は維持する。）
   - **補助入力欄（レシピ名・メモ・検索・JSON テキスト）の IME・連打・Escape 整合不足**:
     - `levels-hsl-recipe-name`: `e.stopPropagation()`・`disabled` ガード・`event.repeat` 保護・非変換 `Escape` 取消がない。
     - `levels-hsl-recipe-memo` / `levels-hsl-recipe-search` / `levels-hsl-json-textarea`: `e.stopPropagation()`・IME・`repeat`・フォーカス中のみ有効な LIFO `Escape` クリアがない。
     - 数値入力欄の LIFO `Escape` ハンドラは下書きを消すがフォーカスを外さない場合があり、`disabled` 切替や別作品／外部 `controlledLevels`・`controlledHsl` 切替時（特に切替前後が同じニュートラル値の場合）に `numericDraft`・アクティブドラッグ・`history`・`snapshotA`・`abView`・`feedback` が残留しうる。
   - **同ティック古いクロージャ参照・下書き未キャンセル・無効化漏れ**:
     - `handleCopyAll`・`handleStoreSnapshotA`・`handleSaveRecipe`・`handleUndo`・`handleRedo`・`handleAutoLevels`・`handleResetCurrentLevelsChannel`・`handleResetAllLevels`・`hsl-reset-band-btn`・`hsl-reset-all-btn` が最新 ref（`latestLevelsRef` / `latestHslRef` / `activeHslBandRef`）でなくレンダー時クロージャを参照。
     - `handleInputSvgPointerDown`・`handleOutputSvgPointerDown` および Undo/Redo・貼付・A↔B 切替・レシピ適用・リセット／コピー／保存／案A記憶で進行中の数値下書きがキャンセルされない。
     - `disabled={true}` でも JSON 書出／ファイル保存／重複モード `<select>`／JSON テキストエリア／JSON 取込が操作可能。
     - `levels-tone-eyedropper-*`・`handleCopyAll`・`handleStoreSnapshotA`・`handleSaveRecipe`・`handleDeleteRecipe`・`handleToggleFavorite`・`handleExportJson`・`handleDownloadJson`・`handleImportJson`・HSL スライダー `onChange` にハンドラ先頭の `if (disabled) return;` ガードがない。
     - ※ 既存 `levels-hsl-presets-ab-760.test.ts` 契約に従い、隠し `<input type="file">` 自体には `disabled` 属性を付けず、トリガーボタンとハンドラ先頭で抑止する。
   - **非同期排他・React 19 参照・古い応答・URL・タイマー・SVG ID・A/B 整合**:
     - `handleImportFile` が `event.currentTarget` でなく `event.target` を参照し、多重読込ロック・`recipeStorage` 切替／アンマウント／連番トークンによる古い応答破棄がない。さらに `await file.text()` 後に古いクロージャの `recipeState` / `duplicateMode` を参照して最新状態を上書きしうる。`file.text` 非対応環境での `FileReader` フォールバックもない。
     - `handleExportJson` に多重実行ロックと古い応答破棄がなく、`navigator.clipboard.writeText` 失敗時でも通常成功（`ok`）として表示する。
     - `handleDownloadJson` が `try/catch` なしで同期 `URL.revokeObjectURL` を呼び、ダウンロード失敗の捕捉や遅延解放・アンマウント時清掃がない。
     - `dragControllerRef` の `onCommit` と `commitLevels`/`commitHsl` で `abView` が最新 ref を参照せず、案A表示中のドラッグ後に `abView` が案Bへ揃わない。
     - 出力レベルグラデーション `<linearGradient id="st-levels-output-grad">` が固定 ID で複数マウント時に衝突しうる。
   - **通知 `role` 混在**: `levels-hsl-feedback` が `error` / `warn` を含め常に `role="status" aria-live="polite"` となっており、失敗・警告が `role="alert"` で通知されない。一方、正常なレシピ削除は `tone: "warn"` で通知されており警告と混同しやすい。
   - **明暗テーマ・最小文字サイズ・狭幅見切れ（実 Chrome 確認済み）**:
     - `bg-[var(--bg-surface)]/75`（CSS 変数透過修飾子）が 4 箇所残存。
     - `border-white/45`（白点スポイト見本がライトテーマで背景に溶ける）、`border-black/35`・`border-black/40` が残存。
     - ヒストグラム待機中 SVG テキストが `fontSize="9"` かつ低コントラスト `#555c6b` で非常に読みづらい。背景ウェルも `bg-[#141518]` 直書き。
     - **390×844 実画面で HSL ヘッダ行の `8色帯` が縦割れ、`色帯リセット`・`全リセット` が `h-[20px]` 固定のまま 2 行折り返ししてはみ出す**。

2. **`PhotoInspector.tsx`**
   - **無効化時の操作漏れ**:
     - 色調補正（マスター）の「初期化」ボタン・ワンクリック色調プリセット・マスター `InspectorSlider` 群・「枠編集」ボタン・`tone-eyedropper-undo-btn` に `disabled={!project}` がなく、`updateField`・`applyPreset`・`handleApplyCropStraighten`・`handleLutChange`・`handleImportLut`・`handleColorMatchConfigChange`・`handleSmartFiltersChange`・`handleLevelsChange`・`handleHslChange`・`handleCropStraightenChange`・`handleLensPerspectiveChange`・`handleMagicWandChange`・`handleResetLayerStyle`・SNS 一括展開 `onClick`・トーンバランススポイト `onClick`・スポイト「元に戻す」 `onClick` に `!project` ガードが不足。
   - **バックエンド非同期失敗・同期例外の無言無視と切替清掃**:
     - `studio.applyMasterAdjustment`・`studio.applyCrop`・`undoLastToneEyedropperSample` の `applyMasterAdjustment` コールバックの拒否・同期例外を捕捉せず、失敗を知らせる `role="alert"` バナーが存在しない。
     - `applyPreset` が `studio.applyMasterAdjustment` の成否を確認せず即座に `onPresetApplied?.(...)` を呼んでいる。
     - `project?.id` 切替時に古いエラー表示・`snsBatchModalOpen`・進行中非同期結果の世代トークンが清掃されない。また `PhotoLevelsHslPanel` に `key={project?.id}` がないため、前後が同値（デフォルト等）の別作品へ切り替えてもパネル内状態・下書き・履歴がリセットされない。
     - `onCaptureLayerBaseRgba` 内の `renderPhotoProToCanvas` 例外を捕捉していない。
     - `scrollSectionIntoView` の `requestAnimationFrame` が連続タブ切替時・アンマウント時にキャンセルされない。
   - **テーマ・狭幅表示（実 Chrome 確認済み）**:
     - `photo-inspector-open-sns-batch-btn` に `hover:brightness-110` が残存。
     - **390×844 実画面で上部カテゴリタブ横の `全展開` ボタンが `全展` / `開` に縦折り返し**する。
     - `effects` カテゴリの変更ドットに `penCutoutModified`・`groundReflectionModified` が反映されていない。（※ `retouchHeal`/`dodgeBurn`/`detailDehaze` はカテゴリ切替対象外の常設 `<details>` なので除外。）

## 通常の入口と一連の利用経過

### シナリオ 1: レベル補正の数値入力厳密検証・下書き保護・確定／取消・Escape LIFO
1. 全角数字・全角小数点・全角符号（例: `１２`、`１．５`、`＋２０`）を正規化して受け付ける。
2. 末尾ゴミ（`12abc`, `50px`）、指数表記（`1e2`）、16進（`0x10`）、多重小数点（`1..2`）、`NaN`・`Infinity`・`-Infinity`・負値（`-5`）・`-0`・記号のみ（`+`/`-`/`.`）・ガンマの正の下限未満（`0`, `0.05`）は拒否し、元の値を復元したうえで `role="alert"` 警告を表示する。既存 #711 互換のため `parseLevelsNumericDraft` における正の上限クランプ（`"３００"`→`255`）および入力途中（`"1."`→`1`）は維持し、`inputBlack` / `inputWhite` の逆転・ギャップ違反（最小幅 2）は既存仕様どおり安全な範囲へ丸めて整合させる。不正警告は正常確定・チャンネル切替・`Escape` 取消時に消去する。
3. 入力途中に無関係な再描画（同一スナップショット値の再供給）が起きても下書きを保持する。
4. 確定／取消／保存系キー（`Enter` / `Escape`）では、日本語 IME 変換中（`isComposing: true` / `keyCode: 229`）および `event.repeat === true` 長押し時に誤確定・誤破棄・誤保存が起きない。SVG スライダーの矢印キー（`ArrowLeft` / `ArrowRight`）長押しによる連続微調整は引き続き許可する（ただし IME 変換中は抑止）。
5. 非変換 `Enter` 確定直後の `blur` で二重確定しない。非変換 `Escape` 取消直後の `blur` で誤保存しない。
6. チャンネル切替（RGB/R/G/B）、ヒストグラム／出力トラックのドラッグ開始、および外部 `levels`/`hsl` 変更時は、進行中ドラッグ・数値下書き・古い通知を即座に破棄し、別チャンネル・別作品へ誤反映しない。`PhotoInspector` は `PhotoLevelsHslPanel` に `key={project?.id ?? "__no_project__"}` を付与し、切替前後が同値（デフォルト等）の別作品切替でも `history`・`snapshotA`・`abView`・下書き・通知が完全に初期化されること。
7. 数値入力編集時・補助入力フォーカス時（値あり）かつ非 `disabled` 時のみ LIFO `Escape` ハンドラを登録し、`Escape`（フォーカスも外して復元）・`blur`・`disabled` 化・アンマウントで即時解除して `hasActiveModalEscapeHandler()` / `isStudioBlockingModalOpen()` の誤残留をゼロにする。

### シナリオ 2: レベル・HSL パネルのレシピ・非同期・無効・切替排他と通知分離
1. `disabled={true}` 時は全編集・書出・取込・保存・適用・削除・お気に入り・JSON ドロワー各操作が属性とハンドラ早期リターンの両方で遮断される（隠し `<input type="file">` 自体は既存 #760 契約通り `disabled` 属性なし）。閲覧・確認専用のチャンネルタブ（`data-levels-channel`）・色帯タブ（`data-hsl-band`）・折りたたみトグル（`levels-hsl-recipes-toggle`, `levels-hsl-json-toggle`）は `disabled={true}` 時も切り替え可能とする。
2. 全操作ハンドラ（コピー・貼付・案A記憶・A↔B・Undo/Redo・自動レベル・初期化・レシピ保存・HSL リセット）は最新 ref（`latestLevelsRef` / `latestHslRef` / `activeHslBandRef` / `abViewRef`）を参照し、値変更系は実行前に進行中ドラッグ・数値下書きをキャンセルする。案A表示中のドラッグ確定後も `abView` が案Bへ整合する。
3. レシピ名・メモ・検索・JSON 欄の IME・`repeat`・非変換 `Escape` クリア・LIFO 解除が機能する。
4. JSON ファイル取込は `event.currentTarget` を同期確保して `value = ""` リセットし、多重読込ロック・`recipeStorage` 切替／アンマウント／連番トークンで古い応答を破棄する。`file.text` 非対応時は `FileReader` フォールバック（成功読込および `onerror`/`onabort`/同期例外時の `role="alert"` とロック解放）を行う。読込完了後の適用は最新 ref の `recipeState` / `duplicateMode` を使う。読込失敗・破損 JSON は `role="alert"` で通知する。
5. JSON 書出は多重実行を防ぎ、クリップボード書込失敗時は成功（`ok`）誤報ではなく警告（`warn` / `role="alert"`）として通知する。ファイル保存は `try/catch` で例外を捕捉して `role="alert"` を返し、成功時は遅延 `URL.revokeObjectURL` とアンマウント時清掃を行う。
6. 成功通知および正常なレシピ削除通知は `role="status"`、失敗／警告通知は `role="alert"` で排他表示する。
7. 出力レベルグラデーション `<linearGradient>` は `useId()` で一意化し、複数パネル同時マウント時も自身の ID を参照して衝突しないこと。
8. **既知制約（対象外ストア無変更）**: `photoLevelsHslPresetStore.ts` の `savePhotoLevelsHslRecipeState` が `setItem` 例外を内部で握り潰すため、ストレージ容量超過などの保存失敗検出は本 PR のスコープ外とする。

### シナリオ 3: 写真インスペクタの無効ガード・バックエンド失敗通知・切替清掃
1. `project` 未設定時は色調マスター初期化・プリセット・マスタースライダー・枠編集・SNS 一括展開・スポイト・スポイト元に戻す・各変更ハンドラが属性と早期リターンで遮断される。
2. `studio.applyMasterAdjustment`・`studio.applyCrop`・スポイト元に戻す操作の `applyMasterAdjustment` コールバックで発生する Promise 拒否や同期例外を捕捉し、`role="alert"` の警告バナーで誠実に知らせる（`閉じる` ボタンで消去可能）。最新操作の成功で自動消去する。`applyPreset` は `applyMasterAdjustment` 成功時のみ `onPresetApplied` を呼ぶ。
   - **既知制約（対象外ストア無変更）**: `photoCompareEyedropperStore.ts` の `undoLastToneEyedropperSample` は呼び出し直後に同期で `clearLastSample("スポイト補正を元に戻しました")` を実行するため、非同期拒否時にストア側トーストが先に出うる点は既知制約とし、`PhotoInspector` 側で `role="alert"` 警告を必ず出して無言失敗を防ぐ。
3. `project?.id` 切替時に古いエラー表示・`snsBatchModalOpen` を清掃し、旧作品の遅延失敗応答で新作品の画面へエラーを出さない。また `PhotoLevelsHslPanel` を `project?.id` キーで再マウントして旧作品の下書き・履歴・比較案を残さない。
4. `onCaptureLayerBaseRgba` は `renderPhotoProToCanvas` の例外を捕捉してクラッシュせず `null` を返す。
5. `scrollSectionIntoView` は連続タブ切替時とアンマウント時の両方で前回の `requestAnimationFrame` をキャンセルし、旧セクションへの誤スクロールやアンマウント後実行を防ぐ。
6. `effects` カテゴリの変更ドットに透視変形・ペン切り抜き・接地影／床面反射を含めて反映する（常設 `<details>` の修復／覆い焼き／明瞭度は対象外）。

### シナリオ 4: 明暗テーマ・最小文字サイズ・狭幅（390px）視認性
1. 対象 2 ファイルで不要な固定 UI 色 `rgba(...)`、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、`10px` 未満文字、`text-[10.5px]`、`disabled:opacity-<100`、`bg-[var(--...)]/<alpha>`、`border-white/...`・`border-black/...`、`bg-[#141518]`（`bg-[var(--meter-well-bg)]` へ置換）および非光学・低コントラスト文字色 `#555c6b`（`var(--canvas-hud-muted)` へ置換）を排除する（SVG ヒストグラムの光学プロット色・データ初期値除く）。`theme-contrast-552.test.ts` の `--accent-on-solid` 契約（青ボタンへの直書き暗文字禁止）を維持する。
2. ヒストグラム待機表示は `fontSize="10"` かつ高コントラストトークン（`var(--canvas-hud-muted)`）で読みやすく表示する。
3. 1920×1080・1280×800（Dark & Light）・390×844 の実 Chrome 画面で、横はみ出しゼロ、白点スポイト枠が Light で視認可能、390px で HSL 見出し・`8色帯`・`色帯リセット`・`全リセット`・`全展開` が折り返し崩れ・見切れを起こさない。

## 既存テストとの整合・検証方針

- 既存関連テスト（`photo-levels-hsl-ui.test.ts`, `levels-hsl-presets-ab-760.test.ts`, `photo-inspector-levels-blend-wiring.test.ts`, `photo-inspector-subtabs-260.test.ts`, `precision-slider-inspector-qa-711.test.ts`, `theme-contrast-552.test.ts`）の全契約を破壊せず維持する。
- 新規 `src/scenarios/photo-insp-hsl-qa-996.test.ts` は `dist/assets` 非依存の React 19 `createRoot` + `act` 最小 DOM ハーネスで `PhotoLevelsHslPanel` と `PhotoInspector` の両方を実マウントし、実イベント（`focus` / `change` / `blur` / `keydown` / `click` / `pointer` / `FileReader` フォールバック / 非同期拒否・同期例外・同値切替・複数マウント Gradient ID）で `act` 警告ゼロのもと全シナリオを検証する。
