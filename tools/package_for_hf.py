"""Package processed_papers/* into Hugging Face Dataset upload bundle (hf_bundle/).

Usage:
    python tools/package_for_hf.py
    python tools/package_for_hf.py --repo username/ssc-chsl-mock-papers
"""

from __future__ import annotations

import argparse
import datetime
import json
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
PROCESSED_DIR = ROOT_DIR / "processed_papers"
OUTPUT_DIR = ROOT_DIR / "hf_bundle"


def validate_paper_folder(folder: Path) -> dict:
    q_path = folder / "questions.json"
    if not q_path.is_file():
        raise FileNotFoundError(f"Missing questions.json in {folder}")

    doc = json.loads(q_path.read_text(encoding="utf-8"))
    if doc.get("schema_version") != "1.0":
        raise ValueError(f"{folder.name}: expected schema_version '1.0'")

    meta = doc.get("metadata")
    questions = doc.get("questions")
    if not isinstance(meta, dict) or not isinstance(questions, list) or not questions:
        raise ValueError(f"{folder.name}: invalid metadata or empty questions array")

    for req_meta in ("exam_name", "exam_date"):
        if not meta.get(req_meta):
            raise ValueError(f"{folder.name}: missing metadata.{req_meta}")

    for idx, q in enumerate(questions, 1):
        opts = q.get("options")
        if not isinstance(opts, list) or len(opts) != 4:
            raise ValueError(f"{folder.name}: question {idx} must have 4 options")
        if q.get("correct_option") not in (1, 2, 3, 4):
            raise ValueError(f"{folder.name}: question {idx} has invalid correct_option")

        diag = q.get("diagram")
        if diag and not (folder / diag).is_file():
            raise FileNotFoundError(f"{folder.name}: missing question diagram {diag}")

        for o in opts:
            od = o.get("diagram") if isinstance(o, dict) else None
            if od and not (folder / od).is_file():
                raise FileNotFoundError(f"{folder.name}: missing option diagram {od}")

    return doc


def package_papers(repo_slug: str) -> dict:
    if not PROCESSED_DIR.is_dir():
        raise FileNotFoundError(f"Missing {PROCESSED_DIR}")

    papers_out = OUTPUT_DIR / "papers"
    papers_out.mkdir(parents=True, exist_ok=True)

    catalog_entries = []

    for sub in sorted(PROCESSED_DIR.iterdir(), key=lambda p: p.name.lower()):
        if not sub.is_dir():
            continue

        doc = validate_paper_folder(sub)
        meta = doc["metadata"]
        questions = doc["questions"]
        sections = meta.get("sections") or sorted({q.get("section") for q in questions if q.get("section")})

        zip_rel = f"papers/{sub.name}.zip"
        zip_path = OUTPUT_DIR / zip_rel

        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
            for item in sorted(sub.rglob("*")):
                if item.is_file():
                    arcname = f"{sub.name}/{item.relative_to(sub).as_posix()}"
                    zf.write(item, arcname)

        size_bytes = zip_path.stat().st_size
        title = meta.get("title") or f"{meta.get('exam_name')} — {meta.get('exam_date')}"

        catalog_entries.append(
            {
                "id": sub.name,
                "title": title,
                "exam_name": meta.get("exam_name", ""),
                "exam_date": meta.get("exam_date", ""),
                "exam_time": meta.get("exam_time", ""),
                "total_questions": len(questions),
                "section_count": len(sections),
                "duration_minutes": meta.get("duration_minutes", 60),
                "marks_correct": meta.get("marks_correct", 2),
                "marks_wrong": meta.get("marks_wrong", 0.5),
                "size_bytes": size_bytes,
                "zip_path": zip_rel,
            }
        )

    catalog_entries.sort(key=lambda e: (e.get("exam_date") or "9999-99-99", e["id"]))

    catalog = {
        "schema_version": "1.0",
        "updated_at": datetime.date.today().isoformat(),
        "repo": repo_slug,
        "papers": catalog_entries,
    }

    (OUTPUT_DIR / "catalog.json").write_text(
        json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    write_dataset_readme(catalog_entries, repo_slug)
    return catalog


def write_dataset_readme(entries: list[dict], repo_slug: str) -> None:
    rows = "\n".join(
        f"| `{e['id']}` | {e['title']} | {e['exam_date']} | {e['total_questions']} | {round(e['size_bytes'] / 1024, 1)} KB | `{e['zip_path']}` |"
        for e in entries
    )

    repo_display = repo_slug or "<your-hf-username>/<your-dataset-repo>"
    readme = f"""---
pretty_name: SSC CHSL Mock Test Paper Packs
task_categories:
  - question-answering
language:
  - en
tags:
  - ssc-chsl
  - mock-test
  - exam-prep
---

# SSC CHSL Mock Test Paper Packs

Structured previous-year SSC CHSL Tier-I mock test `.zip` packs (`questions.json` + `diagrams/`) formatted for the 100% client-side **SSC CHSL Tier-I Mock Test Portal**.

## Available Shifts ({len(entries)})

| ID | Title | Date | Questions | Size | File |
| --- | --- | --- | ---: | ---: | --- |
{rows}

## How to Use
1. Open the **SSC CHSL Tier-I Mock Test Portal** in your browser.
2. Enter `{repo_display}` in the **Hugging Face Catalog** section and click **Load Paper** on any shift (or download a `.zip` from `papers/` and drop it onto the portal).
"""
    (OUTPUT_DIR / "README.md").write_text(readme, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="Package processed papers for Hugging Face Datasets.")
    parser.add_argument("--repo", default="", help="Optional Hugging Face dataset slug (owner/dataset)")
    args = parser.parse_args()

    catalog = package_papers(args.repo.strip())
    total_kb = sum(p["size_bytes"] for p in catalog["papers"]) / 1024
    print(f"Packaged {len(catalog['papers'])} paper(s) into {OUTPUT_DIR} ({total_kb:.1f} KB total).")


if __name__ == "__main__":
    main()
