# 速度調整・奥行きカメラ・型抜き・切り絵変形・ゆがみ補正・色合わせ比較・版比較の直接操作安全性改善シナリオ（Issue #692）

## 対象者と目的

映像・写真・絵コンテの制作者が、以下の 7 つのスタジオ／編集パネルと関連ストア・エンジンを直接ドラッグ・スライダー・日本語入力で操作する場面を扱う。

1. `src/features/timeline/SpeedRampPanel.tsx`（および `src/features/timeline/clipSpeedRampStore.ts`）
2. `src/features/timeline/DepthCameraStudioModal.tsx`（および `src/features/timeline/depthCameraStore.ts`）
3. `src/features/timeline/TrackMatteStudioModal.tsx`（および `src/features/timeline/trackMatteStore.ts`）
4. `src/features/photo/BoneDeformEvalStudioModal.tsx`（および `src/features/photo/boneDeformEvalStore.ts`・`src/features/photo/boneDeformEvalEngine.ts`）
5. `src/features/photo/LiquifyPanel.tsx`
6. `src/features/color/ColorMatchWipePanel.tsx`
7. `src/features/storyboard/CutReviewComparePanel.tsx`

目的は、左クリックの主操作だけが安全に受け付けられ、画面外へドラッグしても追従し、中断・フォーカス喪失・`Escape` 取り消しで操作前の状態へ確実に復元され、1 回のドラッグが 1 回の確定（無変更・元位置戻し・中断時は 0 回）に集約され、高速ドラッグ後の解放でも最新位置が欠けず、日本語変換中のキー操作が誤爆せず、閉じたモーダルの再生状態が勝手に再開されない状態を実現することである。

## ボーイスカウト整理の判断

- 結論：**局所対応（新規の小さな共通補助モジュール `src/app/studioCanvasPointerGuards.ts` を追加）＋ 別 Issue 切り出し（`src/app/PrecisionSlider.tsx`）**
- 根拠：7 画面で同じポインター安全判定（主ボタン判定・`pointerId` 照合・例外安全な捕捉と解放・ウィンドウ追従／`blur`／capture 段階 `Escape` 解除・日本語変換中キー判定）を繰り返さず重複を防ぐため、既存オープン PR と競合しない新規ファイル `src/app/studioCanvasPointerGuards.ts` を置く（`scripts/arch-check.py` の禁止名に非該当）。一方、`src/app/PrecisionSlider.tsx` は `src/features/` 配下の 19 ファイル（計 175 箇所参照、PR #678・PR #675 の対象画面および本 PR の `ColorMatchWipePanel.tsx` を含む）が共用しており影響範囲が広いため、本 PR では変更せず別 Issue へ切り出す方針とする。
- 非重複範囲：既存の `src/app/pointerImeGuards.ts`（PR #678）、`src/app/useStudioShortcuts.ts`、オープン PR の変更対象ファイル、`crates/`、`src-tauri/`、`packaging/`、`Cargo.toml`、`package.json` には一切触れない。PR #678 マージ後に `pointerImeGuards.ts` と `studioCanvasPointerGuards.ts` の重複統合を検討メモとして残す。
- 既存契約の維持：
  - `DepthCameraStudioModal.tsx` の既存テスト契約（`ux-v20-polish-625.test.ts`: `registerModalEscapeHandler`、`onCloseRef`、`window.addEventListener("keydown"` の直接記述禁止、`event.target === event.currentTarget || e.target === e.currentTarget`）を保つ。
  - `TrackMatteStudioModal.tsx` の既存テスト契約（`ux-v19-polish-617.test.ts`: `registerModalEscapeHandler`、`onCloseRef`、`onMouseDown`、`e.target === e.currentTarget`、`window.addEventListener("keydown"` の直接記述禁止）を保つ。
  - `BoneDeformEvalStudioModal.tsx` の既存テスト契約（`ux-v21-polish-630.test.ts`: `onCloseRef`、`registerModalEscapeHandler` の `[open]` 依存、`backdropMouseDownRef`、`e.button === 0 && e.target === e.currentTarget`、`<10px` 文字・`disabled:opacity-*`・`opacity-80|85` 禁止）を保つ。
  - `LiquifyPanel.tsx` の既存テスト契約（`ux-v25-polish-649.test.ts`: `liquify-warp-pad` 無効時の `border-[var(--select-border-disabled)]` 維持）を保つ。
  - `SpeedRampPanel.tsx` の既存テスト契約（`ux-v22-polish-635.test.ts`: `disabled:opacity-100` 等）および `CutReviewComparePanel.tsx` の既存テスト契約（`ux-v21-polish-630.test.ts`: `<10px` 文字・`disabled:opacity-*` 禁止）を保つ。

## 共通の直接操作・入力安全契約

- 主ボタン・同時操作保護：
  - ドラッグ・クリック指定の開始は `button === 0` の主操作のみ受け付け、右クリック・中クリック・補助ボタンは無視する。
  - 既に別 `pointerId` でドラッグ進行中のとき、2 本目の `pointerdown` は進行中セッションを上書きせず無視する。
  - `pointermove` / `pointerup` / `pointercancel` / `lostpointercapture` は開始時の `pointerId` と一致するイベントのみ処理する。
- 捕捉失敗耐性と再入安全：
  - `setPointerCapture` / `hasPointerCapture` / `releasePointerCapture` は存在確認および `try/catch` で保護し、捕捉が失敗・未対応の環境でも `window` 側の `pointermove` / `pointerup` / `pointercancel` / `blur` で追従と復旧を完了する。
  - 終了・中断時は **必ず先に進行中セッションの参照・ドラフト状態を消去** し、その後に `releasePointerCapture` を呼ぶことで、再入 `lostpointercapture` による二重確定や誤復元を防ぐ。
- キャンセル・復元・クリーンアップ：
  - ドラッグ中の `Escape`（日本語変換中を除く）、`pointercancel`、`lostpointercapture`、`window blur`、コンポーネント破棄、および操作対象無効化／切替時には、開始前の値へ復元して確定コールバックやストア書き込みを 0 回とする。
  - モーダル（`DepthCameraStudioModal` / `TrackMatteStudioModal` / `BoneDeformEvalStudioModal`）内でスライダーをドラッグ中の `Escape` は capture 段階で先受けして伝播を止め（実装は `src/app/studioCanvasPointerGuards.ts` に閉じ込め、モーダル本体には `window.addEventListener("keydown"` を直接置かない）、**モーダル自体は閉じず** スライダードラッグだけを取り消して開始前の値へ戻す。非ドラッグ時の `Escape` は従来どおりモーダルを閉じる。
- 同期参照・単一コミット・無変更スキップ：
  - ドラッグ中はローカル仮表示状態と同期参照（`ref`）だけを更新し、再描画前の高速な `pointermove` → `pointerup` でも最終位置を欠落なく確定する。
  - ドラッグ完了時に開始値から変化がある場合だけ 1 回確定する。押しただけ・元位置へ戻して離した場合・キャンセル時は 0 回とする。
  - ドラッグ開始を伴わない `<input type="range">` の `onChange`（キーボード操作や自動入力）は従来どおり即座に反映し、値が変わらない場合は更新しない。
- 日本語変換中キー保護：
  - `isComposing`、`nativeEvent.isComposing`、および `keyCode === 229`（`nativeEvent.keyCode === 229` を含む）のいずれかが真の間は、Enter / Escape / 矢印 / Delete / Backspace のショートカット確定・送信・削除・取消を実行しない。

## シナリオ 1：速度カーブ（SpeedRampPanel + clipSpeedRampStore）の点ドラッグ・同期確定・無変更保護・日本語入力保護

- 通常の入口：
  - タイムラインインスペクタのスピードランプパネルで、速度点をドラッグ移動またはキーボード微調整し、別操作でグラフ背景をクリックしてシークする。
- 経過：
  1. 速度点に対して右クリック（`button: 2`）や中クリック（`button: 1`）を行う。
  2. 速度点 A を左クリックでドラッグ開始した状態で、別ポインター（別 `pointerId`）から速度点 B の押下・移動・解放、およびグラフ背景のクリックシークを行う。
  3. 速度点 A を複数の座標へ連続ドラッグし、React 再描画を挟まない同一ティックで最後の `pointermove` 直後に `pointerup` する。
  4. 速度点 A を別の座標へドラッグした後、元の `(sourceTimeMs, speed)` へ戻して `pointerup` する。または動かさずクリックして離す。
  5. 速度点 A をドラッグ途中で `Escape` / `pointercancel` / `lostpointercapture` / `window blur` を発生させる。
  6. 速度点 A をドラッグ途中で `disabled` が `true` になる（`<section>` に `pointer-events-none` が付く）、または `clipId` が切り替わる。
  7. `setPointerCapture` が例外を投げる環境でドラッグし、グラフ外で `window` 側の `pointermove` → `pointerup` を行う。
  8. 速度点にフォーカスして日本語変換中（`isComposing: true` または `keyCode: 229`）に矢印キー・`Delete`・`Backspace` を押す。
  9. 適用済み状態（`applied: true`）のクリップに対して、同一の `SpeedRampConfig` と同一の `baseSourceDurationMs` で `clipSpeedRampActions.setClipConfig` を呼ぶ。また、`toggleReverse` / `setInterpolation` / 未登録クリップへの既定値 `setClipConfig` の同値呼び出し、および `recordApplied` の同値呼び出しを行う。
- 期待する観測結果：
  - 右クリック・中クリック・別 `pointerId` はドラッグを開始・上書き・終了せず、ドラッグ中の別ポインター背景クリックも `onSeekOffsetMs` を呼ばない。
  - 連続ドラッグ中の `onChange` は **0 回**、完了時に最新座標（同一ティック最終 `pointermove` の値）で **1 回だけ** 呼ばれる。
  - 無移動クリックおよび元位置戻し解放では `onChange` が **0 回**。
  - ドラッグ途中の中断（`Escape`・`pointercancel`・`lostpointercapture`・`window blur`・`disabled` 化・`clipId` 切替）で仮表示が消えて元位置へ戻り、`onChange` は **0 回**。
  - `setPointerCapture` 例外時もクラッシュせず `window` 追従で確定または中断復旧できる。
  - 日本語変換中のキー入力では速度点の移動・削除が実行されない。
  - ストア側で同値・同尺の `setClipConfig` や同値の `setInterpolation` / `recordApplied`、未登録クリップへの既定値 `setClipConfig` では `applied: true` を維持し、不要な履歴追加・通知を出さない。
  - 通常のキーボード操作（非変換中）・プリセット切替・リセット・適用・コピー／貼付は維持される。

## シナリオ 2：多層カメラスタジオ（DepthCameraStudioModal + depthCameraStore）の背景誤閉じ防止・スライダー集約確定・副次プロパティ保護・再生停止

- 通常の入口：
  - タイムライン画面から多層カメラ・ピントスタジオモーダルを開き、背景クリック閉じ・各調整スライダー（奥行き距離・拡大倍率・左右オフセット・カメラ X/Y/Z・画角・ピント距離・ピント幅・ボケの強さ）・再生スクラバー・再生ボタンを操作する。
- 対象方針の明示：
  - 再生スクラバー（`depth-modal-playhead-slider`）はリアルタイム再生位置確認用（Undo/IPC 対象外）のため、本シナリオでは即時スクラブ挙動のまま維持し、Undo/IPC を伴う調整スライダー群（奥行き距離・拡大倍率・左右オフセット・カメラ X/Y/Z・画角・ピント距離・ピント幅・ボケの強さ）をドラフト集約・中断復元対象とする。
- 経過：
  1. 背景オーバーレイを右クリックする。またはモーダル内部で左押下し背景上へドラッグして左解放する。あるいは背景で左押下後に `window blur` / `pointercancel` が起きてから解放する。
  2. 調整スライダー（例：奥行き距離やカメラ横移動 X や画角）を左ドラッグして複数回 `onChange` を起こし、完了時に `pointerup` する。
  3. 別の調整スライダードラッグ中に、元の値へ戻して `pointerup` する。
  4. `enabled: false` の状態でカメラ X/Y/Z スライダーをドラッグして中断・元位置戻しする。また、`dofFocusMode: "follow_clip"`（または `"follow_target"`）の状態でピント距離スライダーをドラッグして中断・元位置戻しする。
  5. 調整スライダードラッグ中に `Escape` を押す（モーダルの `registerModalEscapeHandler` が有効な状態）、続けてドラッグ終了後に再度 `Escape` を押す。
  6. 調整スライダードラッグ中に `pointercancel` または `window blur` または対象クリップ／タブ切替を発生させる。
  7. ドラッグを伴わない `onChange`（キーボード操作や自動テストの直接値設定）を発生させる。
  8. `depthCameraStoreActions.updateCamera` / `setClipPlane` を現在の値と同一のパッチで呼ぶ。また、未登録クリップに対して `setClipPlane(clipId, null)` を呼ぶ。
  9. 再生ボタンで再生中（`playing === true`）にしてからモーダルを閉じ（ボタン／背景／`Escape`／親 `open: false` のいずれでも）、再び開く。
- 期待する観測結果：
  - 右クリックおよびモーダル内部押下→背景解放、`blur` / `pointercancel` 後の誤解放ではモーダルが閉じず、左主ボタンで背景押下かつ同ポインターで背景解放したときのみ閉じる。
  - 調整スライダードラッグ中はプレビューと数値表示が仮値で即時更新され、ストア更新・IPC 同期呼び出しは **0 回**。`pointerup` 時に変化があれば **1 回だけ** 確定される。
  - 元位置戻し解放・中断（`Escape`・`pointercancel`・`window blur`・タブ／選択クリップ切替）では開始前の値へ復元され、ストア更新・IPC 同期は **0 回**。
  - **副次プロパティ無断書換の防止**: `enabled: false` でのカメラ X/Y/Z ドラッグ中断・元位置戻し後も `enabled === false` が維持され、`dofFocusMode: "follow_clip"` でのピント距離ドラッグ中断・元位置戻し後も `dofFocusMode === "follow_clip"` が維持されること。
  - 調整スライダードラッグ中の `Escape` はモーダルを閉じず、非ドラッグ時の `Escape` でモーダルが閉じる。
  - ドラッグなしの `onChange` は即座に反映される。
  - 同値パッチでの `updateCamera` / `setClipPlane`、および未登録クリップへの `setClipPlane(clipId, null)` は通知および IPC 呼び出しを **0 回** に抑える。
  - モーダルを閉じたときに再生状態が停止し（`useEffect` で `open === false` 時に停止）、再オープン時に勝手に再生が始まらない。

## シナリオ 3：トラックマットスタジオ（TrackMatteStudioModal + trackMatteStore）の背景誤閉じ防止・フェザードラッグ集約・両モード検証・再生停止

- 通常の入口：
  - トラックマットスタジオモーダルを開き、背景クリック閉じ・縁のぼかし（フェザー）スライダー（見本モードおよび 2 クリップ以上の実クリップモード）・再生スクラバー・再生ボタンを操作する。
- 対象方針の明示：
  - 再生スクラバー（`track-matte-scrubber`）はリアルタイム再生位置確認用（Undo/IPC 対象外）のため即時スクラブ挙動のまま維持し、縁のぼかし（フェザー）スライダーをドラフト集約・中断復元対象とする。
- 経過：
  1. 背景オーバーレイを右クリックする。またはモーダル内部で左押下し背景上へドラッグして左解放する。あるいは背景で左押下後に `window blur` / `pointercancel` が起きてから解放する。
  2. 見本モード（映像 1 件以下）および実クリップモード（映像 2 件以上）の双方で、縁のぼかしスライダーをドラッグして複数回値を動かし、完了時に `pointerup` する。
  3. 別のドラッグで元位置へ戻して離す、または `Escape` / `pointercancel` / `window blur`、またはドラッグ中の `selectedFillEntry` / `isDemoMode` 切替で中断する。
  4. ドラッグを伴わない `onChange`（キーボード操作や自動テストの直接値設定）を発生させる。
  5. `trackMatteStoreActions.setClipTrackMatte` / `updateDemoSettings` を既存状態と同一の値で呼ぶ。また、未登録クリップに対して `setClipTrackMatte(clipId, null)` を呼ぶ。さらに `openStudioModal` / `closeStudioModal` / `selectFillClip` / `setPreviewViewMode` の同値呼び出しを確認する。
  6. 再生中にモーダルを閉じて（ボタン／背景／`Escape`／ストア閉鎖）開き直す。
- 期待する観測結果：
  - 右クリックおよびモーダル内押下→背景解放、`blur` / `pointercancel` 後の誤解放では閉じず、左主ボタンの背景押下→同ポインター背景解放時のみ閉じる（`ux-v19-polish-617.test.ts` の `onMouseDown`・`e.target === e.currentTarget`・`registerModalEscapeHandler`・`onCloseRef` 契約を維持し、本体へ `window.addEventListener("keydown"` を直接記述しない）。
  - 見本・実クリップの双方で、フェザースライダードラッグ中はプレビューと数値表示が仮値で即時更新され、ストア更新・IPC 同期は **0 回**。`pointerup` 時に変化があれば **1 回だけ** 確定される。
  - 元位置戻し・中断・対象／モード切替時は開始前の値へ復元され、書き込み **0 回**。ドラッグ中の `Escape` ではモーダルは閉じない。
  - ドラッグなしの `onChange` は即座に反映される。
  - 同値での `setClipTrackMatte` / `updateDemoSettings`（`lastError === null` 時）、未登録クリップへの `setClipTrackMatte(clipId, null)`、および各種同値 UI アクションは不要な通知・IPC 呼び出しを **0 回** に抑える。
  - モーダル閉鎖時に再生状態が停止し、再オープン時に勝手に再生しない。

## シナリオ 4：切り絵変形比較評価スタジオ（BoneDeformEvalStudioModal + boneDeformEvalStore + boneDeformEvalEngine）のスライダー集約・無変更保護・背景誤閉じ整理

- 通常の入口：
  - 切り絵ボーン・重み付きメッシュ変形比較評価スタジオを開き、スプリット位置・関節角度（肩／ひじ／手首）・場面別独立修正・衣装試調整・評価再利用回数スライダーと背景閉じを操作する。
- 経過：
  1. 背景押下追跡を `onPointerDown` / `onPointerUp` / `onPointerCancel`（`ux-v21-polish-630.test.ts` の `backdropMouseDownRef`・`e.button === 0 && e.target === e.currentTarget` 契約を維持）で管理したうえで、背景で左押下後に `window blur` が発生してからモーダル／背景上で左解放する、または別 `pointerId` が背景解放を行う。
  2. 関節角度スライダー・スプリットスライダー・場面独立修正スライダー・衣装試調整スライダー・再利用回数スライダーをドラッグして複数回動かし、完了時に `pointerup` する。
  3. 関節角度スライダー（`activeMotionPreset !== "custom"` 時）・場面独立修正スライダー（`independentlyModified === false` 時）・衣装試調整スライダー（`trialAdjusted === false` 時）・再利用回数スライダー（`simulationReuseCount === null` の実再利用連動時）をドラッグして元位置へ戻して離す、または `Escape` / `pointercancel` / `window blur` で中断する。
  4. `playingMotionLoop` 稼働中に関節角度スライダーをドラッグする場合でも、進行中のドラフト表示がタイマーの自動切替で破壊されず、中断時に操作前の角度へ復元できるよう保護する。
  5. `boneDeformEvalActions.setLiveAngles` / `setSplitPercent` / `setSimulationReuseCount` / `editScenePose` / `adjustCostumeTrial` を同値パッチで呼ぶ。
- 期待する観測結果：
  - `blur` や `pointercancel` で背景押下追跡が解除され、別ポインターや誤解放でモーダルが閉じない。
  - 各スライダードラッグ中はプレビュー（SVG・数値表示）がローカル仮値で更新され、ストア更新・`localStorage` 書き込み・通知・`lastNotice` 変更は **0 回**。`pointerup` 時に変化がある場合のみ **1 回だけ** 確定される。
  - 元位置戻し・中断時は開始前の値へ戻り、`localStorage` 書き込み・`lastNotice` 書き換えに加え、`activeMotionPreset: "custom"` / `independentlyModified: true` / `trialAdjusted: true` への誤切替、および `simulationReuseCount === null`（実再利用連動）の解除が発生しない。
  - ドラッグ中の `Escape` はモーダルを閉じず、スライダードラッグのみ取り消す。
  - エンジン層（`editSceneIndependently` / `adjustCostumeComparisonSlot`）およびストア層の同値パッチではフラグ書換・`lastNotice` 書換・`localStorage` 書き込み・状態通知が **0 回** に抑えられる。

## シナリオ 5：ゆがみ補正パッド（LiquifyPanel）の単一ストローク確定・中断復元・捕捉継続・全体強度スライダー保護

- 通常の入口：
  - 写真インスペクタのゆがみ補正パネルを開き、直接ドラッグ変形パッドで押し出し・膨張・収縮・渦巻き・復元をドラッグ／クリックし、全体強度スライダーを調整する。
- 経過：
  1. パッド上で右クリック・中クリックを行う。
  2. パッド上で左ドラッグ開始後、別 `pointerId` の `pointerdown` / `pointermove` / `pointerup` を送る。
  3. 押し出しモードまたは膨張モードで左ドラッグしながら複数ステップ移動し、パッド外（`pointerleave`）を通って `pointerup` する。
  4. 押し出しモードで最小移動量未満のままクリックして離す。
  5. 非押し出しモード（膨張・収縮・渦巻き・復元）で移動なしの単発クリックを行い、確定前の `pointerdown` 後に `Escape` / `pointercancel` / `window blur` で中断する場合と、そのまま `pointerup` する場合をそれぞれ試す。
  6. 複数ステップドラッグした途中で `Escape` / `pointercancel` / `lostpointercapture` / `window blur` / `disabled` 切替を発生させる。
  7. ドラッグ中に親から再描画（同一または別 `config`）が起きても、`latestConfigRef` が進行中ドラフトを上書きせず、`warpedPreviewRgba` と変形格子（`meshPaths`）がドラフト構成を参照し続けることを確認する。
  8. 全体強度スライダーをドラッグし、確定・元位置戻し・中断を行う。
- 期待する観測結果：
  - 右クリック・中クリック・別 `pointerId` は変形を一切開始・追加・終了させない。
  - ドラッグ中はローカル下書き構成でキャンバスと変形格子のみ更新し、親 `onChange` は **0 回**。`pointerup` 時に追加ストロークがあればまとめて **1 回だけ** 確定する（1 ストローク群が 1 回の履歴単位として扱われる）。
  - 非押し出しモードの単発クリックも `pointerdown` では親 `onChange` を呼ばず下書きに溜め、`pointerup` で **1 回だけ** 確定し、`pointerup` 前の中断では **0 回** で破棄される。
  - ドラッグ中にパッド領域外（`pointerleave`）へ出ても、捕捉中または `window` 追従中はドラッグが途切れない。
  - 押し出しモードの無移動クリック（追加ストローク 0 件）や、途中中断（`Escape`・`pointercancel`・`lostpointercapture`・`window blur`・無効化）では下書きが破棄されて開始前の構成へ復元され、親 `onChange` は **0 回**。
  - 全体強度スライダーもドラッグ中 0 回・完了時 1 回・無変更／元位置戻し／中断時 0 回。
  - 既存の「1手戻す」「リセット」「端を固定」「プリセット」「有効切替」および無効時枠線契約はすべて維持される。

## シナリオ 6：色合わせ・分割比較ワイプ（ColorMatchWipePanel）の主操作限定・ワイプドラフト集約・スポイト Esc/blur/disabled 解除

- 通常の入口：
  - 写真インスペクタまたはカラー画面の色合わせ・比較パネルを開き、分割比較ワイプの境界ドラッグとスポイトによる白点取得を行う。
- 対象方針の明示：
  - パネル内の `PrecisionSlider` 3 箇所（ワイプ位置・WB 強度・カラーマッチ強度）は共通部品のため別 Issue 切り出し対象とし、本シナリオは直接操作ステージ（分割比較ワイプ境界ドラッグおよびスポイト取得）を検証対象とする。
- 経過：
  1. ワイプステージ上で右クリック・中クリックを行う（通常時およびスポイト待機時の両方）。
  2. スポイト待機状態で `Escape`（非変換中）、`Escape`（日本語変換中）、`window blur`、`disabled` 化をそれぞれ発生させる。
  3. 左ドラッグでワイプ境界を複数座標へ連続移動し、同一ティックの最終 `pointermove` 直後に `pointerup` する。プレビューキャンバス描画（`previewCanvasRef`）も境界線と同じローカル仮位置を参照することを確認する。
  4. ワイプ境界をドラッグして開始位置へ戻して離す、または無移動クリックで離す（`wipeEnabled: false` 時を含む）。
  5. ワイプ境界をドラッグ途中で `Escape` / `pointercancel` / `lostpointercapture` / `window blur` / `disabled` 切替を発生させる。
  6. ワイプ進行中に別 `pointerId` の操作を送る。
- 期待する観測結果：
  - 右クリック・中クリックはスポイト白点取得もワイプドラッグも開始しない。
  - スポイト待機中の非変換中 `Escape`・`window blur`・`disabled` 化で待機状態が安全に解除される。日本語変換中の `Escape` では待機状態を解除しない。
  - ワイプドラッグ中はローカル仮位置だけでプレビューキャンバス描画と境界線・数値表示を更新し、親 `onChange` は **0 回**。`pointerup` 時に最新位置で **1 回だけ** 確定する。
  - 開始位置へ戻して離した場合・無移動・中断時は開始前のワイプ位置と有効状態へ復元され、親 `onChange` は **0 回**（`wipeEnabled: false` だった状態も無断で `true` にならない）。
  - 別 `pointerId` のイベントは進行中のワイプドラッグへ干渉しない。

## シナリオ 7：絵コンテ版比較・修正指示（CutReviewComparePanel）の 3 モード図形ドラッグ保護・中断復元・日本語入力変換保護

- 通常の入口：
  - 絵コンテワークスペースの版比較・修正指示パネル（`side-by-side`／`split`／`flip` の 3 モードすべて）で、囲み枠・矢印のドラッグ指定、ピンの指定、スプリット位置調整、修正指示の新規登録・インライン編集・返信を行う。
- 経過：
  1. `side-by-side` / `split` / `flip` の 3 モードすべての比較画像ステージ上で右クリック・中クリックを行う。
  2. 3 モードそれぞれで囲み枠・矢印ツールを左ドラッグ開始し、別 `pointerId` の操作を送ったあと、ステージ外へ移動してから `pointerup` する。
  3. 囲み枠・矢印をドラッグ開始したあと（ピン・対象版・コマ番号・図形が変化した状態）、`Escape` / `pointercancel` / `lostpointercapture` / `window blur`、またはカット切替・比較モード切替・比較版切替（`leftVersionId` / `rightVersionId` / `versions` 変更）を発生させる。
  4. 修正指示の新規登録欄・インライン編集欄・返信欄で日本語変換中（`isComposing: true` または `keyCode: 229`）に `Enter` や `Escape` を押す。
  5. 変換完了後（非変換中）に `Enter` で登録・保存・送信、編集欄の `Escape`（`stopPropagation()` で親への不要な伝播を防ぐ）で編集終了する。
  6. スプリット比較の分割位置スライダーをドラッグ中に `Escape` / `pointercancel` / `window blur` で中断する。
- 期待する観測結果：
  - 3 モードすべてで、右クリック・中クリック・別 `pointerId` ではピン移動・対象版変更・コマ変更・図形ドラッグが一切発生しない。
  - `setPointerCapture`（例外安全＋`window` 追従）により 3 モードすべてでステージ外へドラッグしても囲み枠・矢印の指定が途切れず、同期参照で最新座標のまま確定される。
  - 途中中断・`Escape`・カット切替・モード切替・比較版切替時には、開始前のピン位置・図形・対象版・コマ番号へ完全に復元される。
  - 新規登録・インライン編集・返信のすべてで、日本語変換中の `Enter` / `Escape` は登録・保存・送信・編集終了を実行せず、変換完了後の通常キー操作のみが意図どおり実行される。
  - スプリット位置スライダーのドラッグ中断で開始前の分割位置へ復元される。

## 検証方法と実画面確認

- 実装前に上記シナリオの振る舞いを直接検証する `src/scenarios/studio-canvas-manip-qa-692.test.ts` を追加し、修正前に期待した理由で失敗すること、修正後にすべて成功することを確認する。
- `python3 scripts/arch-check.py`、`pnpm typecheck`、`pnpm lint`、関連 `vitest` スイート、および `pnpm build` を実行する（Rust / cargo / tauri のビルド・テストは実行しない）。
- 実装後は独立レビュー担当による全差分の確認を受け、Blocking 指摘をすべて解消する。
- 実ブラウザ（Chromium ヘッドレス、`1920x1080`・`1366x768`・`390x844`、ダーク／ライト両テーマ）でコンソールエラー・ページエラー・横はみ出し 0px を確認し、実ドラッグ → `Escape` 取消での表示＆内部状態復元を含む主要操作の前後を赤枠・吹き出し付き画像として PR へ添付する。
