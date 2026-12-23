# 利用者シナリオ: 設定集・年表・数値調整スライダー・窓操作・音声調整・タイムライン・写真補正パネルの視認性と無効状態の明確化（Issue #649）

## 対象者・利用状況

静止画の補正・合成と動画編集・世界観設定管理を 1 つの作業画面で仕上げる制作者が、暗めの表示配色（Dark）と明るめの表示配色（Light）を切り替えながら、ノート画面幅（1366×768）および大画面（1920×1080）で以下の対象領域を操作する場面を対象とする。

### 対象 15 ファイル（進行中 PR #636・#644・#646・#648 と完全非重複）

| 分類 | 対象ファイル |
| :--- | :--- |
| 設定集・上部ワークスペース | `src/features/bible/WorldBibleWorkspace.tsx` |
| 設定集・項目種別バッジ定義 | `src/features/bible/worldBibleEngine.ts` |
| 設定集・場面割り当て範囲バッジ定義 | `src/features/bible/shotCastingEngine.ts` |
| 設定集・年表／時系列パネル | `src/features/bible/StoryTimelinePanel.tsx` |
| 共通・数値調整スライダー | `src/features/inspector/InspectorSlider.tsx` |
| ウィンドウ枠・閉じる操作 | `src/app/WindowChrome.tsx` |
| 動画・音声ミキサーパネル | `src/features/timeline/AudioMixerPanel.tsx` |
| 動画・マルチトラックタイムライン | `src/features/timeline/MultiTrackTimeline.tsx` |
| 音声・オートメーション調整パネル | `src/features/audio/AudioAutomationEnvelopePanel.tsx` |
| 写真・遠近ゆがみパネル | `src/features/photo/PerspectiveWarpPanel.tsx` |
| 写真・床反射パネル | `src/features/photo/GroundReflectionPanel.tsx` |
| 写真・レンズ／遠近補正パネル | `src/features/photo/LensPerspectivePanel.tsx` |
| 写真・レイヤー効果パネル | `src/features/photo/LayerStylesPanel.tsx` |
| 写真・ゆがみパネル | `src/features/photo/LiquifyPanel.tsx` |
| 写真・細部／かすみ除去パネル | `src/features/photo/PhotoDetailDehazePanel.tsx` |

※ 調査確認済みの前提（`origin/main` = `fd7c5b4` 時点）：
- `WorldBibleWorkspace.tsx` にはタブ件数バッジの `9px` 表示が 6 箇所、警告バッジの固定 `amber-500` 配色（1 箇所）、元に戻す／やり直す操作の `disabled:opacity-35`（2 箇所）が残っている。
- `worldBibleEngine.ts`（項目種別 9 箇所）と `shotCastingEngine.ts`（範囲・除外 6 箇所）は固定 Tailwind パレット（`sky-500/15`・`amber-500/15`・`emerald-500/15` 等）と `--badge-*-fg` の組み合わせになっており、Light テーマの `--bg-panel`（`#f6f8fb`）上で「商品」「世界のルール」「カット例外」等のコントラスト比が WCAG AA（4.5:1）を下回る（約 3.93:1）。
- `InspectorSlider.tsx` は `disabled` 時に親 `<div>` へ `opacity-50` を当てて枠・ラベル・値・スライダーごと半透明化している。
- `WindowChrome.tsx`（閉じるボタン hover）、`AudioMixerPanel.tsx`（トラック消音・マスター消音）、`MultiTrackTimeline.tsx`（トラック消音）に `bg-[var(--status-danger)] text-white` が残っている。また `AudioMixerPanel.tsx` / `MultiTrackTimeline.tsx` には `bg-[var(--status-warn)] text-[#141518]` や `text-[var(--status-danger)]` も混在している。
- 進行中 PR #636 / #644 / #646 / #648 の変更ファイルおよび Rust 側・`packaging/` は本 PR の対象外とする。

## 通常の入口と一連の利用経過

1. **設定集を開き、タブ件数・警告・種別／範囲ラベル・Undo/Redo を操作する**
   - 制作者が設定集ワークスペースを開き、相関図・舞台地図・年表・場面割り当て・版管理・整合性検査タブの件数バッジや見本未検出バッジを確認する。
   - Dark / Light どちらでも全タブ件数バッジ・警告バッジ・種別ラベル（人物・組織・国・文化・世界のルール・衣装・場所・小物・商品・画風・ブランド）・範囲ラベル（シリーズ・作品・各話・場面・カット例外・除外）の文字が **10px 以上** かつ α 合成後の実背景で **コントラスト比 4.5:1 以上** で読めること。
   - 元に戻す／やり直すボタンが履歴なし（無効）のとき、半透明透過（`opacity-35`）にならず、不透明な無効色トークン（`--select-bg-disabled` / `--select-fg-disabled` / `--select-border-disabled`）と禁止カーソルで表示されること。
   - 年表・時系列パネルでも極小文字・薄い無効ボタンを解消し、一覧・追加・編集ボタンの状態が判別できること。

2. **共通の数値調整スライダーが無効状態の場面を見る**
   - 対象レイヤー／クリップ未選択やロック時など、数値調整つまみ（`InspectorSlider`）が `disabled` になる場面で、親要素ごと薄く透過（`opacity-50`）せず、ラベル・現在値表示・リセットボタン・トラック・つまみの各要素が不透明な無効状態の色と禁止カーソルで表示され、現在の数値と項目名がはっきり読めること。
   - 有効状態へ戻したとき（`disabled={false}`）、無効色トークンが残らず通常色・強調色へ復帰すること。

3. **ウィンドウを閉じる・音声トラックを消音／ソロ・削除系操作を行う**
   - ウィンドウ右上の閉じるボタンへカーソルを合わせたとき、`bg-[var(--status-danger)]` 上の文字色が固定 `text-white` ではなくテーマに応じた `--status-danger-on-solid` になり、Dark / Light 両方で **4.5:1 以上**（実際は Dark で `#111318` on `#e05a5a`、Light で `#ffffff` on `#991b1b`）で明瞭に見えること。
   - 音声ミキサーおよびマルチトラックタイムラインの消音（M）・マスター消音・ソロ（S）ボタンが、危険・警告の専用文字色トークン（`--status-danger-on-solid` / `--status-warn-on-solid`）を用い、どちらのテーマでも見分けられること。
   - 音声ミキサーの極小文字（7px〜9px のラベル・単位・dB 表示等）が 10px 以上へ引き上げられ（※ 装飾目的の SVG・極狭メーター目盛りの視認性を損なわない範囲は最小調整で担保し、例外があれば明記する）、パネル内の危険色テキストや固定 16 進背景色もテーマ変数へ統一されていること。

4. **音声オートメーション・写真補正 6 パネルで条件付き表示・無効状態・強調色を確認する**
   - 制作者が音声オートメーション調整パネルおよび写真補正 6 パネル（遠近ゆがみ・床反射・レンズ補正・レイヤー効果・ゆがみ・細部／かすみ除去）を開き、対象未選択／処理中／OFF の状態と有効状態を切り替える。
   - 非幾何 UI 文字がすべて **10px 以上** であること。
   - `disabled:opacity-*` が残らず、ボタン・入力欄・選択欄が不透明な無効トークン＋禁止カーソル＋通常時の `border` 予約で描画されること。
   - `bg-[var(--accent-tint)]` 上の文字色にコントラスト不足になりやすい `text-[var(--accent-focus)]` を置かず、Light / Dark 両方で **4.5:1 以上** を満たす `--tone-blue-fg` 等または `--text-primary` を用いること。
   - 危険系テキスト（`text-[var(--status-danger)]`）が薄い赤背景やパネル上で沈まないよう `--btn-danger-fg` へ揃えること。

5. **Dark → Light → Dark 切替と 2 サイズでの表示整合を確かめる**
   - 1366×768（ノート PC）および 1920×1080（大画面）の双方で、Dark / Light 両方の実 Chromium 画面において致命的な重なり・はみ出し・文字切れ・コンソールエラー・未処理ページエラーが 0 件であること。

## 外部から観測する完了条件

1. **最小文字サイズ**：対象 15 ファイルにおいて、非幾何 UI 文字の `< 10px`（`text-[7px]`〜`text-[9.5px]`）が残っていないこと（`AudioMixerPanel.tsx` の物理幅が極めて狭い VU メーター内目盛りなど、UI テキストではない極小装飾・ゲージ要素を例外とする場合はテスト上で対象行・理由を明示的に記録すること）。
2. **無効状態の不透明表現と親透過ラッパー撤去**：
   - 対象 15 ファイルに `disabled:opacity-<100` が残っていないこと。
   - `InspectorSlider.tsx` の親 `<div>` に `disabled` 用の `opacity-50` が残っておらず、無効時ラベル・値・スライダーが不透明な無効トークンで描画されること。
   - `disabled:border-*` を持つ全要素、および `bg-[var(--accent-focus)]` / `bg-[var(--status-danger)]` の主要ボタン（複数行テンプレートリテラルを含む全 JSX `className` ブロック）に通常時のベース `border` が予約されていること。
3. **コンパイル済み Tailwind v4 CSS カスケード順（CI 独立）**：
   - テスト内で `os.tmpdir()` 配下の一時ディレクトリへ `vite build --outDir <tmp>` を実行し、`finally` で必ず後始末すること（`dist/` 事前存在に依存しないこと）。
   - 生成された実 CSS において、`.disabled:border-*` > `.border-transparent`、`.disabled:bg-*` > `.bg-[var(--accent-focus)]`、`.disabled:text-*` > `.text-[var(--accent-on-solid)]` の相対出現順を検証すること。
4. **コントラスト比（Dark / Light・α 合成後）**：
   - `worldBibleEngine.ts` 全 12 種別の `badgeClass` と `shotCastingEngine.ts` 全 5 範囲＋除外＋未設定のバッジについて、Dark / Light 両方で `--bg-panel`・`--bg-surface` 上の α 合成後コントラスト比が **4.5:1 以上（WCAG AA）** であること。
   - `WindowChrome.tsx` / `AudioMixerPanel.tsx` / `MultiTrackTimeline.tsx` で `bg-[var(--status-danger)]` / `hover:bg-[var(--status-danger)]` と `text-white` の併用が 0 件であり、`--status-danger-on-solid` および `--status-warn-on-solid` のコントラスト比が Dark / Light 双方で **4.5:1 以上** であること。
   - `PerspectiveWarpPanel.tsx` / `GroundReflectionPanel.tsx` / `LensPerspectivePanel.tsx` / `LayerStylesPanel.tsx` / `LiquifyPanel.tsx` / `PhotoDetailDehazePanel.tsx` において `bg-[var(--accent-tint)]` と `text-[var(--accent-focus)]` の併用が 0 件であること。
5. **条件付き `renderToStaticMarkup` と回帰検出力**：
   - `WorldBibleWorkspace`（各タブ件数バッジ・警告バッジ・Undo/Redo 無効）、`InspectorSlider`（`disabled={true}` / `disabled={false}` / `isModified={true}`）、`WindowChrome`、`AudioMixerPanel`（track muted/solo・master muted・clipping・excludedByPreset）、および写真補正パネルの条件付き描画を含め `renderToStaticMarkup` で検証すること。
   - **実装前 FAIL → 実装後 PASS** を確認すること。
6. **全品質ゲートと実ブラウザ検証**：
   - `python3 scripts/arch-check.py && pnpm typecheck && pnpm lint && pnpm test && pnpm build` が全通過すること。
   - 実 Chromium の変更前後スクリーンショット（1366×768 & 1920×1080、Dark & Light、コンソール／ページエラー 0 件、赤枠・日本語吹き出し付き）を PR 本文へ添付すること。

## 対象外（本 Issue で変更しない範囲）

- 進行中 PR（#636・#644・#646・#648）が編集しているファイル
- バックエンド処理（Rust / Tauri / `packaging/`）
- タイムラインクリップ本体の常時暗色トラックバー配色や、装飾用・幾何目盛り用の `opacity-*`（ミュートクリップ半透明演出等の状態表現で、無効コントロールではない箇所）
- 既存機能の計算ロジック・データ保存形式の変更
