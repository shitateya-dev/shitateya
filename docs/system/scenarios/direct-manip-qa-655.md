# 画面上の直接操作・並べ替え・日本語入力・ショートカットの安全性改善シナリオ（Issue #655）

## 対象者と目的

映像・写真・絵コンテの制作者が、プログラムモニター上での直接変形・字幕位置調整、スプライングラフ上でのキーフレーム／ベジェハンドル調整、レイヤー・グループ・バリエーション・素材タグの日本語入力と並べ替え、絵コンテボードのカット並べ替え、写真キャンバスの変形・切り抜きドラッグ、およびグローバル／ワークスペース別ショートカットを使って作業する場面を扱う。

目的は、プロ向け制作ソフト（Photoshop / DaVinci Resolve 等）と同じ感覚で、1 回のドラッグ操作が 1 回の確定更新（オーバーレイ／グラフ層の単一コミット）にまとまり、操作の中断・フォーカス喪失・`Escape` 取り消しで途中状態が残らず、日本語変換確定の `Enter` や `keyCode === 229`・モーダル表示中・別作業モード中に操作が誤爆せず、画面案内のとおりに並べ替え・ドロップ表示が機能する状態を実現することである。

## ボーイスカウト整理の判断

- 結論：**局所対応のみ（先行する構造整理 PR の切り出しは不要）**
- 根拠：対象は既存 10 ファイル内の操作ハンドラおよび判定ガードに閉じており、既存の `src/app/useStudioShortcuts.ts` に小さな日本語変換中判定 `isImeComposingKeyEvent`（ネイティブ `KeyboardEvent` と React `SyntheticEvent` の双方の `isComposing` / `keyCode === 229` を検査）を 1 つ追加して各所から共用する程度である。ファイル分割・層移動・公開契約変更を伴わず、並行してオープン中の PR #648・#650・#654 の変更対象ファイル、`crates/`、`src-tauri/`、`packaging/` には一切触れない。
- スコープ外として明示する隣接項目：
  - `ProgramMonitor.tsx` の `handleCommitClipTransform` がキーフレーム有効プロパティごとに `upsertClipKeyframe` を複数呼ぶバックエンド単位のトランザクション統合（本 PR はオーバーレイ層での単一コミット確定に限定）。
  - `PhotoViewport.tsx` の `onEscapePerspective` / `onPenCutoutKeyDown` / `onOnionSkinKeyDown` の再設計。

## 対象 10 ファイル

1. `src/app/useStudioShortcuts.ts`
2. `src/features/timeline/MonitorTransformOverlay.tsx`
3. `src/features/timeline/KeyframeGraphEditor.tsx`
4. `src/features/timeline/ProgramMonitor.tsx`
5. `src/features/timeline/MediaPool.tsx`
6. `src/features/layers/LayersPanel.tsx`
7. `src/features/layers/LayerCompsPanel.tsx`
8. `src/features/storyboard/StoryboardCutStrip.tsx`
9. `src/features/photo/PhotoToolBar.tsx`
10. `src/features/photo/PhotoViewport.tsx`

## シナリオ 1：プログラムモニターの直接ドラッグをオーバーレイ層で 1 回の確定にまとめ、Escape 取り消しと破棄時解除を行う

- 通常の入口：
  - タイムラインワークスペースのプログラムモニターで、選択中のクリップまたは表示中の字幕をドラッグして移動・拡大縮小・回転する。
- 経過：
  1. クリップ本体・四隅ハンドル・回転ハンドル、または字幕ハンドルを押し下げ、複数の座標へ連続でドラッグしてから離す。
  2. 別のドラッグを開始して座標を動かした途中で `Escape` を押す（背後に `useStudioShortcuts` の capture `keydown` が登録された状態を含む）。
  3. ドラッグ途中で `pointerId` が一致する `pointercancel` が発生する、別 `pointerId` の `pointercancel` が発生する、連続でドラッグ開始する、`enabled` が `false` になる、`selectedClip` が消える、またはコンポーネントがアンマウントされる状況を再現する。
- 期待する観測結果：
  - ドラッグ中の各移動では `onPreviewClipTransform` / `onPreviewSubtitleCue` のライブプレビューのみ更新され、`liveCommitIntervalMs` 未指定時の既定挙動として **ドラッグ中の `onCommitClipTransform` / `onCommitSubtitleCue` は 0 回**、`endDrag()`（離した時点）で **1 回だけ** 呼ばれること（本 PR のスコープはオーバーレイ層の確定回数統合とする）。
  - `liveCommitIntervalMs` を明示指定した場合の互換性は維持する（既存シナリオ `monitor-direct-transform-376.test.ts` が引き続き通ること）。
  - アクティブなドラッグ中の `Escape`（または `cancelDrag()`）は capture フェーズで先受けし、`preventDefault()` かつ `stopImmediatePropagation()` で背後ハンドラへの伝播を止めたうえで、ライブプレビューを `null` に戻し、セッションを終了し、確定コールバックを **0 回** にすること。ドラッグしていないときは capture `keydown` リスナーを登録せず、通常のモーダル閉鎖等と衝突しないこと。
  - アクティブなドラッグの `pointerId` と一致する `pointercancel` では確定せずキャンセルし（不一致の `pointercancel` は無視）、連続ドラッグ開始時は既存リスナーを先に解除して重複登録しないこと。
  - アンマウント時、および `enabled === false`・対象 `selectedClip` 消失時には、登録済みの `pointermove` / `pointerup` / `pointercancel` / `keydown` リスナーを確実に解除し、進行中セッションもクリアすること。
- 維持すべき状態：
  - スナップ（Alt で解除）、回転 15° スナップ（Shift）、ダブルクリック中央リセット、ドラッグなしで離したときに確定しない不変条件を保つ。

## シナリオ 2：スプライングラフのドラッグ確定分離・stale 防止・中断／Escape 復元・プリセット名の日本語変換誤確定防止

- 通常の入口：
  - タイムラインのインスペクタでスプラインキーフレームグラフエディタを開き、キーフレームの菱形またはベジェ制御ハンドル（P1/P2）を操作する。
  - カスタム緩急プリセット名の入力欄に日本語で名前を入力する。
- 経過：
  1. キーフレームの菱形をドラッグし、同一 tick の高速 `pointermove` → `pointerup` で確定する。
  2. キーフレームの菱形をドラッグした途中で `pointercancel` または `Escape`（SVG 外へフォーカスが移った状態を含む）を受け取る。
  3. ベジェハンドル（P1/P2）を複数回 `pointermove` でドラッグしてカーブを変更し、`pointerup` で確定する。さらに別ドラッグ中に `Escape` または `pointercancel` を受け取る。
  4. `setPointerCapture` / `hasPointerCapture` / `releasePointerCapture` を持たない、または例外を投げる環境でドラッグを開始・終了する。
  5. カスタム緩急プリセット名入力欄で日本語変換中（`nativeEvent.isComposing: true` または `nativeEvent.keyCode === 229`）に `Enter` を押す。
  6. ドラッグ途中にコンポーネントがアンマウントされる。
- 期待する観測結果：
  - 高速な同一 tick の `move` → `up` でも ref 保持の最新ドラフト座標で確定し、無移動クリック時は `onUpdateKeyframe` を呼ばないこと。
  - **ベジェハンドルドラッグ中もローカル下書きのみ更新し、毎 `pointermove` で `onUpdateSegmentHandles` を呼ばないこと**（`pointerup` 時に **1 回だけ** 確定、変更なし・`Escape`・`pointercancel` 時は **0 回**）。
  - ドラッグ中は `window` に capture `keydown`（`Escape`）を登録し、終了・キャンセル・アンマウント時に必ず解除すること。SVG 外フォーカス中でも `Escape` で下書きが破棄され元の位置・ハンドルへ戻ること。
  - `pointercancel` 受信時にドラッグ状態が確実に解除され、以降のポインター移動でノードやハンドルが勝手に追従しないこと。
  - `setPointerCapture` / `hasPointerCapture` / `releasePointerCapture` の欠如・例外で操作が中断されないこと。
  - プリセット名入力欄で日本語変換中の `Enter` では `onSaveCustomPreset` が呼ばれず、変換完了後の通常 `Enter` でのみ保存されること。
- 維持すべき状態：
  - 通常のノードドラッグ確定、矢印キーによる微調整、数値入力によるハンドル調整、グラフクリックによるシークを保つ。

## シナリオ 3：レイヤー・グループ・バリエーション・素材タグの日本語入力とインライン変更の取り消し・二重確定防止

- 通常の入口：
  - 写真ワークスペースのレイヤーパネル（レイヤー名・グループ名）およびバリエーション（レイヤーカンプ）タブ（新規名入力・名前変更）。
  - タイムラインワークスペースのメディアプールのタグ入力欄（`media-tags-input`）。
- 経過：
  1. 各入力欄で React `SyntheticEvent` の `nativeEvent.isComposing: true` または `nativeEvent.keyCode === 229` の状態で `Enter` を押す。
  2. レイヤー名・グループ名・バリエーション名のインライン変更で文字を書き換えた後、`Escape` を押してキャンセルし、続けて `blur` イベントを発火させる。
  3. 同様に `Enter` で確定した直後にアンマウントに伴う `blur` が発火した状況を再現する。
- 期待する観測結果：
  - `isImeComposingKeyEvent` により `nativeEvent.isComposing` と `nativeEvent.keyCode === 229` のいずれでも確定処理・保存処理・タグ更新・入力欄の終了が発生しないこと。
  - `Escape` 取消直後の `blur` では変更途中の文字列が誤って確定・保存されないこと（元の名前を維持）。
  - `Enter` 確定直後の `blur` では同じ確定処理が二重実行されないこと。
  - 変換完了後の通常 `Enter` や、キャンセル／確定済みではない状態での `blur` では従来どおり確定されること。
- 維持すべき状態：
  - ロック中レイヤーの名前変更不可、空白のみの名前は変更せず閉じる既存仕様を保つ。

## シナリオ 4：日本語入力中・モーダル表示中・別作業モード中のショートカット誤爆を防ぐ

- 通常の入口：
  - `useStudioShortcuts`（共通ショートカット）、`PhotoToolBar`（写真ツール・レイヤー操作）、`PhotoViewport`（スペース長押しパン・ブラシサイズ `[`/`]`・選択解除・反転・切り抜き `Enter`/`Escape`）、`ProgramMonitor`（`J`/`K`/`L`/`I`/`O`/`Space`/`F9`/`F10`/マルチカム `1-4`）。
- 経過：
  1. 日本語 IME の WebKit / Tauri 互換イベント（`isComposing: false` かつ `keyCode: 229`）で単一キーや `Enter` / `Space` / `Backspace` / `Delete` / `Escape` を送る。
  2. 書き出しモーダル・ショートカット一覧・未保存確認などのブロッキングモーダルが開いている状態で、`Space` / `J` / `K` / `L` / `I` / `O` / `F9` / `F10` / `1-4` / `[` / `]` / `Cmd+D` / `Cmd+Shift+I` / 切り抜き `Enter` を送る。
  3. `Space` 長押しパンを開始したあとにモーダル表示やウィンドウ `blur`・`Space` の `keyup` が発生した状況を確認する。
  4. `studio.activeStudioMode` が `"audio"` / `"scene3d"` / `"storyboard"` / `"bible"` に切り替わっている状態で、`studio.workspace` が `"timeline"` または `"photo"` のままのときに各キーを送る（`ProgramMonitor` の `useEffect` の早期リターンと依存配列でも `activeStudioMode ?? workspace` を見る）。
- 期待する観測結果：
  - `isComposing: true` および `keyCode === 229` のいずれでもショートカットが一切発火しないこと。
  - ブロッキングモーダル表示中は背後の再生・シャトル・3 点挿入・ツール切替・レイヤー削除・スペースパン開始・ブラシサイズ変更・選択解除・切り抜き確定が一切発火しないこと。
  - **モーダル表示中であっても、すでに開始済みの `Space` 一時パンの `keyup` / `blur` による解除はブロックしないこと。**
  - `activeStudioMode` が別モード（`audio` / `scene3d` / `storyboard` / `bible`）の間は、裏のタイムライン／写真ショートカットが一切発火しないこと。
- 維持すべき状態：
  - 編集対象外かつモーダルなし・IME 非変換中・該当ワークスペース表示中の通常ショートカット動作はすべて従来どおり機能する。

## シナリオ 5：絵コンテボードの左右キー並べ替え・ドラッグ表示安定化・レイヤーグループのドロップ強調解除

- 通常の入口：
  - 絵コンテワークスペース下部の絵コンテボード（`StoryboardCutStrip`）。
  - 写真ワークスペースのレイヤーパネル（`LayersPanel`）のグループ行。
- 経過：
  1. 絵コンテのカットカード自体（`e.target === e.currentTarget`）にフォーカスを当て、`ArrowLeft` および `ArrowRight` を押す。先頭カードでの `ArrowLeft`、末尾カードでの `ArrowRight`、日本語変換中、カード内部ボタンにフォーカスがある状態での `ArrowLeft` / `ArrowRight` / `Enter` / `Space` も試す。
  2. 絵コンテのカットカードをドラッグ中に、別のカットカードの子要素へ移動する形で `dragleave`（`relatedTarget` が同一カード配下）を発生させる。続けてカード外へ出た `dragleave` も発生させる。
  3. `"2abc"`・`""`・`"-1"`・`String(cuts.length)`・`"NaN"` などの不正・範囲外の `text/plain` データでドロップを試みる。
  4. レイヤーパネルでレイヤーをグループ行の上へドラッグした後、グループ行内の子要素へ `dragleave` した場合、**同じ `<ul>` 内の別レイヤー行（兄弟）へ `dragleave` した場合**、および**別レイヤー行上へ `dragover` / `drop` した場合**を試す。
- 期待する観測結果：
  - カットカード自身にフォーカス時の `ArrowLeft` / `ArrowRight` は `preventDefault()` したうえで `onMoveCut(cutId, -1 / 1)` を呼ぶこと（先頭の前移動・末尾の後ろ移動は無操作）。日本語変換中やカード内子要素フォーカス時は `ArrowLeft` / `ArrowRight` / `Enter` / `Space` のいずれも誤発火しないこと。
  - カード内部の子要素へ移る `dragleave` では強調表示が消えず、カード外へ出たときにのみ強調表示が消えること。
  - `text/plain` の `from` は `/^\d+$/` の厳密整数かつ `0 <= from < cuts.length` のみ受理し、`"2abc"` や `""` や負数・上限超では `onReorderCut` を呼ばないこと。
  - レイヤーグループの強調表示（`dropTargetGroupId`）は、グループ行内部の子要素移動では消えず、**同じ `<ul>` 内の別行への `dragleave` および別レイヤー行上の `dragover` / `drop` 時に確実に消えること。**

## シナリオ 6：写真キャンバスの変形・切り抜きドラッグでフォーカス喪失時に復元解除し、切り抜きドラッグ中を Escape で先受け復元する

- 通常の入口：
  - 写真キャンバスの選択ツールでレイヤーを移動・リサイズ・回転ドラッグする。
  - クロップツールで切り抜き枠の本体またはハンドルをドラッグする。
- 経過：
  1. レイヤーの移動／リサイズ／回転ドラッグ中にウィンドウの `blur` が発生する。
  2. クロップ枠ドラッグ中に 1 回目の `Escape` を押し、ドラッグ終了後に 2 回目の `Escape` を押す。
  3. クロップ枠ドラッグ中にウィンドウの `blur` が発生する。
- 期待する観測結果：
  - レイヤー変形ドラッグ中の `blur` ではリスナーと下書き状態（HUD・ガイド線）が解除され、未確定状態のまま誤確定せず `startTransform` へ復元されること。
  - クロップ枠ドラッグ中の `Escape` は **capture フェーズで先受け**（既存の bubble フェーズ `cancelCrop()` より先に実行）し、`preventDefault()` + `stopImmediatePropagation()` によって **1 回目の `Escape` では `startBox` へ復元してドラッグのみ終了しクロップモードは継続する**こと。**2 回目の `Escape` で初めてクロップモードを終了する**こと。
  - クロップ枠ドラッグ中の `blur` ではリスナーを確実に解除し、途中枠を確定せず **`startBox` へ復元する**こと（変形ドラッグと一貫した中断挙動）。

## 検証方針

- 実装前に上記シナリオの回帰テストを Vitest（`src/scenarios/direct-manip-qa-655.test.ts`）に作成し、修正前 FAIL → 修正後 PASS を確認する。
- `dist/assets/*.css` の存在に依存しない単体完結テストとする（CI 実行順準拠）。
- 以下の全自動検査を通す：`python3 scripts/arch-check.py`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`。
- 実 Chromium（`1366×768` および `1920×1080`、コンソールエラー 0 件・ページエラー 0 件）で対象画面の実際の操作と変更前後キャプチャを確認し、赤枠・日本語吹き出し付き画像を PR 本文へ添付する。
- 事前レビュー（`gemini-helium-high`）および実装後の独立レビュー（`gemini-4-neon-high`）を実施し、指摘事項をすべて解消してから Ready for review にする。
