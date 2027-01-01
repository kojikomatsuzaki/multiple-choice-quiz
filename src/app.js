/* =========================================================================
   1. Constants, Default Properties & Initial YAML SSOT
   Why: Keep all configuration defaults and initial quiz data in one clear
   place so schema evolution and YAML export stay consistent.
   ========================================================================= */
const STORAGE_KEYS = {
  props: "mcq_v1_properties",
  yaml: "mcq_v1_4_quiz_yaml",
  scores: "mcq_v1_scores",
  github: "mcq_v1_github_config"
};

const DEFAULT_PROPERTIES = {
  username: "こうじ",
  bgmEnabled: true,
  seEnabled: true,
  volume: 60,
  timerEnabled: true,
  timeLimitSec: 15,
  basePoints: 100,
  speedBonusPerSec: 10,
  comboStep: 0.2,
  difficultyMultiplierStep: 0.25,
  survivalPromoteStreak: 3,
  survivalDemoteStep: 1,
  minDifficulty: 1,
  maxDifficulty: 3
};

const DEFAULT_GITHUB_CONFIG = {
  repo: "kojikomatsuzaki/multiple-choice-quiz",
  branch: "main",
  quizPath: "data/quiz-data.yaml",
  scorePath: "data/scores.yaml",
  token: "",
  autoSync: false
};

const INITIAL_QUIZ_YAML = `# Fallback minimal YAML when ./data/quiz-data.yaml cannot be fetched
schema_version: "1.4.0"
updated_at: "2026-12-31T07:20:00+09:00"
genres:
  - id: "ibaraki"
    name: "茨城"
    icon: "🍈"
    color: "#66bb6a"
questions:
  - id: "ibaraki-001"
    genre: "ibaraki"
    difficulty: 1
    question: "茨城県の県庁所在地はどこか？"
    choices:
      - "水戸市"
      - "つくば市"
      - "日立市"
      - "土浦市"
    answer: 0
    explanation: "水戸市は茨城県の中央部に位置し、偕楽園や納豆の産地としても有名です。"
    asked_count: 0
    correct_count: 0
`;

/* =========================================================================
   2. YAML Parser, Serializer & Schema Validator (Zero-Dependency)
   Why: Works 100% offline in Canvas and on iPhone while strictly enforcing
   development-standards v2.0.0 §6 (2-space indent, quoted IDs, duplicate
   key detection, and schema validation).
   ========================================================================= */
const YamlCodec = (() => {
  function parseScalar(raw, lineNo) {
    const s = raw.trim();
    if (s === "" || s === "null" || s === "~") return null;
    if (s === "true") return true;
    if (s === "false") return false;
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      if (s.startsWith('"')) {
        try {
          return JSON.parse(s);
        } catch {
          throw new Error(`行 ${lineNo}: ダブルクォート文字列の構文が不正です`);
        }
      }
      return s.slice(1, -1).replace(/''/g, "'");
    }
    if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10);
    if (/^-?\d+\.\d+$/.test(s)) return Number.parseFloat(s);
    return s;
  }

  function stripComment(line) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === "\\" && inDouble) { i++; continue; }
      if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === "#" && !inSingle && !inDouble) {
        if (i === 0 || line[i - 1] === " ") return line.slice(0, i);
      }
    }
    return line;
  }

  function parse(yamlText) {
    const rawLines = yamlText.replace(/\r\n/g, "\n").split("\n");
    const tokens = [];
    for (let i = 0; i < rawLines.length; i++) {
      const lineNo = i + 1;
      if (rawLines[i].includes("\t")) {
        throw new Error(`行 ${lineNo}: タブ文字は使用できません（空白2文字インデントを使用してください）`);
      }
      const clean = stripComment(rawLines[i]).replace(/\s+$/, "");
      if (!clean.trim()) continue;
      const indent = clean.match(/^ */)[0].length;
      tokens.push({ indent, text: clean.slice(indent), lineNo });
    }

    let pos = 0;
    function parseBlock(minIndent) {
      if (pos >= tokens.length) return null;
      const first = tokens[pos];
      if (first.text.startsWith("- ") || first.text === "-") {
        return parseList(first.indent);
      }
      return parseMap(first.indent);
    }

    function parseList(baseIndent) {
      const arr = [];
      while (pos < tokens.length && tokens[pos].indent === baseIndent) {
        const t = tokens[pos];
        if (!(t.text.startsWith("- ") || t.text === "-")) break;
        const afterDash = t.text === "-" ? "" : t.text.slice(2).trim();
        pos++;
        if (!afterDash) {
          if (pos < tokens.length && tokens[pos].indent > baseIndent) {
            arr.push(parseBlock(tokens[pos].indent));
          } else {
            arr.push(null);
          }
        } else if (afterDash.includes(":") && !afterDash.startsWith('"') && !afterDash.startsWith("'")) {
          // Inline first key of an object inside a list item
          const obj = {};
          const colonIdx = afterDash.indexOf(":");
          const k = afterDash.slice(0, colonIdx).trim();
          const vStr = afterDash.slice(colonIdx + 1).trim();
          obj[k] = vStr ? parseScalar(vStr, t.lineNo) : (pos < tokens.length && tokens[pos].indent > baseIndent + 2 ? parseBlock(tokens[pos].indent) : null);
          while (pos < tokens.length && tokens[pos].indent > baseIndent) {
            const sub = tokens[pos];
            const cIdx = sub.text.indexOf(":");
            if (cIdx === -1) throw new Error(`行 ${sub.lineNo}: キーと値の区切り ':' が見つかりません`);
            const sk = sub.text.slice(0, cIdx).trim();
            if (Object.prototype.hasOwnProperty.call(obj, sk)) {
              throw new Error(`行 ${sub.lineNo}: 重複キー "${sk}" が検出されました`);
            }
            const sv = sub.text.slice(cIdx + 1).trim();
            pos++;
            if (sv) {
              obj[sk] = parseScalar(sv, sub.lineNo);
            } else if (pos < tokens.length && tokens[pos].indent > sub.indent) {
              obj[sk] = parseBlock(tokens[pos].indent);
            } else {
              obj[sk] = null;
            }
          }
          arr.push(obj);
        } else {
          arr.push(parseScalar(afterDash, t.lineNo));
        }
      }
      return arr;
    }

    function parseMap(baseIndent) {
      const obj = {};
      while (pos < tokens.length && tokens[pos].indent === baseIndent) {
        const t = tokens[pos];
        const cIdx = t.text.indexOf(":");
        if (cIdx === -1) throw new Error(`行 ${t.lineNo}: マッピング構文が不正です ("${t.text}")`);
        const k = t.text.slice(0, cIdx).trim();
        if (Object.prototype.hasOwnProperty.call(obj, k)) {
          throw new Error(`行 ${t.lineNo}: 重複キー "${k}" が検出されました`);
        }
        const vStr = t.text.slice(cIdx + 1).trim();
        pos++;
        if (vStr) {
          obj[k] = parseScalar(vStr, t.lineNo);
        } else if (pos < tokens.length && tokens[pos].indent > baseIndent) {
          obj[k] = parseBlock(tokens[pos].indent);
        } else {
          obj[k] = null;
        }
      }
      return obj;
    }

    const result = parseBlock(0);
    if (!result || typeof result !== "object") {
      throw new Error("YAMLのルートはオブジェクト形式である必要があります");
    }
    return result;
  }

  function validateQuizData(data) {
    const errors = [];
    if (!Array.isArray(data.genres) || data.genres.length === 0) {
      errors.push("genres は1件以上の配列である必要があります。");
    }
    if (!Array.isArray(data.questions) || data.questions.length === 0) {
      errors.push("questions は1件以上の配列である必要があります。");
    }
    const genreIds = new Set();
    (data.genres || []).forEach((g, idx) => {
      if (!g || typeof g.id !== "string" || !g.id.trim()) {
        errors.push(`genres[${idx}]: 文字列の id が必要です。`);
      } else if (genreIds.has(g.id)) {
        errors.push(`genres[${idx}]: ジャンル id "${g.id}" が重複しています。`);
      } else {
        genreIds.add(g.id);
      }
      if (!g || typeof g.name !== "string" || !g.name.trim()) {
        errors.push(`genres[${idx}]: name が必要です。`);
      }
    });

    const questionIds = new Set();
    (data.questions || []).forEach((q, idx) => {
      if (!q || typeof q.id !== "string" || !q.id.trim()) {
        errors.push(`questions[${idx}]: 文字列の id が必要です。`);
      } else if (questionIds.has(q.id)) {
        errors.push(`questions[${idx}]: 問題 id "${q.id}" が重複しています。`);
      } else {
        questionIds.add(q.id);
      }
      if (!genreIds.has(q.genre)) {
        errors.push(`questions[${idx}] (${q?.id}): 未定義の genre "${q?.genre}" です。`);
      }
      if (!Number.isInteger(q.difficulty) || q.difficulty < 1) {
        errors.push(`questions[${idx}] (${q?.id}): difficulty は1以上の整数にしてください。`);
      }
      if (typeof q.question !== "string" || !q.question.trim()) {
        errors.push(`questions[${idx}] (${q?.id}): question が空です。`);
      }
      if (!Array.isArray(q.choices) || q.choices.length !== 4) {
        errors.push(`questions[${idx}] (${q?.id}): choices は4つの選択肢が必要です。`);
      }
      if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3) {
        errors.push(`questions[${idx}] (${q?.id}): answer は 0〜3 の整数にしてください。`);
      }
      if (q.asked_count == null) q.asked_count = 0;
      if (q.correct_count == null) q.correct_count = 0;
      if (!Number.isInteger(q.asked_count) || q.asked_count < 0) {
        errors.push(`questions[${idx}] (${q?.id}): asked_count は0以上の整数にしてください。`);
      }
      if (!Number.isInteger(q.correct_count) || q.correct_count < 0) {
        errors.push(`questions[${idx}] (${q?.id}): correct_count は0以上の整数にしてください。`);
      }
    });
    if (errors.length > 0) {
      throw new Error(errors.join("\n"));
    }
    return data;
  }

  function qStr(v) {
    return JSON.stringify(String(v ?? ""));
  }

  function serializeQuizData(data) {
    const lines = [
      "# multiple-choice-quiz YAML SSOT (development-standards v2.0.0)",
      `schema_version: ${qStr(data.schema_version || "1.0.0")}`,
      `updated_at: ${qStr(formatIsoWithTz(new Date()))}`,
      "genres:"
    ];
    for (const g of data.genres) {
      lines.push(`  - id: ${qStr(g.id)}`);
      lines.push(`    name: ${qStr(g.name)}`);
      lines.push(`    icon: ${qStr(g.icon || "🎯")}`);
      lines.push(`    color: ${qStr(g.color || "#29b6f6")}`);
    }
    lines.push("questions:");
    for (const q of data.questions) {
      lines.push(`  - id: ${qStr(q.id)}`);
      lines.push(`    genre: ${qStr(q.genre)}`);
      lines.push(`    difficulty: ${q.difficulty}`);
      lines.push(`    question: ${qStr(q.question)}`);
      lines.push("    choices:");
      for (const c of q.choices) {
        lines.push(`      - ${qStr(c)}`);
      }
      lines.push(`    answer: ${q.answer}`);
      lines.push(`    explanation: ${qStr(q.explanation || "")}`);
      lines.push(`    asked_count: ${q.asked_count ?? 0}`);
      lines.push(`    correct_count: ${q.correct_count ?? 0}`);
    }
    return lines.join("\n") + "\n";
  }

  function serializeScores(scores) {
    const lines = [
      "# multiple-choice-quiz High Scores",
      `updated_at: ${qStr(formatIsoWithTz(new Date()))}`,
      "scores:"
    ];
    for (const s of scores) {
      lines.push(`  - id: ${qStr(s.id)}`);
      lines.push(`    username: ${qStr(s.username)}`);
      lines.push(`    mode: ${qStr(s.mode)}`);
      lines.push(`    genre: ${qStr(s.genre)}`);
      lines.push(`    score: ${s.score}`);
      lines.push(`    correct: ${s.correct}`);
      lines.push(`    total: ${s.total}`);
      lines.push(`    max_combo: ${s.max_combo}`);
      lines.push(`    seed: ${qStr(s.seed)}`);
      lines.push(`    played_at: ${qStr(s.played_at)}`);
    }
    return lines.join("\n") + "\n";
  }

  return { parse, validateQuizData, serializeQuizData, serializeScores };
})();

function formatIsoWithTz(date) {
  const pad = (n) => String(n).padStart(2, "0");
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const absMin = Math.abs(offsetMin);
  const tzH = pad(Math.floor(absMin / 60));
  const tzM = pad(absMin % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${tzH}:${tzM}`;
}

function segmentGraphemes(str) {
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    const seg = new Intl.Segmenter("ja", { granularity: "grapheme" });
    return Array.from(seg.segment(str), (s) => s.segment);
  }
  return Array.from(str);
}

function clampUsername(str) {
  const graphemes = segmentGraphemes(str.trim());
  return graphemes.slice(0, 16).join("");
}

/* =========================================================================
   3. Storage Port & Adapters (LocalStorageAdapter / GitHubApiAdapter)
   Why: Isolating persistence behind explicit adapters satisfies
   development-standards §4 and lets us swap or add multiplayer backends.
   ========================================================================= */
const LocalStorageAdapter = {
  getJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return structuredClone ? structuredClone(fallback) : JSON.parse(JSON.stringify(fallback));
      return { ...fallback, ...JSON.parse(raw) };
    } catch {
      return JSON.parse(JSON.stringify(fallback));
    }
  },
  getArray(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return [...fallback];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [...fallback];
    } catch {
      return [...fallback];
    }
  },
  setJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
  getText(key, fallback) {
    try {
      return localStorage.getItem(key) || fallback;
    } catch {
      return fallback;
    }
  },
  setText(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
};

const GitHubApiAdapter = {
  toBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = "";
    bytes.forEach((b) => { binary += String.fromCharCode(b); });
    return btoa(binary);
  },
  fromBase64Utf8(b64) {
    const binary = atob(b64.replace(/\n/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  },
  async fetchFile(cfg, path) {
    const url = `https://api.github.com/repos/${cfg.repo}/contents/${path}?ref=${encodeURIComponent(cfg.branch || "main")}`;
    const headers = { Accept: "application/vnd.github+json" };
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
    const res = await fetch(url, { headers });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub読込エラー (${res.status})`);
    const json = await res.json();
    return { sha: json.sha, content: this.fromBase64Utf8(json.content || "") };
  },
  async putFile(cfg, path, content, message) {
    if (!cfg.repo || !cfg.token) {
      throw new Error("リポジトリ名とFine-grained PATを設定してください");
    }
    let existingSha = null;
    try {
      const existing = await this.fetchFile(cfg, path);
      if (existing) existingSha = existing.sha;
    } catch {
      // Proceed as new file creation if not found
    }
    const url = `https://api.github.com/repos/${cfg.repo}/contents/${path}`;
    const body = {
      message,
      content: this.toBase64Utf8(content),
      branch: cfg.branch || "main"
    };
    if (existingSha) body.sha = existingSha;
    const res = await fetch(url, {
      method: "PUT",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`GitHub保存エラー (${res.status}): ${errText.slice(0, 80)}`);
    }
    return await res.json();
  }
};

/* =========================================================================
   4. Pure Quiz Game Engine (Seeded PRNG + Adaptive Survival + Scoring)
   Why: Decoupled from DOM so Ghost Battle and Real-Time VS adapters can
   replay identical seeded question sequences without rewriting game rules.
   ========================================================================= */
function createSeededRng(seedNum) {
  let a = seedNum >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng(list, rng) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function createMatchSession({ mode, genreId, challengeDifficulty, quizData, props, seed }) {
  const numericSeed = seed ?? Math.floor(100000 + Math.random() * 900000);
  const rng = createSeededRng(numericSeed);

  let pool = quizData.questions.filter((q) => genreId === "all" || q.genre === genreId);
  if (mode === "challenge" && challengeDifficulty !== "all") {
    const diffNum = Number(challengeDifficulty);
    const diffPool = pool.filter((q) => q.difficulty === diffNum);
    if (diffPool.length > 0) pool = diffPool;
  }

  const challengeQueue = mode === "challenge" ? shuffleWithRng(pool, rng).slice(0, 10) : [];

  return {
    mode,
    genreId,
    challengeDifficulty,
    seed: String(numericSeed),
    rng,
    pool,
    challengeQueue,
    seenIds: new Set(),
    questionIndex: 0,
    lives: 3,
    score: 0,
    streak: 0,
    maxCombo: 0,
    promoteCounter: 0,
    currentDifficulty: mode === "survival" ? props.minDifficulty : (challengeDifficulty === "all" ? 1 : Number(challengeDifficulty)),
    lifeline5050Used: false,
    answeredLog: [],
    currentQuestion: null,
    currentChoices: [],
    isFinished: false
  };
}

function pickNextQuestion(session, props) {
  if (session.mode === "challenge") {
    if (session.questionIndex >= session.challengeQueue.length) {
      session.isFinished = true;
      return null;
    }
    const q = session.challengeQueue[session.questionIndex];
    session.currentQuestion = q;
    session.currentDifficulty = q.difficulty;
  } else {
    // Survival adaptive difficulty selection
    if (session.lives <= 0 || session.pool.length === 0) {
      session.isFinished = true;
      return null;
    }
    let unseen = session.pool.filter((q) => !session.seenIds.has(q.id));
    if (unseen.length === 0) {
      session.seenIds.clear();
      unseen = [...session.pool];
    }
    // Prefer exact currentDifficulty, otherwise nearest difficulty
    let candidates = unseen.filter((q) => q.difficulty === session.currentDifficulty);
    if (candidates.length === 0) {
      unseen.sort((a, b) => Math.abs(a.difficulty - session.currentDifficulty) - Math.abs(b.difficulty - session.currentDifficulty));
      const bestDist = Math.abs(unseen[0].difficulty - session.currentDifficulty);
      candidates = unseen.filter((q) => Math.abs(q.difficulty - session.currentDifficulty) === bestDist);
    }
    const picked = candidates[Math.floor(session.rng() * candidates.length)];
    session.seenIds.add(picked.id);
    session.currentQuestion = picked;
  }

  // Shuffle choices while tracking which shuffled slot is correct
  const indexedChoices = session.currentQuestion.choices.map((text, origIdx) => ({
    text,
    isCorrect: origIdx === session.currentQuestion.answer
  }));
  session.currentChoices = shuffleWithRng(indexedChoices, session.rng);
  return session.currentQuestion;
}

function evaluateAnswer(session, slotIndex, remainingSec, props) {
  const q = session.currentQuestion;
  const isTimeout = slotIndex === -1;
  const chosen = isTimeout ? null : session.currentChoices[slotIndex];
  const isCorrect = Boolean(chosen && chosen.isCorrect);

  let pointsGained = 0;
  let levelChange = 0;

  if (isCorrect) {
    session.streak += 1;
    if (session.streak > session.maxCombo) session.maxCombo = session.streak;

    const speedPart = props.timerEnabled ? Math.round(remainingSec * props.speedBonusPerSec) : 0;
    const comboMult = 1 + Math.min(session.streak - 1, 10) * props.comboStep;
    const diffMult = 1 + (q.difficulty - 1) * props.difficultyMultiplierStep;
    pointsGained = Math.round((props.basePoints + speedPart) * comboMult * diffMult);
    session.score += pointsGained;

    if (session.mode === "survival") {
      session.promoteCounter += 1;
      if (session.promoteCounter >= props.survivalPromoteStreak) {
        session.promoteCounter = 0;
        const nextDiff = Math.min(props.maxDifficulty, session.currentDifficulty + 1);
        if (nextDiff > session.currentDifficulty) {
          session.currentDifficulty = nextDiff;
          levelChange = 1;
        }
      }
    }
  } else {
    session.streak = 0;
    session.promoteCounter = 0;
    if (session.mode === "survival") {
      session.lives -= 1;
      const prevDiff = session.currentDifficulty;
      session.currentDifficulty = Math.max(props.minDifficulty, session.currentDifficulty - props.survivalDemoteStep);
      if (session.currentDifficulty < prevDiff) levelChange = -1;
      if (session.lives <= 0) session.isFinished = true;
    }
  }

  session.answeredLog.push({
    questionId: q.id,
    question: q.question,
    genre: q.genre,
    difficulty: q.difficulty,
    correctText: q.choices[q.answer],
    chosenText: isTimeout ? "（時間切れ）" : (chosen ? chosen.text : ""),
    explanation: q.explanation,
    isCorrect,
    pointsGained
  });

  session.questionIndex += 1;
  if (session.mode === "challenge" && session.questionIndex >= session.challengeQueue.length) {
    session.isFinished = true;
  }

  return { isCorrect, isTimeout, pointsGained, levelChange };
}

/* =========================================================================
   5. Web Audio Synthesizer (BGM & SE)
   Why: Pure Web Audio API avoids external audio files and works offline on
   iOS Safari once unlocked by the first user pointer/click event.
   ========================================================================= */
const SoundEngine = (() => {
  let ctx = null;
  let bgmTimer = null;
  let currentBgm = null;
  let bgmStep = 0;

  function ensureContext() {
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      ctx = new AudioCtx();
    }
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function getGain(mult = 1) {
    return Math.max(0.001, (appState.props.volume / 100) * 0.25 * mult);
  }

  function playTone(freq, duration, type = "triangle", startOffset = 0, gainMult = 1) {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime + startOffset;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(getGain(gainMult), now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  const OPENING_MELODY = [523.25, 659.25, 783.99, 659.25, 880.0, 783.99, 659.25, 587.33];
  const SETTINGS_MELODY = [392.0, 493.88, 587.33, 493.88, 440.0, 523.25, 493.88, 392.0];

  function startBgm(kind) {
    if (!appState.props.bgmEnabled) { stopBgm(); return; }
    if (currentBgm === kind && bgmTimer) return;
    stopBgm();
    const ac = ensureContext();
    if (!ac) return;
    currentBgm = kind;
    bgmStep = 0;
    const seq = kind === "settings" ? SETTINGS_MELODY : OPENING_MELODY;
    const intervalMs = kind === "settings" ? 520 : 280;
    bgmTimer = setInterval(() => {
      if (!appState.props.bgmEnabled) { stopBgm(); return; }
      const note = seq[bgmStep % seq.length];
      playTone(note, intervalMs / 1000 * 0.85, kind === "settings" ? "sine" : "triangle", 0, 0.36);
      if (bgmStep % 2 === 0) {
        playTone(note / 2, intervalMs / 1000 * 1.2, "sine", 0, 0.22);
      }
      bgmStep++;
    }, intervalMs);
  }

  function stopBgm() {
    if (bgmTimer) {
      clearInterval(bgmTimer);
      bgmTimer = null;
    }
    currentBgm = null;
  }

  function playSe(name) {
    if (!appState.props.seEnabled) return;
    if (name === "tap") {
      playTone(620, 0.07, "sine", 0, 0.6);
      playTone(860, 0.06, "triangle", 0.03, 0.4);
    } else if (name === "question") {
      // ジャン！ジャン！
      playTone(392.0, 0.14, "sawtooth", 0, 0.55);
      playTone(523.25, 0.14, "triangle", 0, 0.65);
      playTone(493.88, 0.22, "sawtooth", 0.18, 0.6);
      playTone(659.25, 0.26, "triangle", 0.18, 0.7);
    } else if (name === "tick") {
      playTone(980, 0.05, "square", 0, 0.35);
    } else if (name === "correct") {
      // ピンポーン！
      playTone(880, 0.14, "sine", 0, 0.8);
      playTone(1174.66, 0.32, "triangle", 0.11, 0.9);
    } else if (name === "levelup") {
      [523.25, 659.25, 783.99, 1046.5].forEach((n, i) => playTone(n, 0.16, "triangle", i * 0.07, 0.8));
    } else if (name === "wrong") {
      // ブブー
      playTone(190, 0.18, "sawtooth", 0, 0.65);
      playTone(165, 0.28, "sawtooth", 0.17, 0.7);
    } else if (name === "gameover") {
      [392, 349.23, 329.63, 261.63].forEach((n, i) => playTone(n, 0.24, "triangle", i * 0.14, 0.75));
    } else if (name === "fanfare") {
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((n, i) => playTone(n, 0.22, "triangle", i * 0.09, 0.85));
    }
  }

  return { ensureContext, startBgm, stopBgm, playSe };
})();

/* =========================================================================
   6. Application State & UI Controller
   ========================================================================= */
const appState = {
  props: LocalStorageAdapter.getJson(STORAGE_KEYS.props, DEFAULT_PROPERTIES),
  ghConfig: LocalStorageAdapter.getJson(STORAGE_KEYS.github, DEFAULT_GITHUB_CONFIG),
  scores: LocalStorageAdapter.getArray(STORAGE_KEYS.scores, []),
  quizYamlText: LocalStorageAdapter.getText(STORAGE_KEYS.yaml, INITIAL_QUIZ_YAML),
  quizData: null,
  selectedMode: "challenge",
  selectedGenre: "all",
  selectedChallengeDiff: "all",
  session: null,
  timerInterval: null,
  remainingSec: 15,
  lastTickSec: -1,
  questionLocked: false,
  audioUnlocked: false,
  activeScreen: "home"
};

// Safely load initial YAML
try {
  appState.quizData = YamlCodec.validateQuizData(YamlCodec.parse(appState.quizYamlText));
} catch {
  appState.quizYamlText = INITIAL_QUIZ_YAML;
  appState.quizData = YamlCodec.validateQuizData(YamlCodec.parse(INITIAL_QUIZ_YAML));
}

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

function showComboFloat(text, bg = "var(--pop-yellow)") {
  const el = $("comboFloat");
  el.textContent = text;
  el.style.background = bg;
  el.classList.remove("show");
  void el.offsetWidth;
  el.classList.add("show");
}

let confirmResolver = null;
function openConfirm(title, message) {
  $("confirmTitle").textContent = title;
  $("confirmMessage").textContent = message;
  $("confirmModal").classList.add("open");
  return new Promise((resolve) => { confirmResolver = resolve; });
}

function closeConfirm(result) {
  $("confirmModal").classList.remove("open");
  if (confirmResolver) {
    const fn = confirmResolver;
    confirmResolver = null;
    fn(result);
  }
}

function unlockAudioOnFirstGesture() {
  if (appState.audioUnlocked) return;
  appState.audioUnlocked = true;
  SoundEngine.ensureContext();
  if (appState.props.bgmEnabled && appState.activeScreen === "home") {
    SoundEngine.startBgm("opening");
  }
}

function switchScreen(name) {
  appState.activeScreen = name;
  ["homeScreen", "playScreen", "resultScreen"].forEach((id) => {
    $(id).classList.toggle("active", id === `${name}Screen`);
  });
  if (name === "home" && appState.audioUnlocked && appState.props.bgmEnabled) {
    SoundEngine.startBgm("opening");
  } else if (name === "play") {
    SoundEngine.stopBgm();
  }
}

function getGenreMap() {
  const map = new Map();
  for (const g of appState.quizData.genres) map.set(g.id, g);
  return map;
}

function renderHeader() {
  $("headerUserChip").textContent = appState.props.username || "ゲスト";
  const soundOn = appState.props.bgmEnabled || appState.props.seEnabled;
  $("quickSoundBtn").textContent = soundOn ? "🔊" : "🔇";
  $("quickSoundBtn").classList.toggle("sound-on", soundOn);
}

function renderHome() {
  renderHeader();
  $("homeSummaryBadge").textContent = appState.props.timerEnabled
    ? `標準 ${appState.props.timeLimitSec}秒`
    : "タイマーなし";
  const genreCount = appState.quizData.genres.length;
  const questionCount = appState.quizData.questions.length;
  const heroSub = $("heroSub");
  if (heroSub) {
    heroSub.textContent = `${genreCount}ジャンル・全${questionCount}問 × アダプティブ難易度`;
  }
  $("totalQuestionBadge").textContent = `全 ${questionCount} 問`;

  document.querySelectorAll(".mode-tile").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.mode === appState.selectedMode);
  });

  $("challengeDiffSection").style.display = appState.selectedMode === "challenge" ? "block" : "none";
  $("survivalRuleHint").style.display = appState.selectedMode === "survival" ? "block" : "none";
  $("survivalHintText").textContent =
    `❤️ ライフ3・Lv.${appState.props.minDifficulty}から開始 → ${appState.props.survivalPromoteStreak}連続正解で難易度+1（上限Lv.${appState.props.maxDifficulty}）、ミスで-${appState.props.survivalDemoteStep}！`;

  // Render genre grid dynamically from YAML SSOT
  const counts = new Map();
  for (const q of appState.quizData.questions) {
    counts.set(q.genre, (counts.get(q.genre) || 0) + 1);
  }

  const grid = $("genreGrid");
  grid.innerHTML = "";

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = `genre-pill all-genre ${appState.selectedGenre === "all" ? "selected" : ""}`;
  allBtn.innerHTML = `<span class="genre-left"><span>🌈</span><span>全ジャンルミックス</span></span><span class="genre-count">${appState.quizData.questions.length}問</span>`;
  allBtn.addEventListener("click", () => {
    unlockAudioOnFirstGesture();
    SoundEngine.playSe("tap");
    appState.selectedGenre = "all";
    renderHome();
  });
  grid.appendChild(allBtn);

  for (const g of appState.quizData.genres) {
    const count = counts.get(g.id) || 0;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `genre-pill ${appState.selectedGenre === g.id ? "selected" : ""}`;
    btn.innerHTML = `
      <span class="genre-left">
        <span class="genre-dot" style="background:${g.color || "#29b6f6"}"></span>
        <span>${g.icon || "🎯"} ${g.name}</span>
      </span>
      <span class="genre-count">${count}問</span>
    `;
    btn.addEventListener("click", () => {
      unlockAudioOnFirstGesture();
      SoundEngine.playSe("tap");
      appState.selectedGenre = g.id;
      renderHome();
    });
    grid.appendChild(btn);
  }

  // If selected genre was deleted in YAML, fall back to all
  if (appState.selectedGenre !== "all" && !appState.quizData.genres.some((g) => g.id === appState.selectedGenre)) {
    appState.selectedGenre = "all";
    renderHome();
  }
}

function stopQuestionTimer() {
  if (appState.timerInterval) {
    clearInterval(appState.timerInterval);
    appState.timerInterval = null;
  }
}

function startMatch() {
  unlockAudioOnFirstGesture();
  SoundEngine.playSe("tap");
  const session = createMatchSession({
    mode: appState.selectedMode,
    genreId: appState.selectedGenre,
    challengeDifficulty: appState.selectedChallengeDiff,
    quizData: appState.quizData,
    props: appState.props
  });

  if (session.pool.length === 0) {
    showToast("このジャンルには問題がありません。YAMLから追加してください！");
    return;
  }

  appState.session = session;
  switchScreen("play");
  presentNextQuestion();
}

function presentNextQuestion() {
  stopQuestionTimer();
  const s = appState.session;
  const q = pickNextQuestion(s, appState.props);
  if (!q) {
    finishMatch();
    return;
  }

  appState.questionLocked = false;
  $("feedbackBox").classList.remove("show", "ok", "ng");
  $("playTools").style.display = "flex";
  $("lifeline5050Btn").disabled = s.lifeline5050Used;

  // HUD
  if (s.mode === "challenge") {
    $("hudProgressLabel").textContent = `第 ${s.questionIndex + 1} / ${s.challengeQueue.length} 問`;
    $("hudLivesOrCombo").textContent = `🔥 ${s.streak} コンボ`;
  } else {
    $("hudProgressLabel").textContent = `サバイバル 第 ${s.questionIndex + 1} 問`;
    $("hudLivesOrCombo").textContent = `${"❤️".repeat(Math.max(0, s.lives))}${"🤍".repeat(Math.max(0, 3 - s.lives))} 🔥${s.streak}`;
  }
  $("hudScore").textContent = `${s.score.toLocaleString()} pt`;

  const lvClass = q.difficulty <= 1 ? "lv1" : (q.difficulty === 2 ? "lv2" : "lv3");
  const diffBadge = $("hudDiffBadge");
  diffBadge.className = `diff-badge ${lvClass}`;
  diffBadge.textContent = `Lv.${q.difficulty}`;

  const genreObj = getGenreMap().get(q.genre) || { name: q.genre, icon: "🎯", color: "#29b6f6" };
  const tag = $("qGenreTag");
  tag.textContent = `${genreObj.icon} ${genreObj.name}`;
  tag.style.background = genreObj.color || "#29b6f6";

  const accText = q.asked_count > 0
    ? `過去正答率 ${Math.round((q.correct_count / q.asked_count) * 100)}% (${q.correct_count}/${q.asked_count})`
    : "初出題！";
  $("qStatsTag").textContent = accText;
  $("qText").textContent = q.question;

  // Choices
  const letters = ["A", "B", "C", "D"];
  const list = $("choicesList");
  list.innerHTML = "";
  s.currentChoices.forEach((choice, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "choice-btn";
    btn.dataset.slot = String(idx);
    btn.innerHTML = `<span class="choice-letter">${letters[idx]}</span><span>${escapeHtml(choice.text)}</span>`;
    btn.addEventListener("click", () => handleChoiceSelect(idx));
    list.appendChild(btn);
  });

  SoundEngine.playSe("question");

  // Timer
  if (appState.props.timerEnabled) {
    $("timerWrap").style.display = "flex";
    appState.remainingSec = appState.props.timeLimitSec;
    appState.lastTickSec = Math.ceil(appState.remainingSec);
    updateTimerBar();
    const startTs = performance.now();
    appState.timerInterval = setInterval(() => {
      const elapsed = (performance.now() - startTs) / 1000;
      appState.remainingSec = Math.max(0, appState.props.timeLimitSec - elapsed);
      updateTimerBar();
      const secInt = Math.ceil(appState.remainingSec);
      if (secInt <= 5 && secInt >= 1 && secInt !== appState.lastTickSec) {
        appState.lastTickSec = secInt;
        SoundEngine.playSe("tick");
      }
      if (appState.remainingSec <= 0) {
        stopQuestionTimer();
        handleChoiceSelect(-1);
      }
    }, 80);
  } else {
    $("timerWrap").style.display = "none";
  }
}

function updateTimerBar() {
  const pct = Math.max(0, Math.min(100, (appState.remainingSec / appState.props.timeLimitSec) * 100));
  const fill = $("timerFill");
  fill.style.width = `${pct}%`;
  fill.classList.toggle("danger", appState.remainingSec <= 5);
  fill.classList.toggle("warn", appState.remainingSec > 5 && pct <= 50);
  $("timerNum").textContent = `${appState.remainingSec.toFixed(1)}s`;
}

function handleChoiceSelect(slotIndex) {
  if (appState.questionLocked) return;
  appState.questionLocked = true;
  stopQuestionTimer();

  const s = appState.session;
  const result = evaluateAnswer(s, slotIndex, appState.remainingSec, appState.props);

  // Highlight choices
  const buttons = $("choicesList").querySelectorAll(".choice-btn");
  buttons.forEach((btn, idx) => {
    btn.disabled = true;
    if (s.currentChoices[idx].isCorrect) {
      btn.classList.add("correct");
    } else if (idx === slotIndex) {
      btn.classList.add("wrong");
    }
  });

  $("hudScore").textContent = `${s.score.toLocaleString()} pt`;
  $("playTools").style.display = "none";

  if (result.isCorrect) {
    if (result.levelChange > 0) {
      SoundEngine.playSe("levelup");
      showComboFloat(`⭐ LEVEL UP! Lv.${s.currentDifficulty}`, "#fff3b0");
    } else {
      SoundEngine.playSe("correct");
      if (s.streak >= 2) showComboFloat(`🔥 ${s.streak} COMBO!`, "#ffd6e0");
    }
  } else {
    SoundEngine.playSe("wrong");
    if (result.levelChange < 0) {
      showComboFloat(`📉 Lv.${s.currentDifficulty} にダウン`, "#e1f5fe");
    }
  }

  const fb = $("feedbackBox");
  fb.classList.add("show", result.isCorrect ? "ok" : "ng");
  $("feedbackTitle").textContent = result.isCorrect
    ? "⭕ せいかい！"
    : (result.isTimeout ? "⏰ じかんぎれ…" : "❌ ざんねん！");
  $("feedbackPoints").textContent = result.isCorrect ? `+${result.pointsGained} pt` : "+0 pt";
  $("feedbackExp").textContent = s.currentQuestion.explanation || "（解説なし）";
  $("nextQuestionBtn").textContent = s.isFinished ? "🏆 けっかを見る ▶" : "つぎの問題へ ▶";
}

function useLifeline5050() {
  const s = appState.session;
  if (!s || s.lifeline5050Used || appState.questionLocked) return;
  s.lifeline5050Used = true;
  $("lifeline5050Btn").disabled = true;
  SoundEngine.playSe("tap");

  const wrongSlots = [];
  s.currentChoices.forEach((c, idx) => {
    if (!c.isCorrect) wrongSlots.push(idx);
  });
  const toRemove = shuffleWithRng(wrongSlots, s.rng).slice(0, 2);
  const buttons = $("choicesList").querySelectorAll(".choice-btn");
  toRemove.forEach((idx) => {
    if (buttons[idx]) buttons[idx].classList.add("eliminated");
  });
}

async function finishMatch() {
  stopQuestionTimer();
  const s = appState.session;
  const total = s.answeredLog.length;
  const correct = s.answeredLog.filter((item) => item.isCorrect).length;
  const accuracy = total > 0 ? Math.round((correct / total) * 100) : 0;

  // Update asked_count & correct_count in YAML SSOT
  const qMap = new Map(appState.quizData.questions.map((q) => [q.id, q]));
  for (const entry of s.answeredLog) {
    const q = qMap.get(entry.questionId);
    if (q) {
      q.asked_count = (q.asked_count || 0) + 1;
      if (entry.isCorrect) q.correct_count = (q.correct_count || 0) + 1;
    }
  }
  appState.quizYamlText = YamlCodec.serializeQuizData(appState.quizData);
  LocalStorageAdapter.setText(STORAGE_KEYS.yaml, appState.quizYamlText);

  // Save score record
  const record = {
    id: `score-${Date.now()}`,
    username: appState.props.username || "ゲスト",
    mode: s.mode,
    genre: s.genreId,
    score: s.score,
    correct,
    total,
    max_combo: s.maxCombo,
    seed: s.seed,
    played_at: formatIsoWithTz(new Date())
  };
  appState.scores.unshift(record);
  appState.scores = appState.scores.slice(0, 50);
  LocalStorageAdapter.setJson(STORAGE_KEYS.scores, appState.scores);

  // Rank calculation
  let rank = "C";
  let headline = "ナイスチャレンジ！";
  if (accuracy >= 90 || (s.mode === "survival" && correct >= 12)) {
    rank = "S"; headline = "パーフェクト級！お見事！";
  } else if (accuracy >= 70 || (s.mode === "survival" && correct >= 7)) {
    rank = "A"; headline = "すごい！好成績です！";
  } else if (accuracy >= 50 || (s.mode === "survival" && correct >= 4)) {
    rank = "B"; headline = "いい調子！次もいける！";
  }

  if (rank === "S" || rank === "A") SoundEngine.playSe("fanfare");
  else SoundEngine.playSe("gameover");

  $("resultRank").textContent = rank;
  $("resultHeadline").textContent = headline;
  const genreLabel = s.genreId === "all"
    ? "全ジャンルミックス"
    : (getGenreMap().get(s.genreId)?.name || s.genreId);
  $("resultSubline").textContent = `${s.mode === "challenge" ? "10問チャレンジ" : "サバイバル"} / ${genreLabel}`;
  $("resScore").textContent = `${s.score.toLocaleString()} pt`;
  $("resCorrect").textContent = `${correct}/${total} (${accuracy}%)`;
  $("resMaxCombo").textContent = `${s.maxCombo}`;
  $("resultSeedNote").textContent = `Match Seed: #${s.seed}（将来のゴースト対戦用）`;

  // Review list with safe per-question correction request UI
  const reviewList = $("reviewList");
  reviewList.innerHTML = "";
  s.answeredLog.forEach((item, i) => {
    const qObj = qMap.get(item.questionId);
    const rateStr = qObj && qObj.asked_count > 0
      ? `${Math.round((qObj.correct_count / qObj.asked_count) * 100)}% (${qObj.correct_count}/${qObj.asked_count})`
      : "--";
    const div = document.createElement("div");
    div.className = `review-item ${item.isCorrect ? "ok" : "ng"}`;
    div.innerHTML = `
      <div><strong>Q${i + 1} ${item.isCorrect ? "⭕" : "❌"} [Lv.${item.difficulty}]</strong> ${escapeHtml(item.question)}</div>
      <div style="margin-top:4px;">正解: <strong>${escapeHtml(item.correctText)}</strong>${!item.isCorrect ? ` / あなた: ${escapeHtml(item.chosenText)}` : ""}</div>
      <div class="muted-note" style="margin-top:3px;">${escapeHtml(item.explanation || "")} ／ 通算正答率: ${rateStr}</div>
      <button type="button" class="report-toggle-btn">🛠️ この問題の訂正・修正を依頼</button>
      <div class="report-box">
        <p class="muted-note">※ ユーザ名・投稿日時とともにGitHubの公開Issueとして記録されます（入力内容はプレーンテキストとして無害化されます）。</p>
        <textarea class="report-textarea" maxlength="500" placeholder="気になった点や修正案を入力してください（500文字以内）"></textarea>
        <div class="report-actions">
          <button type="button" class="pop-btn purple small-btn report-gh-btn">🐙 GitHubで送る</button>
          <button type="button" class="pop-btn ghost small-btn report-copy-btn">📋 依頼文をコピー</button>
        </div>
      </div>
    `;
    const toggleBtn = div.querySelector(".report-toggle-btn");
    const box = div.querySelector(".report-box");
    const ta = div.querySelector(".report-textarea");
    const ghBtn = div.querySelector(".report-gh-btn");
    const copyBtn = div.querySelector(".report-copy-btn");

    toggleBtn.addEventListener("click", () => {
      SoundEngine.playSe("tap");
      box.classList.toggle("open");
      if (box.classList.contains("open")) ta.focus();
    });

    ghBtn.addEventListener("click", () => {
      SoundEngine.playSe("tap");
      const payload = buildCorrectionIssuePayload(item, ta.value);
      if (!payload.cleanComment) {
        showToast("訂正・修正の内容を入力してください");
        return;
      }
      window.open(payload.url, "_blank", "noopener,noreferrer");
      showToast("GitHub Issue作成画面を開きました（送信で記録・通知されます）");
    });

    copyBtn.addEventListener("click", async () => {
      SoundEngine.playSe("tap");
      const payload = buildCorrectionIssuePayload(item, ta.value);
      if (!payload.cleanComment) {
        showToast("訂正・修正の内容を入力してください");
        return;
      }
      const fullText = `${payload.title}\n\n${payload.body}`;
      try {
        await navigator.clipboard.writeText(fullText);
        showToast("無害化した訂正依頼文をコピーしました");
      } catch {
        ta.select();
        document.execCommand("copy");
        showToast("依頼文をコピーしました");
      }
    });

    reviewList.appendChild(div);
  });

  $("resultSyncStatus").textContent = "💾 ローカルYAML＆記録を更新しました";
  switchScreen("result");

  // Optional GitHub Auto-Sync
  if (appState.ghConfig.autoSync && appState.ghConfig.repo && appState.ghConfig.token) {
    $("resultSyncStatus").textContent = "🐙 GitHubへ同期中...";
    try {
      await pushToGitHub();
      $("resultSyncStatus").textContent = "✅ GitHub（YAML＆スコア）へ保存しました！";
    } catch (err) {
      $("resultSyncStatus").textContent = `⚠️ ローカル保存済（GitHub同期失敗: ${err.message}）`;
    }
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* Strictly sanitize user-submitted correction text so injected HTML/JS or
   Markdown breakouts cannot execute in the app or in GitHub Issues. */
function sanitizeFeedbackText(raw) {
  const noCtrl = String(raw ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  const graphemes = segmentGraphemes(noCtrl.trim());
  return graphemes.slice(0, 500).join("");
}

function neutralizeFence(text) {
  return String(text ?? "").replace(/`{3,}/g, "'''");
}

function buildCorrectionIssuePayload(item, rawComment) {
  const cleanComment = sanitizeFeedbackText(rawComment);
  const repo = (appState.ghConfig.repo || "kojikomatsuzaki/multiple-choice-quiz").replace(/[^a-zA-Z0-9._\/-]/g, "");
  const reporter = clampUsername(appState.props.username || "ゲスト") || "ゲスト";
  const submittedAt = formatIsoWithTz(new Date());
  const title = `[問題訂正依頼] ${item.questionId}`;
  const body = [
    "### 問題訂正・修正依頼",
    `- 問題ID: \`${item.questionId}\``,
    `- 難易度: Lv.${item.difficulty}`,
    `- 報告ユーザ名: ${neutralizeFence(reporter)}`,
    `- 投稿日時: ${submittedAt}`,
    "",
    "### 対象の問題（引用）",
    "```text",
    neutralizeFence(item.question),
    `正解: ${neutralizeFence(item.correctText)}`,
    "```",
    "",
    "### 指摘・修正案（プレーンテキスト）",
    "```text",
    neutralizeFence(cleanComment || "（コメント未入力）"),
    "```"
  ].join("\n");
  const url = `https://github.com/${repo}/issues/new?labels=${encodeURIComponent("question-feedback")}&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  return { cleanComment, title, body, url };
}

/* === Drawer & Settings Sync === */
function populateDrawerFields() {
  const p = appState.props;
  $("propUsername").value = p.username;
  updateUsernameCounter();
  $("propBgm").checked = p.bgmEnabled;
  $("propSe").checked = p.seEnabled;
  $("propVolume").value = p.volume;
  $("propVolumeVal").textContent = `${p.volume}%`;
  $("propTimerEnabled").checked = p.timerEnabled;
  $("propTimeLimit").value = p.timeLimitSec;
  $("propBasePoints").value = p.basePoints;
  $("propSpeedBonus").value = p.speedBonusPerSec;
  $("propComboStep").value = p.comboStep;
  $("propDiffStep").value = p.difficultyMultiplierStep;
  $("propPromoteStreak").value = p.survivalPromoteStreak;
  $("propDemoteStep").value = p.survivalDemoteStep;
  $("propMaxDifficulty").value = p.maxDifficulty;

  $("yamlEditor").value = appState.quizYamlText;
  $("yamlErrorBanner").classList.remove("show");

  const gh = appState.ghConfig;
  $("ghRepo").value = gh.repo || "";
  $("ghBranch").value = gh.branch || "main";
  $("ghQuizPath").value = gh.quizPath || "data/quiz-data.yaml";
  $("ghScorePath").value = gh.scorePath || "data/scores.yaml";
  $("ghToken").value = gh.token || "";
  $("ghAutoSync").checked = Boolean(gh.autoSync);

  renderScoreHistory();
}

function updateUsernameCounter() {
  const count = segmentGraphemes($("propUsername").value).length;
  $("usernameCounter").textContent = `現在: ${count} / 16 文字（Unicode書記素単位）`;
  $("usernameCounter").style.color = count > 16 ? "var(--danger-dark)" : "var(--ink-sub)";
}

function renderScoreHistory() {
  const list = $("scoreHistoryList");
  list.innerHTML = "";
  if (appState.scores.length === 0) {
    list.innerHTML = '<p class="muted-note">まだプレイ記録がありません。</p>';
    return;
  }
  appState.scores.slice(0, 15).forEach((s) => {
    const row = document.createElement("div");
    row.className = "score-row";
    const modeLabel = s.mode === "challenge" ? "10問" : "サバイバル";
    row.innerHTML = `
      <span>${escapeHtml(s.username)} (${modeLabel})</span>
      <span>${s.score.toLocaleString()}pt (${s.correct}/${s.total})</span>
    `;
    list.appendChild(row);
  });
}

function openDrawer() {
  unlockAudioOnFirstGesture();
  SoundEngine.playSe("tap");
  populateDrawerFields();
  $("drawerBackdrop").classList.add("open");
  if (appState.props.bgmEnabled) SoundEngine.startBgm("settings");
}

function closeDrawer() {
  SoundEngine.playSe("tap");
  $("drawerBackdrop").classList.remove("open");
  if (appState.activeScreen === "home" && appState.props.bgmEnabled) {
    SoundEngine.startBgm("opening");
  } else if (appState.activeScreen !== "home") {
    SoundEngine.stopBgm();
  }
}

function savePropertiesFromForm() {
  const rawName = $("propUsername").value;
  const clampedName = clampUsername(rawName) || "ゲスト";
  $("propUsername").value = clampedName;
  updateUsernameCounter();

  const maxDiff = Math.max(1, Math.min(10, parseInt($("propMaxDifficulty").value, 10) || 3));
  appState.props = {
    username: clampedName,
    bgmEnabled: $("propBgm").checked,
    seEnabled: $("propSe").checked,
    volume: Math.max(0, Math.min(100, parseInt($("propVolume").value, 10) || 60)),
    timerEnabled: $("propTimerEnabled").checked,
    timeLimitSec: Math.max(5, Math.min(60, parseInt($("propTimeLimit").value, 10) || 15)),
    basePoints: Math.max(10, Math.min(1000, parseInt($("propBasePoints").value, 10) || 100)),
    speedBonusPerSec: Math.max(0, Math.min(100, parseInt($("propSpeedBonus").value, 10) || 10)),
    comboStep: Math.max(0, Math.min(1, parseFloat($("propComboStep").value) || 0)),
    difficultyMultiplierStep: Math.max(0, Math.min(1, parseFloat($("propDiffStep").value) || 0)),
    survivalPromoteStreak: Math.max(1, Math.min(10, parseInt($("propPromoteStreak").value, 10) || 3)),
    survivalDemoteStep: Math.max(0, Math.min(5, parseInt($("propDemoteStep").value, 10) || 1)),
    minDifficulty: 1,
    maxDifficulty: maxDiff
  };
  LocalStorageAdapter.setJson(STORAGE_KEYS.props, appState.props);
  if (!appState.props.bgmEnabled) SoundEngine.stopBgm();
  else SoundEngine.startBgm("settings");
  renderHome();
  showToast("設定を保存しました！");
}

async function pushToGitHub() {
  const cfg = appState.ghConfig;
  const ts = formatIsoWithTz(new Date());
  await GitHubApiAdapter.putFile(
    cfg,
    cfg.quizPath || "data/quiz-data.yaml",
    appState.quizYamlText,
    `chore(quiz): update question stats (${ts})`
  );
  await GitHubApiAdapter.putFile(
    cfg,
    cfg.scorePath || "data/scores.yaml",
    YamlCodec.serializeScores(appState.scores),
    `chore(scores): record score by ${appState.props.username} (${ts})`
  );
}

/* === Event Bindings === */
function bindEvents() {
  $("brandHomeBtn").addEventListener("click", () => {
    unlockAudioOnFirstGesture();
    SoundEngine.playSe("tap");
    stopQuestionTimer();
    switchScreen("home");
    renderHome();
  });

  $("quickSoundBtn").addEventListener("click", () => {
    unlockAudioOnFirstGesture();
    const currentlyOn = appState.props.bgmEnabled || appState.props.seEnabled;
    appState.props.bgmEnabled = !currentlyOn;
    appState.props.seEnabled = !currentlyOn;
    LocalStorageAdapter.setJson(STORAGE_KEYS.props, appState.props);
    if (!appState.props.bgmEnabled) SoundEngine.stopBgm();
    else if (appState.activeScreen === "home") SoundEngine.startBgm("opening");
    renderHeader();
    showToast(appState.props.seEnabled ? "サウンド ON" : "サウンド OFF");
  });

  $("openDrawerBtn").addEventListener("click", openDrawer);
  $("closeDrawerBtn").addEventListener("click", closeDrawer);

  const drawerPanel = document.querySelector(".drawer-panel");
  let adminMode = new URLSearchParams(window.location.search).get("admin") === "1";
  function syncAdminModeUi() {
    drawerPanel.classList.toggle("admin-mode", adminMode);
    $("toggleAdminModeBtn").textContent = adminMode
      ? "🔒 管理者メニューを隠す（公開モードに戻す）"
      : "🔧 管理者メニューを表示（YAML・GitHub同期）";
    if (!adminMode && $("tab-yaml").classList.contains("active")) {
      document.querySelector('.tab-btn[data-tab="props"]').click();
    }
  }
  syncAdminModeUi();
  $("toggleAdminModeBtn").addEventListener("click", () => {
    SoundEngine.playSe("tap");
    adminMode = !adminMode;
    syncAdminModeUi();
  });
  $("drawerBackdrop").addEventListener("click", (e) => {
    if (e.target === $("drawerBackdrop")) closeDrawer();
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      SoundEngine.playSe("tap");
      const tab = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab}`));
    });
  });

  document.querySelectorAll(".mode-tile").forEach((btn) => {
    btn.addEventListener("click", () => {
      unlockAudioOnFirstGesture();
      SoundEngine.playSe("tap");
      appState.selectedMode = btn.dataset.mode;
      renderHome();
    });
  });

  $("diffSelector").querySelectorAll(".chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      unlockAudioOnFirstGesture();
      SoundEngine.playSe("tap");
      appState.selectedChallengeDiff = btn.dataset.diff;
      $("diffSelector").querySelectorAll(".chip-btn").forEach((b) => b.classList.toggle("selected", b === btn));
    });
  });

  $("startGameBtn").addEventListener("click", startMatch);
  $("lifeline5050Btn").addEventListener("click", useLifeline5050);

  $("quitMatchBtn").addEventListener("click", async () => {
    const ok = await openConfirm("タイトルに戻る", "プレイ中のクイズを中断してタイトルへ戻りますか？");
    if (ok) {
      stopQuestionTimer();
      switchScreen("home");
      renderHome();
    }
  });

  $("nextQuestionBtn").addEventListener("click", () => {
    SoundEngine.playSe("tap");
    if (appState.session && appState.session.isFinished) finishMatch();
    else presentNextQuestion();
  });

  $("replayBtn").addEventListener("click", startMatch);
  $("backHomeBtn").addEventListener("click", () => {
    SoundEngine.playSe("tap");
    switchScreen("home");
    renderHome();
  });

  // Drawer property controls
  $("propUsername").addEventListener("input", updateUsernameCounter);
  $("propVolume").addEventListener("input", () => {
    $("propVolumeVal").textContent = `${$("propVolume").value}%`;
  });

  $("savePropsBtn").addEventListener("click", savePropertiesFromForm);
  $("resetPropsBtn").addEventListener("click", async () => {
    const ok = await openConfirm("設定を標準値に戻す", "制限時間・スコア計算・難易度遷移をすべて標準値に戻しますか？");
    if (!ok) return;
    appState.props = { ...DEFAULT_PROPERTIES };
    LocalStorageAdapter.setJson(STORAGE_KEYS.props, appState.props);
    populateDrawerFields();
    renderHome();
    showToast("標準設定に戻しました");
  });

  // YAML SSOT controls
  $("applyYamlBtn").addEventListener("click", () => {
    const banner = $("yamlErrorBanner");
    banner.classList.remove("show");
    try {
      const parsed = YamlCodec.parse($("yamlEditor").value);
      const validated = YamlCodec.validateQuizData(parsed);
      appState.quizData = validated;
      appState.quizYamlText = YamlCodec.serializeQuizData(validated);
      $("yamlEditor").value = appState.quizYamlText;
      LocalStorageAdapter.setText(STORAGE_KEYS.yaml, appState.quizYamlText);
      renderHome();
      showToast(`YAMLを反映しました（${validated.genres.length}ジャンル / ${validated.questions.length}問）`);
    } catch (err) {
      banner.textContent = `YAML検証エラー:\n${err.message}`;
      banner.classList.add("show");
    }
  });

  $("copyYamlBtn").addEventListener("click", async () => {
    const text = $("yamlEditor").value;
    try {
      await navigator.clipboard.writeText(text);
      showToast("YAMLをクリップボードにコピーしました");
    } catch {
      $("yamlEditor").select();
      document.execCommand("copy");
      showToast("YAMLをコピーしました");
    }
  });

  $("exportYamlBtn").addEventListener("click", () => {
    const blob = new Blob([$("yamlEditor").value], { type: "text/yaml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "quiz-data.yaml";
    a.click();
    URL.revokeObjectURL(url);
    showToast("quiz-data.yaml を書き出しました");
  });

  $("importYamlBtn").addEventListener("click", () => $("yamlFileInput").click());
  $("yamlFileInput").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      $("yamlEditor").value = String(reader.result || "");
      $("applyYamlBtn").click();
    };
    reader.readAsText(file, "UTF-8");
    e.target.value = "";
  });

  $("resetYamlBtn").addEventListener("click", async () => {
    const ok = await openConfirm("初期YAMLに戻す", "現在のYAMLと出題・正解回数を初期サンプル（10ジャンル502問）に戻しますか？");
    if (!ok) return;
    appState.quizYamlText = INITIAL_QUIZ_YAML;
    appState.quizData = YamlCodec.validateQuizData(YamlCodec.parse(INITIAL_QUIZ_YAML));
    LocalStorageAdapter.setText(STORAGE_KEYS.yaml, appState.quizYamlText);
    populateDrawerFields();
    renderHome();
    showToast("初期サンプルYAMLに戻しました");
  });

  // GitHub Adapter controls
  $("ghSaveCfgBtn").addEventListener("click", () => {
    appState.ghConfig = {
      repo: $("ghRepo").value.trim(),
      branch: $("ghBranch").value.trim() || "main",
      quizPath: $("ghQuizPath").value.trim() || "data/quiz-data.yaml",
      scorePath: $("ghScorePath").value.trim() || "data/scores.yaml",
      token: $("ghToken").value.trim(),
      autoSync: $("ghAutoSync").checked
    };
    LocalStorageAdapter.setJson(STORAGE_KEYS.github, appState.ghConfig);
    showToast("GitHub連携設定を端末に保存しました");
  });

  $("ghPullBtn").addEventListener("click", async () => {
    $("ghSaveCfgBtn").click();
    try {
      const file = await GitHubApiAdapter.fetchFile(appState.ghConfig, appState.ghConfig.quizPath);
      if (!file) {
        showToast("GitHub上に指定YAMLが見つかりませんでした");
        return;
      }
      const validated = YamlCodec.validateQuizData(YamlCodec.parse(file.content));
      appState.quizData = validated;
      appState.quizYamlText = YamlCodec.serializeQuizData(validated);
      LocalStorageAdapter.setText(STORAGE_KEYS.yaml, appState.quizYamlText);
      populateDrawerFields();
      renderHome();
      showToast(`GitHubから ${validated.questions.length}問 を読み込みました！`);
    } catch (err) {
      showToast(`読込失敗: ${err.message}`);
    }
  });

  $("ghPushBtn").addEventListener("click", async () => {
    $("ghSaveCfgBtn").click();
    try {
      await pushToGitHub();
      showToast("GitHubへYAMLとスコアを保存しました！");
    } catch (err) {
      showToast(`保存失敗: ${err.message}`);
    }
  });

  // Confirm modal
  $("confirmCancelBtn").addEventListener("click", () => closeConfirm(false));
  $("confirmOkBtn").addEventListener("click", () => closeConfirm(true));

  // Keyboard shortcuts (1-4 for choices, Enter/Space for next)
  document.addEventListener("keydown", (e) => {
    if ($("drawerBackdrop").classList.contains("open") || $("confirmModal").classList.contains("open")) return;
    if (appState.activeScreen !== "play") return;
    if (!appState.questionLocked && ["1", "2", "3", "4"].includes(e.key)) {
      handleChoiceSelect(Number(e.key) - 1);
    } else if (appState.questionLocked && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      $("nextQuestionBtn").click();
    }
  });
}

async function loadRemoteYamlSsot() {
  try {
    const res = await fetch("./data/quiz-data.yaml", { cache: "no-cache" });
    if (!res.ok) return;
    const remoteText = await res.text();
    const remoteData = YamlCodec.validateQuizData(YamlCodec.parse(remoteText));
    // Preserve local per-question asked_count / correct_count when merging new questions from SSOT
    const localStats = new Map((appState.quizData?.questions || []).map((q) => [q.id, { asked: q.asked_count || 0, correct: q.correct_count || 0 }]));
    for (const q of remoteData.questions) {
      const prev = localStats.get(q.id);
      if (prev) {
        q.asked_count = Math.max(q.asked_count || 0, prev.asked);
        q.correct_count = Math.max(q.correct_count || 0, prev.correct);
      }
    }
    appState.quizData = remoteData;
    appState.quizYamlText = YamlCodec.serializeQuizData(remoteData);
    LocalStorageAdapter.setText(STORAGE_KEYS.yaml, appState.quizYamlText);
    renderHome();
  } catch {
    // Offline or file:// fallback: continue with cached localStorage / fallback YAML
  }
}

window.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  renderHome();
  loadRemoteYamlSsot();
});
  
