# ベジェ曲線調整・タイムシート・被写体追従・主要モーダルの直接操作および入力安全性改善シナリオ（Issue #735）

## 対象者と目的

映像・アニメ・写真の制作者が、以下の 8 つのコンポーネントを日常的に直接操作（ドラッグ・スライダー・キーボード微調整・日本語文字入力・モーダル開閉）する場面を対象とする。

1. `src/features/presets/BezierCurveEditor.tsx`（および `src/features/presets/bezierMath.ts` の純粋比較・検証補助）
2. `src/features/cel_timesheet/CelTimesheetStudioModal.tsx`
3. `src/features/timesheet/XdtsTimesheetStudioModal.tsx`
4. `src/features/tracking/MotionTrackingPanel.tsx`（および `src/features/tracking/motionTrackingMath.ts` の純粋比較補助）
5. `src/features/topbar/ExportModal.tsx`
6. `src/features/topbar/OpenProjectModal.tsx`
7. `src/features/topbar/SaveProjectModal.tsx`
8. `src/features/topbar/ProjectSettingsModal.tsx`

目的は、左主ボタン操作と同一ポインター ID 照合による安全なドラッグ・背景閉じ、捕捉例外・ウィンドウ外操作・フォーカス喪失・中断からの確実な復元、ローカル仮表示と単一確定（無変更／元位置戻し／中断時は 0 回）、モーダル内ドラッグおよび入力編集に対する LIFO 順の `Escape` 分離、ならびに日本語入力（IME）変換中の誤確定・誤閉じ防止を一貫して実現することである。

## ボーイスカウト整理の判断と非競合範囲

- 結論：**局所対応（既存の `src/app/studioCanvasPointerGuards.ts` を再利用し、画面固有の純粋比較・操作補助のみ対象ドメイン内へ局所配置）＋ 競合領域は変更しない**
- 根拠：ポインター捕捉の例外保護、主ボタン／`pointerId` 照合、ウィンドウ追従・`blur`・capture 段階 `Escape` 解除、LIFO モーダル `Escape` 先取り、IME 判定、背景誤閉じ防止は既に `main` に存在する `src/app/studioCanvasPointerGuards.ts` に実装されている。重複する共通モジュールを増やさず、8 画面でそれを一貫再利用する。
- 触れない範囲（オープン PR および別担当領域との完全非競合）：
  - `src/app/pointerImeGuards.ts`、`src/app/PrecisionSlider.tsx`、`src/app/useStudioShortcuts.ts`
  - `src/features/topbar/RenderQueuePanel.tsx`、`src/features/topbar/TopBar.tsx`
  - `src/features/audio/*`、`src/features/layers/*`、`src/features/inspector/*`、`src/features/keying/*`
  - `crates/`、`src-tauri/`、`packaging/`、`Cargo.toml`、`package.json`
- 維持する既存テスト契約：
  - `ux-v19-polish-617.test.ts`（`ExportModal.tsx`: `registerModalEscapeHandler`、`isExportRunningRef`、`onCloseRef`、`if (isExportRunningRef.current) return;`、`e.target === e.currentTarget && !isExportRunningRef.current`）
  - `ux-v20-polish-625.test.ts`（`ProjectSettingsModal.tsx` / `OpenProjectModal.tsx` / `SaveProjectModal.tsx`: `registerModalEscapeHandler`、`onCloseRef`、`busyRef`、`event.target === event.currentTarget`、直接の `window.addEventListener("keydown"` 不使用）
  - `ux-v24-polish-645.test.ts`（`ProjectSettingsModal.tsx`: `backdropMouseDownRef` と `onMouseUp` の左ボタン・背景対象・`!busy` 契約）
  - `presets-browser.test.ts`、`cel-timesheet-490.test.ts`、`cel-xdts-bridge-661.test.ts`、`xdts-roundtrip-491.test.ts`、`track-override-487.test.ts`、`motion-tracking-*.test.ts`、`project-hub-*.test.ts`、`project-export-pro.test.ts`、および `ux-v17`〜`ux-v25` 全契約

## 共通の安全契約

- **主ボタン・ポインター ID 照合**：ドラッグおよび背景押下は `button === 0` の主操作のみ受け付ける。別 `pointerId` の押下・移動・解放・キャンセルは進行中操作を上書き・終了・誤閉じさせない。
- **捕捉失敗耐性とウィンドウ追従・再入安全**：`setPointerCapture` / `hasPointerCapture` / `releasePointerCapture` は `try/catch` と存在確認を通し、失敗・未対応でも `window` リスナーで追従・解放する。終了時は必ず先に内部状態を消去してから捕捉解放を行う。
- **背景誤閉じ防止（6 モーダル）**：モーダル内部押下→背景解放、背景押下→内側解放、右クリック、別ポインター解放、`window blur` や `pointercancel` 後の誤解放では絶対に閉じない。処理中・書き出し中は押下・解放の両時点で再確認して閉じない。
- **IME 変換中保護**：`isComposing`、`nativeEvent.isComposing`、`keyCode === 229`、`nativeEvent.keyCode === 229` のいずれかが真の間は、Enter 送信・登録・保存・作成・追加・ショートカット・矢印微調整・Escape 取消を実行しない。
- **LIFO Escape 分離**：
  1. モーダル内でドラッグ中（ベジェ曲線ハンドル等）の非変換中 `Escape` は、ドラッグ取消・元値復元だけを実行し、モーダルを閉じない。
  2. モーダル内にサブ編集欄（保存先変更・フォルダ追加・シリーズ追加・所属編集・タグ編集等）が開いている場合、非変換中 `Escape` はまずそのサブ編集欄を閉じる。
  3. モーダル内の文字・数値・検索入力欄またはテキストエリア（`<select>`・チェックボックス・ボタン・非編集要素を除く）にフォーカスがある場合、非変換中 `Escape` はまずその入力欄の編集から抜ける（フォーカス解除・必要に応じてフォーカス前値へ復元）だけとし、モーダルを閉じない。
  4. 上記いずれにも該当しない状態で初めてモーダル本体を閉じる。

## シナリオ 1：`BezierCurveEditor.tsx` の P1/P2 ハンドル直接操作・単一確定・中断復元・IME 保護

- 通常の入口：プリセット調整やタイムライン補間画面から 3 次ベジェ曲線エディタを開き、制御点 P1 / P2 のドラッグ、キーボード矢印微調整、数値入力、定番ボタン切替、初期化ボタンを操作する。
- 経過：
  1. P1（または P2）を右クリック・中クリックで押下する。
  2. P1 を左押下してドラッグ開始し、途中で別ポインター（別 `pointerId`）から押下・移動・解放・キャンセルを行う。
  3. P1 を複数座標へ連続ドラッグし、再描画を挟まない同一ティックで最終 `pointermove` 直後に `pointerup` する。
  4. P1 を別座標へ動かした後、元の `(x1, y1)` へ戻して `pointerup` する。または動かさずクリックして離す。
  5. ドラッグ中に `Escape`（モーダルの `registerModalEscapeHandler` が登録済みの状態）、`window blur`、`pointercancel`、`lostpointercapture`、`disabled: true` 化、コンポーネント破棄を発生させる。
  6. `setPointerCapture` が例外を投げる環境でドラッグし、SVG 外の `window` 上で移動・解放する。
  7. 制御点スライダーにフォーカスして日本語変換中（`isComposing: true` / `keyCode: 229`）に矢印キーを押す。また、境界値（例：`x1 === 0`）で `ArrowLeft` を押す。
  8. 既に `defaultCurve` と同値のときに初期化ボタンを押す、または現在値と同値の定番プリセットを押す。
- 期待する観測結果：
  - 右クリック・中クリック・別 `pointerId` はドラッグを開始・上書き・終了しない。
  - ドラッグ中は仮表示（曲線パス・制御点・補助線・プレビュードット・数値表示・説明文）が即時更新される一方、`onChange` は **0 回**。解放時に元位置から変化がある場合のみ最新座標で **1 回だけ** 呼ばれる。
  - 無移動クリック・元位置戻し解放・中断（`Escape` / `blur` / `pointercancel` / `lostpointercapture` / `disabled` / アンマウント）では元の曲線へ復元され、`onChange` は **0 回**。
  - モーダル内でドラッグ中の `Escape` はドラッグのみを取り消し、モーダル本体は閉じない。
  - `setPointerCapture` 例外時もクラッシュせず、`window` 追従で確定または中断復元できる。
  - ドラッグ中の `curve` props の古さ（stale closure）に引きずられず、開始時の `origin` を基準に正確に更新・復元される。
  - 日本語変換中の矢印キー、境界値での変化なし矢印キー、同値初期化・同値プリセット押下では `onChange` が **0 回**。

## シナリオ 2：`CelTimesheetStudioModal.tsx` の背景誤閉じ防止・IME 保護・LIFO Escape 分離

- 通常の入口：セル・タイムシートモーダルを開き、背景クリック、区間・絵名入力欄編集、XDTS 欄編集、Undo/Redo ショートカットを操作する。
- 経過：
  1. 背景オーバーレイを右クリックする、内側で押下して背景で離す、背景で押下して `window blur` / `pointercancel` 後に背景で離す、別 `pointerId` で離す。
  2. 口 A 絵名・新規絵番号・新規絵名・XDTS テキストエリア等の入力欄にフォーカスし、日本語変換中（`isComposing` / `keyCode: 229`）に `Ctrl/Cmd+Z` や `Enter` や `Escape` を押す。
  3. 上記入力欄にフォーカスした状態で、非変換中に `Escape` を 1 回押し、続けてもう 1 回 `Escape` を押す。
  4. 背景を左主ボタンで押下し、同一ポインターで背景を解放する。モーダル閉鎖・破棄時に再生状態と背景ガードを解放する。
- 期待する観測結果：
  - 不正な背景操作では閉じず、左主ボタン背景押下＋同一ポインター背景解放のみ閉じる。
  - 日本語変換中の `Ctrl/Cmd+Z`・`Enter`・`Escape` は誤発火しない。
  - 入力欄フォーカス中の 1 回目 `Escape` はフォーカス解除のみでモーダルを閉じず、編集中のテキストも保持される。2 回目 `Escape` でモーダルが閉じる。
  - 閉鎖・アンマウント後に背景ガードや再生タイマーが残留しない。

## シナリオ 3：`XdtsTimesheetStudioModal.tsx` の背景誤閉じ防止・IME 保護・LIFO Escape 分離

- 通常の入口：タイムシートスタジオ（XDTS）モーダルを開き、読込欄・切替コマ番号入力欄・用意済み絵入力欄を操作する。
- 経過：
  1. 背景オーバーレイへの右クリック、内側押下→背景解放、`blur` / `pointercancel` / 別 `pointerId` 解放を行う。
  2. 読込テキストエリア・切替コマ入力・用意済み絵入力にフォーカスし、日本語変換中に `Enter` / `Escape` を押す。
  3. 入力欄フォーカス中に非変換中 `Escape` を 1 回、続けてもう 1 回押す。
  4. 背景の左主ボタン押下＋同一ポインター解放を行う。
- 期待する観測結果：
  - 不正な背景操作では閉じず、正当な背景クリックのみ閉じる。
  - 日本語変換中の `Enter` / `Escape` で送信やモーダル閉鎖が起きない。
  - 1 回目 `Escape` で入力編集から抜け（入力内容保持・モーダル維持）、2 回目 `Escape` でモーダルが閉じる。

## シナリオ 4：`MotionTrackingPanel.tsx` の無変更抑止・手動補正時刻の復元と IME 保護

- 通常の入口：被写体追従・手ブレ補正パネルで、追跡領域・追従対象・手ブレ補正設定・部分区間の手動補正を操作する。
- 境界明示：`src/app/PrecisionSlider.tsx` は別 PR が変更中のため本件では編集せず、パネル側の確定・変更通知境界で同値抑止を保証する。
- 経過：
  1. 追跡領域・追従設定・追従対象プリセットに対して、結果が変化しない値変更（クランプ後同値・同値再選択）を行う。
  2. 手ブレ補正タブで、現在と同じモード・平滑化アルゴリズム・強度・ズーム上限を再選択／同値確定する。
  3. 手動補正リストで変化のない更新、または 0 件時の「補正をすべて解除」を行う。
  4. 手動補正の「開始時刻 (ms)」「終了時刻 (ms)」入力にフォーカスして値を書き換えた後、非変換中 `Escape` を押す。日本語変換中の `Escape` / `Enter` も試す。
- 期待する観測結果：
  - 値や内容に実質的な変化がない場合、`onRegionChange`・`onAttachmentChange`・`onStabilizationChange`・`onStabilizationCommit`・`onManualOverridesChange` は **0 回** で、追跡結果も無駄に破棄されない。
  - 開始・終了時刻入力中の非変換中 `Escape` でフォーカス前の値へ戻り入力フォーカスが解除される（変換中は復元・解除しない）。
  - 値が実際に変化する通常の操作・リセット・焼き付け・補正追加／削除は従来どおり動作する。

## シナリオ 5：`ExportModal.tsx` の背景誤閉じ防止・IME 保護・LIFO Escape 分離

- 通常の入口：書き出し設定モーダル（静止画・動画・レンダーキュー）を開き、出力ファイル名や数値欄を編集しつつ開閉する。
- 経過：
  1. 背景への右クリック、内側押下→背景解放、`blur` / `pointercancel` / 別 `pointerId` 解放、および書き出し実行中の背景クリックと `Escape` を行う。
  2. 出力ファイル名やビットレート・In/Out 秒入力にフォーカスし、日本語変換中に `Enter` / `Escape` を押す。
  3. 入力欄フォーカス中に非変換中 `Escape` を 1 回、続けてもう 1 回押す。また、静止画タブから SNS 一括書き出しモーダルを開いた状態で `Escape` を押す。
  4. 既存契約（`ux-v19-polish-617.test.ts`）を確認する。
- 期待する観測結果：
  - 不正な背景操作や書き出し実行中は閉じず、非実行時の正当な背景クリックのみ閉じる。
  - 日本語変換中の `Enter` / `Escape` で誤操作が起きない。
  - 入力欄フォーカス中の 1 回目 `Escape` はフォーカス解除のみ、2 回目でモーダル閉鎖。SNS 一括書き出しモーダル表示中はそちらが先に閉じる（LIFO）。
  - `ux-v19-polish-617.test.ts` の全契約が維持される。

## シナリオ 6：`OpenProjectModal.tsx` の背景誤閉じ防止・4 入力欄 IME 保護・LIFO Escape 分離

- 通常の入口：プロジェクトを開くダイアログを開き、保存先変更・案件フォルダ追加・新規シリーズ作成・用途タグ追加・検索欄を操作する。
- 経過：
  1. 背景への右クリック、内側押下→背景解放、`blur` / `pointercancel` / 別 `pointerId` 解放、`busy` 中の背景操作と `Escape` を行う。
  2. 既定保存先・案件フォルダ表示名・新規シリーズ名・用途タグの 4 入力欄で、日本語変換中（`isComposing` または `keyCode: 229`）に `Enter` を押す。
  3. 検索欄にフォーカスして非変換中 `Escape` を押し、続けてもう一度 `Escape` を押す。
  4. サブ編集欄（保存先変更・案件フォルダ追加・新規シリーズ作成・カード所属編集・タグ編集）を開いた状態で `Escape` を押す。
  5. 既存契約（`ux-v20-polish-625.test.ts`）を確認する。
- 期待する観測結果：
  - 不正な背景操作や処理中は閉じず、非処理時の正当な背景クリックのみ閉じる。
  - 4 つの入力欄すべてで、日本語変換確定の `Enter` では適用・登録・作成・追加が一切実行されない。非変換中の `Enter` は従来どおり実行される。
  - サブ編集欄→検索欄フォーカス解除→モーダル閉鎖の順で LIFO 動作する。
  - `ux-v20-polish-625.test.ts` の全契約が維持される。

## シナリオ 7：`SaveProjectModal.tsx` の背景誤閉じ防止・ファイル名 IME 保護・LIFO Escape 分離

- 通常の入口：プロジェクト保存ダイアログを開き、ファイル名入力や既定保存先変更を操作する。
- 経過：
  1. 背景への右クリック、内側押下→背景解放、`blur` / `pointercancel` / 別 `pointerId` 解放、`busy` 中の背景操作と `Escape` を行う。
  2. ファイル名入力欄で日本語変換中（`isComposing` または `keyCode: 229`）に `Enter` を押す。続いて非変換中に `Enter` を押す。
  3. 既定保存先変更入力欄で日本語変換中に `Enter` / `Escape` を押す。また、サブ編集欄を閉じた後にファイル名入力欄フォーカス中で非変換中 `Escape` を 2 回押す。
  4. 既存契約（`ux-v20-polish-625.test.ts`）を確認する。
- 期待する観測結果：
  - 不正な背景操作や保存処理中は閉じず、非処理時の正当な背景クリックのみ閉じる。
  - ファイル名入力欄で日本語変換中の `Enter` では保存・モーダル閉鎖が起きず、非変換中 `Enter` のみ保存が実行される。
  - 既定保存先編集欄閉じ→ファイル名入力フォーカス解除→モーダル閉鎖の順で LIFO 動作する。
  - `ux-v20-polish-625.test.ts` の全契約が維持される。

## シナリオ 8：`ProjectSettingsModal.tsx` の背景ポインター ID / blur 補強・LIFO Escape 分離・既存契約維持

- 通常の入口：プロジェクト設定ダイアログを開き、幅・高さ入力や背景クリック・別ウィンドウ移動を操作する。
- 経過：
  1. 背景で左押下（`pointerId: 1`）後に `window blur` または `pointercancel` を発生させ、復帰後に背景で解放する。
  2. 背景で左押下（`pointerId: 1`）後に別ポインター（`pointerId: 2`）で背景解放する。
  3. 正当な左主ボタン押下＋同一ポインター解放で `onClose` が **1 回だけ**（二重呼び出しなし）実行される。
  4. 従来のマウスのみ操作（`mousedown`→`mouseup`）でも安全に動作し、処理中（`busy`）は閉じない。
  5. 幅・高さ入力欄フォーカス中の非変換中 `Escape` はまずフォーカス解除し、2 回目でモーダルを閉じる。
  6. 既存契約（`ux-v20-polish-625.test.ts` および `ux-v24-polish-645.test.ts`）を確認する。
- 期待する観測結果：
  - `blur` / `pointercancel` / 別 `pointerId` / 内側押下→外側解放 / 右クリック / `busy` 中では閉じない。
  - 正当な背景クリックでは二重閉鎖なく 1 回だけ閉じる。
  - 幅・高さ入力欄フォーカス中の 1 回目 `Escape` でフォーカス解除、2 回目で閉じる。
  - `ux-v20-polish-625.test.ts` と `ux-v24-polish-645.test.ts` の全契約が維持される。

## 実ブラウザ検証計画

- 対象解像度：`1920×1080`（大画面デスクトップ）、`1366×768`（ノート PC）、`390×844`（スマートフォン）
- テーマ：ダーク・ライト両方
- 確認項目：
  - コンソールエラー・ページエラー **0 件**
  - 横スクロールはみ出し **0px**
  - 実際の操作（ベジェハンドルドラッグ→Escape 復元、モーダル背景ドラッグアウト非閉じ→正当背景クリック閉じ、入力フォーカス中の 1 回目 Escape でモーダル維持→2 回目 Escape で閉鎖）が実ブラウザで動作すること
  - 赤枠・吹き出し付き確認画像を PR 本文へ添付すること
