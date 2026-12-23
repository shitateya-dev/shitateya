# 利用者シナリオ：Shitateya 本体への Grafana LGTMP 完全 opt-in 計装と実機プロファイリング疎通（Issue #989 / Slice 2）

## 1. 背景と目的（利用者視点）

開発者が Shitateya の動作確認や性能不具合の調査を行う際、アプリを起動しているだけで裏側で CPU やメモリを過剰に消費していないか、プレビュー再生のガタつき・音切れ・無音・書き出し遅延がどの処理の詰まりや失敗から起きているかを、感覚や手動ログ追いだけで特定する必要があり、原因究明と改善確認に時間がかかっている。

Slice 1 で構築した開発専用 LGTMP + Alloy 監視基盤（`docs/observability-lgtmp.md` 単一正本契約）に対し、本 Slice 2 では **Shitateya 本体（デスクトップ GUI / ヘッドレス CLI・MCP / WebView 連携口）に環境変数による完全 opt-in 計装と継続 CPU プロファイリングを組み込む**。

通常起動時（環境変数未設定時）にはスレッド・タイマー・ソケット・シグナルハンドラを一切起動せず、監視基盤が未起動でもエラー・待機遅延・負荷増加をゼロに保つ。

## 2. 事前ボーイスカウト確認

- 判定：**不要（局所分離で完結）**
- 根拠：既存の機能コード（`features/*/domain/`, `features/*/application/`）や進行中 PR が触る大型ファイル（`native_audio.rs`, `media_http_server.rs`, `ProgramMonitor.tsx`, `render/adapters/mod.rs`, `ExportModal.tsx`）の責務や境界は変更しない。計装の中核は新設の `crates/shitateya-core/src/shared/observability.rs` と `src-tauri/src/observability.rs` へ閉じ、既存ファイルには最小限の 1〜数行フックのみを配置する。なお既存の `preview_cache_renderer.rs::measure_current_process_rss_mb()` は macOS で `ps` サブプロセスを起動するため、低負荷な定期計測には流用せず `observability.rs` 側で OS API / `/proc` を直接読む（既存関数自体の改修は本 PR スコープ外）。

## 3. 契約の前提（`docs/observability-lgtmp.md` 完全一致）

| 項目 | 契約 |
| :--- | :--- |
| 有効化環境変数 | `SHITATEYA_OTEL_ENDPOINT`（例：`http://127.0.0.1:4318`）、`SHITATEYA_PYROSCOPE_URL`（例：`http://127.0.0.1:4040`） |
| 外部許可環境変数 | `SHITATEYA_OBS_ALLOW_REMOTE=1`（完全一致のときのみループバック以外の `http://` ホストを許可） |
| 許可スキーム・ホスト | 既定は `http://` かつ `127.0.0.1` / `localhost` / `::1` のみ。`0.0.0.0`、`https://`、`file://`、userinfo 付き、CRLF 含有、不正ポート、DNS 解決先が非ループバック（既定時）の URL はすべて拒否して無効状態を維持（アプリは停止しない）。 |
| リソース属性 | `service.name` = `shitateya-desktop`（GUI）/ `shitateya-cli`（CLI・MCP）、`deployment.environment` = `development` |
| 全 10 メトリクス | `shitateya_process_cpu_ratio` (Gauge), `shitateya_process_memory_rss_bytes` (Gauge), `shitateya_frame_render_duration_ms` (Histogram), `shitateya_audio_chunk_latency_ms` (Histogram), `shitateya_audio_underruns_total` (Counter), `shitateya_ipc_duration_ms` (Histogram), `shitateya_cache_requests_total` (Counter, `result="hit"\|"miss"`), `shitateya_ffmpeg_active_processes` (Gauge), `shitateya_errors_total` (Counter), `shitateya_warnings_total` (Counter) |
| Mimir / Alloy ラベル整合 | OTLP 変換後の Prometheus メトリクス名が `shitateya-studio-performance.json` の全クエリ（`*_bucket`, `*_total`, Gauge 原名）と完全一致し、`job` / `service_name` で `$service` 変数と噛み合うこと |
| ログ・トレース相関 | `/v1/traces` と `/v1/logs` は W3C 32 桁 hex `trace_id`・16 桁 hex `span_id` を共有し、ログ属性 `trace_id`, `span_id`, `component`, `event`, `level` によって Loki の `derivedFields`（`^trace_id$`）から Tempo へ遷移できること |
| 継続 CPU プロファイル | `SHITATEYA_PYROSCOPE_URL` 設定時のみ Unix（Linux / macOS）で MIT/Apache-2.0/BSD 依存（C++・`protoc` 不要）のサンプラを起動し、`POST {url}/ingest?...&format=folded` へ定期送信する。未設定時はシグナルハンドラもスレッドも起動しない。 |
| クロスプラットフォーム・ライセンス | 追加依存がある場合、`cargo metadata --format-version 1 --locked` で GPL/AGPL-only 依存が 0 件であること。Ubuntu amd64 / Ubuntu arm64 / macOS arm64 で `protoc` や未導入 C ライブラリなしでビルドできること。 |

## 4. 利用者シナリオ

### シナリオ A：通常起動（opt-in 未設定）時のゼロオーバーヘッド・無エラー保証

- **状況**：開発者または一般利用者が `SHITATEYA_OTEL_ENDPOINT` と `SHITATEYA_PYROSCOPE_URL` を設定せず（または空文字のまま）Shitateya のデスクトップアプリまたは CLI を起動する。
- **操作**：初期化処理を実行し、フレーム描画・音声チャンク生成・プレビューキャッシュ確認・フロントエンドテレメトリ通知 IPC・FFmpeg ガード通過を行う。
- **期待結果**：
  1. `is_enabled()` は `false` のままであり、`AtomicBool(false)` の高速ショートサーキットで即返却される。
  2. バックグラウンド送信スレッド・CPU/RSS 計測スレッド・Pyroscope サンプラスレッドが **0 本** 起動される。
  3. 監視基盤へのソケット接続試みが **0 回** であり、エラーログ・標準エラー出力への警告・待機遅延が発生しない。
  4. `record_client_telemetry_event` IPC を呼んでも何も保存・送信せず即座に正常終了する。

### シナリオ B：不正・リモート URL の拒否（SSRF 防止・非ブロッキング）

- **状況**：誤設定または悪意ある環境変数として `http://example.com:4318`、`http://169.254.169.254:4318`、`http://0.0.0.0:4318`、`https://127.0.0.1:4318`、`file:///etc/passwd`、`http://user:pass@127.0.0.1:4318`、`http://127.0.0.1:4318\r\nX-Inject: 1`、`http://127.0.0.1:0` 等が渡される。
- **操作**：`SHITATEYA_OBS_ALLOW_REMOTE` 未設定で初期化する。
- **期待結果**：
  1. すべての不正・非ループバック URL が拒否され、対象シグナルの送信スレッドや接続は開始されない。
  2. `SHITATEYA_OBS_ALLOW_REMOTE=1` 明示時のみ、正しい `http://` 外部ホストが許可される（`https://`・`file://`・userinfo・CRLF・不正ポートは引き続き拒否）。
  3. 拒否時・送信先停止時（接続拒否やタイムアウト時）もアプリ本体は絶対にパニック・ブロックせず、指数バックオフと有界キュー破棄により安全に継続動作する。

### シナリオ C：OTLP メトリクス・トレース・構造化ログの契約一致送信

- **状況**：開発者が `SHITATEYA_OTEL_ENDPOINT` にローカル受信先（自動テストではループバック mock HTTP サーバー、実機確認では Alloy OTLP HTTP 受付ポート）を設定して Shitateya を起動する。
- **操作**：
  1. 待機状態（プロセス CPU / RSS 計測の定期採取）を経過させる。
  2. フレーム描画・音声チャンク生成・音声アンダーラン報告・IPC 実行・キャッシュ hit/miss・FFmpeg サブプロセス起動〜正常終了および早期リターン（パニック/エラー経路を含む）・エラー/警告記録を実行する。
  3. WebView 連携口 `record_client_telemetry_event` 経由で再生エラー・フレーム落ち・音声エラー・遅延値を記録する。
- **期待結果**：
  1. `/v1/metrics` に JSON ペイロードが届き、リソース属性 `service.name` / `deployment.environment=development` と **全 10 メトリクス名**（`shitateya-studio-performance.json` のクエリ参照名と完全一致）が含まれる。
  2. `shitateya_process_cpu_ratio` が非負の有限値、`shitateya_process_memory_rss_bytes` が `> 0` の実測バイト数として報告される。
  3. `shitateya_ffmpeg_active_processes` は FFmpeg ガード生存中に `+1` され、通常終了およびスコープ離脱（RAII `Drop`）で確実に `0` へ戻る。
  4. `shitateya_cache_requests_total` が `result="hit"` と `result="miss"` の両属性で分離集計される。
  5. `/v1/traces` に 32 桁 hex `traceId` と 16 桁 hex `spanId`、開始/終了ナノ秒文字列（`startTimeUnixNano` / `timeUnixNano`）を持つ実スパンが送信される。
  6. `/v1/logs` に同じ `trace_id` / `span_id` および `component` / `event` / `level` を structured attributes として持つ JSON ログが送信される。

### シナリオ D：Pyroscope 継続 CPU プロファイリング送信と障害耐性

- **状況**：開発者が `SHITATEYA_PYROSCOPE_URL` にローカル受信先を設定し、計算処理（CPU 負荷）を含む動作を実行する。
- **操作**：プロファイリング周期をまたいで稼働させ、その後送信先を一時停止（接続拒否）させる。
- **期待結果**：
  1. `POST {url}/ingest?...&format=folded...` へ、空でない folded スタックフレームグラフペイロードと `service_name`・`from`・`until`・`sampleRate` パラメータが送信される。
  2. `SHITATEYA_PYROSCOPE_URL` 未設定時はシグナルハンドラもサンプラスレッドも一切起動しない。
  3. 送信先が停止・接続拒否・応答遅延しても、タイムアウト付きノンブロッキングでアプリ処理を妨げず、バックオフして継続動作し、停止時にサンプラが安全に破棄される。

### シナリオ E：実 Grafana LGTMP スタックでの E2E 目視確認と完全清掃

- **状況**：本 Mac 上で別監視スタックとポート非衝突の代替ポート（例：`SHITATEYA_OBS_GRAFANA_PORT=13000`, `SHITATEYA_OBS_OTLP_HTTP_PORT=14318` 等）で LGTMP + Alloy を起動する。
- **操作**：実際の Shitateya バイナリを `SHITATEYA_OTEL_ENDPOINT=http://127.0.0.1:14318` 付きで実行し、待機＋フレーム描画＋音声レンダリング＋エラー発生を行わせ、実 Chrome で Grafana の `Shitateya Studio Performance & Playback` ダッシュボード（および Tempo / Loki の `trace_id` 相関）を確認・撮影する。
- **期待結果**：
  1. Mimir に送信された実測メトリクス（CPU・RSS・フレーム描画時間・音声遅延・キャッシュヒット率・エラー件数等）が `Shitateya Studio Performance & Playback` ダッシュボード上に `No data` ではなく実値表示される。
  2. Tempo に Shitateya の実トレーススパン、Loki に同一 `trace_id` の構造化ログが確認できる。
  3. 確認画像を赤枠・吹き出し注釈付きで PR 本文に添付する（Pyroscope 実コンテナがローカルに未キャッシュまたは取得不能な場合は、自動テストでの mock 送信検証結果と未確認範囲を PR 本文に明記し `Refs #989` とする）。
  4. 確認終了後に `just obs-reset` を実行し、一時コンテナ・ボリュームが 0 件であることを確認する。

## 5. 成功に見えてしまう偽グリーン（注意点）

- **単位サフィックスのズレ**：OTLP メトリクスに `unit: "ms"` 等を付けると Alloy の `otelcol.exporter.prometheus` が既定で `_milliseconds` 等へリネームし、ダッシュボードの `shitateya_frame_render_duration_ms_bucket` が空になる。必ず実 Alloy → Mimir の `__name__` 一覧で全 10 メトリクス名の一致を検証する。
- **CLI の短命終了による取りこぼし**：`std::process::exit(code)` 前に flush しなければメトリクス・トレース・ログが送信前に破棄される。CLI / MCP 終了経路で期限付き `flush` / `shutdown` を通す。
- **未設定時の誤初期化**：`SHITATEYA_OTEL_ENDPOINT=""`（空文字）や空白のみの環境変数を「有効」と誤判定してスレッドを立てない。
- **FFmpeg ゲージのリーク**：エラー早期リターンやパニック時に `-1` されず値が張り付かないよう、必ず RAII `Drop` ガードを使う。
- **モックだけ通って実 Alloy で弾かれる JSON 型ミス**：OTLP JSON の `timeUnixNano` / `startTimeUnixNano` / `asInt` を数値ではなく uint64 互換の **文字列** で出すこと、Cumulatives（`aggregationTemporality: 2`）で送ること。
- **`localhost` DNS リバインディング**：既定モードでは接続先アドレス自体がループバック IP であることを検証する。
