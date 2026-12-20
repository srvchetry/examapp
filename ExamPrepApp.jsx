import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Upload,
  FileText,
  Clock,
  Award,
  CheckCircle2,
  XCircle,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Flag,
  Loader2,
  Trophy,
  Medal,
  BookOpen,
  Sparkles,
  Trash2,
  Play,
  X,
  Search,
  Globe,
} from "lucide-react";

// ─────────────────────────────────────────────────────────────────────────────
// Utility helpers
// ─────────────────────────────────────────────────────────────────────────────

const fileToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result.split(",")[1]);
    r.onerror = () => reject(new Error("Failed to read file"));
    r.readAsDataURL(file);
  });

const fileToText = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("Failed to read file"));
    r.readAsText(file);
  });

const formatTime = (s) => {
  if (s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
};

const stripCodeFences = (txt) => {
  if (!txt) return "";
  return txt
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
};

const extractJSON = (txt) => {
  const cleaned = stripCodeFences(txt);
  // Try direct parse
  try {
    return JSON.parse(cleaned);
  } catch {}
  // Find first { or [ and try to parse from there
  const startObj = cleaned.indexOf("{");
  const startArr = cleaned.indexOf("[");
  let start = -1;
  if (startObj === -1) start = startArr;
  else if (startArr === -1) start = startObj;
  else start = Math.min(startObj, startArr);
  if (start === -1) throw new Error("No JSON found in response");
  const candidate = cleaned.slice(start);
  // Try progressively shrinking from the end
  for (let end = candidate.length; end > 0; end--) {
    try {
      return JSON.parse(candidate.slice(0, end));
    } catch {}
  }
  throw new Error("Could not parse JSON from model response");
};

// Pull text from a Claude API response (handles text + tool_use blocks)
const collectText = (data) => {
  if (!data?.content) return "";
  return data.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
};

// ─────────────────────────────────────────────────────────────────────────────
// Anthropic API call (uses ambient artifact API, no key needed)
// ─────────────────────────────────────────────────────────────────────────────

async function callClaude({ messages, system, tools, max_tokens = 4096 }) {
  const body = {
    model: "claude-sonnet-4-20250514",
    max_tokens,
    messages,
  };
  if (system) body.system = system;
  if (tools) body.tools = tools;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`API ${res.status}: ${errText.slice(0, 200)}`);
  }
  return res.json();
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared storage helpers (historical scores for percentile prediction)
// ─────────────────────────────────────────────────────────────────────────────

const scoresKey = (examType) =>
  `scores:${examType.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 80)}`;

async function getHistoricalScores(examType) {
  try {
    const result = await window.storage.get(scoresKey(examType), true);
    if (!result) return [];
    const parsed = JSON.parse(result.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveScore(examType, percentage) {
  try {
    const existing = await getHistoricalScores(examType);
    existing.push({ percentage, ts: Date.now() });
    // keep a cap to avoid unbounded growth
    const trimmed = existing.slice(-500);
    await window.storage.set(scoresKey(examType), JSON.stringify(trimmed), true);
    return trimmed;
  } catch (e) {
    console.error("Failed to save score:", e);
    return [];
  }
}

const computePercentile = (history, score) => {
  if (!history || history.length === 0) return null;
  const below = history.filter((h) => h.percentage < score).length;
  return Math.round((below / history.length) * 100);
};

// ─────────────────────────────────────────────────────────────────────────────
// Inline SVG / decorative components
// ─────────────────────────────────────────────────────────────────────────────

const PaperGrain = () => (
  <svg
    className="pointer-events-none fixed inset-0 h-full w-full opacity-[0.04] mix-blend-multiply"
    aria-hidden="true"
  >
    <filter id="grain">
      <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="3" />
      <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.6 0" />
    </filter>
    <rect width="100%" height="100%" filter="url(#grain)" />
  </svg>
);

// ─────────────────────────────────────────────────────────────────────────────
// Main component
// ─────────────────────────────────────────────────────────────────────────────

export default function ExamPrepApp() {
  const [screen, setScreen] = useState("upload"); // upload | analyzing | ready | exam | results
  const [files, setFiles] = useState([]);
  const [testName, setTestName] = useState("");
  const [examInfo, setExamInfo] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [answers, setAnswers] = useState({});
  const [marked, setMarked] = useState({});
  const [currentQ, setCurrentQ] = useState(0);
  const [timeLeft, setTimeLeft] = useState(0);
  const [examStarted, setExamStarted] = useState(false);
  const [analysisLog, setAnalysisLog] = useState([]);
  const [scoreData, setScoreData] = useState(null);
  const [error, setError] = useState(null);
  const [showFinishConfirm, setShowFinishConfirm] = useState(false);
  const timerRef = useRef(null);
  const dragRef = useRef(null);

  // ── Timer ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (screen === "exam" && examStarted && timeLeft > 0) {
      timerRef.current = setInterval(() => {
        setTimeLeft((t) => {
          if (t <= 1) {
            clearInterval(timerRef.current);
            handleSubmit(true);
            return 0;
          }
          return t - 1;
        });
      }, 1000);
      return () => clearInterval(timerRef.current);
    }
  }, [screen, examStarted]);

  // ── File handling ────────────────────────────────────────────────────────
  const onFiles = (fileList) => {
    const arr = Array.from(fileList || []);
    const valid = arr.filter((f) => {
      const ok =
        f.type === "application/pdf" ||
        f.type.startsWith("image/") ||
        f.type === "text/plain" ||
        f.name.toLowerCase().endsWith(".txt") ||
        f.name.toLowerCase().endsWith(".md");
      return ok && f.size < 30 * 1024 * 1024; // 30 MB cap
    });
    setFiles((prev) => [...prev, ...valid]);
  };

  const removeFile = (idx) => setFiles((prev) => prev.filter((_, i) => i !== idx));

  const onDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragRef.current?.classList.remove("ring-2");
    onFiles(e.dataTransfer.files);
  };
  const onDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragRef.current?.classList.add("ring-2");
  };
  const onDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragRef.current?.classList.remove("ring-2");
  };

  // ── Analysis flow ────────────────────────────────────────────────────────
  const log = (msg) => setAnalysisLog((prev) => [...prev, msg]);

  const analyzeExam = async () => {
    setError(null);
    setAnalysisLog([]);
    setScreen("analyzing");
    try {
      log("Reading uploaded papers…");
      const fileBlocks = [];
      for (const f of files) {
        if (f.type === "application/pdf") {
          const data = await fileToBase64(f);
          fileBlocks.push({
            type: "document",
            source: { type: "base64", media_type: "application/pdf", data },
          });
        } else if (f.type.startsWith("image/")) {
          const data = await fileToBase64(f);
          fileBlocks.push({
            type: "image",
            source: { type: "base64", media_type: f.type, data },
          });
        } else {
          const txt = await fileToText(f);
          fileBlocks.push({
            type: "text",
            text: `[File: ${f.name}]\n${txt.slice(0, 50000)}`,
          });
        }
      }

      log("Identifying the exam and looking up its standards on the web…");
      const analysisSystem = `You are an expert academic exam analyst. You will receive one or more sample exam papers (PDFs, images, or text) and a user-provided test name.

Your job:
1. Identify what exam this is (e.g., SAT, JEE Main, UPSC Prelims, GRE Quant, Cambridge IGCSE Maths, AMC 10, etc.).
2. Use web_search to confirm the OFFICIAL standard format: total duration, number of questions, question types, marking scheme, and any medal/grade thresholds (especially for olympiads).
3. Determine the subject(s) and difficulty profile of the sample.

Then return EXACTLY this JSON (no commentary, no markdown fences):
{
  "exam_name": "Full official name of the exam",
  "exam_short": "short slug like 'jee-main' or 'sat'",
  "subjects": ["subject1", "subject2"],
  "duration_minutes": <integer>,
  "num_questions": <integer>,
  "question_format": "MCQ" | "MCQ+Numeric" | "Mixed",
  "marking_scheme": "human-readable description",
  "negative_marking": <number, e.g., 0 or 0.25 or 1>,
  "difficulty": "easy" | "medium" | "hard" | "very hard",
  "medals": {
    "gold_pct": <integer 0-100>,
    "silver_pct": <integer 0-100>,
    "bronze_pct": <integer 0-100>
  },
  "rationale": "2-3 sentences explaining how you determined the above, citing what you saw in the sample and what you confirmed via web search."
}

If the exam has no medal system (e.g., SAT), use sensible defaults: gold_pct=90, silver_pct=75, bronze_pct=60.`;

      const userContent = [
        ...fileBlocks,
        {
          type: "text",
          text: `User-provided test name: "${testName || "(not provided)"}"\n\nAnalyze the sample paper(s) above and produce the JSON.`,
        },
      ];

      const analysis = await callClaude({
        system: analysisSystem,
        messages: [{ role: "user", content: userContent }],
        tools: [{ type: "web_search_20250305", name: "web_search" }],
        max_tokens: 3500,
      });

      const analysisText = collectText(analysis);
      let info;
      try {
        info = extractJSON(analysisText);
      } catch (e) {
        throw new Error(
          "Could not parse exam analysis. The model returned: " +
            analysisText.slice(0, 300)
        );
      }
      log(`Identified: ${info.exam_name}`);
      log(
        `Standard: ${info.duration_minutes} minutes, ${info.num_questions} questions`
      );

      // Cap question count for practical generation/UI
      const cappedNumQ = Math.min(info.num_questions || 20, 60);
      info.num_questions = cappedNumQ;

      log("Generating practice questions at matched difficulty…");
      const genSystem = `You are an expert exam question writer. You will be given the spec for a practice exam plus the sample paper(s) the student uploaded. Generate exactly ${cappedNumQ} fresh practice questions that:

- Match or slightly exceed the difficulty of the sample.
- Cover the same subjects/topics in similar proportions.
- Follow the same format and marking scheme.
- Are ORIGINAL — do not copy from the sample.

Return EXACTLY this JSON (no commentary, no markdown fences):
{
  "questions": [
    {
      "id": 1,
      "subject": "string",
      "type": "mcq" | "numeric",
      "text": "Full question text. Use plain text or simple LaTeX in $...$ for math.",
      "options": ["Option A text", "Option B text", "Option C text", "Option D text"],   // only for type=mcq, exactly 4 options
      "correct_index": 0,            // only for type=mcq, integer 0-3
      "correct_value": "42.5",       // only for type=numeric, string with the expected numeric answer
      "tolerance": 0.01,             // only for type=numeric, numeric tolerance
      "marks": 1,
      "explanation": "1-3 sentence solution sketch."
    }
  ]
}

CRITICAL: Output valid JSON only. Every MCQ must have exactly 4 options and a correct_index between 0 and 3. Every numeric question must have correct_value and tolerance.`;

      const genUserContent = [
        ...fileBlocks,
        {
          type: "text",
          text: `Exam spec:\n${JSON.stringify(info, null, 2)}\n\nGenerate ${cappedNumQ} practice questions now.`,
        },
      ];

      const gen = await callClaude({
        system: genSystem,
        messages: [{ role: "user", content: genUserContent }],
        max_tokens: 8000,
      });

      const genText = collectText(gen);
      let qData;
      try {
        qData = extractJSON(genText);
      } catch (e) {
        throw new Error(
          "Could not parse generated questions. Model returned: " +
            genText.slice(0, 300)
        );
      }
      const qs = (qData.questions || []).filter(
        (q) =>
          q &&
          q.text &&
          ((q.type === "mcq" &&
            Array.isArray(q.options) &&
            q.options.length === 4 &&
            typeof q.correct_index === "number") ||
            (q.type === "numeric" && q.correct_value != null))
      );
      if (qs.length === 0) throw new Error("No valid questions were generated.");
      log(`Generated ${qs.length} questions.`);

      setExamInfo(info);
      setQuestions(qs);
      setTimeLeft(info.duration_minutes * 60);
      setScreen("ready");
    } catch (e) {
      console.error(e);
      setError(e.message || "Something went wrong during analysis.");
      setScreen("upload");
    }
  };

  // ── Exam controls ────────────────────────────────────────────────────────
  const startExam = () => {
    setExamStarted(true);
    setCurrentQ(0);
    setAnswers({});
    setMarked({});
    setScreen("exam");
  };

  const handleSubmit = useCallback(
    async (auto = false) => {
      clearInterval(timerRef.current);
      setExamStarted(false);
      // Compute score
      let total = 0;
      let max = 0;
      let correctCount = 0;
      const perQ = [];
      questions.forEach((q, i) => {
        const ans = answers[i];
        const m = q.marks || 1;
        max += m;
        let isCorrect = false;
        if (ans != null && ans !== "") {
          if (q.type === "mcq") {
            isCorrect = Number(ans) === Number(q.correct_index);
          } else if (q.type === "numeric") {
            const userNum = parseFloat(String(ans).trim());
            const correctNum = parseFloat(String(q.correct_value).trim());
            const tol = q.tolerance || 0.01;
            if (
              !isNaN(userNum) &&
              !isNaN(correctNum) &&
              Math.abs(userNum - correctNum) <= tol
            ) {
              isCorrect = true;
            }
          }
        }
        if (isCorrect) {
          total += m;
          correctCount += 1;
        } else if (ans != null && ans !== "" && examInfo?.negative_marking) {
          total -= examInfo.negative_marking;
        }
        perQ.push({ ...q, userAnswer: ans, isCorrect });
      });

      const percentage = max > 0 ? Math.max(0, (total / max) * 100) : 0;

      // Save and compute percentile
      const examType = examInfo?.exam_short || examInfo?.exam_name || "generic";
      const history = await saveScore(examType, percentage);
      const percentile = computePercentile(history.slice(0, -1), percentage); // exclude the just-added one for honesty

      // Medal
      const m = examInfo?.medals || { gold_pct: 90, silver_pct: 75, bronze_pct: 60 };
      let medal = null;
      if (percentage >= m.gold_pct) medal = "gold";
      else if (percentage >= m.silver_pct) medal = "silver";
      else if (percentage >= m.bronze_pct) medal = "bronze";

      setScoreData({
        total,
        max,
        percentage,
        correctCount,
        perQ,
        percentile,
        historyCount: history.length,
        medal,
        autoSubmitted: auto,
      });
      setScreen("results");
    },
    [questions, answers, examInfo]
  );

  const reset = () => {
    setScreen("upload");
    setFiles([]);
    setTestName("");
    setExamInfo(null);
    setQuestions([]);
    setAnswers({});
    setMarked({});
    setCurrentQ(0);
    setTimeLeft(0);
    setExamStarted(false);
    setAnalysisLog([]);
    setScoreData(null);
    setError(null);
  };

  // ─────────────────────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div
      className="relative min-h-screen w-full overflow-x-hidden"
      style={{
        background:
          "radial-gradient(ellipse at top, #f5efe4 0%, #efe7d8 40%, #e8dfcc 100%)",
        color: "#1a1612",
        fontFamily:
          "'Newsreader', 'Source Serif 4', Georgia, 'Times New Roman', serif",
      }}
    >
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,300..700;1,6..72,300..600&family=DM+Sans:opsz,wght@9..40,300..700&family=JetBrains+Mono:wght@400;500;700&display=swap');
        .font-display { font-family: 'Newsreader', Georgia, serif; font-optical-sizing: auto; }
        .font-body { font-family: 'DM Sans', system-ui, sans-serif; font-optical-sizing: auto; }
        .font-mono { font-family: 'JetBrains Mono', ui-monospace, monospace; }
        .ink { color: #1a1612; }
        .ink-mute { color: #6b5d4a; }
        .accent { color: #7c2d29; }
        .bg-accent { background-color: #7c2d29; }
        .bg-paper { background: linear-gradient(180deg, #fbf6ec 0%, #f7f0e1 100%); }
        .ring-ink { box-shadow: 0 0 0 1px #1a1612; }
        .border-ink { border-color: #1a1612; }
        .hairline { border-top: 1px solid #1a161220; }
        @keyframes fadeUp { from { opacity:0; transform: translateY(10px) } to { opacity:1; transform:translateY(0) } }
        .fade-up { animation: fadeUp 0.5s ease-out both; }
        .fade-up-1 { animation-delay: 0.05s; }
        .fade-up-2 { animation-delay: 0.15s; }
        .fade-up-3 { animation-delay: 0.25s; }
        .fade-up-4 { animation-delay: 0.35s; }
        @keyframes pulseDot { 0%,100% { opacity:0.4 } 50% { opacity:1 } }
        .pulse-dot { animation: pulseDot 1.4s ease-in-out infinite; }
        .pulse-dot-2 { animation-delay: 0.2s; }
        .pulse-dot-3 { animation-delay: 0.4s; }
        .underline-ornate { background-image: linear-gradient(90deg, #1a1612 0%, #1a1612 100%); background-position: 0 100%; background-size: 100% 1px; background-repeat: no-repeat; padding-bottom: 2px; }
        .scrollthin::-webkit-scrollbar { width: 6px; height: 6px; }
        .scrollthin::-webkit-scrollbar-thumb { background: #1a161240; border-radius: 3px; }
        .btn-primary { background: #1a1612; color: #fbf6ec; transition: transform 0.15s ease, background 0.2s ease; }
        .btn-primary:hover:not(:disabled) { background: #7c2d29; transform: translateY(-1px); }
        .btn-primary:disabled { opacity: 0.4; cursor: not-allowed; }
        .btn-ghost { border: 1px solid #1a161240; transition: border-color 0.2s ease, background 0.2s ease; }
        .btn-ghost:hover { border-color: #1a1612; background: #1a161208; }
        .chip { background: #1a161208; border: 1px solid #1a161220; }
      `}</style>
      <PaperGrain />

      {/* Header */}
      <header className="relative z-10 mx-auto max-w-6xl px-5 pt-8 pb-4 sm:px-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-full border-ink border bg-paper">
              <BookOpen className="h-5 w-5" />
            </div>
            <div>
              <div className="font-display text-2xl leading-none tracking-tight">
                Atrium
              </div>
              <div className="font-body text-[11px] uppercase tracking-[0.18em] ink-mute">
                Practice Examinations · Self-Paced
              </div>
            </div>
          </div>
          {screen !== "upload" && screen !== "exam" && (
            <button
              className="font-body text-sm ink-mute hover:ink flex items-center gap-1"
              onClick={reset}
            >
              <X className="h-4 w-4" /> New Session
            </button>
          )}
        </div>
        <div className="hairline mt-6" />
      </header>

      {/* Body */}
      <main className="relative z-10 mx-auto max-w-6xl px-5 pb-24 sm:px-8">
        {screen === "upload" && (
          <UploadView
            files={files}
            onFiles={onFiles}
            removeFile={removeFile}
            testName={testName}
            setTestName={setTestName}
            analyze={analyzeExam}
            error={error}
            dragRef={dragRef}
            onDrop={onDrop}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
          />
        )}
        {screen === "analyzing" && <AnalyzingView log={analysisLog} />}
        {screen === "ready" && (
          <ReadyView examInfo={examInfo} numQ={questions.length} startExam={startExam} />
        )}
        {screen === "exam" && (
          <ExamView
            examInfo={examInfo}
            questions={questions}
            answers={answers}
            setAnswers={setAnswers}
            marked={marked}
            setMarked={setMarked}
            currentQ={currentQ}
            setCurrentQ={setCurrentQ}
            timeLeft={timeLeft}
            onFinish={() => setShowFinishConfirm(true)}
          />
        )}
        {screen === "results" && scoreData && (
          <ResultsView
            data={scoreData}
            examInfo={examInfo}
            onRestart={reset}
          />
        )}
      </main>

      {showFinishConfirm && (
        <ConfirmModal
          title="Submit your exam?"
          body={`You have answered ${Object.keys(answers).length} of ${questions.length} questions. Once submitted, you cannot return to the paper.`}
          onCancel={() => setShowFinishConfirm(false)}
          onConfirm={() => {
            setShowFinishConfirm(false);
            handleSubmit(false);
          }}
        />
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// UPLOAD VIEW
// ─────────────────────────────────────────────────────────────────────────────
function UploadView({
  files,
  onFiles,
  removeFile,
  testName,
  setTestName,
  analyze,
  error,
  dragRef,
  onDrop,
  onDragOver,
  onDragLeave,
}) {
  const fileInputRef = useRef(null);
  return (
    <div className="grid gap-10 pt-8 lg:grid-cols-12">
      <section className="lg:col-span-7 fade-up">
        <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute mb-4">
          ◆ Volume I · Issue Nº 1
        </div>
        <h1 className="font-display text-5xl leading-[1.05] tracking-tight sm:text-6xl">
          Sit a real exam,
          <br />
          <em className="italic accent">on your terms.</em>
        </h1>
        <p className="font-body ink-mute mt-6 max-w-xl text-base leading-relaxed">
          Upload one or more sample papers. We identify the exam, look up its
          official standards, generate a fresh paper at matched difficulty, and
          predict where you would land on the real thing.
        </p>
        <div className="hairline mt-8" />
        <ul className="font-body mt-6 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
          <li className="flex items-center gap-2">
            <Search className="h-4 w-4 accent" /> Auto-identifies the exam
          </li>
          <li className="flex items-center gap-2">
            <Globe className="h-4 w-4 accent" /> Confirms standards on the web
          </li>
          <li className="flex items-center gap-2">
            <Clock className="h-4 w-4 accent" /> Sets official duration
          </li>
          <li className="flex items-center gap-2">
            <Trophy className="h-4 w-4 accent" /> Predicts percentile & medals
          </li>
        </ul>
      </section>

      <section className="lg:col-span-5 fade-up fade-up-2">
        <div className="bg-paper rounded-2xl border-ink border p-6 sm:p-7 shadow-[0_2px_0_0_#1a161220]">
          <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute mb-4">
            01 · Begin your session
          </div>

          <label className="font-body block text-xs uppercase tracking-[0.18em] ink-mute mb-2">
            Test name <span className="lowercase tracking-normal">(optional)</span>
          </label>
          <input
            type="text"
            value={testName}
            onChange={(e) => setTestName(e.target.value)}
            placeholder="e.g. JEE Main, AMC 10, SAT Math…"
            className="font-display w-full bg-transparent text-xl outline-none border-b border-ink/30 focus:border-ink pb-2 placeholder:ink-mute"
          />

          <div className="font-body mt-7 mb-2 block text-xs uppercase tracking-[0.18em] ink-mute">
            Sample paper(s)
          </div>
          <div
            ref={dragRef}
            onDrop={onDrop}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onClick={() => fileInputRef.current?.click()}
            className="cursor-pointer rounded-xl border border-dashed border-ink/40 hover:border-ink p-6 text-center transition-all hover:bg-[#1a161208] ring-ink"
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md"
              className="hidden"
              onChange={(e) => onFiles(e.target.files)}
            />
            <Upload className="mx-auto h-6 w-6 ink-mute" />
            <div className="font-display mt-3 text-lg">Drop files here</div>
            <div className="font-body ink-mute mt-1 text-xs">
              PDF · images · text · up to 30 MB each
            </div>
          </div>

          {files.length > 0 && (
            <ul className="mt-4 space-y-2">
              {files.map((f, i) => (
                <li
                  key={i}
                  className="flex items-center justify-between gap-3 rounded-lg chip px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <FileText className="h-4 w-4 shrink-0 ink-mute" />
                    <span className="font-body truncate text-sm">{f.name}</span>
                    <span className="font-mono ink-mute shrink-0 text-[11px]">
                      {(f.size / 1024).toFixed(0)} KB
                    </span>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      removeFile(i);
                    }}
                    className="ink-mute hover:accent"
                    aria-label="Remove file"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {error && (
            <div className="font-body mt-4 flex items-start gap-2 rounded-lg border border-red-900/30 bg-red-50/60 p-3 text-sm accent">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>{error}</div>
            </div>
          )}

          <button
            onClick={analyze}
            disabled={files.length === 0}
            className="font-body btn-primary mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full px-6 py-3.5 text-sm font-medium uppercase tracking-[0.18em]"
          >
            <Sparkles className="h-4 w-4" />
            Analyse & Build Paper
          </button>
          <p className="font-body ink-mute mt-3 text-center text-[11px]">
            Your scores stay anonymous and contribute to percentile predictions.
          </p>
        </div>
      </section>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ANALYZING VIEW
// ─────────────────────────────────────────────────────────────────────────────
function AnalyzingView({ log }) {
  return (
    <div className="grid place-items-center pt-16">
      <div className="text-center fade-up">
        <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute mb-3">
          02 · In session
        </div>
        <div className="font-display text-4xl sm:text-5xl tracking-tight">
          Studying your paper
          <span className="inline-flex ml-1">
            <span className="pulse-dot">.</span>
            <span className="pulse-dot pulse-dot-2">.</span>
            <span className="pulse-dot pulse-dot-3">.</span>
          </span>
        </div>
        <p className="font-body ink-mute mt-4 max-w-md mx-auto">
          Identifying the exam, confirming its standard format on the web, and
          composing original questions at matched difficulty.
        </p>
      </div>

      <div className="mt-12 w-full max-w-xl fade-up fade-up-2">
        <div className="bg-paper rounded-2xl border-ink border p-5 sm:p-6">
          <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute mb-3 flex items-center gap-2">
            <Loader2 className="h-3 w-3 animate-spin" /> Live progress
          </div>
          <ul className="font-mono space-y-2 text-sm">
            {log.map((l, i) => (
              <li key={i} className="flex gap-3">
                <span className="ink-mute shrink-0">{String(i + 1).padStart(2, "0")}</span>
                <span>{l}</span>
              </li>
            ))}
            {log.length === 0 && (
              <li className="ink-mute text-sm font-body">Waking up the analyst…</li>
            )}
          </ul>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// READY VIEW
// ─────────────────────────────────────────────────────────────────────────────
function ReadyView({ examInfo, numQ, startExam }) {
  if (!examInfo) return null;
  return (
    <div className="grid gap-8 pt-6 lg:grid-cols-12">
      <section className="lg:col-span-7 fade-up">
        <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute mb-3">
          03 · Brief from the registrar
        </div>
        <h2 className="font-display text-4xl tracking-tight sm:text-5xl">
          {examInfo.exam_name}
        </h2>
        <p className="font-body ink-mute mt-4 max-w-2xl text-base leading-relaxed">
          {examInfo.rationale}
        </p>

        <dl className="mt-8 grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-4">
          <Stat label="Duration" value={`${examInfo.duration_minutes} min`} />
          <Stat label="Questions" value={`${numQ}`} />
          <Stat label="Format" value={examInfo.question_format} />
          <Stat label="Difficulty" value={examInfo.difficulty} />
        </dl>

        <div className="hairline mt-10" />
        <div className="mt-6 grid gap-6 sm:grid-cols-2">
          <div>
            <div className="font-body text-[11px] uppercase tracking-[0.18em] ink-mute mb-2">
              Marking
            </div>
            <div className="font-body text-sm">{examInfo.marking_scheme}</div>
            {examInfo.negative_marking ? (
              <div className="font-mono mt-2 text-xs accent">
                Negative: −{examInfo.negative_marking} per wrong answer
              </div>
            ) : null}
          </div>
          <div>
            <div className="font-body text-[11px] uppercase tracking-[0.18em] ink-mute mb-2">
              Subjects
            </div>
            <div className="flex flex-wrap gap-2">
              {(examInfo.subjects || []).map((s, i) => (
                <span
                  key={i}
                  className="font-body chip rounded-full px-3 py-1 text-xs"
                >
                  {s}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      <aside className="lg:col-span-5 fade-up fade-up-2">
        <div className="bg-paper rounded-2xl border-ink border p-7">
          <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute mb-3">
            ✶ Examination room
          </div>
          <p className="font-display text-2xl leading-tight">
            When you press <em className="italic">Begin</em>, the clock starts.
          </p>
          <ul className="font-body ink-mute mt-5 space-y-2 text-sm">
            <li>· No pause once the timer is running.</li>
            <li>· Answers auto-save as you go.</li>
            <li>· Time-up triggers automatic submission.</li>
            <li>· Your result is benchmarked against past attempts.</li>
          </ul>
          <button
            onClick={startExam}
            className="font-body btn-primary mt-7 inline-flex w-full items-center justify-center gap-2 rounded-full px-6 py-3.5 text-sm font-medium uppercase tracking-[0.18em]"
          >
            <Play className="h-4 w-4" />
            Begin Examination
          </button>

          <div className="hairline mt-6" />
          <div className="mt-5">
            <div className="font-body text-[11px] uppercase tracking-[0.18em] ink-mute mb-3">
              Medal thresholds
            </div>
            <div className="grid grid-cols-3 gap-3">
              <MedalCard
                tier="gold"
                label="Gold"
                threshold={examInfo.medals?.gold_pct}
              />
              <MedalCard
                tier="silver"
                label="Silver"
                threshold={examInfo.medals?.silver_pct}
              />
              <MedalCard
                tier="bronze"
                label="Bronze"
                threshold={examInfo.medals?.bronze_pct}
              />
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}

const Stat = ({ label, value }) => (
  <div>
    <div className="font-body text-[10px] uppercase tracking-[0.22em] ink-mute mb-1.5">
      {label}
    </div>
    <div className="font-display text-2xl leading-none capitalize">{value}</div>
  </div>
);

const MedalCard = ({ tier, label, threshold }) => {
  const colors = {
    gold: "#b9892e",
    silver: "#8a8a8a",
    bronze: "#a0633a",
  };
  return (
    <div className="rounded-xl border border-ink/15 bg-white/30 p-3 text-center">
      <Medal className="mx-auto h-5 w-5" style={{ color: colors[tier] }} />
      <div className="font-display text-base mt-1.5">{label}</div>
      <div className="font-mono text-[11px] ink-mute">≥ {threshold ?? "?"}%</div>
    </div>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// EXAM VIEW
// ─────────────────────────────────────────────────────────────────────────────
function ExamView({
  examInfo,
  questions,
  answers,
  setAnswers,
  marked,
  setMarked,
  currentQ,
  setCurrentQ,
  timeLeft,
  onFinish,
}) {
  const q = questions[currentQ];
  const totalTime = (examInfo?.duration_minutes || 1) * 60;
  const timePct = Math.max(0, Math.min(100, (timeLeft / totalTime) * 100));
  const lowTime = timeLeft <= 60;

  const setAnswer = (val) => setAnswers({ ...answers, [currentQ]: val });
  const toggleMark = () =>
    setMarked({ ...marked, [currentQ]: !marked[currentQ] });

  const goPrev = () => setCurrentQ(Math.max(0, currentQ - 1));
  const goNext = () => setCurrentQ(Math.min(questions.length - 1, currentQ + 1));

  return (
    <div className="grid gap-6 pt-2 lg:grid-cols-12">
      {/* Top exam bar */}
      <div className="lg:col-span-12 fade-up">
        <div className="bg-paper rounded-2xl border-ink border px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="font-display text-lg leading-none">
              {examInfo?.exam_name}
            </div>
            <div className="font-body chip rounded-full px-2.5 py-1 text-[11px] uppercase tracking-[0.16em] ink-mute">
              {examInfo?.question_format}
            </div>
          </div>
          <div className="flex items-center gap-4">
            <div
              className={`font-mono inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm tabular-nums ${
                lowTime ? "bg-red-50 text-red-900" : "bg-white/40"
              }`}
              style={{ border: lowTime ? "1px solid #7c2d29" : "1px solid #1a161230" }}
            >
              <Clock className="h-4 w-4" />
              {formatTime(timeLeft)}
            </div>
            <button
              onClick={onFinish}
              className="font-body btn-primary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium uppercase tracking-[0.18em]"
            >
              <Flag className="h-3.5 w-3.5" /> Finish
            </button>
          </div>
        </div>
        <div className="mt-2 h-[2px] w-full overflow-hidden rounded-full bg-ink/10">
          <div
            className={`h-full transition-all duration-1000 ${
              lowTime ? "bg-red-700" : "bg-accent"
            }`}
            style={{ width: `${timePct}%`, backgroundColor: lowTime ? "#7c2d29" : "#1a1612" }}
          />
        </div>
      </div>

      {/* Question panel */}
      <section className="lg:col-span-8 fade-up fade-up-1">
        <div className="bg-paper rounded-2xl border-ink border p-6 sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute">
                Question {currentQ + 1} of {questions.length}
                {q?.subject ? ` · ${q.subject}` : ""}
              </div>
              <div className="font-mono mt-1 text-[11px] ink-mute">
                {q?.type === "mcq" ? "Multiple choice" : "Numeric"} · {q?.marks ?? 1} mark
                {(q?.marks ?? 1) > 1 ? "s" : ""}
              </div>
            </div>
            <button
              onClick={toggleMark}
              className={`font-body inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs uppercase tracking-[0.16em] transition-all ${
                marked[currentQ] ? "bg-accent text-white" : "btn-ghost"
              }`}
              style={marked[currentQ] ? { background: "#7c2d29", color: "white" } : {}}
            >
              <Flag className="h-3 w-3" />
              {marked[currentQ] ? "Marked" : "Mark for review"}
            </button>
          </div>

          <div className="hairline my-5" />

          <div className="font-display text-xl sm:text-[22px] leading-relaxed whitespace-pre-wrap">
            {q?.text}
          </div>

          {q?.type === "mcq" && (
            <div className="mt-7 space-y-3">
              {q.options.map((opt, i) => {
                const selected = answers[currentQ] === i;
                const letter = String.fromCharCode(65 + i);
                return (
                  <button
                    key={i}
                    onClick={() => setAnswer(i)}
                    className={`w-full text-left rounded-xl border px-4 py-3.5 transition-all ${
                      selected
                        ? "border-ink bg-[#1a161208]"
                        : "border-ink/20 hover:border-ink/60"
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className={`grid h-7 w-7 shrink-0 place-items-center rounded-full font-mono text-sm ${
                          selected
                            ? "bg-ink text-paper"
                            : "border border-ink/30"
                        }`}
                        style={
                          selected
                            ? { background: "#1a1612", color: "#fbf6ec" }
                            : {}
                        }
                      >
                        {letter}
                      </div>
                      <div className="font-body text-base leading-relaxed">
                        {opt}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {q?.type === "numeric" && (
            <div className="mt-7">
              <label className="font-body block text-[11px] uppercase tracking-[0.18em] ink-mute mb-2">
                Your numeric answer
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={answers[currentQ] ?? ""}
                onChange={(e) => setAnswer(e.target.value)}
                placeholder="e.g. 42 or 3.14"
                className="font-mono w-full max-w-sm rounded-xl border border-ink/30 bg-white/50 px-4 py-3 text-lg outline-none focus:border-ink"
              />
            </div>
          )}

          <div className="mt-8 flex items-center justify-between">
            <button
              onClick={goPrev}
              disabled={currentQ === 0}
              className="font-body btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm disabled:opacity-30"
            >
              <ChevronLeft className="h-4 w-4" /> Previous
            </button>
            <button
              onClick={() => setAnswer(undefined)}
              className="font-body ink-mute hover:ink text-xs uppercase tracking-[0.18em]"
            >
              Clear answer
            </button>
            <button
              onClick={goNext}
              disabled={currentQ === questions.length - 1}
              className="font-body btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm disabled:opacity-30"
            >
              Next <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </section>

      {/* Question palette */}
      <aside className="lg:col-span-4 fade-up fade-up-2">
        <div className="bg-paper rounded-2xl border-ink border p-5 sm:p-6 lg:sticky lg:top-4">
          <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute mb-4">
            Question palette
          </div>
          <div className="grid grid-cols-6 gap-2 sm:grid-cols-8 lg:grid-cols-6">
            {questions.map((_, i) => {
              const isCurr = i === currentQ;
              const isAns = answers[i] != null && answers[i] !== "";
              const isMark = marked[i];
              return (
                <button
                  key={i}
                  onClick={() => setCurrentQ(i)}
                  className="relative grid aspect-square place-items-center rounded-lg font-mono text-sm transition-all"
                  style={{
                    background: isCurr
                      ? "#1a1612"
                      : isAns
                      ? "#1a161215"
                      : "transparent",
                    color: isCurr ? "#fbf6ec" : "#1a1612",
                    border: isCurr
                      ? "1px solid #1a1612"
                      : isAns
                      ? "1px solid #1a161240"
                      : "1px solid #1a161220",
                  }}
                >
                  {i + 1}
                  {isMark && (
                    <span
                      className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full"
                      style={{ background: "#7c2d29" }}
                    />
                  )}
                </button>
              );
            })}
          </div>
          <div className="hairline my-4" />
          <ul className="font-body space-y-1.5 text-xs">
            <li className="flex items-center gap-2">
              <span
                className="h-3 w-3 rounded-sm"
                style={{ background: "#1a1612" }}
              />
              Current
            </li>
            <li className="flex items-center gap-2">
              <span
                className="h-3 w-3 rounded-sm"
                style={{ background: "#1a161215", border: "1px solid #1a161240" }}
              />
              Answered ({Object.keys(answers).filter(k => answers[k] != null && answers[k] !== "").length})
            </li>
            <li className="flex items-center gap-2">
              <span
                className="h-3 w-3 rounded-sm"
                style={{ border: "1px solid #1a161220" }}
              />
              Unanswered
            </li>
            <li className="flex items-center gap-2">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ background: "#7c2d29" }}
              />
              Marked for review
            </li>
          </ul>
        </div>
      </aside>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// RESULTS VIEW
// ─────────────────────────────────────────────────────────────────────────────
function ResultsView({ data, examInfo, onRestart }) {
  const { total, max, percentage, correctCount, perQ, percentile, historyCount, medal, autoSubmitted } = data;
  const medalColors = {
    gold: "#b9892e",
    silver: "#8a8a8a",
    bronze: "#a0633a",
  };

  return (
    <div className="pt-4">
      {/* Hero */}
      <section className="grid gap-8 lg:grid-cols-12 fade-up">
        <div className="lg:col-span-7">
          <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute mb-3">
            04 · Final report
          </div>
          <h2 className="font-display text-5xl sm:text-6xl tracking-tight">
            {percentage >= 90
              ? "Magnificent."
              : percentage >= 75
              ? "Strong showing."
              : percentage >= 50
              ? "A solid effort."
              : "Room to grow."}
          </h2>
          {autoSubmitted && (
            <div className="font-body mt-2 text-xs uppercase tracking-[0.18em] accent">
              · time elapsed — submitted automatically
            </div>
          )}
          <p className="font-body ink-mute mt-4 max-w-xl">
            {examInfo?.exam_name} · {correctCount} of {perQ.length} correct ·
            scored {total.toFixed(1)} of {max}
          </p>
        </div>

        <div className="lg:col-span-5">
          <div className="bg-paper rounded-2xl border-ink border p-7 grid grid-cols-3 gap-5">
            <div className="col-span-3 sm:col-span-1 text-center">
              <div className="font-display text-6xl leading-none">
                {percentage.toFixed(0)}
                <span className="font-body text-2xl ink-mute">%</span>
              </div>
              <div className="font-body text-[10px] uppercase tracking-[0.22em] ink-mute mt-2">
                Overall score
              </div>
            </div>
            <div className="col-span-3 sm:col-span-1 text-center">
              <div className="font-display text-6xl leading-none">
                {percentile != null ? percentile : "—"}
                {percentile != null && (
                  <span className="font-body text-2xl ink-mute">th</span>
                )}
              </div>
              <div className="font-body text-[10px] uppercase tracking-[0.22em] ink-mute mt-2">
                {percentile != null ? "Predicted percentile" : "Building cohort"}
              </div>
            </div>
            <div className="col-span-3 sm:col-span-1 text-center">
              {medal ? (
                <>
                  <Trophy
                    className="mx-auto h-12 w-12"
                    style={{ color: medalColors[medal] }}
                  />
                  <div className="font-display text-2xl mt-1 capitalize">
                    {medal}
                  </div>
                  <div className="font-body text-[10px] uppercase tracking-[0.22em] ink-mute mt-1">
                    Predicted medal
                  </div>
                </>
              ) : (
                <>
                  <Award className="mx-auto h-12 w-12 ink-mute" />
                  <div className="font-display text-2xl mt-1">No medal</div>
                  <div className="font-body text-[10px] uppercase tracking-[0.22em] ink-mute mt-1">
                    Keep going
                  </div>
                </>
              )}
            </div>
            <div className="col-span-3 hairline" />
            <div className="col-span-3 font-body text-xs ink-mute text-center">
              {historyCount > 1
                ? `Benchmarked against ${historyCount - 1} prior attempt${historyCount - 1 === 1 ? "" : "s"} of similar exams.`
                : "First attempt of this exam type — percentile will sharpen as more attempts are recorded."}
            </div>
          </div>
        </div>
      </section>

      <div className="hairline my-10" />

      {/* Question review */}
      <section className="fade-up fade-up-2">
        <div className="font-body text-[11px] uppercase tracking-[0.22em] ink-mute mb-5">
          Question-by-question review
        </div>
        <div className="space-y-4">
          {perQ.map((q, i) => (
            <ReviewItem key={i} q={q} idx={i} />
          ))}
        </div>
      </section>

      <div className="mt-12 flex flex-wrap items-center justify-between gap-4 fade-up fade-up-3">
        <button
          onClick={() => window.print()}
          className="font-body btn-ghost inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm uppercase tracking-[0.18em]"
        >
          Print report
        </button>
        <button
          onClick={onRestart}
          className="font-body btn-primary inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm uppercase tracking-[0.18em]"
        >
          New examination
        </button>
      </div>
    </div>
  );
}

function ReviewItem({ q, idx }) {
  const [open, setOpen] = useState(false);
  const wasAttempted = q.userAnswer != null && q.userAnswer !== "";
  return (
    <div
      className="bg-paper rounded-xl border p-4 sm:p-5 transition-all"
      style={{
        borderColor: q.isCorrect
          ? "#1f6e3520"
          : wasAttempted
          ? "#7c2d2940"
          : "#1a161220",
      }}
    >
      <button onClick={() => setOpen(!open)} className="w-full text-left">
        <div className="flex items-start gap-3">
          {q.isCorrect ? (
            <CheckCircle2 className="h-5 w-5 shrink-0 mt-0.5" style={{ color: "#1f6e35" }} />
          ) : wasAttempted ? (
            <XCircle className="h-5 w-5 shrink-0 mt-0.5 accent" />
          ) : (
            <AlertCircle className="h-5 w-5 shrink-0 mt-0.5 ink-mute" />
          )}
          <div className="min-w-0 flex-1">
            <div className="font-body text-[11px] uppercase tracking-[0.18em] ink-mute">
              Q{idx + 1} · {q.subject || "—"} · {q.isCorrect ? "Correct" : wasAttempted ? "Incorrect" : "Skipped"}
            </div>
            <div className="font-display text-base mt-1 leading-snug truncate-3">
              {q.text}
            </div>
          </div>
        </div>
      </button>
      {open && (
        <div className="mt-4 pl-8">
          <div className="hairline mb-4" />
          {q.type === "mcq" && (
            <div className="space-y-2">
              {q.options.map((opt, i) => {
                const isCorrect = i === q.correct_index;
                const isUser = i === q.userAnswer;
                return (
                  <div
                    key={i}
                    className="font-body flex items-center gap-2 rounded-lg px-3 py-2 text-sm"
                    style={{
                      background: isCorrect
                        ? "#1f6e3515"
                        : isUser
                        ? "#7c2d2915"
                        : "transparent",
                      border: `1px solid ${
                        isCorrect ? "#1f6e3540" : isUser ? "#7c2d2940" : "#1a161215"
                      }`,
                    }}
                  >
                    <span className="font-mono text-xs ink-mute w-5">
                      {String.fromCharCode(65 + i)}
                    </span>
                    <span className="flex-1">{opt}</span>
                    {isCorrect && (
                      <span className="font-body text-[10px] uppercase tracking-[0.18em]" style={{ color: "#1f6e35" }}>
                        Correct
                      </span>
                    )}
                    {isUser && !isCorrect && (
                      <span className="font-body text-[10px] uppercase tracking-[0.18em] accent">
                        Your answer
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {q.type === "numeric" && (
            <div className="font-body text-sm space-y-1">
              <div>
                <span className="ink-mute">Your answer: </span>
                <span className="font-mono">{wasAttempted ? q.userAnswer : "—"}</span>
              </div>
              <div>
                <span className="ink-mute">Correct answer: </span>
                <span className="font-mono">{q.correct_value}</span>
              </div>
            </div>
          )}
          {q.explanation && (
            <div className="font-body mt-4 rounded-lg bg-white/40 p-3 text-sm leading-relaxed">
              <div className="text-[11px] uppercase tracking-[0.18em] ink-mute mb-1">
                Solution
              </div>
              {q.explanation}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// CONFIRM MODAL
// ─────────────────────────────────────────────────────────────────────────────
function ConfirmModal({ title, body, onCancel, onConfirm }) {
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-paper rounded-2xl border-ink border p-6 max-w-md w-full fade-up"
      >
        <div className="font-display text-2xl mb-2">{title}</div>
        <p className="font-body ink-mute text-sm">{body}</p>
        <div className="mt-6 flex justify-end gap-3">
          <button
            onClick={onCancel}
            className="font-body btn-ghost rounded-full px-5 py-2 text-sm uppercase tracking-[0.18em]"
          >
            Keep going
          </button>
          <button
            onClick={onConfirm}
            className="font-body btn-primary rounded-full px-5 py-2 text-sm uppercase tracking-[0.18em]"
          >
            Submit now
          </button>
        </div>
      </div>
    </div>
  );
}
