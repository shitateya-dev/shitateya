# 利用者シナリオ: 日常編集ワークスペース・書き出し・型抜き画面の視認性とモーダル開閉統一（Issue #617）

## 背景と利用者
- **利用者**:
  1. タイムライン編集で型抜き（トラックマット）スタジオや時間基準ポップオーバーを日常的に開閉する映像編集者
  2. 写真・動画を書き出し設定モーダルおよびレンダーキューで一括納品する制作者
  3. 音声調整（Fairlight）・立体制作（3D スタジオ）・写真編集・タイムラインの各画面を Dark / Light 両テーマおよびデスクトップ（1920×1080）・ノートPC（1366×768）画面で操作する制作者
- **困りごと**:
  1. `TrackMatteStudioModal` が未定義の CSS 変数（`--bg-overlay`・`--border-strong`）を参照しているため、背景オーバーレイが完全透明（`rgba(0,0,0,0)`）になって裏のタイムラインと重なり、外枠は `currentColor` にフォールバックして Dark で白枠・Light で黒枠として浮く。さらに、背景クリックで閉じず、共通の Escape スタック（`registerModalEscapeHandler`）にも未登録のため、`isStudioBlockingModalOpen` による裏操作ブロックと他モーダル重なり時の開閉順が揃っていない。
  2. `ExportModal` は背景クリックで閉じず、`registerModalEscapeHandler` 経由の Escape スタックにも未登録である（内部バッジに `9px` 文字、フッターと本体に `disabled:opacity-40`〜`50` の無効ボタンが残る）。`SequenceTimebasePopover` も共通の Escape スタックを使わず直接 `window` の `keydown` を監視し、`z-[120]` で `z-50` モーダルより前面に描画されるうえ、外クリック `mousedown` が上層モーダル表示中でも発火し得る（`9px` / `9.5px` 文字も残る）。
  3. Light テーマの `FairlightRackPanel` で、選択中 EQ バンドの見出し（`バンド 1〜6`）が `selectedBand.colorHex`（`BAND_DEFAULT_PALETTE`）で直接描画され、**全 6 バンド**が Light 背景（`#f6f8fb` / `#ffffff`）で 4.5:1 未満（B1 `#e05a5a`: 3.42 / 3.63・Dark `#1e2024` でも **4.49:1**、B2: 2.42、B3: 2.11、B4: 2.34、B5: 2.99、B6: 2.70）となり判読できない（`eqBypassed` 時の `opacity-80` でさらに低下）。`PhotoViewport` のスマート吸着ライン見出し（`bg-[#d946ef] text-white`）も **3.46:1** と WCAG AA 基準（4.5:1）を下回る。
  4. `FairlightRackPanel`・`FairlightMixerConsole`・`Scene3DStudioPanel`・`MultiTrackTimeline`・`RenderQueuePanel`・`ExportModal`（フッターの `完了を消去`・`すべて書き出し開始`・`失敗分を再実行`・`キューへ追加` を含む）・`PhotoOptionBar`・`PhotoViewport`（空状態 CTA 等）・`LayersPanel` で、`disabled:opacity-25`〜`50` による極端な減光が働き、Dark / Light 双方で **1.7:1〜3.2:1** と読みづらい。
  5. 上記対象コンポーネントの操作ボタン・バッジ・補助ラベルに `10px` 未満の極小文字（`7px`〜`9.5px`）が混在し、ノートPC（1366×768）画面で判読性が落ちている。
- **達成したい状態**:
  1. `TrackMatteStudioModal` が既存モーダルと同じ半透明暗背景（`bg-black/65`）と標準枠線（`border-[var(--border-default)]`）で表示され、裏画面と明確に分離される。
  2. `TrackMatteStudioModal` と `ExportModal` は背景の `onMouseDown`（`event.target === event.currentTarget` のみ）および `registerModalEscapeHandler`（最新 `onCloseRef` 経由）で閉じられる。`ExportModal` は書き出し実行中に背景クリック・Escape で暗黙閉鎖されないよう、**開いている間は登録を解除せずハンドラ内で `isExportRunningRef` を見て抑止**する（`useStudioShortcuts.ts` の `studio.exportModalOpen` フォールバック経由の閉鎖も防ぐ）。`SequenceTimebasePopover` は `z-[45]`（`z-50` モーダルより背面）へ揃え、上層に別モーダル表示中は外クリックで閉じず、`registerModalEscapeHandler`（最新 `onCloseRef` 経由）で Escape スタックに参加する。
  3. 音声調整の全 6 バンド選択中見出し（バイパス時含む）、写真画面のスマート吸着見出し、および対象全コンポーネントの無効状態ボタンが Dark / Light 両テーマでコントラスト比 **4.5:1 以上** を満たす。
  4. 対象コンポーネントの**非幾何コントロール**（`button`・バッジ・メニュー・見出し・フォームラベル）の文字サイズを `10px` 以上へ揃え、1920×1080・1366×768 の双方で横はみ出しや文字切れが起きない。

## 操作の流れ（通常の入口）
1. **型抜きスタジオの開閉と視覚分離**
   - 編集者がタイムライン右インスペクタから「広画面でトラックマットスタジオを開く」を押す。
   - 半透明暗背景（`bg-black/65`）と標準枠線（`border-[var(--border-default)]`）でモーダルが裏画面から明瞭に分離して開く。
   - ダイアログ内でマウスを押したまま背景側へドラッグして離しても誤って閉じない。
   - 背景そのものを押すか、非編集要素フォーカス時に Escape キーを押すとスタジオが閉じる。
   - 別のモーダル（ショートカット一覧・未保存確認・他 `registerModalEscapeHandler` 登録モーダル）を上に開いた状態で Escape を押すと、上層だけが閉じ、型抜きスタジオは開いたまま保たれる。
   - 型抜きスタジオ表示中は `isStudioBlockingModalOpen` が `true` を返し、裏側の単キーショートカットが誤発火しない。
2. **書き出し設定と時間基準小窓の開閉**
   - 制作者がヘッダーの「書き出し」から書き出し設定モーダルを開く。
   - 書き出し実行中でないとき、背景そのものを `mousedown` するか、非編集要素フォーカス時に Escape を押すと閉じる。ダイアログ内や入れ子の `SnsBatchExportModal` 上で `mousedown` して外で離しても閉じない。
   - 書き出し実行中（`isExportRunning === true`）は、`registerModalEscapeHandler` を**登録したまま**ハンドラ内で no-op とし、背景 `mousedown`・Escape キーのいずれでも暗黙に閉じない（`×` / `閉じる` / `キャンセル` の各ボタンは既存の明示キャンセル／閉じる導線として現状維持する）。
   - ヘッダーの「プロジェクト設定」を押したときは既存のとおり `ExportModal` を閉じてから `ProjectSettingsModal` へ切り替わる（同時重ね表示は行わない）。
   - タイムライン左上の時間基準（`30fps` 等）ボタンでポップオーバーを開いたとき、`z-[45]` で `z-50` モーダルより背面に配置され、上層モーダル表示中は外クリック・Escape のいずれでも閉じない。自身が最前面で非編集要素フォーカス時に Escape を押すと閉じる。
3. **明暗両テーマでの見出し・無効ボタン視認性**
   - 制作者が Light / Dark 両テーマで、音声調整（Fairlight）の EQ バンド 1〜6 いずれかを選択（通常時およびバイパス時）し、カラー丸印と `--text-primary` の見出し（`バンド X（LABEL）`）が **4.5:1 以上** で読めることを確認する。
   - 写真画面のスマート吸着ライン見出し（`bg-[#a21caf] text-white`: 6.32:1）およびスマートガイド見出し（`bg-[#0ea5e9] text-[#0b1120]`: 6.79:1）が **4.5:1 以上** かつ `10px` 以上で読めることを確認する。
   - 対象画面の無効状態ボタン（`FairlightRackPanel`・`FairlightMixerConsole`・`Scene3DStudioPanel`・`MultiTrackTimeline`・`RenderQueuePanel`・`ExportModal` フッター／本体・`PhotoOptionBar`・`PhotoViewport`・`LayersPanel`）が `disabled:opacity-100` と `--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled` 系の高コントラスト控えめ配色で **4.5:1 以上**（かつ `cursor-not-allowed` で押せないことが明白）であることを確認する。
4. **ノートPC画面（1366×768）での文字サイズ・レイアウト確認**
   - 対象 11 ファイル（下記「文字サイズ監査の範囲」）の非幾何 UI 要素（ルーラー目盛り・SVG 内部座標目盛り・グラフ軸目盛りを除く `button` / バッジ / 見出し / ラベル）が `10px` 以上で表示され、1920×1080・1366×768 双方で横はみ出し 0 件であること。

## 迷い・失敗・境界条件
- **編集欄フォーカス時の Escape 境界（PR `#614` 待ち）**:
  - `src/app/useStudioShortcuts.ts` はオープン中 PR `#614` が変更中のため本 PR では編集しない。既存の `isEditableTarget`（入力欄／`select` フォーカス時は Escape も無視）は PR `#614` のスコープであり、本 PR では非編集要素フォーカス時の Escape スタック整合を保証する。
- **入れ子・重なり**:
  - `ExportModal` 内の `SnsBatchExportModal` は背景 `div` の内側描画のため、`event.target === event.currentTarget` チェックにより子モーダル操作・子モーダル背景クリックで親 `ExportModal` が閉じない。
  - `SequenceTimebasePopover` の外クリック `mousedown` は `document.querySelector('[role="dialog"][aria-modal="true"]')` が存在する場合は無視する。またポップオーバーが開いている間は `registerModalEscapeHandler` 参加により `isStudioBlockingModalOpen` が `true` となり、背後の再生（Space）や単キーが誤発火しない。
- **コールバック stale 参照の防止**:
  - `TrackMatteStudioModal` / `ExportModal` / `SequenceTimebasePopover` はすべて `onCloseRef` を用いて最新のクローズ関数を `registerModalEscapeHandler` に渡し、`open=false` またはアンマウント時に解除する。`ExportModal` のみ実行中保護のため `isExportRunningRef` も参照し、`open=true` の間は登録を維持する。
- **文字サイズ監査の範囲（除外対象を明記）**:
  - **対象（`10px` 以上に統一）**: `TrackMatteStudioModal` / `ExportModal` / `RenderQueuePanel` / `SequenceTimebasePopover` / `MultiTrackTimeline`（ツールバー・トラックヘッダー・クリップ操作バッジ・ステータス札）/ `FairlightRackPanel`（ツールバー・バンド選択・フィルタ・プリセット操作）/ `FairlightMixerConsole`（ツールバー・M/S/操作ボタン・ラベル）/ `Scene3DStudioPanel`（ツールバー・シーンツリー・照明ピル・キーフレーム操作ボタン）/ `PhotoViewport`（スマート吸着・ガイド見出し・オーバーレイ操作バッジ）/ `PhotoOptionBar`（ショートカット表示チップ）/ `LayersPanel`（フィルタ・種別・マスク・件数バッジ）。
  - **除外（幾何目盛り・狭い 18px 枠内等）**: `PhotoViewport` ルーラー原点 `px`（`18px` 枠内）、`FairlightMixerConsole` 狭幅メーター目盛り（`L/R`・フェーダー dB 目盛り・`PK`/`LUFS`）、`FairlightRackPanel` 狭幅 `w-7` 内 `GR` メーター数値、SVG グラフ・スペクトラムの `<text>` 軸数値（`text-[7.5px]`〜`text-[8px]`）、および極めて狭い `7px` 高さのオーディオフェード小ハンドル装飾（`MultiTrackTimeline` 内の `h-[7px]` オーバーレイ）は幾何レイアウト破綻を避けるため除外する。
- **並行 PR 非干渉**:
  - `#588`・`#614`・`#616` の変更ファイル（特に `src/app/useStudioShortcuts.ts`・`src/App.tsx`）には一切触れない。

## 外部から観測できる成功条件
1. **モーダル視覚分離と開閉統一**:
   - `TrackMatteStudioModal` の背景が `bg-black/65`・外枠が `border-[var(--border-default)]` となり、計算後背景色が `rgba(0, 0, 0, 0.65)` 相当であること。
   - `TrackMatteStudioModal` と `ExportModal`（待機時）が背景 `mousedown`（背景自身のみ）と Escape キーで閉じ、ダイアログ内 `mousedown` では閉じないこと。`ExportModal` 実行中は背景 `mousedown`・Escape キーの両方で閉じないこと。
   - `TrackMatteStudioModal` / `ExportModal` / `SequenceTimebasePopover` が `registerModalEscapeHandler` に登録され、上層ハンドラ存在時は Escape で下層が閉じず、`isStudioBlockingModalOpen` が `true` を返すこと。`SequenceTimebasePopover` は `z-[45]` で、モーダル表示中は外クリックで閉じないこと。
2. **明暗両テーマのコントラスト（WCAG AA 4.5:1 以上）**:
   - `FairlightRackPanel` の選択中 EQ バンド見出し（**全 6 バンド × 通常・バイパス × Dark/Light**）が 4.5:1 以上。
   - `PhotoViewport` のスマート吸着見出し（`#a21caf` + 白 = 6.32:1）およびスマートガイド見出し（`#0ea5e9` + `#0b1120` = 6.79:1）が 4.5:1 以上。
   - 対象全コンポーネントの主要無効ボタンが `disabled:opacity-100` と高コントラスト控えめトークンで **4.5:1 以上**（`cursor-not-allowed`）。
3. **文字サイズと画面収まり**:
   - 上記「対象」範囲の非幾何 UI 要素（ボタン・バッジ・見出し・ラベル）が `10px` 以上であること。
   - 1920×1080・1366×768 × Dark / Light 実画面確認でコンソールエラー 0 件・ページエラー 0 件・新規の横はみ出し 0 件であること。
4. **回帰ゼロ**:
   - `python3 scripts/arch-check.py` / `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build` がすべて成功すること。

## ボーイスカウト整理の確認記録
- 並行 PR（`#588`, `#614`, `#616`）との重複ゼロを確認済み。
- 各問題は配色・無効状態クラス・文字サイズ・既存 `registerModalEscapeHandler` への登録漏れ・`z-index` 不整合に閉じており、層境界や状態設計の変更を伴わないため、別 Issue での先行ボーイスカウト整理は **不要**（局所対応）と判断した。
