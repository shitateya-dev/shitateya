# 利用者シナリオ：HDR10・HLG 物理トーンマッピング＆SDR トリム納品スタジオ（Issue #1355）

対象画面：`映像計器`（`VideoScopesPanel` → `CIE・露出検品スタジオ` 末尾の開閉式 **HDR10・HLG トーンマップ＆SDR トリム納品スタジオ**）

前提・非接触範囲：Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および他 PR 並行作業領域（`src/features/photo/`・`src/features/audio/`・`src/features/color/`・`src/features/timeline/`・`TopBar.tsx`・`LayersPanel.tsx`）には一切触れない。既存の `VideoScopesPanel` と `CieFalseColorScopePanel` の既存テスト（12 帯域フォルスカラー・デュアルゼブラ・CIE 1931 xy 色度図・単一 `role="alert"` 集約・`disabled:opacity-100` 維持）は完全非破壊とする。

## 主な利用者

HDR10 / HLG 映像の仕上げと配信プラットフォーム向け納品仕様書の確認・作成を行うカラリスト・動画編集者・配信納品担当者。

## 契約・定義（テスト・実装の共通正解基準）

- **入力ソースの優先関係**：
  - 本スタジオは既定で内蔵の **6 種物理 HDR シーン見本**（絶対輝度 nit 分布）を評価・納品計測の対象とする。親画面から受け取る 8bit SDR プレビューフレーム（`frame` / `colorGrade`）と混同しないよう、画面上に対象見本名と絶対輝度モデルであることを明示する。
- **SMPTE ST 2084 PQ EOTF / OETF 物理変換**：
  - 定数 $m_1 = 2610/16384$, $m_2 = (2523/4096)\times 128$, $c_1 = 3424/4096$, $c_2 = (2413/4096)\times 32$, $c_3 = (2392/4096)\times 32$ を用いる。
  - `[0, 1]` ↔ `[0, 10000] cd/m²` の境界値（`0 → 0`、`1 → 10000`）に加え、単方向基準点（`nitsToPq(100) ≈ 0.508078`, `nitsToPq(400) ≈ 0.652579`, `nitsToPq(1000) ≈ 0.751827`, `nitsToPq(4000) ≈ 0.902572`、許容誤差 `±1e-4`）および OETF→EOTF・EOTF→OETF 双方の往復誤差 `< 1e-4 cd/m²`（信号側 `< 1e-6`）を満たす。非有限値は安全に `0` へ丸め、範囲外は `[0, 1]` / `[0, 10000]` へクランプする。
- **ARIB STD-B67 HLG OETF / EOTF 物理変換（Display-referred 往復）**：
  - 定数 $a = 0.17883277$, $b = 1 - 4a$, $c = 0.5 - a \ln(4a)$ およびシステムガンマ $\gamma(L_w) = 1.2 + 0.42 \log_{10}(L_w / 1000)$ を用いる。
  - 基準公称ピーク $L_w = 1000$ nit で $\gamma = 1.20$（`±1e-6`）、$L_w = 4000$ nit で $\gamma = 1.2 + 0.42 \log_{10}(4) \approx 1.452865$（`±1e-5`）となる。
  - Display-referred 基準（`hlgToNits(e, Lw)` ↔ `nitsToHlg(nits, Lw)`）において単方向基準点（`hlgToNits(0.5, 1000) = 1000 * (1/12)^1.2 ≈ 50.70 cd/m²`（厳密値 `50.6970 cd/m²`）・`hlgToNits(1, Lw) = Lw`・`hlgToNits(0, Lw) = 0`）および `0 / 100 / 400 / 1000 nit`（$L_w=4000$ では `4000 nit` も含む）の往復誤差 `< 1e-4 cd/m²` を達成する。
- **ITU-R BT.2390 Hermite EETF ロールオフ**：
  - マスタリング上限 `masteringPeakNits: 1000 | 4000 | 10000`、ターゲット規格 `targetSpec: hdr10_pq_1000 | hdr10_pq_4000 | hlg_1000 | sdr_rec709_100`、ターゲット配信上限 `targetPeakNits: 100 | 200 | 400 | 600 | 1000 | 4000`、ニー開始点補正 `kneeStartBias: -0.20..0.20`、ロールオフ有効／無効を受け付ける。
  - 規格切替時は推奨上限（`hdr10_pq_1000→1000`, `hdr10_pq_4000→4000`, `hlg_1000→1000`, `sdr_rec709_100→100`）と MDCV 色域・MaxFALL 基準を連動させ、手動で `targetPeakNits` を変更した際はその指定値を最終上限基準とする。
  - `masteringPeakNits <= targetPeakNits` かつ入力ピーク `<= targetPeakNits` の場合は不要な引き伸ばしや圧縮をせず等価透過（`rolloffActive = false`、`rolloffCompressionPct = 0`）とする。
  - 入力ピーク `> targetPeakNits` かつロールオフ有効時は、有効基準上限 `refPeak = Math.max(masteringPeakNits, inputPeak)` の正規化 PQ 空間でニー開始点 $KS = \mathrm{clamp}(1.5 M - 0.5 + \mathrm{kneeStartBias},\ 0.05,\ \min(0.99,\ M - 0.005))$ を算出し、$KS$ 未満を等価透過、$KS$ 以上を単調非減少かつ上限 $M$ を超えない 3 次エルミート曲線（接線傾き上限 $3(M - KS)$ でオーバーシュートを数学的に防止）でロールオフする。`kneeStartBias` を増やすとニー開始点が高輝度側へ移動し中間の明るさが維持される（減らすと早めに圧縮が始まり高輝度階調がなだらかになる）。
  - SDR 互換トリムパスとして `trimLift: -0.20..0.20`、`trimGamma: 0.50..2.00`、`trimGain: 0.50..2.00`、`trimSaturation: 0.00..2.00`、`chromaPreserve: 0..1` を適用する。中立値（`0, 1, 1, 1`）では輝度を変化させない。
- **6 種物理 HDR シーン見本と納品合否基準**：
  - 規格別 MaxFALL 上限：`hdr10_pq_1000`: 400 nit、`hdr10_pq_4000`: 1000 nit、`hlg_1000`: 400 nit、`sdr_rec709_100`: 80 nit。
  - 白飛び率 `clippedAreaPct` の定義：各処理後（入力指標は処理前、出力指標はロールオフ・トリム後）において `nits > targetPeakNits * 1.0001` を超える画素面積割合（%）。
  - 総合合否判定（`verdict: "pass" | "warn" | "fail"`）は出力側の 3 指標で決定する：
    - `fail`：`outputMaxCllNits > targetPeakNits * 1.05` または `outputClippedAreaPct > 2.0` または `outputMaxFallNits > targetMaxFallLimitNits * 1.15`
    - `warn`：`fail` 未満で、`outputMaxCllNits > targetPeakNits * 1.001` または `outputClippedAreaPct > 0.0` または `outputMaxFallNits > targetMaxFallLimitNits`
    - `pass`：上記いずれにも該当しない（全基準内）
  - 6 見本と `hdr10_pq_1000`（`sdr_safe_dialogue` は `sdr_rec709_100`、`broadcast_hlg_sports` は `hlg_1000`）での期待特性：
    1. `cinema_night_neon`：ピーク ~960 nit・MaxFALL < 400 nit → ロールオフ有無とも `pass`（白飛び 0%）。
    2. `sunset_specular_4000`：ピーク 4000 nit → ロールオフ無効時は `fail`（白飛び > 2%）、有効時は出力ピーク `<= 1000 nit`・白飛び `0%`・`pass`（または MaxFALL 超過なし）へ改善。
    3. `broadcast_hlg_sports`：HLG 1000 nit スタジアム中継、ピーク ~980 nit・MaxFALL < 400 nit → `hlg_1000` で `pass`（白飛び 0%）。
    4. `anime_hdr_laser`：ピーク 6000 nit・高 MaxFALL → ロールオフ無効時は MaxCLL / MaxFALL 双方超過で `fail`、有効時は出力ピーク `<= 1000 nit`・白飛び率が 0% へ低減（MaxFALL 超過が残る場合も無効時より厳密に低下）。
    5. `sdr_safe_dialogue`：ピーク <= 95 nit → `sdr_rec709_100`（および 100 nit 以上上限）でロールオフ自動透過（`rolloffActive = false`、中立トリム下で入出力差 `< 1e-4 nit`、`pass`）。
    6. `hdr_clip_stress`：ピーク 10000 nit → ロールオフ無効時は重度白飛びで `fail`、有効時は出力ピーク `<= 1000 nit` かつ白飛び率が無効時より 90% 以上低減（0% 到達）。
- **初期折りたたみ・隔離分離・`role="alert"` 統合契約**：
  - 本パネルは初期状態で折りたたまれ、StrictMode 二重レンダー下でも折りたたみ時の `localStorage.setItem` / `removeItem` 呼び出しを **0 回**とする。
  - 単独表示時：非異常・非隔離時は `role="alert"` 0 件、異常・隔離時はパネル内で単一 `role="alert"`（通常案内は `role="status"`）。
  - `CieFalseColorScopePanel` へ埋め込む際：`onEmbeddedAlert` で異常メッセージを親の単一 `role="alert"` へ集約することで、**親パネルと本パネルが同時に破損・エラーになっても画面内の `role="alert"` 総数を常に 1 件**に保つ。非隔離・非エラー時は `role="alert"` 0 件を維持する。
  - 隔離／破損バナーおよび解除確認モーダルは折りたたみ状態でも常時可視とする。
  - 確認モーダルの Escape 閉じは既存の `registerModalEscapeHandler`（`src/app/useStudioShortcuts.ts`）を共有し、親パネルの確認モーダル・`onClose` と同一 LIFO スタックで動作する。
- **厳格永続化・サニタイズ契約**：
  - 作品 ID ごとに `encodeURIComponent` で名前空間分離し、通常データと隔離データ（`__quarantined` 予約キー含むエンベロープ）を分離管理する。隔離中に通常設定更新が要求された場合は明示的な解除確認を経るまで隔離記録を無断消去しない（隔離記録を保持または操作ブロックする）。
  - `Map` と `Object.create(null)`、`Object.hasOwn` を用い、汚染キー 6 種（`__proto__` / `constructor` / `prototype` の直記および `\uXXXX` エスケープ表記）を完全拒否する。
  - JSON 読込上限は **UTF-8 バイト長で `1,048,576` B（ちょうど受理・`1,048,577` B 拒否）**、ノード数 **`10,000` ちょうど受理／`10,001` 拒否**、深さ **`16`（葉あり）受理／`17` 拒否**。ストレージ書込上限は **UTF-8 バイト長で `4 MiB`（`4,194,304` B）**。
  - 隔離予約キー `__quarantined` が `\uXXXX` エスケープで混入した通常設定・外部 JSON パック入力は拒否する。
  - 全書込経路と `clearTopLevelCorruption` で 3 点ロールバック（状態・`lastError`・生キャッシュ）およびサイレントリードバック不一致検出を行う。

## シナリオ S1：SMPTE ST 2084 PQ・ARIB STD-B67 HLG 物理変換の単方向精度・往復精度・境界値

- **状況と操作**：カラリストが基準点（`0 / 100 / 400 / 1000 / 4000 / 10000 nit`）で PQ の OETF→EOTF / EOTF→OETF 変換、および HLG（`L_w = 1000` / `4000`）の Display-referred 変換・システムガンマ算出を行う。非有限値（`NaN`, `Infinity`, `-Infinity`）や負数・上限超過も入力する。
- **期待結果**：PQ は境界（`0 → 0`, `1 → 10000`）・単方向基準点（`±1e-4`）・双方向往復誤差 `< 1e-4 cd/m²` を満たす。HLG は `L_w=1000` で `γ=1.20`、`L_w=4000` で `γ≈1.452865`、単方向基準点と往復誤差 `< 1e-4 cd/m²` を満たす。非有限値・範囲外は安全にクランプされる。

## シナリオ S2：6 種物理 HDR 見本に対する BT.2390 EETF ロールオフと SDR 透過・UI 連動

- **状況と操作**：6 見本（`cinema_night_neon`, `sunset_specular_4000`, `broadcast_hlg_sports`, `anime_hdr_laser`, `sdr_safe_dialogue`, `hdr_clip_stress`）を順次選択し、ロールオフ無効／有効、`kneeStartBias`（`-0.20` / `0` / `+0.20`）、`masteringPeakNits < targetPeakNits` 条件を切り替える。
- **期待結果**：
  - 契約節の期待 `verdict` と低減率を満たし、`sunset_specular_4000` / `anime_hdr_laser` / `hdr_clip_stress` は有効化後に出力ピーク `<= targetPeakNits`・単調非減少・白飛び率 0% へ収束する。
  - `cinema_night_neon` と `broadcast_hlg_sports` は対応規格で `pass`、`sdr_safe_dialogue` は `rolloffActive = false`（入出力差 `< 1e-4 nit`）で透過する。
  - `kneeStartBias` 増減でニー開始点と中間輝度出力が期待方向に変化し、`masteringPeakNits < targetPeakNits` で不要な引き伸ばしが発生しない。
  - UI 上で `MaxCLL` / `MaxFALL` / `99%ile` / `clippedAreaPct` / `aboveSdrPct` / 合否バッジおよび 2 種の SVG（カーブ・ヒストグラム）が連動更新される。

## シナリオ S3：SDR 互換トリムパスと範囲外／一時空文字の入力保護

- **状況と操作**：`sdr_rec709_100` 規格を選択し、Lift・Gamma・Gain・Saturation・`chromaPreserve`（`0` vs `1`）を調整する。さらに UI 入力欄へ一時空文字・範囲外値・非有限値を入力し、JSON 読込経路にも範囲外設定を渡す。
- **期待結果**：
  - Lift / Gamma / Gain の増減が出力輝度・99%ile・白飛び率・合否に方向性をもって反映される（例：`trimGain` 低減で超過シーンの白飛び率が低下）。
  - `chromaPreserve = 1` のとき `0` より高い彩度保持率（`chromaRetentionPct`）となる。
  - 一時空文字・範囲外・非有限値は `aria-invalid="true"` を示して拒否され、永続ストアへは書き込まず直前の有効値を維持する。

## シナリオ S4：リアルタイム SVG 2 種と 4 形式書き出し（JSON / CSV / Markdown / SVG）の安全性

- **状況と操作**：トーンカーブ SVG とニト輝度ヒストグラム SVG の描画を確認し、JSON / CSV / Markdown / SVG を書き出す。ラベルや値にローカルパス（POSIX / Windows）・数式記号・純負数・HTML 参照（サロゲート・二重・9 回以上多重参照・C0/C1）・`https://` URL・`v1.0`・`1/2`・非有限値・XML 特殊文字・`<script>` / `onload=` / `javascript:` を混在させる。
- **期待結果**：
  - **JSON**：BOM なし、スキーマ名・バージョン・設定・`MaxCLL` / `MaxFALL` / `99%ile` / `clippedAreaPct` / `aboveSdrPct` / `mdcvGamut` / `verdict` を含み、非有限値は `null` 化して安全出力する。
  - **CSV**：先頭単一 BOM（二重 BOM なし）、RFC 4180 クォート・エスケープ、不可視スキップで `\t`/`\r`/`\n` を非スキップ、純負数（`-12.3`）を保持、POSIX/Windows 両ローカルパスを除去しつつ `https://`・`v1.0`・`1/2` を維持する。
  - **Markdown**：`MaxCLL` / `MaxFALL` / MDCV / 規格 / 合否が画面値と一致。ローカルパス除去→HTML 参照復号＋不可視除去を最大 8 回反復し、9 回以上の多重参照・未解決の危険表現は fail-closed（安全な定型プレースホルダへ置換し生 `<script>` 等を絶対に出力しない）、`<` / `>` / 改行崩れを防止し、非有限値を `"—"` で出力する。
  - **SVG**：HEX 色解決、`var(--`・`url(`・`<clipPath`・`<script`・`onload=`・`javascript:` ゼロ、XML 5 文字エスケープ（属性引用符含む）、グラフ実要素（曲線・バー）を含み、`DOMParser` 検査で `parsererror` 0 件となる。

## シナリオ S5：厳格 JSON スキャナ・確認モーダル往復

- **状況と操作**：正常 JSON パックを再読込し、確認モーダルで「キャンセル」→再度開いて「上書き適用」を行う。続いて `1,048,576` B ちょうど（UTF-8 マルチバイト含む）受理・`1,048,577` B 拒否、深さ `16`（葉あり）受理／`17` 拒否、ノード数 `10,000` 受理／`10,001` 拒否、不正短縮エスケープ・制御文字キー（`0x00..0x1F`, `0x7F`）・孤立サロゲート・重複復号キー（例 `"a"` と `"\u0061"`）・汚染キー 6 種（`__proto__`, `constructor`, `prototype` 直記＆`\uXXXX`）・末尾ゴミ・極深ネスト（非 SO）・予約キー `__quarantined` エスケープ・`1e309` / `-1e309` を投入する。
- **期待結果**：正常パックはキャンセル時に設定・履歴不変、確定時に全設定反映。境界内は受理し、境界超過および攻撃的入力は例外・汚染・スタックオーバーフローなくすべて拒否される。

## シナリオ S6：作品別永続化・50 段 Undo/Redo・隔離＆3 点ロールバック

- **状況と操作**：複数作品（区切り文字 `:` / `/` / `.` を含む ID 含む）で設定変更・アンマウント→再マウント復元を行い、同値連続無視・51 回目の最古押し出し・新規変更による Redo 消去を検証する。さらに初期破損時の非破壊（`setItem` / `removeItem` 0 回）、書込失敗例外・サイレントリードバック不一致・UTF-8 4 MiB 超過・未ハイドレート状態・重複/未知エンベロープ・隔離中の更新保護・解除キャンセル時維持・解除書込失敗（`clearTopLevelCorruption` 含む）を検証する。
- **期待結果**：
  - 作品 A が破損・隔離されても作品 B は影響を受けず通常保存・復元できる。
  - すべての書込失敗・リードバック不一致経路で状態・`lastError`・生キャッシュが完全に 3 点ロールバックされる。
  - 破損解除は確認キャンセル時に状態維持、確定かつ書込成功時のみ復旧する。

## シナリオ S7：UI 操作・アクセシビリティ・レスポンシブ・両テーマ・既存画面非破壊

- **状況と操作**：`CieFalseColorScopePanel` 末尾に配置されたパネルを StrictMode 下で初期折りたたみ→展開操作する。確認モーダルの二重実行防止と `registerModalEscapeHandler` 共有による LIFO Escape、ファイル読込の世代管理・0B/1 MiB 先行中断・保護遷移時中断・`onload` 再検査、書き出し `blob:` 3 点検証＆`try/finally`、ボタン両側ガード＆IME/repeat/修飾キー非遮断を検証する。実 Chrome（ダーク／ライト × `1920x1080` / `1280x800` / `390x844`）で表示確認する。
- **期待結果**：
  - 初期折りたたみ時に StrictMode 下でも `localStorage.setItem` 0 回、非隔離時 `role="alert"` 0 件、親＋子同時異常時も `CieFalseColorScopePanel` 内 `role="alert"` 総数 1 件。
  - `window.addEventListener("keydown")` 0 件、ハードコード色・`rgba(`・10px 未満フォント・`disabled:opacity-<100`・`text-[var(--text-muted)]` が 0 件。
  - 既存 `src/scenarios/cie-falsecolor-scope-1274.test.ts` が全通過し、実 Chrome 全 6 条件で `docOverflow: false`、`panelOverflow: false`、`smallFonts: 0` を満たす。
