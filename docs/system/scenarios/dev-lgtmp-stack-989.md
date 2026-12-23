# 利用者シナリオ: 開発環境 Grafana LGTMP + Alloy 監視・プロファイリング基盤構築（#989 / Slice 1）

## 対象範囲

- 対象: Issue #989 の Slice 1（開発専用の分割 Docker Compose による Alloy / Mimir / Loki / Tempo / Pyroscope / Grafana 基盤、自動プロビジョニング済みデータソース・専用ダッシュボード、`just` 運用レシピ、Docker なし CI 向け整合性検査スクリプト、運用ドキュメント）。
  - Issue #989 コメントの 3 コマンド（`obs-up` / `obs-down` / `obs-status`）に加え、検証後・環境初期化時に不要なコンテナとボリュームを安全に削除できるよう `obs-reset` を妥当な運用拡張として含める。
- 対象外:
  - Slice 2 で扱う Shitateya アプリ本体（Rust / Tauri / WebView）への OTLP・Pyroscope 計装、および本番向けクラスタ構成・クラウド永続化・外部ネットワーク公開。
  - **Issue #989 のクローズ条件 2（実アプリ操作時の計測値・フレームグラフ表示）およびクローズ条件 3（通常起動時のゼロ負荷・未起動耐性）の最終達成確認は Slice 2 で実施する**（本 PR は `Refs #989` とする）。

## 利用者と目的

- **利用者**: Shitateya の開発者（性能劣化・再生ガタつき・待機中 CPU 消費・無音や失敗の原因調査を行う人）。
- **目的**: 手元の開発マシンで 1 コマンドで監視・プロファイリング基盤を立ち上げ、ログイン不要で 4 種類の情報源（メトリクス・ログ・分散トレース・継続 CPU プロファイル）の接続状態・相互リンク・データ疎通・専用ダッシュボードを確認でき、調査後はデータ保持停止または完全初期化で負荷を残さず片付けられること。

## 事前条件

- ローカル検証時: Docker Engine と Docker Compose v2、`just`、`python3` が利用可能であり、`127.0.0.1` の対象ポート（`3000`, `4040`, `4317`, `4318`, `12345`）が他プロセスに占有されていないこと。
- CI 静的検証時: Docker が存在しない環境でも `python3`（**標準ライブラリのみ**）で構成の整合性検査が実行できること。

## 一本道シナリオ

### 1. 1 コマンド起動と全 6 サービスの健全性確認

1. 開発者が `just obs-up` を実行する。
2. 明示的な Compose プロジェクト名の下で、Alloy・Mimir・Loki・Tempo・Pyroscope・Grafana がオールインワン単体イメージ（`grafana/otel-lgtm` 等）ではなく **6 つの独立したサービス**（イメージタグ固定）として起動し、全サービスの実 readiness 疎通待機が完了する。
   - **ダミーヘルスチェック（`exit 0` や常に成功するコマンド）は禁止**する。コンテナイメージ内に HTTP クライアントが存在するサービスはコンテナ内 `healthcheck` で実 readiness エンドポイントを検証し、distroless 等の最小イメージで内部ヘルスチェックが実行できない場合はダミーに逃げず、`just obs-up` / `just obs-status` がホスト側または管理ネットワーク上の実 readiness エンドポイント（Alloy `/-/ready`、Mimir `/ready`、Loki `/ready`、Tempo `/ready`、Pyroscope `/ready`、Grafana `/api/health` 等）を検査する。
3. **期待結果**:
   - コマンドが終了コード 0 で完了し、各画面・受付先の URL 一覧（Grafana / Pyroscope / Alloy UI / OTLP gRPC / OTLP HTTP）が表示される。
   - 続いて `just obs-status` を実行すると、6 サービスすべての稼働・ヘルス状態と各エンドポイントの疎通結果が確認できる。
   - **6 サービスのうち 1 つでも未起動・`starting`・`unhealthy`・readiness 疎通不可の場合は、`just obs-status` が非ゼロ終了コードと該当サービス名を返す。**

### 2. 外部非公開（ループバック限定）・匿名 Admin 境界の確認

1. Compose 定義および稼働中の全コンテナの公開ポート割り当てを確認する。
2. Grafana の認証・権限状態およびリポジトリ内の配布設定を確認する。
3. **期待結果**:
   - ホスト側へ公開されるポートは `3000`（Grafana）、`4040`（Pyroscope）、`4317`（OTLP gRPC）、`4318`（OTLP HTTP）、`12345`（Alloy UI）の **5 ポートのみ** とし、Mimir / Loki / Tempo のホスト公開は行わない。
   - 公開ポートはすべて **`127.0.0.1` を明示したバインド** とし、IP 省略の短縮記法（例: `"3000:3000"`）、`host_ip` 未指定の long syntax、`network_mode: host`、`0.0.0.0` / `[::]` バインドはいずれも不合格とする。
   - Grafana を `http://127.0.0.1:3000` で開いた際、ログイン不要で入れるだけでなく、Grafana API（`/api/org`・`/api/user` 等）で**匿名アクセスの権限が `Admin` であること**（誤って `Viewer` 等になっていないこと）を確認できる。
   - 開発専用の匿名 Admin 設定および監視基盤設定が `packaging/` や `.github/workflows/release.yml` など利用者配布物へ一切混入していないこと。

### 3. 4 データソースの自動プロビジョニングと相互リンク確認

1. 開発者が Grafana のデータソース API および画面（`http://127.0.0.1:3000/connections/datasources`）を確認する。
2. **期待結果**:
   - Mimir（Prometheus 互換・`isDefault: true` は Mimir のみ）、Loki、Tempo、Pyroscope の **4 データソース** が自動登録されている。
   - 4 種すべてについて `/api/datasources/uid/<uid>/health` が **HTTP 200 かつ JSON 応答の `status == "OK"`** を返す。
   - 読込済みの各データソース定義（`/api/datasources/uid/<uid>` の `jsonData`）において、以下の相互リンクが実在するデータソース UID と正しい `type` を指している：
     - Loki の `derivedFields`（`trace_id` 相関）→ Tempo
     - Tempo の `tracesToLogsV2` → Loki
     - Tempo の `tracesToProfiles` → Pyroscope
     - Tempo の `tracesToMetrics` → Mimir

### 4. 専用ダッシュボードの表示確認と Slice 2 シグナル契約

1. 開発者が自動配置されたダッシュボード **`Shitateya Studio Performance & Playback`** を開く。
2. 全パネルおよび `docs/observability-lgtmp.md` のシグナル契約を確認する。
3. **期待結果**:
   - 以下の必須パネル（折りたたみ Row 内を含む）がすべて配置され、データソース UID・変数・クエリ参照が壊れていない：
     - アイドル CPU / メモリ
     - フレーム描画時間（p50 / p95 / p99）
     - 音声チャンク遅延 / アンダーラン
     - FFmpeg 同時実行数
     - キャッシュヒット率
     - Tauri IPC 応答時間
     - 失敗件数（エラー・警告カウント）
     - 直近エラーログ
     - CPU フレームグラフ（Pyroscope）
   - 全パネルでデータソースクエリ API の 4xx/5xx エラーや `Panel plugin not found` 等のプラグイン欠落表示が 0 件であること（Slice 2 未導入のため実アプリ由来データが空の **`No data` のみ許容**）。
   - `docs/observability-lgtmp.md` に Slice 2 が従う単一正本の契約（環境変数 `SHITATEYA_OTEL_ENDPOINT` / `SHITATEYA_PYROSCOPE_URL`、メトリクス名・単位・ラベル、構造化ログ項目と `trace_id` 出力形式、Pyroscope `service_name` と `profileTypeId`、開発マシンの負荷抑制に向けたメモリ・データ保持期間の上限）が明記されていること。

### 5. 4 シグナルすべての投入〜検索疎通（固有マーカー・実相関・gRPC 含む）

1. 実行ごとに一意な固有マーカー（例: 実行 ID 付きのメトリクスラベル、固有 `trace_id`、固有ログメッセージ、固有 `service_name` のダミー CPU プロファイル）を生成する。
2. 以下の送信を行う：
   - OTLP HTTP（`http://127.0.0.1:4318`）へメトリクス 1 件・トレーススパン 1 件・ログ 1 件（テストスパンと同一の `trace_id` を保持）を送信する。
   - OTLP gRPC（`127.0.0.1:4317`）への受付疎通（TCP/gRPC ハンドシェイクまたは最小 OTLP gRPC 送信）を確認する。
   - Pyroscope（`http://127.0.0.1:4040`）へ最小のダミー CPU プロファイルを投入する。
3. **期待結果**:
   - 各 HTTP 送信が HTTP 2xx で受理され、OTLP gRPC `127.0.0.1:4317` が正常に待ち受け・応答する。
   - 上限付きリトライ（タイムアウト時は非ゼロ終了）で、Grafana の各データソース API 経由で**今回送信した固有マーカーと完全一致する実データ**が以下 4 種すべてから取得できる：
     - Mimir（Prometheus 互換クエリ API）
     - Tempo（トレース ID 取得 API）
     - Loki（LogQL クエリ API）
     - Pyroscope（データソースプロファイル取得 / ラベル検索 API）
   - テストログの `trace_id` がテストスパンの `trace_id` と一致し、Loki の `derivedFields` および Tempo の `tracesToLogsV2` による相関検索が実データ上で成立すること。

### 6. 停止（実データ保持）と完全リセット（プロジェクト限定・負荷ゼロ）

1. 開発者が `just obs-down` を実行する。
   - 当該 Compose プロジェクトの全 6 コンテナが停止し、名前付きボリュームは保持される。
   - 停止済み状態でもう一度 `just obs-down` を実行してもエラーにならない（冪等性）。
2. 開発者が再度 `just obs-up` を実行する。
   - 保持されたボリュームのまま全 6 サービスが起動・readiness 完了となり、**Step 5 で投入した固有マーカーデータ（少なくとも Mimir / Loki / Tempo / Pyroscope の永続化対象）が引き続き取得できる**。
3. 開発者が検証完了後に `just obs-reset` を実行する。
   - 当該 Compose プロジェクトのコンテナ・ネットワーク・名前付きボリュームが **0 件** になり、無関係な Docker コンテナ・ボリュームには影響しない。
   - 停止・削除済み状態でもう一度 `just obs-reset` を実行してもエラーにならない（冪等性）。

### 7. 異常系・Docker なし CI 検査と既存環境への非影響

1. CI（Docker なし環境）でも `just check` 経由（`justfile` の `check` ターゲットへ統合）で `python3 scripts/check-observability-stack.py`（**Python 標準ライブラリのみ使用**）が実行される。
   - **CI で検証する項目**: 6 サービス独立定義、`grafana/otel-lgtm` 等オールインワン排除、イメージタグ固定（`:latest` / タグ省略禁止）、明示的 Compose プロジェクト名、全公開ポートの `127.0.0.1` 限定・許可 5 ポート制限（IP 省略・`host_ip` 欠落・`network_mode: host` 拒否）、ダミーヘルスチェック排除、Grafana データソース 4 種と `isDefault` 一意性・相互リンク UID/type 整合、ダッシュボード全パネル（折りたたみ Row 内・変数・`targets[].datasource.uid` 含む）の UID 参照一致。
   - 意図的な不整合を検出できる（非ゼロ終了）こと。
   - **Docker なし CI では検証対象外とする項目（ローカル実機確認で担保）**: Alloy 設定の意味解析・起動検証、各イメージ内の実バイナリ／コマンド有無、実データ送受信・相関検索・ボリューム永続化。
2. 対象 5 ポートのいずれかが他プロセスに占有された状態や Docker 未起動状態で `just obs-up` が失敗した際、無言で成功扱いせず非ゼロ終了と原因が分かるメッセージを表示し、そのまま `just obs-status` を実行すると未稼働／疎通不可サービスを検知して非ゼロ終了する。
3. 既存の `python3 scripts/arch-check.py` および `pnpm lint` が通ること（ただし `biome.json` の対象は `src/**`・`vite.config.ts` のみのため、`pnpm lint` は既存フロントエンドへの回帰非影響の確認専用とし、新規 `ops/observability/` や `scripts/check-observability-stack.py` の検査証拠にはしない）。

## 成功に見えるが見逃しやすい失敗（レビュー観点メモ）

- コンテナは `Running` だが実 readiness が未到達、またはダミー `exit 0` のヘルスチェックで Healthy に見えている。
- Grafana 上でデータソースは一覧に出るが、プラグイン未導入・URL/パス誤りにより `/health` が HTTP 200 でも `status != "OK"` または実クエリが失敗している。
- Alloy がリクエストを HTTP 200 で受け取るだけで、パイプライン設定不備により Mimir / Loki / Tempo に固有マーカーの実データが保存されない。
- Pyroscope が `/health` のみ OK で、プロファイル投入〜Grafana からの取得が通らない。
- `derivedFields` や `tracesToLogsV2` が Alloy 出力の実ログ形式と噛み合わず、Loki↔Tempo 相関が 0 件のまま気づけない。
- `obs-down` → 再 `obs-up` 後にコンテナだけ Healthy だが、ボリュームマウント誤りで Step 5 のデータが消失している。
- 一部ポートの IP 省略表記や `host_ip` 欠落、または Mimir/Loki/Tempo の誤公開で外部ネットワークへ露出する。

## ボーイスカウト整理（初期調査結論）

- 本作業は新規の監視基盤定義ディレクトリ（`ops/observability/`）、運用レシピ（`justfile`）、CI 向け設定検証スクリプト（`scripts/check-observability-stack.py`）、および開発者ドキュメント（`docs/observability-lgtmp.md`）の追加に閉じており、既存の Rust / TypeScript 層構造や公開契約・配布設定（`packaging/`・`.github/workflows/release.yml`）には変更を加えない。
- したがって構造整理のための先行別 Issue 切り出しは不要と判断した。

## 検証環境上の未確認範囲（Slice 1 実機確認記録）

- 検証ホストの Docker Desktop で `docker pull` が全イメージ（`grafana/pyroscope:1.19.3` を含む）に対して無応答となる状態（他案件コンテナが稼働中のためデーモン再起動不可）であり、かつ既定ポート `3000` / `4040` / `4317` / `4318` が既存スタックに占有されていた。
- このため、キャッシュ済みの 5 サービス（`alloy` / `mimir` / `loki` / `tempo` / `grafana`）は `SHITATEYA_OBS_*_PORT` 環境変数（`13000` / `14317` / `14318` / `12345`）で実機起動・疎通・永続化・実画面撮影まで確認した一方、**`grafana/pyroscope:1.19.3` の実コンテナ起動・`/ingest`〜クエリ E2E は未実施**とする（Docker Hub 上の `amd64` / `arm64` マルチアーチタグ存在・静的設定・データソースプロビジョニング・ダッシュボード定義まで検証済み）。
- `grafana/pyroscope:1.19.3` の実起動・フレームグラフ疎通は、通常の Docker 環境（Ubuntu 開発機等）または Slice 2 結合検証時に実施する。
