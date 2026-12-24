# 利用者シナリオ：写真書き出し前検査・出力シャープニング・色空間・個人情報除去＆形式別予想容量比較スタジオ（Issue #1383）

## 対象と前提
- 対象利用者：写真編集者・Web／SNS 運用担当者・商業印刷デザイナー
- 対象画面：写真ワークスペースの「切り抜き・傾き補正」セクション（`CropStraightenPanel`）末尾に初期折りたたみで配置する「書き出し前チェックスタジオ」パネル（`PhotoExportPreflightStudioPanel`）
- 対象変更範囲（計 6 ファイル限定・ZERO-RUST）：
  1. `docs/system/scenarios/photo-export-preflight-1383.md`（本シナリオ定義）
  2. `src/features/photo/photoExportPreflightEngine.ts`（純粋リサイズ・出力シャープニング応答・色空間／個人情報メタデータ監査・4 形式予想容量比較・リアルタイム SVG 2 種・4 形式書き出し・厳格 JSON スキャナ／サニタイズ）
  3. `src/features/photo/photoExportPreflightStore.ts`（`projectId` 可逆タグ付き分離永続化・通常／隔離キー分離・50 段 Undo/Redo・完全両キー 3 点ロールバック）
  4. `src/features/photo/PhotoExportPreflightStudioPanel.tsx`（初期折りたたみ UI・隔離バナー常時可視・確認モーダル・LIFO Escape・`FileReader` 世代管理・`blob:` 3 点検証・ボタン／`<select>` 両側キーボードガード）
  5. `src/features/photo/CropStraightenPanel.tsx`（末尾への `<PhotoExportPreflightStudioPanel ... />` 最小配置のみ）
  6. `src/scenarios/photo-export-preflight-1383.test.ts`（React 19 `createRoot` + `<StrictMode>` + `act` を含む S1〜S7 定量実テスト）
- 対象外・保護範囲：
  - Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。
  - 並行作業中の他 PR 領域（`src/features/topbar/`・`src/features/scopes/`・`src/features/audio/`・`src/features/color/`・`src/features/timeline/`・`src/features/cel_timesheet/`・`src/features/scene3d/`・`src/features/storyboard/`・`TopBar.tsx`・`LayersPanel.tsx`）は一切変更しない。
  - 既存の切り抜き・傾き補正機能および既存テスト（`crop-straighten-live-wire`・`crop-straighten-presets-857`・`photo-crop-straighten` 等）の全契約を維持する。
- ボーイスカウト確認結論：**不要（局所最小追加のみ）**。`CropStraightenPanel.tsx` の既存振る舞い・公開契約・状態境界は変更せず、末尾に独立した書き出し前検査サブパネルを 1 要素マウントするのみで収まるため、先行の構造整理 Issue 切り出しは不要と判断する。

## シナリオ 1（S1）：4 用途プロファイル・リサイズ・出力シャープニング・色空間・メタデータ・形式設定
1. 利用者は「切り抜き・傾き補正」セクション末尾の「書き出し前チェックスタジオ」を展開する。
2. 4 種の出力用途プロファイルを切り替えられる。
   - `web_screen_72ppi`（Web 公開・72ppi 基準・sRGB / Display P3 推奨・GPS 除去必須）
   - `social_sns_compressed`（SNS 投稿・sRGB 必須・長辺 2048px 推奨・GPS および機材シリアル除去必須）
   - `print_glossy_300ppi`（光沢商業印刷・300ppi 基準・Adobe RGB / Display P3 対応）
   - `print_matte_300ppi`（マット紙印刷・300ppi 基準・強めの出力シャープニング許容）
3. 以下の全設定を操作・検証でき、範囲外数値・非有限数値・文字列数値・制御文字・未知キー・必須項目欠落は決定論的に拒否して既存状態を壊さない。
   - 元画像寸法 `sourceWidthPx` / `sourceHeightPx`：`64..20000`（整数）
   - 出力寸法 `targetWidthPx` / `targetHeightPx`：`16..20000`（整数）
   - アンシャープマスク適用量 `usmAmountPct`：`0..500`
   - アンシャープマスク半径 `usmRadiusPx`：`0.1..10.0`
   - アンシャープマスクしきい値 `usmThreshold`：`0..64`
   - ターゲット色空間 `targetColorSpace`：`srgb` | `display_p3` | `adobe_rgb`
   - ICC プロファイル埋込 `embedIccProfile`：`boolean`
   - GPS 位置情報除去 `stripGps`：`boolean`
   - 機材シリアル除去 `stripDeviceSerial`：`boolean`
   - 著作権情報保持 `keepCopyright`：`boolean`
   - 書き出し形式 `exportFormat`：`png` | `jpeg` | `webp` | `avif`
   - 書き出し品質 `qualityPct`：`10..100`
   - ビット深度 `bitDepth`：`8 | 16`
   - 出力ジョブラベル `jobLabel`：任意の安全文字列（最大 120 文字・制御文字不可）
   - 見本 ID `sampleId`：6 種プロ書き出し見本またはカスタム識別子

## シナリオ 2（S2）：厳密定量計算・単調性保証・6 種プロ見本・合否監査
1. **リサイズ・歪み・エイリアシング判定（`evaluatePhotoExportPreflight`）**：
   - 拡大縮小率 `scaleRatio = max(targetWidthPx / sourceWidthPx, targetHeightPx / sourceHeightPx)`
   - アスペクト歪み率 `aspectDriftPct = abs((targetW/targetH) - (srcW/srcH)) / (srcW/srcH) * 100`
   - `scaleRatio > 2.0` は過拡大 **`fail`**、`1.25 < scaleRatio <= 2.0` は軽度拡大 **`warn`**。
   - `scaleRatio < 0.25` かつ高半径シャープ（`usmRadiusPx >= 1.5`）時はナイキストエイリアシング危険として **`warn`**。
   - `aspectDriftPct > 2.0` は歪み **`warn`**、`> 10.0` は歪み **`fail`**。
   - `social_sns_compressed` で長辺 `> 2048px` は推奨超過 **`warn`**。
2. **アンシャープマスク（USM）1D ステップエッジ応答・ハロ単調性保証**：
   - 1D ステップエッジ（0.25 → 0.75、21 点サンプル：`x = -10..+10` px）に対し、物理ガウシアンぼかしとの差分を用いたアンシャープマスク応答曲線を決定論的に算出する。
   - ピークオーバーシュート `haloOvershootPct` および白飛びクリップ危険率 `highlightClipPct` を算出する。
   - `usmAmountPct === 0` のとき **`haloOvershootPct === 0`**（厳密 `0.0%`）。
   - 同一半径・同一条件で `usmAmountPct` を増やすほど `haloOvershootPct` は**単調非減少**であり、`usmThreshold === 0` のときは `0 → 50 → 100 → 200 → 350 → 500` で**厳密単調増加**する。
   - 過度なハロ（プロファイル別の許容上限超過、例：Web/SNS/光沢印刷で `> 18%` は `warn`、`> 32%` は `fail`；マット印刷は強め許容で `> 28%` は `warn`、`> 45%` は `fail`）を独立に判定する。
3. **色空間＆個人情報メタデータ監査**：
   - Web/SNS 用途で `targetColorSpace === "adobe_rgb"` は未変換 **`fail`**。
   - `embedIccProfile === false` かつ広色域（`display_p3` / `adobe_rgb`）は **`fail`**。
   - `social_sns_compressed` で `targetColorSpace !== "srgb"` は **`warn`**（`adobe_rgb` は上記 `fail` を優先）。
   - 公開用途（`web_screen_72ppi` / `social_sns_compressed`）で `stripGps === false` は **`fail`**。
   - `social_sns_compressed` で `stripDeviceSerial === false` は **`fail`**（`web_screen_72ppi` は `warn`）。
   - 印刷用途（`print_glossy_300ppi` / `print_matte_300ppi`）で長辺 `300ppi` 換算の解像度不足や低品質圧縮は警告する。
4. **4 形式（PNG / JPEG / WebP / AVIF）予想容量比較＆単調性保証**：
   - 同一画素数・同一品質・同一ビット深度において、常に **`avif < webp < jpeg < png`** の相対圧縮効率が成立する。
   - `qualityPct` を `10 → 30 → 60 → 85 → 100` へ引き上げると、各形式の予想容量 `estimatedKiB` が**厳密単調増加**し、削減率 `reductionPct`（対非圧縮基準または対 PNG 基準）が整合する。
   - `bitDepth === 16` の予想容量は `bitDepth === 8` より厳密に大きい。
5. **6 種プロ書き出し見本（単一確定期待値）**：
   - `web_hero_avif_pass`（Web 公開 AVIF・sRGB・ICC 埋込・GPS／シリアル除去済）：**`pass`**
   - `sns_portrait_webp_pass`（SNS 投稿 WebP・長辺 2048px・sRGB・GPS／シリアル除去済）：**`pass`**
   - `print_glossy_p3_pass`（光沢商業印刷 300ppi・Display P3・ICC 埋込・適正シャープ）：**`pass`**
   - `print_matte_adobe_pass`（マット紙印刷 300ppi・Adobe RGB・ICC 埋込・強めシャープ許容）：**`pass`**
   - `oversharpen_upscale_warn`（軽度拡大＋強めシャープ警告テスト）：**`warn`**
   - `gps_leak_adobe_web_fail`（SNS 向け Adobe RGB 未変換＋GPS 残存＋2.5 倍過拡大破綻テスト）：**`fail`**

## シナリオ 3（S3）：リアルタイム SVG 2 種・4 形式書き出し＆無害化
1. パラメータ変更に連動して、パネル内の 2 種類のリアルタイム SVG が即座に再描画される。
   - **1D ステップエッジ出力シャープニング応答＆ハロ安全帯プロファイル図**：元ステップ・応答曲線 21 点・オーバーシュート安全帯・ピーク値。
   - **4 形式（PNG / JPEG / WebP / AVIF）予想ファイル容量比較＆色域カバー率バー図**：形式別予想容量バー・選択中形式ハイライト・sRGB/P3/Adobe RGB 色域カバー率比較。
2. 4 形式の書き出し境界とサニタイズを厳密に検証する。
   - **JSON 書き出しプリフライトパック**：往復検証可能な形式・バージョン・設定・評価結果・4 形式容量一覧・監査指摘一覧。
   - **CSV 形式別容量＆監査表**：単一 UTF-8 BOM `\uFEFF` のみ先頭付与。**ローカルパス除去 → 数式中和**の順で処理し、`0x0020` / `0x2060` をスキップする一方 `\t` / `\r` / `\n` はスキップせず先頭危険文字として `'` 中和する。純負数免除は `str[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(str)` のみ。ローカルパス（`file://[^\s"'<>]*`・Windows・UNC・POSIX）を単一パス `/gi` で除去し、`https://` / `http://` / `v1.0` / `1/2` は保持する。
   - **Markdown 書き出しプリフライト仕様書**：**先パス除去 → HTML 文字参照復号（`amp`/`colon`/`tab`/`newline`/`nbsp`/数値/サロゲート/二重/C0-C1）＋不可視文字除去（`0x2060..0x2069` 含む）を最大 8 回反復（未収束は fail-closed）**。タブ／改行挟み込み危険スキーム（`javascript:` / `vbscript:` / `data:`）を中和し、コードフェンス（```` ``` ```` / `~~~`）を無害化し、`<` / `>` / `|` をエスケープし、非有限数値は `"—"` とする。
   - **SVG 書き出し**：解決済み `#RRGGBB` HEX のみを使用し、`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / `<image` / `<use` / `href=` / `xlink:href=` / `style=` / `on*=` / `<!DOCTYPE` / `<!ENTITY` をゼロにする。XML 5 文字エスケープと不正 XML 制御文字（`0xFFFE`・`0xFFFF`・孤立サロゲート・C0 制御文字含む）の除去を行う。実ブラウザでは `DOMParser` で `parsererror` ゼロを検証し、Node テストでも整形式と禁止トークンゼロを検査する。

## シナリオ 4（S4）：厳格 JSON 生テキストスキャナ・取り込み原子検証
1. 再取り込み（JSON パック）では `JSON.parse` より前に非再帰状態機械のスキャナを実行する。
   - UTF-8 1 MiB（`1,048,576` B）上限を **BOM 除去前に**検査。単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・生／エスケープ内部 `\uFEFF` を拒否する。
   - 入れ子深さ `<= 16`（深さ 16 葉あり受理 / 深さ 17 拒否 / 未閉鎖深さ超過即拒否）。総ノード数 `<= 10,000`。極端な深さでもスタックオーバーフローを起こさない。
   - キー内の短縮エスケープ 5 種（`\b`/`\f`/`\n`/`\r`/`\t`）を拒否し、値内の `\b`/`\f` を拒否する（値内の `\n`/`\r`/`\t` は復号許可）。制御文字・孤立／逆順サロゲート・重複復号キー・汚染キー 6 種（`\uXXXX` 表記含む）・`__quarantined` 予約キー・末尾ゴミ・`1e309` 等の非有限／不正数値を拒否する。
2. 1 箇所でも不正が含まれる場合は現在状態と Undo/Redo 履歴を一切変更せず単一 `role="alert"` で通知する。正常取り込みは単一の Undo ステップとして記録する。

## シナリオ 5（S5）：作品分離永続化・隔離分離・50 段 Undo/Redo・完全両キー 3 点ロールバック
1. `projectId` を可逆タグ付きエンコード（`d:` / `p:<encodeURIComponent>`）で分離保存し、未指定・空文字・`default`・既エンコード文字列・`__quarantined`・汚染キー 6 種が互いに衝突しない。`Map` + `Object.create(null)` + `Object.hasOwn` を徹底する。
2. 通常キーと隔離キーを分離管理する。`hydrateFromStorage` は通常＋隔離／隔離単独のいずれからも非破壊で復元し、`snapshotCache` をクリアして SSR／`SecurityError` 復旧を反映する。ハイドレート中および折りたたみ中の `localStorage.setItem` / `removeItem` は **0 回**とする。両キー同時破損時も `clearTopLevelCorruption()` でデッドロックせず両キーを解除できる。
3. 全書込経路および `clearTopLevelCorruption()`（`removeItem` 例外・部分失敗・サイレントリードバック不一致を含む）において、① 両ストレージキー、② メモリ状態、③ Undo/Redo 履歴、④ `lastError = prevLastError` 無条件復元、⑤ `prevRawCache` 復元（不在キーは `removeItem`、再例外吸収）を完全実行する。
4. 未ハイドレート状態の更新・Undo・Redo・解除を早期拒否し、`prevRead` 失敗時も書込を早期拒否する。合算 4 MiB・100,000 ノードを書込前に検査し、重複／必須キー欠落／未知エンベロープを検知する。
5. 50 段 Undo/Redo（55 回変更で最新 50 段保持・同値変更 no-op・新規変更で Redo クリア・隔離中は操作拒否）。

## シナリオ 6（S6）：折りたたみ UI・隔離常時可視・モーダル・`FileReader`・`blob:`・キーボード安全性
1. 初期状態は **折りたたみ**（`aria-expanded="false"`）とし、折りたたみ中の `localStorage.setItem` / `removeItem` は **0 回**とする。
2. 隔離・破損バナーと解除確認モーダルは折りたたみ中および親 `disabled={true}` 時も常時可視とし、`disabled={true}` 中は確認実行のみ無効化する。
3. 子パネル内 `role="alert"` は常に単一排他（通常無エラー時は 0 件、エラー／隔離時は 1 件）、成功通知は `role="status"` に分離する。`useId()` で `aria-controls`・`aria-invalid`・`aria-describedby` を一意紐づけする。
4. 確認モーダルは同一バッチ 2 連打防止（`WeakSet` で閉鎖までロック保持）と LIFO Escape 積層（`registerModalEscapeHandler`）を備え、`window.addEventListener("keydown")` を一切使用しない。
5. `FileReader` は世代トークン管理を行い、`abortActiveReader()` の前に `selectedFile` を先行退避し、リーダー単位 `WeakSet<FileReader>` で自己中断を識別する。`projectId` 同期照合・保護遷移中断・`onload` 内再検査を行う。
6. `blob:` URL は 3 点検証（非空かつ `startsWith("blob:")`・空白／制御文字なし・`new URL(url).protocol === "blob:"`）と `try/finally` で管理し、不正 URL では `click()` も `revokeObjectURL()` も呼ばず失敗時も既存アラートを上書きしない。
7. ボタンと `<select>` の両側でキーボードガード（`preventDefault()` 非呼出・IME／`repeat`／修飾キー非遮断・`blockedKeyTargetRef`＋`consumeBlockedKeyClick`［`<select>` の `onChange` 側でも消費］・`keyup`/`blur`/`pointerdown` で解除）を行う。

## シナリオ 7（S7）：テーマ準拠・3 サイズ×両テーマ実画面確認・既存非破壊
1. 静的検査：`PhotoExportPreflightStudioPanel.tsx` の UI クロームは `src/styles/theme.css` 定義済み変数のみを使用し、ハードコード色・10px 未満フォント・禁止クラス（`truncate` / `line-clamp-1` / `text-white` / 100 以外の `disabled:opacity-*`）・`window.addEventListener("keydown")` がゼロであること。
2. 実ブラウザ確認：展開状態でダーク 3 サイズ（`1920×1080`・`1280×800`・`390×844`）およびライト 3 サイズで `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0`・コンソール／ページエラー `0` を確認し、変更前後 3 サイズの注釈付き実画面を PR 本文へ添付する。
3. 既存非破壊：`crop-straighten-live-wire`・`crop-straighten-presets-857`・`photo-crop-straighten` を含む関連テストと型チェック・lint・`arch-check.py`・`npm run build` がすべて通過する。
