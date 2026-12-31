# CHANGELOG.md

## 1.0.0 — 2026-12-31
- 初期リリース：「グミっと四択クイズ！」（iPhone 16 Pro 向け Web ゲーム）
- 10ジャンル・全599問の YAML 正本（`data/quiz-data.yaml`）を収録（初期502問＋自動PR #1・#2 による追加97問）
- 10問チャレンジ／アダプティブサバイバル、ハンバーガー設定メニュー、Web Audio BGM/SE、安全な問題訂正依頼（GitHub Issues 連携）を実装
- GitHub Pages 公開ワークフロー（`pages.yml`）による検証・自動デプロイを構築
- 毎日各ジャンル5問の自動PR生成ワークフロー（`daily-quiz-pr.yml` / `scripts/generate_daily_quiz.py`）を追加（既定モデル `gemini-3.5-flash-lite`、一時エラー時の指数バックオフ付きリトライおよびジャンル間待機に対応）
- ライセンスは未決定（今後の判断により決定）
