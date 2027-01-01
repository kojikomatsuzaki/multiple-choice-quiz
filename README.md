# グミっと四択クイズ！（multiple-choice-quiz）

iPhone 16 Pro の縦持ち・片手操作に合わせて設計した、ポップでゆるい四択クイズ Web ゲームです。  
ジャンル・問題・正答統計を `data/quiz-data.yaml`（YAML SSOT）で管理し、GitHub Pages でそのまま公開できます。

## 主な機能
- **10ジャンル・初期502問**：雑学 / 科学 / 料理 / 文化 / 文学 / 歴史 / 地理 / 茨城 / 茶 / 民話
- **2つのゲームモード**：
  - **10問チャレンジ**：開始難易度（ミックス / Lv.1 / Lv.2 / Lv.3）を選んで10問勝負
  - **サバイバル**：ライフ3・Lv.1開始 → 3連続正解で難易度+1、ミスで-1（すべて設定変更可）
- **ハンバーガーメニュー設定**：ユーザ名（Unicode 16文字以内）、制限時間（1秒単位）、スコア計算パラメータ、BGM/SE ON/OFF を端末に永続保存
- **Web Audio シンセ音源**：外部音声ファイル不要で BGM（オープニング／設定）および各種 SE を再生
- **問題訂正・修正依頼**：結果画面の各問題から無害化済みテキストで GitHub Issue を起票可能
- **毎日自動PR生成**：GitHub Actions により各ジャンル5問（計50問）を自動生成・自動検品し、PR として提案

## セットアップ手順

### 1. GitHub Pages で公開する
1. 本ファイル一式を `kojikomatsuzaki/multiple-choice-quiz` の `main` ブランチへプッシュします。
2. GitHub リポジトリの **Settings → Pages → Source** で **GitHub Actions** を選択します。
3. `.github/workflows/pages.yml` が実行され、YAML 検証ののちに公開されます。

### 2. 毎日の自動問題追加（PR作成）を有効にする
1. Google AI Studio 等で **Gemini API キー** を取得します。
2. リポジトリの **Settings → Secrets and variables → Actions → New repository secret** で `GEMINI_API_KEY` を登録します。
3. **Settings → Actions → General → Workflow permissions** で **Read and write permissions** と **Allow GitHub Actions to create and approve pull requests** を有効にします。
4. 毎朝 04:44 JST（19:44 UTC）に `.github/workflows/daily-quiz-pr.yml` が実行され、検品済み50問の PR が自動作成されます（Actions タブから手動実行も可能です）。

## ローカル検証
```bash
python3 -m pip install -r requirements.txt
python3 scripts/check_quiz_yaml.py data/quiz-data.yaml
```

## 開発規約・ライセンス
- 本プロジェクトは [kojikomatsuzaki/development-standards](https://github.com/kojikomatsuzaki/development-standards) Version 2.0.0（Approved）に準拠しています（詳細は `AGENTS.md` を参照）。
- **ライセンス**：未決定（管理者の判断により後日決定します）。
