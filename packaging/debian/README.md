# Debian Packaging Reference (`packaging/debian/`)

Shitateya の `.deb` パッケージ生成は Tauri v2 バンドラー（`pnpm tauri build --bundles deb`）を正本とし、メタデータと依存関係は `src-tauri/tauri.conf.json` の `bundle.linux.deb` セクションで管理しています。

`packaging/debian/normalize-deb.sh` により `Package: shitateya` への統一、Ubuntu 24.04（Noble）および Ubuntu 26.04（Resolute）の両方で解決できる `t64 | legacy` 依存関係への正規化、ならびに `Shitateya.desktop` / `shitateya.metainfo.xml` の同梱を行います。

## パッケージ仕様サマリ

| 項目 | 値 |
| :--- | :--- |
| Package | `shitateya` |
| Product Name | `Shitateya` |
| Version | `0.0.1` |
| Section | `graphics` |
| Priority | `optional` |
| Binary | `/usr/bin/shitateya` |
| Desktop Entry | `/usr/share/applications/Shitateya.desktop` |
| AppStream Metainfo | `/usr/share/metainfo/shitateya.metainfo.xml` |
| Runtime Depends | `ffmpeg`, `fonts-noto-cjk`（文字レイヤー・字幕の描画）, `libwebkit2gtk-4.1-0`, `libgtk-3-0t64 \| libgtk-3-0`, `libssl3t64 \| libssl3`, `libasound2t64 \| libasound2` |

## Ubuntu 24.04 ビルド依存パッケージ

- `libwebkit2gtk-4.1-dev`
- `libayatana-appindicator3-dev`
- `librsvg2-dev`
- `libgtk-3-dev`
- `libasound2-dev`
- `libssl-dev`
- `patchelf`
- `pkg-config`
- `dpkg-dev`
- `apt-utils`
- `fakeroot`
