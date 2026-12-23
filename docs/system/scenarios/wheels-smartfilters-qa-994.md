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

※ 共通ヘルパー（`src/app/pointerImeGuards.ts`、`src/app/useStudioShortcuts.ts`、`src/app/PrecisionSlider.tsx`、`src/features/inspector/InspectorSlider.tsx` 等）、他コンポーネント、Rust 側は変更しない。

### ボーイスカウト整理の判断

不要（局所対応のみ）。構造変更・ファイル分割・共通層移動を伴わず、対象 2 パネル内部の入力検証・状態清掃・非同期排他・通知分離・テーマトークン統一に閉じた修正で安全に解決できる。

### 調査で確認された実不具合（`origin/main` = `ecb7fba7` 時点）

1. **`ColorWheelsPanel.tsx`**
   - **ホイール輝度スライダー・値表示・各種コールバック**: `SingleColorWheel` の `<input type="range">` `onChange` に `Number.isFinite`・`[-1, 1]` クランプ・`disabled` ガードがなく、`onDoubleClick` リセットもホイール本体・レンジ共に `disabled` 未確認。`formatSigned` は `-0.0001` を `"-0.00"` と表示し得る。`PrecisionSlider` 側のコールバックも `selectedClip`・有限値ガードを徹底する。
   - **ポインタードラッグ中のクリップ切替／`disabled` 化／アンマウント誤上書き**: `latestOnChangeRef` がレンダー中に更新されるため、クリップ A をドラッグ中にクリップ B へ切替またはアンマウントすると、キャンセル処理がクリップ A の開始ベクトルでクリップ B を上書きし得る。また `disabled` 化でドラッグが自動キャンセルされない。`updateFromClientPos` も `rect.width <= 0` / 非有限座標 / `radius <= 0` のガードがなく、`e.isPrimary === false` の副ポインターや、ドラッグ中の古い `vector.luma` 参照による上書きリスクがある。
   - **キーボード・IME・Escape LIFO**: `handleColorWheelsKeyDown` に `event.repeat` ガードと `isStudioBlockingModalOpen`（他モーダル／優先 Escape 登録中の抑止）がない。`useEffect` の依存配列が欠落し毎レンダーでリスナーを着脱している。
   - **非同期無言失敗・多重一括適用・状態残留**: `updateSelectedClipAdjustment`・`batchUpdateClipAdjustments`・`updateClipAdjustment`・`syncClipAdvancedColor`・`upsertCustomLut` が `void` 投げっぱなしで例外・`null` 戻り値を捕捉せず、`role="alert"` の失敗表示がない。一括適用に `batchApplyingRef` 排他ロックがなく、連打で多重実行され得る。`projectScopeId` / `selectedClip?.id` 切替時に `wheelsByClip`・`statusNote`・`powerGradesFeedback`・`powerGradesImportError`・エラー表示が清掃されず、古い非同期完了を破棄するトークンもない。さらに上部「全戻し」ボタンの `disabled` 条件にカラーカーブ変更（`clipColorCurvesActive`）が欠けている。
   - **通知分離・明暗テーマ・最小文字サイズ**: `statusNote` に `role="status"` / `role="alert"` の分離がない。`text-[8px]`・`text-[9px]` が多数残存し、`bg-[var(--bg-surface)]/70`・`bg-[var(--bg-surface)]/50`・`bg-[var(--bg-canvas)]/70`・`hover:bg-[var(--accent-focus)]/25` の半透明 `var(--...)/<alpha>`、`opacity-50`・`opacity-25`・`opacity-95` の減光、ホイール盤面・輝度トラックの固定色 hex（`#0f1013`, `#141518`, `#262a32`, `#242830`, `#282c35`, `#4f5666`, `#4b8df8`, `#c4c9d4`, `#e6e8ec`）がライト／ダーク視認性を損ねている。

2. **`SmartFiltersPanel.tsx`**
   - **フィルム粒子シード・カラー入力・レシピ入力の堅牢性**: 粒子シード欄が `type="number"` の `Number.parseInt` 直結で、`"123abc"` を黙って受理し、全角数字 `"１３３７"` を拒否し、空欄・範囲外・`1e3`・`0x10`・`NaN`/`Infinity`・負値の復元と下書き管理（`draftRef` 同期）・Enter/Escape/IME/`repeat` 保護がない。カラー入力（グラデーションマップ・ハーフトーン2色）に小文字 6 桁 `#rrggbb` 正規化がない。レシピ名入力の Enter は `!e.nativeEvent.isComposing` のみで `e.isComposing` / `keyCode === 229` / `event.repeat` を漏らしている。
   - **フォーカス中のみの Escape LIFO 整合**: 追加メニュー・レシピ名／メモ／検索・JSON テキストエリア・粒子シード欄に `registerModalEscapeHandler` による LIFO 優先解除がない。閉じる／折りたたむ／削除／`disabled` 化／アンマウント時に登録が確実に解除され `isStudioBlockingModalOpen` が絶対に誤残留しない仕組みが必要。
   - **React 19 `event.currentTarget`・非同期排他・タイマー・書出失敗**: `handleImportFile` が `event.target` を参照し、二重読込ロック（`fileBusyRef`）・`FileReader` フォールバック・同期例外捕捉・レイヤー／ストレージ切替／アンマウント後の stale 応答破棄がない。`handleExportJson` も排他ロック・アンマウント／切替トークンがなく、クリップボード失敗を握りつぶしている。`handleDownloadJson` は `try/catch` なしで例外を投げ得る上、`URL.revokeObjectURL` を `click()` 直後に同期実行している（遅延解放＋アンマウント時タイマー清掃が必要）。ファイル入力 `<input type="file">` に `disabled={disabled}` が欠落し、各ハンドラ（コピー・保存・削除・お気に入り・書出・保存DL・取込・カード操作）に `if (disabled) return;` の早期リターンが欠けている。
   - **通知 `role` 分離・切替清掃・テーマ**: ライブフィードバックが `tone === "error"` / `"warn"` でも常に `role="status"` のままになっている。`layerName` / `storage` 切替時や `disabled` 化時に `addMenuOpen`・古い `feedback` が残留する。空状態枠に `bg-[var(--bg-surface)]/40` が残存し、全ボタン／入力の無効状態表示と 390px 狭幅の折り返し・オーバーフロー防止を徹底する。

## 通常の入口と一連の利用経過

### シナリオ 1: カラーホイールのドラッグ安全・キーボード／IME・非同期保護・全戻し
1. **ポインタードラッグと境界クランプ**:
   - `rect.width === 0`・非有限座標（`NaN`/`Infinity`）でドラッグ操作が起きても `NaN` や 0 除算を起こさず安全に無視される。
   - ドラッグ中の `Escape`（非変換）・`pointercancel`・`lostPointerCapture`・`window blur` では開始時のベクトルへ復元される。
   - **クリップ切替・`disabled` 化・アンマウント保護**: クリップ A をドラッグ中にクリップ B へ切り替わった場合、ドラッグは中断・リスナー解除され、クリップ A の開始ベクトルがクリップ B へ誤上書きされない。`disabled` 化やアンマウント後も Escape 優先登録（`hasActiveModalEscapeHandler`）および `isStudioBlockingModalOpen` が残留しない。
   - 輝度スライダーの `NaN`/範囲外入力を安全にクランプ・無視し、`disabled` 中のレンジ変更・ダブルクリックリセットを遮断する。
   - `formatSigned(-0.0001, 2)` が `"-0.00"` にならず `"0.00"` となる。
2. **キーボード `Shift+D`・IME・repeat・モーダル遮断**:
   - 日本語 IME 変換中（`isComposing: true` / `keyCode: 229`）、キー長押し（`repeat: true`）、および他モーダル表示中（`isStudioBlockingModalOpen` / `exportModalOpen`）は `Shift+D` で一括バイパスが誤動作しない。
   - 非変換・非長押しの通常 `Shift+D` でのみ一括バイパスが切り替わる。
3. **非同期失敗・`null` 戻り値・多重一括適用防止・切替清掃**:
   - `updateSelectedClipAdjustment`・`batchUpdateClipAdjustments`・`updateClipAdjustment`・`syncClipAdvancedColor`・`upsertCustomLut` の reject または `null` 戻り値を捕捉し、`role="alert"` のエラーバナーを表示して成功通知（`role="status"`）を消去する。
   - トラック一括適用の同ティック二重クリックは `batchApplyingRef` で抑止され、IPC 呼び出しは 1 回のみ実行される。
   - 作品切替（`projectId` 変更）時に `wheelsByClip`・`statusNote`・`panelError`・`powerGradesFeedback`・`powerGradesImportError` が清掃され、切替前に開始した古い非同期応答で新作品の表示が汚染されない。
   - カラーカーブのみ変更されている状態でも上部「全戻し」ボタンが有効になり、全色調を初期化できる。

### シナリオ 2: スマートフィルターの数値・カラー・IME・LIFO Escape・非同期排他
1. **粒子シード入力（全角正規化・厳密検証・確定／取消）**:
   - 全角 `"１３３７"` を `1337` として確定できる。
   - `""`・`"123abc"`・`"1e3"`・`"0x10"`・`"12.5"`・`"-5"`・`"NaN"`・`"Infinity"`・`"9999999"` を拒否し、直前の有効値へ復元して不正値を確定しない。
   - `Enter` 確定直後の `blur` で二重確定せず、`Escape` 取消直後の `blur` で誤保存しない。
   - 日本語 IME 変換中（`isComposing` / `keyCode === 229`）と `event.repeat` の `Enter`/`Escape` を無視する。
2. **カラー入力正規化**:
   - グラデーションマップ各色およびハーフトーン2色モードのインク／用紙色へ `#fff`・` #F0a `・`#ff00ff88`・`"invalid"` が渡されても小文字 6 桁 `#rrggbb` へ正規化される。
3. **レシピ入力・追加メニュー・JSON 欄の LIFO Escape と無関係更新保護**:
   - 追加メニュー展開中（非 `disabled`）は Escape 優先登録され、Escape でメニューを閉じて登録解除する。
   - レシピ名／メモ／検索／JSON テキストエリア／粒子シード欄はフォーカス中かつ非 `disabled` 時のみ `registerModalEscapeHandler` へ登録し、`blur`・折りたたみ・カード削除・`disabled` 化・アンマウント時に即解除して `isStudioBlockingModalOpen` を絶対に誤残留させない。
   - レシピ名欄の IME 変換中／`repeat` 中 Enter で保存されない。
   - 親から無関係な再描画（同一レイヤー・別プロップス更新）が来ても入力中のレシピ名・メモ・シード下書きが消失しない。
4. **`disabled` 完全遮断・ファイル読込／書出排他・切替清掃・通知分離**:
   - `disabled={true}` 時は隠し `<input type="file">` を含む全操作要素が `disabled` になり、各ハンドラも早期リターンで遮断される。
   - ファイル取込ハンドラは `event.currentTarget` を同期確保して `value = ""` リセットし、待機中の二重読込・`layerName`/`storage` 切替後の stale 応答反映を抑止する。`file.text()` の reject / 同期 throw（および `FileReader` フォールバックの `onerror`/`onabort`/throw）を捕捉し `role="alert"` を表示する。
   - ファイル保存（`handleDownloadJson`）は失敗時に `role="alert"` を出して成功表示せず、成功時の `URL.revokeObjectURL` は遅延解放してアンマウント時にタイマー清掃する。
   - `JSON 書出` のクリップボード書込失敗は握りつぶさず警告通知（`role="alert"`）として正直に知らせる。
   - 通知バナーは成功（`ok`）を `role="status"`、警告・失敗（`warn`/`error`）を `role="alert"` で明確に分離する。
   - `layerName` / `storage` 切替時に古い `feedback` と `addMenuOpen` を清掃し、非同期トークンを破棄する。

### シナリオ 3: 明暗テーマ視認性・固定色／極小文字排除・実画面レイアウト
1. 両ファイルに固定色 `rgba(...)`、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、`text-[8px]` / `text-[9px]` / `text-[10.5px]`、`disabled:opacity-<100`、`var(--...)/<alpha>`、`event.target.value = ""`、`dist/assets` 依存を残さない。
2. ホイール盤面の SVG ガイド・カーソル・輝度トラックを CSS テーマトークンへ統一し、ライト／ダーク両テーマで視認性を確保する。
3. 実 Chrome（1920×1080 Dark、1280×800 Dark & Light、390×844 Dark）で横はみ出しゼロ・文字見切れゼロ・コントラスト破綻ゼロを確認する。

## 既存テストとの整合・検証方針

- 既存関連 Vitest テストを維持しつつ、`src/scenarios/wheels-smartfilters-qa-994.test.ts` を **`dist/assets` 非依存** の React 19 `createRoot` + `act` 最小 DOM ハーネスで作成し、両コンポーネントを実マウントして実イベントで全シナリオを検証する。
- Zero-Rust 作業のため `cargo` は一切実行せず、`pnpm lint`・`pnpm typecheck`・`python3 scripts/arch-check.py`・関連 Vitest・`pnpm build`・実 Chrome 目視撮影で検証する。
