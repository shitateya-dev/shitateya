# 物理パーティクル力場・同時描画負荷・60fps 描画予算検証スタジオ（Issue #1389）

## 利用者と目的

動画編集者・モーショングラフィックス制作者・アニメ撮影処理担当者が、雪・桜吹雪・溶接火花・発光オーラ・濃煙などのパーティクル演出を組む場面において、放出形状・発生レート・寿命・初速・放出角・粒子サイズ・寿命末期スケール・重力・横風・空気抵抗・乱流の組み合わせによって粒子が画面内へどう広がるのか、そして同時存在数と粒子面積の掛け合わせによる塗り重ね倍率（オーバードロー）が 60fps 再生・書き出し負荷上限を超えないかを事前に検証し、演出仕様書として保存・やり直し・4 形式書き出し・安全な再読み込みを画面内で完結できるようにする。

## 対象スコープと境界

- **ZERO-RUST フロントエンド限定（6 ファイルのみ）**:
  1. `docs/system/scenarios/particle-force-budget-1389.md`（本シナリオ定義）
  2. `src/features/timeline/particleForceBudgetEngine.ts`（純粋物理力場シミュレーション・オーバードロー負荷計算・決定論的軌跡生成・6 種 VFX 見本・SVG 2 種・4 形式書き出し・厳格 JSON スキャナ・サニタイズ）
  3. `src/features/timeline/particleForceBudgetStore.ts`（`projectId` 可逆タグ付き分離 `localStorage` 永続化・通常/隔離キー分離・50 段 Undo/Redo・全書込経路 3 点ロールバック）
  4. `src/features/timeline/ParticleForceBudgetStudioPanel.tsx`（折りたたみ式スタジオパネル・隔離/破損解除確認モーダル・LIFO Escape・`FileReader` 世代管理・`blob:` 3 点検証・両側ガード）
  5. `src/features/timeline/ParticleLayerPanel.tsx`（既存コード完全非破壊・`{open && (...)}` の**外側・`</section>` 直前**へ最小配置、`projectId={studio.timeline?.projectId ?? studio.project?.id ?? null}` を伝播）
  6. `src/scenarios/particle-force-budget-1389.test.ts`（React 19 `createRoot` + `<StrictMode>` + `act` を含む S1〜S7 定量実テスト）
- **非接触領域**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` および並行作業中の他 PR 領域（`src/features/photo/`・`src/features/topbar/`・`src/features/scopes/`・`src/features/audio/`・`src/features/color/`・`src/features/cel_timesheet/`・`src/features/scene3d/`・`src/features/storyboard/`・`FilmLookPanel.tsx`・`SubtitleLocalizationPanel.tsx`・`SpeedRampPanel.tsx`・`AudioMixerPanel.tsx`・`TopBar.tsx`・`LayersPanel.tsx`）には一切触れない。
- **ボーイスカウト確認**: 既存の `ParticleLayerPanel.tsx`・`particleMath.ts`・`particleStore.ts`・`particlePresetStore.ts` は雨／紙吹雪レイヤーの配置・決定論的フレーム位置・自作レシピ保存を担っており、物理力場（重力・横風・空気抵抗・乱流）・寿命サイズ変化に伴う 1920×1080 画面塗り重ね倍率・60fps 描画予算判定・軌跡プレビュー／立ち上がり曲線 SVG・隔離キー付き永続化は存在しない。既存回帰テスト（`particles-499.test.ts`・`particle-recipes-ops-730.test.ts`・`ux-v20-polish-625.test.ts`）との重複や構造移動は不要であり、`{open && (...)}` の外側・`</section>` 直前への局所追加と `projectId` 伝播のみで完結するため先行リファクタリングは不要。
- **作品分離の実経路契約**: `ParticleLayerPanel` は `studio.timeline?.projectId ?? studio.project?.id ?? null` を `ParticleForceBudgetStudioPanel` へ渡すため、タイムライン未読込時も作品 ID を保持し、実画面上で作品切替時のデータ分離および `FileReader` 中断が機能する。また `{open && (...)}` の外側に配置するため、利用者が雨・紙吹雪セクションを折りたたんでいても、隔離／破損バナーおよび解除確認モーダルは常時可視のまま維持される。`studio.timeline` / `studio.project` が不在の既存テストスタブや `localStorage` 不在の `renderToStaticMarkup`（SSR）環境では安全に `__default__` キーへフォールバックし、書込ゼロで描画する。

## 物理モデル・描画負荷計算・監査規則

### 1. 入力パラメータと厳密バリデーション

- **編集可能な演出ラベル（`label`）**: `string`（`0..80` 文字、非文字列・上限超過は拒否）。保存・JSON パック往復・4 形式書き出し（CSV / Markdown / SVG / JSON）の共通入口とし、出力時は各形式のサニタイザを必ず通す。
- **放出形状（`EmitterShape`）**: 形状ごとの自然な基準放出角を持つ（UI から独立の任意角パラメータは設けず、形状選択と `coneSpreadDeg` の組で制御する）：
  - `point`（点放出 `(960, 760)`・基準角 `-90°` 上向き噴水／火花）
  - `line_top`（上端ライン `x ∈ [160, 1760], y = 40`・基準角 `+90°` 下向き降雪／花弁）
  - `circle_ring`（円環中心 `(960, 540)` 半径 `180px`・円環法線方向の外向き放射）
  - `box_area`（矩形領域 `x ∈ [480, 1440], y ∈ [300, 780]`・基準角 `+90°` 下向き）
- **合成方式（`ParticleBlendMode`）**: `normal` / `add` / `screen`。
- **数値パラメータ（非有限・`NaN`・`Infinity`・`-Infinity`・範囲外・型違いは即拒否、`seed` は丸め救済なしの厳格整数検査）**:

| パラメータ | 範囲 | 単位 / 型 |
| :--- | ---: | :--- |
| `label` | `0 .. 80` 文字 | 文字列（演出ラベル・出力時サニタイズ対象） |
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
| `seed` | `1 .. 999999` | 厳格整数（`Number.isInteger`、小数は拒否） |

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
- **決定論的 64 粒子軌跡スナップショット（Mulberry32 & Euler 積分）**:
  - シード付き疑似乱数 Mulberry32 で代表 64 粒子（`PARTICLE_SNAPSHOT_COUNT = 64`）の初期位置・放出角・初速倍率（`0.65..1.15`）・寿命位相 `u ∈ [0, 1)`・乱流位相 `(phaseX, phaseY)` を生成する。
  - 各粒子の観測年齢は `age = Math.min(previewTimeSec, lifetimeSec) * u` とし、サブステップ `subDt = Math.min(1 / 60, 0.25 / Math.max(1, airDrag))` による明示的 Euler 積分で更新する：
    - 乱流加速度: `turbX = turbulenceAmp * Math.sin(t * 3.1 + phaseX)`, `turbY = turbulenceAmp * Math.cos(t * 2.7 + phaseY)`
    - 速度更新: `vx += (windXPxPerSec2 + turbX - airDrag * vx) * subDt`, `vy += (gravityYPxPerSec2 + turbY - airDrag * vy) * subDt`
    - 位置更新: `x += vx * subDt`, `y += vy * subDt`
  - 軌跡ポリライン（最大 9 サンプル点）・現在半径（`r0 + (r1 - r0) * (age / lifetimeSec)`）・不透明度（立ち上がり／減衰フェード）を算出する。
  - 同一入力に対して**全座標・全指標が完全ビット決定論一致**する。
  - `previewTimeSec === 0` のときは `activeAtPreviewTime === 0`、全 64 粒子が放出点（`age === 0`）、`offscreenEscapePct === 0` となるが、60fps 定常負荷判定には引き続き `steadyActiveParticles` と `overdrawRatio` が効く。
  - 画面外（`x < 0 || x > 1920 || y < 0 || y > 1080`）にある代表粒子数から `offscreenEscapePct = (escapedCount / 64) * 100` を算出する（64 粒子離散比率のため実シミュレーション値の間隔は `1.5625%` 刻み）。
- **負のゼロ（`-0`）正規化・非有限防御**: 全数値結果で `Object.is(v, -0)` を `0` へ正規化する。

### 3. 60fps 描画負荷・視認性監査閾値（`"pass" | "warn" | "fail"`）

見本 ID のハードコード判定は一切行わず、すべて以下の確定数値閾値のみで判定する（公開ヘルパー `classifyParticleBudgetThresholds(steadyActiveParticles, overdrawRatio, offscreenEscapePct)` を含む）：

| 指標 | `pass` | `warn` | `fail` |
| :--- | :--- | :--- | :--- |
| `steadyActiveParticles`（定常同時粒子数） | `<= 12,000` | `> 12,000` かつ `<= 30,000` | `> 30,000` |
| `overdrawRatio`（塗り重ね倍率） | `<= 4.0` | `> 4.0` かつ `<= 10.0` | `> 10.0` |
| `offscreenEscapePct`（画面外離脱率 %） | `<= 65` | `> 65` かつ `<= 85` | `> 85` |

- 総合判定 `verdict`: 3 項目の最悪値（`fail` > `warn` > `pass`）。
- **閾値境界検証の分離**:
  - 判定関数の厳密境界テスト: `(12000, 4.0, 65)` は `pass`、`(12000.01, 4.0, 65)` / `(12000, 4.001, 65)` / `(12000, 4.0, 65.01)` は `warn`、`(30000, 10.0, 85)` は `warn`、`(30000.01, 10.0, 85)` / `(30000, 10.001, 85)` / `(30000, 10.0, 85.01)` は `fail`。
  - 実シミュレーション経路テスト: 高初速・強風・長観測時刻・`airDrag = 0` 条件で 64 粒子中 42 粒以上（`65.625%`）→ `warn`、55 粒以上（`85.9375%`）→ `fail` の離脱率判定が実際に発火することを確認する。

### 4. 6 種プロ VFX 見本

| ID | 名称 | 放出形状 / 合成 | 期待判定（計算結果・非昇格条件含む） |
| :--- | :--- | :--- | :--- |
| `snowfall_gentle_pass` | 穏やかな降雪 | `line_top` / `normal` | 必ず `pass` |
| `sparks_welding_pass` | 金属火花＋重力落下 | `point` / `add` | 必ず `pass` |
| `sakura_petals_wind_pass` | 桜吹雪＋横風＆乱流 | `line_top` / `normal` | 必ず `pass` |
| `magic_aura_ring_pass` | 発光リングオーラ | `circle_ring` / `screen` | 必ず `pass` |
| `dense_smoke_overdraw_warn` | 濃煙大粒子オーバードロー警告テスト | `box_area` / `normal` | 必ず `warn`（`4.0 < overdrawRatio <= 10.0` かつ `steadyActiveParticles <= 30,000` かつ `offscreenEscapePct <= 85`） |
| `particle_storm_budget_fail` | 過密放出・フレーム落ち破綻テスト | `box_area` / `add` | 必ず `fail`（`steadyActiveParticles > 30,000` かつ `overdrawRatio > 10.0`） |

### 5. リアルタイム SVG 2 種 & 4 形式書き出し

1. **2D パーティクル放出領域・力場ベクトル＆決定論的粒子群スナップショット図（SVG）**:
   - 1920×1080 画面枠、演出ラベル（サニタイズ済み）、放出領域形状（点・上端ライン・円環・矩形）、重力・風力場ベクトル矢印（向きと大きさ反映）、代表 64 粒子の軌跡ポリライン・サイズ・不透明度変化を描画。
2. **時刻 0→15s 同時粒子数立ち上がり曲線＆オーバードロー倍率・60fps 負荷上限比較図（SVG）**:
   - `t = 0..15s` の同時存在粒子数立ち上がり曲線、現在 `previewTimeSec` の垂直マーカ、`12,000`（警告）/ `30,000`（上限）基準線、およびオーバードロー倍率（現在値 vs `4.0x` / `10.0x`）比較バーを描画。
- **SVG 安全性（大文字小文字問わず厳格検査）**:
  - `theme.css` の HEX 値を解決済みとし、`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / `<animate` / `<set` / `<use` / `<image` / `on*=` / `src=` / `href=` / `xlink:href=` / `style=` / `data:` / `javascript:` / `vbscript:` をラベル文字含め（エスケープ済み `&lt;script` 等も中和して）ゼロにする。
  - XML 5 文字（`& < > " '`）エスケープおよび XML 1.0 非許容制御文字（`\x00-\x08`, `\x0B`, `\x0C`, `\x0E-\x1F`, `\uFFFE`, `\uFFFF`）と孤立サロゲートを除去。
  - `DOMParser` で `parsererror` ゼロ（`DOMParser` 不在時は整形式フォールバック検査を実施）。
- **4 形式書き出し**:
  1. **JSON VFX パーティクルパック**（UTF-8 1 MiB / 10,000 ノード / 深さ 16、`format: "shitateya.particle-force-budget"`、`schemaVersion: 1`、入力構成［`label` 含む］と有限数値サマリ［`terminalVelocityPxPerSec === null` 可］）
  2. **CSV 力場＆負荷計測表**（単一先頭 `\uFEFF` BOM、RFC 4180 クォート、先パス除去→数式検査：`0x0020` / `0x00A0` / `0x000B` / `0x000C` / `0x00AD` / `0x1680` / `0x2000..0x200F` / `0x2028..0x202F` / `0x205F` / `0x2060..0x206F` / `0x3000` / `0xFEFF` をスキップし、**`\t`/`\r`/`\n` はスキップせず危険開始文字 `[=+\-@\t\r\n]` として判定**、`str[0] === "-" && /^-\d+(?:\.\d+)?$/.test(str)` のみ純負数免除。単一パス `/gi` で `file://[^\s"'<>]*`・UNC `\\server\share...`・Windows ドライブ・POSIX `/Users|home|tmp|var|etc|opt|root|mnt|media|private/...`・`~/...` を `[local-path]` へ置換しつつ `https?://`・`v1.0`・`1/2` は保持。パス除去後に先頭へ露出する危険開始文字も再検査で無害化する）
  3. **Markdown パーティクル演出仕様書**（先パス除去→HTML 参照復号［`amp`/`colon`/`tab`/`newline`/`nbsp`/サロゲート参照/二重参照/ゼロ埋め数値参照/セミコロン省略参照/C0-C1］＋不可視除去［`0x2060..0x2069`・`0x00AD` 含む］を最大 8 回反復・未収束時は生文字列を残さず `"[sanitized]"` 返却 fail-closed→復号後ローカルパス再除去→タブ/改行挟み込み危険スキーム［`javascript:` / `vbscript:` / `data:` / `file:` 大小文字不問］中和→コードフェンス ` ``` `・`~~~` およびインラインバッククォート無害化→`<` エスケープ→非有限 `"—"`）
  4. **SVG**（上記 2 図のいずれか、上記 SVG 安全性契約遵守）

## セキュリティ・永続化・UI 品質契約

- **厳格 JSON スキャナ**: 非再帰状態機械で極深入力も非スタックオーバーフロー。UTF-8 バイト長 1 MiB（単一パック）/ 4 MiB（合算 `localStorage`）上限を BOM 処理前に検査。単一先頭 `\uFEFF` のみ除去し、BOM のみ・二重 BOM・文中生 `\uFEFF`・`\uFEFF` エスケープを拒否。深さ 16（コンテナ階層 1..16 に葉あり）受理 / 17 拒否・未閉鎖深さ超過即拒否・ノード上限（10,000 / 100,000）。キー短縮エスケープ 5 種（`\b`/`\f`/`\n`/`\r`/`\t`）拒否、値 `\b`/`\f` 拒否（値の短縮 `\n`/`\r`/`\t` のみ復号許可）。生および `\uXXXX` 制御文字（`\u0000`–`\u001F`・**`\u007F` DEL**・C1 `\u0080`–`\u009F`）拒否、孤立サロゲート（生/`\uXXXX`）拒否・有効サロゲートペア受理。重複復号キー拒否、汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `toString` / `hasOwnProperty` / `valueOf`、`\uXXXX` 含む）拒否、末尾ゴミ拒否、任意階層の `__quarantined` 拒否（単一パック）、`1e309` / `-1e309` 等の非有限数値拒否。
- **分離ストア（`particleForceBudgetStore.ts`）**:
  - `projectId` 可逆タグ付き分離キー（`null`/空/空白のみは `__default__`、それ以外は `id:${JSON.stringify(trimmed)}`）で汚染キー 6 種や `"__default__"` 文字列自体が `projectId` として渡されても非衝突・安全に保存。
  - 動的 `resolveStorage()`（`localStorage` 差替え・未定義・getter `SecurityError` をすべて `try/catch` で安全処理）。
  - `useSyncExternalStore`（`getServerSnapshot` はキャッシュ済み不変スナップショットを返却）。
  - 50 段 Undo/Redo（上限超過時は最古破棄、作品ごとに履歴完全分離、リロード後 Undo 履歴は新規空）。
  - 通常キー（`shitateya:particle-force-budget:v1`）と隔離キー（`shitateya:particle-force-budget:quarantine:v1`）を物理分離。`hydrateFromStorage` で隔離キーも非破壊復元（`setItem`/`removeItem` 0 回）し、`snapshotCache = new Map()` をクリア。
  - **破損 3 パターンの復旧契約**:
    - 通常キーのみ破損（`topLevelCorrupted = true`, `quarantineCorrupted = false`）: `clearScopeQuarantine` は 0 書込拒否、`clearTopLevelCorruption()` で通常キーを初期化復旧（正常な隔離エントリがあれば保持、隔離も破損なら両キー初期化）。
    - 隔離キーのみ破損（`topLevelCorrupted = false`, `quarantineCorrupted = true`）: **正常な通常キーの全作品設定を消さずに** `clearQuarantineCorruption()` で隔離キーのみ安全に初期化復旧可能（`clearTopLevelCorruption()` 時は通常・隔離の破損状態に応じて復旧し、正常な通常キーの無用な全消去を防ぐ）。
    - 両キー同時破損（`topLevelCorrupted = true`, `quarantineCorrupted = true`）: `clearScopeQuarantine` 冒頭 `topLevelCorrupted` ガードで 0 書込拒否し、解除デッドロックを起こさず `clearTopLevelCorruption()` で両キーを安全に初期化復旧。
  - ストレージ復元は `persistBothKeysWithReadback` 内の `prevRead` 1 回のみ（`prevRawCache` 二重復元なし）。
  - 全書込経路＋`clearTopLevelCorruption()`＋`clearQuarantineCorruption()` でサイレントリードバック不一致（片側成功・他側失敗含む）を検知した際に完全両キー 3 点ロールバック（メモリ＋履歴＋`snapshotCache` 破棄＋両キー、`lastError = prevLastError` 無条件復元、不在キーは `removeItem`、ロールバック再例外吸収）。失敗時は戻り値 `{ ok: false, error }` を返し、UI は `prevLastError === null` であっても単一 `role="alert"` へ必ず失敗理由を表示する。
  - 未ハイドレート＆`prevRead` 失敗時の早期拒否（書込 0 回）。
  - `Map` + `Object.create(null)` + `Object.hasOwn`、汚染キー 6 種安全、合算 UTF-8 4 MiB & 100,000 ノード書込前検査、重複／必須キー欠落／未知エンベロープ検知。
- **スタジオパネル（`ParticleForceBudgetStudioPanel.tsx`）**:
  - 初期折りたたみ状態。折りたたみ中（初期表示・`projectId` 変化・`disabled` 変化・未編集の開閉）は `localStorage.setItem` / `removeItem` 0 回。
  - 隔離/破損バナー＆解除確認モーダルは常時可視（`ParticleLayerPanel` の `{open && (...)}` 外側かつ親 `disabled={true}` 時も起動・閲覧可能、確定・編集操作ボタンのみ無効化、キャンセル／Escape 閉鎖は可能）。
  - 単一 `role="alert"` 排他表示＋`role="status"`、`useId()` による `aria-controls`・`aria-invalid`・`aria-describedby`。
  - 確認モーダル同一バッチ 2 連打防止（`WeakSet` / 閉鎖までロック保持、閉鎖後・エラー後は再実行可能、確定ハンドラに `disabledRef` 二重ガード）、`onCloseRef`、背景 `onMouseDown` ガード（`event.target === event.currentTarget`）、LIFO Escape 積層（`registerModalEscapeHandler` 使用、IME 変換中の Escape 非閉鎖、`window.addEventListener("keydown")` ゼロ）。
  - `FileReader` 世代管理、`readAsText` 前の `file.size > 1 MiB` 早期拒否・同期例外キャッチ、`abortActiveReader()` 前の `selectedFile` 先行退避＆リーダー単位 `WeakSet<FileReader>` 自己中断管理、`projectId` 同期照合、保護遷移時中断＆`onload` 再検査（`typeof reader.result === "string"` 含む、中断済み旧リーダーの遅着 `onerror`/`onabort` が最新状態やアラートを上書きしない）。
  - `blob:` 3 点検証（`createObjectURL` 結果・同一起源 `blob:` プレフィックス［`"blob:"` 単体・大文字スキーム・空白混入を拒否、`location.origin === "null"` のデスクトップ WebView / jsdom では `blob:null/` または同一 `blob:` スキームかつ不正文字なしを許可］・アンマウント回収）、`try/finally` で `a.click()` 例外時も安全解放、不正 URL は非 `revokeObjectURL`、既存アラート非上書き。
  - ボタン＆`<select>` 両側ガード＆IME/repeat/修飾キー非遮断（`preventDefault()` 非呼出＋`blockedKeyTargetRef`＋`consumeBlockedKeyClick`［`<select>` `onChange` 側でも消費、ボタン側 `onKeyUp` クリア不使用］＋`blur`/`pointerdown` 解除）。
  - `src/styles/theme.css` 定義済み変数のみ使用（ハードコード色・10px 未満フォント・`disabled:opacity-(?!100)` ゼロ）。

## シナリオ一覧（S1〜S7）

- **S1（厳密物理計算・単調性・力場効果・決定論・6 種 VFX 見本と確定閾値）**: 6 見本の計算判定が `snowfall_gentle_pass` / `sparks_welding_pass` / `sakura_petals_wind_pass` / `magic_aura_ring_pass` = `pass`、`dense_smoke_overdraw_warn` = `warn`（`4.0 < overdrawRatio <= 10.0` かつ `steadyActiveParticles <= 30,000` かつ `offscreenEscapePct <= 85`）、`particle_storm_budget_fail` = `fail`。`emitRatePerSec` / `lifetimeSec` 増加で `steadyActiveParticles` と `overdrawRatio` が厳密単調増加、`particleSizePx` / `endSizeScale` 増加で `overdrawRatio` が厳密単調増加。**力場・形状の実効検証**：`emitterShape` 4 種で初期分布座標が異なること、`initialSpeedPxPerSec` と `coneSpreadDeg` が拡散・移動距離を変えること、`gravityYPxPerSec2` の正/負符号で平均 `y` が下向き/上向きへ反転すること、`windXPxPerSec2` の正/負符号で平均 `x` が右向き/左向きへ反転すること、`airDrag` 増加で最大/平均速さが減速すること、`turbulenceAmp > 0` で軌道が `0` と異なる揺らぎを生むこと。同一入力・同一 `seed` で全座標・全指標が完全ビット一致、異なる `seed` で変化。`airDrag === 0` で `terminalVelocityPxPerSec === null`、`airDrag > 0` で `Math.hypot(g, w) / airDrag`。`previewTimeSec === 0` で `activeAtPreviewTime === 0`・`offscreenEscapePct === 0` かつ定常負荷判定は有効。判定関数境界（`12,000` vs `12,000.01`、`4.0` vs `4.001`、`65` vs `65.01`、`30,000` vs `30,000.01`、`10.0` vs `10.001`、`85` vs `85.01`）と実シミュレーション離脱率 `> 65`（warn）/ `> 85`（fail）発火、全パラメータ範囲外・非有限・非整数 `seed`・`label` 超過・`-0` 正規化検証。
- **S2（UI 個別操作連動・2 種 SVG 更新・初期折りたたみゼロ書込）**: React 19 `createRoot` + `<StrictMode>` + `act` による DOM 操作で、見本切替・`label`・放出形状 `<select>`・合成方式 `<select>`・発生レート・寿命・初速・放出角・粒子サイズ・寿命末期スケール・重力・横風・空気抵抗・乱流・観測時刻・シード変更のたびに SVG 2 種・数値サマリ・合否バッジが連動更新。初期折りたたみ時・`projectId` 切替時・`disabled` 切替時・未編集開閉時の `localStorage.setItem` / `removeItem` 0 回。
- **S3（SVG 2 種・4 形式書き出し・XSS/数式注入/パス漏洩防御）**: `label` 経由の実ペイロード注入を含め禁止トークン中和＋HEX 解決、`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / `<animate` / `<set` / `<use` / `<image` / `on*=` / `src=` / `href=` / `xlink:href=` / `style=` / `data:` / `javascript:` / `vbscript:` ゼロ（エスケープ済み `&lt;script` も中和）、XML 5 文字・`\uFFFE`/`\uFFFF` 含む制御文字除去、`DOMParser` `parsererror` ゼロ（不在時フォールバック検査）。JSON 書き出し→再取込の往復一致（`label` 含む）、不正取込（`schemaVersion !== 1`・未知キー・非オブジェクトルート・任意階層 `__quarantined`）時は既存状態・`localStorage` 無変更。CSV 単一 BOM・RFC 4180・`0x0020`/`0x00A0`/`0x2060`/`\u3000`/`\u000B`/`\u000C`/`\u00AD` スキップ・`\t`/`\r`/`\n` 非スキップ危険開始判定・純負数のみ免除・パス除去（`file://`・UNC・Windows・POSIX 含む、`https?://`/`v1.0`/`1/2` 保持）・パス除去後に露出する危険開始文字（`file:///tmp/x =1+1`）再無害化。Markdown 反復参照復号（ゼロ埋め・セミコロン省略含む）・不可視除去・未収束 fail-closed `"[sanitized]"`・危険スキーム（`javascript:`/`vbscript:`/`data:`/`file:`）中和・` ``` `/`~~~`/バッククォート無害化・`<` エスケープ・非有限 `"—"`。
- **S4（厳格 JSON スキャナ境界）**: UTF-8 1 MiB BOM 前検査・単一先頭 `\uFEFF` 受理・BOM のみ／二重 BOM／文中生・エスケープ `\uFEFF` 拒否・深さ 16 葉あり受理 / 17 拒否・未閉鎖深さ超過即拒否・10,000/10,001 ノード境界・キー短縮 5 種＆値 `\b`/`\f` 拒否（値の短縮 `\n`/`\r`/`\t` のみ復号許可）・制御文字（生/`\u0000`–`\u001F`/`\u007F` DEL/C1 `\u0080`–`\u009F`）拒否・孤立サロゲート（生/`\uXXXX`）拒否＆有効サロゲートペア受理・重複復号キー・汚染キー 6 種（`\uXXXX` 含む）・末尾ゴミ・極深非 SO・`__quarantined`・`1e309`/`-1e309` 拒否。
- **S5（分離ストア・隔離・破損 3 パターン・完全両キー 3 点ロールバック・Undo/Redo）**: `projectId` 可逆分離（汚染キー 6 種・`"__default__"`・空白のみが `projectId` 自体でも非衝突）、50 段 Undo/Redo（上限超過最古破棄・作品別履歴分離・リロード後履歴空）、通常/隔離キー分離（通常のみ・隔離のみ［通常キー全作品保持］・両キー同時破損の 3 パターン）、`clearScopeQuarantine` の `topLevelCorrupted` ガード（0 書込拒否）と `clearTopLevelCorruption()` / `clearQuarantineCorruption()` 復旧、合算 UTF-8 4 MiB / 100,000 ノード拒否、`persistBothKeysWithReadback` 内 1 回 `prevRead`、サイレントリードバック不一致含む全書込経路の両キー 3 点ロールバック（`lastError = prevLastError` 無条件復元・`prevLastError === null` 時も戻り値 `{ ok: false, error }` を保持・不在キー `removeItem`・再例外吸収・`snapshotCache` 破棄）、未ハイドレート＆`prevRead` 失敗早期拒否、SSR ガード（`localStorage` 不在・getter `SecurityError`・`getServerSnapshot` 不変参照）。
- **S6（確認モーダル・FileReader・Blob・IME/repeat/修飾キー保護）**: `ParticleLayerPanel` 折りたたみ中かつ親 `disabled={true}` 時の隔離/破損バナー常時可視＋確定無効＋キャンセル/Escape 可能、単一 `role="alert"` 排他（ロールバック失敗 `prevLastError === null` 時も表示）＋`role="status"`、`useId()` 紐づけ、確認モーダル同一バッチ 2 連打防止（`WeakSet`・閉鎖後解放・`disabledRef`）、`onCloseRef`・背景 `mousedown` ガード、LIFO Escape 積層（IME 変換中非閉鎖、`window.addEventListener("keydown")` ゼロ）、`FileReader` 世代管理・1 MiB 事前検査・`readAsText` 同期例外キャッチ・`selectedFile` 先行退避・自己中断・`projectId` 同期照合・保護遷移中断・`typeof result === "string"` 再検査・遅着 `onerror`/`onabort` 無視、`blob:` 3 点検証（`origin === "null"` 含む）＆`try/finally`＆不正 URL 非 revoke＆既存アラート非上書き、ボタン＆`<select>` 両側ガード＋IME/repeat/修飾キー非遮断。
- **S7（既存機能非破壊・実画面テーマ/レスポンシブ契約）**: `ParticleLayerPanel.tsx` 経由での `projectId` 分離、`particles-499.test.ts`（生 ID 非露出含む）・`particle-recipes-ops-730.test.ts`（`< 10px` 禁止・SSR 描画含む）・`ux-v20-polish-625.test.ts`（CSS 変数・`disabled:opacity` 禁止含む）全通過、`theme.css` 変数のみ・ハードコード色ゼロ・10px 未満フォントゼロ・禁止クラスゼロ、ZERO-RUST 境界遵守。

## 成功の外部観測条件

- `npx vitest run src/scenarios/particle-force-budget-1389.test.ts src/scenarios/particles-499.test.ts src/scenarios/particle-recipes-ops-730.test.ts src/scenarios/ux-v20-polish-625.test.ts` が全通過（`act(...)` stderr 警告ゼロ）。
- `npx tsc --noEmit` が 0 errors、`npx biome check`（変更 5 ファイル）が 0 errors / 0 warnings、`python3 scripts/arch-check.py` が PASSED、`npm run build` が成功。
- 実 Chrome（ダーク 3 サイズ＋ライト 3 サイズ）で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認し、変更前 3 枚＋変更後 3 枚の赤枠・吹き出し付き実画面を PR 本文へ添付。
- 事前シナリオ独立レビューおよび実装後独立監査（`gemini-4-neon-high`）の双方で `APPROVED` を取得し、Ready for review で提出する。
