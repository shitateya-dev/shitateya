# 利用者シナリオ: 色空間変換（CST）＆ ACEScct / DaVinci Wide Gamut 級カラーマネジメントスタジオ

- 関連 Issue: #1325
- 対象画面: タイムライン（Timeline / Edit）ワークスペースのカラーインスペクタ内「カラーノードグラフ」パネル末尾「色空間変換スタジオ（CST）」
- 今回のスコープと境界（本 PR は `Closes #1325` で解決確定させる）:
  - **本 PR の責務**: 6 種現場定番ワークフロー見本、業務用シネマカメラ Log・SDR・HDR ガンマ伝達関数（入力 9 種・出力 6 種、正逆変換高精度一致）と 9 種色域（CIE 1931 xy 原色座標＋D65 / ACES D60 白色点からの 3×3 RGB↔XYZ 行列＆Bradford 色順応行列）、パイプライン変換（入力 Log → 入力リニア → XYZ［Bradford 色順応］→ 作業色域［露出 EV `-4..+4`・色温度シフト `-100..+100`・色相ティント `-100..+100`］→ トーンマッピング［`none` / `luminance_rolloff` / `davinci_sat_preserve` / `aces_filmic`・ピーク輝度 `100..10000 nits`］→ 色域圧縮［`none` / `smooth_compress` / `hard_clip`］→ 出力色域 → 出力ガンマ）、算出指標（18% ミドルグレー入力→出力コード値、ダイナミックレンジ段数、ハイライトロールオフ余裕率、色域外クリッピング率、入力↔出力色域カバレッジ比、最大彩度保持率）、リアルタイム SVG 図（入力→出力ガンマ伝達曲線図［18% グレー基準線付き］＋CIE 1931 xy 入力／作業／出力 3 色域三角形比較図）、5 形式書き出し（`.cube` 17³ 3D LUT / JSON / CSV / Markdown / SVG）、厳格 JSON 検証・確認モーダル付き再読込、`FileReader` 安全制御、50 段 Undo/Redo、`clipScopeKey` 可逆分離永続化、未ハイドレート保護、3 点ロールバック、トップレベル破損読取専用保護＋スコープ単位隔離（`__quarantined`）＋UI 明示解除、単一 `role="alert"` 排他制御、LIFO Escape 制御、テーマ規約、3 解像度（ダーク／ライト）対応。
  - **ZERO-RUST 境界と前提明示**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。本機能はフロントエンド完結の色科学パイプライン計算・可視化・3D LUT（`.cube`）設計スタジオであり、UI および書き出しレポート内に **「ローカル色科学プレビュー（実フレーム映像レンダリング非接続）」** である旨を明示する。
  - **既存契約の非退行**: `ColorNodeGraphPanel.tsx` への変更は末尾への最小配線のみ（既存 `clipScopeKey` をそのまま渡す）とし、既存テスト 6 本（`color-subpanels-clip-scope-1253` / `color-node-graph-344` / `color-node-presets-745` / `ux-v17-polish-604` / `ux-v21-polish-630` / `theme-contrast-552`）および初期折りたたみ時の `localStorage.setItem` 0 回契約（破損・隔離データ存在時含む）を一切破壊しない。

## 用語・規格集合定義（一意化）

- **許容ガンマ伝達関数（正逆変換 EOTF/OETF 往復高精度一致）**:
  - **入力ガンマ集合（`CST_INPUT_GAMMAS`、9 種）**: `arri_logc3`, `arri_logc4`, `sony_slog3`, `red_log3g10`, `panasonic_vlog`, `acescct`, `davinci_intermediate`, `rec709`, `srgb`
    - 拡張として HDR 入力も受け入れる場合は `pq_st2084`, `hlg` も伝達関数定義に含める（既定入力選択欄には業務用 Log＋標準 SDR 9 種＋HDR 2 種の全 11 種を明示的に区分表示して許容集合を型と定数で一意化）。
  - **出力ガンマ集合（`CST_OUTPUT_GAMMAS`、6 種）**: `rec709`, `srgb`, `pq_st2084`, `hlg`, `acescct`, `davinci_intermediate`
    - 入力 11 種・出力 6 種の許容集合は定数配列と検証関数で厳格に分離し、出力にカメラ専用 Log（例: `arri_logc3`）等の非許容値が指定された場合は JSON 検証・API で拒否する。
  - **往復精度**: 各伝達関数は有効ドメイン内の基準点（例: 0.0・0.01・0.18［18% ミドルグレー］・1.0・高輝度 Log 値）において `|encode(decode(x)) - x| < 1e-4` かつ全出力 `Number.isFinite` ＆ `-0` 正規化を満たす。
- **許容色域集合（`CST_GAMUTS`、9 種）**:
  - `arri_wg3`（ARRI Wide Gamut 3・D65）、`arri_wg4`（ARRI Wide Gamut 4・D65）、`sgamut3_cine`（Sony S-Gamut3.Cine・D65）、`red_wg`（REDWideGamutRGB・D65）、`davinci_wg`（DaVinci Wide Gamut・D65）、`aces_ap1`（ACEScg / AP1・**ACES D60** `[0.32168, 0.33767]`）、`rec709`（Rec.709・D65）、`display_p3`（Display P3・D65）、`rec2020`（Rec.2020・D65）。
  - 各色域は正規 CIE 1931 xy 原色座標と白色点 xy から 3×3 RGB↔XYZ 変換行列を導出し、D60↔D65 間は Bradford 色順応行列を適用する。
  - 入力・出力色域は全 9 種、作業色域（`workingGamut`）は広色域作業空間 6 種（`davinci_wg`, `aces_ap1`, `arri_wg3`, `arri_wg4`, `sgamut3_cine`, `red_wg`）＋ `rec2020` / `display_p3` / `rec709`（全 9 種）を明示定義する。
- **トーンマッピング・色域圧縮・グレード調整値**:
  - `toneMapping`: `none` / `luminance_rolloff` / `davinci_sat_preserve` / `aces_filmic`
  - `gamutCompression`: `none` / `smooth_compress` / `hard_clip`
  - `peakNits`: `100..10000`（既定 SDR `100`、HDR10 `1000`）
  - `exposureEv`: `-4..+4`（段数）
  - `temperatureShift`: `-100..+100`（暖色／寒色バランス）
  - `tintShift`: `-100..+100`（緑／マゼンタ補正）
  - `label`: 任意のユーザーラベル（`trim()` 前に制御文字・孤立サロゲートを拒否、空許容または最大 80 文字）。

## シナリオ 1: 6 種現場定番ワークフロー見本とリアルタイム色科学指標・SVG 可視化

1. タイムラインワークスペースでカラータブ→「カラーノードグラフ」を開き、末尾に初期折りたたみで配置された「色空間変換スタジオ（CST）」を展開する。
   - 外側構造は `<div data-testid="color-space-transform-panel">`＋`<button aria-expanded>` とする（`<details>` の内側に閉じ込めない）。
   - **初期折りたたみ時は `localStorage.setItem` を 0 回**とする（破損・隔離データ存在時も含め、読取専用ハイドレートを維持）。
   - 折りたたみ状態であっても、対象クリップに破損・隔離データがある場合は `role="alert"` 警告バナーと明示解除確認モーダルが実ブラウザ上で可視かつ操作可能である。
2. 以下の 6 種見本をワンクリックで切り替えられ、入出力色域・ガンマ・トーンマッピング・色域圧縮・ピーク輝度・指標カード・ガンマ曲線 SVG・CIE 1931 xy 三角形比較 SVG が即座に更新される。手動調整後は見本表示が「カスタム」へ切り替わる。
   - `arri_logc3_to_rec709`: ARRI LogC3 / AWG3 → DWG / DaVinci Intermediate → Rec.709 / Rec.709（`davinci_sat_preserve`・`smooth_compress`・`100 nits`）
   - `sony_slog3_to_rec709`: Sony S-Log3 / S-Gamut3.Cine → DWG / DaVinci Intermediate → Rec.709 / Rec.709（`luminance_rolloff`・`smooth_compress`・`100 nits`）
   - `red_log3g10_dwg_rec709`: RED Log3G10 / REDWideGamut → DWG / DaVinci Intermediate → Rec.709 / Rec.709（`davinci_sat_preserve`・`smooth_compress`・`100 nits`）
   - `acescct_p3_cinema`: ACEScct / ACES AP1 → ACES AP1 / ACEScct → Display P3 / sRGB（`aces_filmic`・`smooth_compress`・`100 nits`、D60→D65 Bradford 色順応適用）
   - `slog3_to_hdr10_pq`: Sony S-Log3 / S-Gamut3.Cine → DWG / DaVinci Intermediate → Rec.2020 / PQ ST 2084（`luminance_rolloff`・`smooth_compress`・`1000 nits`）
   - `vlog_highlight_rolloff`: Panasonic V-Log / Rec.2020 → DWG / DaVinci Intermediate → Rec.709 / Rec.709（`luminance_rolloff`・`smooth_compress`・`100 nits`）
3. パイプライン定量・ゼロ／非ゼロ契約（ハリボテ防止）:
   - 全算出指標（18% ミドルグレー入力コード値→出力コード値、ダイナミックレンジ段数［stops］、ハイライトロールオフ余裕率、色域外クリッピング率［32〜64 広色域テストパッチ評価］、入力↔出力色域カバレッジ比［CIE 1931 xy 三角形面積比］、最大彩度保持率）はすべて `Number.isFinite` かつ `-0` 正規化。
   - **恒等変換ゼロ契約**: 入力＝作業＝出力色域かつ入力＝出力ガンマ（例: `rec709`/`rec709` → `rec709`/`rec709`）、`toneMapping: "none"`, `gamutCompression: "none"`, `exposureEv: 0`, `temperatureShift: 0`, `tintShift: 0` のとき、RGB 変換誤差は `1e-5` 未満、色域カバレッジ比は `100.0%`、色域外クリッピング率は `0.0%` となる。
   - **非ゼロ変化契約**:
     - `exposureEv` を `0` から `+2` にすると 18% ミドルグレーの出力コード値が有意に上昇する。
     - `aces_ap1`（D60）と `rec709`（D65）間の変換で Bradford 色順応により無彩色グレー `[0.18, 0.18, 0.18]` が中性（R≈G≈B、最大チャネル差 `< 1e-4`）に保たれる。
     - `arri_logc3_to_rec709` の色域カバレッジ比は広色域→狭色域のため `100%` より大きく、`rec709`→`rec2020` では `100%` 未満となる。
     - 同一広色域入力で `gamutCompression: "none"` / `"hard_clip"` と `"smooth_compress"` を切り替えると、色域外クリッピング率および／または最大彩度保持率が有意に変化する。
     - `slog3_to_hdr10_pq`（ピーク `1000 nits`）と `sony_slog3_to_rec709`（ピーク `100 nits`）でハイライトロールオフ余裕率・18% グレー出力コード値が有意に相違する。
4. 無効数値入力（空文字・`"-"`・`"NaN"`・`"Infinity"`・範囲外）時は対象入力欄へ `aria-invalid="true"` と単一 `role="alert"` 通知を表示し直前値を保持する。正常値入力・`blur`・見本切替・Undo/Redo・読込確定・クリップ切替時には無効状態をクリアする。

## シナリオ 2: 50 段 Undo/Redo・クリップ切替分離・汚染キー保護・3 点ロールバック・隔離と明示解除

1. 50 段のメモリ内 Undo/Redo を保持し、51 段目で最古履歴を押し出す。新規編集時に Redo 履歴を破棄する。同一値 no-op・バリデーション拒否・確認モーダル Cancel は履歴を消費しない。
2. `ColorNodeGraphPanel` の `clipScopeKey` をそのまま受け取り、クリップ A→B 切替時に設定・Undo/Redo 履歴・ドラフト・通知・`role="alert"`・本体確認モーダル・進行中 `FileReader` を完全分離する（一切持ち越さない）。切替先 B が破損・隔離状態の場合は即時警告を表示し、折りたたみ維持のまま切替した場合は `localStorage.setItem` 0 回を維持する。
3. 汚染キー 6 種（`__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty`, `valueOf`）を `Map`＋`Object.create(null)`＋`Object.hasOwn` および**エントリ配列形式（`[[scopeKey, entry], ...]`）のシリアライズ**で扱う。これにより 6 種すべてのキーが保存→再ハイドレート後も欠落・プロトタイプ汚染・組み込みメソッド衝突なく完全に復元される。
4. 未ハイドレート／SSR／`localStorage` ゲッターまたは `getItem` 例外（`SecurityError` 等）時は `if (!storage) return;` で早期復帰し、`hydrated = true` へ誤遷移しない。
5. **単一パック上限（1 MiB / 10,000 nodes / depth 16）**と**合算ストレージ上限（4 MiB / 100,000 nodes / depth 16）**を厳密に分離し、読込時・書込前の双方で検査する（`__quarantined` も合算検査対象に含め、他クリップ保存時に押し出さない）。
6. **トップレベル破損（`readOnlyCacheCorrupted`）**と**スコープ単位破損（`__quarantined`）**を分離し、隔離中スコープへの通常書込をブロックする。健全な他スコープは読み書き可能。UI の「隔離／破損を解除」操作（確認モーダル経由）を実行したときのみ明示解除する。
7. **全永続化書込パスでの 3 点ロールバック**: 通常保存・JSON 読込確定・隔離解除・トップレベル破損解除のいずれでも、書込例外・容量不足・合算上限超過・読み戻し不一致時はメモリ状態・Undo/Redo 履歴・ストレージ（キー不在→`removeItem`／正当文字列→直前文字列復元／破損生データ→元生バイト保持）の 3 点を完全にロールバックする。
8. 連続読取（React `<StrictMode>` 二重評価含む）でも単一 `role="alert"` が維持され、`info` 通知時は `role="status"` へ排他的に切り替わる。

## シナリオ 3: 5 形式書き出し（`.cube` 3D LUT / JSON / CSV / Markdown / SVG）・厳格 JSON 読込・`FileReader`・確認モーダル

1. **`.cube` 17³ 3D LUT 書き出し**:
   - 標準 Adobe / DaVinci Resolve 互換形式（`TITLE "..."`・`LUT_3D_SIZE 17`・`DOMAIN_MIN 0 0 0`・`DOMAIN_MAX 1 1 1`・`4,913`［17³］データ行）。
   - ループ順序は **R 最速 → G → B**（`for b -> for g -> for r`）。
   - タイトルは制御文字・改行・ダブルクォートをサニタイズし、全 `4,913×3 = 14,739` 数値が `Number.isFinite` かつ `-0` 正規化された有限小数（`[0.0, 1.0]` クランプ）。
2. **JSON 書き出し＆確認モーダル付き再読込**:
   - 厳格 O(N) 事前スキャン（BOM 除去前に UTF-8 1,048,576 B 境界検査）で、depth 16 受理 / 17 拒否、nodes 10,000 受理 / 10,001 拒否、オブジェクトキー内の短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）および `0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`・孤立サロゲート・重複復号キー・汚染キー 6 種・`__quarantined`（部分エスケープ含む）・`1e309` オーバーフロー数値をすべて拒否する。
   - 検証通過後に確認モーダルを開き、`Cancel` で完全不変＆再オープン再確定正常、同一確認アクションへの別 `nativeEvent` 2 連打は `WeakSet<ConfirmAction>` で単回実行（`setItemCalls === 1`）。
   - モーダル表示中に折りたたみ（本体専用確認モーダルを閉鎖・隔離解除確認モーダルは可視維持）・`disabled` 化・`clipScopeKey` 切替・アンマウントが発生した場合は適切に閉鎖・破棄する。
   - モーダル表示中のみ `registerModalEscapeHandler`（LIFO スタック）へ登録し、多重登録時は最前面から閉じる。通常時・閉鎖時・クリップ切替時・アンマウント時は `hasActiveModalEscapeHandler() === false`（`window.addEventListener("keydown")` 不使用）。
3. **`FileReader` 安全制御**:
   - 0B・上限超過（`1,048,577` B）検査**より前**に進行中の `abortActiveReader()` を実行する。
   - UTF-8 `1,048,576` B 受理 / `1,048,577` B 拒否、0B / BOM のみ / 非文字列 / 復号後 UTF-8 バイト長超過を拒否。
   - 競合・クリップ切替・閉鎖・`disabled` 化・アンマウント時に `abort()` し、自己 `abort` は無通知・外部 `onabort` はエラー通知へ分離、遅着結果は完全無視する。
4. **CSV / Markdown / SVG 書き出しと `blob:` URL 3 点検証**:
   - CSV: 単一 BOM、不可視先頭空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / 混入 BOM・`\t`/`\r` 非スキップ）数式防御、セル内 `\uFEFF` 除去、純負数保持、単一パス正規表現（先頭 `https?://...` 保護＋`file://(?:localhost)?/...`・`/Users/`・`/home/`・`[A-Za-z]:[\\/]` ローカルパス除去しつつ後続 `v1.0` / `1/2` 保持）、非有限値 `"—"`。
   - Markdown: 先パス除去→不可視文字（`0x00ad`/`0x034f`/`0x1680`/`0x180e`/`0x202a..0x202f`/`0x205f`/`0x2061..0x2064` 含む）＆名前付き／数値 HTML 文字参照（`&#106;`・`&#x6a;`・`&colon;`・`&tab;`・`&newline;`・`&nbsp;`）混入危険スキーム遮断＋有界再検査で残存ゼロ→単一パスで `\` `|` `<` `>` `[` `]` `(` `)` `` ` `` `*` `_` エスケープ（内部マーカー非二重エスケープ）・改行無害化・非有限値 `"—"`。
   - SVG: 全色を HEX 解決（`var(--...)` 残留ゼロ・外部参照ゼロ）・XML 5 文字エスケープ・制御文字除去・有限正数 `viewBox`。
   - 全 5 形式で `blob:` URL 3 点検証（`typeof === "string"`・`startsWith("blob:")`・空白なし非空＋`new URL(url).protocol === "blob:"`）＋`anchor` 取り外し含む `try/finally`＋失敗時成功通知抑止＋アンマウント時回収。

## シナリオ 4: キーボード防御・テーマ規約・本物 DOM 検証・3 サイズ両テーマ実画面確認

1. ボタン上の `Enter` / `" "` は IME（`isComposing` / `keyCode === 229`）・`repeat`・`altKey`・`ctrlKey`・`metaKey` で `e.preventDefault()` 抑止し、`Ctrl+S` / `Alt+1` / `Cmd+S` を遮断しない。`disabled` / `ev.currentTarget.disabled` / 隔離ロック時は `onClick` / `onKeyDown` 双方をガードする。
2. `src/styles/theme.css` 定義済み CSS 変数のみ使用し、ハードコード色・`rgba(`・`10px` 未満文字・小数 px・`disabled:opacity-(!=100)`・`opacity-(30|40|45|50|60|70|80|95)`・`truncate`・`maxLength=`・`bg|border|text-(white|black)` を一切使用せず、`break-words` と `useId()` を使用する。
3. 自動テストは `if (typeof document === "undefined") return;` を禁止し、ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` で全契約と既存 `ColorNodeGraphPanel` 6 テストを実実行検証する。
4. 実 Chrome にてダーク／ライト双方の 3 サイズ（`1920×1080`・`1280×800`・`390×844`）展開状態で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認する。
