# タイムライン・音声・色調整・立体編集の直接ドラッグ安全化と履歴保護シナリオ（Issue #676）

## 対象とする利用者と目的

動画・音声・色味・立体演出を仕上げる制作者が、編集画面上の素材・トリム端・フェードハンドル・字幕・調整クリップ・キーフレーム・時間ルーラー・音量フェーダー・パンダイヤル・6 バンド EQ グラフ・カラーホイール・トーンカーブ・3D ギズモおよびカメラを直接ドラッグして微調整する際、次の状態を一貫して保てるようにする。

1. **途中取消（Escape）で操作前の状態へ戻る**こと（ドラッグが無いときの `Escape` は `preventDefault()` / `stopPropagation()` せず、モーダル閉鎖等を妨げない）。
2. **操作中断（`pointercancel` / `lostpointercapture` / `window blur` / 異なる `pointerId` / アンマウント）でドラッグ状態が残留せず、操作前の状態へ戻る**こと。
3. **通常完了時の `releasePointerCapture` → `lostpointercapture` 再入で誤キャンセルされない**こと、および**中断再入時に復元が 1 回だけ実行される**こと。
4. **1 回の完了ドラッグは Undo 履歴・永続化コミット 1 件、無変更（元位置戻し含む）または中断したドラッグは Undo 履歴・永続化コミット・親側副作用（ノードバイパス解除 / デバウンス保存 / オーバーライド書き込み）0 件、かつ Redo スタック保持**であること。
5. **日本語 IME 変換中（`isComposing` / `nativeEvent.isComposing` / `keyCode === 229`）は各画面のキーボードショートカットが誤作動せず、`preventDefault()` も呼ばない**こと。また非変換中の通常ショートカット・ドラッグ中 `Escape`・矢印キー操作は誤遮断しないこと。

## 初期調査・ボーイスカウト整理

- 判定：**局所対応（構造分割の別 Issue 切り出しなし）**。
- 根拠：変更は既存の直接操作ハンドラ、既存 `scene3dStore` の履歴トランザクション取消 API、各画面のキーボードガード、および複数機能で共通利用する小さな保護モジュール（`src/app/pointerImeGuards.ts`）に閉じる。進行中 PR（#656 / #664 / #665 / #666 等）の対象ファイル、Rust エンジン、`packaging/` には触れない。
- 補足：PR #656 が `src/app/useStudioShortcuts.ts` に `isImeComposingKeyEvent` を追加済みのため、今回の非重複制約上は `src/app/pointerImeGuards.ts` に配置し、PR #656 統合後に片方へ一本化する前提とする。

## シナリオ一覧

### シナリオ 1: タイムライン上のドラッグ・トリム・フェード・字幕・ルーラー操作の安全な中断と Escape 復元

- **登場人物・状況**: 制作者がタイムライン上でクリップ移動、左右トリム、ロール/スリップ/スライド/リップル編集、複数クリップ一括移動、調整クリップ移動、字幕移動・トリム、キーフレーム移動、音声フェードイン/アウト調整、時間ルーラースクラブを行う。
- **操作の流れ**:
  1. クリップ・ハンドル・ルーラーのいずれかを左ボタンで掴み、移動させる（フェード調整中は波形上のフェード表示がローカルプレビューでリアルタイム追従する）。
  2. 別のポインター（別 `pointerId`）からのイベントは無視され、現在のドラッグが壊れない。
  3. 確定前に `Escape` キー、`pointercancel`、`lostpointercapture`、ウィンドウ `blur`、またはコンポーネントのアンマウントが発生する。
  4. 音声フェードは **ドラッグ前に `clipFades[clipId]` オーバーライドが存在しなかった場合** と **既にオーバーライドが存在した場合** の両方を試す。
  5. 通常完了（`pointerup` + 状態クリア後の `releasePointerCapture` → 直後に `lostpointercapture` 発火）と、無変更／元位置戻し完了も試す。
- **期待する観測結果**:
  - 中断・`Escape` 時はドラッグ状態（`dragState`・`scrubbingRef`・`pointerCapturedRef`・ルーラースナップガイド・`activePointerId`）が先にクリアされたうえでキャプチャが安全解放されるため、直後の `lostpointercapture` 再入で二重復元が起きず、以降の移動で勝手に位置や再生ヘッドが変わらない。
  - 通常完了直後の `lostpointercapture` 再入で確定操作がキャンセルされない。
  - 音声フェードイン/アウトの中断・`Escape` 時は、ドラッグ前にオーバーライドが無かった場合は `clearClipAudioFadeOverride` 相当で削除、存在した場合は開始前のオーバーライド値へ正確に復元され、`persistClipAudioMix` は呼ばれない。無変更完了時も不要な `setClipAudioFade` や `persistClipAudioMix` を書き込まない。
  - `Escape` はドラッグ中のみ capture フェーズで処理し、`preventDefault()`・`stopPropagation()` で背後のツール終了・モーダル終了を同時に起こさない（ドラッグが無いときは素通りさせる）。
  - `setPointerCapture` 非対応・例外発生環境でも全ドラッグ種別で `pointerCapturedRef` が実態と一致し、window フォールバック経由で正常終了・中断できる。
- **維持すべき状態**: 他トラックのクリップ、再生ヘッド（ルーラースクラブ中断後に勝手に飛ばない）、およびポインターキャプチャが残留しないこと。

### シナリオ 2: タイムライン内音量ミキサーのフェーダー安全化と無変更コミット抑止

- **登場人物・状況**: 制作者がタイムライン下部の音声ミキサーでトラック／マスターの縦フェーダーをドラッグして音量を調整する。
- **操作の流れ**:
  1. 音量 `-3.0 dB` のトラックフェーダーを掴み、`-12.0 dB` 付近まで動かす。
  2. 離す前に `Escape` キー、`pointercancel`、`lostpointercapture`、または `window blur` を起こす。
  3. 再度フェーダーを掴み、値を変えずに離す。
  4. 通常完了（`pointerup` → `releasePointerCapture` → `lostpointercapture` 再入）を行う。
- **期待する観測結果**:
  - 中断・`Escape` 時は開始前の値（`-3.0 dB`）へ 1 回だけ復元され、`onCommit` は呼ばれない。ドラッグ状態は解除され、以後のホバー移動で音量が変化しない。
  - 通常完了直後の `lostpointercapture` 再入でも確定値が取り消されず、`onCommit` は 1 回だけ呼ばれる。
  - 無変更完了時は `onCommit` が呼ばれない（0 コミット）。
  - 異なる `pointerId` の移動・解放イベントは無視される。

### シナリオ 3: Fairlight ミキサーコンソールのパンダイヤル・縦フェーダー復元

- **登場人物・状況**: 制作者が Fairlight ミキサーコンソールでトラック／バスのパンロータリーダイヤルや音量フェーダーをドラッグする。
- **操作の流れ**:
  1. パン `C (0)` または音量 `0.0 dB` の操作子を掴んで大きく動かす。
  2. 確定前に `Escape`、`pointercancel`、`lostpointercapture`、または `window blur` が発生する。
  3. 別の `pointerId` が途中介入しても操作が奪われない。
  4. 通常完了（`pointerup` + `lostpointercapture` 再入）を行う。
  5. 中断後の状態でダブルクリックして `0 / C` へリセットし、その後にポインターを移動させる。
- **期待する観測結果**:
  - 中断・`Escape` 時はドラッグ前の値（`startPan` / `startGainDb`）へ 1 回だけ復元され、状態クリア後にポインターキャプチャが安全解放される。
  - 通常完了直後の `lostpointercapture` 再入で値が巻き戻されない。
  - 異常終了後にホバー移動しても値が変わらず、中断後のダブルクリックリセットが正しく `0 / C` へ戻り、直後のポインター移動で崩れない。

### シナリオ 4: Fairlight 6 バンド EQ グラフドラッグの Undo 集約・親副作用遮断・中断復元

- **登場人物・状況**: 制作者が Fairlight DSP ラックの 6 バンド EQ グラフ上でバンド点をドラッグして周波数・ゲインを調整する。親（`App.tsx`）の `onChange` は `fairlightStudioActions.setAudioChain`、グローバル `historyStore.pushEntry`、`scheduleClipDspPersist` を同時に実行する前提で扱う。
- **操作の流れ**:
  1. ドラッグ中はローカル下書き状態で周波数応答曲線をリアルタイム描画し、親 `onChange` を呼ばない（`pointermove` 10 回）。
  2. 離して通常完了する（直後に `lostpointercapture` が再入しても安全）。
  3. 続けて別バンドを掴んで複数回移動した後、`Escape`、`pointercancel`、`lostpointercapture`、`window blur`、またはアンマウントで中断する。
  4. さらに別バンドを掴み、動かさず／元位置へ戻して離す。
- **期待する観測結果**:
  - 1 回の完了ドラッグでは `onChange`（`{ immediate: true }`）が **1 回だけ**呼ばれる。したがって `fairlightStudioStore` の Undo 履歴も、グローバル `historyStore` のエントリも、デバウンス永続化要求も 1 回にまとまり、順序逆転による 2 件化が起きない。
  - 通常完了直後の `lostpointercapture` 再入で確定値が取り消されない。
  - 中断・`Escape`・アンマウント時はローカル下書きを破棄するだけで開始前の EQ 表示へ戻り、`onChange` は **0 回**（`fairlightStudioStore` / `historyStore` 汚染なし、遅延デバウンス保存による復元値の上書きなし、Redo スタック保持）。
  - 無変更／元位置戻し完了時は `onChange` が **0 回**（Undo 履歴 0 件、Redo スタック保持）。
  - 異なる `pointerId` の移動・解放イベントは無視される。

### シナリオ 5: カラーホイール・トーンカーブの Undo 履歴保護・親副作用遮断・中断復元

- **登場人物・状況**: 制作者が色調整パネルで Lift/Gamma/Gain/Offset のカラーホイール、または Hue vs Hue 等のトーンカーブ制御点をドラッグする。親（`ColorWheelsPanel.tsx`）の `onChange` は `colorCurvesActions.setClipColorCurves` に加え、`hsl_qualifier` ノードのバイパス解除および `syncAdvancedColor` を呼ぶ前提で扱う。
- **操作の流れ**:
  1. **トーンカーブ（既存履歴保護・連続ドラッグ）**: 事前に 15 件以上の Undo 履歴（および Redo 履歴が検証できる状態）を作ったうえで制御点を掴み、60 回連続でポインターを移動させて離す。続けて 2 回目のドラッグも完了する。
  2. **トーンカーブ（空き領域クリック点追加→中断）**: カーブ上の空き領域をクリックして新点を追加した直後にドラッグし、`Escape`、`pointercancel`、`window blur`、またはアンマウントを起こす。
  3. **トーンカーブ（無変更／元位置戻し）**: 制御点を掴んで動かさず、または元の座標へ戻して離す。
  4. **トーンカーブ通常完了再入**: `pointerup` 直後に `lostpointercapture` が再入する。
  5. **カラーホイール**: ホイールをドラッグして色味を変えた後、`Escape`、`pointercancel`、`lostpointercapture`、または `window blur` を起こす。通常完了直後の `lostpointercapture` 再入も試す。
- **期待する観測結果**:
  - トーンカーブはドラッグ中をローカル下書き状態でリアルタイム描画し、`pointerup` 確定時（変更あり時）のみ親 `onChange` を **1 回だけ**呼ぶ。60 回移動しても Undo 履歴は **1 件だけ**増え、既存の 15 件以上の履歴は押し流されない。連続 2 回ドラッグで 2 件だけ増える。
  - 空き領域クリックで追加した新点も、確定前に `Escape` / 中断 / アンマウントすると**点ごと消えて開始前のカーブへ戻り**、親 `onChange` は **0 回**（`hsl_qualifier` ノードのバイパス解除・`syncAdvancedColor` も起きず、Undo 履歴 0 件・Redo スタック保持）。
  - 無変更／元位置戻し時は `onChange` **0 回**（Undo 履歴 0 件・Redo スタック保持）。
  - 通常完了直後の `lostpointercapture` 再入で確定値が巻き戻されない。
  - カラーホイールの中断・`Escape` 時は開始前の `{ x, y, luma }` ベクトルへ 1 回だけ復元され、状態クリア後にキャプチャ解放される。通常完了直後の `lostpointercapture` 再入でも確定値が保持される。

### シナリオ 6: 3D ビューポートのギズモ・カメラ操作の中断復元とトランザクション保護

- **登場人物・状況**: 制作者が 3D スタジオのビューポート上で移動/回転/拡縮ギズモをドラッグ、またはカメラをオービット/パン操作する。
- **操作の流れ**:
  1. ギズモハンドルを掴んでオブジェクトを移動させ、離す前に `Escape`、`pointercancel`、`lostpointercapture`、`window blur`、またはアンマウントを起こす。
  2. 続けて新しいギズモ操作を通常完了し（直後の `lostpointercapture` 再入を含む）、Undo を確認する。
  3. ギズモを掴んで動かさず、または開始位置へ戻して離す（Undo / Redo 履歴を確認）。
  4. カメラをオービットまたはパンで大きく動かした途中で `Escape`、`pointercancel`、`lostpointercapture`、`window blur` を起こす。
- **期待する観測結果**:
  - ギズモ中断・アンマウント時は `scene3dActions.cancelHistoryTransaction()` によりオブジェクトの `transform` 等が開始前へ復元され、`activeTransaction` が破棄・クローズされるため Undo 履歴は増えない（0 件・Redo 保持）。
  - 次の通常ギズモ操作は独立した 1 件の Undo として記録され、直後の `lostpointercapture` 再入でキャンセルされない。
  - ギズモの無変更／元位置戻し完了時は Undo 履歴が増えない（0 件・Redo 保持）。
  - カメラ中断時は開始前のカメラ視点（`yawDeg` / `pitchDeg` / `target` / `distance`）へ復元される。
  - 異なる `pointerId` の移動・解放イベントは無視される。

### シナリオ 7: 日本語 IME 変換中のショートカット誤作動防止（および通常操作の非誤遮断）

- **対象入口と範囲**:
  - タイムラインショートカット（`handleMultiTrackTimelineKeyDown`）
  - Fairlight ショートカット（`handleFairlightStudioKeyDown`）
  - 色調整の一括バイパス切替（`ColorWheelsPanel` の `Shift+D` — テストから直接検証できる純粋ハンドラ `handleColorWheelsKeyDown` へ切り出す）
  - 3D スタジオショートカット（`handleScene3DStudioKeyDown`）
  - 各スライダー・ダイヤル等の `onKeyDown`（`ArrowUp`/`ArrowDown`/`0`/`Home`/`End`）のうち、`Arrow` や `0` が日本語入力中に誤ってスライダーを動かさない対象については、`isImeComposingKeyEvent` でガードする（ドラッグ中 `Escape` は IME 変換中でないときに最優先で動作し、変換中の `Escape` は IME に譲る）。
- **操作の流れ**:
  - 上記各ハンドラに `isComposing: true`、`nativeEvent: { isComposing: true }`、または `keyCode: 229` を伴うキーイベントを送信する。
  - 対照として、非変換中（`isComposing: false` かつ `keyCode !== 229`）の通常ショートカット（例: タイムライン `m`、Fairlight `Ctrl+Z`、色調整 `Shift+D`、3D `r`）および非変換中のドラッグ中 `Escape` を送信する。
- **期待する観測結果**:
  - IME 変換中のイベントはすべて処理せず `false` を返し、**`preventDefault()` を呼ばない**（IME の変換候補選択・確定を妨げない）。
  - 非変換中の通常ショートカット・ドラッグ中 `Escape`・矢印キー操作は誤遮断されず期待どおり動作する。

## 検証計画

- **単体・状態ランタイム回帰テスト**: `src/scenarios/timeline-audio-color-3d-manip-qa-676.test.ts`（`vitest`）で、`scene3dStore` のトランザクション（確定で 1 件・無変更/元位置戻し/中断復元で 0 件・Redo 保持・アンマウント相当破棄）、`colorCurvesStore` の既存 15+ 件保護・Redo 保持、`pointerImeGuards` の全分岐（IME 判定・capture 安全取得/解放・`Escape` 素通り/捕捉・`blur` 解除）、`handleMultiTrackTimelineKeyDown` / `handleFairlightStudioKeyDown` / `handleColorWheelsKeyDown` / `handleScene3DStudioKeyDown` の IME 遮断（`preventDefault` 非呼び出し＋非変換中通常動作）、および各コンポーネントのキャンセル復元・再入安全・親 `onChange` 0 回（実装前は FAIL、実装後は PASS）を検証する。
- **実画面ブラウザ検証**: 実 Google Chrome で 3 サイズ（大画面デスクトップ `1920×1080`・ノート PC `1366×768`・スマホ幅 `390×844`、コンソールエラー・ページエラー 0 件）を対象に実画面を確認・操作し、変更前後スクリーンショットへ赤枠・日本語吹き出しを付けて PR に添付する。
