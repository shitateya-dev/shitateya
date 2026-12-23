# 利用者シナリオ: モーショングラフィックス・テンプレート＆時間追従イントロ／アウトロ保護スタジオ（Issue #1268）

## 対象とする利用者と目的

YouTube 解説動画・縦型ショート広告・インタビュー映像を制作する担当者が、毎回動きやレイアウトを組み直す手間をなくし、出演者の肩書き・氏名（ローワーサード）、1 語ずつ出現する強調テキスト（キネティックタイポグラフィ）、時給・キャンペーン訴求バッジ、チャプター見出し（タイトルカード）、SNS 誘導バー、実績数値カウントアップの 6 種類の動き付きテロップを、尺変更に強い再利用テンプレートとして Shitateya のプリセットスタジオ内で作成・調整・プレビュー・やり直し・作品単位保存・書き出し／共有できるようにする。

---

## 前提条件と担当境界

- 本機能は既存のプリセットスタジオ（`PresetsStudioPanel`）の統合タブバーに新タブ「動き付きテロップ」（`data-testid="presets-studio-tab-mogrt"`）として追加する。
- 既存の「カタログ」（`presets-studio-tab-catalog`）、「アクション記録」（`presets-studio-tab-actions`）、「シーン構成」、単体調整パネルの挙動・`data-testid`・テスト（`actions-macro-studio-278.test.ts`、`presets-browser.test.ts` 等）には影響を与えない。
- UI 上に内部英語識別子（`lower-third`、`kinetic-type`、`promo-badge`、`title-card`、`social-cta`、`stat-counter`、`mogrt_` 等）を一切露出せず、純日本語ラベルで表示する。
- 処理はフロントエンドのみで完結し、バックエンド・IPC・ネイティブ依存・外部通信は一切使用しない。
- 配色・文字サイズは `src/styles/theme.css` に定義済みの CSS 変数のみを使用する（ダーク／ライト両方で同ファイル L175 記載のコントラスト基準を満たす）。ハードコード色・`rgba(` 直書き・`10px` 未満の文字・`disabled:opacity-*` はゼロとする。
- **既存 `PresetsStudioPanel` の局所手入れ**: 既存タブ説明欄（L119）の `text-[9px]` を `text-[10px]` へ引き上げる。タブバーは `min-w-0 flex-wrap` または折り返し対応とし、`390×844` 幅でも横はみ出しゼロ（`docOverflow: false` / `panelOverflow: false`）を維持する。
- **対象ファイル境界外の既存動作（明示記録）**:
  - `src/app/useStudioState.ts` の `handleStudioStateCaptureKeyDown`（L1822-1851）は編集対象外のため変更しない。本パネルはリポジトリ共通の LIFO Escape スタック（`registerModalEscapeHandler`）への登録と、スタンドアロン／編集欄フォーカス時向けの capture-phase `window` keydown ガード（IME / `repeat` / 修飾キー除外）の両方を行う。`useStudioState.ts` 側で `hasActiveModalEscapeHandler()` と `isImeComposingKeyEvent()` を確認する統合は、本 PR のファイル境界外の別課題として扱う。
  - `src/App.tsx` の `PresetsStudioPanel` 呼び出し（L3439-3450）は編集対象外のため、`PresetsStudioPanelProps` に任意 prop `projectId?: string`（未指定時は `"default"`）を追加し、本コンポーネントおよびストアが作品単位分離と切替リセットを完全に実装・検証する。`App.tsx` からの実プロジェクト識別子配線は境界外の別課題として扱う。
  - `src/App.tsx`（L2208-2215）の統一 Undo/Redo（`mod+z` / `mod+y`）とは競合させないため、本パネルの Undo/Redo は専用ボタン操作で完結させ、グローバル `mod+z` / `mod+y` は横取りしない。

---

## 通常の利用フロー（正常系）と定量仕様

1. **入口**: 制作者がプリセットスタジオを開き（`Shift+P` 等）、「動き付きテロップ」タブを選ぶ。既存タブ「カタログ」「アクション記録」へいつでも戻れる。
2. **即時作成（6 カテゴリ）**: 「ローワーサード」「キネティックタイポ」「訴求バッジ」「タイトルカード」「SNS 誘導バー」「数値カウントアップ」の 6 ボタンから即時作成し、作成直後に選択状態にする。
3. **一覧管理・ロック・上限**:
   - 最大 **24 件** まで保持する。新規作成・複製・JSON 読込（追加／マージ）のいずれでも 24 件上限を厳守し、超過時は無言切り捨てせず日本語エラー通知で拒否する。
   - 複製・上／下並び替え・ロック切替・削除（確認モーダル経由）を備える。
   - **ロック中**: 文言・数値・配色・サイズ・配置・保護区間・イージング変更と削除を禁止する。プレビュー再生・スクラブ・画面比率切替（確認用）・複製（新規アンロック版生成）・ロック解除・書き出しは許可する。
4. **時間追従イントロ／アウトロ保護（Responsive Design - Time）**:
   - 入力は `totalDurationSec`（クランプ `[0.2, 120]`、非有限時は `4.0`）、`introSec`（クランプ `[0, 60]`、非有限時は `0.6`）、`outroSec`（クランプ `[0, 60]`、非有限時は `0.6`）。
   - `rawSum = introSec + outroSec`。
     - `rawSum <= totalDurationSec` のとき: `scale = 1`、`effectiveIntroSec = introSec`、`effectiveOutroSec = outroSec`、`holdSec = totalDurationSec - rawSum`（`>= 0`）。
     - `rawSum > totalDurationSec` のとき: `scale = totalDurationSec / rawSum`、`effectiveIntroSec = introSec * scale`、`effectiveOutroSec = outroSec * scale`、`holdSec = 0`。
   - 任意時刻 `t` を `[0, totalDurationSec]` にクランプして区間評価する:
     - **intro**: `effectiveIntroSec > 0 && t < effectiveIntroSec` → `rawProgress = t / effectiveIntroSec`（`0` ならスキップし hold へ）。
     - **hold**: `t <= totalDurationSec - effectiveOutroSec` → 導入完了・退場前（進捗 `1` 維持）。
     - **outro**: `effectiveOutroSec > 0 && t > totalDurationSec - effectiveOutroSec` → `rawProgress = (totalDurationSec - t) / effectiveOutroSec`（退場開始 `1` → 退場完了 `0`）。
     - **検証条件**: 同じ `introSec = 0.8, outroSec = 0.6` に対し `totalDurationSec = 3.0` と `10.0` を比較し、イントロ側 `t = introSec * 0.5`（0.4s）とアウトロ側 `t = totalDurationSec - outroSec * 0.5`（2.7s / 9.7s）の両方で進捗値が誤差 `1e-9` 以内で完全一致し、保持区間中央で `1.0` を維持すること。短尺 `totalDurationSec = 0.7`（`scale = 0.5`）では `effectiveIntroSec = 0.4, effectiveOutroSec = 0.3, holdSec = 0` となり負値・`NaN` が一切発生しないこと。
5. **イージング曲線（5 種）**:
   - `linear`、`ease-out-cubic`、`ease-in-out-cubic` は入力 `p` を `[0, 1]` クランプし出力も `[0, 1]` 固定。
   - `overshoot-back`、`spring-snap` は入力 `p` を `[0, 1]` クランプし、中間区間でのみ `[0, 1]` を超えるオーバーシュートを許容する。
   - 全 5 種で `f(0) === 0`・`f(1) === 1`・常に有限値を満たす。
6. **キネティックタイポ スタッガー計算**:
   - 語単位（`word`）: 連続空白（半角／全角／タブ）で分割し空要素除去（日本語等空白なし単一塊はそのまま 1 語）。
   - 文字単位（`char`）: `Array.from(text)` によりサロゲートペア（絵文字等）を壊さず分割。
   - 総トークン数 `N`（最大 48 トークンまでスタッガー適用）に対し、イントロ保護区間 `effectiveIntroSec` 内に全トークンが確実に登場完了するよう遅延幅 `step = min(staggerSec, effectiveIntroSec * 0.65 / max(1, N - 1))` と単体再生幅 `itemDur = effectiveIntroSec - step * (N - 1)` を用いる（全トークンが `t = effectiveIntroSec` 時点で進捗 `1`）。
7. **数値カウントアップ補間**:
   - `startValue`・`endValue` は有限数クランプ（非有限時は `0`）、負数・逆順（`start > end`）・0 跨ぎすべてを許可。
   - `decimals` は整数 `[0, 4]` にクランプ。`useGrouping` に応じてカンマ区切り整形し、接頭辞・接尾辞を付与する。
   - 保持区間および `progress === 1` 時点では `endValue` と厳密一致、`progress === 0` では `startValue` と厳密一致する（負ゼロ `-0` は `0` に正規化）。
8. **画面比率切替とセーフエリア座標基準**:
   - 論理キャンバス基準: `16:9` は `1920×1080`、`9:16` は `1080×1920`、`1:1` は `1080×1080`。
   - セーフマージン（アクション／タイトル保護枠）: `16:9` = 上下 `10%`・左右 `8%`、`9:16` = 上 `12%`・下 `18%`・左右 `8%`、`1:1` = 全周 `10%`。
   - 各テンプレートのアンカー・最大幅・位置オフセットをセーフエリア矩形内へ自動クランプ再配置し、ガイド枠オーバーレイを表示／非表示できる。
9. **プレビュー再生とスクラブ**:
   - `requestAnimationFrame` で再生し、任意時刻のスクラブ操作（スライダー）と再生／停止を切り替えられる。
   - `document.visibilitychange` で `document.hidden === true` になった場合は即座に再生停止する。アンマウント時は `cancelAnimationFrame` と全イベントリスナー解除を確実に行う。
10. **Undo / Redo（50 段）と作品単位永続化**:
    - 編集・作成・複製・並び替え・ロック・削除・JSON 読込を履歴に積む。最大 **50 段** を超えたら最古の履歴を破棄し、新規変更時は Redo 履歴（`future`）をクリアする。
    - ストレージキー `shitateya.mogrt_templates.v1` 配下に `projectId` ごとのバケットを分離保存し、別作品のデータと混在させない。
    - `projectId` prop が切り替わった際は、即座に進行中の `FileReader` を `abort()` し、確認モーダル・書出／読込ドロワー・再生を停止し、対象作品のバケットと履歴（50 段）を再ハイドレート／初期化する。

---

## 迷い・失敗・不正入力と回復シナリオ（異常系・防御契約）

1. **キーボード操作（LIFO Escape と IME ガード）**:
   - 一時レイヤー優先順: 削除確認モーダル → JSON 読込ドロワー → 書出ドロワー。開いている間は `registerModalEscapeHandler` に登録し、1 回の Escape で最前面の 1 層のみを閉じる。子オーバーレイが何も開いていないときだけ親へ委ねる。アンマウント時に登録解除し残留ゼロにする。
   - `isComposing === true`、`keyCode === 229`、`repeat === true`、`altKey`、`ctrlKey`、`metaKey` ではショートカットを発火させない。
2. **削除確認モーダルの対象消失整合**:
   - 確認モーダル表示中に対象テンプレートが他操作・作品切替・Undo/Redo 等で一覧から消失した場合、確認モーダルを自動的に閉じ、別項目を誤削除しない。
3. **未ハイドレート保護・`readOnlyCacheCorrupted`・作品単位破損隔離**:
   - `commitMutation` / `undo` / `redo` の先頭で必ず `hydrateFromStorage()` を完了させてから `prevBuckets` を退避し、書込失敗時はメモリ状態・履歴・直前通知を 3 点ロールバックする。
   - 読み取り系関数（`getSnapshot` 等）は `buckets` を破壊変更せず、`readOnlyCacheCorrupted` フラグを正しく保持する。
   - **破損作品の振る舞い**: 破損検知時は `readOnlyCacheCorrupted` を立てて対象作品の通常編集・自動上書きを拒否し、単一 `role="alert"` で通知する。このアラートは連続 2 回の再読取および React `StrictMode` 二重マウントでも消えずに 1 件だけ維持される。
   - **明示復旧**: 「初期状態に戻す」または有効な JSON パック読込成功でのみ対象作品の破損状態を解除する。別作品 B の正常データ（`knownGoodRaw`）は一切巻き込まず保持する。
   - **単一 `role="alert"` 優先度**: 破損警告 > 操作エラー（上限超過・JSON 不正・サイズ超過）の優先度で常に最大 1 件のみ描画する。
4. **上限計測基準と復元上限分離**:
   - バイト数は UTF-8 エンコード長（`TextEncoder`）、ノード数は JSON 値（オブジェクト／配列／プリミティブ）の総数、深さはルートオブジェクトを `1` としてネストごとに `+1`。
   - **単一パック読込上限**: `1,048,576` B（1 MiB）／`10,000` ノード／深さ `16`／単一ルートオブジェクト。超過時は即拒否。
   - **合算ストレージ復元上限**: `4,194,304` B（4 MiB）／`100,000` ノード／深さ `16`。合算上限超過時は破壊上書きせず読取専用破損モードで安全停止しアラート通知。単一作品バケットのみ破損／汚染キーを含む場合は**その作品のみ隔離**し、他の正常作品の `knownGoodRaw` は保持する。
5. **厳格 JSON 検証・サニタイズ**:
   - 末尾ゴミ（`{...} trailing`）、配列ルート（`[...]`）、プロトタイプ汚染キー（`__proto__` / `constructor` / `prototype`）、復号後の重複キー（例: `{"a":1,"a":2}` や `{"\u0061":1,"a":2}`）、制御文字（`0x00–0x1F` / `0x7F`、改行許諾項目を除く）、生および `\uXXXX` 形式の孤立サロゲート（`\uD800` 等）、`NaN` / `Infinity` を拒否する。
6. **`FileReader` 事前拒否・競合・遅着無視**:
   - 読込前に `file.size` を判定し、`1,048,576` B は許可、`1,048,577` B 以上は `FileReader.readAsText` を呼ばずに事前拒否する。
   - 連続読込による競合・作品切替・ドロワー閉鎖・無効入力・アンマウント時には進行中リーダーに `abort()` を呼び、リクエスト番号不一致の遅着 `onload`/`onerror` による状態更新（アンマウント後 `setState` 含む）をすべて無視する。空文字または空白のみのファイルはエラー拒否する。
7. **出力セキュリティ（SVG / CSS / CSV / Markdown）と `blob:` 回収**:
   - **SVG**: すべての属性値・テキスト要素を XML エスケープ（`&`, `<`, `>`, `"`, `'`）し、非有限数値は安全値へ落とす。
   - **CSS キーフレーム**: クラス名・キーフレーム名・色・数値を厳格サニタイズし、`;`、`}`、`{`、`/*`、`url(`、`@import`、`expression(` 等の注入トークンを遮断する。配色は検証済みの許可 HEX / CSS 変数形式のみ出力する。
   - **CSV**: 先頭に単一の UTF-8 BOM（`\uFEFF`）を付与。先頭空白（通常空白・`\t`・`\r`・`\n`・NBSP `\u00A0`・制御文字・混入 BOM）を飛ばした文字が `=`, `+`, `-`, `@`, `\t`, `\r` の場合は先頭に `'` を付けて数式実行を防ぐ。ローカルパス（`file://localhost/...`、スペース含有 `file:///...`、UNIX `/Users/...`・`/home/...`、Windows `C:\...`、UNC `\\server\share\...`）を除去しつつ、後続の通常文や `1/2` 等の比率表記は誤削除しない。
   - **Markdown**: 単一パスエスケープ（`|`, `\`, `*`, `_`, `` ` ``, `<`, `>`, `[`, `]`）と全数値の有限値ガードを行い、非有限値は `"—"` として出力し `NaN` / `Infinity` を絶対に漏洩させない。
   - **`blob:` URL 追跡と回収**: ダウンロード実行時に生成した `blob:` URL を `Set` 等で追跡し、通常完了・例外発生時（`try/finally`）・アンマウント時のすべてで `URL.revokeObjectURL` を呼ぶ（生成回数 === 解放回数）。

---

## 「目的を果たせていないのに成功に見えてしまう」失敗ケース

1. **全体尺を伸ばすとイントロ／アウトロが間延びする**: 正規化進捗で計算すると実秒速度が崩れる。→ イントロ側とアウトロ側の両方で `totalDurationSec = 3.0` と `10.0` の進捗が一致することを検証する。
2. **短尺時に負の保持区間や `NaN` が SVG へ漏れる**: `totalDurationSec < introSec + outroSec` の境界を自動検証する。
3. **未ハイドレート状態で変更・Undo・Redo が走り既存保存を上書き消失する**: 全更新関数の先頭ハイドレートと 3 点ロールバックを検証する。
4. **Node 環境スキップによる偽陽性テスト**: テストコード内に `if (typeof document === "undefined") return;` を一切含めず、ゼロ依存の `MiniDoc` / `MiniElement` ハーネス上で React 19 `createRoot` + `<StrictMode>` を実マウントし、LIFO Escape・単一 `role="alert"`・`rAF`・`visibilitychange`・`FileReader`・確認モーダル・`blob:` 回収・IME ガードをすべて実実行する。
5. **破損作品が他の正常作品や自分のアラートを消す**: 単一作品破損時の隔離・`knownGoodRaw` 保持・連続 2 回読取＋StrictMode 後の単一 `role="alert"` 維持を検証する。
6. **出力への注入や `NaN` 漏洩**: SVG / CSS / CSV / Markdown の全防御ケースを自動検証する。
7. **実画面での文字潰れやモバイル横はみ出し**: 実 Chrome でダーク `1920×1080`・`1280×800`・`390×844` とライト `1280×800` の全 4 条件を計測し、`docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` を確認し、PR 本文へ変更前 3 枚・変更後 3 枚（計 6 枚）の注釈付き実画面を添付する。

---

## 維持すべき不変条件（受け入れ基準）

- 6 カテゴリテンプレートの作成・編集・複製・並び替え・ロック・削除確認（対象消失時自動クリア含む）・最大 24 件上限が機能し、内部英語 ID が UI に露出しないこと。
- 時間保護数理・短尺比例縮小・5 種イージング・スタッガー退場前完了・数値カウントアップ（負数／逆順／小数／カンマ／厳密一致）が定量条件を満たすこと。
- `16:9`・`9:16`・`1:1` 切替でセーフエリア内に再配置され、`rAF` 再生・スクラブ・`visibilitychange` 停止・アンマウント解除が機能すること。
- 作品単位保存（切替リセット含む）・50 段 Undo/Redo・3 点ロールバック・`readOnlyCacheCorrupted`・復元上限分離・作品単位隔離・単一 `role="alert"`・厳格 JSON 検証・`FileReader` 事前拒否＆競合制御・SVG/CSS/CSV/Markdown 安全出力・`blob:` 完全回収が、`typeof document === "undefined"` スキップ無しの `MiniDoc` 実マウントテストで全通過すること。
- 既存のプリセットスタジオ関連テスト（`preset` / `macro` / `bezier`）が全件非退行であること。
- 実 Chrome ダーク 3 サイズ＋ライト `1280×800` の全 4 条件で `docOverflow: false`・`panelOverflow: false`・`smallFonts: 0` が確認でき、PR 本文に変更前 3 枚・変更後 3 枚の注釈付き実画面が添付されていること。
