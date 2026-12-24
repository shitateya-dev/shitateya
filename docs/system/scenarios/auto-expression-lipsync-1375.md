# 利用者シナリオ：多言語リップシンク音素タイムライン＆副次表情自動リグ・X-Sheet 書き出しスタジオ（Issue #1375）

対象画面：`絵コンテ` → `口パク・まばたき評価`（`LipsyncEvalPanel` 末尾の初期折りたたみ **自動リップシンク音素・副次表情スタジオ**）

前提・非接触範囲：Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および他 PR 並行作業領域（`src/features/photo/`・`src/features/scopes/`・`src/features/audio/`・`src/features/color/`・`src/features/timeline/`・`src/features/cel_timesheet/`・`src/features/scene3d/`・`TopBar.tsx`・`LayersPanel.tsx`）には一切触れない。既存の `LipsyncEvalPanel` 既存テスト（`lipsync-eval-500.test.ts`・`lipsync-eval-tools-930.test.ts`・`lipsync-bone-qa-1161.test.ts`）および既存 UI・永続化は完全非破壊とする。

## 主な利用者

台詞原稿や音声タイミングからキャラクターの口パク・まばたき・眉・頭の動きを組み、過密な口開閉や尺破綻を事前に見つけてタイムシートへ落とすアニメーター・VTuber 演出制作者・動画ディレクター。

## 契約・定義（テスト・実装の共通正解基準）

- **ローカル完結の明示**：
  - 本スタジオは実音声波形の自動認識や外部送信を行わず、台詞テキストから決定論的に口形・副次表情タイムシートを算出するローカルシミュレーションである旨を画面および全 4 形式の書き出しへ明示する。
- **2 種言語音素方式と決定論的口形マッピング**：
  - `ja_vowel_6`（日本語 6 口形）：ひらがな／カタカナ／ローマ字を `A` / `I` / `U` / `E` / `O` / `Rest` へ変換し、各口形に固定開口度（`aperture ∈ [0, 1]`：`Rest=0.00`, `U=0.45`, `I=0.50`, `E=0.72`, `O=0.80`, `A=1.00`）を割り当てる。長音「ー」は直前母音の継続、促音「っ」・撥音「ん」・句読点・空白は閉口（`Rest`）へ決定論的に割り当てる。感嘆符（`!` / `！`）は強調フラグとして直前音節を強調候補にマークする。
  - `en_preston_blair_10`（英語 Preston Blair 10 口形）：英語テキストを `A` / `E` / `I` / `O` / `U` / `BMP` / `FV` / `L` / `WQ` / `Rest` へ決定論的に変換し、開口度（`Rest=0.00`, `BMP=0.05`, `FV=0.30`, `L=0.40`, `WQ=0.42`, `U=0.48`, `I=0.55`, `E=0.72`, `O=0.82`, `A=1.00`）を割り当てる。二重音字（`ee`, `oo`, `th`, `wh`, `qu`, `ph`, `sh`, `ch` 等）を優先走査し、感嘆符や連続大文字語（2 文字以上の ASCII 大文字単語）を強調候補とする。
  - 無効文字・空テキストのみの場合は閉口 `Rest` のみで構成された安全なタイムシートへ落とさず、UI 入力欄では `aria-invalid="true"` で警告・拒否し、設定バリデーションでは空台詞を拒否する（長さ上限 `1..500` 文字）。
- **フレームベイク・コマ打ち・チャタリング抑制（`evaluateExpressionLipsync`）**：
  - 設定範囲：`fps: 24 | 30`、`durationSec: 0.5..15.0`、`komaStep: 1 | 2 | 3`、`minVisemeHoldFrames: 1..6`、`blinkIntervalSec: 0.5..10.0`、`blinkDurationFrames: 2..8`、`avoidBlinkOnEmphasis: boolean`、`browEmphasisGain: 0..1`、`headNodGain: 0..1`、`scriptText: string（1..500 文字）`、`label: string（1..80 文字）`。全数値は非有限値・範囲外を厳格拒否する。
  - 総コマ数：`totalFrames = Math.max(1, Math.round(durationSec * fps))`。
  - コマ打ち：解析で得た生フレーム口形列を `komaStep` コマ間隔でサンプル＆ホールドする。
  - チャタリング抑制（最小口形保持コマ数 `minVisemeHoldFrames`）：連続する同一口形のラン（区間）に分解し、長さが `minVisemeHoldFrames` 未満の短ランを**隣接する優位口形（長い方、同長なら先行側）へ反復マージ**して安定化する。さらに同値連続を束ねた後の口形変化回数 `visemeChangeCount` および保持コマ数 `<= 1`（または抑制前における 1 コマ孤立ラン）由来の `chatterTransitionCount` を計測する。
  - **単調性不変条件**：同一台詞・`fps`・`durationSec`・`komaStep` を固定し、`minVisemeHoldFrames` を `1 → 2 → 3 → 4 → 5 → 6` へ増やすとき、`chatterTransitionCount` および `visemeChangeCount` のいずれも**単調非増加（`count(k+1) <= count(k)`）**であることを数学的・定量的に保証する（短ランを隣接ランへ必ず統合し、統合によって新たな短ランが増えない確定規則とする）。
- **副次表情自動リグ**：
  - まばたき：周期 `intervalFrames = Math.max(1, Math.round(blinkIntervalSec * fps))` で配置し、各まばたきは `blinkDurationFrames` コマ継続（`half` / `closed`）。`avoidBlinkOnEmphasis = true` の場合、強調母音または最大開口度（`aperture >= 0.85`）のコマと重なる開始位置を最大 `+intervalFrames/2` 範囲で非強調コマへシフト（空きが無ければ最も開口度の低い近傍へ退避）し、強調コマでの目閉じ衝突件数を低減または `0` に抑える。
  - 眉上下 `browOffset ∈ [-1, 1]`：`browEmphasisGain` に連動し、強調フラグ（`!` / `！` / 連続大文字）と高開口度に比例して上昇・休止時に中立 `0` へ滑らかに減衰する。
  - 頭傾き・うなずき：`headNodGain` に連動し、フレーズ句切れ（`Rest` 前後の立ち上がり）と強調に同期して `headPitchDeg ∈ [-15, 15]`、`headRollDeg ∈ [-12, 12]` を決定論的に算出する。
- **品質・尺整合監査（`verdict: "pass" | "warn" | "fail"`）**：
  - 指標：`phonemeCount`、`avgFramesPerPhoneme = totalFrames / Math.max(1, phonemeCount)`、`visemeChangeCount`、`visemeChangesPerSec = visemeChangeCount / durationSec`、`chatterTransitionCount`（1 コマ保持ラン遷移数および 1 コマ孤立口形数ベース）、`chatterRatioPct`（全遷移に対する 1 コマチャタリング割合 %）、`blinkCoveragePct`（全コマに対する目閉じ／半目コマ割合 %）、`emphasisBlinkCollisionCount`（強調・高開口コマとまばたきの重複コマ数）。
  - 確定閾値：
    - `fail`：`avgFramesPerPhoneme < 1.0`（音素過密・尺破綻）、または `blinkCoveragePct > 45.0`、または `visemeChangesPerSec > 16.0`
    - `warn`：`fail` 未満で、`chatterRatioPct >= 20.0`、または `visemeChangesPerSec > 10.0`、または `blinkCoveragePct > 35.0`、または `avgFramesPerPhoneme < 2.0`
    - `pass`：上記いずれにも該当しない
- **6 種プロ演出見本（初期状態と確定期待値）**：
  1. `anime_ja_dialogue`：24fps・日本語 6 口形・2 コマ打ち・通常会話台詞 → `pass`
  2. `vtuber_en_fast`：30fps・英語 Preston Blair 10 口形・1 コマ打ち・早口挨拶台詞 → `pass`
  3. `cinema_whisper_subtle`：24fps・日本語・2 コマ打ち・ささやき短句＆低頻度まばたき＆控えめ眉頭 → `pass`
  4. `energetic_shout_emphasis`：24fps・日本語・1 コマ打ち・叫び強調（`!` / `！`）＆高い眉・頭連動 → `pass`
  5. `rapid_chatter_warn`：24fps・`minVisemeHoldFrames = 1`・`komaStep = 1`・短尺高切替（`chatterRatioPct >= 20%` または `visemeChangesPerSec > 10` かつ `fail` 未満）→ 必ず `warn`
  6. `timing_overflow_fail`：24fps・極短尺 `0.5s` に過多音素（`avgFramesPerPhoneme < 1.0`）＆まばたき過密 → 必ず `fail`
- **初期折りたたみ・隔離分離・`role="alert"` 契約**：
  - 初期状態で折りたたみ、StrictMode 二重レンダー下でも折りたたみ時の `localStorage.setItem` / `removeItem` 呼び出しを **0 回**とする。
  - 非異常・非隔離時は `role="alert"` 0 件、異常・隔離時はパネル内で単一 `role="alert"`（通常通知は `role="status"`）。
  - 隔離／破損バナーおよび解除確認モーダルは折りたたみ状態・親 `disabled={true}` 時も常時可視（ボタンのみ無効化）とする。
  - 確認モーダルの Escape 閉じは既存の `registerModalEscapeHandler` を共有し LIFO 積層で動作する（`window.addEventListener("keydown")` ゼロ）。
- **厳格永続化・サニタイズ契約**：
  - `projectId`（可逆タグ付き `encodeURIComponent`）ごとに分離した `localStorage` エントリ配列エンベロープで通常領域・隔離領域を分離保存する。
  - `hydrateFromStorage` は読み取り専用（`setItem` / `removeItem` 0 回）で隔離キーも非破壊復元し、解除確定時のみクリアしリロード往復後も維持する。SSR・未ハイドレート・`prevRead` 失敗時は早期拒否。
  - 全書込経路と `clearTopLevelCorruption()` でサイレントリードバック不一致を含む完全両キー 3 点ロールバック（状態・`lastError = prevLastError` 無条件復元・`prevRawCache` 復元・不在キー `removeItem`）。
  - `Map`・`Object.create(null)`・`Object.hasOwn` を使用し、汚染キー 6 種（`__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty`, `valueOf` の直記＆`\uXXXX`）を拒否。
  - 単体 JSON パック上限：**UTF-8 `1,048,576` B（1 MiB）**・**`10,000` ノード**・**深さ `16`（葉あり受理／`17` 拒否）**。合算ストレージ上限：**UTF-8 `4,194,304` B（4 MiB）**・**`100,000` ノード**・**深さ `16`**。
  - 単一先頭 BOM のみ除去（BOM 前バイト検査、BOM のみ・二重 BOM・生＆エスケープ内部 `\uFEFF` 拒否）、キー短縮エスケープ 5 種（`\b/\f/\n/\r/\t`）拒否、値短縮エスケープ `\b/\f` 拒否（値の `\n/\r/\t` は復号許可）、制御文字・孤立サロゲート・重複復号キー・末尾ゴミ・`__quarantined` エスケープ・`1e309` 拒否、極深入力の非スタックオーバーフロー。

## シナリオ S1：日本語 6 口形・英語 Preston Blair 10 口形の決定論的音素解析と範囲外拒否

- **状況と操作**：アニメーターが `ja_vowel_6` でひらがな・カタカナ・ローマ字・長音「ー」・促音「っ」・撥音「ん」・句読点・「！」を含む台詞を解析し、`en_preston_blair_10` で二重音字（`ee`/`oo`/`th`/`wh`/`qu`/`ph`）や大文字強調語を含む英語台詞を解析する。さらに空台詞・501 文字超過・範囲外数値・`NaN`/`Infinity` を渡す。
- **期待結果**：両方式とも定義された口形集合と開口度 `[0, 1]` に決定論的に写像され、長音継続・促音/撥音/句読点閉口・強調フラグが正しく出力される。不正入力は例外なく `ok: false` で拒否される。

## シナリオ S2：チャタリング抑制単調性・コマ打ち・6 種プロ演出見本・副次表情リグ

- **状況と操作**：6 見本を順次評価し、`rapid_chatter_warn` 等で `minVisemeHoldFrames` を `1 → 6` まで段階的に増加させる。`komaStep`（`1/2/3`）・`fps`（`24/30`）・`avoidBlinkOnEmphasis`（`true`/`false`）・`browEmphasisGain`・`headNodGain`（`0` vs `1`）を比較する。
- **期待結果**：
  - 6 見本がすべて期待 `verdict`（4 件 `pass`、`rapid_chatter_warn` が `warn`、`timing_overflow_fail` が `fail`）に一致する。
  - `minVisemeHoldFrames` 増加に伴い `chatterTransitionCount` と `visemeChangeCount` が単調非増加（`count(k+1) <= count(k)`）となる。
  - `avoidBlinkOnEmphasis = true` は強調・高開口コマとのまばたき重複件数を `false` 時以下に抑える（可能なら `0`）。
  - `browEmphasisGain = 0` / `headNodGain = 0` で眉・頭傾きが常に `0`、`> 0` で強調・句切れに連動して規定範囲内で変化する。

## シナリオ S3：リアルタイム SVG 2 種と 4 形式書き出し（JSON / CSV / Markdown / SVG）の安全性

- **状況と操作**：マルチトラック X-Sheet SVG（口形帯・まばたき・眉カーブ・頭傾きカーブ・チャタリング箇所マーカー）と口形分布バー＆開口度エンベロープ SVG を描画し、JSON / CSV / Markdown / SVG を書き出す。ラベル・台詞にローカルパス（`file://`・POSIX・Windows）・数式記号・純負数・HTML 参照（`amp`/`colon`/`tab`/`newline`/`nbsp`/サロゲート/二重/9 回以上多重/C0-C1）・不可視文字（`U+2060..U+2069`）・`https://`・`v1.0`・`1/2`・非有限値・XML 特殊文字・`<script>`/`on*=`/`javascript:` を混在させる。
- **期待結果**：
  - **JSON**：BOM なし・ローカルシミュレーション注記・全設定・主要指標・フレーム列を含み、非有限値は `null` 化。
  - **CSV**：先頭単一 BOM、パス先除去→数式検査（`0x0020`/`0x2060` スキップ・`\t`/`\r`/`\n` 非スキップ）、`.trim()` なしで純負数保持、単一パス `/gi` で `file://` を含むローカルパス除去かつ `https://`・`v1.0`・`1/2` 保持。
  - **Markdown**：パス先除去→HTML 参照復号＋不可視除去最大 8 回反復・非収束/危険スキームは fail-closed、`<` エスケープ、非有限値は `"—"`。
  - **SVG**：HEX 色解決、`var(`/`url(`/ `<clipPath`/`<script`/`on*=` ゼロ、XML 5 文字エスケープ、`DOMParser` 検査で `parsererror` 0 件。

## シナリオ S4：厳格 JSON スキャナ・設定パック往復・確認モーダル

- **状況と操作**：書き出した正常 JSON パックを再読込し、確認モーダルでキャンセル→再表示→確定適用する。さらに BOM 単体／二重／内部（生・エスケープ）・UTF-8 `1,048,576` B 境界・深さ `16`（葉あり）／`17`・未閉鎖深さ超過・ノード `10,000`／`10,001`・キー短縮 5 種・値 `\b/\f` と `\n/\r/\t` 許可・制御文字・孤立サロゲート・重複復号キー・汚染キー 6 種（`\uXXXX` 含む）・末尾ゴミ・極深ネスト（非 SO）・`__quarantined` エスケープ・`1e309` を投入する。
- **期待結果**：正常パックはキャンセル不変・確定反映。境界内のみ受理し、全不正入力を例外・汚染・SO なく拒否する。

## シナリオ S5：作品別永続化・50 段 Undo/Redo・隔離復元＆3 点ロールバック

- **状況と操作**：複数 `projectId`（区切り文字含む）で変更・再マウント復元・51 回目の最古押し出し・Redo 消去を確認する。初期破損・個別隔離の非破壊復元、隔離中の更新保護、解除キャンセル維持・解除確定クリア＆リロード往復、未ハイドレート・`prevRead` 失敗、合算 4 MiB／100,000 ノード超過、重複／必須欠落／未知エンベロープ、全書込経路および `clearTopLevelCorruption()` の例外・サイレントリードバック不一致での完全両キー 3 点ロールバックを確認する。
- **期待結果**：他作品を巻き込まずに隔離・復旧でき、全失敗経路で状態・`lastError`・生キャッシュ・`localStorage` 不在キーが完全に復元される。

## シナリオ S6：UI 堅牢性・StrictMode・FileReader・Blob 3 点検証・キーガード

- **状況と操作**：React 19 `createRoot` + `<StrictMode>` + `act` 下で初期折りたたみ・展開操作・隔離/破損バナー＆解除確認モーダル（親 `disabled={true}` 時可視維持・ボタン無効）・確認モーダル同一バッチ 2 連打防止・LIFO Escape 積層・`FileReader` 世代管理・`abortActiveReader()` 前退避・自己中断管理・`projectId` 同期照合・保護遷移中断＆`onload` 再検査・`blob:` 3 点検証＆`try/finally`・ボタン両側ガード＆IME/repeat/修飾キー非遮断・違反時 `aria-invalid`/`aria-describedby` を検証する。
- **期待結果**：初期折りたたみ時 `localStorage.setItem`/`removeItem` 0 回、単一 `role="alert"` 排他＋`role="status"`、`window.addEventListener("keydown")` ゼロ、ハードコード色・10px 未満フォント・禁止クラスゼロ。

## シナリオ S7：既存画面非破壊・実 Chrome 3 サイズ×両テーマ表示確認

- **状況と操作**：既存の `lipsync-eval-500.test.ts`・`lipsync-eval-tools-930.test.ts`・`lipsync-bone-qa-1161.test.ts` を実行し、実 Chrome（ダーク／ライト × `1920x1080` / `1280x800` / `390x844`）で展開状態を表示確認する。
- **期待結果**：既存 3 シナリオおよび新規シナリオが全通過し、実 Chrome 全 6 条件で `docOverflow: false`、`panelOverflow: false`、`smallFonts: 0` を満たす。
