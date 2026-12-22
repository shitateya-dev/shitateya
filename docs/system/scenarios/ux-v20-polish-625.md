# 利用者シナリオ: 自動編集履歴・各設定小窓・演出/色調パネルの視認性と閉鎖操作の統一（Issue #625）

## ボーイスカウト整理（事前調査結論）

- **結論**: **局所対応**（先行別 Issue 切り出し不要）
- **根拠**: 今回の変更は、既存コンポーネント内の未定義 CSS 変数参照の置換、無効状態・強調状態・エラー文字の配色と極小文字の修正、専門用語の平易化、および既存の共通 Escape 管理・`?` 起動ガード・背景クリック閉じへの接続に閉じている。コンポーネント分割・層移動・公開契約変更・他 PR 対象（PR `#619` の 11 ファイル、および Rust 側 `crates/`・`src-tauri/`）への波及はない。本丸の取り消し時に支障がないため局所対応とする。
- **範囲外の構造負債メモ**: 今回の対象外とした中規模・大規模パネル群（例: 絵コンテ比較・設定資料履歴・文字組詳細など）の `< 10px` 文字整理や、`SharedAssetReplacePanel.tsx`（実測 Dark 5.52:1 / Light 8.09:1、枠線予約済みで問題なし）の整理は、変更範囲を最小限に保つため本 PR には押し込まない。

## 非干渉制約

- オープン PR `#619` が編集する 11 ファイル（`TrackMatteStudioModal`, `ExportModal`, `SequenceTimebasePopover`, `FairlightRackPanel`, `FairlightMixerConsole`, `Scene3DStudioPanel`, `MultiTrackTimeline`, `PhotoViewport`, `PhotoOptionBar`, `LayersPanel`, `RenderQueuePanel`）は編集しない。
- Rust 側ファイル（`crates/`, `src-tauri/`）は編集しない。

## 対象ファイル（生産コード 20 ファイル）

1. R1 自動編集履歴・ヒストリー（4 ファイル）
   - `src/features/history/autoEditTxStore.ts`
   - `src/features/history/AutoEditTransactionsSection.tsx`
   - `src/features/history/HistoryPanel.tsx`
   - `src/features/history/HistorySearchBar.tsx`（ブックマーク件数・検索一致件数の `9.5px` 解消）
2. 未定義 CSS 変数参照の解消・無効状態／配色統一（4 ファイル）
   - `src/features/timeline/ParticleLayerPanel.tsx`（`--bg-elevated` 解消、`disabled:opacity-45` 解消）
   - `src/features/timeline/TrimPathPanel.tsx`（`--bg-elevated` 解消）
   - `src/features/inspector/PhotoLevelsHslPanel.tsx`（`--border-strong` 解消、`disabled:opacity-35`/`30` 解消）
   - `src/features/timeline/ImageSequencePanel.tsx`（`--status-success` 解消、`disabled:opacity-40` 解消）
3. 共通 Esc 優先順・`?` 起動ガード（1 ファイル）
   - `src/app/useStudioShortcuts.ts`（`isShortcutsHelpKey` で `hasActiveModalEscapeHandler()` を確認し、他小窓の裏に `shortcuts-help-modal` が開いて Esc を横取りする不具合を防止）
4. 小窓の閉鎖統一・処理中保護・コントラスト・文字サイズ（8 ファイル）
   - `src/features/topbar/ProjectSettingsModal.tsx`
   - `src/features/topbar/OpenProjectModal.tsx`
   - `src/features/topbar/SaveProjectModal.tsx`
   - `src/features/photo/CanvasSizeModal.tsx`
   - `src/features/library/SharedAssetLibraryModal.tsx`
   - `src/features/timeline/DepthCameraStudioModal.tsx`
   - `src/features/photo/SnsBatchExportModal.tsx`
   - `src/features/recovery/StudioOverlays.tsx`
5. R4 / 色調・プリセット調整パネルの無効状態・エラー配色統一（3 ファイル）
   - `src/features/presets/PresetTunerPanel.tsx`
   - `src/features/timeline/ColorWheelsPanel.tsx`
   - `src/features/timeline/PowerGradesGalleryPanel.tsx`（L247 ハードコード `text-[#fecaca]` 解消含む）

## 想定利用者と目的

動画・画像・アニメ制作者が、**明るい画面表示（Light）・暗い画面表示（Dark）** の両方、および **ノートパソコン相当（1366×768）・大画面（1920×1080）** の両画面サイズにおいて、新設された自動編集履歴や各種設定小窓、演出・色調調整パネルを迷わず操作でき、状態（適用済み・競合・無効・選択中・エラー）を正しく判別し、どの小窓も一貫した操作で最前面から安全に閉じられるようにする。

## 利用者シナリオ

### シナリオ 1: 自動編集の実行元と履歴操作の状態を読み分ける

1. 制作者が履歴パネルを開き、「自動編集」タブを表示する。
   - **期待結果（新規記録・既存永続化データの両方）**:
     - `autoEditTxStore.ts` の `sourceLabel` 省略時の既定値を平易な日本語（「外部連携」）に変更する。
     - `localStorage` に既に保存された `sourceLabel: "CLI / MCP"` レコードについても、**読み込み経路（`loadFromStorage`）と描画経路（`AutoEditTransactionsSection`）の両方**で正規化し、画面上に `CLI / MCP` が残らないこと（テストでは永続化データ `"CLI / MCP"` を投入して非露出を確認する）。
     - 内部識別子（`tx_1`, `idem_...`, `digest_...`）が画面に出ないこと（既存 `#481` 回帰維持）。
2. 制作者が「操作履歴」タブへ切り替え、戻る・やり直し・保存・クリアの各ボタン、スナップショット名入力欄（`disabled:opacity-45`）、および将来位置（Redo 対象）の行を確認する。
   - **期待結果**:
     - 無効状態の「元に戻す」「やり直し」「クリア」「保存」各ボタンおよびスナップショット名入力欄が `disabled:opacity-35`/`45` ではなく、明暗両テーマで高コントラストな無効トークン（`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled`、`disabled:opacity-100`）で描画され、**実測コントラスト比 4.5:1 以上**で読める。
     - 操作履歴パネル内の非幾何のボタン・バッジ・タブ・時刻ラベル・件数表示の文字サイズが **10px 以上**である。
     - 将来位置（Redo 対象）の履歴行も `opacity-45`（Dark 実測 2.29:1）をやめ、`text-[var(--text-secondary)]`（および過度な減光なし、実測 **4.5:1 以上**）で明暗両テーマで読み取れる。
     - `1366×768` および `1920×1080` で横方向のはみ出しが発生しない。

### シナリオ 2: どの設定小窓も背景クリック・Esc キーで最前面から順に、処理中は誤閉鎖せず安全に閉じられる

1. 制作者が「プロジェクト設定」「プロジェクトを開く」「新しい作品を保存」「キャンバスサイズ変更」「共有素材ライブラリ」「多層カメラ・ピントスタジオ」「SNS 一括展開・書き出し」「キーボードショートカット一覧」の各小窓を開く。
2. 小窓の内側をクリック／ドラッグしても閉じず、背景（オーバーレイ自身）をクリックしたときに閉じる。
3. **処理中保護（`busy` / `exporting` / `mutating`）**:
   - 保存中・適用中・書き出し中・素材更新中はいかなる閉鎖操作（背景クリック・ヘッダ `×`・フッタ「閉じる／キャンセル」・Esc キー）でも小窓が閉じない。
   - 対象: `ProjectSettingsModal` (`busy`)、`OpenProjectModal` (`busy`)、`SaveProjectModal` (`busy`)、`CanvasSizeModal` (`busy`)、`SharedAssetLibraryModal` (`state.mutating`)、`SnsBatchExportModal` (`exporting`)。
4. **入れ子・複数重なり時の LIFO 順序とインラインフォーム閉鎖規則**:
   - 7 つのモーダルすべて（`ProjectSettingsModal`, `OpenProjectModal`, `SaveProjectModal`, `CanvasSizeModal`, `SharedAssetLibraryModal`, `DepthCameraStudioModal`, `SnsBatchExportModal`）が共通の `registerModalEscapeHandler` に**表示中 1 回だけ登録**し、最新状態（`onClose`, `busy`/`exporting`/`mutating`, 入れ子フォーム開閉）はすべて **ref 経由で参照**することで再登録による LIFO 順序崩れを防ぐ。
   - 入れ子フォーム／インライン編集が開いている場合の Esc 1 回目は**そのフォームだけを閉じ、小窓本体は開いたまま維持する**（処理中は無操作）：
     - `SharedAssetLibraryModal`: `editing` → 編集終了、次に `registerFormOpen` → 登録フォーム閉鎖、最後に小窓閉鎖。
     - `SnsBatchExportModal`: `customFormOpen` → カスタムサイズ追加フォーム閉鎖、最後に小窓閉鎖。
     - `SaveProjectModal`: `editingDefaultDir` → 保存先編集入力閉鎖、最後に小窓閉鎖。
     - `OpenProjectModal`: `editingDefaultDir` / `addingFolder` / `addingSeries` / `editingCardPath` / `tagEditorPath` が開いている間は該当インライン編集だけを閉じ、最後に小窓閉鎖。
   - `SnsBatchExportModal` の二重 capture-phase Escape リスナーは除去し、`photo-sns-batch-440.test.ts` が引き続き通ること（単体・入れ子・入力フォーカス中 Esc のすべてで整合）。
   - `useStudioShortcuts.ts` の `isShortcutsHelpKey`（`?` キー）に `hasActiveModalEscapeHandler()` ガードを追加し、`DepthCameraStudioModal`（`z-[120]`）や `SnsBatchExportModal`（`z-[60]`）など他の小窓が開いている間に背面に `shortcuts-help-modal`（`z-50`）が開いて Esc を横取りする不具合を防止する。
   - `ProjectSettingsModal`, `DepthCameraStudioModal`, `SnsBatchExportModal`, `shortcuts-help-modal`（`StudioOverlays.tsx`）の背景 `onMouseDown` で `event.target === event.currentTarget`（および処理中ガード）を確認して閉じる。
   - `unsaved-guard-modal`（未保存破棄確認）は誤操作防止のため背景クリックでは閉じない仕様を維持し、処理中ボタンの無効配色のみ高コントラスト化する。

### シナリオ 3: 小窓内の選択中補助文・未選択行・確定ボタン・無効ボタン・注記文字をはっきり読める

1. 制作者が「プロジェクト設定」で暗い画面表示を開き、選択中の解像度プリセット（1080p 横）と配置方針（余白保持）の説明文を確認する。
   - **期待結果**: 選択中カード内の補助文字が背景（`--accent-tint` 合成後）に対して **実測 4.5:1 以上**（`text-[var(--text-muted)]` の 4.31:1 を解消）。アスペクト比プレビュー文字（`16:9`）が **10px 以上**。
2. 制作者が「SNS 一括展開・書き出し」で明るい画面表示を開き、未選択の展開先サイズ（例: X タイムライン横長）とプリセット切替ボタン・寸法ラベルを確認する。
   - **期待結果**: 未選択行のバッジが `opacity-75` による 4.01:1 を解消し、**実測 4.5:1 以上**。画面上の非幾何ボタン・バッジ・寸法・ラベル（`主要5種`, `全選択`, `1280×720`, `16:9` 等）が **10px 以上**。
3. 制作者が「新しい作品を保存」（`SaveProjectModal`）を暗い画面表示で開く。
   - **期待結果**: 主操作ボタン（保存／適用）の文字がハードコード `text-white`（Dark `#4b8df8` 上で **3.25:1**）ではなく `text-[var(--accent-on-solid)]`（Dark **5.72:1** / Light **6.70:1**）で読めること。`カスタム` / `標準` バッジが **10px 以上**。
4. 制作者が「キャンバスサイズ変更」（`CanvasSizeModal`）、「プロジェクトを開く」（`OpenProjectModal`）、「保存」「SNS 一括展開」「ショートカット一覧／復旧バナー／未保存確認」の無効化された確定・副次ボタンを確認する。
   - **期待結果**: `CanvasSizeModal` の極小文字（`text-[9px]` / `text-[9.5px]`）を **10px 以上**へ引き上げ、各小窓の `disabled:opacity-40`/`45`/`50` を `--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled` と `disabled:opacity-100` へ統一する（枠線なしボタンは `border border-transparent` を予約し、2px のガタつき・`border-transparent` カスケード競合を起こさない）。

### シナリオ 4: 演出・色調パネルの欠けた色定義・エラー配色・無効操作の読みにくさを解消する

1. 制作者がパーティクル層（`ParticleLayerPanel`）、パスのトリミング（`TrimPathPanel`）、Photo レベル・HSL（`PhotoLevelsHslPanel`）、連番画像書き出し（`ImageSequencePanel`）を明暗両テーマで開く。
   - **期待結果**: `src/styles/theme.css` に未定義の CSS 変数（`--bg-elevated`, `--border-strong`, `--status-success`）が対象ファイルから完全に解消され、実在するテーマトークン（`--bg-hover` / `--bg-active`、`--select-border-hover`、`--status-ok`）で選択背景・ホバー枠・完了通知が明暗両テーマで意図通り表示される。
   - `ParticleLayerPanel`（L140）、`PhotoLevelsHslPanel`（L924/936/961/1019/1356/1367）、`ImageSequencePanel`（L479/525）の低コントラスト `disabled:opacity-30/35/40/45` も高コントラスト無効トークン（`disabled:opacity-100`）へ統一する（枠線なし小型ボタンは 2px ガタつきがないよう排他・予約する）。
2. 制作者がプリセット調整（`PresetTunerPanel`）、カラーホイール（`ColorWheelsPanel`）、PowerGrades（`PowerGradesGalleryPanel`）で無効状態のボタンおよびエラー表示を確認する。
   - **期待結果**: `disabled:opacity-40/45/50` + `disabled:text-[var(--text-muted)]` による低コントラストが解消され、明暗両テーマで高コントラスト無効トークン（`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled`、`disabled:opacity-100`）で判別できる。
   - `PowerGradesGalleryPanel` L247 のエラー文言がハードコード `text-[#fecaca]` ではなく `text-[var(--btn-danger-fg)]` / `bg-[var(--btn-danger-bg)]` / `border-[var(--btn-danger-border)]` となり、明暗両テーマで **4.5:1 以上**で読める。
   - `border-transparent` を用いるボタンでは `enabled`/`disabled` や `active`/`inactive` で排他にし、ビルド済み CSS のカスケード競合による枠線消失を起こさない。

### シナリオ 5: 回帰検証と除外事項

- `src/styles/theme.css` 以外で未定義 `var(--...)` を参照していないこと（PR `#619` 対象の `TrackMatteStudioModal.tsx` は本 PR 範囲外として明示除外）。
- 実ブラウザ（Chromium / `vite preview` 本番ビルド）で `1366×768` および `1920×1080` × Dark / Light テーマでコンソールエラー `0`・ページエラー `0`・横はみ出し `false`。
- `python3 scripts/arch-check.py && pnpm typecheck && pnpm lint && pnpm test && pnpm build` が全件通過すること。
- **除外する要素**: 幾何的に極小なキャンバス内目盛り・ルーラー数値・狭いグラフ内 SVG 補助ラベル、および未保存破棄確認モーダルの背景クリック閉鎖。
