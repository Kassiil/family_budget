/* Семейный бюджет — local-first PWA + Supabase */
(function () {
'use strict';

/* ============================ утилиты ============================ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() :
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16);
  }));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NF = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = k => NF.format((k || 0) / 100) + ' ₽';
const signed = (k, t) => (t === 'income' ? '+' : t === 'expense' ? '−' : '') + money(Math.abs(k));
const short = k => {
  const r = Math.abs(k) / 100, s = k < 0 ? '−' : '';
  if (r >= 1e6) return s + (r / 1e6).toFixed(1).replace('.', ',') + ' млн';
  if (r >= 1e4) return s + Math.round(r / 1e3) + ' тыс';
  return s + Math.round(r).toLocaleString('ru-RU');
};
const parseMoney = v => {
  if (typeof v === 'number') return Math.round(v * 100);
  const s = String(v ?? '').replace(/[\s\u00A0₽]/g, '').replace(',', '.');
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => iso(new Date());
const monthKey = d => d.slice(0, 7);
const monthLabel = (key, long) => {
  const [y, m] = key.split('-');
  return new Date(+y, +m - 1, 1).toLocaleDateString('ru-RU', long ? { month: 'long', year: 'numeric' } : { month: 'short' });
};
const dayLabel = ds => {
  const t = today(), y = new Date(); y.setDate(y.getDate() - 1);
  if (ds === t) return 'Сегодня';
  if (ds === iso(y)) return 'Вчера';
  const d = new Date(ds + 'T00:00:00');
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('ru-RU', sameYear ? { day: 'numeric', month: 'long', weekday: 'short' } : { day: 'numeric', month: 'long', year: 'numeric' });
};
const stamp = ts => ts ? new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const ICON = {
  card: '<rect x="2.5" y="5.5" width="19" height="13.5" rx="3"/><path d="M2.5 10h19M6.5 15h4"/>',
  cash: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v5M18 9.5v5"/>',
  savings: '<path d="M3.5 9.5 12 4l8.5 5.5M5.5 10v7.5M10 10v7.5M14 10v7.5M18.5 10v7.5M3.5 20.5h17"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  transfer: '<path d="M4 9h13l-3.5-3.5M20 15H7l3.5 3.5"/>',
  edit: '<path d="M4 20h4L19 9a2.5 2.5 0 0 0-3.5-3.5L4.5 16.5 4 20Z"/><path d="M14.5 6.5 17.5 9.5"/>',
  trash: '<path d="M4 7h16M9.5 7V5h5v2M6.5 7l1 13h9l1-13"/><path d="M10.5 11v6M13.5 11v6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6 11.5 3.5 3.5 0 0 0 7 18Z"/>',
  check: '<path d="M5 12.5 10 17.5 19 6.5"/>'
};
const svg = (n, cls) => `<svg viewBox="0 0 24 24" class="${cls || ''}">${ICON[n] || ''}</svg>`;

const PALETTE = ['#22e39a', '#3fb9ff', '#a98bff', '#ffb43d', '#ff5c72', '#ff5cc8', '#b8f24a', '#5ad1ff', '#f97316', '#14b8a6'];
const KINDS = { card: { name: 'Карты', icon: 'card' }, cash: { name: 'Наличные', icon: 'cash' }, savings: { name: 'Накопления', icon: 'savings' } };
const KIND_ORDER = ['card', 'cash', 'savings'];

/* ============================ хранилище ============================ */
const KEY = 'budget.state.v3';
const CFG = 'budget.cloud.v1';
const OUT = 'budget.outbox.v1';

let S = null;
let ui = {
  view: 'ops', period: monthKey(today()), search: '', fType: 'all', fAccount: 'all', fCategory: 'all',
  sort: 'date-desc', selectMode: false, selected: new Set(), activeView: null, range: 'month', drawerTx: null, drawerEdit: false
};

function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Не удалось сохранить локально', 'bad'); }
}
const save = debounce(persist, 120);

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (!d || !Array.isArray(d.accounts) || !Array.isArray(d.transactions)) return null;
    d.categories = d.categories || [];
    d.views = d.views || [];
    d.prefs = Object.assign({ theme: 'dark', density: 'cozy', realtime: true }, d.prefs || {});
    return d;
  } catch (e) { return null; }
}

/* ---------- демо-данные ---------- */
function rng(seed) { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }

function seed() {
  const r = rng(20270101);
  const accs = [
    { name: 'Сбер · зарплатная', description: 'Основная карта Сергея', kind: 'card', opening: 8450000, color: '#3fb9ff' },
    { name: 'Т-Банк · семейная', description: 'Продукты и повседневное', kind: 'card', opening: 3260000, color: '#22e39a' },
    { name: 'Наличные', description: 'Кошелёк и мелочи', kind: 'cash', opening: 740000, color: '#ffb43d' },
    { name: 'Копилка · отпуск', description: 'Цель 250 000 ₽ к июлю', kind: 'savings', opening: 12800000, color: '#a98bff' },
    { name: 'Вклад · подушка', description: 'Резерв на 6 месяцев', kind: 'savings', opening: 42000000, color: '#ff5cc8' }
  ].map((a, i) => Object.assign({ id: uid(), position: i, updatedAt: Date.now() }, a));

  const exp = ['Продукты', 'Кафе и доставка', 'Транспорт', 'Жильё и ЖКУ', 'Здоровье', 'Одежда', 'Развлечения', 'Дети', 'Связь и подписки', 'Прочее'];
  const inc = ['Зарплата', 'Премия', 'Подработка', 'Кэшбэк', 'Подарок'];
  const cats = []
    .concat(exp.map((n, i) => ({ id: uid(), type: 'expense', name: n, color: PALETTE[i % PALETTE.length], position: i, updatedAt: Date.now() })))
    .concat(inc.map((n, i) => ({ id: uid(), type: 'income', name: n, color: PALETTE[(i + 2) % PALETTE.length], position: i, updatedAt: Date.now() })));
  const C = n => cats.find(c => c.name === n).id;
  const A = n => accs.find(a => a.name.startsWith(n)).id;

  const shops = {
    'Продукты': ['Пятёрочка', 'Магнит', 'ВкусВилл', 'Перекрёсток', 'Рынок'],
    'Кафе и доставка': ['Кофе с собой', 'Яндекс Еда', 'Пиццерия', 'Столовая на работе'],
    'Транспорт': ['Яндекс Такси', 'Лукойл', 'Метро', 'Парковка'],
    'Жильё и ЖКУ': ['Квартплата', 'Электричество', 'Интернет МТС'],
    'Здоровье': ['Аптека', 'Стоматология', 'Анализы'],
    'Одежда': ['Озон', 'Спортмастер', 'Детская одежда'],
    'Развлечения': ['Кино', 'Кинопоиск', 'Бассейн'],
    'Дети': ['Кружок робототехники', 'Садик', 'Игрушки'],
    'Связь и подписки': ['Мобильная связь', 'Яндекс Плюс', 'Облако'],
    'Прочее': ['Хозтовары', 'Подарок коллеге', 'Ремонт техники']
  };
  const ranges = {
    'Продукты': [89000, 460000], 'Кафе и доставка': [28000, 190000], 'Транспорт': [25000, 320000],
    'Жильё и ЖКУ': [180000, 780000], 'Здоровье': [40000, 420000], 'Одежда': [150000, 690000],
    'Развлечения': [50000, 240000], 'Дети': [120000, 480000], 'Связь и подписки': [30000, 120000], 'Прочее': [40000, 260000]
  };

  const tx = [];
  const now = new Date();
  const push = o => tx.push(Object.assign({ id: uid(), comment: '', createdAt: Date.now(), updatedAt: Date.now() }, o));

  for (let m = 3; m >= 0; m--) {
    const base = new Date(now.getFullYear(), now.getMonth() - m, 1);
    const y = base.getFullYear(), mo = base.getMonth();
    const dim = new Date(y, mo + 1, 0).getDate();
    const lim = m === 0 ? Math.max(1, now.getDate()) : dim;
    const D = d => iso(new Date(y, mo, Math.min(d, lim)));

    if (lim >= 5) push({ type: 'income', amount: 14500000, accountId: A('Сбер'), categoryId: C('Зарплата'), day: D(5), comment: 'Аванс и оклад' });
    if (lim >= 20) push({ type: 'income', amount: 9200000, accountId: A('Т-Банк'), categoryId: C('Зарплата'), day: D(20), comment: 'Зарплата Марины' });
    if (lim >= 12 && r() > .45) push({ type: 'income', amount: Math.round(1800000 + r() * 3200000), accountId: A('Сбер'), categoryId: C('Подработка'), day: D(12), comment: 'Проект на выходных' });
    if (lim >= 22) push({ type: 'income', amount: Math.round(180000 + r() * 220000), accountId: A('Т-Банк'), categoryId: C('Кэшбэк'), day: D(22), comment: 'Кэшбэк за месяц' });
    if (lim >= 10) push({ type: 'expense', amount: 684000, accountId: A('Сбер'), categoryId: C('Жильё и ЖКУ'), day: D(10), comment: 'Квартплата' });
    if (lim >= 11) push({ type: 'expense', amount: 99900, accountId: A('Сбер'), categoryId: C('Связь и подписки'), day: D(11), comment: 'Мобильная связь' });
    if (lim >= 15) push({ type: 'transfer', amount: 2500000, fromId: A('Сбер'), toId: A('Копилка'), day: D(15), comment: 'На отпуск' });
    if (lim >= 25) push({ type: 'transfer', amount: 1500000, fromId: A('Сбер'), toId: A('Вклад'), day: D(25), comment: 'Пополнение подушки' });
    if (lim >= 8) push({ type: 'transfer', amount: 500000, fromId: A('Сбер'), toId: A('Наличные'), day: D(8), comment: 'Снял в банкомате' });

    const n = m === 0 ? Math.round(10 + lim * 1.1) : 34;
    for (let i = 0; i < n; i++) {
      const cat = exp[Math.floor(r() * exp.length)];
      const [lo, hi] = ranges[cat];
      const amount = Math.round((lo + r() * (hi - lo)) / 100) * 100;
      const list = shops[cat];
      const acc = r() > .68 ? (r() > .5 ? A('Наличные') : A('Сбер')) : A('Т-Банк');
      push({ type: 'expense', amount, accountId: acc, categoryId: C(cat), day: D(1 + Math.floor(r() * lim)), comment: list[Math.floor(r() * list.length)] });
    }
  }

  return {
    accounts: accs, categories: cats, transactions: tx,
    views: [
      { id: 'v-month', name: 'Этот месяц', system: true, f: { period: monthKey(today()), fType: 'all', fAccount: 'all', fCategory: 'all', search: '' } },
      { id: 'v-big', name: 'Крупные расходы', system: true, f: { period: 'all', fType: 'expense', fAccount: 'all', fCategory: 'all', search: '', min: 300000 } },
      { id: 'v-sav', name: 'На накопления', system: true, f: { period: 'all', fType: 'transfer', fAccount: 'all', fCategory: 'all', search: '' } }
    ],
    prefs: { theme: 'dark', density: 'cozy', realtime: true },
    householdId: null
  };
}

/* ============================ производные ============================ */
const accById = id => S.accounts.find(a => a.id === id);
const catById = id => S.categories.find(c => c.id === id);
const catsOf = t => S.categories.filter(c => c.type === t).sort((a, b) => a.position - b.position);

function balances() {
  const m = new Map(S.accounts.map(a => [a.id, a.opening]));
  for (const t of S.transactions) {
    if (t.type === 'income') m.set(t.accountId, (m.get(t.accountId) || 0) + t.amount);
    else if (t.type === 'expense') m.set(t.accountId, (m.get(t.accountId) || 0) - t.amount);
    else { m.set(t.fromId, (m.get(t.fromId) || 0) - t.amount); m.set(t.toId, (m.get(t.toId) || 0) + t.amount); }
  }
  return m;
}
function balanceAt(id, end) {
  const a = accById(id); if (!a) return 0;
  let v = a.opening;
  for (const t of S.transactions) {
    if (!t.day || t.day > end) continue;
    if (t.type === 'income' && t.accountId === id) v += t.amount;
    else if (t.type === 'expense' && t.accountId === id) v -= t.amount;
    else if (t.type === 'transfer') { if (t.fromId === id) v -= t.amount; if (t.toId === id) v += t.amount; }
  }
  return v;
}
const inPeriod = t => ui.period === 'all' || monthKey(t.day) === ui.period;
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);

function monthsBack(n) {
  const out = [], now = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const e = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    out.push({ key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, label: monthLabel(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`), end: iso(e) });
  }
  return out;
}
function rangeDays() {
  const n = new Date();
  if (ui.range === 'all') return { from: '0000-01-01', to: '9999-12-31', label: 'всё время' };
  if (ui.range === 'year') return { from: iso(new Date(n.getFullYear(), 0, 1)), to: iso(new Date(n.getFullYear(), 11, 31)), label: String(n.getFullYear()) };
  const off = ui.range === 'prev' ? -1 : 0;
  const d = new Date(n.getFullYear(), n.getMonth() + off, 1);
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return { from: iso(d), to: iso(new Date(d.getFullYear(), d.getMonth() + 1, 0)), label: monthLabel(key, true) };
}

/* ============================ мутации ============================ */
function touch(row) { row.updatedAt = Date.now(); return row; }
function commit(label, undoFn) {
  persist(); renderAll();
  if (label) toast(label, 'ok', undoFn);
  Cloud.flushSoon();
}
function addTx(t) { t.id = t.id || uid(); t.createdAt = Date.now(); touch(t); S.transactions.push(t); Cloud.queue('transactions', 'upsert', t); }
function updTx(t) { touch(t); Cloud.queue('transactions', 'upsert', t); }
function delTx(ids) {
  const set = new Set(ids);
  const removed = S.transactions.filter(t => set.has(t.id));
  const idx = S.transactions.map((t, i) => set.has(t.id) ? i : -1).filter(i => i >= 0);
  S.transactions = S.transactions.filter(t => !set.has(t.id));
  ids.forEach(id => Cloud.queue('transactions', 'delete', { id }));
  ui.selected.clear();
  commit(removed.length > 1 ? `Удалено операций: ${removed.length}` : 'Операция удалена', () => {
    removed.forEach((t, i) => { S.transactions.splice(Math.min(idx[i], S.transactions.length), 0, t); Cloud.queue('transactions', 'upsert', t); });
    commit();
  });
}

/* ============================ toast ============================ */
function toast(text, kind, undo) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'bad' ? ' bad' : '');
  el.innerHTML = `<span class="tdot"></span><span>${esc(text)}</span>`;
  if (undo) {
    const b = document.createElement('button'); b.textContent = 'Отменить';
    b.onclick = () => { close(); undo(); };
    el.appendChild(b);
  }
  $('#toasts').appendChild(el);
  const timer = setTimeout(close, undo ? 7000 : 3200);
  function close() { clearTimeout(timer); el.classList.add('out'); setTimeout(() => el.remove(), 220); }
  return close;
}

/* ============================ модалки ============================ */
let modalClose = null;
function modal(html, onMount) {
  $('#modal').innerHTML = html;
  $('#modalScrim').classList.add('on');
  modalClose = () => { $('#modalScrim').classList.remove('on'); $('#modal').innerHTML = ''; modalClose = null; };
  if (onMount) onMount($('#modal'));
  const f = $('#modal').querySelector('input,select,button');
  if (f) setTimeout(() => f.focus(), 40);
}
$('#modalScrim').addEventListener('click', e => { if (e.target.id === 'modalScrim' && modalClose) modalClose(); });

function confirmModal({ title, text, ok = 'Подтвердить', danger, extra, onOk }) {
  modal(`<h3>${esc(title)}</h3><p>${text}</p>${extra || ''}
    <div class="modal-actions"><button class="m-cancel" data-act="modal-close">Отмена</button>
    <button class="${danger ? 'm-danger' : 'm-ok'}" data-act="modal-ok">${esc(ok)}</button></div>`,
    root => { root.querySelector('[data-act="modal-ok"]').onclick = () => { const v = onOk(root); if (v !== false && modalClose) modalClose(); }; });
}

/* ============================ формы операций ============================ */
function txFields(prefix, t) {
  const type = t?.type || 'expense';
  const accOpts = S.accounts.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('');
  const catOpts = catsOf(type === 'income' ? 'income' : 'expense').map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  return `
  <div class="f-grid">
    <div class="field"><label>Сумма, ₽</label><input class="amount-in" type="text" inputmode="decimal" data-f="amount" value="${t ? (t.amount / 100).toFixed(2).replace('.', ',') : ''}" placeholder="0,00"></div>
    <div class="field"><label>Дата</label><input type="date" data-f="day" value="${t?.day || today()}"></div>
    <div class="field normal"><label>Счёт</label><select data-f="account">${accOpts}</select></div>
    <div class="field normal"><label>Категория</label><select data-f="category">${catOpts}</select></div>
    <div class="field transfer-only" hidden><label>Со счёта</label><select data-f="from">${accOpts}</select></div>
    <div class="field transfer-only" hidden><label>На счёт</label><select data-f="to">${accOpts}</select></div>
    <div class="field full"><label>Комментарий</label><input type="text" data-f="comment" value="${esc(t?.comment || '')}" placeholder="Магазин, назначение, детали"></div>
  </div>
  <div class="note transfer-only" hidden>Перевод не меняет общий баланс — деньги перемещаются между счетами.</div>`;
}
function fillForm(root, prefix, t) {
  const type = t?.type || 'expense';
  root.dataset.type = type;
  $$(`[data-act="set-type"][data-prefix="${prefix}"]`).forEach(b => {
    b.className = b.dataset.type === type ? 'on-' + type : '';
  });
  const isTr = type === 'transfer';
  $$('.normal', root).forEach(e => e.hidden = isTr);
  $$('.transfer-only', root).forEach(e => e.hidden = !isTr);
  const cs = $('[data-f="category"]', root);
  if (cs) {
    cs.innerHTML = catsOf(isTr ? 'expense' : type).map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    if (t?.categoryId) cs.value = t.categoryId;
  }
  const as = $('[data-f="account"]', root); if (as && t?.accountId) as.value = t.accountId;
  const fr = $('[data-f="from"]', root), to = $('[data-f="to"]', root);
  if (fr) fr.value = t?.fromId || S.accounts[0]?.id;
  if (to) to.value = t?.toId || S.accounts[1]?.id || S.accounts[0]?.id;
}
function readForm(root) {
  const type = root.dataset.type || 'expense';
  const amount = parseMoney($('[data-f="amount"]', root).value);
  const day = $('[data-f="day"]', root).value;
  const comment = $('[data-f="comment"]', root).value.trim();
  if (!Number.isFinite(amount) || amount <= 0) { toast('Введите сумму больше нуля', 'bad'); $('[data-f="amount"]', root).focus(); return null; }
  if (!day) { toast('Укажите дату', 'bad'); return null; }
  if (type === 'transfer') {
    const fromId = $('[data-f="from"]', root).value, toId = $('[data-f="to"]', root).value;
    if (S.accounts.length < 2) { toast('Нужно минимум два счёта', 'bad'); return null; }
    if (fromId === toId) { toast('Выберите разные счета', 'bad'); return null; }
    return { type, amount, day, comment, fromId, toId, accountId: null, categoryId: null };
  }
  return { type, amount, day, comment, accountId: $('[data-f="account"]', root).value, categoryId: $('[data-f="category"]', root).value, fromId: null, toId: null };
}

/* ============================ рендер: верх ============================ */
function renderTop() {
  const keys = Array.from(new Set(S.transactions.map(t => monthKey(t.day)))).sort().reverse();
  const cur = monthKey(today());
  if (!keys.includes(cur)) keys.unshift(cur);
  const sel = $('#periodSelect');
  sel.innerHTML = `<option value="all">Всё время</option>` + keys.map(k => `<option value="${k}">${monthLabel(k, true)}</option>`).join('');
  sel.value = ui.period;
  $('#householdLabel').textContent = Cloud.householdId ? 'общий доступ семьи' : (Cloud.session ? 'облако подключено' : 'локальное хранилище');
}

function renderChip() {
  const c = $('#syncChip'), t = $('#syncText');
  let cls = 'chip', text = 'Локально';
  if (!navigator.onLine) { cls += ' warn'; text = 'Офлайн'; }
  else if (Cloud.error) { cls += ' bad'; text = 'Ошибка облака'; }
  else if (Cloud.busy) { cls += ' busy'; text = 'Синхронизация'; }
  else if (Cloud.session && Cloud.householdId) {
    cls += ' ok';
    const pend = Cloud.outbox.length;
    text = pend ? `${pend} в очереди` : stamp(Cloud.lastSync);
  } else if (Cloud.session) { cls += ' warn'; text = 'Нет семьи'; }
  c.className = cls; t.textContent = text;
  c.title = Cloud.householdId ? 'Облако Supabase · настройки синхронизации' : 'Данные хранятся локально · настроить облако';
}

/* ============================ рендер: операции ============================ */
function filtered() {
  const q = ui.search.trim().toLowerCase();
  let list = S.transactions.filter(inPeriod);
  if (ui.fType !== 'all') list = list.filter(t => t.type === ui.fType);
  if (ui.fAccount !== 'all') list = list.filter(t => t.type === 'transfer' ? (t.fromId === ui.fAccount || t.toId === ui.fAccount) : t.accountId === ui.fAccount);
  if (ui.fCategory !== 'all') list = list.filter(t => t.categoryId === ui.fCategory);
  const view = S.views.find(v => v.id === ui.activeView);
  if (view?.f?.min) list = list.filter(t => t.amount >= view.f.min);
  if (q) list = list.filter(t => {
    const a = accById(t.accountId), f = accById(t.fromId), to = accById(t.toId), c = catById(t.categoryId);
    return `${c?.name || 'перевод'} ${a?.name || ''} ${f?.name || ''} ${to?.name || ''} ${t.comment} ${(t.amount / 100).toFixed(2)}`.toLowerCase().includes(q);
  });
  const cmp = {
    'date-desc': (a, b) => b.day.localeCompare(a.day) || b.createdAt - a.createdAt,
    'date-asc': (a, b) => a.day.localeCompare(b.day) || a.createdAt - b.createdAt,
    'amount-desc': (a, b) => b.amount - a.amount,
    'amount-asc': (a, b) => a.amount - b.amount,
    'category': (a, b) => (catById(a.categoryId)?.name || 'Перевод').localeCompare(catById(b.categoryId)?.name || 'Перевод')
  }[ui.sort];
  return list.sort(cmp);
}

function renderOpsKpis() {
  const bal = balances();
  const total = Array.from(bal.values()).reduce((a, b) => a + b, 0);
  const per = S.transactions.filter(inPeriod);
  const inc = sum(per.filter(t => t.type === 'income'), t => t.amount);
  const exp = sum(per.filter(t => t.type === 'expense'), t => t.amount);
  const net = inc - exp;
  const label = ui.period === 'all' ? 'всё время' : monthLabel(ui.period, true);
  $('#opsKpis').innerHTML = `
    <div class="kpi" style="--k:var(--cyan)"><span>Общий баланс</span><b class="num">${money(total)}</b><i>${S.accounts.length} счетов</i></div>
    <div class="kpi pos" style="--k:var(--mint)"><span>Доходы · ${esc(label)}</span><b class="num">${money(inc)}</b><i>${per.filter(t => t.type === 'income').length} операций</i></div>
    <div class="kpi neg" style="--k:var(--coral)"><span>Расходы · ${esc(label)}</span><b class="num">${money(exp)}</b><i>${per.filter(t => t.type === 'expense').length} операций</i></div>
    <div class="kpi ${net >= 0 ? 'pos' : 'neg'}" style="--k:${net >= 0 ? 'var(--mint)' : 'var(--coral)'}"><span>Итог периода</span><b class="num">${net >= 0 ? '+' : '−'}${money(Math.abs(net))}</b><i>${inc ? Math.round(net / inc * 100) + '% от дохода' : 'нет доходов'}</i></div>`;
}

function renderToolbar() {
  const set = (el, html, val) => { el.innerHTML = html; el.value = val; if (el.value !== val) el.selectedIndex = 0; };
  set($('#fType'), `<option value="all">Все типы</option><option value="expense">Расходы</option><option value="income">Доходы</option><option value="transfer">Переводы</option>`, ui.fType);
  set($('#fAccount'), `<option value="all">Все счета</option>` + S.accounts.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join(''), ui.fAccount);
  set($('#fCategory'), `<option value="all">Все категории</option>` + S.categories.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join(''), ui.fCategory);
  set($('#fSort'), `<option value="date-desc">Сначала новые</option><option value="date-asc">Сначала старые</option><option value="amount-desc">Сумма ↓</option><option value="amount-asc">Сумма ↑</option><option value="category">По категории</option>`, ui.sort);
  $('#selectToggle').classList.toggle('on', ui.selectMode);
  $('#selectToggle').textContent = ui.selectMode ? 'Готово' : 'Выбрать';
  $('.search').classList.toggle('filled', !!ui.search);

  $('#viewsRow').innerHTML = S.views.map(v =>
    `<button class="vchip ${ui.activeView === v.id ? 'on' : ''}" data-act="apply-view" data-id="${v.id}">${esc(v.name)}${v.system ? '' : `<i class="x" data-act="del-view" data-id="${v.id}"></i>`}</button>`
  ).join('') + `<button class="vchip" data-act="save-view">+ Сохранить вид</button>`;
}

function renderList() {
  const list = filtered();
  const host = $('#txList');
  host.classList.toggle('selecting', ui.selectMode);
  if (!list.length) {
    host.innerHTML = `<div class="empty"><b>Ничего не найдено</b>Измените фильтры или добавьте первую операцию в этом периоде.</div>`;
  } else {
    const byDay = new Map();
    list.forEach(t => { if (!byDay.has(t.day)) byDay.set(t.day, []); byDay.get(t.day).push(t); });
    let html = '';
    for (const [day, items] of byDay) {
      const i = sum(items.filter(t => t.type === 'income'), t => t.amount);
      const e = sum(items.filter(t => t.type === 'expense'), t => t.amount);
      const parts = [];
      if (i) parts.push(`<span class="i">+${money(i)}</span>`);
      if (e) parts.push(`<span class="e">−${money(e)}</span>`);
      html += `<div class="day"><b>${esc(dayLabel(day))}</b><span class="ds">${parts.join('') || '<span class="z">переводы</span>'}</span></div>`;
      html += items.map(rowHtml).join('');
    }
    host.innerHTML = html;
  }
  const inc = sum(list.filter(t => t.type === 'income'), t => t.amount);
  const exp = sum(list.filter(t => t.type === 'expense'), t => t.amount);
  $('#listFoot').innerHTML = `<span>Показано ${list.length} из ${S.transactions.length}</span><span>Доход ${money(inc)} · Расход ${money(exp)}</span>`;
  renderBulk();
}

function rowHtml(t) {
  const c = catById(t.categoryId);
  const title = t.type === 'transfer' ? 'Перевод' : (c?.name || 'Без категории');
  const meta = t.type === 'transfer'
    ? `${accById(t.fromId)?.name || '?'} → ${accById(t.toId)?.name || '?'}`
    : (accById(t.accountId)?.name || 'Счёт удалён');
  const glyph = t.type === 'transfer' ? 'transfer' : t.type === 'income' ? 'plus' : 'minus';
  const on = ui.selected.has(t.id);
  return `<div class="row ${t.type} ${on ? 'sel' : ''}" data-act="open-tx" data-id="${t.id}">
    <span class="pick ${on ? 'on' : ''}" data-act="pick" data-id="${t.id}"></span>
    <span class="glyph">${svg(glyph)}</span>
    <span class="info"><span class="t">${esc(title)}</span><span class="m">${esc(meta)}${t.comment ? ' · ' + esc(t.comment) : ''}</span></span>
    <span class="amt">${signed(t.amount, t.type)}</span>
    <span class="ra">
      <button class="ib" data-act="edit-tx" data-id="${t.id}" title="Изменить">${svg('edit')}</button>
      <button class="ib del" data-act="del-tx" data-id="${t.id}" title="Удалить">${svg('trash')}</button>
    </span>
  </div>`;
}

function renderBulk() {
  const bar = $('#bulkbar');
  if (!ui.selectMode || !ui.selected.size) { bar.hidden = true; return; }
  const items = S.transactions.filter(t => ui.selected.has(t.id));
  const total = sum(items, t => t.type === 'income' ? t.amount : t.type === 'expense' ? -t.amount : 0);
  bar.hidden = false;
  bar.innerHTML = `<b>${items.length} выбрано</b><span class="sum">Итог: ${money(total)}</span><span class="sp"></span>
    <select data-act="bulk-cat"><option value="">Сменить категорию…</option>${S.categories.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
    <select data-act="bulk-acc"><option value="">Перенести на счёт…</option>${S.accounts.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select>
    <button class="ghost-btn" data-act="bulk-all">Выбрать все</button>
    <button class="ghost-btn danger" data-act="bulk-del">Удалить</button>`;
}

function renderSide() {
  const bal = balances();
  const per = S.transactions.filter(inPeriod);
  const byCat = new Map();
  per.filter(t => t.type === 'expense').forEach(t => byCat.set(t.categoryId, (byCat.get(t.categoryId) || 0) + t.amount));
  const top = Array.from(byCat.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const max = top[0]?.[1] || 1;
  const savings = S.accounts.filter(a => a.kind === 'savings').reduce((s, a) => s + (bal.get(a.id) || 0), 0);
  const days = ui.period === monthKey(today()) ? new Date().getDate() : new Date(+ui.period.split('-')[0], +ui.period.split('-')[1], 0).getDate();
  const exp = sum(per.filter(t => t.type === 'expense'), t => t.amount);

  $('#opsSide').innerHTML = `
    <div class="card">
      <div class="card-head"><h2>Счета</h2><span class="sub">${S.accounts.length}</span></div>
      <div class="mini">${S.accounts.map(a => `
        <div class="mini-row"><span class="cd" style="background:${a.color}"></span>
        <span class="nm">${esc(a.name)}</span><span class="vl num">${money(bal.get(a.id) || 0)}</span></div>`).join('')}</div>
    </div>
    <div class="card">
      <div class="card-head"><h2>Топ категорий</h2><span class="sub">${ui.period === 'all' ? 'всё время' : monthLabel(ui.period)}</span></div>
      ${top.length ? top.map(([id, v]) => {
        const c = catById(id);
        return `<div style="margin-bottom:9px"><div class="mini-row"><span class="cd" style="background:${c?.color || '#666'}"></span>
          <span class="nm">${esc(c?.name || 'Без категории')}</span><span class="vl num">${money(v)}</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.round(v / max * 100)}%;background:${c?.color || '#666'}"></div></div></div>`;
      }).join('') : '<div class="empty" style="padding:14px 0">Расходов в этом периоде нет</div>'}
    </div>
    <div class="card">
      <div class="card-head"><h2>Пульс месяца</h2></div>
      <div class="mini">
        <div class="mini-row"><span class="nm">Средний расход в день</span><span class="vl num">${money(Math.round(exp / Math.max(1, days)))}</span></div>
        <div class="mini-row"><span class="nm">Накопления</span><span class="vl num" style="color:var(--violet)">${money(savings)}</span></div>
        <div class="mini-row"><span class="nm">Операций за период</span><span class="vl num">${per.length}</span></div>
      </div>
    </div>`;
}

/* ============================ рендер: счета ============================ */
function renderAccounts() {
  const bal = balances();
  const total = Array.from(bal.values()).reduce((a, b) => a + b, 0);
  $('#totalAll').textContent = money(total);
  $('#heroChips').innerHTML = KIND_ORDER.map(k => {
    const v = S.accounts.filter(a => a.kind === k).reduce((s, a) => s + (bal.get(a.id) || 0), 0);
    return `<span class="hchip">${KINDS[k].name}: ${money(v)}</span>`;
  }).join('');

  const ordered = S.accounts.slice().sort((a, b) => a.position - b.position);
  let html = '';
  for (const k of KIND_ORDER) {
    const group = ordered.filter(a => a.kind === k);
    if (!group.length) continue;
    const gt = group.reduce((s, a) => s + (bal.get(a.id) || 0), 0);
    html += `<div class="agroup"><div class="ghead ${k}"><span class="gi">${svg(KINDS[k].icon)}</span>${KINDS[k].name}
      <span class="cnt">${group.length}</span><span class="gt num">${money(gt)}</span></div>
      <div class="sortable" data-sort="accounts">`;
    html += group.map(a => {
      const gi = ordered.findIndex(x => x.id === a.id);
      const b = bal.get(a.id) || 0;
      return `<div class="acc" data-id="${a.id}">
        <span class="handle" data-drag="1"></span>
        <span class="cd" style="background:${a.color}"></span>
        <span class="info"><span class="nm">${esc(a.name)}</span>${a.description ? `<span class="ds">${esc(a.description)}</span>` : ''}</span>
        <span class="bal num ${b < 0 ? 'neg' : ''}">${money(b)}</span>
        <span class="aa">
          <button class="ib up" data-act="move-acc" data-id="${a.id}" data-d="-1" ${gi === 0 ? 'disabled' : ''}>${svg('up')}</button>
          <button class="ib down" data-act="move-acc" data-id="${a.id}" data-d="1" ${gi === ordered.length - 1 ? 'disabled' : ''}>${svg('down')}</button>
          <button class="ib" data-act="edit-acc" data-id="${a.id}">${svg('edit')}</button>
          <button class="ib del" data-act="del-acc" data-id="${a.id}">${svg('trash')}</button>
        </span></div>`;
    }).join('');
    html += `</div></div>`;
  }
  $('#accountsList').innerHTML = html || `<div class="card empty"><b>Счетов пока нет</b>Добавьте карту, наличные или накопительный счёт.</div>`;
  bindSortables();
}

function accountModal(id) {
  const a = id ? accById(id) : null;
  const bal = balances();
  let kind = a?.kind || 'card', color = a?.color || PALETTE[S.accounts.length % PALETTE.length];
  modal(`<h3>${a ? 'Изменить счёт' : 'Новый счёт'}</h3>
    <div class="kind-sel">${KIND_ORDER.map(k => `<button type="button" class="kind ${k === kind ? 'on' : ''}" data-kind="${k}">${svg(KINDS[k].icon)}${KINDS[k].name}</button>`).join('')}</div>
    <div class="f-grid">
      <div class="field full"><label>Название</label><input id="mName" value="${esc(a?.name || '')}" placeholder="Например, Т-Банк · семейная"></div>
      <div class="field full"><label>Описание</label><input id="mDesc" value="${esc(a?.description || '')}" placeholder="Для чего этот счёт"></div>
      <div class="field full"><label>Текущий баланс, ₽</label><input id="mBal" class="amount-in" type="text" inputmode="decimal" value="${a ? (bal.get(a.id) / 100).toFixed(2).replace('.', ',') : ''}" placeholder="0,00"></div>
    </div>
    <label style="display:block;font-size:10px;letter-spacing:.6px;text-transform:uppercase;color:var(--dim);margin-top:12px">Цвет</label>
    <div class="swatches">${PALETTE.map(c => `<button type="button" class="sw ${c === color ? 'on' : ''}" data-c="${c}" style="background:${c}"></button>`).join('')}</div>
    <div class="modal-actions"><button class="m-cancel" data-act="modal-close">Отмена</button><button class="m-ok" data-act="modal-close" id="mSave">Сохранить</button></div>`,
    root => {
      root.querySelectorAll('.kind').forEach(b => b.onclick = () => { kind = b.dataset.kind; root.querySelectorAll('.kind').forEach(x => x.classList.toggle('on', x === b)); });
      root.querySelectorAll('.sw').forEach(b => b.onclick = () => { color = b.dataset.c; root.querySelectorAll('.sw').forEach(x => x.classList.toggle('on', x === b)); });
      $('#mSave', root).onclick = () => {
        const name = $('#mName', root).value.trim();
        if (!name) { toast('Введите название счёта', 'bad'); return; }
        const description = $('#mDesc', root).value.trim();
        const target = parseMoney($('#mBal', root).value);
        const val = Number.isFinite(target) ? target : 0;
        if (a) {
          const cur = bal.get(a.id) || 0;
          a.opening += val - cur; a.name = name; a.description = description; a.kind = kind; a.color = color;
          touch(a); Cloud.queue('accounts', 'upsert', a);
        } else {
          const na = { id: uid(), name, description, kind, color, opening: val, position: S.accounts.length, updatedAt: Date.now() };
          S.accounts.push(na); Cloud.queue('accounts', 'upsert', na);
        }
        modalClose(); commit(a ? 'Счёт обновлён' : 'Счёт добавлен');
      };
    });
}

function deleteAccount(id) {
  const a = accById(id); if (!a) return;
  const linked = S.transactions.filter(t => t.accountId === id || t.fromId === id || t.toId === id);
  if (S.accounts.length === 1) { toast('Должен остаться хотя бы один счёт', 'bad'); return; }
  confirmModal({
    title: `Удалить «${a.name}»?`,
    text: linked.length ? `К счёту привязано <b>${linked.length}</b> операций. Они будут удалены вместе со счётом — действие можно отменить сразу после удаления.` : 'Операций по счёту нет. Действие можно отменить.',
    ok: linked.length ? `Удалить счёт и ${linked.length} операций` : 'Удалить счёт',
    danger: true,
    onOk: () => {
      const pos = S.accounts.findIndex(x => x.id === id);
      const ids = linked.map(t => t.id);
      S.accounts.splice(pos, 1);
      S.transactions = S.transactions.filter(t => !ids.includes(t.id));
      Cloud.queue('accounts', 'delete', { id }); ids.forEach(i => Cloud.queue('transactions', 'delete', { id: i }));
      reindex(S.accounts);
      commit('Счёт удалён', () => {
        S.accounts.splice(pos, 0, a); Cloud.queue('accounts', 'upsert', a);
        linked.forEach(t => { S.transactions.push(t); Cloud.queue('transactions', 'upsert', t); });
        reindex(S.accounts); commit();
      });
    }
  });
}
function reindex(arr) { arr.forEach((x, i) => { x.position = i; touch(x); }); }

/* ============================ рендер: категории ============================ */
function renderCats() {
  ['expense', 'income'].forEach(type => {
    const list = catsOf(type);
    $('#cats-' + type).innerHTML = list.map((c, i) => `
      <div class="cat" data-id="${c.id}">
        <span class="handle" data-drag="1"></span>
        <span class="nm"><span class="swatch" style="display:inline-block;background:${c.color};margin-right:7px"></span>${esc(c.name)}</span>
        <span class="aa">
          <button class="ib up" data-act="move-cat" data-id="${c.id}" data-d="-1" ${i === 0 ? 'disabled' : ''}>${svg('up')}</button>
          <button class="ib down" data-act="move-cat" data-id="${c.id}" data-d="1" ${i === list.length - 1 ? 'disabled' : ''}>${svg('down')}</button>
          <button class="ib" data-act="rename-cat" data-id="${c.id}">${svg('edit')}</button>
          <button class="ib del" data-act="del-cat" data-id="${c.id}">${svg('trash')}</button>
        </span>
      </div>`).join('') || `<div class="empty" style="padding:12px 0">Категорий нет</div>`;
    $('#cats-' + type).classList.add('sortable');
    $('#cats-' + type).dataset.sort = 'cats-' + type;
  });
  bindSortables();
  $('#dataStats').textContent = `${S.transactions.length} операций · ${S.accounts.length} счетов`;
}

function renameCat(id) {
  const c = catById(id); if (!c) return;
  modal(`<h3>Переименовать категорию</h3>
    <div class="field"><label>Название</label><input id="cName" value="${esc(c.name)}"></div>
    <label style="display:block;font-size:10px;letter-spacing:.6px;text-transform:uppercase;color:var(--dim);margin-top:12px">Цвет</label>
    <div class="swatches">${PALETTE.map(p => `<button type="button" class="sw ${p === c.color ? 'on' : ''}" data-c="${p}" style="background:${p}"></button>`).join('')}</div>
    <div class="modal-actions"><button class="m-cancel" data-act="modal-close">Отмена</button><button class="m-ok" id="cSave">Сохранить</button></div>`,
    root => {
      let color = c.color;
      root.querySelectorAll('.sw').forEach(b => b.onclick = () => { color = b.dataset.c; root.querySelectorAll('.sw').forEach(x => x.classList.toggle('on', x === b)); });
      $('#cSave', root).onclick = () => {
        const v = $('#cName', root).value.trim();
        if (!v) { toast('Название не может быть пустым', 'bad'); return; }
        c.name = v; c.color = color; touch(c); Cloud.queue('categories', 'upsert', c);
        modalClose(); commit('Категория обновлена');
      };
    });
}

function deleteCat(id) {
  const c = catById(id); if (!c) return;
  const used = S.transactions.filter(t => t.categoryId === id);
  const others = catsOf(c.type).filter(x => x.id !== id);
  if (!others.length) { toast('Нужна хотя бы одна категория', 'bad'); return; }
  confirmModal({
    title: `Удалить «${c.name}»?`,
    text: used.length ? `Категория используется в <b>${used.length}</b> операциях. Выберите, куда их перенести.` : 'Категория не используется.',
    ok: 'Удалить категорию', danger: true,
    extra: used.length ? `<div class="field"><label>Перенести операции в</label><select id="reassign">${others.map(o => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select></div>` : '',
    onOk: root => {
      const to = used.length ? $('#reassign', root).value : null;
      const prev = used.map(t => t.id);
      used.forEach(t => { t.categoryId = to; updTx(t); });
      const pos = S.categories.findIndex(x => x.id === id);
      S.categories.splice(pos, 1); Cloud.queue('categories', 'delete', { id });
      reindex(catsOf(c.type));
      commit('Категория удалена', () => {
        S.categories.splice(pos, 0, c); Cloud.queue('categories', 'upsert', c);
        prev.forEach(tid => { const t = S.transactions.find(x => x.id === tid); if (t) { t.categoryId = id; updTx(t); } });
        reindex(catsOf(c.type)); commit();
      });
    }
  });
}

/* ============================ графики (SVG) ============================ */
function tipFor(box) {
  let tip = box.querySelector('.tip');
  if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; box.appendChild(tip); }
  return tip;
}
function showTip(box, x, y, html) {
  const tip = tipFor(box);
  tip.innerHTML = html; tip.classList.add('on');
  const r = box.getBoundingClientRect();
  tip.style.left = clamp(x, 60, r.width - 60) + 'px';
  tip.style.top = clamp(y, 34, r.height) + 'px';
}
const hideTip = box => { const t = box.querySelector('.tip'); if (t) t.classList.remove('on'); };

function drawDonut() {
  const box = $('#donut'); if (!box) return;
  const { from, to } = rangeDays();
  const rows = S.transactions.filter(t => t.type === 'expense' && t.day >= from && t.day <= to);
  const map = new Map();
  rows.forEach(t => map.set(t.categoryId, (map.get(t.categoryId) || 0) + t.amount));
  const data = Array.from(map.entries()).map(([id, v]) => ({ id, v, c: catById(id) })).sort((a, b) => b.v - a.v);
  const total = data.reduce((s, d) => s + d.v, 0);
  $('#donutSub').textContent = rangeDays().label;

  if (!total) {
    box.innerHTML = `<div class="empty" style="padding:28px 0"><b>Нет расходов</b>За выбранный период трат не было.</div>`;
    $('#donutLegend').innerHTML = ''; return;
  }
  const R = 78, CX = 100, CY = 100, SW = 26, GAP = data.length > 1 ? 0.022 : 0;
  let a = -Math.PI / 2, paths = '';
  data.forEach((d, i) => {
    const frac = d.v / total, a1 = a + frac * Math.PI * 2 - GAP;
    const large = (a1 - a) > Math.PI ? 1 : 0;
    const p = (ang) => [CX + R * Math.cos(ang), CY + R * Math.sin(ang)];
    const [x0, y0] = p(a), [x1, y1] = p(a1);
    paths += `<path class="seg-arc" data-i="${i}" d="M${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}"
      fill="none" stroke="${d.c?.color || PALETTE[i % PALETTE.length]}" stroke-width="${SW}" stroke-linecap="butt"/>`;
    a += frac * Math.PI * 2;
  });
  box.innerHTML = `<svg viewBox="0 0 200 200" class="donut-svg" style="max-height:210px">
    <circle cx="100" cy="100" r="${R}" fill="none" stroke="var(--line-soft)" stroke-width="${SW}"/>
    ${paths}
    <text x="100" y="94" text-anchor="middle" class="axis" style="font-size:9px;letter-spacing:1px">ВСЕГО</text>
    <text x="100" y="112" text-anchor="middle" id="donutCenter" style="fill:var(--text);font-family:'Space Grotesk';font-size:15px;font-weight:700">${short(total)} ₽</text>
  </svg>`;
  $('#donutLegend').innerHTML = data.map((d, i) => {
    const pc = (d.v / total * 100);
    return `<div class="lg" data-i="${i}"><span class="cd" style="background:${d.c?.color || PALETTE[i % PALETTE.length]}"></span>
      <span class="nm">${esc(d.c?.name || 'Без категории')}</span><span class="vl">${money(d.v)}</span><span class="pc">${pc.toFixed(1)}%</span></div>`;
  }).join('');

  const svgEl = box.querySelector('svg'), center = box.querySelector('#donutCenter');
  const hot = i => {
    svgEl.classList.toggle('dim', i !== null);
    $$('.seg-arc', svgEl).forEach(p => p.classList.toggle('hot', +p.dataset.i === i));
    $$('.lg', $('#donutLegend')).forEach(l => l.style.background = (+l.dataset.i === i) ? 'var(--ink-700)' : '');
    center.textContent = i === null ? short(total) + ' ₽' : short(data[i].v) + ' ₽';
  };
  $$('.seg-arc', svgEl).forEach(p => {
    p.addEventListener('pointerenter', () => hot(+p.dataset.i));
    p.addEventListener('pointermove', e => {
      const d = data[+p.dataset.i], r = box.getBoundingClientRect();
      showTip(box, e.clientX - r.left, e.clientY - r.top, `<b>${esc(d.c?.name || 'Без категории')}</b>${money(d.v)} · ${(d.v / total * 100).toFixed(1)}%`);
    });
    p.addEventListener('pointerleave', () => { hot(null); hideTip(box); });
  });
  $$('.lg', $('#donutLegend')).forEach(l => {
    l.addEventListener('pointerenter', () => hot(+l.dataset.i));
    l.addEventListener('pointerleave', () => hot(null));
    l.addEventListener('click', () => { ui.fCategory = data[+l.dataset.i].id; setView('ops'); renderAll(); });
  });
}

function drawBars() {
  const box = $('#bars'); if (!box) return;
  const ms = monthsBack(12);
  const inc = ms.map(m => sum(S.transactions.filter(t => t.type === 'income' && monthKey(t.day) === m.key), t => t.amount));
  const exp = ms.map(m => sum(S.transactions.filter(t => t.type === 'expense' && monthKey(t.day) === m.key), t => t.amount));
  const max = Math.max(1, ...inc, ...exp);
  const W = 720, H = 250, PL = 52, PB = 26, PT = 12;
  const iw = (W - PL - 8) / 12, bw = Math.min(15, iw / 2.6);
  const y = v => PT + (H - PT - PB) * (1 - v / max);
  let grid = '', ticks = '';
  for (let i = 0; i <= 4; i++) {
    const v = max * i / 4, yy = y(v);
    grid += `<line class="grid-line" x1="${PL}" y1="${yy.toFixed(1)}" x2="${W - 6}" y2="${yy.toFixed(1)}"/>`;
    ticks += `<text class="axis" x="${PL - 8}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${short(v)}</text>`;
  }
  let bars = '', labels = '';
  ms.forEach((m, i) => {
    const cx = PL + iw * i + iw / 2;
    const hi = Math.max(2, (H - PT - PB) * inc[i] / max), he = Math.max(2, (H - PT - PB) * exp[i] / max);
    bars += `<g class="bargroup" data-i="${i}">
      <rect x="${(cx - bw - 2).toFixed(1)}" y="${(H - PB - hi).toFixed(1)}" width="${bw}" height="${hi.toFixed(1)}" rx="4" fill="var(--mint)" class="bar-r"/>
      <rect x="${(cx + 2).toFixed(1)}" y="${(H - PB - he).toFixed(1)}" width="${bw}" height="${he.toFixed(1)}" rx="4" fill="var(--coral)" class="bar-r"/>
      <rect x="${(cx - iw / 2).toFixed(1)}" y="${PT}" width="${iw.toFixed(1)}" height="${H - PT - PB}" fill="transparent"/>
    </g>`;
    labels += `<text class="axis" x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(m.label)}</text>`;
  });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:100%">${grid}${ticks}${bars}${labels}</svg>
    <div style="display:flex;gap:14px;margin-top:8px;font-size:11px;color:var(--muted)">
      <span><i style="display:inline-block;width:9px;height:9px;border-radius:3px;background:var(--mint);margin-right:6px"></i>Доходы</span>
      <span><i style="display:inline-block;width:9px;height:9px;border-radius:3px;background:var(--coral);margin-right:6px"></i>Расходы</span></div>`;
  $$('.bargroup', box).forEach(g => {
    g.addEventListener('pointermove', e => {
      const i = +g.dataset.i, r = box.getBoundingClientRect();
      $$('.bargroup', box).forEach(x => x.classList.toggle('hot', x === g));
      showTip(box, e.clientX - r.left, e.clientY - r.top, `<b>${monthLabel(ms[i].key, true)}</b>Доход ${money(inc[i])}<br>Расход ${money(exp[i])}`);
    });
    g.addEventListener('pointerleave', () => { g.classList.remove('hot'); hideTip(box); });
    g.addEventListener('click', () => { ui.period = ms[+g.dataset.i].key; setView('ops'); renderAll(); });
  });
}

function drawSavings() {
  const box = $('#savings'); if (!box) return;
  const ids = S.accounts.filter(a => a.kind === 'savings').map(a => a.id);
  const ms = monthsBack(12);
  const vals = ms.map(m => ids.reduce((s, id) => s + balanceAt(id, m.end), 0));
  const now = vals[vals.length - 1] || 0, first = vals[0] || 0;
  const delta = now - first;
  $('#savSub').innerHTML = ids.length ? `${ids.length} счетов · <span style="color:${delta >= 0 ? 'var(--ok)' : 'var(--bad)'}">${delta >= 0 ? '+' : '−'}${money(Math.abs(delta))} за год</span>` : 'нет счетов накоплений';
  if (!ids.length) { box.innerHTML = `<div class="empty" style="padding:26px 0"><b>Нет накопительных счетов</b>Создайте счёт типа «Накопления» на вкладке «Счета».</div>`; return; }
  const max = Math.max(1, ...vals), min = Math.min(...vals, 0);
  const W = 560, H = 230, PL = 50, PB = 24, PT = 14;
  const x = i => PL + (W - PL - 10) * (i / (ms.length - 1));
  const y = v => PT + (H - PT - PB) * (1 - (v - min) / (max - min || 1));
  const pts = vals.map((v, i) => [x(i), y(v)]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const area = `${line} L${x(ms.length - 1).toFixed(1)} ${H - PB} L${PL} ${H - PB} Z`;
  let grid = '';
  for (let i = 0; i <= 3; i++) {
    const v = min + (max - min) * i / 3, yy = y(v);
    grid += `<line class="grid-line" x1="${PL}" y1="${yy.toFixed(1)}" x2="${W - 10}" y2="${yy.toFixed(1)}"/>
             <text class="axis" x="${PL - 8}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${short(v)}</text>`;
  }
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:100%">
    <defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#a98bff" stop-opacity=".45"/><stop offset="1" stop-color="#a98bff" stop-opacity="0"/></linearGradient></defs>
    ${grid}<path d="${area}" fill="url(#sg)"/>
    <path d="${line}" fill="none" stroke="var(--violet)" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
    ${pts.map((p, i) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3" fill="var(--violet)" data-i="${i}"/>`).join('')}
    ${ms.map((m, i) => i % 2 === 0 || i === ms.length - 1 ? `<text class="axis" x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(m.label)}</text>` : '').join('')}
    <rect id="savHit" x="${PL}" y="0" width="${W - PL}" height="${H - PB}" fill="transparent"/>
    <line id="savCross" x1="0" y1="${PT}" x2="0" y2="${H - PB}" stroke="var(--violet)" stroke-width="1" opacity="0"/>
  </svg>`;
  const hit = $('#savHit', box), cross = $('#savCross', box);
  hit.addEventListener('pointermove', e => {
    const r = box.getBoundingClientRect();
    const rel = (e.clientX - r.left) / r.width * W;
    let i = 0, best = 1e9;
    pts.forEach((p, k) => { const d = Math.abs(p[0] - rel); if (d < best) { best = d; i = k; } });
    cross.setAttribute('x1', pts[i][0]); cross.setAttribute('x2', pts[i][0]); cross.setAttribute('opacity', '.5');
    showTip(box, pts[i][0] / W * r.width, pts[i][1] / H * r.height, `<b>${monthLabel(ms[i].key, true)}</b>${money(vals[i])}`);
  });
  hit.addEventListener('pointerleave', () => { cross.setAttribute('opacity', '0'); hideTip(box); });
}

function renderAlloc() {
  const bal = balances();
  const rows = S.accounts.map(a => ({ a, v: bal.get(a.id) || 0 })).sort((x, y) => y.v - x.v);
  const total = rows.reduce((s, r) => s + Math.max(0, r.v), 0) || 1;
  $('#alloc').innerHTML = rows.map(r => `
    <div style="margin-bottom:11px">
      <div class="mini-row"><span class="cd" style="background:${r.a.color}"></span>
        <span class="nm">${esc(r.a.name)}</span><span class="vl num">${money(r.v)}</span></div>
      <div class="bar-track"><div class="bar-fill" style="width:${clamp(r.v / total * 100, 0, 100).toFixed(1)}%;background:linear-gradient(90deg,${r.a.color},${r.a.color}88)"></div></div>
      <div style="font-size:10.5px;color:var(--dim);margin-top:3px">${KINDS[r.a.kind].name} · ${(r.v / total * 100).toFixed(1)}% средств</div>
    </div>`).join('');
}

function renderAnalytics() {
  const R = [{ k: 'month', n: 'Этот месяц' }, { k: 'prev', n: 'Прошлый месяц' }, { k: 'year', n: 'Этот год' }, { k: 'all', n: 'Всё время' }];
  $('#rangeRow').innerHTML = R.map(r => `<button class="vchip ${ui.range === r.k ? 'on' : ''}" data-act="range" data-k="${r.k}">${r.n}</button>`).join('');
  const { from, to, label } = rangeDays();
  const rows = S.transactions.filter(t => t.day >= from && t.day <= to);
  const inc = sum(rows.filter(t => t.type === 'income'), t => t.amount);
  const exp = sum(rows.filter(t => t.type === 'expense'), t => t.amount);
  const net = inc - exp;
  const rate = inc ? Math.round(net / inc * 100) : 0;
  const months = new Set(rows.map(t => monthKey(t.day))).size || 1;
  $('#anKpis').innerHTML = `
    <div class="kpi neg" style="--k:var(--coral)"><span>Расходы · ${esc(label)}</span><b class="num">${money(exp)}</b><i>${money(Math.round(exp / months))} в месяц</i></div>
    <div class="kpi pos" style="--k:var(--mint)"><span>Доходы · ${esc(label)}</span><b class="num">${money(inc)}</b><i>${money(Math.round(inc / months))} в месяц</i></div>
    <div class="kpi ${net >= 0 ? 'pos' : 'neg'}" style="--k:var(--violet)"><span>Сбережено</span><b class="num">${net >= 0 ? '+' : '−'}${money(Math.abs(net))}</b><i>за период</i></div>
    <div class="kpi" style="--k:var(--amber)"><span>Норма сбережений</span><b class="num">${rate}%</b><i>${rate >= 20 ? 'отличный темп' : rate >= 10 ? 'хороший темп' : 'стоит усилить'}</i></div>`;
  const top = rows.filter(t => t.type === 'expense').sort((a, b) => b.amount - a.amount).slice(0, 7);
  $('#topSub').textContent = label;
  $('#topList').innerHTML = top.length ? top.map((t, i) => `
    <div class="top-item" data-act="open-tx" data-id="${t.id}" style="cursor:pointer">
      <span class="rk">${i + 1}</span>
      <span class="nm">${esc(catById(t.categoryId)?.name || 'Без категории')}<br><i>${esc(t.comment || accById(t.accountId)?.name || '')}</i></span>
      <span class="vl num">${money(t.amount)}</span></div>`).join('') : `<div class="empty" style="padding:20px 0">Расходов за период нет</div>`;
  drawDonut(); drawBars(); drawSavings(); renderAlloc();
}

/* ============================ drawer ============================ */
function openDrawer(id, edit) {
  const t = S.transactions.find(x => x.id === id); if (!t) return;
  ui.drawerTx = id; ui.drawerEdit = !!edit;
  const d = $('#drawer');
  const c = catById(t.categoryId);
  const title = t.type === 'transfer' ? 'Перевод между счетами' : (c?.name || 'Без категории');
  if (edit) {
    d.innerHTML = `<div class="dr-head"><h3 style="font-family:'Space Grotesk';font-size:17px">Изменить операцию</h3>
      <button class="dr-close" data-act="close-drawer"></button></div>
      <div class="seg" data-seg="e">${['expense', 'income', 'transfer'].map(k => `<button type="button" data-act="set-type" data-prefix="e" data-type="${k}">${k === 'expense' ? 'Расход' : k === 'income' ? 'Доход' : 'Перевод'}</button>`).join('')}</div>
      <div id="eFields">${txFields('e', t)}</div>
      <div class="dr-actions"><button class="ghost-btn" data-act="cancel-edit">Отмена</button><button class="btn-primary" style="flex:1" data-act="save-edit">Сохранить</button></div>`;
    const root = $('#eFields'); root.dataset.type = t.type;
    fillForm(root, 'e', t);
  } else {
    const rows = [
      ['Дата', new Date(t.day + 'T00:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long' })],
      t.type === 'transfer' ? ['Со счёта', accById(t.fromId)?.name || '—'] : ['Счёт', accById(t.accountId)?.name || '—'],
      t.type === 'transfer' ? ['На счёт', accById(t.toId)?.name || '—'] : ['Категория', c?.name || '—'],
      ['Комментарий', t.comment || '—'],
      ['Создано', stamp(t.createdAt)],
      ['Изменено', stamp(t.updatedAt)]
    ];
    d.innerHTML = `<div class="dr-head"><div><span class="badge ${t.type}">${t.type === 'income' ? 'Доход' : t.type === 'expense' ? 'Расход' : 'Перевод'}</span>
      <div class="dr-amount" style="color:${t.type === 'income' ? 'var(--ok)' : t.type === 'expense' ? 'var(--bad)' : 'var(--info)'};margin-top:8px">${signed(t.amount, t.type)}</div>
      <div style="font-size:13px;color:var(--muted);margin-top:4px">${esc(title)}</div></div>
      <button class="dr-close" data-act="close-drawer"></button></div>
      <div class="dr-rows">${rows.map(([k, v]) => `<div class="dr-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
      <div class="dr-actions">
        <button class="ghost-btn" data-act="edit-tx" data-id="${t.id}">Изменить</button>
        <button class="ghost-btn" data-act="dup-tx" data-id="${t.id}">Дублировать</button>
        <button class="ghost-btn danger" data-act="del-tx" data-id="${t.id}">Удалить</button>
      </div>`;
  }
  d.classList.add('on'); d.setAttribute('aria-hidden', 'false');
  $('#drawerScrim').classList.add('on');
}
function closeDrawer() {
  $('#drawer').classList.remove('on'); $('#drawer').setAttribute('aria-hidden', 'true');
  $('#drawerScrim').classList.remove('on'); ui.drawerTx = null; ui.drawerEdit = false;
}

/* ============================ drag & drop ============================ */
let drag = null;
function bindSortables() {
  $$('.sortable').forEach(host => {
    if (host.dataset.bound) return;
    host.dataset.bound = '1';
    host.addEventListener('pointerdown', e => {
      const h = e.target.closest('[data-drag]'); if (!h) return;
      const item = h.closest('[data-id]'); if (!item) return;
      e.preventDefault();
      const r = item.getBoundingClientRect();
      const ghost = item.cloneNode(true);
      ghost.classList.add('ghost'); ghost.style.width = r.width + 'px';
      ghost.style.left = r.left + 'px'; ghost.style.top = r.top + 'px';
      document.body.appendChild(ghost);
      item.classList.add('dragging');
      drag = { host, item, ghost, dy: e.clientY - r.top, dx: e.clientX - r.left, id: item.dataset.id, kind: host.dataset.sort };
      h.setPointerCapture?.(e.pointerId);
      window.addEventListener('pointermove', onDragMove);
      window.addEventListener('pointerup', onDragEnd, { once: true });
    });
  });
}
function onDragMove(e) {
  if (!drag) return;
  drag.ghost.style.top = (e.clientY - drag.dy) + 'px';
  drag.ghost.style.left = (e.clientX - drag.dx) + 'px';
  const sibs = Array.from(drag.host.children).filter(n => n.dataset.id && n !== drag.item);
  let target = null;
  for (const s of sibs) {
    const r = s.getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) { target = s; break; }
  }
  if (target) drag.host.insertBefore(drag.item, target);
  else drag.host.appendChild(drag.item);
}
function onDragEnd() {
  window.removeEventListener('pointermove', onDragMove);
  if (!drag) return;
  const { host, item, ghost, kind } = drag;
  ghost.remove(); item.classList.remove('dragging');
  const ids = Array.from(host.children).filter(n => n.dataset.id).map(n => n.dataset.id);
  if (kind === 'accounts') {
    const map = new Map(S.accounts.map(a => [a.id, a]));
    const rest = S.accounts.filter(a => !ids.includes(a.id));
    const reordered = ids.map(i => map.get(i)).filter(Boolean);
    const merged = [];
    let k = 0;
    S.accounts.forEach(a => { merged.push(ids.includes(a.id) ? reordered[k++] : a); });
    S.accounts = merged.filter(Boolean).concat(rest.filter(a => !merged.includes(a)));
    reindex(S.accounts); S.accounts.forEach(a => Cloud.queue('accounts', 'upsert', a));
  } else {
    const type = kind.endsWith('income') ? 'income' : 'expense';
    const list = catsOf(type);
    const map = new Map(list.map(c => [c.id, c]));
    ids.forEach((id, i) => { const c = map.get(id); if (c) { c.position = i; touch(c); Cloud.queue('categories', 'upsert', c); } });
  }
  drag = null;
  commit('Порядок сохранён');
}

/* ============================ Supabase ============================ */
const Cloud = {
  client: null, session: null, householdId: null, busy: false, error: null, lastSync: 0,
  outbox: [], channel: null, lib: null,
  cfg() { try { return JSON.parse(localStorage.getItem(CFG) || 'null'); } catch (e) { return null; } },
  setCfg(c) { localStorage.setItem(CFG, JSON.stringify(c)); },
  loadOutbox() { try { this.outbox = JSON.parse(localStorage.getItem(OUT) || '[]'); } catch (e) { this.outbox = []; } },
  saveOutbox() { localStorage.setItem(OUT, JSON.stringify(this.outbox.slice(-400))); },
  queue(table, op, row) {
    if (!this.householdId) return;
    this.outbox = this.outbox.filter(o => !(o.table === table && o.id === row.id));
    this.outbox.push({ table, op, id: row.id, row: op === 'upsert' ? serialize(table, row, this.householdId) : null, t: Date.now() });
    this.saveOutbox(); renderChip();
  },
  flushSoon: null,
  async init() {
    this.loadOutbox();
    const cfg = this.cfg();
    if (!cfg?.url || !cfg?.key) { renderChip(); renderSync(); return; }
    try {
      this.lib = this.lib || await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm');
      this.client = this.lib.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
      const { data } = await this.client.auth.getSession();
      this.session = data.session;
      this.client.auth.onAuthStateChange((_e, s) => { this.session = s; renderChip(); renderSync(); if (s) this.afterAuth(); });
      if (this.session) await this.afterAuth();
    } catch (e) {
      this.error = 'Не удалось загрузить Supabase'; console.warn(e);
    }
    renderChip(); renderSync();
  },
  async afterAuth() {
    if (!this.session) return;
    this.householdId = S.householdId || null;
    if (!this.householdId) {
      const { data } = await this.client.from('household_members').select('household_id').limit(1);
      if (data?.length) { this.householdId = data[0].household_id; S.householdId = this.householdId; persist(); }
    }
    if (this.householdId) { this.subscribe(); await this.flush(); }
    renderChip(); renderSync(); renderTop();
  },
  async createHousehold(name) {
    const { data, error } = await this.client.rpc('create_household', { hname: name || 'Семья' });
    if (error) throw error;
    this.householdId = data; S.householdId = data; persist();
    this.subscribe(); await this.pushAll();
  },
  async joinHousehold(id) {
    const { data, error } = await this.client.rpc('join_household', { hid: id });
    if (error) throw error;
    if (!data) throw new Error('Семья не найдена');
    this.householdId = id; S.householdId = id; persist();
    this.subscribe(); await this.pull();
  },
  subscribe() {
    if (!S.prefs.realtime || !this.client || !this.householdId) return;
    if (this.channel) this.client.removeChannel(this.channel);
    const reload = debounce(() => this.pull(true), 500);
    this.channel = this.client.channel('budget-' + this.householdId);
    ['accounts', 'categories', 'transactions'].forEach(t => {
      this.channel.on('postgres_changes', { event: '*', schema: 'public', table: t, filter: 'household_id=eq.' + this.householdId }, reload);
    });
    this.channel.subscribe();
  },
  async pushAll() {
    if (!this.client || !this.householdId) return;
    this.busy = true; this.error = null; renderChip();
    try {
      for (const [table, rows] of [['accounts', S.accounts], ['categories', S.categories], ['transactions', S.transactions]]) {
        const payload = rows.map(r => serialize(table, r, this.householdId));
        for (let i = 0; i < payload.length; i += 200) {
          const { error } = await this.client.from(table).upsert(payload.slice(i, i + 200));
          if (error) throw error;
        }
      }
      this.outbox = []; this.saveOutbox(); this.lastSync = Date.now();
      toast('Локальные данные отправлены в облако');
    } catch (e) { this.error = e.message; toast('Ошибка выгрузки: ' + e.message, 'bad'); }
    this.busy = false; renderChip(); renderSync();
  },
  async pull(silent) {
    if (!this.client || !this.householdId) return;
    this.busy = true; renderChip();
    try {
      const [a, c, t] = await Promise.all([
        this.client.from('accounts').select('*').eq('household_id', this.householdId),
        this.client.from('categories').select('*').eq('household_id', this.householdId),
        this.client.from('transactions').select('*').eq('household_id', this.householdId).order('day', { ascending: false })
      ]);
      if (a.error || c.error || t.error) throw (a.error || c.error || t.error);
      if (!a.data.length && !t.data.length) { this.busy = false; renderChip(); if (!silent) await this.pushAll(); return; }
      S.accounts = a.data.map(deserializeAccount);
      S.categories = c.data.map(deserializeCategory);
      S.transactions = t.data.map(deserializeTx);
      this.lastSync = Date.now(); this.error = null; persist(); renderAll();
      if (!silent) toast('Данные загружены из облака');
    } catch (e) { this.error = e.message; if (!silent) toast('Ошибка загрузки: ' + e.message, 'bad'); }
    this.busy = false; renderChip(); renderSync();
  },
  async flush() {
    if (!this.client || !this.householdId || !this.outbox.length || !navigator.onLine) return;
    const batch = this.outbox.slice(0, 120);
    this.busy = true; renderChip();
    try {
      for (const table of ['accounts', 'categories', 'transactions']) {
        const ups = batch.filter(o => o.table === table && o.op === 'upsert').map(o => o.row);
        const dels = batch.filter(o => o.table === table && o.op === 'delete').map(o => o.id);
        if (ups.length) { const { error } = await this.client.from(table).upsert(ups); if (error) throw error; }
        if (dels.length) { const { error } = await this.client.from(table).delete().in('id', dels); if (error) throw error; }
      }
      const done = new Set(batch.map(o => o.table + o.id));
      this.outbox = this.outbox.filter(o => !done.has(o.table + o.id));
      this.saveOutbox(); this.lastSync = Date.now(); this.error = null;
    } catch (e) { this.error = e.message; }
    this.busy = false; renderChip(); renderSync();
  },
  async signIn(email) {
    const { error } = await this.client.auth.signInWithOtp({ email, options: { emailRedirectTo: location.href.split('#')[0].split('?')[0] } });
    if (error) throw error;
  },
  async signOut() {
    if (this.channel) { this.client.removeChannel(this.channel); this.channel = null; }
    await this.client.auth.signOut();
    this.session = null; this.householdId = null; S.householdId = null; persist();
    renderChip(); renderSync(); renderTop();
  }
};
Cloud.flushSoon = debounce(() => Cloud.flush(), 900);

function serialize(table, r, hid) {
  const base = { id: r.id, household_id: hid, updated_at: r.updatedAt || Date.now() };
  if (table === 'accounts') return Object.assign(base, { name: r.name, description: r.description || '', kind: r.kind, opening: r.opening, color: r.color, position: r.position });
  if (table === 'categories') return Object.assign(base, { type: r.type, name: r.name, color: r.color, position: r.position });
  return Object.assign(base, {
    type: r.type, amount: r.amount, account_id: r.accountId || null, from_id: r.fromId || null, to_id: r.toId || null,
    category_id: r.categoryId || null, day: r.day, comment: r.comment || '', created_at: r.createdAt || Date.now()
  });
}
const deserializeAccount = r => ({ id: r.id, name: r.name, description: r.description || '', kind: r.kind || 'card', opening: +r.opening || 0, color: r.color, position: r.position || 0, updatedAt: +r.updated_at || 0 });
const deserializeCategory = r => ({ id: r.id, type: r.type, name: r.name, color: r.color, position: r.position || 0, updatedAt: +r.updated_at || 0 });
const deserializeTx = r => ({ id: r.id, type: r.type, amount: +r.amount || 0, accountId: r.account_id, fromId: r.from_id, toId: r.to_id, categoryId: r.category_id, day: r.day, comment: r.comment || '', createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0 });

function renderSync() {
  const host = $('#syncBody'); if (!host) return;
  const cfg = Cloud.cfg();
  $('#cloudState').textContent = Cloud.session ? (Cloud.householdId ? 'семья подключена' : 'вход выполнен') : (cfg ? 'ожидает входа' : 'не подключено');
  if (!cfg) {
    host.innerHTML = `
      <p class="fineprint" style="margin:0 0 12px">Приложение работает офлайн и хранит данные в браузере. Подключите Supabase, чтобы бюджет стал общим для семьи и синхронизировался между телефоном и ноутбуком.</p>
      <div class="sync-form">
        <div class="field"><label>Project URL</label><input id="sbUrl" placeholder="https://xxxx.supabase.co"></div>
        <div class="field"><label>Anon public key</label><input id="sbKey" placeholder="eyJhbGciOi..."></div>
        <button class="btn-primary" data-act="sb-connect" style="height:40px">Подключить</button>
      </div>
      <ol class="steps">
        <li>Создайте бесплатный проект на <code>supabase.com</code>.</li>
        <li>Откройте SQL Editor и выполните файл <code>supabase.sql</code> из проекта.</li>
        <li>В Settings → API скопируйте <code>Project URL</code> и <code>anon public</code> ключ.</li>
        <li>В Authentication → URL Configuration добавьте адрес этого приложения в Redirect URLs.</li>
      </ol>`;
    return;
  }
  if (!Cloud.session) {
    host.innerHTML = `
      <div class="sync-status"><span class="big">Проект подключён</span><span class="sm mono">${esc(cfg.url)}</span></div>
      <div class="sync-form" style="grid-template-columns:1fr auto">
        <div class="field"><label>Электронная почта</label><input id="sbEmail" type="email" placeholder="you@mail.ru"></div>
        <button class="btn-primary" data-act="sb-login" style="height:40px">Отправить ссылку</button>
      </div>
      <p class="fineprint">Пришлём одноразовую ссылку для входа — пароль не нужен. Откройте её на этом устройстве, чтобы завершить вход. Тот же email используйте на втором устройстве.</p>
      <div class="inline-actions" style="margin-top:10px"><button class="ghost-btn danger" data-act="sb-reset">Отключить проект</button></div>`;
    return;
  }
  const email = Cloud.session.user?.email || '';
  if (!Cloud.householdId) {
    host.innerHTML = `
      <div class="sync-status"><span class="big">${esc(email)}</span><span class="sm">вход выполнен</span></div>
      <p class="fineprint" style="margin-bottom:12px">Создайте семью и отправьте текущие данные в облако — или присоединитесь к существующей семье по её коду.</p>
      <div class="sync-form" style="grid-template-columns:1fr auto">
        <div class="field"><label>Название семьи</label><input id="hhName" placeholder="Семья Сергея"></div>
        <button class="btn-primary" data-act="hh-create" style="height:40px">Создать</button>
      </div>
      <div class="sync-form" style="grid-template-columns:1fr auto;margin-top:10px">
        <div class="field"><label>Код семьи для присоединения</label><input id="hhJoin" placeholder="uuid из настроек другого устройства"></div>
        <button class="ghost-btn" data-act="hh-join" style="height:40px">Присоединиться</button>
      </div>
      <div class="inline-actions" style="margin-top:12px"><button class="ghost-btn" data-act="sb-logout">Выйти</button></div>`;
    return;
  }
  host.innerHTML = `
    <div class="sync-status">
      <span class="big">${esc(email)}</span>
      <span class="sm">последняя синхронизация ${stamp(Cloud.lastSync)}</span>
      <span class="sp" style="flex:1"></span>
      <span class="sm">${Cloud.outbox.length ? Cloud.outbox.length + ' в очереди' : 'всё отправлено'}</span>
    </div>
    <div class="field" style="margin-bottom:10px"><label>Код семьи — отправьте супруге</label>
      <div style="display:flex;gap:8px;align-items:center"><span class="mono" style="flex:1">${esc(Cloud.householdId)}</span>
      <button class="ghost-btn" data-act="hh-copy">Копировать</button></div></div>
    <div class="data-actions">
      <button class="ghost-btn" data-act="sb-pull">Загрузить из облака</button>
      <button class="ghost-btn" data-act="sb-push">Отправить локальные</button>
      <button class="ghost-btn" data-act="sb-flush">Отправить очередь</button>
      <button class="ghost-btn danger" data-act="sb-logout">Выйти</button>
    </div>
    ${Cloud.error ? `<p class="fineprint" style="color:var(--bad)">Ошибка: ${esc(Cloud.error)}</p>` : ''}
    <p class="fineprint">Изменения уходят в облако автоматически. Живая синхронизация подтягивает правки с других устройств сразу — переключатель ниже в разделе «Вид и поведение».</p>`;
}

/* ============================ экспорт / импорт ============================ */
function download(name, content, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function exportJSON() {
  download(`budget-${today()}.json`, JSON.stringify(S, null, 2), 'application/json');
  toast('Резервная копия сохранена');
}
async function exportXLSX() {
  const bal = balances();
  const ops = S.transactions.slice().sort((a, b) => b.day.localeCompare(a.day)).map(t => ({
    'Дата': t.day,
    'Тип': t.type === 'income' ? 'Доход' : t.type === 'expense' ? 'Расход' : 'Перевод',
    'Сумма': t.amount / 100,
    'Категория': catById(t.categoryId)?.name || '—',
    'Счёт': t.type === 'transfer' ? `${accById(t.fromId)?.name || '?'} → ${accById(t.toId)?.name || '?'}` : (accById(t.accountId)?.name || ''),
    'Комментарий': t.comment || ''
  }));
  const accs = S.accounts.map(a => ({ 'Счёт': a.name, 'Тип': KINDS[a.kind].name, 'Описание': a.description || '', 'Баланс': (bal.get(a.id) || 0) / 100 }));
  const cats = S.categories.map(c => ({ 'Тип': c.type === 'income' ? 'Доход' : 'Расход', 'Категория': c.name }));
  try {
    const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
    const wb = XLSX.utils.book_new();
    const s1 = XLSX.utils.json_to_sheet(ops); s1['!cols'] = [{ wch: 12 }, { wch: 10 }, { wch: 14 }, { wch: 20 }, { wch: 30 }, { wch: 32 }];
    const s2 = XLSX.utils.json_to_sheet(accs); s2['!cols'] = [{ wch: 26 }, { wch: 14 }, { wch: 30 }, { wch: 16 }];
    const s3 = XLSX.utils.json_to_sheet(cats); s3['!cols'] = [{ wch: 10 }, { wch: 24 }];
    XLSX.utils.book_append_sheet(wb, s1, 'Операции');
    XLSX.utils.book_append_sheet(wb, s2, 'Счета');
    XLSX.utils.book_append_sheet(wb, s3, 'Категории');
    XLSX.writeFile(wb, `budget-${today()}.xlsx`);
    toast('Файл Excel выгружен');
  } catch (e) {
    const csv = '\uFEFF' + [Object.keys(ops[0] || { 'Дата': '' }).join(';')]
      .concat(ops.map(r => Object.values(r).map(v => `"${String(v).replace(/"/g, '""')}"`).join(';'))).join('\n');
    download(`budget-${today()}.csv`, csv, 'text/csv;charset=utf-8');
    toast('Excel-библиотека недоступна — выгружен CSV');
  }
}
function importJSON(file) {
  const fr = new FileReader();
  fr.onload = () => {
    try {
      const d = JSON.parse(fr.result);
      if (!Array.isArray(d.accounts) || !Array.isArray(d.transactions)) throw new Error('неверный формат');
      confirmModal({
        title: 'Заменить данные?', text: `В файле ${d.transactions.length} операций и ${d.accounts.length} счетов. Текущие данные будут заменены.`,
        ok: 'Загрузить', onOk: () => {
          const prev = S;
          S = Object.assign({ views: prev.views, prefs: prev.prefs, householdId: prev.householdId }, d);
          S.categories = d.categories || [];
          commit('Данные загружены', () => { S = prev; commit(); });
        }
      });
    } catch (e) { toast('Не удалось прочитать файл: ' + e.message, 'bad'); }
  };
  fr.readAsText(file);
}

/* ============================ сохранённые виды ============================ */
function saveView() {
  modal(`<h3>Сохранить текущий вид</h3><p>Фильтры, поиск и период сохранятся как быстрый пресет.</p>
    <div class="field"><label>Название</label><input id="vName" placeholder="Например, Продукты наличными"></div>
    <div class="modal-actions"><button class="m-cancel" data-act="modal-close">Отмена</button><button class="m-ok" id="vSave">Сохранить</button></div>`,
    root => {
      $('#vSave', root).onclick = () => {
        const name = $('#vName', root).value.trim();
        if (!name) { toast('Введите название', 'bad'); return; }
        const v = { id: uid(), name, f: { period: ui.period, fType: ui.fType, fAccount: ui.fAccount, fCategory: ui.fCategory, search: ui.search, sort: ui.sort } };
        S.views.push(v); ui.activeView = v.id; modalClose(); commit('Вид сохранён');
      };
    });
}
function applyView(id) {
  const v = S.views.find(x => x.id === id); if (!v) return;
  if (ui.activeView === id) { ui.activeView = null; renderAll(); return; }
  Object.assign(ui, {
    period: v.f.period ?? ui.period, fType: v.f.fType || 'all', fAccount: v.f.fAccount || 'all',
    fCategory: v.f.fCategory || 'all', search: v.f.search || '', sort: v.f.sort || ui.sort, activeView: id
  });
  $('#search').value = ui.search;
  renderAll();
}

/* ============================ общий рендер ============================ */
function renderAll() {
  renderTop(); renderChip(); renderOpsKpis(); renderToolbar(); renderList(); renderSide();
  renderAccounts(); renderCats();
  if (ui.view === 'analytics') renderAnalytics();
  if (ui.view === 'settings') renderSync();
  applyPrefs();
}
function setView(v) {
  ui.view = v;
  $$('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v));
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (v === 'analytics') renderAnalytics();
  if (v === 'settings') { renderCats(); renderSync(); }
}
function applyPrefs() {
  const p = S.prefs;
  const theme = p.theme === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : p.theme;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.density = p.density;
  $('meta[name=theme-color]').content = theme === 'light' ? '#f4f7fd' : '#0c1222';
  $$('#themeSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === p.theme));
  $$('#densitySeg button').forEach(b => b.classList.toggle('on', b.dataset.v === p.density));
  $('#realtimeToggle').checked = !!p.realtime;
}

/* ============================ события ============================ */
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;

  switch (act) {
    case 'tab': setView(el.dataset.view); break;
    case 'goto-sync': setView('settings'); setTimeout(() => $('#syncCard').scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); break;
    case 'quick-focus': {
      setView('ops');
      const f = $('#quickForm [data-f="amount"]');
      $('#quickForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => f.focus(), 260); break;
    }
    case 'period-prev': case 'period-next': {
      const keys = Array.from($('#periodSelect').options).map(o => o.value).filter(v => v !== 'all');
      if (ui.period === 'all') { ui.period = keys[0]; break; }
      const i = keys.indexOf(ui.period);
      const n = act === 'period-prev' ? i + 1 : i - 1;
      if (n >= 0 && n < keys.length) ui.period = keys[n];
      renderAll(); break;
    }
    case 'set-type': {
      const root = el.dataset.prefix === 'q' ? $('#quickForm') : $('#eFields');
      const type = el.dataset.type;
      root.dataset.type = type;
      const cur = { type, amount: parseMoney($('[data-f="amount"]', root).value) || 0, day: $('[data-f="day"]', root).value, comment: $('[data-f="comment"]', root).value };
      fillForm(root, el.dataset.prefix, cur);
      $('[data-f="amount"]', root).value = cur.amount ? (cur.amount / 100).toFixed(2).replace('.', ',') : '';
      $('[data-f="comment"]', root).value = cur.comment;
      if (el.dataset.prefix === 'q') $('#qSubmit').textContent = type === 'income' ? 'Добавить доход' : type === 'expense' ? 'Добавить расход' : 'Добавить перевод';
      break;
    }
    case 'open-tx':
      if (ui.selectMode) { togglePick(id); } else openDrawer(id, false);
      break;
    case 'pick': e.stopPropagation(); togglePick(id); break;
    case 'edit-tx': openDrawer(id, true); break;
    case 'cancel-edit': openDrawer(ui.drawerTx, false); break;
    case 'save-edit': {
      const root = $('#eFields'); const v = readForm(root); if (!v) break;
      const t = S.transactions.find(x => x.id === ui.drawerTx); if (!t) break;
      Object.assign(t, v); updTx(t); closeDrawer(); commit('Операция обновлена'); break;
    }
    case 'dup-tx': {
      const t = S.transactions.find(x => x.id === id); if (!t) break;
      const copy = Object.assign({}, t, { id: uid(), day: today(), createdAt: Date.now() });
      addTx(copy); closeDrawer(); commit('Операция продублирована', () => { S.transactions = S.transactions.filter(x => x.id !== copy.id); Cloud.queue('transactions', 'delete', { id: copy.id }); commit(); });
      break;
    }
    case 'del-tx': closeDrawer(); delTx([id]); break;
    case 'close-drawer': closeDrawer(); break;
    case 'modal-close': if (modalClose) modalClose(); break;
    case 'clear-search': ui.search = ''; $('#search').value = ''; renderAll(); break;
    case 'toggle-select': ui.selectMode = !ui.selectMode; if (!ui.selectMode) ui.selected.clear(); renderList(); renderToolbar(); break;
    case 'bulk-all': filtered().forEach(t => ui.selected.add(t.id)); renderList(); break;
    case 'bulk-del': delTx(Array.from(ui.selected)); break;
    case 'apply-view': applyView(id); break;
    case 'del-view': {
      e.stopPropagation();
      const v = S.views.find(x => x.id === id);
      S.views = S.views.filter(x => x.id !== id);
      if (ui.activeView === id) ui.activeView = null;
      commit('Вид удалён', () => { S.views.push(v); commit(); });
      break;
    }
    case 'save-view': saveView(); break;
    case 'range': ui.range = el.dataset.k; renderAnalytics(); break;
    case 'new-account': accountModal(null); break;
    case 'edit-acc': accountModal(id); break;
    case 'del-acc': deleteAccount(id); break;
    case 'move-acc': {
      const ord = S.accounts.slice().sort((a, b) => a.position - b.position);
      const i = ord.findIndex(a => a.id === id), j = i + (+el.dataset.d);
      if (j < 0 || j >= ord.length) break;
      [ord[i], ord[j]] = [ord[j], ord[i]];
      S.accounts = ord; reindex(S.accounts); S.accounts.forEach(a => Cloud.queue('accounts', 'upsert', a));
      commit(); break;
    }
    case 'move-cat': {
      const c = catById(id); const list = catsOf(c.type);
      const i = list.findIndex(x => x.id === id), j = i + (+el.dataset.d);
      if (j < 0 || j >= list.length) break;
      [list[i], list[j]] = [list[j], list[i]];
      list.forEach((x, k) => { x.position = k; touch(x); Cloud.queue('categories', 'upsert', x); });
      commit(); break;
    }
    case 'rename-cat': renameCat(id); break;
    case 'del-cat': deleteCat(id); break;
    case 'theme': S.prefs.theme = el.dataset.v; commit(); break;
    case 'density': S.prefs.density = el.dataset.v; commit(); break;
    case 'export-xlsx': exportXLSX(); break;
    case 'export-json': exportJSON(); break;
    case 'import-json': $('#importFile').click(); break;
    case 'reseed':
      confirmModal({
        title: 'Загрузить демо-данные?', text: 'Текущие локальные данные будут заменены демонстрационным семейным бюджетом за 4 месяца.', ok: 'Загрузить',
        onOk: () => { const prev = S; const p = S.prefs, hh = S.householdId; S = seed(); S.prefs = p; S.householdId = hh; commit('Демо-данные загружены', () => { S = prev; commit(); }); }
      });
      break;
    case 'wipe':
      confirmModal({
        title: 'Стереть все данные?', text: 'Будут удалены все счета, категории и операции в этом браузере. Облако не затрагивается. Действие необратимо.', ok: 'Стереть всё', danger: true,
        onOk: () => { S = { accounts: [], categories: [], transactions: [], views: S.views, prefs: S.prefs, householdId: S.householdId }; S = seed(); S.transactions = []; commit('Данные очищены'); }
      });
      break;
    case 'install': if (deferredPrompt) { deferredPrompt.prompt(); const r = await deferredPrompt.userChoice; if (r.outcome === 'accepted') toast('Приложение установлено'); deferredPrompt = null; $('#installBtn').hidden = true; } break;
    case 'check-update': checkUpdate(true); break;
    case 'sb-connect': {
      const url = $('#sbUrl').value.trim().replace(/\/$/, ''), key = $('#sbKey').value.trim();
      if (!/^https:\/\/.+\.supabase\.(co|in)$/.test(url) || key.length < 30) { toast('Проверьте URL и ключ проекта', 'bad'); break; }
      Cloud.setCfg({ url, key }); toast('Проект подключён'); await Cloud.init(); renderSync(); break;
    }
    case 'sb-reset': localStorage.removeItem(CFG); Cloud.client = null; Cloud.session = null; Cloud.householdId = null; renderSync(); renderChip(); break;
    case 'sb-login': {
      const email = $('#sbEmail').value.trim();
      if (!/^\S+@\S+\.\S+$/.test(email)) { toast('Введите корректный email', 'bad'); break; }
      try { await Cloud.signIn(email); toast('Ссылка для входа отправлена на ' + email); } catch (err) { toast(err.message, 'bad'); }
      break;
    }
    case 'sb-logout': await Cloud.signOut(); break;
    case 'hh-create': try { await Cloud.createHousehold($('#hhName').value.trim()); toast('Семья создана'); renderAll(); } catch (err) { toast(err.message, 'bad'); } break;
    case 'hh-join': try { await Cloud.joinHousehold($('#hhJoin').value.trim()); toast('Вы присоединились к семье'); renderAll(); } catch (err) { toast(err.message, 'bad'); } break;
    case 'hh-copy': try { await navigator.clipboard.writeText(Cloud.householdId); toast('Код семьи скопирован'); } catch (e) { toast('Скопируйте код вручную', 'bad'); } break;
    case 'sb-pull': await Cloud.pull(); renderAll(); break;
    case 'sb-push': await Cloud.pushAll(); break;
    case 'sb-flush': await Cloud.flush(); break;
  }
});

function togglePick(id) {
  if (ui.selected.has(id)) ui.selected.delete(id); else ui.selected.add(id);
  renderList();
}

document.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'periodSelect') { ui.period = el.value; ui.activeView = null; renderAll(); }
  else if (el.id === 'fType') { ui.fType = el.value; renderList(); }
  else if (el.id === 'fAccount') { ui.fAccount = el.value; renderList(); }
  else if (el.id === 'fCategory') { ui.fCategory = el.value; renderList(); }
  else if (el.id === 'fSort') { ui.sort = el.value; renderList(); }
  else if (el.id === 'importFile' && el.files[0]) { importJSON(el.files[0]); el.value = ''; }
  else if (el.id === 'realtimeToggle') {
    S.prefs.realtime = el.checked; persist();
    if (el.checked) Cloud.subscribe(); else if (Cloud.channel) { Cloud.client.removeChannel(Cloud.channel); Cloud.channel = null; }
    toast(el.checked ? 'Живая синхронизация включена' : 'Живая синхронизация выключена');
  }
  else if (el.dataset.act === 'bulk-cat' && el.value) {
    const cid = el.value, cat = catById(cid);
    const items = S.transactions.filter(t => ui.selected.has(t.id) && t.type !== 'transfer' && t.type === cat.type);
    if (!items.length) { toast('Нет подходящих операций', 'bad'); el.value = ''; return; }
    const prev = items.map(t => [t.id, t.categoryId]);
    items.forEach(t => { t.categoryId = cid; updTx(t); });
    commit(`Категория изменена у ${items.length}`, () => { prev.forEach(([i, c]) => { const t = S.transactions.find(x => x.id === i); if (t) { t.categoryId = c; updTx(t); } }); commit(); });
  }
  else if (el.dataset.act === 'bulk-acc' && el.value) {
    const aid = el.value;
    const items = S.transactions.filter(t => ui.selected.has(t.id) && t.type !== 'transfer');
    if (!items.length) { toast('Выберите доходы или расходы', 'bad'); el.value = ''; return; }
    const prev = items.map(t => [t.id, t.accountId]);
    items.forEach(t => { t.accountId = aid; updTx(t); });
    commit(`Перенесено операций: ${items.length}`, () => { prev.forEach(([i, a]) => { const t = S.transactions.find(x => x.id === i); if (t) { t.accountId = a; updTx(t); } }); commit(); });
  }
});

$('#search').addEventListener('input', debounce(e => { ui.search = e.target.value; renderList(); $('.search').classList.toggle('filled', !!ui.search); }, 160));

$('#quickForm').addEventListener('submit', e => {
  e.preventDefault();
  const v = readForm($('#quickForm')); if (!v) return;
  addTx(v);
  const t = v.type;
  $('[data-f="amount"]', $('#quickForm')).value = '';
  $('[data-f="comment"]', $('#quickForm')).value = '';
  commit(t === 'income' ? 'Доход добавлен' : t === 'expense' ? 'Расход добавлен' : 'Перевод добавлен',
    () => { S.transactions = S.transactions.filter(x => x.id !== S.transactions[S.transactions.length - 1]?.id); commit(); });
});

$$('.add-row').forEach(f => f.addEventListener('submit', e => {
  e.preventDefault();
  const type = f.dataset.add, input = f.querySelector('input'), name = input.value.trim();
  if (!name) return;
  if (catsOf(type).some(c => c.name.toLowerCase() === name.toLowerCase())) { toast('Такая категория уже есть', 'bad'); return; }
  const c = { id: uid(), type, name, color: PALETTE[catsOf(type).length % PALETTE.length], position: catsOf(type).length, updatedAt: Date.now() };
  S.categories.push(c); Cloud.queue('categories', 'upsert', c);
  input.value = ''; commit('Категория добавлена', () => { S.categories = S.categories.filter(x => x.id !== c.id); Cloud.queue('categories', 'delete', { id: c.id }); commit(); });
}));

document.addEventListener('keydown', e => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '');
  if (e.key === 'Escape') { if (modalClose) modalClose(); else closeDrawer(); return; }
  if (typing) return;
  if (e.key === 'n' || e.key === 'т') { e.preventDefault(); $('[data-act="quick-focus"]').click(); }
  if (e.key === '/') { e.preventDefault(); setView('ops'); $('#search').focus(); }
  if (['1', '2', '3', '4'].includes(e.key)) setView(['ops', 'analytics', 'accounts', 'settings'][+e.key - 1]);
});

window.addEventListener('online', () => { renderChip(); Cloud.flush(); toast('Соединение восстановлено'); });
window.addEventListener('offline', () => { renderChip(); toast('Офлайн — изменения сохранятся локально', 'bad'); });
window.addEventListener('resize', debounce(() => { if (ui.view === 'analytics') { drawBars(); drawSavings(); } }, 220));
matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => { if (S.prefs.theme === 'auto') applyPrefs(); });

/* ============================ PWA ============================ */
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; $('#installBtn').hidden = false; });
window.addEventListener('appinstalled', () => { $('#installBtn').hidden = true; toast('Приложение установлено на устройство'); });

let swReg = null;
async function checkUpdate(manual) {
  if (!swReg) { if (manual) toast('Обновления доступны только в установленной версии'); return; }
  await swReg.update();
  if (swReg.waiting) notifyUpdate(swReg.waiting);
  else if (manual) toast('Установлена последняя версия');
}
function notifyUpdate(worker) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span class="tdot" style="background:var(--amber)"></span><span>Доступна новая версия</span>`;
  const b = document.createElement('button'); b.textContent = 'Обновить';
  b.onclick = () => { worker.postMessage('skip-waiting'); location.reload(); };
  el.appendChild(b); $('#toasts').appendChild(el);
}
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then(reg => {
      swReg = reg;
      if (reg.waiting) notifyUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) notifyUpdate(nw); });
      });
    }).catch(() => {});
  });
}

/* ============================ старт ============================ */
S = load() || seed();
if (!S.prefs) S.prefs = { theme: 'dark', density: 'cozy', realtime: true };
if (!S.views) S.views = seed().views;
persist();

const params = new URLSearchParams(location.search);
if (params.get('view')) ui.view = params.get('view');

$('#quickForm').insertAdjacentHTML('beforeend', '');
$('#qFields').innerHTML = txFields('q', null);
$('#qFields').dataset.type = 'expense';
fillForm($('#qFields'), 'q', null);
$('#quickForm').dataset.type = 'expense';

renderAll();
setView(ui.view);
Cloud.init();

if (params.get('new')) {
  const t = params.get('new');
  setTimeout(() => {
    $(`[data-act="set-type"][data-prefix="q"][data-type="${t}"]`)?.click();
    $('[data-act="quick-focus"]').click();
  }, 300);
}
})();