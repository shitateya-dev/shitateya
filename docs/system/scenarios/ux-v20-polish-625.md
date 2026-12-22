# 利用者シナリオ: 自動編集履歴・各設定小窓・演出/色調パネルの視認性と閉鎖操作の統一（Issue #625）

## ボーイスカウト整理（事前調査結論）

- **結論**: **局所対応**（先行別 Issue 切り出し不要）
- **根拠**: 今回の変更は、既存コンポーネント内の未定義 CSS 変数参照の置換、無効状態・強調状態の配色と極小文字の修正、専門用語の平易化、および既存の共通 Escape 管理・背景クリック閉じへの接続に閉じている。コンポーネント分割・層移動・公開契約変更・他 PR 対象（PR `#619` の 11 ファイル、および Rust 側 `crates/`・`src-tauri/`）への波及はない。本丸の取り消し時に支障がないため局所対応とする。
- **範囲外の構造負債メモ**: 今回の対象外とした中規模・大規模パネル群（例: 絵コンテ比較・設定資料履歴・連番画像・文字組詳細など）の `< 10px` 文字整理は、変更範囲を最小限に保つため本 PR には押し込まない。

## 非干渉制約

- オープン PR `#619` が編集する 11 ファイル（`TrackMatteStudioModal`, `ExportModal`, `SequenceTimebasePopover`, `FairlightRackPanel`, `FairlightMixerConsole`, `Scene3DStudioPanel`, `MultiTrackTimeline`, `PhotoViewport`, `PhotoOptionBar`, `LayersPanel`, `RenderQueuePanel`）は編集しない。
- Rust 側ファイル（`crates/`, `src-tauri/`）は編集しない。

## 対象ファイル（生産コード 16 ファイル）

1. R1 自動編集履歴・ヒストリー
   - `src/features/history/autoEditTxStore.ts`
   - `src/features/history/AutoEditTransactionsSection.tsx`
   - `src/features/history/HistoryPanel.tsx`
2. 未定義 CSS 変数参照の解消
   - `src/features/timeline/ParticleLayerPanel.tsx`（`--bg-elevated`）
   - `src/features/timeline/TrimPathPanel.tsx`（`--bg-elevated`）
   - `src/features/inspector/PhotoLevelsHslPanel.tsx`（`--border-strong`）
   - `src/features/timeline/ImageSequencePanel.tsx`（`--status-success`）
3. 小窓の閉鎖統一・コントラスト・文字サイズ
   - `src/features/topbar/ProjectSettingsModal.tsx`
   - `src/features/topbar/OpenProjectModal.tsx`
   - `src/features/topbar/SaveProjectModal.tsx`
   - `src/features/photo/CanvasSizeModal.tsx`
   - `src/features/library/SharedAssetLibraryModal.tsx`
   - `src/features/timeline/DepthCameraStudioModal.tsx`
   - `src/features/photo/SnsBatchExportModal.tsx`
   - `src/features/recovery/StudioOverlays.tsx`
4. R4 / 色調・プリセット調整パネルの無効状態コントラスト統一
   - `src/features/presets/PresetTunerPanel.tsx`
   - `src/features/timeline/ColorWheelsPanel.tsx`
   - `src/features/timeline/PowerGradesGalleryPanel.tsx`

> 注: `src/features/library/SharedAssetReplacePanel.tsx` は有効状態で既に `border border-transparent` を持っており 2px のガタつきがないため、コントラストが不足している場合のみ対象に含める（実測で `disabled:bg-[var(--bg-active)] disabled:text-[var(--text-secondary)]` が明暗とも >= 4.5:1 を満たすか確認する）。

## 想定利用者と目的

動画・画像・アニメ制作者が、**明るい画面表示（Light）・暗い画面表示（Dark）** の両方、および **ノートパソコン相当（1366×768）・大画面（1920×1080）** の両画面サイズにおいて、新設された自動編集履歴や各種設定小窓、演出・色調調整パネルを迷わず操作でき、状態（適用済み・競合・無効・選択中）を正しく判別し、どの小窓も一貫した操作で閉じられるようにする。

## 利用者シナリオ

### シナリオ 1: 自動編集の実行元と履歴操作の状態を読み分ける

1. 制作者が履歴パネルを開き、「自動編集」タブを表示する。
   - **期待結果（新規記録・既存保存記録の両方）**:
     - `sourceLabel` 省略時の既定表示に専門用語（`CLI / MCP`）がそのまま出ず、平易な日本語（「外部連携」）で表示される。
     - 既存の永続化データに `sourceLabel: "CLI / MCP"` が残っていても、画面表示では「外部連携」として読みやすく表示される。
     - 内部識別子（`tx_1`, `idem_...`, `digest_...`）が画面に出ない（既存 `#481` 回帰維持）。
2. 制作者が「操作履歴」タブへ切り替え、戻る・やり直し・保存・クリアの各ボタンおよび将来位置の行を確認する。
   - **期待結果**:
     - 無効状態の「元に戻す」「やり直し」「クリア」「保存」各ボタンが `disabled:opacity-35` のような薄い減光ではなく、明暗両テーマで高コントラストな無効トークン（`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled`、`disabled:opacity-100`）で描画され、**実測コントラスト比 4.5:1 以上**で読める。
     - 操作履歴パネル内の非幾何のボタン・バッジ・タブ・時刻ラベル・件数表示の文字サイズが **10px 以上**である。
     - 将来位置（Redo 対象）の履歴行も `opacity-45` の過度な減光により判別不能にならず、明暗両テーマで文字が読み取れる。
     - `1366×768` および `1920×1080` で横方向のはみ出しが発生しない。

### シナリオ 2: どの設定小窓も背景クリック・Esc キーで最前面から順に安全に閉じられる

1. 制作者が「プロジェクト設定」「プロジェクトを開く」「新しい作品を保存」「キャンバスサイズ変更」「共有素材ライブラリ」「多層カメラ・ピントスタジオ」「SNS 一括展開・書き出し」「キーボードショートカット一覧」の各小窓を開く。
2. 小窓の内側をクリック／ドラッグしても閉じず、背景（オーバーレイ自身）をクリックしたときに閉じる（保存中・適用中・書き出し中などの処理中は誤閉鎖しない）。
3. 入れ子または複数の小窓が重なった状態（例: 共有素材ライブラリ内で編集／登録フォームを開いた状態、書き出し画面の上に SNS 一括展開を重ねた状態、他の小窓の上からさらに別の小窓を開いた状態）で Esc キーを押したとき、**最前面の小窓（または編集フォーム）だけが閉じ、背面の画面状態は維持される**。
   - **期待結果**:
     - 上記 7 つのモーダルすべて（`ProjectSettingsModal`, `OpenProjectModal`, `SaveProjectModal`, `CanvasSizeModal`, `SharedAssetLibraryModal`, `DepthCameraStudioModal`, `SnsBatchExportModal`）が共通の `registerModalEscapeHandler` と最新コールバック参照（`onCloseRef` など）で Esc スタックに接続される。
     - `SnsBatchExportModal` の二重 capture-phase Escape リスナーが除去され、LIFO スタック順序を破壊しない（かつ既存 `photo-sns-batch-440.test.ts` の単体検証が壊れる場合はハーネスまたは契約と整合させる）。
     - `ProjectSettingsModal`, `DepthCameraStudioModal`, `SnsBatchExportModal`, `shortcuts-help-modal`（`StudioOverlays.tsx`）の背景 `onMouseDown` で `event.target === event.currentTarget`（および処理中ガード）を確認して閉じる。
     - `OpenProjectModal`, `SaveProjectModal`, `CanvasSizeModal` の背景閉じも処理中（`busy`）を保護する。
     - `unsaved-guard-modal`（未保存破棄確認）は誤操作防止のため背景クリックでは閉じない仕様を維持し、処理中ボタンの無効配色のみ高コントラスト化する。

### シナリオ 3: 小窓内の選択中補助文・未選択行・無効ボタン・注記文字をはっきり読める

1. 制作者が「プロジェクト設定」で暗い画面表示を開き、選択中の解像度プリセット（1080p 横）と配置方針（余白保持）の説明文を確認する。
   - **期待結果**: 選択中カード内の補助文字が背景（`--accent-tint` 合成後）に対して **実測 4.5:1 以上**（`text-[var(--text-muted)]` の 4.31:1 を解消）。
   - アスペクト比プレビュー文字（`16:9`）が **10px 以上**。
2. 制作者が「SNS 一括展開・書き出し」で明るい画面表示を開き、未選択の展開先サイズ（例: X タイムライン横長）とプリセット切替ボタン・寸法ラベルを確認する。
   - **期待結果**: 未選択行のバッジが `opacity-75` による 4.01:1 を解消し、**実測 4.5:1 以上**。
   - 画面上の非幾何ボタン・バッジ・寸法・ラベル（`主要5種`, `全選択`, `1280×720`, `16:9` 等）が **10px 以上**。
3. 制作者が「保存」「プロジェクトを開く」「キャンバスサイズ変更」「SNS 一括展開」「ショートカット一覧／復旧バナー／未保存確認」の無効化された確定・副次ボタンを確認する。
   - **期待結果**: `disabled:opacity-40`/`45`/`50` をやめ、`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled` と `disabled:opacity-100` を用いる（または枠線なしボタンでは `border border-transparent` を予約し 2px のガタつきを起こさない）。

### シナリオ 4: 演出・色調パネルの欠けた色定義を補い、無効操作の読みにくさを解消する

1. 制作者がパーティクル層（`ParticleLayerPanel`）、パスのトリミング（`TrimPathPanel`）、Photo レベル・HSL（`PhotoLevelsHslPanel`）、連番画像書き出し（`ImageSequencePanel`）を明暗両テーマで開く。
   - **期待結果**: `src/styles/theme.css` に未定義の CSS 変数（`--bg-elevated`, `--border-strong`, `--status-success`）が対象ファイルから完全に解消され、実在するテーマトークン（`--bg-hover` / `--bg-active`、`--select-border-hover`、`--status-ok`）で選択背景・ホバー枠・完了通知が明暗両テーマで意図通り表示される。
2. 制作者がプリセット調整（`PresetTunerPanel`）、カラーホイール（`ColorWheelsPanel`）、PowerGrades（`PowerGradesGalleryPanel`）で無効状態のボタン（適用・貼り付け・スチル保存・リセット・一括適用など）を確認する。
   - **期待結果**: `disabled:opacity-40/45/50` + `disabled:text-[var(--text-muted)]` による低コントラストが解消され、明暗両テーマで高コントラスト無効トークン（`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled`、`disabled:opacity-100`）で判別できる。

### シナリオ 5: 回帰検証と除外事項

- `src/styles/theme.css` 以外で未定義 `var(--...)` を参照していないこと（PR `#619` 対象の `TrackMatteStudioModal.tsx` は本 PR 範囲外として明示除外）。
- 実ブラウザ（Chromium / `vite preview` 本番ビルド）で `1366×768` および `1920×1080` × Dark / Light テーマでコンソールエラー `0`・ページエラー `0`・横はみ出し `false`。
- `python3 scripts/arch-check.py && pnpm typecheck && pnpm lint && pnpm test && pnpm build` が全件通過すること。
- **除外する要素**: 幾何的に極小なキャンバス内目盛り・ルーラー数値・狭いグラフ内 SVG 補助ラベル、および未保存破棄確認モーダルの背景クリック閉鎖。
