# SSC CHSL Tier-I Mock Test Portal (100% Client-Side)

A lightweight, **100% client-side** Computer-Based Test (CBT) mock portal built with pure HTML, CSS, and JavaScript (zero frameworks, zero backend, zero bundled papers).

You host only the application logic on GitHub Pages (or open it locally). Students download processed mock-paper packs (`.zip` archives, folders, or `questions.json`) from wherever you share them and load them directly in their browser—all parsing, `.zip` extraction, image rendering, scoring, and offline storage happen completely client-side.

---

## 1. How Students Use the Portal

1. Open the hosted site (or double-click **`Open Mock Test.bat`** / **`index.html`** locally).
2. Download a processed paper pack (`.zip` or folder containing `questions.json` + `diagrams/`).
3. Load it into **Your Paper Library** using any of these options:
   - **Drag & Drop** a `.zip` file, a paper **folder** (or even a parent folder containing multiple shifts), or `questions.json` onto the dropzone.
   - Click **`+ Choose .ZIP`**, **`+ Choose Folder`**, or **`+ Choose JSON`**.
   - Paste a direct CORS-enabled URL to a `.zip` or `questions.json` and click **`Load URL`**.
   - Or enter a Hugging Face dataset repo (e.g., `username/ssc-chsl-papers`) in **Download Papers from Hugging Face** and click **`Load Paper`** for 1-click loading (or **`Download ↗`** to save and drop manually).
4. **Offline Browser Persistence:** Imported papers (including diagram images) are stored in your browser's **IndexedDB**, and attempt history + in-progress tests are saved in **localStorage**. Coming back later preserves your library and scores automatically.

### Test Features
- **Exam Mode:** Timed countdown (`60 minutes` full paper, proportional duration for single-section practice) with solutions locked until submission.
- **Practice Mode:** Untimed stopwatch with an inline **`Check Answer`** button for instant feedback.
- **Marking & Controls:** `+2.00` / `-0.50` default marking (or per-paper custom values from `metadata`), 5-state question palette, Cloze passage highlighting, click-to-zoom diagrams, and keyboard shortcuts (`1`–`4`, `Enter`/`→`, `←`, `M`, `C`).

---

## 2. How to Process New Papers Using the Gemini Web App

Convert any SSC CHSL Tier-I PDF into a downloadable `.zip` pack matching the v1.0 schema:

### Step 1: Upload the PDF, Schema, and Format Guide to Gemini
1. Open the Gemini web app (`gemini.google.com`).
2. Click **`+` / Upload files** and attach all **3** of these files together:
   - Your exam PDF (for example, from `../chsl_tier1_english_papers/`)
   - **`paper.schema.json`**
   - **`PAPER_FORMAT.md`**

### Step 2: Use This Prompt
```text
Using the attached `paper.schema.json` and `PAPER_FORMAT.md` as the strict specification, extract all 100 questions from the attached SSC CHSL Tier-I PDF into a downloadable ZIP file.

Inside the ZIP, create a single top-level folder named `ssc_chsl_<YYYY>_<MM>_<DD>_shift<N>` (derived from the exam date and shift in the PDF, e.g. `ssc_chsl_2020_10_16_shift1`) with this exact layout:

ssc_chsl_<YYYY>_<MM>_<DD>_shift<N>/
  questions.json
  diagrams/
    <cropped diagram PNGs>

Strict requirements:
1. `questions.json` must validate against `paper.schema.json` (`schema_version: "1.0"`, `metadata`, `questions`).
2. Do NOT wrap the folder inside another parent folder (only one `ssc_chsl_.../` folder at the ZIP root, with `questions.json` and `diagrams/` directly inside it).
3. Do NOT include candidate response fields (`chosen_option`, `status`).
4. Populate `metadata.title` as `"SSC CHSL <Exam Year> Tier-I — <DD Mon YYYY> (Shift <N>)"`, along with `exam_name`, `subject`, `exam_date` (`YYYY-MM-DD`), `exam_time`, `source_file`, `total_questions` (`100`), `duration_minutes` (`60`), `marks_correct` (`2`), `marks_wrong` (`0.5`), and `sections`.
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

You can distribute the resulting `.zip` files on **Hugging Face Datasets** so students can load them in 1 click directly inside the portal.

---

## 3. Hosting Paper Packs on Hugging Face Datasets

1. Place your processed paper folders inside `processed_papers/` locally.
2. Run the local bundler script to validate all shifts, create `.zip` packs, and generate `catalog.json` + a dataset `README.md`:
   ```powershell
   python tools/package_for_hf.py --repo <your-hf-username>/<your-dataset-repo>
   ```
3. Upload the contents of the generated **`hf_bundle/`** folder (`catalog.json`, `README.md`, and `papers/*.zip`) to a **public Hugging Face Dataset** repository.
4. *(Optional)* Set `DEFAULT_HF_REPO = '<your-hf-username>/<your-dataset-repo>';` in [app.js](app.js) so the catalog loads automatically for every visitor—or students can type your repo slug directly into the **Download Papers from Hugging Face** box.

---

## 4. Hosting on GitHub Pages

`processed_papers/` and `hf_bundle/` are ignored in `.gitignore` and excluded from `.github/workflows/deploy.yml`, so your GitHub repository only ships the lightweight client-side app (`index.html`, `styles.css`, `app.js`, `paper.schema.json`, `PAPER_FORMAT.md`, `.nojekyll`).

### Deploy Steps
1. Create a GitHub repository (e.g. `ssc-chsl-mock-portal`).
2. Push this directory:
   ```powershell
   git init
   git branch -M main
   git add .
   git commit -m "Initial 100% client-side SSC CHSL mock portal"
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
3. In GitHub **Settings → Pages**, set **Source** to **GitHub Actions** (or **Deploy from a branch** → `main` / `/ (root)`).
4. Share your `https://<your-username>.github.io/<your-repo>/` link along with your hosted `.zip` paper links.

---

## 5. Troubleshooting

- **"No `questions.json` found" when importing:**
  - Make sure the `.zip` or folder contains a `questions.json` file matching [paper.schema.json](paper.schema.json).
- **Diagrams do not show after importing a standalone `.json`:**
  - Single `.json` files do not include local image files unless loaded from a `.zip` or folder containing `diagrams/`. Always import the full **folder** or **`.zip`** for papers with figures.
- **URL import fails:**
  - Browser security requires the file host to allow CORS headers (`Access-Control-Allow-Origin`). If the host blocks CORS (such as standard Google Drive share links), download the `.zip` first and drop it into the portal.
