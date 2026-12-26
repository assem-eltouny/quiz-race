'use strict';
/* Quiz Race — real-time two-player MCQ race over lecture PDFs.
   Zero dependencies: static files + Gemini proxy + in-memory rooms over SSE. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 200000);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function deent(v) {
  return String(v == null ? '' : v)
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}
const rid = (p) => p + '_' + crypto.randomBytes(8).toString('hex');

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('body_too_large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ------------------------------ gemini ------------------------------ */
let modelCache = { at: 0, models: [] };
async function listModels() {
  if (Date.now() - modelCache.at < 30 * 60 * 1000 && modelCache.models.length) return modelCache.models;
  const r = await fetch(`${API_BASE}/models?key=${API_KEY}&pageSize=200`);
  if (!r.ok) throw new Error('models_list_failed_' + r.status);
  const j = await r.json();
  const names = (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name || '').replace('models/', ''));
  const rank = (n) => {
    if (/gemini-2\.5-flash$/.test(n)) return 0;
    if (/gemini-2\.5-flash/.test(n) && !/thinking|preview|exp|image|tts|audio|live/.test(n)) return 1;
    if (/gemini-2\.0-flash$/.test(n)) return 2;
    if (/gemini-2\.0-flash/.test(n) && !/exp|thinking|image|tts|audio|live/.test(n)) return 3;
    if (/flash/.test(n) && !/thinking|image|tts|audio|live/.test(n)) return 4;
    return 9;
  };
  modelCache = { at: Date.now(), models: names.filter((n) => /gemini/.test(n)).sort((a, b) => rank(a) - rank(b)) };
  return modelCache.models;
}
async function pickModels() {
  let list = [];
  try { list = await listModels(); } catch (e) {}
  const out = [];
  const pref = (process.env.GEMINI_MODEL || '').trim();
  if (pref) out.push(pref);
  for (const m of list) if (!out.includes(m)) out.push(m);
  if (!out.length) out.push('gemini-2.5-flash', 'gemini-2.0-flash');
  return out.slice(0, 4);
}
async function uploadPdf(buffer, name) {
  const startRes = await fetch(`https://generativelanguage.googleapis.com/upload/v1beta/files?key=${API_KEY}`, {
    method: 'POST',
    headers: { 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Header-Content-Length': String(buffer.length), 'X-Goog-Upload-Header-Content-Type': 'application/pdf', 'content-type': 'application/json' },
    body: JSON.stringify({ file: { display_name: name || 'lecture.pdf' } })
  });
  if (!startRes.ok) throw new Error('upload_start_' + startRes.status);
  const uploadUrl = startRes.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new Error('upload_no_url');
  const upRes = await fetch(uploadUrl, { method: 'POST', headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize', 'content-type': 'application/pdf' }, body: buffer });
  if (!upRes.ok) throw new Error('upload_' + upRes.status);
  const j = await upRes.json();
  const file = j.file || j;
  const uri = file.uri || (file.file && file.file.uri);
  const fname = file.name || (file.file && file.file.name);
  if (!uri) throw new Error('upload_no_uri');
  for (let i = 0; i < 20; i++) {
    const st = await fetch(`${API_BASE}/${fname}?key=${API_KEY}`);
    if (st.ok) { const sj = await st.json(); if (!sj.state || sj.state === 'ACTIVE') return uri; }
    await sleep(900);
  }
  return uri;
}
function extractText(j) {
  const cand = (j.candidates || [])[0] || {};
  const t = ((cand.content && cand.content.parts) || []).map((p) => p.text || '').join('\n').trim();
  if (!t) throw new Error('empty_response' + (cand.finishReason ? '_' + cand.finishReason : ''));
  return t;
}
async function callGemini(model, parts, opts = {}) {
  const r = await fetch(`${API_BASE}/models/${model}:generateContent?key=${API_KEY}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: opts.temperature ?? 0.4, maxOutputTokens: opts.maxOutputTokens ?? 8192, responseMimeType: 'application/json' },
      safetySettings: ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT'].map((c) => ({ category: c, threshold: 'BLOCK_ONLY_HIGH' }))
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS)
  });
  const txt = await r.text();
  if (!r.ok) { const e = new Error('gemini_' + r.status + '_' + txt.slice(0, 200)); e.status = r.status; throw e; }
  return extractText(JSON.parse(txt));
}
function parseJSONLoose(text) {
  let t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const first = Math.min(...[t.indexOf('{'), t.indexOf('[')].filter((i) => i >= 0));
  if (first > 0) t = t.slice(first);
  const last = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (last >= 0) t = t.slice(0, last + 1);
  try { return JSON.parse(t); } catch (e) { return JSON.parse(t.replace(/,\s*([}\]])/g, '$1')); }
}
async function generateJSON(parts, opts = {}) {
  const models = await pickModels();
  let lastErr = null;
  for (const model of models) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const raw = await callGemini(model, parts, opts);
        try { return parseJSONLoose(raw); }
        catch (e) {
          const fixed = await callGemini(model, [{ text: 'أعد إخراج هذا النص كـJSON صحيح فقط بلا أي شرح:\n' + raw.slice(0, 40000) }], { temperature: 0, maxOutputTokens: opts.maxOutputTokens ?? 8192 });
          return parseJSONLoose(fixed);
        }
      } catch (err) {
        lastErr = err;
        const s = err.status || 0;
        if (!(s === 429 || s >= 500 || /timeout|timed out|abort|fetch failed|ECONN|empty_response/.test(String(err.message)))) break;
        await sleep(Math.min(15000, 2000 * Math.pow(2, attempt)));
      }
    }
  }
  throw lastErr || new Error('generation_failed');
}

const MCQ_PROMPT = (count) => `أنت مصمم أسئلة للمراجعة السريعة. اقرأ محاضرة PDF المرفقة كاملة، ثم أنشئ ${count} سؤال اختيار من متعدد (MCQ) من محتواها فقط.

قواعد:
- ركّز على **التعريفات والمصطلحات والمواضيع الأساسية** في المحاضرة (ماذا يعني المصطلح، ما الفرق بين مفهومين، ما وظيفة كل عنصر، ما التصنيف الصحيح). لا تسأل أسئلة عامة أو تافهة.
- كل سؤال له 4 خيارات، واحدة صحيحة فقط، والثلاثة الأخرى مشتتات منطقية قريبة من الصواب (ليست سخيفة).
- غطِّ المحاضرة من أول صفحة لآخر صفحة: لازم يكون فيه سؤال واحد على الأقل من كل قسم/موضوع رئيسي، ومفيش قسم كبير من غير تمثيل.
- وزّع الأسئلة بالتساوي على الأقسام حسب حجمها، بلا تكرار لنفس المعلومة، وبلا تركيز على أول الصفحات فقط.
- لا تختلق معلومات غير موجودة في الملف.
- اكتب بالعربية الفصحى وأبقِ المصطلحات الإنجليزية كما هي.
- مع كل سؤال: تفسير مختصر لسبب صحة الإجابة، ورقم الصفحة إن أمكن، والموضوع الذي ينتمي إليه.

أخرج JSON فقط:
{"title":"عنوان المحاضرة","questions":[{"stem":"نص السؤال","options":["أ","ب","ج","د"],"correctIndex":0,"explanation":"لماذا هذه الإجابة صحيحة","page":3,"topic":"اسم الموضوع"}]}
لا تُخرج أي نص خارج JSON.`;

/* ------------------------------ jobs ------------------------------ */
const jobs = new Map();
function setJob(id, patch) { const j = jobs.get(id); if (j) Object.assign(j, patch, { updatedAt: Date.now() }); }

function normalizeQuestions(out) {
  return (out.questions || []).map((q) => {
      const options = (q.options || []).map((o) => String(o).trim()).filter(Boolean);
      if (options.length < 4 || !Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex > 3) return null;
      if (!String(q.stem || '').trim()) return null;
      return {
        id: rid('q'), stem: deent(q.stem).trim(), options: options.map(deent), correctIndex: q.correctIndex,
        explanation: deent(q.explanation).trim(), page: Number.isFinite(q.page) ? q.page : null,
        topic: deent(q.topic).trim()
      };
    }).filter(Boolean);
}

async function runAnalysis(jobId, buffer, fileName, count) {
  try {
    setJob(jobId, { progress: 8, message: 'رفع المحاضرة إلى محرك التحليل…' });
    const uri = await uploadPdf(buffer, fileName);
    setJob(jobId, { progress: 25, message: 'قراءة المحاضرة وتوليد أسئلة التعريفات والمواضيع…' });
    let out = await generateJSON([{ file_data: { mime_type: 'application/pdf', file_uri: uri } }, { text: MCQ_PROMPT(count) }], { temperature: 0.4, maxOutputTokens: 8192 });
    let qs = normalizeQuestions(out);
    if (qs.length < 4) {
      setJob(jobId, { progress: 60, message: 'إعادة المحاولة بعدد أسئلة أقل…' });
      const retryCount = Math.max(4, Math.min(6, count - 3));
      out = await generateJSON([{ file_data: { mime_type: 'application/pdf', file_uri: uri } }, { text: MCQ_PROMPT(retryCount) + '\nمهم: أنشئ ' + retryCount + ' أسئلة على الأقل، كل سؤال بأربعة خيارات وcorrectIndex صحيح.' }], { temperature: 0.6, maxOutputTokens: 8192 });
      qs = normalizeQuestions(out);
    }
    if (qs.length < 4) throw new Error('few_questions');
    setJob(jobId, { status: 'done', progress: 100, result: { title: deent(out.title || fileName.replace(/\.pdf$/i, '')), questions: qs, createdAt: Date.now() }, message: `تم توليد ${qs.length} سؤالًا.` });
  } catch (err) {
    const m = String(err.message || err);
    let msg = 'تعذر التحليل: ' + m.slice(0, 140);
    if (/429/.test(m)) msg = 'الخدمة مشغولة الآن (حد الطلبات). أعد المحاولة بعد دقيقة.';
    if (/503|502|504/.test(m)) msg = 'محرك التحليل مشغول مؤقتاً. أعد المحاولة.';
    if (/few_questions/.test(m)) msg = 'لم نتمكن من توليد أسئلة كافية من هذا الملف.';
    setJob(jobId, { status: 'error', progress: 100, message: msg, error: m });
  }
}

/* ------------------------------ rooms ------------------------------ */
const rooms = new Map();
const streams = new Map();
const Q_HARD_CAP_SECONDS = 120; // absolute ceiling so a room can never hang
const PEER_GRACE_SECONDS = 20;  // wait after the other player drops mid-question
const REVEAL_SECONDS = 7;
const POINTS_CORRECT = 100;     // correctness only — no speed bonus

function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}
function cleanName(n) { return String(n || '').trim().replace(/\s+/g, ' ').slice(0, 24); }

function publicState(room, pid) {
  const q = room.bank.questions[room.qIndex] || null;
  const revealed = room.status === 'reveal' || room.status === 'done';
  const me = room.players.find((p) => p.id === pid) || null;
  return {
    code: room.code, title: room.bank.title, status: room.status, qIndex: room.qIndex,
    total: room.bank.questions.length, serverNow: Date.now(),
    question: q ? {
      stem: q.stem, options: q.options, topic: q.topic || '', page: q.page || null,
      correctIndex: revealed ? q.correctIndex : null,
      explanation: revealed ? q.explanation : null
    } : null,
    endsAt: room.status === 'reveal' ? room.revealEndsAt : 0,
    graceUntil: room.status === 'question' ? (room.graceUntil || 0) : 0,
    awaiting: room.status === 'question'
      ? room.players.filter((p) => p.connected && !(p.answers && p.answers[room.qIndex])).map((p) => p.id)
      : [],
    players: room.players.map((p) => ({
      id: p.id, name: p.name, score: p.score, connected: !!p.connected,
      answered: !!(p.answers && p.answers[room.qIndex]), lastPoints: p.lastPoints || 0, isMe: p.id === pid
    })),
    me: me ? { id: me.id, name: me.name, score: me.score, answered: !!(me.answers && me.answers[room.qIndex]), isHost: room.hostId === me.id } : null,
    hostId: room.hostId,
    results: room.status === 'done' ? room.players.map((p) => ({ id: p.id, name: p.name, score: p.score })).sort((a, b) => b.score - a.score) : null,
    review: room.status === 'done' ? room.bank.questions.map((qq, i) => ({
      stem: qq.stem, options: qq.options, correctIndex: qq.correctIndex, explanation: qq.explanation, page: qq.page,
      players: room.players.map((p) => ({ name: p.name, choice: p.answers[i] ? p.answers[i].choice : null, correct: !!(p.answers[i] && p.answers[i].correct), points: p.answers[i] ? p.answers[i].points : 0 }))
    })) : null
  };
}

function broadcast(room) {
  room.updatedAt = Date.now();
  scheduleSave();
  const set = streams.get(room.code);
  if (!set) return;
  for (const client of set) {
    try { client.res.write('data: ' + JSON.stringify(publicState(room, client.pid)) + '\n\n'); } catch (e) {}
  }
}
function clearTimer(room) { if (room.timer) { clearTimeout(room.timer); room.timer = null; } }
function clearGrace(room) { if (room.graceTimer) { clearTimeout(room.graceTimer); room.graceTimer = null; } room.graceUntil = 0; }
function allActiveAnswered(room) {
  const active = room.players.filter((p) => p.connected);
  return active.length > 0 && active.every((p) => p.answers && p.answers[room.qIndex]);
}

function startQuestion(room) {
  clearTimer(room);
  clearGrace(room);
  room.status = 'question';
  room.questionStartedAt = Date.now();
  room.questionEndsAt = 0; // no countdown: the round waits for both answers
  room.revealPending = false;
  for (const p of room.players) p.lastPoints = 0;
  broadcast(room);
  room.timer = setTimeout(() => revealQuestion(room), Q_HARD_CAP_SECONDS * 1000);
}

/* Both answered → reveal. If the other player dropped mid-question, give them
   a grace window to come back before finishing the round. */
function maybeReveal(room, delay) {
  if (room.status !== 'question' || room.revealPending) return;
  room.revealPending = true;
  setTimeout(() => {
    room.revealPending = false;
    if (room.status === 'question' && allActiveAnswered(room)) revealQuestion(room);
  }, delay == null ? 600 : delay);
}
function scheduleGrace(room) {
  if (room.status !== 'question' || room.graceTimer) return;
  room.graceUntil = Date.now() + PEER_GRACE_SECONDS * 1000;
  broadcast(room);
  room.graceTimer = setTimeout(() => {
    room.graceTimer = null;
    room.graceUntil = 0;
    if (room.status === 'question') revealQuestion(room);
  }, PEER_GRACE_SECONDS * 1000);
}

function revealQuestion(room) {
  if (room.status !== 'question') return;
  clearTimer(room);
  clearGrace(room);
  const now = Date.now();
  for (const p of room.players) {
    const a = p.answers[room.qIndex];
    if (!a) { p.lastPoints = 0; continue; }
    if (a.correct) { a.points = POINTS_CORRECT; p.score += POINTS_CORRECT; p.lastPoints = POINTS_CORRECT; }
    else { a.points = 0; p.lastPoints = 0; }
  }
  room.status = 'reveal';
  room.revealEndsAt = now + REVEAL_SECONDS * 1000;
  broadcast(room);
  room.timer = setTimeout(() => advance(room), REVEAL_SECONDS * 1000);
}

function advance(room) {
  clearTimer(room);
  clearGrace(room);
  if (room.qIndex + 1 >= room.bank.questions.length) { room.status = 'done'; broadcast(room); return; }
  room.qIndex += 1;
  startQuestion(room);
}
function findRoom(code) { return rooms.get(String(code || '').toUpperCase()); }

/* ---------------- room snapshot (best effort) ---------------- */
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), '.data');
const SNAP_FILE = path.join(DATA_DIR, 'rooms.json');
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveRooms(); }, 1500);
  if (saveTimer.unref) saveTimer.unref();
}
function saveRooms() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const out = [];
    for (const room of rooms.values()) {
      out.push({
        code: room.code, bank: room.bank, hostId: room.hostId, createdAt: room.createdAt, updatedAt: room.updatedAt,
        status: room.status === 'question' || room.status === 'reveal' ? 'lobby' : room.status, qIndex: 0,
        players: room.players.map((p) => ({ id: p.id, name: p.name, score: 0, answers: {}, connected: false, joinedAt: p.joinedAt, lastPoints: 0 }))
      });
    }
    fs.writeFileSync(SNAP_FILE, JSON.stringify(out));
  } catch (e) {}
}
function loadRooms() {
  try {
    const arr = JSON.parse(fs.readFileSync(SNAP_FILE, 'utf8'));
    const now = Date.now();
    for (const r of arr) {
      if (!r || !r.code || !r.bank || !Array.isArray(r.bank.questions)) continue;
      if (now - (r.updatedAt || 0) > 3 * 60 * 60 * 1000) continue;
      rooms.set(r.code, { ...r, players: (r.players || []).map((p) => ({ ...p, score: 0, answers: {}, connected: false, lastPoints: 0 })), timer: null, updatedAt: now });
    }
    if (rooms.size) console.log('restored rooms: ' + rooms.size);
  } catch (e) {}
}

/* ------------------------------ http ------------------------------ */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/ice') {
      // STUN always; TURN comes from env so a working relay can be plugged in without a code change.
      const urls = String(process.env.TURN_URLS || '').split(',').map((x) => x.trim()).filter(Boolean);
      const user = String(process.env.TURN_USERNAME || '').trim();
      const pass = String(process.env.TURN_CREDENTIAL || '').trim();
      const iceServers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
      if (urls.length && user && pass) iceServers.push({ urls, username: user, credential: pass });
      iceServers.push(
        { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turns:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
      );
      return sendJSON(res, 200, { iceServers });
    }

    if (p === '/api/health') return sendJSON(res, 200, { ok: true, key: !!API_KEY, rooms: rooms.size, uptime: Math.round(process.uptime()) });

    if (p === '/api/analyze' && req.method === 'POST') {
      if (!API_KEY) return sendJSON(res, 500, { error: 'no_api_key', message: 'السيرفر لا يحتوي على مفتاح التحليل.' });
      const raw = await readBody(req, 40 * 1024 * 1024);
      const body = JSON.parse(raw.toString('utf8'));
      const b64 = String(body.dataBase64 || '');
      if (!b64) return sendJSON(res, 400, { error: 'no_file' });
      const buffer = Buffer.from(b64, 'base64');
      if (buffer.length < 1000 || buffer.slice(0, 4).toString() !== '%PDF') return sendJSON(res, 400, { error: 'not_pdf', message: 'الملف ليس PDF صالحاً.' });
      const count = Math.min(25, Math.max(8, Number(body.count) || 14));
      const jobId = rid('job');
      jobs.set(jobId, { id: jobId, status: 'running', progress: 2, message: 'في قائمة الانتظار…', updatedAt: Date.now() });
      runAnalysis(jobId, buffer, String(body.name || 'lecture.pdf'), count);
      return sendJSON(res, 200, { jobId });
    }

    if (p === '/api/job') {
      const job = jobs.get(url.searchParams.get('id'));
      if (!job) return sendJSON(res, 404, { error: 'job_not_found' });
      return sendJSON(res, 200, job);
    }

    if (p === '/api/rooms' && req.method === 'POST') {
      const raw = await readBody(req, 8 * 1024 * 1024);
      const body = JSON.parse(raw.toString('utf8'));
      const bank = body.bank;
      if (!bank || !Array.isArray(bank.questions) || bank.questions.length < 3) return sendJSON(res, 400, { error: 'bad_bank' });
      const name = cleanName(body.name) || 'اللاعب ١';
      const room = {
        code: makeCode(), bank: { title: String(bank.title || 'محاضرة'), questions: bank.questions.slice(0, 40) },
        players: [], status: 'lobby', qIndex: 0, questionStartedAt: 0, questionEndsAt: 0, revealEndsAt: 0,
        createdAt: Date.now(), updatedAt: Date.now(), timer: null, hostId: null
      };
      const player = { id: rid('p'), name, score: 0, answers: {}, connected: true, joinedAt: Date.now(), lastPoints: 0 };
      room.players.push(player);
      room.hostId = player.id;
      rooms.set(room.code, room);
      return sendJSON(res, 200, { code: room.code, playerId: player.id, title: room.bank.title });
    }

    const m = p.match(/^\/api\/rooms\/([A-Za-z0-9]{3,8})(?:\/(join|state|stream|start|answer|rematch|signal))?$/);
    if (m) {
      const room = findRoom(m[1]);
      const action = m[2] || '';
      if (!room) return sendJSON(res, 404, { error: 'room_not_found', message: 'الغرفة غير موجودة أو انتهت.' });

      if (action === 'join' && req.method === 'POST') {
        const raw = await readBody(req, 64 * 1024);
        const body = JSON.parse(raw.toString('utf8') || '{}');
        const name = cleanName(body.name);
        if (!name) return sendJSON(res, 400, { error: 'no_name', message: 'اكتب اسمك.' });
        if (room.players.length >= 8) return sendJSON(res, 400, { error: 'room_full', message: 'الغرفة ممتلئة.' });
        if (room.status !== 'lobby' && room.status !== 'done') {
          const existing = room.players.find((x) => x.name === name);
          if (!existing) return sendJSON(res, 400, { error: 'already_started', message: 'المباراة بدأت بالفعل. اطلب من صاحبك غرفة جديدة.' });
          existing.connected = true;
          broadcast(room);
          return sendJSON(res, 200, { code: room.code, playerId: existing.id, rejoined: true });
        }
        const player = { id: rid('p'), name, score: 0, answers: {}, connected: true, joinedAt: Date.now(), lastPoints: 0 };
        room.players.push(player);
        broadcast(room);
        return sendJSON(res, 200, { code: room.code, playerId: player.id, title: room.bank.title });
      }

      if (action === 'state') return sendJSON(res, 200, publicState(room, url.searchParams.get('pid')));

      if (action === 'stream') {
        const pid = url.searchParams.get('pid');
        const player = room.players.find((x) => x.id === pid);
        if (player) {
          player.connected = true;
          if (room.status === 'question' && room.graceTimer) { clearGrace(room); room.revealPending = false; }
        }
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(': ok\n\n');
        res.write('data: ' + JSON.stringify(publicState(room, pid)) + '\n\n');
        if (!streams.has(room.code)) streams.set(room.code, new Set());
        const client = { res, pid };
        streams.get(room.code).add(client);
        const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch (e) {} }, 20000);
        req.on('close', () => {
          clearInterval(hb);
          const set = streams.get(room.code);
          if (set) set.delete(client);
          const pl = room.players.find((x) => x.id === pid);
          if (pl) { pl.connected = false; broadcast(room); }
          if (room.status === 'question' && allActiveAnswered(room)) scheduleGrace(room);
        });
        broadcast(room);
        return;
      }

      if (action === 'start' && req.method === 'POST') {
        const raw = await readBody(req, 64 * 1024);
        const body = JSON.parse(raw.toString('utf8') || '{}');
        if (body.pid !== room.hostId) return sendJSON(res, 403, { error: 'not_host', message: 'صاحب الغرفة فقط يبدأ المباراة.' });
        if (room.status === 'question' || room.status === 'reveal') return sendJSON(res, 400, { error: 'in_progress' });
        clearGrace(room);
        room.players.forEach((pl) => { pl.score = 0; pl.answers = {}; pl.lastPoints = 0; });
        room.qIndex = 0;
        startQuestion(room);
        return sendJSON(res, 200, { ok: true });
      }

      if (action === 'answer' && req.method === 'POST') {
        const raw = await readBody(req, 64 * 1024);
        const body = JSON.parse(raw.toString('utf8') || '{}');
        const player = room.players.find((x) => x.id === body.pid);
        if (!player) return sendJSON(res, 404, { error: 'no_player' });
        if (room.status !== 'question') return sendJSON(res, 400, { error: 'not_open' });
        if (player.answers[room.qIndex]) return sendJSON(res, 200, { ok: true, duplicate: true });
        const q = room.bank.questions[room.qIndex];
        const choice = Number(body.choice);
        player.answers[room.qIndex] = { choice, correct: choice === q.correctIndex, at: Date.now(), points: 0 };
        broadcast(room);
        if (allActiveAnswered(room)) maybeReveal(room);
        return sendJSON(res, 200, { ok: true });
      }

      if (action === 'signal' && req.method === 'POST') {
        const raw = await readBody(req, 256 * 1024);
        const body = JSON.parse(raw.toString('utf8') || '{}');
        const set = streams.get(room.code);
        if (set) {
          const payload = 'event: sig\ndata: ' + JSON.stringify({ from: body.pid, kind: String(body.kind || ''), data: body.data || null }) + '\n\n';
          for (const c of set) { if (c.pid !== body.pid) { try { c.res.write(payload); } catch (e) {} } }
        }
        return sendJSON(res, 200, { ok: true });
      }

      if (action === 'rematch' && req.method === 'POST') {
        const raw = await readBody(req, 64 * 1024);
        const body = JSON.parse(raw.toString('utf8') || '{}');
        if (body.pid !== room.hostId) return sendJSON(res, 403, { error: 'not_host' });
        clearTimer(room);
        clearGrace(room);
        room.status = 'lobby'; room.qIndex = 0;
        room.players.forEach((pl) => { pl.score = 0; pl.answers = {}; pl.lastPoints = 0; });
        broadcast(room);
        return sendJSON(res, 200, { ok: true });
      }
    }

    let filePath = path.join(PUBLIC_DIR, decodeURIComponent(p));
    if (p === '/' || !path.extname(filePath)) filePath = path.join(PUBLIC_DIR, 'index.html');
    if (!filePath.startsWith(PUBLIC_DIR)) return sendJSON(res, 403, { error: 'forbidden' });
    fs.readFile(filePath, (err, data) => {
      if (err) {
        fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
          if (e2) { res.writeHead(404); res.end('Not found'); return; }
          res.writeHead(200, { 'content-type': MIME['.html'] }); res.end(html);
        });
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': (ext === '.html' || ext === '.css' || ext === '.js') ? 'no-cache, must-revalidate' : 'public, max-age=86400' });
      res.end(data);
    });
    return;
  } catch (err) {
    if (String(err.message) === 'body_too_large') return sendJSON(res, 413, { error: 'too_large', message: 'الملف أكبر من الحد المسموح.' });
    return sendJSON(res, 500, { error: 'server_error', message: String(err.message || err).slice(0, 160) });
  }
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.updatedAt > 3 * 60 * 60 * 1000) { clearTimer(room); rooms.delete(code); streams.delete(code); }
  }
  for (const [id, job] of jobs) if (now - job.updatedAt > 2 * 60 * 60 * 1000) jobs.delete(id);
}, 10 * 60 * 1000).unref?.();

loadRooms();
server.listen(PORT, () => console.log('Quiz Race listening on ' + PORT));
