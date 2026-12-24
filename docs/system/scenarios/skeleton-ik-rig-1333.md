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
  - 初期描画時、`localStorage.setItem` 呼び出し回数は **0 回**。
  - 外側コンテナは `<div data-testid="skeleton-ik-rig-panel">`＋`<button data-testid="skeleton-ik-rig-toggle" aria-expanded="false">` 構成であり、`<details>` に閉じ込めない。
  - `projectId` が A から B へ切り替わっても、折りたたみのままなら `localStorage.setItem` は **0 回**。
  - 既存の `BoneDeformEvalPanel` の 4 テスト（`ux-v21-polish-630` / `photo-anim-panels-qa-815` / `bone-deform-eval-501` / `bone-deform-inline-presets-1145`）がすべて変更なしで通過する。
- **異常時の期待結果（折りたたみ状態）**:
  - 該当 `projectId` の保存データまたは保存領域全体が破損・隔離状態にある場合、**折りたたみ状態であっても** `<div role="alert">` 警告バナーおよび「隔離を解除して初期化」ボタン・確認モーダルが実画面で可視かつ操作可能である。
  - 展開中に本体専用の確認モーダル（初期化／JSON取込）を開いた状態でパネルを折りたたむと、本体専用確認モーダルは自動で閉鎖され `hasActiveModalEscapeHandler() === false` に戻る。一方、破損・隔離解除の警告バナーと隔離解除確認モーダルの可視性・操作性は維持される。

## シナリオ 2: 6 種キャラクターリグ見本の切替と本物の 2 種 IK ソルバ

- **見本一覧（6 種）**:
  1. `character_arm_reach`: キャラクター腕リーチ（2-Bone 解析 IK・ひじ曲げ・角度制限）
  2. `grounded_leg_squat`: 接地脚しゃがみ（2-Bone・ポール反転）
  3. `tail_5joint_chain`: 5関節尻尾しなり（FABRIK 5 ボーン）
  4. `ribbon_wave_chain`: リボンの波打ち（FABRIK 6 ボーン・緩やか制限）
  5. `robot_arm_clamped`: ロボットアーム角度制限（厳格角度リミット）
  6. `elastic_stretch_punch`: ストレッチ弾性パンチ（到達距離超過時ストレッチ許可・`maxStretchRatio: 1.5`）
- **2-Bone 解析 IK（`two_bone_analytic`）**:
  - 先端 2 関節に対し厳密余弦定理（Law of Cosines）で関節角度を算出する。
  - 到達圏内かつ角度制限に衝突しない目標位置では、先端到達誤差 `endEffectorErrorPx < 1e-4 px` を満たす。
  - `poleDirection`（`"cw"` / `"ccw"`）を切り替えると、ひじ／ひざ中間関節の折れ向きが明確に反転し、両者とも到達誤差を保つ。
  - 関節角度制限を超えようとする目標では `[minAngleDeg, maxAngleDeg]` へクランプされ、`clampedJointCount >= 1` となる。
  - 到達圏外では `allowStretch === false` なら総ボーン長で目標方向へ直線伸び、`allowStretch === true` なら `maxStretchRatio`（1.0〜2.0）まで伸縮ストレッチし `effectiveStretchRatio > 1.0` を算出する。
- **多関節反復 IK（`fabrik_multi`）**:
  - 2〜8 ボーンのチェーンに対し、FABRIK（Forward And Backward Reaching IK）を最大 `maxIterations`（1〜60）・収束許容 `tolerancePx = 0.05` で実行する。
  - 各反復でボーン長を保持しつつ親基準相対角度を `[minAngleDeg, maxAngleDeg]` へ制約投影し、ロック済みボーン（`locked: true`）の角度は維持する。
  - 到達圏外でストレッチ有効時は `maxStretchRatio` の上限内で伸縮し、無効時はボーン長合計でクランプする。

## シナリオ 3: FK/IK ブレンド・ポーズ補間・リアルタイム姿勢図と指標更新

- **FK/IK ブレンド（`fkIkBlendPct`: 0〜100）**:
  - `0%` では純 FK 姿勢（各ボーン `fkAngleDeg` 積分位置と厳密一致）。
  - `100%` では純 IK 姿勢。
  - `50%` では最短弧角度補間（`-170°` と `+170°` の補間が `180°` 付近を通る wrap-around 安全補間）により中間姿勢を生成する。
  - `fkIkTipDeltaPx` に FK 先端と IK 先端の直線乖離距離を正確に反映する。
- **ポーズ補間（`poseMorphPct`: 0〜100, `easing`: `linear | ease_in_out | ease_out_back`）**:
  - 基準目標 `(targetX, targetY)` とポーズ B 目標 `(poseBTargetX, poseBTargetY)` の間を指定イージングで滑らかに補間した実効目標位置で IK を解く。
- **ボーン編集操作**:
  - 追加（上限 8 ボーン）、削除（下限 2 ボーン）、長さ（10〜200px）、FK 角度（-180〜180°）、最小／最大角度（`minAngleDeg <= maxAngleDeg` 厳格検証）、ロック切替、ラベル編集（制御文字・孤立サロゲート拒否）を行うたびに姿勢図と指標が即座に更新される。
- **リアルタイム SVG スケルトン姿勢図**:
  - FK ゴースト破線重ね比較トグル、関節角度制限セクター弧、ボーン骨形状、目標ターゲット十字、到達圏円を SVG として描画し、テーマ変数のみで配色する。
- **無効値防御**:
  - 数値欄へ範囲外・非数値・空欄を入力した場合は即時無効扱い・エラー表示とし、`onBlur` で無効入力由来の `role="alert"` を解除して直前の有効値表示へ戻す。すべての算出値に `Number.isFinite` ガードと `-0` 正規化を適用し `NaN` / `±Infinity` を一切漏らさない。

## シナリオ 4: 作品切替分離・Undo/Redo・汚染キー 6 種・隔離と 3 点ロールバック

- **作品切替分離（`projectId` A → B）**:
  - A で変更した設定・下書き入力・通知・`role="alert"`・確認モーダル・進行中 `FileReader` は B へ持ち越さない。
  - 切替先 B が破損・隔離状態なら即時 `role="alert"` を表示し、A の正常データへ影響しない。
  - 作品 B の変更が A の履歴や設定を汚染しない。
- **50 段 Undo/Redo と同値抑止**:
  - 同値更新は履歴を積まず保存呼び出しもしない。最大 50 段まで Undo/Redo 可能で、保存失敗時はメモリ・履歴スタック・ストレージの 3 点をロールバックする。
- **汚染キー 6 種安全**:
  - ストレージ内のスコープ一覧はオブジェクトマップではなくエントリ配列で直列化する。
  - `projectId` に `"__proto__"`, `"constructor"`, `"prototype"`, `"toString"`, `"valueOf"`, `"hasOwnProperty"` の 6 種を指定しても、すべて保存→再ハイドレートで欠落・プロトタイプ汚染なく復元する。
- **容量・ノード・深さ上限の分離と隔離**:
  - 単一パック上限（UTF-8 `1,048,576` B / `10,000` nodes / depth `16`）と合算ストレージ上限（UTF-8 `4,194,304` B / `100,000` nodes / depth `16`）を厳格分離する。
  - 単一スコープ破損は対象スコープのみ無汚染 `__quarantined` マーカーで隔離し、他スコープの正常データは保持する。隔離中の通常書込・Undo/Redo は全面ブロックし生データを上書きしない。
  - トップレベル破損の解除時に `removeItem` が失敗した場合、全 3 点ロールバックを行い初期生破損ペイロードを失わず保持する。
- **単一 `role="alert"` 排他規則**:
  - スタジオ内は同時に最大 1 個の `role="alert"` とする。破損状態は連続 2 回読取・`StrictMode` 下でも維持し、`info` 通知表示時は `role="status"` に排他切替する。

## シナリオ 5: 確認モーダル・LIFO Escape・ボタンキーボード防御

- **確認モーダル（初期化／JSON取込／隔離解除）**:
  - キャンセル時は設定・履歴・ストレージともに不変で、再オープン→再確定が正常に動作する。
  - 確定失敗（ストレージ書込失敗等）のロールバック後は確認アクションを再生成して回復再確定できる。
  - 別 `nativeEvent` での高速 2 連打は `WeakSet<ConfirmAction>` により単回実行に抑え、`localStorage.setItem` は 1 回のみ呼ばれる。
- **LIFO Escape 制御**:
  - 確認モーダル表示中のみ `registerModalEscapeHandler` へ登録し、`window.addEventListener("keydown")` は一切使用しない。
  - 2 重登録時は LIFO（後登録が先に閉じる）で処理され、通常時・閉鎖時・折りたたみ時・作品切替時・アンマウント時は `hasActiveModalEscapeHandler() === false` となる。
- **ボタン上キーボード防御**:
  - `Enter` / `" "` 押下時、IME 変換中／`keyCode === 229`／`repeat`／`altKey`／`ctrlKey`／`metaKey` では `preventDefault()` しない。
  - `Ctrl+S` / `Alt+1` / `Cmd+S` を遮断しない。
  - `disabled` / `ev.currentTarget.disabled` / 隔離ロック時は操作を実行しない。

## シナリオ 6: 4 形式書き出し・`blob:` URL 管理・厳格 JSON 読込（`FileReader`）

- **厳格 JSON スキャナ**:
  - BOM 除去前に UTF-8 `1,048,576` B 境界を検査する。
  - オブジェクトキー内の短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）、制御文字 `0x00..0x1F` / `0x7F..0x9F` / `0xFEFF`、孤立サロゲート、重複復号キー、汚染キー 6 種、`__quarantined`（エスケープ含む）、`1e309` / `-1e309`、未知キー、`minAngleDeg > maxAngleDeg` をすべて拒否する。
- **`FileReader` 読込防御**:
  - 0B・上限超過（`1,048,577` B）検査**より前**に進行中 `abortActiveReader()` を呼ぶ。
  - 0B・BOM のみ・非文字列結果・復号後 UTF-8 超過を拒否する。
  - 競合読込・作品切替・閉鎖・`disabled` 化・アンマウント時に `abort()` し、自己 `abort` は無通知、外部 `onabort` はエラー通知へ分離する。
  - 遅着コールバックは無視し、選択後は input の `value = ""` をリセットする。
- **CSV 書き出し防御**:
  - 単一 BOM 付き。セル内 `\uFEFF` を除去し、不可視先頭空白（NBSP / 全角空白 `\u3000` / ゼロ幅 `\u200B-\u200D` / 改行 / 制御文字 / 混入 BOM・`\t`/`\r` 非スキップ）をまたいだ数式先頭文字（`=`, `+`, `-`, `@`）を防御しつつ純負数（例: `-45`）は保持する。
  - 単一パス正規表現で先頭 `https?://...` を保護しながら `file://(?:localhost)?/...` / `/Users/` / `/home/` / `[A-Za-z]:[\\/]` のローカルパスのみ除去し、後続 `v1.0` / `1/2` は保持する。
- **Markdown 書き出し防御**:
  - 先にローカルパスを除去してから、HTML 文字参照復号（`&tab;` / `&newline;` / `&nbsp;`→制御・不可視展開、二重参照、C0/C1 数値参照 `&#0;` / `&#1;`）と不可視文字（`0x00a0`/`0x00ad`/`0x034f`/`0x1680`/`0x180e`/`0x202a..0x202f`/`0x205f`/`0x2061..0x2064`）除去を最大 8 回反復引き継ぎする。非 `/g` 検査で危険スキーム検出または上限未収束時は fail-closed 遮断する。
  - 単一パスエスケープ（内部マーカー非二重エスケープ）、改行無害化、非有限値 `"—"` 化を適用する。
- **SVG 書き出し防御**:
  - 全 `var(--...)` を具体 HEX へ解決し `var(--` 残留 0 件・外部参照 0 件とする。
  - XML 5 文字エスケープ、制御文字除去、有限正数 `viewBox` を保証する。
- **`blob:` URL 3 点検証**:
  - 全 4 形式で `typeof === "string"`・`startsWith("blob:")`・空白なし非空・`new URL(url).protocol === "blob:"` を検証する。
  - `anchor` 取り外しを含む `try/finally` で後始末し、失敗時は成功通知を出さず、アンマウント時に遅延回収待ち URL を回収する。

## シナリオ 7: テーマ規約・レスポンシブ表示・実ブラウザ確認

- `src/styles/theme.css` 定義済み CSS 変数のみを使用する。
- ハードコード色、`rgba(`、10px 未満フォント、小数 px、`disabled:opacity-(!=100)`、`opacity-(30|40|45|50|60|70|80|95)`、`truncate`、`maxLength=`、`bg|border|text-(white|black)` を含まない。
- 実 Chrome で展開状態のダーク／ライト両テーマ × 3 サイズ（`1920x1080` / `1280x800` / `390x844`）において `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認する。

## テストで失敗すべき理由（実装前）

実装前は対象エンジン・ストア・パネルが存在しないため、`src/scenarios/skeleton-ik-rig-1333.test.ts` の import / 実行が失敗し、本シナリオの期待結果が未達であることが明確に検出される。
