# シナリオ: シネマカメラ光学・被写界深度・ドリーズーム連動＆AOV マルチパス合成エネルギー整合スタジオ (#1369)

## 対象 Issue
- Issue #1369: 3D演出やコンポジット担当者が映画用カメラのセンサー画角・被写界深度・ドリーズーム連動と素材別パス合成の整合を事前検証できない

## 対象利用者・状況・目的
- **利用者**: 3D 演出担当者・モーショングラフィックス制作者・コンポジット担当者
- **状況**: Shitateya の 3D スタジオのカメラタブ内で、本レンダリング前に映画用センサー規格ごとの画角・ピント範囲（被写界深度）・ドリーズーム（Vertigo 効果）の同期距離と背景倍率・複数 AOV パス（Diffuse / Specular / Emission / AO / Z-Depth Fog）の合成エネルギーバランスを定量確認したい。
- **現状の困りごと**: 既存カメラパネルには多点軌道演出やレンダーパス分割検品はあるが、映画用センサー規格に基づく画角・過焦点距離・近点/遠点・ドリーズーム同期距離・パス合成エネルギー整合を一画面で試算・図解・保存・仕様書化できるスタジオがないため、本レンダリング後の手戻りが発生する。
- **実現したい状態**: 既存のカメラタブ内「多点カメラ軌道スタジオ」直下の折りたたみパネルを展開することで、5 種センサー規格・光学パラメータ・ドリーズーム同期・AOV 重み＆Z-Depth フォグを操作し、連動する 2 種の確認図（俯瞰視錐台＆DoF 範囲図／AOV エネルギー寄与＆Z-Depth フォグ減衰図）と総合監査（`pass` / `warn` / `fail`）を即時確認でき、50 段 Undo/Redo・作品別永続化・4 形式書き出し（JSON/CSV/Markdown/SVG）・厳格検証付き JSON 読込・破損時隔離復旧を一貫完結できる。

## 前提条件と設計境界（ZERO-RUST）
- **対象ファイル（6 ファイル限定）**:
  1. `docs/system/scenarios/cinema-camera-optics-aov-1369.md`（本シナリオ）
  2. `src/features/scene3d/cinemaCameraOpticsAovEngine.ts`（純粋光学・ドリーズーム・AOV 合成・2 種 SVG・4 形式書き出し・厳格 JSON スキャナ）
  3. `src/features/scene3d/cinemaCameraOpticsAovStore.ts`（`projectId` 可逆タグ付き分離永続化・50 段 Undo/Redo・通常/隔離キー分離・3 点ロールバック）
  4. `src/features/scene3d/CinemaCameraOpticsAovStudioPanel.tsx`（折りたたみ UI・連動 SVG・隔離バナー＆確認モーダル・`FileReader` 世代管理・Blob 3 点検証）
  5. `src/features/scene3d/Scene3DCameraAovPanel.tsx`（末尾への最小配置変更のみ）
  6. `src/scenarios/cinema-camera-optics-aov-1369.test.ts`（React 19 `createRoot` + `<StrictMode>` + `act` による S1〜S7 定量実テスト）
- **非変更境界**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は変更せず、`cargo` コマンドも実行しない。他 PR 並行領域（`src/features/photo/`・`src/features/scopes/`・`src/features/audio/`・`src/features/color/`・`src/features/timeline/`・`src/features/cel_timesheet/`・`TopBar.tsx`・`LayersPanel.tsx`）にも触れない。
- **既存非破壊**: 既存の `Scene3DCameraAovPanel` の振る舞い・`data-testid`・`src/scenarios/scene3d-camera-aov-1264.test.ts`・`src/scenarios/scene3d-studio-qa-1208.test.ts` を完全非破壊で維持する。
- **ボーイスカウト判断**: 既存構造に波及する重複や境界破綻は見当たらず、先行構造整理は不要。新規 3 モジュールを独立追加し、既存画面には末尾への最小配置変更のみを行う。
- **テーマ・レスポンシブ規約**: `src/styles/theme.css` の定義済み CSS 変数のみ使用する。ハードコード色（`#...` / `rgb(` / `rgba(`）・10px 未満フォント・`disabled:opacity-*`（`disabled:opacity-100` 除く）・`truncate`・`maxLength=`・`bg/border/text-(white|black)` はゼロ。展開時・ダーク/ライト × 3 サイズ（`1920x1080` / `1280x800` / `390x844`）で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を満たす。

## 定量仕様・数理契約

### 1. 5 種シネマセンサー規格
| ID | 名称 | 幅 $W$ (mm) | 高さ $H$ (mm) | 錯乱円 $c$ (mm) |
|---|---|---|---|---|
| `super35` | Super 35 | 24.89 | 18.66 | 0.019 |
| `full_frame` | Full Frame | 36.0 | 24.0 | 0.029 |
| `mft` | Micro Four Thirds | 17.3 | 13.0 | 0.015 |
| `imax_70mm` | IMAX 70mm | 70.41 | 52.63 | 0.058 |
| `super16` | Super 16 | 12.52 | 7.41 | 0.010 |

対角長は $D = \sqrt{W^2 + H^2}$ とする。

### 2. 光学・被写界深度・単調性契約（`evaluateCinemaCameraOptics`）
- **入力範囲（全項目有限数・範囲外は検証エラー）**:
  - `focalLengthMm`: `12..300` (mm)
  - `apertureFStop`: `1.0..22.0` (f/T 値)
  - `focusDistanceM`: `0.3..100.0` (m)
  - `backgroundDistanceM`: `1.0..200.0` (m)、かつ **`backgroundDistanceM > focusDistanceM`** を相互検証
  - `dollyZoomEnabled`: boolean
  - `dollyBaseFocalMm`: `12..300` (mm)
  - `dollyBaseDistanceM`: `0.3..100.0` (m)
  - `aovDiffuseWeight`: `0..2`
  - `aovSpecularWeight`: `0..2`
  - `aovEmissionWeight`: `0..2`
  - `aovAoStrength`: `0..1`
  - `zFogNearM`: `0.5..100.0` (m)
  - `zFogFarM`: `1.0..300.0` (m)、かつ **`zFogFarM > zFogNearM`** を相互検証
  - `zFogDensity`: `0..1`
- **画角・35mm 換算**:
  - $\text{HFOV} = 2\arctan(W / (2f)) \cdot (180 / \pi)$
  - $\text{VFOV} = 2\arctan(H / (2f)) \cdot (180 / \pi)$
  - $\text{DFOV} = 2\arctan(D / (2f)) \cdot (180 / \pi)$
  - $f_{35} = f \cdot (36 / W)$
- **物理被写界深度（薄いレンズ近似、単位統一 mm→m）**:
  - $s_{\text{mm}} = s \cdot 1000$
  - 過焦点距離: $H_{\text{mm}} = \frac{f^2}{N \cdot c} + f$, $H = H_{\text{mm}} / 1000$
  - 近側ピント限界: $D_n = \frac{H_{\text{mm}} \cdot s_{\text{mm}}}{H_{\text{mm}} + (s_{\text{mm}} - f)} / 1000$
  - 遠側ピント限界:
    - $s_{\text{mm}} \ge H_{\text{mm}}$ または分母 $H_{\text{mm}} - (s_{\text{mm}} - f) \le 0$ のとき、`farFocusInfinite: true`, `farFocusM: null`, `dofWidthM: null`
    - それ以外のとき、`farFocusInfinite: false`, $D_f = \frac{H_{\text{mm}} \cdot s_{\text{mm}}}{H_{\text{mm}} - (s_{\text{mm}} - f)} / 1000$, `dofWidthM = D_f - D_n`
  - **単調性保証**:
    - 他の条件を固定し `focalLengthMm` を増加させると、`hfovDeg` / `vfovDeg` / `dfovDeg` は厳密単調減少する。
    - 他の条件を固定し `apertureFStop` を増加（絞る）すると、`nearFocusM` は単調減少し、`farFocusM`（または無限遠への遷移）および `dofWidthM` は単調増加する。
- **ドリーズーム（Vertigo 効果）同期計算**:
  - 有効時（`dollyZoomEnabled === true`）、基準被写体画幅 $W_{\text{subj}} = 2 d_0 \tan(\text{HFOV}(f_0)/2) = d_0 \cdot (W / f_0)$ を一定に保つ同期カメラ距離を $d(f) = d_0 \cdot (f / f_0)$ と算出する。
  - 現在焦点距離での被写体画幅 $W_{\text{cur}} = 2 d(f) \tan(\text{HFOV}(f)/2)$ と基準画幅 $W_{\text{subj}}$ の相対誤差は $|W_{\text{cur}} - W_{\text{subj}}| / W_{\text{subj}} < 10^{-6}$ を満たす。
  - 背景の見かけ相対倍率 `bgScaleRatio`: 被写体から背景までの距離差を $\Delta = \max(0.01, d_{\text{bg}} - d_0)$ としたとき、背景の実距離は $d_{\text{bg}}(f) = d(f) + \Delta$、基準比での見かけ角倍率（被写体幅基準）は $\frac{d_{\text{bg}}(f_0)}{d_{\text{bg}}(f)} \cdot \frac{d(f)}{d(f_0)}$ と定義する（広角で引き／望遠で寄るほど背景の遠近スケールが単調変化し、基準焦点距離 $f = f_0$ で厳密に `1.0`）。
  - 計算した同期距離は実効焦点距離・被写界深度検証にも明示的に出力する（`effectiveCameraDistanceM`）。
- **AOV マルチパス合成エネルギー＆Z-Depth フォグ総合監査（`"pass" | "warn" | "fail"`）**:
  - 基準反射率モデル（標準拡散 0.60・鏡面反射 0.25・環境遮蔽補正）と重みから合成輝度寄与（`diffuseEnergy`, `specularEnergy`, `emissionEnergy`, `totalCompositeEnergy`）および Z-Depth 減衰率（被写体位置・背景位置でのフォグ係数 `fogAtFocus`, `fogAtBackground`）を算出する。
  - 判定閾値:
    - エネルギー破綻 / 極端白飛び（`totalCompositeEnergy > 2.2` または `emissionWeight > 1.5` または `diffuse + specular > 2.8`）→ `fail`
    - 発光・反射過多警告（`totalCompositeEnergy > 1.25` または `diffuse + specular > 1.8` または `emissionWeight > 0.6`）→ `warn`
    - ピント破綻（`focusDistanceM` が近遠限界外、または `backgroundDistanceM <= focusDistanceM`）→ `fail`
    - ドリーズーム同期距離が極端（`< 0.3m` または `> 100m`）→ `warn`（`< 0.15m` 等の物理破綻は `fail`）
    - Z-Depth フォグ範囲逆転・近接過剰（`zFogFarM <= zFogNearM` → `fail`、`fogAtFocus > 0.35` → `warn`、`fogAtFocus > 0.70` → `fail`）
    - いずれも該当しない場合 → `pass`
- **6 種プロ撮影見本**:
  1. `s35_cinema_50mm`（Super35 標準 50mm T2.8 → `pass`）
  2. `ff_portrait_85mm_f14`（FullFrame 浅被写界深度 85mm f/1.4 → `pass`）
  3. `vertigo_dolly_zoom`（ドリーズーム同期演出 → `pass`）
  4. `imax_epic_wide`（IMAX 70mm 広角 28mm 過焦点 → `pass`）
  5. `aov_overdrive_warn`（AOV 発光・反射過多警告 → `warn`）
  6. `optics_clip_fail`（AOV 極端白飛び・ピント破綻 → `fail`）

## セキュリティ・サニタイズ・永続化・UI 契約
- **厳格 JSON スキャナ（再帰なし状態機械・極深非 StackOverflow）**:
  - UTF-8 1 MiB（単一パック `1,048,576` B、ストレージ `4,194,304` B）を BOM 除去**前**に検査。
  - 先頭の**単一** `\uFEFF` のみ除去し、BOM のみ・二重 BOM・本文中の生または `\uXXXX` エスケープ `\uFEFF` は拒否する。
  - 深さ 16（葉あり）を受理し、深さ 17 および未閉鎖の深さ超過を即拒否。ノード上限（単一パック `10,000` / ストレージ `100,000`）。
  - キー短縮エスケープ（`\b`/`\f`/`\n`/`\r`/`\t`）および値の `\b`/`\f`・制御文字・孤立サロゲート・重複復号キー・汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `hasOwnProperty` / `toString` / `valueOf`、`\uXXXX` 含む）・単一パック内 `__quarantined`・末尾ゴミ・非有限数（`1e309` / `-1e309` 等）を拒否。
- **CSV 書き出し**: 単一先頭 `\uFEFF` BOM。数式先頭判定の不可視スキップに ASCII 半角スペース `0x0020` と `0x2060` を含め、`\t`/`\r`/`\n` はスキップしない。純負数（例: `-1.25`）は `'` を付けず保持。単一パス `/gi` でローカルパス（`file://[^\s"'<>]*` 含む）を除去しつつ `https?://`・`v1.0`・`1/2` を保持。
- **Markdown 書き出し**: 先にローカルパス除去 → HTML 参照復号（`amp`/`colon`/`tab`/`newline`/`nbsp`/サロゲート参照/二重参照/C0-C1）＋不可視除去（`0x2060..0x2069` 含む）を最大 8 回反復（収束しなければ fail-closed 遮断）→ 危険スキーム遮断 → `<` 等エスケープ → 非有限値は `"—"`。
- **SVG 書き出し（2 種）**: HEX 色のみ解決し `var(` / `url(` / `<clipPath` / `<script` / `on*=` ゼロ。XML 5 文字エスケープ、`DOMParser` で `parsererror` ゼロ。
- **ストア（`cinemaCameraOpticsAovStore.ts`）**:
  - `projectId` 可逆タグ付き分離 `localStorage` キー（通常/隔離キー分離）、`useSyncExternalStore` 参照安定、50 段 Undo/Redo。
  - `hydrateFromStorage` で隔離キーも非破壊復元し、解除時クリア＆リロード往復維持、SSR ガード（`!storage` 安全）。
  - 全書込経路＋`clearTopLevelCorruption()` のサイレントリードバック不一致を含む完全両キー 3 点ロールバック（`lastError = prevLastError` 無条件復元＋`prevRawCache` 復元）。
  - 未ハイドレート＆`prevRead` 失敗時早期拒否、`Map` + `Object.create(null)` + `Object.hasOwn`、合算 4 MiB・100,000 ノード書込前検査。
- **パネル UI（`CinemaCameraOpticsAovStudioPanel.tsx`）**:
  - 初期折りたたみ（折りたたみ時は `localStorage.setItem` / `removeItem` 0 回）。
  - 隔離/破損バナー＆解除確認モーダル常時可視（親 `disabled={true}` 時も表示維持＆ボタンのみ無効）。
  - 単一 `role="alert"` 排他＋`role="status"`。
  - 確認モーダル同一バッチ 2 連打防止（`WeakSet` / 閉鎖までロック保持）、LIFO Escape 積層（`window.addEventListener("keydown")` ゼロ）。
  - `FileReader` 世代管理・`abortActiveReader()` 前の `selectedFile` 先行退避・リーダー単位 `WeakSet<FileReader>` 自己中断管理・保護遷移時中断・`onload` 最新保護状態/`isOpenRef`/`string` 再検査。
  - `blob:` 3 点検証＆`try/finally`＆不正 URL 非 revoke。
  - ボタン両側ガード＆IME/repeat/修飾キー非遮断（`blockedKeyTargetRef`＋`consumeBlockedKeyClick`＋`defaultPrevented === false`＋`keyup`/`blur`/`pointerdown` 解除）。

## 受入テストシナリオ（S1〜S7）
- **S1（5 種センサー・画角・35mm 換算・物理 DoF・単調性）**: 全 5 種センサーの寸法・CoC・HFOV/VFOV/DFOV・35mm 換算・過焦点・近点/遠点/無限遠遷移を検証。焦点距離増加で HFOV/VFOV 厳密単調減少、F 値増加で近点単調減少＆遠点/DoF 単調増加を定量確認。
- **S2（ドリーズーム同期＆背景倍率＆6 種見本）**: ドリーズーム有効時に焦点距離変更前後で被写体画幅比率誤差 `< 1e-6` かつ `bgScaleRatio` の単調変化を検証。6 種見本が期待通り `pass` / `pass` / `pass` / `pass` / `warn` / `fail` を返すこと、`backgroundDistanceM <= focusDistanceM` / `zFogFarM <= zFogNearM` 相互検証を確認。
- **S3（2 種 SVG ＆ 4 形式書き出し＆サニタイズ）**: 俯瞰視錐台＆DoF 図と AOV＆Z-Depth フォグ図 SVG の `var(` / `url(` / `<clipPath` / `<script` / `on*=` ゼロ・`DOMParser` 正常、CSV（単一 BOM・`0x0020`/`0x2060` スキップ・`\t`/`\r`/`\n` 非スキップ・純負数保持・`file://` 除去・`https?://`/`v1.0`/`1/2` 保持）、Markdown（パス先除去・HTML 参照反復復号 8 回・fail-closed・`<` エスケープ・非有限 `"—"`）を検証。
- **S4（厳格 JSON スキャナ）**: 1 MiB BOM 前検査・単一 BOM 除去・BOM のみ/二重 BOM/生・エスケープ `\uFEFF` 拒否・深さ 16 葉あり受理/17 拒否・未閉鎖深さ超過即拒否・10,000 ノード・キー短縮エスケープ＆値 `\b`/`\f` 拒否・制御文字/孤立サロゲート・重複復号キー・汚染キー 6 種 `\uXXXX` 含む・末尾ゴミ・極深非 SO・`__quarantined`・`1e309` を網羅検証。
- **S5（ストア永続化・隔離・両キー 3 点ロールバック）**: `projectId` 分離（可逆タグ）・50 段 Undo/Redo・同値変更非積載・隔離キー非破壊復元＆解除後リロード往復維持・SSR 安全・通常書込＆`clearTopLevelCorruption()` でのサイレントリードバック不一致時の両キー復元＆`lastError`/`prevRawCache` 復元・合算 4 MiB / 100,000 ノード事前拒否・未ハイドレート＆`prevRead` 失敗早期拒否を検証。
- **S6（React 19 `createRoot` + `<StrictMode>` 実 DOM 検証）**: 初期折りたたみ時 `setItem`/`removeItem` 0 回、展開→プリセット切替→Undo/Redo→親 `disabled={true}` 下の隔離バナー表示＆ボタン無効、単一 `role="alert"`、確認モーダル 2 連打防止・LIFO Escape・`window.addEventListener("keydown")` 0 回、`FileReader` 競合/自己 abort/保護遷移/`onload` 再検査、`blob:` 3 点検証、`blockedKeyTargetRef` IME/repeat/修飾キー非遮断を検証。
- **S7（静的テーマ規約＆既存パネル非破壊）**: `CinemaCameraOpticsAovStudioPanel.tsx` に直色・`rgba(`・`10px` 未満・`disabled:opacity-(!=100)`・`truncate`・`maxLength=` がゼロであること、および既存 `scene3d-camera-aov-1264.test.ts`・`scene3d-studio-qa-1208.test.ts` の完全通過を確認。
