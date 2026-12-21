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

## インストール（Ubuntu 24.04 & 26.04 APT）

```bash
curl -fsSL https://shitateya-dev.github.io/shitateya/install.sh | bash
```

導入後は `sudo apt update && sudo apt upgrade` で最新のリリース版（`v0.0.1`〜）へ継続的に更新できます。

## 開発の始め方

```bash
pnpm install
just check
just dev
```

開発ルール・クリーンアーキテクチャ境界・ブランチ運用は [CONTRIBUTING.md](CONTRIBUTING.md) および [docs/system/](docs/system/) を参照してください。
