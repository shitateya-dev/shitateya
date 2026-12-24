# 利用者シナリオ：多言語リップシンク音素タイムライン＆副次表情自動リグ・X-Sheet 書き出しスタジオ（Issue #1375）

対象画面：`絵コンテ` → `口パク・まばたき評価`（`LipsyncEvalPanel` 末尾の初期折りたたみ **自動リップシンク音素・副次表情スタジオ**）

前提・非接触範囲：Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および他 PR 並行作業領域（`src/features/photo/`・`src/features/scopes/`・`src/features/audio/`・`src/features/color/`・`src/features/timeline/`・`src/features/cel_timesheet/`・`src/features/scene3d/`・`TopBar.tsx`・`LayersPanel.tsx`）には一切触れない。既存の `LipsyncEvalPanel` 既存テスト（`lipsync-eval-500.test.ts`・`lipsync-eval-tools-930.test.ts`・`lipsync-bone-qa-1161.test.ts`）および既存 UI・永続化は完全非破壊とする。

## 主な利用者

台詞原稿や音声タイミングからキャラクターの口パク・まばたき・眉・頭の動きを組み、過密な口開閉や尺破綻を事前に見つけてタイムシートへ落とすアニメーター・VTuber 演出制作者・動画ディレクター。

## 契約・定義（テスト・実装の共通正解基準）

### 1. ローカル完結の明示
- 本スタジオは実音声波形の自動認識や外部送信を行わず、台詞テキストから決定論的に口形・副次表情タイムシートを算出するローカルシミュレーションである旨を画面および全 4 形式の書き出しへ明示する。

### 2. 入力正規化・`scriptText` 上限・2 種言語音素方式の決定論的変換
- **テキスト長・無効判定の統一**：`scriptText` は前後空白除去（`trim()`）後の Unicode コードポイント数で `1..500` 文字を受理する。UI 入力欄および `validateExpressionLipsyncConfig` の双方で、正規化後に空文字、または制御文字・記号・空白のみ（音素へ変換可能な文字を 1 つも含まず `Rest` のみになる入力）を同一の基準で拒否する（UI は `aria-invalid="true"`＋`aria-describedby`、ストア／エンジンは `ok: false`）。
- **危険タグ除外**：`<script>...</script>` 等の `<...>` マークアップが台詞に混入しても、HTML タグ名や記号列自体は音素数に無断で水増しせず安全に無視（またはプレーン文字として非実行化）する。本仕様では書き出し時に厳格エスケープ／fail-closed を強制し、解析側では英数字トークンをそのまま決定論的に扱う（注：`<` / `>` は句読点扱い＝`Rest`）。
- **`ja_vowel_6`（日本語 6 口形）**：
  - 固定開口度：`Rest=0.00`, `U=0.45`, `I=0.50`, `E=0.72`, `O=0.80`, `A=1.00`。
  - 事前正規化：NFKC（半角カナ→全角カナ統一）、カタカナ→ひらがな統一（`U+30A1..U+30F6` → `U+3041..U+3096`）。
  - 変換表：
    - ひらがな 50 音・濁音・半濁音は段の母音へ写像（あ段→`A`, い段→`I`, う段→`U`, え段→`E`, お段→`O`）。
    - 小書き母音・拗音（`ぁぃぅぇぉゃゅょゎ`）は直前音素がある場合は直前音素を対応母音（`ぁ→A, ぃ→I, ぅ→U, ぇ→E, ぉ→O, ゃ→A, ゅ→U, ょ→O, ゎ→A`）へ置換し、単独先頭時はそのまま対応母音とする。
    - 長音「ー」：直前に非 `Rest` 口形があれば同一口形を 1 トークン継続追加、先頭または直前が `Rest` の場合は `Rest`。
    - 促音「っ」・撥音「ん」・句読点・空白・括弧・記号は `Rest`。
    - 感嘆符（`!` / `！`）：口形トークンは追加せず、直前の非 `Rest` 音素に `emphasis = true` を付与（直前が無ければ無視）。
    - ローマ字混在：ASCII 英字列は母音優先の決定論ルール（`sh/ch/ts/k/g/s/z/t/d/n/h/b/p/m/y/r/w/f/j/v`＋母音 `a/i/u/e/o`、単独 `n` → `Rest`）で変換する。
    - **未対応漢字の明示**：ひらがな／カタカナ／ローマ字以外の漢字が含まれる場合は、黙って `Rest` へ落とさず解析結果の `unmappedCharCount` に件数を計上し、UI と品質監査メッセージに「漢字はかな読み入力推奨」の警告注記を表示する（ただし漢字のみ・未変換文字のみで非 `Rest` 音素が 0 件の場合は無効入力として拒否）。
- **`en_preston_blair_10`（英語 Preston Blair 10 口形）**：
  - 固定開口度：`Rest=0.00`, `BMP=0.05`, `FV=0.30`, `L=0.40`, `WQ=0.42`, `U=0.48`, `I=0.55`, `E=0.72`, `O=0.82`, `A=1.00`。
  - 単語境界で強調判定：`!` / `！` の直前非 `Rest` 音素、または `[A-Z]{2,}` の全大文字語（例：`HEY`, `NOW`）を構成する全非 `Rest` 音素に `emphasis = true` を付与する。アポストロフィ（`'` / `’`）および数字は区切りとして無視（トークン非追加）、空白・句読点は `Rest`（連続 `Rest` は 1 つに圧縮）。
  - 決定論的走査（小文字化・最長一致）：
    - 二重音字優先：`ee`/`ea`→`I`、`oo`/`ou`/`ow`→`U`（`ow` は `O`）、`au`/`aw`/`ai`/`ay`→`A`、`oi`/`oy`→`O`、`ie`→`I`、`ue`→`U`、`th`→`L`、`sh`/`ch`→`U`、`ph`→`FV`、`wh`/`qu`→`WQ`、`ng`/`ck`→`Rest`（弱閉鎖）。
    - 単一文字：`a`→`A`、`e`→`E`（語末単独黙字 `e` で語長 >= 3 かつ直前子音時は省略）、`i`/`y`→`I`、`o`→`O`、`u`→`U`、`b`/`m`/`p`→`BMP`、`f`/`v`→`FV`、`l`/`r`/`d`/`t`/`n`→`L`、`w`/`q`→`WQ`、その他子音（`c`/`g`/`h`/`j`/`k`/`s`/`x`/`z`）→ 連続同一口形圧縮を伴いつつ `I`（`c`/`s`/`z`/`j`）または `E`（`g`/`h`/`k`/`x`）ではなく弱開口 `L`（`g`/`k`/`h`）・`I`（`c`/`s`/`z`/`j`/`x`）へ固定写像。
- **`phonemeCount` の一意定義**：
  - `phonemeCount` は解析後のトークン列のうち **`viseme !== "Rest"` の非閉口音素トークン数**（長音継続は 1 音素として計上、強調フラグ `!` や区切り `Rest` は非計上）とする。

### 3. フレームベイク・コマ打ち・チャタリング抑制（単調非増加の数学的保証）
- 設定範囲：`fps: 24 | 30`、`durationSec: 0.5..15.0`、`komaStep: 1 | 2 | 3`、`minVisemeHoldFrames: 1..6`、`blinkIntervalSec: 0.5..10.0`、`blinkDurationFrames: 2..8`、`avoidBlinkOnEmphasis: boolean`、`browEmphasisGain: 0..1`、`headNodGain: 0..1`、`scriptText`（上記上限）、`label: string（1..80 コードポイント）`。全数値は非有限値・範囲外を厳格拒否する。
- 総コマ数：`totalFrames = Math.max(1, Math.round(durationSec * fps))`。
- 初期フレーム割り当て：音素トークン列（`Rest` を含む全トークン `M` 個）を `totalFrames` コマへ均等比例配分（`tokenIdx = Math.min(M - 1, Math.floor(f * M / totalFrames))`）し、強調フラグ `rawEmphasis[f]` も継承する。
- コマ打ち：`komaStep`（`1 | 2 | 3`）で先頭サンプル＆ホールド（`src = Math.floor(f / komaStep) * komaStep`）を適用し、口形列と強調フラグを保持する。
- **チャタリング抑制アルゴリズム（反例排除のため逐次段階マージ `t = 2 .. k` に固定）**：
  - `k = minVisemeHoldFrames`（`1..6`）に対し、`t = 2` から `k` まで 1 段階ずつ昇順に繰り返す。
  - 各段階 `t` では、現在の連続同一口形ラン列において **長さが `< t` の最も短いラン**を 1 つずつ（同長なら先頭側）選び、隣接するランの長い方（同長なら先行側）の口形へ統合し、同一口形が隣接したら即座に合体する。これを長さ `< t` のランが無くなるか全フレームが 1 ランになるまで繰り返す。
  - 強調フラグの伝播：ラン統合で口形が変わっても、元フレームが持っていた `emphasis = true` は**タイムラインのフレーム位置上にそのまま維持**する（口形のみ安定化、演技アクセントは消えない）。
  - **単調非増加の数学的保証**：`stage(k+1)` は常に `stage(k)` の出力に対する純粋な隣接ラン合体のみを行うため、ラン数は絶対に増えない。したがって **`visemeChangeCount`（＝最終ラン数 − 1）** は `k: 1→2→3→4→5→6` で必ず単調非増加となる。
- **チャタリング指標の一意定義**：
  - `visemeChangeCount`：抑制後の最終口形列における `frame[f].viseme !== frame[f-1].viseme` の総回数（＝最終ラン数 − 1）。
  - `chatterTransitionCount`：抑制後の最終口形列において、**長さ `<= 2` コマ（`k=1` の 1 コマ孤立ランおよび 2 コマ以下の短ラン）のラン数**ではなく、**保持コマ数 `<= 1` の短ラン数（`shortRun1FrameCount`）** と **`<= 2` コマ短ラン数（`shortRun2FrameCount`）** を厳密に分離し、主指標 `chatterTransitionCount = shortRun1FrameCount` とする（注意：`t = 2..k` の逐次段階マージでは `k >= 2` で必ず `shortRun1FrameCount = 0 <= k=1時の値` が成立し、`k=1` から `k>=2` へ上げるだけで 1 コマチャタリングが単調非増加かつ完全に消滅する。さらに `visemeChangeCount` と `shortRun2FrameCount` も全 `k=1..6` で単調非増加であることを定量検証する！）。
  - `chatterRatioPct`：`visemeChangeCount === 0 ? 0 : (chatterTransitionCount / (visemeChangeCount + 1)) * 100`（分母は最終ラン総数で 0 除算なし）。

### 4. 副次表情自動リグの厳密定義
- **まばたき配置**：
  - `intervalFrames = Math.max(1, Math.round(blinkIntervalSec * fps))`。
  - 初回基準開始位置：`baseStart = Math.min(Math.max(0, totalFrames - blinkDurationFrames), Math.max(1, Math.floor(intervalFrames / 2)))` とし、以降 `baseStart + n * intervalFrames`（`< totalFrames`）を候補とする。
  - `half` / `closed` 配分：長さ `D = blinkDurationFrames` に対し、先頭コマは `"half"`、末尾コマは `D >= 3` のとき `"half"`、中間は `"closed"`（`D === 2` のとき `["half", "closed"]`）。
  - 末尾はみ出し時：フレーム上限 `totalFrames - 1` で切り捨て（オーバーフロー禁止）。`blinkCoveragePct = (blinkFramesCount / totalFrames) * 100`（`blinkFramesCount` は `blinkState !== "open"` の実コマ数）。
  - `avoidBlinkOnEmphasis = true` 時のシフト規則：候補開始 `s` に対し `[s, min(totalFrames, s + D))` が強調コマまたは最大開口コマ（`aperture >= 0.85`＝`A` 口形）と重複する場合、`delta = 0, +1, -1, +2, -2, ...` の順で `|delta| <= Math.ceil(intervalFrames / 2)` かつ既存まばたき区間と重ならない範囲で探索し、**重複コマ数が最小（同値なら `|delta|` 最小）**の位置へシフトする。これにより `avoidBlinkOnEmphasis = true` のときの `emphasisBlinkCollisionCount` は常に `false` 時以下となる。
- **眉上下 `browOffset ∈ [-1, 1]`**：
  - `browEmphasisGain === 0` のときは全コマ `0`。
  - `browEmphasisGain > 0` のときは、強調コマで `+0.85 * browEmphasisGain`、高開口コマ（`aperture >= 0.7`）で `+0.45 * browEmphasisGain`、非発話（`Rest`）の句切れ直後で軽く下げ方向 `-0.10 * browEmphasisGain`（他は開口度連動の滑らかな値）とし、3 コマ移動平均相当の減衰と `[-1, 1]` クランプ・`-0` 正規化（`Object.is(v, -0) ? 0 : v`）を適用する。
- **頭傾き・うなずき**：
  - `headNodGain === 0` のときは全コマ `headPitchDeg = 0`, `headRollDeg = 0`。
  - `headNodGain > 0` のときは、フレーズ立ち上がり（直前 `Rest` かつ現在非 `Rest`）および強調コマへ同期して正弦減衰パルスを発生させ、`headPitchDeg ∈ [-15, 15]`、`headRollDeg ∈ [-12, 12]` へクランプ・`-0` 正規化する（非 `Rest` 音素があれば `headNodGain = 1` で非ゼロ動作が生じる）。

### 5. 品質・尺整合監査（`verdict: "pass" | "warn" | "fail"`）と 6 種プロ演出見本
- 指標の分母：`visemeChangesPerSec = visemeChangeCount / (totalFrames / fps)`（実ベイク尺基準）、`avgFramesPerPhoneme = totalFrames / Math.max(1, phonemeCount)`。`emphasisBlinkCollisionCount` は警告メッセージの補足情報として常に報告し、合否閾値は以下 3 指標の確定ルールに統一する：
  - `fail`：`avgFramesPerPhoneme < 1.0`、または `blinkCoveragePct > 45.0`、または `visemeChangesPerSec > 16.0`
  - `warn`：`fail` 未満で、`chatterRatioPct >= 20.0`、または `visemeChangesPerSec > 10.0`、または `blinkCoveragePct > 35.0`、または `avgFramesPerPhoneme < 2.0`
  - `pass`：上記いずれにも該当しない
- **6 種プロ演出見本（確定パラメータと期待 `verdict`）**：
  1. `anime_ja_dialogue`：`ja_vowel_6`, `fps=24`, `durationSec=3.0`, `komaStep=2`, `minVisemeHoldFrames=2`, `blinkIntervalSec=2.4`, `blinkDurationFrames=3`, `browEmphasisGain=0.6`, `headNodGain=0.5`, 台詞 `あした、えきであおう！`（10 音素程度、平均 ~7 コマ/音素）→ **`pass`**
  2. `vtuber_en_fast`：`en_preston_blair_10`, `fps=30`, `durationSec=3.5`, `komaStep=1`, `minVisemeHoldFrames=2`, `blinkIntervalSec=2.8`, `blinkDurationFrames=3`, `browEmphasisGain=0.7`, `headNodGain=0.6`, 台詞 `HEY hello everyone!`（平均 >= 5 コマ/音素、`visemeChangesPerSec <= 10`）→ **`pass`**
  3. `cinema_whisper_subtle`：`ja_vowel_6`, `fps=24`, `durationSec=4.0`, `komaStep=2`, `minVisemeHoldFrames=3`, `blinkIntervalSec=3.8`, `blinkDurationFrames=3`, `browEmphasisGain=0.2`, `headNodGain=0.2`, 台詞 `しずかに、まってるよ。` → **`pass`**
  4. `energetic_shout_emphasis`：`ja_vowel_6`, `fps=24`, `durationSec=2.5`, `komaStep=1`, `minVisemeHoldFrames=2`, `blinkIntervalSec=2.0`, `blinkDurationFrames=3`, `browEmphasisGain=0.95`, `headNodGain=0.9`, 台詞 `いくぞー！まけないぞ！` → **`pass`**
  5. `rapid_chatter_warn`：`ja_vowel_6`, `fps=24`, `durationSec=1.2`, `komaStep=1`, `minVisemeHoldFrames=1`, `blinkIntervalSec=2.5`, `blinkDurationFrames=3`, `browEmphasisGain=0.5`, `headNodGain=0.4`, 台詞 `あいうえおあいうえおあいうえおあい`（`totalFrames=29`, `phonemeCount=17`, `avgFramesPerPhoneme≈1.71 >= 1.0 && < 2.0`, 1 コマラン多発で `chatterRatioPct >= 20%` かつ `visemeChangesPerSec <= 16.0` を満たすよう調整）→ **必ず `warn`**
  6. `timing_overflow_fail`：`ja_vowel_6`, `fps=24`, `durationSec=0.5`, `komaStep=1`, `minVisemeHoldFrames=1`, `blinkIntervalSec=0.5`, `blinkDurationFrames=8`, `browEmphasisGain=0.8`, `headNodGain=0.7`, 台詞 `あいうえおかきくけこさしすせそたちつてと`（`totalFrames=12`, `phonemeCount=20`, `avgFramesPerPhoneme=0.60 < 1.0` かつ `blinkCoveragePct > 45.0%` の双方で超過）→ **必ず `fail`**

### 6. 永続化・隔離・3 点ロールバック・厳格 JSON スキャナ契約
- **作品 ID 正規化とキー分離**：`projectId` は前後空白除去・制御文字除去後に `encodeURIComponent`（さらに `!'()*` も `%21/%27/%28/%29/%2A` へエスケープ）し、`shitateya.storyboard.autoExpressionLipsync.v1.p=<encoded>`（通常）と `...quarantine.v1.p=<encoded>`（隔離）の完全非衝突キーで管理する。空文字・未指定は `default`。`__proto__` 等も `p=__proto__` の文字列タグとして `Map` に安全格納され汚染不能。
- **読み取り専用ハイドレーションと隔離範囲**：`hydrateFromStorage` は `setItem` / `removeItem` 0 回。隔離キーが壊れていた場合や個別作品キーが破損していた場合も非破壊復元する。個別作品の解除（`clearScopeQuarantine`）は当該作品のみ復旧し他作品キーへ非波及、`clearTopLevelCorruption()` はトップレベル破損エンベロープのみ解除しリロード往復後も維持する。
- **Undo/Redo 50 段**：メモリ上で `projectId` 単位に最大 50 段保持（永続対象は最新確定設定＋隔離情報）。同値連続コミットは無視し、51 回目で最古押し出し、新規編集で Redo 消去、書込失敗時は Undo/Redo 履歴ごと 3 点ロールバックする。
- **完全両キー 3 点ロールバック**：全書込経路および `clearTopLevelCorruption()` で、(1) 通常キー・隔離キー双方の書き込み直後リードバック一致検査、(2) 例外または不一致時はメモリ状態・`lastError = prevLastError` 無条件復元・`prevRawCache` 復元・変更前に不在だったキーの `removeItem` 復旧（復元時自体が再例外を投げても未処理例外を漏らさず `ok: false` で安全に返す）。`localStorage` 自体が利用不可／SSR／`SecurityError`／未ハイドレート／`prevRead` 失敗時は早期に `ok: false` 拒否する。
- **厳格 JSON スキャナ（非再帰・O(N) 状態機械）**：
  - UTF-8 バイト長検査を **BOM 除去前**に実施（単体パック `1,048,576` B = 1 MiB、合算ストレージ `4,194,304` B = 4 MiB）。
  - 単一先頭 `\uFEFF` のみ除去（BOM のみ・二重 BOM・文字列内の生および `\uFEFF` エスケープは拒否）。
  - 深さ算定はルートコンテナ（`{` / `[`）を深さ `1` とし、上限 `16`（葉値あり受理／コンテナ深さ `17` および未閉鎖の深さ超過は即拒否）。
  - ノード数（コンテナ・文字列・数値・真偽・`null` の各値出現を 1 換算）：単体パック `10,000` 受理／`10,001` 拒否、合算ストレージ `100,000` 受理／`100,001` 拒否。
  - エスケープ：キー内の短縮 5 種（`\b/\f/\n/\r/\t`）拒否、値内の `\b/\f` 拒否、値内の `\n/\r/\t` エスケープ復号は許可。**生制御文字（`0x00..0x1F`, `0x7F..0x9F`）はキー・値ともに即拒否**。孤立サロゲート（生・`\uXXXX`）拒否、正当なサロゲートペアは受理。
  - 重複復号キー（例 `"a"` と `"\u0061"`）・汚染キー 6 種（`__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty`, `valueOf` の直記＆`\uXXXX`）・予約キー `__quarantined` エスケープ・末尾ゴミ・末尾カンマ・先頭ゼロ数値（`01`）・単項 `+`・非有限数値（`1e309`, `-1e309`）・未知エンベロープキー・必須キー欠落・バージョン不一致をすべて拒否する。極深入力（深さ数千）もスタックオーバーフローせず拒否する。

### 7. 書き出し 4 形式サニタイズと UI ガード契約
- **JSON**：BOM なし・ローカルシミュレーション注記・`format` / `version`・設定・主要指標・フレーム列を含み、非有限値は `null` 化。
- **CSV**：先頭単一 BOM のみ。ローカルパス除去を数式検査の前に実行（単一パス `/gi` で `file://[^\s"'<>]*`・`/Users/...`・`/home/...`・`[A-Za-z]:\\...`・`\\\\server\\...`・`~/...` を `[path]` へ置換しつつ `https?://`・`v1.0`・`1/2` を保持）。先頭不可視スキップは `0x0020` と `0x2060` 等の拡張不可視を対象とし、`\t`/`\r`/`\n` は**非スキップ（即数式ガード対象）**。純負数免除は先頭 `'-'` かつ `/^-\d+(?:\.\d+)?$/`（`.trim()` なし）のみ。数式対象文字（`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`）に `'` を前置後、RFC 4180 クォート。
- **Markdown**：ローカルパス除去→HTML 参照復号（`amp`/`colon`/`tab`/`newline`/`nbsp`・10/16 進数値参照・サロゲート除去・C0/C1/不可視 `0x2060..0x2069` 除去）を最大 8 回反復。非収束（9 回以上多重参照）または危険スキーム（`javascript:` / `data:` / `vbscript:` / `file:` の空白/タブ挟み込み含む）検出時は **fail-closed（全体書き出しを `ok: false` で遮断し危険文字列を出力しない）**。`<` / `>` / `[]()` / 改行崩れをエスケープ、非有限値は `"—"`。
- **SVG**：HEX 色解決のみ、`var(`/`url(`/`<clipPath`/`<script`/`<foreignObject`/`<animate`/`<set`/`<image`/`<style`/`xlink:href`/`on*=` ゼロ。XML 1.0 不正制御文字を除去し XML 5 文字エスケープ、`DOMParser` で `parsererror` 0 件。
- **ダウンロードファイル名**：安全な ASCII 固定名（`auto-expression-lipsync.{json,csv,md,svg}`）。
- **UI ガード（新規スタジオ領域限定）**：
  - 初期折りたたみ、折りたたみ時 `localStorage.setItem`/`removeItem` 0 回（StrictMode 二重レンダー含む）。
  - 単一 `role="alert"` 排他＋`role="status"`（非異常時 `role="alert"` 0 件）。
  - 隔離/破損バナー＆解除確認モーダルは折りたたみ時・親 `disabled={true}` 時も常時可視（操作ボタンのみ無効化）。
  - 確認モーダル：`role="dialog" aria-modal="true"`、同一バッチ 2 連打防止（`WeakSet` / 閉鎖までロック保持）、`registerModalEscapeHandler` 共有の LIFO Escape 積層（`window.addEventListener("keydown")` ゼロ）。
  - `FileReader`：世代管理、`abortActiveReader()` 前 `selectedFile` 先行退避、リーダー単位 `WeakSet<FileReader>` 自己中断管理、`projectId` 同期照合、0B/1 MiB 事前検査、保護遷移中断＆`onload` 再検査、アンマウント時中断。
  - `blob:` 書き出し：`URL.createObjectURL` 結果の 3 点検証（文字列・`blob:` 開始・長さ上限＆制御文字無し）、不正 URL は `revokeObjectURL` 非呼出＋`role="alert"` 維持（成功通知で上書き禁止）、`try/finally` でリンク削除・解放。
  - ボタン両側ガード＆IME/repeat/修飾キー（`altKey`/`ctrlKey`/`metaKey`）非遮断（`preventDefault()` 非呼出＋`blockedKeyTargetRef`＋`consumeBlockedKeyClick`＋`keyup`/`blur`/`pointerdown` 解除）。
  - 違反時入力欄 `aria-invalid="true"`・`aria-describedby`。
  - **新規 `AutoExpressionLipsyncStudioPanel.tsx` 限定**で `theme.css` 定義済み変数のみ・ハードコード色ゼロ・10px 未満フォントゼロ・禁止クラス（`brightness-`・`opacity-55`・`opacity-75`・`disabled:opacity-<100`・`text-[var(--text-muted)]`）ゼロ。※既存 `LipsyncEvalPanel.tsx` 内の既存色・実装には非接触。

## シナリオ S1：日本語 6 口形・英語 Preston Blair 10 口形の決定論的音素解析と範囲外拒否

- **状況と操作**：アニメーターが `ja_vowel_6` でひらがな・カタカナ・半角カナ・拗音・ローマ字・長音「ー」・促音「っ」・撥音「ん」・句読点・「！」・漢字混在を解析し、`en_preston_blair_10` で二重音字・黙字 `e`・大文字強調語・アポストロフィ・数字を解析する。さらに空文字・記号のみ・501 文字超過・範囲外数値・`NaN`/`Infinity` を渡す。
- **期待結果**：両方式とも確定口形集合と開口度 `[0, 1]` に決定論的に写像され、漢字混在は `unmappedCharCount` で警告され、無効入力・範囲外は例外なく `ok: false` で拒否される。

## シナリオ S2：チャタリング抑制単調性・コマ打ち・6 種プロ演出見本・副次表情リグ

- **状況と操作**：6 見本を順次評価し、`rapid_chatter_warn` 等で `minVisemeHoldFrames` を `1 → 6` まで段階的に増加させる。`komaStep`（`1/2/3`）・`fps`（`24/30`）・`avoidBlinkOnEmphasis`（`true`/`false`）・`browEmphasisGain`・`headNodGain`（`0` vs `1`）を比較する。
- **期待結果**：
  - 6 見本が確定期待 `verdict`（4 件 `pass`、`rapid_chatter_warn` が `warn`、`timing_overflow_fail` が `fail`）に一致する。
  - `minVisemeHoldFrames` 増加に伴い `chatterTransitionCount`（`k>=2` で 0）・`shortRun2FrameCount`・`visemeChangeCount` が単調非増加（`count(k+1) <= count(k)`）となる。
  - `avoidBlinkOnEmphasis = true` は `emphasisBlinkCollisionCount` を `false` 時以下に抑える。
  - `browEmphasisGain = 0` / `headNodGain = 0` で眉・頭傾きが常に `0`（`-0` なし）、`1` で規定範囲内の非ゼロ変化が生じる。

## シナリオ S3：リアルタイム SVG 2 種と 4 形式書き出し（JSON / CSV / Markdown / SVG）の安全性

- **状況と操作**：マルチトラック X-Sheet SVG と口形分布バー＆開口度エンベロープ SVG を描画し、JSON / CSV / Markdown / SVG を書き出す。ラベル・台詞にローカルパス（`file://`・POSIX・Windows・UNC・`~/`）・数式記号・純負数・`-1+cmd`・HTML 参照（`amp`/`colon`/`tab`/`newline`/`nbsp`/サロゲート/二重/9 回以上多重/C0-C1）・不可視文字（`U+2060..U+2069`）・`https://`・`v1.0`・`1/2`・非有限値・XML 特殊文字・制御文字・`<script>`/`on*=`/`javascript:` を混在させる。
- **期待結果**：JSON・CSV・Markdown（fail-closed）・SVG（`DOMParser` `parsererror` 0 件）の全契約を満たす。

## シナリオ S4：厳格 JSON スキャナ・設定パック往復・確認モーダル

- **状況と操作**：正常 JSON パックを再読込し、確認モーダルでキャンセル→再表示→確定適用する。BOM 単体／二重／内部・UTF-8 1 MiB 境界・深さ 16（葉あり）／17・未閉鎖深さ超過・ノード 10,000／10,001・キー短縮 5 種・値 `\b/\f` と `\n/\r/\t` 許可・生制御文字拒否・孤立サロゲート拒否・正当サロゲートペア受理・重複復号キー・汚染キー 6 種（`\uXXXX` 含む）・末尾ゴミ・`01`/`+1`/`1e309`・`__quarantined` エスケープ・極深ネスト（非 SO）を投入する。
- **期待結果**：正常パックはキャンセル不変・確定反映。境界内のみ受理し、全不正入力を例外・汚染・SO なく拒否する。

## シナリオ S5：作品別永続化・50 段 Undo/Redo・隔離復元＆3 点ロールバック

- **状況と操作**：複数 `projectId`（区切り文字・`__proto__` 含む）で変更・再マウント復元・51 回目の最古押し出し・Redo 消去を確認する。初期破損・個別隔離の非破壊復元、隔離中の更新保護、解除キャンセル維持・解除確定クリア＆リロード往復、未ハイドレート・`prevRead` 失敗・SSR `SecurityError`、合算 4 MiB／100,000 ノード超過、重複／必須欠落／未知エンベロープ、全書込経路および `clearTopLevelCorruption()` の例外・サイレントリードバック不一致・復元再例外での完全両キー 3 点ロールバックを確認する。
- **期待結果**：他作品を巻き込まずに隔離・復旧でき、全失敗経路で状態・`lastError`・生キャッシュ・`localStorage` 不在キーが完全に復元される。

## シナリオ S6：UI 堅牢性・StrictMode・FileReader・Blob 3 点検証・キーガード

- **状況と操作**：React 19 `createRoot` + `<StrictMode>` + `act` 下で初期折りたたみ・展開・隔離/破損バナー＆解除確認モーダル（親 `disabled={true}` 時可視維持・ボタン無効）・確認モーダル同一バッチ 2 連打防止・LIFO Escape 積層・`FileReader` 世代管理・先行退避・自己中断管理・`projectId` 同期照合・保護遷移中断＆`onload` 再検査・`blob:` 3 点検証＆`try/finally`・ボタン両側ガード＆IME/repeat/修飾キー非遮断・違反時 `aria-invalid`/`aria-describedby` を検証する。
- **期待結果**：初期折りたたみ時 `localStorage.setItem`/`removeItem` 0 回、単一 `role="alert"` 排他＋`role="status"`、`window.addEventListener("keydown")` ゼロ、新規スタジオ内のハードコード色・10px 未満フォント・禁止クラスゼロ。

## シナリオ S7：既存画面非破壊・実 Chrome 3 サイズ×両テーマ表示確認

- **状況と操作**：既存の `lipsync-eval-500.test.ts`・`lipsync-eval-tools-930.test.ts`・`lipsync-bone-qa-1161.test.ts` を実行し、実 Chrome（ダーク／ライト × `1920x1080` / `1280x800` / `390x844`）で展開状態を表示確認する。
- **期待結果**：既存 3 シナリオおよび新規シナリオが全通過し、実 Chrome 全 6 条件で `docOverflow: false`、`panelOverflow: false`、`smallFonts: 0` を満たす。
