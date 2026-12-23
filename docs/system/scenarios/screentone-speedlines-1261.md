# シナリオ: 漫画スクリーントーン［網点・グラデトーン］＆集中線／流線［効果線］スタジオ (#1261)

## 対象 Issue
- Issue #1261: 漫画・イラスト・キービジュアル制作者が画面上で網点スクリーントーンやグラデーション・集中線・流線を非破壊で重ねて仕上げや書き出しを行えない

## 対象利用者・状況・目的
- **利用者**: 漫画制作者・イラストレーター・アニメのキービジュアル／広告バナー制作担当者
- **状況**: Shitateya の写真・イラスト編集画面で白黒原稿やイラストに網点スクリーントーン（線数・角度・網点形状・濃度・グラデーション）や感情・アクション演出用の集中線・流線・フラッシュを複数レイヤーで重ね、リアルタイムに仕上がりを確認しながら調整・保存・書き出しまで完結したい。
- **現状の困りごと**: 編集画面内に非破壊で網点トーンや集中線・流線を重ねて試行錯誤・共有・書き出しする仕組みがなく、外部ペイントソフトとの往復に手間と機会損失が発生している。
- **実現したい状態**: 編集画面上でトーン／効果線レイヤーを追加・複製・並び替え・表示切替・ロック切替・ブレンド／不透明度変更・削除確認・50段 Undo/Redo・プリセット適用しつつ、キャンバス上でリアルタイム確認と集中線中心点の直接ドラッグ調整ができ、作品ごとに独立した永続化と安全な JSON／SVG／CSS の書き出し・再読込を行える。

## 前提条件と設計境界
- **ZERO-RUST 境界**: Rust / Cargo / `crates/` / `src-tauri/` / `src/generated/bindings.ts` / `Cargo.toml` / `package.json` は変更しない。
- **他機能との非干渉**: `Timeline*` / `ColorCurves*` / `Storyboard*` / `Fairlight*` / `Subtitle*` は変更しない。
- **`PhotoInspector` 契約保護**: `PHOTO_INSPECTOR_CATEGORIES` の既存カテゴリ配列（`frameScopes` = `["cropStraighten", "lensPerspective", "scopes"]`）は変更せず、`frameScopes` カテゴリ内の初期折りたたみ `<details>` セクション（`photo-inspector-screentone-section`）として透視・対称定規の直下に最小配線する。
  - **ゲート条件（必須）**: `screentoneVisible = activeCategory === "frameScopes" || allSectionsMode` とし、`screentoneOpen` が `true` のまま別カテゴリへ移動しても `<ScreentonePanel />` を必ずアンマウントして `data-testid="...reset..."` 等の要素露出を防ぐ（`liquify-warp-studio-247.test.ts` 保護）。パネルへは `disabled={!project || !screentoneOpen}` を渡す。
- **`PhotoViewport` 配線とポインター干渉ゼロ**: `PerspectiveRulerOverlay`（`z-[18]`）の直下（`z-[17]`）に非破壊 SVG オーバーレイ（`ScreentoneOverlay`）を重ねる。
  - 背景コンテナおよび `<svg>` は常時 `pointer-events-none`。
  - 中心ハンドル（`pointer-events-auto`）は「スタジオ有効・表示中・`project !== null`・`!disabled`・選択中レイヤーが `speedline` かつ `visible === true` かつレイヤー・スタジオとも `locked === false`」のときのみ描画・応答する。
  - 書き出しピクセル（`renderPhotoProToCanvas` の出力）には一切影響しない非破壊 SVG オーバーレイとする。
- **テーマ統一・モバイル対応**: `src/styles/theme.css` に定義済みの CSS 変数のみを使用する。UI コンポーネントおよびオーバーレイ TSX における直色ハードコード・`rgba(` 直書き・`10px` 未満フォント・`disabled:opacity-*` はゼロとする。ダーク（`1920x1080` / `1280x800` / `390x844`）およびライト（`1280x800`）で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` とする。
- **独立 SVG／CSS 書き出しの色解決**: ライブ表示の SVG はテーマ CSS 変数を使用し、単体ファイルとして書き出す SVG XML および CSS スニペットのみ印刷・外部閲覧用の明示色（`ink` / `paper` / 各セマンティック色の決定論的マッピング）へ変換する。

## 業務ルール・検証境界・不変条件
- **スタジオ全体およびレイヤースタック**:
  - スタジオ全体属性: `enabled`（boolean）・`locked`（boolean）・`layers`（最大 **16** 件）・`selectedLayerId`（`string | null`）。
  - レイヤー共通属性: `id`・`name`（トリム後 1〜48 文字・制御文字 `U+0000..U+001F`/`U+007F` 拒否）・`kind`（`"halftone" | "speedline"`）・`visible`（boolean）・`locked`（boolean）・`opacity`（`0.05..1.0`）・`blendMode`（`"normal" | "multiply" | "screen" | "overlay"`）・`colorToken`（`"ink" | "paper" | "accent" | "cyan" | "amber" | "purple" | "emerald"`）。
  - **ロック時の挙動**: スタジオ `locked === true` または対象レイヤー `locked === true` の場合、キャンバス上の中心ハンドル操作・対象レイヤーのパラメータ変更・リネーム・削除を無効化する（表示切替・選択・ロック解除は可能）。
  - **16件上限**: 16件到達時の新規追加・複製は拒否し単一 `role="alert"` で通知する。1件削除後は再び追加可能。
  - **複製時の名前処理**: 元名に ` コピー` を付与し、48文字を超える場合は末尾をコードポイント単位で安全に切り詰めて 48 文字以内へ収める（制御文字なし）。
  - **描画順と並び替え**: 配列先頭（index 0）を最背面、末尾を最前面としてライブ SVG・独立 SVG 書き出しの双方で同一順に描画する。先頭の上移動・末尾の下移動などの no-op 操作では Undo 履歴を積まない。
  - **命名検証**: 不正なレイヤー名（空・空白のみ・49文字以上・制御文字混入）への確定操作は拒否し、入力欄に `aria-invalid="true"` を付け単一 `role="alert"` で理由を表示する。
  - **削除確認モーダル**: レイヤー削除は誤操作防止のためアプリ内確認モーダルを経由する（`window.confirm` 不使用）。確認モーダル・共有ドロワー・進行中ドラッグのキャンセルはすべて `src/app/useStudioShortcuts.ts` の `registerModalEscapeHandler` に登録し LIFO 順で `Escape` 処理する。閉鎖・作品切替・`disabled`・アンマウント後に `hasActiveModalEscapeHandler() === false`（リークゼロ）を保つ。
- **スクリーントーン（`halftone`）**:
  - 線数 `lpi`: 整数 `10..150`（非有限値はフォールバック、非整数は丸め、範囲外はクランプ）
  - 網点角度 `angleDeg`: `0..180`（非有限値はフォールバック、範囲外はクランプ、`-0` は `0`）
  - 網点形状 `shape`: `"circle" | "line" | "square" | "diamond" | "star" | "cross" | "noise"`。**全7種が相互に異なる有効な SVG `<pattern>` 定義を生成**し、`noise` を含め決定論的・非有限値ゼロとする。
  - 濃度 `density`: `0.05..1.0`
  - グラデーション: `"none" | "linear" | "radial"`、方向角 `gradientAngleDeg`（`0..360`）、開始濃度 `gradientStart`（`0..1`）、終了濃度 `gradientEnd`（`0..1`）、反転 `invert`（boolean）。`invert: true` はグラデーションの開始／終了濃度を反転（`none` 時は `1 - density` 相当で網点サイズ／マスクを反転）して描画に反映する。
- **集中線・流線（`speedline`）**:
  - モード `mode`: `"radial"`（集中線）・`"parallel"`（平行流線）・`"flash"`（フラッシュ）。`parallel` は `angleDeg`（`0..360`）に沿って配置し、`flash` は中心からスパイク状の放射束を生成する。
  - 中心点 `center`: 正規化座標 `(x, y)`、`[-1.0, 2.0]`（非有限値はフォールバック、`-0` は `0`）。**キャンバス外（`x < 0` 等）に配置した場合、ハンドルはステージ内周 `[0.04, 0.96]` へクランプした誘導チップ（「場外」）として表示し、内部座標は欠損なく `[-1.0, 2.0]` を保持**する。
  - ドラッグ中の `Escape` / `blur` / `lostpointercapture` / 作品切替 / ロック / 非表示 / 無効化 / アンマウントではドラフトを破棄して元座標へ戻し、Undo 履歴を積まない。
  - 余白楕円 `ellipseRx` / `ellipseRy`: `0.02..0.95`
  - 本数 `lineCount`: 整数 `12..240`（非整数丸め・範囲外クランプ・非有限値フォールバック）。**`radial` / `parallel` / `flash` すべてで実生成ジオメトリ配列長が指定 `lineCount` と完全一致**する。
  - 線幅 `lineWidth`: `0.5..16`
  - 入り抜き `taper`: `0.0..1.0`
  - 基準角 `angleDeg`: `0..360`
  - ばらつき `jitter`: `0.0..1.0`
  - シード `seed`: 整数 `0..999999`（非整数は丸め、範囲外はクランプ、非有限値は既定値 `42`）。同一入力から決定論的に完全一致するパス座標を生成し、別シードでは異なる配置になる。
- **代表演出プリセット（6種）**:
  - `action_impact`（衝撃集中線）/ `speed_dash`（疾走流線）/ `dramatic_flash`（劇的フラッシュ）/ `classic_60lpi`（定番60線網点）/ `sunset_grad_tone`（夕景グラデトーン）/ `suspense_noise`（不穏砂目トーン）
  - 全6種それぞれが固有の有効レイヤー構成と期待種別・モード・形状を生成し、適用後に Undo 1手で直前状態へ完全復元できる。
- **独立書き出し（JSON / SVG / CSS）**:
  - **JSON パック**: `format: "shitateya-screentone-pack"`, `version: 1`, `enabled`, `locked`, `layers`, `selectedLayerId`。
  - **SVG 書き出し**: 有効かつ `visible === true` の全レイヤーを背面→前面順に出力。`<defs>` に網点 `<pattern>` とグラデ `<mask>`、`mix-blend-mode`、印刷・外部閲覧用の明示色（`colorToken` 対応）を含め、レイヤー名等の `<title>` / `data-layer-name` は必ず XML エスケープ（`&` / `<` / `>` / `"` / `'`）する。
  - **CSS 書き出し**: 可視な最前面（または各可視）トーン／効果線レイヤーに対応する `background-image` / `background-size` / `opacity` / `mix-blend-mode` と設定コメント（制御文字・`*/` エスケープ済み）を含む有効な CSS スニペットを生成する。
- **永続化・作品分離・復元上限分離・ロールバック**:
  - `localStorage` の単一バージョン付きエンベロープ（`shitateya:screentoneSpeedlines:v1`）内に `projectId` 別の完全分離マップを保持する。
  - **読み取り関数の非破壊性**: `getScreentoneSnapshot` 等の読み取り関数はメモリキャッシュや他作品 `buckets` を破壊変更しない。
  - **更新前ハイドレーション**: すべての変更（`commitMutation`）・`undo`・`redo` の先頭で必ず `hydrateFromStorage()` を完了させてから `prevBuckets` を取得し、未ハイドレート状態で別作品の既存保存データを上書き消去しない。
  - **Undo/Redo 上限と `<StrictMode>` 整合**: 作品ごとに最大 **50 段**。55回連続変更→50回 Undo で5回目の変更後状態と一致し、Undo 後に新規変更すると Redo スタックがクリアされる。`<StrictMode>` 下でも 1 操作 = 1 コミット = 1 永続化書き込みを保つ。
  - **厳格単一パック検証 vs 合算ストレージ復元検証の分離**:
    - 単一パック JSON 読込（`parseSharePackJson`）: UTF-8 バイト長 **`1,048,576` bytes（1 MiB）**（マルチバイトで文字数 `< 1 MiB` かつ UTF-8 バイト長 `> 1 MiB` も拒否）・最大ノード数 **`10,000`**・最大深さ **`16`**。`JSON.parse` 前の独自字句走査で①重複キー検出（オブジェクト内同一キー）、②`\\uXXXX` エスケープ復号後の汚染キー（`__proto__` / `constructor` / `prototype`、例 `\\u005f_proto__`）拒否（ただし文字列**値**内の `"__proto__"` テキストは誤拒否しない）、③生およびエスケープ済みの制御文字（`U+0000..U+001F`, `U+007F`）拒否、④孤立 UTF-16 サロゲート拒否、⑤単一ルートオブジェクト＆末尾余分トークン拒否、⑥非有限数（`NaN` / `Infinity`）拒否をすべて行う。
    - 合算ストレージ復元: **`4,194,304` bytes（4 MiB） / `100,000` nodes / 深さ `16`** を上限とし、正当な複数作品・各16レイヤー構成を誤拒否しない。エンベロープ内で一部作品だけが破損・汚染キーを含む場合は当該作品のみ既定値＋`loadCorrupted: true` に隔離し、他作品の正常データは保持する。合算上限超過またはエンベロープ自体の破損時は `loadCorrupted: true` として安全に既定状態へフォールバックする。
  - **読み戻し検証と既知正常ロールバック**: 保存後に `getItem` でシリアライズ文字列と完全一致を検証し、不一致または書き込み例外時は破損し得る生データではなく**既知正常シリアライズ値（`lastKnownGoodRaw`）**へ戻す。初回ハイドレート前から保存値が破損していた場合は `lastKnownGoodRaw === null` と扱い、次の保存失敗時には破損データを残さず `removeItem` で消去する。ロールバック操作自体が例外を投げても安全に捕捉し、メモリ状態と Undo/Redo 履歴も完全復元して単一 `role="alert"` 用のエラーメッセージを返す。
- **ファイル読込・ダウンロード・アクセシビリティ**:
  - `FileReader` 読込は開始前に **`file.size === 1,048,576` 許可 / `file.size > 1,048,576`（例: `1,048,577`）は `readAsText` を呼ばず事前拒否**する。
  - 連続選択・作品切替・`disabled` 遷移・アンマウント時は進行中 `FileReader` に `abort()` を発行し、**`abort()` 後に遅着した `onload` / `onerror` も世代カウンタ＋`activeReaderRef` で完全に無視**する。
  - 空白のみファイル・`reader.error` が空/`null` の場合も空 `role="alert"` にせず非空の日本語エラーを出す。
  - **`blob:` URL 3点検証**: ①生成直後の同期時点では `revokeObjectURL` を呼ばない（ダウンロード破損防止）、②猶予タイマー満了後に `revokeObjectURL` で解放する、③満了前のアンマウント時に残りすべてのタイマーを `clearTimeout` し即時 `revokeObjectURL` で回収する。
  - キーボードガードは `src/app/pointerImeGuards.ts` の `isImeComposingKeyEvent` に統一し、`isComposing` / `keyCode === 229`・`ev.repeat`・`ev.altKey` でアクション誤発動を抑止する。
  - `project === null` または `disabled === true` のときは変更・追加・プリセット・Undo/Redo・共有操作を無効化し、ドラフト・開いているドロワー／確認モーダル・進行中中心ドラッグ・進行中 `FileReader`・エラー表示を閉じる。
  - **単一 `role="alert"`**: 正常時および成功時は `role="alert"` を 0 個（空 `alert` なし）、エラー時は常に最大 1 個（成功 `role="status"` と同時残留なし）。

## 利用者シナリオ（一連の流れ）

### シナリオ 1: 網点トーン全7形状・グラデ・集中線／流線／フラッシュとプリセット6種・Undo/Redo 50段（主経路）
1. 制作者が作品 A を開き、「切り抜き・計器」カテゴリ配下の「網点トーン・集中線スタジオ」を展開する。初期状態では無効・レイヤー 0 件で背後キャンバスや透視定規へ干渉しない。
2. プリセット6種（`action_impact` / `speed_dash` / `dramatic_flash` / `classic_60lpi` / `sunset_grad_tone` / `suspense_noise`）それぞれで有効構成が切り替わることを確認し、`action_impact` 適用状態から Undo 1手で直前へ戻る。
3. 網点レイヤーの全7形状（`circle` / `line` / `square` / `diamond` / `star` / `cross` / `noise`）が相互に異なる有効定義を生成し、グラデーション `none` / `linear` / `radial` と `invert` が反映されることを確認する。
4. 効果線レイヤーの `radial` / `parallel`（`angleDeg` 反映）/ `flash` すべてで実生成本数が `lineCount` と一致し、同一シード完全一致・別シード差分・キャンバス外中心点での誘導チップ表示＆内部座標保持を確認する。
5. 中心ハンドルドラッグ中の `Escape` / `blur` / `lostpointercapture` キャンセル（履歴増加ゼロ）および正常ドラッグ確定を確認する。
6. レイヤーの複製（48文字切り詰め含む）・上下並び替え（先頭/末尾 no-op は履歴非追加）・描画順一致・表示切替・ロック切替・不透明度／ブレンド変更を行い、55回変更→50回 Undo で5回目状態と一致→新規変更で Redo クリア、かつ `<StrictMode>` 下で 1 操作 = 1 永続化書き込みとなることを確認する。

### シナリオ 2: 16件上限・削除確認モーダル・LIFO Escape・キーボードガード
1. 16件目まで追加・複製した後、17件目の追加と複製が拒否され単一 `role="alert"` が表示される。1件削除後は再び追加できる。
2. 共有ドロワーを開いた状態で削除ボタンを押し確認モーダルを開く。`Escape` 1回目で最前面モーダルのみ閉じ、2回目で共有ドロワーが閉じ、リークゼロとなる。
3. 不正レイヤー名編集で `aria-invalid="true"`＋単一 `role="alert"` となる。
4. IME 変換中（`isComposing` / `keyCode === 229`）・`ev.repeat`・`ev.altKey` で誤発動しない。

### シナリオ 3: 作品分離・非破壊読取・未ハイドレート保護・合算ストレージ上限分離
1. 作品 A の保存後に作品 B へ切り替えると、レイヤー・履歴・ドラフト・エラー・モーダル・進行中ドラッグ・`FileReader` が一切引き継がれない。
2. 読み取り関数は `buckets` を破壊変更せず、キャッシュ破棄後に作品 B のみ更新しても `hydrateFromStorage()` により作品 A の保存データが欠損しない。
3. 複数作品×最大16レイヤー構成（合算 1 MiB 超・4 MiB 以内）が復元検証経路で正しく復元され、一部作品のみ汚染キーを含む場合は当該作品だけ隔離されて他作品が保持される。

### シナリオ 4: 不正 JSON・FileReader 境界／競合／空エラー・ロールバック・`blob:` 3点検証
1. 単一パック JSON 読込で、UTF-8 1 MiB 超過（マルチバイト含む）・ノード 10,001 件・深さ 17・重複キー・`\u005f_proto__` 汚染キー・制御文字・孤立サロゲート・末尾余分トークン・非有限数を拒否し、文字列値内の `"__proto__"` テキストは誤拒否しない。
2. `FileReader` で `1,048,576` bytes 許可 / `1,048,577` bytes は `readAsText` 未呼び出しで事前拒否。連続選択・作品切替・`disabled`・アンマウント時に `abort()` が呼ばれ遅着 `onload`/`onerror` を無視し、空ファイル・空 `reader.error` で非空の日本語 `role="alert"` を表示する。
3. 書き込み例外・読み戻し不一致時に `lastKnownGoodRaw`（未保存／初期破損時は `removeItem`）へ復元を試み、ロールバック操作の二次例外も吸収しつつメモリ状態・履歴を完全復元する。
4. JSON / SVG（XML エスケープ済み）/ CSS 書き出しで `blob:` URL の「同期時未解放 → 猶予後解放 → 満了前アンマウント時 `clearTimeout` + 即時解放」を確認する。
5. `frameScopes` 以外のカテゴリへ切り替えても `<ScreentonePanel />` がゲートされ `data-testid="...reset..."` が露出しないこと（`liquify-warp-studio-247.test.ts` 非退行）。

## 完了条件（外部観測）
- 本リポジトリの Vitest（`node` 環境）でゼロ依存 `MiniDoc` / `MiniElement` ハーネス＋本物の React 19 `createRoot` + `<StrictMode>` を用いて上記シナリオ 1〜4 をスキップゼロで実実行検証し全件通過すること。
- 既存の `liquify-warp-studio-247.test.ts`・`photo-inspector-subtabs-260.test.ts`・`perspective-ruler-1239.test.ts` が非退行で全通過すること。
- `npx tsc --noEmit` 0 errors、`npx biome check <変更ファイル>` 0 errors / 0 warnings、`python3 scripts/arch-check.py` PASSED、`npm run build` 成功。
- 実 Chrome 確認でダーク（`1920x1080` / `1280x800` / `390x844`）およびライト（`1280x800`）で `docOverflow: false` / `panelOverflow: false` / `smallFonts: 0` を確認すること。
