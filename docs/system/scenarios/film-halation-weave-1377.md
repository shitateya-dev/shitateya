# 物理フィルムハレーション・アナモルフィックフレア・明暗別粒状感・ゲートウィーブ安全拡大率検証スタジオ 利用者シナリオ（Issue #1377）

## 1. 対象利用者と目的

- **対象利用者**: 動画編集者・カラリスト・アニメ撮影処理担当者
- **背景と困りごと**: デジタル映像へ映画フィルムらしい質感（強いハイライト縁の赤色バック散乱ハレーション、アナモルフィックレンズ特有の水平ストリークフレア、シャドウ・中間調・ハイライトで強さが異なる銀塩粒状感、フィルム走行時の微細な画面揺れ＝ゲートウィーブ）を与える際、物理基準で一貫調整し、白飛びや過度な赤被り・粒状過密・揺れによる画面端切れを事前に検証する手段がないため、手作業の重ね掛けで画質が破綻し作り直しが発生している。
- **達成したいこと**: タイムラインの「色調 → フィルムルック・ハレーション」末尾に追加される「物理フィルム光学・ゲートウィーブ検証スタジオ」で、4 種フィルム規格（Super8 / 16mm / 35mm / IMAX 65mm）、6 種プロ演出見本、赤色ハレーション・アナモルフィック水平フレア・明暗別銀塩粒状感・ゲートウィーブを操作し、ハイライト空間応答図・明暗別粒状感＆ハレーション寄与プロファイル曲線図・安全余白合否判定（`pass` / `warn` / `fail`）をリアルタイム確認・保存・復元・50 段 Undo/Redo・4 形式書き出し・厳格再読み込みできるようにする。
- **ローカル光学シミュレーションの明示**: 本スタジオはフロントエンドのみで動作する**ローカル物理フィルム光学シミュレーション（実映像デコード・GPU シェーダー描画・外部サービス非接続）**であり、画面上および全 4 形式の書き出しデータ上にその旨を明示して実映像レンダリング出力との誤認を防ぐ。

## 2. 事前ボーイスカウト整理の結論と保護対象

- **結論**: 構造変更の別 Issue 切り出しは**不要**（既存 `FilmLookPanel` の末尾に初期折りたたみの独立スタジオ部品を 1 箇所だけ局所配置する）。
- **根拠**: 既存の `FilmLookPanel` はクリップ単位スコープ（`clipScopeKey`）と無効化（`disabled`）の境界が明確であり、既存テストを一切変更せず独立モジュール群として追加できる。Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない（ZERO-RUST）。
- **保護する既存契約とテスト**:
  - `src/scenarios/film-look-halation-361.test.ts`
  - `src/scenarios/film-look-presets-ab-746.test.ts`（`disabled:opacity-*` ゼロ、裸の `hover:brightness-` ゼロ、`flp_` ゼロ）
  - `src/scenarios/ux-v21-polish-630.test.ts`（`opacity-55` ゼロ、`disabled:opacity-*` ゼロ、`text-amber-200` ゼロ、`text-[<10px]` ゼロ、`enabled:border-transparent` と `hover:border-` の併存ゼロ）
  - `src/scenarios/color-subpanels-clip-scope-1253.test.ts`
- **スコープ受け渡しと幅制約**:
  - `FilmLookPanelProps` の公開契約は変更せず、既存の `clipScopeKey` から可逆エンコードしたスコープをスタジオ部品へ渡す。`clipScopeKey` が 3 要素の JSON 配列 `[projectScopeId, trackId, clipId]` の場合は `p=<proj>|t=<track>|c=<clip>` へ分解し、素文字列の場合は `k=<encoded>`、未指定・空の場合は `"__default__"` とする。
  - モバイル幅 `390x844` のインスペクタ内コンテンツ幅は `229px` と狭いため、ヘッダー・ボタン群・SVG・入力欄はすべて `229px` 内で横はみ出しゼロ（`panelOverflow: false` / `bodyOverflow: false`）に収める。
  - 確認モーダルは `fixed inset-0` で描画し、親の `overflow-hidden` による切り取りを防ぐ。
  - 折りたたみ初期描画は `MiniDocument` / `MiniWindow` 等の最小 DOM 環境でも `matchMedia` 等の未定義 API や `localStorage` 書込を呼ばないこと。

## 3. 通常の入口と初期状態・折りたたみ契約

1. タイムラインのインスペクタ「色調」タブ → 「フィルムルック・ハレーション」末尾に「物理フィルム光学・ゲートウィーブ検証」の開閉ボタンが表示される。
2. **読取専用ハイドレートと折りたたみ時書込 0 回**: 初期状態は折りたたみ（`aria-expanded="false"`）とし、保存データあり・破損・隔離のいずれでも初期描画・折りたたみ時は本スタジオ専用 `localStorage` キーに対する `setItem` / `removeItem` を 0 回とする。
3. **破損・隔離バナーと解除確認モーダルの常時可視性**: 保存領域全体の破損または現在スコープの隔離が発生している場合、折りたたみ時および**親 `disabled={true}` 時も**バナーと開いている解除確認モーダルを表示維持する。`disabled={true}` 時は**確定ボタンのみを無効化**し、キャンセル・閉じる・Escape 操作は有効維持する。
4. **折りたたみ・無効化・切替時のモーダル制御**: 折りたたみ時は本体専用の確認モーダルのみ閉じ、解除確認モーダルは維持する。スコープ切替・アンマウント時は全モーダルを閉じて保留アクションを破棄し、`FileReader` を中断し Escape 登録を解除する。親 `disabled={true}` 化時は本体専用確認モーダルを閉じつつ解除確認モーダルは表示維持（確定ボタンのみ無効化、キャンセル・閉じる・Escape は有効維持）する。

## 4. 主な利用シナリオ

### S1: 4 種フィルム規格と 6 種プロ演出見本・基本 UI 契約

1. 展開すると 4 種フィルム規格を切り替えられる。
   - `super8`（Super8: 粒子径基準 `2.2x`、高ウィーブ傾向）
   - `film_16mm`（16mm: 粒子径基準 `1.5x`）
   - `cinema_35mm`（35mm: 粒子径基準 `1.0x`）
   - `imax_65mm`（IMAX 65mm: 粒子径基準 `0.55x`、超微細粒子）
2. 6 種プロ演出見本と期待判定を必ず満たす。
   - `kodak_35mm_balanced`（35mm 標準映画バランス → 必ず `pass`）
   - `anamorphic_scifi_flare`（35mm コバルトブルー水平フレア → 必ず `pass`）
   - `vintage_16mm_doc`（16mm 質感＆軽微ウィーブ → 必ず `pass`）
   - `imax_clean_halation`（IMAX 65mm 極細粒状＆控えめハロ → 必ず `pass`）
   - `heavy_super8_warn`（Super8 強粒状＆強ウィーブ警告テスト → 必ず `warn`）
   - `extreme_burn_fail`（極端低閾値ハロ赤潰れ＆過剰ウィーブ端切れテスト → 必ず `fail`）
3. 規格や見本を切り替えると、ハイライト空間応答図・明暗別粒状感＆ハレーション寄与プロファイル曲線図・合否判定・各種指標が即座に連動更新され、常に有限値のみで描画される。

### S2: 物理光学モデル（ハレーション・アナモルフィックフレア・明暗別粒状感・ゲートウィーブ）の単調性と境界

1. **赤色バック散乱ハレーション**:
   - パラメータ: `halationThreshold: 0.20..0.98`、`halationRadiusPx: 0..40`、`halationStrength: 0..1.5`、`halationWarmth: 0..1`（深紅→橙）。
   - 決定論的な代表明暗シーンサンプル（0.05〜1.00 の 20 点固定輝度分布）に対し、**`halationThreshold` を下げるほどハレーション発生面積率 `halationCoveragePct` および赤色滲みエネルギー `halationRedEnergy` が単調非減少**であること（他条件固定時）。
   - `halationStrength === 0` または `halationRadiusPx === 0` のとき **`halationCoveragePct === 0` かつ `halationRedEnergy === 0`** とする。
   - ハレーション色比（`halationRgb`）は常に `R > G > B` とし、`halationWarmth` を上げるほど `G / R` 比が単調増加する（深紅→橙）。
2. **アナモルフィック水平ストリークフレア**:
   - パラメータ: `anamorphicFlareStrength: 0..1.5`、`anamorphicStreakSpanPct: 5..100`、`flareTone: "cobalt_blue" | "warm_amber" | "neutral_white"`。
   - `anamorphicFlareStrength === 0` のときフレア寄与エネルギー `flareEnergy === 0` かつ `flareClipRiskPct === 0` とする。
   - `anamorphicFlareStrength` および `anamorphicStreakSpanPct` を増やすほど `flareEnergy`・水平到達幅・`flareClipRiskPct`（0..100%）が単調非減少であること。
3. **明暗別（シャドウ／ミッド／ハイライト）銀塩粒状感応答カーブ**:
   - パラメータ: `grainAmount: 0..1.0`、`grainShadowWeight: 0..1.5`、`grainMidtoneWeight: 0..1.5`、`grainHighlightWeight: 0..1.5`。
   - 輝度 $L \in [0, 1]$ 上の滑らかなベル型＋シャドウ／ハイライト重み付け実効粒状密度 $G(L)$（フィルム規格の粒子径倍率を反映）を決定論的に算出し、`grainSamples`（0〜100% の 5% 刻み 21 点サンプル）、平均粒状感 `grainMeanDensity`、ピーク粒状感 `grainPeakDensity`、ハイライト保護度 `highlightRetentionPct`（0..100%、`grainAmount` / `grainHighlightWeight` 増加で単調非増加）を返す。
   - `grainAmount === 0` では全階調で `G(L) === 0`、`highlightRetentionPct === 100`。
   - **`grainAmount > 0` かつ重みのいずれか `> 0` の前提下で**、同一設定の規格倍率順は `super8 > film_16mm > cinema_35mm > imax_65mm` であること。
4. **ゲートウィーブ安全拡大率（Gate Weave Overscan）**:
   - パラメータ: `weaveAmpXPx: 0..24`、`weaveAmpYPx: 0..24`、`weaveRotDeg: 0..2.0`、基準解像度 `frameWidthPx: 1920`、`frameHeightPx: 1080`（既定固定、検証時に正の有限整数であることを保証）。
   - 必要最小オーバースキャン拡大率:
     `requiredOverscanScale = max((W + 2*ax + H*sin|θ|) / W, (H + 2*ay + W*sin|θ|) / H)`
   - 切り落とし率: `cropLossPct = (1 - 1 / (requiredOverscanScale * requiredOverscanScale)) * 100`
   - 境界・単調性不変条件: `weaveAmpXPx = weaveAmpYPx = weaveRotDeg = 0` で **`requiredOverscanScale === 1.0000` かつ `cropLossPct === 0`**。全パラメータに対し単調非減少とし、回転角 `weaveRotDeg` は常に厳密単調増加、水平/垂直振幅は支配軸側（例: 他方振幅と `weaveRotDeg` が `0` のとき）で厳密単調増加とする。`cropLossPct` は `requiredOverscanScale` の増加に対し厳密単調増加すること。

### S3: 画質・安全余白監査（`pass` / `warn` / `fail`）の確定閾値

1. **`fail`（いずれか該当で即 `fail`、警告一覧の先頭へ並べる）**:
   - ハレーション赤被り過多: `halationCoveragePct > 55`
   - ゲートウィーブ必要オーバースキャン超過: `requiredOverscanScale > 1.08`
   - フレア白飛び破綻: `flareClipRiskPct > 70`
   - 銀塩粒状過密破綻: `grainPeakDensity > 1.8`
2. **`warn`（非 `fail` 時）**:
   - ハレーション注意域: `30 < halationCoveragePct <= 55`
   - ゲートウィーブ注意域: `1.04 < requiredOverscanScale <= 1.08`
   - フレア白飛び注意域: `35 < flareClipRiskPct <= 70`
   - 銀塩粒状注意域: `0.95 < grainPeakDensity <= 1.8`
3. **`pass`**: 上記のいずれにも該当しない健全な設定。境界値（`halationCoveragePct === 30 / 55`、`requiredOverscanScale === 1.04 / 1.08`、`flareClipRiskPct === 35 / 70`、`grainPeakDensity === 0.95 / 1.8`）は下位判定側に属する。`fail` と `warn` 要因が混在する場合は総合判定を `fail` とし、`issues` / `warnings` の先頭に `fail` 要因を並べる。入力または計算結果に非有限値が含まれる場合は fail-closed で `fail`（バリデーション時は拒否）とする。

### S4: リアルタイム SVG 2 種と 4 形式書き出し・サニタイズ

1. **リアルタイム SVG 2 種**:
   - **ハイライト空間応答図**: 赤色ガウシアンハロ（`halationWarmth` で深紅〜橙に色相変化）、アナモルフィック水平ストリーク（3 色調対応）、ゲートウィーブ安全余白フレームと必要拡大率表示。
   - **明暗階調（0〜100%）別 銀塩粒状感密度 $G(L)$ ＆ハレーション寄与プロファイル曲線図**: シャドウ／ミッド／ハイライト帯域と粒状密度・ハレーション寄与の 2 曲線。
2. **4 形式書き出し**（すべてにローカルシミュレーション注記を含める）:
   - **JSON フィルム演出パック**: `format` / `version` / `simulationNotice` / `scopeKey` / `config`。別クリップ（別 `scopeKey`）で書き出した JSON を読み込む場合は、検証済みの `config` のみを現在スコープへ適用し、現在スコープの `scopeKey` は上書きしない。
   - **CSV 光学・ウィーブ計測表**: 単一先頭 `\uFEFF`、RFC-4180 クオート（`"`→`""`・`,`/`"`/`\r`/`\n` を含むセルを二重引用符で囲む）、ローカルパス先除去→数式防御（`0x0020` / `0x2060` 等の不可視先頭文字はスキップし、`\t` / `\r` / `\n` は非スキップで `'` ガード、`str[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(str)` のみ純負数免除）、単一パス `/gi` ローカルパス除去（`https?://[^\s"'<>]+` を先行キャプチャ群で保護し `[A-Za-z]:[\\/]` の `https://` 誤一致を防ぎつつ、`file://[^\s"'<>]*`・`/Users/`・`/home/`・`[A-Za-z]:[\\/]` を除去して `v1.0`・`1/2` を保持）、非有限値 `"—"`。
   - **Markdown フィルム撮影処理仕様書**: ローカルパス先除去→HTML 参照復号（`amp` / `colon` / `tab` / `newline` / `nbsp`・数値参照・サロゲート参照・二重参照・C0-C1 参照）＋不可視除去（`0x2060..0x2069` 含む）を最大 8 回反復。タブ・改行挟み込みを含む危険スキーム（`javascript:` / `data:` / `vbscript:` / `file:`）および未収束は fail-closed 遮断。コードフェンス無害化・`<`/`>` エスケープ・非有限値 `"—"`。
   - **SVG**: テーマ別 HEX 解決済み色のみ使用（`var(--` / `url(` / `<clipPath` / `<script` / `on*=` ゼロ）、XML 5 文字エスケープ、制御文字・孤立サロゲート除去、`DOMParser` で `parsererror` ゼロ。
3. **ダウンロード安全性**: `blob:` URL 3 点検証（文字列かつ `startsWith("blob:")`・空白なし・`new URL(url).protocol === "blob:"`）、`try/finally` で一時 `<a>` 撤去と URL 解放、不正 URL は `revokeObjectURL` を呼ばず、失敗時は成功通知を出さず既存アラートを上書きしない。

### S5: 数値入力エラー表示・キー両側ガード・確認モーダル・FileReader 世代管理

1. **入力エラーと `aria-invalid` / `aria-describedby`**: `useId()` で固有 ID を生成した単一エラー通知要素に対し、範囲外・非数値の確定時は当該入力欄のみ `aria-invalid="true"` と `aria-describedby={alertId}` を付与し、エラー非表示時・有効値確定・`onBlur` 復元・スコープ切替で両属性を解除してダングリング参照を防ぐ。
2. **確認モーダル・同一バッチ連打防止・LIFO Escape**:
   - リセット・読込適用・隔離解除・破損解除は確認モーダル（`fixed inset-0`）経由。
   - `WeakSet` で同一トークンの多重実行を抑止（閉鎖までロック保持）。
   - `registerModalEscapeHandler` による LIFO 登録のみを使い、`window.addEventListener("keydown")` はゼロ。
3. **ボタン＆`<select>` 両側ガード**: IME 変換中・`repeat`・修飾キー併用は非遮断とし、`preventDefault()` を呼ばずに `blockedKeyTargetRef`＋`consumeBlockedKeyClick`（`=== ev.currentTarget` 一致確認）で無効／ロック時の誤発火を抑止し、`keyup` / `blur` / `pointerdown` / スコープ切替 / アンマウント / `disabled` 遷移で確実に解除する。
4. **`FileReader` 世代管理**: `abortActiveReader()` の前に選択済み `file` を先行退避（`selectedFile`）し、`abort()` が例外を投げても安全に捕捉する。リーダー単位 `WeakSet<FileReader>` で自己中断を識別し `onabort` / `onerror` の双方で確認する。0 B / 1 MiB 超過早期拒否より前に前回リーダーを中断し、`projectId` / `scopeKey` 同期照合・保護遷移中断・`onload` 再検査を行う。
5. **単一排他ライブ通知**: 本スタジオ内は単一 `role="alert"`（エラー・保護状態優先）または `role="status"`（成功・案内）の排他描画。

### S6: 厳格 JSON スキャナ・サニタイズ

1. 非再帰 O(N) 状態機械で極深入力でもスタックオーバーフローしない。
2. UTF-8 `1 MiB`（`1,048,576 B`）上限を BOM 除去**前**に検査。単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・生／エスケープ `\uFEFF` 内部・0 バイト・非文字列を拒否。
3. 深さ `16`（葉あり受理 / `17` 拒否、未閉鎖深さ超過即拒否）、ノード `10,000`（`10,000` 受理 / `10,001` 拒否）、末尾ゴミ拒否。
4. キー短縮エスケープ 5 種（`\b`/`\f`/`\n`/`\r`/`\t`）拒否、値 `\b`/`\f` 拒否（値の `\n`/`\r`/`\t` は復号許可）、制御文字・孤立サロゲート（生＆`\uXXXX`）・重複復号キー・汚染キー 6 種（`__proto__`/`constructor`/`prototype`/`toString`/`valueOf`/`hasOwnProperty`、`\uXXXX` 含む）・`__quarantined`（エスケープ含む）・非有限値（`1e309` 等）・必須キー欠落・未知キー・範囲外数値をすべて拒否。

### S7: `projectId` 可逆分離永続化・隔離・4 MiB/100,000 ノード検査・完全 3 点ロールバック

1. `projectId` / `scopeKey` は `encodeURIComponent` ＋接頭辞（`p=` / `k=` / `t=` / `c=`）で可逆タグ分離し、未指定時は `"__default__"`。
2. `localStorage` 未提供・`SecurityError`・SSR 時は `hydrated = true` に誤遷移せず安全保護。読込時は `hydrateFromStorage` で隔離キーも非破壊復元し、解除時にクリアしてリロード往復で維持される。
3. 書込前に合算 `4 MiB`（`4,194,304 B` UTF-8）および `100,000` ノード・深さ `16` を検査。
4. エントリ配列形式で保存し、汚染キー 6 種と同名のスコープ ID も文字列値として安全に往復する。重複・必須キー欠落・未知エンベロープキー・不正隔離要素はトップレベル破損として全スコープ保護ロックする。
5. 全書込経路（保存・読込・Undo/Redo・リセット・隔離解除・`clearTopLevelCorruption()` のサイレントリードバック不一致含む）で例外／不一致時にメモリ・履歴・ストレージ・`lastError = prevLastError` 無条件復元・`corruptedRawCache = prevCorruptedRaw`（不在キーは `removeItem`）の完全 3 点ロールバックを実行する。

## 5. 外部観測条件（完了基準）

1. タイムラインの「色調 → フィルムルック・ハレーション」末尾から検証スタジオを展開し、4 種規格・6 種見本・ハレーション・アナモルフィックフレア・明暗別粒状感・ゲートウィーブの操作に連動して 2 種 SVG と合否判定が即時更新されること。
2. S1〜S7 の定量テスト（React 19 `createRoot` + `<StrictMode>` + `act` 含む）および既存フィルムルック系テストが全通過し、`tsc --noEmit`・`biome check`・`arch-check.py`・`npm run build` がすべて成功すること。
3. 実 Chrome のデスクトップ（`1920x1080`）・ノート PC（`1280x800`）・スマホ（`390x844`）およびダーク／ライト両テーマで `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を満たすこと。
