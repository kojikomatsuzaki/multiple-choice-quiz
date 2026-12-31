#!/usr/bin/env python3
"""Generate new quiz questions per genre via Gemini API and append validated items to data/quiz-data.yaml.

Why: Keeps daily quiz growth automated while enforcing strict deduplication,
spoiler prevention, and development-standards v2.0.0 YAML formatting before
opening a human-reviewed Pull Request.
"""

import datetime
import json
import os
import re
import sys
import yaml

try:
    from google import genai
except ImportError as exc:
    print(f"ERROR: google-genai is required: {exc}", file=sys.stderr)
    sys.exit(1)


JST = datetime.timezone(datetime.timedelta(hours=9))


def qstr(value: str) -> str:
    return json.dumps(str(value), ensure_ascii=False)


def serialize_quiz_yaml(data: dict) -> str:
    now_iso = datetime.datetime.now(JST).replace(microsecond=0).isoformat()
    lines = [
        "# multiple-choice-quiz YAML SSOT (development-standards v2.0.0)",
        f'schema_version: {qstr(data.get("schema_version", "1.4.0"))}',
        f"updated_at: {qstr(now_iso)}",
        "genres:",
    ]
    for g in data["genres"]:
        lines.append(f'  - id: {qstr(g["id"])}')
        lines.append(f'    name: {qstr(g["name"])}')
        lines.append(f'    icon: {qstr(g.get("icon", "🎯"))}')
        lines.append(f'    color: {qstr(g.get("color", "#29b6f6"))}')
    lines.append("questions:")
    for q in data["questions"]:
        lines.append(f'  - id: {qstr(q["id"])}')
        lines.append(f'    genre: {qstr(q["genre"])}')
        lines.append(f'    difficulty: {int(q["difficulty"])}')
        lines.append(f'    question: {qstr(q["question"])}')
        lines.append("    choices:")
        for c in q["choices"]:
            lines.append(f"      - {qstr(c)}")
        lines.append(f'    answer: {int(q["answer"])}')
        lines.append(f'    explanation: {qstr(q.get("explanation", ""))}')
        lines.append(f'    asked_count: {int(q.get("asked_count", 0))}')
        lines.append(f'    correct_count: {int(q.get("correct_count", 0))}')
    return "\n".join(lines) + "\n"


def next_id_num(questions: list, genre_id: str) -> int:
    max_num = 0
    prefix = f"{genre_id}-"
    for q in questions:
        qid = str(q.get("id", ""))
        if qid.startswith(prefix):
            tail = qid[len(prefix):]
            if tail.isdigit():
                max_num = max(max_num, int(tail))
    return max_num + 1


def has_obvious_spoiler(question: str, choices: list) -> bool:
    ans = str(choices[0])
    others = [str(c) for c in choices[1:]]
    # Reject one-sided parenthetical reading/note on choices[0]
    if re.search(r"[（(]", ans) and not any(re.search(r"[（(]", o) for o in others):
        return True
    return False


def generate_for_genre(client, model_name: str, genre: dict, existing_questions: list, per_genre: int) -> list:
    existing_samples = [
        f'- {q["question"]} (答: {q["choices"][0]})'
        for q in existing_questions
        if q["genre"] == genre["id"]
    ][-60:]

    prompt = f"""日本語の四択クイズをジャンル「{genre["name"]}」（id: {genre["id"]}）で厳密に {per_genre} 問作成してください。

ルール:
1. 事実に基づき正解が1つに定まる問題にすること。
2. 以下の既存問題と内容・正解が重複しないこと。
3. 難易度は 1(易) / 2(中) / 3(難) をバランスよく配分すること。
4. choices[0] を必ず正解とし、4選択肢は粒度・文末トーン・表記（括弧の有無など）を完全に揃えること。
5. 問題文に正解の漢字・固有名詞がそのまま漏れるネタバレを避けること。
6. explanation は1文（25〜55文字程度）で簡潔に書くこと。

既存問題（重複回避用）:
{chr(10).join(existing_samples)}

JSON配列のみ出力してください:
[
  {{
    "difficulty": 1,
    "question": "問題文",
    "choices": ["正解", "誤答1", "誤答2", "誤答3"],
    "explanation": "解説"
  }}
]
"""
    resp = client.models.generate_content(
        model=model_name,
        contents=prompt,
        config={"response_mime_type": "application/json"},
    )
    items = json.loads(resp.text)
    if not isinstance(items, list):
        return []
    return items


def main() -> int:
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        print("ERROR: GEMINI_API_KEY environment variable is not set.", file=sys.stderr)
        return 1

    yaml_path = os.environ.get("QUIZ_YAML_PATH", "data/quiz-data.yaml")
    per_genre = int(os.environ.get("QUESTIONS_PER_GENRE", "5"))
    model_name = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")

    with open(yaml_path, encoding="utf-8") as f:
        data = yaml.safe_load(f)

    existing_norm = {re.sub(r"\s+", "", q["question"]) for q in data["questions"]}
    client = genai.Client(api_key=api_key)

    added_summary = []
    for genre in data["genres"]:
        gid = genre["id"]
        start_num = next_id_num(data["questions"], gid)
        candidates = generate_for_genre(client, model_name, genre, data["questions"], per_genre)
        added_here = 0
        for item in candidates:
            if added_here >= per_genre:
                break
            qtext = str(item.get("question", "")).strip()
            choices = item.get("choices")
            diff = item.get("difficulty", 2)
            exp = str(item.get("explanation", "")).strip()
            if not qtext or not isinstance(choices, list) or len(choices) != 4 or len(set(choices)) != 4:
                continue
            if diff not in (1, 2, 3):
                diff = 2
            norm = re.sub(r"\s+", "", qtext)
            if norm in existing_norm:
                continue
            if has_obvious_spoiler(qtext, choices):
                continue

            qid = f"{gid}-{start_num + added_here:03d}"
            data["questions"].append({
                "id": qid,
                "genre": gid,
                "difficulty": diff,
                "question": qtext,
                "choices": [str(c).strip() for c in choices],
                "answer": 0,
                "explanation": exp,
                "asked_count": 0,
                "correct_count": 0,
            })
            existing_norm.add(norm)
            added_here += 1

        added_summary.append((gid, genre["name"], added_here))

    total_added = sum(x[2] for x in added_summary)
    if total_added == 0:
        print("No valid new questions were added.")
        return 1

    with open(yaml_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(serialize_quiz_yaml(data))

    print(f"Added {total_added} new questions:")
    for gid, gname, cnt in added_summary:
        print(f"  - {gname} ({gid}): +{cnt}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
