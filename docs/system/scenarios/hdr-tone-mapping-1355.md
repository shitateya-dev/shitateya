# 利用者シナリオ：HDR10・HLG 物理トーンマッピング＆SDR トリム納品スタジオ（Issue #1355）

対象画面：`映像計器`（`VideoScopesPanel` → `CIE・露出検品スタジオ` 末尾の開閉式 **HDR10・HLG トーンマップ＆SDR トリム納品スタジオ**）

前提・非接触範囲：Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および他 PR 並行作業領域（`src/features/photo/`・`src/features/audio/`・`src/features/color/`・`src/features/timeline/`・`TopBar.tsx`・`LayersPanel.tsx`）には一切触れない。既存の `VideoScopesPanel` と `CieFalseColorScopePanel` の既存テスト（12 帯域フォルスカラー・デュアルゼブラ・CIE 1931 xy 色度図・単一 `role="alert"` 集約・`disabled:opacity-100` 維持）は完全非破壊とする。

## 主な利用者

HDR10 / HLG 映像の仕上げと配信プラットフォーム向け納品仕様書の確認・作成を行うカラリスト・動画編集者・配信納品担当者。

## 契約・定義（テスト・実装の共通正解基準）

- **SMPTE ST 2084 PQ EOTF / OETF 物理変換**：
  - 定数 $m_1 = 2610/16384$, $m_2 = (2523/4096)\times 128$, $c_1 = 3424/4096$, $c_2 = (2413/4096)\times 32$, $c_3 = (2392/4096)\times 32$ を用いる。
  - `[0, 1]` ↔ `[0, 10000] cd/m²` の境界値（`0 → 0`、`1 → 10000`）を満たし、`0 / 100 / 400 / 1000 / 4000 / 10000 nit` において往復誤差 `< 1e-4 cd/m²` を達成する。非有限値は安全に `0` へ丸める。
- **ARIB STD-B67 HLG OETF / EOTF 物理変換**：
  - 定数 $a = 0.17883277$, $b = 1 - 4a$, $c = 0.5 - a \ln(4a)$ およびシステムガンマ $\gamma = 1.2 + 0.42 \log_{10}(L_w / 1000)$ を用いる。
  - 既定公称ピーク $L_w = 1000$ nit（切替可）で `0 / 100 / 400 / 1000 nit` の往復誤差 `< 1e-4 cd/m²` を達成する。
- **ITU-R BT.2390 Hermite EETF ロールオフ**：
  - マスタリング上限 `masteringPeakNits: 1000 | 4000 | 10000`、ターゲット配信上限 `targetPeakNits: 100 | 200 | 400 | 600 | 1000 | 4000`、ターゲット規格 `hdr10_pq_1000 | hdr10_pq_4000 | hlg_1000 | sdr_rec709_100`、ニー開始点補正 `kneeStartBias: -0.20..0.20`、ロールオフ有効／無効を受け付ける。
  - ニー開始点未満は等価透過し、ニー開始点以上は 3 次エルミート曲線でターゲット上限へ滑らかに収束する（単調非減少・オーバーシュートなし）。入力ピークがターゲット上限以下の見本（例：`sdr_safe_dialogue`）ではロールオフは自動透過（圧縮率 0%）となる。
  - SDR 互換トリムパスとして `trimLift: -0.20..0.20`、`trimGamma: 0.50..2.00`、`trimGain: 0.50..2.00`、`trimSaturation: 0.00..2.00`、`chromaPreserve: 0..1` を適用できる。
- **6 種物理 HDR シーン見本**：
  1. `cinema_night_neon`（夜景ネオン 1000 nit 適合）
  2. `sunset_specular_4000`（逆光太陽 4000 nit — 1000 nit 配信で超過警告→EETF 圧縮で基準内）
  3. `broadcast_hlg_sports`（HLG 1000 nit スタジアム中継）
  4. `anime_hdr_laser`（アニメ強烈発光 6000 nit — MaxCLL・MaxFALL 超過テスト）
  5. `sdr_safe_dialogue`（100 nit SDR 基準対話シーン — ロールオフ 0% 透過）
  6. `hdr_clip_stress`（10000 nit 極端白飛び検証見本）
- **納品計測指標と合否判定（`"pass" | "warn" | "fail"`）**：
  - 入力／出力それぞれの `MaxCLL`（最大コンテンツ輝度）、`MaxFALL`（最大フレーム平均輝度）、`99%ile` 輝度、白飛び率（`clippedAreaPct`）、100 nit 超過率（`aboveSdrPct`）、MDCV 基準色域（`p3_d65` / `rec2020`）を算出する。
  - ロールオフ無効時は 4000 / 6000 / 10000 nit 見本で上限超過警告／不合格となる一方、ロールオフ有効時は出力ピークが `targetPeakNits` 以下に収束し、単調性を保ったまま白飛び率が低下する。
- **初期折りたたみ・隔離分離・`role="alert"` 契約**：
  - パネルは初期状態で折りたたまれ、折りたたみ状態では `localStorage.setItem` を 0 回とする。
  - 非隔離・非エラー時は `role="alert"` を 0 件描画し、親 `CieFalseColorScopePanel` の単一 `role="alert"` 契約を壊さない。
  - 隔離／破損バナーおよび解除確認モーダルは折りたたみ状態でも常時可視とし、パネル内の `role="alert"` は単一要素に排他集約する（通常案内は `role="status"`）。
- **厳格永続化・サニタイズ契約**：
  - 作品 ID ごとに `encodeURIComponent` で名前空間分離し、通常／隔離キーを分離管理する。
  - `Map` と `Object.create(null)`、`Object.hasOwn` を用い、汚染キー 6 種（`__proto__` / `constructor` / `prototype` の直記および `\uXXXX` エスケープ表記）を完全拒否する。
  - 全書込経路と破損解除経路で 3 点ロールバック（状態・エラーメッセージ・生キャッシュ）およびサイレントリードバック不一致検出を行う。
  - 4 形式書き出し（JSON / CSV / Markdown HDR 納品仕様書 / SVG）はそれぞれ指定の厳格サニタイズ（BOM・数式防止・パス除去・HTML 参照反復復号 fail-closed・HEX 解決・`var(--`/`url(`/`<clipPath` ゼロ・XML 5 文字エスケープ）を満たす。

## シナリオ S1：SMPTE ST 2084 PQ・ARIB STD-B67 HLG 物理変換の往復精度と境界値

- **状況と操作**：カラリストが規格変換の基準点（`0 / 100 / 400 / 1000 / 4000 / 10000 nit`）で PQ 往復変換、および HLG（`L_w = 1000` / `4000`）の往復変換・システムガンマ算出を行う。境界外や非有限値（`NaN`, `Infinity`, `-Infinity`）も入力する。
- **期待結果**：PQ は `0 → 0`、`1 → 10000` かつ各基準点で往復誤差 `< 1e-4 cd/m²`。HLG も各基準点で往復誤差 `< 1e-4 cd/m²` かつシステムガンマが規格値（`1000 nit` で `1.20`）と一致する。非有限値や負数は有限の安全値にクランプされる。

## シナリオ S2：6 種物理 HDR 見本に対する BT.2390 EETF ロールオフと SDR 透過

- **状況と操作**：`sunset_specular_4000`（4000 nit）、`anime_hdr_laser`（6000 nit）、`hdr_clip_stress`（10000 nit）を `hdr10_pq_1000`（上限 1000 nit）で評価し、ロールオフ無効→有効へ切り替える。続けて `sdr_safe_dialogue`（100 nit 以下）と `cinema_night_neon`、`broadcast_hlg_sports` を確認する。
- **期待結果**：
  - 4000 / 6000 / 10000 nit 見本はロールオフ無効時に上限超過・白飛び発生（`warn` または `fail`）を示す。
  - ロールオフ有効時は出力ピークが `targetPeakNits` 以下に収束し、入力→出力カーブが単調非減少、かつ白飛び率がロールオフ無効時より明確に低減する。
  - `sdr_safe_dialogue` はターゲット上限 100 nit 以上でロールオフ 0% 透過となる。

## シナリオ S3：SDR 互換トリムパス（Lift / Gamma / Gain / Saturation / Chroma Preserve）と範囲外拒否

- **状況と操作**：`sdr_rec709_100` 規格を選択し、Lift・Gamma・Gain・Saturation・色保持率を調整して出力輝度・99%ile・彩度保持率の変化を確認する。範囲外数値や非有限値を設定更新・JSON 読込に渡す。
- **期待結果**：
  - Lift / Gamma / Gain / Saturation の変更が出力統計とカーブ・ヒストグラムに反映される。
  - 範囲外・非有限値は拒否され、直前の有効設定が維持される。

## シナリオ S4：リアルタイム SVG 2 種と 4 形式書き出し（JSON / CSV / Markdown / SVG）の安全性

- **状況と操作**：ITU-R BT.2390 EETF トーンカーブ SVG とニト輝度ヒストグラム SVG の描画を確認し、JSON / CSV / Markdown / SVG を書き出す。ラベルや入力にローカルパス・数式記号・負数・HTML 参照・`https://` URL・バージョン表記 `v1.0`・分数 `1/2`・非有限値・XML 特殊文字を混在させてサニタイズ結果を検査する。
- **期待結果**：
  - CSV は先頭単一 BOM、不可視文字除去時に `\t` / `\r` / `\n` を数式判定で取り逃さず、純負数（例：`-12.3`）はそのまま保持し、ローカルパスを除去しつつ `https://`・`v1.0`・`1/2` を維持する。
  - Markdown はローカルパス除去後に HTML 参照（サロゲート・二重参照・C0/C1 含む）と不可視文字を最大 8 回反復復号／除去し、超過時は fail-closed とし、`<` をエスケープ、非有限値を `"—"` として出力する。
  - SVG は HEX 色のみで解決され、`var(--`・`url(`・`<clipPath` を含まず、XML 5 文字が正しくエスケープされ、`DOMParser` 相当の検査で `parsererror` が 0 件となる。

## シナリオ S5：厳格 JSON スキャナによる攻撃的入力の拒否と正常往復

- **状況と操作**：書き出した JSON パックを再読込する一方、1 MiB + 1B 超過・深さ 16（葉あり受理）／17（拒否）・10,000 ノード超過・不正短縮エスケープ・制御文字キー・孤立サロゲート・重複復号キー・汚染キー 6 種（`__proto__`, `constructor`, `prototype` と `\uXXXX` 表記）・末尾ゴミ・極深ネスト・`__quarantined` エスケープ・`1e309` を投入する。
- **期待結果**：正常パックは往復一致し、攻撃的入力は例外やプロトタイプ汚染・スタックオーバーフローを起こさずすべて安全に拒否される。

## シナリオ S6：作品別永続化・50 段 Undo/Redo・隔離＆3 点ロールバック

- **状況と操作**：複数作品（区切り文字を含む ID 含む）で設定を変更し、50 段上限の Undo / Redo を確認する。書込失敗例外・サイレントリードバック不一致・4 MiB 超過・未ハイドレート状態・破損／未知エンベロープ／重複プロジェクト・隔離解除時の書込失敗を順に発生させる。
- **期待結果**：
  - 作品間で設定・履歴・隔離状態が完全に分離され、他作品を巻き込まない。
  - 書込失敗・リードバック不一致のすべての経路（`clearTopLevelCorruption` 含む）で状態・`lastError`・生キャッシュが完全に 3 点ロールバックされる。
  - 破損・隔離時は通常キーから隔離され、解除確認モーダルを経て安全に復旧できる。

## シナリオ S7：UI 操作・アクセシビリティ・レスポンシブ・両テーマ・既存画面非破壊

- **状況と操作**：`CieFalseColorScopePanel` 末尾に配置されたパネルを折りたたみ状態→展開状態で操作する。確認モーダルの二重実行防止と LIFO Escape、ファイル読込の世代管理・0B/1 MiB 先行中断・保護遷移時中断・`onload` 再検査、書き出し `blob:` 3 点検証＆`try/finally`、ボタンの IME/repeat/修飾キー非遮断を検証する。さらに実 Chrome（ダーク／ライト × `1920x1080` / `1280x800` / `390x844`）で表示確認する。
- **期待結果**：
  - 初期折りたたみ時に `localStorage.setItem` が 0 回、非隔離時に `role="alert"` が 0 件（親パネルの既存テスト非破壊）。
  - `window.addEventListener("keydown")` が 0 件、ハードコード色・`rgba(`・10px 未満フォント・`disabled:opacity-<100` が 0 件。
  - 全 6 画面条件（ダーク 3 サイズ＋ライト 3 サイズ）で `docOverflow: false`、`panelOverflow: false`、`smallFonts: 0` を満たす。
