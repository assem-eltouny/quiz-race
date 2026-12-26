/* Quiz Race — real-time MCQ race */
const $ = (s, r = document) => r.querySelector(s);
const deent = (s) => String(s == null ? '' : s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const esc = (s) => deent(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const T = (s) => esc(s).replace(/(?<![&\w])([A-Za-z][A-Za-z0-9._+\-/#’]*(?:[ \u00A0][A-Za-z][A-Za-z0-9._+\-/#’]*)*)/g, '<span class="ltr">$1</span>');
const nf = (n) => new Intl.NumberFormat('ar-EG').format(n);
const COLORS = ['#22d3ee', '#6366f1', '#ec4899', '#f59e0b', '#22c55e', '#a855f7', '#38bdf8', '#fb7185'];
const colorFor = (name) => COLORS[Math.abs([...(name || 'x')].reduce((a, c) => a + c.charCodeAt(0), 0)) % COLORS.length];
const initials = (name) => (name || '؟').trim().slice(0, 2);

const app = { ice: null, view: 'home', room: null, banks: [], files: [], generating: false, examName: '', sessionBankId: null, countMode: 'auto', countValue: null, tick: null, offset: 0, es: null };

function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), ms);
}
function go(view) { app.view = view; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); }

/* ---------- persistence ---------- */
const loadBanks = () => { try { return JSON.parse(localStorage.getItem('qr_banks') || '[]'); } catch { return []; } };
const saveBanks = (b) => localStorage.setItem('qr_banks', JSON.stringify(b.slice(-12)));
const getName = () => localStorage.getItem('qr_name') || '';
const setName = (n) => localStorage.setItem('qr_name', n);
const getSession = () => { try { return JSON.parse(sessionStorage.getItem('qr_session') || 'null'); } catch { return null; } };
const setSession = (s) => sessionStorage.setItem('qr_session', JSON.stringify(s));
const clearSession = () => sessionStorage.removeItem('qr_session');

/* ---------- api ---------- */
async function api(path, opts) {
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || j.error || 'خطأ في الشبكة');
  return j;
}

/* ---------- views ---------- */
const VIEWS = {};
function render() {
  const html = (VIEWS[app.view] || VIEWS.home)();
  $('#app').innerHTML = `<div class="view">${html}</div>`;
  $('#btn-home').hidden = app.view === 'home';
  if (VIEWS[app.view + '_after']) VIEWS[app.view + '_after']();
  if (app.room && (app.view === 'lobby' || app.view === 'game' || app.view === 'done')) mountVoiceFab();
  else unmountVoiceFab();
}

VIEWS.home = () => {
  const banks = app.banks;
  const name = getName();
  return `
  <section class="hero">
    <span class="bolt">⚡</span>
    <h1>سباق الأسئلة</h1>
    <p>ارفع محاضرة، وخلي التطبيق يعمل أسئلة MCQ على التعريفات، واتنافس مع زميلك في نفس اللحظة — كل واحد على موبايله.</p>
  </section>

  <div class="card">
    <label class="lbl">اسمك</label>
    <input class="field" id="name" placeholder="اكتب اسمك" value="${esc(name)}" maxlength="24">
  </div>

  <div class="card">
    <div class="row between" style="margin-bottom:12px">
      <h3 style="font-size:15px">بنوك الأسئلة</h3>
      <button class="btn sm" data-act="go-upload">+ محاضرة</button>
    </div>
    ${banks.length ? `<div class="stack">${banks.map((b, i) => `
      <button class="bank" data-act="create-room" data-i="${i}">
        <span class="bi">${nf(b.questions.length)}</span>
        <span style="flex:1;min-width:0"><b>${T(b.title)}</b><span>${b.questions.length} سؤال${b.sources && b.sources.length > 1 ? ' · ' + b.sources.length + ' ملفات' : ''} · ${new Date(b.createdAt).toLocaleDateString('ar-EG')}</span></span>
        <span class="pill">ابدأ غرفة</span>
      </button>`).join('')}</div>` : `<p class="small muted">لسه مفيش بنوك. ارفع محاضرة PDF وأولّد لك أسئلة منها.</p>`}
  </div>

  <div class="card">
    <h3 style="font-size:15px;margin-bottom:10px">انضم لغرفة</h3>
    <div class="stack">
      <input class="field code" id="join-code" placeholder="CODE" maxlength="6" autocomplete="off">
      <button class="btn primary" data-act="join">ادخل الغرفة</button>
    </div>
  </div>

  <p class="tiny muted" style="text-align:center">مفيش حساب ومفيش تحميل. الغرفة بتعيش ساعات قليلة بعد آخر نشاط.</p>`;
};

VIEWS.home_after = () => {
  const n = $('#name');
  if (n) n.addEventListener('input', () => setName(n.value.trim()));
  const c = $('#join-code');
  if (c) {
    c.addEventListener('input', () => { c.value = c.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter') ACTIONS.join(); });
  }
};

/* ---------- upload: one or many PDFs -> one exam ---------- */
const MAX_FILES = 6;
const MAX_CONCURRENT = 2;

function fileStatusText(f) {
  if (f.status === 'done') return 'تم · ' + nf((f.questions || []).length) + ' سؤال';
  if (f.status === 'error') return 'فشل';
  if (f.status === 'running') return (f.message || 'جارٍ التحليل…');
  if (f.status === 'queued') return 'في الانتظار…';
  return (f.size / 1048576).toFixed(2) + ' ميجابايت';
}

VIEWS.upload = () => `
  <div class="card">
    <h3 style="font-size:16px;margin-bottom:6px">ارفع محاضراتك</h3>
    <p class="small muted" style="margin-bottom:14px">تقدر تختار أكتر من ملف PDF مرة واحدة، وهنجمع أسئلتهم في اختبار واحد باسم تختاره أنت.</p>
    <div class="drop" id="drop">
      <div class="ic">📄</div>
      <b style="font-size:14px">اسحب الملفات هنا أو اضغط</b>
      <p class="tiny muted" style="margin-top:4px">PDF · حتى ٦ ملفات · ٤٠ ميجابايت للملف</p>
      <input type="file" id="files" accept="application/pdf,.pdf" multiple hidden>
    </div>
    <div id="picked" style="margin-top:12px"></div>
  </div>
  <div id="namecard"></div>
  <div id="prog"></div>
  <button class="btn ghost" data-act="home">رجوع</button>`;

function defaultExamName() {
  if (app.files.length === 1) return app.files[0].name.replace(/\.pdf$/i, '');
  return 'اختبار ' + app.files.length + ' محاضرات';
}

async function pdfPages(file) {
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    let s = '';
    const chunk = 65536;
    for (let i = 0; i < buf.length; i += chunk) s += String.fromCharCode.apply(null, buf.subarray(i, i + chunk));
    const m = s.match(/\/Type\s*\/Page[^s]/g);
    if (m && m.length) return m.length;
    const c = s.match(/\/Count\s+(\d+)/);
    return c ? Number(c[1]) : 1;
  } catch (e) { return 1; }
}

function clampNum(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function computeTargets() {
  const files = app.files;
  if (!files.length) return [];
  const pages = files.map((f) => Math.max(1, f.pages || 1));
  const totalPages = pages.reduce((a, b) => a + b, 0);
  if (app.countMode === 'per') {
    const n = clampNum(Number(app.countValue) || 12, 4, 30);
    return files.map(() => n);
  }
  if (app.countMode === 'total') {
    const T = clampNum(Number(app.countValue) || files.length * 12, files.length * 4, 120);
    return pages.map((pg) => clampNum(Math.round((T * pg) / totalPages), 4, 30));
  }
  return pages.map((pg) => clampNum(Math.round(pg / 2), 8, 15));
}

function estimateLine() {
  const t = computeTargets();
  const total = t.reduce((a, b) => a + b, 0);
  const pages = app.files.reduce((a, f) => a + Math.max(1, f.pages || 1), 0);
  const per = t.length ? Math.round(total / t.length) : 0;
  return `التقدير: ${nf(app.files.length)} ملف · ${nf(pages)} صفحة ≈ ${nf(total)} سؤال (${nf(per)} لكل ملف)`;
}

function renderPicked() {
  const box = $('#picked');
  if (!box) return;
  if (!app.files.length) { box.innerHTML = ''; renderNameCard(); return; }
  box.innerHTML = `<div class="stack">${app.files.map((f, i) => `
    <div class="player">
      <span class="avatar" style="background:#22d3ee">PDF</span>
      <span style="flex:1;min-width:0">
        <b class="small" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${T(f.name)}</b>
        <span class="tiny" style="color:${f.status === 'done' ? 'var(--ok)' : f.status === 'error' ? 'var(--bad)' : 'var(--muted)'}">${T(fileStatusText(f))}</span>
      </span>
      ${f.status === 'running' || f.status === 'queued' ? `<span class="pill">${f.status === 'queued' ? '…' : (f.progress || 0) + '%'}</span>` : ''}
      ${f.status === 'error' ? `<button class="btn sm" data-act="retry-file" data-i="${i}">إعادة المحاولة</button>` : ''}
      ${app.generating ? '' : `<button class="btn sm ghost" data-act="remove-file" data-i="${i}">حذف</button>`}
    </div>`).join('')}</div>`;
  renderNameCard();
}

function renderNameCard() {
  const box = $('#namecard');
  if (!box) return;
  if (!app.files.length || app.generating) { box.innerHTML = ''; return; }
  const mode = app.countMode || 'auto';
  const defVal = mode === 'per' ? 12 : Math.max(12, app.files.length * 12);
  box.innerHTML = `<div class="card">
    <label class="lbl">اسم الاختبار</label>
    <input class="field" id="exam-name" maxlength="60" value="${esc(app.examName || defaultExamName())}" placeholder="مثال: اختبار د. أحمد — ٤ محاضرات">
    <label class="lbl" style="margin-top:14px">عدد الأسئلة</label>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <button class="btn sm ${mode === 'auto' ? 'primary' : ''}" data-act="count-mode" data-mode="auto">تلقائي حسب المحتوى</button>
      <button class="btn sm ${mode === 'per' ? 'primary' : ''}" data-act="count-mode" data-mode="per">لكل ملف</button>
      <button class="btn sm ${mode === 'total' ? 'primary' : ''}" data-act="count-mode" data-mode="total">الإجمالي</button>
    </div>
    ${mode === 'auto' ? '' : `<input class="field" id="qcount" type="number" inputmode="numeric" min="4" max="120" style="margin-top:10px" value="${esc(String(app.countValue || defVal))}" placeholder="${mode === 'per' ? 'عدد الأسئلة لكل ملف' : 'عدد الأسئلة الإجمالي'}">`}
    <p class="tiny muted" style="margin-top:8px">${T(estimateLine())}</p>
    <p class="tiny muted" style="margin-top:4px">الأسئلة بتتوزع على كل مواضيع كل ملف، والملف الأكبر بياخد نصيب أكبر.</p>
    <button class="btn primary" data-act="analyze-all" style="margin-top:14px">ولّد الاختبار ⚡</button>
  </div>`;
  const inp = $('#exam-name');
  if (inp) inp.addEventListener('input', () => { app.examName = inp.value; });
  const qc = $('#qcount');
  if (qc) qc.addEventListener('input', () => { app.countValue = Number(qc.value) || null; const p = box.querySelector('p.tiny.muted'); if (p) p.textContent = estimateLine(); });
}

VIEWS.upload_after = () => {
  const drop = $('#drop'), input = $('#files');
  if (!drop) return;
  renderPicked();
  renderProgress();
  const addFiles = (list) => {
    for (const f of Array.from(list || [])) {
      if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { toast('الملف لازم يكون PDF: ' + f.name); continue; }
      if (f.size > 40 * 1024 * 1024) { toast('الملف أكبر من ٤٠ ميجابايت: ' + f.name); continue; }
      if (app.files.some((x) => x.name === f.name && x.size === f.size)) continue;
      if (app.files.length >= MAX_FILES) { toast('الحد الأقصى ٦ ملفات في المرة'); break; }
      const entry = { file: f, name: f.name, size: f.size, status: 'ready', progress: 0, message: '', questions: null, error: '', pages: 1 };
      app.files.push(entry);
      pdfPages(f).then((pg) => { entry.pages = pg; renderPicked(); });
    }
    renderPicked();
  };
  drop.addEventListener('click', (e) => { if (e.target.tagName !== 'BUTTON') input.click(); });
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));
};

function mergeEven(lists, max) {
  const arrs = lists.map((l) => (l || []).slice());
  const out = [];
  let guard = 0;
  while (out.length < max && guard++ < 600) {
    let added = false;
    for (const a of arrs) {
      if (!a.length) continue;
      out.push(a.shift()); added = true;
      if (out.length >= max) break;
    }
    if (!added) break;
  }
  return out;
}

function combineExam() {
  const ok = app.files.filter((f) => f.questions && f.questions.length);
  if (!ok.length) return null;
  const lists = ok.map((f) => (f.questions || []).slice(0, f.target || (f.questions || []).length));
  const max = Math.min(120, lists.reduce((a, l) => a + l.length, 0));
  const questions = mergeEven(lists, max);
  const title = (app.examName || '').trim() || defaultExamName();
  return {
    id: app.sessionBankId || ('b' + Date.now()),
    title,
    questions,
    sources: ok.map((f) => f.name),
    createdAt: Date.now()
  };
}

function saveExam() {
  const bank = combineExam();
  if (!bank) return null;
  if (!app.sessionBankId) app.sessionBankId = bank.id;
  app.banks = loadBanks();
  const idx = app.banks.findIndex((b) => b.id === bank.id);
  if (idx >= 0) app.banks[idx] = bank; else app.banks.push(bank);
  saveBanks(app.banks);
  app.banks = loadBanks();
  return bank;
}

async function analyzeOne(entry) {
  const f = entry.file;
  entry.status = 'running'; entry.progress = 2; entry.message = 'تجهيز الملف…'; entry.error = '';
  const perFile = Math.min(25, Math.max(4, entry.target || 12));
  renderProgress();
  try {
    const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] || ''); fr.onerror = rej; fr.readAsDataURL(f); });
    const { jobId } = await api('/api/analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: f.name, dataBase64: b64, count: perFile }) });
    entry.jobId = jobId;
    for (;;) {
      const j = await api('/api/job?id=' + encodeURIComponent(jobId));
      entry.progress = j.progress || 0; entry.message = j.message || '';
      renderProgress();
      if (j.status === 'error') throw new Error(j.message || 'فشل التحليل');
      if (j.status === 'done') {
        entry.questions = (j.result && j.result.questions) || [];
        entry.title = j.result && j.result.title;
        entry.status = 'done'; entry.progress = 100; entry.message = 'تم';
        renderProgress();
        return true;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  } catch (e) {
    entry.status = 'error'; entry.error = e.message; entry.message = e.message;
    renderProgress();
    return false;
  }
}

function renderProgress() {
  const box = $('#prog');
  if (!box) return;
  const total = app.files.length;
  const done = app.files.filter((f) => f.status === 'done').length;
  const failed = app.files.filter((f) => f.status === 'error').length;
  const started = app.generating || done || failed;
  if (!started) { box.innerHTML = ''; return; }
  const bank = done ? combineExam() : null;
  box.innerHTML = `<div class="card">
    <div class="row between" style="margin-bottom:10px">
      <b class="small">${app.generating ? 'جارٍ توليد الاختبار…' : 'النتيجة'}</b>
      <span class="pill">${nf(done)} من ${nf(total)} خلصوا${failed ? ' · ' + nf(failed) + ' فشل' : ''}</span>
    </div>
    <div class="stack">${app.files.map((f, i) => `
      <div>
        <div class="row between" style="gap:8px">
          <span class="tiny" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${T(f.name)}</span>
          <span class="tiny" style="color:${f.status === 'done' ? 'var(--ok)' : f.status === 'error' ? 'var(--bad)' : 'var(--muted)'}">${f.status === 'done' ? 'تم · ' + nf((f.questions || []).length) + ' سؤال' : f.status === 'error' ? 'فشل' : (f.status === 'running' ? (f.progress || 0) + '%' : '…')}</span>
        </div>
        <div class="timerbar" style="margin-top:4px"><i style="width:${f.status === 'done' ? 100 : Math.max(2, f.progress || 0)}%;${f.status === 'error' ? 'background:var(--bad)' : ''}"></i></div>
        ${f.status === 'error' ? `<div class="row between" style="margin-top:6px;gap:8px"><span class="tiny" style="color:var(--bad);flex:1;min-width:0">${T(f.message || 'فشل')}</span><button class="btn sm" data-act="retry-file" data-i="${i}">إعادة المحاولة</button></div>` : ''}
      </div>`).join('')}</div>
    ${!app.generating && done ? `<div class="stack" style="margin-top:14px">
      <p class="tiny muted">${T((app.examName || defaultExamName()))} · ${nf(bank ? bank.questions.length : 0)} سؤال من ${nf(done)} ملف</p>
      <button class="btn primary" data-act="start-exam">ابدأ غرفة بالاختبار ⚡</button>
      <button class="btn ghost" data-act="home">الرئيسية</button>
    </div>` : ''}
  </div>`;
}

async function runAll(indices) {
  const queue = indices.slice();
  const targets = computeTargets();
  app.files.forEach((f, i) => { f.target = targets[i] || 12; });
  app.generating = true;
  app.files.forEach((f) => { if (queue.includes(app.files.indexOf(f))) f.status = 'queued'; });
  renderPicked(); renderProgress();
  const worker = async () => {
    while (queue.length) {
      const i = queue.shift();
      await analyzeOne(app.files[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT, queue.length) }, worker));
  app.generating = false;
  const done = app.files.filter((f) => f.status === 'done').length;
  if (done) {
    const bank = saveExam();
    if (bank) toast(`الاختبار جاهز: ${nf(bank.questions.length)} سؤال من ${nf(done)} ملف`);
  }
  renderPicked(); renderProgress();
}

/* ---------- lobby ---------- */
VIEWS.lobby = () => {
  const r = app.room || { players: [], code: '', title: '' };
  const me = r.me || {};
  const link = location.origin + '/?room=' + r.code;
  return `
  <div class="card" style="text-align:center">
    <p class="tiny muted">كود الغرفة</p>
    <div class="code-big">${esc(r.code || '—')}</div>
    <p class="small muted" style="margin-bottom:12px">${T(r.title || '')}</p>
    <div class="copy">
      <div class="link-box">${esc(link)}</div>
      <button class="btn sm primary" data-act="copy-link">نسخ اللينك</button>
    </div>
  </div>

  <div class="card">
    <div class="row between" style="margin-bottom:10px">
      <h3 style="font-size:15px">اللاعبون</h3>
      <span class="pill">${nf(r.players.length)} / ٨</span>
    </div>
    <div class="stack">
      ${r.players.map((p) => `
        <div class="player">
          <span class="avatar" style="background:${colorFor(p.name)}">${esc(initials(p.name))}</span>
          <span style="flex:1;min-width:0"><b class="small" style="display:block">${T(p.name)}${p.isMe ? ' <span class="tiny muted">(أنت)</span>' : ''}</b>
          <span class="tiny muted">${p.connected ? 'متصل' : 'غير متصل'}${p.isMe && me.isHost ? ' · صاحب الغرفة' : ''}</span></span>
          <span class="${p.connected ? 'ready-dot' : 'wait-dot'}"></span>
        </div>`).join('')}
    </div>
    ${r.players.length < 2 ? `<p class="waiting"><span class="wait-dot"></span> ابعت اللينك لزميلك عشان يخش</p>` : `<p class="tiny muted" style="margin-top:10px">كلكم جاهزين — ابدأوا.</p>`}
    <p class="tiny muted" style="margin-top:8px">النقاط على الإجابة الصح — مفيش سباق وقت. السؤال بينتقل لما الاتنين يجاوبوا.</p>
  </div>

  ${me.isHost ? `<button class="btn primary" data-act="start">ابدأ المباراة ⚡</button>` : `<div class="card" style="text-align:center"><p class="small muted">استنى صاحب الغرفة يبدأ…</p><div style="margin-top:10px"><span class="spin"></span></div></div>`}
  <button class="btn ghost" data-act="leave">خروج</button>`;
};

/* ---------- game ---------- */
VIEWS.game = () => {
  const r = app.room;
  if (!r || !r.question) return `<div class="card"><p class="small muted">جارٍ التحميل…</p></div>`;
  const q = r.question;
  const revealed = r.status === 'reveal';
  const me = r.players.find((p) => p.isMe) || {};
  const others = r.players.filter((p) => !p.isMe);
  const card = (p) => `
    <div class="pscore ${p.isMe ? 'me' : ''} ${p.answered ? 'answered' : ''}">
      <div class="nm">${T(p.name)}${p.isMe ? ' (أنت)' : ''}</div>
      <b>${nf(p.score)}</b>
      <div class="tiny" style="color:${p.answered ? 'var(--ok)' : (p.connected ? 'var(--warn)' : 'var(--bad)')}">${p.answered ? 'جاوب ✓' : (p.connected ? 'لسه بيجاوب…' : 'غير متصل')}</div>
    </div>`;
  return `
  <div class="card" id="qcard">
    <div class="qhead">
      <span class="qnum">سؤال ${nf(r.qIndex + 1)} من ${nf(r.total)}</span>
      ${q.topic ? `<span class="pill">${T(q.topic)}</span>` : ''}
    </div>
    <div class="timerbar" ${revealed ? '' : 'hidden'}><i id="tbar" class="low" style="width:100%"></i></div>
    <div class="versus" style="margin:14px 0">
      ${card(me)}
      <span class="vs">VS</span>
      ${card(others[0] || { name: 'بانتظار زميل', score: 0, connected: false })}
    </div>
    <div class="qtext">${T(q.stem)}</div>
    <div id="opts">
      ${q.options.map((o, i) => {
        let cls = 'opt';
        if (revealed) {
          if (i === q.correctIndex) cls += ' correct';
          else if (me.answered && app.myChoice === i) cls += ' wrong';
          else cls += ' dim';
        } else if (me.answered) {
          cls += app.myChoice === i ? ' sel' : ' dim';
        }
        return `<button class="${cls}" data-act="answer" data-i="${i}" ${(me.answered || revealed) ? 'disabled' : ''}>
          <span class="k">${['أ', 'ب', 'ج', 'د'][i]}</span><span>${T(o)}</span></button>`;
      }).join('')}
    </div>
    ${(!revealed && me.answered) ? `<p class="waiting"><span class="wait-dot"></span> ${others[0] ? (others[0].answered ? 'زميلك جاوب كمان — بنكشف الإجابة…' : (others[0].connected ? 'مستني زميلك يجاوب…' : 'زميلك فصل — بنستناه يرجع ثواني…')) : 'مستنيين زميلك…'}</p>` : ''}
    ${(!revealed && !me.answered && others[0] && others[0].answered) ? `<p class="waiting"><span class="wait-dot"></span> زميلك جاوب ✓ — مستني إجابتك</p>` : ''}
    ${(!revealed && r.graceUntil) ? `<p class="waiting"><span class="wait-dot"></span> <span id="grace">زميلك فصل — بنستناه يرجع…</span></p>` : ''}
    ${!revealed ? `<p class="tiny muted" style="margin-top:8px">خد وقتك. النقاط على الإجابة الصح، مفيش سباق وقت — والسؤال مش بينتقل غير لما الاتنين يجاوبوا.</p>` : ''}
    ${revealed ? `
      <div class="reveal ${me.answered && app.myChoice === q.correctIndex ? 'ok' : 'bad'}" style="margin-top:6px">
        <h4>${me.answered && app.myChoice === q.correctIndex ? '✅ إجابة صحيحة' : me.answered ? '❌ إجابة غير صحيحة' : '⏱ مفيش إجابة'}</h4>
        <p class="small"><b>الإجابة الصحيحة:</b> ${T(q.options[q.correctIndex])}</p>
        ${q.explanation ? `<p class="small muted" style="margin-top:6px">${T(q.explanation)}</p>` : ''}
        ${q.page ? `<p class="tiny muted" style="margin-top:6px">صفحة ${T(q.page)}</p>` : ''}
        <div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap">
          ${r.players.map((p) => `<span class="pill">${T(p.name)}: ${p.lastPoints ? '+' + nf(p.lastPoints) : '٠'}</span>`).join('')}
        </div>
      </div>` : ''}
  </div>`;
};

VIEWS.game_after = () => {
  const r = app.room;
  if (!r) return;

  clearInterval(app.tick);
  app.tick = setInterval(() => {
    const bar = $('#tbar');
    if (bar && r.endsAt) {
      const left = Math.max(0, r.endsAt - Date.now());
      bar.style.width = Math.min(100, (left / 7000) * 100) + '%';
    }
    const g = $('#grace');
    if (g && r.graceUntil) g.textContent = 'زميلك فصل — بنستناه يرجع… ' + nf(Math.max(0, Math.ceil((r.graceUntil - Date.now()) / 1000)));
  }, 250);
};

/* ---------- done ---------- */
VIEWS.done = () => {
  const r = app.room;
  if (!r) return '';
  const sorted = (r.results || []).slice();
  const top = sorted[0], second = sorted[1];
  const tie = sorted.length > 1 && top && second && top.score === second.score;
  const myId = r.me && r.me.id;
  const me = sorted.find((p) => p.id === myId) || {};
  const winner = tie ? 'تعادل!' : (me.id === (top && top.id) ? 'كسبت! 🎉' : 'خسرت الجولة');
  return `
  <div class="banner">
    <div class="trophy">${tie ? '🤝' : (me.id === (top && top.id) ? '🏆' : '💪')}</div>
    <h2>${winner}</h2>
    <p class="small muted" style="margin-top:6px">${T(r.title)}</p>
  </div>
  <div class="card">
    <h3 style="font-size:15px;margin-bottom:8px">النتيجة</h3>
    ${sorted.map((p) => `<div class="score-line"><span class="row" style="gap:8px"><span class="avatar" style="background:${colorFor(p.name)};width:30px;height:30px;font-size:12px">${esc(initials(p.name))}</span><b class="small">${T(p.name)}${p.id === myId ? ' (أنت)' : ''}</b></span><b>${nf(p.score)}</b></div>`).join('')}
  </div>
  <div class="card">
    <h3 style="font-size:15px;margin-bottom:8px">مراجعة الأسئلة</h3>
    ${(r.review || []).map((it, i) => `
      <div class="rev">
        <b class="small">${nf(i + 1)}. ${T(it.stem)}</b>
        <p class="tiny" style="color:var(--ok);margin-top:4px">الصحيح: ${T(it.options ? it.options[it.correctIndex] : '')}</p>
        <p class="tiny muted">${it.players.map((p) => `${T(p.name)}: ${p.choice == null ? 'لم يجب' : (p.correct ? 'صح' : 'خطأ')}`).join(' · ')}</p>
      </div>`).join('')}
  </div>
  <div class="row" style="gap:8px">
    ${r.me && r.me.isHost ? `<button class="btn primary" data-act="rematch">جولة جديدة</button>` : `<button class="btn" data-act="leave">خروج</button>`}
  </div>`;
};

/* ---------- realtime ---------- */
function openStream() {
  const s = getSession();
  if (!s) return;
  if (app.es) { app.es.close(); app.es = null; }
  const es = new EventSource(`/api/rooms/${s.code}/stream?pid=${encodeURIComponent(s.pid)}`);
  app.es = es;
  let wasOpen = false;
  es.onopen = () => {
    if (wasOpen) voiceResume();
    wasOpen = true;
  };
  es.addEventListener('sig', (ev) => { try { voiceSignal(JSON.parse(ev.data)); } catch (e) {} });
  es.onmessage = (ev) => {
    try {
      const st = JSON.parse(ev.data);
      app.room = st;
      const v = st.status === 'done' ? 'done' : (st.status === 'question' || st.status === 'reveal') ? 'game' : 'lobby';
      const changed = v !== app.view;
      app.view = v;
      render();
      if (changed) window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {}
  };
}

/* ---------- voice chat (WebRTC, server = signaling) ---------- */
/* Free ICE pool: Google STUN + Open Relay TURN (Metered) so mobile networks
   behind symmetric NAT still get through. Both sides use the same list. */
const ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turns:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
];
/* the server can add a real TURN relay (env TURN_URLS/TURN_USERNAME/TURN_CREDENTIAL) */
async function loadIce() {
  try {
    const j = await api('/api/ice');
    if (j && Array.isArray(j.iceServers) && j.iceServers.length) { app.ice = j.iceServers; return; }
  } catch (e) {}
  app.ice = ICE_SERVERS;
}

const voice = { pc: null, local: null, remote: null, on: false, muted: true, pending: [], analyser: null, meter: 0, ctx: null, restarts: 0, discTimer: null, makingOffer: false, ignoreOffer: false };

const peerPlayer = () => (app.room && (app.room.players || []).find((p) => !p.isMe)) || null;
/* Perfect negotiation: one side is polite and gives way when offers collide. */
const isPolite = () => {
  const s = getSession(); const o = peerPlayer();
  return !!(s && o && String(s.pid) > String(o.id));
};

function mountVoiceFab() {
  let wrap = document.getElementById('vwrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'vwrap';
    wrap.className = 'vwrap';
    wrap.innerHTML = `<button class="vfab" id="vfab" type="button" aria-label="المايك"><span class="vicon">🎙</span></button>
      <span class="vconn" id="vconn" hidden></span>
      <span class="vlabel" id="vlabel">اضغط للمكالمة</span>
      <div class="vpeer" id="vspeak" hidden></div>`;
    document.body.appendChild(wrap);
    const fab = document.getElementById('vfab');
    let holdTimer = null, held = false, justHeld = false;
    fab.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { fab.setPointerCapture(e.pointerId); } catch (err) {}
      holdTimer = setTimeout(async () => { held = true; justHeld = true; await voicePressStart(); }, 300);
    });
    const release = (e) => {
      if (e) e.preventDefault();
      clearTimeout(holdTimer);
      if (held) { held = false; voicePressEnd(); setTimeout(() => { justHeld = false; }, 400); }
    };
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => fab.addEventListener(ev, release));
    fab.addEventListener('click', async (e) => {
      e.preventDefault();
      if (justHeld) return;
      const a = document.getElementById('remoteAudio');
      if (a && a.play) a.play().catch(() => {});
      await voiceToggle();
    });
    fab.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  const sp = document.getElementById('vspeak');
  const other = peerPlayer();
  if (sp) sp.textContent = other ? '🔊 ' + other.name + ' بيعمل صوت' : '';
  refreshVoiceUI();
}

function unmountVoiceFab() {
  const wrap = document.getElementById('vwrap');
  if (wrap) wrap.remove();
}

async function voiceToggle() {
  if (!voice.on) { await voicePressStart(); refreshVoiceUI(); return; }
  voice.muted = !voice.muted;
  if (voice.local) voice.local.getAudioTracks().forEach((t) => { t.enabled = !voice.muted; });
  refreshVoiceUI();
}

function connState() {
  if (!voice.on) return 'off';
  if (!voice.pc) return 'new';
  return voice.pc.connectionState || voice.pc.iceConnectionState || 'new';
}

function refreshVoiceUI() {
  const fab = document.getElementById('vfab');
  if (!fab) return;
  const other = peerPlayer();
  const peerHere = !!(other && other.connected);
  fab.disabled = !peerHere && !voice.on;
  const open = voice.on && !voice.muted;
  fab.classList.toggle('live', open);
  fab.setAttribute('aria-pressed', open ? 'true' : 'false');
  const st = connState();
  const lbl = document.getElementById('vlabel');
  let text = 'اضغط للمكالمة';
  if (!peerHere && !voice.on) text = 'مستني زميلك';
  else if (!voice.on) text = 'اضغط للمكالمة';
  else if (st === 'connected') text = open ? 'المايك شغال' : 'المايك مقفول';
  else if (st === 'failed' || st === 'disconnected') text = 'مفصول — بيحاول يرجع';
  else text = 'بيتصل…';
  if (lbl) lbl.textContent = text;
  const conn = document.getElementById('vconn');
  if (conn) {
    conn.hidden = !voice.on;
    if (voice.on) {
      conn.className = 'vconn ' + (st === 'connected' ? 'ok' : (st === 'failed' || st === 'disconnected') ? 'bad' : 'wait');
      conn.textContent = st === 'connected' ? 'متصل' : (st === 'failed' || st === 'disconnected') ? 'مفصول' : 'بيحاول يرجع';
    }
  }
}

function sendSig(kind, data) {
  const s = getSession();
  if (!s) return;
  api(`/api/rooms/${s.code}/signal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pid: s.pid, kind, data }) }).catch(() => {});
}

function buildPC() {
  if (voice.pc) return voice.pc;
  const pc = new RTCPeerConnection({ iceServers: app.ice || ICE_SERVERS, iceCandidatePoolSize: 2 });
  voice.pc = pc;
  pc.onicecandidate = (e) => { if (e.candidate) sendSig('ice', e.candidate.toJSON ? e.candidate.toJSON() : e.candidate); };
  pc.ontrack = (e) => { voice.remote = e.streams[0] || new MediaStream([e.track]); attachRemote(voice.remote); };
  pc.onnegotiationneeded = async () => {
    if (pc.signalingState !== 'stable') return;
    try {
      voice.makingOffer = true;
      await pc.setLocalDescription(await pc.createOffer());
      sendSig('offer', pc.localDescription);
    } catch (err) {} finally { voice.makingOffer = false; }
  };
  pc.onconnectionstatechange = () => onConnState(pc.connectionState);
  pc.oniceconnectionstatechange = () => { if (pc.iceConnectionState === 'failed') onConnState('failed'); };
  return pc;
}

function attachRemote(stream) {
  const a = document.getElementById('remoteAudio');
  if (a) { a.srcObject = stream; a.muted = false; a.play().catch(() => {}); }
  startMeter(stream);
}

function startMeter(stream) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    voice.ctx = voice.ctx || new Ctx();
    if (voice.ctx.state === 'suspended') voice.ctx.resume().catch(() => {});
    const src = voice.ctx.createMediaStreamSource(stream);
    voice.analyser = voice.ctx.createAnalyser();
    voice.analyser.fftSize = 512;
    src.connect(voice.analyser);
    const buf = new Uint8Array(voice.analyser.frequencyBinCount);
    clearInterval(voice.meter);
    voice.meter = setInterval(() => {
      if (!voice.analyser) return;
      voice.analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / buf.length);
      const el = document.getElementById('vspeak');
      if (el) el.hidden = rms < 0.015;
    }, 150);
  } catch (e) {}
}

/* connection watchdog: disconnect → wait a moment, then ICE restart, then rebuild */
function onConnState(st) {
  refreshVoiceUI();
  if (st === 'connected') {
    voice.restarts = 0;
    clearTimeout(voice.discTimer); voice.discTimer = null;
    return;
  }
  if (st === 'disconnected') {
    if (!voice.discTimer) voice.discTimer = setTimeout(() => { voice.discTimer = null; if (connState() !== 'connected') tryIceRestart(); }, 2500);
    return;
  }
  if (st === 'failed') { clearTimeout(voice.discTimer); voice.discTimer = null; tryIceRestart(); }
}

async function tryIceRestart() {
  if (!voice.on) return;
  const pc = voice.pc;
  voice.restarts += 1;
  if (!pc || voice.restarts > 3) { rebuildPC(); return; }
  refreshVoiceUI();
  try {
    if (pc.signalingState !== 'stable') return;
    await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
    sendSig('offer', pc.localDescription);
  } catch (e) { rebuildPC(); }
}

function rebuildPC() {
  const old = voice.pc;
  voice.pc = null;
  voice.pending = [];
  try {
    if (old) { old.onnegotiationneeded = null; old.onicecandidate = null; old.onconnectionstatechange = null; old.close(); }
  } catch (e) {}
  if (!voice.on || !voice.local) { refreshVoiceUI(); return; }
  const pc = buildPC();
  for (const t of voice.local.getAudioTracks()) pc.addTrack(t, voice.local);
  refreshVoiceUI();
}

/* the stream dropped and came back (phone slept, tunnel, wifi→4G) */
function voiceResume() {
  if (!voice.on) return;
  if (!voice.pc) { rebuildPC(); return; }
  if (connState() === 'connected') return;
  tryIceRestart();
}

async function voiceSignal(m) {
  if (!m || !m.kind) return;
  const pc = buildPC();
  try {
    if (m.kind === 'offer') {
      const collision = voice.makingOffer || pc.signalingState !== 'stable';
      voice.ignoreOffer = !isPolite() && collision;
      if (voice.ignoreOffer) return;
      if (collision) {
        try { await pc.setLocalDescription({ type: 'rollback' }); } catch (e) { rebuildPC(); return; }
      }
      await pc.setRemoteDescription(m.data);
      await pc.setLocalDescription(await pc.createAnswer());
      sendSig('answer', pc.localDescription);
    } else if (m.kind === 'answer') {
      if (pc.signalingState === 'have-local-offer') await pc.setRemoteDescription(m.data);
    } else if (m.kind === 'ice') {
      if (pc.remoteDescription) { try { await pc.addIceCandidate(m.data); } catch (e) {} }
      else voice.pending.push(m.data);
    }
  } catch (e) {}
  while (voice.pending.length && pc.remoteDescription) { const c = voice.pending.shift(); await pc.addIceCandidate(c).catch(() => {}); }
  refreshVoiceUI();
}

async function voicePressStart() {
  if (!voice.on) {
    try {
      voice.local = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    } catch (e) {
      toast('لازم تسمح للمتصفح بالوصول للمايك عشان تتكلم.', 4200);
      return;
    }
    voice.on = true;
    const tracks = voice.local.getAudioTracks();
    if (!voice.pc) {
      const pc = buildPC();
      for (const t of tracks) pc.addTrack(t, voice.local);
    } else if (voice.pc.connectionState === 'failed' || voice.pc.connectionState === 'closed') {
      rebuildPC();
    } else {
      const have = voice.pc.getSenders().map((s) => s.track).filter(Boolean);
      const missing = tracks.filter((t) => !have.includes(t));
      for (const t of missing) voice.pc.addTrack(t, voice.local);
      if (!missing.length && voice.pc.connectionState !== 'connected') tryIceRestart();
    }
  }
  voice.muted = false;
  if (voice.local) voice.local.getAudioTracks().forEach((t) => { t.enabled = true; });
  const a = document.getElementById('remoteAudio');
  if (a && a.play) a.play().catch(() => {});
  refreshVoiceUI();
}

function voicePressEnd() {
  if (!voice.on || voice.muted) return;
  voice.muted = true;
  if (voice.local) voice.local.getAudioTracks().forEach((t) => { t.enabled = false; });
  refreshVoiceUI();
}

function voiceStop() {
  try { if (voice.local) voice.local.getTracks().forEach((t) => t.stop()); } catch (e) {}
  try { if (voice.pc) voice.pc.close(); } catch (e) {}
  clearInterval(voice.meter);
  clearTimeout(voice.discTimer);
  voice.pc = null; voice.local = null; voice.remote = null; voice.on = false; voice.muted = true;
  voice.pending = []; voice.restarts = 0; voice.discTimer = null; voice.makingOffer = false; voice.ignoreOffer = false;
  refreshVoiceUI();
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') voiceResume(); });

/* ---------- actions ---------- */
const ACTIONS = {
  home: () => go('home'),
  'go-upload': () => { app.files = []; app.examName = ''; app.sessionBankId = null; app.generating = false; go('upload'); },
  'count-mode': (el) => {
    app.countMode = el.dataset.mode;
    app.countValue = app.countMode === 'per' ? 12 : app.files.length * 12;
    renderNameCard();
  },
  'analyze-all': async () => {
    if (!app.files.length) { toast('اختار ملف واحد على الأقل'); return; }
    const nameInp = $('#exam-name');
    if (nameInp) app.examName = nameInp.value;
    if (!(app.examName || '').trim()) app.examName = defaultExamName();
    app.sessionBankId = 'b' + Date.now();
    app.files.forEach((f) => { f.status = 'ready'; f.questions = null; f.progress = 0; f.error = ''; });
    await runAll(app.files.map((_, i) => i));
  },
  'retry-file': async (el) => {
    const i = Number(el.dataset.i);
    if (!app.files[i] || app.generating) return;
    app.files[i].status = 'ready'; app.files[i].questions = null; app.files[i].progress = 0;
    await runAll([i]);
  },
  'remove-file': (el) => {
    const i = Number(el.dataset.i);
    if (app.generating) return;
    app.files.splice(i, 1);
    renderPicked(); renderProgress();
  },
  'start-exam': async () => {
    const bank = saveExam();
    if (!bank || !bank.questions.length) { toast('مفيش أسئلة جاهزة'); return; }
    const name = (getName() || '').trim();
    if (!name) { toast('اكتب اسمك الأول'); go('home'); return; }
    try {
      const j = await api('/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bank, name }) });
      setSession({ code: j.code, pid: j.playerId, name });
      history.replaceState(null, '', '/?room=' + j.code);
      app.room = null; app.files = []; app.examName = ''; app.sessionBankId = null;
      openStream(); go('lobby');
    } catch (e) { toast(e.message); }
  },

  analyze: () => startAnalysis(),
  'create-room': async (el) => {
    const name = (getName() || '').trim();
    if (!name) { toast('اكتب اسمك الأول'); go('home'); return; }
    const bank = app.banks[Number(el.dataset.i)];
    if (!bank) return;
    try {
      const j = await api('/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bank, name }) });
      setSession({ code: j.code, pid: j.playerId, name });
      history.replaceState(null, '', '/?room=' + j.code);
      app.room = null;
      openStream();
      go('lobby');
    } catch (e) { toast(e.message); }
  },
  join: async () => {
    const code = (($('#join-code') && $('#join-code').value) || '').trim().toUpperCase();
    const name = (getName() || ($('#name') && $('#name').value) || '').trim();
    if (!code) { toast('اكتب كود الغرفة'); return; }
    if (!name) { toast('اكتب اسمك الأول'); return; }
    try {
      const j = await api(`/api/rooms/${code}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
      setSession({ code: j.code, pid: j.playerId, name });
      history.replaceState(null, '', '/?room=' + j.code);
      openStream();
      go('lobby');
    } catch (e) { toast(e.message); }
  },
  start: async () => {
    const s = getSession(); if (!s) return;
    try { await api(`/api/rooms/${s.code}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pid: s.pid }) }); }
    catch (e) { toast(e.message); }
  },
  answer: async (el) => {
    const s = getSession(); if (!s) return;
    const i = Number(el.dataset.i);
    app.myChoice = i;
    el.classList.add('sel');
    try { await api(`/api/rooms/${s.code}/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pid: s.pid, choice: i }) }); }
    catch (e) { toast(e.message); }
  },
  rematch: async () => {
    const s = getSession(); if (!s) return;
    try { await api(`/api/rooms/${s.code}/rematch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pid: s.pid }) }); }
    catch (e) { toast(e.message); }
  },
  'copy-link': async () => {
    const s = getSession(); if (!s) return;
    const link = location.origin + '/?room=' + s.code;
    try { await navigator.clipboard.writeText(link); toast('تم نسخ اللينك'); }
    catch (e) { toast(link, 4000); }
  },
  leave: () => {
    voiceStop();
    unmountVoiceFab();
    if (app.es) { app.es.close(); app.es = null; }
    clearSession();
    history.replaceState(null, '', '/');
    app.room = null;
    go('home');
  }
};

/* ---------- init ---------- */
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el) { e.preventDefault(); const f = ACTIONS[el.dataset.act]; if (f) f(el); }
});
$('#btn-home').addEventListener('click', () => ACTIONS.leave());

document.addEventListener('pointerup', () => voicePressEnd());
document.addEventListener('pointercancel', () => voicePressEnd());
document.addEventListener('contextmenu', (e) => { if (e.target && e.target.closest && e.target.closest('#vfab')) e.preventDefault(); });

(async function init() {
  app.banks = loadBanks();
  loadIce();
  const params = new URLSearchParams(location.search);
  const roomParam = (params.get('room') || '').toUpperCase();
  const s = getSession();
  if (s && s.code && (!roomParam || roomParam === s.code)) {
    try {
      await api(`/api/rooms/${s.code}/state?pid=${encodeURIComponent(s.pid)}`);
      openStream();
      render();
      return;
    } catch (e) { clearSession(); }
  }
  render();
  if (roomParam) {
    setTimeout(() => {
      const c = $('#join-code');
      if (c) { c.value = roomParam; c.focus(); }
      toast('اكتب اسمك واضغط ادخل الغرفة');
    }, 250);
  }
})();
