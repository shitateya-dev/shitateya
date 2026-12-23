# 利用者シナリオ: レイヤー一覧とシーン演出プリセットの入力安全性・排他制御・視認性保証（Issue #1011）

## 対象者・利用状況

制作者（写真・デザイン・動画編集担当者）が、写真編集画面のレイヤー一覧パネルで名称変更・並び替え・グループ管理・クリッピング・表示切替・不透明度／ブレンドモード調整・PSD 読込・コンテキストメニュー操作を行う場面、およびプリセット画面のシーン構成プリセットパネルでテンプレート検索・タイムライン区間のプリセット化・新規 N スロット構成の編集保存・削除・サンプル素材追加・素材割り当て・タイムライン展開・字幕トラック既定デザイン設定を行う場面を対象とする。Dark / Light 両テーマ、および 390×844（スマホ）・1280×720（ノート PC）・1920×1080（大画面）の各画面幅で、誤入力・誤確定・ドラッグ崩れ・二重実行・無言失敗・見づらさなく安心して構成を組めることを保証する。

### 対象 4 ファイル（厳密スコープ・Rust 変更ゼロ）

| 分類 | 対象ファイル |
| :--- | :--- |
| レイヤー一覧パネル | `src/features/layers/LayersPanel.tsx` |
| シーン構成プリセットパネル | `src/features/presets/SceneCompositionPresetsPanel.tsx` |
| 利用者シナリオ定義 | `docs/system/scenarios/layers-presets-qa-1011.md` |
| 実 DOM 検証テスト | `src/scenarios/layers-presets-qa-1011.test.ts` |

※ 共通ヘルパー（`src/app/useStudioShortcuts.ts` 等）・ストア本体（`scenePresetsStore.ts` 等）・`photoLayerCommands.ts`・他コンポーネント・Rust 側は変更しない。

### ボーイスカウト整理要否の確認結果

- **結論**: **局所対応（別 Issue 切り出し不要）**
- **根拠**: 発見された課題はいずれも対象 2 コンポーネント内部の入力検証・IME／Escape LIFO 整合・ドラッグ／非同期の排他とエラー通知・テーマトークン置換に閉じており、ファイル分割・層移動・公開契約変更・他ファイルへの波及は不要。

### 調査で確認された実不具合（`origin/main` = `f78fc2f0` 時点）

1. **`LayersPanel.tsx`**
   - **名称変更（レイヤー／グループ）の検証・同ティック同期・IME／連打・Escape LIFO 欠落**:
     - `commitInlineRename` / `commitInlineGroupRename` は空文字無視のみで、空白のみ・制御文字・長過ぎる名称（80 文字超）を拒否して警告表示する導線がない。
     - `draftName` / `draftGroupName` が React state 依存のみで、同ティック更新＋Enter 確定時の古い値読みリスクおよび `renameCommitLockRef` による多重確定防止がない。
     - `onKeyDown` に `event.repeat` 保護がなく、検索欄は `isImeComposingKeyEvent` / `event.repeat` を未確認。
     - 編集中・検索入力中・コンテキストメニュー表示中の Escape が `registerModalEscapeHandler`（LIFO スタック）に接続されておらず、上位モーダルとの優先順位が崩れる（コンテキストメニューが自前の `window.addEventListener("keydown")` を使用）。
   - **ドラッグ並び替え中断・ドロップ検証・切替時リセット不足**:
     - Escape / `pointercancel` / `blur` / ロック化 / 作品切替 / アンマウント時のドラッグ状態（`draggingLayerId` / `dropIndicator` / `dropTargetGroupId`）クリアが揃っていない。
     - `handleDropOnRow` と `handleDropOnGroupRow` が `dataTransfer` 経由の未存在 ID やロック中レイヤー ID を厳密検証しないまま処理へ進む。
     - `pendingStepMove` が `moveLayerOrder` reject 時・対象削除／ロック化時・作品切替時に残留する。
     - 作品切替・対象削除・ロック変更時に `editingLayerId` / `editingGroupId`・`draftName` / `draftGroupName`・`soloState`・`contextMenu`・通知が残留する。
   - **非同期排他・例外握りつぶし・React 19 `event.currentTarget`・無言失敗**:
     - `executeLayerBlendModeChange` が内部 `catch {}` で例外を握りつぶし、パネル側も `setBlendModeOverrides` を先に楽観更新しているため、`studio.updateLayer` 失敗時に無言失敗＋表示ズレになる。
     - `handleToggleSoloLayer`・`handleToggleGroupVisibility`・`handleComp*`・並び替え・複製・削除・追加・名称変更・表示切替・不透明度・PSD 読込（`importPsdViaDialog` / `importPsdFromFile`）の非同期失敗（Promise reject / 同期例外）が未捕捉で無言終了する。
     - `role="alert"`（失敗／警告）と `role="status"`（成功）の排他フィードバックバナーがパネル内に存在しない。
     - `handlePsdFileSelected` が `event.currentTarget` を同期確保しておらず、PSD 読込中・操作中の同ティック多重実行を抑止する ref ロックと `disabled`＋早期リターン、および `!project` 時のフッターボタン（調整・文字・図形・PSD）無効化が不足している。
   - **明暗テーマ・視認性違反**:
     - 固定色（`text-[#5bbad2]`, `text-[#e0a84f]`, `text-[#4b8df8]`, `text-[#ab87e3]`, `bg-[#e0a84f]`, `hover:text-[#e0a84f]`, `border-[#141518]`, `border-white/25`, `from-[#232b3a] to-[#141518]`）によりライトテーマでフォルダアイコン等のコントラストが著しく低下する。
     - 透過修飾子（`bg-[var(--bg-surface)]/80`, `/60`, `/85`, `border-l-[var(--accent-focus)]/45`, `border-[var(--accent-focus)]/55`）、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、不透明度領域の `opacity-50` が残存している。

2. **`SceneCompositionPresetsPanel.tsx`**
   - **数値・名称入力の無検証・無言補正（最重要）**:
     - キャプチャ開始／終了（秒）、展開開始位置（秒）／尺（秒）、ビルダー全体尺・Z順・開始時間差（ms）・X/Y位置・拡大率・クロップ幅／高・コントラスト・暖色のすべてが `<input type="number">`＋`Number(e.target.value) || 0` 等で処理され、実ブラウザでは不正文字列・全角数字が空文字へ握りつぶされ、指数表記（`1e2`）・16進（`0x10`）・末尾ゴミ（`2abc`）・`NaN`/`Infinity`・負値・範囲外が黙って `0` や既定値へ化ける。
     - キャプチャ時の `endSec <= startSec`（または 0.1 秒未満）が黙って `startMs + 100` へ補正される。
     - プリセット名（キャプチャ・ビルダー）・スロットラベルの空白のみ／文字数超過に対する拒否と `role="alert"` 警告がない（※ ビルダーには説明入力欄が存在しないため、`description` は既存値を保持しつつ保存時の防御的上限のみ確認）。
     - `builderDraft` 保存時の防御チェック（0 スロット・重複 `slotKey`・非有限値）が不足している。
   - **IME・`repeat`・Enter/Escape LIFO 整合欠落**:
     - 検索欄・キャプチャフォーム・ビルダー入力欄に `isImeComposingKeyEvent` / `event.repeat` 保護、Enter→Blur 二重確定防止、Escape→Blur 誤保存防止、`registerModalEscapeHandler` による LIFO Escape 制御がない。
   - **非同期排他・作品切替・無言失敗・仮 ID フォールバック**:
     - `syncLiveStudio()` に連番トークンとアンマウントガードがなく、作品切替時に古い `getProject()` / `getTimeline()` 遅延応答で新作品の状態を上書きし、手動編集中の `captureEndSec` も上書きしうる。
     - `projectIdOverride` prop 変更（別 ID・`null`）時の清掃・再同期、および `selectedSubtitlePresetId` が選択肢から消えた場合の孤立 ID 保護がない。
     - `handleSeedDemoMedia` が `!bridge`・`addMediaAssets()` の空配列 `[]`・reject を無言無視する。
     - 処理中（`busyAction`）の相互排他・ref ロック・早期リターンが不足しており（削除ボタンには `disabled` すらない）、`projectId` 未確定時に `"proj_001"` へ暗黙フォールバックする経路がある。
     - ローカル検証エラーと `store.lastError` / `store.statusMessage` の単一バナー排他表示・`×` による両方クリア・作品切替時リセットが未定義。
   - **明暗テーマ・視認性違反**:
     - `enabled:hover:brightness-110`（6 箇所）・`hover:bg-black/20`（1 箇所）・SVG 内固定 `rgba(...)` 表現が残存している（既存 `macro-ops-theme-599.test.ts` の固定色 Tailwind クラス禁止正規表現も厳守する）。

## 通常の入口と一連の利用経過

### 共通契約: Escape LIFO・`window` `blur`・単一バナー・例外検知境界

- **Escape LIFO 登録範囲と同期キャンセル契約（`useStudioShortcuts.ts` 不変更前提）**:
  - `registerModalEscapeHandler` は capture `keydown` で先に呼ばれて `stopImmediatePropagation()` するため、**`<input onKeyDown>` に処理を任せると不発になる**。したがって登録したコールバック自身の中で、`suppress*BlurRef.current = true`・下書き復元・状態解除を同期実行する。
  - **登録対象と解除条件（`hasActiveModalEscapeHandler()` の誤残留を防止）**:
    - `LayersPanel`: ① インライン名称変更中（`editingLayerId !== null` または `editingGroupId !== null`）、② 検索欄フォーカス中かつ `filterBarOpen`、③ コンテキストメニュー表示中（`contextMenu !== null`）、④ レイヤー並び替えドラッグ中（`draggingLayerId !== null`）。編集・ドラッグ中は対象レイヤーが削除／ロック化・作品切替・アンマウントされた時にも即時解除。
    - `SceneCompositionPresetsPanel`: ① 検索欄フォーカス中（`searchFocused`）、② キャプチャフォーム表示中（`captureOpen`）、③ ビルダー表示中（`builderDraft !== null`）。閉じる／切替／アンマウント時に即時解除。
    - フォーカス中のみ登録する入力欄（両パネルの検索欄・ビルダー内補助入力を閉じずに使う箇所）は `blur` で登録解除し、入力中テキスト自体は絶対に消去しない。
  - **`window` `blur` との両立**: OS ウィンドウ切替時は入力欄の `blur` が誘発されうるため、`window` `blur` ハンドラでテキストや編集下書きを消去してはならない。ドラッグ中のみ `window` `blur` / `pointercancel` で安全中断する。
  - **スコープ外制約の明記**: `useStudioShortcuts.ts`（共通ヘルパー）の capture `keydown` は `event.repeat` を参照しないため、capture 経由での Escape 長押し抑止は共通層側の制約とする。パネル内 `<input onKeyDown>` / `<button onKeyDown>` 側では `event.repeat` を必ずガードし、長押しによる連発確定・連発処理を防ぐ。
- **例外検知と 4 ファイルスコープの境界**:
  - `LayersPanel` では、ブレンドモード変更を `executeLayerBlendModeChange` の内部 `catch {}` に任せず、パネル側で `studio.updateLayer(layer.id, { blendMode: backendBlendMode })` の成否（reject / 同期例外）を直接検証し、失敗時は `blendModeOverrides` を直前値へロールバックして `role="alert"` で通知する。
  - `photoLayerCommands.ts` 内部で握りつぶされる Tauri 個別経路は 4 ファイルスコープ外のため、パネルが直接受け取る `studio.*` および外部コールバックの reject・同期例外・`null`/`false` 戻り値を検知対象とする。
  - `SceneCompositionPresetsPanel` では `scenePresetsStoreActions` が reject せず `null`/`false` を返して `store.lastError` を設定するため、戻り値（`null`/`false`）を必ず検査し、`store.lastError` が空の場合のフォールバック `role="alert"` 文言も備える。
- **単一フィードバックバナーの排他表示**:
  - 両パネルとも**初期表示は非表示（高さ 0・SSR 安全）**とし、表示中は `role="alert"`（エラー・警告）と `role="status"`（成功）のどちらか一方のみを描画する。
  - `SceneCompositionPresetsPanel` では優先順位を **`localError`（`role="alert"`）> `store.lastError`（`role="alert"`）> `localStatus`（`role="status"`）> `store.statusMessage`（`role="status"`）** とし、新規操作開始・新規成功時は反対側をクリア、バナーの閉じる（`×`）押下時および作品切替時は `localError` / `localStatus` と `scenePresetsStoreActions.clearFeedback()` の両方をクリアする。

### シナリオ 1: レイヤー一覧の名称変更・検索・クリッピング・IME／Escape LIFO 整合
1. **名称検証の明確基準**:
   - 文字数上限は `trimmed.length`（UTF-16 コード単位）で **80 文字以内**、制御文字（`U+0000`〜`U+001F` および `U+007F`）禁止、空白のみ禁止。
   - 不正値（空白のみ・制御文字・80 文字超）の確定時は保存せず**編集モードを閉じて元の名前を維持し `role="alert"` 警告を表示**する（同ティック再確定防止のため `renameCommitLockRef` を使用）。同名・無変更の確定時はエラーや成功通知を出さずに静かに編集モードを閉じる。
2. 日本語 IME 変換中（`isComposing: true` / `keyCode: 229`）の `Enter`/`Escape` および要素側 `event.repeat === true` 連打で誤確定・誤キャンセル・検索語消去・フィルタ閉鎖が起きないこと。
3. 非変換 `Enter` で確定した直後の `blur` で二重保存されないこと、非変換 `Escape`（または LIFO Escape）で取り消した直後の `blur` で誤保存されないこと。同ティック連続入力＋`Enter` でも `draftNameRef` / `draftGroupNameRef` から最新入力値が確定されること。
4. 名称変更中・検索欄フォーカス中・コンテキストメニュー表示中・ドラッグ中は `registerModalEscapeHandler` へ LIFO 登録され、`window` `blur` では入力中テキストを消去せず、閉鎖・解除・対象削除／ロック化・作品切替・アンマウント時に確実に解除されて `hasActiveModalEscapeHandler()` が `false` に戻ること。上位モーダルが後から登録されていれば、1 回目の Escape は上位モーダルのみを閉じること。
5. **クリッピングマスク制御**: 最背面レイヤーおよびロック中レイヤーではクリッピング切替ボタン（`data-layer-clip-toggle` と右クリックメニュー項目）が `disabled` かつハンドラ早期リターンで誤作動しないこと。既に型抜き中のレイヤーはロックされていない限り解除でき、非最背面では切替が反映されること。

### シナリオ 2: レイヤー一覧のドラッグ並び替え中断・ドロップ検証・排他・失敗通知
1. レイヤー行ドラッグ中に `Escape`（LIFO 経由含む）・`pointercancel`・`window` `blur`・対象ロック化・作品切替・アンマウントのいずれかが起きても、`draggingLayerId` / `dropIndicator` / `dropTargetGroupId` が即座にクリアされ、誤並び替えが発生しないこと。
2. **`handleDropOnRow` と `handleDropOnGroupRow` の双方**で、`dataTransfer.getData("text/plain")` 等から得た ID が `project.layers` に実在しない場合・ロック中の場合・`handleDropOnRow` で自分自身の場合は安全に無視し、並び替えやグループ所属を破損させないこと。
3. `pendingStepMove` は `studio.moveLayerOrder` の reject・同期例外・対象削除・ロック化・作品切替時に即クリアし、失敗時は `role="alert"` で通知すること。
4. PSD 読込は `clientMode === "tauri"`（`importPsdViaDialog`）とブラウザ（`importPsdFromFile`）の両方で排他ロック＋失敗 `role="alert"` を備え、ブラウザ側は `event.currentTarget` を同期確保してから `inputEl.value = ""` を行うこと。`!project` 時はフッターの調整・文字・図形・PSD 読込ボタンと隠し `<input type="file">` を `disabled`＋早期リターンとすること。
5. 並び替え・複製・削除・追加・名称変更・表示切替・ソロ表示（`handleToggleSoloLayer`：失敗時は `soloState` を直前値へ復元）・グループ表示切替（`handleToggleGroupVisibility`）・`LayerCompsPanel` 委譲ハンドラ（`handleComp*`）・不透明度・ブレンドモード（失敗時は `blendModeOverrides` を直前値へ復元）・コンテキストメニュー操作で Promise reject / 同期例外が発生した際、未捕捉拒否なく `role="alert"` を表示し、作品切替後の古い非同期応答は `opTokenRef` 不一致で破棄すること。
6. 作品切替（`projectId` 変更・`null` 化）時に `editingLayerId` / `editingGroupId`・下書き・`pendingStepMove`・`soloState`・`contextMenu`・ドラッグ状態・通知・操作トークンが確実にリセットされること。

### シナリオ 3: シーン構成プリセットの厳密入力検証・IME／Escape LIFO 整合
1. **入力要素と検証タイミング**:
   - 数値入力はすべて `<input type="text" inputMode="decimal">`（整数項目の Z順・開始時間差は `inputMode="numeric"`）＋**文字列下書き state（＋同ティック同期 ref）** へ変更する。
   - **入力中（`onChange`）は空欄や小数点途中入力を許容**し、`blur` / `Enter` / 送信・保存・展開ボタン押下時に正規化・厳密検証を行う。
   - **正規化許可文字**: 全角数字 `０-９` → `0-9`、全角小数点 `．` → `.`、全角プラス `＋` → `+`、全角マイナス `－`（U+FF0D）とマイナス記号 `−`（U+2212）→ `-`（※ 長音符 `ー` U+30FC は誤変換防止のため**非許可・拒否**）。
   - **拒否対象**: 指数表記（`1e2`）・16進（`0x10`）・末尾ゴミ（`2abc`）・`NaN`/`Infinity`・負値（非負項目）・範囲外・空欄・小数を許さない整数項目への小数入力。拒否時は**直前の有効値へ復元し `role="alert"` 警告を表示**する。
   - **項目別レンジ**:
     - 区間プリセット化: 開始 (秒) `[0, 86400]`、終了 (秒) `[0.1, 86400]`、かつ **`終了 - 開始 >= 0.1`**（違反時は黙補正せず拒否＋警告）
     - タイムライン展開: 開始位置 (秒) `[0, 86400]`、尺 (秒) `[0.5, 3600]`（`playheadMsOverride` の「再生位置」ボタン押下時は下書き文字列・エラー状態も同期更新）
     - ビルダー: 全体尺 (秒) `[0.5, 3600]`、重ね順 Z `[0, 99]`（整数）、開始時間差 (ms) `[0, 600000]`（整数）、X/Y 位置 `[-1, 1]`、拡大率 `[0.1, 3]`、クロップ幅/高 `[0.1, 1]`、コントラスト/暖色 `[-1, 1]`
2. **文字列・防御的保存チェック**:
   - キャプチャ名（`trimmed.length` 1〜80）・ビルダー名（1〜80）・スロットラベル（1〜60）・制御文字禁止（違反時は拒否＋`role="alert"` 警告）。
   - 保存時の防御的チェックとして、0 スロット・重複 `slotKey`・非有限数値・`description` 240 文字超を拒否する。
3. 検索欄・キャプチャフォーム・ビルダー入力欄で日本語 IME 変換中（`isComposing` / `keyCode === 229`）と要素側 `event.repeat` を保護し、Enter→Blur 二重確定・Escape→Blur 誤確定を防ぐこと。
4. 検索欄（フォーカス中のみ）・キャプチャフォーム（表示中）・ビルダー（表示中）で `registerModalEscapeHandler` を使い、`window` `blur` では入力中テキストを消去せず、閉鎖・アンマウント・作品切替時に `hasActiveModalEscapeHandler()` が `false` へ戻ること。

### シナリオ 4: シーン構成プリセットの非同期排他・作品切替・失敗通知
1. 処理中（`store.busyAction !== null` またはローカル `seedBusy`）は、相互競合する変更ボタン（新規作成・区間プリセット化送信・保存・削除・編集・複製編集・カード切替・サンプル素材追加・展開・字幕既定適用・キャンセル等）を `disabled` にしつつ ref ロック＋早期リターンで同ティック連打・相互競合を抑止すること。
2. `syncLiveStudio()` は連番トークン＋アンマウントガードを持ち、作品切替前の古い `getProject()` / `getTimeline()` 遅延応答が新作品の状態を上書きしないこと。また、キャプチャフォームが開いており利用者が `captureEndSec` を手動編集した後は `syncLiveStudio()` が `captureEndSec` を自動上書きしないこと。
3. `projectId` 未確定（`projectIdOverride` 未指定かつアクティブブリッジなし）時に暗黙の `"proj_001"` で保存・展開・キャプチャ・字幕設定を実行せず、`role="alert"` でエラー通知すること。
4. `handleSeedDemoMedia` は `!bridge`・`addMediaAssets()` の空配列 `[]`・reject・同期例外のいずれでも `role="alert"` を表示する。`savePreset`・`deletePreset`・`captureTimelineRange`・`applyScenePreset`・`applySubtitleDefault` の `null` / `false` 戻り値・例外時も無言成功せず単一バナーで `role="alert"` を表示する。
5. **作品切替（`subscribeActiveStudioSessionChange` および `projectIdOverride` prop の別 ID / `null` 変化）**時に、`captureOpen`・`builderDraft`・下書き数値文字列・`slotAssetBindings`・手動編集フラグ・ローカル通知・ストア通知（`clearFeedback`）が確実にリセットされること。`selectedSubtitlePresetId` が `subtitleOptions` から消えた場合は先頭要素（または空文字）へ自動フォールバックし、孤立 ID を送信しないこと。

### シナリオ 5: 明暗テーマ・アクセシビリティ・狭幅レイアウト・既存契約互換
1. `LayersPanel.tsx` / `SceneCompositionPresetsPanel.tsx` の通常 UI から固定色 hex / `rgba(...)`（SVG プレビュー光学色・識別パレット除く）、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、`hover:bg-black/20`、`disabled:opacity-<100`、`10px` 未満 / `10.5px` 文字（SVG 内ラベル `fontSize` 7.2〜8.8 は除外）、`var(--...)/<alpha>` 透過修飾子を排除すること。
   - **状態表現の区別**: `LayersPanel` の不透明度無効領域 `opacity-50` や `disabled:opacity-*` はトークン色表現へ置換する一方、非無効状態（ドラッグ中・非表示親グループ配下・控えめなロックアイコン）の `opacity-45`/`55` は維持可。
2. **既存契約との完全互換（対象 17 ファイル）**:
   - `direct-manip-qa-655.test.ts`: `<li ... data-layer-group-row={group.id} ... className=` の開始タグ内（`className=` より前）に `onDragLeave=` と `setDropTargetGroupId(null)` を残し、`isImeComposingKeyEvent` / `suppressLayerBlurRef` / `suppressGroupBlurRef` を維持すること。
   - `photo-color-wheels-ui.test.ts`: データ由来色（`data-layer-color-chip="#38ADC4"` / `"#F5C451"`）および `>fx<` バッジを維持すること。
   - `photo-pro-v3.test.ts`: `"ロック中のレイヤーは削除できません"`・`"図形"`・`"文字"` の文言を維持すること。
   - `macro-ops-theme-599.test.ts`: 固定色 Tailwind クラス禁止正規表現（`LayersPanel` にも同規準で適用）。
   - `ux-v19-polish-617.test.ts`: `disabled`・最小 10px 契約。
   - SSR 安全性（`layers-panel-720p-290.test.ts`, `scene-presets-gui-370.test.ts` 等）: `renderToStaticMarkup` で `window`/`document` 例外ゼロ、フィードバックバナーは初期非表示。
   - 既存回帰 17 本: `layers-panel-720p-290.test.ts`, `photo-mask-layers-563.test.ts`, `photo-color-wheels-ui.test.ts`, `photo-pro-v3.test.ts`, `layer-comps-studio-244.test.ts`, `photo-pen-lasso-groups.test.ts`, `layer-styles-live-wire.test.ts`, `photo-ui-pro.test.ts`, `photo-inspector-levels-blend-wiring.test.ts`, `scene-presets-gui-370.test.ts`, `ux-v19-polish-617.test.ts`, `macro-ops-theme-599.test.ts`, `ux-v24-polish-645.test.ts`, `direct-manip-qa-655.test.ts`, `presets-browser.test.ts`, `presets-browser-tools-913.test.ts`, `studio-presets-integration.test.ts`。
3. 実 Chrome 画面で 1920×1080 Dark・1280×720 Dark・1280×720 Light・390×844 Dark すべてで横はみ出しゼロ・文字サイズ 10px 以上・ボタン見切れゼロ・ライトテーマでの高コントラスト視認性を確認すること。

## 検証方法

- **`src/scenarios/layers-presets-qa-1011.test.ts`**: **`dist/assets` 非依存**の React 19 `createRoot` + `act` 最小 DOM ハーネスで `LayersPanel` と `SceneCompositionPresetsPanel` を実マウントし、振る舞い検証は実イベント（ソース文字列検査は配色・既存契約退行のみ）でシナリオ 1〜5 を網羅検証する（`act` 警告 0・Biome 警告 0）。
- 静的・ビルド・関連回帰: `pnpm lint`（0 エラー・0 警告）、`pnpm typecheck`（0 エラー）、`python3 scripts/arch-check.py` PASS、対象＋既存関連 17 テスト全 PASS、`pnpm build` PASS。
- 実画面検証: Vite dev＋headless Chrome で 1920・1280（Dark/Light）・390 を撮影し、赤枠・吹き出し付きで Issue #1011（変更前＋変更予定）および PR（変更前後比較）へ添付する。
