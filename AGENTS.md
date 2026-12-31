---
project: multiple-choice-quiz
standards_version: "2.0.0"
standards_status: "Approved"
standards_commit: "2ad9ca868bec79124c5f745e15b9d16589e35c5f"
standards_url: "https://github.com/kojikomatsuzaki/development-standards/blob/2ad9ca868bec79124c5f745e15b9d16589e35c5f/AGENTS.md"
standards_approval_record: "https://github.com/kojikomatsuzaki/development-standards/pull/6"
adopted_date: "2026-12-31"
owner: "小松崎浩司"
license: "未決定"
---

# AGENTS.md — multiple-choice-quiz 開発規約

本プロジェクトは共通開発規約 `kojikomatsuzaki/development-standards` **Version 2.0.0（Approved）** を上記コミット SHA 固定参照で採用します。

## プロジェクト固有ルール

1. **正本（SSOT）**:
   - ジャンルおよび問題は `data/quiz-data.yaml` を唯一の正本とする（空白2文字インデント、識別子・文字列は引用符囲み、UTF-8 BOMなし、LF、末尾改行あり）。
   - `index.html` / `src/app.js` は `data/quiz-data.yaml` を読み込み、表示とデータを分離する。
2. **責務分離（Port / Adapter）**:
   - クイズ進行・シード乱数・アダプティブ難易度・採点ロジックを UI および永続化（`LocalStorageAdapter` / `GitHubApiAdapter`）から分離し、将来のゴースト対戦・リアルタイム対戦アダプタを追加できる構造を維持する。
3. **公開安全性**:
   - 一般公開 UI ではユーザ名・ゲーム設定・ハイスコア表示のみを露出する。YAML 編集および GitHub PAT 連携はデフォルト非表示（管理者メニュー）とし、PAT はソースコードに一切含めない。
   - 問題訂正依頼は入力テキストの無害化（制御文字除去・長さ制限・Markdownコードブロック封じ込め）を行ったうえで GitHub Issue 作成画面へ連携する。
4. **毎日の自動問題追加（AI提案・人間承認）**:
   - `.github/workflows/daily-quiz-pr.yml` は毎日各ジャンル5問を生成し、`scripts/check_quiz_yaml.py` で自動検品したうえで **プルリクエスト（PR）を作成**する。
   - `main` ブランチへの自動マージは行わず、必ず小松崎浩司の確認・承認を経て反映する。
5. **ライセンス**:
   - 現時点でライセンスは**未決定**とする（AI は自動決定しない）。
