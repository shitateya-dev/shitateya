# 共用スライダー・曲線・カラーホイール・レベル補正の直接操作安全化と履歴・入力保護シナリオ（Issue #711）

## 対象とする利用者と目的

写真や動画の色味・明るさ・音量・変形などを各調整パネル（約 200 箇所の共有スライダー、トーンカーブ、3-way カラーホイール、レベル補正・8 色 HSL ミキサー）で仕上げる制作者が、ドラッグ調整・点追加・ハンドル操作・直接数値入力・リセットを行う際に、次の状態を一貫して保てるようにする。

1. **確定前の中断・取消キーで開始前の状態へ完全に戻ること**（`Escape` / `pointercancel` / `lostpointercapture` / `window blur` / `disabled` 切替 / チャンネル・プロジェクト切替 / アンマウント）。トーンカーブで空き領域をクリックして新点を追加した直後のドラッグ中断でも、点ごと破棄して開始前の曲線へ戻る。
2. **重ね表示画面（モーダル）内でのドラッグ中および数値直接入力中の `Escape` は、重ね表示画面を閉じずに現在の操作だけを取り消すこと**（`registerModalEscapeHandler` による後入れ先出しの取消スタックで優先登録し、取消発火時・完了時・破棄時に即時自己解除して次の `Escape` でモーダルが通常どおり閉じる）。
3. **1 回の変更を伴う確定操作はコミットがちょうど 1 件、無変更（現在位置クリック／元位置戻し／既定値リセット／同値入力確定／境界張り付きキー操作／同一値へのスナップ）および中断操作はコミット 0 件**であること。また確定時は直前の再描画前の古い prop 値ではなく最新の操作値を渡すこと。
4. **主ボタン以外のポインター操作・別 `pointerId` の割り込み・キャプチャ非対応環境・`releasePointerCapture` → `lostpointercapture` 再入で壊れないこと**。状態クリアを先行させてから安全解放し、`pointercancel` / `lostpointercapture` でも `matchesActivePointerId` を照合する。
5. **日本語 IME 変換中（`isComposing` / `nativeEvent.isComposing` / `keyCode === 229`）は数値入力欄の確定・取消や各パネルのショートカットが誤作動せず、`preventDefault()` も呼ばないこと**。またレベル補正の数値欄を一時的に空や途中入力（`"1."`・全角 `"１２"` 等）にしても値が即座に最小値へ飛ばないこと。

## 初期調査・ボーイスカウト整理

- 判定：**局所対応（別 Issue への構造分割切り出し不要）**
- 根拠：対象は `src/app/pointerImeGuards.ts`、`src/app/PrecisionSlider.tsx`、`src/features/inspector/InspectorSlider.tsx`、`src/features/inspector/ToneCurveEditor.tsx`、`src/features/inspector/PhotoColorWheelsPanel.tsx`、`src/features/inspector/PhotoLevelsHslPanel.tsx` の 6 ファイル（＋テストから直接呼び出せる純粋コントローラ／状態ヘルパーを切り出す場合は同ディレクトリ内の最小ファイル）に完全に閉じる。Rust エンジン・`package.json`・`src/app/useStudioShortcuts.ts`・進行中 PR の対象ファイルには一切触れない。
- 既存契約の維持：`ux-v25-polish-649.test.ts`（`InspectorSlider` の `opacity-50` 禁止・無効時リセットボタン境界トークン）、`ux-v20-polish-625.test.ts`（`PhotoLevelsHslPanel` の `opacity-55` 禁止）、`recovery-and-ux-guards.test.ts`（`focusAndSelectNumericInput` エクスポート・バイポーラ `+0.25` 表示）、全 `data-testid` / `aria-label` / 既存純粋関数エクスポートを維持する。

## `onChange` / `onCommit` とローカル下書きの契約（全対象共通の明示）

既存リポジトリでは `PrecisionSlider`（148 箇所中 125 箇所）および `InspectorSlider`（75 箇所すべて）の多くが `onCommit` を省略して `onChange` のみ渡しており、ドラッグ中のリアルタイムプレビューに依存している（例：`AudioSpatialPitchPanel` の `onChange` = `{ immediate: false }` / `onCommit` = `{ immediate: true }`）。この既存契約を壊さないため、責務を次のとおり明確に分離する。

- **`PrecisionSlider` / `InspectorSlider`（共用スライダー）**:
  - **ライブプレビュー（`onChange`）**: ドラッグ中は変化があった値のみ重複抑止して `onChange` へ即時通知する。`Escape` / `pointercancel` / `lostpointercapture` / `window blur` / `disabled` / アンマウント時は、値が開始値 `startVal` から変化していた場合のみ `onChange(startVal)` を **1 回だけ**呼んで開始値へ復元する（未変化なら 0 回）。
  - **確定コミット（`onCommit`）**: 変更ありの `pointerup` / キー変更確定 / 数値入力確定 / 非既定値リセット時のみ最新値で **1 回だけ**呼ぶ。中断復元・無変更・元位置戻し・既定値リセット・同値入力確定・`Escape` キャンセル・`Tab`/`Shift`/`Alt`/`Escape` の `onKeyUp` では **0 回**。
  - **無変更抑止（`onChange` 側も含む）**: すでに既定値でのリセット、同値の数値確定、数値入力 `Escape`、値不変クリック、境界張り付きキー操作では **`onChange` も `onCommit` も 0 回**。
  - **`isStudioBlockingModalOpen` 副作用の安全化**: `activeModalEscapeHandlers` への登録はドラッグ中・数値編集中のみに限定し、すべての終了経路（`Enter` / `Escape` / `blur` / `pointerup` / `pointercancel` / `lostpointercapture` / `disabled` / アンマウント）で確実に解除する。
- **`ToneCurveEditor` / `PhotoColorWheelsPanel` / `PhotoLevelsHslPanel`（写真インスペクタ専用 3 パネル）**:
  - ドラッグ中はローカル下書き状態のみで描画・座標・ティント・マスク・数値表示を即時更新し、**親通知（`onChange` / `onSyncColorWheels` / `onLevelsChange` / `photoProActions.setToneCurve` / IPC）は 0 回**に抑える。
  - 変更ありの `pointerup` 時のみ親へ **1 回だけ**確定通知する。中断・`Escape`・元位置戻し・同座標クリック／スナップでは親通知 **0 回**。
  - **意図的なトレードオフの明記**: 上記 3 パネルでは毎フレーム IPC・履歴書き込みを排除するため（Issue #711 コメント方針 3）、ドラッグ中はパネル内プレビューのみ 60fps 追従し、本体写真キャンバス／スコープへの反映は `pointerup` 確定時に 1 回行う。
  - `PhotoLevelsHslPanel` 内の 3 本の HSL スライダーは `InspectorSlider` を再利用し、上記 `InspectorSlider` 契約に従う（加えて `commitHsl` 側で同値時は親通知 0 回）。

## シナリオ一覧

### シナリオ 1: 共通中断監視におけるモーダル `Escape` 先取りと自己解除（`pointerImeGuards`）

- **登場人物・状況**: 制作者が `registerModalEscapeHandler` を使う各種モーダル画面（`ExportModal` / `ProjectSettingsModal` / `DepthCameraStudioModal` / `TrackMatteStudioModal` / `CanvasSizeModal` / `SnsBatchExportModal` / `InbetweenEvalStudioModal` / `BoneDeformEvalStudioModal` 等）を開いた状態で、その中のスライダーまたは数値入力欄を操作する。
- **優先順位の明示（`useStudioShortcuts.ts` 非変更制約）**:
  - `useStudioShortcuts.ts` の最上位システムオーバーレイ（`recovery.pendingGuard` 未保存確認ダイアログ・`recovery.shortcutsModalOpen` ショートカット一覧ヘルプ）は内部に調整スライダー・曲線・ホイール・レベル補正を持たず、既存の `useStudioShortcuts.ts` で `invokeTopModalEscapeHandler()` より先に処理される。本 PR は非重複制約により `useStudioShortcuts.ts` を編集しないため、この 2 種オーバーレイに対する優先順位は現状維持（範囲外）とする。
  - 一方、**`registerModalEscapeHandler` で登録されたすべてのアプリ内モーダル**に対しては、`attachActiveDragAbortListeners`（既定 `preemptModalEscape: true`）が LIFO スタック上位に優先登録し、ドラッグ中・数値入力中の `Escape` でモーダル閉鎖を先取りする。
- **操作の流れ**:
  1. モーダル側の `Escape` 閉じハンドラが登録済みの状態で、`attachActiveDragAbortListeners({ onCancel })` が呼ばれる。
  2. まず IME 変換中の `Escape`（`isComposing: true` / `nativeEvent.isComposing: true` / `keyCode === 229`）が押される。
  3. 次に非変換中の `Escape` が押される（さらに直後に `window blur` や `window` 直接の `keydown` が届いても再入しない）。
  4. **`onCancel` が内部で `cleanup()` を呼ばない／遅延する／例外を投げた場合でも**、先取り登録が `triggerCancel()` 内で `onCancel()` 実行**前**に同期解除されていることを確認するため、取消直後に 2 回目の `Escape` を押す。
  5. 対照として、`preemptModalEscape: false` を指定した場合はモーダル先取りスタックへ登録しないことを確認する。
- **期待する観測結果**:
  - IME 変換中の `Escape` は `preventDefault()` / `stopPropagation()` せず、`onCancel` もモーダル閉鎖も呼ばない。
  - 非変換中の 1 回目の `Escape` では**モーダル閉鎖ハンドラは呼ばれず**、`onCancel` が **1 回だけ**呼ばれ、先取り登録は `onCancel()` 呼び出し前に同期解除される。
  - 同時に届いた `blur` や二重 `keydown` でも `onCancel` は 2 回目を呼ばない。
  - 2 回目の `Escape` では、`cleanup()` の有無にかかわらずモーダル閉鎖ハンドラが通常どおり呼ばれる。
  - `cleanup()` 後は `window` リスナーとモーダル先取り登録の双方が 0 件残らず解除される。

### シナリオ 2: 共有数値スライダー（`PrecisionSlider`）のスクラブ・レンジ操作・数値直接入力

- **登場人物・状況**: 制作者が動画タイムライン・音声・色調整・キーイング・追尾など 19 画面 148 箇所で共用される `PrecisionSlider` で露出・音量・ズーム等を調整する。
- **操作の流れ**:
  1. **ラベル横ドラッグ**:
     - 右クリック・中クリック（`button !== 0`）を無視する。
     - 左ボタンで開始し、Shift（2.5x）/ Alt（0.2x）感度で動かす。別 `pointerId` の `pointermove` / `pointerup` / `pointercancel` / `lostpointercapture` は無視する。
     - 同一値の連続 `onChange` は重複通知しない。
     - `Escape`（モーダル内ではモーダル非閉鎖）・`pointercancel`・`lostpointercapture`・`window blur`・`disabled` 切替・アンマウント時は、値が変化していた場合のみ `onChange(startVal)` を 1 回呼んで開始値へ復元し、`onCommit` は **0 回**（未変化なら `onChange` も `onCommit` も **0 回**）。
     - 元位置へ戻して離した場合（`lastVal === startVal`）は `onCommit` **0 回**（かつ `pointerup` で余分な `onChange` を出さない）。
     - 通常完了（高速 `pointermove` 直後、React 再描画前の `pointerup` を含む）では最新の操作値で `onCommit` を **1 回だけ**呼び、直後の `lostpointercapture` 再入で誤キャンセルしない。
     - `setPointerCapture` 非対応・例外発生環境でも `window` フォールバック監視で完結する。
  2. **レンジ本体ドラッグ・キーボード操作**:
     - 掴んで動かして `Escape` / `pointercancel` / `window blur` / `disabled` / アンマウントが起きた場合は変化時のみ `onChange(startVal)` で復元し、`onCommit` **0 回**。
     - 元位置戻し・値不変クリックの場合は `onCommit` **0 回**。
     - 通常完了は最新操作値で `onCommit` **1 回**。
     - `Tab` / `Shift` / `Alt` / `Escape` 解放時の `onKeyUp` では `onCommit` を呼ばない（値が変わったキーボード操作のみ 1 回コミット）。IME 変換中のキーイベントは無視する。
  3. **数値直接入力**:
     - 編集開始時は `editing` 中の `Escape` 先取りハンドラを登録する（モーダル内で `Escape` を押してもモーダルを閉じず編集だけを終了する）。
     - 全角符号（`＋`/`－`/`ー`）を正規化し、`Number.isFinite` チェック・範囲クランプ・`step > 0` ガードを適用する。`step <= 0` や `max < min` でも `NaN` を出さない。
     - IME 変換中の `Enter` / `Escape` は確定も終了もせず素通りさせる。
     - 非変換中の `Escape` → 直後の `onBlur` でも `onChange` / `onCommit` は **0 回**。
     - 非変換中の `Enter` → 直後の `onBlur` でも変更あり時 `onChange` / `onCommit` は **1 回だけ**（同値確定時は双方 **0 回**）。
     - 値ボタンをダブルクリック（`e.detail >= 2`）してリセットした際、編集中フラグを閉じて古い下書きがコミットされない。
  4. **リセット操作**:
     - すでに既定値（`Math.abs(value - defaultValue) < 1e-6`）のときは `onChange` / `onCommit` を双方 **0 回**。変更済み時のみ 1 回通知する。
- **維持すべき状態**: 既存の `focusAndSelectNumericInput`、バイポーラ表示（`+0.25` 等）、`aria-label` / `title` / 視覚デザインを維持する。

### シナリオ 3: 写真検査パネル共用スライダー（`InspectorSlider`）の安全化と既存デザイン契約維持

- **登場人物・状況**: 制作者が写真インスペクタ・スマートフィルター・HSL ミキサー（全 75 箇所、`onChange` のみ利用含む）で `InspectorSlider` を操作する。
- **操作の流れ**:
  - シナリオ 2 と同一のラベル横ドラッグ・レンジ本体ドラッグ・キーボード操作・数値直接入力・既定値リセットの全経路を検証する（`onChange` / `onCommit` の双方の回数を検証する）。
  - 加えて、数値直接入力開始から 400ms 以内のダブルクリックによる既定値リセット（`editOpenedAtRef` 保護）で、古い下書き文字列の `onBlur` コミットが走らないことを確認する。
- **期待する観測結果**:
  - シナリオ 2 と同じく中断復元・モーダル `Escape` 先取り・最新値 1 回コミット・無変更抑止・IME 保護・`Enter`/`Escape`＋`blur` 二重発火防止・`step <= 0` 安全化が成立する。
  - 既存の `ux-v25-polish-649` 契約（`disabled` 時に親要素 `opacity-50` を使わず、`disabled:bg-[var(--select-bg-disabled)]` / `bg-[var(--select-fg-disabled)]` / リセットボタン `border-[var(--select-border-disabled)]` を保持）が崩れていない。

### シナリオ 4: トーンカーブ（`ToneCurveEditor`）のローカル下書き・点追加中断破棄・安定キー

- **登場人物・状況**: 制作者が写真トーンカーブ（RGB / R / G / B）で既存制御点を動かす、または空き領域をクリックして新点を追加しつつそのままドラッグする。
- **操作の流れ**:
  1. **既存点移動**: 制御点を掴み、`pointermove` を複数回（React 再描画を挟まない高速連続移動を含む）行った後、`pointerup` で確定する。
  2. **空き領域クリック点追加→中断**: カーブの空き領域をクリックして新点を追加し、そのままドラッグした状態で `Escape` / `pointercancel` / `lostpointercapture` / `window blur` / アンマウントを起こす。
  3. **クリック確定（新点追加 vs 既存点・近傍スナップ）**:
     - `MIN_POINT_SEPARATION = 4` より離れた空き領域をクリックしてそのまま `pointerup` した場合は、点列が開始前と変化しているため **1 回コミット**する。
     - 既存点上や近傍スナップ（同 `(x, y)`）をクリックして動かさずに離した場合、またはドラッグ後に元座標へ戻して離した場合は **0 回コミット**。
  4. **ポインター安全・再入安全**: 右クリック無視、別 `pointerId` 無視（`pointercancel` / `lostpointercapture` 含む）、キャプチャ非対応環境フォールバック、通常完了後の `lostpointercapture` 再入で巻き戻らないこと。
  5. **チャンネル切替・プリセット・全初期化・外部 prop 更新・キーボード操作**:
     - ドラッグ中にチャンネル切替・プリセット・全初期化・`controlledCurve` の変更が起きた場合は下書きを安全に破棄する。
     - 既に無補正（リニア）で「全初期化」や同プリセットを押した場合は `commitCurve` を呼ばない（0 回）。
     - 制御点フォーカス時の `ArrowUp` / `ArrowDown` / `Delete` / `Backspace` は IME 変換中に素通りさせ、出力 0 / 255 境界張り付き時は **0 回**通知。
     - 横方向移動で制御点 DOM の React `key` が座標依存（`${channel}-${pt.x}`）にならず、インデックス基準（`${channel}-${index}`）で再マウントされない。
- **期待する観測結果**:
  - ドラッグ中の `pointermove` では親 `onChange` / `photoProActions.setToneCurve` / バックエンド IPC を **0 回**に抑え、ローカル下書きで即座にカーブと座標表示を更新する（本体キャンバス反映は確定時）。
  - 変更ありの `pointerup` で **1 回だけ**コミットする。
  - 中断・`Escape` 時は追加しようとした新点を含め完全に開始前の曲線へ戻り、コミット **0 回**。
  - 点列同値（無変更・元位置戻し・同座標スナップ）時はコミット **0 回**。

### シナリオ 5: 写真 3-way カラーホイール（`PhotoColorWheelsPanel`）の下書き集約・輝度保護・IME 安全

- **登場人物・状況**: 制作者が Lift / Gamma / Gain の各カラーホイールをドラッグまたはキーボード操作し、下部の輝度（Y）スライダーも調整する。
- **操作の流れ**:
  1. **ホイールドラッグ**: 掴んで複数回 `pointermove`（パック・ティント・RGB 表示はローカル下書きで即時追従、親通知・IPC は 0 回）した後、`pointerup` で 1 回確定する。
  2. **クリックジャンプ vs 同座標クリック**: 現在パック位置と異なる位置をクリックして離すと **1 回コミット**。現在パックと同一座標（丸め後一致）をクリックして離すと **0 回コミット**。
  3. **中断・復元**: ドラッグ中に `Escape`（モーダル内ではモーダル非閉鎖）・`pointercancel`・`lostpointercapture`・`window blur`・プロジェクト切替・`disabled` 切替・アンマウントが発生したら、開始前ベクトルへ戻り親通知・IPC は **0 回**。
  4. **無変更・元位置戻し**: 変更判定には `NEUTRAL_EPSILON` ではなく丸め後の厳密一致（`Math.abs(a - b) < 1e-6`）を用い、動かさずに離す・元座標へ戻して離す場合は親通知・IPC **0 回**。
  5. **輝度（Y）スライダー**: ドラッグ中はローカル下書きのみで即時更新（親通知・IPC は **0 回**）、`pointerup` 確定時のみ変更ありなら **1 回**。`Escape` / `pointercancel` / `lostpointercapture` / `window blur` / 元位置戻し / すでに `luma === 0` のダブルクリックは **0 回**。
  6. **キーボード & IME**: ホイールの `ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`/`0`/`Backspace`/`Delete` は IME 変換中に素通りさせ、`preventDefault()` を呼ばない。円周境界で値が変わらない矢印移動や、すでにニュートラル（`x`・`y`・`luma` すべて）のときの `0`/`Backspace`/`Delete`/個別リセット/全リセットは **0 回**通知。
  7. **ポインター安全**: 右クリック無視、別 `pointerId` 無視（`pointercancel` / `lostpointercapture` 含む）、キャプチャ非対応環境フォールバック、通常完了直後の `lostpointercapture` 再入安全。
- **維持すべき状態**: 既存 `data-photo-color-wheel` / `data-photo-wheel-svg` / `data-wheel-puck` / 全純粋関数エクスポートを維持する。

### シナリオ 6: 写真レベル補正・8 色 HSL ミキサー（`PhotoLevelsHslPanel`）の排他ハンドル操作・数値編集中保持

- **登場人物・状況**: 制作者がレベル補正の入力ヒストグラム側 3 ハンドル（入力黒点・ガンマ・入力白点）、出力レンジ側 2 ハンドル（出力黒点・出力白点）、5 つの数値入力欄、および 8 色 HSL スライダーを操作する。
- **操作の流れ**:
  1. **入力／出力 SVG ハンドルドラッグ**: ドラッグ中はローカル下書きでマスク・ガイド線・ハンドル座標・数値表示を即時更新し、親 `onLevelsChange` は **0 回**（本体キャンバス反映は確定時）。変更ありの `pointerup` で **1 回だけ**コミットする。
  2. **クリックジャンプ vs 同値クリック・自動レベル補正**: ハンドルと離れたトラック位置のクリックジャンプは **1 回コミット**、現在ハンドルと同値に落ちるクリック・元位置戻しは **0 回コミット**。`handleAutoLevels` も `histogram === null` または算出結果が現在チャンネルと同値なら **0 回コミット**。
  3. **排他トラック管理**: 入力トラックのドラッグ中に別ポインターや出力トラックへの `pointerdown` が来ても、現在セッションを上書き・破壊しない。
  4. **中断・復元**: `Escape`（モーダル先取り）・`pointercancel`・`lostpointercapture`・`window blur`・チャンネル切替・`disabled` 切替・アンマウント時は下書きを破棄して開始前状態へ戻り、コミット **0 回**。
  5. **ハンドルキーボード & IME**: `ArrowLeft`/`ArrowRight` は IME 変換中に素通りさせ、境界張り付き時（例：入力黒点 `0` で左矢印）はコミット **0 回**。
  6. **5 つの数値入力欄（入力黒点・ガンマ・入力白点・出力黒点・出力白点）**:
     - `type="text" inputMode="decimal"` により、途中入力（`"1."`）・全角数字や符号（`"１２"`・`"＋"`・`"－"`）・空文字（`""`）をそのまま編集用一時文字列として保持し、入力中に最小値（`0` / `0.1` / `2`）へジャンプしない。
     - 編集ドラフトに `{ field, channel, startValue, text }` を保持し、**編集途中で別チャンネルタブ（例：`RGB` → `R`）へ切り替えた場合は旧チャンネルの未確定ドラフトを破棄（または安全に無効化）し、直後の `blur` で別チャンネルへ誤コミットしない**。
     - IME 変換中の `Enter` / `Escape` は確定も取消もせず素通りさせる。
     - 非変換中の `Escape`（モーダル内ではモーダル非閉鎖）は開始前値へ戻し、直後の `blur` でもコミット **0 回**。
     - 非変換中の `Enter` または `blur` で有効な変更値なら **1 回だけ**コミットし（同値・空・無効値なら復元して **0 回**）、`Enter`＋`blur` の二重発火を抑止する。
  7. **HSL セクション & リセット無変更抑止**: 3 本の HSL スライダーは安全化済みの `InspectorSlider`（シナリオ 3 の `onChange` 契約：ライブプレビュー・取消時 `onChange(startVal)` 復元・無変更 0 回）を利用し、`commitLevels` / `commitHsl` 側でも同値時の親通知を抑止する。
- **維持すべき状態**: `ux-v20-polish-625` 契約（`opacity-55` 不使用）、全 `data-testid` / `aria-label` / 既存純粋関数エクスポートを維持する。

## 検証計画

- **振る舞い中心のシナリオテスト**: `src/scenarios/precision-slider-inspector-qa-711.test.ts`（`vitest`）を実装前に作成し、各純粋ドラッグ／編集コントローラ・`pointerImeGuards`・状態比較ガードを直接実行して期待理由で FAIL することを確認後、実装後に PASS させる（`dist/assets` 依存なし）。`onChange` / `onCommit` の双方の呼び出し回数・最新値・チャンネル切替誤コミット防止・`onCancel` 非 cleanup 時の 2 回目 `Escape` を直接検証する。
- **既存回帰テスト・静的検査・ビルド**: `python3 scripts/arch-check.py`、`pnpm typecheck`、`pnpm lint`、関連 `vitest`（新規＋`ux-v18`〜`ux-v25`・`recovery-and-ux-guards`・`photo-pro-v3`・`photo-color-wheels-ui`・`photo-levels-hsl-ui`・`timeline-audio-color-3d-manip-qa-676`）、`pnpm build` を実行する。
- **実ブラウザ検証**: 一時起動した Vite 開発サーバーに対しヘッドレス Chrome（`1920×1080` Dark・`1366×768` Light・`390×844` Dark）でコンソールエラー 0 件・ページエラー 0 件・横はみ出し 0px・実ドラッグ→`Escape` 復元を検証し、注釈付き実画面画像を PR へ添付する。実モーダル内でスライダーをホストする画面を特定してクローズ条件 2 も実機確認する（完了前に Vite と Chrome プロセスを必ず停止する）。
