# 利用者シナリオ: 段階的発見による操作道具一覧の軽量化とゼロトークン案内（Issue #762）

## 背景と対象者

- **対象者**:
  1. 会話の記憶容量に限りがある、または一度に受け取れる操作道具数に上限（例: 128件）がある外部アシスタント（AI エージェント）
  2. 既存のワークフローや自動検査スクリプトを通じて、従来の全138種類の操作道具名を直接呼び出している利用者・システム
  3. 全機能一覧または特定分野の機能だけを最初から展開したい接続元の運用担当者
  4. 端末コマンドから操作可能で、外部アシスタントの会話容量を使わずに機能と入力条件を調べたい利用者・エージェント
- **守るべき価値**: 既存の138種類の編集機能・厳密な入力検証・取り消し／やり直し・`.sht` 保存の一貫性を一つも失わないこと。
- **カタログと発見メタツールの境界**: `default_mcp_tools()`（および `app.list_mcp_tools()` / `shitateya cli tools` / GUI 向け一覧）は **138件の通常カタログのみ** を維持し、発見・実行用メタツール3件（`search_tools` / `describe_tool` / `call_tool`）は独立定義として公開層のみで合成する。これにより `batch_edit` や `cli apply` がメタツールを通常操作と誤認しない。

---

## シナリオ 1: 既定起動での軽量一覧取得（実送出電文の予算上限と全件到達性）

1. 外部アシスタントが追加引数なしで `shitateya mcp` を起動し、`initialize` で `capabilities.tools.listChanged: false` を確認したうえで `tools/list` を要求する。
2. 返される操作道具は**ちょうど10件**（発見・実行の3入口 `search_tools` / `describe_tool` / `call_tool` と、高頻度の基本7機能 `create_project` / `inspect_project` / `batch_edit` / `render_timeline_frame` / `export_video` / `export_image` / `get_editing_recipes`）である。
3. **実送出1行 JSON-RPC 2.0 応答**（`{"jsonrpc":"2.0","id":...,"result":{"tools":[...]}}`、コンパクトシリアライズ、`writeln!(stdout, "{response}")` と同一形式）の UTF-8 バイト長は **12,000 バイト以下** であり、同一 `id`・同一コンパクトシリアライズで計測した `--tool-exposure full` 応答と比較して **85% 以上削減**されている。
4. 基本7機能の `description` および `inputSchema` は `default_mcp_tools()` / `full` モードの定義と完全一致しており、追加の検索往復なしで作品作成・状態確認・一括編集・フレーム確認・書き出し・レシピ取得を開始できる。
5. カタログ全138件のすべてが**重複なくちょうど1つのカテゴリ**に属し、`search_tools` で発見でき、`describe_tool` で完全なスキーマを取得でき、`call_tool`（および直接 `tools/call`）の双方から到達可能である。

---

## シナリオ 2: 探す → 詳しく見る → 実行する（境界値・厳密検証・再帰拒否）

### 2.1 `search_tools`
1. 受理するトップレベルキーは `query` / `category` / `limit` のみ。未知キー（例: `keyword` / `cat`）や型違いは厳密に日本語エラー（候補付き）で拒否する。
2. 引数なしで呼ぶと、全カタログ総数（`total_catalog_count: 138`）・14分野カテゴリ一覧（識別子 `id`、日本語名 `label_ja`、件数 `count`、概要 `description_ja`）・`total_matches`・`returned_count`・`truncated`・`tools`（既定上限20件）が返る。
3. `query` は任意文字列（空文字・空白のみは未指定扱い）。スペース区切りの**複数語 AND 一致**、英語の**大文字小文字非区別**、日本語の主要同義語（例: `クロマキー`/`背景透過`、`グレーディング`/`色調`、`字幕`/`テロップ`、`タイムシート`/`作画`）に対応する。
4. `category` は14の正規カテゴリ識別子のみ受理する（`core` / `video` エイリアスは `--toolset` 専用とし、`search_tools` では14カテゴリ一覧付きの日本語エラーで拒否する）。`query` と `category` を併用した場合は **AND 条件** で絞り込む。
5. `limit` は任意の非負整数で、**既定値 `20`、許容範囲 `1..=138`**（`0`、負数、小数、文字列、`139` 以上は日本語エラーで拒否）。
6. 返却要素は `name`, `category`, `summary`（**最大120文字**で簡潔化）, `required_keys`, `optional_keys` のみとし、完全な `inputSchema` を返さないことで肥大化を防ぐ。`limit` で切り詰められた場合は `truncated: true` を返し、`total_matches` と `returned_count` の差が識別できる。
7. 該当0件はエラーにせず、`isError: false` で `total_matches: 0`, `returned_count: 0`, `truncated: false`, `tools: []` と短い日本語ヒントを返す。

### 2.2 `describe_tool`
1. 受理するトップレベルキーは `name` / `names` のみ。未知キー（例: `tool_name`）は厳密に日本語エラーで拒否する。
2. 次の不正入力はすべて `isError: true` の日本語エラーで拒否する: `name` と `names` の両方未指定、**両方同時指定**、空文字列の `name`、空配列の `names`、文字列以外の要素を含む `names`、**生配列長が 11 件以上**の `names`。
3. `names` 内に重複した機能名がある場合は、初出順を保って重複排除した結果を返す。
4. 複数指定の中に1件でも未知の機能名が混在する場合（例: `["set_clip_keyer", "unknown_x"]`）、未知のものを黙って省かず、**リクエスト全体を `isError: true`** として近い候補付きの日本語エラーで拒否する。
5. メタツール3件（`search_tools` / `describe_tool` / `call_tool`）も `describe_tool` で説明・スキーマを取得できる。
6. 返却キーは MCP `tools/list` 準拠の camelCase `inputSchema` とし、`accepted_keys`（ソート済み、コアの `accepted_tool_keys()` と一致）、`required_keys`（`inputSchema.required` と一致）、`category`、`category_label_ja`、`description`、`is_resident`、`usage_note_ja` を返す。通常カタログ138件の `inputSchema` と `description` は `full` モードと完全一致する。

### 2.3 `call_tool` と `batch_edit` の再帰ガード・セッション同一性
1. 受理するトップレベルキーは `name` / `arguments` のみ。未知キー（例: `args`）は厳密に日本語エラーで拒否する。
2. `name` は必須の非空・非空白文字列。未知の機能名は近い候補付きの日本語エラーで拒否する。
3. `arguments` は省略時に `{}` とみなし、**`null`・配列・文字列・数値・真偽値は直接 `tools/call` と同じく拒否**する。
4. `call_tool` から `call_tool` / `search_tools` / `describe_tool` を呼ぶ**再帰呼び出し**は、実行前に明確な日本語エラーで拒否する。
5. **`batch_edit` 内のメタツール呼び出し防止**: 直接 `batch_edit` および `call_tool` 経由の `batch_edit` のいずれでも、`batch_edit` / `call_tool` / `search_tools` / `describe_tool` を含むステップは `dry_run: true` / `false` の双方で step 0 実行前に拒否し、メモリ状態と `.sht` ファイルを無変更に保つ。
6. `call_tool` 経由の通常実行は直接 `tools/call` と同一の厳密検証・Undo/Redo セッション・`.sht` 永続化を共有する（例: 直接 `tools/call` で編集 → `call_tool` で `undo_project`、または逆が成り立つ）。不正引数による失敗時はメモリ状態も既存 `.sht` も1バイトも変化せず、`create_project` や `batch_edit` 失敗時に不要な `.sht` ファイルが残らない。
7. `call_tool` が途中失敗してロールバックされた `batch_edit` を包む場合、直接呼び出しと同一の `isError: true` かつ `structuredContent`（`committed: false`, `rolled_back: true`, `failed_step_index`, `failed_tool`, `rolled_back_steps`, `error`）を返す。

---

## シナリオ 3: 既定モードにおける既存全138機能とメタツールの後方互換性

1. `shitateya mcp` を既定（`compact`）で起動した状態で、`tools/list` に載っていない機能（例: `set_clip_keyer`、`set_clip_advanced_color`、`set_cel_timesheet` 等）を JSON-RPC `tools/call` で直接呼び出すと、従来どおり厳密検証・実行・`.sht` 永続化まで完了する。
2. `compact` モードでも `batch_edit` の検証対象は全138カタログ（`app.list_mcp_tools()`）であり、10件に絞られない。
3. 3つのメタツール自身の直接 `tools/call` は、`compact` / `full` / `--toolset` のいずれのモードでも機能する。

---

## シナリオ 4: 公開モード切替・分野フィルタ・環境変数優先順位

1. `shitateya mcp --tool-exposure full`（および `--tool-exposure=full`）で起動すると、全138カタログ＋発見メタツール3件の**計141件**が `tools/list` に返る。
2. `shitateya mcp --toolset core,color`（および `--toolset=core,color`）のようにカンマ区切りで指定すると、発見メタツール3件＋指定分野の重複なし集合が `tools/list` に返る。`core`（基本7機能）および `video`（`timeline` 分野の別名）も受理する。
3. 環境変数 `SHITATEYA_MCP_TOOL_EXPOSURE`:
   - 未設定・空文字・空白のみの場合は既定の `compact` とする。
   - 前後空白を除去し大文字小文字を区別せず `compact` / `full` を受理する。
   - **CLI に `--tool-exposure` が未指定のときに不正な環境変数値が設定されている場合は終了コード `2` と日本語エラーで中止**する。
   - **CLI に有効な `--tool-exposure` が明示されている場合は環境変数より常に優先**する（不正な環境変数が入っていても CLI 指定が勝って起動する）。
4. `--tool-exposure` と `--toolset` の併用規則:
   - 明示的な CLI `--tool-exposure full` と `--toolset <csv>` の同時指定は矛盾として終了コード `2` と日本語エラーで拒否する。
   - `--tool-exposure compact` と `--toolset <csv>` の併用、または環境変数 `SHITATEYA_MCP_TOOL_EXPOSURE=full` と CLI `--toolset <csv>` の併用では、CLI の `--toolset` を優先し「メタツール3件＋指定分野集合」を返す。
5. `--toolset ""`、空要素を含む `--toolset "color,"`、未知要素を含む `--toolset "color,unknown"`、不正な `--tool-exposure`、未知オプション、値欠落、不要な位置引数（例: `shitateya mcp demo.sht`）はすべて終了コード `2` と日本語エラーで中止する。`shitateya mcp --help` / `-h` は使い方を出力して終了コード `0` を返す。

---

## シナリオ 5: ゼロトークン CLI 発見

1. 対象は `shitateya cli apply` で実行可能な **138件のカタログ操作のみ**（発見メタツール3件は除外）。既存の `shitateya cli tools` は後方互換（138件、`input_schema`）をそのまま維持する。
2. `shitateya cli list-ops [--category <cat>] [--query <q>] [--json]`:
   - 一致する全件をサイレント切り詰めなしで出力する（カテゴリ・1行概要付き）。
   - `--query` は英語大文字小文字非区別・複数語 AND・日本語同義語に対応する。
   - 0件一致時は終了コード `0`（`--json` は空配列を含む JSON、テキストは短い日本語案内）。
   - 未知カテゴリは終了コード `2`（エラーは `stderr`、`stdout` は空）。
3. `shitateya cli describe-op <name> [--json]`:
   - `--json` は `describe_tool` と同じ camelCase `inputSchema`・`accepted_keys`・`required_keys`・`category`・`category_label_ja`・`description`・`usage_note_ja` を出力する。
   - テキスト出力は人間がそのまま読めるカテゴリ・必須/任意キー・利用案内・スキーマ要約を出力する。
   - 未知操作名（近い候補付き）・引数欠落・余剰位置引数・未知フラグ・値欠落は終了コード `2`（`stderr` のみ出力、`stdout` は空）。
4. `--help` / `-h` は各サブコマンドの使い方を表示して終了コード `0` を返す。`shitateya cli info` の `commands` 配列と `usage_text()` に `list-ops` / `describe-op` を追加する。

---

## シナリオ 6: 継続的な整合検査・既存回帰検査・案内書同期

1. 全138カタログ（`default_mcp_tools()`）・ヘッドレスディスパッチャ・`docs/agent-guide.md`（`## 5. MCP ツール一覧（全 138 ツール）`）・`README.md`（`shitateya mcp ... 全 138 ツール対応`）の同期を、`scripts/arch-check.py` と既存 `src/scenarios/mcp-docs-sync.test.ts` の**双方で無欠落に維持**する。
2. `scripts/arch-check.py` ではさらに、`catalog_discovery.rs` の発見メタツール3件と基本7機能の定義、およびドメイン層の純粋性（`std::env` / `std::fs` 非依存等）を検証する。
3. 既存の `tools/list` で全138件を検査していた回帰テスト群（`audio_dsp_mcp_70_scenarios.rs`, `mcp_asset_library_362_scenarios.rs`, `mcp_blend_keyframes_310_scenarios.rs`, `mcp_color_cel_karaoke_scenarios.rs`, `mcp_keyer_tracking_scenarios.rs`, `mcp_mograph_r2_scenarios.rs`, `mcp_nested_lut_mask_scenarios.rs`, `mcp_scene3d_71_scenarios.rs`, `mcp_scene_presets_370_scenarios.rs`, `mcp_strict_validation_scenarios.rs`、`mcp_batch_preflight_scenario.rs`、`src-tauri/src/headless/tests.rs`、`src-tauri/src/lib.rs`、`crates/shitateya-core/tests/timeline_agent_scenarios.rs`）を明示的に `full` 公開モード（141件＝カタログ138＋メタ3）等へ移行し、特に `mcp_strict_validation_scenarios.rs` が10件に縮退せず全138カタログを継続検証する状態を保つ。
4. `docs/agent-guide.md` と `README.md` に段階的発見（既定10件）、モード／分野切替、ゼロトークン CLI 発見、`cli tools`（`input_schema`）と `cli describe-op --json`（`inputSchema`）の契約差を明記する。
