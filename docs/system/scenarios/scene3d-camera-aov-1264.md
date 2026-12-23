# シナリオ: 3D マルチキーフレーム・カメラ軌道演出＆AOV レンダーパス分割検品スタジオ (#1264)

## 対象 Issue
- Issue #1264: 3D演出・商品映像制作者が3D空間内で複数経由点の滑らかなカメラワーク演出と光・影・立体感の品質検品を画面上で完結できない

## 対象利用者・状況・目的
- **利用者**: 3D 商品映像制作者・アニメ背景演出者・モーショングラフィックス担当者・ルックデブ検品担当
- **状況**: Shitateya の 3D スタジオ内で、被写体の周囲を滑らかに回り込むターンテーブル演出や引きから寄りへ複数の中継点を経由するカメラワークを組み上げ、あわせて通常仕上がりと凹凸（法線）・奥行き（Z 深度）・落ち影・鏡面ハイライト・ワイヤー分割を分割比較して品質点検と仕様共有を行いたい。
- **現状の困りごと**: 簡易モーションのカスタム移動は始点 A・終点 B の 2 点補間に留まり、複数経由点の加減速調整・軌道俯瞰図・6 種代表撮影プリセットの一括生成ができず、光・影・反射・深度の破綻も通常表示と並べて比較検品できない。
- **実現したい状態**: 既存 3D スタジオのカメラタブと検品タブに自然に収まる折りたたみスタジオから、3 点以上の時刻付きカメラ経由点（補間方式・5 種イージング・現在カメラ取込・複製・編集・削除・並び替え・プリセット生成・軌道俯瞰図・時刻スクラブ・リアルタイム反映・再生／停止・50 段 Undo/Redo）と、6 種 AOV レンダーパス分割比較（0〜100% ワイプ・Depth ニア／ファー範囲・Shadow ソフトネス検品基準・品質判定サマリー・JSON／CSV／Markdown 書き出しと厳格 JSON 取込）を一貫して完結できる。

## 前提条件と設計境界（ZERO-RUST）
- **対象ファイル境界**: フロントエンドのみ（`scene3dCameraChoreographyEngine.ts` / `scene3dCameraChoreographyStore.ts` / `Scene3DCameraAovPanel.tsx` / `Scene3DStudioPanel.tsx` の最小配線 / 本シナリオ / `scene3d-camera-aov-1264.test.ts`）。Rust・Cargo・`crates/`・`src-tauri/`・`src/generated/bindings.ts`・`package.json` は一切変更しない。
- **既存契約の完全非退行**: `Scene3DStudioPanel` の既存タブ配列（`object` / `camera` / `lighting` / `inspect`）、既存 `data-testid` 契約、既存 `scene3dActions` 公開 API、既存 `scene3dRigPresetStore` および全既存 `scene3d-*` テストの振る舞いを壊さない。`Scene3DStudioPanelProps` へ追加する `projectId` と `cameraAovStorage` は省略可能（後方互換）。
- **テーマ・レスポンシブ規約**: `src/styles/theme.css` に定義済みのセマンティック CSS 変数のみを使用する。直色ハードコード（`#...` / `rgb(` / `rgba(`）・10px 未満フォント・`disabled:opacity-*`（`disabled:opacity-100` を除く）はゼロ。ダーク／ライト両表示、`1920x1080`・`1280x800`・`390x844` の 3 サイズで `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を維持する。
- **ボーイスカウト判断**: `Scene3DStudioPanel.tsx` の大規模分割および既存 `scene3dStore.ts` の作品単位永続化移行は本丸目的外の構造整理のため今回は着手せず、新規サブパネル・純粋計算エンジン・作品別永続化ストアの 3 モジュールを独立追加して最小配線で接続する。

## 定量仕様・数学・境界防御規約

### 1. 多点カメラ軌道エンジン（`scene3dCameraChoreographyEngine.ts`）
- **データ構造と範囲**:
  - 経由点 `CameraWaypoint`（最大 `64` 点）: `id`、`label`（トリム後 1〜64 文字・制御文字拒否）、`timeSec`（`0..durationSec`、有限値）、`target`（各軸 `[-50, 50]`）、`distance`（`[0.5, 100]`）、`yawDeg`（`[-720, 720]`）、`pitchDeg`（`[-85, 85]`）、`fovDeg`（`[15, 110]`）、`easing`（`"linear" | "ease-in" | "ease-out" | "ease-in-out" | "hold"`）、`memo`（最大 `240` 文字）。
  - 全体 `durationSec` は `[1, 120]` 秒、補間方式 `interpolation` は `"catmull-rom" | "linear"`。
  - 経由点は常に `timeSec` 昇順で評価・維持し、同一時刻の隣接点があってもゼロ除算・`NaN` を起こさず後続側の姿勢を安全に返す。
- **イージング関数（`applyChoreoEasing`）**:
  - `t` を `[0, 1]` にクランプ。`linear`: `t`、`ease-in`: `t^2`、`ease-out`: `1 - (1 - t)^2`、`ease-in-out`: `3t^2 - 2t^3`、`hold`: `t < 1 ? 0 : 1`（次点直前まで前点の姿勢を保持し、次点到達で瞬時切替）。
- **補間と角度連続性（`evaluateCameraChoreographyAtTime`）**:
  - 0 点: 既定カメラ姿勢を返す。1 点: 当該点の姿勢を返す。2 点: 線形＋区間開始点 `easing` で補間。3 点以上: `catmull-rom` 時は 4 点 Catmull-Rom スプライン（端点クランプ、区間開始点 `easing` 適用）、`linear` 時は区間線形補間。
  - 水平角 `yawDeg` は連続アンラップ処理を行い、360° ターンテーブルで `270° → 360°` や `170° → -170°` を跨いでも逆回転ジャンプせず滑らかに周回する。
  - 評価結果はすべて有限値かつ有効範囲内（`pitchDeg ∈ [-85, 85]`、`fovDeg ∈ [15, 110]`、`distance ∈ [0.5, 100]`）へ保証する。
- **代表 6 プリセット（`generateCameraChoreoPreset`）**:
  - `"turntable-360"`（360°ターンテーブル、5 点：0°→90°→180°→270°→360°）
  - `"crane-rise"`（クレーン上昇、4 点）
  - `"hero-orbit"`（ヒーロー回り込み、4 点）
  - `"dolly-in"`（ドリーイン、3 点：画角絞り込みあり）
  - `"diagonal-flyby"`（対角フライバイ、4 点）
  - `"topdown-orbit"`（俯瞰オービット、5 点：高俯角維持）
  - すべて 3 点以上・`timeSec` 狭義単調増加（`0` 〜 `durationSec`）・全値有限・日本語ラベル付き。
- **カメラ軌道俯瞰図 SVG 計算（`computeCameraTrajectorySvgPaths`）**:
  - X-Z 平面投影のポリライン座標・各経由点マーカー座標・被写体注視点マーカー座標・現在再生ヘッドマーカー座標を返す。全座標が有限かつビューボックス内に収まること。

### 2. AOV レンダーパス評価・分割比較・品質判定
- **6 パス定義**: `"beauty"`（通常仕上がり）、`"normal"`（法線・凹凸向き）、`"depth"`（奥行き Z 深度）、`"shadow"`（落ち影）、`"specular"`（鏡面ハイライト）、`"wireframe"`（ワイヤー分割）。
- **パラメータ境界**:
  - `splitPercent`: `[0, 100]`（0 = 比較元のみ、100 = 検査パスのみ、50 = 左右半分ずつ比較）
  - `depthNear`: `[0.1, 90]`、`depthFar`: `[depthNear + 0.5, 200]`（常に `depthFar >= depthNear + 0.5`）
  - `shadowSoftnessThreshold`: `[0.05, 1.0]`
- **バッファ生成と分割合成（`evaluateAovPassBuffers` / `composeAovSplitWipe`）**:
  - `width x height` RGBA `Uint8ClampedArray`（長さ `width * height * 4`）を決定論的に生成する。
  - `normal` パスは法線方向に応じた RGB を出力し、`depth` パスは `depthNear..depthFar` 範囲変更で輝度分布が変化し、`shadow` パスは落ち影と柔らかさ閾値変更で警告判定が変化し、`specular` パスはハイライト飽和率を算出する。
  - `composeAovSplitWipe` は `splitX = round(width * splitPercent / 100)` を境に左画素は比較パス（既定 `beauty`）、右画素は検査パスとビット一致させ、各指標（`leftCoveragePct`・`rightCoveragePct`・`shadowCoveragePct`・`specularClippedPct`・`depthClippedPct`）の有限値・範囲 `[0, 100]` を保証する。
- **LookDev 検品サマリー（`computeAovInspectionReport`）**:
  - 経由点数（0 点／1〜2 点／3 点以上）、Depth 飽和率、Specular 白飛び率、Shadow 被覆率および `shadowSoftnessThreshold` 基準に基づき、`ok | warn | danger` の判定と日本語の根拠メッセージを生成する。

### 3. 厳格 JSON 検証・復元上限分離・エクスポート防御
- **単一パック JSON 読込上限**: UTF-8 `<= 1,048,576` bytes（1 MiB）、ノード数 `<= 10,000`、ネスト深さ `<= 16`。
- **合算 `localStorage` 復元上限**: 複数作品の同時保存を誤拒否しないよう UTF-8 `<= 4,194,304` bytes（4 MiB）、ノード数 `<= 100,000`、ネスト深さ `<= 16` へ分離する。
- **生テキスト走査（`JSON.parse` 前）**:
  - ルートは単一 JSON オブジェクト（`{ ... }`）のみ許可。末尾の余剰トークン、ルート配列、プリミティブを拒否する。
  - 重複オブジェクトキー、プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`：`\uXXXX` 復号後含む・全階層）、オブジェクトキーおよび文字列値内の制御文字（`U+0000..U+001F`, `U+007F`）、生の孤立サロゲートおよび `\uXXXX` エスケープ孤立サロゲートを拒否する。
  - 非有限数（`NaN` / `Infinity` / `-Infinity` / `1e309` 等のオーバーフロー）を拒否する。
  - スキーマ検証・形式名・バージョン一致に失敗した場合は既存状態・Undo/Redo 履歴を一切破壊せずエラーを返す。
- **CSV / Markdown 書き出し**:
  - CSV は先頭 UTF-8 BOM（`\uFEFF`）を **ちょうど 1 個** だけ付与する（二重 BOM 禁止）。
  - CSV の数式インジェクション防御は先頭の空白・タブ・改行（CR/LF）を含めて `/^[\s\u0000-\u001F]*[=+\-@＝＋－＠]/` を検知し、先頭へ `'` を前置したうえで RFC 4180 クォートを行う。
  - ローカル絶対パス（`file://localhost/...`、スペースを含む `file:///...`、UNC `\\server\share\...`、Windows `C:\...`、Unix `/Users/...`・`/home/...`・`/tmp/...`）を CSV・Markdown の全テキスト欄から除去する。
  - Markdown は `\`・`|`・`<`・`>`・`&` をエスケープし、改行を空白化し、数値はすべて有限値ガードを通す。

### 4. ストア永続化・未ハイドレート保護・3 点ロールバック（`scene3dCameraChoreographyStore.ts`）
- `projectId` ごとに保存バケットを完全分離（別作品とのデータ混在ゼロ）。`projectId` 未指定時は既定ワークスペースキーを使用。
- `useSyncExternalStore` で購読し、読み取り関数（`getSnapshot` 等）はメモリ上の `buckets` を破壊変更しない。
- **`commitMutation` / `undo` / `redo` の先頭で必ず `hydrateFromStorage()` を完了してから `prevBuckets` を退避**し、未ハイドレート状態での更新が他作品の既存保存データを上書き消失させないことを保証する。
- 50 段 Undo/Redo をサポートする。
- **3 点ロールバック（保存例外・読み戻し不一致・二次例外耐性）**:
  - 書き込み例外または `getItem` 読み戻し不一致時、メモリ状態・履歴スタック・ストレージの 3 点を直前状態へ巻き戻す。
  - 読み戻し不一致時のストレージ復元は、破損している可能性がある `prevRaw` の書き戻しに頼らず、既知正常状態のシリアライズ文字列（`prevRaw === null` 時は `removeItem`）で復元する。
  - 復元時の二次例外（`setItem`/`removeItem` が再度スロー）でも未処理例外を出さず、メモリ状態・履歴を確実にロールバックし `{ ok: false, error }` を返す。

### 5. UI・DOM・ライフサイクル契約（`Scene3DCameraAovPanel.tsx`）
- カメラタブ内の折りたたみセクション（初期閉、展開で多点カメラ軌道スタジオを表示）および検品タブ内の折りたたみセクション（初期閉、展開で AOV レンダーパス分割検品を表示）。
- **単一 `role="alert"`**: エラー発生時、パネル内に表示する `role="alert"` ライブリージョンは常に最大 1 件。
- **LIFO Escape 優先順**: `registerModalEscapeHandler` 経由で、①確認モーダル → ②JSON 共有・読込ドロワー → ③編集フォーム／注釈の順で 1 回に 1 枚だけ閉じ、クローズ・アンマウント後は `hasActiveModalEscapeHandler() === false`。
- **`rAF` 再生と `visibilitychange` 停止**: 再生中は `requestAnimationFrame` で時刻を進め `scene3dActions` へ反映し、タブ非表示（`visibilitychange` + `document.hidden === true`）で自動停止し、アンマウント時に `cancelAnimationFrame` とイベントリスナー解除を確実に行う。
- **`FileReader` 防御**: 1 MiB（`1,048,576` bytes）超過ファイルは `readAsText` 前に事前拒否。連続読込競合時は先行 `FileReader.abort()` を実行して最新要求のみ反映。空文字・空白のみのファイルはエラーを通知する。
- **確認モーダル**: プリセット上書き適用や全経由点クリア・リセットなど破壊的操作の前にインライン確認モーダルを表示し、キャンセル時は既存状態を変更しない。
- **`blob:` URL 追跡・解放**: ダウンロード用 `blob:` URL は同期解放せず猶予タイマー後に解放し、アンマウント時は未解放 URL とタイマーを即時回収する。
- **キーボード誤作動防御**: IME 変換中（`isComposing === true || keyCode === 229`）・`e.repeat === true`・`altKey === true`（または `ctrlKey`/`metaKey` 未意図操作）ではショートカットや決定・削除・Undo/Redo を発動しない。

## 一本道シナリオ

### S1. 3 点以上のカメラ軌道構築・プリセット生成・補間・リアルタイム反映・Undo/Redo
1. 3D スタジオのカメラタブで多点カメラ軌道セクションを開く。
2. プリセット「360°ターンテーブル」を適用し、5 点の経由点が昇順で登録され、軌道俯瞰図 SVG に軌跡とマーカーが描画されることを確認する。
3. 経由点を追加（現在カメラ姿勢の取り込み）・複製・編集（時刻・距離・水平角・上下角・画角・イージング `hold` 等）・削除し、任意時刻のスクラブで `evaluateCameraChoreographyAtTime` と同じカメラ姿勢が `scene3dActions` へリアルタイム反映されることを確認する。
4. `catmull-rom` と `linear` を切り替え、中間時刻の補間軌跡が異なり、全値有限であることを確認する。
5. Undo/Redo を複数回実行し、経由点・プリセット・補間方式が正確に巻き戻り／再適用されることを確認する。
6. 再生開始で `rAF` により時刻が進行し、`visibilitychange`（`hidden = true`）で自動停止し、アンマウント時に `rAF`・リスナーが完全に解除されることを確認する。

### S2. AOV レンダーパス切替・分割比較スライダー・品質基準調整
1. 検品タブで AOV レンダーパス分割検品セクションを開く。
2. 6 パス（通常・法線・奥行き・影・鏡面・ワイヤー）を切り替え、プレビューバッファと `scene3dActions` の表示モード連携が機能することを確認する。
3. 分割比較スライダーを `0%` / `50%` / `100%` に動かし、左領域（比較パス）と右領域（検査パス）が正確に合成され、被覆率指標が一致することを確認する。
4. 奥行きニア／ファー範囲（常に `far >= near + 0.5`）および影の柔らかさ検品基準を調整し、LookDev 品質判定サマリーが更新されることを確認する。

### S3. 作品間データ分離・未ハイドレート保護・3 点ロールバック・50 段履歴上限
1. 作品 A と作品 B でそれぞれ異なるカメラ軌道と AOV 設定を保存し、相互に混入しないことを確認する。
2. 未ハイドレート状態の別インスタンスから `commitMutation` / `undo` / `redo` を呼んでも、先にストレージから全作品を復元したうえで対象作品のみ更新され、他作品データが保持されることを確認する。
3. 合算ストレージサイズが単一パック上限（1 MiB）を超えても 4 MiB / 100,000 nodes 以内であれば正常復元されることを確認する。
4. 書き込み例外・読み戻し不一致・ロールバック二次例外を注入した際、メモリ・履歴・ストレージの 3 点が既知正常状態（初回は `removeItem`）へ巻き戻り、未処理例外が発生しないことを確認する。
5. 55 回連続編集後、Undo がちょうど 50 回まで機能し、51 回目は `false` を返すことを確認する。

### S4. 厳格 JSON 検証・CSV/Markdown 安全性・確認モーダル・LIFO Escape・FileReader・Blob URL
1. 正常 JSON パックを書き出し・再読込し、軌道・AOV 設定が完全復元されることを確認する。
2. 以下の不正入力すべてが拒否され、既存状態が非破壊であることを確認する: 1 MiB 超過 UTF-8 バイト（マルチバイト含む）、10,000 nodes 超過、深さ 16 超過、ルート配列・末尾ゴミ文字、重複キー、`__proto__` / `constructor` / `prototype`（`\uXXXX` 含む）、キー／値制御文字、生および `\uXXXX` 孤立サロゲート、非有限数・`1e309`。
3. CSV 出力が先頭 BOM 1 個であり、先頭空白／改行付き数式文字列（`"  =1+1"`, `"\n+cmd"` 等）が防御され、ローカルパス（`file://localhost/...`・スペース含み `file:///...`・UNC `\\srv\share\a`・`/Users/...`・`C:\...`）が除去されていることを確認する。
4. Markdown 出力で HTML タグ・パイプ・バックスラッシュがエスケープされ、非有限値が安全に整形され、ローカルパスが除去されていることを確認する。
5. 本物の React 19 `createRoot` + `<StrictMode>` をゼロ依存 DOM ハーネスでマウントし、単一 `role="alert"`、LIFO Escape 優先順、確認モーダル、`FileReader` 1 MiB 事前拒否・競合 `abort()`・空文字エラー、`blob:` URL の追跡・タイマー猶予・アンマウント回収、IME/`repeat`/`altKey` ガードを実実行で検証する。

### S5. 実ブラウザ 3 サイズ・ダーク／ライト・既存 Scene3D 非退行
1. ダーク `1920x1080`・`1280x800`・`390x844`、ライト `1280x800` で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認する。
2. 既存の全 `scene3d-*` テストが完全通過し、`tsc --noEmit`・`biome check`・`arch-check.py`・`vite build` がすべて成功する。
