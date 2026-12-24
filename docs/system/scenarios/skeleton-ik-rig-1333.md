# 利用者シナリオ: 2Dスケルトン逆運動学（IK）リギング・角度制限・FK/IK切替・ポーズ補間スタジオ（Issue #1333）

## 対象者・目的・背景

2Dアニメ制作者・立ち絵キャラクターリガー・モーショングラフィックス担当者が、ボーン変形パネル内から「2DスケルトンIKリギングスタジオ」を開き、手足の目標位置から関節角度を逆算しながら、関節角度リミット・ポール曲げ方向・FK/IKブレンド・伸縮ストレッチ・2ポーズ間補間・作品別永続化・4形式書き出し／安全読込・異常データ隔離復旧を画面内で安全に完結できることを保証する。

---

## 対象ファイル境界（ZERO-RUST）

- `docs/system/scenarios/skeleton-ik-rig-1333.md`（本シナリオ）
- `src/features/photo/skeletonIkRigEngine.ts`（純粋 2D 運動学ソルバ・SVG 生成・4 形式書き出し・厳格 JSON スキャナ／検証）
- `src/features/photo/skeletonIkRigStore.ts`（`projectId` 分離永続化・50 段 Undo/Redo・3 点ロールバック・汚染キー 6 種対応・スコープ単位隔離）
- `src/features/photo/SkeletonIkRigStudioPanel.tsx`（外側 `div`＋`<button aria-expanded>` 折りたたみ UI・隔離バナー常時可視・確認モーダル・`FileReader` 読込・`blob:` 書き出し）
- `src/features/photo/BoneDeformEvalPanel.tsx`（末尾への最小配線 2〜6 行のみ）
- `src/scenarios/skeleton-ik-rig-1333.test.ts`（実 DOM＋`createRoot`＋`StrictMode` 検証）

Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および他並行作業領域は一切変更しない。

---

## シナリオ 1: 初期折りたたみ状態でのゼロ書込・既存パネル非干渉・異常隔離の常時可視性

- **前提**: `BoneDeformEvalPanel` の末尾に `SkeletonIkRigStudioPanel` が初期折りたたみ状態で統合されている。
- **通常時の期待結果**:
  - 初期描画時および `projectId` の A→B 切替時（折りたたみ維持）、`localStorage.setItem` 呼び出し回数は **0 回**。
  - 外側コンテナは `<div data-testid="skeleton-ik-rig-panel">`＋`<button data-testid="skeleton-ik-rig-toggle" aria-expanded="false">` 構成であり、`<details>` に閉じ込めない。
  - 既存の `BoneDeformEvalPanel` の 4 テスト（`ux-v21-polish-630` / `photo-anim-panels-qa-815` / `bone-deform-eval-501` / `bone-deform-inline-presets-1145`）がすべて変更なしで通過する。
- **異常時の期待結果（折りたたみ状態・サイレント書込禁止）**:
  - 該当 `projectId` の保存データまたは保存領域全体が破損・隔離状態にある場合、初期マウント時および `projectId` 切替時でも `localStorage.setItem` は **0 回**（読取時のサイレント書込なし）。
  - 破損・隔離状態では**折りたたみ状態であっても** `<div role="alert">` 警告バナー、「隔離を解除して初期化」ボタン、および解除確認モーダルが実画面で可視かつ操作可能である。
  - 展開中に**本体専用確認モーダル（初期化／JSON取込）**を開いた状態で折りたたむと、本体専用確認モーダルは自動閉鎖され `hasActiveModalEscapeHandler() === false` へ戻る。
  - 展開中に**隔離解除確認モーダル**を開いた状態で折りたたむと、同モーダルは閉じずに可視性を維持し、`hasActiveModalEscapeHandler() === true` のまま Escape・キャンセル・確定で閉じられる。

## シナリオ 2: 6 種キャラクターリグ見本の切替と本物の 2 種 IK ソルバ

- **見本一覧（6 種）**:
  1. `character_arm_reach`: キャラクター腕リーチ（2-Bone 解析 IK・ひじ曲げ・角度制限）
  2. `grounded_leg_squat`: 接地脚しゃがみ（2-Bone・ポール反転）
  3. `tail_5joint_chain`: 5関節尻尾しなり（FABRIK 5 ボーン）
  4. `ribbon_wave_chain`: リボンの波打ち（FABRIK 6 ボーン・緩やか制限）
  5. `robot_arm_clamped`: ロボットアーム角度制限（厳格角度リミット）
  6. `elastic_stretch_punch`: ストレッチ弾性パンチ（到達距離超過時ストレッチ許可・`maxStretchRatio: 1.5`）
- **2-Bone 解析 IK（`two_bone_analytic`）**:
  - 先端 2 関節に対し厳密余弦定理（Law of Cosines）で関節角度を算出する。3 本以上チェーンで `two_bone_analytic` を選んだ場合、先端 2 ボーン以外の上位ボーンは FK 角度を維持し、その先端を 2-Bone 基点とする。
  - 到達圏内かつ角度制限内・非ロックの目標では `endEffectorErrorPx < 1e-4 px` を満たし、`effectiveStretchRatio === 1.0` となる。
  - `poleDirection`（`"cw"` / `"ccw"`）を切り替えると、同一 `(base, target)`・同一ボーン長のもとで基点→中間関節ベクトルと基点→目標ベクトルの符号付き外積の符号が反転し、両者とも到達誤差 `< 1e-4 px` を保つ。
  - 2-Bone 対象ボーンが `locked: true` の場合、そのボーンの FK 角度は厳密に維持され、残りの非ロック自由度で目標へ近づける（両方ロック時は両角度不変）。
  - 特異点（`target === root` の距離 0、内側限界 `|L1 - L2|`、外側限界 `L1 + L2`）で `NaN` / `±Infinity` を一切生じず、全ボーン長・有限座標を維持する。
  - 角度制限超過時は `[minAngleDeg, maxAngleDeg]` へクランプされ、`clampedJointCount` が実クランプ関節数と一致する。
  - 到達圏外では `allowStretch === false` なら総ボーン長で目標方向（`atan2` 角度一致）へ直線伸びし `effectiveStretchRatio === 1.0`、`allowStretch === true` なら `1.0 <= effectiveStretchRatio <= maxStretchRatio`（1.0〜2.0）で等比伸縮し、さらに遠い目標では `effectiveStretchRatio === maxStretchRatio` で頭打ちとなる。
- **多関節反復 IK（`fabrik_multi`）**:
  - 2〜8 ボーンに対し FABRIK（最大 `maxIterations: 1..60`・収束許容 `tolerancePx = 0.05`）を実行する。
  - 到達圏内かつ無理のない制約・非ロック条件では `endEffectorErrorPx <= tolerancePx` へ収束し、ルート座標 `(rootX, rootY)` は厳密固定（誤差 `< 1e-6 px`）、`iterationsUsed` は `1..maxIterations` の範囲に収まる。
  - 各反復でボーン長を保持し（ストレッチ有効時のみ `1.0 <= effectiveStretchRatio <= maxStretchRatio` で等比伸縮、到達圏内は `=== 1.0`）、全関節の親基準相対角度が `[minAngleDeg, maxAngleDeg]` 内に収まる。
  - `locked: true` のボーンは FK 角度を維持したまま後続ボーンが連動し、全ボーンロック時は全関節が FK 角度を保持する。
  - `clampedJointCount` は実際に制限境界へ張り付いた関節数と厳密一致する。

## シナリオ 3: FK/IK ブレンド・ポーズ補間・リアルタイム姿勢図と指標更新

- **FK/IK ブレンド（`fkIkBlendPct`: 0〜100）**:
  - `0%` では純 FK 姿勢（各ボーン `fkAngleDeg` 積分位置と誤差 `< 1e-6 px` で一致）。
  - `100%` では純 IK 姿勢（誤差 `< 1e-6 px` で一致）。
  - `50%` では最短弧角度補間（`-170°` と `+170°` の 50% 補間が `0°` 側ではなく `±180°` 側を通る wrap-around 安全補間）で中間姿勢を生成する。
  - `fkIkTipDeltaPx` は `hypot(fkTip.x - ikTip.x, fkTip.y - ikTip.y)` と一致し、`endEffectorErrorPx` は**ブレンド適用後の実表示先端と実効目標の距離**として定義・算出する（純 IK 到達検証は `fkIkBlendPct: 100` で行う）。
- **ポーズ補間（`poseMorphPct`: 0〜100, `easing`: `linear | ease_in_out | ease_out_back`）**:
  - 基準目標 `(targetX, targetY)` とポーズ B 目標 `(poseBTargetX, poseBTargetY)` を指定イージングで補間する。
  - `0%` で基準目標、`100%` でポーズ B 目標と一致し、中間点（例: `25%` / `50%` / `75%`）で `linear` と `ease_in_out` の出力差が非ゼロであり、`ease_out_back` では補間係数 `> 1.0` のオーバーシュートが発生する。
- **ボーン編集操作とバリデーション**:
  - 追加（上限 8 ボーン超過は拒否・既存不変）、削除（下限 2 ボーン未満は拒否・既存不変）、長さ（10〜200px）、FK 角度（-180〜180°）、最小／最大角度（`minAngleDeg > maxAngleDeg` は拒否・既存不変）、ロック切替、ラベル編集（制御文字・孤立サロゲート・空白のみは拒否・既存不変）を行うたびに姿勢図と指標が更新される。
- **リアルタイム SVG スケルトン姿勢図**:
  - FK ゴースト破線重ね比較トグル、関節角度制限セクター弧、ボーン骨形状、目標ターゲット十字、到達圏円を SVG で描画し、テーマ変数のみで配色する。
- **無効値防御**:
  - 数値欄への範囲外・非数値・空欄入力は即時無効エラー扱いとし、`onBlur` で無効入力由来の `role="alert"` を解除して直前の有効値へ復帰する。すべての算出値に `Number.isFinite` ガードと `-0` 正規化を適用し `NaN` / `±Infinity` を一切漏らさない。

## シナリオ 4: 作品切替分離・Undo/Redo・汚染キー 6 種・隔離と 3 点ロールバック

- **作品切替分離（`projectId` A → B）**:
  - A の設定・下書き入力・通知・`role="alert"`・本体確認モーダル・**隔離解除確認モーダル**・進行中 `FileReader` は B へ持ち越さない（A の遅着 `FileReader` が B の設定や通知を汚さない）。
  - 切替先 B が破損・隔離状態なら即時 `role="alert"` を表示し、A の正常データへ影響しない。
- **50 段 Undo/Redo と同値抑止**:
  - 同値更新は履歴を積まず `localStorage.setItem` も呼ばない。最大 50 段まで Undo/Redo 可能。
  - 通常更新・Undo・Redo・初期化・JSON 取込・単一スコープ隔離解除の**全書込パス**で保存失敗時にメモリ・履歴スタック・ストレージの 3 点をロールバックする。
- **汚染キー 6 種安全**:
  - ストレージ内のスコープ一覧はオブジェクトマップではなくエントリ配列で直列化する。
  - `projectId` に `"__proto__"`, `"constructor"`, `"prototype"`, `"toString"`, `"valueOf"`, `"hasOwnProperty"` の 6 種を**通常キーと同時共存**させた状態で保存→再ハイドレート→1 件更新を行い、全キーが欠落せず復元され、`Object.prototype`（隔離マーカー付与時含む）が無汚染であることを検証する。
- **容量・ノード・深さ上限の分離と隔離**:
  - 単一パック上限（UTF-8 `1,048,576` B / `10,000` nodes / depth `16`）と合算ストレージ上限（UTF-8 `4,194,304` B / `100,000` nodes / depth `16`）を厳格分離する。
  - 上限値ちょうど（受理）と上限+1（拒否）、マルチバイト文字で UTF-16 `.length` は上限以下だが UTF-8 バイト数は超過する入力、「単一 OK・合算 NG」と「合算 OK・単一 NG」の対を検証する。
  - 単一スコープ破損は対象スコープのみ無汚染 `__quarantined` マーカーで隔離し他スコープは維持する。隔離中の通常書込・Undo/Redo は全面ブロックし生データを上書きしない。
  - トップレベル破損の解除時に `removeItem` が失敗した場合、全 3 点ロールバックで生破損データ・ロック状態・`role="alert"` を保持し、障害解消後の再確定で正常回復できる。
- **単一 `role="alert"` 排他規則**:
  - スタジオ内は同時に最大 1 個の `role="alert"` とする。
  - 隔離警告表示中は隔離バナーの `role="alert"` を常時可視に維持し、その間は一般 `info` 通知を `role="status"`（エラー通知であっても隔離バナーと重複する第 2 の `role="alert"` を出さない単一アラート排他）として扱う。
  - 破損状態は連続 2 回読取・`StrictMode` 下でも維持する。非隔離時の `info` 通知は `role="status"` とし `role="alert"` を表示しない。

## シナリオ 5: 確認モーダル・LIFO Escape・ボタンキーボード防御

- **確認モーダル（初期化／JSON取込／隔離解除）**:
  - キャンセル時は設定・履歴・ストレージともに不変で、再オープン→再確定が正常に動作する。
  - 確定失敗（ストレージ書込失敗等）のロールバック後は確認アクションを再生成して回復再確定できる。
  - 別 `nativeEvent` での高速 2 連打は `WeakSet<ConfirmAction>` により単回実行に抑え、`localStorage.setItem` は 1 回のみ呼ばれる。
- **LIFO Escape 制御**:
  - 確認モーダル表示中のみ `registerModalEscapeHandler` へ登録し、`window.addEventListener("keydown")` は一切使用しない。
  - 2 重登録時は 1 回目 Escape で後登録のみ閉じて先登録が残り（`hasActiveModalEscapeHandler() === true`）、2 回目 Escape で `false` になる。
  - 通常時・閉鎖時・本体モーダル表示中の折りたたみ時・作品切替時・アンマウント時は `hasActiveModalEscapeHandler() === false` となる。
- **ボタン上キーボード防御**:
  - `Enter` / `" "` 押下時、IME 変換中／`keyCode === 229`／`repeat`／`altKey`／`ctrlKey`／`metaKey` では `preventDefault()` せず、**操作ハンドラ自体も発火しない**。
  - `Ctrl+S` / `Alt+1` / `Cmd+S` を遮断しない。
  - `disabled` / `ev.currentTarget.disabled` / 隔離ロック時は操作を実行しない。

## シナリオ 6: 4 形式書き出し・`blob:` URL 管理・厳格 JSON 読込（`FileReader`）

- **厳格 JSON スキャナ**:
  - BOM 除去前に UTF-8 `1,048,576` B 境界を検査する（BOM 3B＋`1,048,574`B = `1,048,577`B を確実に拒否）。
  - オブジェクトキー内の短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）、制御文字 `0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`（キー・値双方）、孤立サロゲート（生・`\uXXXX` 双方）、重複復号キー、汚染キー 6 種（生・`\uXXXX` エスケープ双方）、`__quarantined`（生・`\uXXXX` エスケープ双方）、`1e309` / `-1e309`、末尾ゴミ、深さ 17 / `10,001` nodes（非スタックオーバーフロー）、未知キー、`minAngleDeg > maxAngleDeg` を全面拒否する。
- **`FileReader` 読込防御**:
  - 0B・上限超過（`1,048,577` B）検査**より前**に進行中 `abortActiveReader()` を呼ぶ（「1 本目読込中に 2 本目 0B／超過を選択 → 1 本目が `abort()` され遅着 `onload` 無視 → 2 本目エラーのみ表示」）。
  - 0B・BOM のみ・非文字列結果・復号後 UTF-8 超過を拒否する。
  - 競合読込・作品切替・閉鎖・`disabled` 化・アンマウント時に `abort()` し、自己 `abort` は無通知、外部 `onabort` はエラー通知へ分離する。
  - 遅着コールバックは無視し、成功・失敗を問わず選択後は `input.value === ""` へリセットする。
- **CSV 書き出し防御**:
  - 単一 BOM（二重 BOM 不可）。セル内 `\uFEFF` を除去し、不可視先頭空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / 混入 BOM・`\t`/`\r` 非スキップ）をまたいだ数式先頭文字（`=`, `+`, `-`, `@`、例: `-1+1` / `-\t1` / `\u3000=1` / `\u200b@1`）を防御しつつ純負数（`-45`, `-12.5`）は保持する。
  - 単一パス正規表現で同一セル内の `https?://...` を保護しながら `file://(?:localhost)?/...` / `/Users/` / `/home/` / `[A-Za-z]:[\\/]` を除去し、後続 `v1.0` / `1/2` を保持する。カンマ・引用符・改行を含むセルは RFC 4180 クォートする。
- **Markdown 書き出し防御**:
  - 先にローカルパスを除去してから、HTML 文字参照復号（`&tab;` / `&newline;` / `&nbsp;`→制御・不可視展開、`&colon;`、二重参照、C0/C1 数値参照 `&#0;` / `&#1;`）と不可視文字（`0x00a0`/`0x00ad`/`0x034f`/`0x1680`/`0x180e`/`0x202a..0x202f`/`0x205f`/`0x2061..0x2064`）除去を最大 8 回反復引き継ぎする。
  - 非 `/g` 検査で `javascript:` / `vbscript:` / `data:` / `file:`（大文字混在・文字参照・ゼロ幅混入含む）を検出した場合、または 9 重以上のエンコード等で上限 8 回未収束の場合は fail-closed 遮断する。通常の参照やテキストは過剰拒否しない。
  - 単一パスエスケープ（内部マーカー非二重エスケープ）、改行無害化、非有限値 `"—"` 化を適用する。
- **SVG 書き出し防御**:
  - 全 `var(--...)` を具体 HEX へ解決し `var(--` / `rgba(` / `href` / `xlink:href` / `url(` / `<script>` / `on*` 残留 0 件。
  - XML 5 文字エスケープ、制御文字除去、有限正数 `viewBox`、`DOMParser("image/svg+xml")` で `parsererror` ゼロを検証する。
- **`blob:` URL 3 点検証**:
  - 全 4 形式で `typeof === "string"`・`startsWith("blob:")`・空白なし非空・`new URL(url).protocol === "blob:"` を検証し、不正 URL 返却時は `anchor.click()` 非実行＋エラー通知とする。
  - `anchor` 取り外し・`revokeObjectURL` を含む `try/finally` とし、`click()` 例外時も後始末し成功通知を出さない。アンマウント時に遅延回収待ち URL を回収する。

## シナリオ 7: テーマ規約・レスポンシブ表示・実ブラウザ確認

- `src/styles/theme.css` 定義済み CSS 変数のみを使用する（未定義 CSS 変数参照 0 件）。
- ハードコード色、`rgba(`、10px 未満フォント、小数 px、`disabled:opacity-(!=100)`、`opacity-(30|40|45|50|60|70|80|95)`、`truncate`、`maxLength=`、`bg|border|text-(white|black)` を含まない。
- 実 Chrome で展開状態のダーク／ライト両テーマ × 3 サイズ（`1920x1080` / `1280x800` / `390x844`）および折りたたみ状態の隔離バナー＋解除確認モーダル（特に `390x844`）において `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認する。

## テストで失敗すべき理由（実装前）

実装前は対象エンジン・ストア・パネルが存在しないため、`src/scenarios/skeleton-ik-rig-1333.test.ts` の import / 実行が失敗し、本シナリオの期待結果が未達であることが明確に検出される。
