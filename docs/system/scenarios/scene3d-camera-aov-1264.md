# シナリオ: 3D マルチキーフレーム・カメラ軌道演出＆AOV レンダーパス分割検品スタジオ (#1264)

## 対象 Issue
- Issue #1264: 3D演出・商品映像制作者が3D空間内で複数経由点の滑らかなカメラワーク演出と光・影・立体感の品質検品を画面上で完結できない

## 対象利用者・状況・目的
- **利用者**: 3D 商品映像制作者・アニメ背景演出者・モーショングラフィックス担当者・ルックデブ検品担当
- **状況**: Shitateya の 3D スタジオ内で、被写体の周囲を滑らかに回り込むターンテーブル演出や引きから寄りへ複数の中継点を経由するカメラワークを組み上げ、あわせて通常仕上がり（Beauty）と凹凸（Normal）・奥行き（Depth）・落ち影（Shadow）・鏡面ハイライト（Specular）・ワイヤー分割（Wireframe）を分割比較して品質点検と仕様共有を行いたい。
- **現状の困りごと**: 簡易モーションのカスタム移動は始点 A・終点 B の 2 点補間に留まり、複数経由点の並び替え・加減速調整・軌道俯瞰図・6 種代表撮影プリセットの一括生成ができず、光・影・反射・深度の破綻も通常表示と並べて比較検品できない。
- **実現したい状態**: 既存 3D スタジオのカメラタブと検品タブに自然に収まる折りたたみスタジオから、3 点以上の時刻付きカメラ経由点（追加・現在カメラ取込・複製・編集・削除・上下並び替え・補間方式・5 種イージング・プリセット生成・軌道俯瞰図・時刻スクラブ・リアルタイム反映・再生／停止・50 段 Undo/Redo）と、6 種 AOV レンダーパス分割比較（0〜100% ワイプ・Depth ニア／ファー範囲・Shadow ソフトネス検品基準・品質判定サマリー・JSON／CSV／Markdown 書き出しと厳格 JSON 取込）を一貫して完結できる。

## 前提条件と設計境界（ZERO-RUST）
- **対象ファイル境界**: フロントエンドのみ（`scene3dCameraChoreographyEngine.ts` / `scene3dCameraChoreographyStore.ts` / `Scene3DCameraAovPanel.tsx` / `Scene3DStudioPanel.tsx` の最小配線 / 本シナリオ / `scene3d-camera-aov-1264.test.ts`）。Rust・Cargo・`crates/`・`src-tauri/`・`src/generated/bindings.ts`・`package.json` は一切変更しない。
- **既存契約の完全非退行**: `Scene3DStudioPanel` の既存タブ配列（`object` / `camera` / `lighting` / `inspect`）、既存 `data-testid` 契約、既存 `scene3dActions` 公開 API、既存 `scene3dRigPresetStore` および全既存 `scene3d-*` テストの振る舞いを壊さない。`Scene3DStudioPanelProps` へ追加する `projectId` と `cameraAovStorage` は省略可能（後方互換）。
- **テーマ・レスポンシブ規約**: 新規追加・編集する全ファイルで `src/styles/theme.css` に定義済みのセマンティック CSS 変数のみを使用する。直色ハードコード（`#...` / `rgb(` / `rgba(`）・`10px` 未満フォント・`disabled:opacity-*`（`disabled:opacity-100` を除く）はゼロとし、S5 で静的検査＋実ブラウザの双方で機械検証する。ダーク／ライト両表示、`1920x1080`・`1280x800`・`390x844` の 3 サイズすべてにおいて、**折りたたみセクションを展開した状態** で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を維持する。
- **ボーイスカウト判断**: `Scene3DStudioPanel.tsx` の大規模分割および既存 `scene3dStore.ts` の作品単位永続化移行は本丸目的外の構造整理のため今回は着手せず、新規サブパネル・純粋計算エンジン・作品別永続化ストアの 3 モジュールを独立追加して最小配線で接続する。

## 定量仕様・数学・境界防御規約

### 1. 多点カメラ軌道エンジン（`scene3dCameraChoreographyEngine.ts`）
- **データ構造と入力検証**:
  - 経由点 `CameraWaypoint`（最大 `64` 点。64 点時の新規追加／複製はエラーで拒否し、1 点削除後は再追加可能）:
    - `id`（一意文字列）
    - `label`: トリム後 **1〜64 文字**。空・空白のみ・65 文字以上・制御文字（`U+0000..U+001F`, `U+007F`）混入は拒否する（`<input>` には `maxLength` を付けず、超過入力でも明示エラーを観測可能にする）。
    - `timeSec`: 有限数、有効範囲 `[0, durationSec]`。非有限値・範囲外は編集／取込時に拒否（保存済みサニタイズ時はクランプ）。
    - `target`: 各軸有限数 `[-50, 50]`。`distance`: 有限数 `[0.5, 100]`。`yawDeg`: 有限数 `[-720, 720]`。`pitchDeg`: 有限数 `[-85, 85]`。`fovDeg`: 有限数 `[15, 110]`。
    - `easing`: `"linear" | "ease-in" | "ease-out" | "ease-in-out" | "hold"`。
    - `memo`: 単一行・最大 `240` 文字。制御文字（`U+0000..U+001F`［改行 `\r`/`\n` 含む］, `U+007F`）混入や 241 文字以上は拒否する（`<input type="text">` に `maxLength` を付けずエラー可視化し、厳格 JSON の制御文字拒否契約と完全一致させる）。
  - 全体 `durationSec`: 有限数 `[1, 120]` 秒。補間方式 `interpolation`: `"catmull-rom" | "linear"`。
- **並び替え契約（`reorderWaypoint`）**:
  - 経由点リスト各行に「上へ」「下へ」ボタンを備える（先頭の上・末尾の下は `disabled`）。
  - 隣接点の `timeSec` が異なる場合は、両点の **時刻スロット（`timeSec`）を保ったまま姿勢・ラベル・メモ・イージングを入れ替え**、`timeSec` 昇順を維持しつつ演出順を並び替える。
  - 隣接点の `timeSec` が同一の場合は、配列上の並び順を安定スワップする。
- **イージング関数（`applyChoreoEasing`）**:
  - `t` を `[0, 1]` にクランプ（非有限値は `0`）。
  - `linear`: `t`、`ease-in`: `t * t`、`ease-out`: `1 - (1 - t) * (1 - t)`、`ease-in-out`: `3 * t * t - 2 * t * t * t`、`hold`: `t < 1 ? 0 : 1`（区間開始点の姿勢を次点到達直前まで保持し、到達時に瞬時切替）。
- **補間方式・角度連続性・範囲保証（`evaluateCameraChoreographyAtTime`）**:
  - `timeSec` が非有限値のときは `0`、`< 0` は `0`、`> durationSec` は `durationSec` へクランプする。
  - 0 点: 既定カメラ姿勢を返す。1 点: 当該点の姿勢を返す。2 点: 区間線形＋開始点 `easing`。3 点以上: `catmull-rom` 時は **uniform 4 点 Catmull-Rom スプライン（端点複製クランプ：`p0 = pts[max(0, i-1)]`, `p3 = pts[min(n-1, i+2)]`）**＋開始点 `easing`、`linear` 時は区間線形＋開始点 `easing`。
  - 同一時刻点が 2〜3 点連続する区間（`t1 - t0 <= 1e-9`）はゼロ除算・`NaN` を起こさず、区間開始点が `hold` かつ `timeSec === t0` なら開始点姿勢、それ以外は後続点の姿勢を返す。
  - 水平角 `yawDeg` の補間は **連続アンラップ** を適用する: 先頭を `u[0] = yaw[0]` とし、`i >= 1` の `rawDelta = yaw[i] - yaw[i-1]` について、**`Math.abs(yaw[i]) > 180` または `Math.abs(rawDelta) <= 180` のときは `rawDelta` をそのまま加算**（`0°→90°→180°→270°→360°` や `0°→720°` の周回・巻き数を保持）し、**両端とも `[-180, 180]` 内で `Math.abs(rawDelta) > 180` のときのみ** 最短角差分 `(-180, +180]`（`±180°` タイブレークは `+180°`）へ折り返して加算する（例: `170°→-170°` は `+20°` として `190°` へ連続接続）。
  - 評価後の全フィールドは有限値かつ有効範囲（`target` 各軸 `[-50, 50]`、`distance ∈ [0.5, 100]`、`yawDeg ∈ [-720, 720]`、`pitchDeg ∈ [-85, 85]`、`fovDeg ∈ [15, 110]`）へクランプして返す。
- **代表 6 プリセット（`generateCameraChoreoPreset`）**:
  - `"turntable-360"`（360°ターンテーブル、5 点：0°→90°→180°→270°→360°）
  - `"crane-rise"`（クレーン上昇、4 点：`pitchDeg`・`target.y` が上昇）
  - `"hero-orbit"`（ヒーロー回り込み、4 点：引き→低角左→寄り右→高角着地）
  - `"dolly-in"`（ドリーイン、3 点：`distance` と `fovDeg` が狭義単調減少）
  - `"diagonal-flyby"`（対角フライバイ、4 点：対角方向の移動）
  - `"topdown-orbit"`（俯瞰オービット、5 点：全点で `pitchDeg >= 55°`）
  - 全 6 種とも 3 点以上・`timeSec` 狭義単調増加（先頭 `0` 〜末尾 `durationSec`）・全値有限・日本語ラベル付き。
- **カメラ軌道俯瞰図 SVG 計算（`computeCameraTrajectorySvgPaths`）**:
  - X-Z 平面投影のポリライン座標・各経由点マーカー・注視点マーカー・現在再生ヘッドマーカーを返す。
  - viewBox 余白（例: 上下左右 `16px`）内に収め、0 点または全点同座標（スパン `< 1e-6`）でもゼロ除算・`NaN` を起こさず中央に安全な既定マーカーを配置する。

### 2. AOV レンダーパス評価・分割比較・品質判定・実ビューポート連携
- **6 パス定義と `scene3dActions.setShadingMode` 写像**:
  - `"beauty"`（通常仕上がり）→ `"pbr"`
  - `"normal"`（法線・凹凸向き）→ `"normals"`
  - `"wireframe"`（ワイヤー分割）→ `"wireframe"`
  - `"depth"`（奥行き Z 深度）→ `"clay"`（主ビューポートは中立クレイで形状確認しつつ、AOV 検品キャンバスに実シーン由来 Z 深度バッファを描画）
  - `"shadow"`（落ち影）→ `"clay"`（主ビューポートは中立クレイ、AOV 検品キャンバスに実光源方向由来の影＋ソフトネス検品マップを描画）
  - `"specular"`（鏡面ハイライト）→ `"clay"`（主ビューポートは中立クレイ、AOV 検品キャンバスに実光源＋カメラ視線由来の鏡面飽和マップを描画）
- **パラメータ境界（クランプ／拒否規則）**:
  - `splitPercent`: 有限数 `[0, 100]`（非有限値は直前値または `50` へフォールバック）。
  - `depthNear`: 有限数 `[0.1, 90]`。`depthFar`: 有限数 `[depthNear + 0.5, 200]`（`depthFar < depthNear + 0.5` が渡された場合は `Math.min(200, depthNear + 0.5)` へ自動押し上げし、逆転を許さない）。
  - `shadowSoftnessThreshold`: 有限数 `[0.05, 1.0]`（影領域のペンアンブラ柔らかさ下限基準。実測柔らかさスコアがこれ未満なら警告／危険判定へ遷移）。
- **実シーン反映のバッファ生成と分割合成（`evaluateAovPassBuffers` / `composeAovSplitWipe`）**:
  - `width` / `height` が `<= 0` または非整数の場合は、整数 `[1, 1024]` へ明示的にクランプ（非有限値は既定 `64`×`36`）して決定論的に計算する。
  - **実際のシーン状態**（渡された `camera` 姿勢、`lighting` 主光・環境光・ポイントライト、`objects` の可視バウンディング／代表球・面法線、および未指定時は既定スタジオ被写体）を解析レイサンプルへ反映するため、**カメラ回転・光源位置変更・オブジェクト有無でバッファ画素が変化**する。
  - `composeAovSplitWipe`: 入力バッファ長が `width * height * 4` と一致しない場合は例外を投げず安全にゼロ埋めまたはフォールバックせず明示エラー結果（`ok: false`）を返す。正常時は `splitX = Math.round(width * splitPercent / 100)` を境に左画素（`x < splitX`）は比較パス、右画素（`x >= splitX`）は検査パスと **ビット一致** する。
  - 指標整合: `leftCoveragePct + rightCoveragePct === 100`（誤差 `<= 0.01`）。`activePass === comparePass` 時は全画素一致する。`shadowCoveragePct`・`specularClippedPct`・`depthClippedPct` はすべて有限値かつ `[0, 100]`。
- **LookDev 検品サマリー（`computeAovInspectionReport`）**:
  - 経由点数: `0 点` → `danger`、`1〜2 点` → `warn`、`3 点以上` → `ok`。
  - Specular 白飛び率: `>= 15%` → `danger`、`>= 5%` → `warn`、未満 → `ok`。
  - Depth 飽和率: `>= 25%` → `danger`、`>= 10%` → `warn`、未満 → `ok`。
  - Shadow 柔らかさ: 実測 `shadowSoftness < threshold - 0.15` → `danger`、`< threshold` → `warn`、以上 → `ok`。
  - 全体判定は最も深刻なレベル（`danger > warn > ok`）とし、根拠を日本語で返す。

### 3. 厳格 JSON 検証・復元上限分離・エクスポート防御
- **上限分離（UTF-8 バイト長は `TextEncoder` 相当で計測）**:
  - **単一パック JSON 読込**: UTF-8 `<= 1,048,576` bytes（`1,048,576` 許容 / `1,048,577` 拒否）、ノード数 `<= 10,000`（`object` / `array` / `string` / `number` / `boolean` / `null` の各値を 1 ノード計数；`10,000` 許容 / `10,001` 拒否）、ネスト深さ `<= 16`（`16` 許容 / `17` 拒否）。
  - **合算 `localStorage` 復元**: 複数作品の同時保存を誤拒否しないよう UTF-8 `<= 4,194,304` bytes（4 MiB）、ノード数 `<= 100,000`、ネスト深さ `<= 16`。合算 JSON の特定 1 作品バケットだけがスキーマ違反の場合は **当該作品のみ隔離（既定値＋破損フラグ）** し、他作品の正常データは保持する。
- **生テキスト走査（`JSON.parse` 前）**:
  - ルートは単一 JSON オブジェクト（`{ ... }`）のみ許可。末尾の余剰トークン、ルート配列、プリミティブを拒否。
  - 重複オブジェクトキー（**`\uXXXX` 復号後**に衝突する `"a"` と `"\u0061"` を含む）を拒否。
  - プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`、`\uXXXX` 復号後含む・全階層オブジェクトキー位置）を拒否。
  - オブジェクトキーおよび文字列値内の制御文字（`U+0000..U+001F`, `U+007F`：生の文字・`\uXXXX` エスケープ双方）を拒否。
  - 生の孤立サロゲートおよび `\uXXXX` エスケープ孤立サロゲートを拒否。**正規サロゲートペア（例: `🎬` `\uD83C\uDFAC`）は誤拒否せず許容する**。
  - 非有限数（`NaN` / `Infinity` / `-Infinity` / `1e309` / `-1e309` 等）を拒否。
  - スキーマ検証方針（単一パック取込）: 形式名・バージョン不一致・重複経由点 ID・64 点超・範囲外数値・不正 enum・不正ラベル/メモは **原子拒否（`{ ok: false, error }`）** とし、既存状態・Undo/Redo 履歴を一切破壊しない。
- **CSV / Markdown 書き出し**:
  - **ローカルパス除去（共通前処理）**: `file://localhost/...`、スペース・日本語を含み得る `file:///...`、UNC `\\server\share\...`、Windows `C:\...` および `c:/...`、Unix `/Users/...`・`/home/...`・`/tmp/...` を `[local-path-removed]` へ置換する。通常表現（`1/2`・`正面/引き`・`0.5/1.0`）は誤削除しない。複数パス混在も全件除去する。
  - **CSV**: 先にローカルパス除去 → **数式インジェクション防御**（先頭の空白・タブ・CR/LF・混入 BOM `\uFEFF` を無視して `/^[\s\u0000-\u001F\uFEFF]*[=+\-@＝＋－＠]/` に一致するセルは先頭へ `'` を前置）→ RFC 4180 クォート（`"` → `""`、セル内改行・カンマ・ダブルクォートを含むセルを `"` で囲む）→ CRLF 連結 → **最終出力の先頭へ `\uFEFF` BOM をちょうど 1 個だけ付与**。
  - **Markdown**: 処理順を固定（ローカルパス除去 → 改行を半角空白へ置換 → `\` を `\\` → `&` を `&amp;` → `<` を `&lt;` → `>` を `&gt;` → `|` を `\|`）し、**二重エスケープを防止**する。数値はすべて有限値ガード（非有限値は `"—"`）を通す。

### 4. ストア永続化・未ハイドレート保護・3 点ロールバック（`scene3dCameraChoreographyStore.ts`）
- `projectId` ごとにバケットを完全分離し、`projectId` 未指定時は既定ワークスペースキーを使用。
- `useSyncExternalStore` に対応し、**未変更時は同一スナップショット参照**を返す。読み取り関数（`getSnapshot` 等）はメモリ上の `buckets` を破壊変更しない。
- **`commitMutation` / `undo` / `redo` の先頭で必ず `hydrateFromStorage()` を完了してから `prevBuckets` を退避**し、未ハイドレート状態での更新が他作品の既存保存データを上書き消失させない。
- 50 段 Undo/Redo をサポートする。
- **3 点ロールバック（保存例外・読み戻し不一致・二次例外耐性）**:
  - 書き込み例外または `getItem` 読み戻し不一致時、対象作品のメモリ状態・履歴スタック・ストレージの 3 点を直前状態へ巻き戻す（他作品の最新状態は壊さない）。
  - 読み戻し不一致時のストレージ復元は、破損している可能性がある `prevRaw` の書き戻しに頼らず、**既知正常状態のシリアライズ文字列**（初回 `prevRaw === null` 時は `removeItem`）で復元する。
  - 復元時の二次例外（`setItem`/`removeItem` が再度スロー）でも未処理例外を出さず、メモリ状態・履歴を確実にロールバックし `{ ok: false, error }` を返す。UI 側はこのエラーを単一 `role="alert"` へ表示する。

### 5. UI・DOM・ライフサイクル契約（`Scene3DCameraAovPanel.tsx`）
- **配置と初期状態**: カメラタブ内の折りたたみセクション（初期閉）で多点カメラ軌道スタジオ、検品タブ内の折りたたみセクション（初期閉）で AOV レンダーパス分割検品を表示。複数マウント時の ID 衝突を防ぐため `useId()` を使用し、React `key` は重複 ID や重複時刻でも衝突しない一意キーとする。
- **プロジェクト切替時のリセット**: `projectId` 変更時は進行中再生を停止し、確認モーダル・エラー表示・未保存下書き・選択中経由点を初期化して別作品への状態混入を防ぐ。
- **単一 `role="alert"` と `role="status"`**: エラー発生時はパネル内で最大 1 件の `role="alert"` に統合して表示し、エラー解消時は空の `role="alert"` 要素を残さない。成功通知には `role="status"` を用い、タブ切替時は一時エラー・通知を適切にクリアする。
- **LIFO Escape 優先順（`registerModalEscapeHandler` / `invokeTopModalEscapeHandler` 検証）**:
  - 優先順: ①確認モーダル → ②JSON 共有・読込ドロワー → ③経由点編集・注釈フォームの順に 1 回に 1 枚だけ閉じる。
  - `<select>` 操作中や IME 変換中（`isComposing === true || keyCode === 229`）の Escape ではモーダルを誤閉鎖しない。
  - 閉状態・**タブ切替（アンマウント）後**に前タブの Escape ハンドラが残留せず `hasActiveModalEscapeHandler() === false` となる。
- **`rAF` 再生と `visibilitychange` 停止**:
  - 再生中は単一 `requestAnimationFrame` ループ（連打による二重 `rAF` 防止）で `dt` を `[0, 0.1]` 秒にクランプして時刻を進め、`scene3dActions` へリアルタイム反映する。終端到達時は `loopPlayback` に従って先頭へ折り返すか自動停止する。手動スクラブ・編集時は競合を避けて再生を停止する。
  - `visibilitychange`（`document.hidden === true`）で自動停止し、**`hidden === false` 復帰時は自動再始動しない**。アンマウントおよびタブ切替時に `cancelAnimationFrame` とイベントリスナー解除を確実に行う。
- **`FileReader` 防御**:
  - `file.size > 1,048,576` は `readAsText` 前に事前拒否し、読込後文字列も UTF-8 バイト長で再検査する。
  - 連続読込競合時は先行 `FileReader.abort()` を実行して世代番号で最新要求のみ反映する。
  - 空文字・空白のみのファイルはエラーを通知する。`onerror` / `onabort` 時も読込中ロックを必ず解除し、既存エラーや状態を破壊上書きしない。同一ファイル再選択のため選択後 `<input>.value = ""` へ戻す。アンマウント時に進行中リーダーを `abort()` する。
- **確認モーダル**: プリセット上書き適用・全経由点クリア・JSON 取込上書きなど破壊的操作の前に `role="dialog"` / `aria-modal="true"` の確認モーダルを表示する。キャンセル時と背景（backdrop）クリック誤操作では状態を変更しない（キャンセル時はモーダルを閉じ、backdrop クリックは破壊実行しない）。
- **`blob:` URL 追跡・解放**: ダウンロード時の `createObjectURL` / `click` / `removeChild` は `try/finally` で例外耐性を持たせ、例外時は `role="alert"` 通知＋URL 即時解放する。通常成功時は同期解放せず猶予タイマー後に解放し、アンマウント時は未解放 URL とタイマーを即時回収して**二重 `revokeObjectURL` を防ぐ**。
- **キーボード誤作動防御**: IME 変換中（`isComposing === true || keyCode === 229`）・`e.repeat === true`・`altKey === true` ではショートカットや決定・削除・Undo/Redo を発動しない。`ctrlKey` / `metaKey` 併用キーは意図した Undo/Redo 以外を消費せず、テキスト入力欄内の通常キーは `stopPropagation` して親ショートカットへ誤伝播させない。

## 一本道シナリオ

### S1. 3 点以上のカメラ軌道構築・全 6 プリセット・並び替え・補間・再生・Undo/Redo
1. 3D スタジオのカメラタブで多点カメラ軌道セクションを展開する。
2. 代表 6 プリセット（`turntable-360` / `crane-rise` / `hero-orbit` / `dolly-in` / `diagonal-flyby` / `topdown-orbit`）すべてが 3 点以上・狭義単調増加・各自の幾何特徴を満たし、軌道俯瞰図 SVG に全有限座標で描画されることを確認する。
3. 経由点の追加（現在カメラ姿勢取込）・複製・編集（64 点上限超過拒否・ラベル 1〜64 文字／制御文字拒否・メモ 240 文字超過拒否含む）・上下並び替え（異時刻スロット維持スワップ＆同時刻スワップ）・削除を行い、任意時刻スクラブで `evaluateCameraChoreographyAtTime` と一致するカメラ姿勢が `scene3dActions` へ反映されることを確認する。
4. `catmull-rom` と `linear` の差異、5 種イージング（特に `hold` 保持→瞬時切替）、1 周超・`±180°` 跨ぎの連続角度アンラップ、同一時刻点・範囲外時刻・非有限値防御を確認する。
5. Undo/Redo を複数回実行し、経由点・並び順・プリセット・補間方式が正確に巻き戻り／再適用されることを確認する。
6. 再生開始（連打でも単一 `rAF`）→ 終端ループ／停止 → `visibilitychange`（`hidden = true` で自動停止・`hidden = false` で非再始動）→ アンマウント／タブ切替解除を確認する。

### S2. AOV レンダーパス切替・実シーン連携・分割比較・品質基準調整
1. 検品タブで AOV レンダーパス分割検品セクションを展開する。
2. 6 パス（通常・法線・奥行き・影・鏡面・ワイヤー）切替で `scene3dActions.setShadingMode` 写像が正しく呼ばれ、カメラ姿勢・光源方向変更で `evaluateAovPassBuffers` の画素が変化することを確認する。
3. 分割比較スライダー `0%` / `50%` / `100%` で左（比較パス）・右（検査パス）がビット一致し、`leftCoveragePct + rightCoveragePct === 100`、同一パス比較時は全画素一致、不正バッファ長時はエラー返却を確認する。
4. `depthNear` / `depthFar`（逆転防止押し上げ含む）および `shadowSoftnessThreshold` を変更し、`computeAovInspectionReport` の `ok | warn | danger` 判定と根拠メッセージが更新されることを確認する。

### S3. 作品間分離・未ハイドレート保護・合算復元隔離・3 点ロールバック・50 段履歴
1. 作品 A と作品 B で別々の軌道・AOV 設定を保存し、切替時に下書き・選択中経由点・モーダル・アラート・履歴が完全分離／リセットされることを確認する。
2. 未ハイドレート状態の別インスタンスから `commitMutation` / `undo` / `redo` を呼んでも、`hydrateFromStorage()` 完了後の退避により他作品データが保持されることを確認する。
3. 合算ストレージが 1 MiB を超えても 4 MiB / 100,000 nodes 以内なら復元され、1 作品破損時も他作品が保護されることを確認する。
4. 書き込み例外・読み戻し不一致・ロールバック二次例外時に、既知正常シリアライズ（初回は `removeItem`）で 3 点ロールバックされ、`{ ok: false, error }` が UI の `role="alert"` で可視化され、未処理例外ゼロであることを確認する。
5. `useSyncExternalStore` の同一参照安定性と 55 回編集後の Undo 上限 50 回（51 回目は `false`）を確認する。

### S4. 厳格 JSON・CSV/Markdown 防御・本物 React DOM 検証（スキップ禁止）
1. 正常 JSON パックの書き出し・再読込往復一致を確認する。
2. 不正入力（UTF-8 `1,048,577` B 拒否／`1,048,576` B 許容、マルチバイト、`10,001` nodes 拒否／`10,000` 許容、深さ `17` 拒否／`16` 許容、ルート配列・末尾文字、重複キー＆`\uXXXX` 重複キー、`__proto__` / `constructor` / `prototype`、生＆`\uXXXX` 制御文字、生＆`\uXXXX` 孤立サロゲート、`NaN` / `Infinity` / `1e309` / `-1e309`、重複 ID・64 点超・範囲外値）すべてが原子拒否され、**正規サロゲートペア（`🎬`）は許容**されることを確認する。
3. CSV 出力（単一先頭 BOM、BOM 付与前の数式防御［先頭空白・改行・混入 `\uFEFF` 含む］、RFC 4180 クォート、全種ローカルパス除去かつ通常スラッシュ非誤削除）および Markdown 出力（単一パスエスケープで二重エスケープなし、HTML・パイプ・バックスラッシュ無害化、非有限値ガード、ローカルパス除去）を確認する。
4. ゼロ依存 `MiniDoc` / `MiniElement` ハーネスで本物の React 19 `createRoot` + `<StrictMode>` をマウント（必須要素 `not.toBeNull()`・環境スキップ禁止・React/`act`/コンソールエラーゼロ）し、単一 `role="alert"`／`role="status"`、確認モーダル（`role="dialog"`・backdrop 誤実行防止）、`invokeTopModalEscapeHandler()` LIFO Escape・タブ切替残留ゼロ、`FileReader`（1 MiB 事前拒否・競合 `abort()`・空文字・`onerror`/`onabort`・`value=""`・アンマウント `abort()`）、`blob:` URL（猶予タイマー・アンマウント回収・例外 `try/finally`・二重 `revoke` 防止）、IME/`repeat`/`altKey`/`ctrlKey`・テキスト欄 `stopPropagation`、`useId()` 複数マウント一意化を実実行検証する。

### S5. 実ブラウザ 3 サイズ×明暗展開済み・静的品質・既存非退行
1. 実 Chrome で **折りたたみセクション展開済み** のダーク 3 サイズ（`1920x1080` / `1280x800` / `390x844`）およびライト 3 サイズ（`1920x1080` / `1280x800` / `390x844`）すべてで `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認する（PR 添付は変更前後ダーク 3 サイズ計 6 枚＋検証結果明記）。
2. 新規・変更ファイルに対する静的検査（直色ハードコード・`rgba(`・10px 未満・`disabled:opacity-*` ゼロ）を通過する。
3. 既存全 `scene3d-*` テスト、`tsc --noEmit`、`biome check`、`python3 scripts/arch-check.py`、`npm run build` がすべて成功する。
