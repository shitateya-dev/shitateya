# 利用者シナリオ: 印刷CMYKソフトプルーフ・総インキ量警告・4版分版・入稿プリフライトスタジオ（Issue #1351）

## 対象者・目的・背景

漫画家・同人誌制作者・ポスターやチラシのグラフィックデザイナーが、スクリーントーンパネル内から「印刷CMYKプルーフ・入稿プリフライトスタジオ」を開き、画面上のRGB原稿を印刷所入稿前に確認できることを保証する。6種の印刷規格見本を起点に、用紙プロファイル切替、GCR/UCR黒版生成、総インキ量（TAC）上限制御、色域外ハイライト、4版分版（C/M/Y/K）、仕上寸法・塗り足し・安全余白・実効解像度（DPI）検査、4形式書き出し／安全JSON読込、作品別永続化、異常データ隔離復旧を画面内で安全に完結できる。

- **検証対象色のスコープ境界**: 本スタジオは6種の印刷規格見本が持つ固定代表カラーパッチ群（各見本16パッチ：肌色・空・ロゴ・高彩度色・グレー階調・リッチブラック・4色黒テキスト等）と、利用者が任意に指定できる単一のスポット確認色（`spotCheckHex`）を評価対象とする（任意ビットマップ画像の全画素読取は本PRの範囲外とする）。

---

## 対象ファイル境界（ZERO-RUST）

- `docs/system/scenarios/print-cmyk-preflight-1351.md`（本シナリオ）
- `src/features/photo/printCmykPreflightEngine.ts`（純粋RGB↔CMYKソフトプルーフ・GCR/UCR・TAC制限・CIELAB ΔE76色域外検知・プリフライト判定・SVG図生成・4形式書き出し・厳格JSONスキャナ／検証）
- `src/features/photo/printCmykPreflightStore.ts`（`projectId`可逆分離`localStorage`永続化・`useSyncExternalStore`・50段Undo/Redo・全6書込経路3点ロールバック・汚染キー6種対応・スコープ単位隔離）
- `src/features/photo/PrintCmykPreflightStudioPanel.tsx`（外側`<div data-testid="print-cmyk-preflight-panel">`＋`<button aria-expanded>`折りたたみUI・隔離バナー常時可視・確認モーダル・`FileReader`読込・`blob:`書き出し）
- `src/features/photo/ScreentonePanel.tsx`（末尾への最小配線 2〜6 行のみ）
- `src/scenarios/print-cmyk-preflight-1351.test.ts`（実DOM＋React 19 `createRoot`＋`StrictMode`検証）

Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および他並行作業領域は一切変更しない。

---

## シナリオ 1: 初期折りたたみ状態でのゼロ書込・既存パネル非干渉・異常隔離の常時可視性

- **前提**: `ScreentonePanel` の末尾に `PrintCmykPreflightStudioPanel` が初期折りたたみ状態で統合され、親の `projectId` / `disabled` / `storage` / `blobRevokeGraceMs` がそのまま引き継がれる（テストのストレージDIが確実に効くこと）。
- **通常時の期待結果**:
  - 初期描画時、折りたたみ状態での `projectId` A→B 切替時、および**展開操作単体**時、`localStorage.setItem` 呼び出し回数は **0 回**。
  - 外側コンテナは `<div data-testid="print-cmyk-preflight-panel">`＋`<button data-testid="print-cmyk-preflight-toggle" aria-expanded="false">` 構成であり、`<details>` に閉じ込めない。
  - 非隔離状態では子スタジオ内の `role="alert"` 要素数は **0 個** とし、既存の `src/scenarios/screentone-speedlines-1261.test.ts`（全4テスト：`role="alert"` 厳密に1件・`hasActiveModalEscapeHandler()` 等）が変更なしで全通過する。
- **異常時の期待結果（折りたたみ状態・サイレント書込禁止）**:
  - 該当 `projectId` の保存データまたは保存領域全体が破損・隔離状態にある場合、初期マウント時および `projectId` 切替時でも `localStorage.setItem` は **0 回**（読取時のサイレント書込なし）。
  - 破損・隔離状態では**折りたたみ状態であっても** `<div role="alert">` 警告バナー、「隔離を解除して初期化」ボタン、および解除確認モーダルが実画面で可視かつ操作可能である（ただし親から `disabled={true}` または `projectId === null` が渡された場合は操作不可）。
  - 展開中に**本体専用確認モーダル（初期化／JSON取込）**を開いた状態で折りたたむと、本体専用確認モーダルは自動閉鎖され `hasActiveModalEscapeHandler() === false` へ戻る。
  - 展開中に**隔離解除確認モーダル**を開いた状態で折りたたむと、同モーダルは閉じずに可視性を維持し、`hasActiveModalEscapeHandler() === true` のまま Escape・キャンセル・確定で閉じられる。

## シナリオ 2: 6種印刷規格見本と本物のRGB↔CMYKソフトプルーフ・GCR/UCR・TAC制限

- **見本一覧（6種）と初期合否期待値**:
  1. `japan_color_magazine`: 商業誌カラー Japan Color 2001（A4・350dpi・塗り足し3mm・`tacLimitPct: 300`・`gcrStrengthPct: 60`・`applyTacLimit: true`・十分画素 `2976×4175`）→ 初期合否 `"pass"` または高彩度/4色黒なし構成で **`"pass"`**
  2. `doujin_b5_cover`: 同人誌 B5 表紙（B5・350dpi・塗り足し3mm・`tacLimitPct: 280`・`gcrStrengthPct: 65`・`applyTacLimit: true`・十分画素 `2591×3624`）→ 初期合否 **`"pass"`**（色域外率 `<= 15%` かつ4色黒パッチなし）
  3. `poster_b2_coated`: 商業ポスター大判 B2（B2・300dpi・塗り足し5mm・`tacLimitPct: 300`・`gcrStrengthPct: 55`・`applyTacLimit: true`・十分画素 `6201×8717`）→ 初期合否 **`"pass"`**
  4. `manga_mono_600`: モノクロ漫画原稿（B5・600dpi・塗り足し3mm・`newsprint_gray`・K版単色・`tacLimitPct: 100`・`gcrStrengthPct: 100`・`applyTacLimit: true`・十分画素 `4441×6213`・無彩色パッチのみ）→ 初期合否 **`"pass"`**
  5. `fogra39_offset`: 欧米オフセット FOGRA39（A3・300dpi・塗り足し3mm・`tacLimitPct: 320`・`gcrStrengthPct: 50`・`applyTacLimit: true`・十分画素 `3579×5031`）→ 初期合否 **`"pass"`**
  6. `vivid_gamut_stress`: 高彩度色域外チェック見本（はがき・350dpi・塗り足し3mm・`swop_v2`・`tacLimitPct: 260`・`gcrStrengthPct: 20`・`applyTacLimit: false`・不足画素 `1200×1700`・蛍光青 `#0022FF`／蛍光緑 `#00FF44`／高彩度マゼンタ `#FF00AA`／リッチブラック `#000000`／4色黒文字 `#1A1816` 含む）→ 初期合否 **`"fail"`**（`outOfGamutPct > 15`・`rawTacExceededAreaPct > 0`・`fourColorBlackCount > 0`・DPI不足すべて検出）
- **4種印刷プロファイルと `tacLimitPct` 範囲整合**:
  - `japan_color_2001`（用紙白色点 `[249,248,244]`・TVIドットゲイン `16%`・色域外しきい値 ΔE76 `> 6.0`）
  - `fogra39`（用紙白色点 `[248,249,246]`・TVIドットゲイン `14%`・色域外しきい値 ΔE76 `> 6.0`）
  - `swop_v2`（用紙白色点 `[245,244,238]`・TVIドットゲイン `20%`・色域外しきい値 ΔE76 `> 6.5`）
  - `newsprint_gray`（用紙白色点 `[228,224,212]`・TVIドットゲイン `26%`・色域外しきい値 ΔE76 `> 8.0`・K版単色）
  - `tacLimitPct` の UI・JSON 有効範囲は **`100..320`** とし、カラープロファイル用クイックプリセットは **`240 / 260 / 280 / 300 / 320%`**、モノクロ（`newsprint_gray`）用クイックプリセットは **`100%`** とする。カラー見本→`newsprint_gray` 切替時は `tacLimitPct` を `100` へ自動連動し、`newsprint_gray`→カラープロファイル切替時は `tacLimitPct < 240` の場合のみ `300` へ復帰する（`240..320` の手動設定は保持する）。
- **RGB↔CMYK変換・GCR/UCR・TAC制限・色域外の定量条件**:
  - **単一スライダ GCR/UCR 方式**: `gcrStrengthPct: 0..100` で下色除去＋黒版置換率を連続制御する（0%側が低GCR／高CMY、100%側が最大GCR／黒版主導）。
  - **白の不変性**: `#FFFFFF` 入力時は全プロファイルで `C === 0 && M === 0 && Y === 0 && K === 0 && rawTotalInkPct === 0 && totalInkPct === 0` となる。
  - **厳密単調性**: カラープロファイルで `#000000` に対し `gcrStrengthPct` を `0 → 50 → 100` へ増やすと、`K(0) < K(50) < K(100)`・`(C+M+Y)(0) > (C+M+Y)(50) > (C+M+Y)(100)`・`rawTotalInkPct(0) > rawTotalInkPct(50) > rawTotalInkPct(100)` が厳密成立する（定数返し不可）。
  - **CIELAB ΔE76 と彩度低下・無彩色偽陽性防止**:
    - sRGB → 線形RGB → XYZ（D65）→ CIELAB で ΔE76 を計算する（入力sRGBとソフトプルーフsRGBを同一D65白色点で比較する相対色差評価）。
    - `#0022FF`（蛍光青）および `#00FF44`（蛍光緑）を `japan_color_2001` で変換すると、ソフトプルーフの HSL/HSV 彩度が入力より明確に低下（Δ彩度 `>= 0.15`）し、`deltaE > 6.0` かつ `outOfGamut === true` となる。
    - 無彩色 `#000000` / `#808080` / `#FFFFFF` はカラープロファイルおよび `newsprint_gray` の双方で `outOfGamut === false` となる（偽陽性ゼロ）。
  - **`newsprint_gray`**: 常に `C === 0 && M === 0 && Y === 0 && totalInkPct === K` となり、強有彩色（例 `#0022FF` / `#FF0044`、`chroma > 0.12`）は `outOfGamut === true` となる。
  - **TAC 超過指標（raw と適用後の分離）**:
    - `rawTotalInkPct`（TAC制限前の潜在インキ総量）と `totalInkPct`（`applyTacLimit: true` 時は制限適用後）を別指標として返す。
    - 低 GCR の `#000000`（`gcrStrengthPct: 0`、`tacLimitPct: 280`）では `rawTotalInkPct > 280` かつ `rawTacExceeded === true` となり、`applyTacLimit: true` 時は `totalInkPct <= 280 + 1e-6` かつ `tacExceeded === false` へ収まる（一方、潜在超過は `rawMaxTotalInkPct` / `rawTacExceededAreaPct` として引き続き観測可能）。
  - **4色黒判定（`fourColorBlackCount`）**:
    - `newsprint_gray` 時は常に `0`。
    - カラープロファイル時、**実効（制限適用後）またはテキスト用暗色パッチ**（対象フラグ `isTextInk === true` または輝度 `L* < 28`）において **`C >= 30 && M >= 30 && Y >= 30 && K >= 20`** を満たすパッチ数を `fourColorBlackCount` として計上する（例: `vivid_gamut_stress` の `#1A1816` テキストパッチを確実に検出し、高GCR 100% 時は `0` になる）。

## シナリオ 3: 仕上寸法・塗り足し・安全余白・実効解像度（DPI）・7種分版モードとSVG図更新

- **仕上寸法・塗り足し・安全余白・DPI プリフライト**:
  - `A4`（210×297mm）/ `B5`（182×257mm）/ `A3`（297×420mm）/ `B2`（515×728mm）/ `postcard`（100×148mm）/ `custom`（50〜1200mm）、塗り足し `bleedMm: 0..10`、安全余白 `safeMarginMm: 0..20`、目標解像度 `targetDpi: 150 | 300 | 350 | 600`、原稿ピクセル寸法 `sourceWidthPx` / `sourceHeightPx`（100〜20000）を扱う。
  - **幾何破綻ガード**: `safeMarginMm * 2 >= Math.min(trimWidthMm, trimHeightMm)` の入力は拒否・エラー通知し、安全余白線矩形が負の幅／高さにならないことを保証する。
  - `totalWidthMm = trimWidthMm + 2 * bleedMm`、`totalHeightMm = trimHeightMm + 2 * bleedMm`、必要画素数 `ceil((totalMm / 25.4) * targetDpi)`、実効解像度 `effectiveDpi = min(srcW / totalWidthInch, srcH / totalHeightInch)` を正確に算出する。
  - **入稿合否判定（`"pass" | "warn" | "fail"`）**:
    - `fail`: `effectiveDpi < targetDpi * 0.8` または `bleedMm < 1` または **`applyTacLimit === false` かつ `rawTacExceededAreaPct > 15`**
    - `warn`: `effectiveDpi < targetDpi - 0.5` または `bleedMm < 3` または **`effectiveTacExceededAreaPct > 0`** または `outOfGamutPct > 15` または `fourColorBlackCount > 0`
    - `pass`: 上記いずれにも該当しない
    - （注: `applyTacLimit: true` で実効超過 `effectiveTacExceededAreaPct === 0` に抑制した場合は、潜在超過 `rawTacExceededAreaPct > 0` を情報バッジに表示しつつ `pass` へ回復可能とし、利用者がTAC制限の効果を合否上で明確に観測できる。）
- **7種分版・検査表示モードとSVG定量変化**:
  - `composite_proof`（全版ソフトプルーフ）/ `plate_c` / `plate_m` / `plate_y` / `plate_k` / `tac_heatmap`（総インキ量超過ヒートマップ）/ `gamut_warning`（色域外ハイライト）。
  - 単版モード（`plate_c`/`m`/`y`/`k`）は該当版のインキ濃度に応じた色・ラベル（例 `data-view-mode="plate_c"` と `C版` 表記）を描画し、`newsprint_gray` では C/M/Y 平均・最大値が厳密に `0%`。
  - `tac_heatmap` は `rawTotalInkPct > tacLimitPct` の超過パッチを危険色ハイライトし、`gamut_warning` は `outOfGamut === true` のパッチを警告マゼンタ枠／ラベルで明示する。
  - 4版分布図 SVG は C/M/Y/K 平均・最大バーと、`tacLimitPct` の値に連動した位置の上限破線（`data-tac-limit`）を描画する。
- **数値・ラベル無効値防御**:
  - 全数値欄は `Number.isFinite` ガード・範囲クランプ・`-0` 正規化を徹底し、`NaN` / `±Infinity` を一切漏らさない。
  - 数値欄への無効値入力時は即時エラーとし、`onBlur` で直前の有効値へ復帰しつつ**入力エラー由来の `role="alert"` のみ**を解除する（永続破損・隔離警告は絶対に消さない）。
  - 作業ラベルは `trim()` 前に制御文字・孤立サロゲートを拒否する。

## シナリオ 4: 作品切替分離・50段Undo/Redo・汚染キー6種・隔離と全6書込経路3点ロールバック

- **作品切替分離（`projectId` A → B）**:
  - A の設定・全数値下書き・一過性 `lastError`・本体確認モーダル・隔離解除確認モーダル・進行中 `FileReader` は B へ持ち越さない。
  - 切替先 B が破損・隔離状態なら即時 `role="alert"` を表示し、A の正常データに影響しない。
- **50段 Undo/Redo と同値抑止**:
  - 同値更新は履歴を積まず `localStorage.setItem` を呼ばない。最大 50 段まで Undo/Redo 可能。
  - 全 **6 書込経路**（①通常更新・②Undo・③Redo・④初期化・⑤JSON取込・⑥隔離解除）で保存失敗時、および `clearTopLevelCorruption()` の**例外なしのリードバック不一致（サイレント失敗）**時に、メモリ・履歴スタック・ストレージ生キャッシュ（`prevRawCache`）・`lastError = prevLastError` の完全ロールバックを行う。
- **汚染キー6種安全とプロトタイプ継承 `localStorage`**:
  - ストレージ内のスコープ一覧はエントリ配列で直列化する。
  - `projectId` に `"__proto__"`, `"constructor"`, `"prototype"`, `"toString"`, `"valueOf"`, `"hasOwnProperty"` の 6 種を通常キーと同時共存させて保存→再ハイドレート→1件更新し、全キーが欠落せず復元され、`Object.prototype` が無汚染であることを検証する。
  - `!("localStorage" in globalThis)` によるプロトタイプ継承 `localStorage` に対応し、`Map`＋`Object.create(null)`＋`Object.hasOwn` を徹底する。
- **エンベロープ厳格検証・容量上限分離・スコープ隔離**:
  - 重複 `scopeKey`、通常エントリ／隔離エントリの許可キー混入、未知エンベロープキーを全面拒否する。
  - 書込前に合算 4 MiB 上限を検査し、超過時はロールバックする。
  - 単一パック上限（UTF-8 `1,048,576` B / `10,000` nodes / depth `16`［コンテナ開始時のみ加算で深さ 16 葉あり受理・17 拒否］）と合算ストレージ上限（UTF-8 `4,194,304` B / `100,000` nodes / depth `16`）を分離する。
  - 上限値ちょうど受理・上限+1拒否、UTF-16 `.length` 以下だが UTF-8 超過のマルチバイト入力、「単一OK・合算NG」と「合算OK・単一NG」の対を検証する。
  - 単一スコープ破損は対象スコープのみ無汚染 `__quarantined` マーカーで隔離し他スコープは維持する。隔離中の通常書込・Undo/Redo を全面ブロックし、UI 明示解除でのみ復帰する。
- **単一 `role="alert"` 排他規則**:
  - スタジオ内は同時に最大 1 個の `role="alert"` とする。隔離バナー表示中に二次エラーが発生しても第 2 の `role="alert"` を増やさず単一アラート排他を守る。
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
  - 入力欄内 Escape はモーダル表示中共通ハンドラを優先する。IME 変換中の Escape は変換取消を優先しモーダルを閉じない。
- **ボタン上キーボード＆クリック両側防御（隔離操作との分離）**:
  - **通常編集・保存・本体確認モーダル確定**のボタンとハンドラには `disabled`・`lockedScope`・`ev.currentTarget.disabled` の両側ガードを適用する。
  - **折りたたみトグル・隔離解除ボタン・隔離解除確認モーダル操作**は隔離中（`lockedScope === true`）でも操作可能とするため、`disabled` / `ev.currentTarget.disabled` のみでガードする（親 `disabled={true}` または `projectId === null` の時は操作不可）。
  - `Enter` / `" "` かつ IME 変換中／`keyCode === 229`／`repeat`／`altKey`／`ctrlKey`／`metaKey` の場合は `preventDefault()` を呼ばない（`defaultPrevented === false`）かつ操作ハンドラを発火させない。`Ctrl+S` / `Alt+1` / `Cmd+S` を遮断しない。

## シナリオ 6: 4形式書き出し・`blob:` URL 3点検証・厳格JSON読込（`FileReader`）

- **JSON 書き出し・往復・厳格 JSON スキャナ**:
  - JSON 書き出しはフォーマット名・スキーマ版・ローカルパス除去済み `scopeLabel`・正規化済み設定を出力し、非有限値・汚染キーを含まず、再取込で往復一致する。
  - BOM 除去前に UTF-8 `1,048,576` B 境界を検査（BOM 3B 込みで `1,048,577` B を拒否）。
  - オブジェクトキー内の短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）、`0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`、孤立サロゲート（生・`\uXXXX`）、重複復号キー、汚染キー 6 種（生・`\uXXXX` エスケープ）、`__quarantined`（生・エスケープ）、`1e309` / `-1e309`、末尾ゴミ、未知キー、深さ 17 / `10,001` nodes（非スタックオーバーフロー）、範囲／相互制約違反（`safeMarginMm * 2 >= trimMm` 等）を全面拒否。深さ 16 の葉ありは受理。
- **`FileReader` 読込防御**:
  - 0B・上限超過（`1,048,577` B）検査**より前**に進行中 `abortActiveReader()` を実行し必ず `readerGenRef += 1` する。
  - 0B・BOM のみ・非文字列・復号後 UTF-8 超過を拒否。
  - 競合・作品切替・閉鎖・`disabled`・保護遷移・アンマウント時に `abort()`。
  - `onload` / `onerror` / `onabort` すべてで世代トークン・`selfAbort` 除外（自己 `abort` は無通知、外部 `onabort` はエラー通知）・最新 `lockedScope` 再検査を行い、遅着は無視。早期 return 時を含め `input.value = ""` へリセットする。
- **CSV 書き出し防御**:
  - 単一 BOM（二重 BOM 不可）、セル内 `\uFEFF` 除去、不可視先頭空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / 混入 BOM・`\t`/`\r`/`\n` 非スキップ・単独 `\t`/`\r`/`\n` 保護）数式防御、純負数保持、RFC 4180 クォート。
  - 単一パス正規表現で先頭 `https?://...` を保護しつつ `file://(?:localhost)?/...` / `/Users/` / `/home/` / `[A-Za-z]:[\\/]` ローカルパスを除去し、後続 `v1.0` / `1/2` を保持する。
- **Markdown 書き出し防御**:
  - 先にローカルパスを除去してから、HTML 文字参照復号（`0xD800..0xDFFF` サロゲート参照は `""` 化、`&tab;`/`&newline;`/`&nbsp;`→制御／不可視展開、`&colon;`、二重参照、C0/C1 数値参照 `&#0;`/`&#1;`）と不可視文字・孤立サロゲート除去を最大 8 回反復引き継ぎする。
  - 非 `/g` 検査で危険スキーム（`javascript:` / `vbscript:` / `data:` / `file:`）を検出した場合または上限 8 回未収束時は fail-closed 遮断し、最終サニタイズ後も再検査する。通常テキスト・通常数値参照は過剰拒否しない。
  - 単一パスで `<`/`>`/`\`/`|`/`[`/`]`/`(`/`)`/`` ` ``/`*`/`_` をエスケープ（内部マーカー非二重エスケープ）、改行無害化、非有限値は `"—"` 化。
- **SVG 書き出し防御**:
  - 書き出し時に全 CSS 変数を具体 HEX へ解決し、`var(--` / `rgba(` / `href` / `xlink:href` / `url(` / `<clipPath` / `<script>` / `on*` 残留ゼロ・外部参照ゼロ・`<title>` ローカルパス除去。
  - XML 5 文字エスケープ、制御文字＆孤立サロゲート除去、有限正数 `viewBox`、`DOMParser("image/svg+xml")` で `parsererror` ゼロ。
- **`blob:` URL 3点検証**:
  - 全 4 形式で `typeof === "string"`・`startsWith("blob:")`・空白なし非空・`new URL(url).protocol === "blob:"` を検証。
  - 不正 URL 返却時は `anchor.click()` 非実行＋`role="alert"`・`anchor` 除去、`try/finally` で失敗時成功通知抑止、アンマウント時に遅延回収待ち URL を回収する。

## シナリオ 7: テーマ規約・レスポンシブ表示・実ブラウザ確認

- `src/styles/theme.css` 定義済み CSS 変数のみを使用する（ハードコード色・`rgba(`・10px 未満フォント・小数 px・`disabled:opacity-(!=100)`・`opacity-(30|40|45|50|60|70|80|95)`・`truncate`・`maxLength=`・`bg|border|text-(white|black)` ゼロ、`break-words`・`useId()` 使用）。
- 実 Chrome で展開状態のダーク／ライト両テーマ × 3 サイズ（`1920x1080` / `1280x800` / `390x844`）および折りたたみ状態の隔離バナー＋解除確認モーダル（特に `390x844`）において `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認する。

## テストで失敗すべき理由（実装前）

- 実装前の時点では `printCmykPreflightEngine.ts`・`printCmykPreflightStore.ts`・`PrintCmykPreflightStudioPanel.tsx` が存在せず、`ScreentonePanel.tsx` にスタジオ配線もないため、本シナリオ検証テスト（`src/scenarios/print-cmyk-preflight-1351.test.ts`）はモジュール解決または画面要素検出で明確に失敗する。実装完了後に同一テストで全シナリオの通過を確認する。
