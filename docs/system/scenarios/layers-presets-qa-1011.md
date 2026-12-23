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

※ 共通ヘルパー（`src/app/useStudioShortcuts.ts` 等）・ストア本体・他コンポーネント・Rust 側は変更しない。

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
     - `handleDropOnGroupRow` が `dataTransfer` 経由の未存在 ID やロック中レイヤー ID を検証せずにグループ所属を呼び出す。
     - 作品切替・対象削除・ロック変更時に `editingLayerId` / `editingGroupId`・`draftName` / `draftGroupName`・`pendingStepMove`・通知が残留する。
   - **非同期排他・React 19 `event.currentTarget`・無言失敗**:
     - 並び替え・複製・削除・追加・名称変更・表示切替・不透明度・ブレンドモード・PSD 読込の非同期失敗（Promise reject / 同期例外 / `null` 戻り値）が未捕捉で無言終了する。
     - `role="alert"`（失敗／警告）と `role="status"`（成功）の排他フィードバックバナーがパネル内に存在しない。
     - `handlePsdFileSelected` が `event.currentTarget` を同期確保しておらず、PSD 読込中・操作中の同ティック多重実行を抑止する ref ロックと `disabled`＋早期リターンが不足している。
   - **明暗テーマ・視認性違反**:
     - 固定色（`text-[#5bbad2]`, `text-[#e0a84f]`, `text-[#4b8df8]`, `text-[#ab87e3]`, `bg-[#e0a84f]`, `hover:text-[#e0a84f]`, `border-[#141518]`, `border-white/25`, `from-[#232b3a] to-[#141518]`）によりライトテーマでフォルダアイコン等のコントラストが著しく低下する。
     - 透過修飾子（`bg-[var(--bg-surface)]/80`, `/60`, `/85`, `border-l-[var(--accent-focus)]/45`, `border-[var(--accent-focus)]/55`）、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、不透明度領域の `opacity-50` が残存している。

2. **`SceneCompositionPresetsPanel.tsx`**
   - **数値・名称入力の無検証・無言補正（最重要）**:
     - キャプチャ開始／終了（秒）、展開開始位置（秒）／尺（秒）、ビルダー全体尺・Z順・開始時間差（ms）・X/Y位置・拡大率・クロップ幅／高・コントラスト・暖色のすべてが `Number(e.target.value) || 0` 等で処理され、全角数字・符号・小数・指数表記（`1e2`）・16進（`0x10`）・末尾ゴミ（`2abc`）・`NaN`/`Infinity`・負値・範囲外が黙って `0` や既定値へ化ける。
     - キャプチャ時の `endSec <= startSec`（または 0.1 秒未満）が黙って `startMs + 100` へ補正される。
     - プリセット名・説明・スロットラベルの空白のみ／長過ぎる文字列に対する拒否と `role="alert"` 警告がない。
     - `builderDraft` 保存前の空スロット配列・重複 `slotKey`・非有限値チェックが不足している。
   - **IME・`repeat`・Enter/Escape LIFO 整合欠落**:
     - 検索欄・キャプチャフォーム・ビルダー入力欄のどこにも `isImeComposingKeyEvent` / `event.repeat` 保護、Enter→Blur 二重確定防止、Escape→Blur 誤保存防止、`registerModalEscapeHandler` による LIFO Escape 制御がない（`window` `blur` では入力中テキストを消さないこと）。
   - **非同期排他・作品切替・無言失敗・仮 ID フォールバック**:
     - `syncLiveStudio()` に連番トークンとアンマウントガードがなく、作品切替時に古い `getProject()` / `getTimeline()` の遅延応答で新作品の状態を上書きしうる。
     - `handleSeedDemoMedia` の失敗が未捕捉で無言終了する。
     - `handleApplyScene` / `handleCaptureTimelineRange` / `handleApplySubtitleDefault` / `handleSaveBuilder` / `deletePreset` で処理中（`busyAction`）の相互排他・ref ロック・早期リターンが不足しており、`projectId` 未取得時に `"proj_001"` へ暗黙フォールバックする経路がある。
     - 作品切替時に古い `captureOpen`・`builderDraft`・下書き数値・`slotAssetBindings`・ローカルエラーが残留する。
   - **明暗テーマ・視認性違反**:
     - `enabled:hover:brightness-110`（6 箇所）・`hover:bg-black/20`（1 箇所）・SVG 内固定 `rgba(...)` 表現が残存している（既存 `macro-ops-theme-599.test.ts` の固定色 Tailwind クラス禁止正規表現も厳守する必要がある）。

## 通常の入口と一連の利用経過

### シナリオ 1: レイヤー一覧の名称変更・検索・IME／Escape LIFO 整合
1. 制作者がレイヤー行またはグループ行をダブルクリックして名称変更を開始し、**空白のみ**・**制御文字含む**・**80 文字超**の名前を確定しようとすると、保存を拒否して元の名前を維持し `role="alert"` で警告を表示すること。
2. 日本語 IME 変換中（`isComposing: true` / `keyCode: 229`）の `Enter`/`Escape` および `event.repeat === true` 連打で誤確定・誤キャンセル・検索語消去・フィルタ閉鎖が起きないこと。
3. 非変換 `Enter` で確定した直後の `blur` で二重保存されないこと、非変換 `Escape` で取り消した直後の `blur` で誤保存されないこと。同ティック連続入力＋`Enter` でも `draftNameRef` / `draftGroupNameRef` から最新入力値が確定されること。
4. 名称変更中・検索入力フォーカス中・コンテキストメニュー表示中は `registerModalEscapeHandler` へ LIFO 登録され、`window` `blur` では入力中テキストを消さず、編集終了／`blur`／フィルタ閉鎖／メニュー閉鎖／対象削除／ロック化／作品切替／アンマウント時に即座に解除されて `hasActiveModalEscapeHandler()` が `false` に戻ること。
5. 上位モーダルが後に登録されている場合、Escape は上位モーダルを先に閉じ、その次の Escape でメニューや編集欄を閉じること。

### シナリオ 2: レイヤー一覧のドラッグ並び替え中断・ドロップ検証・排他・失敗通知
1. レイヤー行のドラッグ中に `Escape`・`pointercancel`・`window` `blur`・対象ロック化・作品切替・アンマウントのいずれかが起きても、ドラッグ状態とドロップインジケータ／グループハイライトが即座にクリアされ、誤並び替えが発生しないこと。
2. 存在しない ID やロック中レイヤー ID を含む不正な `dataTransfer` ドロップは安全に無視され、グループ所属や並び替えが破損しないこと。
3. PSD 読込は `event.currentTarget` を同期確保してから `input.value = ""` を行い、処理中は `disabled` 属性＋ref ロック＋ハンドラ早期リターンで多重読込・競合を抑止すること。
4. 複製・削除・追加・名称変更・並び替え・表示切替・不透明度・ブレンドモード・PSD 読込・コンテキストメニュー操作が Promise reject または同期例外を起こした場合、未捕捉拒否なく `role="alert"` の失敗通知を表示し、成功時は `role="status"` を排他表示すること（作品切替後の古い非同期応答はトークン不一致で破棄すること）。
5. 作品切替時に `editingLayerId` / `editingGroupId`・下書き・`pendingStepMove`・`soloState`・`contextMenu`・ドラッグ状態・通知が確実にリセットされること。

### シナリオ 3: シーン構成プリセットの厳密入力検証・IME／Escape LIFO 整合
1. 以下の全数値項目で、全角数字・全角小数点・全角符号（`０-９`・`．`・`＋`/`－`/`ー`）を正規化して受け付ける一方、指数表記（`1e2`）・16進（`0x10`）・末尾ゴミ（`2abc`）・`NaN`/`Infinity`・負値（非負項目）・範囲外・空欄を拒否し、直前の有効値へ復元した上で `role="alert"` 警告を表示すること:
   - 区間プリセット化: 開始 (秒) `[0, 86400]`、終了 (秒) `[0.1, 86400]`、かつ **`終了 - 開始 >= 0.1`**（違反時は黙補正せず拒否＋警告）
   - タイムライン展開: 開始位置 (秒) `[0, 86400]`、尺 (秒) `[0.5, 3600]`
   - ビルダー: 全体尺 (秒) `[0.5, 3600]`、重ね順 Z `[0, 99]`（整数）、開始時間差 (ms) `[0, 600000]`（整数）、X/Y 位置 `[-1, 1]`、拡大率 `[0.1, 3]`、クロップ幅/高 `[0.1, 1]`、コントラスト/暖色 `[-1, 1]`
2. キャプチャ名（80 文字超・空白のみ）・ビルダー名（80 文字超・空白のみ）・スロットラベル（60 文字超・空白のみ）・保存時 0 スロット／重複 `slotKey` を拒否し、`role="alert"` 警告を表示すること。
3. 検索欄・キャプチャフォーム・ビルダー入力欄で日本語 IME 変換中（`isComposing` / `keyCode === 229`）と `event.repeat` を保護し、数値の Enter→Blur 二重確定・Escape→Blur 誤確定を防ぐこと。
4. 補助入力・検索欄・キャプチャフォーム・ビルダー表示中は `registerModalEscapeHandler` で LIFO Escape を登録し、`window` `blur` では入力中テキストを消去せず、閉鎖・アンマウント・作品切替時に `hasActiveModalEscapeHandler()` が `false` へ戻ること。

### シナリオ 4: シーン構成プリセットの非同期排他・作品切替・失敗通知
1. 処理中（`save` / `delete` / `capture` / `apply` / `subtitle` / `seed`）は関連操作ボタンを `disabled` にしつつ ref ロック＋早期リターンで同ティック連打・相互競合を抑止すること。
2. `syncLiveStudio()` は連番トークン＋アンマウントガードを持ち、作品切替前の古い `getProject()` / `getTimeline()` 遅延応答が新作品の状態を上書きしないこと。
3. `projectId` 未確定（`projectIdOverride` 未指定かつアクティブブリッジなし）時に暗黙の `"proj_001"` で保存・展開・キャプチャ・字幕設定を実行せず、`role="alert"` でエラー通知すること。
4. `handleSeedDemoMedia`・`savePreset`・`deletePreset`・`captureTimelineRange`・`applyScenePreset`・`applySubtitleDefault` の拒否・同期例外・`null` / `false` 戻り値で無言成功せず `role="alert"` を表示し、成功通知 `role="status"` と排他表示すること。
5. 作品切替時に `captureOpen`・`builderDraft`・下書き数値文字列・`slotAssetBindings`・ローカルエラー／成功通知が確実にリセットされること。

### シナリオ 5: 明暗テーマ・アクセシビリティ・狭幅レイアウト・既存契約互換
1. `LayersPanel.tsx` / `SceneCompositionPresetsPanel.tsx` の通常 UI から固定色 hex / `rgba(...)`（SVG プレビュー光学色・識別パレット除く）、`hover:brightness-110`、`hover:text-[var(--status-danger)]`、`disabled:opacity-<100`、`10px` 未満 / `10.5px` 文字、`var(--...)/<alpha>` 透過修飾子を排除すること。
2. 既存 `macro-ops-theme-599.test.ts` の固定色 Tailwind クラス禁止正規表現、`direct-manip-qa-655.test.ts` の `isImeComposingKeyEvent` / `suppressLayerBlurRef` / `suppressGroupBlurRef` / `onDragLeave` 契約、`ux-v19-polish-617.test.ts` の `disabled`・最小文字契約、および既存レイヤー／プリセット関連テスト 17 本すべてを退行ゼロで通過させること。
3. 実 Chrome 画面で 1920×1080 Dark・1280×720 Dark・1280×720 Light・390×844 Dark すべてで横はみ出しゼロ・文字サイズ 10px 以上・ボタン見切れゼロ・ライトテーマでの高コントラスト視認性を確認すること。

## 検証方法

- **`src/scenarios/layers-presets-qa-1011.test.ts`**: **`dist/assets` 非依存**の React 19 `createRoot` + `act` 最小 DOM ハーネスで `LayersPanel` と `SceneCompositionPresetsPanel` を実マウントし、実イベントでシナリオ 1〜5 を網羅検証する（`act` 警告 0・Biome 警告 0）。
- 静的・ビルド・関連回帰: `pnpm lint`（0 エラー・0 警告）、`pnpm typecheck`（0 エラー）、`python3 scripts/arch-check.py` PASS、対象＋既存関連 17 テスト全 PASS、`pnpm build` PASS。
- 実画面検証: Vite dev＋headless Chrome で 1920・1280（Dark/Light）・390 を撮影し、赤枠・吹き出し付きで Issue #1011（変更前＋変更予定）および PR（変更前後比較）へ添付する。
