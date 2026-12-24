# 利用者シナリオ: 色空間変換（CST）＆ ACEScct / DaVinci Wide Gamut 級カラーマネジメントスタジオ

- 関連 Issue: #1325
- 対象画面: タイムライン（Timeline / Edit）ワークスペースのカラーインスペクタ内「カラーノードグラフ」パネル末尾「色空間変換スタジオ（CST）」
- 今回のスコープと境界（本 PR は `Closes #1325` で解決確定させる）:
  - **本 PR の責務**: 6 種現場定番ワークフロー見本、業務用シネマカメラ Log・SDR・HDR ガンマ伝達関数（**入力 11 種・出力 6 種**、正逆変換高精度一致）と 9 種色域（CIE 1931 xy 原色座標＋D65 / ACES D60 白色点からの 3×3 RGB↔XYZ 行列＆Bradford 色順応行列）、パイプライン変換（入力 Log → 入力リニア → XYZ［Bradford 色順応］→ 作業色域［露出 EV `-4..+4`・色温度シフト `-100..+100`・色相ティント `-100..+100`］→ トーンマッピング［`none` / `luminance_rolloff` / `davinci_sat_preserve` / `aces_filmic`・ピーク輝度 `100..10000 nits`］→ 色域圧縮［`none` / `smooth_compress` / `hard_clip`］→ 出力色域 → 出力ガンマ）、算出指標、リアルタイム SVG 図（入力→出力ガンマ伝達曲線図［18% グレー基準線付き］＋CIE 1931 xy 入力／作業／出力 3 色域三角形比較図）、5 形式書き出し（`.cube` 17³ 3D LUT / JSON / CSV / Markdown / SVG）、厳格 JSON 検証・確認モーダル付き再読込、`FileReader` 安全制御、50 段 Undo/Redo、`clipScopeKey` 可逆分離永続化、未ハイドレート保護、3 点ロールバック、トップレベル破損読取専用保護＋スコープ単位隔離（`__quarantined`）＋UI 明示解除、単一 `role="alert"` 排他制御、LIFO Escape 制御、テーマ規約、3 解像度（ダーク／ライト）対応。
  - **ZERO-RUST 境界と前提明示**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。UI および各書き出し形式の以下箇所に **「ローカル色科学プレビュー（実フレーム映像レンダリング非接続）」** である旨を明示する。
    - UI: パネルヘッダー直下の前提ラベル
    - `.cube`: ヘッダーコメント行 `# Local color science preview (not connected to live frame rendering)`
    - JSON: `"previewNotice": "ローカル色科学プレビュー（実フレーム映像レンダリング非接続）"`
    - CSV: 冒頭メタデータ行の注記列
    - Markdown: 冒頭タイトル直下の注記段落
    - SVG: 下部フッターの `<text>` 要素
  - **対象カメラ規格の注記**: 本版の対象入力ガンマは ARRI / Sony / RED / Panasonic / ACES / DaVinci / Rec.709 / sRGB / PQ / HLG とし、Canon Log 系・V-Gamut は別課題の拡張候補（`vlog_highlight_rolloff` 見本は V-Log 収録素材の Rec.2020 格納ワークフローを想定）。
  - **既存契約の非退行**: `ColorNodeGraphPanel.tsx` への変更は末尾への最小配線のみ（既存 `clipScopeKey` をそのまま渡す）とし、既存テスト 6 本（`color-subpanels-clip-scope-1253` / `color-node-graph-344` / `color-node-presets-745` / `ux-v17-polish-604` / `ux-v21-polish-630` / `theme-contrast-552`）および初期折りたたみ時の `localStorage.setItem` 0 回契約（破損・隔離データ存在時含む）を一切破壊しない。

## 用語・規格集合・計算契約（一意化）

- **許容ガンマ伝達関数（`CST_INPUT_GAMMAS` 11 種 / `CST_OUTPUT_GAMMAS` 6 種）**:
  - **入力ガンマ集合（`CST_INPUT_GAMMAS`、11 種）**: `arri_logc3`, `arri_logc4`, `sony_slog3`, `red_log3g10`, `panasonic_vlog`, `acescct`, `davinci_intermediate`, `rec709`, `srgb`, `pq_st2084`, `hlg`
  - **出力ガンマ集合（`CST_OUTPUT_GAMMAS`、6 種）**: `rec709`, `srgb`, `pq_st2084`, `hlg`, `acescct`, `davinci_intermediate`
  - 入力 11 種・出力 6 種の許容集合は定数配列と検証関数で厳格に分離し、出力にカメラ専用 Log（例: `arri_logc3`）等の非許容値が指定された場合は JSON 検証・API で拒否する。
  - **伝達関数パラメータ基準**:
    - `arri_logc3`: **EI 800** 公開パラメータ（18% ミドルグレー `0.18` → 約 `0.391007`）。
    - `arri_logc4`: ARRI LogC4 公開式（`0.18` → 約 `0.2784`）。
    - `sony_slog3`: Sony S-Log3 公開式（`0.18` → 約 `0.410557`）。
    - `red_log3g10`: RED Log3G10 公開式（`0.18` → 約 `0.333333`）。
    - `panasonic_vlog`: Panasonic V-Log 公開式（`0.18` → 約 `0.423311`）。
    - `acescct`: ACEScct（S-2016-001）公開式（`0.18` → 約 `0.413588`）。
    - `davinci_intermediate`: DaVinci Intermediate 公開式（`0.18` → 約 `0.336043`）。
    - `rec709`: ITU-R BT.709 OETF / 逆関数（リニア `[0, 1]` 基準）。
    - `srgb`: IEC 61966-2-1 区分伝達関数（リニア `[0, 1]` 基準）。
    - `pq_st2084`: SMPTE ST 2084 PQ。絶対輝度基準は **1.0 リニア = 203 nits（diffuse white 基準）**、最大 `10,000 nits` へ正規化（`L_nits = max(0, x) * 203`、`Y = clamp(L_nits / 10000, 0, 1)`）。
    - `hlg`: ITU-R BT.2100 HLG（`a=0.17883277`, `b=0.28466892`, `c=0.55991073`、システムガンマ省略のシーン参照正規化 `[0, 1]` 基準）。
  - **負リニア値の扱い**: 入力 Log 復号で得られる負のシーンリニア値はパイプライン内部の行列変換まで符号を保ち、出力 OETF 適用前に `pq_st2084` / `hlg` / `rec709` / `srgb` では `0` 以上にクランプ（`Math.max(0, v)`）して `NaN`（負数の累乗）を発生させない。
  - **往復精度（ドメイン分離）**:
    - 符号化ドメイン検証（全 11 種）: `x ∈ {0.0, 0.05, 0.18, 0.5, 0.9}` に対し `|encodeGamma(decodeGamma(x)) - x| < 1e-4`。
    - リニアドメイン検証（全 11 種）: `l ∈ {0.0, 0.01, 0.18, 0.5, 1.0}`（Log 7 種はさらに `4.0` を含む）に対し `|decodeGamma(encodeGamma(l)) - l| < 1e-4`。
    - 全出力は `Number.isFinite` かつ `-0` 正規化（`Object.is(v, -0) ? 0 : v`）。
- **許容色域集合（`CST_GAMUTS`、9 種）と作業空間スキーマ**:
  - 白色点: **D65** = `(0.3127, 0.3290)`、**ACES D60** = `(0.32168, 0.33767)`。
  - `arri_wg3`（D65）・`arri_wg4`（D65）・`sgamut3_cine`（D65）・`red_wg`（D65）・`davinci_wg`（D65）・`aces_ap1`（**ACES D60**）・`rec709`（D65）・`display_p3`（D65）・`rec2020`（D65）。
  - 各色域の 3×3 RGB↔XYZ 変換行列は正規 CIE 1931 xy 原色座標と白色点 xy から算出し、D60↔D65 間は Bradford 色順応行列を適用する（同一白色点同士では恒等行列）。
  - **作業色域（`workingGamut`）**: 9 種すべて許容。作業ガンマ（`workingGamma`）は独立パラメータではなく、パイプライン内部処理は**リニア（scene-linear）固定**とする（見本ラベルでは理解しやすい作業空間名として DaVinci Wide Gamut / ACES AP1 を表示し、状態スキーマには余計な未使用フィールドを持たせない）。
- **トーンマッピング・色域圧縮・グレード調整値**:
  - `toneMapping`: `none` / `luminance_rolloff` / `davinci_sat_preserve` / `aces_filmic`
  - `gamutCompression`: `none` / `smooth_compress` / `hard_clip`
  - `peakNits`: `100..10000`（既定 SDR `100`、HDR10 `1000`）
  - `exposureEv`: `-4..+4`（作業リニアへ `2 ^ exposureEv` を乗算）
  - `temperatureShift`: `-100..+100`（正＝暖色：R ゲイン増加・B ゲイン減少、負＝寒色：その逆）
  - `tintShift`: `-100..+100`（正＝マゼンタ：G ゲイン減少・R/B 微増、負＝グリーン：その逆）
  - `label`: 任意のユーザーラベル（`trim()` 前に制御文字・孤立サロゲートを拒否、**UTF-16 コード単位で最大 80 文字**）。

## シナリオ 1: 6 種現場定番ワークフロー見本とリアルタイム色科学指標・SVG 可視化

1. タイムラインワークスペースでカラータブ→「カラーノードグラフ」を開き、末尾に初期折りたたみで配置された「色空間変換スタジオ（CST）」を展開する。
   - 外側構造は `<div data-testid="color-space-transform-panel">`＋`<button aria-expanded>` とする（`<details>` の内側に閉じ込めない）。
   - **初期折りたたみ時は `localStorage.setItem` を 0 回**とする（破損・隔離データ存在時も含め、読取専用ハイドレートを維持）。
   - 折りたたみ状態であっても、対象クリップに破損・隔離データがある場合は `role="alert"` 警告バナーと明示解除確認モーダルが実ブラウザ上で可視かつ操作可能である。
2. 以下の 6 種見本をワンクリックで切り替えられ、入出力色域・ガンマ・トーンマッピング・色域圧縮・ピーク輝度・指標カード・ガンマ曲線 SVG・CIE 1931 xy 三角形比較 SVG が即座に更新される。手動調整後は見本表示が「カスタム」へ切り替わる。
   - `arri_logc3_to_rec709`: ARRI LogC3 / AWG3 → DWG（リニア）→ Rec.709 / Rec.709（`davinci_sat_preserve`・`smooth_compress`・`100 nits`）
   - `sony_slog3_to_rec709`: Sony S-Log3 / S-Gamut3.Cine → DWG（リニア）→ Rec.709 / Rec.709（`luminance_rolloff`・`smooth_compress`・`100 nits`）
   - `red_log3g10_dwg_rec709`: RED Log3G10 / REDWideGamut → DWG（リニア）→ Rec.709 / Rec.709（`davinci_sat_preserve`・`smooth_compress`・`100 nits`）
   - `acescct_p3_cinema`: ACEScct / ACES AP1 → ACES AP1（リニア）→ Display P3 / sRGB（`aces_filmic`・`smooth_compress`・`100 nits`、D60→D65 Bradford 色順応適用）
   - `slog3_to_hdr10_pq`: Sony S-Log3 / S-Gamut3.Cine → DWG（リニア）→ Rec.2020 / PQ ST 2084（`luminance_rolloff`・`smooth_compress`・`1000 nits`）
   - `vlog_highlight_rolloff`: Panasonic V-Log / Rec.2020 → DWG（リニア）→ Rec.709 / Rec.709（`luminance_rolloff`・`smooth_compress`・`100 nits`）
3. **算出指標の定義式**:
   - `middleGrayInputCode`: `encodeGamma(inputGamma, 0.18)`
   - `middleGrayOutputCode`: `evaluateColorSpaceTransform(middleGrayInputCode³)[0]`（等量 RGB）
   - `dynamicRangeStops`: 入力ガンマの `log2(decode(0.98) / Math.max(1e-6, decode(0.02)))`（正の有限値 `[0, 30]`）
   - `highlightRolloffHeadroomPct`: リニア `1.0`〜`4.0` 区間におけるトーンマップ後出力の余剰ダイナミックレンジ割合（`0..100%`、ピーク `1000 nits` の HDR 時は SDR `100 nits` より大きい値を返す）
   - `outOfGamutClipRatePct`: 決定論的 64 点（4×4×4）広色域入力格子パッチのうち、トーンマップ後・色域圧縮前の出力色域リニア空間でいずれかのチャネルが `< -1e-4` または `> 1.0 + 1e-4` となる割合（`0..100%`）。圧縮モード比較用の **圧縮後クリッピング率（`postCompressClipRatePct`）** も算出し、`hard_clip` / `smooth_compress` との差を定量観測可能にする。
   - `gamutCoverageRatioPct`: **`(inputGamutCieArea / outputGamutCieArea) * 100`**（CIE 1931 xy 原色三角形面積比）。
   - `maxSaturationRetentionPct`: 上記 64 パッチの彩度（`max - min`）について、入力基準（圧縮なし・クランプ前）に対する処理後平均保持率（`0..100%`）。
4. **恒等変換ゼロ契約・非ゼロ定量契約（ハリボテ防止）**:
   - **恒等変換（D65・D60・異作業色域往復）**: 次の 3 構成すべてで `toneMapping: "none"`, `gamutCompression: "none"`, `exposureEv: 0`, `temperatureShift: 0`, `tintShift: 0` とし、代表 RGB サンプル 6 点（`[0,0,0]`, `[0.18,0.18,0.18]`, `[0.5,0.5,0.5]`, `[1,1,1]`, `[0.7,0.3,0.1]`, `[0.2,0.8,0.5]`）の最大絶対誤差 `< 1e-4`：
     - `rec709/rec709 → rec709 → rec709/rec709`（かつ `gamutCoverageRatioPct === 100.0`）
     - `aces_ap1/acescct → aces_ap1 → aces_ap1/acescct`（Bradford D60 二重適用ゼロ検証）
     - `rec709/rec709 → davinci_wg → rec709/rec709`（異作業色域往復）
   - **露出 EV 定量契約**: `rec709/rec709 → rec709 → rec709/rec709`（`none`/`none`、グレー `encode(0.18)`）で `exposureEv` を `0` から `+2` にしたとき、復号後リニア値の比率 `decode(outEv2) / decode(outEv0)` が **`4.0 ± 0.01`** となる。
   - **色温度・ティント方向性契約**: 入力無彩色グレー（`0.18` リニア）に対し、
     - `temperatureShift: +50` では `R > B`（差 `> 0.02`）、`-50` では `B > R`（差 `> 0.02`）。
     - `tintShift: +50` では `R - G > 0.01`（マゼンタ寄り）、`-50` では `G - R > 0.01`（グリーン寄り）。
   - **Bradford D60↔D65 中性グレー契約**: `aces_ap1/acescct → aces_ap1 → rec709/rec709`（`none`/`none`）へ **リニア `0.18` 相当の `acescct` 符号化値 `[encode(0.18), encode(0.18), encode(0.18)]`** を入力したとき、出力 RGB の最大チャネル差 `max(R,G,B) - min(R,G,B) < 1e-3`。
   - **色域カバレッジ比の向き**: `arri_logc3_to_rec709` は **`> 100%`**（広色域→狭色域）、`rec709 → rec2020` は **`< 100%`**（狭色域→広色域）。
   - **色域圧縮 3 モード契約**: `none` はクランプせず負値・`>1` を許容、`hard_clip` は全チャネルを `[0, 1]` に厳密クランプ、`smooth_compress` は高彩度域を滑らかに圧縮し同一広色域入力（例: `arri_wg3` 純赤 `[1, 0, 0]` 相当）で `none` と `hard_clip` と `smooth_compress` の 3 結果が互いに識別可能（最大チャネル差 `> 1e-3`）かつ `smooth_compress` の `maxSaturationRetentionPct` が `0` より大きい。
   - **トーンマッピング 4 モード契約**: 同一高輝度・高彩度入力（例: リニア `[3.0, 1.0, 0.2]`）で `none` / `luminance_rolloff` / `davinci_sat_preserve` / `aces_filmic` の 4 種すべての出力が互いに相違（ペアごとの最大チャネル差 `> 1e-3`）し、ピーク `1000 nits`（`slog3_to_hdr10_pq`）は `100 nits`（`sony_slog3_to_rec709`）より `highlightRolloffHeadroomPct` が厳密に大きい。
5. 無効数値入力（空文字・`"-"`・`"NaN"`・`"Infinity"`・範囲外）時は対象入力欄へ `aria-invalid="true"` と単一 `role="alert"` 通知を表示し直前値を保持する。正常値入力・`blur`・見本切替・Undo/Redo・読込確定・クリップ切替時には無効状態をクリアする。

## シナリオ 2: 50 段 Undo/Redo・クリップ切替分離・汚染キー保護・3 点ロールバック・隔離と明示解除

1. 50 段のメモリ内 Undo/Redo を保持し、51 段目で最古履歴を押し出す。新規編集時に Redo 履歴を破棄する。同一値 no-op・バリデーション拒否・確認モーダル Cancel は履歴を消費しない。
2. `ColorNodeGraphPanel` の `clipScopeKey` をそのまま受け取り、クリップ A→B 切替時に設定・Undo/Redo 履歴・ドラフト・通知・`role="alert"`・本体確認モーダル・進行中 `FileReader` を完全分離する（一切持ち越さない）。切替先 B が破損・隔離状態の場合は即時警告を表示し、折りたたみ維持のまま切替した場合は `localStorage.setItem` 0 回を維持する。
3. **ストレージのトップレベル構造と汚染キー 6 種安全**:
   - トップレベル JSON は `{ format: "shitateya-cst-store", version: 1, entries: [[scopeKey, params], ...], quarantinedEntries: [[scopeKey, rawSummary], ...] }` の**エントリ配列形式**とする。これにより 6 種の汚染キー（`__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty`, `valueOf`）および予約語 `"__quarantined"` / 空文字（`"__default__"` へ正規化）を**通常のクリップキーとして一切衝突・欠落・プロトタイプ汚染なく保存→再ハイドレート復元**できる。
   - メモリ内は `Map` と `Object.create(null)` および `Object.hasOwn` を使用する。
4. 未ハイドレート／SSR／`localStorage` ゲッターまたは `getItem` 例外（`SecurityError` 等）時は `if (!storage) return;` で早期復帰し、`hydrated = true` へ誤遷移しない。
5. **上限の厳密分離**:
   - 単一パック JSON 上限: UTF-8 `1,048,576` B（1 MiB）/ `10,000` nodes / depth `16`。
   - 合算ストレージ上限: UTF-8 `4,194,304` B（4 MiB）/ `100,000` nodes / depth `16`（読込時・書込前の双方で検査、`quarantinedEntries` も合算対象に含め押し出さない）。
   - 個別スコープの隔離エントリが 1 MiB を超過しても、合算上限（4 MiB）以内かつトップレベル構造が健全であればトップレベル破損へ誤分類せず、対象スコープのみ隔離する。
6. **破損種別ごとの権限マトリクス**:
   - **トップレベル破損（`readOnlyCacheCorrupted`）**: 元生データを破壊せず読取専用保護。**全スコープ**で通常書込・JSON 読込確定をブロックし、UI「破損データを初期化」確認モーダル実行時のみ明示解除する。
   - **スコープ隔離（`quarantined`）**: **当該スコープのみ**通常書込・JSON 読込確定をブロックし、健全な他スコープは通常どおり読み書き可能（他スコープ保存時も `quarantinedEntries` を保持）。UI「このクリップの隔離を解除」確認モーダル実行時のみ明示解除する。
7. **全永続化書込パスでの 3 点ロールバック**: 通常保存・JSON 読込確定・隔離解除・トップレベル破損解除のいずれでも、書込例外・容量不足・合算上限超過・読み戻し不一致時は **メモリ状態・Undo/Redo 履歴・ストレージ（キー不在→`removeItem`／正当文字列→直前文字列復元／破損生データ→元生バイト保持）の 3 点**を完全にロールバックする。万一ロールバック中の復元 `setItem` / `removeItem` 自体が例外を投げた場合も例外を外へ漏らさずクラッシュせず、メモリ・履歴を巻き戻したうえで失敗結果を返す。
8. **単一 `role="alert"` 集約**: パネル全体（折りたたみ時バナー含む）の `role="alert"` 要素は常に高々 1 個とする。隔離・破損警告中に無効操作や解除失敗が起きた場合は同一の単一 `role="alert"` バナーに集約表示し、`info` 通知時は `role="status"` へ排他的に切り替える。連続読取（React `<StrictMode>` 二重評価含む）でも単一性を維持する。

## シナリオ 3: 5 形式書き出し（`.cube` 3D LUT / JSON / CSV / Markdown / SVG）・厳格 JSON 読込・`FileReader`・確認モーダル

1. **`.cube` 17³ 3D LUT 書き出し**:
   - 標準 Adobe / DaVinci Resolve 互換形式（ヘッダーに前提コメント、`TITLE "..."`・`LUT_3D_SIZE 17`・`DOMAIN_MIN 0 0 0`・`DOMAIN_MAX 1 1 1`・`4,913`［17³］データ行）。
   - ループ順序は **R 最速 → G → B**（`for b -> for g -> for r`）。
   - 既知インデックス一致検証: `index 0`=`(0,0,0)`, `index 1`=`(1/16,0,0)`, `index 17`=`(0,1/16,0)`, `index 289`=`(0,0,1/16)`, `index 4912`=`(1,1,1)` が単点 `evaluateColorSpaceTransform` 結果と誤差 `1e-5` 未満で一致する。
   - タイトルは制御文字・改行（`\r`/`\n`）・ダブルクォートをサニタイズし、空になった場合は既定タイトル `"Shitateya CST LUT"` へフォールバックする。
   - 全 `4,913×3 = 14,739` 数値は `Number.isFinite` かつ `-0` 正規化、`[0.0, 1.0]` クランプ、固定小数点 6 桁（指数表記 `e`/`E` 禁止）。
2. **JSON 書き出し＆確認モーダル付き再読込**:
   - 厳格 O(N) 事前スキャン（BOM 除去前に UTF-8 `1,048,576` B 境界検査）で、depth 16 受理 / 17 拒否、nodes 10,000 受理 / 10,001 拒否、オブジェクトキー・値文字列内の短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）および `0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`・孤立サロゲート・重複復号キー・汚染キー 6 種・`__quarantined`（`\u005f\u005fproto\u005f\u005f` 等の部分エスケープ含む）・`1e309` / `-1e309` オーバーフロー数値・末尾カンマ・先頭ゼロ・未知キーをすべて拒否する。
   - 検証通過後に確認モーダルを開き、`Cancel` で完全不変＆再オープン再確定正常、同一確認アクションへの別 `nativeEvent` 2 連打は `WeakSet<ConfirmAction>` で単回実行（`setItemCalls === 1`）。
   - 本体専用確認モーダルは折りたたみ時・`disabled` 化・`clipScopeKey` 切替・アンマウント時に閉鎖・破棄する。**隔離／破損解除確認モーダル**は折りたたみ時も可視・操作可能とするが、`disabled` 化・`clipScopeKey` 切替・アンマウント時は閉鎖・破棄する。
   - モーダル表示中のみ `registerModalEscapeHandler`（LIFO スタック）へ登録し、多重登録時は最前面から閉じる。通常時・閉鎖時・クリップ切替時・アンマウント時は `hasActiveModalEscapeHandler() === false`（`window.addEventListener("keydown")` 不使用）。
3. **`FileReader` 安全制御**:
   - 0B・上限超過（`1,048,577` B）検査**より前**に進行中の `abortActiveReader()` を実行する。
   - `<input type="file">` の `value` は選択処理時に空文字リセットし、同一ファイルの連続再選択を許可する。
   - UTF-8 `1,048,576` B 受理 / `1,048,577` B 拒否、0B / BOM のみ / 非文字列 / 復号後 UTF-8 バイト長超過を拒否。
   - 競合・クリップ切替・パネル折りたたみ・`disabled` 化・アンマウント時に `abort()` し、自己 `abort` は無通知・外部 `onabort` はエラー通知へ分離、遅着結果は完全無視する。
4. **CSV / Markdown / SVG 書き出しと `blob:` URL 3 点検証**:
   - CSV: 先頭単一 BOM、RFC 4180 クォート・エスケープ、不可視先頭空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / 混入 BOM・`\t`/`\r` 非スキップ）をまたぐ数式開始文字（`=`, `+`, `-`, `@`, `\t`, `\r`）防御、セル内 `\uFEFF` 除去、純負数保持、単一パス正規表現（先頭 `https?://...` 保護＋`file://(?:localhost)?/...`・`/Users/`・`/home/`・`[A-Za-z]:[\\/]` ローカルパス除去しつつ後続 `v1.0` / `1/2` 保持）、非有限値 `"—"`。
   - Markdown: 先パス除去→不可視文字（`0x00ad`/`0x034f`/`0x1680`/`0x180e`/`0x202a..0x202f`/`0x205f`/`0x2061..0x2064` 含む）＆名前付き／数値 HTML 文字参照（`&#106;`・`&#x6a;`・`&colon;`・`&tab;`・`&newline;`・`&nbsp;`）混入危険スキーム（`javascript:` / `vbscript:` / `data:` / `file:`）遮断＋有界再検査（最大 8 回、上限到達時は `[blocked]` 置換で残存ゼロ保証）→単一パスで `\` `|` `<` `>` `[` `]` `(` `)` `` ` `` `*` `_` エスケープ（内部マーカー非二重エスケープ）・改行無害化・非有限値 `"—"`。
   - SVG: `xmlns="http://www.w3.org/2000/svg"`、全色を HEX 解決（`var(--...)` 残留ゼロ・外部参照ゼロ・単体表示でも背景と文字の十分なコントラスト確保）、`<script>` / `<foreignObject>` / `on*=` 排除、XML 5 文字エスケープ、制御文字除去、有限正数 `viewBox`。
   - 全 5 形式で `blob:` URL 3 点検証（`typeof === "string"`・`startsWith("blob:")`・空白なし非空＋`new URL(url).protocol === "blob:"`）＋`anchor` 取り外し含む `try/finally`＋失敗時成功通知抑止＋アンマウント時回収。

## シナリオ 4: キーボード防御・テーマ規約・本物 DOM 検証・3 サイズ両テーマ実画面確認

1. ボタン上の `Enter` / `" "` は IME（`isComposing` / `keyCode === 229`）・`repeat`・`altKey`・`ctrlKey`・`metaKey` で `e.preventDefault()` 抑止し、`Ctrl+S` / `Alt+1` / `Cmd+S` を遮断しない。`disabled` / `ev.currentTarget.disabled` / 隔離ロック時は `onClick` / `onKeyDown` 双方をガードする。
2. `src/styles/theme.css` 定義済み CSS 変数のみ使用し、ハードコード色・`rgba(`・`10px` 未満文字・小数 px・`disabled:opacity-(!=100)`・`opacity-(30|40|45|50|60|70|80|95)`・`truncate`・`maxLength=`・`bg|border|text-(white|black)` を一切使用せず、`break-words` と `useId()`（ラベル↔入力関連付け）を使用する。
3. 自動テストは `if (typeof document === "undefined") return;` を禁止し、ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` で全契約（折りたたみ時バナー可視・解除確認モーダル・LIFO Escape・`WeakSet` 2 連打ガード・`FileReader` 競合・`blob:` URL 3 点検証・`ColorNodeGraphPanel` 統合＆初期折りたたみ `setItem` 0 回・既存 6 テスト全通過）を実実行検証する。
4. 実 Chrome にてダーク／ライト双方の 3 サイズ（`1920×1080`・`1280×800`・`390×844`）展開状態で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認する。
