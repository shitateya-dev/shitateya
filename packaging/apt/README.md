# Shitateya APT Repository

Ubuntu 24.04 (Noble) / Ubuntu 26.04 (Resolute) / Debian 系 Linux 向けの `shitateya` 公式 APT パッケージ配信手順です（対応アーキテクチャ: `amd64`, `arm64`）。

## クイックインストール（ワンライナー）

```bash
curl -fsSL https://shitateya-dev.github.io/shitateya/install.sh | bash
```

- 署名鍵 `shitateya-archive-keyring.gpg` が公開されている場合は自動的に `/usr/share/keyrings/shitateya-archive-keyring.gpg` へ導入し、`/etc/apt/sources.list.d/shitateya.sources`（DEB822 形式・`Signed-By` 指定）を設定します。
- 未署名リポジトリの場合は警告を出した上で `Trusted: yes` を設定します（署名必須にする場合は `--require-signed` を指定してください）。

### オプション例

```bash
# APT リポジトリ設定のみ実施（パッケージ未インストール）
curl -fsSL https://shitateya-dev.github.io/shitateya/install.sh | bash -s -- --repo-only

# 独自ミラー / 検証用 URL を指定
SHITATEYA_APT_URL="https://example.invalid/apt" bash install.sh

# アンインストール（パッケージ・sources・keyring を削除）
curl -fsSL https://shitateya-dev.github.io/shitateya/install.sh | bash -s -- --uninstall
```

## 手動セットアップ（GPG 署名あり・DEB822 `.sources` 形式）

```bash
sudo install -d -m 0755 /usr/share/keyrings
curl -fsSL https://shitateya-dev.github.io/shitateya/shitateya-archive-keyring.gpg \
  | sudo tee /usr/share/keyrings/shitateya-archive-keyring.gpg >/dev/null

sudo tee /etc/apt/sources.list.d/shitateya.sources >/dev/null <<EOF
Types: deb
URIs: https://shitateya-dev.github.io/shitateya
Suites: stable
Components: main
Architectures: $(dpkg --print-architecture)
Signed-By: /usr/share/keyrings/shitateya-archive-keyring.gpg
EOF

sudo apt-get update
sudo apt-get install -y shitateya
```

## メンテナ向け: リポジトリ生成と Docker 検証

```bash
# ローカル APT リポジトリ生成
./packaging/apt/build-apt-repo.sh --input-dir dist-deb --output-dir apt-repo --clean

# ubuntu:24.04 & ubuntu:26.04 コンテナでの実 .deb ビルド + APT 導入 + shitateya --version 検証
./packaging/apt/verify-apt-install-docker.sh
```
