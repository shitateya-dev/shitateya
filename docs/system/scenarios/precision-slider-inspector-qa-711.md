# 共用スライダー・曲線・カラーホイール・レベル補正の直接操作安全化と履歴・入力保護シナリオ（Issue #711）

## 対象とする利用者と目的

写真や動画の色味・明るさ・音量・変形などを各調整パネル（約 200 箇所の共有スライダー、トーンカーブ、3-way カラーホイール、レベル補正・8 色 HSL ミキサー）で仕上げる制作者が、ドラッグ調整・点追加・ハンドル操作・直接数値入力・リセットを行う際に、次の状態を一貫して保てるようにする。

1. **確定前の中断・取消キーで開始前の状態へ完全に戻ること**（`Escape` / `pointercancel` / `lostpointercapture` / `window blur` / `disabled` 切替 / チャンネル・プロジェクト切替 / アンマウント）。トーンカーブで空き領域をクリックして新点を追加した直後のドラッグ中断でも、点ごと破棄して開始前の曲線へ戻る。
2. **重ね表示画面（モーダル）内でのドラッグ中および数値直接入力中の `Escape` は、重ね表示画面を閉じずに現在の操作だけを取り消すこと**（後入れ先出しの取消スタックで優先登録し、完了・取消・破棄時に即時解除して次の `Escape` でモーダルが通常どおり閉じる）。
3. **1 回の変更を伴う確定操作は親通知・保存・履歴コミットがちょうど 1 件、無変更（クリックして離す／元位置戻し／既定値リセット／同値入力確定／境界張り付きキー操作）および中断操作は 0 件**であること。また `pointerup` 確定時は直前の再描画前の古い prop 値ではなく最新の操作値を渡すこと。
4. **主ボタン以外のポインター操作・別 `pointerId` の割り込み・キャプチャ非対応環境・`releasePointerCapture` → `lostpointercapture` 再入で壊れないこと**。状態クリアを先行させてから安全解放する。
5. **日本語 IME 変換中（`isComposing` / `nativeEvent.isComposing` / `keyCode === 229`）は数値入力欄の確定・取消や各パネルのショートカットが誤作動せず、`preventDefault()` も呼ばないこと**。またレベル補正の数値欄を一時的に空にしても値が即座に最小値へ飛ばないこと。

## 初期調査・ボーイスカウト整理

- 判定：**局所対応（別 Issue への構造分割切り出し不要）**
- 根拠：対象は `src/app/pointerImeGuards.ts`、`src/app/PrecisionSlider.tsx`、`src/features/inspector/InspectorSlider.tsx`、`src/features/inspector/ToneCurveEditor.tsx`、`src/features/inspector/PhotoColorWheelsPanel.tsx`、`src/features/inspector/PhotoLevelsHslPanel.tsx` の 6 ファイル（＋各テストが直接呼び出せる同ディレクトリ内の純粋コントローラ／状態ヘルパーを切り出す場合はその最小ファイル）に完全に閉じる。Rust エンジン・`package.json`・`useStudioShortcuts.ts`・進行中 PR の対象ファイルには一切触れない。
- 既存契約の維持：`ux-v25-polish-649.test.ts`（`InspectorSlider` の `opacity-50` 禁止・無効時リセットボタン境界トークン）および `ux-v20-polish-625.test.ts`（`PhotoLevelsHslPanel` の `opacity-55` 禁止）、全 `data-testid` / `aria-label` / 既存純粋関数エクスポートを維持する。

## シナリオ一覧

### シナリオ 1: 共通中断監視におけるモーダル `Escape` 先取りと単発解除（`pointerImeGuards`）

- **登場人物・状況**: 制作者が書き出し・設定・奥行きカメラ等のモーダル画面を開いた状態で、その中のスライダーまたは数値入力欄を操作する。
- **操作の流れ**:
  1. モーダル側の `Escape` 閉じハンドラが登録済みの状態で、ドラッグまたは数値入力が開始され、`attachActiveDragAbortListeners`（既定 `preemptModalEscape: true`）が呼ばれる。
  2. まず IME 変換中の `Escape`（`isComposing: true` / `nativeEvent.isComposing: true` / `keyCode === 229`）が押される。
  3. 次に非変換中の `Escape` が押される（さらに直後に `window blur` や `window` 直接の `keydown` が届いても再入しないことを確かめる）。
  4. 取消後、再度 `Escape` が押される。
  5. 対照として、`preemptModalEscape: false` を指定した場合はモーダル先取りスタックに登録しないことも確認する。
- **期待する観測結果**:
  - IME 変換中の `Escape` は `preventDefault()` / `stopPropagation()` せず、`onCancel` もモーダル閉鎖も呼ばない。
  - 非変換中の 1 回目の `Escape` では**モーダル閉鎖ハンドラは呼ばれず**、`onCancel` が **1 回だけ**呼ばれ、先取り登録が即時解除される。
  - 同時に届いた `blur` や二重 `keydown` でも `onCancel` は 2 回目を呼ばない。
  - 取消後の 2 回目の `Escape` ではモーダル閉鎖ハンドラが通常どおり呼ばれる。
  - `cleanup()` 後は `window` リスナーとモーダル先取り登録の双方が 0 件残らず解除される。

### シナリオ 2: 共有数値スライダー（`PrecisionSlider`）のスクラブ・レンジ操作・数値直接入力

- **登場人物・状況**: 制作者が動画タイムライン・音声・色調整・キーイング・追尾など 19 画面 175 箇所で共用される `PrecisionSlider` で露出・音量・ズーム等を調整する。
- **操作の流れ**:
  1. **ラベル横ドラッグ**:
     - 右クリック・中クリック（`button !== 0`）を無視する。
     - 左ボタンで開始し、Shift（2.5x）/ Alt（0.2x）感度で動かす。別 `pointerId` の `pointermove` / `pointerup` / `pointercancel` は無視する。
     - 同一値の連続 `onChange` は重複通知しない。
     - `Escape`（モーダル内ではモーダルを閉じない）・`pointercancel`・`lostpointercapture`・`window blur`・`disabled` 切替・アンマウント時は開始値 `startVal` へ 1 回復元し、`onCommit` は **0 回**。
     - 元位置へ戻して離した場合（`lastVal === startVal`）は `onCommit` **0 回**。
     - 通常完了（高速 `pointermove` 直後、React 再描画前の `pointerup` を含む）では最新の操作値で `onCommit` を **1 回だけ**呼び、直後の `lostpointercapture` 再入で誤キャンセルしない。
     - `setPointerCapture` 非対応・例外発生環境でも `window` フォールバック監視で完結する。
  2. **レンジ本体ドラッグ・キーボード操作**:
     - 掴んで動かして `Escape` / `pointercancel` / `window blur` が起きた場合は開始値へ復元し、`onCommit` **0 回**。
     - 元位置戻し・クリックして値不変の場合は `onCommit` **0 回**。
     - 通常完了は最新操作値で `onCommit` **1 回**。
     - `Tab` / `Shift` / `Alt` / `Escape` 解放時の `onKeyUp` では `onCommit` を呼ばない（値が変わったキーボード操作のみ 1 回コミット）。IME 変換中のキーイベントは無視する。
  3. **数値直接入力**:
     - 編集開始時は `editing` 中の `Escape` 先取りハンドラを登録する（モーダル内で `Escape` を押してもモーダルを閉じず編集だけを終了する）。
     - 全角符号（`＋`/`－`/`ー`）を正規化し、範囲外・刻み幅・有限数チェックを適用する。`step <= 0` や `max < min` でも `NaN` を出さない。
     - IME 変換中の `Enter` / `Escape` は確定も終了もせず素通りさせる。
     - 非変換中の `Escape` → 直後の `onBlur` でも `onChange` / `onCommit` は **0 回**。
     - 非変換中の `Enter` → 直後の `onBlur` でも変更あり時 `onChange` / `onCommit` は **1 回だけ**（同値確定時は **0 回**）。
     - 値ボタンをダブルクリック（`e.detail >= 2`）してリセットした際、編集中フラグを閉じて古い下書きがコミットされない。
  4. **リセット操作**:
     - すでに既定値（`value === defaultValue`）のときは `onChange` / `onCommit` を **0 回**（無変更抑止）。変更済み時のみ 1 回通知する。
- **維持すべき状態**: 既存の自動フォーカス＆全選択ヘルパー（`focusAndSelectNumericInput`）、バイポーラ表示（`+0.25` 等）、`aria-label` / `title` / 視覚デザインを維持する。

### シナリオ 3: 写真検査パネル共用スライダー（`InspectorSlider`）の安全化と既存デザイン契約維持

- **登場人物・状況**: 制作者が写真インスペクタ・スマートフィルター・HSL ミキサーで `InspectorSlider` を操作する。
- **操作の流れ**:
  - シナリオ 2 と同一のラベル横ドラッグ・レンジ本体ドラッグ・キーボード操作・数値直接入力・既定値リセットの全経路を検証する。
  - 加えて、数値直接入力開始から 400ms 以内のダブルクリックによる既定値リセット（`editOpenedAtRef` 保護）で、古い下書き文字列の `onBlur` コミットが走らないことを確認する。
- **期待する観測結果**:
  - シナリオ 2 と同じく中断復元・モーダル `Escape` 先取り・最新値 1 回コミット・無変更 0 コミット・IME 保護・`Enter`/`Escape`＋`blur` 二重発火防止が成立する。
  - 既存の `ux-v25-polish-649` 契約（`disabled` 時に親要素 `opacity-50` を使わず、`disabled:bg-[var(--select-bg-disabled)]` / `bg-[var(--select-fg-disabled)]` / リセットボタン `border-[var(--select-border-disabled)]` を保持）が崩れていない。

### シナリオ 4: トーンカーブ（`ToneCurveEditor`）のローカル下書き・点追加中断破棄・安定キー

- **登場人物・状況**: 制作者が写真トーンカーブ（RGB / R / G / B）で既存制御点を動かす、または空き領域をクリックして新点を追加しつつそのままドラッグする。
- **操作の流れ**:
  1. **既存点移動**: 制御点を掴み、`pointermove` を複数回（React 再描画を挟まない高速連続移動を含む）行った後、`pointerup` で確定する。
  2. **空き領域クリック点追加→中断**: カーブの空き領域をクリックして新点を追加し、そのままドラッグした状態で `Escape` / `pointercancel` / `lostpointercapture` / `window blur` / アンマウントを起こす。
  3. **無変更・元位置戻し**: 既存点を掴んで動かさずに離す、または動かした後に元座標へ戻して離す。
  4. **点追加→動かさずに確定**: 空き領域をクリックして新点を追加し、そのまま `pointerup` する（点数が変化するため変更あり）。
  5. **ポインター安全・再入安全**: 右クリック無視、別 `pointerId` 無視、キャプチャ非対応環境フォールバック、通常完了後の `lostpointercapture` 再入で巻き戻らないこと。
  6. **チャンネル切替・プリセット・全初期化・キーボード操作**:
     - ドラッグ中にチャンネル切替やプリセット／全初期化が走った場合は下書きを安全に破棄する。
     - 既に無補正（リニア）で「全初期化」や同プリセットを押した場合は `commitCurve` を呼ばない（0 回）。
     - 制御点フォーカス時の `ArrowUp` / `ArrowDown` / `Delete` / `Backspace` は IME 変換中に素通りさせ、出力 0 / 255 境界張り付き時は **0 回**通知。
     - 横方向移動で制御点 DOM の React `key` が座標依存（`${channel}-${pt.x}`）にならず、インデックス基準（`${channel}-${index}`）で再マウントされない。
- **期待する観測結果**:
  - ドラッグ中の `pointermove` では親 `onChange` / `photoProActions.setToneCurve` / バックエンド IPC を **0 回**に抑え、ローカル下書きで即座にカーブと座標表示を更新する。
  - 変更ありの `pointerup` で **1 回だけ**コミットする。
  - 中断・`Escape` 時は追加しようとした新点を含め完全に開始前の曲線へ戻り、コミット **0 回**。
  - 無変更・元位置戻し時はコミット **0 回**。

### シナリオ 5: 写真 3-way カラーホイール（`PhotoColorWheelsPanel`）の下書き集約・輝度保護・IME 安全

- **登場人物・状況**: 制作者が Lift / Gamma / Gain の各カラーホイールをドラッグまたはキーボード操作し、下部の輝度（Y）スライダーも調整する。
- **操作の流れ**:
  1. **ホイールドラッグ**: 掴んで複数回 `pointermove`（パック・ティント・RGB 表示はローカル下書きで即時追従、親通知・IPC は 0 回）した後、`pointerup` で 1 回確定する。
  2. **中断・復元**: ドラッグ中に `Escape`（モーダル内ではモーダル非閉鎖）・`pointercancel`・`lostpointercapture`・`window blur`・プロジェクト切替・`disabled` 切替・アンマウントが発生したら、開始前ベクトルへ戻り親通知・IPC は **0 回**。
  3. **無変更・元位置戻し**: 動かさずに離す、または元座標へ戻して離すと親通知・IPC は **0 回**。
  4. **輝度スライダー**: ドラッグ中断・`Escape`・元位置戻し 0 コミット・最新値 1 回コミット・すでに `luma === 0` のダブルクリック 0 コミット。
  5. **キーボード & IME**: ホイールの `ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`/`0`/`Backspace`/`Delete` は IME 変換中に素通りさせ、`preventDefault()` を呼ばない。円周境界で値が変わらない矢印移動や、すでにニュートラル時の `0`/`Delete`/リセットボタン/全リセットは **0 回**通知。
  6. **ポインター安全**: 右クリック無視、別 `pointerId` 無視、キャプチャ非対応環境フォールバック、通常完了直後の `lostpointercapture` 再入安全。
- **維持すべき状態**: 既存 `data-photo-color-wheel` / `data-photo-wheel-svg` / `data-wheel-puck` / 全純粋関数エクスポートを維持する。

### シナリオ 6: 写真レベル補正・8 色 HSL ミキサー（`PhotoLevelsHslPanel`）の排他ハンドル操作・数値編集中保持

- **登場人物・状況**: 制作者がレベル補正の入力ヒストグラム側 3 ハンドル（入力黒点・ガンマ・入力白点）、出力レンジ側 2 ハンドル（出力黒点・出力白点）、5 つの数値入力欄、および 8 色 HSL スライダーを操作する。
- **操作の流れ**:
  1. **入力／出力 SVG ハンドルドラッグ**: ドラッグ中はローカル下書きでマスク・ガイド線・ハンドル座標・数値表示を即時更新し、親 `onLevelsChange` は **0 回**。変更ありの `pointerup` で **1 回だけ**コミットする。
  2. **排他トラック管理**: 入力トラックのドラッグ中に別ポインターや出力トラックへの `pointerdown` が来ても、現在セッションを上書き・破壊しない。
  3. **中断・復元**: `Escape`（モーダル先取り）・`pointercancel`・`lostpointercapture`・`window blur`・チャンネル切替・`disabled` 切替・アンマウント時は下書きを破棄して開始前状態へ戻り、コミット **0 回**。
  4. **無変更・元位置戻し**: 動かさずに離す／元値へ戻して離すとコミット **0 回**。
  5. **ハンドルキーボード & IME**: `ArrowLeft`/`ArrowRight` は IME 変換中に素通りさせ、境界張り付き時（例：入力黒点 `0` で左矢印）はコミット **0 回**。
  6. **5 つの数値入力欄（入力黒点・ガンマ・入力白点・出力黒点・出力白点）**:
     - フォーカス中に値を空（`""`）にしても即座に最小値（`0` / `0.1` / `2`）へジャンプせず、編集用一時文字列を保持する。
     - IME 変換中の `Enter` / `Escape` は確定も取消もせず素通りさせる。
     - 非変換中の `Escape`（モーダル内ではモーダル非閉鎖）は開始前値へ戻し、直後の `blur` でもコミット **0 回**。
     - 非変換中の `Enter` または `blur` で有効な変更値なら **1 回だけ**コミットし（同値・空・無効値なら復元して **0 回**）、`Enter`＋`blur` の二重発火を抑止する。
  7. **HSL セクション & リセット無変更抑止**: 3 本の HSL スライダーは安全化済みの `InspectorSlider` を利用し、`commitLevels` / `commitHsl` 側でも同値時の親通知を抑止する。
- **維持すべき状態**: `ux-v20-polish-625` 契約（`opacity-55` 不使用）、全 `data-testid` / `aria-label` / 既存純粋関数エクスポートを維持する。

## 検証計画

- **振る舞い中心のシナリオテスト**: `src/scenarios/precision-slider-inspector-qa-711.test.ts`（`vitest`）を実装前に作成し、各純粋ドラッグ／編集コントローラ・`pointerImeGuards`・状態比較ガードを直接実行して期待理由で FAIL することを確認後、実装後に PASS させる（`dist/assets` 依存なし）。
- **既存回帰テスト・静的検査・ビルド**: `python3 scripts/arch-check.py`、`pnpm typecheck`、`pnpm lint`、関連 `vitest`（新規＋`ux-v18`〜`ux-v25`・`recovery-and-ux-guards`・`photo-pro-v3`・`photo-color-wheels-ui`・`photo-levels-hsl-ui`・`timeline-audio-color-3d-manip-qa-676`）、`pnpm build` を実行する。
- **実ブラウザ検証**: 一時起動した Vite 開発サーバーに対しヘッドレス Chrome（`1920×1080` Dark・`1366×768` Light・`390×844` Dark）でコンソールエラー 0 件・ページエラー 0 件・横はみ出し 0px・実ドラッグ→`Escape` 復元を検証し、注釈付き実画面画像を PR へ添付する（完了前に Vite と Chrome プロセスを必ず停止する）。
