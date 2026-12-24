# シナリオ: シネマカメラ光学・被写界深度・ドリーズーム連動＆AOV マルチパス合成エネルギー整合スタジオ (#1369)

## 対象 Issue
- Issue #1369: 3D演出やコンポジット担当者が映画用カメラのセンサー画角・被写界深度・ドリーズーム連動と素材別パス合成の整合を事前検証できない
- **スコープ分担（カメラ軌道）**: Issue #1369 クローズ条件のうち「カメラ軌道」の編集・再生は直上の既存「多点カメラ軌道スタジオ」（`Scene3DCameraAovPanel`）で担保する。本パネルは映画用センサー画角・物理被写界深度・ドリーズーム同期・AOV 合成エネルギー＆Z-Depth フォグ監査・2 種確認図・保存／4 形式書き出し／隔離復旧を担当する。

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

### 2. 入力範囲・相互検証・評価エラーの境界（厳密分離）
- **単一項目範囲検証（スキーマ／JSON パック境界で原子拒否 `{ ok: false, error }`）**:
  - `sensorId`: 上記 5 種 enum のみ
  - `presetId`: 下記 6 種 enum または `"custom"`（未知文字列拒否）
  - `focalLengthMm`: 有限数 `[12, 300]` (mm)
  - `apertureFStop`: 有限数 `[1.0, 22.0]` (f/T 値)
  - `focusDistanceM`: 有限数 `[0.3, 100.0]` (m)
  - `backgroundDistanceM`: 有限数 `[1.0, 200.0]` (m)
  - `dollyZoomEnabled`: boolean（非 boolean 拒否）
  - `dollyBaseFocalMm`: 有限数 `[12, 300]` (mm)
  - `dollyBaseDistanceM`: 有限数 `[0.3, 100.0]` (m)
  - `aovDiffuseWeight`: 有限数 `[0, 2]`
  - `aovSpecularWeight`: 有限数 `[0, 2]`
  - `aovEmissionWeight`: 有限数 `[0, 2]`
  - `aovAoStrength`: 有限数 `[0, 1]`
  - `zFogNearM`: 有限数 `[0.5, 100.0]` (m)
  - `zFogFarM`: 有限数 `[1.0, 300.0]` (m)
  - `zFogDensity`: 有限数 `[0, 1]`
- **相互検証エラーの境界（一意に分離）**:
  - **`validateCinemaCameraOpticsInput` / `parseCinemaCameraOpticsJsonPack`（入力・読込境界）**: 単一項目範囲外・型不正に加えて、**`backgroundDistanceM <= focusDistanceM`** および **`zFogFarM <= zFogNearM`**（および `dollyZoomEnabled === true` 時の **`backgroundDistanceM <= dollyBaseDistanceM`**）は `{ ok: false, error }` で原子拒否する。UI 入力欄では一時的な違反入力を直前の正常ストア状態へ書き込まず、`role="alert"` と `aria-invalid="true"` で理由を提示する。
  - **`evaluateCinemaCameraOptics`（評価・監査エンジン）**: 既に単一範囲が正であれば（例: テストや `optics_clip_fail`、あるいは外部計算呼出から直接相互違反値が渡された場合でも）例外を投げず評価結果を返却し、以下の監査ルールに従って **`auditStatus: "fail"`** および具体的な `auditIssues[]` を返す。ドリーズーム同期距離 `d(f)` が有効入力範囲 `[0.3, 100.0]` を超える（例: `f0=12, d0=100, f=300` → `d(f)=2500m`）場合は入力検証エラーにせず、評価・監査側で `warn` / `fail` 判定する。

### 3. 画角・35mm 水平画角換算・物理被写界深度・単調性契約
- **画角・35mm 水平画角換算**:
  - $\text{HFOV} = 2\arctan(W / (2f)) \cdot (180 / \pi)$
  - $\text{VFOV} = 2\arctan(H / (2f)) \cdot (180 / \pi)$
  - $\text{DFOV} = 2\arctan(D / (2f)) \cdot (180 / \pi)$
  - $f_{35} = f \cdot (36 / W)$（**35mm フルサイズ水平画角換算**。対角換算ではない）
- **ドリーズーム有効時の実効カメラ距離（`effectiveCameraDistanceM`）**:
  - `dollyZoomEnabled === false`: $d_{\text{eff}} = s$（`focusDistanceM`）、$d_{\text{bg,eff}} = d_{\text{bg}}$（`backgroundDistanceM`）
  - `dollyZoomEnabled === true`:
    - 基準被写体画幅: $W_{\text{subj}} = 2 d_0 \tan(\text{HFOV}(f_0)/2) = d_0 \cdot (W / f_0)$
    - 同期カメラ距離: $d_{\text{eff}} = d(f) = d_0 \cdot (f / f_0)$
    - 被写体画幅誤差: `subjectWidthRatioError` $= |2 d(f) \tan(\text{HFOV}(f)/2) - W_{\text{subj}}| / W_{\text{subj}} < 10^{-6}$
    - 背景距離差（`backgroundDistanceM > dollyBaseDistanceM` 前提。万一直接呼出で `<=` の場合は `bgGapInvalid = true` とし監査 `fail`、計算上は安全下限 `0.01m` を使用）: $\Delta = d_{\text{bg}} - d_0$
    - 実効背景距離: $d_{\text{bg,eff}} = d(f) + \max(0.01, \Delta)$
    - **背景見かけ相対倍率 `bgScaleRatio`**:
      $$\text{bgScaleRatio} = \frac{d_{\text{bg}}(f_0)}{d_{\text{bg,eff}}} \cdot \frac{d_{\text{eff}}}{d_0} = \frac{(d_0 + \max(0.01, \Delta)) \cdot (f / f_0)}{d_0 \cdot (f / f_0) + \max(0.01, \Delta)}$$
      - 向きを厳密固定: $f = f_0$ で厳密に `1.0`、**望遠化（$f > f_0$）で背景圧縮拡大（`> 1.0`）**、**広角化（$f < f_0$）で背景縮小（`< 1.0`）**。
- **物理被写界深度（薄いレンズ近似、単位統一 mm→m、ピント対象距離は常に $s_{\text{eff}} = d_{\text{eff}}$）**:
  - $s_{\text{mm}} = s_{\text{eff}} \cdot 1000$
  - 過焦点距離: $H_{\text{mm}} = \frac{f^2}{N \cdot c} + f$, $H = H_{\text{mm}} / 1000$
  - **`s_mm <= f` ガード（物理フォーカス不能）**:
    - 焦点距離以上の接写ができない物理境界（例: `f=300mm, s=0.3m` で `s_mm === f`）では `focusPhysicallyInvalid = true`、`nearFocusM = f / 1000`、`farFocusM = f / 1000`、`farFocusInfinite = false`、`dofWidthM = 0` とし、監査で必ず `fail` を発行する。
  - **`s_mm > f` の通常域**:
    - 近点分母: $\text{den}_n = H_{\text{mm}} + (s_{\text{mm}} - f)$（`den_n <= 0` の防御分岐は `focusPhysicallyInvalid = true` で `fail`）
    - 近側ピント限界: $D_n = \frac{H_{\text{mm}} \cdot s_{\text{mm}}}{\text{den}_n} / 1000$
    - 遠点分母: $\text{den}_f = H_{\text{mm}} - (s_{\text{mm}} - f)$
    - $s_{\text{mm}} \ge H_{\text{mm}}$ または $\text{den}_f \le 0$ のとき、`farFocusInfinite: true`, `farFocusM: null`, `dofWidthM: null`
    - それ以外のとき、`farFocusInfinite: false`, $D_f = \frac{H_{\text{mm}} \cdot s_{\text{mm}}}{\text{den}_f} / 1000$, `dofWidthM = D_f - D_n`
- **単調性保証**:
  - 他条件固定で `focalLengthMm` を増加 → `hfovDeg` / `vfovDeg` / `dfovDeg` が厳密単調減少。
  - 他条件固定（かつ `s_mm > f`）で `apertureFStop` を増加（絞る） → `nearFocusM` が単調減少、`farFocusM`（または無限遠への遷移）および `dofWidthM` が単調増加。

### 4. AOV マルチパス合成エネルギー＆Z-Depth フォグ厳密式・監査ルール
- **基準反射率・厳密エネルギー式（すべて有限値、`-0` 正規化）**:
  - 基準拡散反射率 $R_d = 0.60$、基準鏡面反射率 $R_s = 0.25$
  - 環境遮蔽（AO）減衰係数: $\text{aoFactor} = 1.0 - 0.5 \cdot \text{aovAoStrength}$（`aovAoStrength: 0..1` → `1.0..0.5`、**拡散光寄与にのみ乗算**）
  - `diffuseEnergy` $= R_d \cdot \text{aovDiffuseWeight} \cdot \text{aoFactor}$
  - `specularEnergy` $= R_s \cdot \text{aovSpecularWeight}$
  - `emissionEnergy` $= \text{aovEmissionWeight}$（自己発光は反射率非乗算で直接加算）
  - `rawWeightSum` $= \text{aovDiffuseWeight} + \text{aovSpecularWeight}$（生重み和、範囲 `0..4.0`）
  - `totalCompositeEnergy` $= \text{diffuseEnergy} + \text{specularEnergy} + \text{emissionEnergy}$
- **Z-Depth フォグ厳密式（線形ランプ × 密度）**:
  - `zFogFarM <= zFogNearM` のとき: `fogRangeInvalid = true`, `fogAtFocus = 1.0`, `fogAtBackground = 1.0`
  - `zFogFarM > zFogNearM` のとき: 任意距離 $d$ に対して
    $$\text{fog}(d) = \text{clamp}\left(\frac{d - z_{\text{near}}}{z_{\text{far}} - z_{\text{near}}}, 0, 1\right) \cdot \text{zFogDensity}$$
  - `fogAtFocus` $= \text{fog}(d_{\text{eff}})$、`fogAtBackground` $= \text{fog}(d_{\text{bg,eff}})$
- **総合監査判定（優先順位: `fail` > `warn` > `pass`）**:
  - **`fail` 条件**:
    1. `focusPhysicallyInvalid === true`（`d_eff * 1000 <= focalLengthMm` または近点分母 `<= 0`）
    2. `bgGapInvalid === true`（非ドリー時 `backgroundDistanceM <= focusDistanceM`、ドリー時 `backgroundDistanceM <= dollyBaseDistanceM`）
    3. `fogRangeInvalid === true`（`zFogFarM <= zFogNearM`）
    4. ドリーズーム有効時に $d_{\text{eff}} < 0.15\text{m}$ または $d_{\text{eff}} > 500\text{m}$（物理カメラ配置破綻）
    5. `totalCompositeEnergy > 2.2` または `aovEmissionWeight > 1.5` または **`rawWeightSum > 2.8`**（生重み和）
    6. `fogAtFocus > 0.70`（被写体コントラスト喪失）
  - **`warn` 条件（`fail` 非該当時）**:
    1. `totalCompositeEnergy > 1.25` または **`rawWeightSum > 1.8`**（生重み和）または `aovEmissionWeight > 0.6`
    2. ドリーズーム有効時に $d_{\text{eff}} < 0.3\text{m}$ または $d_{\text{eff}} > 100\text{m}$
    3. `fogAtFocus > 0.35`
  - **`pass`**: 上記いずれにも該当しない場合

### 5. 6 種プロ撮影見本の具体パラメータ（全確定値）
| `id` | `sensorId` | `f` (mm) | `N` | `s` (m) | `d_bg` (m) | `dolly` (`f0`, `d0`) | `diff` / `spec` / `emit` / `ao` | `fog` (`near`, `far`, `dens`) | 期待判定 |
|---|---|---|---|---|---|---|---|---|---|
| `s35_cinema_50mm` | `super35` | 50 | 2.8 | 4.0 | 18.0 | off (50, 4.0) | 1.0 / 0.7 / 0.1 / 0.3 | 12 / 80 / 0.25 | `pass` (`rawWeightSum=1.70`, `total=0.785`) |
| `ff_portrait_85mm_f14` | `full_frame` | 85 | 1.4 | 2.5 | 12.0 | off (85, 2.5) | 1.0 / 0.75 / 0.05 / 0.25 | 10 / 60 / 0.2 | `pass` (`rawWeightSum=1.75`, `total=0.7625`) |
| `vertigo_dolly_zoom` | `super35` | 85 | 4.0 | 5.0 | 25.0 | **on (35, 5.0)** | 1.0 / 0.6 / 0.0 / 0.3 | 20 / 90 / 0.25 | `pass` (`rawWeightSum=1.60`, `d_eff=12.14m`, `bgScaleRatio=1.889>1.0`) |
| `imax_epic_wide` | `imax_70mm` | 28 | 11.0 | 15.0 | 120.0 | off (28, 15.0) | 1.0 / 0.6 / 0.05 / 0.2 | 40 / 220 / 0.35 | `pass` (`rawWeightSum=1.60`, `farFocusInfinite: true`) |
| `aov_overdrive_warn` | `super35` | 35 | 2.8 | 5.0 | 20.0 | off (35, 5.0) | 1.3 / 0.8 / 0.75 / 0.1 | 15 / 70 / 0.3 | `warn` (`rawWeightSum=2.10>1.8`, `emit=0.75>0.6`, `total=1.691`) |
| `optics_clip_fail` | `full_frame` | 50 | 2.0 | 3.5 | 16.0 | off (50, 3.5) | 1.8 / 1.6 / 1.9 / 0.0 | 10 / 60 / 0.4 | `fail` (`rawWeightSum=3.40>2.8`, `emit=1.9>1.5`, `total=3.38>2.2`) |

※ 全 6 見本が単一項目範囲および相互検証を通過する有効入力であり、`optics_clip_fail` も入力拒否に頼らず到達可能なエネルギー破綻で確実に `fail` となる。

## セキュリティ・サニタイズ・永続化・UI 契約
- **厳格 JSON スキャナ（再帰なし状態機械・極深非 StackOverflow）**:
  - UTF-8 実バイト長（`TextEncoder` 基準、フォールバック手動計算）上限（単一パック `1,048,576` B、ストレージ `4,194,304` B）を BOM 除去**前**に検査。
  - 先頭の**単一** `\uFEFF` のみ除去し、BOM のみ・二重 BOM・本文中の生または `\uXXXX` エスケープ `\uFEFF` は拒否。
  - 深さ基準: ルート `{}` の突入で深さ `1`（コンテナ `{`/`[` 突入時 `depth + 1 > maxDepth` で即拒否）。深さ `16`（葉値あり）を受理し、深さ `17` および未閉鎖の深さ超過を即拒否。ノード数はコンテナ＋葉の合計（単一パック `10,000` / ストレージ `100,000`）。
  - 文字列内制御文字（生 `U+0000..U+001F`/`U+007F` および `\u0000..\u001F`/`\u007F`）、キー短縮エスケープ 5 種（`\b`/`\f`/`\n`/`\r`/`\t`）、値の `\b`/`\f`、孤立サロゲート（生＆`\uXXXX`、正規サロゲートペアは許容）、重複復号キー（`\u0061` vs `a` 等）、汚染キー 6 種（`__proto__` / `constructor` / `prototype` / `hasOwnProperty` / `toString` / `valueOf`、`\uXXXX` 含む）、単一パック内の **`__quarantined`（ルート／ネスト・`\u005f\u005fquarantined` 含む）**、末尾ゴミ、RFC 8259 不正数値（`01`/`+1`/`1.`/`1e+`/`NaN`/`Infinity`/`1e309`/`-1e309`）、未知キー、非 boolean フラグを拒否。
- **CSV 書き出し**:
  - 最終先頭に単一 `\uFEFF` BOM、CRLF 区切り、RFC 4180 クォート。
  - **処理順**: ① 単一パス `/gi` ローカルパス除去（`file://[^\s"'<>]*`、`/Users/...`, `/home/...`, `/tmp/...`, `/var/...`, `/private/...`, `/opt/...`, `/etc/...`, Windows `C:\...` / `C:/...`, UNC `\\host\share\...` を `[local-path-removed]` 置換しつつ、`https?://`・`v1.0`・`1/2`・カメラ表記 `f/1.4`・`f/2.8`・`1/48s` を保持）→ ② 数式先頭判定 → ③ RFC 4180 クォート。
  - 数式先頭文字は `= + - @ ＝ ＋ － ＠ \t \r \n`。先頭不可視スキップ対象は ASCII 半角スペース `0x0020`・`0x2060`・`\uFEFF`・`0x00A0`・`0x3000`・`0x200B..0x200F`・`0x2061..0x2069`（`\t`/`\r`/`\n` は**スキップしない**）。純負数（例: `-1.25`、`/^-?(?:\d+\.?\d*|\.\d+)$/`）は `'` を付けず保持。非有限値は `"—"` 出力。
- **Markdown 書き出し**:
  - **処理順**: ① ローカルパス除去（CSV と同基準、`https?://`/`v1.0`/`1/2`/`f/1.4`/`1/48s` 保持）→ ② HTML 参照復号（`&amp;`/`&colon;`/`&tab;`/`&newline;`/`&nbsp;`・10進/16進数値参照［セミコロン無し含む `&#58`/`&#x3a`］・サロゲート参照・二重参照・C0-C1）＋不可視除去（`0x0000..0x001F`/`0x007F..0x009F`/`0xFEFF`/`0x00A0`/`0x3000`/`0x200B..0x200F`/`0x2060..0x2069`）を**最大 8 回反復**。8 回目でなお変化が続く場合は **fail-closed 固定プレースホルダ `"[blocked-content]"`** を返す → ③ 危険スキーム（`javascript:` / `vbscript:` / `data:` / `file:`）を `"[blocked-scheme]:"` へ置換 → ④ 単一パスエスケープ（`\` `&` `<` `>` `|`）→ ⑤ 非有限値は `"—"`。
- **SVG 書き出し（2 種）**:
  - ① 俯瞰カメラ視錐台・近点/遠点 DoF ゾーン・被写体＆背景距離・ドリーズーム比較図、② AOV マルチパス合成エネルギー寄与バー＆Z-Depth フォグ減衰プロファイル図。
  - すべて解決済み HEX 色のみ（未解決時フォールバック HEX を保持）。`xmlns="http://www.w3.org/2000/svg"`・`viewBox` 必須。`var(` / `url(` / `<clipPath` / `<script` / `<foreignObject` / `<image` / `<use` / `href=` / `xlink:href=` / `style=` / `on*=` / `javascript:` / `data:` / `NaN` / `Infinity` すべてゼロ。XML 5 文字エスケープ、`DOMParser` で `parsererror` ゼロ。
- **ストア（`cinemaCameraOpticsAovStore.ts`）**:
  - `projectId` 可逆タグ付き分離 `localStorage` キー（通常キー＋隔離キーを完全分離し、`null` vs `"null"` vs `""` や `"a:b"` vs `"a_b"` が絶対衝突しない可逆エンコード）。
  - `useSyncExternalStore` 参照安定、作品ごと 50 段 Undo/Redo（51 回目で最古破棄、同値変更は履歴非積載、新規変更時は Redo スタッククリア）。
  - `hydrateFromStorage` で通常キー＋隔離キーを非破壊復元し（通常キー破損＋既存隔離キー併存時も隔離キーを消去せず保持）、解除時は隔離キーをクリアしてリロード往復維持。SSR 安全（`!storage` 時は例外なし＋`hydrated = true`）。
  - 合算 **4 MiB（4,194,304 B）＆ 100,000 ノード** 書込前検査は当該 `projectId` の通常キー＋隔離キー合算値に対して実施。
  - 全書込経路（`commitMutation` / `undo` / `redo` / `clearProjectQuarantine` / `clearTopLevelCorruption`）で **両キー 3 点ロールバック**: 事前 `prevRaw`（`null` の場合は `removeItem` 復元、`"null"` 文字列書込禁止）と `prevRawCache`・`lastError = prevLastError`・`quarantined`・`history` を無条件復元し、サイレントリードバック不一致・書込例外・二次例外耐性を保証。未ハイドレート＆`prevRead` 失敗時は早期拒否。
  - `Map` + `Object.create(null)` + `Object.hasOwn` で汚染キー 6 種安全。
- **パネル UI（`CinemaCameraOpticsAovStudioPanel.tsx`）**:
  - 初期折りたたみ。マウント時は**読取専用** `hydrateFromStorage`（`getItem` のみ）を実行し、`localStorage.setItem` / `removeItem` を **0 回** に保ちつつ、**展開前から隔離/破損バナーを常時可視**にする。
  - 親 `disabled={true}` 時も隔離/破損バナーと確認モーダルの表示を維持し、操作ボタン（展開トグル・編集・確定・解除ボタン）は `disabled` 属性＋ハンドラ早期 return の両側ガードで無効化する。
  - 単一 `role="alert"` 排他（優先順位: ストレージ破損/隔離エラー ＞ 操作/読込エラー ＞ 入力検証エラー）＋非エラー時 `role="status"`。
  - 確認モーダル: 同一バッチ 2 連打防止（`WeakSet` / 閉鎖までロック保持）、`registerModalEscapeHandler` による LIFO Escape 積層（IME 変換中の Escape 非閉鎖、`window.addEventListener("keydown")` ゼロ）。
  - `FileReader` 世代管理: `abortActiveReader()` 前の `selectedFile` 先行退避、リーダー単位 `WeakSet<FileReader>` 自己中断管理、古い中断リーダーの `onerror`/`onabort` による状態上書き抑止、保護遷移（作品切替/disabled/unmount）時中断、`onload` 最新保護状態/`isOpenRef`/`typeof result === "string"` 再検査、同一ファイル再選択対応（`input.value = ""`）。
  - `blob:` 3 点検証（① `blob:` 形式確認・生成、② 成功/例外時の単一 `revokeObjectURL`［不正 URL は非 revoke かつ `anchor.click()` 非実行］、③ アンマウント時未回収 URL 回収）＋`try/finally`。
  - ボタン両側ガード＆IME/repeat/修飾キー非遮断（`blockedKeyTargetRef`＋`consumeBlockedKeyClick`＋`defaultPrevented === false`＋`keyup`/`blur`/`pointerdown` 解除、`window.addEventListener("keydown")` ゼロ）。

## 受入テストシナリオ（S1〜S7）
- **S1（5 種センサー・画角・35mm 水平換算・物理 DoF・単調性・`s <= f` 境界）**: 全 5 種センサーの寸法・CoC・HFOV/VFOV/DFOV・35mm 水平画角換算・過焦点・近点/遠点/無限遠遷移を検証。焦点距離増加で HFOV/VFOV/DFOV 厳密単調減少、F 値増加（`s_mm > f`）で近点単調減少＆遠点/DoF 単調増加、`f=300mm, s=0.3m` で `focusPhysicallyInvalid`＆監査 `fail` を確認。
- **S2（ドリーズーム同期＆背景倍率方向＆AOV/フォグ厳密式＆6 種見本）**: `vertigo_dolly_zoom` 等で焦点距離変更前後（`f=35` 基準、`f=24` 広角化→`bgScaleRatio < 1.0`、`f=35`→`=== 1.0`、`f=85` 望遠化→`bgScaleRatio > 1.0`）の被写体画幅比率誤差 `< 1e-6` を検証。AOV 厳密式（`aoFactor = 1 - 0.5*ao`、`rawWeightSum`、線形フォグ）、監査優先順位（`fail > warn > pass`）、6 種見本が `pass/pass/pass/pass/warn/fail`（入力境界は全件合格・`optics_clip_fail` はエネルギー破綻で `fail`）、相互検証境界（`parse` 拒否 vs `evaluate` `fail`、ドリー時 `d_bg <= d0` 検証）を確認。
- **S3（2 種 SVG ＆ 4 形式書き出し＆サニタイズ）**: 2 種 SVG の `xmlns`・`viewBox`・HEX 解決・禁止要素/属性/スキーム/`NaN`/`Infinity` ゼロ・`DOMParser` 正常、CSV（単一 BOM・パス先除去→数式検査・`0x0020`/`0x2060` スキップ・`\t`/`\r`/`\n` 非スキップ・純負数保持・`file://` 除去・`https?://`/`v1.0`/`1/2`/`f/1.4`/`1/48s` 保持・非有限 `"—"`）、Markdown（パス先除去・HTML 参照［セミコロン無し含む］反復復号最大 8 回・非収束 `"[blocked-content]"`・危険スキーム遮断・`<` 等エスケープ・非有限 `"—"`）を検証。
- **S4（厳格 JSON スキャナ）**: 1 MiB UTF-8 実バイト BOM 前検査・単一 BOM 除去・BOM のみ/二重 BOM/本文生＆エスケープ `\uFEFF` 拒否・深さ 16 葉あり受理/17 拒否・未閉鎖深さ超過即拒否・10,000 ノード・キー短縮 5 種＆値 `\b`/`\f` 拒否・制御文字/孤立サロゲート・重複復号キー（`\u0061` 等）・汚染キー 6 種 `\uXXXX` 含む・単一パック `__quarantined`（ネスト＆`\u005f\u005fquarantined` 含む）・不正数値（`01`/`+1`/`1.`/`1e+`/`1e309`/`-1e309`）・未知キー・非 boolean・末尾ゴミ・極深非 SO を網羅検証。
- **S5（ストア永続化・可逆タグ分離・隔離・両キー 3 点ロールバック）**: `null`/`"null"`/`""`・`"a:b"`/`"a_b"` 非衝突、作品別 50 段 Undo/Redo・51 件目破棄・同値非積載・新規変更時 Redo クリア、隔離キー非破壊復元（通常キー破損＋既存隔離キー併存含む）＆解除後リロード往復維持・SSR 安全、通常書込＆`clearTopLevelCorruption()` のサイレントリードバック不一致／例外時の両キー復元（不在キーは `removeItem`）＆`lastError`/`prevRawCache`/`quarantined`/`history` 完全復元、合算 4 MiB / 100,000 ノード書込前拒否、未ハイドレート＆`prevRead` 失敗早期拒否を検証。
- **S6（React 19 `createRoot` + `<StrictMode>` 実 DOM 検証）**: 初期折りたたみ時 `setItem`/`removeItem` 0 回（読取専用ハイドレートで隔離バナーは展開前でも可視）、展開→プリセット切替→Undo/Redo→親 `disabled={true}` 下の隔離バナー表示維持＆両側ガード、単一 `role="alert"` 優先順位、確認モーダル 2 連打防止・LIFO Escape（IME 非閉鎖）・`window.addEventListener("keydown")` 0 回、`FileReader` 競合/自己 abort/旧エラー非上書き/保護遷移/`onload` 再検査/`input.value=""`、`blob:` 3 点検証、`blockedKeyTargetRef` IME/repeat/修飾キー非遮断を検証。
- **S7（静的テーマ規約＆既存パネル非破壊）**: `CinemaCameraOpticsAovStudioPanel.tsx` に直色（`#...` / `rgb(` / `rgba(`）・`10px` 未満・`disabled:opacity-(!=100)`・`truncate`・`maxLength=`・`bg/border/text-(white|black)` がゼロであること、および既存 `scene3d-camera-aov-1264.test.ts`・`scene3d-studio-qa-1208.test.ts` の完全通過を確認。
