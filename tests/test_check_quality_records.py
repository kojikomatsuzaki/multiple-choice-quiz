#!/usr/bin/env python3
"""check_quality_records.py の自作検証（フィクスチャは一時ディレクトリに生成）。

実行: python3 impl/tests/test_check_quality_records.py
"""
import copy
import subprocess
import sys
import tempfile
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from check_quality_records import content_sha256, next_id  # noqa: E402

SCRIPT = Path(__file__).resolve().parents[1] / "check_quality_records.py"

QUIZ_Q = {
    "id": "trivia-002", "genre": "trivia", "difficulty": 1, "revision": 2,
    "question": "復活した問題？", "choices": ["甲", "乙", "丙", "丁"],
    "answer": 1, "explanation": "乙が正しい。", "asked_count": 3, "correct_count": 2,
}


def quiz_doc(questions):
    return {"schema_version": "1.4.0", "updated_at": "2027-01-02T00:00:00+09:00",
            "genres": [{"id": "trivia", "name": "雑学"}], "questions": questions}


def rejected_rec(**over):
    rec = {
        "id": "trivia-002", "genre": "trivia", "difficulty": 1, "revision": 1,
        "origin": {"type": "published", "source_commit": "a" * 40,
                   "audit_commit": "b" * 40, "generated_at": None,
                   "generator_model": None, "workflow_run_id": None},
        "question": "旧問題？", "choices": ["甲", "乙", "丙", "丁"],
        "registered_answer": 0, "explanation": "旧解説。",
        "asked_count": 10, "correct_count": 4,
        "rejection": {"categories": ["ambiguous"], "certainty": "suspected",
                      "reason": "条件不足。",
                      "sources": [{"url": "https://example.invalid/s",
                                   "checked_at": "2027-01-02"}],
                      "audit_report": None, "judged_by": "検品者",
                      "judged_at": "2027-01-02", "approved_by": "承認者",
                      "approval_url": "https://example.invalid/pr/1",
                      "revision_proposal": None},
        "status": "revived",
        "revival": {"revived_at": "2027-01-03", "revision": 2, "changes": "条件を明示",
                    "reinspection": "合格", "approved_by": "承認者",
                    "approval_url": "https://example.invalid/pr/2"},
    }
    rec.update(over)
    return rec


def candidate_rec():
    rec = rejected_rec(id="trivia-003", status="rejected", revival=None,
                       asked_count=None, correct_count=None)
    rec["origin"] = {"type": "generated_candidate", "source_commit": None,
                     "audit_commit": None, "generated_at": "2027-01-02T00:00:00+09:00",
                     "generator_model": "model-x", "workflow_run_id": "run-1"}
    return rec


def accepted_rec(q=QUIZ_Q, **over):
    rec = {
        "id": q["id"], "revision": q["revision"],
        "content_sha256": content_sha256(q["question"], q["choices"],
                                         q["answer"], q["explanation"]),
        "quality_criteria_version": "1.0.0", "inspected_by": "検品者",
        "inspector_model": None, "inspected_at": "2027-01-03",
        "choice_verification": [
            {"choice_index": i, "verdict": "correct" if i == q["answer"] else "incorrect",
             "note": "根拠"} for i in range(4)],
        "outside_candidates_checked": True, "verdict": "accepted",
        "sources": [{"url": "https://example.invalid/s", "checked_at": "2027-01-03"}],
        "unverified_items": [], "approved_by": "承認者",
        "approval_url": "https://example.invalid/pr/2", "supersedes": None,
    }
    rec.update(over)
    return rec


def base_docs():
    return (quiz_doc([copy.deepcopy(QUIZ_Q)]),
            {"schema_version": "3.0.0", "updated_at": "2027-01-03T00:00:00+09:00",
             "rejected_questions": [rejected_rec(), candidate_rec()]},
            {"schema_version": "1.0.0", "updated_at": "2027-01-03T00:00:00+09:00",
             "accepted_records": [accepted_rec()]})


def run(docs, phase="strict", extra=()):
    with tempfile.TemporaryDirectory() as td:
        paths = []
        for name, doc in zip(("quiz.yaml", "rej.yaml", "acc.yaml"), docs):
            p = Path(td) / name
            if doc is not None:
                p.write_text(yaml.safe_dump(doc, allow_unicode=True, sort_keys=False),
                             encoding="utf-8")
            paths.append(str(p))
        r = subprocess.run([sys.executable, str(SCRIPT), "--quiz", paths[0],
                            "--rejected", paths[1], "--accepted", paths[2],
                            "--phase", phase, *extra],
                           capture_output=True, text=True)
        return r.returncode, r.stdout + r.stderr


CASES = []


def case(name, expect_code, mutate=None, phase="strict", expect_text=None):
    CASES.append((name, expect_code, mutate, phase, expect_text))


case("正常系: 復活済み+公開前候補+合格記録 (strict)", 0)
case("id+revision重複", 1,
     lambda d: d[1]["rejected_questions"].append(rejected_rec()), expect_text="重複")
case("generated_candidateにasked_count捏造", 1,
     lambda d: d[1]["rejected_questions"][1].update(asked_count=0), expect_text="捏造")
case("publishedにgenerated_at記入", 1,
     lambda d: d[1]["rejected_questions"][0]["origin"].update(generated_at="2027-01-01"),
     expect_text="published")
case("未知category", 1,
     lambda d: d[1]["rejected_questions"][0]["rejection"].update(categories=["bogus"]))
case("content_sha256不一致(内容変更)", 1,
     lambda d: d[0]["questions"][0].update(question="書き換えた問題？"),
     expect_text="content_sha256 不一致")
def _re_reject(d):
    rec = rejected_rec(revision=2, status="rejected", revival=None)
    rec["rejection"]["judged_at"] = "2027-01-10"  # 復活・合格(01-03)より後の再棄却
    d[1]["rejected_questions"].append(rec)


case("最新処置が棄却なのに出題中(再棄却)", 1, _re_reject, expect_text="最新処置が棄却")
case("復活版の合格記録なし", 1,
     lambda d: d[2].update(accepted_records=[]), expect_text="合格記録がない")
case("status未追記(新しい合格あり)", 1,
     lambda d: d[1]["rejected_questions"][0].update(status="rejected", revival=None),
     expect_text="追記漏れ")
case("全選択肢検証が不足", 1,
     lambda d: d[2]["accepted_records"][0].update(
         choice_verification=d[2]["accepted_records"][0]["choice_verification"][:3]))
case("correctが2件", 1,
     lambda d: d[2]["accepted_records"][0]["choice_verification"][0].update(verdict="correct"))
case("outside_candidates_checked=falseで合格", 1,
     lambda d: d[2]["accepted_records"][0].update(outside_candidates_checked=False))
case("合格記録なし: migrationは警告で通過", 0,
     lambda d: (d[2].update(accepted_records=[]),
                d[1]["rejected_questions"][0].update(status="rejected", revival=None),
                d[0]["questions"][0].update(id="trivia-009")),
     phase="migration", expect_text="合格記録がない")
case("合格記録なし: strictは失敗", 1,
     lambda d: (d[2].update(accepted_records=[]),
                d[1]["rejected_questions"][0].update(status="rejected", revival=None),
                d[0]["questions"][0].update(id="trivia-009")),
     phase="strict")
case("legacy合格: migration警告通過", 0,
     lambda d: d[2]["accepted_records"][0].update(
         quality_criteria_version="legacy-audit-2027-01-02", content_sha256=None,
         choice_verification=[], sources=[]),
     phase="migration", expect_text="legacy")
case("legacy合格: strict失敗", 1,
     lambda d: d[2]["accepted_records"][0].update(
         quality_criteria_version="legacy-audit-2027-01-02", content_sha256=None,
         choice_verification=[], sources=[]),
     phase="strict")
case("ファイル欠落: pre-migration警告通過", 0,
     lambda d: (d.__setitem__(1, None), d.__setitem__(2, None)),
     phase="pre-migration", expect_text="存在しない")
case("ファイル欠落: strict失敗", 1,
     lambda d: (d.__setitem__(1, None), d.__setitem__(2, None)), phase="strict")


def main():
    # ハッシュ・採番の単体確認
    h1 = content_sha256("問題？", ["甲", "乙", "丙", "丁"], 1, "解説。")
    assert h1 == content_sha256("問題？", ["甲", "乙", "丙", "丁"], 1, "解説。")
    assert h1 != content_sha256("問題？", ["乙", "甲", "丙", "丁"], 1, "解説。")  # 順序含む
    assert next_id("trivia", ["trivia-002", "trivia-003", "science-099"]) == "trivia-004"
    assert next_id("tea", []) == "tea-001"
    print(f"hash sample: {h1}")
    failed = 0
    for name, expect, mutate, phase, expect_text in CASES:
        docs = list(base_docs())
        if mutate:
            mutate(docs)
        code, out = run(docs, phase=phase)
        ok = code == expect and (expect_text is None or expect_text in out)
        print(f"{'PASS' if ok else 'FAIL'}: {name} (exit={code}, expect={expect})")
        if not ok:
            failed += 1
            print(out)
    print(f"{len(CASES) - failed}/{len(CASES)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
