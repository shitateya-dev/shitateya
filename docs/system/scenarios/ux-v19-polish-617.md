# 利用者シナリオ: 日常編集ワークスペース・書き出し・型抜き画面の視認性とモーダル開閉統一（Issue #617）

## 背景と利用者
- **利用者**:
  1. タイムライン編集で型抜き（トラックマット）スタジオや時間基準ポップオーバーを日常的に開閉する映像編集者
  2. 写真・動画を書き出し設定モーダルおよびレンダーキューで一括納品する制作者
  3. 音声調整（Fairlight）・立体制作（3D スタジオ）・写真編集・タイムラインの各画面を Dark / Light 両テーマおよびデスクトップ（1920×1080）・ノートPC（1366×768）画面で操作する制作者
- **困りごと**:
  1. `TrackMatteStudioModal` が未定義の CSS 変数（`--bg-overlay`・`--border-strong`）を参照しているため、背景オーバーレイが完全透明になって裏のタイムラインと重なり、外枠も強調されない。さらに、背景クリックで閉じず、共通の Escape スタック（`registerModalEscapeHandler`）にも未登録のため、他モーダルと重なった際の開閉順と `isStudioBlockingModalOpen` による裏操作ブロックが揃っていない。
  2. `ExportModal` は背景クリックで閉じず、`registerModalEscapeHandler` 経由の Escape スタックにも未登録である（また内部バッジに `9px` 文字が残る）。`SequenceTimebasePopover` も共通の Escape スタックを使わず直接 `window` の `keydown` を監視しているため、他モーダルが上に重なったときの Escape 順が統一されない（`9px` / `9.5px` 文字も残る）。
  3. Light テーマの `FairlightRackPanel` で、選択中 EQ バンドの見出し（例: `バンド 4（MID）`）が暗色向け固定緑（`#3fb97a`）で描画され、明るい背景に対してコントラスト比 **2.34:1** と判読できない。`PhotoViewport` のスマート吸着ライン見出し（`bg-[#d946ef] text-white`）も **3.46:1** と WCAG AA 基準（4.5:1）を下回る。
  4. `FairlightRackPanel`（`戻す`・`やり直す`・`DSP 貼付`・`適用` 等）、`Scene3DStudioPanel`（`前キー`・`次キー`・`削除`・`戻す`・`やり直す`）、`MultiTrackTimeline`（`削除`・`詰めて削除`・`隙間詰め`）、`RenderQueuePanel`（`待機ジョブへ一括適用`・`完了を消去`・`すべて書き出し開始`・行操作ボタン）で、`disabled:opacity-35`〜`50` による極端な減光が働き、Dark / Light 双方で **1.7:1〜3.2:1** と非常に読みづらい。
  5. 上記対象コンポーネント（`TrackMatteStudioModal` / `ExportModal` / `RenderQueuePanel` / `SequenceTimebasePopover` / `MultiTrackTimeline` / `FairlightRackPanel` / `FairlightMixerConsole` / `Scene3DStudioPanel` / `PhotoViewport` / `PhotoOptionBar` / `LayersPanel`）の操作ボタン・バッジ・補助ラベルに `10px` 未満の極小文字（`7px`〜`9.5px`）が混在し、ノートPC（1366×768）画面で判読性が落ちている。
- **達成したい状態**:
  1. `TrackMatteStudioModal` が既存モーダルと同じ半透明暗背景（`bg-black/65`）と標準枠線（`border-[var(--border-default)]`）で表示され、裏の画面と明確に分離される。
  2. `TrackMatteStudioModal` と `ExportModal` は背景の `onMouseDown`（`event.target === event.currentTarget` のみ・ダイアログ内からドラッグして外で離した誤操作を防止）および `registerModalEscapeHandler`（最新 `onCloseRef` 経由）で閉じられる。`SequenceTimebasePopover` も `registerModalEscapeHandler`（最新 `onCloseRef` 経由）で Escape スタックに参加し、上層モーダルがある間は裏側を閉じない。
  3. 音声調整の選択中 EQ バンド見出し、写真画面のスマート吸着見出し、および対象とした無効状態ボタンが Dark / Light 両テーマでコントラスト比 **4.5:1 以上** を満たす。
  4. 対象コンポーネントの主要操作ボタン・バッジ・補助ラベルが `10px` 以上に揃い、1366×768 画面でも横はみ出しや文字切れが起きない。

## 操作の流れ（通常の入口）
1. **型抜きスタジオの開閉と視覚分離**
   - 編集者がタイムライン右インスペクタから「広画面でトラックマットスタジオを開く」を押す。
   - 半透明暗背景（`bg-black/65`）と標準枠線でモーダルが裏画面から明瞭に分離して開く。
   - ダイアログ内でマウスを押したまま背景側へドラッグして離しても誤って閉じない。
   - 背景そのものを押すか、Escape キーを押すとスタジオが閉じる。
   - 別のモーダル（ショートカット一覧や未保存確認など）を上に開いた状態で Escape を押すと、上のモーダルだけが閉じ、型抜きスタジオは開いたまま保たれる。
   - 型抜きスタジオ表示中は `isStudioBlockingModalOpen` が `true` を返し、裏側の写真・タイムライン単キーショートカットが誤発火しない。
2. **書き出し設定と時間基準小窓の開閉**
   - 制作者がヘッダーの「書き出し」から書き出し設定モーダルを開く。
   - 書き出し実行中でないとき、背景を押すか Escape キーを押すと閉じる。書き出し実行中に背景を押しても意図せず閉じない（中止操作を妨げない）。
   - ダイアログ内からドラッグして背景上で離しただけでは閉じない。
   - 書き出し設定から「プロジェクト設定」を重ねて開いた際、Escape キーは上層の小窓から順に閉じる。
   - タイムライン左上の時間基準（`30fps` 等）ボタンでポップオーバーを開いたとき、他のモーダルが重なっていれば Escape で上層のみが閉じ、ポップオーバー自身が最前面のときだけ Escape で閉じる。
3. **明暗両テーマでの見出し・無効ボタン視認性**
   - 制作者が Light テーマおよび Dark テーマに切り替え、音声調整（Fairlight）の EQ バンド選択中見出し（`バンド 4（MID）` 等）と写真編集のスマート吸着見出しを確認する。いずれのテーマでも背景と文字の明暗比が **4.5:1 以上** である。
   - 履歴が空・未選択・キュー空など各操作が無効な状態で、音声調整ツールバー（`戻す`・`やり直す`・`DSP 貼付`・`適用`）、3D スタジオ（`戻す`・`やり直す`・`前キー`・`次キー`・`削除`）、タイムライン（`削除`・`詰めて削除`・`隙間詰め`）、レンダーキュー（`待機ジョブへ一括適用`・`完了を消去`・`すべて書き出し開始`・行移動／削除ボタン）を確認する。無効と分かる控えめさを保ちつつ、Dark / Light 双方で **4.5:1 以上** の文字コントラストで操作名を読める。
4. **ノートPC画面（1366×768）での文字サイズ・レイアウト確認**
   - 対象コンポーネントの操作ボタン・バッジ・補助ラベルが `10px` 以上（`text-[10px]` 以上）で表示され、1920×1080 および 1366×768 の双方でツールバーやモーダル内の横はみ出し・文字切れがない。

## 迷い・失敗・境界条件
- **モーダル閉鎖の誤操作防止**:
  - `ExportModal` と `TrackMatteStudioModal` の背景閉じは `onClick` ではなく `onMouseDown` で `event.target === event.currentTarget` を検証し、ダイアログ内部のスライダー・テキスト選択ドラッグが背景上へ抜けた際の誤閉鎖を防ぐ。
  - `ExportModal` が書き出し実行中（`isExportRunning === true`）のときは、背景クリックおよび Escape キーによる暗黙の閉鎖を止め、利用者の明示的な中止操作を守る。
- **コールバック stale 参照の防止**:
  - `TrackMatteStudioModal` / `ExportModal` / `SequenceTimebasePopover` のいずれも `onCloseRef` を介して最新のクローズ関数を `registerModalEscapeHandler` へ登録する。アンマウント時・`open=false` 時に必ず登録解除し、メモリリークや二重実行を残さない。
- **書き出し実行状態と Escape の優先順位**:
  - `ExportModal` が閉じている間は登録解除し、`ExportModal` が開いている間だけ登録する。上層に別モーダル（`ProjectSettingsModal`・`ShortcutsModal`・未保存確認）がある場合はスタック後入れ先出しの原則により上層が先に閉じる。
- **対象外・非干渉境界**:
  - オープン中 PR（`#588`, `#614`, `#616`）が編集するファイルには一切触れない。
  - `PhotoViewport` のルーラー目盛り（`0`, `200`, `px` のような狭い `18px` ルーラー枠内の幾何目盛り）や SVG グラフ内部の極小座標目盛りは、レイアウト破綻や重なりを避けるため機械的な一括拡大を行わず、**操作ボタン・バッジ・見出し・ラベル** を中心に `10px` 以上へ整える。
  - `src/app/useStudioShortcuts.ts` は PR `#614` が変更中のため編集しない（既存の `registerModalEscapeHandler` API をそのまま利用する）。
- **無効ボタンの視覚的区別**:
  - コントラストを `4.5:1` 以上へ上げても、`cursor-not-allowed`・控えめな背景／枠線／`--text-muted` 配色により、押せる通常ボタンと一目で区別できることを保つ。

## 外部から観測できる成功条件
1. **モーダル視覚分離と開閉統一**:
   - `TrackMatteStudioModal` の背景が `bg-black/65` 相当の半透明暗背景・外枠が `--border-default` になり、裏画面と混ざらないこと。
   - `TrackMatteStudioModal` と `ExportModal`（待機時）が背景 `mousedown`（背景自身のみ）と Escape キーで閉じ、ダイアログ内 `mousedown` では閉じず、書き出し実行中は背景クリック／Escape で閉じないこと。
   - `TrackMatteStudioModal` / `ExportModal` / `SequenceTimebasePopover` が `registerModalEscapeHandler` に登録され、上層に別ハンドラがある間は Escape で下層が閉じず、`isStudioBlockingModalOpen` も正しく `true` を返すこと。
2. **明暗両テーマのコントラスト（WCAG AA 4.5:1 以上）**:
   - Light / Dark 両テーマで、`FairlightRackPanel` の選択中 EQ バンド見出し、`PhotoViewport` のスマート吸着見出し、および対象画面の無効状態ボタン（`FairlightRackPanel` / `Scene3DStudioPanel` / `MultiTrackTimeline` / `RenderQueuePanel`）の実効コントラスト比が **4.5:1 以上** であること。
3. **文字サイズと画面収まり**:
   - 対象画面の主要ボタン・バッジ・ラベルの文字サイズが `10px` 以上であり、`1920×1080` および `1366×768` × Dark / Light 両テーマの実画面確認でコンソールエラー 0 件・ページエラー 0 件・新規の横はみ出し 0 件であること。
4. **回帰ゼロ**:
   - `python3 scripts/arch-check.py` / `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build` がすべて成功すること。

## ボーイスカウト整理の確認記録
- 対象コンポーネント群と並行 PR（`#588`, `#614`, `#616`）の変更ファイルを確認し、重複ゼロであることを検証済み。
- 各問題は配色・無効状態クラス・文字サイズ・既存 `registerModalEscapeHandler` への登録漏れに閉じており、層境界や状態設計の変更を伴わないため、別 Issue での先行ボーイスカウト整理は **不要**（局所対応）と判断した。
