# コントリビューションガイド

Shitateya の開発ルールとアーキテクチャ原則をまとめます。人間も AI エージェントも同じ正本・同じ基準で開発します。

## アーキテクチャ原則（厳守）

1. **VSA（機能単位の縦割り）＋ DDD ＋ クリーンアーキテクチャ 3 層統一**
   - 技術種別（`models/`, `services/`, `utils/`）で横に割らず、業務機能の単位で縦に切ります（例：`document/`, `render/`, `timeline/`, `media_io/`, `agent_bridge/`）。
   - すべての機能の内側は、次の **同じ 3 層** に揃えます。依存の組み立ては **`app/`（Composition Root）1 箇所** に閉じます。
     - `domain/` — 業務の型・不変条件・純粋な計算・状態遷移（外部ライブラリ・I/O・Tauri・FFmpeg・UI へ依存禁止）
     - `application/` — 抽象契約（`ports.rs`）、人間が業務手順を一望できる入口（`flows/`）、複数 Port を跨ぐ非公開下位手続き（`_steps/`、ゴミ箱名 `helpers`/`utils`/`common` 禁止）
     - `adapters/` — 永続化（JSON/PSD）、レンダリング実装、FFmpeg 動画入出力、MCP/CLI、ファイル監視などの外部接続
   - 依存境界の違反（`domain/` から `adapters/` や Tauri への参照、他 feature 内部への直接参照など）は自動検査でブロックし、`just check` で毎回検証します。
2. **業務が読める `application/flows/` とちょうどいいメソッド粒度**
   - 各業務の入口（ゲート）は SLAP / Stepdown Rule に従い、業務のステップが上から下へ箇条書きのように読める構成にします。
   - **1〜2 行の浅いメソッド（Shallow Methods）や引数を横流しするだけの素通しメソッドは禁止**します。人間が業務の「1 つの括り」として把握できる粒度（ステップダウンは 2〜3 段）で止めます。
   - 下位詳細の逃がし先は **`domain/`（最優先） → `adapters/` → `application/_steps/`** の順で決めます。
3. **IPC 契約正本とバイナリ分離**
   - Rust と TypeScript のメタデータ／コマンド契約は `src-tauri/src/contracts/` を唯一の正本とし、`just gen-types` で `src/generated/bindings.ts` を自動生成します（生成ファイルの手編集禁止）。
   - ピクセル画像・フレーム映像は JSON IPC に載せず、生バイナリ転送（カスタムプロトコル / バイナリ応答）へ分離します。

## ブランチ戦略と保護ルール

- **GitHub Flow** を採用します（本流は `main` の 1 本）。
- `main` の削除・強制プッシュは Ruleset で禁止されています。すべての変更は Pull Request 経由で行います。
- 許可されるブランチ命名パターン（Ruleset で強制）：
  - `issue-<番号>-<YYYYMMDD>-<説明>`（既定）
  - `feat/*` / `fix/*` / `docs/*` / `chore/*` / `swarm/*`
- マージ方式は通常マージまたはスカッシュマージを使用し、Rebase and merge は使用しません。マージ済みブランチは自動削除されます。

## ワークツリー運用

作業ブランチはリポジトリ本体の親ディレクトリ配下に `git worktree` で作成します（リポジトリ直下に `.worktree/` は作りません）。

```bash
git worktree add -b issue-<番号>-<YYYYMMDD>-<説明> ../worktrees/shitateya/<ブランチ名> main
```

## 統一コマンド（`just`）

手動実行・`lefthook`・GitHub Actions のすべてで同じ `just` レシピを使用します。

| コマンド | 用途 |
| :--- | :--- |
| `just dev` | Tauri デスクトップアプリの開発起動 |
| `just gen-types` | Rust IPC 契約から `src/generated/bindings.ts` を再生成 |
| `just arch-check` | クリーンアーキテクチャ依存境界と層構造を機械検査 |
| `just lint` | Biome + `cargo fmt --check` + `cargo clippy -D warnings` |
| `just typecheck` | TypeScript 型検査（`tsc --noEmit`） |
| `just test` | 利用者シナリオテスト一式（Rust / TypeScript） |
| `just check` | 型生成・境界検査・Lint・型検査・テスト・フロントビルドを一括検証 |

## テスト・Issue・PR・`docs/` のルール

- **テストの基本は利用者シナリオのみ**とします（闇雲な単体テスト・自己テストの追加は禁止）。既存シナリオの修正または分岐の追記を基本とします。
- Issue は業務の言葉で困りごとと外部観測のクローズ条件を書き、PR にはアプローチと実装後の確認画像（赤枠・吹き出し付き実画面／実コマンド出力）を添付します。
- コミットメッセージは日本語で 1 コミット＝1 論理変更とし、`--trailer "Github-Issue:#<番号>"` を付けます（`Co-authored-by`・ツール言及禁止）。
- `docs/requirements/`・`docs/system/`・`docs/ui/` には現在像のみを置き、構造変更時は同一 PR で更新します。
