# 利用者シナリオ：Shitateya 本体への Grafana LGTMP 完全 opt-in 計装と実機プロファイリング疎通（Issue #989 / Slice 2）

## 1. 背景と目的（利用者視点）

開発者が Shitateya の動作確認や性能不具合の調査を行う際、アプリを起動しているだけで裏側で CPU やメモリを過剰に消費していないか、プレビュー再生のガタつき・音切れ・無音・書き出し遅延がどの処理の詰まりや失敗から起きているかを、感覚や手動ログ追いだけで特定する必要があり、原因究明と改善確認に時間がかかっている。

Slice 1 で構築した開発専用 LGTMP + Alloy 監視基盤（`docs/observability-lgtmp.md` 単一正本契約）に対し、本 Slice 2 では **Shitateya 本体（デスクトップ GUI / ヘッドレス CLI・MCP / WebView 連携口）に環境変数による完全 opt-in 計装と継続 CPU プロファイリングを組み込む**。

通常起動時（環境変数未設定時）にはスレッド・タイマー・ソケット・シグナルハンドラを一切起動せず、監視基盤が未起動でもエラー・待機遅延・負荷増加をゼロに保つ。

## 2. 事前ボーイスカウト確認

- 判定：**不要（局所分離で完結）**
- 根拠：既存の機能コード（`features/*/domain/`, `features/*/application/`）や進行中 PR が触る大型ファイル（現 `origin/main` に存在する `ProgramMonitor.tsx` / `render/adapters/mod.rs` / `ExportModal.tsx`、および PR #991 側で追加予定の `native_audio.rs` / `media_http_server.rs`）の責務や境界は変更せず、`git diff --name-only origin/main...HEAD` でこれら 5 ファイルが非接触であることを検証する。計装の中核は新設の `crates/shitateya-core/src/shared/observability.rs` と `src-tauri/src/observability.rs` へ閉じ、既存ファイルには最小限の 1〜数行フックのみを配置する（安全なフック先：`main.rs`, `lib.rs`, `app/mod.rs`, `app/preview_cache_bridge.rs`, `commands/agent_bridge.rs`, `contracts/agent_bridge.rs`, `media_binaries.rs` / `ffmpeg_exporter.rs`, `frame_renderer.rs`, `audio_decoder.rs`, `export_finishing.rs`, `preview_cache_renderer.rs` 等）。なお既存の `preview_cache_renderer.rs::measure_current_process_rss_mb()` は macOS で `ps` サブプロセスを起動するため、低負荷な定期計測には流用せず `observability.rs` 側で OS API / `/proc` を直接読む（既存関数自体の改修は本 PR スコープ外）。

## 3. 契約の前提（`docs/observability-lgtmp.md` 完全一致）

| 項目 | 契約 |
| :--- | :--- |
| 有効化環境変数 | `SHITATEYA_OTEL_ENDPOINT`（例：`http://127.0.0.1:4318`、末尾 `/` は正規化して二重スラッシュ `//v1/...` を防ぐ）、`SHITATEYA_PYROSCOPE_URL`（例：`http://127.0.0.1:4040`、同様に末尾 `/` を正規化） |
| 外部許可環境変数 | `SHITATEYA_OBS_ALLOW_REMOTE=1`（完全一致 `"1"` のみ有効。`"true"`・`" 1 "`・`"0"` はすべて無効扱い） |
| 許可スキーム・ホスト | 既定は `http://` かつ `127.0.0.1` / `localhost` / `::1` のみ。`0.0.0.0`、`[::]`、`[::ffff:169.254.169.254]`、`127.1`、`localhost.evil.com`、`127.0.0.1@evil.com`、`https://`、`file://`、userinfo 付き、CRLF・単独 `\r`/`\n`/`\0` 含有、不正ポート（`0` 等）、DNS 解決先が非ループバックの URL はすべて拒否して無効状態を維持（リダイレクト追従は無効・解決済み `SocketAddr` へピン留め接続し TOCTOU を排除）。 |
| リソース属性 | `service.name` = `shitateya-desktop`（GUI）/ `shitateya-cli`（CLI・MCP）、`deployment.environment` = `development`。`service.namespace` は付与しない（Alloy の `job` ラベルにプレフィックスが付いて `$service` と不一致になることを防ぐ）。 |
| 全 10 メトリクス | `shitateya_process_cpu_ratio` (Gauge), `shitateya_process_memory_rss_bytes` (Gauge), `shitateya_frame_render_duration_ms` (Histogram), `shitateya_audio_chunk_latency_ms` (Histogram), `shitateya_audio_underruns_total` (Counter), `shitateya_ipc_duration_ms` (Histogram), `shitateya_cache_requests_total` (Counter, `result="hit"\|"miss"`), `shitateya_ffmpeg_active_processes` (Gauge), `shitateya_errors_total` (Counter), `shitateya_warnings_total` (Counter) |
| OTLP/HTTP JSON 形式 | `Content-Type: application/json`。全 10 メトリクスで `unit: ""`（Alloy の単位サフィックス自動付与によるリネーム防止）。uint64/fixed64 フィールド（`startTimeUnixNano`, `timeUnixNano`, `asInt`, Histogram の `count` / `bucketCounts[]`）は JSON **文字列**。Counter 4 種は `isMonotonic: true`・`aggregationTemporality: 2`（Cumulative）、Histogram 3 種は `aggregationTemporality: 2` かつ `explicitBounds` は厳密単調増加で `explicitBounds.len() == bucketCounts.len() - 1`。 |
| Mimir / Alloy ラベル整合 | OTLP 変換後の Prometheus メトリクス名が `shitateya-studio-performance.json` の全クエリ（`*_bucket`, `*_total`, Gauge 原名）と完全一致し、`job` / `service_name` が `$service` 変数と一致すること |
| ログ・トレース相関 | `/v1/traces` と `/v1/logs` は非オールゼロの小文字 hex で W3C 32 桁 `trace_id`・16 桁 `span_id` を共有し、ログはトップレベル `logRecord.traceId` / `spanId` と構造化属性（`trace_id`, `span_id`, `component`, `event`, `level`）の両方へ格納する。エラー／警告ログ本文にはパネル 11 のフィルタ `(?i)(error|warn|fail|panic|underrun)` に一致する語を含める。 |
| 継続 CPU プロファイル | `SHITATEYA_PYROSCOPE_URL` 設定時のみ Unix（Linux / macOS）で MIT/Apache-2.0/BSD 依存（C++・`protoc` 不要）のサンプラを起動し、`POST {url}/ingest` へ `name=<service_name>.cpu{service_name="<service_name>",deployment_environment="development"}`（または Pyroscope 1.19.x が `process_cpu:cpu:nanoseconds:cpu:nanoseconds` として格納する形式：`spyName`・`units=nanoseconds`・`aggregationType=sum`・`sampleRate`・`from`・`until`・`format=folded`、または同等の pprof 形式）で定期送信する。未設定時はシグナルハンドラもスレッドも起動しない。 |
| クロスプラットフォーム・ライセンス | 追加依存がある場合、`cargo metadata --format-version 1 --locked` で GPL/AGPL-only 依存が 0 件であること。Ubuntu amd64 / Ubuntu arm64 / macOS arm64 で `protoc` や未導入 C ライブラリなしでビルドできること。 |

## 4. 利用者シナリオ

### シナリオ A：通常起動（opt-in 未設定・空文字・空白・部分 opt-in）時のゼロオーバーヘッド保証

- **状況**：開発者または一般利用者が `SHITATEYA_OTEL_ENDPOINT` と `SHITATEYA_PYROSCOPE_URL` を未設定、空文字 `""`、または空白のみ（`"   "`, `"\t\n"`）のまま Shitateya のデスクトップアプリまたは CLI を起動する（あるいは `init_from_env()` 未呼出状態）。
- **操作**：独立サブプロセスで初期化処理を実行し、フレーム描画・音声チャンク生成・プレビューキャッシュ確認・フロントエンドテレメトリ通知 IPC（不正入力を含む）・FFmpeg ガード通過を行う。さらに片方だけ設定した部分 opt-in（OTLP のみ／Pyroscope のみ）も確認する。
- **期待結果**：
  1. `init_from_env()` 未呼出時および両方無効時、`is_enabled()` は `false` のままであり、`AtomicBool(false)` の高速ショートサーキットで即返却される。
  2. 独立サブプロセス観測で、バックグラウンド送信スレッド・CPU/RSS 計測スレッド・Pyroscope サンプラスレッドが **0 本** 起動される。
  3. 監視基盤へのソケット接続試みが **0 回** であり、エラーログ・標準エラー出力への警告・待機遅延が発生しない。
  4. `record_client_telemetry_event` IPC は無効時なら不正入力であっても検証や送信を行わず即座に正常終了（no-op）する。
  5. 部分 opt-in 時は設定したシグナルのみ起動し、OTLP のみのときに Pyroscope スレッド・シグナルハンドラは 0 本、Pyroscope のみのときに OTLP / CPU / RSS スレッドは 0 本である。

### シナリオ B：不正・リモート URL の拒否（SSRF 防止・非ブロッキング・耐障害）

- **状況**：誤設定または悪意ある環境変数として `http://example.com:4318`、`http://169.254.169.254:4318`、`http://0.0.0.0:4318`、`http://[::]:4318`、`http://[::ffff:169.254.169.254]:4318`、`http://127.1:4318`、`http://localhost.evil.com:4318`、`http://127.0.0.1@evil.com:4318`、`https://127.0.0.1:4318`、`file:///etc/passwd`、`http://user:pass@127.0.0.1:4318`、`http://127.0.0.1:4318\r\nX-Inject: 1`、単独 `\r`/`\n`/`\0` 含有、`http://127.0.0.1:0` 等が渡される。
- **操作**：`SHITATEYA_OBS_ALLOW_REMOTE` 未設定、および `"true"` / `" 1 "` / `"0"` 設定で初期化する。続いて `SHITATEYA_OBS_ALLOW_REMOTE=1` 完全一致での外部 `http://` 許可と、リダイレクト応答（302）・接続拒否・応答遅延サーバ・有界キュー飽和を発生させる。
- **期待結果**：
  1. 既定モードおよび非 `"1"` 値では、すべての不正・非ループバック URL が拒否され、対象シグナルの送信スレッドや接続は開始されない。
  2. `SHITATEYA_OBS_ALLOW_REMOTE=1` 完全一致時のみ、正しい `http://` 外部ホストが許可される（`https://`・`file://`・userinfo・CRLF/NUL・不正ポートは引き続き拒否）。
  3. 3xx リダイレクト応答は追従しない（追加リクエスト 0 回）。`localhost` 等は解決済み `SocketAddr` がループバックであることを検証したうえでその IP へ直接接続（ピン留め）し、DNS リバインディング TOCTOU を排除する。
  4. 送信先停止・応答遅延時はタイムアウトで切断し、有界キュー溢れ時はアプリスレッドをブロックせず破棄し、指数バックオフ（上限あり）によりアプリ本体の停止・ハング・ログ爆発を起こさない。

### シナリオ C：OTLP メトリクス・トレース・構造化ログの契約一致送信と境界検証

- **状況**：開発者が `SHITATEYA_OTEL_ENDPOINT`（末尾 `/` 付きパターンも含む）にローカル受信先（自動テストではループバック mock HTTP サーバー、実機確認では Alloy OTLP HTTP 受付ポート）を設定して Shitateya を起動する。
- **操作**：
  1. 待機状態と軽い CPU 負荷の双方でプロセス CPU / RSS 計測を採取させる。
  2. フレーム描画・音声チャンク生成・音声アンダーラン報告・IPC 実行・キャッシュ hit/miss・FFmpeg サブプロセス起動〜正常終了およびネスト/並行ガード（`0→1→2→1→0`）＋`catch_unwind` パニック離脱・エラー/警告記録を実行する。なお FFmpeg 実起動箇所では `media_command` 等だけでなく直接 `Command::new(&ffmpeg.path)` を使う経路（`timeline/adapters/ffmpeg_exporter.rs` の直接起動箇所を含む）にも RAII ガードを適用する。
  3. WebView 連携口 `record_client_telemetry_event` 経由で正当イベント（再生エラー・フレーム落ち・音声エラー・遅延値）および不正入力（長さ超過・制御文字/CRLF・負数/`NaN`/`Infinity` の `duration_ms`・任意の高カーディナリティ文字列）を渡す。
  4. 実バイナリの CLI / MCP（`std::process::exit` を通る短命プロセス）を計測有効で実行し、送信先稼働時と送信先停止時の終了挙動を確認する。
- **期待結果**：
  1. `/v1/metrics`・`/v1/traces`・`/v1/logs` が二重スラッシュなし・`Content-Type: application/json` で届き、リソース属性 `service.name`（GUI=`shitateya-desktop`、CLI/MCP=`shitateya-cli`）と `deployment.environment=development` が設定され、`service.namespace` は未設定である。
  2. **全 10 メトリクス名**（`unit: ""`）が含まれ、Counter 4 種は `isMonotonic: true`・`aggregationTemporality: 2`、Histogram 3 種は `aggregationTemporality: 2`・`explicitBounds` 厳密単調増加・`explicitBounds.len() == bucketCounts.len() - 1`・`count` と `bucketCounts[]` が JSON 文字列である。
  3. `shitateya_process_cpu_ratio` が `0.0..=(コア数)` スケールかつ CPU 負荷時に非ゼロ増加し、`shitateya_process_memory_rss_bytes` が `> 0` の実測バイト数として報告される。
  4. `shitateya_ffmpeg_active_processes` は並行/ネストおよびパニック離脱後も確実に `0` へ戻り、`shitateya_cache_requests_total` が `result="hit"` と `result="miss"` に分離集計される。
  5. `/v1/traces` に非オールゼロ小文字 32 桁 hex `traceId`・16 桁 hex `spanId`・文字列 `startTimeUnixNano` / `timeUnixNano` を持つ実スパンが届く。
  6. `/v1/logs` に同じ `trace_id` / `span_id` がトップレベル `logRecord.traceId`/`spanId` と構造化属性（`trace_id`, `span_id`, `component`, `event`, `level`）の両方に格納され、エラー/警告ログ本文がパネル 11 正規表現 `(?i)(error|warn|fail|panic|underrun)` に一致する。
  7. `record_client_telemetry_event` は不正入力・制御文字・非有限/負値 `duration_ms` を拒否し、任意文字列をメトリクスラベルへ混入させず（高カーディナリティ爆発防止）、正常イベントのみを安全に記録する。
  8. CLI/MCP の短命終了時は期限付き `flush` / `shutdown` により `service.name=shitateya-cli` の実データが欠落せず届き、送信先停止時にもタイムアウト内でハングせず終了する。

### シナリオ D：Pyroscope 継続 CPU プロファイリング送信と障害耐性

- **状況**：開発者が `SHITATEYA_PYROSCOPE_URL` にローカル受信先を設定し、計算処理（CPU 負荷）を含む動作を実行する。
- **操作**：プロファイリング周期をまたいで稼働させ、その後送信先を一時停止（接続拒否）させる。
- **期待結果**：
  1. `POST {url}/ingest` へ、`name` セレクタ（`service_name="<svc>"` ラベル付き）・`from`・`until`・`format=folded`・`units=nanoseconds`・`aggregationType=sum`・`spyName=rust`・`sampleRate`（または Pyroscope `process_cpu:cpu:nanoseconds:cpu:nanoseconds` 互換形式）と空でない folded スタックフレームグラフペイロードが送信される。
  2. `SHITATEYA_PYROSCOPE_URL` 未設定時はシグナルハンドラもサンプラスレッドも一切起動しない。
  3. 送信先が停止・接続拒否・応答遅延しても、タイムアウト付きノンブロッキングでアプリ処理を妨げず、バックオフして継続動作し、停止時にサンプラが安全に破棄される。

### シナリオ E：実 Grafana LGTMP スタックでの E2E 目視確認と完全清掃

- **状況**：本 Mac 上で別監視スタックとポート非衝突の代替ポート（例：`SHITATEYA_OBS_GRAFANA_PORT=13000`, `SHITATEYA_OBS_OTLP_HTTP_PORT=14318` 等）で LGTMP + Alloy を起動する。
- **操作**：実際の Shitateya バイナリを `SHITATEYA_OTEL_ENDPOINT=http://127.0.0.1:14318` 付きで実行し、待機＋フレーム描画＋音声レンダリング＋エラー発生を行わせ（`rate()` / `increase()` パネルが算出できるよう `[1m]` 内に **2 回以上 flush** させる）、Mimir `__name__`・Tempo・Loki・実 Chrome の `Shitateya Studio Performance & Playback` ダッシュボードを確認・撮影する。
- **期待結果**：
  1. Mimir の `/api/v1/label/__name__/values` に全 10 契約メトリクス名（`*_bucket` / `*_total` / Gauge 原名、単位リネームなし）が存在し、ダッシュボード上に `No data` ではなく実値表示される。
  2. Tempo に Shitateya の実トレーススパン、Loki に同一 `trace_id` の構造化ログが確認でき、パネル 11 の正規表現フィルタでエラー/警告ログが表示される。
  3. 実 Pyroscope コンテナで `process_cpu:cpu:nanoseconds:cpu:nanoseconds` としてパネル 12 にフレームグラフが表示されることを確認する（Pyroscope コンテナがローカルに未取得で起動不可の場合は、自動テストでの mock 送信検証結果と未確認範囲を PR 本文に明記し `Refs #989` とする）。
  4. 確認画像を赤枠・吹き出し注釈付きで PR 本文に添付し、完了後に `just obs-reset` を実行して一時コンテナ・ボリュームが 0 件であることを確認する。

## 5. 成功に見えてしまう偽グリーン（注意点）

- **単位サフィックスのズレ**：OTLP メトリクスに `unit: "ms"` 等を付けると Alloy の `otelcol.exporter.prometheus` が既定で `_milliseconds` 等へリネームし、ダッシュボードの `shitateya_frame_render_duration_ms_bucket` が空になる。全 10 メトリクスで `unit: ""` とし、実 Alloy → Mimir の `__name__` 一覧で全名一致を検証する。
- **Pyroscope の `profileTypeId` 不一致**：`format=folded` で `units` や `name` セレクタを誤るとモックは 200 OK でも実 Grafana パネル 12（`process_cpu:cpu:nanoseconds:cpu:nanoseconds`）が `No data` になる。
- **`service.namespace` 混入**：付与すると Alloy の `job` ラベルにプレフィックスが付き `$service` 変数と一致しない。
- **`rate()` の 1 サンプル不足**：単発 flush だけでは `[1m]` の `rate()`/`increase()` パネルが `No data` になるため、実機検証では 2 回以上 flush する。
- **Loki 本文フィルタ漏れ**：`level` 属性のみ `error` で本文に `error|warn|fail|panic|underrun` がないとパネル 11 に表示されない。
- **CLI の短命終了による取りこぼし**：`std::process::exit(code)` 前に flush しなければメトリクス・トレース・ログが送信前に破棄される。
- **未設定時の誤初期化**：`SHITATEYA_OTEL_ENDPOINT=""` や空白のみの環境変数を「有効」と誤判定してスレッドを立てない。
- **FFmpeg ゲージのリーク**：エラー早期リターンやパニック時に `-1` されず値が張り付かないよう、必ず RAII `Drop` ガードを使う。
- **モックだけ通って実 Alloy で弾かれる JSON 型ミス**：OTLP JSON の `timeUnixNano` / `startTimeUnixNano` / `asInt` / Histogram の `count`・`bucketCounts[]` を uint64 互換の **文字列** で出すこと、Cumulative（`aggregationTemporality: 2`）で送ること。
- **`localhost` DNS リバインディング**：既定モードでは解決済み `SocketAddr` の IP 自体がループバックであることを検証し、そのアドレスへ直接接続する。
