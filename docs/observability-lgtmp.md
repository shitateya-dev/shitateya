# 開発環境 Grafana LGTMP + Alloy 監視・プロファイリング基盤

Shitateya の開発時に、待機中 CPU/メモリ消費・フレーム描画遅延・音声チャンク遅延/アンダーラン・FFmpeg 同時実行数・Tauri IPC 応答時間・失敗ログ・CPU フレームグラフを 1 画面で調査するための **開発専用** 分割スタックです。

> **注意（開発専用・外部非公開）**
> 本スタックは開発マシンのループバック（`127.0.0.1`）のみにバインドし、Grafana の匿名 Admin もこの閉じた環境でのみ有効化しています。本番・配布物（`packaging/` やリリースワークフロー）へは一切含めません。

## 構成（6 分割サービス）

オールインワン単体イメージではなく、本番構成へ近づけるため 6 つの独立サービスで構成しています（Compose プロジェクト名: `shitateya-observability`）。

| サービス | イメージ | ホスト公開（`127.0.0.1` 限定） | 役割 | メモリ上限 / 保持期間 |
| :--- | :--- | :--- | :--- | :--- |
| `alloy` | `grafana/alloy:v1.8.2` | `4317` (OTLP gRPC), `4318` (OTLP HTTP), `12345` (UI) | OTLP 受信・振り分け | 512 MiB |
| `mimir` | `grafana/mimir:2.15.2` | なし（内部専用） | メトリクス保存（Prometheus 互換） | 1024 MiB / 7 日 |
| `loki` | `grafana/loki:3.4.2` | なし（内部専用） | 構造化ログ保存（OTLP 原生受信） | 768 MiB / 7 日 |
| `tempo` | `grafana/tempo:2.7.2` | なし（内部専用） | 分散トレース保存（local ブロック） | 768 MiB / 7 日 |
| `pyroscope` | `grafana/pyroscope:1.19.3` | `4040` (UI / Ingest) | 継続 CPU プロファイリング | 768 MiB / 7 日 |
| `grafana` | `grafana/grafana:13.3.1` | `3000` (UI) | 可視化・相互リンク統合画面 | 512 MiB |

## 起動・停止・初期化コマンド

```bash
# 起動＋全 6 サービスの実 readiness 待機＋URL 一覧表示
just obs-up

# 稼働状態と全 6 サービスの実 readiness 確認（1 つでも異常なら非ゼロ終了）
just obs-status

# 停止（名前付きボリュームと計測データは保持）
just obs-down

# 停止＋当該プロジェクトのボリューム完全削除（検証後の片付け）
just obs-reset

# Docker 不要の設定整合性チェック（CI `just check` でも自動実行）
just check-observability
```

### 別監視スタックと同居する際のポート切り替え

既定ポート（`3000` / `4040` / `4317` / `4318` / `12345`）が他プロセスに占有されている場合は、`127.0.0.1` ループバック限定バインドを維持したまま環境変数でホストポートのみ変更できます。

```bash
SHITATEYA_OBS_GRAFANA_PORT=13000 \
SHITATEYA_OBS_PYROSCOPE_PORT=14040 \
SHITATEYA_OBS_OTLP_GRPC_PORT=14317 \
SHITATEYA_OBS_OTLP_HTTP_PORT=14318 \
SHITATEYA_OBS_ALLOY_UI_PORT=12345 \
just obs-up
```

起動後の主なアクセス先（既定ポート時）:
- **Grafana UI（ログイン不要・匿名 Admin）**: `http://127.0.0.1:3000`
- **専用ダッシュボード**: `http://127.0.0.1:3000/d/shitateya-studio-perf`（`Shitateya Studio Performance & Playback`）
- **データソース接続確認**: `http://127.0.0.1:3000/connections/datasources`
- **Pyroscope UI**: `http://127.0.0.1:4040`
- **Alloy UI**: `http://127.0.0.1:12345`

## 自動プロビジョニングと相互リンク

Grafana 起動時に以下 4 つのデータソースが自動登録されます（既定は `mimir` のみ）。

- `mimir`（Prometheus 互換、`isDefault: true`）
- `loki`（`derivedFields` で structured metadata の `trace_id` およびログ本文の `trace_id` から Tempo へ遷移）
- `tempo`（`tracesToLogsV2` → `loki`、`tracesToProfiles` → `pyroscope`、`tracesToMetrics` → `mimir`）
- `pyroscope`（`grafana-pyroscope-datasource`）

## Slice 2 アプリ計装契約（単一正本）

Shitateya 本体（Slice 2）は **完全 opt-in** とし、以下の環境変数が未設定ならスレッド・通信・計測負荷を一切発生させません。

| 環境変数 | 例（開発環境） | 用途 |
| :--- | :--- | :--- |
| `SHITATEYA_OTEL_ENDPOINT` | `http://127.0.0.1:4318` | OTLP HTTP 送信先（トレース・メトリクス・構造化ログを Alloy 経由で送信） |
| `SHITATEYA_PYROSCOPE_URL` | `http://127.0.0.1:4040` | Pyroscope 継続 CPU プロファイリング送信先（Alloy 経由ではなく直接送信） |

### リソース属性・サービス名
- `service.name`: `shitateya-desktop` または `shitateya-cli`（Alloy の Prometheus 変換後は `job` ラベル、Loki / Pyroscope では `service_name` ラベル）
- `deployment.environment`: `development`

### メトリクス契約（Mimir / Prometheus 形式）
| メトリクス名 | 種別 | 単位 | 主な用途 |
| :--- | :--- | :--- | :--- |
| `shitateya_process_cpu_ratio` | Gauge | 比率 (`0.0..1.0`×コア数) | アイドル・稼働時 CPU 使用率 |
| `shitateya_process_memory_rss_bytes` | Gauge | bytes | プロセス常駐メモリ（RSS） |
| `shitateya_frame_render_duration_ms` | Histogram | ms | プレビューフレーム描画時間（p50 / p95 / p99） |
| `shitateya_audio_chunk_latency_ms` | Histogram | ms | 音声チャンク生成・再生遅延（p95） |
| `shitateya_audio_underruns_total` | Counter | 回 | 音声アンダーラン発生回数 |
| `shitateya_ipc_duration_ms` | Histogram | ms | Tauri IPC 応答時間（p50 / p95） |
| `shitateya_cache_requests_total` | Counter | 回（ラベル `result="hit"\|"miss"`） | プレビューキャッシュヒット率 |
| `shitateya_ffmpeg_active_processes` | Gauge | 本 | 起動中 FFmpeg サブプロセス同時実行数 |
| `shitateya_errors_total` | Counter | 件 | エラー・失敗件数 |
| `shitateya_warnings_total` | Counter | 件 | 警告件数 |

### ログ・トレース・プロファイル契約
- **ログ（Loki）**: 構造化属性として `trace_id`（32 桁 hex）・`span_id`・`component`・`event`・`level` を送信する。Loki は `trace_id` を structured metadata として保存し、Grafana の `derivedFields` から Tempo へ直接遷移できる。
- **トレース（Tempo）**: `service.name` と `service_name` / `job` の相互マッピングにより、`tracesToLogsV2` / `tracesToProfiles` / `tracesToMetrics` へ連携する。
- **プロファイル（Pyroscope）**: `service_name` を `service.name` と一致させ、CPU プロファイル種別は `process_cpu:cpu:nanoseconds:cpu:nanoseconds` を使用する。

## CI 検証の境界

- Docker が存在しない CI 環境では、`just check` 経由で `scripts/check-observability-stack.py`（Python 標準ライブラリのみ）を実行し、6 サービス分割・イメージタグ固定・`127.0.0.1` 5 ポート限定バインド（環境変数オーバーライド式を含む）・ダミーヘルスチェック排除・4 データソースと相互リンク UID/type 整合・ダッシュボード全パネル参照一致・Loki `allValue` 非互換（`.*`）排除を検証します。
- Alloy 設定の意味解析・コンテナ内バイナリ有無・実データ送受信と相関・ボリューム永続化は、Docker 環境で `just obs-up` / `just obs-status` を用いて確認します。

## トラブルシュート

- **ポートが既に使用中と言われる**: `lsof -i :3000 -i :4040 -i :4317 -i :4318 -i :12345` で占有プロセスを確認してください。既存の `just obs-up` の残骸なら `just obs-down`、別ツールが占有中なら上記 `SHITATEYA_OBS_*_PORT` 環境変数で回避します。
- **一部サービスが `ready` にならない**: `docker compose -f ops/observability/docker-compose.yml logs --tail=100 <サービス名>` で起動エラーやディスク権限を確認してください。
- **検証後に Mac のメモリ/ディスク負荷を完全に消したい**: `just obs-reset` を実行し、`docker compose -f ops/observability/docker-compose.yml ps -a` が空になることを確認してください。
