# Standardized Paper Format (v1.0)

To add a new mock test paper and have it **automatically listed** in the portal:

## 1. Folder Layout

Create a subfolder inside `processed_papers/` with any unique folder name:

```text
processed_papers/
  ssc_chsl_2023_03_09_shift1/
    questions.json          <-- Required filename
    diagrams/               <-- Optional images folder (or images/)
      gi_q05_question.png
      gi_q09_opt1.png
      ...
```

> **Note:** Launch the site using `Open Mock Test.bat` (or any static server with directory listing enabled). Any folder placed in `processed_papers/` containing `questions.json` is detected automatically on page load or when clicking **Refresh** in the top bar.

---

## 2. `questions.json` Format

```json
{
  "schema_version": "1.0",
  "metadata": {
    "paper_id": "ssc_chsl_2023_03_09_shift1",
    "title": "SSC CHSL 2022 Tier-I — 09 Mar 2023 (Shift 1)",
    "exam_name": "Combined Higher Secondary Level Examination Tier I 2022",
    "exam_year": 2022,
    "tier": "Tier-I",
    "shift": 1,
    "subject": "CHSL Exam 2022 Tier I",
    "language": "English",
    "paper_type": "official",
    "exam_date": "2023-03-09",
    "exam_time": "09:00 AM - 10:00 AM",
    "source_file": "SSC-CHSL-Question-Paper-2022-PDF-in-English--09-03-2023-S1-1.pdf",
    "total_questions": 100,
    "duration_minutes": 60,
    "marks_correct": 2,
    "marks_wrong": 0.5,
    "sections": [
      "English Language (Basic Knowledge)",
      "General Intelligence",
      "Quantitative Aptitude (Basic Arithmetic Skill)",
      "General Awareness"
    ]
  },
  "questions": [
    {
      "id": "q_001",
      "section": "English Language (Basic Knowledge)",
      "question_number": 1,
      "question_text": "Select the most appropriate word to fill in the blank.\nAround one hundred ______ participated.",
      "passage": null,
      "diagram": null,
      "options": [
        { "index": 1, "text": "clever", "diagram": null },
        { "index": 2, "text": "talents", "diagram": null },
        { "index": 3, "text": "delegates", "diagram": null },
        { "index": 4, "text": "intelligent", "diagram": null }
      ],
      "correct_option": 3,
      "explanation": "Optional solution note shown after checking or submitting."
    },
    {
      "id": "q_034",
      "section": "General Intelligence",
      "question_number": 9,
      "question_text": "Select the option figure in which the given figure is embedded.",
      "passage": null,
      "diagram": "diagrams/gi_q09_question.png",
      "options": [
        { "index": 1, "text": null, "diagram": "diagrams/gi_q09_opt1.png" },
        { "index": 2, "text": null, "diagram": "diagrams/gi_q09_opt2.png" },
        { "index": 3, "text": null, "diagram": "diagrams/gi_q09_opt3.png" },
        { "index": 4, "text": null, "diagram": "diagrams/gi_q09_opt4.png" }
      ],
      "correct_option": 1,
      "explanation": null
    }
  ]
}
```

### Field Notes
- **`metadata.paper_id`**: Unique lowercase ID matching the folder/ZIP name (`ssc_chsl_<YYYY>_<MM>_<DD>_shift<N>`, or append `_similar` for Similar Papers, or `ssc_chsl_tier2_<YYYY>_<MM>_<DD>_shift<N>` for Tier-II).
- **`metadata.title`**: Display title (`"SSC CHSL <Exam Year> <Tier> — <DD Mon YYYY> (Shift <N>)"`; include `, Similar Paper` for similar/mock PDFs).
- **`metadata.exam_year`**, **`tier`**, **`shift`**, **`paper_type`**, **`language`**: Required unique-identification fields (`paper_type`: `"official"` | `"similar"` | `"custom"`).
- **`metadata.exam_time`**: Exact shift window from the PDF header (e.g. `"09:00 AM - 10:00 AM"`, `"11:45 AM - 12:45 PM"`, `"02:30 PM - 03:30 PM"`, `"05:15 PM - 06:15 PM"`, `"10:00 AM - 11:00 AM"`). Set to `null` if the PDF (e.g. a Similar Paper) does not state a shift clock time—never guess.
- **`metadata.duration_minutes`**, **`section_durations`** *(optional)*, **`marks_correct`**, **`marks_wrong`**: Defaults to `60` min (`section_durations` splits equally when omitted), `+2`, `-0.5`.
- **`questions[].passage`**: Include the full passage text on each cloze/comprehension question, or `null`.
- **`questions[].diagram` / `options[].diagram`**: Relative path inside that paper's folder (e.g. `"diagrams/fig1.png"`).
- **`questions[].correct_option`**: `1`-indexed (`1`, `2`, `3`, or `4`).
- **`questions[].explanation`**: Optional explanation shown in Practice Mode after clicking **Check Answer** and in **Solutions & Response Review**.
