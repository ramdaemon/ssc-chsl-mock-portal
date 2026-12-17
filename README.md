# SSC CHSL Tier-I Mock Test Portal (100% Client-Side)

A lightweight, **100% client-side** Computer-Based Test (CBT) mock portal built with pure HTML, CSS, and JavaScript (zero frameworks, zero backend, zero bundled papers in the web repo).

- **Live Web App (GitHub Pages):** https://ramdaemon.github.io/ssc-chsl-mock-portal/
- **GitHub Repo:** https://github.com/ramdaemon/ssc-chsl-mock-portal
- **Paper Packs Dataset (Hugging Face):** https://huggingface.co/datasets/ramdaemon/ssc-chsl-mock-papers

All paper downloading, `.zip` extraction (`DecompressionStream`), diagram rendering, scoring, and offline storage happen completely in the user's browser.

---

## 1. How Students Use the Portal

1. Open the portal at https://ramdaemon.github.io/ssc-chsl-mock-portal/ (or run **`Open Mock Test.bat`** / **`index.html`** locally).
2. **Load Papers in 1 Click from Hugging Face:**
   - The **Download Papers from Hugging Face** section loads the `ramdaemon/ssc-chsl-mock-papers` catalog automatically (or enter any compatible `owner/dataset` repo).
   - Click **`Load Paper`** on any shift to download, extract, and save it into your browser offline library (or click **`Download ↗`** to save the `.zip` manually).
3. **Or Import Local / Custom Files:**
   - **Drag & Drop** a `.zip`, a paper **folder** (with `questions.json` + `diagrams/`), or a `questions.json` file onto the dropzone—even a parent folder containing multiple shifts at once.
   - Click **`+ Choose .ZIP`**, **`+ Choose Folder`**, or **`+ Choose JSON`**.
   - Or paste a direct CORS-enabled URL (including Hugging Face `/blob/` or `/resolve/` links) and click **`Load URL`**.
4. **Offline Browser Persistence:**
   - Imported papers and diagram `Blob`s are stored in your browser's **IndexedDB** (`chsl_mock_portal_db`), and attempt history + in-progress tests are saved in **localStorage**.

### Test Features
- **Exam Mode (SSC CHSL 2026 Pattern):** Per-section independent timers on full papers (`15 minutes` per section across 4 sections; zero carryover of unused time, completed sections lock automatically) with solutions revealed after submission.
- **Practice Mode:** Untimed stopwatch with an inline **`Check Answer`** button for instant feedback.
- **Marking & Controls:** `+2.00` / `-0.50` default marking (or per-paper values from `metadata`), 5-state question palette, Cloze passage highlighting, click-to-zoom diagrams, dark/light theme, and keyboard shortcuts (`1`–`4`, `Enter`/`→`, `←`, `M`, `C`).

---

## 2. How to Process New Papers Using the Gemini Web App

Convert any SSC CHSL Tier-I PDF into a downloadable `.zip` pack matching the v1.0 schema:

### Step 1: Upload the PDF, Schema, and Format Guide to Gemini
1. Open the Gemini web app (`gemini.google.com`).
2. Click **`+` / Upload files** and attach all **3** of these files together:
   - Your exam PDF (for example, from `../chsl_tier1_english_papers/`)
   - **[paper.schema.json](paper.schema.json)** (also mirrored in `ramdaemon/ssc-chsl-mock-papers`)
   - **[PAPER_FORMAT.md](PAPER_FORMAT.md)** (also mirrored in `ramdaemon/ssc-chsl-mock-papers`)

### Step 2: Use This Prompt
```text
Using the attached `paper.schema.json` and `PAPER_FORMAT.md` as the strict specification, extract all 100 questions from the attached SSC CHSL Tier-I PDF into a downloadable ZIP file.

Inside the ZIP, create a single top-level folder matching `metadata.paper_id`:
- Official Tier-I shift: `ssc_chsl_<YYYY>_<MM>_<DD>_shift<N>` (e.g. `ssc_chsl_2023_03_09_shift1`)
- Similar Paper mock: `ssc_chsl_<YYYY>_<MM>_<DD>_shift<N>_similar` (e.g. `ssc_chsl_2025_11_13_shift2_similar`)

with this exact layout:

<paper_id>/
  questions.json
  diagrams/
    <cropped diagram PNGs>

Strict requirements:
1. `questions.json` must validate against `paper.schema.json` (`schema_version: "1.0"`, `metadata`, `questions`).
2. Do NOT wrap the folder inside another parent folder (only one `<paper_id>/` folder at the ZIP root, with `questions.json` and `diagrams/` directly inside it).
3. Do NOT include candidate response fields (`chosen_option`, `status`).
4. Populate ALL required `metadata` fields: `paper_id`, `title` (`"SSC CHSL <Exam Year> <Tier> — <DD Mon YYYY> (Shift <N>)"` or `"(Shift <N>, Similar Paper)"`), `exam_name`, `exam_year` (integer, e.g. `2022`), `tier` (`"Tier-I"`), `shift` (`1`–`4` or `null`), `subject`, `language` (`"English"`), `paper_type` (`"official"` or `"similar"`), `exam_date` (`YYYY-MM-DD`), `exam_time` (exact clock window from PDF like `"09:00 AM - 10:00 AM"` or `null` if absent—do not guess), `source_file`, `total_questions` (`100`), `duration_minutes` (`60`), `marks_correct` (`2`), `marks_wrong` (`0.5`), and `sections`.
5. For Cloze Test / comprehension questions sharing a passage, include the full passage text in `passage` on each of those questions.
6. Number `question_number` from 1 to 25 within each section (100 questions total) and set `correct_option` as an integer `1`, `2`, `3`, or `4`.
7. Crop every figure/graph/diagram cleanly into `diagrams/` as PNGs:
   - Question figures as `diagrams/<sec>_q<NN>_question.png`
   - Diagram options individually as `diagrams/<sec>_q<NN>_opt1.png` .. `opt4.png`
   - Crop out the PDF's green checkmark / red X answer markers whenever possible so answers are not spoiled during Exam Mode.
8. Before finishing, run a validation check in Python confirming:
   - `questions.json` validates against `paper.schema.json`
   - `len(questions) == 100`
   - Every path referenced in `diagram` and `options[].diagram` uses forward slashes (`diagrams/...`) and exists inside the ZIP's `diagrams/` folder.
```

---

## 3. Publishing New Papers to Hugging Face (`ramdaemon/ssc-chsl-mock-papers`)

You can publish new shifts without redeploying the GitHub Pages site:

### Option A: Batch-Package Locally & Upload (Updates `catalog.json`)
1. Extract new paper folders into `processed_papers/<shift_id>/` (`questions.json` + `diagrams/`).
2. Run the local packager to validate all shifts and rebuild `hf_bundle/papers/*.zip`, `catalog.json`, and `README.md`:
   ```powershell
   python tools/package_for_hf.py --repo ramdaemon/ssc-chsl-mock-papers
   ```
3. Upload `hf_bundle/` to Hugging Face:
   ```powershell
   hf upload ramdaemon/ssc-chsl-mock-papers ./hf_bundle . --repo-type dataset --commit-message "Add new mock paper shifts"
   ```

### Option B: Direct `.zip` Upload (No Python Required)
- Upload the `.zip` generated by Gemini straight into `papers/` inside `ramdaemon/ssc-chsl-mock-papers`.
- Even without updating `catalog.json`, the portal automatically falls back to Hugging Face's Hub API (`/api/datasets/ramdaemon/ssc-chsl-mock-papers/tree/main/papers`) to list every `.zip` file.

---

## 4. Repository Layout & GitHub Pages Deployment

```text
moc-test-site/
  index.html                 # App shell (deployed to GitHub Pages)
  styles.css                 # Responsive CBT & theme styles (deployed)
  app.js                     # Client-side CBT engine, ZIP extractor, IndexedDB & HF loader (deployed)
  .nojekyll                  # Disables Jekyll processing on GitHub Pages (deployed)
  paper.schema.json          # Standardized v1.0 paper JSON Schema
  PAPER_FORMAT.md            # Standardized paper folder & JSON guide
  .github/workflows/deploy.yml
  Open Mock Test.bat         # Local launcher
  tools/package_for_hf.py    # Optional local bundler for processed_papers/ -> hf_bundle/
  processed_papers/          # Gitignored local source paper folders
  hf_bundle/                 # Gitignored Hugging Face staging bundle (papers/, catalog.json, schema & format docs)
```

- Every push to `main` triggers **`.github/workflows/deploy.yml`**, which deploys `index.html`, `styles.css`, `app.js`, and `.nojekyll` to GitHub Pages.
- In GitHub **Settings → Pages**, **Source** should be set to **GitHub Actions**.

---

## 5. Troubleshooting

- **"No `questions.json` found" when importing:**
  - Ensure your `.zip` or folder contains a `questions.json` file matching the v1.0 schema in [paper.schema.json](paper.schema.json).
- **Diagrams do not show after importing a standalone `.json`:**
  - Single `.json` files do not bundle local image files. Import the full **`.zip`** or **folder** containing `diagrams/` (or load directly from Hugging Face).
- **Direct browser fetch fails for a paper on Hugging Face:**
  - Click the **`Download ↗`** button on the catalog card (`?download=true`) to download the `.zip` via your browser and drop it into the dropzone.
