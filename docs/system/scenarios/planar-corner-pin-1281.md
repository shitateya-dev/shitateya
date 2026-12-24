# シナリオ: プラナー 4 点コーナートラッキング＆スクリーン／看板差し替え合成スタジオ (#1281)

## 対象 Issue
- Issue #1281: 映像・広告制作者が動画内のスマホ画面や看板・モニターの四隅に追従させて別画像やロゴを自然な遠近感で差し替え合成できない

## 対象利用者・状況・目的
- **利用者**: 動画広告・商品紹介・モーショングラフィックスの制作担当者
- **状況**: Shitateya のタイムライン／モーショントラッキング画面で、撮影素材に映り込んだスマートフォン画面・街頭看板・ノートPCモニター・壁面ポスター・本の表紙といった斜め平面の四隅（左上・右上・右下・左下）へ別画像やロゴを遠近感ごと自然に追従・差し替え合成したい。
- **現状の困りごと**: 単点の移動・回転・拡縮の追従にしか対応しておらず、斜め撮影やカメラの回り込みに伴う遠近歪みに合わせられないため、外部の専用合成ソフトへ持ち出す手間と手戻りが発生している。
- **実現したい状態**: トラッキング画面内の折りたたみスタジオで、四隅の複数時刻経由点（最大 64 点）の追加・編集・補間設定・代表平面プリセット適用・リアルタイム遠近プレビュー・四隅ハンドルの直接ドラッグ調整・再生／任意時刻スクラブ・境界ぼかし／不透明度／映り込み調光／表面ラベル編集・50 段 Undo/Redo・作品＆クリップ単位の永続化・5 形式書き出し（JSON／After Effects Corner Pin／CSV／Markdown／SVG）および安全な JSON 読込を一貫して完結できる。

## 前提条件と設計境界
- **ZERO-RUST 境界**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は一切変更しない。
- **並行作業領域との非干渉**: `Photo*` / `Scene3D*` / `Cel*` / `Presets*` / `Scopes*` / `Color*` / `Fairlight*` / `Audio*` / `LayersPanel.tsx` / `MediaPool*` / `TopBar.tsx` / `Subtitle*` / `Storyboard*` は変更しない。
- **`MotionTrackingPanel.tsx` 最小配線と既存契約保護**:
  - 既存の単点追従・手ブレ補正・定番レシピ・比較スロット（A/B）・検索解除・Escape 順（`tracking-share-section` → `tracking-recipes-section` → 素通し）および全静的禁止トークン規約（`tracking-mixer-qa-1193.test.ts`）を一切壊さない。
  - `tracking` タブ末尾に初期閉鎖（`open === false`）の折りたたみ `<details>` 領域（`data-testid="planar-corner-pin-disclosure"`）として配置し、展開時のみ `<PlanarCornerPinPanel />` をマウントする。
  - `projectId` と `clipId` の名前空間分離を `scopeKey`（省略時は `"default"`）または明示プロパティから解決する。
- **テーマ統一・狭幅モバイル対応**:
  - TSX では `src/styles/theme.css` に定義済みの CSS 変数のみ使用する。ハードコード色・`rgba(` 直書き・`10px` 未満フォント・`disabled:opacity-(!=100)`・`maxLength` はゼロとする。
  - 狭いスマホ幅インスペクタ（約 226px）を含め、ダーク（`1920x1080` / `1280x800` / `390x844`）およびライト（`1280x800`）で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` とする。
- **独立 SVG 書き出しの色解決**: ライブ表示 SVG は CSS 変数を使い、単体書き出し SVG のみ決定論的な HEX 色マップへ変換する（`var(` 漏洩ゼロ）。

## 業務ルール・検証境界・不変条件

### 1. 四隅ジオメトリ（`CornerPinQuad`）の厳密検証
- 4 隅座標は正規化座標 `{ tl, tr, br, bl }`、各点 `{ x, y }` は有限数かつ `[0, 1]`。
- 以下の異常四角形を必ず検知し、具体的な日本語エラーメッセージと異常コード（`kind`）を返す：
  - `non_finite`: 非有限値（`NaN`, `Infinity`, `-Infinity`）を含む。
  - `out_of_range`: いずれかの座標が `[0, 1]` 外。
  - `area_too_small`: 靴紐公式（Shoelace）による絶対面積が `MIN_QUAD_AREA`（`0.002`）未満。
  - `self_intersecting`: 対辺（TL–TR と BR–BL、または TR–BR と BL–TL）が交差する蝶ネクタイ型・ねじれ型。
  - `collinear`: 連続 3 点の外積絶対値が `COLLINEAR_EPS`（`1e-5`）以下。
  - `concave`: 内角の一つが 180° を超え、外積の符号が一致しない凹四角形。
  - `inverted_winding`: 全 4 頂点の外積が負（画面座標系 CW: TL→TR→BR→BL の裏返し状態）。
- 数値編集で一時的な空文字や非凸・範囲外値を入力しても保存済みデータや直前有効プレビューを自己破損させず、入力欄へ `aria-invalid="true"` と安全な日本語案内を表示する。確定（コミット）は有効な凸四角形のみ許可する。

### 2. 3×3 射影ホモグラフィ行列 `H`・逆変換・CSS `matrix3d`
- 単位正方形 `[0,1]²` の 4 隅 `(0,0)→TL, (1,0)→TR, (1,1)→BR, (0,1)→BL` を写像する 8 変数連立方程式 `A·h = b`（`h22 = 1`）を**部分ピボット選択付きガウス消去法**で厳密解法する。
- ピボット絶対値が特異閾値未満・行列の最大ピボット比（条件数 proxies）が許容上限超過・結果に非有限値が含まれる場合は安全に `null`（失敗）を返し、例外や `NaN` を下流へ漏らさない。
- 逆行列 `inverseH` は余因子行列と行列式ガードで算出し、有効な全凸四角形・5 プリセットについて `unproject(inverseH, project(H, u, v))` の往復誤差を `1e-5` 未満とする。
- CSS `matrix3d(...)` は指定ピクセル寸法 `(widthPx, heightPx)` 上の列優先 16 要素文字列として出力し、全 16 要素が有限数であることを保証する。
- 遠近グリッド線生成（`divisions` 既定 `4`、整数 `1..12`）はホモグラフィ射影で `(divisions + 1)` 本の水平・垂直線分を返す。

### 3. 複数時刻キーフレーム（最大 64 点）と同一時刻群の正確な解決
- 期間 `durationMs` は有限整数 `100..600_000`（既定 `5000`）。各キーフレームは `id`・`timeMs ∈ [0, durationMs]`・有効な `quad`・`easing ∈ {"linear", "ease_in", "ease_out", "ease_in_out", "hold"}` を持つ。
- 上限 **64 点**。追加時に 64 点を超える場合は拒否し、日本語案内を表示する。
- **補間規則**:
  - 最初のキーフレーム以前: 先頭キーフレームの `quad` を維持。
  - 最後のキーフレーム以降: 末尾キーフレームの `quad` を維持。
  - 同一時刻 `timeMs` に複数キーフレームが存在する群は `(timeMs ASC, 挿入順 ASC)` で安定ソートし、**クエリ時刻 `t` における直前キーフレーム `prev` は `k.timeMs <= t` を満たす最後の要素**、直後 `next` は `k.timeMs > t` を満たす最初の要素とする。
  - `prev.easing === "hold"` の場合、`prev.timeMs <= t < next.timeMs` の全区間で `prev.quad` を厳密に保持し、`next.timeMs` 到達時点で切り替える（同一時刻群の末尾が `hold` なら保持、非 `hold` なら末尾のイージングで `next` へ補間）。
  - 非 `hold` の場合は `u = (t - prev.timeMs) / (next.timeMs - prev.timeMs)` に対して指定イージング（`linear` / `ease_in: u²` / `ease_out: 1-(1-u)²` / `ease_in_out: u²(3-2u)`）を適用して 4 隅を補間し、補間結果が万一非凸になる場合はその検証結果を付随させて安全警告を表示する。

### 4. 5 種代表平面プリセットと合成オーバーレイ設定
- 5 種すべてが相互に異なる有効凸四角形と初期合成設定を持つ：
  1. `smartphone`（スマホ画面）
  2. `billboard`（街頭看板）
  3. `laptop`（ノートPCモニター）
  4. `poster`（壁面ポスター）
  5. `book_cover`（本の表紙）
- 合成設定:
  - `enabled`（boolean）
  - `showGrid`（boolean）
  - `showHandles`（boolean）
  - `featherPx`（`0..32`、有限クランプ）
  - `opacity`（`0..1`、有限クランプ）
  - `glareDimming`（`0..1`、映り込み調光、有限クランプ）
  - `surfaceLabel`（トリム後 `0..48` 文字、制御文字 `U+0000..U+001F`/`U+007F`・孤立サロゲート拒否）
  - `surfaceColorToken`（`"blue" | "emerald" | "amber" | "purple" | "neutral"`）
  - `compWidth`（`64..7680`）・`compHeight`（`64..4320`）・`fps`（`1..120`）
- プリセット適用は 1 回の Undo 履歴に積まれ、Undo 1 回で適用前状態へ完全復元できる。

### 5. 5 形式書き出し・読込安全性・厳格サニタイズ
- **単一パック JSON**（`format: "shitateya-planar-corner-pin-pack"`, `version: 1`）上限: UTF-8 **`1,048,576` B（1 MiB）** / ノード **`10,000`** / 深さ **`16`**（`{` / `[` 突入時に `depth + 1 > maxDepth` で off-by-one 防止）。
  - 単一ルートオブジェクト限定・末尾ゴミ文字拒否・配列/オブジェクト構文厳格検証・汚染キー（`__proto__` / `constructor` / `prototype`）拒否・**復号後重複オブジェクトキー**拒否・制御文字/`0x7F` 拒否・生および `\uXXXX` 孤立サロゲート拒否・非有限数およびオーバーフロー無限大拒否。
- **合算ストレージ復元上限**（単一パックとは厳密分離）: UTF-8 **`4,194,304` B（4 MiB）** / ノード **`100,000`** / 深さ **`16`**。
  - トップレベル（`version: 1`, `scopes` オブジェクト）を厳格検証したうえで、`projectId::clipId` スコープ単位に隔離復元する。
  - 1 スコープが破損しても他の正常スコープは欠損せず復元・読み取りでき、破損スコープには `loadCorrupted: true` と無汚染の `__quarantined` マーカー（保存書戻し時も正常スコープを汚染せず隔離状態を保持）を維持する。
- **After Effects Corner Pin テキスト**: `Adobe After Effects 8.0 Keyframe Data` 形式で Upper Left / Upper Right / Lower Right / Lower Left 各コーナーのフレーム番号・ピクセル座標を出力し、`End of Keyframe Data` で終端する。ラベル・メモ等に含まれる改行・制御文字は必ず無害化する。
- **CSV**: 先頭単一 UTF-8 BOM（`\uFEFF`）。先頭の ASCII 空白・NBSP（`\u00A0`）・全角空白（`\u3000`）・CR/LF・制御文字・混入 BOM をまたいで数式開始文字（`=`, `+`, `-`, `@`, `\t`, `\r`）を単一引用符で無害化する。ローカルパス（`file:///...`, `/Users/...`, `C:\...` 等）のみを除去し、拡張子なし `file:///` の後続通常文（`v1.0` や `1/2` 等）は誤削除しない。
- **Markdown**: 単一パスエスケープ（`\` `|` `*` `_` `` ` `` `<` `>` `[` `]`）、改行の平坦化、非有限数値は `"—"` へ変換（`NaN` / `Infinity` 漏洩ゼロ）。
- **SVG**: テーマ色トークンを HEX へ決定論的変換（`var(` ゼロ）、`<title>` / 表面ラベル / 属性を完全 XML エスケープ、有限数値座標のみ出力。

### 6. 永続化・未ハイドレート保護・SSR 安全・3 点ロールバック
- `hydrateFromStorage()` は `storage` 未提供時（SSR）にも `hydrated = true` を設定して安全に復帰する。
- `commitMutation` / `undo` / `redo` / `resetScope` は**必ず先頭で `hydrateFromStorage()` を完了してから** `prevBuckets` 等を退避し、未ハイドレート書込で他スコープを消失させない。
- 読み取り関数（`getPlanarCornerPinSnapshot` 等）はメモリ内 `buckets` や他スコープを一切破壊変更せず、`readOnlyCacheCorrupted` を正しく保持・更新する。
- 保存・読込・容量超過・書込例外・読戻し不一致時は `buckets` / `lastKnownGoodRaw` / `globalCorrupted` / `localStorage` の **3 点ロールバック**を実行し、読み取りキャッシュも整合クリアする。
- **50 段 Undo/Redo** をスコープ単位に独立保持し、別クリップ・別作品へ履歴が漏れない。

### 7. DOM・キーボード・再生・FileReader・Blob・確認モーダル契約
- **単一 `role="alert"`**: エラー通知・破損警告は重複表示せず常に単一の `role="alert"` 要素へ集約し、破損時の連続 2 回読取および `<StrictMode>` 再マウントでも警告を維持する。
- **LIFO Escape 優先順**:
  - ドラッグ中 Escape → ドラフト破棄・元座標復帰（Undo 未記録）。
  - 読込確認モーダル表示中 Escape → モーダルのみ閉じる（状態不変）。
  - 親再レンダー・折りたたみ閉鎖・`disabled`・アンマウント時に `registerModalEscapeHandler` 登録が残留しない（リークゼロ）。
- **キーボード境界**:
  - IME 変換中（`isComposing` / `keyCode === 229`）・`repeat`・`altKey`・`ctrlKey`・`metaKey` はボタン発動キーを遮断または素通し（`Ctrl+S` / `Alt+1` 等のアプリ共通ショートカットを絶対に奪わない）。
- **リアルタイム再生（`rAF`）**:
  - 再生中は `requestAnimationFrame` で `dt` を安全クランプ（最大 `100ms`）して時刻を進め、終端で停止（またはループ）。
  - `document` の `visibilitychange` で `hidden` になったら自動停止し、`disabled` 化・折りたたみ閉鎖・アンマウント時に `cancelAnimationFrame` とイベント解除を確実に行う。
- **JSON ファイル読込（`FileReader`）**:
  - 読込前に `file.size > 1_048_576` を事前拒否（`1,048,576` 許可、`1,048,577` 拒否）。
  - 空ファイル・空文字は明示エラー（`role="alert"`）。
  - 連続読込競合・スコープ切替・`disabled`・アンマウント時は進行中 `FileReader.abort()` を呼び、遅着 `onload` を世代カウンタで無視する。
  - 有効な読込データは確認モーダルを表示し、**キャンセルで現在状態完全不変**、**確定で反映＆Undo 1 手で復元可能**とする。
- **書き出し Blob / Download 安全**:
  - `URL.createObjectURL` で生成した `blob:` URL は追跡し、`anchor.click()` が例外を投げても `try/finally` で確実に `revokeObjectURL` を実行し、アンマウント時にも未回収 URL を全件解放する。
- **本物の DOM テスト必須**: `if (typeof document === "undefined") return;` 等のスキップを禁止し、ゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋React 19 `createRoot` + `<StrictMode>` で全上記契約を実実行検証する。

## 利用者操作シナリオ（通し検証）
1. **通常編集・プリセット・プレビュー**: クリップ A のモーショントラッキング画面で「プラナー 4 点コーナーピン」を開き、「街頭看板」プリセットを適用すると、遠近グリッド・4 隅ハンドル・ホモグラフィ `matrix3d` が即時更新され、Undo 1 回で適用前へ戻る。
2. **異常四角形ガード・数値入力耐性**: 左上・右上・右下・左下の座標を蝶ネクタイ型に交差入力または一時空文字にすると、直前の有効プレビューと保存状態は破損せず、入力欄に `aria-invalid="true"` と日本語の交差警告が表示される。有効な凸四角形へ戻すと警告が消え、反映できる。
3. **複数時刻キーフレーム・同一時刻 Hold 補間・再生**: 0ms・2000ms（同一時刻 Hold/非 Hold を含む）・4000ms の経由点を追加・スクラブ・再生し、`visibilitychange: hidden` で自動停止、アンマウント時に `rAF` が解放される。
4. **合成調整・5 形式書き出し・安全性**: 境界ぼかし・不透明度・映り込み調光・表面ラベルを編集し、AE Corner Pin / JSON / CSV / Markdown / SVG を生成・ダウンロード（`anchor.click()` 例外時の `revokeObjectURL` 含む）。CSV 数式防御・Markdown 非有限値 `"—"`・SVG XML エスケープ・`var(` ゼロが保たれる。
5. **JSON ファイル読込と確認モーダル**: 1 MiB 超過拒否・競合 `abort()`・空ファイルエラーを確認した後、正常 JSON を読み込んで確認モーダルのキャンセル（不変）と確定（反映＋Undo 復元）を実行する。
6. **作品／クリップ分離・ストレージ破損隔離・3 点ロールバック**: クリップ A とクリップ B（別作品含む）が相互に混在せず、クリップ A の保存データ破損・容量超過・書込例外時にもクリップ B が無汚染で復元され、破損警告が単一 `role="alert"` で連続読取＆StrictMode 下でも維持される。
7. **モバイル＆テーマ確認**: 実 Chrome のダーク `1920x1080` / `1280x800` / `390x844` とライト `1280x800` で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を満たし、変更前後の 3 サイズ確認画像を比較できる。
