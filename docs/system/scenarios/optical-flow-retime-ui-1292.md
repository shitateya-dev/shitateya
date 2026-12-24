# 利用者シナリオ：オプティカルフロー補間・フレームレート変換ケイデンス計画＆シャッター角モーションブラー・カット保護スタジオ

- 関連 Issue: #1292
- 対象範囲（ZERO-RUST）:
  - `docs/system/scenarios/optical-flow-retime-ui-1292.md`
  - `src/features/timeline/opticalFlowRetimeEngine.ts`
  - `src/features/timeline/opticalFlowRetimeStore.ts`
  - `src/features/timeline/OpticalFlowRetimePanel.tsx`
  - `src/features/timeline/SpeedRampPanel.tsx`（折りたたみ統合と任意 `projectId?: string` 受け渡しの最小配線のみ）
  - `src/scenarios/optical-flow-retime-ui-1292.test.ts`
- 非接触範囲: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json`、および並行作業中の他パネル（`TimelineInspector.tsx` を含む上記以外の全ファイル）
- ボーイスカウト整理の判断: 先行別 Issue への切り出しは不要。既存の `SpeedRampPanel.tsx` の速度カーブ・フリーズ・独自見本・比較・指示表共有の責務と既存テスト契約をそのまま維持し、新規の計算エンジン・ストア・パネルを独立追加して折りたたみ配線のみで統合する。
- `projectId` 境界に関する注記: `TimelineInspector.tsx` は担当境界外で非変更のため、`SpeedRampPanelProps` に任意 `projectId?: string`（省略時は正規化既定スコープ `"default-project"`）を追加し、`OpticalFlowRetimePanel` / `opticalFlowRetimeStore` 側で `projectId` × `clipId` の複合名前空間分離・複合リセットキー（`${safeProjectId}::${safeClipId}`）を完全実装・検証する。同一 `clipId` で `projectId` が切り替わった際も、下書き・エラー・確認モーダル・`FileReader`・保管バケットが完全にリセット・分離される（親画面からの明示受け渡しは境界外の別作業とする）。

## 背景と目的（業務の言葉）

映像編集者やアニメ制作者が、クリップのスローモーション化や 24fps→60fps のフレームレート変換を行うとき、現在の速度調整画面では補間方式のボタン切替だけであり、以下を画面上で確かめながら調整できない。

1. コマ保持・フレームブレンド・オプティカルフロー標準／高精度の 4 方式で、残像やエッジ崩れ・処理負荷がどう変わるか。
2. 入出力フレームレート（23.976 / 24 / 25 / 29.97 / 30 / 60 fps）× 速度倍率（0.1〜8.0 倍）× 入力フレーム数（1〜10,000 コマ）のとき、どの出力コマが元フレーム保持でどの出力コマが補間生成フレームになるか（ケイデンス配分・出力尺・極端比率警告）。
3. 動き補償の滑らかさ・ピラミッド段数・オクルージョン（隠れ領域）保護・ハードカット保護閾値・シャッター角モーションブラー（0〜360 度）の調整が、比較プレビューと変換計画表にどう反映されるか。
4. 代表的な制作意図（5 種のスタジオプリセット）をすぐ適用し、Undo/Redo で比較し、作品・クリップ単位で混ざらず安全に保存・再読込・書き出しできるか。

## シナリオ 1：4 種補間方式の切替・視覚比較・シャッター角モーションブラー・5 種スタジオプリセット

1. 制作者がタイムラインでクリップを選択し、速度調整画面を開く。既定状態では新スタジオは折りたたまれており、既存の速度カーブ・プリセット・比較・指示表共有の表示と操作、および既存 `speed` テスト契約は一切変化しない。
2. スタジオを展開し、4 種の補間方式（`nearest_hold` コマ保持 / `frame_blend` フレームブレンド / `optical_flow_standard` オプティカルフロー標準 / `optical_flow_enhanced` オプティカルフロー高精度）を切り替えると、前後比較 SVG プレビューと比較メトリクスが即座に更新され、以下の順序関係を満たす。
   - **推定残像指数（Ghosting）**: `frame_blend` > `optical_flow_standard` >= `optical_flow_enhanced`、`frame_blend` > `nearest_hold`。
   - **相対演算コスト（Compute Cost）**: `optical_flow_enhanced` > `optical_flow_standard` > `frame_blend` > `nearest_hold`。
   - **シャッター角モーションブラー（`0°..=360°`）**: `0°` で `blurStrength === 0`、`0° < 180° < 360°` の厳密単調増加。
   - **詳細パラメータ反映**: `smoothingIterations`（`0..=5`）・`pyramidLevels`（`0..=8`、`0` は自動）・`occlusionThresholdPx`（`0.1..=64.0` px、既定 `1.5`）・`sceneCutThreshold`（`0.05..=2.0`、既定 `0.42`）の変更が比較メトリクス／SVG プレビュー属性／カットリスク警告へ実際に反映される。
3. 既存 `SpeedRampPanel` の基本補間モード（`nearest` / `frame_blend` / `optical_flow`）との双方向同期契約:
   - スタジオ側変更 → 既存側: `nearest_hold`→`nearest`、`frame_blend`→`frame_blend`、`optical_flow_standard`/`optical_flow_enhanced`→`optical_flow`。
   - 既存側変更 → スタジオ側追従: `nearest`→`nearest_hold`、`frame_blend`→`frame_blend`、`optical_flow` は現在値が `optical_flow_enhanced` ならそのまま区別保持し、それ以外なら `optical_flow_standard` へ遷移する。
4. 5 種のスタジオプリセット（`24→60fps シネマ滑らか` / `4x アクションスーパースロー` / `アニメ 24fps 中割り` / `ドキュメンタリー自然` / `ハードカット安全モンタージュ`）は互いに区別可能な一意の設定値を持ち、適用すると入出力 FPS・速度倍率・補間方式・滑らかさ・ピラミッド段数・オクルージョン保護・カット保護閾値・シャッター角が一括更新される。

## シナリオ 2：決定論的フレームレート変換ケイデンス計画（コア契約整合）

1. 入出力 FPS（`23.976` / `24` / `25` / `29.97` / `30` / `60`）、速度倍率（`0.1..=8.0`）、入力フレーム数（`1..=10000` 整数）から、コア側 `crates/shitateya-core/src/features/timeline/domain/optical_flow.rs` の `plan_retime_frames` と完全同一の規則で決定論的サンプル列を算出する。
   - `rawCount = inputFrames * (outputFps / (inputFps * speedFactor))`、`outCount = max(1, Math.round(rawCount))`、`step = (inputFps * speedFactor) / outputFps`、`SNAP_EPS = 1e-12`。
   - `rawT <= SNAP_EPS` なら `(frameAIdx, frameAIdx, 0.0)`、`1 - rawT <= SNAP_EPS` なら `(min(frameAIdx + 1, maxIdx), min(frameAIdx + 1, maxIdx), 0.0)`、末尾クランプ `frameAIdx >= maxIdx` なら `(maxIdx, maxIdx, 0.0)`。
   - **元フレーム保持 vs 補間判定**: `frameAIdx === frameBIdx && t === 0` を元フレーム保持、それ以外を補間生成フレームとして集計する。
2. コア既存テスト（`optical_flow_1263_scenarios.rs`）と一致する代表オラクルおよび単調性を検証する。
   - 2x スロー `(10, 24, 24, 0.5)` → `20` コマ
   - 4x スロー `(5, 24, 24, 0.25)` → `20` コマ
   - 24→60fps `(24, 24, 60, 1.0)` → `60` コマ、インデックス `5` は `(2, 2, 0.0)`（保持）
   - 2x 早送り `(20, 24, 24, 2.0)` → `10` コマ
   - 単一フレーム `(1, 24, 60, 1.0)` → `3` コマ、全件 `(0, 0, 0.0)`
   - 全サンプルで `frameAIdx` 非減少、`frameAIdx <= frameBIdx < inputFrames`、`0 <= t <= 1`。
3. 集計メトリクス定義を固定する。
   - `outputDurationSec = outCount / outputFps`（量子化出力フレーム格子基準）。
   - `meanPhaseAll`: 全出力フレームの `t` 平均。`meanPhaseInterpolated`: 補間フレームのみの `t` 平均（補間 0 件時は `0`）。
   - 極端比警告: `speedFactor < 0.25` または `> 4.0`、あるいはフレーム展開比 `outputFps / (inputFps * speedFactor)` が `> 4.0` または `< 0.25`。
   - カット保護警告: `sceneCutThreshold < 0.25`（誤検知多発注意）または `> 1.2`（残像通過注意）。
4. 出力フレーム数上限（`1,000,000`）・許可外 FPS・非有限値・`<= 0`・範囲外は拒否・安全な警告状態でガードする。また上限未満の合法な大規模出力（例: `10,000` コマ × `60 / 23.976` ÷ `0.1` ≈ `250,250` コマ）でも固まらず集計を完了し、ケイデンス帯 SVG は最大 `120` セグメント、画面の計画表プレビューは最大 `64` 行へ決定論的に間引いて描画する（集計枚数・比率は全量ベースで正確に表示）。
5. ケイデンス帯と再生／コマ送り操作は `requestAnimationFrame` を用い、`dt` を `[0, 100]` ms にクランプ、`document.hidden` 中は進行抑止、`visibilitychange` 非表示遷移で自動停止、アンマウント時に `cancelAnimationFrame` とリスナー解除を確実に行う。

## シナリオ 3：数値入力・スライダー・IME / 修飾キー / Escape 契約（全体ショートカット非遮断）

1. 滑らかさ（`0..=5` 整数）・ピラミッド段数（`0..=8` 整数、`0` = 自動）・オクルージョン保護閾値（`0.1..=64.0` px）・カット保護閾値（`0.05..=2.0`）・シャッター角（`0..=360` 度）・速度倍率（`0.1..=8.0`）・入力フレーム数（`1..=10000` 整数）は `type="text"`＋厳格検証とし、一時的な空文字・非数値・全角混在・範囲外・長音記号・制御文字の入力中に既存確定値を破損させず、`aria-invalid="true"` とスタジオ内単一 `role="alert"` で案内する。`Escape` で下書き破棄・確定値復帰、`Enter`/`blur` で厳格検証後に確定。`disabled` 遷移時は下書きと `aria-invalid` を解除する。
2. IME 変換中（`isComposing` / `keyCode === 229`）・キー長押し `repeat`・修飾キー併用（`Ctrl+S` / `Alt+1` / `Cmd+S` 等）ではスタジオ操作を誤発動させず、ボタン発動キー（`Enter` / `Space`）に限定してアプリ全体ショートカットを遮断しない。
3. **Escape スタック登録境界（重要）**: `useStudioShortcuts.ts` の仕様上、`hasActiveModalEscapeHandler() === true` の間は `Ctrl+S` / `Cmd+Z` / `Alt+1..6` / `Space` / `?` が全停止するため、**`registerModalEscapeHandler` への登録は確認モーダル表示中のみに限定**する。通常展開中の Escape（入力下書き破棄 → 折りたたみスタジオ閉鎖）はパネル内のローカル React `onKeyDown` で処理し、`window.addEventListener("keydown")` は一切使用しない。確認モーダルアンマウント後はハンドラが残留しない。
4. パネルを二重マウントしても `useId()` により `id` / `htmlFor` / `aria-*` が衝突しない。`role="alert"` は既存 `SpeedRampPanel` のフィードバック欄と独立したスタジオ内単一要素（破損エラーとローカル入力エラー共存時も単一 `role="alert"`、`StrictMode` 二重実行・破損連続 2 回読取でも単一維持）とする。

## シナリオ 4：作品・クリップ分離永続化・50 段 Undo/Redo・3 点ロールバック・隔離保護

1. 永続化データは `projectId` と `clipId` の複合名前空間で分離され、別作品・別クリップへ切り替えても設定・履歴・エラー・読込下書き・確認モーダルが混在しない。
2. `useSyncExternalStore` でスナップショットを購読し、SSR（`storage` 不在）では例外を出さず既定値を返す。`hydrateFromStorage()` は `if (!storage) return;` 判定の後に `hydrated = true;` を立て、更新・破損確定時はスナップショットキャッシュを整合クリアする。
3. `commitMutation` / `undo` / `redo` は必ず先頭で `hydrateFromStorage()` を完了してから `prevBuckets` を取得する。保存失敗時（`setItem` 例外・読戻し不一致）の 3 点ロールバックは `prevReadOk` を分離し、直前読取が破損していた場合は破損生データを優先保持して自己破損を防ぐ。
4. 履歴は最大 `50` 段（51 回目以降は最古履歴を切り詰め）。同値操作や検証失敗時は履歴へ積まない（no-op 非積載）。
5. 合算ストレージ復元上限（`4 MiB` UTF-8 / `100,000` nodes / 深さ `16`）と、単一パック JSON 読込上限（`1,048,576` B UTF-8 / `10,000` nodes / 深さ `16`）を厳密分離する。トップレベル構造が破損している場合は全件生データを保護して上書きしない。トップレベル構造が妥当で個別スコープだけ破損している場合は、そのスコープのみを無汚染な `__quarantined` マーカー付きで隔離（汚染キー固定キャッシュ＋明示的な隔離解除＆再保存成功）し、他スコープは通常通り読み書きできる。

## シナリオ 5：4 形式書き出し・`JSON.parse` 前逐次スキャナ・確認モーダル・リソース回収

1. JSON / CSV / Markdown / SVG の 4 形式で変換計画表と設定を書き出せる。
   - **JSON 厳格検証（`JSON.parse` 前の逐次字句／構文スキャナ必須）**: UTF-8 `1,048,576` B、`10,000` nodes、深さ `16`（`{`/`[` 突入時 `depth + 1 > 16`）、未閉鎖・末尾カンマ・複数ルート・余剰末尾・不正配列構文、**エスケープ復号後の重複キー**（例 `"\u0061"` と `"a"`）、**復号後の危険キー**（`__proto__` / `constructor` / `prototype`、例 `"\u005f\u005fproto\u005f\u005f"`）、制御文字 / `0x7F`、生＆`\uXXXX` 孤立サロゲート、非有限数をすべて拒否する。さらにスキーマ値域検証で、許可外 FPS・範囲外 `speedFactor`・小数／範囲外 `inputFrames`・未知補間方式・単一パック内 `__quarantined` 混入・展開後 `outCount > 1,000,000` を正規化でごまかさず拒否する。
   - **CSV**: 単一 UTF-8 BOM（`\uFEFF`）を付与し RFC 4180 エスケープ。先頭空白（NBSP / 全角空白 `\u3000` / 改行 / 制御文字 / 混入 BOM、`\t` / `\r` をスキップしない）に続く数式開始文字を無害化し、ローカルパス（`/Users/...`・`C:\...`・`file://...`）を除去しつつ `http://`・`https://` や拡張子なし通常文（`v1.0`・`1/2`）は保持する。
   - **Markdown**: パス除去を先に行い、続いて単一パスエスケープ・`\uFEFFjavascript:` 等の BOM 混入危険スキーム遮断・生 HTML エスケープ・改行無害化・非有限値 `"—"` 化（`NaN` 漏洩ゼロ）を行う。
   - **SVG**: `theme.css` の HEX 値へ解決した上で XML エスケープと有限座標ガードを適用し、`NaN` / 未定義変数 / 危険属性ゼロで単体閲覧できる。
2. `FileReader` は、`1,048,576` B 許可・`1,048,577` B 事前拒否、復号後 UTF-8 バイト長検査、連続選択競合・作品／クリップ切替・`disabled` 化・アンマウント時の `abort()`、遅着イベント無視、自己中断と外部 `onabort` の分離、空ファイル／空文字エラー通知を守る。
3. 確認モーダルは `FileReader` 読込開始・作品／クリップ切替・`disabled` 化・アンマウント時に自動的に閉じ破棄する。キャンセル時は設定・履歴とも不変、確定時は `WeakSet` 保護により連打しても 1 回のみ適用される。
4. ダウンロード書き出しでは `blob:` URL を追跡し、`createObjectURL` / `anchor.click()` 例外時も `try/finally` で確実に回収・失敗時成功通知抑止・アンマウント時の未回収 URL 破棄を行う。

## シナリオ 6：テーマ統一・実 DOM テスト・3 サイズ実画面収まり・既存テスト完全非退行

1. 追加 TSX は `src/styles/theme.css` の定義済み CSS 変数のみを使用し、ハードコード色・`rgba(`・`10px` 未満文字・`disabled:opacity-(!=100)`・`truncate`・`maxLength=` を含めない。
2. `src/scenarios/optical-flow-retime-ui-1292.test.ts` は `renderToStaticMarkup` だけでなく、ゼロ依存 `MiniDoc`/`MiniElement` ハーネス＋実 React 19 `createRoot` + `<StrictMode>` で以下を実実行検証する（`if (typeof document === "undefined") return;` 禁止）:
   - 単一 `role="alert"`（破損連続 2 回読取＋ローカル入力エラー共存＋StrictMode）
   - Escape 動作（通常時は `hasActiveModalEscapeHandler() === false` 維持＋ローカル閉鎖、確認モーダル時は LIFO Escape 登録＋アンマウント残留ゼロ）
   - `rAF` 再生・`dt` `[0,100]` クランプ・`document.hidden` 抑止・`visibilitychange` 停止・unmount 解除
   - `FileReader` 全境界・競合・切替・disabled・unmount・自己/外部 `onabort`・確認モーダル自動閉鎖＆`WeakSet` 連打防止
   - `blob:` URL 追跡・`createObjectURL`/`anchor.click()` 例外 `try/finally`・失敗時成功通知抑止・unmount 回収
   - IME / `repeat` / `ctrlKey` / `metaKey` / `altKey` 非遮断
3. 実 Chrome でダーク 3 サイズ（`1920x1080` / `1280x800` / `390x844`）およびライト `1280x800` を開き、`docOverflow: false`、`panelOverflow: false`、`smallFonts: 0` を確認し、変更前 3 枚＋変更後 3 枚の赤枠・吹き出し付き実画面を PR 本文へ添付する。
4. 既存の `src/scenarios/*speed*` テスト群が 1 件も退行せず全件通過し、`npx tsc --noEmit`、`npx biome check`、`python3 scripts/arch-check.py`、`npm run build` が成功する。

## 成功に見えて失敗しているケース（偽陽性チェック）

- テスト内に `if (typeof document === "undefined") return;` を置いて DOM テストをスキップしている。
- `SpeedRampPanel` の既定折りたたみ状態を壊し、既存 SSR テストや `window.addEventListener("keydown")` 禁止検査に違反している。
- 通常展開中に `registerModalEscapeHandler` を登録し、`Ctrl+S` / `Cmd+Z` / `Alt+1..6` / `Space` をアプリ全体で死なせている。
- `projectId` と `clipId` の複合キーを使わず、作品切替や同一 `clipId` 切替で設定・確認モーダル・`FileReader` が混在する。
- `plan_retime_frames` と異なり `raw_t` 境界で `frameBIdx` を誤カウントし、代表オラクル（特に `24→60fps` の `[5]=(2,2,0.0)`）や保持率・補間率がずれている。
- 合法な大規模 `outCount`（例: `250,250` コマ）で DOM/SVG へ全行展開して画面を固まらせる。
- `JSON.parse()` 後に検査しているため、復号後重複キー・復号後危険キー・突入深さ `17`・末尾カンマ・`\uXXXX` 孤立サロゲートを通過させている。
- 範囲外の `speedFactor` / `inputFrames` / FPS や `__quarantined` 混入パックを正規化でごまかして取り込んでいる。
- 補間 4 方式の比較指標やシャッター角 `0°<180°<360°` の順序関係が逆転または無変化になっている。
- 不正数値入力や破損ストレージ読取で既存データを空や既定値へ静かに上書き（自己破損）している。
- 1 つの破損スコープのせいで別作品・別クリップの設定まで失われる、またはトップレベル破損生データを上書きしてしまう。
- CSV 数式防御が `.trim()` で `\t` / `\r` や全角空白・NBSP・混入 BOM を読み飛ばして `=CMD` を素通ししている。
- Markdown エスケープを先に行って `https://` や `v1.0` / `1/2` を破壊したり、`\uFEFFjavascript:` や生 HTML や `NaN` が漏れている。
- `blob:` URL の `revokeObjectURL` が例外経路やアンマウント時に漏れる、または失敗したのに成功通知が出る。
