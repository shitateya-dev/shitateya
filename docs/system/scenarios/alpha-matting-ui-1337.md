# 利用者シナリオ: ガイド付きマット抽出＆境界色かぶり除去スタジオ（Issue #1337）

## 対象者と目的

写真レタッチ担当者・サムネイルデザイナー・合成担当者が、自動選択・境界調整パネルの中で、人物の髪の毛・動物の毛並み・半透明レース／ベール・グリーンバック色かぶり・マゼンタ照明フリンジ・商品ガラス透過といった複雑な境界を切り抜く。

従来の簡易ぼかし・二値しきい値だけでは毛先の抜け感や元背景の色かぶりを追い込めず、背景を切り替えながら視覚比較して仕上げることができないため、以下の体験を一貫して完結できるようにする。

## 主な利用の流れと合格契約

### 1. 初期表示（折りたたみ状態・副作用なし・隔離警告の外側配置）
- 利用者が「自動選択・境界調整」パネルを開いた直後、「ガイド付きマット抽出＆境界色かぶり除去」スタジオは折りたたまれた状態で表示される。
- 折りたたみ中は既存の自動選択・境界調整の操作・レイアウト・表示契約を一切妨げず、保存領域への `localStorage.setItem` / `removeItem` 呼び出しは **0回** とする。
- 新スタジオの折りたたみ対象境界は**スタジオ単体の開閉**（`<div data-testid="alpha-matting-refine-panel">` 直下の `<button aria-expanded>`）であり、`<details>` で警告を囲わない。保存データの破損または対象スコープの隔離が既に発生している場合、スタジオ単体が折りたたまれた状態のままでも単一の `role="alert"` 警告バナーと確認ダイアログ経由の解除操作が画面上で視認・操作できる。
- 折りたたみ操作を実行した際、本体専用の確認モーダル（リセット・JSON読込）は自動で閉鎖し `hasActiveModalEscapeHandler() === false` とする。一方、破損・隔離解除の確認モーダルは折りたたみ状態でも可視・操作可能とする。
- 本PRでは既存パネルの親（`PhotoInspector.tsx`）は変更しないため、親から `scopeKey` が渡されない実アプリ経路では既定スコープで動作し、テスト・呼び出し元から `projectId` / `layerName`（または `scopeKey`）が渡される経路でスコープ分離を検証する。

### 2. 被写体見本の選択・実画像連携・2Dガイド付きマット抽出計算
- スタジオを展開すると、6種の被写体見本（`portrait_hair`: 人物ヘア切り抜き、`soft_fur`: 毛皮フワフワ境界、`sheer_veil`: 半透明レース／ベール、`greenscreen_decontam`: グリーンバック色かぶり除去、`magenta_rim_spill`: マゼンタ照明フリンジ除去、`glass_product`: 商品ガラス透過）を選択できる。
- **実画像サンプル連携の優先順位**:
  - `MagicWandRefinePanel` へ有効な `sampleRgba`・`sampleWidth`・`sampleHeight`（幅・高が正の有限整数、`rgba.length >= width * height * 4`）が渡されている場合、かつ利用者が「実画像を使う」状態（初期デフォルトで実画像があれば優先、明示的に見本へ切替可能）では実画像バッファを評価対象にする。
  - 配列長不足・`0×0`・非有限寸法・未読込時は決定論的合成テストプレートへ安全にフォールバックし、元 `sampleRgba` 配列は1バイトも書き換えない（非破壊）。
  - 実画像評価時の初期トリマップは外縁を確定背景・中央高コントラスト/不透明帯を確定前景・境界遷移帯を未知帯として算出し、スピル基準色は外縁背景の平均色から決定する。
  - 過大寸法（例: `width * height > 4096` 画素）が渡された場合は、決定論的バイリニア縮小で内部評価解像度（長辺最大 `64px`）へ落として例外やUI凍結を防ぐ。
- **パラメータ応答契約（飾り・ノーオペ禁止）**:
  - 対象パラメータ: `radiusPx`（`1..16`）・`epsilonExp`（`-6..-1`, `10^epsilonExp`）・`iterations`（`1..8`）・`trimapBandWidthPx`（`2..20`）・`edgeShiftPct`（`-100..100`）・`featherPx`（`0..16`）・`contrastBoostPct`（`0..100`）・`decontaminateStrengthPct`（`0..100`）。
  - 局所前景／背景色射影＋2D積分画像ガイドフィルタ反復＋確定前景/背景ハード制約＋境界シフト／フェザー／コントラスト＋半透明境界の前景色かぶり逆算を実計算する。
  - `decontaminateStrengthPct = 0` では色かぶり除去を行わず `spillReductionPct === 0` とし、`0% → 100%` で `spillReductionPct` が明確に増加する。
  - `edgeShiftPct` の増減に対して `meanUnknownAlpha` が単調に応答する。
  - `radiusPx`・`epsilonExp`・`iterations`・`trimapBandWidthPx`・`featherPx`・`contrastBoostPct` の変更により、実計算後のアルファ配列・境界プロファイル・評価指標のいずれかが実際に変化する。
  - 完全透明画素（`alpha === 0`）は RGB を `[0, 0, 0]` に正規化（Straight Alpha）し、確定前景内部（`trimap === definiteFg`）の RGB は元画素と完全一致（非破壊）で保持する。
  - `estimatedPsnrDb` は合成テストプレート評価時のみ既知の真値アルファ／前景に対する PSNR（dB、上限付き有限値）を算出し、真値のない実画像評価時は `null`（画面表示は `—`）とする。
- **数値入力欄の確定・無効値復元**:
  - フォーカス離脱（`onBlur`）時に有限かつ範囲内の値のみを確定する。空欄・非有限・範囲外・不正文字の入力時は直前の有効値へ復元し、**入力エラー由来の通知のみ**をクリアする（保存データ破損・隔離の `role="alert"` は絶対に消去・上書きしない）。

### 3. 6種背景表示モード切替と前後分割ワイプ比較
- 表示モード6種（`checkerboard`: 透過市松、`alpha_matte`: マット白黒、`red_overlay`: 赤オーバーレイ、`on_black`: 黒背景、`on_white`: 白背景、`on_navy`: 暗紺背景）と前後分割ワイプ位置（`wipePositionPct`: `0..100`）を切り替えられる。
- 各表示モードは比較SVG内の `data-view-mode` 属性および背景描画要素を実際に切り替え、ワイプ位置 `0%` / `50%` / `100%` はクリップ境界と分割線座標（`data-wipe-pct` と `clipPath`/`line` 座標）を実際に更新する。
- 比較SVG（左＝元／二値切り抜き、右＝ガイド付き抽出＋色かぶり除去後）、境界プロファイル曲線SVG、定量指標（`semiTransparentPixels`・`definiteFgPct`・`definiteBgPct`・`spillReductionPct`・`edgeSmoothnessScore`・`meanUnknownAlpha`・`estimatedPsnrDb`）が同一パラメータ計算結果から一貫して更新される。

### 4. 作業履歴・完全単射スコープ分離保存・隔離・3点ロールバック
- **完全単射スコープキー**: `projectId` と `layerName` を JSON タプル（例: `JSON.stringify([projectId, layerName])`）で可逆符号化するため、`"a:b"`＋`"c"` と `"a"`＋`"b:c"` のような区切り文字衝突は起きない。制御文字・孤立サロゲートは拒否し、空白は正規化する。
- **汚染キー6種の完全安全**: `__proto__`・`constructor`・`prototype`・`toString`・`valueOf`・`hasOwnProperty` を含むスコープ名も安全に扱うため、永続化データは通常オブジェクト辞書ではなく**エントリ配列**でシリアライズし、内部検索は `Map` / `Object.create(null)` / `Object.hasOwn` を用い、保存→再ハイドレート後も6種すべて欠損・衝突・`Object.prototype` 汚染なしに復元する。
- **容量・AST上限の分離**: 単一パック上限（UTF-8 `1,048,576` B / `10,000` ノード / 深さ `16`）と合算ストレージ上限（UTF-8 `4,194,304` B / `100,000` ノード / 深さ `16`）を分離する。
- **非破壊読取と保護**: `localStorage` 不在（`"localStorage" in globalThis` 判定）・`getItem` 例外・トップレベルJSON破損・未ハイドレート状態では `setItem` / `removeItem` を勝手に呼ばない。
- **Undo/Redo と3点ロールバック**: スコープごとに最大50段の Undo/Redo を持ち、保存例外・リードバック不一致時はメモリ状態・Undo/Redo履歴・通知状態の3点を巻き戻す。
- **スコープ単位隔離と明示解除**: 特定スコープのデータのみが破損・上限超過した場合は、そのスコープのみを無汚染の `__quarantined` マーカー付きで隔離し、他スコープの正常動作を維持する。隔離中スコープでは通常変更・Undo/Redo・JSON取込をブロックし、再読込後も隔離状態を保持する。隔離解除・トップレベル破損解除は確認ダイアログ経由の明示操作のみで実行でき、解除成功後に保存を再開する。トップレベル破損解除が失敗した場合は、メモリ・隔離フラグ/生データキャッシュ・エラー状態の3点をすべて復元する。

### 5. 4形式書き出し・クリップボード共有・厳格JSON読込・`FileReader` 中断
- **JSON 書き出し／厳格読込**:
  - UTF-8 `1,048,576` B を受理し、`1,048,577` B を拒否する。BOM除去前にバイト長上限を検査する。
  - 値ノード数上限（`10,000`）・ネスト深さ上限（`16`）・未閉鎖・末尾カンマ・余剰文字・非オブジェクトルート・`1e309`/`-1e309`・未知キー・キー内短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）・`0x00..0x1F`/`0x7F..0x9F`/`0xFEFF`・孤立サロゲート・重複復号キー・汚染キー6種・`__quarantined`（`\u` エスケープ含む）を全面拒否する。
  - 正常設定の書き出し→再読込ラウンドトリップが全パラメータ完全一致する。
- **CSV 書き出し**:
  - 先頭に単一 UTF-8 BOM を付与し、セル内 `\uFEFF` を除去する。純負数（例: `-42` / `-12.5`）はそのまま保持し、不可視先頭空白（NBSP・全角空白 `\u3000`・ゼロ幅 `\u200B-\u200D`・改行・制御文字・混入 BOM・非スキップの `\t`/`\r`）を含む数式先頭（`=`, `+`, `-`, `@`, `\t`, `\r`）を単一引用符で防御する。単一パス正規表現で先頭 `https?://` を保護しつつ `file://(?:localhost)?/`・`/Users/`・`/home/`・`[A-Za-z]:[\\/]` のローカルパスを除去し、後続の `v1.0`・`1/2` を保持する。
- **Markdown 仕様書書き出し**:
  - 先にローカルパス除去を実行した後、HTML文字参照復号（`&amp;`・`&colon;`・`&tab;`・`&newline;`・`&nbsp;`・C0/C1含む数値参照 `&#0;`/`&#1;`・二重参照）＋不可視文字（`0x00a0`/`0x00ad`/`0x034f`/`0x1680`/`0x180e`/`0x202a..0x202f`/`0x205f`/`0x2061..0x2064`）除去を最大8回反復し、非`/g` 検査で危険スキーム（`javascript:`/`vbscript:`/`data:`/`file:`）残存または上限未収束時は fail-closed で遮断する。その後単一パスエスケープ（内部マーカー非二重エスケープ）・改行無害化・非有限値 `"—"` 化を行う。被写体見本・全パラメータ・評価指標・表示モードを仕様書に含める。
- **SVG 書き出し**:
  - `var(--...)` 残留ゼロ・`rgba(` 残留ゼロ・外部参照（`http`/`href`/`url(`）ゼロ・`<script>`/`on*=` ゼロ・XML 5文字エスケープ・制御文字除去・有限正数 `viewBox`・解決済み HEX 色で生成する。
- **ファイル保存（`blob:` URL 3点検証）とクリップボード共有**:
  - 全4形式のダウンロードで生成URLが `typeof === "string"`・`startsWith("blob:")`・空白なし非空かつ `new URL(url).protocol === "blob:"` であることを検証し、`try/finally` でアンカー取り外しと `revokeObjectURL` を必ず実行する。失敗時は成功通知を抑止する。アンマウント時も未解放URLがあれば回収する。
  - クリップボード共有が失敗または非対応の場合も誤成功通知を出さず警告/エラー通知に留める。
- **`FileReader` 読込防御**:
  - 0B・上限超過（`1,048,577` B）の検査**より前**に進行中リーダーへ `abortActiveReader()` を実行する。
  - 0B・BOMのみ・非文字列・復号後 UTF-8 `1,048,576` B 超過を拒否する。
  - 競合・スコープ切替・閉鎖・`disabled` 化・アンマウント時は進行中読込を `abort()` し、自己 `abort` は無通知・外部 `onabort` はエラー通知へ分離し、遅着結果はすべて無視し、入力欄の `value = ""` を毎回リセットする。

### 6. 確認ダイアログ・Escape LIFO・単一 `role="alert"`・テーマ＆回帰契約
- **確認ダイアログ**: キャンセル時は設定・履歴・保存領域が不変で、再オープン・再確定が正常に動く。保存失敗ロールバック後もトークン再発行により再確定できる。別 `nativeEvent` の連続二重クリックでも `WeakSet<ConfirmAction>` により単回実行（`setItem` 1回）となる。スコープ切替・無効化（本体専用は折りたたみ時も）で待機操作を破棄する。
- **Escape LIFO とキーボード防御**: 確認モーダル表示中のみ `registerModalEscapeHandler` へ登録し、親モーダルがある場合は最上段の確認モーダルだけを閉じる LIFO 順序とする。通常時・閉鎖時・スコープ切替時・アンマウント時は `hasActiveModalEscapeHandler() === false`。`window.addEventListener("keydown")` は使用しない。ボタン上は `Enter`/`" "` かつ IME/`keyCode === 229`/`repeat`/`altKey`/`ctrlKey`/`metaKey` で `preventDefault()` を抑止し、`Ctrl+S`/`Alt+1`/`Cmd+S` を遮断せず、`disabled`・`ev.currentTarget.disabled`・`lockedScope` 時は実行しない。
- **単一 `role="alert"` 排他通知**: スタジオ内 `role="alert"` は同時に最大1件のみ（破損時連続2回読取・`<StrictMode>` 下でも維持）。通常成功・案内通知は `role="status"` と排他的に切り替える。`setState` updater 内で副作用を呼ばない。
- **テーマ・レスポンシブ・既存回帰**:
  - `src/styles/theme.css` 定義済み CSS 変数のみを使用し、ハードコード色・`rgba(`・`10px` 未満・小数 px・`disabled:opacity-(!=100)`・禁止 `opacity-*`・`truncate`・`maxLength=`・`bg|border|text-(white|black)` をゼロとする。
  - ダーク／ライト両テーマ × 大画面PC（`1920x1080`）・ノートPC（`1280x800`）・スマホ（`390x844`）で `documentElement.scrollWidth <= documentElement.clientWidth + 1`・パネルの `scrollWidth <= clientWidth + 1`・`10px` 未満文字 `0` を確認する（展開時・折りたたみ時とも）。
  - 既存の自動選択・境界調整テスト群（`photo-magicwand-lens-ux-233.test.ts`・`photo-layer-add-no-crash-258.test.ts`・`magic-wand-presets-799.test.ts`［先頭 `<input type="file">` が `disabled` でないこと・9px以下禁止・未定義CSS変数ゼロ含む］・`theme-contrast-552.test.ts`・`magic-wand-refine-212.test.ts`）がすべて通過する。新テストは `if (typeof document === "undefined") return;` などのスキップなしで `<StrictMode>` 実マウントを実行する。
