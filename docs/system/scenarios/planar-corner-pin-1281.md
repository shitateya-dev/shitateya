# シナリオ: プラナー 4 点コーナートラッキング＆スクリーン／看板差し替え合成スタジオ (#1281)

## 対象 Issue
- Issue #1281: 映像・広告制作者が動画内のスマホ画面や看板・モニターの四隅に追従させて別画像やロゴを自然な遠近感で差し替え合成できない

## 対象利用者・状況・目的
- **利用者**: 動画広告・商品紹介・モーショングラフィックスの制作担当者
- **状況**: Shitateya のタイムライン／モーショントラッキング画面で、撮影素材に映り込んだスマートフォン画面・街頭看板・ノートPCモニター・壁面ポスター・本の表紙といった斜め平面の四隅（左上・右上・右下・左下）へ差し替え面・遠近グリッド・ブランドラベルを遠近感ごと追従させたい。
- **現状の困りごと**: 単点の移動・回転・拡縮の追従にしか対応しておらず、斜め撮影やカメラの回り込みに伴う遠近歪みに合わせられないため、外部の専用合成ソフトへ持ち出す手間と手戻りが発生している。
- **実現したい状態**: トラッキング画面内の折りたたみスタジオで、四隅の複数時刻経由点（最大 64 点）の追加・編集・補間設定・代表平面プリセット適用・リアルタイム遠近プレビュー・四隅ハンドルの直接ドラッグ調整・再生／任意時刻スクラブ・境界ぼかし／不透明度／映り込み調光／表面ラベル編集・50 段 Undo/Redo・作品＆クリップ単位の永続化・5 形式書き出し（JSON／After Effects Corner Pin／CSV／Markdown／SVG）および安全な JSON 読込を一貫して完結できる。
- **対象外（明示）**: 任意の外部画像／ロゴファイルのアップロード・実映像フレームへのピクセル焼き込み合成レンダリングは本 PR（フロントエンド専用）の対象外とし、別 Issue として扱う。本 PR では表面カラー・ラベル・遠近グリッド・CSS `matrix3d`・After Effects Corner Pin / SVG / JSON 書き出しまでを対象とする。

## 前提条件と設計境界
- **ZERO-RUST 境界**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。
- **並行作業領域との非干渉**: `Photo*` / `Scene3D*` / `Cel*` / `Presets*` / `Scopes*` / `Color*` / `Fairlight*` / `Audio*` / `LayersPanel.tsx` / `MediaPool*` / `TopBar.tsx` / `Subtitle*` / `Storyboard*` は変更しない。
- **編集ファイル境界と本番 `scopeKey` 配線の明示**:
  - 変更は `src/features/tracking/`（新規 3 ファイル＋`MotionTrackingPanel.tsx` 最小配線）、シナリオ文書、シナリオテストに限定し、`EffectsInspectorTab.tsx` は本 PR では変更しない。
  - `MotionTrackingPanel` は省略可能な `projectId` / `clipId` / `scopeKey` を受け取り、**`encodeURIComponent` による衝突しない複合キー**（`scopeKey` 指定時はそのまま優先、なければ `projectId` と `clipId` の組）を `<PlanarCornerPinPanel />` へ渡す。
  - 既存 `EffectsInspectorTab.tsx` は現在 `MotionTrackingPanel` へ `projectId` / `scopeKey` を渡していないため、アプリ全体での実配線（`scopeKey` へ `projectId`＋`clipId` を渡す 2 行配線）は未実施・別フォローアップ課題として PR 本文にも明記する。テストでは明示的な `projectId`・`clipId`（および `::` を含む識別子）で完全分離を検証する。
- **`MotionTrackingPanel.tsx` 最小配線と既存契約保護**:
  - 既存の単点追従・手ブレ補正・定番レシピ・比較スロット（A/B）・検索解除・Escape 順（`tracking-share-section` → `tracking-recipes-section` → 素通し）および全静的禁止トークン規約（`tracking-mixer-qa-1193.test.ts`）を一切壊さない。
  - `tracking` タブ末尾に初期閉鎖（`open === false`）の折りたたみ `<details>` 領域（`data-testid="planar-corner-pin-disclosure"`）として配置し、展開時のみ `<PlanarCornerPinPanel />` をマウントする。
- **テーマ統一・狭幅モバイル対応・禁止トークン検査**:
  - TSX では `src/styles/theme.css` に定義済みの CSS 変数のみ使用する。新規 `PlanarCornerPinPanel.tsx` に対しても `tracking-mixer-qa-1193.test.ts` と同等の禁止トークン検査（`text-[<10px]`, `text-white`, `rgba(`, `#111317`, `#14161a`, `#1b1e24`, `#f08c5a`, `#5eb3f6`, `meter-well-bg`, `text-[var(--text-muted)]`, `opacity-50`, `opacity-80`, `maxLength`, 裸 `hover:brightness-*`, `disabled:opacity-(!=100)` ゼロ）を本テストで実行する。
  - 狭いスマホ幅インスペクタ（約 226px）を含め、ダーク（`1920x1080` / `1280x800` / `390x844`）およびライト（`1280x800`）で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` とする。
- **独立 SVG 書き出しの色解決**: ライブ表示 SVG は CSS 変数を使い、単体書き出し SVG のみ決定論的な HEX 色マップへ変換する（`var(` 漏洩ゼロ）。

## 業務ルール・検証境界・不変条件

### 1. 四隅ジオメトリ（`CornerPinQuad`）の厳密検証と固定評価順
- 4 隅座標は正規化座標 `{ tl, tr, br, bl }`、画面座標系（x 右正・y 下正）で正順は時計回り（CW: TL→TR→BR→BL）。
- **固定評価順（上からの優先順で最初に該当した異常コード `kind` を返す）**:
  1. `non_finite`: いずれかの `x` / `y` が非有限数（`NaN`, `Infinity`, `-Infinity`）。
  2. `out_of_range`: いずれかの座標が `[0, 1]` 外。
  3. `collinear`（ゼロ長辺・重複頂点・3点共線のうち、まず重複頂点／極短辺 `dist < 1e-6` を検知）と対辺交差:
     - 具体的には **`self_intersecting` → `collinear` → `inverted_winding` → `concave` → `area_too_small`** の順で評価する。
     - `self_intersecting`: 対辺（TL–TR と BR–BL、または TR–BR と BL–TL）が真に交差する、または同一直線上で重なり合う（蝶ネクタイ型・ねじれ型・折り返し重なり）。
     - `collinear`: 連続 2 頂点の距離が `VERTEX_EPS`（`1e-6`）未満（頂点重複／ゼロ長辺）、または連続 3 点の**非正規化 2D 外積** `|(b - a) × (c - b)| <= COLLINEAR_EPS`（`1e-5`）。
     - `inverted_winding`: 全 4 頂点の連続辺外積 `(p1 - p0) × (p2 - p1)` が **すべて負（`< 0`、CCW）** の裏返し状態（画面座標系では正順 CW が全外積 `> 0`）。
     - `concave`: 4 頂点の連続辺外積に正と負が混在（内角が 180° を超える凹四角形）。
     - `area_too_small`: 靴紐公式（Shoelace）による絶対面積が `MIN_QUAD_AREA`（`0.002`）未満。
- 数値編集で一時的な空文字や非凸・範囲外値を入力しても保存済みデータや直前有効プレビューを自己破損させず、入力欄へ `aria-invalid="true"` と安全な日本語案内を表示する。確定（コミット）は有効な凸四角形のみ許可する。数値入力中の `Escape` は下書きを破棄して直前の確定値へ戻す。

### 2. 3×3 射影ホモグラフィ行列 `H`・逆変換・CSS `matrix3d`
- 単位正方形 `[0,1]²` の 4 隅 `(0,0)→TL, (1,0)→TR, (1,1)→BR, (0,1)→BL` を写像する 8 変数連立方程式 `A·h = b`（`h22 = 1`）を**部分ピボット選択付きガウス消去法**で厳密解法する。
- **退化・数値ガード閾値**:
  - 最小ピボット閾値 `HOMOGRAPHY_PIVOT_EPS = 1e-10`
  - 条件数 proxy（消去中の `maxPivot / minPivot`）上限 `HOMOGRAPHY_MAX_COND_PROXY = 1e8`
  - 行列式ガード `|det(H)| < 1e-12`
  - いずれかに該当または結果に非有限値が含まれる場合は安全に `null` を返す（例外・`NaN` 漏洩ゼロ）。
- 逆行列 `inverseH` は余因子行列と `|det(H)| >= 1e-12` ガードで算出し、`projectPoint` / `unprojectPoint` は同次分母 `w` に対して `|w| < 1e-9` または（順変換／逆変換の射影安全チェックで）非有限値時に `null` を返す。
- 往復誤差 `< 1e-5` は四隅 `(0,0),(1,0),(1,1),(0,1)` に加え**内部点** `(0.5, 0.5)`, `(0.25, 0.75)`, `(0.8, 0.2)` でも全 5 プリセットについて検証する。
- `homographyToCssMatrix3d(H, widthPx, heightPx)`: `widthPx` / `heightPx` が非有限または `<= 0` の場合は `null` を返す。有効時は列優先 16 要素すべてが有限数であることを検証した `matrix3d(...)` 文字列を返す。補間結果が非凸またはホモグラフィ計算失敗時は `null` として無効 CSS 変換を出力しない。
- `buildPerspectiveGridLines(H, divisions = 4)`: `divisions` が非有限・非整数・範囲外の場合は整数 `[1, 12]` へ安全クランプ（非有限は既定 `4`）し、`(divisions + 1)` 本の水平・垂直線分を返す。

### 3. 複数時刻キーフレーム（最大 64 点）と同一時刻群・プリセット契約
- 期間 `durationMs` は有限整数 `100..600_000`（既定 `5000`）。各キーフレームは一意な `id`・`timeMs ∈ [0, durationMs]`・有効な `quad`・`easing ∈ {"linear", "ease_in", "ease_out", "ease_in_out", "hold"}`・安定順序用 `seq`（挿入連番）を持つ。
- 上限 **64 点**。追加時に 64 点を超える場合は拒否し、日本語案内を表示する。**重複 `id` の追加・読込は拒否**する。
- **0 点・最終 1 点**: キーフレームが 0 点にならないよう**最終 1 点の削除は拒否**し日本語案内を表示する。外部データ検証でも空配列 `keyframes: []` は拒否する。
- **時刻・期間の境界**:
  - キーフレーム追加・更新時の `timeMs` 非有限値および `[0, durationMs]` 範囲外は拒否（数値入力中ドラフトは非破壊）。
  - `durationMs` 短縮時は既存キーフレームの `timeMs > nextDurationMs` を保持できず壊れるのを防ぐため、`durationMs` を `max(100, existingMaxTimeMs)` 未満へ短縮しようとした場合は拒否するか、または一括明示操作でクランプせず拒否案内する（**本仕様では既存 KF 最大時刻未満への短縮を拒否**し、データ損失を防ぐ）。
  - 補間クエリ時刻 `t` が非有限値の場合は安全に `0` へフォールバック（または評価失敗扱いでなく `t = 0` にクランプ）せず、明示的に先頭キーフレーム（`t = 0`）を返し非有限値を漏らさない。
- **同一時刻群の正確な解決と更新安定性**:
  - `(timeMs ASC, seq ASC)` で安定ソートする。
  - **既存キーフレームの編集・更新時は `seq` を維持**（削除→末尾追加による Hold/非Hold 勝敗の反転事故を防ぐ）。
  - 先頭以前: 先頭 `quad` を維持。末尾以降: 末尾 `quad` を維持。
  - クエリ時刻 `t` における `prev` は `k.timeMs <= t` を満たす**最後の要素**、`next` は `k.timeMs > t` を満たす**最初の要素**とする。
  - `prev.easing === "hold"` の場合、`prev.timeMs <= t < next.timeMs` の全区間で `prev.quad` を厳密に保持し、`next.timeMs` 到達時点で切り替える。
  - 非 `hold` の場合は `u = (t - prev.timeMs) / (next.timeMs - prev.timeMs)` にイージング（`linear` / `ease_in: u²` / `ease_out: 1-(1-u)²` / `ease_in_out: u²(3-2u)`）を適用して 4 隅を補間し、万一非凸になる場合は検証エラー付きで返し、`matrix3d` は `null` フォールバック・UI に安全警告を表示する。
- **5 種代表平面プリセット**: `smartphone`（スマホ画面）・`billboard`（街頭看板）・`laptop`（ノートPCモニター）・`poster`（壁面ポスター）・`book_cover`（本の表紙）。
  - プリセット適用は**「現在時刻のキーフレームのみ差し替え（同一時刻に複数あれば末尾の `quad` を更新し、なければ新規追加して上限 64 点チェック）」ではなく、直感的な即時プレビュー比較と Undo 1 手復元のために「対象平面の標準 4 隅と推奨合成設定を適用しつつ、全キーフレームを 0ms 始点の単一キーフレームへ置換する（明示確認ラベル付き）」**とする。1 回の Undo で適用前の複数キーフレーム一式へ完全復元できる。
- **合成設定**: `enabled` / `showGrid` / `showHandles`（boolean）、`featherPx`（`0..32`）、`opacity`（`0..1`）、`glareDimming`（`0..1`）、`surfaceLabel`（トリム後 `0..48` 文字、制御文字 `U+0000..U+001F`/`U+007F`・孤立サロゲート拒否）、`surfaceColorToken`（`"blue" | "emerald" | "amber" | "purple" | "neutral"`）、`compWidth`（`64..7680`）・`compHeight`（`64..4320`）・`fps`（`1..120`）。

### 4. 5 形式書き出し・読込安全性・厳格サニタイズ
- **単一パック JSON**（`format: "shitateya-planar-corner-pin-pack"`, `version: 1`）上限: UTF-8 **`1,048,576` B ちょうど許可 / `1,048,577` B 拒否**、ノード **`10,000` 許可 / `10,001` 拒否**、深さ **`16` 許可 / `17` 拒否**（`{` / `[` 突入時に `depth + 1 > maxDepth` で off-by-one 防止。既存単点トラッキングの深さ 24 と混同しない）。
  - 単一ルートオブジェクト限定・末尾ゴミ文字拒否・配列/オブジェクト構文厳格検証・汚染キー（`__proto__` / `constructor` / `prototype`）拒否・**復号後重複オブジェクトキー**拒否・制御文字/`0x7F` 拒否・生および `\uXXXX` 孤立サロゲート拒否・非有限数およびオーバーフロー無限大拒否・`format !== "shitateya-planar-corner-pin-pack"` および `version !== 1` 拒否・**外部 JSON の `__quarantined` キー拒否**。
- **合算ストレージ復元上限**（単一パックとは厳密分離）: UTF-8 **`4,194,304` B（4 MiB）許可 / +1 拒否**、ノード **`100,000` 許可 / +1 拒否**、深さ **`16` 許可 / `17` 拒否**。
  - トップレベル（`version: 1`, `scopes` プレーンオブジェクト）を厳格検証したうえで複合スコープキー単位に隔離復元する。
  - 1 スコープが破損しても他の正常スコープは欠損せず復元・読み取りできる。
  - 破損スコープは内部隔離状態（`loadCorrupted: true`）および保存時の無汚染 `__quarantined: true` マーカー（外部読込パックの同名キーとは厳密に区別し、ストレージ書込層のみが管理）として保持する。
  - 他スコープ書込時は既存破損スコープの `__quarantined` マーカーを保持し、同スコープの明示リセットまたは有効新規保存時にのみ解除する。
  - **トップレベル自体が破損（`globalCorrupted === true`）の場合**、別スコープの書込で解析不能な生データをサイレント消去せず、書込を安全に拒否して日本語案内を返す（明示リセット時のみ初期化可能）。
- **After Effects Corner Pin テキスト**: `Adobe After Effects 8.0 Keyframe Data` 形式で `TL → Upper Left` / `TR → Upper Right` / `BR → Lower Right` / `BL → Lower Left` の各セクションへフレーム番号（`Math.round((timeMs / 1000) * fps)`）とピクセル座標（`x * compWidth`, `y * compHeight`）を出力し、`End of Keyframe Data` で終端する。`surfaceLabel` 内の改行・制御文字・`End of Keyframe Data` 等のヘッダー偽装行を無害化する。
- **CSV**: 先頭単一 UTF-8 BOM（`\uFEFF`）。RFC 4180 準拠の二重引用符クォート内で、先頭の ASCII 空白・NBSP（`\u00A0`）・全角空白（`\u3000`）・ゼロ幅空白（`\u200B`）・BOM（`\uFEFF`）・CR/LF・制御文字をまたいで数式開始文字（`=`, `+`, `-`, `@`, `\t`, `\r`）を単一引用符 `'` で無害化する。ローカルパス（`file:///...`, `\\server\share\...`, `/Users/...`, `/home/...`, `/tmp/...`, `C:\...`）のみ除去し、拡張子なし `file:///` の後続通常文（`v1.0` や `1/2` 等）は誤削除しない。
- **Markdown**: 単一パスエスケープ（`\` `|` `*` `_` `` ` `` `<` `>` `[` `]` `!` `(` `)`）、制御文字除去・改行の平坦化、非有限数値は `"—"` へ変換（`NaN` / `Infinity` 漏洩ゼロ）。
- **SVG**: XML 1.0 で表現不能な制御文字（`U+0000..0008`, `000B`, `000C`, `000E..001F`）を除去し、5 文字 XML エスケープ（`&` `<` `>` `"` `'`）、`xmlns="http://www.w3.org/2000/svg"`・`viewBox`・外部参照ゼロ・テーマ色トークンの HEX 決定論変換（`var(` ゼロ）・有限座標のみ出力。

### 5. 永続化・未ハイドレート保護・SSR 安全・4 状態ロールバック
- `hydrateFromStorage()` は `storage` 未提供時（SSR）にも `hydrated = true` を設定して安全に復帰する。
- `commitMutation` / `undo` / `redo` / `resetScope` は**必ず先頭で `hydrateFromStorage()` を完了してから**直前状態（`buckets` / `lastKnownGoodRaw` / `globalCorrupted` / `storage`）を退避し、未ハイドレート書込で他スコープを消失させない。
- 読み取り関数（`getPlanarCornerPinSnapshot` 等）はメモリ内 `buckets` や他スコープや `localStorage` を一切破壊変更せず、`readOnlyCacheCorrupted` を正しく保持し、**連続 2 回読取でも 2 回目以降 `loadCorrupted: true` を維持**する。
- 容量超過・書込例外・読戻し不一致時は **4 状態ロールバック**（`buckets` / `lastKnownGoodRaw` / `globalCorrupted` / `localStorage`）を実行し、読み取りキャッシュも整合クリアする。
- **50 段 Undo/Redo** を複合スコープ単位に独立保持し、別クリップ・別作品へ履歴が漏れない。

### 6. DOM・キーボード・再生・FileReader・Blob・確認モーダル契約
- **単一 `role="alert"`**: `PlanarCornerPinPanel` 内で表示する `role="alert"` は常に **最大 1 要素**（`<= 1`）へ集約し、破損時の連続 2 回読取および `<StrictMode>` 再マウントでも警告を維持する。
- **LIFO Escape 優先順**:
  - 確認モーダル表示中およびハンドルドラッグ中は `registerModalEscapeHandler`（capture 相当の LIFO 最優先管理）へ登録し、1 回の `Escape` で最前面（確認モーダル→ドラッグ中断→数値下書き復帰→背後ドロワーの順）**1 つだけ**を閉じ、背後の `MotionTrackingPanel` ドロワー（`tracking-share-section` / `tracking-recipes-section`）と二重閉鎖しない。
  - 親再レンダー・折りたたみ閉鎖・`disabled`・アンマウント時に `registerModalEscapeHandler` 登録が残留しない（`hasActiveModalEscapeHandler() === false`）。
- **ドラッグ中断**: 進行中ハンドルドラッグは `Escape`・`pointercancel`・`blur`・`lostpointercapture`・`disabled` 化・折りたたみ閉鎖・アンマウント時にドラフトを破棄して元座標へ戻し、Undo 履歴を積まない。
- **キーボード境界**: IME 変換中（`isComposing` / `keyCode === 229`）・`repeat`・`altKey`・`ctrlKey`・`metaKey` はボタン発動キーを遮断または素通し（`Ctrl+S` / `Alt+1` 等のアプリ共通ショートカットを奪わない）。
- **リアルタイム再生（`rAF`）**:
  - `document.hidden === true` のときは再生開始を抑止する。
  - 初回フレームを含む `dt` は `Math.max(0, Math.min(100, now - lastTime))` でクランプする。
  - 終端到達で停止し、停止後の再再生時は先頭（`0ms`）から再生再開する。
  - `visibilitychange` で `hidden` になったら自動停止し、`disabled` 化・折りたたみ閉鎖・アンマウント時に `cancelAnimationFrame` とイベント解除を確実に行う。
- **JSON ファイル読込（`FileReader`）**:
  - 読込前に `file.size > 1_048_576` を事前拒否（`1,048,576` 許可、`1,048,577` 拒否）。
  - 空ファイル・空文字・`onerror`・予期せぬ `onabort`・非文字列 `result` はローディング固着せず明示エラー（`role="alert"`）へ復帰する。
  - 同一ファイルを再選択できるよう処理時に `input.value = ""` へリセットする。
  - 連続読込競合・スコープ切替・`disabled`・アンマウント時は進行中 `FileReader.abort()` を呼び、遅着 `onload` を世代カウンタで無視する。
  - 有効な読込データは確認モーダルを表示し、**キャンセルで現在状態完全不変**、**確定で反映＆Undo 1 手で復元可能**。**確認モーダル表示中のスコープ切替／`disabled` 化では保留データを破棄してモーダルを自動閉鎖**する。
- **書き出し Blob / Download 安全**:
  - `URL.createObjectURL` 自体の例外も含め `try/catch/finally` で安全処理し、生成した `blob:` URL は追跡して `anchor.click()` が例外を投げても確実に `revokeObjectURL` を実行、アンマウント時にも未回収 URL を全件解放する。
- **本物の DOM テスト必須**: `if (typeof document === "undefined") return;` 等のスキップを禁止し、ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋React 19 `createRoot` + `<StrictMode>` で全上記契約を実実行検証する。

## 利用者操作シナリオ（通し検証）
1. **通常編集・プリセット・プレビュー**: クリップ A のモーショントラッキング画面で「プラナー 4 点コーナーピン」を開き、「街頭看板」プリセットを適用すると、遠近グリッド・4 隅ハンドル・ホモグラフィ `matrix3d` が即時更新され、Undo 1 回で適用前へ戻る。
2. **異常四角形ガード・数値入力耐性**: 蝶ネクタイ型・3 点共線・裏返し・凹四角形・最小面積未満・範囲外・非有限値を優先順位通りに検知し、一時空文字入力中も直前の有効プレビューと保存状態は破損せず、入力欄に `aria-invalid="true"` と日本語案内が表示される。数値入力中 Escape で確定値へ戻る。
3. **複数時刻キーフレーム・同一時刻 Hold 補間・再生**: 0ms・2000ms（同一時刻 Hold/非 Hold 群と編集時の `seq` 保持）・4000ms の経由点を追加・スクラブ・再生し、最終 1 点削除拒否・`durationMs` 短縮拒否・`document.hidden` 開始抑止＆自動停止・終端後の先頭再再生・アンマウント時 `rAF` 解放を確認する。
4. **合成調整・5 形式書き出し・安全性**: 境界ぼかし・不透明度・映り込み調光・表面ラベルを編集し、AE Corner Pin / JSON / CSV / Markdown / SVG を生成・ダウンロード（`createObjectURL` 例外・`anchor.click()` 例外時の `revokeObjectURL` 含む）。全サニタイズ境界と `var(` ゼロが保たれる。
5. **JSON ファイル読込と確認モーダル**: 1 MiB ちょうど許可／+1 拒否、競合 `abort()`、空ファイル・`onerror`・非文字列エラー、同一ファイル再選択リセット、確認モーダル中のスコープ切替破棄、キャンセル不変、確定反映＋Undo 復元を実行する。
6. **作品／クリップ分離・ストレージ破損隔離・4 状態ロールバック**: 識別子に `::` を含む複数スコープが混在せず、1 スコープ破損時の他スコープ無汚染・`__quarantined` 保持・`globalCorrupted` 書込保護・連続 2 回読取＆StrictMode 下での単一 `role="alert"` 維持・4 状態ロールバックを検証する。
7. **モバイル＆テーマ・静的禁止トークン確認**: `PlanarCornerPinPanel.tsx` の禁止トークンゼロを確認し、実 Chrome のダーク `1920x1080` / `1280x800` / `390x844` とライト `1280x800` で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を満たす。
