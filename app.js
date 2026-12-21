'use strict';
/* LiftLog - personal workout planner & tracker. All data stays on this device (IndexedDB). */

// ---------- helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, d = 1) => (n == null || n === '' || isNaN(n)) ? '–' : String(+(+n).toFixed(d));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = v => { if (v === '' || v == null) return null; const n = parseFloat(String(v).replace(',', '.')); return isNaN(n) ? null : n; };
const ds = d => { d = new Date(d); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const parseDs = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => ds(Date.now());
const addDays = (s, n) => { const d = parseDs(s); d.setDate(d.getDate() + n); return ds(d); };
const mondayOf = s => { const d = parseDs(s); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return ds(d); };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const shortDate = t => { const d = new Date(typeof t === 'string' ? parseDs(t) : t); return d.getDate() + ' ' + MON[d.getMonth()]; };
const prettyDate = s => { if (s === today()) return 'Today'; if (s === addDays(today(), -1)) return 'Yesterday'; const d = parseDs(s); return DOW[d.getDay()] + ', ' + shortDate(s); };
const mmss = sec => { sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); };
const e1rm = (w, r) => (!w || !r) ? 0 : r === 1 ? w : w * (1 + Math.min(r, 15) / 30);
const roundTo = (x, inc) => inc ? +(Math.round(x / inc) * inc).toFixed(2) : x;
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// ---------- storage ----------
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('liftlog', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('photos', { keyPath: 'id' }); };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  run(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode); const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req ? req.result : undefined); t.onerror = () => rej(t.error);
    });
  },
  get: k => DB.run('kv', 'readonly', s => s.get(k)),
  put: (k, v) => DB.run('kv', 'readwrite', s => s.put(v, k)),
  photos: () => DB.run('photos', 'readonly', s => s.getAll()),
  putPhoto: p => DB.run('photos', 'readwrite', s => s.put(p)),
  delPhoto: id => DB.run('photos', 'readwrite', s => s.delete(id)),
  clearPhotos: () => DB.run('photos', 'readwrite', s => s.clear()),
};

function defaultState() {
  return {
    v: 1,
    settings: {
      startDate: today(), totalWeeks: 16, shinCleared: false, nextDay: 0, sound: true,
      targets: { kcal: 2400, p: 145, c: 295, f: 70, water: 3.5, steps: 8000, sleep: 8 },
    },
    workouts: [], active: null, daily: {}, weekly: {}, customEx: {},
    foods: DEFAULT_FOODS.map(f => ({ ...f })),
  };
}

let S, PHOTOS = [], saveT;
const ui = { tab: 'today', previewDay: null, logDate: today(), progEx: null, photoAngle: 'front', restEnd: 0, restTotal: 0, restDone: true };
function save() { clearTimeout(saveT); saveT = setTimeout(() => DB.put('state', S).catch(e => toast('Save failed: ' + e.message)), 200); }
function saveNow() { clearTimeout(saveT); return DB.put('state', S); }

// ---------- exercises ----------
const getEx = k => EXERCISES[k] || S.customEx[k] || { name: k, group: 'Other', type: 'iso', inc: 2.5, rest: 90, shin: 'safe', alts: [] };
const allowed = k => S.settings.shinCleared || getEx(k).shin !== 'avoid';
let HEVY_MAP = null;
function hevyMap() {
  if (HEVY_MAP) return HEVY_MAP;
  HEVY_MAP = {};
  for (const [k, e] of Object.entries(EXERCISES)) { HEVY_MAP[norm(e.name)] = k; (e.hevy || []).forEach(h => HEVY_MAP[norm(h)] = k); }
  return HEVY_MAP;
}
const shinBadge = k => { const s = getEx(k).shin; return s === 'caution' ? '<span class="badge warn" title="Standing / some shin load">⚠︎ shin: careful</span>' : s === 'avoid' ? '<span class="badge bad">shin: after clearance</span>' : ''; };

// ---------- program logic ----------
function weekNo(at = today()) { return Math.max(1, Math.floor((parseDs(at) - parseDs(S.settings.startDate)) / 864e5 / 7) + 1); }
const isDeload = wk => wk % 6 === 0; // weeks 6 and 12

function sessionsFor(key, { excludeId, skipDeload } = {}) {
  const out = [];
  for (let i = S.workouts.length - 1; i >= 0; i--) {
    const w = S.workouts[i];
    if (w.id === excludeId || (skipDeload && w.deload)) continue;
    for (const e of w.ex) if (e.key === key) { const sets = e.sets.filter(s => !s.wu); if (sets.length) out.push({ w, sets }); }
  }
  return out;
}

function suggest(key, target) {
  const ex = getEx(key);
  const hist = sessionsFor(key, { skipDeload: true, excludeId: S.active?.id });
  const [lo, hi] = target.reps;
  if (!hist.length) return { w: null, r: lo, why: ex.type === 'cardio' ? `Aim for ${lo}${lo !== hi ? '-' + hi : ''} sec of work` : `New exercise: pick a weight you can lift ${lo}-${hi} times with 1-2 reps left` };
  const last = hist[0].sets;
  const top = Math.max(...last.map(s => s.w || 0));
  const atTop = last.filter(s => (s.w || 0) === top);
  const bestR = Math.max(...atTop.map(s => s.r || 0));
  const minR = Math.min(...atTop.map(s => s.r || 0));
  const lastStr = atTop.map(s => s.r).join(', ');
  if (ex.type === 'cardio') return { w: top || null, r: Math.min(hi, bestR + (hi > lo ? 30 : 0)) || lo, why: 'Match or beat last time' };
  if (!ex.inc) return { w: top || null, r: Math.min(hi, bestR + 1), why: bestR >= hi ? `Hit ${hi} reps - add weight (hold a dumbbell) or slow the reps down` : `Bodyweight: beat ${bestR} reps` };
  if (atTop.length >= target.sets && minR >= hi) return { w: roundTo(top + ex.inc, ex.inc), r: lo, up: true, why: `Got ${hi}+ reps on every set last time → +${ex.inc} kg` };
  const missed = s => { const t = Math.max(...s.map(x => x.w || 0)); return t === top && s.some(x => (x.w || 0) === t && (x.r || 0) < lo); };
  if (hist.length >= 2 && missed(hist[0].sets) && missed(hist[1].sets)) return { w: roundTo(top * 0.9, ex.inc), r: hi - 2, down: true, why: `Below ${lo} reps two sessions in a row → drop ~10% and build back up` };
  return { w: top, r: Math.min(hi, Math.max(lo, minR + 1)), why: `Same weight. Last time: ${lastStr} reps - add a rep where you can` };
}

function planItems(di) {
  const day = PROGRAM[di], dl = isDeload(weekNo());
  return day.items.filter(it => !it.onlyCleared || S.settings.shinCleared).map(it => {
    const key = (S.settings.shinCleared && it.cleared) ? it.cleared : it.ex;
    const sets = dl ? Math.max(1, Math.round(it.sets * 0.6)) : it.sets;
    const target = { sets, reps: it.reps };
    return { key, target, sug: suggest(key, target) };
  });
}

function newWorkout(di) {
  const items = di == null ? [] : planItems(di);
  S.active = {
    id: uid(), day: di, title: di == null ? 'Custom workout' : `Day ${PROGRAM[di].id} · ${PROGRAM[di].title}`,
    start: Date.now(), deload: di != null && isDeload(weekNo()),
    ex: items.map(it => makeEntry(it.key, it.target, it.sug)),
  };
  save(); wakeLock(); ui.previewDay = null; go('today');
}
function makeEntry(key, target, sug) {
  sug = sug || suggest(key, target);
  return { key, target, sug, note: '', sets: Array.from({ length: target.sets }, () => ({ w: sug.w, r: null, done: false })) };
}

function findPRs(w) {
  const prs = [];
  for (const e of w.ex) {
    const ex = getEx(e.key); if (ex.type === 'cardio') continue;
    const prev = sessionsFor(e.key, { excludeId: w.id }).flatMap(s => s.sets);
    if (!prev.length) continue;
    const ws = e.sets.filter(s => !s.wu);
    const best = Math.max(...ws.map(s => e1rm(s.w, s.r))), pBest = Math.max(...prev.map(s => e1rm(s.w, s.r)));
    const heavy = Math.max(...ws.map(s => s.w || 0)), pHeavy = Math.max(...prev.map(s => s.w || 0));
    if (heavy > pHeavy && heavy > 0) prs.push(`${ex.name}: heaviest ever ${fmt(heavy)} kg`);
    else if (best > pBest + 0.1 && best > 0) prs.push(`${ex.name}: best set ever (est. 1RM ${fmt(best)} kg)`);
  }
  return prs;
}

// ---------- rendering ----------
function render(keep) {
  const y = window.scrollY;
  $('#main').innerHTML = (VIEWS[ui.tab] || VIEWS.today)();
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.tab === ui.tab));
  if (keep) window.scrollTo(0, y);
  tick();
}
function go(tab) { ui.tab = tab; render(); window.scrollTo(0, 0); }

const VIEWS = {
  today() {
    if (S.active) return viewWorkout();
    const wk = weekNo(), dl = isDeload(wk), di = ui.previewDay ?? S.settings.nextDay, day = PROGRAM[di];
    const items = planItems(di);
    const mon = mondayOf(today());
    const doneWk = S.workouts.filter(w => ds(w.start) >= mon).length;
    const e = S.daily[today()] || {}, tot = foodTotals(e.foods), t = S.settings.targets;
    return `
    <header class="top"><div><div class="eyebrow">Week ${wk} of ${S.settings.totalWeeks}${wk > S.settings.totalWeeks ? ' (bonus)' : ''}</div><h1>${prettyDate(today())}</h1></div>
      ${dl ? '<span class="badge info">Deload week</span>' : ''}</header>
    ${!S.settings.shinCleared ? `<div class="note">🦴 <b>Shin mode on.</b> No running, jumping, squats or calf raises. Leg day uses seated and supported machines. Switch it off in Settings once a doctor clears you.</div>` : ''}
    ${dl ? `<div class="note">Deload week: about 60% of the usual sets at the same weights, stopping 3-4 reps short of failure. Your body recovers and comes back stronger.</div>` : ''}
    <div class="seg">${PROGRAM.map((d, i) => `<button class="${i === di ? 'on' : ''}" data-act="preview" data-i="${i}">${d.id}${i === S.settings.nextDay ? '<i class="dot"></i>' : ''}</button>`).join('')}</div>
    <section class="card">
      <div class="eyebrow">${di === S.settings.nextDay ? 'Up next' : 'Preview'} · Day ${day.id}</div>
      <h2>${esc(day.title)}</h2><p class="muted">${esc(day.focus)}</p>
      <ol class="plan">${items.map(it => { const ex = getEx(it.key); return `<li><div><b>${esc(ex.name)}</b> ${shinBadge(it.key)}<div class="muted small">${it.target.sets} × ${it.target.reps[0]}${it.target.reps[1] !== it.target.reps[0] ? '-' + it.target.reps[1] : ''} ${ex.type === 'cardio' ? 'sec' : 'reps'}${it.sug.w != null ? ` · <span class="${it.sug.up ? 'up' : ''}">${fmt(it.sug.w)} kg${it.sug.up ? ' ↑' : ''}</span>` : ''}</div></div></li>`; }).join('')}</ol>
      <button class="btn primary block" data-act="start" data-i="${di}">Start Day ${day.id}</button>
    </section>
    <button class="btn ghost block" data-act="start" data-i="">Start an empty workout</button>
    <section class="card">
      <div class="row between"><h3>This week</h3><span class="muted">${doneWk} / 4 workouts</span></div>
      <div class="dots">${[0, 1, 2, 3].map(i => `<i class="${i < doneWk ? 'on' : ''}"></i>`).join('')}</div>
      ${meter('Protein', tot.p, t.p, 'g', 'p')}${meter('Calories', tot.kcal, t.kcal, 'kcal', 'kcal')}
      <button class="btn ghost block" data-act="tab" data-tab="log">Log food and body stats →</button>
    </section>`;
  },
  log: viewLog, progress: viewProgress, history: viewHistory, settings: viewSettings,
};

function viewWorkout() {
  const w = S.active;
  return `
  <header class="top sticky"><div><div class="eyebrow" data-elapsed>0:00</div><h1 class="h-sm">${esc(w.title)}</h1></div>
    <button class="btn primary" data-act="finish">Finish</button></header>
  ${w.deload ? '<div class="note">Deload session: same weights, fewer sets, easy effort.</div>' : ''}
  ${w.ex.map((e, i) => exCard(e, i)).join('')}
  <button class="btn ghost block" data-act="pickEx" data-mode="add">+ Add exercise</button>
  <button class="btn danger-ghost block" data-act="discard">Discard workout</button>`;
}

function exCard(e, i) {
  const ex = getEx(e.key), w = S.active;
  const prev = sessionsFor(e.key, { excludeId: w.id })[0];
  const cardio = ex.type === 'cardio';
  let k = 0;
  const rows = e.sets.map((s, j) => {
    const p = s.wu ? null : prev?.sets[k]; const label = s.wu ? 'W' : ++k;
    const rp = s.wu ? '' : (e.sug?.r ?? e.target.reps[0]);
    return `<div class="set ${s.done ? 'done' : ''} ${s.wu ? 'wu' : ''}">
      <button class="sn" data-act="settype" data-i="${i}" data-j="${j}" aria-label="Set type">${label}</button>
      <span class="prev">${p ? fmt(p.w) + '×' + p.r : '–'}</span>
      <input class="num" inputmode="decimal" data-bind="w" data-i="${i}" data-j="${j}" value="${s.w ?? ''}" placeholder="${e.sug?.w ?? (cardio ? '–' : 'kg')}" aria-label="Weight">
      <input class="num" inputmode="numeric" data-bind="r" data-i="${i}" data-j="${j}" value="${s.r ?? ''}" placeholder="${rp}" aria-label="Reps">
      <button class="chk" data-act="check" data-i="${i}" data-j="${j}" aria-label="Complete set">✓</button></div>`;
  }).join('');
  const isFirstCompound = ex.type === 'compound' && w.ex.findIndex(x => getEx(x.key).type === 'compound') === i;
  const wuHint = isFirstCompound && e.sug?.w ? `<div class="muted small">Warm-up: ${fmt(roundTo(e.sug.w * 0.5, ex.inc || 1))}×8 → ${fmt(roundTo(e.sug.w * 0.7, ex.inc || 1))}×5 → ${fmt(roundTo(e.sug.w * 0.85, ex.inc || 1))}×2 (tap a set number to mark it W)</div>` : '';
  return `<section class="card ex">
    <div class="row between"><button class="exname" data-act="info" data-key="${esc(e.key)}">${esc(ex.name)}</button>
      <div class="row gap"><button class="icon" data-act="pickEx" data-mode="swap" data-i="${i}" aria-label="Swap exercise">⇄</button><button class="icon" data-act="rmEx" data-i="${i}" aria-label="Remove exercise">✕</button></div></div>
    <div class="muted small">${e.target.sets} × ${e.target.reps[0]}${e.target.reps[1] !== e.target.reps[0] ? '-' + e.target.reps[1] : ''} · rest ${mmss(ex.rest)} ${shinBadge(e.key)}</div>
    ${e.sug?.why ? `<div class="sug ${e.sug.up ? 'up' : e.sug.down ? 'down' : ''}">${e.sug.w != null ? `<b>${fmt(e.sug.w)} kg × ${e.sug.r}</b> · ` : ''}${esc(e.sug.why)}</div>` : ''}
    ${wuHint}
    <div class="set head"><span>Set</span><span>Last</span><span>${cardio ? 'Level' : 'kg'}</span><span>${cardio ? 'Sec' : 'Reps'}</span><span></span></div>
    ${rows}
    <div class="row gap"><button class="btn sm ghost" data-act="addSet" data-i="${i}">+ Set</button><button class="btn sm ghost" data-act="delSet" data-i="${i}">− Set</button>
      <input class="note-in" data-bind="note" data-i="${i}" value="${esc(e.note)}" placeholder="Note"></div>
  </section>`;
}

function meter(label, v, target, unit, kind) {
  v = v || 0; const pct = target ? Math.min(100, v / target * 100) : 0;
  const state = kind === 'kcal' ? (v > target * 1.1 ? 'over' : '') : (v >= target ? 'hit' : '');
  return `<div class="meter ${state}"><div class="row between"><span>${label}</span><span><b>${fmt(v, 0)}</b> / ${fmt(target, 0)} ${unit}${state === 'hit' ? ' ✓' : state === 'over' ? ' (over)' : ''}</span></div><div class="bar"><i style="width:${pct}%"></i></div></div>`;
}
const foodTotals = foods => (foods || []).reduce((a, f) => ({ kcal: a.kcal + (+f.kcal || 0), p: a.p + (+f.p || 0), c: a.c + (+f.c || 0), f: a.f + (+f.f || 0) }), { kcal: 0, p: 0, c: 0, f: 0 });
const dayW = d => (S.daily[d] ||= { foods: [], water: 0 });

// ---------- daily log ----------
function viewLog() {
  const d = ui.logDate, e = S.daily[d] || {}, t = S.settings.targets, tot = foodTotals(e.foods);
  const wos = S.workouts.filter(w => ds(w.start) === d);
  const mon = mondayOf(d), wkly = S.weekly[mon] || {};
  const wkStats = weekStats(mon);
  const lastPhoto = PHOTOS.reduce((m, p) => p.date > m ? p.date : m, '');
  const due = !lastPhoto || (parseDs(today()) - parseDs(lastPhoto)) / 864e5 >= 14;
  return `
  <header class="top"><button class="icon lg" data-act="logDay" data-v="-1" aria-label="Previous day">‹</button><h1 class="center">${prettyDate(d)}</h1>
    <button class="icon lg" data-act="logDay" data-v="1" ${d >= today() ? 'disabled' : ''} aria-label="Next day">›</button></header>
  <section class="card">
    <h3>Nutrition</h3>
    ${meter('Calories', tot.kcal, t.kcal, 'kcal', 'kcal')}${meter('Protein', tot.p, t.p, 'g', 'p')}${meter('Carbs', tot.c, t.c, 'g', 'c')}${meter('Fat', tot.f, t.f, 'g', 'f')}
    <div class="eyebrow mt">Tap to add</div>
    <div class="chips">${S.foods.map((f, i) => `<button class="chip" data-act="addFood" data-i="${i}">${esc(f.name)} <small>${fmt(f.kcal, 0)} kcal · ${fmt(f.p, 0)}p</small></button>`).join('')}
      <button class="chip accent" data-act="customFood">+ Custom</button></div>
    ${(e.foods || []).length ? `<ul class="eaten">${e.foods.map((f, i) => `<li><span>${esc(f.name)}</span><span class="muted small">${fmt(f.kcal, 0)} kcal · ${fmt(f.p, 0)}p ${fmt(f.c, 0)}c ${fmt(f.f, 0)}f</span><button class="icon" data-act="rmFood" data-i="${i}" aria-label="Remove">✕</button></li>`).join('')}</ul>` : '<p class="muted small">Nothing logged yet.</p>'}
  </section>
  <section class="card">
    <h3>Water</h3>
    <div class="row between"><span class="big">${fmt(e.water || 0, 2)} <small>/ ${t.water} L</small></span>
      <div class="row gap"><button class="btn sm ghost" data-act="water" data-v="-0.25">−</button><button class="btn sm" data-act="water" data-v="0.25">+250 ml</button><button class="btn sm" data-act="water" data-v="0.5">+500 ml</button></div></div>
    <div class="bar"><i style="width:${Math.min(100, (e.water || 0) / t.water * 100)}%"></i></div>
  </section>
  <section class="card">
    <h3>Body and recovery</h3>
    <div class="grid3">
      <label>Bodyweight<input class="num" inputmode="decimal" data-day="bw" value="${e.bw ?? ''}" placeholder="kg"></label>
      <label>Steps<input class="num" inputmode="numeric" data-day="steps" value="${e.steps ?? ''}" placeholder="${t.steps}"></label>
      <label>Sleep (h)<input class="num" inputmode="decimal" data-day="sleep" value="${e.sleep ?? ''}" placeholder="${t.sleep}"></label>
    </div>
    <div class="row between mt"><span>Workout</span><span>${wos.length ? '✓ ' + wos.map(w => esc(w.title)).join(', ') : '<span class="muted">Not logged</span>'}</span></div>
  </section>
  <section class="card">
    <h3>Week of ${shortDate(mon)}</h3>
    <div class="grid3">
      <label>Waist (cm)<input class="num" inputmode="decimal" data-week="waist" data-mon="${mon}" value="${wkly.waist ?? ''}" placeholder="at navel"></label>
      <div class="stat"><span class="muted small">Avg weight</span><b>${wkStats.bw != null ? fmt(wkStats.bw) + ' kg' : '–'}</b></div>
      <div class="stat"><span class="muted small">Workouts</span><b>${wkStats.workouts} / 4</b></div>
    </div>
    <p class="muted small">Measure your waist each week, in the morning, relaxed, at the navel. Weigh yourself daily and judge progress by the weekly average.</p>
  </section>
  <section class="card">
    <div class="row between"><h3>Progress photos</h3><span class="badge ${due ? 'warn' : 'ok'}">${due ? 'Due' : 'Next ' + shortDate(addDays(lastPhoto, 14))}</span></div>
    <p class="muted small">Every 2 weeks: same spot, same lighting, morning. They stay on this phone only.</p>
    <div class="row gap">${['front', 'side', 'back'].map(a => `<label class="btn sm ghost file">${a[0].toUpperCase() + a.slice(1)}<input type="file" accept="image/*" data-photo="${a}" hidden></label>`).join('')}</div>
  </section>`;
}

function weekStats(mon) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  const bws = days.map(d => S.daily[d]?.bw).filter(v => v != null);
  const prot = days.map(d => S.daily[d]?.foods?.length ? foodTotals(S.daily[d].foods) : null).filter(Boolean);
  const end = addDays(mon, 7);
  return {
    bw: bws.length ? bws.reduce((a, b) => a + b, 0) / bws.length : null,
    workouts: S.workouts.filter(w => { const d = ds(w.start); return d >= mon && d < end; }).length,
    p: prot.length ? prot.reduce((a, b) => a + b.p, 0) / prot.length : null,
    kcal: prot.length ? prot.reduce((a, b) => a + b.kcal, 0) / prot.length : null,
    volume: S.workouts.filter(w => { const d = ds(w.start); return d >= mon && d < end; }).reduce((a, w) => a + vol(w), 0),
    waist: S.weekly[mon]?.waist ?? null,
  };
}
const vol = w => w.ex.reduce((a, e) => getEx(e.key).type === 'cardio' ? a : a + e.sets.filter(s => !s.wu).reduce((b, s) => b + (s.w || 0) * (s.r || 0), 0), 0);

// ---------- progress ----------
function viewProgress() {
  const weeks = []; let m = mondayOf(today());
  for (let i = 0; i < 8; i++) { weeks.push(m); m = addDays(m, -7); }
  const bwPts = Object.entries(S.daily).filter(([d, e]) => e.bw != null && d >= addDays(today(), -180)).map(([d, e]) => ({ x: +parseDs(d), y: e.bw, label: shortDate(d) })).sort((a, b) => a.x - b.x);
  const waistPts = Object.entries(S.weekly).filter(([, e]) => e.waist != null).map(([d, e]) => ({ x: +parseDs(d), y: e.waist, label: 'Wk of ' + shortDate(d) })).sort((a, b) => a.x - b.x);
  // exercises with history, most recent first
  const seen = []; for (let i = S.workouts.length - 1; i >= 0; i--) for (const e of S.workouts[i].ex) if (!seen.includes(e.key) && getEx(e.key).type !== 'cardio') seen.push(e.key);
  if (!ui.progEx || !seen.includes(ui.progEx)) ui.progEx = seen[0] || null;
  let exHtml = '<p class="muted">Finish a workout or import your Hevy history to see strength progress here.</p>';
  if (ui.progEx) {
    const sess = sessionsFor(ui.progEx).reverse();
    const pts = sess.map(s => { const b = s.sets.reduce((a, x) => e1rm(x.w, x.r) > e1rm(a.w, a.r) ? x : a, s.sets[0]); return { x: s.w.start, y: +e1rm(b.w, b.r).toFixed(1), label: `${shortDate(s.w.start)} · best ${fmt(b.w)}×${b.r}` }; });
    const all = sess.flatMap(s => s.sets);
    const heavy = all.reduce((a, x) => (x.w || 0) > (a.w || 0) ? x : a, all[0] || {});
    exHtml = `${lineChart('ex', pts, 'kg', 'Estimated 1-rep max')}
      <div class="grid3 mt"><div class="stat"><span class="muted small">Best est. 1RM</span><b>${fmt(Math.max(...pts.map(p => p.y)))} kg</b></div>
      <div class="stat"><span class="muted small">Heaviest</span><b>${fmt(heavy.w)} kg × ${heavy.r ?? '–'}</b></div>
      <div class="stat"><span class="muted small">Sessions</span><b>${sess.length}</b></div></div>`;
  }
  const angle = ui.photoAngle, ph = PHOTOS.filter(p => p.angle === angle).sort((a, b) => a.date < b.date ? -1 : 1);
  return `
  <header class="top"><h1>Progress</h1></header>
  <section class="card"><h3>Weekly check-in</h3>
    <div class="tablewrap"><table class="tbl"><thead><tr><th>Week</th><th>Avg kg</th><th>Waist</th><th>Workouts</th><th>Protein</th><th>kcal</th></tr></thead><tbody>
    ${weeks.map(w => { const s = weekStats(w); return `<tr><td>${shortDate(w)}</td><td>${s.bw != null ? fmt(s.bw) : '–'}</td><td>${s.waist != null ? fmt(s.waist) : '–'}</td><td>${s.workouts}/4</td><td>${s.p != null ? fmt(s.p, 0) : '–'}</td><td>${s.kcal != null ? fmt(s.kcal, 0) : '–'}</td></tr>`; }).join('')}
    </tbody></table></div>
    <p class="muted small">Recomp check: if your weight holds steady while your waist goes down and your lifts go up, it's working. If your waist hasn't moved in 3 weeks, eat about 150 kcal less.</p></section>
  <section class="card"><h3>Bodyweight</h3>${lineChart('bw', bwPts, 'kg', 'Bodyweight')}</section>
  <section class="card"><h3>Waist</h3>${lineChart('waist', waistPts, 'cm', 'Waist')}</section>
  <section class="card"><h3>Strength</h3>
    ${seen.length ? `<select id="progEx" class="select">${seen.map(k => `<option value="${esc(k)}" ${k === ui.progEx ? 'selected' : ''}>${esc(getEx(k).name)}</option>`).join('')}</select>` : ''}
    ${exHtml}</section>
  <section class="card"><h3>Photos</h3>
    <div class="seg small">${['front', 'side', 'back'].map(a => `<button class="${a === angle ? 'on' : ''}" data-act="photoAngle" data-v="${a}">${a}</button>`).join('')}</div>
    ${ph.length >= 2 ? `<div class="compare"><figure><img src="${ph[0].data}" alt="First ${angle} photo"><figcaption>${shortDate(ph[0].date)}</figcaption></figure><figure><img src="${ph[ph.length - 1].data}" alt="Latest ${angle} photo"><figcaption>${shortDate(ph[ph.length - 1].date)}</figcaption></figure></div>` : ''}
    <div class="thumbs">${ph.slice().reverse().map(p => `<figure><img src="${p.data}" alt="${angle} ${p.date}" data-act="photo" data-id="${p.id}"><figcaption>${shortDate(p.date)}</figcaption></figure>`).join('') || '<p class="muted small">No photos yet. Add them from the Log tab.</p>'}</div></section>`;
}

// ---- SVG line chart (one series, crosshair tooltip, table view) ----
const CHARTS = {};
function lineChart(id, pts, unit, name) {
  const table = pts.length ? `<details class="tv"><summary>Show table</summary><table class="tbl"><tbody>${pts.slice().reverse().map(p => `<tr><td>${esc(p.label)}</td><td>${fmt(p.y)} ${unit}</td></tr>`).join('')}</tbody></table></details>` : '';
  if (pts.length < 2) return `<p class="muted small">${pts.length ? `${fmt(pts[0].y)} ${unit} on ${esc(pts[0].label)}. ` : ''}The chart appears once there are 2 or more entries.</p>` + table;
  const W = 340, H = 170, L = 38, R = 10, T = 12, B = 24;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  let y0 = Math.min(...ys), y1 = Math.max(...ys); const pad = Math.max((y1 - y0) * 0.15, 0.5); y0 -= pad; y1 += pad;
  const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
  const sx = x => L + (x - x0) / (x1 - x0 || 1) * (W - L - R), sy = y => T + (1 - (y - y0) / (y1 - y0)) * (H - T - B);
  const ticks = [0, 1, 2, 3].map(i => y0 + (y1 - y0) * i / 3);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + sx(p.x).toFixed(1) + ' ' + sy(p.y).toFixed(1)).join(' ');
  CHARTS[id] = { pts, sx, sy, W, unit };
  return `<div class="chart" data-chart="${id}" role="img" aria-label="${esc(name)} chart, ${pts.length} points, latest ${fmt(pts.at(-1).y)} ${unit}">
    <svg viewBox="0 0 ${W} ${H}">
      ${ticks.map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${sy(v)}" y2="${sy(v)}"/><text class="ax" x="${L - 6}" y="${sy(v) + 3.5}" text-anchor="end">${fmt(v)}</text>`).join('')}
      <text class="ax" x="${L}" y="${H - 6}">${esc(shortDate(x0))}</text><text class="ax" x="${W - R}" y="${H - 6}" text-anchor="end">${esc(shortDate(x1))}</text>
      <path class="ln" d="${d}"/>
      ${pts.length <= 40 ? pts.map(p => `<circle class="pt" cx="${sx(p.x)}" cy="${sy(p.y)}" r="4"/>`).join('') : ''}
      <line class="xh" y1="${T}" y2="${H - B}" x1="-10" x2="-10"/><circle class="hd" r="5" cx="-10" cy="-10"/>
      <rect class="hit" x="0" y="0" width="${W}" height="${H}" fill="transparent"/>
    </svg><div class="tip" hidden></div></div>${table}`;
}
function chartHover(ev) {
  const box = ev.target.closest('.chart'); if (!box) return;
  const c = CHARTS[box.dataset.chart]; if (!c) return;
  const svg = box.querySelector('svg'), r = svg.getBoundingClientRect();
  const vx = (ev.clientX - r.left) / r.width * c.W;
  let best = c.pts[0]; for (const p of c.pts) if (Math.abs(c.sx(p.x) - vx) < Math.abs(c.sx(best.x) - vx)) best = p;
  const X = c.sx(best.x), Y = c.sy(best.y);
  const xh = svg.querySelector('.xh'); xh.setAttribute('x1', X); xh.setAttribute('x2', X);
  const hd = svg.querySelector('.hd'); hd.setAttribute('cx', X); hd.setAttribute('cy', Y);
  box.classList.add('on'); const tip = box.querySelector('.tip'); tip.hidden = false;
  tip.innerHTML = `<b>${fmt(best.y)} ${c.unit}</b><span>${esc(best.label)}</span>`;
  const px = X / c.W * r.width; tip.style.left = Math.min(Math.max(px, 60), r.width - 60) + 'px';
}
function chartLeave(ev) {
  const box = ev.target.closest?.('.chart'); if (!box) return;
  box.classList.remove('on'); box.querySelector('.tip').hidden = true;
  const xh = box.querySelector('.xh'); xh.setAttribute('x1', -10); xh.setAttribute('x2', -10);
  box.querySelector('.hd').setAttribute('cx', -10);
}

// ---------- history ----------
function viewHistory() {
  const ws = S.workouts.slice().reverse();
  return `<header class="top"><h1>History</h1><span class="muted">${ws.length} workouts</span></header>
  ${ws.length ? ws.slice(0, 200).map(w => `<button class="card hist" data-act="workout" data-id="${w.id}">
    <div class="row between"><b>${esc(w.title)}</b><span class="muted small">${prettyDate(ds(w.start))}</span></div>
    <div class="muted small">${w.end ? mmss((w.end - w.start) / 1000) + ' · ' : ''}${w.ex.length} exercises · ${w.ex.reduce((a, e) => a + e.sets.filter(s => !s.wu).length, 0)} sets · ${fmt(vol(w) / 1000)} t volume${w.src === 'hevy' ? ' · Hevy' : ''}</div>
    <div class="small">${w.ex.slice(0, 4).map(e => esc(getEx(e.key).name)).join(' · ')}${w.ex.length > 4 ? ' …' : ''}</div></button>`).join('')
    : '<section class="card"><p class="muted">No workouts yet. Start one from the Today tab, or import your Hevy CSV in Settings.</p></section>'}`;
}
function workoutDetail(id) {
  const w = S.workouts.find(x => x.id === id); if (!w) return;
  sheet(`<h2>${esc(w.title)}</h2><p class="muted">${prettyDate(ds(w.start))} · ${new Date(w.start).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${w.end ? ' · ' + mmss((w.end - w.start) / 1000) : ''}</p>
    ${w.ex.map(e => { let k = 0; return `<div class="detail"><b>${esc(getEx(e.key).name)}</b>${e.note ? `<div class="muted small">${esc(e.note)}</div>` : ''}
      <div class="small">${e.sets.map(s => `<span class="pill">${s.wu ? 'W' : ++k}: ${fmt(s.w)} kg × ${s.r}</span>`).join(' ')}</div></div>`; }).join('')}
    <button class="btn danger-ghost block" data-act="delWorkout" data-id="${w.id}">Delete workout</button>`);
}

// ---------- settings ----------
function viewSettings() {
  const s = S.settings, t = s.targets;
  const tf = (k, label, unit) => `<label>${label}<input class="num" inputmode="decimal" data-setting="targets.${k}" value="${t[k]}"><small class="muted">${unit}</small></label>`;
  return `<header class="top"><h1>Settings</h1></header>
  <section class="card"><h3>Program</h3>
    <label class="field">Program start date<input type="date" data-setting="startDate" value="${s.startDate}"></label>
    <label class="field">Length (weeks)<input class="num" inputmode="numeric" data-setting="totalWeeks" value="${s.totalWeeks}"></label>
    <label class="field">Next workout<select class="select" data-setting="nextDay">${PROGRAM.map((d, i) => `<option value="${i}" ${i === s.nextDay ? 'selected' : ''}>Day ${d.id} · ${esc(d.title)}</option>`).join('')}</select></label>
    <label class="toggle"><input type="checkbox" data-setting="shinCleared" ${s.shinCleared ? 'checked' : ''}><span><b>Shin cleared by doctor</b><br><small class="muted">Adds hack squats, RDLs, barbell rows, standing presses and calf raises back in. When you first turn this on, start at about 50% of your old weights.</small></span></label>
    <label class="toggle"><input type="checkbox" data-setting="sound" ${s.sound ? 'checked' : ''}><span>Beep when rest is over</span></label>
  </section>
  <section class="card"><h3>Daily targets</h3><div class="grid3">
    ${tf('kcal', 'Calories', 'kcal')}${tf('p', 'Protein', 'g')}${tf('c', 'Carbs', 'g')}${tf('f', 'Fat', 'g')}${tf('water', 'Water', 'L')}${tf('steps', 'Steps', '/day')}${tf('sleep', 'Sleep', 'h')}</div>
    <p class="muted small">These start at 2400 kcal with 145 g protein, about 1.9 g per kg of bodyweight, for a slow recomp. If your weekly average weight drops more than 0.5 kg/week, add 150 kcal.</p></section>
  <section class="card"><h3>Food presets</h3>
    <ul class="eaten">${S.foods.map((f, i) => `<li><span>${esc(f.name)}</span><span class="muted small">${fmt(f.kcal, 0)} kcal · ${fmt(f.p, 0)}p</span><button class="icon" data-act="rmPreset" data-i="${i}" aria-label="Delete preset">✕</button></li>`).join('')}</ul>
    <button class="btn ghost block" data-act="customFood" data-preset="1">+ New preset</button></section>
  <section class="card"><h3>Data</h3>
    <label class="btn block file">Import Hevy CSV<input type="file" accept=".csv,text/csv,text/plain" data-import="hevy" hidden></label>
    <p class="muted small">In Hevy: Profile → ⚙︎ Settings → Export &amp; Import Data → Export Workouts. Matching exercises link to your program so the weight suggestions start from your real numbers.</p>
    <button class="btn block" data-act="export">Export backup</button>
    <label class="btn ghost block file">Restore from backup<input type="file" accept=".json,application/json" data-import="backup" hidden></label>
    <p class="muted small">Everything is stored only on this phone. Export a backup every few weeks and save it to iCloud Drive or Files.</p>
    <button class="btn danger-ghost block" data-act="wipe">Erase all data</button></section>
  <p class="muted small center">LiftLog · ${S.workouts.length} workouts stored</p>`;
}

// ---------- sheet / toast ----------
function sheet(html) { $('#sheetBody').innerHTML = html; $('#sheet').hidden = false; document.body.classList.add('noscroll'); }
function closeSheet() { $('#sheet').hidden = true; document.body.classList.remove('noscroll'); }
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2600); }

function exPicker(mode, i) {
  const cur = mode === 'swap' ? S.active.ex[i] : null;
  const alts = cur ? (getEx(cur.key).alts || []).filter(allowed) : [];
  sheet(`<h2>${mode === 'swap' ? 'Swap ' + esc(getEx(cur.key).name) : 'Add exercise'}</h2>
    <input id="exSearch" class="search" placeholder="Search exercises" autocomplete="off" data-mode="${mode}" data-i="${i ?? ''}">
    ${alts.length ? `<div class="eyebrow mt">Suggested swaps</div>${alts.map(k => exBtn(k, mode, i)).join('')}<div class="eyebrow mt">All</div>` : ''}
    <div id="exList">${exList('', mode, i)}</div>`);
}
const exBtn = (k, mode, i) => `<button class="listbtn" data-act="choose" data-key="${esc(k)}" data-mode="${mode}" data-i="${i ?? ''}"><span>${esc(getEx(k).name)}</span><span class="muted small">${esc(getEx(k).group)} ${shinBadge(k)}</span></button>`;
function exList(q, mode, i) {
  q = norm(q);
  const keys = [...Object.keys(EXERCISES), ...Object.keys(S.customEx)].filter(k => allowed(k) && (!q || norm(getEx(k).name + getEx(k).group).includes(q)));
  keys.sort((a, b) => getEx(a).group.localeCompare(getEx(b).group) || getEx(a).name.localeCompare(getEx(b).name));
  let html = keys.map(k => exBtn(k, mode, i)).join('');
  if (q && mode === 'add') html += `<button class="listbtn" data-act="newEx" data-mode="${mode}"><span>+ Create “${esc($('#exSearch')?.value || '')}”</span></button>`;
  return html || '<p class="muted">No match</p>';
}

// ---------- rest timer, wake lock, sound ----------
let actx;
function beep() {
  if (!S.settings.sound) return;
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25, 0.5].forEach(t => { const o = actx.createOscillator(), g = actx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.25, actx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + t + 0.18); o.start(actx.currentTime + t); o.stop(actx.currentTime + t + 0.2); });
  } catch (e) { /* ignore */ }
}
function unlockAudio() { try { actx ||= new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch (e) { } }
function startRest(sec) { ui.restEnd = Date.now() + sec * 1000; ui.restTotal = sec; ui.restDone = false; $('#rest').hidden = false; $('#rest').classList.remove('over'); tick(); }
function stopRest() { ui.restEnd = 0; ui.restDone = true; $('#rest').hidden = true; }
function tick() {
  if (S?.active) document.querySelectorAll('[data-elapsed]').forEach(el => el.textContent = mmss((Date.now() - S.active.start) / 1000));
  if (ui.restEnd) {
    const left = (ui.restEnd - Date.now()) / 1000;
    $('#restTime').textContent = left > 0 ? mmss(Math.ceil(left)) : 'Go!';
    $('#restBar').style.width = Math.max(0, Math.min(100, left / ui.restTotal * 100)) + '%';
    if (left <= 0 && !ui.restDone) { ui.restDone = true; beep(); $('#rest').classList.add('over'); setTimeout(() => { if (ui.restDone && Date.now() > ui.restEnd + 2500) stopRest(); }, 3000); }
  }
}
let wl;
async function wakeLock() { try { if (S.active && 'wakeLock' in navigator && document.visibilityState === 'visible') wl = await navigator.wakeLock.request('screen'); } catch (e) { } }

// ---------- actions ----------
const A = {
  tab: el => go(el.dataset.tab),
  preview: el => { ui.previewDay = +el.dataset.i; render(true); },
  start: el => { if (S.active) return go('today'); newWorkout(el.dataset.i === '' ? null : +el.dataset.i); },
  check(el) {
    const e = S.active.ex[+el.dataset.i], s = e.sets[+el.dataset.j];
    s.done = !s.done;
    if (s.done) {
      if (s.w == null) s.w = s.wu ? null : (e.sug?.w ?? null);
      if (s.r == null) s.r = s.wu ? null : (e.sug?.r ?? e.target.reps[0]);
      if (s.r == null) { s.done = false; toast('Enter the reps first'); return; }
      if (s.w == null) s.w = 0;
      const lastOfAll = +el.dataset.i === S.active.ex.length - 1 && e.sets.every(x => x.done);
      if (!lastOfAll) startRest(s.wu ? 60 : getEx(e.key).rest);
      // fill the next unticked set's weight if it's empty
      const nx = e.sets.find(x => !x.done && x.w == null && !x.wu); if (nx && !s.wu) nx.w = s.w;
    }
    save(); render(true);
  },
  settype(el) { const s = S.active.ex[+el.dataset.i].sets[+el.dataset.j]; s.wu = !s.wu; save(); render(true); },
  addSet(el) { const e = S.active.ex[+el.dataset.i], l = e.sets.at(-1); e.sets.push({ w: l?.w ?? e.sug?.w ?? null, r: null, done: false }); save(); render(true); },
  delSet(el) { const e = S.active.ex[+el.dataset.i]; if (e.sets.length) e.sets.pop(); save(); render(true); },
  rmEx(el) { const i = +el.dataset.i; if (!confirm(`Remove ${getEx(S.active.ex[i].key).name}?`)) return; S.active.ex.splice(i, 1); save(); render(true); },
  pickEx: el => exPicker(el.dataset.mode, el.dataset.i === undefined || el.dataset.i === '' ? null : +el.dataset.i),
  choose(el) {
    const key = el.dataset.key, mode = el.dataset.mode;
    if (mode === 'swap') {
      const e = S.active.ex[+el.dataset.i];
      const repl = makeEntry(key, e.target);
      e.key = key; e.sug = repl.sug; e.sets.forEach(s => { if (!s.done) s.w = repl.sug.w; });
    } else S.active.ex.push(makeEntry(key, { sets: 3, reps: getEx(key).type === 'compound' ? [6, 10] : [10, 15] }));
    closeSheet(); save(); render(true);
  },
  newEx() {
    const name = ($('#exSearch')?.value || '').trim(); if (!name) return;
    const key = 'c_' + norm(name);
    S.customEx[key] ||= { name, group: 'Custom', type: 'iso', inc: 2.5, rest: 90, shin: 'safe', alts: [], hevy: [] };
    A.choose({ dataset: { key, mode: 'add' } });
  },
  info(el) { const ex = getEx(el.dataset.key); sheet(`<h2>${esc(ex.name)}</h2><p class="muted">${esc(ex.group)} · rest ${mmss(ex.rest)} ${shinBadge(el.dataset.key)}</p>${ex.cue ? `<p>${esc(ex.cue)}</p>` : ''}
    <p class="muted small">Go until 1-2 reps are left in the tank on working sets. When you hit the top of the rep range on every set, the app suggests adding weight next time.</p>`); },
  finish() {
    const w = S.active, pending = w.ex.reduce((a, e) => a + e.sets.filter(s => !s.done).length, 0);
    if (pending && !confirm(`${pending} set(s) aren't ticked and will be dropped. Finish workout?`)) return;
    const done = { ...w, end: Date.now(), ex: w.ex.map(e => ({ key: e.key, note: e.note, target: e.target, sets: e.sets.filter(s => s.done).map(s => ({ w: s.w ?? 0, r: s.r ?? 0, wu: !!s.wu })) })).filter(e => e.sets.length) };
    delete done.sug;
    if (!done.ex.length) { if (confirm('No sets were completed. Discard this workout?')) { S.active = null; save(); stopRest(); go('today'); } return; }
    const prs = findPRs(done);
    S.workouts.push(done); S.workouts.sort((a, b) => a.start - b.start); S.active = null;
    if (done.day != null) S.settings.nextDay = (done.day + 1) % PROGRAM.length;
    saveNow(); stopRest(); try { wl?.release(); } catch (e) { }
    go('today');
    sheet(`<h2>Workout done 💪</h2><p class="muted">${esc(done.title)}</p>
      <div class="grid3"><div class="stat"><span class="muted small">Time</span><b>${mmss((done.end - done.start) / 1000)}</b></div>
      <div class="stat"><span class="muted small">Sets</span><b>${done.ex.reduce((a, e) => a + e.sets.filter(s => !s.wu).length, 0)}</b></div>
      <div class="stat"><span class="muted small">Volume</span><b>${fmt(vol(done) / 1000)} t</b></div></div>
      ${prs.length ? `<h3 class="mt">🏆 Personal records</h3><ul>${prs.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      <p class="muted small mt">Next up: Day ${PROGRAM[S.settings.nextDay].id} · ${esc(PROGRAM[S.settings.nextDay].title)}. Have 30-40 g of protein in the next couple of hours.</p>
      <button class="btn primary block" data-act="closeSheet">Done</button>`);
  },
  discard() { if (!confirm('Discard this workout? Nothing will be saved.')) return; S.active = null; save(); stopRest(); go('today'); },
  closeSheet,
  restAdj(el) { ui.restEnd += +el.dataset.v * 1000; ui.restTotal = Math.max(ui.restTotal, (ui.restEnd - Date.now()) / 1000); ui.restDone = false; $('#rest').classList.remove('over'); tick(); },
  restSkip: stopRest,
  logDay(el) { const n = addDays(ui.logDate, +el.dataset.v); if (n <= today()) { ui.logDate = n; render(); } },
  addFood(el) { const f = S.foods[+el.dataset.i]; dayW(ui.logDate).foods.push({ ...f }); save(); render(true); toast('Added ' + f.name); },
  rmFood(el) { dayW(ui.logDate).foods.splice(+el.dataset.i, 1); save(); render(true); },
  rmPreset(el) { const f = S.foods[+el.dataset.i]; if (confirm(`Delete preset "${f.name}"?`)) { S.foods.splice(+el.dataset.i, 1); save(); render(true); } },
  customFood(el) {
    const preset = !!el.dataset.preset;
    sheet(`<h2>${preset ? 'New food preset' : 'Add food'}</h2>
      <label class="field">Name<input id="cfName" placeholder="e.g. Rajma chawal"></label>
      <div class="grid4"><label>kcal<input id="cfK" class="num" inputmode="decimal"></label><label>Protein<input id="cfP" class="num" inputmode="decimal"></label>
      <label>Carbs<input id="cfC" class="num" inputmode="decimal"></label><label>Fat<input id="cfF" class="num" inputmode="decimal"></label></div>
      ${preset ? '' : '<label class="toggle"><input type="checkbox" id="cfSave"><span>Also save as a preset</span></label>'}
      <button class="btn primary block" data-act="saveFood" data-preset="${preset ? 1 : ''}">Save</button>`);
    setTimeout(() => $('#cfName')?.focus(), 50);
  },
  saveFood(el) {
    const f = { name: $('#cfName').value.trim() || 'Food', kcal: num($('#cfK').value) || 0, p: num($('#cfP').value) || 0, c: num($('#cfC').value) || 0, f: num($('#cfF').value) || 0 };
    if (!f.kcal && f.p + f.c + f.f) f.kcal = Math.round(f.p * 4 + f.c * 4 + f.f * 9);
    if (el.dataset.preset || $('#cfSave')?.checked) S.foods.unshift({ ...f });
    if (!el.dataset.preset) dayW(ui.logDate).foods.push(f);
    closeSheet(); save(); render(true);
  },
  water(el) { const d = dayW(ui.logDate); d.water = Math.max(0, +((d.water || 0) + +el.dataset.v).toFixed(2)); save(); render(true); },
  photoAngle(el) { ui.photoAngle = el.dataset.v; render(true); },
  photo(el) { const p = PHOTOS.find(x => x.id === el.dataset.id); sheet(`<img class="full" src="${p.data}" alt=""><p class="muted">${p.angle} · ${prettyDate(p.date)}</p><button class="btn danger-ghost block" data-act="delPhoto" data-id="${p.id}">Delete photo</button>`); },
  async delPhoto(el) { if (!confirm('Delete this photo?')) return; await DB.delPhoto(el.dataset.id); PHOTOS = PHOTOS.filter(p => p.id !== el.dataset.id); closeSheet(); render(true); },
  workout: el => workoutDetail(el.dataset.id),
  delWorkout(el) { if (!confirm('Delete this workout permanently?')) return; S.workouts = S.workouts.filter(w => w.id !== el.dataset.id); save(); closeSheet(); render(true); },
  export: exportBackup,
  async wipe() {
    if (!confirm('Erase ALL workouts, logs and photos from this phone? This cannot be undone.')) return;
    if (!confirm('Really erase everything? Export a backup first if unsure.')) return;
    S = defaultState(); PHOTOS = []; await DB.clearPhotos(); await saveNow(); go('today'); toast('All data erased');
  },
};

// ---------- import / export ----------
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
function parseHevyDate(s) {
  s = (s || '').trim();
  const m = s.match(/^(\d{1,2}) (\w{3})\w* (\d{4}),? (\d{1,2}):(\d{2})/);
  if (m) return new Date(+m[3], MON.findIndex(x => x.toLowerCase() === m[2].toLowerCase()), +m[1], +m[4], +m[5]).getTime();
  const t = Date.parse(s.replace(' ', 'T')); return isNaN(t) ? null : t;
}
function importHevy(text) {
  const rows = parseCSV(text.replace(/^\uFEFF/, '')).filter(r => r.some(c => c.trim()));
  const H = rows.shift().map(h => h.trim().toLowerCase());
  const ix = n => H.indexOf(n);
  const [iT, iS, iE, iEx, iW, iWl, iR, iD, iST, iN] = ['title', 'start_time', 'end_time', 'exercise_title', 'weight_kg', 'weight_lbs', 'reps', 'duration_seconds', 'set_type', 'exercise_notes'].map(ix);
  if (iS < 0 || iEx < 0) throw new Error("This doesn't look like a Hevy workout export (no start_time / exercise_title columns).");
  const map = hevyMap(), groups = new Map();
  let unmatched = new Set();
  for (const r of rows) {
    const id = r[iS] + '|' + (r[iT] || '');
    if (!groups.has(id)) groups.set(id, { title: r[iT] || 'Workout', start: parseHevyDate(r[iS]), end: iE >= 0 ? parseHevyDate(r[iE]) : null, ex: [] });
    const g = groups.get(id);
    const name = r[iEx].trim(); let key = map[norm(name)];
    if (!key) { key = 'c_' + norm(name); unmatched.add(name); S.customEx[key] ||= { name, group: 'Imported', type: 'compound', inc: 2.5, rest: 90, shin: 'safe', alts: [], hevy: [name] }; }
    let e = g.ex.at(-1); if (!e || e.key !== key) { e = { key, note: iN >= 0 ? r[iN] : '', sets: [] }; g.ex.push(e); }
    let w = iW >= 0 ? num(r[iW]) : null; if (w == null && iWl >= 0 && num(r[iWl]) != null) w = +(num(r[iWl]) * 0.4536).toFixed(1);
    let reps = num(r[iR]); if (reps == null && iD >= 0) reps = num(r[iD]);
    if (reps == null && w == null) continue;
    e.sets.push({ w: w ?? 0, r: reps ?? 0, wu: iST >= 0 && /warm/i.test(r[iST]) });
  }
  const existing = new Set(S.workouts.map(w => Math.round(w.start / 60000)));
  let added = 0;
  for (const g of groups.values()) {
    if (!g.start || existing.has(Math.round(g.start / 60000))) continue;
    g.ex = g.ex.filter(e => e.sets.length); if (!g.ex.length) continue;
    S.workouts.push({ id: uid(), day: null, src: 'hevy', title: g.title, start: g.start, end: g.end, ex: g.ex }); added++;
  }
  S.workouts.sort((a, b) => a.start - b.start);
  save();
  return { added, skipped: groups.size - added, unmatched: [...unmatched] };
}
async function exportBackup() {
  const json = JSON.stringify({ app: 'liftlog', exported: new Date().toISOString(), state: S, photos: PHOTOS });
  const name = `liftlog-backup-${today()}.json`;
  const file = new File([json], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function compressImage(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, 1280 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.82)); };
    img.onerror = () => rej(new Error('Could not read that image')); img.src = url;
  });
}

// ---------- events ----------
document.addEventListener('click', ev => {
  unlockAudio();
  const el = ev.target.closest('[data-act]'); if (!el || el.disabled) return;
  const fn = A[el.dataset.act]; if (fn) { ev.preventDefault(); fn(el, ev); }
});
document.addEventListener('input', ev => {
  const el = ev.target;
  if (el.dataset.bind && S.active) {
    const e = S.active.ex[+el.dataset.i]; if (!e) return;
    if (el.dataset.bind === 'note') e.note = el.value; else e.sets[+el.dataset.j][el.dataset.bind] = num(el.value);
    save();
  } else if (el.id === 'exSearch') $('#exList').innerHTML = exList(el.value, el.dataset.mode, el.dataset.i === '' ? null : +el.dataset.i);
});
document.addEventListener('change', async ev => {
  const el = ev.target;
  if (el.dataset.day) { dayW(ui.logDate)[el.dataset.day] = num(el.value); save(); render(true); }
  else if (el.dataset.week) { (S.weekly[el.dataset.mon] ||= {}).waist = num(el.value); save(); render(true); }
  else if (el.dataset.setting) {
    const path = el.dataset.setting.split('.'); let o = S.settings; while (path.length > 1) o = o[path.shift()];
    const k = path[0];
    o[k] = el.type === 'checkbox' ? el.checked : el.type === 'date' ? (el.value || today()) : (num(el.value) ?? o[k]);
    save(); render(true); toast('Saved');
  } else if (el.id === 'progEx') { ui.progEx = el.value; render(true); }
  else if (el.dataset.photo && el.files[0]) {
    try { const data = await compressImage(el.files[0]); const p = { id: uid(), date: ui.logDate, angle: el.dataset.photo, data };
      await DB.putPhoto(p); PHOTOS.push(p); toast(`${p.angle} photo saved`); render(true); } catch (e) { toast(e.message); }
  } else if (el.dataset.import && el.files[0]) {
    const text = await el.files[0].text(); el.value = '';
    try {
      if (el.dataset.import === 'hevy') {
        const r = importHevy(text);
        sheet(`<h2>Import complete</h2><p><b>${r.added}</b> workouts added${r.skipped ? `, ${r.skipped} skipped (already imported or empty)` : ''}.</p>
          ${r.unmatched.length ? `<p class="muted small">These exercises are kept under their Hevy names but aren't linked to the program: ${r.unmatched.map(esc).join(', ')}</p>` : ''}
          <button class="btn primary block" data-act="closeSheet">OK</button>`);
      } else {
        const data = JSON.parse(text); if (data.app !== 'liftlog' || !data.state) throw new Error('Not a LiftLog backup file');
        if (!confirm(`Replace everything on this phone with the backup from ${data.exported?.slice(0, 10)}?`)) return;
        S = Object.assign(defaultState(), data.state); await DB.clearPhotos(); PHOTOS = data.photos || []; for (const p of PHOTOS) await DB.putPhoto(p);
        await saveNow(); toast('Backup restored');
      }
      render();
    } catch (e) { alert('Import failed: ' + e.message); }
  }
});
document.addEventListener('pointermove', ev => { if (ev.target.closest?.('.chart')) chartHover(ev); });
document.addEventListener('pointerdown', ev => { if (ev.target.closest?.('.chart')) chartHover(ev); });
document.addEventListener('pointerout', ev => { if (ev.target.classList?.contains('hit') && !ev.relatedTarget?.closest?.('.chart')) chartLeave(ev); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); else { wakeLock(); render(true); } });
setInterval(tick, 250);

// ---------- boot ----------
(async function boot() {
  try {
    await DB.open();
    const stored = await DB.get('state');
    S = stored ? Object.assign(defaultState(), stored) : defaultState();
    S.settings = Object.assign(defaultState().settings, S.settings);
    PHOTOS = await DB.photos();
    if (!stored) await saveNow();
    navigator.storage?.persist?.();
  } catch (e) { S = defaultState(); toast('Storage unavailable: data will not be saved'); }
  render();
  if (S.active) wakeLock();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => { });
})();
