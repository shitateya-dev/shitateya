# Shitateya（仕立て屋）

**AI が仮縫いし、人間がプロの仕立て屋のように仕上げる** — オープンソースのプロ向け **画像編集（合成・写真レタッチ）＋ タイムライン動画編集** 統合デスクトップアプリ & ヘッドレス CLI / MCP エンジン（Rust / Tauri v2 / MIT）。

## コンセプト

1. **AI でも人間でも同じ非破壊プロジェクトを編集できる**
   - すべての画像レイヤー・調整・マスク・タイムライン・トランジション・オーディオトラックを、AI が読み書きできる宣言的プロジェクト形式（JSON シーングラフ＋アセット）で表現します。
   - 普段使っている AI エージェント（Antigravity `agy` / Codex / Claude Code 等）から **MCP / CLI** 経由でプロジェクトを直接構築・編集・レンダリング・目視検証でき、開いている GUI へ即座にライブ反映されます。
2. **王道のプロ向け GUI（静止画 × 動画タイムラインの自然な融合）**
   - AI ツール風の装飾やチャット枠でキャンバスを圧迫せず、ニュートラルグレー基調・左ツールバー・中央ビューポート・右インスペクタ＆レイヤー・下部タイムラインという王道レイアウトで、人間が直感的に仕上げられます。
   - 静止画編集（**Photo / Composite ワークスペース**：レイヤー・マスク・ブレンドモード・PSD 読み込み・色調補正・切り抜き・レタッチ）と動画編集（**Timeline / Edit ワークスペース**：複数ビデオ＆オーディオトラック、写真＋動画のコラージュ／PiP、クロップ・ズーム・パン、トランジション、色調補正、BGM 同期＆ダッキング、字幕／歌詞、MP4 書き出し）を **共通の非破壊エンジン** でシームレスに扱えます。
3. **1 バイナリで GUI もヘッドレス CLI / MCP も完結**
   - Tauri 起動前のサブコマンド分岐により、通常起動はデスクトップアプリ、`shitateya mcp` / `shitateya cli ...` は完全ヘッドレスで同じ Rust エンジンを実行します。

## 技術スタック

- **コアエンジン / デスクトップ**: Rust, Tauri v2, `tauri-specta`, GPU/リニア `f32` 非破壊レンダリング, FFmpeg パイプ連携（動画入出力）
- **フロントエンド**: React 19, TypeScript, Vite, Tailwind CSS v4
- **ローカル自動化**: `just`, `lefthook`, `biome`, `vitest`, `mise.toml`
- **優先対象 OS**: Linux (Ubuntu 24.04 LTS / 26.04 LTS — APT 配布) / macOS

## インストール・更新（Ubuntu 24.04 & 26.04 APT）

### 1 コマンド導入（amd64 / arm64）

```bash
curl -fsSL https://shitateya-dev.github.io/shitateya/install.sh | bash
```

導入後、GUI だけでなくヘッドレス CLI / MCP も同じ `shitateya` バイナリで利用できます。動作確認：

```bash
shitateya --version
shitateya cli info
```

### 最新版への更新

APT リポジトリが `/etc/apt/sources.list.d/shitateya.sources` に自動登録されるため、以降は通常の APT 更新で最新リリースへ継続追従できます。

```bash
sudo apt update && sudo apt upgrade -y
```

### アンインストール／`.deb` 直接導入

- **アンインストール**（パッケージと APT 設定を削除）：
  ```bash
  curl -fsSL https://shitateya-dev.github.io/shitateya/install.sh | bash -s -- --uninstall
  ```
- **`.deb` を直接導入する場合**：[GitHub Releases](https://github.com/shitateya-dev/shitateya/releases) から `shitateya_<version>_amd64.deb`（または `arm64.deb`）を取得し、`sudo apt-get install -y ./shitateya_<version>_amd64.deb` を実行します。

## AI エージェントから使う（MCP / CLI ガイド）

Codex・Antigravity（`agy`）・Claude Code などの AI エージェントから **「Shitateya を使って」** と指示するだけで、写真合成・PSD 読込・9:16 縦動画・コラージュ・音声ダッキング・日本語字幕・プレビュー目視確認・MP4 別版書き出しまで一貫して実行できます。

- **MCP サーバー起動**: `shitateya mcp`（stdio JSON-RPC 2.0・全 147 ツール対応・既定 `compact` モードはメタツール 3 件＋コア 7 件の計 10 ツールで段階的発見、`--tool-exposure full` で 150 ツール、`--toolset <csv>` で分野指定可能）
  - 既定の `search_tools` / `describe_tool` / `call_tool` で 14 分野・147 操作を必要に応じて検索・参照・実行でき（従来の直接 `tools/call` も完全互換）、初回接続時に `get_editing_recipes` で 5 つの標準レシピを構造化 JSON で取得し、`batch_edit`（`dry_run` 事前検証・途中失敗時の自動ロールバック・`response_mode: "compact"` 軽量応答対応）で複数ステップを一括適用し、`preflight_project` で書き出し前の不備点検を行えます。
- **ヘッドレス CLI**: `shitateya cli list-ops` / `describe-op`（0 MCP トークンで操作・スキーマ検索）/ `init` / `inspect` / `apply` / `render-frame` / `export-image`（PNG/JPEG/WebP/AVIF・品質/速度指定）/ `compare-export-candidates`（画質×容量×透過比較）/ `export-video`

**Codex / Antigravity (`agy`) / Claude Code 別の MCP 登録設定（TOML / JSON）や CLI・MCP レシピ集の詳細は [docs/agent-guide.md](docs/agent-guide.md) を参照してください。**

## 開発の始め方

```bash
pnpm install
just check
just dev
```

開発ルール・クリーンアーキテクチャ境界・ブランチ運用は [CONTRIBUTING.md](CONTRIBUTING.md) および [docs/system/](docs/system/) を参照してください。
