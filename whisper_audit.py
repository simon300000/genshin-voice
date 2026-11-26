"""Deterministic, resumable Whisper audit for result/metadata.jsonl."""

from __future__ import annotations

import argparse
import json
import math
import random
import time
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

import torch
import whisper


LANGUAGE_CODES = {
    "Chinese": "zh",
    "English(US)": "en",
    "Japanese": "ja",
    "Korean": "ko",
}


def has_text(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).casefold()
    return "".join(ch for ch in text if ch.isalnum())


def edit_distance(left: str, right: str) -> int:
    if len(left) < len(right):
        left, right = right, left
    previous = list(range(len(right) + 1))
    for i, left_char in enumerate(left, 1):
        current = [i]
        for j, right_char in enumerate(right, 1):
            current.append(
                min(
                    current[-1] + 1,
                    previous[j] + 1,
                    previous[j - 1] + (left_char != right_char),
                )
            )
        previous = current
    return previous[-1]


def classification(cer: float, exact: bool) -> str:
    if exact:
        return "exact"
    if cer <= 0.15:
        return "close"
    if cer <= 0.40:
        return "review"
    return "suspect"


def count_eligible(metadata_path: Path) -> Counter[str]:
    counts: Counter[str] = Counter()
    with metadata_path.open(encoding="utf-8") as source:
        for line in source:
            row = json.loads(line)
            if has_text(row.get("transcription")) and row.get("language") in LANGUAGE_CODES:
                counts[row["language"]] += 1
    return counts


def create_sample(metadata_path: Path, sample_path: Path, rate: float, seed: int) -> list[dict]:
    counts = count_eligible(metadata_path)
    targets = {language: round(count * rate) for language, count in counts.items()}
    reservoirs: dict[str, list[dict]] = defaultdict(list)
    seen: Counter[str] = Counter()
    rngs = {language: random.Random(f"{seed}:{language}") for language in targets}

    with metadata_path.open(encoding="utf-8") as source:
        for line in source:
            row = json.loads(line)
            language = row.get("language")
            if not has_text(row.get("transcription")) or language not in targets:
                continue
            seen[language] += 1
            compact = {
                "filename": row["filename"],
                "transcription": row["transcription"],
                "language": language,
                "speaker": row.get("speaker", ""),
                "gameTrigger": row.get("gameTrigger", ""),
                "inGameFilename": row.get("inGameFilename", ""),
            }
            bucket = reservoirs[language]
            target = targets[language]
            if len(bucket) < target:
                bucket.append(compact)
            else:
                replace_at = rngs[language].randrange(seen[language])
                if replace_at < target:
                    bucket[replace_at] = compact

    sample = [row for language in sorted(reservoirs) for row in reservoirs[language]]
    random.Random(seed).shuffle(sample)
    sample_path.parent.mkdir(parents=True, exist_ok=True)
    with sample_path.open("w", encoding="utf-8", newline="\n") as output:
        for index, row in enumerate(sample):
            output.write(json.dumps({"sample_index": index, **row}, ensure_ascii=False) + "\n")
    print(f"Created {sample_path} with {len(sample)} rows; targets={targets}", flush=True)
    return [{"sample_index": index, **row} for index, row in enumerate(sample)]


def load_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8") as source:
        return [json.loads(line) for line in source if line.strip()]


def write_summary(path: Path, results: list[dict], expected: int, elapsed: float) -> None:
    by_class = Counter(row["classification"] for row in results if "classification" in row)
    by_language: dict[str, Counter[str]] = defaultdict(Counter)
    for row in results:
        by_language[row.get("language", "unknown")][row.get("classification", "error")] += 1
    cer_values = sorted(row["cer"] for row in results if "cer" in row)
    summary = {
        "expected": expected,
        "completed": len(results),
        "classifications": dict(by_class),
        "by_language": {key: dict(value) for key, value in sorted(by_language.items())},
        "mean_cer": sum(cer_values) / len(cer_values) if cer_values else None,
        "median_cer": cer_values[len(cer_values) // 2] if cer_values else None,
        "elapsed_seconds_this_run": elapsed,
        "note": "Whisper is audit evidence only; review high-CER rows against game configs/TextMaps.",
    }
    path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--metadata", type=Path, default=Path("result/metadata.jsonl"))
    parser.add_argument("--result-root", type=Path, default=Path("result"))
    parser.add_argument("--output-dir", type=Path, default=Path("result/whisper-audit-2pct"))
    parser.add_argument("--rate", type=float, default=0.02)
    parser.add_argument("--seed", type=int, default=20260716)
    parser.add_argument("--model", default="turbo")
    parser.add_argument("--limit", type=int)
    args = parser.parse_args()

    if not torch.cuda.is_available():
        raise SystemExit("CUDA is unavailable in this Python environment")

    args.output_dir.mkdir(parents=True, exist_ok=True)
    sample_path = args.output_dir / "sample.jsonl"
    results_path = args.output_dir / "results.jsonl"
    summary_path = args.output_dir / "summary.json"
    sample = load_jsonl(sample_path)
    if not sample:
        sample = create_sample(args.metadata, sample_path, args.rate, args.seed)

    previous_results = load_jsonl(results_path)
    completed = {row["sample_index"] for row in previous_results}
    pending = [row for row in sample if row["sample_index"] not in completed]
    if args.limit is not None:
        pending = pending[: args.limit]

    print(
        f"Loading Whisper {args.model} on {torch.cuda.get_device_name(0)} using default model cache",
        flush=True,
    )
    model = whisper.load_model(args.model, device="cuda")
    started = time.perf_counter()
    mode = "a" if results_path.exists() else "w"
    with results_path.open(mode, encoding="utf-8", newline="\n") as output:
        for position, row in enumerate(pending, 1):
            item_started = time.perf_counter()
            try:
                audio_path = args.result_root / row["filename"]
                result = model.transcribe(
                    str(audio_path),
                    language=LANGUAGE_CODES[row["language"]],
                    task="transcribe",
                    temperature=0.0,
                    condition_on_previous_text=False,
                    fp16=True,
                    verbose=None,
                )
                reference = normalize(row["transcription"])
                hypothesis = normalize(result["text"])
                distance = edit_distance(reference, hypothesis)
                cer = distance / max(len(reference), 1)
                record = {
                    **row,
                    "whisper_transcription": result["text"].strip(),
                    "normalized_reference": reference,
                    "normalized_whisper": hypothesis,
                    "edit_distance": distance,
                    "cer": cer,
                    "classification": classification(cer, reference == hypothesis),
                    "duration_seconds": time.perf_counter() - item_started,
                }
            except Exception as error:
                record = {**row, "error": repr(error), "duration_seconds": time.perf_counter() - item_started}
            output.write(json.dumps(record, ensure_ascii=False) + "\n")
            output.flush()
            if position == 1 or position % 25 == 0 or position == len(pending):
                seconds = time.perf_counter() - started
                rate = position / seconds if seconds else 0
                print(
                    f"run={position}/{len(pending)} total={len(completed) + position}/{len(sample)} "
                    f"rate={rate:.2f} files/s",
                    flush=True,
                )

    all_results = load_jsonl(results_path)
    write_summary(summary_path, all_results, len(sample), time.perf_counter() - started)
    print(f"Wrote {results_path} and {summary_path}", flush=True)


if __name__ == "__main__":
    main()
