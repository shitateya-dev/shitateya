# 物理パーティクル力場・同時描画負荷・60fps 描画予算検証スタジオ（Issue #1389）

## 利用者と目的

動画編集者・モーショングラフィックス制作者・アニメ撮影処理担当者が、雪・桜吹雪・溶接火花・発光オーラ・濃煙などのパーティクル演出を組む場面において、放出形状・発生レート・寿命・初速・放出角・粒子サイズ・寿命末期スケール・重力・横風・空気抵抗・乱流の組み合わせによって粒子が画面内へどう広がるのか、そして同時存在数と粒子面積の掛け合わせによる塗り重ね倍率（オーバードロー）が 60fps 再生・書き出し負荷上限を超えないかを事前に検証し、演出仕様書として保存・やり直し・4 形式書き出し・安全な再読み込みを画面内で完結できるようにする。

## 対象スコープと境界

- **ZERO-RUST フロントエンド限定（6 ファイルのみ）**:
  1. `docs/system/scenarios/particle-force-budget-1389.md`（本シナリオ定義）
  2. `src/features/timeline/particleForceBudgetEngine.ts`（純粋物理力場シミュレーション・オーバードロー負荷計算・決定論的軌跡生成・6 種 VFX 見本・SVG 2 種・4 形式書き出し・厳格 JSON スキャナ・サニタイズ）
  3. `src/features/timeline/particleForceBudgetStore.ts`（`projectId` 可逆タグ付き分離 `localStorage` 永続化・通常/隔離キー分離・50 段 Undo/Redo・全書込経路 3 点ロールバック）
  4. `src/features/timeline/ParticleForceBudgetStudioPanel.tsx`（折りたたみ式スタジオパネル・隔離/破損解除確認モーダル・LIFO Escape・`FileReader` 世代管理・`blob:` 3 点検証・両側ガード）
  5. `src/features/timeline/ParticleLayerPanel.tsx`（既存コード完全非破壊・末尾への最小配置のみ、`projectId={studio.timeline?.projectId ?? null}` を伝播）
  6. `src/scenarios/particle-force-budget-1389.test.ts`（React 19 `createRoot` + `<StrictMode>` + `act` を含む S1〜S7 定量実テスト）
- **非接触領域**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および並行作業中の他 PR 領域（`src/features/photo/`・`src/features/topbar/`・`src/features/scopes/`・`src/features/audio/`・`src/features/color/`・`src/features/cel_timesheet/`・`src/features/scene3d/`・`src/features/storyboard/`・`FilmLookPanel.tsx`・`SubtitleLocalizationPanel.tsx`・`SpeedRampPanel.tsx`・`AudioMixerPanel.tsx`・`TopBar.tsx`・`LayersPanel.tsx`）には一切触れない。
- **ボーイスカウト確認**: 既存の `ParticleLayerPanel.tsx`・`particleMath.ts`・`particleStore.ts`・`particlePresetStore.ts` は雨／紙吹雪レイヤーの配置・決定論的フレーム位置・自作レシピ保存を担っており、物理力場（重力・横風・空気抵抗・乱流）・寿命サイズ変化に伴う 1920×1080 画面塗り重ね倍率・60fps 描画予算判定・軌跡プレビュー／立ち上がり曲線 SVG・隔離キー付き永続化は存在しない。既存回帰テスト（`particles-499.test.ts`・`particle-recipes-ops-730.test.ts`・`ux-v20-polish-625.test.ts`）との重複や構造移動は不要であり、末尾への局所追加と `projectId` 伝播のみで完結するため先行リファクタリングは不要。
- **作品分離の実経路契約**: `ParticleLayerPanel` が `studio.timeline?.projectId ?? null` を `ParticleForceBudgetStudioPanel` へ直接渡すため、実画面上でも作品切替時のデータ分離および `FileReader` 中断が有効に機能する。`studio.timeline` が不在な既存テストスタブや `localStorage` 不在の `renderToStaticMarkup`（SSR）環境では安全に `__default__` キーへフォールバックし、書込ゼロで描画する。

## 物理モデル・描画負荷計算・監査規則

### 1. 入力パラメータと厳密バリデーション

- **放出形状（`EmitterShape`）**: `point`（点放出・基準角 `-90°` 上向き噴水／火花）、`line_top`（上端ライン・基準角 `+90°` 下向き降雪／花弁）、`circle_ring`（円環・放射状外向き）、`box_area`（矩形領域・基準角 `+90°` 下向き）。
- **合成方式（`ParticleBlendMode`）**: `normal` / `add` / `screen`。
- **数値パラメータ（非有限・`NaN`・`Infinity`・範囲外・型違いは即拒否）**:

| パラメータ | 範囲 | 単位 / 型 |
| :--- | ---: | :--- |
| `emitRatePerSec` | `1 .. 10000` | 個/秒（有限実数） |
| `lifetimeSec` | `0.2 .. 15.0` | 秒（有限実数） |
| `initialSpeedPxPerSec` | `0 .. 2000` | px/秒（有限実数） |
| `coneSpreadDeg` | `0 .. 360` | 度（有限実数） |
| `particleSizePx` | `1 .. 400` | px（開始直径、有限実数） |
| `endSizeScale` | `0.0 .. 3.0` | 倍率（終了直径 / 開始直径、有限実数） |
| `gravityYPxPerSec2` | `-2000 .. 2000` | px/秒²（下向き正、有限実数） |
| `windXPxPerSec2` | `-2000 .. 2000` | px/秒²（右向き正、有限実数） |
| `airDrag` | `0.0 .. 5.0` | 1/秒（線形抗力係数、有限実数） |
| `turbulenceAmp` | `0 .. 500` | px/秒²（乱流加速度振幅、有限実数） |
| `previewTimeSec` | `0.0 .. 15.0` | 秒（観測時刻、有限実数） |
| `seed` | `1 .. 999999` | 整数（決定論的 PRNG 種） |

### 2. 厳密物理・オーバードロー負荷計算（`evaluateParticleForceBudget`）

基準キャンバスは **1920 × 1080（`FRAME_AREA_PX = 2,073,600`）** とする。

- **定常同時存在粒子数**: `steadyActiveParticles = emitRatePerSec * lifetimeSec`
- **観測時刻 `t = previewTimeSec` での同時存在粒子数**: `activeAtPreviewTime = emitRatePerSec * Math.min(previewTimeSec, lifetimeSec)`
- **寿命平均粒子面積（線形半径変化の厳密二乗平均）**:
  - `r0 = particleSizePx / 2`, `r1 = r0 * endSizeScale`
  - `avgAreaPx = Math.PI * (r0 * r0 + r0 * r1 + r1 * r1) / 3`
- **1920×1080 画面塗り重ね倍率（オーバードロー）**:
  - `overdrawRatio = (steadyActiveParticles * avgAreaPx) / (1920 * 1080)`
- **終端速度目安**:
  - `airDrag > 0` のとき `terminalVelocityPxPerSec = Math.hypot(gravityYPxPerSec2, windXPxPerSec2) / airDrag`
  - `airDrag === 0` のとき `null`（UI / SVG / Markdown では `"—"` 表示、JSON では `null` 保持）
- **厳密単調性保証**:
  - `lifetimeSec >= 0.2 > 0` かつ `particleSizePx >= 1 > 0` かつ `endSizeScale >= 0` より `avgAreaPx > 0` が常時成立。
  - `emitRatePerSec` または `lifetimeSec` を厳密に増やすと `steadyActiveParticles` と `overdrawRatio` の双方が厳密単調増加する。
  - `particleSizePx` を厳密に増やすと `overdrawRatio` が厳密単調増加する。
  - `endSizeScale` を厳密に増やすと `avgAreaPx` および `overdrawRatio` が厳密単調増加する。
- **決定論的 64 粒子軌跡スナップショット（Mulberry32）**:
  - シード付き疑似乱数 Mulberry32 で代表 64 粒子（`PARTICLE_SNAPSHOT_COUNT = 64`）の初期位置・放出角・初速倍率・寿命位相 `u ∈ [0, 1)`・乱流位相を生成する。
  - 各粒子の観測年齢は `age = Math.min(previewTimeSec, lifetimeSec) * u` とし、Euler 積分（サブステップ `subDt <= Math.min(1/60, 0.25 / Math.max(1, airDrag))` で `airDrag = 5.0` でも数値発散なし）で位置・速度・軌跡ポリライン・現在半径（`r0 + (r1 - r0) * (age / lifetimeSec)`）・不透明度（立ち上がり／減衰フェード）を算出する。
  - 同一入力に対して**全座標・全指標が完全ビット決定論一致**する。
  - `previewTimeSec === 0` のときは `activeAtPreviewTime === 0` かつ全 64 粒子が放出点（`age === 0`）に留まる。
  - 画面外（`x < 0 || x > 1920 || y < 0 || y > 1080`）にある代表粒子数から `offscreenEscapePct = (escapedCount / 64) * 100` を算出する。
- **負のゼロ（`-0`）正規化・非有限防御**: 全数値結果で `Object.is(v, -0)` を `0` へ正規化する。

### 3. 60fps 描画負荷・視認性監査閾値（`"pass" | "warn" | "fail"`）

見本 ID のハードコード判定は一切行わず、すべて以下の確定数値閾値のみで判定する：

| 指標 | `pass` | `warn` | `fail` |
| :--- | :--- | :--- | :--- |
| `steadyActiveParticles`（定常同時粒子数） | `<= 12,000` | `> 12,000` かつ `<= 30,000` | `> 30,000` |
| `overdrawRatio`（塗り重ね倍率） | `<= 4.0` | `> 4.0` かつ `<= 10.0` | `> 10.0` |
| `offscreenEscapePct`（画面外離脱率 %） | `<= 65` | `> 65` かつ `<= 85` | `> 85` |

- 総合判定 `verdict`: 3 項目の最悪値（`fail` > `warn` > `pass`）。
- 境界負側検証: ちょうど `12,000` / `4.0` / `65` は `pass`、`30,000` / `10.0` / `85` は `warn`、それを 1 単位でも超えると次段階へ昇格する。

### 4. 6 種プロ VFX 見本

| ID | 名称 | 放出形状 / 合成 | 期待判定（計算結果） |
| :--- | :--- | :--- | :--- |
| `snowfall_gentle_pass` | 穏やかな降雪 | `line_top` / `normal` | 必ず `pass` |
| `sparks_welding_pass` | 金属火花＋重力落下 | `point` / `add` | 必ず `pass` |
| `sakura_petals_wind_pass` | 桜吹雪＋横風＆乱流 | `line_top` / `normal` | 必ず `pass` |
| `magic_aura_ring_pass` | 発光リングオーラ | `circle_ring` / `screen` | 必ず `pass` |
| `dense_smoke_overdraw_warn` | 濃煙大粒子オーバードロー警告テスト | `box_area` / `normal` | 必ず `warn`（`4.0 < overdrawRatio <= 10.0`） |
| `particle_storm_budget_fail` | 過密放出・フレーム落ち破綻テスト | `box_area` / `add` | 必ず `fail`（`steadyActiveParticles > 30,000` かつ `overdrawRatio > 10.0`） |

### 5. リアルタイム SVG 2 種 & 4 形式書き出し

1. **2D パーティクル放出領域・力場ベクトル＆決定論的粒子群スナップショット図（SVG）**:
   - 1920×1080 画面枠、放出領域形状（点・上端ライン・円環・矩形）、重力・風力場ベクトル矢印（向きと大きさ反映）、代表 64 粒子の軌跡ポリライン・サイズ・不透明度変化を描画。
2. **時刻 0→15s 同時粒子数立ち上がり曲線＆オーバードロー倍率・60fps 負荷上限比較図（SVG）**:
   - `t = 0..15s` の同時存在粒子数立ち上がり曲線、現在 `previewTimeSec` の垂直マーカ、`12,000`（警告）/ `30,000`（上限）基準線、およびオーバードロー倍率（現在値 vs `4.0x` / `10.0x`）比較バーを描画。
- **SVG 安全性（大文字小文字問わず厳格検査）**:
  - `theme.css` の HEX 値を解決済みとし、`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / `on*=` / `src=` / `href=` / `style=` / `data:` / `javascript:` をラベル文字含めゼロにする（危険トークンを中和）。
  - XML 5 文字（`& < > " '`）エスケープおよび XML 1.0 非許容制御文字（`\x00-\x08`, `\x0B`, `\x0C`, `\x0E-\x1F`, `\uFFFE`, `\uFFFF`）と孤立サロゲートを除去。
  - `DOMParser` で `parsererror` ゼロ（`DOMParser` 不在時は整形式フォールバック検査も実施）。
- **4 形式書き出し**:
  1. **JSON VFX パーティクルパック**（UTF-8 1 MiB / 10,000 ノード / 深さ 16、`schemaVersion: 1`、入力構成と有限数値サマリ［`terminalVelocityPxPerSec === null` 可］）
  2. **CSV 力場＆負荷計測表**（単一先頭 `\uFEFF` BOM、RFC 4180 クォート、先パス除去→数式検査：`0x0020` / `0x2060..0x2069` / `0x200B..0x200F` / `0xFEFF` のみスキップし、`\t`/`\r`/`\n` は**スキップせず危険開始文字 `[=+\-@\t\r\n]` として判定**、`str[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(str)` のみ純負数免除、単一パス `/gi` ローカルパス除去［`file://[^\s"'<>]*`・POSIX/Windows パス］かつ `https?://`・`v1.0`・`1/2` 保持）
  3. **Markdown パーティクル演出仕様書**（先パス除去→HTML 参照復号［`amp`/`colon`/`tab`/`newline`/`nbsp`/サロゲート参照/二重参照/C0-C1］＋不可視除去［`0x2060..0x2069` 含む］を最大 8 回反復・未収束 fail-closed→復号後ローカルパス再除去→タブ/改行挟み込み危険スキーム中和→コードフェンス無害化→`<` エスケープ→非有限 `"—"`）
  4. **SVG**（上記 2 図のいずれか、上記 SVG 安全性契約遵守）

## セキュリティ・永続化・UI 品質契約

- **厳格 JSON スキャナ**: 非再帰状態機械で極深入力も非スタックオーバーフロー。UTF-8 バイト長 1 MiB（単一パック）/ 4 MiB（合算 `localStorage`）上限を BOM 処理前に検査。単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・文中生 `\uFEFF`・`\uFEFF` エスケープを拒否。深さ 16（ルートを 0 とするコンテナ階層で葉あり）受理 / 17 拒否・未閉鎖深さ超過即拒否・ノード上限（10,000 / 100,000）。キー短縮エスケープ 5 種（`\b`/`\f`/`\n`/`\r`/`\t`）拒否、値 `\b`/`\f` 拒否（値の `\n`/`\r`/`\t` は復号許可）。生および `\uXXXX` 制御文字（`\u0000`–`\u001F`・C1）拒否（値で許可する `\n`/`\r`/`\t` エスケープを除く）、孤立サロゲート拒否。重複復号キー拒否、汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`、`\uXXXX` 含む）拒否、末尾ゴミ拒否、単一パック `__quarantined` 拒否、`1e309` / `-1e309` 等の非有限数値拒否。
- **分離ストア（`particleForceBudgetStore.ts`）**:
  - `projectId` 可逆タグ付き分離キー（`__default__` または `id:${JSON.stringify(trimmed)}`）で汚染キー 6 種が `projectId` 自体として渡されても非衝突・安全に保存。
  - `useSyncExternalStore`（`getServerSnapshot` はキャッシュ済み不変スナップショットを返却）。
  - 50 段 Undo/Redo（上限超過時は最古破棄、作品ごとに履歴完全分離、リロード後 Undo 履歴は新規空）。
  - 通常キー（`shitateya:particle-force-budget:v1`）と隔離キー（`shitateya:particle-force-budget:quarantine:v1`）を物理分離。`hydrateFromStorage` で隔離キーも非破壊復元（`setItem`/`removeItem` 0 回）し、`snapshotCache = new Map()` をクリア。両キー同時破損時の解除デッドロック回避のため、`clearScopeQuarantine` 冒頭に `topLevelCorrupted` ガードを置き、`topLevelCorrupted` 時は 0 書込で拒否し `clearTopLevelCorruption()` で復旧できる。
  - ストレージ復元は `persistBothKeysWithReadback` 内の `prevRead` 1 回のみ（`prevRawCache` 二重復元なし）。
  - 全書込経路＋`clearTopLevelCorruption()` でサイレントリードバック不一致（片側成功・他側失敗含む）を検知した際に完全両キー 3 点ロールバック（メモリ＋履歴＋`snapshotCache` クリア＋両キー、`lastError = prevLastError` 無条件復元、不在キーは `removeItem`、ロールバック再例外吸収）。
  - 未ハイドレート＆`prevRead` 失敗時の早期拒否（書込 0 回）。
  - `Map` + `Object.create(null)` + `Object.hasOwn`、汚染キー 6 種安全、合算 UTF-8 4 MiB & 100,000 ノード書込前検査、重複／必須キー欠落／未知エンベロープ検知。
- **スタジオパネル（`ParticleForceBudgetStudioPanel.tsx`）**:
  - 初期折りたたみ状態。折りたたみ中（初期表示・`projectId` 変化・`disabled` 変化・未編集の開閉）は `localStorage.setItem` / `removeItem` 0 回。
  - 隔離/破損バナー＆解除確認モーダルは常時可視（親 `disabled={true}` 時も起動・閲覧可能、確定・編集操作ボタンのみ無効化、キャンセル／Escape 閉鎖は可能）。
  - 単一 `role="alert"` 排他表示＋`role="status"`、`useId()` による `aria-controls`・`aria-invalid`・`aria-describedby`。
  - 確認モーダル同一バッチ 2 連打防止（`WeakSet` / 閉鎖までロック保持、閉鎖後・エラー後は再実行可能）、LIFO Escape 積層（`registerModalEscapeHandler` 使用、`window.addEventListener("keydown")` ゼロ）。
  - `FileReader` 世代管理、`readAsText` 前の `file.size > 1 MiB` 早期拒否、`abortActiveReader()` 前の `selectedFile` 先行退避＆リーダー単位 `WeakSet<FileReader>` 自己中断管理、`projectId` 同期照合、保護遷移時中断＆`onload` 再検査（中断済み旧リーダーの遅着 `onerror`/`onabort` が最新状態やアラートを上書きしない）。
  - `blob:` 3 点検証（`createObjectURL` 結果・同一起源 `blob:` プレフィックス［`"blob:"` 単体・大文字スキーム・空白混入を拒否］・アンマウント回収）、`try/finally` で `a.click()` 例外時も安全解放、不正 URL は非 `revokeObjectURL`、既存アラート非上書き。
  - ボタン＆`<select>` 両側ガード＆IME/repeat/修飾キー非遮断（`preventDefault()` 非呼出＋`blockedKeyTargetRef`＋`consumeBlockedKeyClick`［`<select>` `onChange` 側でも消費、ボタン側 `onKeyUp` クリア不使用］＋`blur`/`pointerdown` 解除）。
  - `src/styles/theme.css` 定義済み変数のみ使用（ハードコード色・10px 未満フォント・`disabled:opacity-(?!100)` ゼロ）。

## シナリオ一覧（S1〜S7）

- **S1（厳密物理計算・単調性・決定論・6 種 VFX 見本と確定閾値）**: 6 見本の計算判定が `snowfall_gentle_pass` / `sparks_welding_pass` / `sakura_petals_wind_pass` / `magic_aura_ring_pass` = `pass`、`dense_smoke_overdraw_warn` = `warn`、`particle_storm_budget_fail` = `fail`。`emitRatePerSec` / `lifetimeSec` 増加で `steadyActiveParticles` と `overdrawRatio` が厳密単調増加、`particleSizePx` / `endSizeScale` 増加で `overdrawRatio` が厳密単調増加。同一入力・同一 `seed` で 64 粒子の座標・軌跡・`offscreenEscapePct` が完全ビット一致、異なる `seed` で変化。`airDrag === 0` で `terminalVelocityPxPerSec === null`、`airDrag > 0` で `Math.hypot(g, w) / airDrag`。`previewTimeSec === 0` で `activeAtPreviewTime === 0`。閾値境界（`12,000` / `30,000` / `4.0` / `10.0` / `65` / `85`）の両側判定、全パラメータ範囲外・非有限・不正型拒否。
- **S2（UI 個別操作連動・2 種 SVG 更新・初期折りたたみゼロ書込）**: React 19 `createRoot` + `<StrictMode>` + `act` による DOM 操作で、見本切替・放出形状 `<select>`・発生レート・寿命・粒子サイズ・重力・横風・空気抵抗・乱流・観測時刻変更のたびに SVG 2 種・数値サマリ・合否バッジが連動更新。初期折りたたみ時・`projectId` 切替時・未編集開閉時の `localStorage.setItem` / `removeItem` 0 回。
- **S3（SVG 2 種・4 形式書き出し・XSS/数式注入/パス漏洩防御）**: ラベル含む禁止トークン中和＋HEX 解決、`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / `on*=` / `src=` / `href=` / `style=` / `data:` / `javascript:` ゼロ、XML 5 文字・`\uFFFE`/`\uFFFF` 含む制御文字除去、`DOMParser` `parsererror` ゼロ。JSON 書き出し→再取込の往復一致（不正取込時は既存状態・`localStorage` 無変更）、CSV 単一 BOM・RFC 4180・`0x0020`/`0x2060` スキップ・`\t`/`\r`/`\n` 非スキップ危険開始判定・純負数のみ免除・ローカルパス除去（`file://` 含む、`https?://`/`v1.0`/`1/2` 保持）、Markdown 反復参照復号・不可視除去・危険スキーム中和・コードフェンス無害化・`<` エスケープ・非有限 `"—"`。
- **S4（厳格 JSON スキャナ境界）**: UTF-8 1 MiB BOM 前検査・単一先頭 `\uFEFF` 受理・BOM のみ／二重 BOM／文中生・エスケープ `\uFEFF` 拒否・深さ 16 葉あり受理 / 17 拒否・未閉鎖深さ超過即拒否・10,000/10,001 ノード境界・キー短縮 5 種＆値 `\b`/`\f` 拒否（値 `\n`/`\r`/`\t` 復号許可）・制御文字（生/`\uXXXX`）・孤立サロゲート・重複復号キー・汚染キー 6 種（`\uXXXX` 含む）・末尾ゴミ・極深非 SO・`__quarantined`・`1e309`/`-1e309` 拒否。
- **S5（分離ストア・隔離・完全両キー 3 点ロールバック・Undo/Redo）**: `projectId` 可逆分離（汚染キー 6 種が `projectId` 自体でも安全）、50 段 Undo/Redo（上限超過最古破棄・作品別履歴分離）、通常/隔離キー分離（通常のみ・隔離のみ・両キー同時破損の 3 パターン）、`clearScopeQuarantine` の `topLevelCorrupted` ガード（0 書込拒否）と `clearTopLevelCorruption()` 復旧、合算 UTF-8 4 MiB / 100,000 ノード拒否、`persistBothKeysWithReadback` 内 1 回 `prevRead`、サイレントリードバック不一致含む全書込経路の両キー 3 点ロールバック（`lastError = prevLastError` 無条件復元・不在キー `removeItem`・再例外吸収・`snapshotCache` 破棄）、未ハイドレート＆`prevRead` 失敗早期拒否、SSR ガード（`getServerSnapshot` 不変参照）。
- **S6（確認モーダル・FileReader・Blob・IME/repeat/修飾キー保護）**: 親 `disabled={true}` 時の隔離/破損バナー常時可視＋確定無効＋キャンセル/Escape 可能、単一 `role="alert"` 排他＋`role="status"`、`useId()` 紐づけ、確認モーダル同一バッチ 2 連打防止（`WeakSet`・閉鎖後解放）、LIFO Escape 積層（`window.addEventListener("keydown")` ゼロ）、`FileReader` 世代管理・1 MiB 事前検査・`selectedFile` 先行退避・自己中断・`projectId` 同期照合・保護遷移中断・遅着 `onerror`/`onabort` 無視、`blob:` 3 点検証＆`try/finally`＆不正 URL 非 revoke＆既存アラート非上書き、ボタン＆`<select>` 両側ガード＋IME/repeat/修飾キー非遮断。
- **S7（既存機能非破壊・実画面テーマ/レスポンシブ契約）**: `ParticleLayerPanel.tsx` 経由での `projectId` 分離、`particles-499.test.ts`・`particle-recipes-ops-730.test.ts`・`ux-v20-polish-625.test.ts` 全通過、`theme.css` 変数のみ・ハードコード色ゼロ・10px 未満フォントゼロ・禁止クラスゼロ、ZERO-RUST 境界遵守。

## 成功の外部観測条件

- `npx vitest run src/scenarios/particle-force-budget-1389.test.ts src/scenarios/particles-499.test.ts src/scenarios/particle-recipes-ops-730.test.ts src/scenarios/ux-v20-polish-625.test.ts` が全通過（`act(...)` stderr 警告ゼロ）。
- `npx tsc --noEmit` が 0 errors、`npx biome check`（変更 5 ファイル）が 0 errors / 0 warnings、`python3 scripts/arch-check.py` が PASSED、`npm run build` が成功。
- 実 Chrome（ダーク 3 サイズ＋ライト 3 サイズ）で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認し、変更前 3 枚＋変更後 3 枚の赤枠・吹き出し付き実画面を PR 本文へ添付。
- 事前シナリオ独立レビューおよび実装後独立監査（`gemini-4-neon-high`）の双方で `APPROVED` を取得し、Ready for review で提出する。
