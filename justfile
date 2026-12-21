set shell := ["bash", "-euo", "pipefail", "-c"]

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
check: gen-types arch-check lint typecheck test build-frontend
