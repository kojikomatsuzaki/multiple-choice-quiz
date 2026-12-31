#!/usr/bin/env python3
"""Validate data/quiz-data.yaml against development-standards v2.0.0 and quiz quality rules."""

import collections
import re
import sys
import yaml


class UniqueKeyLoader(yaml.SafeLoader):
    """YAML SafeLoader that rejects duplicate keys (development-standards §6)."""


def _construct_mapping(loader, node, deep=False):
    mapping = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in mapping:
            raise ValueError(f"Duplicate YAML key detected: {key!r} (line {key_node.start_mark.line + 1})")
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


UniqueKeyLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
    _construct_mapping,
)


def validate_file(path: str) -> int:
    raw = open(path, "rb").read()
    errors = []
    warnings = []

    if raw.startswith(b"\xef\xbb\xbf"):
        errors.append("UTF-8 BOM is not allowed.")
    if b"\r\n" in raw:
        errors.append("CRLF line endings are not allowed; use LF.")
    if not raw.endswith(b"\n"):
        errors.append("File must end with a trailing newline.")

    text = raw.decode("utf-8")
    if "\t" in text:
        errors.append("Tab characters are not allowed in YAML; use 2-space indent.")

    try:
        data = yaml.load(text, Loader=UniqueKeyLoader)
    except Exception as exc:
        print(f"ERROR: Failed to parse YAML: {exc}")
        return 1

    if not isinstance(data, dict):
        print("ERROR: YAML root must be a mapping.")
        return 1

    genres = data.get("genres")
    questions = data.get("questions")
    if not isinstance(genres, list) or not genres:
        errors.append("genres must be a non-empty list.")
    if not isinstance(questions, list) or not questions:
        errors.append("questions must be a non-empty list.")

    genre_ids = set()
    for idx, g in enumerate(genres or []):
        gid = g.get("id") if isinstance(g, dict) else None
        if not isinstance(gid, str) or not gid.strip():
            errors.append(f"genres[{idx}]: missing string id")
        elif gid in genre_ids:
            errors.append(f"genres[{idx}]: duplicate genre id {gid!r}")
        else:
            genre_ids.add(gid)

    q_ids = set()
    q_texts = set()
    counts = collections.Counter()

    for idx, q in enumerate(questions or []):
        if not isinstance(q, dict):
            errors.append(f"questions[{idx}]: entry must be a mapping")
            continue
        qid = q.get("id")
        if not isinstance(qid, str) or not qid.strip():
            errors.append(f"questions[{idx}]: missing string id")
        elif qid in q_ids:
            errors.append(f"questions[{idx}]: duplicate question id {qid!r}")
        else:
            q_ids.add(qid)

        genre = q.get("genre")
        if genre not in genre_ids:
            errors.append(f"{qid}: unknown genre {genre!r}")
        else:
            counts[genre] += 1

        diff = q.get("difficulty")
        if not isinstance(diff, int) or diff < 1:
            errors.append(f"{qid}: difficulty must be integer >= 1")

        qtext = q.get("question")
        if not isinstance(qtext, str) or not qtext.strip():
            errors.append(f"{qid}: empty question")
        else:
            norm = re.sub(r"\s+", "", qtext)
            if norm in q_texts:
                errors.append(f"{qid}: duplicate question text")
            q_texts.add(norm)

        choices = q.get("choices")
        if not isinstance(choices, list) or len(choices) != 4:
            errors.append(f"{qid}: choices must have exactly 4 items")
        else:
            if len(set(choices)) != 4:
                errors.append(f"{qid}: duplicate choices within question")
            # Check one-sided parenthetical hint on correct answer
            ans_idx = q.get("answer", 0)
            if isinstance(ans_idx, int) and 0 <= ans_idx < 4:
                ans_text = str(choices[ans_idx])
                others = [str(c) for i, c in enumerate(choices) if i != ans_idx]
                if re.search(r"[（(]", ans_text) and not any(re.search(r"[（(]", o) for o in others):
                    warnings.append(f"{qid}: only correct answer has parenthetical text: {ans_text}")

        ans = q.get("answer")
        if not isinstance(ans, int) or not (0 <= ans <= 3):
            errors.append(f"{qid}: answer must be integer 0..3")

        for stat_key in ("asked_count", "correct_count"):
            val = q.get(stat_key, 0)
            if not isinstance(val, int) or val < 0:
                errors.append(f"{qid}: {stat_key} must be integer >= 0")

    print(f"Checked {path}: {len(genre_ids)} genres, {len(questions or [])} questions.")
    for gid in sorted(counts):
        print(f"  - {gid}: {counts[gid]}")

    if warnings:
        print(f"WARNINGS ({len(warnings)}):")
        for w in warnings[:20]:
            print(f"  WARN: {w}")

    if errors:
        print(f"ERRORS ({len(errors)}):")
        for e in errors[:30]:
            print(f"  ERR: {e}")
        return 1

    print("OK: All YAML schema and quality checks passed.")
    return 0


if __name__ == "__main__":
    target = sys.argv[1] if len(sys.argv) > 1 else "data/quiz-data.yaml"
    sys.exit(validate_file(target))
