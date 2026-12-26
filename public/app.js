/* Quiz Race — real-time MCQ race */
const $ = (s, r = document) => r.querySelector(s);
const deent = (s) => String(s == null ? '' : s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const esc = (s) => deent(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const T = (s) => esc(s).replace(/(?<![&\w])([A-Za-z][A-Za-z0-9._+\-/#’]*(?:[ \u00A0][A-Za-z][A-Za-z0-9._+\-/#’]*)*)/g, '<span class="ltr">$1</span>');
const nf = (n) => new Intl.NumberFormat('ar-EG').format(n);
const COLORS = ['#22d3ee', '#6366f1', '#ec4899', '#f59e0b', '#22c55e', '#a855f7', '#38bdf8', '#fb7185'];
const colorFor = (name) => COLORS[Math.abs([...(name || 'x')].reduce((a, c) => a + c.charCodeAt(0), 0)) % COLORS.length];
const initials = (name) => (name || '؟').trim().slice(0, 2);

const app = { view: 'home', room: null, banks: [], file: null, tick: null, offset: 0, es: null };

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
        <span style="flex:1;min-width:0"><b>${T(b.title)}</b><span>${b.questions.length} سؤال · ${new Date(b.createdAt).toLocaleDateString('ar-EG')}</span></span>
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

VIEWS.upload = () => `
  <div class="card">
    <h3 style="font-size:16px;margin-bottom:6px">ارفع محاضرة PDF</h3>
    <p class="small muted" style="margin-bottom:14px">هنولّد أسئلة اختيار من متعدد على التعريفات والمصطلحات والمواضيع الأساسية في المحاضرة.</p>
    <div class="drop" id="drop">
      <div class="ic">📄</div>
      <b style="font-size:14px">اسحب الملف هنا أو اضغط</b>
      <p class="tiny muted" style="margin-top:4px">PDF حتى 40 ميجابايت</p>
      <input type="file" id="file" accept="application/pdf,.pdf" hidden>
    </div>
    <div id="picked" style="margin-top:12px"></div>
    <div id="prog" style="margin-top:14px"></div>
  </div>
  <button class="btn ghost" data-act="home">رجوع</button>`;

VIEWS.upload_after = () => {
  const drop = $('#drop'), input = $('#file');
  if (!drop) return;
  const pick = (f) => {
    if (!f) return;
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { toast('الملف لازم PDF'); return; }
    if (f.size > 40 * 1024 * 1024) { toast('الملف أكبر من 40 ميجابايت'); return; }
    app.file = f;
    $('#picked').innerHTML = `<div class="player"><span class="avatar" style="background:#22d3ee">PDF</span><span style="flex:1;min-width:0"><b class="small" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${T(f.name)}</b><span class="tiny muted">${(f.size / 1048576).toFixed(2)} ميجابايت</span></span><button class="btn sm primary" data-act="analyze">ولّد الأسئلة</button></div>`;
  };
  drop.addEventListener('click', (e) => { if (e.target.tagName !== 'BUTTON') input.click(); });
  input.addEventListener('change', () => pick(input.files[0]));
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', (e) => pick(e.dataTransfer.files[0]));
};

async function startAnalysis() {
  const f = app.file;
  if (!f) return;
  const prog = $('#prog');
  prog.innerHTML = `<div class="card"><div class="row between" style="margin-bottom:8px"><b class="small">جارٍ التحليل…</b><span class="tiny muted" id="pct">0%</span></div><div class="timerbar"><i id="bar" style="width:3%"></i></div><p class="tiny muted" id="msg" style="margin-top:10px">تجهيز الملف…</p></div>`;
  try {
    const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] || ''); fr.onerror = rej; fr.readAsDataURL(f); });
    const { jobId } = await api('/api/analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: f.name, dataBase64: b64, count: 14 }) });
    for (;;) {
      const j = await api('/api/job?id=' + encodeURIComponent(jobId));
      const bar = $('#bar'), pct = $('#pct'), msg = $('#msg');
      if (bar) bar.style.width = Math.max(3, j.progress || 0) + '%';
      if (pct) pct.textContent = (j.progress || 0) + '%';
      if (msg) msg.textContent = j.message || '';
      if (j.status === 'error') throw new Error(j.message || 'فشل التحليل');
      if (j.status === 'done') {
        const bank = { id: 'b' + Date.now(), title: j.result.title, questions: j.result.questions, createdAt: Date.now() };
        app.banks = loadBanks(); app.banks.push(bank); saveBanks(app.banks); app.banks = loadBanks();
        toast(`جاهز: ${j.result.questions.length} سؤالًا`);
        go('home');
        return;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  } catch (e) {
    prog.innerHTML = `<div class="reveal bad"><h4>❌ تعذر التحليل</h4><p class="small">${T(e.message)}</p></div><button class="btn" style="margin-top:12px" data-act="go-upload">جرّب ملفًا آخر</button>`;
  }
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
      <div class="tiny" style="color:${p.answered ? 'var(--ok)' : 'var(--warn)'}">${p.answered ? 'جاوب ✓' : (p.connected ? 'بيفكر…' : 'غير متصل')}</div>
    </div>`;
  return `
  <div class="card">
    <div class="qhead">
      <span class="qnum">سؤال ${nf(r.qIndex + 1)} من ${nf(r.total)}</span>
      ${q.topic ? `<span class="pill">${T(q.topic)}</span>` : ''}
    </div>
    <div class="timerbar"><i id="tbar" class="${revealed ? 'low' : ''}" style="width:${revealed ? 0 : 100}%"></i></div>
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
    ${(!revealed && me.answered) ? `<p class="waiting"><span class="wait-dot"></span> استلمنا إجابتك — ${others[0] ? (others[0].answered ? 'زميلك جاوب كمان، بنكشف الإجابة…' : 'مستنيين زميلك…') : 'مستنيين زميلك…'}</p>` : ''}
    ${(!revealed && !me.answered) ? `<p class="tiny muted" style="margin-top:6px">جاوب بسرعة — الأسرع بياخد نقاط أكتر.</p>` : ''}
    ${revealed ? `
      <div class="reveal ${me.answered && app.myChoice === q.correctIndex ? 'ok' : 'bad'}" style="margin-top:6px">
        <h4>${me.answered && app.myChoice === q.correctIndex ? '✅ إجابة صحيحة' : me.answered ? '❌ إجابة غير صحيحة' : '⏱ الوقت خلص'}</h4>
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
    if (!bar || !r.endsAt) return;
    const left = Math.max(0, r.endsAt - Date.now());
    const span = r.status === 'question' ? 30000 : 7000;
    bar.style.width = Math.min(100, (left / span) * 100) + '%';
    if (left < 8000) bar.classList.add('low');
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

/* ---------- actions ---------- */
const ACTIONS = {
  home: () => go('home'),
  'go-upload': () => go('upload'),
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

(async function init() {
  app.banks = loadBanks();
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
