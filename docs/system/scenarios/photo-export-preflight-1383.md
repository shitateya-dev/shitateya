# 利用者シナリオ：写真書き出し前検査・出力シャープニング・色空間・個人情報除去＆形式別予想容量比較スタジオ（Issue #1383）

## 対象と前提
- 対象利用者：写真編集者・Web／SNS 運用担当者・商業印刷デザイナー
- 対象画面：写真ワークスペースの「切り抜き・傾き補正」セクション（`CropStraightenPanel`）末尾に初期折りたたみで配置する「書き出し前チェックスタジオ」パネル（`PhotoExportPreflightStudioPanel`）
- 対象変更範囲（計 6 ファイル限定・ZERO-RUST）：
  1. `docs/system/scenarios/photo-export-preflight-1383.md`（本シナリオ定義）
  2. `src/features/photo/photoExportPreflightEngine.ts`（純粋リサイズ・出力シャープニング応答・色空間／個人情報メタデータ監査・4 形式予想容量比較・リアルタイム SVG 2 種・4 形式書き出し・厳格 JSON スキャナ／サニタイズ）
  3. `src/features/photo/photoExportPreflightStore.ts`（`projectId` 可逆タグ付き分離永続化・通常／隔離キー分離・50 段 Undo/Redo・完全両キーロールバック）
  4. `src/features/photo/PhotoExportPreflightStudioPanel.tsx`（初期折りたたみ UI・隔離バナー常時可視・確認モーダル・LIFO Escape・`FileReader` 世代管理・`blob:` 3 点検証・ボタン／`<select>` 両側キーボードガード）
  5. `src/features/photo/CropStraightenPanel.tsx`（末尾への `<PhotoExportPreflightStudioPanel ... />` 最小配置のみ。既存の `scopeKey` prop を `projectId` へ、`canvasWidth` / `canvasHeight` を元画像寸法へ、`disabled` をロック状態へそのまま透過する）
  6. `src/scenarios/photo-export-preflight-1383.test.ts`（React 19 `createRoot` + `<StrictMode>` + `act` を含む S1〜S7 定量実テスト）
- 対象外・保護範囲・統合境界：
  - Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。
  - 並行作業中の他 PR 領域（`src/features/topbar/`・`src/features/scopes/`・`src/features/audio/`・`src/features/color/`・`src/features/timeline/`・`src/features/cel_timesheet/`・`src/features/scene3d/`・`src/features/storyboard/`・`TopBar.tsx`・`LayersPanel.tsx`・`src/features/inspector/PhotoInspector.tsx`）は一切変更しない。
  - **作品識別子および親折りたたみ境界**：`PhotoExportPreflightStudioPanel` は `projectId` prop が渡された場合に可逆タグ付き分離で完全分離動作する。`CropStraightenPanel` は既存公開契約を維持したまま `scopeKey` を `projectId` として渡す。現行の `PhotoInspector.tsx` が `scopeKey` を渡していない点（既定 `d:` バケット共有）および親 `cropStraightenOpen === false` 時に `<div hidden>` となる点については、本 PR の担当 6 ファイル外のため既知境界として明記し、「折りたたみ中も常時可視」は **本パネル単体の折りたたみ状態かつ `CropStraightenPanel` マウント中**を対象とする。
  - 既存の切り抜き・傾き補正機能および既存テスト（`crop-straighten-live-wire`・`crop-straighten-presets-857`・`photo-crop-straighten` 等）の全契約を維持する。
- ボーイスカウト確認結論：**不要（局所最小追加のみ）**。`CropStraightenPanel.tsx` の既存振る舞い・公開契約・状態境界は変更せず、末尾に独立した書き出し前検査サブパネルを 1 要素マウントするのみで収まるため、先行の構造整理 Issue 切り出しは不要と判断する。

## シナリオ 1（S1）：4 用途プロファイル・設定パラメータ・厳格入力検証
1. 利用者は「切り抜き・傾き補正」セクション末尾の「書き出し前チェックスタジオ」を展開する。
2. 4 種の出力用途プロファイルを切り替えられる。
   - `web_screen_72ppi`（Web 公開・72ppi 基準・sRGB または Display P3 推奨・GPS 除去必須・シリアル除去推奨）
   - `social_sns_compressed`（SNS 投稿・sRGB 推奨／Adobe RGB 不可・長辺 2048px 推奨・GPS および機材シリアル除去必須）
   - `print_glossy_300ppi`（光沢商業印刷・300ppi 基準・Display P3 または Adobe RGB 推奨）
   - `print_matte_300ppi`（マット紙印刷・300ppi 基準・Display P3 または Adobe RGB 推奨・強めシャープ許容）
3. 全設定値（必須キー・未知キー拒否・非有限／文字列数値／制御文字拒否）：
   - `profileId`：上記 4 種
   - `sampleId`：下記 6 種見本 ID または `"custom"`
   - `jobLabel`：最大 120 文字（制御文字 `< 0x20`・`0x7f`・`\n`/`\r`/`\t`・孤立サロゲート不可）
   - `sourceWidthPx` / `sourceHeightPx`：整数 `64..20000`
   - `targetWidthPx` / `targetHeightPx`：整数 `16..20000`
   - `usmAmountPct`：有限数 `0..500`
   - `usmRadiusPx`：有限数 `0.1..10.0`
   - `usmThreshold`：有限数 `0..64`（整数または小数）
   - `targetColorSpace`：`"srgb" | "display_p3" | "adobe_rgb"`
   - `embedIccProfile` / `stripGps` / `stripDeviceSerial` / `keepCopyright`：`boolean`
   - `exportFormat`：`"png" | "jpeg" | "webp" | "avif"`
   - `qualityPct`：有限数 `10..100`
   - `bitDepth`：`8 | 16`

## シナリオ 2（S2）：厳密定量計算・単調性保証・確定合否規則・6 種プロ見本
総合ステータスは **`fail > warn > pass`** の優先順位で決定論的に集約する。

1. **リサイズ・歪み・エイリアシング判定（浮動小数点許容 `EPS = 1e-9`）**：
   - `widthScale = targetWidthPx / sourceWidthPx`、`heightScale = targetHeightPx / sourceHeightPx`
   - `scaleRatio = max(widthScale, heightScale)`、`minScaleRatio = min(widthScale, heightScale)`
   - `aspectDriftPct = abs((targetW / targetH) - (srcW / srcH)) / (srcW / srcH) * 100`
   - 過拡大：`scaleRatio > 2.0 + EPS` → **`fail`**、`1.25 + EPS < scaleRatio <= 2.0 + EPS` → **`warn`**。
   - 歪み：`aspectDriftPct > 10.0 + EPS` → **`fail`**、`2.0 + EPS < aspectDriftPct <= 10.0 + EPS` → **`warn`**。
   - ナイキストエイリアシング危険：`minScaleRatio < 0.25 - EPS` かつ（`usmAmountPct > 0 && usmRadiusPx >= 1.5 - EPS` または `minScaleRatio < 0.125 - EPS`）→ **`warn`**。
   - `social_sns_compressed` の長辺上限：`max(targetW, targetH) > 2048` → **`warn`**（推奨超過）。
   - `web_screen_72ppi` の過小サイズ：`max(targetW, targetH) < 320` → **`warn`**。
2. **アンシャープマスク（USM）1D ステップエッジ応答＆ハロ厳密単調性**：
   - 入力 1D ステップエッジ（21 点 `x = -10..+10` px）：`x < 0` は `0.25`、`x === 0` は `0.50`、`x > 0` は `0.75`（ステップ高 `Δ = 0.50`）。
   - ガウシアンぼかし `sigma = max(0.35, usmRadiusPx * 0.85)`、窓 `x = -10..+10` をエッジ複製（replicate padding：`x < -10` は `0.25`、`x > +10` は `0.75`）した上で正規化重み（合計 `1.0`）で畳み込む。`usmRadiusPx = 10.0` でも端部不連続が起きない。
   - 差分 `diff(x) = step(x) - blurred(x)`。しきい値 `t = usmThreshold / 255` をソフトデッドゾーン `effDiff(x) = |diff(x)| <= t ? 0 : sign(diff(x)) * (|diff(x)| - t)` として適用する。
   - **未クランプ応答** `rawOut(x) = step(x) + (usmAmountPct / 100) * effDiff(x)` を計算する（画面表示曲線 `displayOut(x)` は `[0, 1]` にクランプして描画）。
   - `haloOvershootPct = max(0, max(rawOut(x) - 0.75), max(0.25 - rawOut(x))) / 0.50 * 100`（ステップ高 `0.50` を分母とし、未クランプ応答から算出する）。
   - これにより `usmAmountPct === 0` では厳密に **`haloOvershootPct === 0`**、`usmThreshold === 0` では `0 → 50 → 100 → 200 → 350 → 500` で**厳密単調増加**（クランプ飽和による平坦化なし）、`usmThreshold > 0` でも単調非減少が必ず成立する。
   - 白飛びクリップ危険率 `highlightClipPct = clamp((max(rawOut(x)) - 1.0) * 100, 0, 100)`（`rawOut <= 1.0` なら `0.0`、`> 0` で白飛びリスク警告）。`highlightClipPct > 5.0` → **`warn`**、`> 20.0` → **`fail`**。
   - ハロ許容上限（確定値）：
     - `web_screen_72ppi` / `social_sns_compressed` / `print_glossy_300ppi`：`> 18.0` → **`warn`**、`> 32.0` → **`fail`**。
     - `print_matte_300ppi`：`> 28.0` → **`warn`**、`> 45.0` → **`fail`**。
3. **色空間・ICC・個人情報メタデータ・印刷品質監査**：
   - Web/SNS 用途で `targetColorSpace === "adobe_rgb"` → **`fail`**（未変換事故）。
   - `embedIccProfile === false` かつ広色域（`display_p3` / `adobe_rgb`）→ **`fail`**。
   - `social_sns_compressed` で `targetColorSpace === "display_p3"`（ICC 埋込あり）→ **`warn`**（SNS 側で sRGB 再圧縮され発色差が出るため sRGB 推奨）。
   - 公開用途（`web_screen_72ppi` / `social_sns_compressed`）で `stripGps === false` → **`fail`**。
   - `social_sns_compressed` で `stripDeviceSerial === false` → **`fail`**。`web_screen_72ppi` で `stripDeviceSerial === false` → **`warn`**。
   - 印刷用途（`print_glossy_300ppi` / `print_matte_300ppi`）では A5 相当（`1748px` 長辺 @300ppi）未満を **`warn`**（`1000px` 未満を **`fail`**）、`qualityPct < 75` を **`warn`**、`targetColorSpace === "srgb"` を **`warn`**（広色域印刷では P3/Adobe RGB 推奨）とする。印刷用途での `stripGps === false` / `stripDeviceSerial === false` は情報メモ（合否は下げない）、`keepCopyright === false` は全用途で情報メモ（商用利用時の権利表示消失注意のみ・合否は下げない）。
   - **16-bit 非対応形式**：`bitDepth === 16` かつ `exportFormat === "jpeg" || exportFormat === "webp"` の場合、実出力では 8-bit へ量子化されるため **`warn`**（容量推定のみ 16-bit 中間ワークデータ換算注記）。
   - Web/SNS 用途で `qualityPct < 45` → **`warn`**。
4. **4 形式（PNG / JPEG / WebP / AVIF）予想容量比較（非圧縮基準と厳密単調性）**：
   - 非圧縮 RGB 基準バイト数 `uncompressedBytes = targetWidthPx * targetHeightPx * 3 * (bitDepth === 16 ? 2 : 1)`。
   - 形式別予想バイト数 `estimatedBytes` は固定オーバーヘッド（ヘッダ＋ICC 埋込時 560 B＋EXIF 残存時加算）＋品質係数 `qFactor`（`qualityPct = 10..100` で厳密単調増加）× 形式効率係数（`avif: 0.082`, `webp: 0.145`, `jpeg: 0.215`, `png: 0.62` ※PNG は圧縮レベル擬似評価モデルであることを UI/仕様書に明記）で算出する。
   - 同一画素数・同一品質・同一ビット深度において、内部浮動小数点 `estimatedKiB`（`estimatedBytes / 1024`）は常に **`avif < webp < jpeg < png`**、`qualityPct` の `10 → 30 → 60 → 85 → 100` で**厳密単調増加**、`bitDepth = 16 > 8` が成立する。表示は小数 1 桁丸め（極小 `16×16` 画像でも比較判定は内部 `estimatedBytes` で厳密成立）。
   - `reductionPct = ((uncompressedBytes - estimatedBytes) / uncompressedBytes) * 100`（負になり得る極小メタデータ超過時もそのまま符号付きで算出し、UI には「増加」として誤解なく表示する）。
5. **6 種プロ書き出し見本（具体パラメータ固定・単一確定期待値）**：
   - `web_hero_avif_pass`：`web_screen_72ppi` / 3840×2160 → 1920×1080 / USM 45, 0.8, 4 / `srgb` / ICC true / GPS除去 true / シリアル除去 true / 著作権 true / `avif` q80 8bit → **`pass`**
   - `sns_portrait_webp_pass`：`social_sns_compressed` / 4000×5000 → 1638×2048 / USM 55, 0.9, 3 / `srgb` / ICC true / GPS除去 true / シリアル除去 true / 著作権 true / `webp` q82 8bit → **`pass`**
   - `print_glossy_p3_pass`：`print_glossy_300ppi` / 4200×2970 → 3508×2480（比 1.414→1.415、歪み 0.03%）/ USM 65, 1.1, 3 / `display_p3` / ICC true / GPS除去 true / シリアル除去 true / 著作権 true / `png` q92 16bit → **`pass`**
   - `print_matte_adobe_pass`：`print_matte_300ppi` / 4200×2970 → 3508×2480（比 1.414→1.415、歪み 0.03%）/ USM 120, 1.4, 2 / `adobe_rgb` / ICC true / GPS除去 true / シリアル除去 true / 著作権 true / `avif` q90 16bit → **`pass`**
   - `oversharpen_upscale_warn`：`web_screen_72ppi` / 1200×800 → 1800×1200（1.5x 軽度拡大）/ USM 110, 1.6, 0（ハロ 26.55%、`warn` 域 `(18.0, 32.0]`）/ `srgb` / ICC true / GPS除去 true / シリアル除去 true / 著作権 true / `jpeg` q85 8bit → **`warn`**
   - `gps_leak_adobe_web_fail`：`social_sns_compressed` / 1200×800 → 3000×2000（2.5x 過拡大）/ USM 240, 2.0, 0 / `adobe_rgb` / ICC false / GPS除去 false / シリアル除去 false / 著作権 false / `jpeg` q75 8bit → **`fail`**

## シナリオ 3（S3）：リアルタイム SVG 2 種・4 形式書き出し＆多層無害化
1. リアルタイム SVG 2 種：① 1D ステップエッジ出力シャープニング応答＆ハロ安全帯プロファイル図（21 点応答＋安全帯＋ピーク値）、② 4 形式予想容量比較＆色域カバー率バー図（PNG/JPEG/WebP/AVIF＋選択ハイライト＋sRGB/P3/Adobe RGB カバー率）。
2. **CSV 形式別容量＆監査表**：
   - 先頭に単一 UTF-8 BOM `\uFEFF` のみ付与。RFC 4180 クォート（`"` → `""`）。
   - 処理順：**ローカルパス除去（単一パス `/gi`：`file://[^\s"'<>]*`・Windows `C:\...`・UNC `\\server\share\...`・POSIX `/(Users|home|tmp|var|etc|opt|private)/...`、`https?://`・`v1.0`・`1/2` 保持）→ 不可視制御除去（`\t`/`\r`/`\n` は非スキップで残す）→ 数式検査**。
   - 数式検査は先行する `0x0020` と `0x2060`（および `0x00A0`・`0x200B..0x200D`・`0x2061..0x2069`・`0x3000`・内部 BOM）のみスキップし、`\t`/`\r`/`\n` はスキップせず先頭危険文字集合（`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`）に含め `'` を前置する。純負数免除は **`str[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(str)`** のみとする。
3. **Markdown 書き出しプリフライト仕様書**：
   - 処理順：**① 単一パスローカルパス除去 → ② HTML 文字参照復号（`amp`/`lt`/`gt`/`quot`/`apos`/`colon`/`tab`/`newline`/`nbsp`/10・16進数値/サロゲート/二重/C0-C1）＋不可視文字除去（`0x2060..0x2069`・`0x200B..0x200D`・C0/C1・`\uFEFF` 含む）を最大 8 回反復（未収束は fail-closed で `"[BLOCKED]"` 置換）→ ③ 復号後文字列への再パス除去（文字参照で隠された `file://` 等も確実に除去）→ ④ 危険スキーム（タブ／改行挟み込み含む `javascript:` / `vbscript:` / `data:` / `file:` / `blob:`）中和 → ⑤ コードフェンス（3 個以上の ```` ``` ```` / `~~~`）無害化 → ⑥ `<` / `>` / `|` エスケープ**。非有限数値は `"—"` とする。
4. **SVG 書き出し**：
   - 解決済み `#RRGGBB` HEX のみ出力。`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / `<image` / `<feImage` / `<use` / `<style` / `<animate` / `<set` / `<metadata` / `href=` / `xlink:href=` / `src=` / `formaction=` / `style=` / `on*=` / `javascript:` / `vbscript:` / `data:` / `<!DOCTYPE` / `<!ENTITY` を大文字小文字混在・空白挟み込み含めゼロにする。
   - XML 5 文字エスケープと不正 XML 文字除去（`\t`/`\n`/`\r` 以外の `0x00..0x1F`、`0x7F..0x9F`、孤立サロゲート `0xD800..0xDFFF`、`0xFFFE`・`0xFFFF` を除去）。

## シナリオ 4（S4）：厳格 JSON 生テキストスキャナ・取り込み原子検証
- 非再帰状態機械で `JSON.parse` 前に検証する。
- UTF-8 バイト長 `<= 1,048,576`（1 MiB）を **BOM 除去前に**検査。単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・生／エスケープ内部 `\uFEFF` を拒否。
- 深さ `<= 16`（葉あり 16 受理 / 17 拒否 / 未閉鎖超過即拒否）。総ノード数 `<= 10,000`。極端な深さでもスタックオーバーフローを起こさない。
- キー短縮エスケープ 5 種（`\b`/`\f`/`\n`/`\r`/`\t`）拒否、値 `\b`/`\f` 拒否（値 `\n`/`\r`/`\t` は復号許可、ただし `jobLabel` 検証では制御文字として拒否）。生・エスケープ制御文字（`< 0x20`・`0x7F`）、孤立／逆順サロゲート、復号後重複キー、末尾ゴミ、不正数値（`1e309`・`-1e309`・先頭ゼロ・末尾ドット・`NaN`・`Infinity`・`-0` の必須整数箇所）を拒否。
- **汚染キー 6 種**（`__proto__`, `constructor`, `prototype`, `toString`, `valueOf`, `hasOwnProperty`）は `\uXXXX` 表記を含め全ネスト階層で一律拒否。予約キー `__quarantined` もパック取り込み時は拒否。
- 1 箇所でも不正なら状態と履歴を変更せず単一 `role="alert"` で通知。正常取り込みは単一 Undo ステップ。

## シナリオ 5（S5）：作品分離永続化・隔離分離・50 段 Undo/Redo・完全両キーロールバック
- `projectId` は孤立サロゲートを安全置換した上で可逆タグ付きエンコード（`d:` / `p:<encodeURIComponent>`）。通常キー（`shitateya.photo_export_preflight.v1`）と隔離キー（`shitateya.photo_export_preflight.quarantine.v1`）は完全分離された固定キーで衝突しない。
- `Map` + `Object.create(null)` + `Object.hasOwn` を徹底。`hydrateFromStorage` は通常＋隔離／隔離単独の両方から非破壊復元し、`snapshotCache = new Map()` クリアで SSR／`SecurityError` 復旧を反映する。ハイドレート中・折りたたみ中の `setItem` / `removeItem` は **0 回**。
- 両キー同時破損時も `clearTopLevelCorruption()` でデッドロックせず両キーを解除できる。合算上限は UTF-8 **4 MiB（`4,194,304` B）** かつ **100,000 ノード**（全作品合算、書込前検査。`clearTopLevelCorruption()` は上限超過状態からでも復旧解除を通す）。
- 全書込経路＋`clearTopLevelCorruption()`（`removeItem` 例外・部分失敗・サイレントリードバック不一致を含む）において、① 両ストレージキー、② メモリ状態、③ Undo/Redo 履歴、④ ストア内部 `lastError = prevLastError` 無条件復元、⑤ `prevRawCache` 復元（不在キーは `removeItem`、再例外吸収）を完全実行する。**書込失敗そのものの利用者通知は操作戻り値 `{ ok: false, error }` で呼び出し元 UI へ返し、単一 `role="alert"` に必ず表示する**（エラーの握り潰し禁止）。
- 未ハイドレート状態および `prevRead` 失敗時の書込は早期拒否する。50 段 Undo/Redo（55 回変更で最新 50 段保持・同値変更 no-op・新規変更で Redo クリア・隔離中は編集／Undo／Redo 拒否）。

## シナリオ 6（S6）：折りたたみ UI・隔離バナー・モーダル・`FileReader`・`blob:`・キーボード安全性
- 初期状態は **折りたたみ**（`aria-expanded="false"`）、折りたたみ中の `localStorage.setItem` / `removeItem` は **0 回**。
- 隔離・破損バナーと解除確認モーダルは本パネル折りたたみ中・親 `disabled={true}` 時も常時可視（`disabled={true}` 中は確認実行ボタンのみ無効化）。
- 子パネル内 `role="alert"` は常に単一排他（優先順位：① 操作失敗エラー → ② トップレベル破損 → ③ スコープ隔離 → ④ なし／0 件）。成功・情報通知は `role="status"` へ分離。`useId()` で `aria-controls`・`aria-invalid`・`aria-describedby` を一意紐づけ。
- 確認モーダルはアクションオブジェクト単位の `WeakSet` で閉鎖まで 2 連打防止（失敗後の閉鎖・再オープン時は新オブジェクトで再実行可能）＋ LIFO Escape 積層（`registerModalEscapeHandler`）。`window.addEventListener("keydown")` はゼロ。
- `FileReader` は `readAsText` 前に `selectedFile` を先行退避してから `abortActiveReader()`、0 B および `> 1 MiB` を事前拒否、リーダー単位 `WeakSet<FileReader>` で自己中断識別、`projectId` 同期照合・保護遷移中断、`onload`/`onerror`/`onabort`/`onloadend` 全世代照合・`onload` 内再検査を行う。
- `blob:` URL は 3 点検証（非空かつ `startsWith("blob:")`・空白／制御文字なし・`new URL(url).protocol === "blob:"`）・`a.download` ファイル名サニタイズ・`try/finally`＋遅延 revoke タイマー（アンマウント時に全回収）で管理し、不正 URL では `click()` も `revokeObjectURL()` も呼ばず既存アラートを上書きしない。
- ボタンおよび `<select>` 両側でキーボードガード（`preventDefault()` 非呼出・IME／`repeat`／修飾キー非遮断・`blockedKeyTargetRef`＋`consumeBlockedKeyClick`［`<select>` の `onChange` 側でも消費するが、通常の矢印キー・Enter 操作は非遮断のため誤消費しない］・`keyup`/`blur`/`pointerdown` 解除）。

## シナリオ 7（S7）：テーマ準拠・3 サイズ×両テーマ実画面確認・既存非破壊
- 静的検査：`src/styles/theme.css` 定義済み変数のみ使用、ハードコード色・10px 未満フォント・禁止クラス（`truncate` / `line-clamp-1` / `text-white` / 100 以外の `disabled:opacity-*`）・`window.addEventListener("keydown")` がゼロ。
- 実ブラウザ確認：展開状態でダーク／ライト各 3 サイズ（`1920×1080`・`1280×800`・`390×844`）で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0`・エラー 0 を確認し、変更前後 3 サイズの注釈付き実画面を PR 本文へ添付。
- 既存非破壊：関連テスト・型チェック・lint・`arch-check.py`・`npm run build` 全通過。
