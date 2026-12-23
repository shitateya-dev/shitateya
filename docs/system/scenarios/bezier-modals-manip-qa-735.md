# ベジェ曲線調整・タイムシート・被写体追従・主要モーダルの直接操作および入力安全性改善シナリオ（Issue #735）

## 対象者と目的

映像・アニメ・写真の制作者が、以下の 8 つの主要コンポーネントおよび直結する 3 つの子入力コンポーネントを日常的に直接操作（ドラッグ・スライダー・キーボード微調整・日本語文字入力・モーダル開閉）する場面を対象とする。

1. `src/features/presets/BezierCurveEditor.tsx`（および `src/features/presets/bezierMath.ts` の純粋比較・検証補助）
2. `src/features/cel_timesheet/CelTimesheetStudioModal.tsx`
3. `src/features/timesheet/XdtsTimesheetStudioModal.tsx`
4. `src/features/tracking/MotionTrackingPanel.tsx`（および `src/features/tracking/motionTrackingMath.ts` の純粋比較補助）
5. `src/features/topbar/ExportModal.tsx`（および内包子コンポーネント `src/features/topbar/CustomDeliverPresetsSection.tsx` の IME 保護・JSON 欄 Escape 分離）
6. `src/features/topbar/OpenProjectModal.tsx`（および内包子コンポーネント `src/features/project/SeriesAssignmentControls.tsx`・`src/features/project/SeriesBoardView.tsx` の IME 保護）
7. `src/features/topbar/SaveProjectModal.tsx`（`SeriesAssignmentControls.tsx` を共有）
8. `src/features/topbar/ProjectSettingsModal.tsx`

目的は、左主ボタン操作と同一ポインター ID 照合による安全なドラッグ・背景閉じ、捕捉例外・ウィンドウ外操作・フォーカス喪失・中断からの確実な復元、ローカル仮表示と単一確定（無変更／元位置戻し／中断時は 0 回）、モーダル内ドラッグ・サブ編集欄・文字入力編集に対する真の LIFO 順 `Escape` 分離、ならびに日本語入力（IME）変換中の誤確定・誤閉じ防止を一貫して実現することである。

## ボーイスカウト整理の判断と非競合範囲

- 結論：**局所対応（既存の `src/app/studioCanvasPointerGuards.ts` を再利用し、画面固有の純粋比較・LIFO/入力補助のみ対象ドメインおよび新規の極小共有ガードへ局所配置）＋ 競合領域は変更しない**
- 根拠：ポインター捕捉の例外保護、主ボタン／`pointerId` 照合、ウィンドウ追従・`blur`・capture 段階 `Escape` 解除、LIFO モーダル `Escape` 先取り、IME 判定、背景誤閉じ防止は既に `main` に存在する `src/app/studioCanvasPointerGuards.ts` に実装されている。重複する共通モジュールを増やさず、8 画面と直結する 3 つの子入力コンポーネントでそれを一貫再利用する。
- 触れない範囲（オープン PR および別担当領域との完全非競合）：
  - `src/app/pointerImeGuards.ts`、`src/app/PrecisionSlider.tsx`、`src/app/useStudioShortcuts.ts`
  - `src/features/topbar/RenderQueuePanel.tsx`、`src/features/topbar/TopBar.tsx`
  - `src/features/audio/*`、`src/features/layers/*`、`src/features/inspector/*`、`src/features/keying/*`
  - `crates/`、`src-tauri/`、`packaging/`、`Cargo.toml`、`package.json`
- 維持する既存テスト契約：
  - `ux-v19-polish-617.test.ts`（`ExportModal.tsx`: `registerModalEscapeHandler`、`isExportRunningRef`、`onCloseRef`、`if (isExportRunningRef.current) return;`、`e.target === e.currentTarget && !isExportRunningRef.current`）
  - `ux-v20-polish-625.test.ts`（`ProjectSettingsModal.tsx` / `OpenProjectModal.tsx` / `SaveProjectModal.tsx`: `registerModalEscapeHandler`、`onCloseRef`、`busyRef`、`event.target === event.currentTarget`、直接の `window.addEventListener("keydown"` 不使用）
  - `ux-v22-polish-635.test.ts`（`BezierCurveEditor.tsx` 等：配色・極小文字禁止・`disabled:opacity-100` 等）
  - `ux-v24-polish-645.test.ts`（`ProjectSettingsModal.tsx`: `backdropMouseDownRef` と `onMouseUp` の左ボタン・背景対象・`!busy` 契約、および `SeriesAssignmentControls.tsx` / `SeriesBoardView.tsx` の無効状態トークン契約）
  - `presets-browser.test.ts`、`cel-timesheet-490.test.ts`、`cel-xdts-bridge-661.test.ts`、`xdts-roundtrip-491.test.ts`、`track-override-487.test.ts`、`motion-tracking-*.test.ts`、`project-hub-*.test.ts`、`project-export-pro.test.ts`、および `ux-v17`〜`ux-v25` 全契約

## 共通の安全契約

- **主ボタン・ポインター ID 照合**：ドラッグおよび背景押下は `button === 0` の主操作のみ受け付ける。別 `pointerId` の押下・移動・解放・キャンセルは進行中操作を上書き・終了・誤閉じさせない。
- **捕捉失敗耐性とウィンドウ追従・再入安全**：`setPointerCapture` / `hasPointerCapture` / `releasePointerCapture` は `try/catch` と存在確認を通し、失敗・未対応でも `window` リスナーで追従・解放する。終了時は必ず先に内部状態を消去してから捕捉解放を行う。`setPointerCapture` 成功時に SVG と `window` の双方で同じネイティブ `PointerEvent` が届いた場合は重複処理しない。
- **背景誤閉じ防止（6 モーダル）**：モーダル内部押下→背景解放、背景押下→内側解放、右クリック、別ポインター解放、`window blur` や `pointercancel` 後の誤解放では絶対に閉じない。`useStudioBackdropCloseGuard` へは必ず **処理中／書き出し中フラグを再確認するガード付き閉鎖 ref** を渡し、押下時点と解放時点の双方で確認する。
- **IME 変換中保護**：`isComposing`、`nativeEvent.isComposing`、`keyCode === 229`、`nativeEvent.keyCode === 229` のいずれかが真の間は、Enter 送信・登録・保存・作成・追加・ショートカット（非編集フォーカス時の `Ctrl/Cmd+Z` を含む）・矢印微調整・Escape 取消を実行しない。
- **LIFO Escape 分離と編集要素判定**：
  1. モーダル内でドラッグ中（ベジェ曲線ハンドル等）の非変換中 `Escape` は、ドラッグ取消・元値復元だけを実行し、モーダルを閉じない。
  2. モーダル内にサブ編集欄（保存先変更・フォルダ追加・シリーズ追加・所属編集・タグ編集・カスタム納品プリセット JSON パネル等）が開いている場合、非変換中 `Escape` は **最後に開いたものから順（真の LIFO）** に閉じる。
  3. モーダル内の文字入力系要素（`TEXTAREA`、`isContentEditable`、および `INPUT` のうち `text` / `search` / `number` / `url` / `email` / `tel` / `password` など文字入力を伴う種別）にフォーカスがある場合、非変換中 `Escape` はまずその入力欄の編集から抜ける（フォーカス解除・必要に応じてフォーカス前値へ復元）だけとし、モーダルを閉じない。`checkbox`・`radio`・`range`・`button`・`submit`・`reset`・`file`・`color`・`hidden` は除外し（非ドラッグ時は 1 回目 `Escape` でモーダルを閉じる）、`select` は既存の `useStudioShortcuts.ts` の挙動を維持する。
  4. 上記いずれにも該当しない状態で初めてモーダル本体を閉じる。

## シナリオ 1：`BezierCurveEditor.tsx` の P1/P2 ハンドル直接操作・単一確定・丸め整合・中断復元・IME 保護

- 通常の入口：プリセット調整やタイムライン補間画面から 3 次ベジェ曲線エディタを開き、制御点 P1 / P2 のドラッグ、キーボード矢印微調整、数値入力、定番ボタン切替、初期化ボタンを操作する。
- 経過：
  1. P1（または P2）を右クリック・中クリックで押下する。
  2. P1 を左押下してドラッグ開始し、途中で別ポインター（別 `pointerId`）から押下・移動・解放・キャンセルを行う。
  3. P1 を複数座標へ連続ドラッグし、再描画を挟まない同一ティックで最終 `pointermove` 直後に `pointerup` する。また、`setPointerCapture` 成功時に SVG と `window` の両方から同一ネイティブ `PointerEvent` が発火する状況を作る。
  4. P1 を別座標へ動かした後、元の `(x1, y1)` へ戻して `pointerup` する。さらに **小数 3 桁値（例：`x1: 0.425`）** の状態で無移動クリック解放する。
  5. ドラッグ中に `Escape`（モーダルの `registerModalEscapeHandler` が登録済みの状態）、`window blur`、`pointercancel`、`lostpointercapture`、`disabled: true` 化、コンポーネント破棄、および外部からの `curve` props 変更（別プリセット／別クリップへの切替）を発生させる。
  6. ドラッグ中に制御点の矢印キー・数値入力・定番ボタン・初期化ボタンを操作する。
  7. `setPointerCapture` が例外を投げる環境でドラッグし、SVG 外の `window` 上で移動・解放する。
  8. 非ドラッグ時に制御点スライダーにフォーカスして日本語変換中（`isComposing: true` / `keyCode: 229`）に矢印キーを押す。また、境界値（例：`x1 === 0`）で `ArrowLeft` を押す。
  9. 数値入力で現在値と同値（丸め後同値を含む）または非数値・IME 変換中キーを入力する。既に `defaultCurve` と同値のときに初期化ボタンを押し、現在値と同値の定番プリセットを押す。
- 期待する観測結果：
  - 右クリック・中クリック・別 `pointerId` はドラッグを開始・上書き・終了しない。
  - 同一ネイティブ `PointerEvent` の重複処理が起きない。
  - ドラッグ中は仮表示（曲線パス・制御点・補助線・プレビュードット・数値表示・説明文）が即時更新される一方、`onChange` は **0 回**。解放時に `origin`（丸め前の元曲線クローン）から実質的な変化がある場合のみ最新座標で **1 回だけ** 呼ばれる。
  - 小数 3 桁値（`x1: 0.425`）での無移動クリック解放、元位置戻し解放、中断（`Escape` / `blur` / `pointercancel` / `lostpointercapture` / `disabled` / アンマウント / 外部 `curve` 変更）では `onChange` が **0 回** で復元される（外部変更時は新しい `curve` を採用）。
  - ドラッグ中の矢印キーは無視され、ドラッグ中に定番ボタン・初期化ボタンが呼ばれた場合は先に進行中ドラッグをキャンセル解放してから（値が変わるときだけ）適用する。
  - モーダル内でドラッグ中の `Escape` はドラッグのみを取り消し、モーダル本体は閉じない。
  - `setPointerCapture` 例外時もクラッシュせず、`window` 追従で確定または中断復元できる。
  - 日本語変換中の矢印キー、境界値での変化なし矢印キー、数値入力の同値・非数値・IME 変換中、同値初期化・同値プリセット押下では `onChange` が **0 回**。

## シナリオ 2：`CelTimesheetStudioModal.tsx` の背景誤閉じ防止・IME 保護・LIFO Escape 分離

- 通常の入口：セル・タイムシートモーダルを開き、背景クリック、区間・絵名入力欄編集、XDTS 欄編集、非編集要素／編集要素フォーカス時の Undo/Redo ショートカットを操作する。
- 経過：
  1. 背景オーバーレイを右クリックする、内側で押下して背景で離す、背景で押下して `window blur` / `pointercancel` 後に背景で離す、別 `pointerId` で離す。
  2. **非編集要素フォーカス時** に日本語変換中（`isComposing: true` および `isComposing: false, keyCode: 229`）の `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` を発火させる。また、入力欄フォーカス時の変換中キー操作も確認する。
  3. テキスト・数値入力欄・テキストエリアにフォーカスした状態で、非変換中に `Escape` を 1 回押し、続けてもう 1 回 `Escape` を押す。
  4. チェックボックス（止め）や再生スクラバー（`range`）やボタンにフォーカスした状態で、非変換中に `Escape` を 1 回押す。
  5. 背景を左主ボタンで押下し、同一ポインターで背景を解放する。モーダル閉鎖・破棄時に再生状態と背景ガードを解放する。
- 期待する観測結果：
  - 不正な背景操作では閉じず、左主ボタン背景押下＋同一ポインター背景解放のみ閉じる。
  - 非編集要素フォーカス時であっても、日本語変換中の `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` は Undo/Redo を誤発火しない。
  - 文字・数値入力欄・テキストエリアフォーカス中の 1 回目 `Escape` はフォーカス解除のみでモーダルを閉じず、編集中のテキストも保持される。2 回目 `Escape` でモーダルが閉じる。
  - チェックボックス・レンジ・ボタンフォーカス中の 1 回目 `Escape` はモーダルを閉じる。
  - 閉鎖・アンマウント後に背景ガードや再生タイマーが残留しない。

## シナリオ 3：`XdtsTimesheetStudioModal.tsx` の背景誤閉じ防止・IME 保護・LIFO Escape 分離

- 通常の入口：タイムシートスタジオ（XDTS）モーダルを開き、読込欄・切替コマ番号入力欄・用意済み絵入力欄を操作する。
- 注記：当該 3 入力欄には現状 `Enter` 送信ハンドラが存在しないため、主眼は背景誤閉じ防止と、`Escape`（変換中無動作・非変換 1 回目 blur＋入力値保持・2 回目閉鎖）および非文字入力種別の 1 回目閉鎖に置く。
- 経過：
  1. 背景オーバーレイへの右クリック、内側押下→背景解放、`blur` / `pointercancel` / 別 `pointerId` 解放を行う。
  2. 読込テキストエリア・切替コマ入力・用意済み絵入力にフォーカスし、日本語変換中（`isComposing` / `keyCode: 229`）に `Escape` を押す。
  3. 上記入力欄にフォーカスした状態で非変換中 `Escape` を 1 回、続けてもう 1 回押す。ボタンフォーカス時は 1 回目で閉じることを確認する。
  4. 背景の左主ボタン押下＋同一ポインター解放を行う。
- 期待する観測結果：
  - 不正な背景操作では閉じず、正当な背景クリックのみ閉じる。
  - 日本語変換中の `Escape` でフォーカス解除やモーダル閉鎖が起きない。
  - 1 回目 `Escape` で入力編集から抜け（入力内容保持・モーダル維持）、2 回目 `Escape` でモーダルが閉じる。

## シナリオ 4：`MotionTrackingPanel.tsx` の無変更抑止（確定分離）・結果保全・手動補正時刻復元と IME 保護

- 通常の入口：被写体追従・手ブレ補正パネルで、追跡領域・探索パラメータ・追従対象・手ブレ補正設定・部分区間の手動補正を操作する。
- 境界明示：`src/app/PrecisionSlider.tsx` は別 PR が変更中のため本件では編集せず、パネル側の変更通知・確定通知境界で抑止と正当確定の両立を保証する。
- 経過：
  1. 追跡領域・追従設定・追従対象プリセットに対して、結果が変化しない値変更（クランプ後同値・同値再選択）を行う。また、`searchRadius`・`matchMetric`・`subpixelRefinement` に同値を再指定する。
  2. **手ブレ補正スライダーの通常ドラッグ確定（正例）**：`PrecisionSlider` が `strength: 65 → onChange(80) → onCommit(80)` と呼ぶシーケンス（`activeStabConfig.strength` が既に `80` になった状態で `onCommit(80)` が届く）を実行する。
  3. **手ブレ補正の無変更操作（負例）**：直前コミット済み設定と同じ `strength: 80` での再解放（`onCommit(80)`）、または既に選択中のモード・平滑化アルゴリズム・ON/OFF 相当同値の再クリック・初期値状態でのリセットを行う。
  4. 手動補正リストで変化のない更新、または 0 件時の「補正をすべて解除」を行う。
  5. 手動補正の「開始時刻 (ms)」「終了時刻 (ms)」入力にフォーカスして値を書き換えた後、非変換中 `Escape` を押す。日本語変換中の `Escape` / `Enter` も試す。
- 期待する観測結果：
  - 通常ドラッグ確定（`65 → onChange(80) → onCommit(80)`）では **`onStabilizationCommit` が確実に 1 回呼ばれる**（直前コミット済み設定 ref と比較して判定するため握り潰さない）。
  - 直前コミット済み設定と同一の再解放や同値モード／アルゴリズム再クリック、同値領域・追従設定・同値 `searchRadius`/`matchMetric`/`subpixelRefinement`、同値手動補正更新、0 件時全解除では、不要なコールバックおよび `setInternalTrackResult(null)` が **0 回**。
  - 開始・終了時刻入力中の非変換中 `Escape` でフォーカス前の値へ戻り入力フォーカスが解除される（変換中は復元・解除しない）。
  - 値が実際に変化する通常の操作・リセット・焼き付け・補正追加／削除は従来どおり動作する。

## シナリオ 5：`ExportModal.tsx`（＋`CustomDeliverPresetsSection.tsx`）の背景誤閉じ防止・実行中ボタン保護・IME 保護・LIFO Escape 分離

- 通常の入口：書き出し設定モーダル（静止画・動画・レンダーキュー）を開き、出力ファイル名や数値欄、動画タブ内のカスタム納品プリセット欄を編集しつつ開閉する。
- 経過：
  1. 背景への右クリック、内側押下→背景解放、`blur` / `pointercancel` / 別 `pointerId` 解放を行う。
  2. 背景押下後に書き出し実行中（`isExportRunning === true`）へ遷移してから解放する。また、書き出し実行中にヘッダー `×`・キュー「閉じる」・フッター「キャンセル」ボタンおよび `Escape` を操作する（実行中の中止操作は専用の「書き出しを中止」ボタンから行う）。
  3. 出力ファイル名・ビットレート・In/Out 秒入力にフォーカスし、日本語変換中に `Enter` / `Escape` を押す。さらに `CustomDeliverPresetsSection` のプリセット名入力で変換確定 `Enter` を押し、JSON 共有パネル表示中の `Escape` 順序を確認する。
  4. 入力欄フォーカス中に非変換中 `Escape` を 1 回、続けてもう 1 回押す。チェックボックス・レンジフォーカス時は 1 回目で閉じることを確認する。静止画タブから SNS 一括書き出しモーダルを開いた状態で `Escape` を押す。
  5. 既存契約（`ux-v19-polish-617.test.ts`）を確認する。
- 期待する観測結果：
  - 不正な背景操作や書き出し実行中（途中遷移を含む）は背景・`Escape`・閉じる系ボタンで閉じず、非実行時の正当な背景クリックのみ閉じる。
  - `CustomDeliverPresetsSection` を含む全入力欄で日本語変換中の `Enter` / `Escape` による誤保存・誤操作が起きない。
  - `CustomDeliverPresetsSection` JSON 共有パネル→入力欄フォーカス解除→モーダル閉鎖、SNS 一括書き出しモーダル→親 `ExportModal` の順で LIFO 動作する。
  - `ux-v19-polish-617.test.ts` の全契約が維持される。

## シナリオ 6：`OpenProjectModal.tsx`（＋`SeriesAssignmentControls.tsx`・`SeriesBoardView.tsx`）の背景誤閉じ防止・IME 保護・真の LIFO Escape 分離

- 通常の入口：プロジェクトを開くダイアログを開き、保存先変更・案件フォルダ追加・新規シリーズ作成・用途タグ追加・検索欄・シリーズ所属／シリーズボード内リネーム欄を操作する。
- 経過：
  1. 背景への右クリック、内側押下→背景解放、`blur` / `pointercancel` / 別 `pointerId` 解放、および背景押下後に `busy` が `true` へ遷移した後の背景解放と `Escape` を行う。
  2. 親モーダルの 4 入力欄（既定保存先・案件フォルダ表示名・新規シリーズ名・用途タグ）、`SeriesAssignmentControls` の 2 入力欄（新規シリーズ名・新規話名）、`SeriesBoardView` の 3 入力欄（シリーズ名変更・話追加・話名変更）すべてで、日本語変換中（`isComposing` または `keyCode: 229`）に `Enter` を押す。
  3. サブ編集欄を **2 つ同時に開いた状態**（例：先に新規シリーズ追加を開き、次にカードのタグ編集を開く）で `Escape` を 1 回押し、続けてもう 1 回押す。さらに検索欄にフォーカスした状態で `Escape` を 2 回押す。
  4. 既存契約（`ux-v20-polish-625.test.ts`・`ux-v24-polish-645.test.ts`）を確認する。
- 期待する観測結果：
  - 不正な背景操作や処理中（押下後の `busy` 遷移を含む）は閉じず、非処理時の正当な背景クリックのみ閉じる。
  - 親 4 欄＋子 5 欄の計 9 入力欄すべてで、日本語変換確定の `Enter` では適用・登録・作成・追加・名前変更が一切実行されない。非変換中の `Enter` は従来どおり実行される。
  - 同時に開いたサブ編集欄は **後から開いた方から順（真の LIFO）** に閉じ、全サブ編集欄閉鎖後は検索欄フォーカス解除→モーダル閉鎖の順で動作する。
  - `ux-v20-polish-625.test.ts` と `ux-v24-polish-645.test.ts` の全契約が維持される。

## シナリオ 7：`SaveProjectModal.tsx`（＋`SeriesAssignmentControls.tsx`）の背景誤閉じ防止・ファイル名 IME 保護・LIFO Escape 分離

- 通常の入口：プロジェクト保存ダイアログを開き、ファイル名入力・既定保存先変更・シリーズ所属内新規作成欄を操作する。
- 注記：既定保存先変更入力には現状 `Enter` 送信ハンドラが無いため、主眼はファイル名欄および `SeriesAssignmentControls` の変換中 `Enter` 保護、背景ガード、`Escape` 順序（既定保存先欄→文字入力フォーカス解除→モーダル閉鎖）に置く。
- 経過：
  1. 背景への右クリック、内側押下→背景解放、`blur` / `pointercancel` / 別 `pointerId` 解放、および背景押下後に `busy` が `true` へ遷移した後の背景解放と `Escape` を行う。
  2. ファイル名入力欄および `SeriesAssignmentControls` の新規シリーズ／新規話入力欄で日本語変換中（`isComposing` または `keyCode: 229`）に `Enter` を押す。続いて非変換中に `Enter` を押す。
  3. 既定保存先編集欄が開いている状態で `Escape` を押し、続いてファイル名入力欄フォーカス中で非変換中 `Escape` を 2 回押す。
  4. 既存契約（`ux-v20-polish-625.test.ts`・`ux-v24-polish-645.test.ts`）を確認する。
- 期待する観測結果：
  - 不正な背景操作や保存処理中（押下後の `busy` 遷移を含む）は閉じず、非処理時の正当な背景クリックのみ閉じる。
  - 日本語変換中の `Enter` では保存・モーダル閉鎖・シリーズ／話作成が起きず、非変換中 `Enter` のみ実行される。
  - 既定保存先編集欄閉じ→ファイル名入力フォーカス解除→モーダル閉鎖の順で LIFO 動作する。
  - `ux-v20-polish-625.test.ts` と `ux-v24-polish-645.test.ts` の全契約が維持される。

## シナリオ 8：`ProjectSettingsModal.tsx` の背景 pointer/mouse 複合安全性・LIFO Escape 分離・既存契約維持

- 通常の入口：プロジェクト設定ダイアログを開き、幅・高さ入力や背景クリック・別ウィンドウ移動を操作する。
- 経過：
  1. 複合シーケンス（負例）：`pointerdown(pointerId: 1)` → `mousedown` → `window blur` / `pointercancel(1)` → `mouseup`、および `pointerdown(1)` → `mousedown` → `pointerup(2)` → `mouseup`、および押下後に `busy` が `true` へ遷移してからの解放を行う。
  2. 複合シーケンス（正例）：`pointerdown(1)` → `mousedown` → `pointerup(1)` → `mouseup` を行う。
  3. 従来のマウスのみ操作（`mousedown` → `mouseup`、`pointerdown` なし）を行う。
  4. 幅・高さ入力欄フォーカス中の非変換中 `Escape` を 2 回押す。非文字入力（ボタン等）では 1 回目で閉じることを確認する。
  5. 既存契約（`ux-v20-polish-625.test.ts` および `ux-v24-polish-645.test.ts`）を確認する。
- 期待する観測結果：
  - 負例シーケンス（`blur` / `pointercancel` / 別 `pointerId` / 内側押下→外側解放 / 右クリック / `busy` 中）では **`onClose` が 0 回**。
  - 正例複合シーケンス（`pointerdown(1)→mousedown→pointerup(1)→mouseup`）では **`onClose` が 1 回だけ**（二重閉鎖なし）。
  - 従来のマウスのみ操作も `!busy`・左ボタン・背景対象のとき 1 回だけ閉じる。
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
