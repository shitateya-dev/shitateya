# 利用者シナリオ: カラーホイールとスマートフィルターの入力安全性・非同期保護・ポインター安全性・視認性保証（Issue #994）

## 対象者・利用状況

映像制作者がタイムライン編集画面のカラーホイールパネルで明暗・中間調の色調補正、コピー／選択貼付、PowerGrades 適用・一括適用を行う場面、および写真制作者がスマートフィルターパネルで非破壊フィルターの追加・並べ替え・複製・粒子シード調整・色指定・自作レシピ保存・JSON 共有入出力を行う場面を対象とする。Dark / Light 両テーマ、および 390×844（スマホ）・1280×800（ノート PC）・1920×1080（大画面デスクトップ）の各画面幅で、誤入力・誤確定・無言失敗・多重競合・ドラッグ残留・コントラスト不足なく安全に作業を完結できることを保証する。

### 対象 4 ファイル（他 PR と完全非重複・Rust 変更ゼロ）

| 分類 | 対象ファイル |
| :--- | :--- |
| カラーホイールパネル | `src/features/timeline/ColorWheelsPanel.tsx` |
| スマートフィルターパネル | `src/features/inspector/SmartFiltersPanel.tsx` |
| 利用者シナリオ正本 | `docs/system/scenarios/wheels-smartfilters-qa-994.md` |
| 実 DOM シナリオ検証 | `src/scenarios/wheels-smartfilters-qa-994.test.ts` |

※ 共通ヘルパー（`src/app/pointerImeGuards.ts`、`src/app/useStudioShortcuts.ts`、`src/app/PrecisionSlider.tsx`、`src/features/inspector/InspectorSlider.tsx` 等）、`smartFilterMath.ts`、`smartFilterRecipeStore.ts`、他コンポーネント、Rust 側は変更しない。

### ボーイスカウト整理の判断

不要（局所対応のみ）。構造変更・ファイル分割・共通層移動を伴わず、対象 2 パネル内部の入力検証・状態清掃・非同期排他・通知分離・テーマトークン統一に閉じた修正で安全に解決できる。

### 既存テストとの互換制約（厳守）

1. **隠し `<input type="file">` の `disabled` 属性**（`src/scenarios/smart-filters-recipes-714.test.ts:491-505`）：`disabled={true}` 時の隠し `<input type="file">` に `disabled` を**付けない**明示契約があるため、隠し input 自体には `disabled` を付与せず、トリガーボタン `disabled={disabled}`＋クリックハンドラ早期リターン＋`handleImportFile` 先頭での `event.currentTarget.value = ""` 同期リセットと `if (disabled || fileBusyRef.current) return;` で完全に遮断する。
2. **`handleColorWheelsKeyDown` の既存 4 キー呼び出し互換**（`src/scenarios/timeline-audio-color-3d-manip-qa-676.test.ts:278-299`）：`ColorWheelsKeyDownContext` へ追加する `modalOpen?: boolean` はオプショナル互換とし、パネル内 `useEffect` リスナー側で `isStudioBlockingModalOpen({ exportModalOpen: Boolean(studio.exportModalOpen) })` の結果を渡す。
3. **光学色・データ初期値・スコープ外子パネル**：`ColorWheelsPanel.tsx` の色相環 `conic-gradient`（光学色）はテーマトークン化対象外とし、盤面背景・枠・SVG ガイド・カーソル・輝度トラックのみ既存 `src/styles/theme.css` トークンへ統一する。`SmartFiltersPanel.tsx` のグラデーション初期色データ（`#101828` 等）およびスコープ外子パネルは禁止 UI 色検査の対象外とする。
4. **既知制約（スコープ外）**：`smartFilterRecipeStore.ts` の `saveSmartFilterRecipeState` は `storage` 書込例外を内部で捕捉・無視する実装であり、本 PR ではスコープ外として変更しない（パネル側の契約として明記）。また `useStudioState.ts` の `runAction` は reject を内部で捕捉して `lastError` を設定し `null` を返すが、`updateSelectedClipAdjustment` 等は `Promise<void>` として解決される。そのためパネル内では **(a)** reject・同期 throw・明示 `null` 戻り値の捕捉、**(b)** 楽観更新前の `wheelsByClip` ロールバック、**(c)** 成功通知の抑止と `role="alert"` 表示を徹底し、本番の `runAction` 契約変更は行わない。

### 調査で確認された実不具合（`origin/main` = `ecb7fba7` 時点）

1. **`ColorWheelsPanel.tsx`**
   - **輝度スライダーのダブルクリック伝播バグ・値検証**：`<input type="range" onDoubleClick>` が親ホイール `div` の `onDoubleClick={onReset}` へバブリングし、輝度だけでなく色味（`x`/`y`）まで全リセットされる。また `onChange` に `Number.isFinite`・`[-1, 1]` クランプ・`disabled` ガードがなく、ホイール本体 `onDoubleClick` にも `disabled` ガードがない。`formatSigned` は `-0.0001` を `"-0.00"` と表示し得る。`PrecisionSlider` のコールバックにも `selectedClip`・有限値・範囲クランプがない。
   - **ポインタードラッグ中の誤上書き・境界未保護**：`latestOnChangeRef` がレンダー中に更新されるため、クリップ A ドラッグ中にクリップ B へ切替／アンマウントすると、キャンセル復元がクリップ A の開始ベクトルでクリップ B を誤上書きし得る。`disabled` 化で自動中断されず、`e.isPrimary === false` / `e.button !== 0` 無視、`pointerup` 後の遅延 `pointermove`/`lostPointerCapture` 無視、ドラッグ中の最新 `vector.luma` 参照（外部変化による上書き防止）、`rect.width <= 0` / `rect.height <= 0` / 非有限座標ガードが不足している。
   - **キーボード・IME・Escape LIFO**：`handleColorWheelsKeyDown` に `event.repeat` ガードとオプショナル `modalOpen`（実リスナーでは `isStudioBlockingModalOpen` を渡す）がない。`useEffect` の依存配列が欠落し毎レンダーでリスナーを着脱している。
   - **非同期無言失敗・多重一括適用・状態残留・全戻し漏れ**：`updateSelectedClipAdjustment`・`batchUpdateClipAdjustments`・`updateClipAdjustment`・`syncClipAdvancedColor`・`upsertCustomLut` の reject / 同期 throw / `null` 戻り値を捕捉せず、`role="alert"` の失敗表示と `wheelsByClip` ロールバックがない。一括適用に `batchApplyingRef` 排他ロックがなく連打で多重実行され得る。`applied.changed === false` や `batch.updatedCount === 0` のときも無条件通知しない配慮が必要。`projectScopeId` / `selectedClip?.id` 切替時に古い `wheelsByClip`（作品切替時）・`statusNote`・`panelError`・`powerGradesFeedback`・`powerGradesImportError` の清掃と非同期トークン破棄がない。上部「全戻し」の `disabled` 条件に `clipColorCurvesActive` が欠けている。
   - **通知分離・明暗テーマ・最小文字サイズ**：`statusNote` に `role="status"` / `role="alert"` 排他分離がない。`text-[8px]`・`text-[9px]`、`bg-[var(--bg-surface)]/70`・`bg-[var(--bg-surface)]/50`・`bg-[var(--bg-canvas)]/70`・`hover:bg-[var(--accent-focus)]/25`、`opacity-50`・`opacity-25`・`opacity-95`、盤面・SVG・輝度トラックの固定 hex が残存している。

2. **`SmartFiltersPanel.tsx`**
   - **フィルム粒子シード・カラー・レシピ／JSON 入力**：粒子シード欄が `type="number"` の `Number.parseInt` 直結で `"1337"` が実画面で見切れ、`"123abc"` を黙って受理し全角 `"１３３７"` を拒否し、空欄・範囲外・`1e3`・`0x10`・`12.0`・`NaN`/`Infinity`・負値の厳密判定と復元・下書き同期（`draftRef`）・Enter/Escape/IME/`repeat` 保護がない。シャッフル処理も非有限・負値安全化が必要。カラー入力は初期値・`onChange` ともに小文字 6 桁 `#rrggbb` 正規化が必要で、`params.stops` 欠損／1 色でもクラッシュしない必要がある。レシピ名 Enter は `!e.nativeEvent.isComposing` のみで `e.isComposing` / `keyCode === 229` / `e.repeat` が漏れている。
   - **フォーカス中のみの Escape LIFO**：追加メニューと各入力欄（粒子シード・レシピ名／メモ／検索・JSON テキストエリア）に `registerModalEscapeHandler` による LIFO 優先解除がなく、1 階層ずつ閉じて背後モーダルを誤閉鎖しない整合と、折りたたみ・削除・`addMenuOpen` 中の `disabled` 化・アンマウント全経路での完全解除が必要。
   - **React 19 `event.currentTarget`・非同期排他・タイマー・書出失敗**：`handleImportFile` が `event.target` を参照し、二重読込ロック（`fileBusyRef`）・`FileReader` 全分岐（`onload`/`onerror`/`onabort`/同期 throw）・切替／アンマウント後の stale 応答破棄がない。`handleExportJson` も排他ロック・トークンがなく `navigator.clipboard.writeText` 未定義／reject／throw を握りつぶしている。`handleDownloadJson` は同期例外捕捉がなく `URL.revokeObjectURL` を同期実行している（遅延解放＋アンマウント `clearTimeout`）。各変更・書出・取込ハンドラに `if (disabled) return;` 早期リターンが欠けている。
   - **通知 `role` 分離・切替清掃・テーマ**：`feedback` が `tone === "error"` / `"warn"` でも常に `role="status"` のまま。`layerName` / `storage` 切替時に `addMenuOpen`・古い `feedback` を清掃する（編集中の `recipeName`/`recipeMemo`/`recipeQuery`/`jsonText`/`collapsedIds` は無関係更新で維持しつつ、レイヤー／ストレージ切替時は `addMenuOpen` と `feedback` をクリアし非同期トークンを更新する。ただし `disabled` 化時は `addMenuOpen` を閉じフォーカス解除で Escape 登録を外す）。閲覧用トグル（カード折りたたみ・レシピ開閉・JSON 引き出し開閉）は `disabled={true}` 時も内容確認のため許可する。空状態枠に `bg-[var(--bg-surface)]/40` が残存している。

## 通常の入口と一連の利用経過

### シナリオ 1: カラーホイールのドラッグ安全・キーボード／IME・非同期保護・全戻し
1. **ポインタードラッグと境界クランプ・ダブルクリック分離**:
   - `rect.width <= 0`・`rect.height <= 0`・非有限座標（`NaN`/`Infinity`）でドラッグ操作が起きても `NaN` や 0 除算を起こさず安全に無視する。
   - `e.isPrimary === false`・`e.button !== 0` を無視し、`pointerup` 後の遅延 `pointermove`/`lostPointerCapture` を無視する。
   - ドラッグ中の非変換 `Escape`・`pointercancel`・`lostPointerCapture`・`window blur` では開始時のベクトルへ復元する。IME 変換中の `Escape` は素通りさせドラッグ中断しない。
   - ドラッグ中に外部から `vector.luma` が変わった場合、古い `luma` スナップショットで上書きせず最新 `luma` を保持する。
   - クリップ A をドラッグ中にクリップ B へ切り替わった場合は即座に中断・リスナー解除し、クリップ A の開始ベクトルをクリップ B へ誤上書きしない。`disabled` 化時も中断し、アンマウント時は復元書き込みせずリスナーとキャプチャのみ清掃して `hasActiveModalEscapeHandler()` / `isStudioBlockingModalOpen({ exportModalOpen: false })` を `false` に保つ。
   - 輝度スライダーの `onDoubleClick` は `e.stopPropagation()` し、色味（`x`/`y`）を消さず輝度 `luma` のみ `0` にリセットする。`disabled` 中のレンジ変更・ダブルクリックリセットは遮断し、非有限・範囲外値は安全に拒否／`[-1, 1]` クランプする。
   - `formatSigned` は `NaN`/`Infinity`/`-0`/`+0.0001`/`-0.0001` を `"0.00"`（符号なしゼロ）に整える。`PrecisionSlider` コールバックは `selectedClip === null`・非有限値を無視し、`[-1, 1]` へクランプする。
2. **キーボード `Shift+D`・IME・repeat・モーダル遮断**:
   - 日本語 IME 変換中（`isComposing: true` / `keyCode: 229`）、キー長押し（`repeat: true`）、および他モーダル表示中（`exportModalOpen: true` / オプショナル `modalOpen: true` / パネルリスナー経由の `isStudioBlockingModalOpen`）は `Shift+D` で一括バイパスが誤動作しない。
   - 既存 4 キー ctx で `handleColorWheelsKeyDown` を呼んでも互換動作する。
3. **非同期失敗・`null` 戻り値・多重一括適用防止・切替清掃・排他通知**:
   - クリップ更新・一括適用・詳細同期・カスタム LUT 登録の reject / 同期 throw / `null` 戻り値を捕捉し、楽観更新した `wheelsByClip` を直前値へ戻したうえで、`role="alert"` のエラーバナーを表示し成功通知（`role="status"`）を消去する（エラーと成功が同時表示されない）。
   - トラック一括適用の同ティック二重クリックは `batchApplyingRef` で抑止し（`finally` で解除）、1 回のみ実行する。途中失敗時は成功通知を出さず `role="alert"` とする。`applied.changed === false` や `batch.updatedCount === 0` のときは完了通知を出さない。
   - `projectScopeId` 切替時は `wheelsByClip`・`statusNote`・`panelError`・`powerGradesFeedback`・`powerGradesImportError` を清掃し、`selectedClip?.id` 切替時は `statusNote`・`panelError`・`powerGradesFeedback`・`powerGradesImportError` を清掃して、切替前に開始した古い非同期応答で新クリップ／新作品を汚染しない。
   - カラーカーブのみ変更されている状態でも上部「全戻し」ボタンが有効になり、全色調を初期化できる。

### シナリオ 2: スマートフィルターの数値・カラー・IME・LIFO Escape・非同期排他
1. **粒子シード入力（許容整数範囲 `1..99991`・正規化・厳密検証・確定／取消）**:
   - `type="text" inputMode="numeric"` に改め、`"1337"` が実画面で見切れない幅を確保する。
   - 許容範囲は **`1..99991` の整数**（`smartFilterMath.ts` のシャッフル周期に整合）。全角数字（`０-９`）・前後空白・先頭 `+`・先頭ゼロ（例: `"０００４２"`→`42`、`"＋１３３７"`→`1337`）を正規化して確定できる。
   - `""`・`"0"`・`"99992"`（境界±1）・`"-1"`・`"－５"`（全角負号）・`"12.0"`・`"12.5"`・`"123abc"`・`"1e3"`・`"0x10"`・`"NaN"`・`"Infinity"` を拒否し、直前の有効値へ復元して不正値を確定しない。
   - `Enter` 確定直後の `blur` で二重確定せず、`Escape` 取消直後の `blur` で誤保存しない。IME 変換中（`isComposing` / `keyCode === 229`）と `event.repeat` の `Enter`/`Escape` を無視する。
   - シャッフルボタンは `disabled` 時遮断し、元シードが非有限／負値でも安全な正整数 `1..99991` へ遷移する。
2. **レシピ／JSON 入力境界と下書き保持**:
   - 空白のみ名・大小文字／空白差の重複名・空スタックでの保存 Enter・不正／空 JSON・`rejected > 0` の取込結果を `role="alert"` で通知し、失敗時は入力下書きを消さない（成功時のみレシピ名／メモをクリア）。64 文字超のレシピ名／240 文字超のメモは `maxLength` と store 側切り詰めの両方で破綻しない。
3. **カラー入力正規化（初期値 & `onChange`）**:
   - グラデーションマップ各色・ハーフトーン 2 色モードのインク／用紙色において、初期 props および `onChange` 値の `#fff`・` #F0a `・`#AABBCC` を小文字 6 桁 `#rrggbb` へ正規化し、`#ff00ff88`・`"invalid"` は各スロット既定色（暗部 `#101828`・中間 `#7c6f64`・明部 `#f5e6cc`・インク `#14213d`・用紙 `#ffd166`）へ安全にフォールバックする。`params.stops` 欠損・1 色でもクラッシュしない。
4. **追加メニュー・入力欄の LIFO Escape 順序と完全解除**:
   - `addMenuOpen` と入力欄が同時に開いている場合、Escape 1 回目で最前面の登録（フォーカス中の入力欄）のみを閉じ／取消し、2 回目で `addMenuOpen` を閉じ、背後モーダルを閉じない。
   - IME 変換中の Escape は変換取消を優先して素通りさせる。
   - レシピ名 Enter の `isComposing` / `keyCode === 229` / `repeat` を抑止する。
   - `addMenuOpen` 中に `disabled={true}` 化するとメニューを自動閉鎖して登録解除する。折りたたみ・カード削除・レシピ／JSON 閉鎖・レイヤー／ストレージ切替・アンマウントの全経路で `hasActiveModalEscapeHandler()` と `isStudioBlockingModalOpen({ exportModalOpen: false })` が `false` へ戻る。
   - 親からの無関係な再描画（同一 `layerName`/`storage`）で編集中のレシピ名・メモ・検索語・JSON テキスト・シード下書きが消えない。
5. **`disabled` 完全遮断（既存互換維持）・ファイル読込／書出排他・切替清掃・通知分離**:
   - 隠し `<input type="file">` には `disabled` を付与しない一方、トリガーボタン `disabled={disabled}` と `handleImportFile` 早期リターン＋`event.currentTarget.value = ""` 同期リセットで完全遮断する。閲覧用トグル（カード折りたたみ・レシピ／JSON 開閉）は `disabled={true}` 時も許可する。
   - `fileBusyRef` ロック中に別ファイルが選ばれた場合は `value = ""` のみ同期リセットし、2 本目の読込を開始しない。`file.text()` reject / 同期 throw、および `FileReader` フォールバック全分岐（`onload`/`onerror`/`onabort`/同期 throw）を捕捉し `role="alert"` を表示する。`layerName`/`storage` 切替・アンマウント後の stale 応答では `setJsonText`/`setRecipeState`/`setFeedback` を呼ばない。
   - `handleExportJson` は連打排他ロック・stale トークンを持ち、`navigator.clipboard.writeText` が未定義／reject／throw の場合は成功を偽装せず `role="alert"` 警告を表示する。
   - `handleDownloadJson` は同期例外を捕捉して `role="alert"` を表示（成功表示しない）し、成功時の `URL.revokeObjectURL` は遅延解放＋アンマウント `clearTimeout` で清掃する。
   - 通知バナーは成功（`ok`）を `role="status"`、警告・失敗（`warn`/`error`）を `role="alert"` で排他表示する。
   - `layerName`/`storage` 切替時は `addMenuOpen` と古い `feedback` を清掃し非同期トークンを更新する（`recipeName`/`recipeMemo`/`recipeQuery`/`jsonText`/`collapsedIds` は無関係更新・意図的保持として扱う）。

### シナリオ 3: 明暗テーマ視認性・固定色／極小文字排除・実画面レイアウト
1. 両ファイルの UI クラス／スタイルに固定色 `rgba(...)`、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、`text-[8px]` / `text-[9px]` / `text-[10.5px]`、`disabled:opacity-<100`、`opacity-50` / `opacity-25` / `opacity-95`、`var(--...)/<alpha>`、`event.target.value = ""`、`dist/assets` 依存を残さない。
2. 色相環 `conic-gradient`（光学色）を除くホイール盤面背景・枠・SVG ガイド・カーソル・輝度トラックを既存 `src/styles/theme.css` トークンへ統一する（SVG `strokeOpacity`/`fillOpacity` もテーマトークンまたは明瞭な不透明表現へ整理する）。
3. 実 Chrome（1920×1080 Dark、1280×800 Dark & Light、390×844 Dark）で横はみ出しゼロ・文字見切れ（シード `1337` 含む）ゼロ・コントラスト破綻ゼロを確認する。

## 既存テストとの整合・検証方針

- 既存関連 Vitest テスト（`smart-filters-recipes-714.test.ts`、`timeline-audio-color-3d-manip-qa-676.test.ts`、`timeline-ux-polish-234.test.ts`、`film-look-halation-361.test.ts` 等）を維持しつつ、`src/scenarios/wheels-smartfilters-qa-994.test.ts` を **`dist/assets` 非依存** の React 19 `createRoot` + `act` 最小 DOM ハーネスで作成し、両コンポーネントを実マウントして実イベントで全シナリオを検証する。
- Zero-Rust 作業のため `cargo` は一切実行せず、`pnpm lint`・`pnpm typecheck`・`python3 scripts/arch-check.py`・関連 Vitest・`pnpm build`・実 Chrome 目視撮影で検証する。
