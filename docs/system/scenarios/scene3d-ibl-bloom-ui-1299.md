# シナリオ: 3D 環境照明（IBL）・環境遮蔽（SSAO）・HDR ブルーム／映画調トーン仕上げスタジオ (#1299)

## 対象 Issue
- Issue #1299: 3D演出制作者が3Dスタジオ画面上で環境照明・接地影（SSAO）・発光ブルーム・映画調トーン仕上げを視覚比較しながら調整できない

## 対象利用者・状況・目的
- **利用者**: 3D 商品映像制作者・ロゴ演出担当者・アニメ背景演出者・ルックデブ仕上げ担当者
- **状況**: Shitateya の 3D スタジオ照明タブ内で、スタジオ環境反射（5 種の照明プリセットと水平回転）、奥まった角や接地部の環境遮蔽（SSAO）、強いハイライトの発光滲み（HDR ソフトニーブルーム）、映画調トーン仕上げ（ACES Filmic / Reinhard / Neutral・露出補正）を、ライブプレビューとトーンカーブを見ながら追い込みたい。
- **現状の困りごと**: 既存の照明タブには環境遮蔽・HDR ブルーム・映画調トーン仕上げを前後分割比較しながら調整し、やり直しや設定の保存・共有・書き出しまで一貫完結できる専用スタジオがない。
- **実現したい状態**: 既存照明タブ内の折りたたみスタジオを展開することで、5 種 IBL プリセット＋水平回転＋強度、SSAO、HDR ブルーム、3 種トーンマッピング＋露出補正を専用 PBR 球ライブプレビュー（通常／AO 単体／ブルーム抽出／前後分割比較）とトーンカーブ図・前後輝度指標で確認しながら調整でき、50 段 Undo/Redo・作品別永続化・JSON/CSV/Markdown/SVG 書き出し・厳格検証付き JSON 読込を一貫して完結できる。
- **プレビュー適用範囲の明示**: 本スタジオは **専用 PBR 球リアルタイムプレビュー** 上で IBL / SSAO / HDR ブルーム / トーンマッピングを評価し、既存のメイン 3D ビューポート描画本体（ラスタライザ）には変更を加えない。画面内にもその旨を日本語で明示する。

## 前提条件と設計境界（ZERO-RUST）
- **対象ファイル境界**: フロントエンドのみ（本シナリオ、`src/features/scene3d/scene3dLookDevPostEngine.ts`、`src/features/scene3d/scene3dLookDevPostStore.ts`、`src/features/scene3d/Scene3DLookDevPostPanel.tsx`、`src/features/scene3d/Scene3DStudioPanel.tsx` の最小配線、`src/scenarios/scene3d-ibl-bloom-ui-1299.test.ts`）。Rust・Cargo・`crates/`・`src-tauri/`・`src/generated/bindings.ts`・`Cargo.toml`・`package.json` は一切変更せず、`cargo` も実行しない。
- **他 PR 並行領域の非接触**: `Photo*` / `Cel*` / `Presets*` / `Scopes*` / `Color*` / `Fairlight*` / `Audio*` / `Tracking*` / `Keying*` / `Review*` / `SpeedRamp*` / `LayersPanel.tsx` / `MediaPool*` / `TopBar.tsx` / `Subtitle*` / `Storyboard*` は一切触らない。
- **既存契約の完全非退行**: `Scene3DStudioPanel` の既存タブ配列（`object` / `camera` / `lighting` / `inspect`）、既存 `data-testid`、既存照明リグ・環境映り込み・接地影・`Scene3DCameraAovPanel` および全既存 `src/scenarios/scene3d-*.test.ts` を壊さない。`Scene3DStudioPanelProps` に追加する `lookDevPostStorage` は省略可能（後方互換）。
- **ボーイスカウト判断**: 既存 `Scene3DStudioPanel.tsx` の大規模分割および既存永続化層の移行は本丸目的外の構造整理のため今回は着手せず、新規 3 モジュール（純粋計算エンジン・作品別永続化ストア・専用スタジオパネル）を独立追加し、照明タブ内へ最小配線する。
- **テーマ・レスポンシブ規約**: `src/styles/theme.css` 定義済み CSS 変数のみを使用する。ハードコード色（`#...` / `rgb(` / `rgba(`）・`10px` 未満フォント・`disabled:opacity-*`（`disabled:opacity-100` を除く）・`truncate`・`maxLength=`・`bg/border/text-(white|black)` はゼロ。ダーク 3 サイズ（`1920x1080` / `1280x800` / `390x844`）およびライト `1280x800` で展開時に `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を満たす。

## 定量仕様・数理契約・境界防御規約

### 1. 純粋計算エンジン（`scene3dLookDevPostEngine.ts`）
正本契約は `postprocess_ibl.rs`（`StudioIblPreset`, `SsaoConfig`, `HdrPostprocessConfig`, `ToneMapMode`, `rotate_y`, `extract_bloom_soft_knee`, `tonemap_rgb`, `apply_hdr_postprocess`）に準拠する。

- **5 種 IBL 環境プリセット（`StudioIblPreset`）**:
  - `studio_softbox`（スタジオソフトボックス）
  - `golden_hour`（ゴールデンアワー）
  - `cyberpunk_neon`（サイバーパンクネオン）
  - `overcast_sky`（曇天拡散光）
  - `noir_key`（ノワール強キー）
  - 水平回転 `envRotationDeg`: 有限数 `[0, 360]`。`postprocess_ibl.rs` の `rotate_y` と同一契約で、ユークリッド剰余 `[0, 2π)` へ縮約した `angleRad` に対し `Vec3(d.x * c - d.z * s, d.y, d.x * s + d.z * c)` を適用する。
  - 環境強度 `envIntensity`: UI スライダー／本スタジオ状態範囲 `[0, 3.0]`（正本上限 `16.0` の実用サブセット）。
  - Schlick Fresnel（ラフネス考慮）、UE4/Karis 解析 Split-Sum BRDF 近似、Lagarde/Filament Specular Occlusion、エネルギー保存（`kD + specWeight <= 1.0`、金属度 `1.0` で拡散 `0`）を正本と同一式で計算する。
- **SSAO 設定（正本 `SsaoConfig` との対応明記）**:
  - `enabled`: boolean
  - `radiusPx`: UI／状態範囲 `[1, 32]`（正本 `[1, 64]` の実用サブセット）
  - `bias`: UI／状態範囲 `[0, 0.2]`（正本 `[0, 10]` の実用サブセット）
  - `intensity`: UI／状態範囲 `[0.5, 4.0]`。**正本 `SsaoConfig.power`（指数コントラスト）に 1:1 対応**し、計算式は `rawAo = clamp(1 - occ, 0, 1); ao = normPosZero(clamp(pow(rawAo, intensity), 0, 1))` とする。
  - `rangeCheckDepth`: 既定 `2.0`（正本 `(0.0, 10_000.0]` と整合）。段差エッジの黒ハローを抑制する range check（`|z_c - z_q| >= rangeCheckDepth` で遮蔽寄与を厳密 `0.0`、`[0.5 * range, range]` で `1 - smoothstep` 減衰）を常時適用する。
  - `sampleCount`: 整数 `[4, 64]`（正本 `4..=64` と同一）
  - `bilateralBlurRadius`: 整数 `[0, 4]`（正本 `0..=6` の実用サブセット）
- **HDR ソフトニーブルーム設定（正本 `HdrPostprocessConfig` の実用サブセット）**:
  - `enabled`: boolean
  - `threshold`: UI／状態範囲 `[0.2, 4.0]`（正本 `[0, 1000]`）
  - `softKnee`: UI／状態範囲 `[0, 1.0]`（正本 `[0, 1]` と同一）
  - `intensity`: UI／状態範囲 `[0, 2.0]`（正本 `[0, 10]`）
  - `radiusPx`: UI／状態範囲 `[0, 24]`（正本 `[0, 64]`）
  - `mipLevels`: 整数 `[1, 5]`（正本 `1..=6`）
  - 抽出式は `extract_bloom_soft_knee` に準拠し、抽出後の各チャンネルを `1.0e12` で飽和保護してブラー／ダウンサンプル時の `Inf`/`NaN` 発生を防ぐ。
  - **Straight Alpha 除外契約**: `alpha === 0` の画素はブルーム抽出・平均輝度・ピーク輝度・白飛び率の統計から厳密除外し、常に RGBA `[0, 0, 0, 0]` を出力する。
- **トーンマッピング＆露出補正＆sRGB OETF**:
  - `toneMapMode`: `"aces_filmic" | "reinhard" | "neutral"`
  - `exposureEv`: UI／状態範囲 `[-4, 4]`（正本 `[-16, 16]` の実用サブセット、`2^exposureEv` 倍率、積算結果は `1.0e12` で飽和保護）
  - `aces_filmic`: Narkowicz (2015) `(v*(2.51*v+0.03)) / (v*(2.43*v+0.59)+0.14)`（`+Inf` / `v > 1e12` は `1.0`、`-Inf` / `<= 0` / `NaN` は `0.0`、`-0` は `+0` へ正規化）。
  - `reinhard`: `v / (1 + v)`（同上飽和保護・`-0` 正規化）。
  - `neutral`: Khronos PBR Neutral（`START_COMPRESSION = 0.76`, `DESATURATION = 0.15`、入力 `1e12` 飽和保護・`x < 0.08` のオフセット `x - 6.25 * x * x`・`peak < 0.76` で線形保持・`peak >= 0.76` で圧縮＆彩度落とし・`-0` 正規化）。
  - 全 3 モードは非負入力に対して **単調非減少** を満たす。
  - IEC 61966-2-1 sRGB OETF 変換（`c <= 0.0031308 ? 12.92*c : 1.055*c^(1/2.4) - 0.055`、出力 `[0, 1]`、`-0` 正規化）。正本 `postprocess_ibl.rs` との数値誤差は `<= 1e-5` とする。
- **4 プレビューモード・処理前ベースライン厳密定義・分割比較・指標**:
  - `beauty`（通常仕上げ）/ `ao_pass`（環境遮蔽単体・グレースケール sRGB 出力）/ `bloom_pass`（ブルーム抽出単体・閾値未満は厳密黒 `[0,0,0]`）/ `split_wipe`（前後分割比較、`splitPercent: 0..100`）。
  - **処理前ベースライン（`split_wipe` 左側）の厳密定義**: 同一 IBL プリセット・回転・強度でレンダリングした線形 HDR バッファに対し、**SSAO 無効（`ao = 1.0`）・ブルーム無効・露出 `0 EV`・トーンマップ無し（線形 `[0, 1]` クランプ）→ IEC 61966-2-1 sRGB OETF** を適用した画像とする。右側（処理後）は現在の SSAO・ブルーム・露出・トーンマッピングをすべて適用した `beauty` 画像とする。
  - `split_wipe` では `splitX = Math.round(width * splitPercent / 100)` を境界に、`x < splitX` は処理前ベースライン、`x >= splitX` は処理後 `beauty` と **ビット一致** する（`splitPercent = 0` は全画素処理後、`100` は全画素処理前）。
  - 前後指標（処理前／処理後平均輝度、ピーク HDR 輝度、平均／最小 AO、ブルーム反応画素率、白飛び率、ハイライト圧縮率）を透明背景（`alpha === 0`）を除外した上で有限値のみで算出する。
  - トーンカーブ SVG 座標（`aces_filmic` / `reinhard` / `neutral` 3 曲線＋現在選択モードの露出反映曲線）を viewBox 余白内に収まる有限座標のみで生成する（`NaN` 出力ゼロ）。
- **状態・ラベル検証**:
  - `label`: トリム後 `1..64` 文字、制御文字（`U+0000..U+001F`, `U+007F`）拒否（`<input>` に `maxLength` を付けない）。
  - 一時的な空文字・非数値・範囲外入力に対してはエラー理由（`aria-describedby` 接続）と `aria-invalid="true"` を表示し、直前の正常ストア状態を自己破損させない。

### 2. 厳格 JSON 検証・スキーマ規則・復元上限分離・エクスポート防御
- **単一パック JSON 読込上限**: UTF-8 `<= 1,048,576` B（`1,048,576` 許容 / `1,048,577` 拒否）、ノード数 `<= 10,000`、ネスト深さ `<= 16`（`{` / `[` 突入時に `depth + 1 > maxDepth` で拒否し、未閉鎖・末尾カンマ途切れも拒否）。
- **合算ストレージ復元上限**: UTF-8 `<= 4,194,304` B（4 MiB）、ノード数 `<= 100,000`、ネスト深さ `<= 16`。
- **生テキスト走査（`JSON.parse` 前）**: 単一オブジェクトルートのみ許可、末尾余剰トークン拒否、配列ルート／複数パック連結拒否、配列構文エラー拒否、プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`、`\uXXXX` 復号後含む）拒否、重複復号キー拒否、キー／文字列値内の制御文字（`U+0000..U+001F` / `U+007F`、生・`\uXXXX` 双方）拒否、生＆`\uXXXX` 孤立サロゲート拒否（正規サロゲートペアは許容）、非有限数（`NaN` / `Infinity` / `-Infinity` / `1e309` / `-1e309` 等）拒否。
- **スキーマ検証規則（単一パック JSON は原子拒否）**:
  - ルートおよびネストオブジェクトで未知キーを拒否する（`format`, `version`, `state` のみ）。
  - 未知の `envPreset` / `toneMapMode` / `previewMode`、必須フィールド欠落、非整数／範囲外の `sampleCount` / `mipLevels` / `bilateralBlurRadius`、本スタジオ状態範囲外の全数値、不正 `label`、非 boolean フラグは原子拒否（`{ ok: false, error }`）する。
  - パック取込確定時は **Undo 1 手** で直前状態へ戻せ（Redo 履歴をクリア）、一時入力エラー状態（`aria-invalid`）をリセットする。キャンセル時は状態・履歴・ストレージを一切変更しない。
- **CSV 書き出し**: ローカルパス除去（`http://` / `https://` および拡張子なし `file:///` 後続通常文 `v1.0` / `1/2` を誤削除しない）→ 数式防御（先頭の空白・NBSP `\u00A0`・全角空白 `\u3000`・ゼロ幅 `\u200B-\u200D`・`\t`・`\r`・`\n`・制御文字・混入 BOM `\uFEFF` をスキップした先頭が `=+\-@＝＋－＠` なら `'` 前置）→ RFC 4180 クォート → CRLF → 最終先頭に単一 `\uFEFF` BOM。
- **Markdown 書き出し**: 先にローカルパス除去 → 単一パスエスケープ＆改行無害化＆BOM 混入スキーム遮断＆非有限値 `"—"`（`NaN` 漏洩ゼロ）。
- **SVG 書き出し**: 配色は安全な HEX 解決、全テキスト／属性を XML エスケープ、有限座標ガード（`NaN` 出力ゼロ）。

### 3. ストア永続化・未ハイドレート保護・作品単位隔離・3 点ロールバック（`scene3dLookDevPostStore.ts`）
- `projectId` ごとに名前空間分離し、`useSyncExternalStore` 向けに未変更時は同一スナップショット参照を返す。
- `hydrateFromStorage()` は `if (!storage) return;` の後に `hydrated = true;` を設定する（SSR 安全）。更新・破損確定時はスナップショットキャッシュも整合クリアする。
- `commitMutation` / `undo` / `redo` の先頭で必ず `hydrateFromStorage()` を完了してから `prevBuckets` を退避し、未ハイドレート時の他作品データ上書き消失を防ぐ。
- **50 段 Undo/Redo**: 51 回目の変更時は最古の履歴を破棄して上限 50 件を維持する。**直前状態と完全同値（設定差なし）の変更** は履歴へ積まず Redo スタックも破壊しない。
- **合算ストレージ復元時の作品単位隔離**: トップレベル厳格検証の上で破損した単一作品のみ隔離（既定値＋`loadCorrupted: true`）し、他作品の正常データを保持する。無汚染 `__quarantined` マーカーを保持して隔離中の通常書込をブロックし、**明示解除操作** では当該作品だけを既定値へ初期化して隔離を解除する（他作品の正常データは不変）。汚染／読取不能キーは固定キャッシュで安全に扱う。
- **3 点ロールバック**: `prevReadOk` を分離し、書込例外または読み戻し不一致時は破損生データの保持を優先した上でメモリ・履歴を直前状態へ復元し、ロールバック二次例外は握りつぶす。

### 4. 本物の DOM 検証・キーボード・モーダル・ARIA・ファイル入出力・Blob 安全性
- ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` で以下をスキップなしで実実行検証する:
  - **ARIA 属性契約**: 折りたたみボタン `aria-expanded` / `aria-controls`、プリセット＆プレビューモード `aria-pressed`、入力エラー時 `aria-invalid="true"`＋`aria-describedby`、確認モーダル `role="dialog"` / `aria-modal="true"` / `aria-labelledby`。
  - **LIFO Escape & 作品拘束**: 確認モーダル表示中のみ `registerModalEscapeHandler` を登録。通常時・折りたたみ閉鎖時・アンマウント時は `hasActiveModalEscapeHandler() === false`。確認モーダル表示中に `projectId` が A→B へ切り替わった場合はモーダルを自動キャンセルし、A 向け取込を B へ誤適用させない。
  - **単一 `role="alert"`**: 破損時連続 2 回読取＋StrictMode でもアラートが二重化しない。
  - **`FileReader`**: `1,048,576` B 通過／`1,048,577` B 事前拒否、復号後 UTF-8 バイト再検査、競合／作品切替／無効化／unmount 時の `abort()` 呼び出しと遅着結果無視、自己 abort と外部 `onabort` の分離、空ファイル／空文字の明示エラー。
  - **確認モーダル**: キャンセルで状態・履歴不変、確定ボタン多重発火・連打でも状態更新・履歴積載・書込が **1 回だけ** 実行される（`WeakSet` 防御）。
  - **Blob 書き出し**: `blob:` 3 点検証（生成・単一 `revokeObjectURL`・アンマウント時回収）、`createObjectURL` / `anchor.click()` 例外時の `try/finally` と失敗時成功通知抑止。
  - **キーボード安全性**: IME 変換中・`repeat`・`altKey`・`ctrlKey`・`metaKey` をガード（ボタン発動キー限定で `Ctrl+S` / `Alt+1` / `Cmd+S` を遮断しない、`window.addEventListener("keydown")` 禁止）。

## テスト・受入シナリオ（S1〜S6）
- **S1（数理整合・境界値・Straight Alpha・分割比較）**: 5 種 IBL プリセット、`rotate_y` 符号契約（90° 基準値＋ユークリッド剰余）、SSAO（`power` 指数一致＋`rangeCheckDepth` 黒ハロー抑止）、ブルーム（閾値未満 `0`・`softKnee` 連続遷移・`1e12` 飽和）、3 種トーンマッピング（`aces_filmic` / `reinhard` / `neutral` の単調非減少性・`Neutral` の `x<0.08` & `peak>=0.76` 境界・`-0` 正規化 `Object.is`・`+Inf`/`-Inf`/`NaN`/`1e309` 飽和）、sRGB OETF `0.0031308` 境界、正本誤差 `<= 1e-5`、Straight Alpha（`alpha === 0` 非混入）、`splitPercent = 0 / 50 / 100` ビット一致、`ao_pass`/`bloom_pass` 検証、トーンカーブ SVG 有限座標。
- **S2（厳格 JSON 検証・スキーマ拒否・上限分離・エクスポート防御）**: `1,048,576`/`1,048,577` B、`10,000`/`10,001` nodes、深さ `16`/`17`（未閉鎖・末尾カンマ含む）、汚染キー、重複復号キー、制御文字/`0x7F`、生＆`\uXXXX` 孤立サロゲート拒否と正規サロゲートペア許容、未知 `preset`/`toneMapMode`/`previewMode`・必須欠落・小数/範囲外 `sampleCount`/`mipLevels`・未知キー・複数パック連結の原子拒否、CSV 単一 BOM・NBSP/全角/ゼロ幅/制御/BOM スキップ数式防御・ローカルパス除去（`http://`/`https://`・`v1.0`・`1/2` 非誤削除）、Markdown 単一パス・BOM 混入スキーム遮断・非有限 `"—"`、SVG HEX・XML エスケープ・有限座標。
- **S3（ストア永続化・未ハイドレート保護・隔離・50段履歴・3 点ロールバック）**: 作品分離、SSR 無ストレージ安全、未ハイドレート書込での他作品保持、51 回目 Undo 破棄と同一値変更非積載、単一破損作品の隔離＆無汚染 `__quarantined` 保持＆隔離中書込ブロック＆明示解除（他作品不変）、書込例外／読み戻し不一致／二次例外での `prevReadOk` 分離＋破損生データ保持。
- **S4（本物の React 19 `createRoot` + `<StrictMode>` DOM 検証）**: ARIA 属性契約、LIFO Escape、モーダル表示中 `projectId` 切替時の自動キャンセル、単一 `role="alert"`、一時空文字/範囲外の `aria-invalid="true"` 非破損、取込確定 1 手 Undo & エラーリセット、`FileReader` 境界・競合・`abort()`・自己/外部 `onabort`・空ファイル、確認モーダル Cancel/連打単回実行、Blob 3 点・例外 `try/finally`・成功通知抑止、IME/`repeat`/修飾キー非遮断、`window.addEventListener("keydown")` 不在。
- **S5（既存回帰・静的規約・ビルド検査）**: 既存 `src/scenarios/scene3d-*.test.ts` 全件通過、`tsc --noEmit` 0 errors、`biome check` 0 errors / 0 warnings、`python3 scripts/arch-check.py` PASSED、`npm run build` 成功、CSS 規約静的検査違反ゼロ。
- **S6（実ブラウザ 3 サイズ＋ライト表示確認）**: 実 Chrome でダーク `1920x1080` / `1280x800` / `390x844` とライト `1280x800` を展開状態で撮影し、`docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認。変更前 3 枚＋変更後 3 枚に赤枠・吹き出しを付けて PR へ添付し、ライト `1280x800` の計測結果も PR 本文へ記録する。
