# マルチチャンネル空間オーディオ 3D サラウンドパンナー 利用者シナリオ（Issue #1358）

## 1. 対象利用者と目的

- **対象利用者**: 動画編集者・音声ミキシング担当者・映画／アニメ／配信の音響仕上げ担当者
- **背景と困りごと**: 左右パンだけでなく前後・高さを含めた音像定位や移動軌跡を立体的に配置し、各スピーカーへの出力配分や低音専用チャンネル（LFE）への送り量を調整する手段がミキサー画面にない。さらに、制作時は問題なく聴こえても一般的なステレオやモノラル再生へ折りたたんだ際に位相打ち消しや急な音量落ちが発生することを納品前に見抜けず、やり直しが生じる。
- **達成したいこと**: タイムラインの「ミキサー」パネル末尾に追加される「空間オーディオ 3D サラウンドパンナー」スタジオで、再生方式（ステレオ 2.0 / 5.1 / 立体 7.1.4）の切り替え、6 種のプロ音響見本、音像座標（X/Y/Z）・広がり・センター寄与・LFE 送信・5 種の移動軌跡プリセットと再生位相を操作し、俯瞰／側面の 2 面ステージ図・スピーカー出力＆ダウンミックス比較図・ITU-R BS.775 準拠の位相相性／音量落ち判定をリアルタイムで確認・保存・復元・Undo/Redo・4 形式書き出し・厳格再読み込みできるようにする。
- **ローカル音響シミュレーションの明示**: 本スタジオはフロントエンドのみで動作する**ローカル空間音響シミュレーション（実音声ファイルや再生デバイスの多チャンネルレンダリング非接続）**であり、画面上および書き出しデータ上の両方にシミュレーションである旨を明示し、実再生出力との誤認を防ぐ。

## 2. 事前ボーイスカウト整理の結論と保護対象

- **結論**: 構造変更の別 Issue 切り出しは**不要**（既存 `AudioMixerPanel` の末尾に初期折りたたみのスタジオ部品を 1 箇所だけ局所配線する）。
- **根拠**: 既存のトラックフェーダー・パン・ミュート／ソロ・マスター・プリセット・比較・共有・クリップフェードの処理や公開契約（`AudioMixerPanelProps`）に触れずに独立モジュール群として追加でき、取り消す場合も 1 箇所の配線撤去だけで完結する。なお、Rust / Cargo 側の変更は行わず（ZERO-RUST）、既存 UI 規約に合わせて `theme.css` 定義済み変数・10px 以上フォント・`disabled:opacity-100`・危険色トークン `--btn-danger-fg` を厳守する。
- **保護する既存契約とテスト**:
  - `audio-mixer-presets-1093.test.ts`（10px 以上目盛、`text-muted` 不使用、未定義 CSS 変数 0、ハードコード HEX 0、`disabled:opacity-<100` 禁止、`--btn-danger-fg` 統一、SSR 描画）
  - `timeline-core-panels-qa-902.test.ts`（フェード数値解析・失敗保護・パン中断復元・ソース安全契約）
  - `ux-v25-polish-649.test.ts`（最小文字サイズ・固定暗背景排除・親 opacity 抑制排除）
  - `timeline-playback-pro.test.ts`・`studio-presets-integration.test.ts`・`timeline-audio-color-3d-manip-qa-676.test.ts`
- **スコープ受け渡しとオーバーフロー対策**:
  - 既存 `AudioMixerPanelProps` は変更せず、`AudioMixerPanel` 内部で既に取得済みの `projectId`（未設定時は省略）をスタジオ部品へ渡す。スタジオ部品は任意の `scopeKey` / `projectId` / `trackId` / `disabled` / `defaultOpen` を受け取り、未指定時は既定スコープ `"__default__"` へ安全にフォールバックする。
  - `AudioMixerPanel` の外枠 `<aside>` に `overflow-hidden` が設定されているため、確認モーダルおよび破損・隔離解除確認モーダルは `fixed inset-0` で描画し、パネル境界で切り取られないようにする。

## 3. 通常の入口と初期状態・折りたたみ契約

1. 利用者がタイムラインワークスペースで「ミキサー」を開くと、パネル末尾（クリップフェード欄の下）に「空間 3D サラウンドパンナー」の開閉ボタンが表示される。
2. **読取専用ハイドレートと初期 `setItem` 0 回**: 初期状態は折りたたみ（`aria-expanded="false"`）とし、既存ミキサーの見た目・高さ圧迫・操作挙動を変えない。保存データが存在する場合・破損している場合・スコープ隔離されている場合のいずれであっても、初期表示・ハイドレート時には**本スタジオ専用ストレージキーに対する書き込み（`setItem` / `removeItem`）**を一切行わずメモリ保持にとどめる。
3. **破損・隔離の常時可視性**: 保存領域全体の破損または現在スコープの隔離が発生している場合は、スタジオが折りたたみ状態であっても警告メッセージ（本スタジオ領域内の `role="alert"`）と解除確認モーダルを折りたたみ領域の外側で常時可視・操作可能にする。
4. **折りたたみ時のモーダル／Escape 制御**: 折りたたんだ際は本体専用の確認モーダルのみ閉じてその Escape 登録を解除する（`hasActiveModalEscapeHandler() === false`）。一方、破損・隔離解除確認モーダルが開いている場合は可視性を維持し、そのモーダル自身の Escape 登録を保持する。ただし解除確認モーダル表示中であっても、`scopeKey` 切替・`disabled` 化・アンマウント時は自動的に閉じて保留アクションを破棄し Escape 登録を解除する。

## 4. 主な利用シナリオ（通常フロー）

### S1: 6 種プロ音響見本と 3 種チャンネル構成の切替・基本 UI 契約

1. 開閉ボタンを展開すると、3 種チャンネル構成（`stereo_2_0`［L/R］、`surround_5_1`［L/R/C/LFE/Ls/Rs］、`atmos_7_1_4`［L/R/C/LFE/Lss/Rss/Lrs/Rrs/Ltf/Rtf/Ltr/Rtr］）の切替と、6 種のプロ音響見本が表示される。
   - `cinema_dialogue_center`: 映画台詞センター固定（5.1・`pass`）
   - `jet_flyby_atmos`: 戦闘機頭上通過（7.1.4・`flyby_front_to_rear` 軌跡）
   - `anime_magic_orbit`: 魔法陣 360°周回（7.1.4・`orbit_360` 軌跡）
   - `wide_bgm_stereo`: ステレオ広帯域 BGM（2.0）
   - `lfe_explosion_warn`: 爆発 LFE 過大警告テスト（5.1・`warn`）
   - `phase_cancel_stress`: 逆位相ダウンミックス危険テスト（5.1・`fail`）
2. 初期状態で `cinema_dialogue_center` を選ぶとセンター（`C`）主導でダウンミックス判定が `"pass"` となり、`lfe_explosion_warn` では LFE 過大（`> -3 dB`）を検知して `"warn"`、`phase_cancel_stress` では極性反転による逆位相打ち消しを検知して `"fail"` になる。
3. チャンネル構成を `stereo_2_0` / `surround_5_1` / `atmos_7_1_4` に切り替えると、アクティブスピーカー集合と 2 面ステージ図・出力レベルバー図が即座に切り替わり、常に有限値のみで描画される。

### S2: 3D 音像定位・広がり・高さ・LFE・移動軌跡の物理保存則（エネルギー保存と単調性）

1. 利用者が音像座標 `panX: -1..1`（左↔右）、`panY: -1..1`（後方↔前方）、`elevationZ: 0..1`（床面↔天井）、広がり `spreadPct: 0..100`、センター寄与 `centerDivergencePct: 0..100`、低音送り `lfeSendDb: -60..0`（`-60 dB` は完全ミュート）、逆位相テスト設定（仮想位相反転シミュレーション）を調整する。
2. **移動軌跡プリセットと位相決定論性**: 5 種と再生位相 `trajectoryPhase: 0..1`（範囲外は検証エラー拒否、UI 入力欄は `onBlur` で直前有効値へ復元）により、現在座標 `(x(t), y(t), z(t))` を決定論的に算出する。
   - `static_point`: `(panX, panY, elevationZ)` をそのまま返す。
   - `orbit_360`: 半径 `0.85` の水平円周を時計回りに周回（`t=0`: `(0, +0.85)`、`t=0.25`: `(+0.85, 0)`、`t=0.5`: `(0, -0.85)`、`t=0.75`: `(-0.85, 0)`、`t=1`: `(0, +0.85)` 閉合、`z = elevationZ`）。
   - `flyby_front_to_rear`: 前方から頭上を経て後方へ通過（`y(t) = 1 - 2t` で `y(0) = +1 > y(1) = -1`、`z(t) = sin(πt)` で `z(0.5) = 1`・両端 `0`、`x = panX * 0.2`）。
   - `lr_pendulum`: 左右スイープ（`x(t) = -cos(2πt)` で `x(0) = -1`、`x(0.5) = +1`、`x(1) = -1` 閉合、`y = panY`、`z = elevationZ`）。
   - `height_rise`: 床から天井へ上昇（`z(t) = t` で `z(0) = 0 < z(1) = 1`、`x = panX`、`y = panY`）。
3. **等エネルギー 3D スピーカー配分（Constant-Power / 2D+Height VBAP ゲイン則）**:
   - LFE を除くメインスピーカー（床面＋天井）の線形ゲイン二乗和 $\sum g_i^2 = 1.0 \pm 10^{-4}$ を**全 3 チャンネル構成・全座標・全広がり値・全軌跡位相**で厳密に保証する。
   - LFE ゲインは独立に算出する。`stereo_2_0` では `lfeLinearGain === 0`（LFE 非搭載）とし、2.0⇄5.1/7.1.4 切替時は `lfeSendDb` 設定値を保持して再切替時の設定消失を防ぐ。5.1 / 7.1.4 では `lfeSendDb <= -60` で厳密に `0`、それ以外は `10^(lfeSendDb / 20)`。
4. **単調性・境界の定量検証（固定前提明示）**:
   - **左右 `panX` 単調性**（`static_point`, `panY = 1`, `elevationZ = 0`, `spreadPct = 0`, `centerDivergencePct = 100`）: `panX` を `-1` → `0` → `1` へ動かすと、L 側エネルギー和（`L/Lss/Lrs/Ltf/Ltr`）が単調減少（`1 → 0.5 → 0`）、R 側エネルギー和（`R/Rss/Rrs/Rtf/Rtr`）が単調増加（`0 → 0.5 → 1`）。
   - **前後 `panY` 単調性**（`static_point`, `panX = 0`, `elevationZ = 0`, `spreadPct = 0`, `centerDivergencePct = 100`）: `panY` を `-1` → `0` → `1` へ動かすと、`surround_5_1` / `atmos_7_1_4` で前方エネルギー和（`L²+R²+C²`）が単調増加し、後方側エネルギー和（5.1 は `Ls²+Rs²`、7.1.4 は `Lrs²+Rrs²` 等）が単調減少。`stereo_2_0` ではエネルギー保存（`L²+R² = 1.0`）を維持。
   - **高さ `elevationZ` 単調性**（`static_point`, `spreadPct = 0`）: `atmos_7_1_4` で `elevationZ` を `0` → `0.5` → `1` へ動かすと、天井 4ch（`Ltf/Rtf/Ltr/Rtr`）総エネルギーが `0 → 0.5 → 1` へ単調増加し床面総エネルギーが `1 → 0.5 → 0` へ単調減少。`stereo_2_0` / `surround_5_1` では `elevationZ` 変更時もエネルギーが消えず `Σgᵢ² = 1.0` を維持。
   - **広がり `spreadPct` 単調性**（`static_point`, `panX = -1`, `panY = 1`, `elevationZ = 0`）: `spreadPct` を `0` → `50` → `100` へ増やすと、最大スピーカー集中度（$\max g_i^2$）が `1.0` から `1 / N_main` へ単調減少し、`spreadPct === 100` では全メインチャンネルに均等配分される。
   - **センター寄与 `centerDivergencePct` 単調性**（`static_point`, `panX = 0`, `panY = 1`, `elevationZ = 0`, `spreadPct = 0`, `surround_5_1` / `atmos_7_1_4`）: `0%` が離散センター集中（`C = 1, L = R = 0`）、`100%` がファントムステレオ分散（`C = 0, L = R = 1/√2`）。`0 → 50 → 100` で `C` ゲインが単調減少・`L/R` ゲインが単調増加し、常に `Σgᵢ² = 1.0` を維持。

### S3: ITU-R BS.775 ダウンミックス・位相相関・音量落ち警告の定量判定

1. `evaluateSpatialPanner` は、LFE を除外したコヒーレント（位相込み）振幅和でステレオ／モノラルダウンミックスを算出する（$k = 1/\sqrt{2} \approx 0.7071$、仮想逆位相シミュレーション `phaseInvert = true` 時は右側系チャンネル `R / Rs / Rss / Rrs / Rtf / Rtr` の符号を `-1` とする）。
   - `stereo_2_0`: `L_down = L`, `R_down = s * R`（`s = phaseInvert ? -1 : 1`）。
   - `surround_5_1`: `L_down = L + k*C + k*Ls`, `R_down = s*(R + k*Rs) + k*C`。
   - `atmos_7_1_4`: `L_down = L + k*C + k*Lss + k*Lrs + k*Ltf + k*Ltr`, `R_down = s*(R + k*Rss + k*Rrs + k*Rtf + k*Rtr) + k*C`。
   - **正規化基準**: 入力総エネルギー `1.0`（`0 dBFS`）基準で、ステレオ実効レベル変化 `stereoFolddownDeltaDb = 10 * log10(max(1e-6, L_down² + R_down²))`、モノラル実効レベル変化 `monoFolddownDeltaDb = 10 * log10(max(1e-6, ((L_down + R_down) / √2)²))`（下限 `-60.0 dB` クランプ）。同相センター（`C = 1` または `L = R = 1/√2`）では `stereoFolddownDeltaDb = 0.0 dB` かつ `monoFolddownDeltaDb = 0.0 dB`、`L = 1` 単独では `monoFolddownDeltaDb = -3.01 dB` となる。
2. 位相相性スコア `downmixPhaseCorrelation ∈ [-1, 1]` は `L_down² + R_down² < 1e-12` のとき `0`、それ以外は `(2 * L_down * R_down) / (L_down² + R_down²)` とする。同相センター定位で `+1.0`、逆位相シミュレーション（`phase_cancel_stress` 等）で `-1.0`（強い打ち消し危険域）かつモノラル音量落ちが発生する。
3. 合否判定 `downmixStatus: "pass" | "warn" | "fail"` と警告メッセージ一覧（`warnings`）を以下の**確定閾値・境界・優先順位**で決定論的に返す（`fail` 判定時も該当する `warn` 要因のメッセージは `warnings` 配列に残し、`fail` 要因を先頭に並べる）。
   - **`fail`**: `downmixPhaseCorrelation < -0.2`、または `monoFolddownDeltaDb < -9.0`（`-0.2` ちょうど / `-9.0` ちょうどは `warn` 側）。
   - **`warn`**（非 `fail` 時）:
     - `channelLayout !== "stereo_2_0"` かつ `lfeSendDb > -3.0`（`-3.0` ちょうどは対象外、`stereo_2_0` は `lfeSendDb = 0` でも対象外）。
     - `-0.2 <= downmixPhaseCorrelation < 0.25` かつ両側成分が存在（`|L_down| > 1e-6 && |R_down| > 1e-6`。片側単独パンでは打ち消しがないため除外）。`0.25` ちょうどは対象外。
     - `-9.0 <= monoFolddownDeltaDb < -4.0`（`-4.0` ちょうどは対象外）。
     - `channelLayout !== "stereo_2_0"` かつ後方／側面エネルギー比 `rearEnergyRatio > 0.75`（5.1 は `Ls²+Rs²`、7.1.4 は `Lss²+Rss²+Lrs²+Rrs²`）。
   - **`pass`**: 上記のいずれにも該当しない健全な定位。
4. **`stereo_2_0` 境界**: `lfeSendDb = 0` でも LFE 過大警告は出さず、`phaseInvert = true` かつ左右均等定位では `downmixPhaseCorrelation = -1.0`・`monoFolddownDeltaDb = -60.0 dB` で **`"fail"`** になること。

### S4: リアルタイム 2 面 SVG 可視化・指標・4 形式書き出し

1. リアルタイム SVG 2 種が常に最新設定に連動して描画される。
   - **2 面 3D サラウンドステージ図**: 俯瞰（Top-Down X/Y）と側面高さ（Elevation Y/Z）の 2 面構成で、スピーカー配置・リアルタイム出力強度リング・移動軌跡パス・現在音像点を表示。
   - **スピーカー出力＆ダウンミックス比較バー図**: 各スピーカーの出力レベル（dB）とステレオ／モノラルダウンミックス実効レベル変化を表示。
2. 4 形式書き出し（JSON / CSV / Markdown 空間ミックス仕様書 / SVG）を提供し、**全 4 形式すべてにローカル空間音響シミュレーションである旨の注記**を含める（JSON `simulationNotice` フィールド、CSV 注記行、Markdown 箇条書き、SVG タイトル・`aria-label`）。
   - **SVG 書き出し**: テーマ CSS 変数をすべて HEX 色へ解決し、`var(--` / `url(` / `<clipPath` 残留ゼロ・外部参照ゼロ・XML 5 文字エスケープ・制御文字＆孤立サロゲート除去・正の有限 `viewBox` を保証し、`DOMParser` で `parsererror` ゼロ。
   - **CSV 書き出し**: 単一先頭 BOM・RFC 4180 エスケープ・セル内 `\uFEFF` 除去・不可視先頭空白（NBSP / `\u3000` / `\u200B-\u200D` / `\uFEFF`・`\t`/`\r`/`\n` は非スキップ）を含めた数式防御・純負数（例: `-6.5`）保持・非有限値 `—`・単一パスローカルパス除去（先頭 `https?://` 保護、`file://` / `/Users/` / `/home/` / `[A-Za-z]:[\\/]` 除去、後続 `v1.0` / `1/2` 保持）。
   - **Markdown 書き出し**: 先にローカルパス除去を行い、HTML 文字参照復号（`&amp;` / `&colon;` / `&tab;` / `&newline;` / `&nbsp;` / サロゲート参照 / 二重参照 / C0-C1 数値参照）＋不可視文字除去を最大 8 回反復し、危険スキーム（`javascript:` / `data:` / `vbscript:` / `file:`）検出または未収束時は **fail-closed 遮断**（ダウンロードを抑止しエラー通知を表示し、空ファイル生成や成功通知を出さない）。`<` 等をエスケープし非有限値は `—` とする。
   - **ダウンロード安全性**: `blob:` URL の 3 点検証（文字列・`startsWith("blob:")`・空白なし非空かつ `new URL(url).protocol === "blob:"`）と `try/finally` およびアンマウント時の一時 `<a>` 取り外し・URL 解放を行う。失敗時は成功通知を出さない。

### S5: 迷い・失敗・修正・スコープ切替・Undo/Redo・キーボード／モーダル安全性

1. **数値欄の誤入力と blur 復元**: 数値入力欄（X / Y / Z / 広がり / センター寄与 / LFE / 位相）は一時下書きで誤入力を許容しつつ、不正値・範囲外の確定操作や JSON 読込は明示的に拒否する。フォーカス離脱（`onBlur`）時は無効下書きを最後の有効値へ復元し、入力起因の一時エラー通知をクリアする。
2. **スコープ切替**: `scopeKey` / `projectId` / `trackId` 切替時は全下書きを切替先設定へ同期リセットし、進行中の `FileReader` 読込を中断し、本体・解除とも確認モーダルを閉じて保留アクションを破棄する。
3. **Undo / Redo（最大 50 段）**: 見本切替・チャンネル構成変更・座標／パラメータ調整・読込確定の履歴を最大 50 段保持し、戻す・やり直しで正確に復元する。全書込経路（通常保存・読込確定・隔離解除・トップレベル破損解除）で例外またはサイレントリードバック不一致が発生した場合は、メモリ・履歴・ストレージ（さらに `lastError` / `corruptedRawCache`）の **3 点ロールバック**を完全に実行する。特に `clearTopLevelCorruption()` の失敗時は破損状態・解除導線を維持し復旧成功に見せない。
4. **確認モーダル・多重発火防止・LIFO Escape**:
   - リセット・読込適用・隔離解除・トップレベル破損解除は確認モーダル（`fixed inset-0`）を経由する。
   - キャンセル時は設定・履歴・保存領域を不変とし、再度開いて確定できる。失敗ロールバック後の再試行でも新トークンで再確定できる。
   - 確定ボタンの素早い連打（別 `nativeEvent` 経由）は単回実行のみとなり `setItem` は 1 回だけ呼ばれる。
   - `registerModalEscapeHandler` へ LIFO 登録し、`window.addEventListener("keydown")` は一切使用しない。通常時・閉鎖時・切替時・アンマウント時は `hasActiveModalEscapeHandler() === false`。
5. **ボタン両側ガード・IME/修飾キー非遮断・単一通知領域**:
   - ボタン上の `Enter` / `" "` は IME 変換中・`repeat`・修飾キー併用（`altKey`/`ctrlKey`/`metaKey`）で抑止せず、`defaultPrevented === false` を保つ。`disabled`・`ev.currentTarget.disabled`・隔離ロック時は `blockedKeyTargetRef` ＋ `consumeBlockedKeyClick` を含む両側ガードで実クリック発火も含め確実に抑止する。
   - 本スタジオ領域内のライブ通知はエラー時に単一 `role="alert"`、通常情報時に `role="status"` へ排他切替する（既存ミキサー本体の `role="alert"` とは独立）。破損・隔離通知は StrictMode 二重マウントでも維持される。

### S6: 厳格 JSON 読み込み・BOM/深さ/ノード/汚染キー遮断

1. 単一パック上限: UTF-8 `1,048,576 B`（1 MiB、BOM 除去前に UTF-8 バイト長検査、受理 `1,048,576` / 拒否 `1,048,577`）。単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・内部 BOM・0 バイト・非文字列を拒否する。
2. 構造・値上限: 深さ `16`（葉あり受理 / `17` 拒否）、ノード `10,000`（`10,000` 受理 / `10,001` 拒否）、末尾ゴミ拒否、極深入力でスタックオーバーフローを起こさない非再帰 O(N) スキャナ。
3. 厳格エスケープ・キー・数値検証: キー短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）および値文字列の `\b`/`\f`・制御文字・孤立サロゲート・重複復号キー・汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`、`\uXXXX` エスケープ表記含む）・`__quarantined` マーカー（エスケープ表記含む）・非有限数値（`1e309` 等）・範囲外数値・未知キー・必須キー欠落・`format`/`version` 不一致をすべて拒否する。
4. `FileReader` 世代管理: 0 バイトや 1 MiB 超過の早期拒否より**前**に前回 `FileReader` を `abortActiveReader()` で中断し、競合・保護遷移（スコープ切替・折りたたみ・`disabled` 化・アンマウント）時も中断＋`onload` 内で世代・保護状態を再検査する。自己中断は無通知、外部 `onabort` / `onerror` はエラー通知し、毎回 `input.value = ""` へリセットする。

### S7: スコープ分離永続化・4 MiB 合算上限・隔離・トップレベル破損復旧

1. `scopeKey` 直接指定時は `k=` プレフィックス、複合指定時は `p=...` / `t=...` を `encodeURIComponent` ＋ `|` 区切りで可逆分離して相互衝突を防ぎ、未指定時は `"__default__"` とする。
2. プロトタイプ継承 `localStorage` 互換（`!("localStorage" in globalThis)` 判定）とし、未提供・`SecurityError` 時は `hydrated = true` に誤遷移させず保護する。
3. 合算ストレージ上限 `4 MiB`（`4,194,304 B` UTF-8）/ `100,000` ノード / 深さ `16` を `__quarantined` 含めて読込時と書込前の両方で検査する。
4. 単一スコープ破損は当該スコープのみ隔離し、**健全スコープへ切り替えた際は隔離警告が非表示となり、破損スコープへ戻すと再表示され、隔離解除後も健全スコープのデータは非破壊で維持**される。S6 では JSON オブジェクトのプロパティキーとしての汚染キー 6 種を**拒否**する一方、S7 の保存データではエントリ配列形式（`scopeKey` **文字列値**）で汚染キーと同名のスコープ ID を安全に保存→再ハイドレート復元する。
5. 重複 `scopeKey`・未知エンベロープ・不正隔離エントリはトップレベル破損として**全スコープで常時可視・通常保存ブロック**とし、UI の明示解除確認モーダルでのみ復旧する。サイレントリードバック不一致や `removeItem`/`setItem` 失敗を含む全失敗で `lastError` と `corruptedRawCache` まで含めた完全 3 点ロールバックを行い、破損状態と解除導線を保持する。

## 5. 「目的を果たせていないのに成功に見える」落とし穴の点検

- `stereo_2_0` で LFE ゲインがメインエネルギー和に混入してエネルギー保存が崩れたり誤警告（`warn`）が出たりしないか。
- `elevationZ: 0 → 1` で天井 4ch 総エネルギーが `1` に到達せずエネルギーが消えたり、逆に合計 `> 1` になってクリッピング誤計算にならないか。
- `phase_cancel_stress` が実際には正の相関を返して `pass` になってしまわないか。
- 初期折りたたみ・破損データ存在時に `localStorage.setItem` が 1 回でも走ってしまわないか。
- `AudioMixerPanel` の既存テスト（10px 未満フォント・ハードコード HEX・未定義 CSS 変数・`text-muted`・`--btn-danger-fg`）を壊していないか。
- `AudioMixerPanel` の `overflow-hidden` で確認モーダルが切れたり、展開時にパネル全体が横はみ出ししたりしないか。
- SVG 書き出し結果に `var(--` / `url(` / `<clipPath` が残留していないか。
- JSON スキャナが `\uFEFF` を UTF-8 サイズ検査前に剥いでしまい `1,048,577 B` を誤受理しないか。
- `clearTopLevelCorruption()` のサイレントリードバック不一致時に `lastError` や `corruptedRawCache` が壊れたまま残らないか。

## 6. 外部観測条件（完了基準）

1. タイムラインのミキサーパネル末尾から「空間 3D サラウンドパンナー」を展開でき、3 種再生方式・6 種見本・音像座標（X/Y/Z）・広がり・センター寄与・LFE・移動軌跡・位相シミュレーションの操作に連動して 2 面ステージ図・スピーカー出力比較図・ダウンミックス判定が即座に更新されること。
2. 定量シナリオテスト（S1〜S7）および既存 `AudioMixerPanel` 系テストがすべて通過し、`tsc --noEmit`・`biome check`・`arch-check.py`・`vite build` がすべて成功すること。
3. 実 Chrome において大画面 PC（`1920x1080`）・ノート PC（`1280x800`）・スマホ（`390x844`）およびダーク／ライト両テーマで横はみ出し・パネルはみ出し・10px 未満フォントがゼロであり、展開時も縦スクロールとクリップフェード欄の切り取りなしに操作できること。
