# 利用者シナリオ: 印刷CMYKソフトプルーフ・総インキ量警告・4版分版・入稿プリフライトスタジオ（Issue #1351）

## 対象者・目的・背景

漫画家・同人誌制作者・ポスターやチラシのグラフィックデザイナーが、スクリーントーンパネル内から「印刷CMYKプルーフ・入稿プリフライトスタジオ」を開き、画面上のRGB原稿を印刷所入稿前に確認できることを保証する。6種の印刷規格見本を起点に、用紙プロファイル切替、GCR/UCR黒版生成、総インキ量（TAC）上限制御、色域外ハイライト、4版分版（C/M/Y/K）、仕上寸法・塗り足し・安全余白・実効解像度（DPI）検査、4形式書き出し／安全JSON読込、作品別永続化、異常データ隔離復旧を画面内で安全に完結できる。

---

## 対象ファイル境界（ZERO-RUST）

- `docs/system/scenarios/print-cmyk-preflight-1351.md`（本シナリオ）
- `src/features/photo/printCmykPreflightEngine.ts`（純粋RGB↔CMYKソフトプルーフ・GCR/UCR・TAC制限・CIELAB ΔE76色域外検知・プリフライト判定・SVG図生成・4形式書き出し・厳格JSONスキャナ／検証）
- `src/features/photo/printCmykPreflightStore.ts`（`projectId`可逆分離`localStorage`永続化・`useSyncExternalStore`・50段Undo/Redo・全5書込経路3点ロールバック・汚染キー6種対応・スコープ単位隔離）
- `src/features/photo/PrintCmykPreflightStudioPanel.tsx`（外側`<div data-testid="print-cmyk-preflight-panel">`＋`<button aria-expanded>`折りたたみUI・隔離バナー常時可視・確認モーダル・`FileReader`読込・`blob:`書き出し）
- `src/features/photo/ScreentonePanel.tsx`（末尾への最小配線 2〜6 行のみ）
- `src/scenarios/print-cmyk-preflight-1351.test.ts`（実DOM＋React 19 `createRoot`＋`StrictMode`検証）

Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および他並行作業領域は一切変更しない。

---

## シナリオ 1: 初期折りたたみ状態でのゼロ書込・既存パネル非干渉・異常隔離の常時可視性

- **前提**: `ScreentonePanel` の末尾に `PrintCmykPreflightStudioPanel` が初期折りたたみ状態で統合され、`projectId` と `disabled` がそのまま引き継がれる。
- **通常時の期待結果**:
  - 初期描画時および折りたたみ状態での `projectId` A→B 切替時、`localStorage.setItem` 呼び出し回数は **0 回**。
  - 外側コンテナは `<div data-testid="print-cmyk-preflight-panel">`＋`<button data-testid="print-cmyk-preflight-toggle" aria-expanded="false">` 構成であり、`<details>` に閉じ込めない。
  - 既存の `src/scenarios/screentone-speedlines-1261.test.ts`（全4テスト）が変更なしで全通過する。
- **異常時の期待結果（折りたたみ状態・サイレント書込禁止）**:
  - 該当 `projectId` の保存データまたは保存領域全体が破損・隔離状態にある場合、初期マウント時および `projectId` 切替時でも `localStorage.setItem` は **0 回**（読取時のサイレント書込なし）。
  - 破損・隔離状態では**折りたたみ状態であっても** `<div role="alert">` 警告バナー、「隔離を解除して初期化」ボタン、および解除確認モーダルが実画面で可視かつ操作可能である。
  - 展開中に**本体専用確認モーダル（初期化／JSON取込）**を開いた状態で折りたたむと、本体専用確認モーダルは自動閉鎖され `hasActiveModalEscapeHandler() === false` へ戻る。
  - 展開中に**隔離解除確認モーダル**を開いた状態で折りたたむと、同モーダルは閉じずに可視性を維持し、`hasActiveModalEscapeHandler() === true` のまま Escape・キャンセル・確定で閉じられる。

## シナリオ 2: 6種印刷規格見本と本物のRGB↔CMYKソフトプルーフ・GCR/UCR・TAC制限

- **見本一覧（6種）**:
  1. `japan_color_magazine`: 商業誌カラー Japan Color 2001（A4・350dpi・TAC 300%・塗り足し 3mm）
  2. `doujin_b5_cover`: 同人誌 B5 表紙（B5・350dpi・TAC 280%・塗り足し 3mm）
  3. `poster_b2_coated`: 商業ポスター大判 B2（B2・300dpi・TAC 300%・塗り足し 5mm）
  4. `manga_mono_600`: モノクロ漫画原稿（B5・600dpi・`newsprint_gray`・K版単色・TAC 100%）
  5. `fogra39_offset`: 欧米オフセット FOGRA39（A3・300dpi・TAC 320%・塗り足し 3mm）
  6. `vivid_gamut_stress`: 高彩度色域外チェック見本（はがき・350dpi・TAC 260%・低GCR・蛍光青／蛍光緑／マゼンタ／リッチブラック／4色黒文字／低解像度）
- **4種印刷プロファイル**:
  - `japan_color_2001` / `fogra39` / `swop_v2` / `newsprint_gray` ごとに用紙白色点・ドットゲイン（TVI）・CMYK 一次／二次色域頂点・色域外 ΔE76 しきい値を持つ。
- **RGB↔CMYK変換・GCR/UCR・TAC制限の定量条件**:
  - 高彩度 RGB 青 `#0022FF` と蛍光緑 `#00FF44` は、カラー印刷プロファイル（例: `japan_color_2001`）でソフトプルーフすると明確に彩度低下し、CIELAB ΔE76 による色域外フラグ `outOfGamut === true`（見本全体で `outOfGamutPct > 0`）となる。
  - `newsprint_gray` では常に `C === 0 && M === 0 && Y === 0` かつ `totalInkPct === K` となり、有彩色入力は色域外として検知される。
  - 暗色 `#000000` に対し `gcrStrengthPct` を `0 → 50 → 100` へ増やすと、黒版 `K` は単調増加し、CMY 合計と `rawTotalInkPct` は単調減少する。
  - 低 GCR のリッチブラック（例: `#000000`、`gcrStrengthPct: 0`、`tacLimitPct: 280`）では `rawTotalInkPct > 280` かつ `tacExceeded === true` を正確に検出し、`applyTacLimit: true` 適用後は `totalInkPct <= tacLimitPct + 1e-6` へ確実に収まる。
  - `vivid_gamut_stress` 見本は `outOfGamutPct > 0`、`tacExceededAreaPct > 0`（TAC制限未適用時）、および `fourColorBlackCount > 0` を同時に検出し、解像度不足の警告／不合格も返す。

## シナリオ 3: 仕上寸法・塗り足し・トンボ・実効解像度（DPI）・7種分版モードとSVG図更新

- **仕上寸法・塗り足し・DPI プリフライト**:
  - `A4`（210×297mm）/ `B5`（182×257mm）/ `A3`（297×420mm）/ `B2`（515×728mm）/ `postcard`（100×148mm）/ `custom`（50〜1200mm）、塗り足し `bleedMm: 0..10`、安全余白 `safeMarginMm: 0..20`、目標解像度 `targetDpi: 150 | 300 | 350 | 600`、原稿ピクセル寸法 `sourceWidthPx` / `sourceHeightPx`（100〜20000）を扱う。
  - `totalWidthMm = trimWidthMm + 2 * bleedMm`、`totalHeightMm = trimHeightMm + 2 * bleedMm`、必要画素数 `ceil((totalMm / 25.4) * targetDpi)`、実効解像度 `effectiveDpi = min(srcW / totalWidthInch, srcH / totalHeightInch)` を正確に算出する。
  - 入稿合否判定（`"pass" | "warn" | "fail"`）:
    - `fail`: `effectiveDpi < targetDpi * 0.8` または `bleedMm < 1` または（TAC制限未適用で）`tacExceededAreaPct > 15`
    - `warn`: `effectiveDpi < targetDpi - 0.5` または `bleedMm < 3` または `tacExceededAreaPct > 0` または `outOfGamutPct > 15` または `fourColorBlackCount > 0`
    - `pass`: 上記いずれにも該当しない
- **7種分版・検査表示モード**:
  - `composite_proof`（全版ソフトプルーフ）/ `plate_c` / `plate_m` / `plate_y` / `plate_k` / `tac_heatmap`（総インキ量超過ヒートマップ）/ `gamut_warning`（色域外ハイライト）を切り替えると、リアルタイムSVGトンボ＆プルーフ図の描画内容が即座に切り替わる。
- **リアルタイム SVG 図（2種）**:
  - コーナートンボ・センタートンボ・仕上線・塗り足し線・安全線＋選択モードのパッチ／プルーフ比較図。
  - 4版 C/M/Y/K 平均・最大値＋総インキ量 TAC バー分布図（上限 TAC 破線付き）。
- **数値・ラベル無効値防御**:
  - 全数値欄は `Number.isFinite` ガード・範囲クランプ・`-0` 正規化を徹底し、`NaN` / `±Infinity` を一切漏らさない。
  - 数値欄への無効値入力時は即時エラーとし、`onBlur` で直前の有効値へ復帰しつつ入力エラー由来の `role="alert"` を解除する。
  - プリセット／作業ラベルは `trim()` 前に制御文字・孤立サロゲートを拒否する。

## シナリオ 4: 作品切替分離・50段Undo/Redo・汚染キー6種・隔離と全5書込経路3点ロールバック

- **作品切替分離（`projectId` A → B）**:
  - A の設定・全数値下書き・一過性 `lastError`・本体確認モーダル・隔離解除確認モーダル・進行中 `FileReader` は B へ持ち越さない。
  - 切替先 B が破損・隔離状態なら即時 `role="alert"` を表示し、A の正常データに影響しない。
- **50段 Undo/Redo と同値抑止**:
  - 同値更新は履歴を積まず `localStorage.setItem` を呼ばない。最大 50 段まで Undo/Redo 可能。
  - 全 5 書込経路（通常更新・Undo・Redo・初期化／JSON取込・隔離解除）で保存失敗時または `clearTopLevelCorruption()` のリードバック不一致時に、メモリ・履歴スタック・ストレージ生キャッシュ（`prevRawCache`）・`lastError = prevLastError` の完全ロールバックを行う。
- **汚染キー6種安全とプロトタイプ継承 `localStorage`**:
  - ストレージ内のスコープ一覧はエントリ配列で直列化する。
  - `projectId` に `"__proto__"`, `"constructor"`, `"prototype"`, `"toString"`, `"valueOf"`, `"hasOwnProperty"` の 6 種を通常キーと同時共存させて保存→再ハイドレート→1件更新し、全キーが欠落せず復元され、`Object.prototype` が無汚染であることを検証する。
  - `!("localStorage" in globalThis)` によるプロトタイプ継承 `localStorage` に対応し、`Map`＋`Object.create(null)`＋`Object.hasOwn` を徹底する。
- **エンベロープ厳格検証・容量上限分離・スコープ隔離**:
  - 重複 `scopeKey`、通常エントリ／隔離エントリの許可キー混入、未知エンベロープキーを全面拒否する。
  - 書込前に合算 4 MiB 上限を検査し、超過時はロールバックする。
  - 単一パック上限（UTF-8 `1,048,576` B / `10,000` nodes / depth `16`［コンテナ開始時のみ加算で深さ 16 葉あり受理・17 拒否］）と合算ストレージ上限（UTF-8 `4,194,304` B / `100,000` nodes / depth `16`）を分離する。
  - 単一スコープ破損は対象スコープのみ無汚染 `__quarantined` マーカーで隔離し他スコープは維持する。隔離中の通常書込・Undo/Redo を全面ブロックし、UI 明示解除でのみ復帰する。
- **単一 `role="alert"` 排他規則**:
  - スタジオ内は同時に最大 1 個の `role="alert"` とする。
  - 破損状態は連続 2 回読取・`StrictMode` 下でも維持する。非隔離時の `info` 通知は `role="status"` に排他切替する。一過性 `lastError` はスコープ切替および正常書出時にクリアし、永続破損警告は保護する。

## シナリオ 5: 確認モーダル・LIFO Escape・ボタンキーボード＆クリック両側防御

- **確認モーダル（初期化／JSON取込／隔離解除）**:
  - キャンセル時は設定・履歴・ストレージともに不変で、再オープン→再確定が正常に動作する。
  - 確定失敗ロールバック後は確認アクションを再発行して回復再確定できる。
  - 別 `nativeEvent` での高速 2 連打は `WeakSet<ConfirmAction>` により単回実行に抑え、`localStorage.setItem` は 1 回のみ呼ばれる。
- **LIFO Escape 制御**:
  - 確認モーダル表示中のみ `registerModalEscapeHandler` へ登録し、`window.addEventListener("keydown")` は一切使用しない。
  - 2 重登録時は 1 回目 Escape で後登録のみ閉じて先登録が残り、2 回目 Escape で `hasActiveModalEscapeHandler() === false` になる。
  - 通常時・閉鎖時・本体モーダル表示中の折りたたみ時・作品切替時・アンマウント時は `hasActiveModalEscapeHandler() === false`。
  - 入力欄内 Escape はモーダル表示中共通ハンドラを優先する。
- **ボタン上キーボード＆クリック両側防御**:
  - トグルボタンを含む全操作ボタンと確定ハンドラに `disabled`・`lockedScope`・`ev.currentTarget.disabled` の両側ガードを適用する。
  - `Enter` / `" "` かつ IME 変換中／`keyCode === 229`／`repeat`／`altKey`／`ctrlKey`／`metaKey` で `preventDefault()` 抑止かつ操作非発火。`Ctrl+S` / `Alt+1` / `Cmd+S` を遮断しない。

## シナリオ 6: 4形式書き出し・`blob:` URL 3点検証・厳格JSON読込（`FileReader`）

- **厳格 JSON スキャナ**:
  - BOM 除去前に UTF-8 `1,048,576` B 境界を検査（BOM 3B 込みで `1,048,577` B を拒否）。
  - オブジェクトキー内の短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）、`0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`、孤立サロゲート（生・`\uXXXX`）、重複復号キー、汚染キー 6 種、`__quarantined`（エスケープ含む）、`1e309` / `-1e309`、未知キー、深さ 17 / `10,001` nodes を全面拒否。深さ 16 の葉ありは受理。
- **`FileReader` 読込防御**:
  - 0B・上限超過（`1,048,577` B）検査**より前**に進行中 `abortActiveReader()` を実行し必ず `readerGenRef += 1` する。
  - 0B・BOM のみ・非文字列・復号後 UTF-8 超過を拒否。
  - 競合・作品切替・閉鎖・`disabled`・保護遷移・アンマウント時に `abort()`。
  - `onload` / `onerror` / `onabort` すべてで世代トークン・`selfAbort` 除外・最新 `lockedScope` 再検査を行い、遅着は無視、`value = ""` へリセットする。
- **CSV 書き出し防御**:
  - 単一 BOM、セル内 `\uFEFF` 除去、不可視先頭空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / 混入 BOM・`\t`/`\r`/`\n` 非スキップ・単独 `\t`/`\r`/`\n` 保護）数式防御、純負数保持。
  - 単一パス正規表現で先頭 `https?://...` を保護しつつ `file://(?:localhost)?/...` / `/Users/` / `/home/` / `[A-Za-z]:[\\/]` ローカルパスを除去し、後続 `v1.0` / `1/2` を保持する。
- **Markdown 書き出し防御**:
  - 先にローカルパスを除去してから、HTML 文字参照復号（`0xD800..0xDFFF` サロゲート参照は `""` 化、`&tab;`/`&newline;`/`&nbsp;`→制御／不可視展開＋二重参照＋C0/C1 数値参照 `&#0;`/`&#1;`）と不可視文字・孤立サロゲート除去を最大 8 回反復引き継ぎする。
  - 非 `/g` 検査で危険スキーム検出または上限 8 回未収束時は fail-closed 遮断し、最終サニタイズ後も再検査する。
  - 単一パスで `<`/`>`/`\`/`|`/`[`/`]`/`(`/`)`/`` ` ``/`*`/`_` をエスケープ（内部マーカー非二重エスケープ）、改行無害化、非有限値は `"—"` 化。
- **SVG 書き出し防御**:
  - 書き出し時に全 CSS 変数を具体 HEX へ解決し、`var(--` / `url(` / `<clipPath` 残留ゼロ・外部参照ゼロ・`<title>` ローカルパス除去。
  - XML 5 文字エスケープ、制御文字＆孤立サロゲート除去、有限正数 `viewBox`。
- **`blob:` URL 3点検証**:
  - 全 4 形式で `typeof === "string"`・`startsWith("blob:")`・空白なし非空・`new URL(url).protocol === "blob:"` を検証。
  - 不正 URL 返却時は `anchor.click()` 非実行＋`role="alert"`・`anchor` 除去、`try/finally` で失敗時成功通知抑止、アンマウント時に遅延回収待ち URL を回収する。

## シナリオ 7: テーマ規約・レスポンシブ表示・実ブラウザ確認

- `src/styles/theme.css` 定義済み CSS 変数のみを使用する（ハードコード色・`rgba(`・10px 未満フォント・小数 px・`disabled:opacity-(!=100)`・`opacity-(30|40|45|50|60|70|80|95)`・`truncate`・`maxLength=`・`bg|border|text-(white|black)` ゼロ、`break-words`・`useId()` 使用）。
- 実 Chrome で展開状態のダーク／ライト両テーマ × 3 サイズ（`1920x1080` / `1280x800` / `390x844`）において `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認する。
