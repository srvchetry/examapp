# Atrium · Practice Examinations

An open-source web app where students upload sample exam papers, and the app:

1. **Identifies the exam** from the uploaded paper (using Claude's vision on PDFs/images).
2. **Looks up the official format** on the web (duration, question count, marking scheme, medal thresholds).
3. **Generates a fresh paper** at matched (or slightly higher) difficulty, with original questions.
4. **Runs a timed exam** with a real exam-room UI: timer, question palette, mark-for-review, auto-save, auto-submit on timeout.
5. **Scores the attempt** and predicts your **percentile** and **medal** based on a growing history of attempts on the same exam type.

The aesthetic is intentionally editorial — newsprint paper, serif typography, oxblood accent — so it doesn't feel like a generic SaaS quiz tool.

## Files

- `index.html` — **Standalone, zero-build version.** Open it in a browser, paste your Anthropic API key once, and it just works.
- `ExamPrepApp.jsx` — React component version, for embedding in a Vite/Next/CRA project.

## Running it (the easy way)

The simplest path — no Node, no build step:

```bash
cd atrium-exam-prep
python3 -m http.server 8000
# then open http://localhost:8000
```

You can also just double-click `index.html` in most browsers.

The first time you click **Analyse & Build Paper**, you'll be prompted for your Anthropic API key (`sk-ant-…`). It's stored in `localStorage` on your machine and only ever sent to `api.anthropic.com`. To wipe it, run `localStorage.removeItem('anthropic_api_key')` in the browser console.

Get a key from https://console.anthropic.com/.

## Running it (as a React component in your own project)

If you have a React project (Vite, Next.js, CRA):

```bash
npm install lucide-react
```

Then drop `ExamPrepApp.jsx` into `src/`, import it, and render `<ExamPrepApp />`.

The `.jsx` file uses `fetch("https://api.anthropic.com/v1/messages")` **without** an API key in headers — it assumes it's running inside an environment that proxies the call (e.g. a Claude artifact, or your own backend proxy). For a normal React app you'll want to either:

- Run it inside a Claude artifact (it works as-is), **or**
- Set up a tiny backend proxy at `/api/messages` that injects your key, **or**
- Edit the `callClaude()` function in the `.jsx` to read a key from `import.meta.env.VITE_ANTHROPIC_KEY` and add the same `x-api-key` / `anthropic-dangerous-direct-browser-access` headers used in `index.html`.

For dev-only local use, the standalone HTML version is much simpler.

## How it works

```
Upload PDFs/images
        │
        ▼
┌──────────────────────────────────────┐
│ Claude (Sonnet 4) + web_search       │
│  "What exam is this? What's the      │
│   official duration / count /        │
│   marking / medal thresholds?"       │
└──────────────────────────────────────┘
        │  → JSON spec
        ▼
┌──────────────────────────────────────┐
│ Claude (Sonnet 4)                    │
│  "Generate N original questions      │
│   matching this spec and difficulty" │
└──────────────────────────────────────┘
        │  → JSON questions
        ▼
   Timed exam UI
        │
        ▼
   Score → save to localStorage cohort
        │
        ▼
   Percentile (vs your past attempts on the same exam_short)
   Medal (vs gold/silver/bronze thresholds from the web)
```

The percentile is computed from the local cohort of attempts for the same exam type. With one attempt it shows "Building cohort"; with more attempts it sharpens into a real percentile. If you want a global cohort across all users of your deployment, swap the `localStorage` calls in `saveScore()` / `getHistory()` for a tiny shared backend (or use `window.storage.set(..., true)` if you're in a Claude artifact).

## Question count cap

The app caps generated questions at 60 even if the official exam is longer (e.g. UPSC Prelims has 100). This is a practical cap — generating 100+ valid MCQs in one model call is unreliable. Bump the cap in `analyzeExam()` if you want, but expect occasional generation failures at higher counts.

## Supported uploads

- PDF (full text + figures, read by Claude's vision)
- Images: PNG, JPG, JPEG, WebP (photos of paper exams work fine)
- Plain text: `.txt`, `.md`

Up to 30 MB per file. Multiple files are concatenated into a single analysis.

## Open source

MIT-style: do whatever you want with this. Bring your own API key, or fork it onto your own backend.
