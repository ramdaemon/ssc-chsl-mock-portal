"""Package processed_papers/* into Hugging Face Dataset upload bundle (hf_bundle/).

Usage:
    python tools/package_for_hf.py
    python tools/package_for_hf.py --repo username/ssc-chsl-mock-papers
"""

from __future__ import annotations

import argparse
import datetime
import json
import re
import shutil
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
PROCESSED_DIR = ROOT_DIR / "processed_papers"
OUTPUT_DIR = ROOT_DIR / "hf_bundle"
SAFE_ID_RE = re.compile(r"^[a-z0-9]+(?:_[a-z0-9]+)*$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
HF_REPO_RE = re.compile(r"^[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+$")
ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
ALLOWED_TIERS = {"Tier-I", "Tier-II"}
ALLOWED_PAPER_TYPES = {"official", "similar", "custom"}


def validate_safe_diagram(folder: Path, folder_root: Path, rel_path: object, context: str) -> None:
    if not isinstance(rel_path, str):
        raise ValueError(f"{folder.name}: {context} diagram must be a relative file path string")
    cleaned = rel_path.strip().replace("\\", "/")
    if not cleaned or cleaned.startswith("/") or ".." in cleaned.split("/"):
        raise ValueError(f"{folder.name}: unsafe {context} diagram path '{rel_path}'")
    if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", cleaned) or cleaned.startswith("//"):
        raise ValueError(f"{folder.name}: external/data URI not allowed in dataset ({context}: '{rel_path}')")

    target = (folder / cleaned).resolve()
    if not target.is_relative_to(folder_root):
        raise ValueError(f"{folder.name}: {context} diagram escapes paper directory ('{rel_path}')")
    if target.is_symlink():
        raise ValueError(f"{folder.name}: symlink not allowed for {context} diagram ('{rel_path}')")
    if target.suffix.lower() not in ALLOWED_IMAGE_EXTS:
        raise ValueError(f"{folder.name}: unsupported {context} diagram format '{target.suffix}' (raster images only)")
    if not target.is_file():
        raise FileNotFoundError(f"{folder.name}: missing {context} diagram {rel_path}")


def validate_paper_folder(folder: Path) -> dict:
    folder_root = folder.resolve()
    q_path = folder / "questions.json"
    if q_path.is_symlink():
        raise ValueError(f"{folder.name}: questions.json cannot be a symlink")
    if not q_path.is_file():
        raise FileNotFoundError(f"Missing questions.json in {folder}")

    doc = json.loads(q_path.read_text(encoding="utf-8"))
    if doc.get("schema_version") != "1.0":
        raise ValueError(f"{folder.name}: expected schema_version '1.0'")

    meta = doc.get("metadata")
    questions = doc.get("questions")
    if not isinstance(meta, dict) or not isinstance(questions, list) or not questions:
        raise ValueError(f"{folder.name}: invalid metadata or empty questions array")

    for req_meta in ("paper_id", "title", "exam_name", "exam_year", "tier", "exam_date", "paper_type", "sections"):
        if not meta.get(req_meta):
            raise ValueError(f"{folder.name}: missing metadata.{req_meta}")

    if meta["paper_id"] != folder.name:
        raise ValueError(f"{folder.name}: metadata.paper_id ('{meta['paper_id']}') must match folder name")
    if not isinstance(meta["exam_year"], int) or not (2010 <= meta["exam_year"] <= 2050):
        raise ValueError(f"{folder.name}: invalid metadata.exam_year")
    if meta["tier"] not in ALLOWED_TIERS:
        raise ValueError(f"{folder.name}: invalid metadata.tier '{meta['tier']}'")
    if "shift" not in meta or meta["shift"] not in (1, 2, 3, 4, None):
        raise ValueError(f"{folder.name}: metadata.shift must be 1..4 or null")
    if not isinstance(meta["exam_date"], str) or not DATE_RE.match(meta["exam_date"]):
        raise ValueError(f"{folder.name}: invalid metadata.exam_date '{meta.get('exam_date')}' (expected YYYY-MM-DD)")
    if "exam_time" not in meta or (meta["exam_time"] is not None and not isinstance(meta["exam_time"], str)):
        raise ValueError(f"{folder.name}: metadata.exam_time must be a string or null")
    if meta["paper_type"] not in ALLOWED_PAPER_TYPES:
        raise ValueError(f"{folder.name}: invalid metadata.paper_type '{meta['paper_type']}'")

    sec_durs = meta.get("section_durations")
    if sec_durs is not None:
        if not isinstance(sec_durs, dict) or any(
            not isinstance(v, (int, float)) or v <= 0 for v in sec_durs.values()
        ):
            raise ValueError(f"{folder.name}: invalid metadata.section_durations")

    for idx, q in enumerate(questions, 1):
        if not isinstance(q, dict):
            raise ValueError(f"{folder.name}: question {idx} must be an object")
        opts = q.get("options")
        if not isinstance(opts, list) or len(opts) != 4:
            raise ValueError(f"{folder.name}: question {idx} must have 4 options")
        if q.get("correct_option") not in (1, 2, 3, 4):
            raise ValueError(f"{folder.name}: question {idx} has invalid correct_option")

        diag = q.get("diagram")
        if diag:
            validate_safe_diagram(folder, folder_root, diag, f"question {idx}")

        for opt_idx, o in enumerate(opts, 1):
            od = o.get("diagram") if isinstance(o, dict) else None
            if od:
                validate_safe_diagram(folder, folder_root, od, f"question {idx} option {opt_idx}")

    return doc


def package_papers(repo_slug: str) -> dict:
    if repo_slug:
        if not HF_REPO_RE.match(repo_slug) or ".." in repo_slug.split("/"):
            raise ValueError(f"Invalid Hugging Face dataset repo slug: {repo_slug}")

    if not PROCESSED_DIR.is_dir():
        raise FileNotFoundError(f"Missing {PROCESSED_DIR}")

    papers_out = OUTPUT_DIR / "papers"
    papers_out.mkdir(parents=True, exist_ok=True)

    catalog_entries = []
    seen_identities = {}

    for sub in sorted(PROCESSED_DIR.iterdir(), key=lambda p: p.name.lower()):
        if sub.is_symlink() or not sub.is_dir():
            continue
        if not SAFE_ID_RE.match(sub.name) or sub.name in (".", ".."):
            raise ValueError(f"Unsafe paper folder name: {sub.name}")

        doc = validate_paper_folder(sub)
        meta = doc["metadata"]
        questions = doc["questions"]
        sections = meta.get("sections") or sorted({q.get("section") for q in questions if q.get("section")})

        identity_key = (
            meta["exam_date"],
            meta.get("shift"),
            (meta.get("exam_time") or "").strip().lower(),
            meta["paper_type"],
            meta["tier"],
        )
        if identity_key in seen_identities:
            raise ValueError(
                f"Duplicate paper identity {identity_key} between '{seen_identities[identity_key]}' and '{sub.name}'"
            )
        seen_identities[identity_key] = sub.name

        zip_rel = f"papers/{sub.name}.zip"
        zip_path = OUTPUT_DIR / zip_rel
        sub_root = sub.resolve()

        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
            for item in sorted(sub.rglob("*")):
                if item.is_symlink():
                    raise ValueError(f"{sub.name}: symlink not allowed inside packaged paper ({item})")
                if item.is_file():
                    resolved_item = item.resolve()
                    if not resolved_item.is_relative_to(sub_root):
                        raise ValueError(f"{sub.name}: file escapes paper root ({item})")
                    if item.name != "questions.json" and item.suffix.lower() not in ALLOWED_IMAGE_EXTS:
                        raise ValueError(f"{sub.name}: unsupported asset type in paper folder ({item.name})")
                    arcname = f"{sub.name}/{item.relative_to(sub).as_posix()}"
                    zf.write(item, arcname)

        size_bytes = zip_path.stat().st_size
        title = str(meta["title"])
        duration_minutes = int(meta.get("duration_minutes", 60))
        marks_correct = float(meta.get("marks_correct", 2))
        marks_wrong = float(meta.get("marks_wrong", 0.5))

        catalog_entries.append(
            {
                "id": sub.name,
                "title": title,
                "exam_name": str(meta["exam_name"]),
                "exam_year": int(meta["exam_year"]),
                "tier": str(meta["tier"]),
                "shift": meta["shift"],
                "paper_type": str(meta["paper_type"]),
                "language": str(meta.get("language") or "English"),
                "exam_date": str(meta["exam_date"]),
                "exam_time": str(meta["exam_time"] or ""),
                "total_questions": int(len(questions)),
                "section_count": int(len(sections)),
                "duration_minutes": duration_minutes,
                "marks_correct": int(marks_correct) if marks_correct.is_integer() else marks_correct,
                "marks_wrong": int(marks_wrong) if marks_wrong.is_integer() else marks_wrong,
                "size_bytes": int(size_bytes),
                "zip_path": zip_rel,
            }
        )

    catalog_entries.sort(
        key=lambda e: (e.get("exam_date") or "9999-99-99", e["shift"] if e["shift"] is not None else 99, e["id"])
    )

    catalog = {
        "schema_version": "1.0",
        "updated_at": datetime.date.today().isoformat(),
        "repo": repo_slug,
        "papers": catalog_entries,
    }

    (OUTPUT_DIR / "catalog.json").write_text(
        json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    for sync_name in ("paper.schema.json", "PAPER_FORMAT.md"):
        src_doc = ROOT_DIR / sync_name
        if src_doc.is_file():
            shutil.copyfile(src_doc, OUTPUT_DIR / sync_name)
    write_dataset_readme(catalog_entries, repo_slug)
    return catalog


def _md_cell(value: object) -> str:
    return str(value).replace("\r", " ").replace("\n", " ").replace("|", "\\|").strip()


def write_dataset_readme(entries: list[dict], repo_slug: str) -> None:
    rows = "\n".join(
        f"| `{_md_cell(e['id'])}` | {_md_cell(e['title'])} | {_md_cell(e['exam_date'])} | {_md_cell(e['exam_time'] or ('Shift ' + str(e['shift']) if e.get('shift') else '—'))} | {e['total_questions']} | {round(e['size_bytes'] / 1024, 1)} KB | `{_md_cell(e['zip_path'])}` |"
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

| ID | Title | Date | Timing | Questions | Size | File |
| --- | --- | --- | --- | ---: | ---: | --- |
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
