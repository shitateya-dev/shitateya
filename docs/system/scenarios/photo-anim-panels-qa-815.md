# 写真・切り絵アニメーション 4 画面の操作安全性・直接操作・IME 保護・明暗視認性・狭幅対応シナリオ（#815）

## 対象利用者と目的

写真や切り絵アニメーションを仕上げる制作者が、関節変形の比較評価、連番の透過・作画、レンズ歪み・遠近補正を扱う際に、ドラッグ途中のやり直しや誤った背景閉じ、日本語変換中の誤確定、コピー失敗の無通知、明暗テーマ間の視認不足、スマートフォン幅（390×844）での崩れなく安全に調整・比較・保存できるようにする。

## 対象範囲（4 コンポーネント）

1. `src/features/photo/BoneDeformEvalStudioModal.tsx`（広画面・ボーン＆重み付きメッシュ変形 比較評価スタジオ）
2. `src/features/photo/BoneDeformEvalPanel.tsx`（右インスペクタ入口パネル）
3. `src/features/photo/OnionSkinPanel.tsx`（透過・作画パネル）
4. `src/features/photo/LensPerspectivePanel.tsx`（レンズ歪み・遠近補正パネル）

## 対象外

- 上記 4 ファイル以外の `src/features/photo/` 配下（各ストア・エンジン・`InbetweenEvalPanel`・`InbetweenEvalStudioModal` 等）、`src/app/` の共有ガード本体、Rust / Tauri バックエンド、`package.json`、`Cargo.toml` は変更しない。
- 共有ガード（`useStudioRangeSliderDrafts`、`createStudioDragSessionController`、`createDualBackdropCloseGuard`、`blurFocusedTextEntryInModal`、`isImeComposingKeyEvent`）は既存実装をそのまま再利用する。

## ボーイスカウト整理の結論

**局所対応のみ（先行別 Issue 不要）**。既存共有ガードと既存テーマトークン（`--tone-*`、`--select-*-disabled`、`--accent-focus`、`--meter-well-bg` 等）をそのまま再利用し、公開契約・ストア構造・エンジン API・既存テスト契約を変更しない範囲で 4 ファイル内に閉じる。

## 共通の視認性・配色・狭幅規約

- **文字サイズ**：HTML は `10px` 以上、SVG 内のラベル（`BoneDeformArmCanvasSvg` 崩れラベル、`LensPerspectivePanel` 四隅ラベル）も `fontSize >= 10` を確保し、viewBox からはみ出さないように枠幅・余白を調整する。
- **明暗テーマ WCAG AA コントラスト（4.5:1 以上）**：
  - 崩れ注意ラベル（`unnatural_stretch` 等の警告色背景＋白文字）は `#d97706`（白文字 CR=3.19:1）を避け `#b45309`（CR=5.02:1）以上を用いる。エラー色 `#dc2626`（CR=4.83:1）は維持する。
  - `LensPerspectivePanel` の四隅 SVG プレビューは常時暗面（`--meter-well-bg` / `#1b1e24`）上で、Light テーマでも暗色化する `var(--accent-focus)` を直接枠線に使わず、暗面上で 4.5:1 以上を確保する高コントラスト明色（`#e2e8f0` CR=13.54:1、`#60a5fa` CR=6.57:1、`#cbd5e1` CR=11.25:1）を用いる。
  - `OnionSkinPanel` の `accent-focus/18`・`accent-focus/20`・`ring-[var(--accent-focus)]/50`・`amber-500/80`・`amber-500/18` を、すべてテーマ連動の `--tone-blue-*` / `--tone-amber-*` トークンへ置換する。
  - 無効化状態は `disabled:opacity-100` と `--select-border-disabled` / `--select-bg-disabled` / `--select-fg-disabled` を統一適用し、`disabled:border-*` を持つボタン・入力欄には通常時の `border` を予約する。
  - `hover:opacity-80` 等の透過変化は避け、意味的トークン（`hover:bg-[var(--bg-hover)]` 等）に置き換える。
- **狭幅（390×844）〜大画面（1920×1080）**：
  - `flex-wrap` 内の `flex-1` には最小幅（`min-w-[...]` または `min-w-0` と適切な折り返し）を持たせ、ボタンの極端な押しつぶしを防ぐ。
  - 2 列グリッド内の数値入力欄には `w-full min-w-0` を指定し、横はみ出し 0px を確保する。
  - `<details>` 展開時および広画面モーダル表示時を含め、390×844 / 1366×768 / 1920×1080 の全サイズで Dark / Light 双方に横スクロールはみ出し・重なり・コンソールエラー 0 件を確認する。

## 利用者シナリオと観測する業務結果

### シナリオ 1：ボーン変形比較評価スタジオの背景誤閉じ防止・LIFO 取消・再生停止・クリップボード耐性（`BoneDeformEvalStudioModal`）

- **背景誤閉じ防止（`createDualBackdropCloseGuard`）**：
  - 既存の `onCloseRef` / `backdropMouseDownRef` / `e.button === 0 && e.target === e.currentTarget` 契約を維持しつつ `createDualBackdropCloseGuard` を接続し、5 ハンドラ（`onPointerDown` / `onPointerUp` / `onPointerCancel` / `onMouseDown` / `onMouseUp`）すべてを配線する。
  - `open` 変化およびアンマウント時にガードの `reset()` を呼び、再オープン直後の残留マウスイベントや `pointerup` 後の `mouseup` による二重閉じを防ぐ。
  - 主ボタンで背景を押下し、同じ `pointerId` のまま背景上で解放したときのみ **1 回だけ** 閉じる。
  - 右クリック・中クリック・モーダル内側からのドラッグ外し・別 `pointerId` 解放・`pointercancel`・`window blur`・再オープン直後の残留マウスイベントでは閉じない。
  - 閉じる際は必ず自動往復確認（`playingMotionLoop`）を停止する。
- **LIFO `Escape` 順序と IME 保護**：
  - 既存の `registerModalEscapeHandler`（`[open]` 依存のみ・`ux-v21-polish-630.test.ts` の 220 文字制限契約を維持）の先頭で `blurFocusedTextEntryInModal(dialogRef.current)` を呼ぶ。
  - 姿勢名入力・保存メモ入力にフォーカスがある状態で非変換 `Escape` を 1 回押すと、入力内容を保持したままフォーカスのみ解除し、モーダルは開いたまま維持する。
  - 2 回目の非変換 `Escape`（または入力欄外・`<input type="range">` / `<select>` を除くボタン等フォーカス時）でモーダルを閉じる。
  - `activeElement === null` 時も例外を出さず安全にモーダルを閉じる。
  - `<select>` フォーカス時および日本語 IME 変換中（`isComposing` / `nativeEvent.isComposing` / `keyCode === 229`）の `Escape` / `Enter` はモーダル閉鎖や誤確定を起こさない。
- **手作業時間入力の打ち直し・取消保護**：
  - `manualHandworkMinutesPerScene` の数値入力欄は一時下書き文字列で編集を受け付け、打ち直し途中に空欄になっても即座に `1` へ強制補正しない。
  - `Enter` または通常の `blur` では、有効かつ `1` 以上の数値のみ確定（空欄・非有限値・`<= 0` は元の確定値へ復元）する。
  - 非変換 `Escape` 時（1 回目）は、下書きを **破棄して元の確定値へ戻し**、`onBlur` による誤確定をフラグでスキップしてからフォーカスのみ解除する（モーダルは開いたまま維持し、2 回目の `Escape` でモーダルを閉じる）。
- **自動往復確認・動作プリセット再押下・スライダードラッグ保護・終了時クリーンアップ**：
  - モーダル側ツールバーの `bone-motion-preset-*` も `activeMotionPreset === preset.id` の再押下時は不要呼び出しを抑止して通知上書きを防ぐ。
  - `open: true -> false` およびアンマウント時に、自動往復確認を停止し、未確定スライダードラッグを取り消し、コピー完了/エラー表示・タイマー・手作業時間ドラフトをリセットする。
  - `projectId` 切替時にも `scopeEpochRef` を進め、未確定スライダードラッグ・コピー状態・タイマー・手作業時間ドラフトをリセットする。
- **クリップボード結果通知と非同期安全**：
  - レポートコピー成功時は `role="status"` で完了通知を表示し、失敗（API 不在または reject）時は `role="alert"` で失敗通知を表示して成功表示（「コピー済み」）へ切り替えない。
  - `scopeEpochRef`（`InbetweenEvalStudioModal` 踏襲）と `mountedRef` により、`await navigator.clipboard.writeText(...)` 解決/失敗前にモーダル閉鎖・高速な閉→開・アンマウント・`projectId` 切替が起きた場合、古いスコープの状態更新とタイマー登録を一切行わない。
  - 保護通知バナー（`bone-studio-notice`）も警告時は `role="alert"`、情報・成功時は `role="status"` で提示し、390px で全文が読めるよう `truncate` ではなく折り返し表示とする。
- **SVG 視認性とレスポンシブ**：
  - 崩れ検出ラベルは `fontSize="10"` とし、枠幅を拡張して見切れを防ぎ、警告色背景は `#b45309`（白文字 CR=5.02:1）を用いる。
  - 評価タブの数値入力欄・見出し行・採否 `<select>`＋理由行・スプリット見出し行に `w-full min-w-0` / `flex-wrap` を付与し、390×844 でもはみ出し 0px・見切れ 0 件とする。

### シナリオ 2：ボーン変形評価入口パネルの無効表示と配色安全性（`BoneDeformEvalPanel`）

- 広画面起動ボタン（`bone-open-studio-btn`）に通常時 `border border-transparent`・`disabled:border-[var(--select-border-disabled)]` を付与し、`enabled:hover:brightness-110` 契約および `ux-v21-polish-630.test.ts` の `disabled:opacity-*` 不使用契約を維持する。
- 変形方式切替・動作切替ボタンにも不透明無効トークン（`--select-*-disabled`）を統一適用し、`disabled={true}` 時に Dark / Light 双方で判読可能とする。
- 「現在の方式評価」行に `flex-wrap`・`min-w-0` を付与して狭幅でも文字切れを防ぎ、共有の `BoneDeformArmCanvasSvg` 修正により入口プレビューでも崩れラベル 10px・高コントラストを反映する。
- すでに選択中の変形方式や動作プリセットを再押下した際、動作プリセットは `boneDeformEvalStore.ts` が変更禁止対象であるため、UI 側で `activeMotionPreset === preset.id` の再クリック時は不要呼び出しを抑止して通知上書きを防ぐ。

### シナリオ 3：透過・作画パネルのスライダー仮表示・取消・フリップ停止・配色・狭幅対応（`OnionSkinPanel`）

- **5 本のレンジスライダー（`useStudioRangeSliderDrafts`）**：
  - 前の枚数（`onion-skin-before-count-slider`）、次の枚数（`onion-skin-after-count-slider`）、開始不透明度（`onion-skin-opacity-slider`）、ペン線幅（`onion-skin-pen-width-slider`）、手ブレ補正（`onion-skin-stabilization-slider`）すべてを共通ドラフトフックへ接続する。
  - ドラッグ中は各数値表示（`○枚` / `○%` / `○px`）のみ最新ドラフト値へ追従し、解放時に変化がある場合のみ **1 回だけ** `onionSkinActions.updateConfig` / `updatePenSettings` を確定する（未変更なら 0 回）。
  - ドラッグ中の `Escape` / `window blur` / `pointercancel` / `lostpointercapture` / `disabled` 遷移 / `projectId` 切替 / タブ切替（`onion`↔`inbetween`）/ アンマウントでは確定 **0 回** で元の値へ復元する。
  - `Escape` 取消後の後続 `change` イベントは抑止し、再操作で通常どおり復帰する。
  - `onCommit` 内で ref 経由で最新の `disabled` 状態を再確認し、`disabled` 遷移直後の残留確定を抑止する。
- **自動フリップ確認の確実な停止**：
  - `disabled` が `true` になったとき、`inbetween` タブへ切り替えたとき、`projectId` が切り替わったとき、またはアンマウント時に、タイマー解除と元プロジェクトの `baseIndex` 復元のうえ **必ず `onionSkinActions.setFlipLoopActive(false)` を呼び**、後から `disabled` 解除しても勝手に再開しないようにする。
- **配色・無効トークン・既存契約維持**：
  - 既存 `contrastTextForHex` と `onion-skin-before-indicator` / `onion-skin-after-indicator` のインライン配色契約（`ux-v22-polish-635.test.ts`）および削除ボタンの `text-[var(--btn-danger-fg)]` 契約（`ux-v17-polish-604.test.ts`）を維持する。
  - `accent-focus/18`・`accent-focus/20`・`ring-[var(--accent-focus)]/50`・`amber-500/*` をすべて `--tone-blue-*` / `--tone-amber-*` へ置換する。
  - フレームセルボタン、ペン/消しゴム切替ボタン、色見本ボタン、カラー入力欄、チェックボックス（`onion-skin-skip-holds-toggle` / `onion-skin-pressure-toggle`）を含む全操作へ `disabled:opacity-100` / `disabled:cursor-not-allowed` と不透明無効トークンを揃える。
  - 無変更抑止（`onionSkinStore` は変更禁止対象のため UI 側で抑止）：
    - 選択中のタブ・フレームセル（`idx === currentFrameIndex`）・ツール（`pen.tool === tool`）の再押下を抑止する。
    - 前後透過色見本および `<input type="color">` は `<input type="color">` の小文字 hex 出力を踏まえ **大文字小文字非依存** で比較して同値なら抑止する。
    - インク色見本は `eraser` モードから `pen` へ戻す復帰操作と区別するため、`pen.colorHex.toLowerCase() === ink.hex.toLowerCase() && pen.tool === "pen"` のときのみ抑止する。
- **狭幅折り返し・押しつぶし防止**：
  - 「透過表示 ON/OFF」ボタンの `flex-1` に `min-w-[110px]` を付けて `flex-wrap` 下の押しつぶしを防ぐ。
  - コマ情報ヘッダ行・ペン/消しゴム＆インク色行に `flex-wrap` を付与し、4 列タイムシート操作バーの各ボタンに `min-w-0` を付与する。

### シナリオ 4：レンズ歪み・遠近補正パネルの直接操作・四隅ドラッグ・SVG 視認性・無変更抑止（`LensPerspectivePanel`）

- **5 本の双方向レンジスライダー（`useStudioRangeSliderDrafts`）**：
  - 歪曲収差・垂直パース・水平パース・色収差（赤/シアン）・色収差（青/黄）の全 5 本を共通ドラフトフックへ接続する。
  - ドラッグ中は数値ボタン表示と中央基準バー（fill bar）の両方が最新ドラフト値へ追従し、解放時に変化がある場合のみ **1 回だけ** `onChange` を確定する。
  - ドラッグ中の `Escape` / `window blur` / `pointercancel` / `lostpointercapture` / `disabled` 遷移 / バイパス（`config.enabled -> false`）/ アンマウントでは確定 **0 回** で元の値へ戻り、後続 `change` も抑止する。`onCommit` 内で ref 経由で最新の `controlsDisabled` を再確認し残留確定を抑止する。
  - ダブルクリックによる `0` リセットは、すでに `0` の場合 `onChange` を呼ばない（無変更抑止）。ドラッグ中にダブルクリックされた場合もドラフトを破棄してから `0` を適用する。
- **四隅の位置合わせ SVG ドラッグ（`createStudioDragSessionController`）**：
  - 主ボタン（`button === 0`）押下のみ開始し、`pointerId` 照合・`trySetPointerCaptureSafe` / `window` フォールバック（キャプチャ例外環境でも追従・解放可能）を徹底する。
  - **既存の `onPointerLeave={handleSvgPointerUp}` を削除**し、`<circle>` ハンドルにも `onPointerCancel` / `onLostPointerCapture` を配線する。
  - ドラッグ中は四角形・内部グリッド・ハンドル・数値入力欄が最新ドラフト座標を仮表示し、領域外（SVG 外）へポインターが抜けても中断せず `[0, 1]` に丸めて追従し、解放時に変化がある場合のみ **1 回だけ** `onChange` を確定する（`onCommit` 内でも最新の `controlsDisabled` と `cornerPinEnabled` を ref で再確認）。
  - `Escape` / `window blur` / `pointercancel` / `lostpointercapture` / `disabled` 遷移 / バイパス / 四隅自由変形 OFF / アンマウント時は確定 **0 回** で開始座標へ復元する。
  - 右クリック・中クリック・別 `pointerId`・非有限座標（`NaN` / `Infinity`）・幅または高さ `0` の SVG では操作を無視し、変更 0 回とする。
- **数値入力の IME / 取消保護と無変更抑止**：
  - 四隅座標入力欄（`lens-corner-*-x/y`）はドラフト文字列で打ち直し途中（空欄や `"."`）を保持し、IME 変換中（`isImeComposingKeyEvent`）の `Enter` / `Escape` を素通りさせる。
  - 非変換時の `Escape` は親ショートカットへ漏らさず、ドラフトを破棄して確定値へ戻したうえで（`onBlur` 確定をスキップ）フォーカスを外す。`Enter` または通常 `blur` で有効値を `[0, 1]` に丸めて確定し、無効値・空欄は確定値へ戻す。
  - 数値変化がない場合（同値再入力）は `onChange` を呼ばない。
  - プリセット再押下抑止：`detectActiveLensPerspectivePreset` は `autoScaleToFill` を比較しないため、**`config.enabled === true && activePresetId === presetId && config.autoScaleToFill === preset.config.autoScaleToFill`** のときのみ `onChange` / `onReset` を抑止する（`reset` も `config.enabled && isIdentity && config.autoScaleToFill === defaultPreset.config.autoScaleToFill` を確認）。逆にバイパス中（`config.enabled === false`）や `autoScaleToFill` が変更済みの状態からプリセットを押した場合は有効化・復元として通常どおり反映する。
- **SVG 視認性と狭幅対応**：
  - 四隅ラベルの `fontSize` を `7` から `10` に引き上げ、viewBox とパディングを広げ（`236×120`, `padX=34`, `padY=18`）、左列（`tl`/`bl`）は `textAnchor="end"`・右列（`tr`/`br`）は `textAnchor="start"` で配置して見切れを防ぎ、SVG を `h-auto w-full max-w-[240px]` でレスポンシブ化する。
  - 暗面背景（`--meter-well-bg` / `#1b1e24`）上のラベル文字色 `#e2e8f0`、有効時枠線 `#60a5fa`、無効時枠線 `#cbd5e1` を用い、Dark / Light 双方で 4.5:1 以上のコントラストを確保する。
  - 上部アクションバーに `flex-wrap`、四隅座標グリッドは狭幅デスクトップサイドバーでも潰れないよう `grid-cols-1`（各要素に `min-w-0`）を適用し、狭幅での横はみ出し 0px を確保する。

## 既存の維持対象契約

- `src/scenarios/bone-deform-eval-501.test.ts`（全 4 シナリオ）
- `src/scenarios/onion-skin-drawing-494.test.ts`（全 3 シナリオ）
- `src/scenarios/inbetween-eval-502.test.ts`
- `src/scenarios/lens-perspective-208.test.ts`（全 3 シナリオ）
- `src/scenarios/photo-magicwand-lens-ux-233.test.ts`
- `src/scenarios/photo-ux-polish-193.test.ts`
- `src/scenarios/pngseq-onionskin-timing-576.test.ts`
- `src/scenarios/studio-canvas-manip-qa-692.test.ts`（`studioCanvasPointerGuards` 参照 & raw `window.addEventListener("keydown")` 禁止）
- `src/scenarios/ux-v17-polish-604.test.ts`（削除ボタンの `text-[var(--btn-danger-fg)]` 契約）
- `src/scenarios/ux-v21-polish-630.test.ts`（`onCloseRef`、`registerModalEscapeHandler ... }, [open])`、`backdropMouseDownRef`、`e.button === 0 && e.target === e.currentTarget`、`disabled:opacity-` 禁止、`text-[<10px]` 禁止、`enabled:hover:brightness-110`）
- `src/scenarios/ux-v22-polish-635.test.ts`（`onion-skin-before/after-indicator` のインライン配色コントラスト >= 4.5:1）
- `src/scenarios/ux-v25-polish-649.test.ts`（固定暗色背景クラス禁止、`disabled:border-*` の通常時 `border` 予約、無効バーの `bg-[var(--select-fg-disabled)]` 等）

## 検証方法

- 実 `createRoot` + `act` による振る舞い DOM テスト（`src/scenarios/photo-anim-panels-qa-815.test.ts`）を追加し、`dist/assets` に依存せず上記シナリオ 1〜4 の全エッジケースを検証する。
- `python3 scripts/arch-check.py`、`pnpm typecheck`、`pnpm lint`、`pnpm vitest run --fileParallelism=false`（新規 + 関連既存テスト全件）、`pnpm build` を実行する。
- 実ヘッドレス Chrome で `origin/main`（変更前）と修正後（変更後）を `1920×1080`・`1366×768`・`390×844`（Dark / Light）で撮影し、コンソール/ページエラー 0 件・横はみ出し 0px・要素重なり 0 件を確認する。
