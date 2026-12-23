set shell := ["bash", "-euo", "pipefail", "-c"]

OBS_COMPOSE := "ops/observability/docker-compose.yml"

# デフォルト: レシピ一覧
default:
    @just --list

# Tauri デスクトップアプリの開発起動
dev:
    pnpm tauri dev

# Rust の IPC 契約正本から TypeScript バインディングを再生成
gen-types:
    cargo test -p shitateya --lib export_bindings -- --nocapture

# 生成済みバインディングに未コミット差分がないか検証
check-bindings: gen-types
    git diff --exit-code src/generated/bindings.ts

# クリーンアーキテクチャ依存境界と 3 層構造を機械検査
arch-check:
    python3 scripts/arch-check.py

# 開発用 Grafana LGTMP + Alloy 設定の静的整合性を検査（Docker 不要）
check-observability:
    python3 scripts/check-observability-stack.py

# 開発用 Grafana LGTMP + Alloy 監視・プロファイリング基盤を起動し疎通待機
obs-up:
    @command -v docker >/dev/null 2>&1 || { echo "エラー: docker コマンドが見つかりません。" >&2; exit 1; }
    docker compose -f {{OBS_COMPOSE}} up -d
    @echo "各サービスの readiness 応答を待機しています..."
    @just _obs-wait-ready
    @printf '\n=== Shitateya 開発用監視基盤 (127.0.0.1 限定・外部非公開) ===\n'
    @printf '  Grafana UI (匿名 Admin) : http://127.0.0.1:%s\n' "${SHITATEYA_OBS_GRAFANA_PORT:-3000}"
    @printf '  Dashboard               : http://127.0.0.1:%s/d/shitateya-studio-perf\n' "${SHITATEYA_OBS_GRAFANA_PORT:-3000}"
    @printf '  Datasources             : http://127.0.0.1:%s/connections/datasources\n' "${SHITATEYA_OBS_GRAFANA_PORT:-3000}"
    @printf '  Pyroscope UI            : http://127.0.0.1:%s\n' "${SHITATEYA_OBS_PYROSCOPE_PORT:-4040}"
    @printf '  Alloy UI                : http://127.0.0.1:%s\n' "${SHITATEYA_OBS_ALLOY_UI_PORT:-12345}"
    @printf '  OTLP gRPC               : 127.0.0.1:%s\n' "${SHITATEYA_OBS_OTLP_GRPC_PORT:-4317}"
    @printf '  OTLP HTTP               : http://127.0.0.1:%s\n' "${SHITATEYA_OBS_OTLP_HTTP_PORT:-4318}"

# 開発用監視基盤の稼働状態と全 6 サービスの実エンドポイントヘルスを確認
obs-status:
    @command -v docker >/dev/null 2>&1 || { echo "エラー: docker コマンドが見つかりません。" >&2; exit 1; }
    @docker compose -f {{OBS_COMPOSE}} ps
    @failed=0; grafana_running=0; \
    for svc in mimir loki tempo pyroscope alloy grafana; do \
        cid="$(docker compose -f {{OBS_COMPOSE}} ps -q "$svc" || true)"; \
        if [ -z "$cid" ]; then \
            echo "ERROR: $svc is not created/running" >&2; failed=1; continue; \
        fi; \
        state="$(docker inspect -f '{{{{.State.Status}}' "$cid")"; \
        health="$(docker inspect -f '{{{{if .State.Health}}{{{{.State.Health.Status}}{{{{else}}none{{{{end}}' "$cid")"; \
        if [ "$state" != "running" ]; then \
            echo "ERROR: $svc state=$state" >&2; failed=1; \
        elif [ "$health" = "starting" ] || [ "$health" = "unhealthy" ]; then \
            echo "ERROR: $svc health=$health" >&2; failed=1; \
        else \
            echo "OK: $svc state=$state health=$health"; \
            if [ "$svc" = "grafana" ]; then grafana_running=1; fi; \
        fi; \
    done; \
    if [ "$grafana_running" -eq 0 ]; then \
        echo "SKIP: internal readiness probes skipped because grafana container is not ready" >&2; \
        exit 1; \
    fi; \
    probe_internal() { \
        name="$1"; url="$2"; \
        if docker compose -f {{OBS_COMPOSE}} exec -T grafana curl -fsS --max-time 5 "$url" >/dev/null 2>&1; then \
            echo "READY: $name ($url)"; \
        else \
            echo "ERROR: $name readiness failed ($url)" >&2; failed=1; \
        fi; \
    }; \
    probe_internal "mimir" "http://mimir:9009/ready"; \
    probe_internal "loki" "http://loki:3100/ready"; \
    probe_internal "tempo" "http://tempo:3200/ready"; \
    probe_internal "pyroscope" "http://pyroscope:4040/ready"; \
    probe_internal "alloy" "http://alloy:12345/-/ready"; \
    probe_internal "grafana" "http://127.0.0.1:3000/api/health"; \
    if [ "$failed" -ne 0 ]; then exit 1; fi

# 開発用監視基盤を停止（ボリューム・計測データは保持）
obs-down:
    @command -v docker >/dev/null 2>&1 || { echo "エラー: docker コマンドが見つかりません。" >&2; exit 1; }
    docker compose -f {{OBS_COMPOSE}} down

# 開発用監視基盤を停止し、当該プロジェクトのボリュームを完全に初期化
obs-reset:
    @command -v docker >/dev/null 2>&1 || { echo "エラー: docker コマンドが見つかりません。" >&2; exit 1; }
    docker compose -f {{OBS_COMPOSE}} down -v --remove-orphans

_obs-wait-ready:
    @for i in $(seq 1 45); do \
        if just obs-status >/dev/null 2>&1; then \
            exit 0; \
        fi; \
        sleep 2; \
    done; \
    echo "エラー: 90 秒以内に全 6 サービスが readiness 状態になりませんでした。" >&2; \
    just obs-status; \
    exit 1

# フォーマット・静的解析 (軽量・pre-commit 兼用)
lint:
    pnpm lint
    cargo fmt --all -- --check
    cargo clippy --workspace --all-targets -- -D warnings

# TypeScript 型チェック
typecheck:
    pnpm typecheck

# Rust / TypeScript 利用者シナリオテスト一式
test:
    cargo test --workspace
    pnpm test

# フロントエンド本番ビルド確認
build-frontend:
    pnpm build

# 統合検査 (ローカル・pre-push・CI の統一入口)
check: gen-types arch-check check-observability lint typecheck test build-frontend
