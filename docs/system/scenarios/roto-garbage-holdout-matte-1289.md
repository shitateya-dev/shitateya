# 利用者シナリオ：ロトスコープ・ガベージマット＆ホールドアウトマスク・キーフレーム合成スタジオ（Issue #1289）

対象画面：`クロマキー / ルマキー`（`ChromaKeyPanel` 内の折りたたみ式 **ロトマット／保護マスクスタジオ**）

前提・非接触範囲：
- 既存のクロマキー・ルマキー設定、定番 4 種プリセット、自作設定プリセット管理、比較 A/B スロット、Undo/Redo を一切壊さない。
- 既存 UI 品質契約（`ux-v24-polish-645`：`disabled:opacity-100`・`disabled:cursor-not-allowed`・`disabled:border-[var(--select-border-disabled)]` / `disabled:text-[var(--select-fg-disabled)]`・`10px` 未満文字ゼロ・親 `opacity-60` ゼロ、`chromakey-warp-qa-1216`：`truncate`・HTML `maxLength=`・`bg/border/text-(white|black)` 禁止）を維持する。
- TSX UI スタイルにおけるハードコード色・`rgba(` を禁止する（SVG 書き出し用 HEX 解決やデータ値・既存 `ChromaKeyPanel` のスウォッチ HEX 定数は除外）。
- 親画面（`EffectsInspectorTab.tsx`）・Rust 側・IPC 契約・共通テーマ定義・他機能領域には一切手を触れない。
- **作品・クリップ配線のスコープ境界**：本 PR では `EffectsInspectorTab.tsx` を非接触とするため、実アプリ画面で `EffectsInspectorTab` が `projectId` / `clipScopeKey` を渡すまでは既定スコープ（`"default-project"` / `"default-clip"`）で動作する（既知の未配線・別 Issue で配線予定）。`ChromaKeyPanel` は任意 `projectId?: string` と既存 `clipScopeKey?: string` を `RotoMatteStudioPanel` へそのまま引き渡し、ストアおよびパネル単体統合契約では別作品・別クリップの完全分離を自動検証で担保する。

## 主な利用者

グリーンバック／ブルーバック撮影の合成作業を行う映像編集者・VFX 担当者。背景シート外の照明スタンドやマイクブームを不要領域として除外しつつ、被写体内部の緑色の衣装・小物・ロゴが色抜きで穴開きしないよう保護したい。

## 契約・定義（テスト・実装の共通正解基準）

- **複数マスク層モデル**：最大 12 層。各層は ID・名称（最大 80 文字）・種別（`garbage`: 不要領域除外・アルファ `0` 強制方向／`holdout`: 被写体保護・アルファ `1` 強制方向）・`enabled`（有効/無効）・`locked`（ロック）・`inverted`（反転）・`featherPx`（境界ぼかし `0..64`）・`expansionPx`（収縮拡張 `-32..32`）・`opacity`（不透明度 `0..100`%）・キーフレーム配列（`1..32` 点／層）を持つ。
  - `locked: true` の層でも**ロック解除操作自体は常に可能**とする。ロック中は頂点移動・頂点入力・層設定変更・キーフレーム追加／削除・単層削除を拒否する。プリセット適用および JSON 読込は確認モーダル承認のうえスタジオ全体設定の置換として扱う（確認前はロック層も含め不変）。
- **多角形頂点検証**：1 キーフレームあたり `3..16` 頂点、正規化座標 `[0, 1]²`。次のいずれかを満たす入力は拒否して直前の有効状態を維持し、対象編集欄へ `aria-invalid="true"` と日本語エラー案内を出す。
  - 非有限値（`NaN` / `Infinity` / `-Infinity`）または `[0, 1]` 範囲外
  - 頂点間のユークリッド距離 `< 1e-4`（隣接・非隣接の重複頂点）
  - 符号付き面積の絶対値（靴紐公式）`< 1e-4`（極端な潰れ・共線）
  - 自己交差（非隣接辺の交差、辺上の頂点接触、および T 字を含む共線重複）
  - 頂点数 `< 3` または `> 16`
  - ドラッグ操作中に範囲外・自己交差へ到達した場合、`pointerup` 確定時は検証失敗として直前の確定座標へ戻しエラー案内を表示する（未確定座標をストア・Undo 履歴へ流さない）。
- **複数時刻キーフレーム補間**：各層 `1..32` 点。時刻 `timeMs` は `0 <= timeMs <= 86_400_000` の有限整数ミリ秒。イージング種別は `linear` / `ease_in` / `ease_out` / `ease_in_out` / `hold`。
  - **同一時刻キーフレーム解決規約（右連続）**：キーフレームは `timeMs` 昇順・配列挿入順の安定ソートで整理し、同一時刻の連続群 `group(T)` を作る。
    - 新規追加で同一時刻が既に存在するときは「群の末尾へ追記」ではなく**同値時刻の既存キーフレームを更新置換**する（UI 追加時の重複爆発を防止）。読込 JSON やエンジン直接入力で同一時刻が複数混在する場合も以下で一貫解決する。
    - `t <= minTime` では最小時刻群の**末尾**要素の頂点を返す。
    - `t >= maxTime` では最大時刻群の**末尾**要素の頂点を返す。
    - `t === group(T).timeMs` ちょうどでは `group(T)` の**末尾**要素の頂点を返す（右連続）。
    - `group(T_i).timeMs < t < group(T_{i+1}).timeMs` では、始端を **`group(T_i)` の末尾要素**、終端を **`group(T_{i+1})` の先頭要素**とし、イージングおよび `hold` 判定は**始端要素（`group(T_i)` 末尾）の `easing`** に従う。
  - **異なる頂点数の補間方式（単一固定）**：始端 `a`・終端 `b` で `t === 0` なら `a`、`t === 1` なら `b` をそのまま返す。`0 < t < 1` かつ頂点数が異なる場合は、まず両多角形を反時計回り（CCW）へ正規化した上で、目標頂点数 `N = min(16, max(a.length, b.length))` で**周囲長等間隔リサンプリング**を行い、先頭頂点（最小 `(y, x)` に最も近い点）を基準に循環シフトして線形補間する。補間結果が自己交差・面積潰れ等の検証に落ちる場合は始端 `a` へ安全フォールバックする。
- **アルファ合成評価（単位・基準解像度・優先順・面積率）**：
  - 画素 `(x, y)` の正規化サンプリング中心座標は `u = (x + 0.5) / width`、`v = (y + 0.5) / height`。
  - 基準解像度は **評価グリッド短辺基準 `refSpan = Math.max(1, Math.min(width, height))`** とし、`1080px` 基準パラメータをグリッドへ換算する（`scale = refSpan / 1080`、ただしプレビュー小解像度でも効きが確認できるよう `expansionNorm = (expansionPx / 1080)`・`featherNorm = (featherPx / 1080)` を正規化距離単位へ直接換算し、`expansionPx` / `featherPx` は符号付き正規化距離 `sd`［内側正・外側負］と比較する）。
    - 具体的には `shiftedSd = sd + expansionPx / 320`（`+32px` で正規化座標 `0.10` 膨張、`-32px` で `0.10` 収縮）、`featherWidth = featherPx / 320`（`featherPx === 0` なら `shiftedSd >= 0 ? 1 : 0`、`> 0` なら `clamp(0.5 + shiftedSd / featherWidth, 0, 1)`）。これにより `64×36` グリッドでも `1920×1080` でも同一比率で一貫して機能し、`featherPx = 24` や `expansionPx = 32` が極端な全画面塗り潰し・無効化を起こさない。
  - `opacityNorm = clamp(opacity, 0, 100) / 100`。
  - `inverted === true` のときは評価済み `rawMaskAlpha` を `maskAlpha = 1 - rawMaskAlpha` へ反転してから合成する。
  - `baseAlpha` 内の非有限値や `[0, 1]` 外の値は `0..1` へ安全クランプする。配列長不足（`baseAlpha.length < width * height`）、`width <= 0`、`height <= 0`、または `width * height > 262_144` の過大入力は 0 画素（全指標 `0`・例外/`NaN` なし）として扱う。
  - 合成優先順：有効（`enabled === true`）な層を、
    1. すべての `garbage` 層で減算：`alphaAfterGarbage = alphaAfterGarbage * (1 - maskAlpha * opacityNorm)`
    2. すべての `holdout` 層で加算：`finalAlpha = finalAlpha + (1 - finalAlpha) * maskAlpha * opacityNorm`
    の順に適用する（重なり領域では保護側の `holdout` が最終的に勝つ）。
  - 統計指標（`eps = 1e-4`）：
    - `finalOpaqueRatio`：`finalAlpha >= 0.99` の画素割合（`0..1`）
    - `excludedRatio`：`baseAlpha - alphaAfterGarbage > eps` かつ `baseAlpha - finalAlpha > eps`（`garbage` により削られ最終的に除外が維持された画素割合）
    - `protectedRatio`：`finalAlpha - alphaAfterGarbage > eps`（`holdout` により引き上げ・保護された画素割合。`baseAlpha = 1` に `garbage` と `holdout` が重なって復帰した画素も含む）
    - `meanAlpha`：`finalAlpha` の平均値（`0..1`）
- **3 ビューモード**：`overlay`（基礎画像上に `garbage` 層を危険色系・`holdout` 層を保護色系で色分け重ね表示）、`alpha`（最終アルファマットの白黒単体プレビュー）、`composite`（基礎画像と最終アルファをチェックボード背景上に合成した最終プレビュー）。切替時はプレビュー SVG 要素・属性・`data-view-mode` が実際に変化する。
- **6 種スタジオプリセット**（6 種すべて互いに異なる層構成・座標を持ち、各役割どおりの種別を含む）：
  1. グリーンバック四隅トリム（`greenscreen_corners`：`garbage` 層を含む）
  2. ブームマイク除外（`boom_mic_cut`：`garbage` 層を含む）
  3. バストアップ人物保護（`bust_up_holdout`：`holdout` 層を含む）
  4. 商品卓上抜き（`product_tabletop`：`garbage` 層を含む）
  5. 縦型 9:16 ポートレート（`portrait_9x16`：`garbage` 左右トリム層を含む）
  6. 緑ロゴ保護ホールドアウト（`green_logo_holdout`：`holdout` 層を含む）
- **永続化名前空間分離契約**：
  - `projectId` / `clipId` は `null` / `undefined` / 空文字 / 空白のみ / 制御文字（`\u0000-\u001F`, `\u007F`）を除去した上で既定値（`"default-project"` / `"default-clip"`）へ正規化する。
  - 名前空間キーは `encodeURIComponent` でエスケープされない記号（`-_.,!~*'()`）を区切りに使わず、エスケープされる `:` を区切りにした `p:${encodeURIComponent(projectId)}|c:${encodeURIComponent(clipId)}`（`|` も `%7C` にエスケープされるため完全単射）とする。
  - `hydrateFromStorage()`：`storage` 未定義（SSR）時は `hydrated = true` を立てずに早期 return する。`storage` 存在時は `getItem()` 例外またはトップレベル JSON 破損時も含め `hydrated = true` とした上で `prevReadOk = false`（読取異常・破損生データ優先保持モード）を記録し、破損生データを安易に上書きせず `setItem` / `removeItem` を呼ばない（非破壊読取）。
  - `commitMutation` / `undo` / `redo` の先頭で `hydrateFromStorage()` を完了してから `prevBuckets` と `prevReadOk` を取得する。
    - `prevReadOk === false`（トップレベル破損・`getItem` 例外）のときは通常変更による破損生データの上書きを拒否し、エラー通知（`role="alert"`）を維持する。明示的な「隔離・破損データを解除して初期化」確認操作のみ、新規クリーンデータで保存を再開できる。
    - 通常時の `setItem` 書込失敗は 3 点ロールバック（内部スナップショット・Undo/Redo 履歴・UI 表示＋スナップショットキャッシュ整合クリア）を行い、変更前状態を完全維持する。
  - **JSON 上限と検証の厳密分離**：
    - 単一パック JSON（読込・書出）：`1,048,576` B UTF-8（受理）／`1,048,577` B（拒否）、`10,000` nodes（受理）／`10,001`（拒否）、深さ `16`（受理）／`17`（拒否、`{`/`[` 突入時 `depth + 1 > maxDepth`）、未閉鎖／末尾カンマ途切れ拒否、単一ルート、末尾余剰文字拒否、汚染キー（`__proto__` / `constructor` / `prototype`）拒否、同一オブジェクト内の重複復号キー（エスケープ展開後）拒否、制御文字/`0x7F`・生＆`\uXXXX` 孤立サロゲート・非有限数拒否、`__quarantined` 混入パックの拒否。
    - 合算ストレージ復元：`4 MiB`（`4,194,304` B 受理／`4,194,305` B 拒否）、`100,000` nodes（受理）／`100,001`（拒否）、深さ `16`（受理）／`17`（拒否）。トップレベル破損時は全スコープを消去せず保持（読取非破壊）。単一スコープ破損のみ `__quarantined` マーカー（無汚染・汚染キー固定キャッシュ・再読込保持・確認付き明示解除対応）として隔離し、他スコープを巻き込まない。
- **Undo/Redo 契約**：上限 `50` 段。51 回目の変更では最古の履歴を破棄して 50 段を維持する。Undo 後に新規変更を行うと Redo スタックはクリアされる。同値変更は履歴に積まない。
- **`rAF` 再生制御契約**：経過時間 `dt` は `0 <= dt <= 100ms` へクランプする（負値 `dt < 0` は `0`）。再生位置が最大キーフレーム時刻へ到達したときは先頭 `0ms`（または最小キーフレーム時刻）へループする。キーフレームが 1 点のみまたは層が 0 件のときは `0ms` を維持しつつ安全に待機／停止する。`document.hidden === true` では時刻を進めず、`visibilitychange`（非表示化）およびアンマウント時に必ず再生停止・`cancelAnimationFrame` する。
- **`role="alert"` 集約契約**：`RotoMatteStudioPanel` ルート配下のエラー・破損通知は単一の `role="alert"` 要素へ集約する（破損通知＋入力／読込エラーが同時発生しても `RotoMatteStudioPanel` 配下の `role="alert"` 数は 1 のみ）。既存 `ChromaKeyPanel` 側の既存 `role="alert"` 要素は変更しない。
- **DOM テスト方針**：`if (typeof document === "undefined") return;` のようなサイレントスキップを一切禁止し、ゼロ依存 `MiniDoc` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` 上で実実行する。

## シナリオ 1：ガベージマット除外とホールドアウト保護の合成優先順・面積率・3 ビュー確認

- **状況と操作**：映像編集者が `ChromaKeyPanel` 内の「ロトマット / 保護マスク」を展開し、ガベージマット層（照明スタンド・マイクブーム領域）とホールドアウトマスク層（被写体胸部の緑ロゴ領域）を追加する。3 ビューモード（`overlay` / `alpha` / `composite`）を切り替え、両層が重なる領域・`inverted` 反転・`enabled` 無効化・`opacity` 調整・`featherPx`（`0` / `24` / `64`）・`expansionPx`（`-32` / `0` / `+32`）を試す。
- **期待結果**：
  - `garbage` のみが覆う画素は最終アルファが `0` 方向へ減算され、`excludedRatio > 0` となる。
  - `holdout` と `garbage` が重なる画素（`baseAlpha = 1` の復帰ケース含む）は `holdout` が勝ち、`protectedRatio > 0` となる。
  - `enabled: false` の層は合成から除外され、`inverted: true` の層は内外が反転する。
  - `featherPx` を上げると境界に `0 < alpha < 1` の中間階調帯が生じ、`expansionPx` を正にすると領域が拡大・負にすると縮小する。
  - 3 ビューモード切替ごとにプレビューの表示属性（`data-view-mode`）および描画要素（色分けポリゴン／白黒アルファグリッド／合成画像）が実際に変化する。
  - 不正配列長・0 画素・過大サイズ入力でも例外や `NaN` を出さず安全に面積率 `0` を返す。

## シナリオ 2：多角形頂点ドラッグ移動・数値入力・自己交差／潰れ検証・中断キャンセル

- **状況と操作**：編集者がプレビュー SVG 上で多角形の頂点ハンドルをドラッグ移動して確定する。次にドラッグ途中で `Escape`、`pointercancel`、`lostpointercapture`、`blur` の各中断、および範囲外／自己交差のまま `pointerup` を発生させる。さらに頂点座標入力欄を一時的に空文字にし、自己交差（砂時計形状・T 字接触）・面積潰れ（一直線）・重複頂点・範囲外（`1.2` / `-0.1`）・非有限文字（`abc`）を入力した後、有効座標へ戻す。ロック操作も確認する。
- **期待結果**：
  - 正常なドラッグ完了時は確定座標が反映され Undo 履歴が 1 段だけ積まれる。
  - `Escape` / `pointercancel` / `lostpointercapture` / `blur` の中断および不正形状での `pointerup` では `dragRef` が解放され、元の確定座標・Undo 履歴が一切変化しない。
  - 一時空文字や不正頂点では元の有効データ・永続ストアを破損させず、対象入力欄に `aria-invalid="true"` とエラー案内を表示する。
  - `locked: true` 中の層は頂点移動・設定変更・削除を拒否するが、ロック解除操作は常に行える。

## シナリオ 3：複数時刻キーフレーム補間と再生／停止（`rAF` 制御・タブ非表示抑止）

- **状況と操作**：編集者が `0ms`・`1000ms`・`2000ms` へキーフレームを追加し、`linear` / `ease_in` / `ease_out` / `ease_in_out` / `hold` を切り替えて `500ms` 等の中間時刻を検証する。さらに同一時刻群混在ケース：
  - `[1000ms(hold, A), 1000ms(linear, B), 2000ms(linear, C)]`
  - `[1000ms(linear, A), 1000ms(hold, B), 2000ms(linear, C)]`
  および頂点数の異なる多角形同士（例：3 頂点⇔6 頂点・逆巻き方向含む）の補間を試す。さらに再生ボタンを押して `dt = -50ms` / `dt = 5000ms`・`document.hidden = true`・`visibilitychange`・アンマウントを確認する。
- **期待結果**：
  - `linear` は中点で中間座標、`hold` は次キーフレーム到達直前まで始端座標を保持、`ease_in` は線形より始端寄り、`ease_out` は線形より終端寄りとなる。
  - 同一時刻群 `[1000(hold,A), 1000(linear,B), 2000(linear,C)]` では `t = 1000ms` で `B`、`t = 1500ms` で `B→C` の `linear` 補間、`[1000(linear,A), 1000(hold,B), 2000(linear,C)]` では `t ∈ [1000, 2000)` で `B` 保持となる。
  - 異なる頂点数・逆巻き方向同士も CCW 統一＋周囲長等間隔リサンプリングで滑らかに補間され、自己交差時のみ始端へ安全フォールバックする。
  - `rAF` 再生中の `dt` は `[0, 100]ms` にクランプされ、`document.hidden === true` では時刻進行せず、`visibilitychange`（非表示化）およびアンマウント時に再生停止・`cancelAnimationFrame` が確実に行われる。

## シナリオ 4：6 種スタジオプリセット・レイヤー管理・確認モーダル・50 段 Undo/Redo・隔離永続化

- **状況と操作**：編集者が 6 種スタジオプリセットを順次適用し、層の追加（13 層目拒否）・複製・並び替え・ロック・削除確認モーダル（キャンセル／確定・確定連打防止）を試す。51 回以上の操作＋Undo 後の新規操作で Redo クリアを確認し、`projectId` / `clipId` の区切り記号衝突テスト（例：`"a:b"`+`"c"` vs `"a"`+`"b:c"`）、`getItem` 例外・書込失敗 3 点ロールバック、単一スコープ破損隔離・再読込・確認付き隔離解除を検証する。
- **期待結果**：
  - 6 種すべてが非自己交差かつ有効面積を持ち、互いに異なる層構成で役割どおりの `garbage` / `holdout` 層を含む。
  - 13 層目の追加や 33 点目のキーフレーム追加は拒否され案内が出る。
  - 削除・プリセット上書き・隔離解除の各確認モーダルでキャンセル時は状態・履歴不変、確定連打でも二重処理されない。
  - 51 回目の操作で最古が破棄されて 50 段維持され、Undo 後の新規操作で Redo スタックが空になる。
  - `projectId`＋`clipId` スコープは衝突せず完全分離され、単一スコープ破損は `__quarantined` マーカー付きで隔離保持されて他スコープを巻き込まず、破損時の `RotoMatteStudioPanel` 配下 `role="alert"` は連続 2 回読取・`<StrictMode>` 下でも単一 1 件のみとなる。

## シナリオ 5：4 形式書き出し・厳格 JSON 読込・`FileReader` 競合制御・LIFO Escape・キーボード保護

- **状況と操作**：編集者が現在のマスク構成（0 層状態含む）を JSON／CSV／Markdown／SVG の 4 形式で書き出し、JSON を再読込する。`1,048,576` B（受理）／`1,048,577` B（事前拒否、UTF-8 マルチバイト含む）、読込中の競合・スコープ切替・無効化・アンマウント・外部 `onabort`・空ファイル（0 B）／空白のみ、深さ `16`/`17`・単一ノード `10,000`/`10,001`・合算 `4 MiB`/`4 MiB+1`・合算ノード `100,000`/`100,001`・未閉鎖／末尾カンマ途切れ JSON・末尾余剰文字・汚染キー・同一オブジェクト内重複復号キー・制御文字/`0x7F`・生＆`\uXXXX` 孤立サロゲート・非有限数・`__quarantined` 混入パックを入力する。親ドロワー（`registerModalEscapeHandler`）＋折りたたみスタジオ＋確認モーダルの 3 層 `Escape`、IME（`isComposing || keyCode === 229`）・`repeat`・`ctrlKey`/`metaKey`/`altKey` 修飾キー操作を確認する。
- **期待結果**：
  - JSON 再読込（確認モーダル確定）で全層・全頂点・全キーフレーム・設定値が完全一致復元される。
  - CSV は単一 BOM、先頭空白／NBSP／全角空白 `\u3000`／改行／制御文字／混入 BOM 込みで数式開始文字（`= + - @ \t \r`）を無害化し、ローカルパスのみ除去して通常文 `v1.0` や `1/2` は保持する。
  - Markdown は先にパス除去→単一パスエスケープ、BOM 混入スキーム遮断、改行無害化、非有限値 `"—"`（`NaN` 漏洩ゼロ）を満たす。
  - SVG は 0 層時でも有効な空 SVG を出力し、`var(--...)` を残さず HEX 色へ解決し、XML 特殊文字をエスケープし、非有限座標を出力しない。
  - `blob:` URL は追跡され、`createObjectURL` / `anchor.click()` 例外時の `try/finally` およびアンマウント時に確実に `revokeObjectURL` される（通常成功時は遅延またはアンマウント回収でダウンロード中断を防ぐ）。
  - `FileReader` は `file.size > 1_048_576` の事前拒否に加え復号後 UTF-8 バイト長超過も拒否し、自己 `abort()`（無通知・遅着無視）と外部 `onabort`（単一 `role="alert"` 通知）を分離する。
  - LIFO Escape で最前面モーダル→スタジオ折りたたみの順に 1 層ずつ閉じ、親ドロワーと二重閉鎖せず、折りたたみ・アンマウント時に `registerModalEscapeHandler` が確実に解除される（全体ショートカット阻害なし）。IME・`repeat`・`ctrlKey`/`metaKey`/`altKey`（`Ctrl+S`/`Cmd+S`/`Alt+1` 等）は誤作動・遮断しない。

## シナリオ 6：実ブラウザ 3 サイズ・ダーク／ライト表示・既存 Keying 回帰ゼロ

- **状況と操作**：実 Chrome で `ChromaKeyPanel` 内の「ロトマット / 保護マスク」を**展開状態**にして、デスクトップ（`1920×1080`）・ノートPC（`1280×800`）・スマホ（`390×844`）のダーク表示、およびノートPC（`1280×800`）のライト表示で操作と視認性を確認する（デスクトップ・スマホのライト表示未確認範囲は PR に明記）。あわせて既存の `chroma-luma-keyer`・`chroma-luma-export-445`・`chroma-key-presets-ab-715`・`chromakey-warp-qa-1216`・`scopes-keyer-wiring`・`ux-v24-polish-645` テスト群を実行する。
- **期待結果**：
  - 全 4 表示面でドキュメント横はみ出しゼロ・パネル横はみ出しゼロ・10px 未満文字ゼロ・TSX UI ハードコード色および `rgba(` ゼロ・`disabled:opacity-100` 維持・コンソールエラーゼロを満たす。
  - 上記既存 6 テスト群が 1 件も退行せず全通過する。
