"""Reduce raw Whisper differences to a focused manual-review candidate list."""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from pathlib import Path


ROOT = Path("result/whisper-audit-2pct")
RESULTS = ROOT / "results.jsonl"
CANDIDATES = ROOT / "review-candidates.jsonl"
REPORT = ROOT / "report.md"


def is_repetition(text: str) -> bool:
    if len(text) < 40:
        return False
    compact = re.sub(r"\W+", "", text.casefold())
    if not compact:
        return True
    if Counter(compact).most_common(1)[0][1] / len(compact) >= 0.55:
        return True
    tokens = re.findall(r"\w+", text.casefold())
    return bool(tokens) and Counter(tokens).most_common(1)[0][1] / len(tokens) >= 0.55


def main() -> None:
    rows = [json.loads(line) for line in RESULTS.open(encoding="utf-8") if line.strip()]
    candidates = []
    reasons = Counter()
    for row in rows:
        reference = row["normalized_reference"]
        whisper = row["normalized_whisper"]
        raw_reference = row["transcription"]
        ratio = SequenceMatcher(None, reference, whisper, autojunk=False).ratio()
        row["sequence_similarity"] = ratio

        placeholder = bool(re.search(r"[#{}]|(?:PLAYER|MATE)AVATAR|SEXPRO|NICKNAME", raw_reference))
        stage_direction = raw_reference.strip().startswith(("(", "（"))
        contained = bool(reference and whisper and (reference in whisper or whisper in reference))
        repetition = is_repetition(row["whisper_transcription"])
        if placeholder:
            reasons["placeholder"] += 1
        elif stage_direction:
            reasons["stage_direction"] += 1
        elif contained:
            reasons["one_text_contains_the_other"] += 1
        elif repetition:
            reasons["whisper_repetition"] += 1
        elif row["cer"] <= 0.40:
            reasons["cer_at_most_0.40"] += 1
        elif len(reference) < 6:
            reasons["short_reference"] += 1
        elif ratio >= 0.50:
            reasons["similar_despite_edits"] += 1
        else:
            reasons["manual_review_candidate"] += 1
            candidates.append(row)

    candidates.sort(key=lambda row: (row["sequence_similarity"], -len(row["normalized_reference"])))
    with CANDIDATES.open("w", encoding="utf-8", newline="\n") as output:
        for row in candidates:
            output.write(json.dumps(row, ensure_ascii=False) + "\n")

    class_counts = Counter(row["classification"] for row in rows)
    by_language = defaultdict(Counter)
    for row in rows:
        by_language[row["language"]][row["classification"]] += 1
    candidate_languages = Counter(row["language"] for row in candidates)
    lines = [
        "# Whisper 2% audit",
        "",
        f"- Audited: {len(rows):,}",
        f"- Exact: {class_counts['exact']:,}",
        f"- Close (CER <= 0.15): {class_counts['close']:,}",
        f"- Review (CER <= 0.40): {class_counts['review']:,}",
        f"- Suspect by raw CER: {class_counts['suspect']:,}",
        f"- Focused manual-review candidates after automatic false-positive filters: {len(candidates):,}",
        "",
        "## Per-language raw comparison",
        "",
        "| Language | Exact | Close | Review | Suspect | Focused candidates |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for language in ("Chinese", "English(US)", "Japanese", "Korean"):
        counts = by_language[language]
        lines.append(
            f"| {language} | {counts['exact']:,} | {counts['close']:,} | "
            f"{counts['review']:,} | {counts['suspect']:,} | {candidate_languages[language]:,} |"
        )
    lines.extend(["", "## Filter routing", ""])
    for reason, count in reasons.most_common():
        lines.append(f"- {reason}: {count:,}")
    lines.extend(
        [
            "",
            "Whisper differences are evidence, not ground truth. Focused candidates still require game config/TextMap verification.",
            "",
        ]
    )
    REPORT.write_text("\n".join(lines), encoding="utf-8")
    print(REPORT.read_text(encoding="utf-8"))
    print(f"Wrote {CANDIDATES}")


if __name__ == "__main__":
    main()
