#!/usr/bin/env python3
"""段階1: 棄却一覧・合格記録の構造/状態遷移検証スクリプト（実装案）。

仕様: SPEC-REVISION-PROPOSAL-V3-2027-01-02.md 第4-6,8,11,12節
対象:
  - data/quiz-data.yaml          出題正本（現行形式。revision は任意で読む）
  - data/rejected-questions.yaml 棄却一覧（第4節）
  - data/accepted-records.yaml   合格記録（第6節）

content_sha256 正規化規則（本スクリプトを正本とする。第6節・第13節）:
  対象は question / choices（順序含む）/ answer / explanation の4要素のみ。
  キー順は question, choices, answer, explanation に固定し、
  json.dumps(..., ensure_ascii=False, separators=(",", ":")) で
  空白なしJSON文字列を作り、UTF-8バイト列のSHA-256（16進小文字）を取る。
  文字列の前後空白・改行は正規化しない（原文のまま。変更は revision+1 と再検品を要する）。

移行期間の暫定運用（--phase）:
  pre-migration : 棄却/合格ファイル自体が無くても警告。合格記録未整備・legacy合格は警告。
  migration     : ファイルは必須。合格記録未整備・legacy合格・published由来の未記入は警告。
  strict        : 第6節CI検証を全てエラーとして扱う（段階4完了後の既定想定）。
既定は migration。警告のみでは終了コード0（--warnings-as-errors で1）。

終了コード: 0=合格（警告可） 1=検証エラー 2=入出力・引数エラー
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import hashlib
import json
import re
import sys
from pathlib import Path

import yaml

CATEGORIES = {
    "multiple_correct", "no_correct", "wrong_answer", "ambiguous",
    "insufficient_evidence", "wording", "unverifiable",
}
CERTAINTIES = {"confirmed", "suspected", "insufficient_evidence"}
ORIGIN_TYPES = {"published", "generated_candidate"}
REJECTED_STATUSES = {"rejected", "revived"}
VERDICTS = {"accepted", "rejected"}
CHOICE_VERDICTS = {"correct", "incorrect"}
ID_RE = re.compile(r"^([a-z][a-z0-9_]*)-(\d{3,})$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
URL_RE = re.compile(r"^https?://\S+$")
LEGACY_PREFIX = "legacy-"


def content_sha256(question: str, choices: list, answer: int, explanation: str) -> str:
    """キー順固定・空白なしJSON（UTF-8）のSHA-256。モジュールdocstringが正本。"""
    payload = {
        "question": question,
        "choices": list(choices),
        "answer": answer,
        "explanation": explanation,
    }
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def next_id(genre: str, known_ids) -> str:
    """現役＋棄却を横断したジャンル内最大番号+1（第3.1節）。3桁ゼロ埋め（1000以上は自然幅）。"""
    nums = [int(m.group(2)) for i in known_ids
            if (m := ID_RE.match(i or "")) and m.group(1) == genre]
    return f"{genre}-{(max(nums) + 1) if nums else 1:03d}"


class UniqueKeyLoader(yaml.SafeLoader):
    """重複キー拒否（既存 scripts/check_quiz_yaml.py と同方式）。"""


def _construct_mapping(loader, node, deep=False):
    mapping = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in mapping:
            raise ValueError(
                f"Duplicate YAML key: {key!r} (line {key_node.start_mark.line + 1})")
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


UniqueKeyLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_mapping)


class Report:
    def __init__(self, phase: str):
        self.phase = phase
        self.errors: list[str] = []
        self.warnings: list[str] = []

    def err(self, msg: str) -> None:
        self.errors.append(msg)

    def warn(self, msg: str) -> None:
        self.warnings.append(msg)

    def soft(self, msg: str) -> None:
        """移行期間は警告、strictではエラーになる事項。"""
        (self.err if self.phase == "strict" else self.warn)(msg)


def is_int(v) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def is_nonempty_str(v) -> bool:
    return isinstance(v, str) and bool(v.strip())


def as_date(v):
    """YAMLの date/datetime/文字列を date に寄せる。不正なら None。"""
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    if isinstance(v, str):
        try:
            return dt.date.fromisoformat(v.strip()[:10])
        except ValueError:
            return None
    return None


def load_yaml(path: Path, rep: Report, *, required: bool):
    """読み取り専用。存在しない場合は phase に応じて警告/エラーし None を返す。"""
    if not path.exists():
        msg = f"{path}: ファイルが存在しない"
        if required and rep.phase != "pre-migration":
            rep.err(msg)
        else:
            rep.warn(msg + "（移行期間のため空として扱う）")
        return None
    raw = path.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        rep.err(f"{path}: UTF-8 BOMは不可")
    if b"\r\n" in raw:
        rep.err(f"{path}: CRLFは不可（LFのみ）")
    if raw and not raw.endswith(b"\n"):
        rep.err(f"{path}: 末尾改行がない")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        rep.err(f"{path}: UTF-8として読めない: {exc}")
        return None
    if "\t" in text:
        rep.err(f"{path}: タブ文字は不可（2スペースインデント）")
    try:
        data = yaml.load(text, Loader=UniqueKeyLoader)
    except Exception as exc:  # YAML構文・重複キー
        rep.err(f"{path}: YAML解析失敗: {exc}")
        return None
    if not isinstance(data, dict):
        rep.err(f"{path}: ルートはマッピングでなければならない")
        return None
    return data


def check_header(data: dict, path: Path, list_key: str, rep: Report) -> list:
    if not is_nonempty_str(data.get("schema_version")):
        rep.err(f"{path}: schema_version（文字列）が必要")
    if as_date(data.get("updated_at")) is None:
        rep.err(f"{path}: updated_at（ISO日時）が必要")
    items = data.get(list_key)
    if not isinstance(items, list):
        rep.err(f"{path}: {list_key} はリストでなければならない")
        return []
    return items


def check_sources(sources, ctx: str, rep: Report, *, required: bool) -> None:
    if not isinstance(sources, list):
        rep.err(f"{ctx}: sources はリストでなければならない")
        return
    if required and not sources:
        rep.soft(f"{ctx}: sources が空（根拠資料未登録）")
    for i, s in enumerate(sources):
        if not isinstance(s, dict) or not URL_RE.match(str(s.get("url", ""))):
            rep.err(f"{ctx}: sources[{i}].url が不正")
        elif as_date(s.get("checked_at")) is None:
            rep.err(f"{ctx}: sources[{i}].checked_at（日付）が必要")


def check_approval(rec: dict, ctx: str, rep: Report) -> None:
    by, url = rec.get("approved_by"), rec.get("approval_url")
    if (by is None) != (url is None):
        rep.err(f"{ctx}: approved_by と approval_url は両方 null か両方記入")
    if url is not None and not URL_RE.match(str(url)):
        rep.err(f"{ctx}: approval_url がURLでない")


def check_content_fields(q: dict, ctx: str, rep: Report, answer_key: str) -> bool:
    ok = True
    if not is_nonempty_str(q.get("question")):
        rep.err(f"{ctx}: question が空"); ok = False
    choices = q.get("choices")
    if (not isinstance(choices, list) or len(choices) != 4
            or not all(is_nonempty_str(c) for c in choices)):
        rep.err(f"{ctx}: choices は空でない文字列4件でなければならない"); ok = False
    elif len(set(choices)) != 4:
        rep.err(f"{ctx}: choices が重複している"); ok = False
    if not is_int(q.get(answer_key)) or not (0 <= q[answer_key] <= 3):
        rep.err(f"{ctx}: {answer_key} は整数0..3でなければならない"); ok = False
    if not is_nonempty_str(q.get("explanation")):
        rep.err(f"{ctx}: explanation が空"); ok = False
    return ok


def parse_id(qid, genre, ctx: str, rep: Report):
    m = ID_RE.match(qid) if isinstance(qid, str) else None
    if not m:
        rep.err(f"{ctx}: id は '<genre>-<3桁以上の番号>' 形式でなければならない: {qid!r}")
        return None
    if genre is not None and m.group(1) != genre:
        rep.err(f"{ctx}: id の接頭辞 {m.group(1)!r} と genre {genre!r} が不一致")
    return m


# ---------------------------------------------------------------- quiz 正本
def validate_quiz(data, rep: Report) -> dict:
    """id -> question dict。現行形式（revision任意）を前提とする。"""
    questions = {}
    if data is None:
        return questions
    genres = data.get("genres")
    genre_ids = set()
    if isinstance(genres, list):
        genre_ids = {g.get("id") for g in genres if isinstance(g, dict)}
    items = data.get("questions")
    if not isinstance(items, list):
        rep.err("quiz-data: questions はリストでなければならない")
        return questions
    for idx, q in enumerate(items):
        if not isinstance(q, dict):
            rep.err(f"quiz-data questions[{idx}]: マッピングでなければならない")
            continue
        qid = q.get("id")
        ctx = f"quiz {qid or idx}"
        parse_id(qid, q.get("genre"), ctx, rep)
        if genre_ids and q.get("genre") not in genre_ids:
            rep.err(f"{ctx}: 未知の genre {q.get('genre')!r}")
        if qid in questions:
            rep.err(f"{ctx}: 出題正本内で id が重複")
        elif isinstance(qid, str):
            questions[qid] = q
        if not is_int(q.get("difficulty")) or q["difficulty"] < 1:
            rep.err(f"{ctx}: difficulty は整数>=1")
        if "revision" in q and (not is_int(q["revision"]) or q["revision"] < 1):
            rep.err(f"{ctx}: revision は整数>=1")
        check_content_fields(q, ctx, rep, "answer")
        for k in ("asked_count", "correct_count"):
            if k in q and (not is_int(q[k]) or q[k] < 0):
                rep.err(f"{ctx}: {k} は整数>=0")
    return questions


# ---------------------------------------------------------------- 棄却一覧
def validate_rejected(data, path: Path, rep: Report) -> list:
    records = []
    if data is None:
        return records
    items = check_header(data, path, "rejected_questions", rep)
    seen = set()
    last_rev_by_id: dict[str, int] = {}
    for idx, r in enumerate(items):
        if not isinstance(r, dict):
            rep.err(f"rejected[{idx}]: マッピングでなければならない")
            continue
        qid, rev = r.get("id"), r.get("revision")
        ctx = f"rejected {qid} rev{rev}"
        parse_id(qid, r.get("genre"), ctx, rep)
        if not is_int(rev) or rev < 1:
            rep.err(f"{ctx}: revision は整数>=1")
            continue
        if (qid, rev) in seen:
            rep.err(f"{ctx}: id+revision が重複（第6節CI-3）")
        seen.add((qid, rev))
        if rev <= last_rev_by_id.get(qid, 0):
            rep.err(f"{ctx}: 同一idの revision がファイル順で単調増加していない（追記順違反）")
        last_rev_by_id[qid] = rev
        if not is_int(r.get("difficulty")) or r["difficulty"] < 1:
            rep.err(f"{ctx}: difficulty は整数>=1")
        check_content_fields(r, ctx, rep, "registered_answer")
        _validate_origin(r, ctx, rep)
        _validate_rejection(r, ctx, rep)
        _validate_revival(r, ctx, rep)
        records.append(r)
    return records


def _validate_origin(r: dict, ctx: str, rep: Report) -> None:
    origin = r.get("origin")
    if not isinstance(origin, dict):
        rep.err(f"{ctx}: origin が必要")
        return
    otype = origin.get("type")
    if otype not in ORIGIN_TYPES:
        rep.err(f"{ctx}: origin.type は {sorted(ORIGIN_TYPES)} のいずれか")
        return
    for k in ("source_commit", "audit_commit", "generated_at",
              "generator_model", "workflow_run_id"):
        if k not in origin:
            rep.err(f"{ctx}: origin.{k} がない（該当なしは null で明示）")
    asked, correct = r.get("asked_count"), r.get("correct_count")
    if otype == "generated_candidate":
        # 第5節: 存在しない移行元・出題実績を捏造しない
        if origin.get("source_commit") is not None:
            rep.err(f"{ctx}: generated_candidate の source_commit は null")
        for k in ("generated_at", "generator_model", "workflow_run_id"):
            if not is_nonempty_str(origin.get(k)) and not is_int(origin.get(k)):
                rep.err(f"{ctx}: generated_candidate の origin.{k} が必要")
        if asked is not None or correct is not None:
            rep.err(f"{ctx}: generated_candidate の asked_count/correct_count は null（0と捏造しない）")
    else:  # published
        for k in ("generated_at", "generator_model", "workflow_run_id"):
            if origin.get(k) is not None:
                rep.err(f"{ctx}: published の origin.{k} は null（第4節）")
        for k in ("source_commit", "audit_commit"):
            if origin.get(k) is None:
                rep.soft(f"{ctx}: published の origin.{k} が未記入（移行時に記録）")
            elif not is_nonempty_str(origin[k]):
                rep.err(f"{ctx}: origin.{k} は文字列か null")
        for k, v in (("asked_count", asked), ("correct_count", correct)):
            if v is None:
                rep.soft(f"{ctx}: published の {k} が未記入（移行時点の保存値を記録）")
            elif not is_int(v) or v < 0:
                rep.err(f"{ctx}: {k} は整数>=0か null")
    if is_int(asked) and is_int(correct) and correct > asked:
        rep.err(f"{ctx}: correct_count > asked_count")


def _validate_rejection(r: dict, ctx: str, rep: Report) -> None:
    rej = r.get("rejection")
    if not isinstance(rej, dict):
        rep.err(f"{ctx}: rejection が必要")
        return
    cats = rej.get("categories")
    if not isinstance(cats, list) or not cats:
        rep.err(f"{ctx}: rejection.categories は空でないリスト")
    else:
        if len(set(cats)) != len(cats):
            rep.err(f"{ctx}: categories が重複")
        for c in cats:
            if c not in CATEGORIES:
                rep.err(f"{ctx}: 未知の category {c!r}")
    if rej.get("certainty") not in CERTAINTIES:
        rep.err(f"{ctx}: certainty は {sorted(CERTAINTIES)} のいずれか")
    if not is_nonempty_str(rej.get("reason")):
        rep.err(f"{ctx}: rejection.reason が空")
    check_sources(rej.get("sources"), ctx, rep, required=True)
    if rej.get("audit_report") is not None and not is_nonempty_str(rej["audit_report"]):
        rep.err(f"{ctx}: audit_report は文字列か null")
    if not is_nonempty_str(rej.get("judged_by")):
        rep.err(f"{ctx}: judged_by が空")
    if as_date(rej.get("judged_at")) is None:
        rep.err(f"{ctx}: judged_at（日付）が必要")
    check_approval(rej, ctx, rep)
    if rej.get("revision_proposal") is not None and not is_nonempty_str(rej["revision_proposal"]):
        rep.err(f"{ctx}: revision_proposal は文字列か null")


def _validate_revival(r: dict, ctx: str, rep: Report) -> None:
    status, revival = r.get("status"), r.get("revival")
    if status not in REJECTED_STATUSES:
        rep.err(f"{ctx}: status は {sorted(REJECTED_STATUSES)} のいずれか")
        return
    if status == "rejected" and revival is not None:
        rep.err(f"{ctx}: status=rejected なのに revival がある")
    if status == "revived":
        if not isinstance(revival, dict):
            rep.err(f"{ctx}: status=revived には revival 記録が必要")
            return
        if as_date(revival.get("revived_at")) is None:
            rep.err(f"{ctx}: revival.revived_at（日付）が必要")
        if not is_int(revival.get("revision")) or revival["revision"] <= r["revision"]:
            rep.err(f"{ctx}: revival.revision は棄却版より大きい整数")
        for k in ("changes", "reinspection", "approved_by"):
            if not is_nonempty_str(revival.get(k)):
                rep.err(f"{ctx}: revival.{k} が空（復活条件 第3.5節）")
        if not URL_RE.match(str(revival.get("approval_url", ""))):
            rep.err(f"{ctx}: revival.approval_url が必要（承認記録）")


# ---------------------------------------------------------------- 合格記録
def validate_accepted(data, path: Path, rep: Report) -> list:
    records = []
    if data is None:
        return records
    items = check_header(data, path, "accepted_records", rep)
    seen_exact = set()
    hash_by_id_rev: dict[tuple, set] = collections.defaultdict(set)
    for idx, a in enumerate(items):
        if not isinstance(a, dict):
            rep.err(f"accepted[{idx}]: マッピングでなければならない")
            continue
        qid, rev = a.get("id"), a.get("revision")
        ctx = f"accepted {qid} rev{rev}"
        parse_id(qid, None, ctx, rep)
        if not is_int(rev) or rev < 1:
            rep.err(f"{ctx}: revision は整数>=1")
            continue
        exact = (qid, rev, a.get("inspected_by"), str(a.get("inspected_at")))
        if exact in seen_exact:
            rep.err(f"{ctx}: 同一検品者の同一日記録が重複")
        seen_exact.add(exact)
        qcv = a.get("quality_criteria_version")
        if not is_nonempty_str(qcv):
            rep.err(f"{ctx}: quality_criteria_version が必要（第1.6節）")
        legacy = isinstance(qcv, str) and qcv.startswith(LEGACY_PREFIX)
        if a.get("verdict") not in VERDICTS:
            rep.err(f"{ctx}: verdict は {sorted(VERDICTS)} のいずれか")
        sha = a.get("content_sha256")
        if sha is None:
            if legacy:
                rep.soft(f"{ctx}: legacy合格のため content_sha256 未登録（再照合時に登録）")
            else:
                rep.err(f"{ctx}: content_sha256 が必要（legacy以外で null 不可）")
        elif not (isinstance(sha, str) and SHA256_RE.match(sha)):
            rep.err(f"{ctx}: content_sha256 は64桁16進小文字")
        else:
            hash_by_id_rev[(qid, rev)].add(sha)
        if not is_nonempty_str(a.get("inspected_by")):
            rep.err(f"{ctx}: inspected_by が空")
        if a.get("inspector_model") is not None and not is_nonempty_str(a["inspector_model"]):
            rep.err(f"{ctx}: inspector_model は文字列か null")
        if as_date(a.get("inspected_at")) is None:
            rep.err(f"{ctx}: inspected_at（日付）が必要")
        _validate_choice_verification(a, ctx, rep, legacy=legacy)
        if a.get("verdict") == "accepted" and a.get("outside_candidates_checked") is not True:
            rep.err(f"{ctx}: outside_candidates_checked が true でない合格は無効（fail-closed）")
        check_sources(a.get("sources"), ctx, rep, required=not legacy)
        uv = a.get("unverified_items")
        if not isinstance(uv, list) or not all(isinstance(x, str) for x in uv):
            rep.err(f"{ctx}: unverified_items は文字列リスト（なければ []）")
        check_approval(a, ctx, rep)
        sup = a.get("supersedes")
        if sup is not None:
            if (not isinstance(sup, dict) or sup.get("id") != qid
                    or not is_int(sup.get("revision")) or sup["revision"] >= rev):
                rep.err(f"{ctx}: supersedes は同一id・より小さい revision の参照")
        a["_legacy"] = legacy
        records.append(a)
    for (qid, rev), hashes in hash_by_id_rev.items():
        if len(hashes) > 1:
            rep.err(f"accepted {qid} rev{rev}: 同一版に異なる content_sha256 の合格記録が複数")
    return records


def _validate_choice_verification(a: dict, ctx: str, rep: Report, *, legacy: bool) -> None:
    cv = a.get("choice_verification")
    if not isinstance(cv, list):
        rep.err(f"{ctx}: choice_verification はリストでなければならない")
        return
    if not cv:
        if legacy:
            rep.soft(f"{ctx}: legacy合格のため全選択肢検証結果が未登録")
        elif a.get("verdict") == "accepted":
            rep.err(f"{ctx}: 全選択肢分の検証結果が必要（第6節CI-7）")
        return
    indices, correct = [], []
    for i, entry in enumerate(cv):
        if not isinstance(entry, dict):
            rep.err(f"{ctx}: choice_verification[{i}] はマッピング")
            continue
        ci = entry.get("choice_index")
        if not is_int(ci) or not (0 <= ci <= 3):
            rep.err(f"{ctx}: choice_verification[{i}].choice_index は整数0..3")
            continue
        indices.append(ci)
        if entry.get("verdict") not in CHOICE_VERDICTS:
            rep.err(f"{ctx}: choice_verification[{i}].verdict が不正")
        elif entry["verdict"] == "correct":
            correct.append(ci)
        if not is_nonempty_str(entry.get("note")):
            rep.warn(f"{ctx}: choice_verification[{i}].note が空")
    if sorted(indices) != [0, 1, 2, 3]:
        rep.err(f"{ctx}: choice_verification は選択肢0..3を各1件含むこと")
    if a.get("verdict") == "accepted" and len(correct) != 1:
        rep.err(f"{ctx}: 合格記録で correct はちょうど1件（現在{len(correct)}件）")
    a["_correct_index"] = correct[0] if len(correct) == 1 else None


# ---------------------------------------------------------------- 横断・状態遷移
def cross_validate(quiz: dict, rejected: list, accepted: list, rep: Report) -> dict:
    accepted_ok = [a for a in accepted if a.get("verdict") == "accepted"]
    acc_by_id_rev = {(a["id"], a["revision"]): a for a in accepted_ok}
    acc_by_id: dict[str, list] = collections.defaultdict(list)
    for a in accepted_ok:
        acc_by_id[a["id"]].append(a)
    rej_by_id: dict[str, list] = collections.defaultdict(list)
    for r in rejected:
        rej_by_id[r["id"]].append(r)

    # 合格記録 verdict=rejected は棄却一覧にも記録（第6節）
    rej_keys = {(r["id"], r["revision"]) for r in rejected}
    for a in accepted:
        if a.get("verdict") == "rejected" and (a["id"], a["revision"]) not in rej_keys:
            rep.err(f"accepted {a['id']} rev{a['revision']}: verdict=rejected だが棄却記録がない")

    # 復活: 対応する新しい revision の合格記録が必須（第6節CI-4）
    for r in rejected:
        if r.get("status") == "revived" and isinstance(r.get("revival"), dict):
            rv = r["revival"].get("revision")
            if (r["id"], rv) not in acc_by_id_rev:
                rep.err(f"rejected {r['id']} rev{r['revision']}: 復活版 rev{rv} の合格記録がない")
        # status と導出状態の食い違い: 棄却より新しい合格があるのに revival 未追記
        if r.get("status") == "rejected":
            newer = [a for a in acc_by_id.get(r["id"], []) if a["revision"] > r["revision"]]
            # より新しい棄却記録（再棄却）がある場合はそちらが最新処置
            newer_rej = [x for x in rej_by_id[r["id"]] if x["revision"] > r["revision"]]
            if newer and not newer_rej:
                rep.err(f"rejected {r['id']} rev{r['revision']}: より新しい合格記録があるのに "
                        "status=rejected のまま（復活記録の追記漏れ）")

    # 出題正本: 最新処置が棄却でないこと、有効な合格記録があること（第6節CI-1,2）
    for qid, q in quiz.items():
        events = []  # (revision, date, kind)
        for r in rej_by_id.get(qid, []):
            events.append((r["revision"], as_date(r["rejection"].get("judged_at")) or dt.date.min,
                           "rejected"))
            if r.get("status") == "revived" and isinstance(r.get("revival"), dict):
                events.append((r["revival"]["revision"],
                               as_date(r["revival"].get("revived_at")) or dt.date.min, "revived"))
        for a in acc_by_id.get(qid, []):
            events.append((a["revision"], as_date(a.get("inspected_at")) or dt.date.min, "accepted"))
        if events:
            top_rev = max(e[0] for e in events)
            top = [e for e in events if e[0] == top_rev]
            top_date = max(e[1] for e in top)
            kinds = {e[2] for e in top if e[1] == top_date}
            if "rejected" in kinds and kinds != {"rejected"}:
                rep.err(f"quiz {qid}: rev{top_rev} で棄却と合格/復活が同日競合し最新処置を特定できない")
            elif kinds == {"rejected"}:
                rep.err(f"quiz {qid}: 最新処置が棄却（rev{top_rev}）なのに出題正本に存在する")
        _check_quiz_acceptance(qid, q, acc_by_id.get(qid, []), rep)

    # 孤立した合格記録（出題正本にも棄却履歴にもない）
    for a in accepted_ok:
        if a["id"] not in quiz and a["id"] not in rej_by_id:
            rep.warn(f"accepted {a['id']} rev{a['revision']}: 出題正本・棄却一覧のどちらにもない"
                     "（公開前合格か、移行漏れか要確認）")

    # 採番: 現役＋棄却横断の欠番警告と次番号（第3.1節、第6節CI-5）
    all_ids = set(quiz) | set(rej_by_id) | {a["id"] for a in accepted}
    by_genre: dict[str, set] = collections.defaultdict(set)
    for i in all_ids:
        if m := ID_RE.match(i or ""):
            by_genre[m.group(1)].add(int(m.group(2)))
    next_ids = {}
    for genre, nums in sorted(by_genre.items()):
        missing = [n for n in range(1, max(nums) + 1) if n not in nums]
        if missing:
            rep.warn(f"採番 {genre}: 欠番 {missing[:20]}{'...' if len(missing) > 20 else ''}"
                     "（棄却移行漏れ・未登録候補の可能性）")
        next_ids[genre] = next_id(genre, all_ids)

    # 棄却済みと同一問題文の再生成検出（第3.1節）
    quiz_texts = {re.sub(r"\s+", "", q.get("question", "")): qid for qid, q in quiz.items()}
    for r in rejected:
        if r.get("status") == "rejected":
            norm = re.sub(r"\s+", "", r.get("question", ""))
            if norm in quiz_texts and quiz_texts[norm] != r["id"]:
                rep.warn(f"rejected {r['id']}: 同一問題文が {quiz_texts[norm]} として出題中"
                         "（再生成の疑い。復活手続きで扱うこと）")
    return {"next_ids": next_ids, "known_ids": sorted(all_ids)}


def _check_quiz_acceptance(qid: str, q: dict, records: list, rep: Report) -> None:
    if not records:
        rep.soft(f"quiz {qid}: 合格記録がない（合格記録未整備）")
        return
    quiz_rev = q.get("revision")  # 現行 quiz-data には無い。その場合はハッシュで束縛する
    if is_int(quiz_rev):
        candidates = [a for a in records if a["revision"] == quiz_rev]
        if not candidates:
            rep.soft(f"quiz {qid} rev{quiz_rev}: 対応する revision の合格記録がない")
            return
    else:
        candidates = [max(records, key=lambda a: a["revision"])]
    a = candidates[-1]
    ctx = f"quiz {qid} / accepted rev{a['revision']}"
    if a.get("_legacy") or a.get("content_sha256") is None:
        rep.soft(f"{ctx}: legacy合格（根拠再照合・ハッシュ登録が未了）")
        return
    try:
        actual = content_sha256(q["question"], q["choices"], q["answer"], q["explanation"])
    except (KeyError, TypeError):
        return  # 構造エラーは validate_quiz で報告済み
    if actual != a["content_sha256"]:
        rep.err(f"{ctx}: content_sha256 不一致（内容変更後は revision+1 と再検品が必須）")
    ci = a.get("_correct_index")
    if ci is not None and ci != q.get("answer"):
        rep.err(f"{ctx}: 検品で correct とされた選択肢 {ci} と登録正解 {q.get('answer')} が不一致")


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--quiz", default="data/quiz-data.yaml")
    p.add_argument("--rejected", default="data/rejected-questions.yaml")
    p.add_argument("--accepted", default="data/accepted-records.yaml")
    p.add_argument("--phase", choices=["pre-migration", "migration", "strict"],
                   default="migration", help="移行期間の暫定運用段階（既定: migration）")
    p.add_argument("--warnings-as-errors", action="store_true")
    p.add_argument("--format", choices=["text", "json"], default="text")
    p.add_argument("--next-id", metavar="GENRE",
                   help="指定ジャンルの次ID（現役＋棄却横断の最大+1）を表示して終了")
    p.add_argument("--hash", action="store_true",
                   help="--quiz 内の全問題の content_sha256 を表示して終了（合格記録作成補助）")
    args = p.parse_args(argv)

    rep = Report(args.phase)
    quiz_data = load_yaml(Path(args.quiz), rep, required=True)
    rejected_data = load_yaml(Path(args.rejected), rep, required=True)
    accepted_data = load_yaml(Path(args.accepted), rep, required=True)
    quiz = validate_quiz(quiz_data, rep)
    rejected = validate_rejected(rejected_data, Path(args.rejected), rep)
    accepted = validate_accepted(accepted_data, Path(args.accepted), rep)
    summary = cross_validate(quiz, rejected, accepted, rep)

    if args.next_id:
        print(next_id(args.next_id, summary["known_ids"]))
        return 0 if not rep.errors else 1
    if args.hash:
        for qid in sorted(quiz):
            q = quiz[qid]
            print(qid, content_sha256(q["question"], q["choices"], q["answer"], q["explanation"]))
        return 0 if not rep.errors else 1

    counts = {"quiz": len(quiz), "rejected": len(rejected), "accepted": len(accepted),
              "phase": args.phase, "next_ids": summary["next_ids"]}
    if args.format == "json":
        print(json.dumps({"counts": counts, "errors": rep.errors,
                          "warnings": rep.warnings}, ensure_ascii=False, indent=2))
    else:
        print(f"phase={args.phase} quiz={counts['quiz']} "
              f"rejected={counts['rejected']} accepted={counts['accepted']}")
        print("next_ids:", ", ".join(f"{g}={v}" for g, v in summary["next_ids"].items()))
        for w in rep.warnings:
            print(f"WARN: {w}")
        for e in rep.errors:
            print(f"ERR: {e}")
        print(f"errors={len(rep.errors)} warnings={len(rep.warnings)}")
    if rep.errors or (args.warnings_as_errors and rep.warnings):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
