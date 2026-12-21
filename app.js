'use strict';

/* =====================================================================
   SISTEMA DE MISSÕES — app pessoal (HTML + CSS + JS, localStorage)
   Estrutura:
   1. Constantes e estado        5. Ações (timer, concluir, adiar...)
   2. Utilitários de data/tempo  6. Telas (Hoje, Missões, Eventos, Histórico)
   3. Persistência               7. Formulários e diálogos
   4. Manutenção diária          8. Loop de atualização (1s)
   ===================================================================== */

/* ---------- 1. Constantes e estado ---------- */
const KEY = 'missoes-v1';
const XP = { S: 50, A: 30, B: 20, C: 10 };
const PRI = { S: 0, A: 1, B: 2, C: 3 };
const DOW = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'];
const RANKS = ['E', 'D', 'C', 'B', 'A', 'S'];
const DEFAULT = {
  tasks: [],        // missões do dia / futuras (instâncias)
  templates: [],    // missões recorrentes (modelos)
  events: [],       // eventos com início/fim
  history: [],      // registro: done | postponed | missed
  xp: 0,
  settings: { dayEnd: '23:59', theme: 'sistema' },
  lastMaintenance: null
};

let state = load();
let tab = 'hoje';
let histFilter = 'all';
let editing = { kind: 'task', id: null };
let editingEv = null;

/* ---------- 2. Utilitários ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const pad = n => String(n).padStart(2, '0');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const dKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return dKey(d); };
const fmtDay = k => { const d = parseKey(k); return `${DOW[d.getDay()]} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };
const fmtDT = v => { const d = new Date(v); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const toLocalInput = ms => { const d = new Date(ms); return `${dKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec));
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec % 3600 / 60))}:${pad(sec % 60)}`;
}
function fmtMin(m) {
  m = Math.round(m);
  if (m < 60) return m + 'MIN';
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h}H${pad(r)}` : `${h}H`;
}
function fmtHM(sec) {
  const s = Math.abs(Math.round(sec / 60));
  return `${sec < 0 ? '−' : '+'}${Math.floor(s / 60)}H${pad(s % 60)}`;
}
function fmtCd(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  return `${d ? d + 'D ' : ''}${pad(h)}:${pad(m)}:${pad(s)}`;
}

/* ---------- 3. Persistência ---------- */
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const d = JSON.parse(raw);
      return { ...JSON.parse(JSON.stringify(DEFAULT)), ...d, settings: { ...DEFAULT.settings, ...(d.settings || {}) } };
    }
  } catch (e) { console.warn('Falha ao carregar dados', e); }
  return JSON.parse(JSON.stringify(DEFAULT));
}
/* Marca cada item com a hora da última alteração (_mod). Usado na mesclagem
   entre aparelhos: vence a versão alterada mais recentemente. */
function stamp() {
  for (const k of ['tasks', 'templates', 'events']) {
    for (const o of state[k]) {
      const { _h, _mod, ...rest } = o;
      const h = JSON.stringify(rest);
      if (o._h !== h) { o._h = h; o._mod = Date.now(); }
    }
  }
}
function save() {
  stamp();
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (e) { toast('ERRO AO SALVAR (armazenamento cheio?)', true); }
}

/* ---------- Modelo de dados ---------- */
function newTask(o) {
  return {
    id: uid(), title: '', priority: 'B', est: 30, date: dKey(),
    from: '', to: '',       // horário opcional "HH:MM" (início / prazo)
    status: 'pending',      // pending | done
    tplId: null,            // vem de uma missão recorrente?
    spent: 0,               // segundos acumulados
    startedAt: null,        // timestamp se o cronômetro está rodando
    postponed: 0, created: Date.now(), doneAt: null, xpGiven: 0,
    ...o
  };
}
const elapsed = t => (t.spent || 0) + (t.startedAt ? (Date.now() - t.startedAt) / 1000 : 0);
function pause(t) {
  if (t.startedAt) { t.spent = (t.spent || 0) + Math.round((Date.now() - t.startedAt) / 1000); t.startedAt = null; }
}
function matches(tp, k) { return k >= tp.startOn && tp.days.includes(parseKey(k).getDay()); }
function daysLabel(days) {
  if (days.length === 7) return 'TODO DIA';
  if ([1, 2, 3, 4, 5].every(d => days.includes(d)) && days.length === 5) return 'DIAS ÚTEIS';
  return [1, 2, 3, 4, 5, 6, 0].filter(d => days.includes(d)).map(d => DOW[d]).join(' · ');
}
function log(type, t, extra = {}) {
  state.history.push({
    id: uid(), type, taskId: t.id, title: t.title, priority: t.priority, est: t.est,
    spent: Math.round(t.spent || 0), date: extra.date || dKey(), to: extra.to || null,
    auto: !!extra.auto, at: Date.now()
  });
}
const level = () => 1 + Math.floor(state.xp / 100);

/* ---------- 4. Manutenção diária ----------
   - missão não concluída de dias anteriores: avançada para hoje (adiada)
     ou, se recorrente, marcada como perdida
   - dias em que o app não foi aberto: recorrentes viram "perdidas"
   - gera as missões recorrentes de hoje                                  */
function maintenance() {
  const today = dKey();

  for (const t of state.tasks) {
    if (t.status === 'pending' && t.date < today) {
      pause(t);
      if (t.tplId) {
        t.status = 'missed';
        log('missed', t, { date: t.date });
      } else {
        const from = t.date;
        t.date = today;
        t.postponed = (t.postponed || 0) + 1;
        log('postponed', t, { date: from, to: today, auto: true });
      }
    }
  }

  const last = state.lastMaintenance;
  if (last && last < today) {
    let k = addDays(last, 1), guard = 0;
    while (k < today && guard++ < 90) {
      for (const tp of state.templates) {
        if (tp.active && matches(tp, k)) log('missed', { id: tp.id, title: tp.title, priority: tp.priority, est: tp.est, spent: 0 }, { date: k });
      }
      k = addDays(k, 1);
    }
  }

  // Limpa instâncias antigas já resolvidas (o histórico guarda o registro)
  state.tasks = state.tasks.filter(t => t.status === 'pending' || t.date >= today);

  for (const tp of state.templates) {
    if (tp.active && tp.lastGen !== today && matches(tp, today)) {
      state.tasks.push(newTask({ title: tp.title, priority: tp.priority, est: tp.est, from: tp.from || '', to: tp.to || '', date: today, tplId: tp.id }));
      tp.lastGen = today;
    }
  }

  state.lastMaintenance = today;
  save();
}

/* ---------- 5. Ações ---------- */
const findTask = id => state.tasks.find(t => t.id === id);

function toggleTimer(id) {
  const t = findTask(id); if (!t) return;
  if (t.startedAt) pause(t);
  else { state.tasks.forEach(o => pause(o)); t.startedAt = Date.now(); }
  save(); render();
}
function complete(id) {
  const t = findTask(id); if (!t) return;
  const before = level();
  pause(t);
  t.status = 'done'; t.doneAt = Date.now(); t.xpGiven = XP[t.priority] || 0;
  state.xp += t.xpGiven;
  log('done', t, { date: dKey() });
  save(); render();
  toast(level() > before ? `▲ LEVEL UP! NÍVEL ${level()}` : `+${t.xpGiven} XP · MISSÃO CONCLUÍDA`);
}
function reopen(id) {
  const t = findTask(id); if (!t) return;
  t.status = 'pending'; t.doneAt = null;
  state.xp = Math.max(0, state.xp - (t.xpGiven || 0)); t.xpGiven = 0;
  for (let i = state.history.length - 1; i >= 0; i--) {
    if (state.history[i].taskId === t.id && state.history[i].type === 'done') { state.history.splice(i, 1); break; }
  }
  save(); render();
}
function postponeTask(id) {
  const t = findTask(id); if (!t) return;
  pause(t);
  const from = t.date, to = addDays(from, 1);
  t.date = to; t.postponed = (t.postponed || 0) + 1;
  log('postponed', t, { date: from, to });
  save(); render(); toast('MISSÃO TRANSFERIDA PARA AMANHÃ');
}
function bringToday(id) {
  const t = findTask(id); if (!t) return;
  t.date = dKey(); save(); render(); toast('MISSÃO TRAZIDA PARA HOJE');
}
function toggleTemplate(id) {
  const tp = state.templates.find(x => x.id === id); if (!tp) return;
  tp.active = !tp.active; save(); render();
}

/* ---------- Cálculo do dia ---------- */
function dayStats() {
  const today = dKey();
  const list = state.tasks.filter(t => t.date === today);
  const pend = list.filter(t => t.status === 'pending');
  const [h, m] = (state.settings.dayEnd || '23:59').split(':').map(Number);
  const end = new Date(); end.setHours(h, m, 59, 0);
  const left = Math.max(0, (end - Date.now()) / 1000);
  const load = pend.reduce((a, t) => a + Math.max(0, t.est * 60 - elapsed(t)), 0);
  return { total: list.length, done: list.length - pend.length, pend: pend.length, left, load, free: left - load };
}

/* ---------- 6. Telas ---------- */
/* ---------- Risco de perda ----------
   Só pode ser "perdida" a missão recorrente (vale só no dia) ou a que tem prazo (fim).
   - waiting : ainda não chegou a hora de início
   - open    : dentro da janela, com folga
   - risk    : o prazo está perto (restante + 15 min; recorrente sem horário: última hora do dia)
   - expired : o prazo passou e ela continua pendente
   Sem horário, o prazo da recorrente é o "fim do dia" definido nos ajustes.        */
function atTime(hhmm, base) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(base); d.setHours(h, m, 0, 0); return d.getTime();
}
function riskState(t, now = Date.now()) {
  if (t.status !== 'pending' || t.date !== dKey(new Date(now))) return { kind: 'none' };
  const base = new Date(now);
  if (t.from && now < atTime(t.from, base)) return { kind: 'waiting', ms: atTime(t.from, base) - now };
  const canLose = !!(t.to || t.tplId);
  if (!canLose) return { kind: t.from ? 'open' : 'none' };
  const deadline = t.to ? atTime(t.to, base) : atTime(state.settings.dayEnd || '23:59', base) + 59000;
  const ms = deadline - now;
  if (ms <= 0) return { kind: 'expired', ms };
  const rem = Math.max(0, t.est * 60 - elapsed(t)) * 1000;
  const limit = t.to ? rem + 15 * 60e3 : Math.max(rem + 15 * 60e3, 60 * 60e3);
  return { kind: ms <= limit ? 'risk' : 'open', ms };
}
const riskClass = t => { const k = riskState(t).kind; return k === 'risk' || k === 'expired' ? k : ''; };
let lastSig = null;      // para redesenhar quando algum estado de risco mudar
const riskPrev = {};     // para avisar (toast) só na transição

const RK = { expired: 0, risk: 1 };
const cmp = (a, b) =>
  (b.startedAt ? 1 : 0) - (a.startedAt ? 1 : 0) ||
  (RK[riskState(a).kind] ?? 2) - (RK[riskState(b).kind] ?? 2) ||
  (a.from ? a.from : '99:99').localeCompare(b.from ? b.from : '99:99') ||
  PRI[a.priority] - PRI[b.priority] || a.created - b.created;

function taskCard(t) {
  const today = dKey();
  const el = elapsed(t), est = t.est * 60;
  const pct = est ? Math.min(100, el / est * 100) : 0;
  const over = est && el > est;
  const running = !!t.startedAt, done = t.status === 'done', future = t.date > today;

  let acts;
  if (done) acts = `<button data-act="reopen" data-id="${t.id}">↺ REABRIR</button>`;
  else if (future) acts = `<button class="go" data-act="bring" data-id="${t.id}">▲ TRAZER P/ HOJE</button><button data-act="edit" data-id="${t.id}">✎ EDITAR</button>`;
  else acts = `
      <button class="go" data-act="timer" data-id="${t.id}">${running ? '⏸ PAUSAR' : '▶ INICIAR'}</button>
      <button class="ok" data-act="done" data-id="${t.id}">✔ CONCLUIR</button>
      <button class="warnb" data-act="postpone" data-id="${t.id}">⏭ AMANHÃ</button>
      <button data-act="edit" data-id="${t.id}" aria-label="Editar">✎</button>`;

  return `<article data-task="${t.id}" class="card p-${t.priority} ${done ? 'done' : ''} ${running ? 'running' : ''} ${riskClass(t)}">
    <div class="rank">${t.priority}</div>
    <div>
      <h3>${esc(t.title)}</h3>
      <div class="meta">
        <span>⏱ EST ${fmtMin(t.est)}</span>
        <span data-spent="${t.id}" class="${over ? 'over' : ''}">${fmtClock(el)}</span>
        ${t.from || t.to ? `<span class="tag">⏰ ${t.from || '--:--'}–${t.to || '--:--'}</span>` : ''}
        <span class="tag win" data-win="${t.id}"></span>
        ${t.tplId ? '<span class="tag">↻ RECORRENTE</span>' : ''}
        ${t.postponed ? `<span class="tag warn">ADIADA ×${t.postponed}</span>` : ''}
        ${future ? `<span class="tag">${fmtDay(t.date)}</span>` : ''}
      </div>
      <div class="bar"><i data-bar="${t.id}" class="${over ? 'over-bar' : ''}" style="width:${pct}%"></i></div>
    </div>
    <div class="acts">${acts}</div>
  </article>`;
}

/* Frase calma do assistente, montada a partir do estado do dia */
function voiceText(s) {
  const h = new Date().getHours();
  const greet = h < 5 ? 'Boa noite' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
  const run = state.tasks.find(t => t.startedAt);
  if (!s.total) return `${greet}. Nenhuma missão registrada para hoje. Aguardando instruções.`;
  if (!s.pend) return `${greet}. Todas as ${s.total} missões de hoje foram concluídas. Bom trabalho.`;
  const rl = state.tasks.map(t => ({ t, r: riskState(t) }));
  const exp = rl.filter(x => x.r.kind === 'expired');
  const rsk = rl.filter(x => x.r.kind === 'risk').sort((a, b) => a.r.ms - b.r.ms);
  if (exp.length) return `Atenção. ${exp.length > 1 ? exp.length + ' missões expiraram' : 'A missão "' + exp[0].t.title + '" expirou'}. Conclua agora ou transfira para amanhã.`;
  if (rsk.length) return `Atenção. ${rsk.length > 1 ? rsk.length + ' missões em risco de perda' : 'A missão "' + rsk[0].t.title + '" está em risco de perda'}. A mais urgente termina em ${fmtMin(rsk[0].r.ms / 60000)}.`;
  if (s.free < 0) return `Atenção. A carga pendente (${fmtMin(s.load / 60)}) excede o tempo restante em ${fmtMin(-s.free / 60)}. Recomendo adiar ou reduzir missões.`;
  const base = `${greet}. ${s.pend} ${s.pend > 1 ? 'missões pendentes' : 'missão pendente'}, somando ${fmtMin(s.load / 60)}. Restam ${fmtMin(s.left / 60)} no dia.`;
  return run ? `${base} Em andamento: ${run.title}.` : base;
}

function applyTheme() {
  const t = state.settings.theme === 'bordo' ? 'bordo' : 'sistema';
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = t === 'bordo' ? '#050505' : '#07090c';
  const small = document.querySelector('.brand small');
  if (small) small.textContent = t === 'bordo' ? 'COMPUTADOR DE BORDO' : '[ SISTEMA ]';
}

function viewHoje() {
  const today = dKey();
  const list = state.tasks.filter(t => t.date === today);
  const pend = list.filter(t => t.status === 'pending').sort(cmp);
  const done = list.filter(t => t.status === 'done').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  return `
    <section class="voice"><i class="led"></i><p id="voice"></p></section>
    <section class="panel summary">
      <div class="row">
        <div><label>TEMPO RESTANTE</label><b id="sumLeft">--</b></div>
        <div><label>CARGA PENDENTE</label><b id="sumLoad">--</b></div>
        <div><label id="sumFreeLabel">FOLGA</label><b id="sumFree">--</b></div>
      </div>
      <div class="bar big"><i id="sumBar"></i></div>
      <div class="foot"><span id="sumCount"></span><span id="sumPct"></span></div>
      <p class="alert" id="sumMsg"></p>
    </section>
    <h2 class="sec">MISSÕES ATIVAS<span>${pend.length}</span></h2>
    ${pend.length ? pend.map(taskCard).join('') : `<div class="empty">[ NENHUMA MISSÃO PENDENTE ]<small>Toque em + para registrar uma missão.</small></div>`}
    ${done.length ? `<h2 class="sec">CONCLUÍDAS<span>${done.length}</span></h2>${done.map(taskCard).join('')}` : ''}`;
}

function viewMissoes() {
  const today = dKey();
  const fut = state.tasks.filter(t => t.date > today && t.status === 'pending')
    .sort((a, b) => a.date.localeCompare(b.date) || PRI[a.priority] - PRI[b.priority]);
  const groups = {};
  fut.forEach(t => (groups[t.date] ??= []).push(t));
  const upcoming = Object.keys(groups).map(k => `<div class="day">${fmtDay(k)}</div>${groups[k].map(taskCard).join('')}`).join('');

  const tpls = state.templates.map(tp => `
    <article class="card p-${tp.priority}" style="${tp.active ? '' : 'opacity:.5'}">
      <div class="rank">${tp.priority}</div>
      <div>
        <h3>${esc(tp.title)}</h3>
        <div class="meta"><span>⏱ ${fmtMin(tp.est)}</span><span class="tag">↻ ${daysLabel(tp.days)}</span>${tp.from || tp.to ? `<span class="tag">⏰ ${tp.from || '--:--'}–${tp.to || '--:--'}</span>` : ''}<span>DESDE ${fmtDay(tp.startOn)}</span></div>
      </div>
      <div class="acts">
        <button data-act="toggle-tpl" data-id="${tp.id}">${tp.active ? '⏸ DESATIVAR' : '▶ ATIVAR'}</button>
        <button data-act="edit-tpl" data-id="${tp.id}">✎ EDITAR</button>
      </div>
    </article>`).join('');

  return `
    <h2 class="sec">PRÓXIMOS DIAS<span>${fut.length}</span></h2>
    ${upcoming || `<div class="empty">[ NADA AGENDADO ]<small>Missões adiadas ou criadas para datas futuras aparecem aqui.</small></div>`}
    <h2 class="sec">MISSÕES RECORRENTES<span>${state.templates.length}</span></h2>
    ${tpls || `<div class="empty">[ SEM RECORRÊNCIAS ]<small>Ao criar uma missão, escolha "Repetição" para ela voltar sozinha.</small></div>`}`;
}

function eventCard(e) {
  return `<article class="card ev" data-ev="${e.id}" data-start="${+new Date(e.start)}" data-end="${+new Date(e.end)}" data-state="soon">
    <div class="ev-head"><h3>${esc(e.title)}</h3><span class="ev-label">--</span></div>
    <div class="ev-range">${fmtDT(e.start)} → ${fmtDT(e.end)}</div>
    <div class="ev-time">--</div>
    <div class="bar"><i class="ev-bar"></i></div>
    <div class="acts"><button data-act="edit-ev" data-id="${e.id}">✎ EDITAR</button></div>
  </article>`;
}
function viewEventos() {
  const n = Date.now();
  const rank = e => { const s = +new Date(e.start), en = +new Date(e.end); return n < s ? [1, s] : n < en ? [0, en] : [2, -en]; };
  const list = [...state.events].sort((a, b) => { const A = rank(a), B = rank(b); return A[0] - B[0] || A[1] - B[1]; });
  return `<h2 class="sec">EVENTOS<span>${list.length}</span></h2>` +
    (list.length ? list.map(eventCard).join('') : `<div class="empty">[ NENHUM EVENTO ]<small>Toque em + para criar um evento com contagem regressiva.</small></div>`);
}

function viewHistorico() {
  const H = state.history;
  const c = { done: 0, postponed: 0, missed: 0 };
  let secs = 0;
  H.forEach(h => { c[h.type]++; if (h.type === 'done') secs += h.spent || 0; });

  const days = Array.from({ length: 7 }, (_, i) => addDays(dKey(), i - 6));
  const counts = days.map(k => H.filter(h => h.type === 'done' && h.date === k).length);
  const max = Math.max(1, ...counts);
  const week = days.map((k, i) => `<div><b>${counts[i]}</b><i style="height:${counts[i] / max * 44}px"></i>${DOW[parseKey(k).getDay()]}</div>`).join('');

  const filters = [['all', 'TUDO'], ['done', 'CONCLUÍDAS'], ['postponed', 'ADIADAS'], ['missed', 'PERDIDAS']]
    .map(([f, l]) => `<button data-act="filter" data-f="${f}" class="${histFilter === f ? 'on' : ''}">${l}</button>`).join('');

  const rows = H.filter(h => histFilter === 'all' || h.type === histFilter).sort((a, b) => b.at - a.at);
  const groups = {};
  rows.slice(0, 400).forEach(h => (groups[h.date] ??= []).push(h));
  const keys = Object.keys(groups).sort().reverse();

  const icon = { done: '✔', postponed: '⏭', missed: '✖' };
  const label = { done: 'CONCLUÍDA', postponed: 'ADIADA', missed: 'PERDIDA' };
  const detail = h => {
    if (h.type === 'done') return h.spent ? `REAL ${fmtMin(h.spent / 60)} / EST ${fmtMin(h.est)}` : `EST ${fmtMin(h.est)} · SEM CRONÔMETRO`;
    if (h.type === 'postponed') return `TRANSFERIDA PARA ${fmtDay(h.to)}${h.auto ? ' (AUTOMÁTICO)' : ''}`;
    return 'RECORRENTE NÃO REALIZADA';
  };
  const list = keys.map(k => `
    <div class="day">${k === dKey() ? 'HOJE' : fmtDay(k)}<span>${fmtDay(k)}</span></div>
    ${groups[k].map(h => `<div class="hrow ${h.type}"><span class="ic">${icon[h.type]}</span><div><h4>${esc(h.title)}</h4><small>${label[h.type]} · ${h.priority} · ${detail(h)}</small></div></div>`).join('')}`).join('');

  return `
    <section class="panel">
      <div class="stats">
        <div class="d"><b>${c.done}</b><label>CONCLUÍDAS</label></div>
        <div class="p"><b>${c.postponed}</b><label>ADIADAS</label></div>
        <div class="m"><b>${c.missed}</b><label>PERDIDAS</label></div>
        <div class="t"><b>${fmtMin(secs / 60)}</b><label>TEMPO FOCADO</label></div>
      </div>
      <div class="week">${week}</div>
    </section>
    <div class="filters">${filters}</div>
    ${list || `<div class="empty" style="margin-top:14px">[ SEM REGISTROS ]<small>Conclua, adie ou deixe passar missões para ver o histórico.</small></div>`}`;
}

function renderHud() {
  const lv = level(), cur = state.xp % 100;
  $('#hudRank').textContent = RANKS[Math.min(5, Math.floor((lv - 1) / 3))];
  $('#hudLevel').textContent = lv;
  $('#hudXp').textContent = `${cur}/100 XP`;
  $('#hudXpBar').style.width = cur + '%';
}

function render() {
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('#fab').hidden = tab === 'historico';
  $('#view').innerHTML = { hoje: viewHoje, missoes: viewMissoes, eventos: viewEventos, historico: viewHistorico }[tab]();
  renderHud();
  updateLive();
}

/* ---------- 8. Atualização a cada segundo ---------- */
const setText = (id, v) => { const e = document.getElementById(id); if (e && e.textContent !== v) e.textContent = v; };

function updateLive() {
  const now = new Date();
  setText('hudClock', `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`);
  setText('hudDate', `${DOW[now.getDay()]} ${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`);

  if (tab === 'hoje') {
    const s = dayStats();
    setText('sumLeft', fmtClock(s.left));
    setText('sumLoad', fmtHM(s.load).replace('+', ''));
    setText('sumFreeLabel', s.free >= 0 ? 'FOLGA' : 'SOBRECARGA');
    setText('sumFree', fmtHM(s.free));
    const f = $('#sumFree'); if (f) { f.className = s.free >= 0 ? 'pos' : 'neg'; }
    const pct = s.total ? Math.round(s.done / s.total * 100) : 0;
    const bar = $('#sumBar'); if (bar) bar.style.width = pct + '%';
    setText('voice', voiceText(s));
    setText('sumCount', `${s.done}/${s.total} MISSÕES`);
    setText('sumPct', pct + '%');
    const msg = $('#sumMsg');
    if (msg) {
      if (!s.total) { msg.textContent = ''; msg.className = 'alert'; }
      else if (!s.pend) { msg.textContent = '✓ TODAS AS MISSÕES DO DIA CONCLUÍDAS'; msg.className = 'alert pos'; }
      else if (s.free < 0) { msg.textContent = '⚠ CARGA MAIOR QUE O TEMPO RESTANTE — ADIE OU REDUZA MISSÕES'; msg.className = 'alert neg'; }
      else { msg.textContent = '✓ CARGA VIÁVEL ATÉ O FIM DO DIA'; msg.className = 'alert pos'; }
    }
  }

  $$('[data-spent]').forEach(el => {
    const t = findTask(el.dataset.spent); if (!t) return;
    const e = elapsed(t), est = t.est * 60;
    el.textContent = fmtClock(e);
    el.classList.toggle('over', !!est && e > est);
    const bar = document.querySelector(`[data-bar="${t.id}"]`);
    if (bar) { bar.style.width = (est ? Math.min(100, e / est * 100) : 0) + '%'; bar.classList.toggle('over-bar', !!est && e > est); }
  });

  $$('.ev').forEach(el => {
    const s = +el.dataset.start, e = +el.dataset.end, n = Date.now();
    let st, label, txt, pct = 0;
    if (n < s) { st = 'soon'; label = 'COMEÇA EM'; txt = fmtCd(s - n); }
    else if (n < e) { st = 'live'; label = 'TERMINA EM'; txt = fmtCd(e - n); pct = (n - s) / (e - s) * 100; }
    else { st = 'over'; label = 'ENCERRADO'; txt = '—'; pct = 100; }
    el.dataset.state = st;
    el.querySelector('.ev-label').textContent = label;
    el.querySelector('.ev-time').textContent = txt;
    el.querySelector('.ev-bar').style.width = pct + '%';
  });

  /* missões com horário / risco de perda */
  let sig = '', alert = false;
  const today = dKey();
  for (const t of state.tasks) {
    if (t.status !== 'pending' || t.date !== today) continue;
    const rs = riskState(t);
    sig += t.id + rs.kind + '|';
    if (rs.kind === 'risk' || rs.kind === 'expired') alert = true;
    if (riskPrev[t.id] !== undefined && riskPrev[t.id] !== rs.kind) {
      if (rs.kind === 'risk') toast(`⚠ EM RISCO: ${t.title}`, true);
      else if (rs.kind === 'expired') toast(`✖ EXPIRADA: ${t.title}`, true);
    }
    riskPrev[t.id] = rs.kind;

    const card = document.querySelector(`[data-task="${t.id}"]`);
    if (card) { card.classList.toggle('risk', rs.kind === 'risk'); card.classList.toggle('expired', rs.kind === 'expired'); }
    const w = document.querySelector(`[data-win="${t.id}"]`);
    if (w) {
      let txt = '';
      if (rs.kind === 'waiting') txt = `COMEÇA EM ${fmtCd(rs.ms)}`;
      else if (rs.kind === 'open') txt = t.to ? `PRAZO ${fmtCd(rs.ms)}` : '';
      else if (rs.kind === 'risk') txt = `⚠ PERDE EM ${fmtCd(rs.ms)}`;
      else if (rs.kind === 'expired') txt = '✖ EXPIRADA';
      if (w.textContent !== txt) w.textContent = txt;
      w.classList.toggle('bad', rs.kind === 'risk' || rs.kind === 'expired');
    }
  }
  const v = $('.voice'); if (v) v.classList.toggle('alert', alert);
  if (sig !== lastSig) {
    const first = lastSig === null;
    lastSig = sig;
    if (!first && tab === 'hoje') render();
  }
}

function tick() {
  if (dKey() !== state.lastMaintenance) { maintenance(); render(); }
  else updateLive();
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('bad', bad); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ---------- 7. Formulários e diálogos ---------- */
function repeatFromDays(days) {
  if (days.length === 7) return 'daily';
  if (days.length === 5 && [1, 2, 3, 4, 5].every(d => days.includes(d))) return 'weekdays';
  return 'days';
}
function syncRepeatUI() {
  const rep = $('#f_repeat').value;
  $('#rowDays').hidden = rep !== 'days';
  $('#f_dateLabel').textContent = rep === 'none' ? 'DATA' : 'COMEÇA EM';
}

function openTask(kind = 'task', id = null) {
  editing = { kind, id };
  let o = { title: '', priority: 'B', est: 30, date: dKey(), spent: 0, days: [] };
  if (id) o = (kind === 'task' ? findTask(id) : state.templates.find(x => x.id === id)) || o;
  const isTpl = kind === 'template';

  $('#taskDlgTitle').textContent = id ? (isTpl ? 'EDITAR RECORRENTE' : 'EDITAR MISSÃO') : 'NOVA MISSÃO';
  $('#f_title').value = o.title;
  $('#f_pri').value = o.priority;
  $('#f_est').value = o.est;
  $('#f_from').value = o.from || '';
  $('#f_to').value = o.to || '';
  $('#f_date').value = isTpl ? o.startOn : o.date;
  $('#rowRepeat').hidden = !!id && !isTpl;
  $('#f_repeat').value = isTpl ? repeatFromDays(o.days) : 'none';
  $$('input[name=d]').forEach(c => { c.checked = isTpl && o.days.includes(+c.value); });
  $('#rowSpent').hidden = !(id && !isTpl);
  $('#f_spent').value = Math.round((o.spent || 0) / 60);
  $('#btnDelTask').hidden = !id;
  syncRepeatUI();
  $('#taskDlg').showModal();
}

function openEvent(id = null) {
  editingEv = id;
  const e = id ? state.events.find(x => x.id === id) : null;
  const now = new Date(); now.setMinutes(0, 0, 0);
  $('#evDlgTitle').textContent = id ? 'EDITAR EVENTO' : 'NOVO EVENTO';
  $('#e_title').value = e ? e.title : '';
  $('#e_start').value = e ? e.start : toLocalInput(now.getTime() + 3600e3);
  $('#e_end').value = e ? e.end : toLocalInput(now.getTime() + 7 * 86400e3);
  $('#btnDelEv').hidden = !id;
  $('#evDlg').showModal();
}

$('#f_repeat').addEventListener('change', syncRepeatUI);

$('#taskForm').addEventListener('submit', ev => {
  ev.preventDefault();
  const title = $('#f_title').value.trim();
  if (!title) return;
  const priority = $('#f_pri').value;
  const est = Math.max(0, parseInt($('#f_est').value, 10) || 0);
  const from = $('#f_from').value, to = $('#f_to').value;
  if (from && to && to <= from) { toast('O FIM DEVE SER DEPOIS DO INÍCIO', true); return; }
  const date = $('#f_date').value || dKey();
  const rep = $('#f_repeat').value;

  let days = null;
  if (rep === 'daily') days = [0, 1, 2, 3, 4, 5, 6];
  else if (rep === 'weekdays') days = [1, 2, 3, 4, 5];
  else if (rep === 'days') {
    days = $$('input[name=d]:checked').map(c => +c.value);
    if (!days.length) { toast('ESCOLHA AO MENOS UM DIA', true); return; }
  }

  const { kind, id } = editing;
  if (!id) {
    if (rep === 'none') state.tasks.push(newTask({ title, priority, est, from, to, date }));
    else state.templates.push({ id: uid(), title, priority, est, from, to, days, startOn: date, active: true, lastGen: null });
  } else if (kind === 'task') {
    const t = findTask(id);
    if (t) {
      Object.assign(t, { title, priority, est, from, to, date });
      t.spent = Math.max(0, parseInt($('#f_spent').value, 10) || 0) * 60;
      if (t.startedAt) t.startedAt = Date.now();
    }
  } else {
    const tp = state.templates.find(x => x.id === id);
    if (tp) {
      Object.assign(tp, { title, priority, est, from, to, days, startOn: date });
      state.tasks.filter(t => t.tplId === tp.id && t.status === 'pending' && t.date === dKey())
        .forEach(t => Object.assign(t, { title, priority, est, from, to }));
    }
  }
  maintenance(); render();
  $('#taskDlg').close();
});

$('#btnDelTask').addEventListener('click', () => {
  const { kind, id } = editing;
  if (!confirm('Excluir permanentemente?')) return;
  if (kind === 'task') state.tasks = state.tasks.filter(t => t.id !== id);
  else {
    state.templates = state.templates.filter(x => x.id !== id);
    state.tasks = state.tasks.filter(t => !(t.tplId === id && t.status === 'pending'));
  }
  save(); render(); $('#taskDlg').close();
});

$('#evForm').addEventListener('submit', ev => {
  ev.preventDefault();
  const title = $('#e_title').value.trim();
  const start = $('#e_start').value, end = $('#e_end').value;
  if (!title || !start || !end) return;
  if (+new Date(end) <= +new Date(start)) { toast('O TÉRMINO DEVE SER DEPOIS DO INÍCIO', true); return; }
  if (editingEv) Object.assign(state.events.find(x => x.id === editingEv), { title, start, end });
  else state.events.push({ id: uid(), title, start, end });
  save(); render(); $('#evDlg').close();
});
$('#btnDelEv').addEventListener('click', () => {
  if (!confirm('Excluir este evento?')) return;
  state.events = state.events.filter(x => x.id !== editingEv);
  save(); render(); $('#evDlg').close();
});

/* Ajustes / backup */
function openSettings() {
  $('#s_dayEnd').value = state.settings.dayEnd;
  $('#s_theme').value = state.settings.theme === 'bordo' ? 'bordo' : 'sistema';
  $('#setDlg').showModal();
}
$('#setForm').addEventListener('submit', () => {
  state.settings.dayEnd = $('#s_dayEnd').value || '23:59';
  state.settings.theme = $('#s_theme').value;
  applyTheme(); save(); render();
});
/* ---------- Transferência entre aparelhos ----------
   Código = "M2." + gzip(JSON) em base64 (ou "M1." sem compressão).
   Pode ser colado em qualquer mensagem; ao importar, o app acha o código
   no meio do texto.                                                      */
function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));

function buildPayload() {
  const copy = JSON.parse(JSON.stringify(state));
  // cronômetro rodando vira tempo acumulado, para não "rodar" nos dois aparelhos
  copy.tasks.forEach(t => {
    if (t.startedAt) { t.spent = Math.round((t.spent || 0) + (Date.now() - t.startedAt) / 1000); t.startedAt = null; }
  });
  return { app: 'missoes', v: 1, exportedAt: new Date().toISOString(), data: copy };
}
async function encodeCode() {
  const bytes = new TextEncoder().encode(JSON.stringify(buildPayload()));
  if (typeof CompressionStream !== 'undefined') {
    try {
      const out = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
      return 'M2.' + b64(new Uint8Array(await new Response(out).arrayBuffer())) + '~';
    } catch (e) { /* cai para M1 */ }
  }
  return 'M1.' + b64(bytes) + '~';
}
async function decodeText(text) {
  text = String(text || '').trim();
  // o código termina em "~"; aceita quebras de linha no meio (apps de mensagem)
  const m = text.match(/M[12]\.[A-Za-z0-9+/=\s]*?~/) || text.replace(/\s+/g, '').match(/M[12]\.[A-Za-z0-9+/=]+/);
  let json;
  if (m) {
    const code = m[0].replace(/[\s~]+/g, '');
    const bytes = unb64(code.slice(3));
    if (code.startsWith('M2.')) {
      const out = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      json = new TextDecoder().decode(new Uint8Array(await new Response(out).arrayBuffer()));
    } else json = new TextDecoder().decode(bytes);
  } else json = text;
  const obj = JSON.parse(json);
  const data = obj.data || obj;                       // aceita backups antigos (.json puro)
  if (!Array.isArray(data.tasks) || !Array.isArray(data.history)) throw new Error('formato');
  return data;
}

function mergeData(inc) {
  const sum = { added: 0, updated: 0 };
  const lastGen = {};
  state.templates.forEach(t => { lastGen[t.id] = t.lastGen; });

  for (const key of ['tasks', 'templates', 'events']) {
    const map = new Map(state[key].map(o => [o.id, o]));
    for (const o of (inc[key] || [])) {
      const cur = map.get(o.id);
      if (!cur) { map.set(o.id, o); sum.added++; }
      else if ((o._mod || 0) > (cur._mod || 0)) { map.set(o.id, o); sum.updated++; }
    }
    state[key] = [...map.values()];
  }
  // recorrência: nunca regenerar um dia que já foi gerado em qualquer aparelho
  const incGen = Object.fromEntries((inc.templates || []).map(t => [t.id, t.lastGen]));
  state.templates.forEach(t => {
    const a = lastGen[t.id], b = incGen[t.id];
    t.lastGen = [a, b].filter(Boolean).sort().pop() || null;
  });
  // a mesma recorrente no mesmo dia gerada nos dois aparelhos: fica só uma
  const best = new Map();
  for (const t of state.tasks) {
    if (!t.tplId) continue;
    const k = t.tplId + '|' + t.date, cur = best.get(k);
    if (!cur || (t.status === 'done') > (cur.status === 'done') ||
        ((t.status === 'done') === (cur.status === 'done') && (t._mod || 0) > (cur._mod || 0))) best.set(k, t);
  }
  state.tasks = state.tasks.filter(t => !t.tplId || best.get(t.tplId + '|' + t.date) === t);

  // histórico: soma o que falta (sem duplicar)
  const hk = h => [h.type, h.taskId, h.date, h.to].join('|');
  const seen = new Set(state.history.map(hk));
  for (const h of (inc.history || [])) if (!seen.has(hk(h))) { state.history.push(h); seen.add(hk(h)); }

  // XP volta a ser a soma das missões concluídas
  state.xp = state.history.filter(h => h.type === 'done').reduce((a, h) => a + (XP[h.priority] || 0), 0);
  return sum;
}

async function importText(text, mode) {
  let data;
  try { data = await decodeText(text); }
  catch (e) { toast('CÓDIGO OU ARQUIVO INVÁLIDO', true); return; }

  if (mode === 'replace') {
    if (!confirm('Isso SUBSTITUI todos os dados deste aparelho. Continuar?')) return;
    state = { ...JSON.parse(JSON.stringify(DEFAULT)), ...data, settings: { ...DEFAULT.settings, ...state.settings } };
    applyTheme(); maintenance(); render(); $('#setDlg').close(); toast('DADOS SUBSTITUÍDOS');
  } else {
    const s = mergeData(data);
    maintenance(); render(); $('#setDlg').close();
    toast(`MESCLADO · ${s.added} NOVOS · ${s.updated} ATUALIZADOS`);
  }
  $('#codeBox').value = '';
}

async function shareCode() {
  let code;
  try { code = await encodeCode(); } catch (e) { toast('ERRO AO GERAR CÓDIGO', true); return; }
  $('#codeBox').value = code;
  if (navigator.share) {
    try { await navigator.share({ title: 'Missões', text: code }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  await copyCode(code);
}
async function copyCode(code) {
  code = code || await encodeCode();
  const box = $('#codeBox'); box.value = code;
  let ok = false;
  try { await navigator.clipboard.writeText(code); ok = true; }
  catch (e) {
    try { box.focus(); box.select(); ok = document.execCommand('copy'); } catch (e2) { /* manual */ }
  }
  toast(ok ? 'CÓDIGO COPIADO' : 'COPIE O CÓDIGO DA CAIXA ABAIXO');
}
async function importFromBox() {
  let text = $('#codeBox').value.trim();
  if (!text && navigator.clipboard && navigator.clipboard.readText) {
    try { text = (await navigator.clipboard.readText()).trim(); } catch (e) { /* sem permissão */ }
  }
  if (!text) { toast('COLE O CÓDIGO NA CAIXA', true); return; }
  importText(text, $('#importMode').value);
}
async function exportFile() {
  const blob = new Blob([JSON.stringify(buildPayload(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `missoes-backup-${dKey()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
$('#importFile').addEventListener('change', e => {
  const file = e.target.files[0]; if (!file) return;
  const r = new FileReader();
  r.onload = () => importText(r.result, $('#importMode').value);
  r.readAsText(file); e.target.value = '';
});

/* ---------- Eventos de clique (delegação) ---------- */
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = b.dataset.id;
  switch (b.dataset.act) {
    case 'tab': tab = b.dataset.tab; render(); window.scrollTo(0, 0); break;
    case 'new': tab === 'eventos' ? openEvent() : openTask(); break;
    case 'timer': toggleTimer(id); break;
    case 'done': complete(id); break;
    case 'reopen': reopen(id); break;
    case 'postpone': postponeTask(id); break;
    case 'bring': bringToday(id); break;
    case 'edit': openTask('task', id); break;
    case 'edit-tpl': openTask('template', id); break;
    case 'toggle-tpl': toggleTemplate(id); break;
    case 'edit-ev': openEvent(id); break;
    case 'filter': histFilter = b.dataset.f; render(); break;
    case 'settings': openSettings(); break;
    case 'export': exportFile(); break;
    case 'import': $('#importFile').click(); break;
    case 'share': shareCode(); break;
    case 'copycode': copyCode(); break;
    case 'importcode': importFromBox(); break;
    case 'reset':
      if (confirm('Apagar TODOS os dados deste aparelho?') && confirm('Tem certeza? Não dá para desfazer.')) {
        localStorage.removeItem(KEY); state = load(); maintenance(); render(); $('#setDlg').close();
      }
      break;
    case 'close': b.closest('dialog').close(); break;
  }
});

/* ---------- PWA: registra o service worker (só em HTTPS ou localhost) ---------- */
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW não registrado', err)));
}

/* ---------- Início ---------- */
document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); } });
applyTheme();
maintenance();
render();
setInterval(tick, 1000);
