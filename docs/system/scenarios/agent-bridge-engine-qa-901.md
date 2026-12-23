# 利用者シナリオ: AI連携エンジン（一括編集・編集レシピ・書き出し前点検・エラー案内・MCP通信）の異常入力防御と整合保証（Issue #901）

## 初期調査とボーイスカウト整理の判断

- **対象範囲**:
  - `crates/shitateya-core/src/features/agent_bridge/domain/batch_plan.rs`
  - `crates/shitateya-core/src/features/agent_bridge/domain/editing_recipes.rs`
  - `crates/shitateya-core/src/features/agent_bridge/domain/preflight.rs`
  - `crates/shitateya-core/src/features/agent_bridge/domain/error_hints.rs`
  - `crates/shitateya-core/src/features/agent_bridge/domain/mcp_protocol.rs`
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - 対象 5 ファイルはいずれも外部 I/O・アダプタ・Tauri・FFmpeg へ依存しない純粋ドメイン層に閉じており、クリーンアーキテクチャ依存境界を満たしている。
  - 検出した不具合は各モジュール内部の入力検証・境界防御・整列順・案内生成に閉じており、ファイル分割・層移動・ツール登録数変更・公開列挙型変更を伴わない。
  - オープン中の他 PR と対象ファイルの重複はない。
  - 既存の回帰テスト群（`agent_batch_scenarios.rs`, `agent_preflight_scenarios.rs`, `preflight_solo_hidden_audio_836_scenarios.rs`, `timeline_agent_scenarios.rs`）はそのまま保持し、重複を避けつつ Issue #901 で新たに確認した不具合・境界条件を `crates/shitateya-core/tests/agent_bridge_engine_qa_901_scenarios.rs` に集約する。

## 登場人物と目的

- **利用者**: 外部の AI アシスタント（MCP クライアント）から Shitateya の一括編集・編集レシピ取得・書き出し前点検・エラー案内・JSON-RPC 2.0 通信を利用して作品を構築・検証・書き出しする制作者。
- **目的**: 入力形式の誤り、境界値や非有限値（`NaN` / `±Inf`）、パス前後の空白、再生速度変更を伴う尺超過、重複する描画不能文字、規約違反の通信メッセージに遭遇しても、パニックや黙殺・誤った修正案内を起こさず、確実に拒否または正しい修正指針と決定的な結果を受け取れること。

## 共通前提と検証原則

- **非破壊・後方互換**: 正常な一括編集・編集レシピ・書き出し前点検・エラー案内・MCP 通信の既存テスト、ツール登録数（`arch-check` 138 ツール）、および `src/generated/bindings.ts` を完全に維持する。公開列挙型 `PreflightIssueCode` への新バリアント追加（0×0 キャンバス用等）は今回は対象外とする。
- **非空虚・実値検証**:
  - 修正対象の不具合は実装前に期待した理由で失敗することを確かめ、修正後に同じ入口で成功することを確認する。
  - 既存実装ですでに守られている条件は「回帰ガード」として明示し、修正対象と区別する。
  - 異常値の拒否理由（対象フィールド名・期待型・範囲・エラーコード）と、正常値・境界値の結果を具体的に検証する。
- **高速・外部通信なし**: すべてメモリ上で決定的に実行し、新設テストスイート単体で 15 秒未満で完了する構成にする。

---

## シナリオ 1: 一括編集計画（`batch_plan.rs`）の厳格検証と上書き防止（クローズ条件 1・2）

1. **共通 `project_path` 継承時の非文字列上書き防止（修正対象）**:
   - 計画全体に共通の `project_path`（例: `"/tmp/shared.sht"`）が指定されている状態で、個別手順が誤って非文字列の `project_path`（例: `123`, `true`, `[]`, `{}`）を指定した場合、`project_path` が**必須のツール**（例: `inspect_project`）および**任意のツール**（例: `create_project`）の双方で、共通パスにより黙って上書きせず、型エラー（`project_path` と型名を含む `AgentBridgeError::InvalidRequest`）で拒否すること。
   - 一方、個別手順で `project_path` を省略した場合、`null` を渡した場合、および空・空白文字列（`""` / `"   "`）を渡した場合は従来どおり共通 `project_path` を継承すること。
2. **配列要素の型検証および配列長（`minItems` / `maxItems`）検証の拡張（修正対象）**:
   - ツールスキーマが `items.type` に `"integer"` / `"boolean"` / `"object"` / `"array"` を宣言している配列引数に異型要素が混入した場合（例: `items.type == "object"` に文字列や数値、`items.type == "integer"` に負数・小数・文字列）、要素位置 `field[idx]` 付きで拒否すること。
   - ツールスキーマが `minItems` または `maxItems` を宣言している配列引数（例: `bezier` の 4 要素固定）に要素数不足・過剰な配列を渡した場合、対象フィールド名と件数制限を含むエラーで事前検証（`dry_run` 含む）にて拒否すること。境界値ちょうどは受理されること。
   - 既存の `"string"` / `"number"` 配列要素検証（非有限数値拒否を含む）も引き続き機能すること。
3. **数値上下限（`minimum` / `maximum`）検証（修正対象）**:
   - ツールスキーマが `minimum` または `maximum` を宣言している数値引数（例: `rating` の `1..=5`, `width_px` の `1..=16384`, `crf` の `0..=51`, `loudness_target_lufs` の `-70..=-5`）に範囲外の数値を渡した場合、対象フィールド名と許容範囲を含むエラーで事前検証（`dry_run` 含む）にて拒否すること。
   - 境界値ちょうど（`minimum` と `maximum` の両端）は受理されること。
4. **エンベロープ段階での手順上限即時拒否（修正対象）**:
   - `validate_batch_edit_envelope` に `MAX_BATCH_STEPS`（64 件）を超える `steps` 配列を渡した場合、計画本体のクローン・デシリアライズを行う前に `Batch plan exceeds maximum allowed steps (64): got ...` を含むエラーで拒否すること。
   - ちょうど 64 件はエンベロープ検証を通過すること。
5. **再帰・メタツール・不正引数の安全拒否と原子的実行（回帰ガード）**:
   - 空白付きの `" batch_edit "` / `" call_tool "` / `" search_tools "` / `" describe_tool "` が確実に拒否されること。
   - `execute_atomic_batch` で途中失敗時に状態が完全ロールバックされ、成功時のみ全手順が反映されること。
   - `summarize_step_result` が日本語・絵文字を含む長い `output_path` を渡してもパニックせず 160 文字以内に切り詰めること。

---

## シナリオ 2: 編集レシピ（`editing_recipes.rs`）のカタログ整合性と検索境界（クローズ条件 1・回帰ガード）

1. **全 5 本の標準レシピのカタログ整合性**:
   - レシピ ID が一意で、タイトル・要約・ヒント・手順目的がすべて空でなく、推奨キャンバスが正の幅・高さ・FPS を持つこと。
   - 全手順が実在する `default_mcp_tools()` ツール名を参照し、厳格化後の `validate_batch_plan`（`items.type` / `minItems` / `maxItems` / `minimum` / `maximum` 検証込み）を `dry_run` で全件通過すること。
   - 参照される既定トラック ID（`v1`, `v2`, `a_bgm`, `a_ambient`, `a_sfx`, `sub_1`）が実体の標準レイアウトに存在すること。
2. **分類キー解析（`EditingRecipeCategory::parse_key`）の境界ケース**:
   - 前後空白・大小文字混在（`" Photo "`, `"TIMELINE"`, `"Audio"`, `" subtitle\n"`）を正しく認識すること。
   - 空文字列・空白のみ・日本語（`"写真"`）・未定義キー（`"subtitles"`）・絵文字（`"🎬"`）をパニックせず `None` で返すこと。

---

## シナリオ 3: 書き出し前点検（`preflight.rs`）の正確性・決定性・無音誤判定防止（クローズ条件 1・3）

1. **再生速度と浮動小数丸め誤差を考慮した `TrimExceedsSource` の修正案内（修正対象）**:
   - `source_duration_ms = 10_000`, `source_in_ms = 2_000`, `speed = 2.0`, `duration_ms = 5_000`（消費尺 `10_000`, 終端 `12_000 > 10_000`）のとき、修正案内が `8_000ms` ではなく実際の最大尺 **`4_000ms`** 以下を示すこと。
   - IEEE-754 で `floor(available_ms / speed)` が 1ms 過大になる組み合わせ（例: `source_duration_ms = 77`, `source_in_ms = 0`, `speed = 0.14`, `duration_ms = 600` では `floor(77.0 / 0.14) = 550` だが `ceil(550.0 * 0.14) = 78 > 77`）において、実際に **`ceil(max * speed) <= available_ms`** を満たす上限 **`549ms`** 以下が案内されること。さらに、案内された上限値を `duration_ms` へそのまま再投入して `run_preflight` を再実行すると **`TrimExceedsSource` が消える往復成立** を検証すること。
   - `source_in_ms >= source_duration_ms`（残尺 `0ms`）または `max_clip_duration_ms == 0` のとき、`duration_ms を 0ms 以下へ短縮してください` という修正不能な案内を出さず、`source_in_ms` を下げる（残尺 > 0 で速度が速すぎる場合は再生速度を下げる）よう案内すること。
   - `u32::MAX` の `start_ms` / `duration_ms` / `source_in_ms` や極大な有限 `speed` を渡してもオーバーフロー・パニックせず、適切に `InvalidTimeRange` または `TrimExceedsSource` を報告すること。
2. **素材パス前後空白での尺超過検知と重複時の決定性（修正対象）**:
   - メディアプール登録パスが `"/tmp/a.mp4"`（尺 `5_000ms`）でクリップ参照パスが `" /tmp/a.mp4 "`（またはその逆）の場合でも、`MissingAsset` を誤検知せずかつ `TrimExceedsSource` を取りこぼさずに検出すること。
   - 同一トリム後パスがメディアプールに異なる尺（例: `12_000ms` と `5_000ms`）で重複登録されている場合、登録順によらず短い方の尺（`5_000ms`）で安全側に判定すること。
3. **不正音声クリップの「音声あり」誤判定防止（修正対象）**:
   - 音声トラック上のクリップまたは映像トラック上の付属音声クリップが `speed = f64::NAN` / `speed = 0.0` / `speed = -1.0` / `speed = f64::INFINITY` / `speed = f64::NEG_INFINITY`、または `start_ms + duration_ms` が `u32::MAX` を超える場合、そのクリップだけでは「音声あり」と判定せず `NoAudibleAudio` 警告を報告すること。
   - 上記のような不正クリップのみが存在する場合、メッセージが「ミュート／ソロ除外／非表示／極小音量」だけが原因であるかのような誤説明にならず、不正な時間範囲または再生速度で再生できない旨を含めて案内すること。
   - 同一プロジェクトに別の正常な可聴クリップがある場合は `NoAudibleAudio` を出さないこと。
4. **重大度順の決定的な安定整列（修正対象）**:
   - `run_preflight` の結果および公開 API `PreflightReport::from_issues` を直接呼び出した場合の双方において、`Warning` が先に混在する入力でも **すべての `Error` が `Warning` より先** に並び、同一重大度内の相対順序が安定して保たれること。
5. **描画不能文字一覧の重複排除（修正対象）**:
   - テキストレイヤーと字幕キューの**両方**において、`FontCheck.missing_glyphs` に非連続重複（例: `['A', 'B', 'A', 'C', ...]`）および重複混在のユニーク 17 種以上（例: ユニーク 18 種・合計 25 要素）が含まれる場合でも、点検メッセージには重複を除いた出現順で一度ずつ表示され、末尾の省略件数が `ほか 2 文字`（`ユニーク数 - 16`）と一致すること。

---

## シナリオ 4: エラー案内（`error_hints.rs`）のパニック防止と数値精度維持（クローズ条件 1・4）

1. **非有限境界値でのパニック防止と不正推奨値の抑止（修正対象）**:
   - `format_out_of_range_hint` に `min = f64::NAN`, `max = f64::NAN`, `min = f64::NEG_INFINITY`, `max = f64::INFINITY` のいずれかを渡してもパニックせず、`field_name` を含む案内文を返すこと。
   - 非有限境界値が渡されたときは「`推奨補正値: NaN`」「`推奨補正値: inf`」「`推奨補正値: -inf`」といった実行不能な推奨値を出力しないこと。
   - 正常な境界値で `min > max` の逆順指定が渡されても従来どおり昇順に整列してクランプ推奨値を返すこと。
2. **マイナスゼロ・極小非ゼロ値・極大値の正確な表示（修正対象）**:
   - `actual = -0.0` や境界 `min = -0.0` / `max = -0.0` が `"-0"` ではなく `"0"` と整形されること。
   - 正・負の極小非ゼロ値（例: `actual = 1e-6`, `actual = -1e-6`, `min = 1e-5`, `max = 1.0`）が `"0"` や `"-0"` に潰されず、非ゼロと識別できる指数表記で表示されること。
   - 極大の有限値（例: `1e16`）が巨大な整数桁の羅列にならず、可読な指数表記で表示されること。
   - 通常の小数（`0.1`, `-0.25`, `42.0`）の可読表現は維持されること。
3. **多バイト・絵文字・空・長文エラー入力の安全性（回帰ガード）**:
   - 日本語・絵文字・空文字列・空白のみ・長文（256 文字超）を `levenshtein_distance` / `suggest_candidates` / `format_missing_id_hint` / `format_unknown_parameter_hint` に渡してもパニックせず決定的な結果を返すこと。

---

## シナリオ 5: MCP JSON-RPC 2.0 通信（`mcp_protocol.rs`）の厳密準拠（クローズ条件 1・5）

1. **`jsonrpc: "2.0"` の必須検証（修正対象）**:
   - `jsonrpc` キー欠落、`"jsonrpc": "1.0"`、`"jsonrpc": 2.0`（数値）、`"jsonrpc": null` をすべて `-32600 Invalid Request` で拒否すること。
2. **`id` の型制限と複合違反時の `id: null` 優先（修正対象）**:
   - 文字列・数値・`null` の `id` は受理し（リクエストと通知の区別を維持）、`true`/`false`（真偽値）・`[]`（配列）・`{}`（オブジェクト）の `id` は `-32600 Invalid Request`（応答 `id: null`）で拒否すること。
   - `{"jsonrpc":"1.0","id":[1],"method":"ping"}` や `{"id":true}` のように**他の違反と不正 `id` が同時に発生**した場合でも、無効な `id` をそのままエコーせず応答 `id` を **`null`** にすること。一方、有効な `id` を伴う違反（例: `{"jsonrpc":"1.0","id":7,"method":"ping"}`）は有効な `id` をエコーすること。
3. **空・空白のみ `method` の拒否（修正対象）**:
   - `"method": ""` および `"method": "   "` を `Unknown` として流さず `-32600 Invalid Request` で拒否すること。
4. **`params` の構造化型検証（修正対象）**:
   - `params` が存在する場合、オブジェクトまたは配列以外（文字列・数値・真偽値・`null`）を `-32600 Invalid Request` で拒否すること（ただし `tools/call` は引き続きオブジェクト必須で `-32602`）。
5. **壊れた入力・深いネスト・UTF-8 制御文字の期待コード固定（修正対象／回帰ガード）**:
   - 空文字列・不正 JSON・UTF-8 BOM 付き JSON・200 段以上の深いネスト JSON・未エスケープ生制御文字入り JSON はすべて **`-32700`（Parse error）**、JSON 配列 `[]` は **`-32600`（Invalid Request）** を返すこと。
   - 正しくエスケープされた制御文字（`\u0007` 等）・日本語・絵文字を含む正常な `tools/call` はパニックせず `McpRequestKind::ToolsCall` として解析成功すること。
6. **正常なプロトコル往復の維持（回帰ガード）**:
   - `initialize`、`notifications/initialized`（応答なし）、`ping`、`tools/list`、`tools/call`（数値 `id`・文字列 `id`・`null` `id`・欠落 `id`）が従来どおり機能すること。
