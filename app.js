/* Семейный бюджет — local-first PWA · виртуальный список · инкрементальный ledger · слияние версий */
(function () {
'use strict';

/* ================= утилиты ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() :
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NF = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = k => NF.format((k || 0) / 100) + ' ₽';
const signed = (k, t) => (t === 'income' ? '+' : t === 'expense' ? '−' : '') + money(Math.abs(k));
const short = k => { const r = Math.abs(k) / 100, s = k < 0 ? '−' : ''; if (r >= 1e6) return s + (r / 1e6).toFixed(1).replace('.', ',') + ' млн'; if (r >= 1e4) return s + Math.round(r / 1e3) + ' тыс'; return s + Math.round(r).toLocaleString('ru-RU'); };
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseISO = s => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const today = () => iso(new Date());
const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const monthEnd = d => new Date(d.getFullYear(), d.getMonth() + 1, 0);
const monthKey = s => s.slice(0, 7);
const monthLabel = (key, long) => { const [y, m] = key.split('-'); return new Date(+y, +m - 1, 1).toLocaleDateString('ru-RU', long ? { month: 'long', year: 'numeric' } : { month: 'short' }); };
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const shortDate = s => parseISO(s).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' });
const humanDate = s => parseISO(s).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
const stamp = ts => ts ? new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const plural = (n, a, b, c) => { const m = n % 100, k = n % 10; return m > 4 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c; };
const kb = n => n < 1024 ? n + ' Б' : n < 1048576 ? (n / 1024).toFixed(1) + ' КБ' : (n / 1048576).toFixed(2) + ' МБ';
const eq = (a, b) => a === b || (a == null && b == null);

/* ================= чистое ядро (покрыто тестами) ================= */
const Core = {
  parseMoney(v) {
    if (typeof v === 'number') return Math.round(v * 100);
    const s = String(v ?? '').replace(/[\s\u00A0₽]/g, '').replace(',', '.');
    if (!s) return NaN;
    const n = Number(s);
    return Number.isFinite(n) ? Math.round(n * 100) : NaN;
  },
  contrib(t) {
    if (!t) return [];
    if (t.type === 'income') return [[t.accountId, t.amount]];
    if (t.type === 'expense') return [[t.accountId, -t.amount]];
    if (t.type === 'transfer') return [[t.fromId, -t.amount], [t.toId, t.amount]];
    return [];
  },
  balances(accounts, txs) {
    const m = new Map(accounts.map(a => [a.id, a.opening]));
    for (const t of txs) for (const [id, d] of Core.contrib(t)) if (m.has(id)) m.set(id, m.get(id) + d);
    return m;
  },
  lowerBound(arr, x, key) { let lo = 0, hi = arr.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (key(arr[mid]) < x) lo = mid + 1; else hi = mid; } return lo; },
  upperBound(arr, x, key) { let lo = 0, hi = arr.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (key(arr[mid]) <= x) lo = mid + 1; else hi = mid; } return lo; },
  matches(t, c, ctx) {
    if (c.from && t.day < c.from) return false;
    if (c.to && t.day > c.to) return false;
    if (c.min != null && t.amount < c.min) return false;
    if (c.max != null && t.amount > c.max) return false;
    if (c.type && c.type !== 'all' && t.type !== c.type) return false;
    if (c.account && c.account !== 'all') {
      const hit = t.type === 'transfer' ? (t.fromId === c.account || t.toId === c.account) : t.accountId === c.account;
      if (!hit) return false;
    }
    if (c.category && c.category !== 'all' && t.categoryId !== c.category) return false;
    if (c.q) {
      const hay = `${ctx.catName(t.categoryId) || 'перевод'} ${ctx.accName(t.accountId)} ${ctx.accName(t.fromId)} ${ctx.accName(t.toId)} ${t.comment || ''} ${(t.amount / 100).toFixed(2)} ${t.day}`.toLowerCase();
      if (!hay.includes(c.q)) return false;
    }
    return true;
  },
  offsets(rows, rowH, dayH) {
    const offs = new Array(rows.length); let y = 0;
    for (let i = 0; i < rows.length; i++) { offs[i] = y; y += rows[i].k === 'd' ? dayH : rowH; }
    return { offs, total: y };
  },
  monthBounds(base, off = 0) { const d = new Date(base.getFullYear(), base.getMonth() + off, 1); return { from: iso(d), to: iso(monthEnd(d)) }; },
  periodKind(from, to) {
    if (!from && !to) return 'all';
    if (!from || !to) return 'open';
    if (from === to) return 'day';
    const a = parseISO(from), b = parseISO(to);
    if (a.getDate() === 1 && iso(monthEnd(a)) === to && a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return 'month';
    if (a.getMonth() === 0 && a.getDate() === 1 && b.getMonth() === 11 && b.getDate() === 31 && a.getFullYear() === b.getFullYear()) return 'year';
    return 'custom';
  },
  daysBetween(a, b) { return Math.round((parseISO(b) - parseISO(a)) / 86400000); },
  shift(s, n) { const d = parseISO(s); d.setDate(d.getDate() + n); return iso(d); },
  merge(base, local, remote, fields) {
    const row = Object.assign({}, local), conflicts = [];
    const lu = local.updatedAt || 0, ru = remote.updatedAt || 0;
    for (const f of fields) {
      const lv = local[f], rv = remote[f], bv = base ? base[f] : undefined;
      if (eq(lv, rv)) { row[f] = lv; continue; }
      if (!base) { row[f] = ru >= lu ? rv : lv; if (lu !== ru) conflicts.push({ f, local: lv, remote: rv, taken: row[f], why: 'нет базы' }); continue; }
      if (eq(lv, bv)) { row[f] = rv; continue; }
      if (eq(rv, bv)) { row[f] = lv; continue; }
      row[f] = lu >= ru ? lv : rv;
      conflicts.push({ f, local: lv, remote: rv, taken: row[f], why: 'обе версии' });
    }
    row.updatedAt = Math.max(lu, ru);
    row.rev = Math.max(local.rev || 0, remote.rev || 0) + (conflicts.length ? 1 : 0);
    if (local.createdAt && remote.createdAt) row.createdAt = Math.min(local.createdAt, remote.createdAt);
    return { row, conflicts };
  }
};
const parseMoney = Core.parseMoney;

/* ================= константы ================= */
const ICON = {
  card: '<rect x="2.5" y="5.5" width="19" height="13.5" rx="3"/><path d="M2.5 10h19M6.5 15h4"/>',
  cash: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v5M18 9.5v5"/>',
  savings: '<path d="M3.5 9.5 12 4l8.5 5.5M5.5 10v7.5M10 10v7.5M14 10v7.5M18.5 10v7.5M3.5 20.5h17"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
  transfer: '<path d="M4 9h13l-3.5-3.5M20 15H7l3.5 3.5"/>',
  edit: '<path d="M4 20h4L19 9a2.5 2.5 0 0 0-3.5-3.5L4.5 16.5 4 20Z"/><path d="M14.5 6.5 17.5 9.5"/>',
  trash: '<path d="M4 7h16M9.5 7V5h5v2M6.5 7l1 13h9l1-13"/><path d="M10.5 11v6M13.5 11v6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  left: '<path d="M14.5 5.5 8 12l6.5 6.5"/>', right: '<path d="M9.5 5.5 16 12l-6.5 6.5"/>',
  up: '<path d="M12 19V6M6 12l6-6 6 6"/>',
  mark: '<path d="M8 20V4h5.2a4.4 4.4 0 0 1 0 8.8H6.4"/><path d="M5 13.4h7.4M5 16.6h5.2"/>'
};
const svg = n => `<svg viewBox="0 0 24 24">${ICON[n] || ''}</svg>`;
const PALETTE = ['#22e39a', '#3fb9ff', '#a98bff', '#ffb43d', '#ff5c72', '#ff5cc8', '#b8f24a', '#5ad1ff', '#f97316', '#14b8a6'];
const KINDS = { card: { name: 'Карты', icon: 'card' }, cash: { name: 'Наличные', icon: 'cash' }, savings: { name: 'Накопления', icon: 'savings' } };
const KIND_ORDER = ['card', 'cash', 'savings'];
const TYPE_NAME = { expense: 'Расход', income: 'Доход', transfer: 'Перевод' };
const SORT_NAME = { 'date-desc': 'Сначала новые', 'date-asc': 'Сначала старые', 'amount-desc': 'Сумма ↓', 'amount-asc': 'Сумма ↑', 'category': 'По категории', 'account': 'По счёту', 'type': 'По типу' };
const SORTS = {
  'date-desc': (a, b) => b.day.localeCompare(a.day) || b.createdAt - a.createdAt,
  'date-asc': (a, b) => a.day.localeCompare(b.day) || a.createdAt - b.createdAt,
  'amount-desc': (a, b) => b.amount - a.amount,
  'amount-asc': (a, b) => a.amount - b.amount,
  'category': (a, b) => (catById(a.categoryId)?.name || 'Перевод').localeCompare(catById(b.categoryId)?.name || 'Перевод', 'ru') || b.day.localeCompare(a.day),
  'account': (a, b) => (accById(a.accountId)?.name || accById(a.fromId)?.name || '').localeCompare(accById(b.accountId)?.name || accById(b.fromId)?.name || '', 'ru') || b.day.localeCompare(a.day),
  'type': (a, b) => a.type.localeCompare(b.type) || b.day.localeCompare(a.day)
};
const FIELDS = {
  accounts: ['name', 'description', 'kind', 'opening', 'color', 'position'],
  categories: ['type', 'name', 'color', 'position'],
  transactions: ['type', 'amount', 'accountId', 'fromId', 'toId', 'categoryId', 'day', 'comment']
};
const DEFAULT_PREFS = { realtime: true, filtersOpen: false, confirmDelete: false, autoBackup: true };
const KEY = 'budget.state.v3', CFG = 'budget.cloud.v1', OUT = 'budget.outbox.v1', BK = 'budget.backups.v1';
const OVERSCAN = 8;

/* ================= состояние ================= */
let S = null, REV = 0;
const ui = {
  view: 'ops', pFrom: '', pTo: '', search: '', fType: 'all', fAccount: 'all', fCategory: 'all',
  fMin: '', fMax: '', sort: 'date-desc', selectMode: false, selected: new Set(),
  activeView: null, range: 'month', drawerTx: null, cal: { open: false, month: new Date(), pending: null }
};
function bump() { REV++; Filt.key = ''; }
function persist() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Хранилище переполнено — освободите место', 'bad'); } }
function load() {
  try {
    const raw = localStorage.getItem(KEY); if (!raw) return null;
    const d = JSON.parse(raw);
    if (!d || !Array.isArray(d.accounts) || !Array.isArray(d.transactions)) return null;
    return migrate(d);
  } catch (e) { return null; }
}
function migrate(d) {
  d.categories = d.categories || []; d.views = d.views || []; d.journal = d.journal || [];
  d.base = d.base || { accounts: {}, categories: {}, transactions: {} };
  for (const t of ['accounts', 'categories', 'transactions']) d.base[t] = d.base[t] || {};
  d.prefs = Object.assign({}, DEFAULT_PREFS, d.prefs || {}); delete d.prefs.header;
  return d;
}

/* ================= демо ================= */
function rng(seed) { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }
function seed() {
  const r = rng(20270102);
  const accs = [
    { name: 'Сбер · зарплатная', description: 'Основная карта Сергея', kind: 'card', opening: 8450000, color: '#3fb9ff' },
    { name: 'Т-Банк · семейная', description: 'Продукты и повседневное', kind: 'card', opening: 3260000, color: '#22e39a' },
    { name: 'Наличные', description: 'Кошелёк и мелочи', kind: 'cash', opening: 740000, color: '#ffb43d' },
    { name: 'Копилка · отпуск', description: 'Цель 250 000 ₽ к июлю', kind: 'savings', opening: 12800000, color: '#a98bff' },
    { name: 'Вклад · подушка', description: 'Резерв на 6 месяцев', kind: 'savings', opening: 42000000, color: '#ff5cc8' }
  ].map((a, i) => Object.assign({ id: uid(), position: i, updatedAt: Date.now(), rev: 1 }, a));
  const exp = ['Продукты', 'Кафе и доставка', 'Транспорт', 'Жильё и ЖКУ', 'Здоровье', 'Одежда', 'Развлечения', 'Дети', 'Связь и подписки', 'Прочее'];
  const inc = ['Зарплата', 'Премия', 'Подработка', 'Кэшбэк', 'Подарок'];
  const cats = [].concat(
    exp.map((n, i) => ({ id: uid(), type: 'expense', name: n, color: PALETTE[i % PALETTE.length], position: i, updatedAt: Date.now(), rev: 1 })),
    inc.map((n, i) => ({ id: uid(), type: 'income', name: n, color: PALETTE[(i + 2) % PALETTE.length], position: i, updatedAt: Date.now(), rev: 1 })));
  return buildDataset(accs, cats, r, 4);
}
function buildDataset(accs, cats, r, months) {
  const C = n => cats.find(c => c.name === n).id, A = n => accs.find(a => a.name.startsWith(n)).id;
  const shops = {
    'Продукты': ['Пятёрочка', 'Магнит', 'ВкусВилл', 'Перекрёсток', 'Рынок'],
    'Кафе и доставка': ['Кофе с собой', 'Яндекс Еда', 'Пиццерия', 'Столовая'],
    'Транспорт': ['Яндекс Такси', 'Лукойл', 'Метро', 'Парковка'],
    'Жильё и ЖКУ': ['Квартплата', 'Электричество', 'Интернет'],
    'Здоровье': ['Аптека', 'Стоматология', 'Анализы'],
    'Одежда': ['Озон', 'Спортмастер', 'Детская одежда'],
    'Развлечения': ['Кино', 'Кинопоиск', 'Бассейн'],
    'Дети': ['Кружок робототехники', 'Садик', 'Игрушки'],
    'Связь и подписки': ['Мобильная связь', 'Яндекс Плюс', 'Облако'],
    'Прочее': ['Хозтовары', 'Подарок коллеге', 'Ремонт техники']
  };
  const ranges = { 'Продукты': [89000, 460000], 'Кафе и доставка': [28000, 190000], 'Транспорт': [25000, 320000], 'Жильё и ЖКУ': [180000, 780000], 'Здоровье': [40000, 420000], 'Одежда': [150000, 690000], 'Развлечения': [50000, 240000], 'Дети': [120000, 480000], 'Связь и подписки': [30000, 120000], 'Прочее': [40000, 260000] };
  const exp = cats.filter(c => c.type === 'expense').map(c => c.name);
  const tx = []; const now = new Date(); let seq = 0;
  const push = o => tx.push(Object.assign({ id: uid(), comment: '', createdAt: Date.now() - (seq++) * 1000, updatedAt: Date.now(), rev: 1 }, o));
  for (let m = months - 1; m >= 0; m--) {
    const base = new Date(now.getFullYear(), now.getMonth() - m, 1);
    const y = base.getFullYear(), mo = base.getMonth();
    const lim = m === 0 ? Math.max(1, now.getDate()) : monthEnd(base).getDate();
    const D = d => iso(new Date(y, mo, Math.min(d, lim)));
    if (lim >= 5) push({ type: 'income', amount: 14500000, accountId: A('Сбер'), categoryId: C('Зарплата'), day: D(5), comment: 'Аванс и оклад' });
    if (lim >= 20) push({ type: 'income', amount: 9200000, accountId: A('Т-Банк'), categoryId: C('Зарплата'), day: D(20), comment: 'Зарплата Марины' });
    if (lim >= 15) push({ type: 'transfer', amount: 2500000, fromId: A('Сбер'), toId: A('Копилка'), day: D(15), comment: 'На отпуск' });
    if (lim >= 25) push({ type: 'transfer', amount: 1500000, fromId: A('Сбер'), toId: A('Вклад'), day: D(25), comment: 'Пополнение подушки' });
    if (lim >= 8) push({ type: 'transfer', amount: 500000, fromId: A('Сбер'), toId: A('Наличные'), day: D(8), comment: 'Снял в банкомате' });
    if (lim >= 10) push({ type: 'expense', amount: 684000, accountId: A('Сбер'), categoryId: C('Жильё и ЖКУ'), day: D(10), comment: 'Квартплата' });
    const n = m === 0 ? Math.round(8 + lim * 1.1) : 34;
    for (let i = 0; i < n; i++) {
      const cat = exp[Math.floor(r() * exp.length)], [lo, hi] = ranges[cat], list = shops[cat];
      const acc = r() > .68 ? (r() > .5 ? A('Наличные') : A('Сбер')) : A('Т-Банк');
      push({ type: 'expense', amount: Math.round((lo + r() * (hi - lo)) / 100) * 100, accountId: acc, categoryId: C(cat), day: D(1 + Math.floor(r() * lim)), comment: list[Math.floor(r() * list.length)] });
    }
  }
  return {
    accounts: accs, categories: cats, transactions: tx,
    views: [
      { id: 'v-month', name: 'Этот месяц', system: true, f: { fType: 'all', fAccount: 'all', fCategory: 'all', search: '', fMin: '', fMax: '', sort: 'date-desc' } },
      { id: 'v-big', name: 'Крупные расходы', system: true, f: { pFrom: '', pTo: '', fType: 'expense', fAccount: 'all', fCategory: 'all', search: '', fMin: '3000', fMax: '', sort: 'amount-desc' } },
      { id: 'v-sav', name: 'На накопления', system: true, f: { pFrom: '', pTo: '', fType: 'transfer', fAccount: 'all', fCategory: 'all', search: '', fMin: '', fMax: '', sort: 'date-desc' } }
    ],
    prefs: Object.assign({}, DEFAULT_PREFS), journal: [], base: { accounts: {}, categories: {}, transactions: {} }, householdId: null
  };
}

const accById = id => S.accounts.find(a => a.id === id);
const catById = id => S.categories.find(c => c.id === id);
const catsOf = t => S.categories.filter(c => c.type === t).sort((a, b) => a.position - b.position);
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const touches = (t, id) => t.type === 'transfer' ? (t.fromId === id || t.toId === id) : t.accountId === id;
const inPeriod = t => (!ui.pFrom || t.day >= ui.pFrom) && (!ui.pTo || t.day <= ui.pTo);

/* ================= инкрементальный ledger ================= */
const Ledger = {
  bal: new Map(), sig: new Map(), dirty: true, sorted: [], hist: null, rebuilds: 0,
  rebuild() {
    this.bal = Core.balances(S.accounts, S.transactions);
    this.sig = new Map(); for (const t of S.transactions) this.sig.set(t.id, Core.contrib(t));
    this.dirty = true; this.rebuilds++; bump();
  },
  _add(list, sign) { for (const [id, d] of list) if (this.bal.has(id)) this.bal.set(id, this.bal.get(id) + sign * d); },
  sync(t) { this._add(this.sig.get(t.id) || [], -1); const next = Core.contrib(t); this._add(next, 1); this.sig.set(t.id, next); this.dirty = true; bump(); },
  drop(id) { this._add(this.sig.get(id) || [], -1); this.sig.delete(id); this.dirty = true; bump(); },
  opening(id, delta) { if (this.bal.has(id)) this.bal.set(id, this.bal.get(id) + delta); this.dirty = true; bump(); },
  openAccount(a) { this.bal.set(a.id, a.opening); this.dirty = true; bump(); },
  closeAccount(id) { this.bal.delete(id); this.dirty = true; bump(); },
  index() {
    if (!this.dirty) return;
    this.sorted = S.transactions.slice().sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : (a.createdAt || 0) - (b.createdAt || 0));
    this.hist = null; this.dirty = false;
  },
  period(from, to) {
    this.index();
    const i = from ? Core.lowerBound(this.sorted, from, t => t.day) : 0;
    const j = to ? Core.lowerBound(this.sorted, to + '\uffff', t => t.day) : this.sorted.length;
    return this.sorted.slice(i, j);
  },
  ensureHist() {
    if (this.hist) return;
    const map = new Map();
    for (const t of this.sorted) for (const [id, d] of Core.contrib(t)) {
      let arr = map.get(id); if (!arr) { arr = []; map.set(id, arr); }
      const last = arr[arr.length - 1];
      if (last && last.day === t.day) last.delta += d; else arr.push({ day: t.day, delta: d });
    }
    for (const arr of map.values()) { let s = 0; for (const e of arr) { s += e.delta; e.cum = s; } }
    this.hist = map;
  },
  at(id, end) {
    this.index(); this.ensureHist();
    const a = accById(id); if (!a) return 0;
    const arr = this.hist.get(id); if (!arr) return a.opening;
    const i = Core.lowerBound(arr, end + '\uffff', e => e.day);
    return a.opening + (i > 0 ? arr[i - 1].cum : 0);
  }
};
const balances = () => Ledger.bal;
const balanceAt = (id, end) => Ledger.at(id, end);

/* ================= фильтры с кешем ================= */
const Filt = { key: '', all: [] };
function criteria() {
  const mn = parseMoney(ui.fMin), mx = parseMoney(ui.fMax);
  return { from: ui.pFrom, to: ui.pTo, type: ui.fType, account: ui.fAccount, category: ui.fCategory, min: Number.isFinite(mn) && mn > 0 ? mn : null, max: Number.isFinite(mx) && mx > 0 ? mx : null, q: ui.search.trim().toLowerCase() };
}
const filterCtx = () => ({ accName: id => accById(id)?.name || '', catName: id => catById(id)?.name || '' });
function filteredList() {
  const c = criteria(), key = REV + '|' + ui.sort + '|' + JSON.stringify(c);
  if (Filt.key === key) return Filt.all;
  const ctx = filterCtx();
  const arr = Ledger.period(c.from, c.to).filter(t => Core.matches(t, c, ctx));
  arr.sort(SORTS[ui.sort] || SORTS['date-desc']);
  Filt.key = key; Filt.all = arr; return arr;
}
const isGrouped = () => ui.sort === 'date-desc' || ui.sort === 'date-asc';
function activeFilters() {
  const out = [], c = criteria();
  if (c.type !== 'all') out.push({ k: 'fType', label: 'Тип', value: TYPE_NAME[c.type] });
  if (c.account !== 'all') out.push({ k: 'fAccount', label: 'Счёт', value: accById(c.account)?.name || '—' });
  if (c.category !== 'all') out.push({ k: 'fCategory', label: 'Категория', value: catById(c.category)?.name || '—' });
  if (c.min != null) out.push({ k: 'fMin', label: 'от', value: money(c.min) });
  if (c.max != null) out.push({ k: 'fMax', label: 'до', value: money(c.max) });
  if (c.q) out.push({ k: 'search', label: 'Поиск', value: ui.search.trim() });
  if (ui.sort !== 'date-desc') out.push({ k: 'sort', label: 'Сортировка', value: SORT_NAME[ui.sort] });
  return out;
}

/* ================= мутации ================= */
function touch(row) { row.updatedAt = Date.now(); row.rev = (row.rev || 0) + 1; return row; }
function commit(label, undoFn) { persist(); renderAll(); if (label) toast(label, 'ok', undoFn); Cloud.flushSoon(); }
function addTx(t) {
  t.id = t.id || uid(); t.createdAt = Date.now(); t.rev = 1; t.updatedAt = Date.now();
  S.transactions.push(t); Ledger.sync(t); Cloud.queue('transactions', 'upsert', t); bump(); return t;
}
function editTx(t, patch) {
  Cloud.capture('transactions', t); Object.assign(t, patch); touch(t);
  Ledger.sync(t); Cloud.queue('transactions', 'upsert', t); bump();
}
function performDelete(ids) {
  const set = new Set(ids), removed = S.transactions.filter(t => set.has(t.id));
  if (!removed.length) return;
  const idx = S.transactions.map((t, i) => set.has(t.id) ? i : -1).filter(i => i >= 0);
  S.transactions = S.transactions.filter(t => !set.has(t.id));
  removed.forEach(t => Ledger.drop(t.id));
  ids.forEach(id => Cloud.queue('transactions', 'delete', { id }));
  ui.selected.clear(); bump();
  commit(removed.length > 1 ? `Удалено ${removed.length} ${plural(removed.length, 'операция', 'операции', 'операций')}` : 'Операция удалена', () => {
    removed.forEach((t, i) => S.transactions.splice(Math.min(idx[i], S.transactions.length), 0, t));
    Ledger.rebuild(); removed.forEach(t => Cloud.queue('transactions', 'upsert', t)); commit();
  });
}
function delTx(ids) {
  const list = (ids || []).filter(Boolean); if (!list.length) return;
  if (S.prefs.confirmDelete) {
    confirmModal({
      title: list.length > 1 ? `Удалить ${list.length} ${plural(list.length, 'операцию', 'операции', 'операций')}?` : 'Удалить операцию?',
      text: 'Сразу после удаления появится уведомление с кнопкой «Отменить».', ok: 'Удалить', danger: true, onOk: () => performDelete(list)
    });
    return;
  }
  performDelete(list);
}
function reindex(arr, table) { arr.forEach((x, i) => { if (x.position !== i) { Cloud.capture(table, x); x.position = i; touch(x); Cloud.queue(table, 'upsert', x); } }); bump(); }

/* ================= журнал и слияние ================= */
const Journal = {
  add(e) { S.journal.unshift(Object.assign({ id: uid(), at: Date.now() }, e)); if (S.journal.length > 120) S.journal.length = 120; },
  clear() { S.journal = []; persist(); renderJournal(); }
};
function entityName(table, row) {
  if (table === 'transactions') return `${row.type === 'transfer' ? 'Перевод' : (catById(row.categoryId)?.name || 'Операция')} · ${money(row.amount)}`;
  return row.name || '—';
}
function fmtVal(f, v) {
  if (v == null || v === '') return '—';
  if (f === 'amount' || f === 'opening') return money(v);
  if (f === 'categoryId') return catById(v)?.name || String(v).slice(0, 8);
  if (f === 'accountId' || f === 'fromId' || f === 'toId') return accById(v)?.name || String(v).slice(0, 8);
  return String(v);
}
const Merge = {
  table(table, remoteRows) {
    const fields = FIELDS[table];
    const localMap = new Map(S[table].map(r => [r.id, r]));
    const remoteMap = new Map(remoteRows.map(r => [r.id, r]));
    const pendingDel = new Map(Cloud.outbox.filter(o => o.table === table && o.op === 'delete').map(o => [o.id, o.t]));
    const out = []; let conflicts = 0, merged = 0, dropped = 0, revived = 0;
    for (const [id, rem] of remoteMap) {
      const loc = localMap.get(id), base = S.base[table][id], del = pendingDel.get(id);
      if (del && del >= (rem.updatedAt || 0)) { dropped++; continue; }
      if (!loc) { out.push(rem); S.base[table][id] = Object.assign({}, rem); Journal.add({ table, entityId: id, name: entityName(table, rem), kind: 'remote', note: 'новая запись из облака' }); continue; }
      const res = Core.merge(base, loc, rem, fields);
      const changed = fields.some(f => !eq(res.row[f], loc[f]));
      if (res.conflicts.length) {
        conflicts += res.conflicts.length;
        Journal.add({ table, entityId: id, name: entityName(table, res.row), kind: 'conflict', fields: res.conflicts, before: Object.assign({}, loc), after: Object.assign({}, res.row) });
      } else if (changed) { merged++; Journal.add({ table, entityId: id, name: entityName(table, res.row), kind: 'merge', note: 'правки разных полей объединены' }); }
      out.push(res.row);
      S.base[table][id] = Object.assign({}, rem);
      if (fields.some(f => !eq(res.row[f], rem[f])) || (res.row.updatedAt || 0) > (rem.updatedAt || 0)) Cloud.queue(table, 'upsert', res.row);
    }
    for (const [id, loc] of localMap) {
      if (remoteMap.has(id)) continue;
      if (pendingDel.has(id)) continue;
      const base = S.base[table][id];
      if (!base) { out.push(loc); Cloud.queue(table, 'upsert', loc); continue; }
      if ((loc.updatedAt || 0) > (base.updatedAt || 0)) { out.push(loc); Cloud.queue(table, 'upsert', loc); revived++; Journal.add({ table, entityId: id, name: entityName(table, loc), kind: 'local', note: 'локальная правка новее удаления — запись возвращена' }); }
      else { dropped++; Journal.add({ table, entityId: id, name: entityName(table, loc), kind: 'drop', note: 'удалено на другом устройстве' }); delete S.base[table][id]; }
    }
    S[table] = out;
    return { conflicts, merged, dropped, revived };
  }
};

/* ================= резервные копии ================= */
function b64(bytes) { let s = ''; const CH = 0x8000; for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH)); return btoa(s); }
function unb64(str) { const bin = atob(str); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
async function pack(str) {
  if (typeof CompressionStream === 'function') {
    try {
      const cs = new CompressionStream('gzip');
      const blob = await new Response(new Blob([str]).stream().pipeThrough(cs)).blob();
      return { mode: 'gz', data: b64(new Uint8Array(await blob.arrayBuffer())) };
    } catch (e) { /* fallback */ }
  }
  return { mode: 'raw', data: str };
}
async function unpack(rec) {
  if (rec.mode !== 'gz') return rec.data;
  const ds = new DecompressionStream('gzip');
  const blob = await new Response(new Blob([unb64(rec.data)]).stream().pipeThrough(ds)).blob();
  return await blob.text();
}
const Backups = {
  list() { try { return JSON.parse(localStorage.getItem(BK) || '[]'); } catch (e) { return []; } },
  write(arr) { localStorage.setItem(BK, JSON.stringify(arr)); },
  async create(auto) {
    const payload = { at: Date.now(), day: today(), state: S };
    const enc = await pack(JSON.stringify(payload));
    const rec = { id: uid(), at: payload.at, day: payload.day, mode: enc.mode, size: enc.data.length, tx: S.transactions.length, acc: S.accounts.length, data: enc.data };
    let arr = [rec].concat(this.list()).slice(0, 7), trimmed = false;
    while (arr.length) {
      try { this.write(arr); break; }
      catch (e) { arr.pop(); trimmed = true; if (!arr.length) { toast('Копия не помещается в хранилище', 'bad'); return null; } }
    }
    renderBackups();
    if (!auto) toast(trimmed ? 'Копия создана, старые удалены из-за лимита' : 'Резервная копия создана', trimmed ? 'warn' : 'ok');
    return rec;
  },
  async maybeAuto() {
    if (!S.prefs.autoBackup) return;
    const arr = this.list();
    if (arr.length && arr[0].day === today()) return;
    await this.create(true);
  },
  async restore(id) {
    const rec = this.list().find(r => r.id === id); if (!rec) return;
    const payload = JSON.parse(await unpack(rec));
    const prev = S;
    S = migrate(payload.state);
    S.prefs = Object.assign({}, prev.prefs);
    Ledger.rebuild(); ui.selected.clear();
    commit('Копия восстановлена', () => { S = prev; Ledger.rebuild(); commit(); });
  },
  async download(id) {
    const rec = this.list().find(r => r.id === id); if (!rec) return;
    const payload = JSON.parse(await unpack(rec));
    download(`budget-backup-${rec.day}.json`, JSON.stringify(payload.state, null, 2), 'application/json');
    toast('Копия выгружена файлом');
  },
  remove(id) { this.write(this.list().filter(r => r.id !== id)); renderBackups(); toast('Копия удалена'); }
};

/* ================= облако ================= */
const Cloud = {
  client: null, session: null, householdId: null, busy: false, error: null, lastSync: 0, outbox: [], channel: null, lib: null,
  cfg() { try { return JSON.parse(localStorage.getItem(CFG) || 'null'); } catch (e) { return null; } },
  setCfg(c) { localStorage.setItem(CFG, JSON.stringify(c)); },
  loadOutbox() { try { this.outbox = JSON.parse(localStorage.getItem(OUT) || '[]'); } catch (e) { this.outbox = []; } },
  saveOutbox() { localStorage.setItem(OUT, JSON.stringify(this.outbox.slice(-500))); },
  queue(table, op, row) {
    if (!this.householdId) {
      console.warn('Cloud.queue: householdId не установлен');
      return;
    }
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
      const { data, error } = await this.client.auth.getSession();
      if (error) {
        console.error('Cloud.init: ошибка получения сессии:', error);
        toast('Ошибка авторизации: ' + error.message, 'bad');
        return;
      }
      this.session = data.session;
      console.log('Cloud.init: сессия получена', this.session ? 'да' : 'нет');
      
      this.client.auth.onAuthStateChange((_e, s) => {
        this.session = s;
        console.log('Cloud.init: состояние авторизации изменено', s ? 'вошёл' : 'вышел');
        renderHeader(); renderChip(); renderSync();
        if (s) this.afterAuth();
      });
      if (this.session) await this.afterAuth();
    } catch (e) { 
      this.error = 'Не удалось загрузить Supabase: ' + e.message;
      console.error('Cloud.init error:', e);
      toast(this.error, 'bad');
    }
    renderHeader(); renderChip(); renderSync();
  },
  async afterAuth() {
    if (!this.session) {
      console.log('Cloud.afterAuth: сессия отсутствует, выходим');
      return;
    }
    
    console.log('Cloud.afterAuth: начинаем инициализацию');
    console.log('Cloud.afterAuth: текущий householdId в состоянии:', S.householdId);
    
    // Если householdId уже есть, используем его
    if (S.householdId) {
      this.householdId = S.householdId;
      console.log('Cloud.afterAuth: используем существующий householdId:', this.householdId);
      this.subscribe();
      await this.flush();
      renderHeader(); renderChip(); renderSync();
      return;
    }
    
    // Пытаемся найти существующую семью
    console.log('Cloud.afterAuth: ищем существующую семью...');
    const { data: existingHh, error: findError } = await this.client.from('households').select('id').limit(1);
    
    if (findError) {
      console.error('Cloud.afterAuth: ошибка при поиске семьи:', findError);
      toast('Ошибка при поиске семьи: ' + findError.message + '. Проверьте, что RLS отключён.', 'bad');
      return;
    }
    
    if (existingHh && existingHh.length > 0) {
      this.householdId = existingHh[0].id;
      S.householdId = this.householdId;
      persist();
      console.log('Cloud.afterAuth: найдена существующая семья:', this.householdId);
      this.subscribe();
      await this.flush();
      renderHeader(); renderChip(); renderSync();
      toast('Семья найдена, синхронизация начата');
      return;
    }
    
    // Если семьи нет, создаём новую
    console.log('Cloud.afterAuth: создаём новую семью...');
    const { data: newHh, error: createError } = await this.client.from('households')
      .insert({ name: 'Мой бюджет' })
      .select()
      .single();
    
    if (createError) {
      console.error('Cloud.afterAuth: ошибка при создании семьи:', createError);
      toast('Ошибка при создании семьи: ' + createError.message + '. Проверьте, что RLS отключён.', 'bad');
      return;
    }
    
    this.householdId = newHh.id;
    S.householdId = this.householdId;
    persist();
    console.log('Cloud.afterAuth: семья создана:', this.householdId);
    this.subscribe();
    await this.flush();
    renderHeader(); renderChip(); renderSync();
    toast('Семья создана, синхронизация начата');
  },
  async signUp(email, password) {
    console.log('Cloud.signUp: регистрация', email);
    const { data, error } = await this.client.auth.signUp({ email, password });
    if (error) {
      console.error('Cloud.signUp: ошибка', error);
      throw error;
    }
    console.log('Cloud.signUp: успешно, сессия:', data.session ? 'да' : 'нет');
    if (data.session) {
      this.session = data.session;
      await this.afterAuth();
    }
    return data;
  },
  async signIn(email, password) {
    console.log('Cloud.signIn: вход', email);
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error) {
      console.error('Cloud.signIn: ошибка', error);
      throw error;
    }
    console.log('Cloud.signIn: успешно');
    this.session = data.session;
    await this.afterAuth();
    return data;
  },
  subscribe() {
    if (!this.client || !this.householdId) {
      console.warn('Cloud.subscribe: client или householdId отсутствуют');
      return;
    }
    if (this.channel) this.client.removeChannel(this.channel);
    const reload = debounce(() => this.pull(true), 600);
    this.channel = this.client.channel('budget-' + this.householdId);
    ['accounts', 'categories', 'transactions'].forEach(t => {
      this.channel.on('postgres_changes', { event: '*', schema: 'public', table: t, filter: `household_id=eq.${this.householdId}` }, reload);
    });
    this.channel.subscribe();
    console.log('Cloud.subscribe: подписка на изменения создана');
  },
  async pushAll() {
    if (!this.client) {
      toast('Supabase не подключён', 'bad');
      return;
    }
    if (!this.householdId) {
      toast('Семья не создана. Перезагрузите страницу.', 'bad');
      console.error('Cloud.pushAll: householdId не установлен');
      return;
    }
    
    console.log('Cloud.pushAll: начинаем отправку данных');
    this.busy = true; this.error = null; renderChip();
    try {
      let totalPushed = 0;
      for (const [table, rows] of [['accounts', S.accounts], ['categories', S.categories], ['transactions', S.transactions]]) {
        const payload = rows.map(r => serialize(table, r, this.householdId));
        if (!payload.length) continue;
        console.log(`Cloud.pushAll: отправляем ${payload.length} записей в ${table}`);
        for (let i = 0; i < payload.length; i += 100) {
          const { error } = await this.client.from(table).upsert(payload.slice(i, i + 100));
          if (error) throw error;
          totalPushed += Math.min(100, payload.length - i);
        }
      }
      this.outbox = []; this.saveOutbox(); this.lastSync = Date.now();
      console.log('Cloud.pushAll: успешно отправлено', totalPushed, 'записей');
      toast(`Отправлено в облако: ${totalPushed} записей`);
    } catch (e) { 
      this.error = e.message; 
      console.error('Cloud.pushAll error:', e);
      toast('Ошибка выгрузки: ' + e.message, 'bad'); 
    }
    this.busy = false; renderChip(); renderSync();
  },
  async pull(silent) {
    if (!this.client) {
      if (!silent) toast('Supabase не подключён', 'bad');
      return;
    }
    if (!this.householdId) {
      if (!silent) toast('Семья не создана', 'bad');
      return;
    }
    
    console.log('Cloud.pull: начинаем загрузку данных');
    this.busy = true; renderChip();
    try {
      const [a, c, t] = await Promise.all([
        this.client.from('accounts').select('*').eq('household_id', this.householdId),
        this.client.from('categories').select('*').eq('household_id', this.householdId),
        this.client.from('transactions').select('*').eq('household_id', this.householdId).order('day', { ascending: false })
      ]);
      if (a.error || c.error || t.error) throw (a.error || c.error || t.error);
      
      console.log(`Cloud.pull: получено ${a.data.length} счетов, ${c.data.length} категорий, ${t.data.length} транзакций`);
      
      if (!a.data.length && !t.data.length && !c.data.length) {
        this.busy = false; renderChip();
        if (!silent) {
          toast('В облаке пока нет данных. Отправьте локальные данные.');
          await this.pushAll();
        }
        return;
      }
      
      S.accounts = a.data.map(deserializeAccount);
      S.categories = c.data.map(deserializeCategory);
      S.transactions = t.data.map(deserializeTx);
      this.lastSync = Date.now(); this.error = null; persist(); renderAll();
      console.log('Cloud.pull: данные успешно загружены');
      if (!silent) toast('Данные загружены из облака');
    } catch (e) { 
      this.error = e.message; 
      console.error('Cloud.pull error:', e);
      if (!silent) toast('Ошибка загрузки: ' + e.message, 'bad'); 
    }
    this.busy = false; renderChip(); renderSync();
  },
  async flush() {
    if (!this.client || !this.householdId || !this.outbox.length || !navigator.onLine) return;
    const batch = this.outbox.slice(0, 150);
    this.busy = true; renderChip();
    try {
      console.log('Cloud.flush: отправляем очередь из', batch.length, 'записей');
      for (const table of ['accounts', 'categories', 'transactions']) {
        const ups = batch.filter(o => o.table === table && o.op === 'upsert').map(o => o.row);
        const dels = batch.filter(o => o.table === table && o.op === 'delete').map(o => o.id);
        if (ups.length) { const { error } = await this.client.from(table).upsert(ups); if (error) throw error; }
        if (dels.length) { const { error } = await this.client.from(table).delete().in('id', dels); if (error) throw error; }
      }
      const done = new Set(batch.map(o => o.table + o.id));
      this.outbox = this.outbox.filter(o => !done.has(o.table + o.id));
      this.saveOutbox(); this.lastSync = Date.now(); this.error = null;
      console.log('Cloud.flush: очередь успешно отправлена');
    } catch (e) { 
      this.error = e.message; 
      console.error('Cloud.flush error:', e);
    }
    this.busy = false; renderChip(); renderSync();
  },
  async signOut() {
    console.log('Cloud.signOut: выход из системы');
    if (this.channel) { this.client.removeChannel(this.channel); this.channel = null; }
    await this.client.auth.signOut();
    this.session = null; this.householdId = null; S.householdId = null; persist();
    renderHeader(); renderChip(); renderSync();
  }
};
Cloud.flushSoon = debounce(() => Cloud.flush(), 900);
function serialize(table, r, hid) {
  const base = { id: r.id, household_id: hid, updated_at: r.updatedAt || Date.now() };
  if (table === 'accounts') return Object.assign(base, { name: r.name, description: r.description || '', kind: r.kind, opening: r.opening, color: r.color, position: r.position });
  if (table === 'categories') return Object.assign(base, { type: r.type, name: r.name, color: r.color, position: r.position });
  return Object.assign(base, { type: r.type, amount: r.amount, account_id: r.accountId || null, from_id: r.fromId || null, to_id: r.toId || null, category_id: r.categoryId || null, day: r.day, comment: r.comment || '', created_at: r.createdAt || Date.now() });
}
const deserializeAccount = r => ({ id: r.id, name: r.name, description: r.description || '', kind: r.kind || 'card', opening: +r.opening || 0, color: r.color, position: r.position || 0, updatedAt: +r.updated_at || 0, rev: 0 });
const deserializeCategory = r => ({ id: r.id, type: r.type, name: r.name, color: r.color, position: r.position || 0, updatedAt: +r.updated_at || 0, rev: 0 });
const deserializeTx = r => ({ id: r.id, type: r.type, amount: +r.amount || 0, accountId: r.account_id, fromId: r.from_id, toId: r.to_id, categoryId: r.category_id, day: r.day, comment: r.comment || '', createdAt: +r.created_at || 0, updatedAt: +r.updated_at || 0, rev: 0 });

/* ================= виртуальный список ================= */
const VList = {
  rows: [], offs: [], total: 0, rowH: 50, dayH: 34, first: -1, last: -1, rendered: 0, vp: null, sz: null,
  metrics() { const c = window.innerWidth <= 720; return { rowH: c ? 46 : 50, dayH: c ? 32 : 34 }; },
  build() {
    const m = this.metrics(); this.rowH = m.rowH; this.dayH = m.dayH;
    document.documentElement.style.setProperty('--row-h', m.rowH + 'px');
    document.documentElement.style.setProperty('--day-h', m.dayH + 'px');
    const list = filteredList(), rows = [];
    if (isGrouped()) {
      const byDay = new Map();
      for (const t of list) { let g = byDay.get(t.day); if (!g) { g = { k: 'd', day: t.day, inc: 0, exp: 0, items: [] }; byDay.set(t.day, g); rows.push(g); } if (t.type === 'income') g.inc += t.amount; else if (t.type === 'expense') g.exp += t.amount; }
      for (const t of list) { }
      const ordered = [];
      for (const g of byDay.values()) { ordered.push(g); for (const t of list) if (t.day === g.day) ordered.push({ k: 't', t }); }
      this.rows = ordered;
    } else this.rows = list.map(t => ({ k: 't', t }));
    const o = Core.offsets(this.rows, this.rowH, this.dayH);
    this.offs = o.offs; this.total = o.total;
  },
  maxH() { return Math.round(Math.min(window.innerHeight * (window.innerWidth <= 720 ? .60 : .70), 780)); },
  mount(reset) {
    this.vp = $('#txViewport'); this.sz = $('#txSizer');
    const empty = !this.rows.length;
    $('#txEmpty').innerHTML = empty ? this.emptyHtml() : '';
    this.vp.hidden = empty;
    if (empty) { this.first = this.last = -1; this.rendered = 0; this.sz.innerHTML = ''; return; }
    this.sz.style.height = this.total + 'px';
    this.vp.style.height = Math.min(this.total, this.maxH()) + 'px';
    if (reset) this.vp.scrollTop = 0;
    else this.vp.scrollTop = clamp(this.vp.scrollTop, 0, Math.max(0, this.total - this.vp.clientHeight));
    this.paint(true);
  },
  emptyHtml() {
    const anyPeriod = S.transactions.some(inPeriod);
    const msg = S.transactions.length === 0 ? 'Добавьте первую операцию в форме выше.' : anyPeriod ? 'Под текущие фильтры нет операций.' : 'В выбранном периоде операций нет.';
    const act = S.transactions.length && !anyPeriod ? 'cal-preset' : 'reset-filters';
    const lbl = S.transactions.length && !anyPeriod ? 'Показать всё время' : 'Сбросить фильтры';
    return `<div class="empty"><b>Ничего не найдено</b>${msg}<br><button class="ghost-btn" data-act="${act}" data-k="all">${lbl}</button></div>`;
  },
  paint(force) {
    if (!this.vp || this.vp.hidden || !this.rows.length) return;
    const st = this.vp.scrollTop, h = this.vp.clientHeight || 1, idf = v => v;
    let a = clamp(Core.upperBound(this.offs, st, idf) - 1, 0, this.rows.length - 1);
    let b = a; while (b < this.rows.length && this.offs[b] < st + h) b++;
    a = Math.max(0, a - OVERSCAN); b = Math.min(this.rows.length, b + OVERSCAN);
    if (!force && a === this.first && b === this.last) return;
    this.first = a; this.last = b; this.rendered = b - a;
    let html = '';
    for (let i = a; i < b; i++) {
      const r = this.rows[i], top = this.offs[i];
      html += r.k === 'd' ? dayHtml(r, top) : rowHtml(r.t, top);
    }
    this.sz.innerHTML = html;
    const stat = $('#vStat'); if (stat) stat.textContent = `окно ${this.rendered} из ${this.rows.length}`;
    const topBtn = $('#toTopBtn'); if (topBtn) topBtn.hidden = st < 300;
  },
  refresh() { this.paint(true); }
};
function dayHtml(g, top) {
  const parts = [];
  if (g.inc) parts.push(`<span class="i">+${money(g.inc)}</span>`);
  if (g.exp) parts.push(`<span class="e">−${money(g.exp)}</span>`);
  return `<div class="day" style="top:${top}px"><b>${esc(dayLabel(g.day))}</b><span class="ds">${parts.join('') || '<span class="z">переводы</span>'}</span></div>`;
}
function rowHtml(t, top) {
  const c = catById(t.categoryId);
  const title = t.type === 'transfer' ? 'Перевод' : (c?.name || 'Без категории');
  const meta = t.type === 'transfer' ? `${accById(t.fromId)?.name || '?'} → ${accById(t.toId)?.name || '?'}` : (accById(t.accountId)?.name || 'Счёт удалён');
  const datePart = isGrouped() ? '' : `<span class="dt">${shortDate(t.day)} · </span>`;
  const glyph = t.type === 'transfer' ? 'transfer' : t.type === 'income' ? 'plus' : 'minus';
  const on = ui.selected.has(t.id);
  return `<div class="row ${t.type} ${on ? 'sel' : ''}" style="top:${top}px" data-act="open-tx" data-id="${t.id}">
    <span class="pick ${on ? 'on' : ''}" data-act="pick" data-id="${t.id}"></span>
    <span class="glyph">${svg(glyph)}</span>
    <span class="info"><span class="t">${esc(title)}</span><span class="m">${datePart}${esc(meta)}${t.comment ? ' · ' + esc(t.comment) : ''}</span></span>
    <span class="amt">${signed(t.amount, t.type)}</span>
  </div>`;
}
function dayLabel(ds) {
  const t = today(), y = new Date(); y.setDate(y.getDate() - 1);
  if (ds === t) return 'Сегодня';
  if (ds === iso(y)) return 'Вчера';
  const d = parseISO(ds);
  return d.toLocaleDateString('ru-RU', d.getFullYear() === new Date().getFullYear() ? { day: 'numeric', month: 'long', weekday: 'short' } : { day: 'numeric', month: 'long', year: 'numeric' });
}

/* ================= тосты и модалки ================= */
function toast(text, kind, undo) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'bad' ? ' bad' : kind === 'warn' ? ' warn' : '');
  el.innerHTML = `<span class="tdot"></span><span>${esc(text)}</span>`;
  let timer;
  const close = () => { clearTimeout(timer); el.classList.add('out'); setTimeout(() => el.remove(), 220); };
  if (undo) { const b = document.createElement('button'); b.textContent = 'Отменить'; b.onclick = () => { close(); undo(); }; el.appendChild(b); }
  $('#toasts').appendChild(el);
  timer = setTimeout(close, undo ? 7000 : 3400);
  return close;
}
let modalClose = null;
function modal(html, onMount) {
  $('#modal').innerHTML = html; $('#modalScrim').classList.add('on');
  modalClose = () => { $('#modalScrim').classList.remove('on'); $('#modal').innerHTML = ''; modalClose = null; };
  if (onMount) onMount($('#modal'));
  const f = $('#modal').querySelector('input,select,button'); if (f) setTimeout(() => f.focus(), 40);
}
$('#modalScrim').addEventListener('click', e => { if (e.target.id === 'modalScrim' && modalClose) modalClose(); });
function confirmModal({ title, text, ok = 'Подтвердить', danger, extra, onOk }) {
  modal(`<h3>${esc(title)}</h3><p>${text}</p>${extra || ''}
    <div class="modal-actions"><button class="m-cancel" data-act="modal-close">Отмена</button>
    <button class="${danger ? 'm-danger' : 'm-ok'}" data-act="modal-ok">${esc(ok)}</button></div>`,
    root => { root.querySelector('[data-act="modal-ok"]').onclick = () => { const v = onOk(root); if (v !== false && modalClose) modalClose(); }; });
}

/* ================= форма операции ================= */
function fieldsHtml(type, t) {
  const accOpts = S.accounts.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('');
  const head = `
    <div class="field"><label>Сумма, ₽</label><input class="amount-in" type="text" inputmode="decimal" data-f="amount" value="${t?.amount ? (t.amount / 100).toFixed(2).replace('.', ',') : ''}" placeholder="0,00"></div>
    <div class="field"><label>Дата</label><input type="date" data-f="day" value="${t?.day || today()}"></div>`;
  const comment = `<div class="field full"><label>Комментарий</label><input type="text" data-f="comment" value="${esc(t?.comment || '')}" placeholder="Магазин, назначение, детали"></div>`;
  if (type === 'transfer') return `<div class="f-grid">${head}
      <div class="field"><label>Со счёта</label><select data-f="from">${accOpts}</select></div>
      <div class="field"><label>На счёт</label><select data-f="to">${accOpts}</select></div>${comment}</div>`;
  const catOpts = catsOf(type).map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  return `<div class="f-grid">${head}
    <div class="field"><label>Счёт</label><select data-f="account">${accOpts}</select></div>
    <div class="field"><label>Категория</label><select data-f="category">${catOpts}</select></div>${comment}</div>`;
}
function renderFields(root, prefix, type, t) {
  root.dataset.type = type; root.innerHTML = fieldsHtml(type, t);
  $$(`[data-act="set-type"][data-prefix="${prefix}"]`).forEach(b => { b.className = b.dataset.type === type ? 'on-' + type : ''; });
  if (type === 'transfer') {
    $('[data-f="from"]', root).value = t?.fromId || S.accounts[0]?.id || '';
    $('[data-f="to"]', root).value = t?.toId || S.accounts[1]?.id || S.accounts[0]?.id || '';
  } else {
    const as = $('[data-f="account"]', root), cs = $('[data-f="category"]', root);
    if (t?.accountId && accById(t.accountId)) as.value = t.accountId;
    if (t?.categoryId && !catsOf(type).some(c => c.id === t.categoryId)) {
      const old = catById(t.categoryId);
      cs.insertAdjacentHTML('afterbegin', `<option value="${esc(t.categoryId)}">${esc(old?.name || 'Прежняя категория')}</option>`);
    }
    if (t?.categoryId) cs.value = t.categoryId;
  }
  if (prefix === 'q') $('#qSubmit').textContent = type === 'income' ? 'Добавить доход' : type === 'expense' ? 'Добавить расход' : 'Добавить перевод';
}
function readForm(root) {
  const type = root.dataset.type || 'expense';
  const amount = parseMoney($('[data-f="amount"]', root).value);
  const day = $('[data-f="day"]', root).value, comment = $('[data-f="comment"]', root).value.trim();
  if (!Number.isFinite(amount) || amount <= 0) { toast('Введите сумму больше нуля', 'bad'); $('[data-f="amount"]', root).focus(); return null; }
  if (!day) { toast('Укажите дату', 'bad'); return null; }
  if (type === 'transfer') {
    const fromId = $('[data-f="from"]', root).value, toId = $('[data-f="to"]', root).value;
    if (S.accounts.length < 2) { toast('Нужно минимум два счёта', 'bad'); return null; }
    if (fromId === toId) { toast('Выберите разные счета', 'bad'); return null; }
    return { type, amount, day, comment, fromId, toId, accountId: null, categoryId: null };
  }
  const accountId = $('[data-f="account"]', root).value, categoryId = $('[data-f="category"]', root).value;
  if (!accountId) { toast('Сначала создайте счёт', 'bad'); return null; }
  if (!categoryId) { toast('Сначала создайте категорию', 'bad'); return null; }
  return { type, amount, day, comment, accountId, categoryId, fromId: null, toId: null };
}
function snapshot(root) {
  return {
    amount: parseMoney($('[data-f="amount"]', root)?.value) || 0,
    day: $('[data-f="day"]', root)?.value || today(),
    comment: $('[data-f="comment"]', root)?.value || '',
    accountId: $('[data-f="account"]', root)?.value, categoryId: $('[data-f="category"]', root)?.value,
    fromId: $('[data-f="from"]', root)?.value, toId: $('[data-f="to"]', root)?.value
  };
}

/* ================= шапка ================= */
function pulseHtml() {
  const map = new Map();
  for (const t of Ledger.period(Core.shift(today(), -13), today())) if (t.type === 'expense') map.set(t.day, (map.get(t.day) || 0) + t.amount);
  const days = []; for (let i = 0; i < 14; i++) { const d = Core.shift(today(), -13 + i); days.push({ d, v: map.get(d) || 0 }); }
  const max = Math.max(1, ...days.map(x => x.v)), total = days.reduce((s, x) => s + x.v, 0);
  const W = 104, H = 22, bw = 5, gap = (W - 14 * bw) / 13;
  const bars = days.map((x, i) => {
    const h = x.v ? Math.max(3, (H - 2) * x.v / max) : 2;
    return `<rect x="${(i * (bw + gap)).toFixed(2)}" y="${(H - h).toFixed(2)}" width="${bw}" height="${h.toFixed(2)}" rx="2" fill="${x.v ? 'var(--coral)' : 'var(--line)'}" opacity="${x.v ? (0.3 + 0.7 * x.v / max).toFixed(2) : '1'}"><title>${esc(humanDate(x.d))} · ${money(x.v)}</title></rect>`;
  }).join('');
  return `<button class="pulse" data-act="goto-analytics" title="Расходы за 14 дней — открыть аналитику">
    <span class="pulse-label">14 дней</span><svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${bars}</svg>
    <span class="pulse-val">−${short(total)} ₽</span></button>`;
}
function renderHeader() {
  $('#topbar').innerHTML = `<div class="brand"><span class="brand-mark">${svg('mark')}</span>
      <span class="brand-text"><b>Бюджет</b><i id="householdLabel"></i></span></div>
    ${pulseHtml()}
    <button class="chip" id="syncChip" data-act="goto-sync" title="Синхронизация — открыть настройки"><span class="dot"></span><span class="ct" id="syncText">—</span></button>`;
  const hl = $('#householdLabel');
  if (hl) hl.textContent = Cloud.householdId ? 'общий доступ семьи' : (Cloud.session ? 'облако подключено' : 'локальное хранилище');
}
function renderChip() {
  const c = $('#syncChip'), t = $('#syncText'); if (!c || !t) return;
  let cls = 'chip', text = 'Локально';
  if (!navigator.onLine) { cls += ' warn'; text = 'Офлайн' + (Cloud.outbox.length ? ' · ' + Cloud.outbox.length : ''); }
  else if (Cloud.error) { cls += ' bad'; text = 'Ошибка облака'; }
  else if (Cloud.busy) { cls += ' busy'; text = 'Синхр…'; }
  else if (Cloud.session && Cloud.householdId) { cls += ' ok'; text = Cloud.outbox.length ? `${Cloud.outbox.length} в очереди` : stamp(Cloud.lastSync); }
  else if (Cloud.session) { cls += ' warn'; text = 'Нет семьи'; }
  c.className = cls; t.textContent = text;
}

/* ================= периоды ================= */
function periodTitle() {
  const m = Core.periodKind(ui.pFrom, ui.pTo);
  if (m === 'all') return 'Всё время';
  if (m === 'day') return parseISO(ui.pFrom).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  if (m === 'month') return cap(monthLabel(ui.pFrom.slice(0, 7), true));
  if (m === 'year') return ui.pFrom.slice(0, 4) + ' год';
  if (!ui.pFrom) return 'до ' + humanDate(ui.pTo);
  if (!ui.pTo) return 'с ' + humanDate(ui.pFrom);
  return humanDate(ui.pFrom) + ' – ' + humanDate(ui.pTo) + (ui.pFrom.slice(0, 4) !== ui.pTo.slice(0, 4) ? ' ' + ui.pTo.slice(0, 4) : '');
}
function setPeriod(from, to) { ui.pFrom = from || ''; ui.pTo = to || ''; ui.activeView = null; closeCal(); renderAll(true); }
function stepPeriod(d) {
  const m = Core.periodKind(ui.pFrom, ui.pTo);
  if (m === 'all' || m === 'open') return;
  if (m === 'month') { const a = addMonths(parseISO(ui.pFrom), d); setPeriod(iso(a), iso(monthEnd(a))); return; }
  if (m === 'year') { const y = +ui.pFrom.slice(0, 4) + d; setPeriod(`${y}-01-01`, `${y}-12-31`); return; }
  const span = m === 'day' ? 1 : Core.daysBetween(ui.pFrom, ui.pTo) + 1;
  setPeriod(Core.shift(ui.pFrom, d * span), Core.shift(ui.pTo, d * span));
}
const PRESETS = [{ k: 'today', n: 'Сегодня' }, { k: 'yesterday', n: 'Вчера' }, { k: 'month', n: 'Этот месяц' }, { k: 'prev', n: 'Прошлый месяц' }, { k: '30', n: '30 дней' }, { k: '90', n: '90 дней' }, { k: 'year', n: 'Этот год' }, { k: 'all', n: 'Всё время' }];
function presetRange(k, now = new Date()) {
  if (k === 'today') return { from: iso(now), to: iso(now) };
  if (k === 'yesterday') { const y = new Date(now); y.setDate(y.getDate() - 1); return { from: iso(y), to: iso(y) }; }
  if (k === 'month') return Core.monthBounds(now, 0);
  if (k === 'prev') return Core.monthBounds(now, -1);
  if (k === '30') return { from: Core.shift(iso(now), -29), to: iso(now) };
  if (k === '90') return { from: Core.shift(iso(now), -89), to: iso(now) };
  if (k === 'year') return { from: iso(new Date(now.getFullYear(), 0, 1)), to: iso(new Date(now.getFullYear(), 11, 31)) };
  return { from: '', to: '' };
}
const monthRange = off => Core.monthBounds(new Date(), off);
function activePreset() { for (const p of PRESETS) { const r = presetRange(p.k); if (r.from === ui.pFrom && r.to === ui.pTo) return p.k; } return null; }
function openCal() {
  ui.cal.open = true; ui.cal.pending = null;
  ui.cal.month = ui.pFrom ? parseISO(ui.pFrom.slice(0, 7) + '-01') : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  renderCal(); positionCal(); $('#calScrim').classList.add('on');
}
function closeCal() { if (!ui.cal.open) return; ui.cal.open = false; ui.cal.pending = null; $('#cal').classList.remove('on'); $('#calScrim').classList.remove('on'); }
function positionCal() {
  const cal = $('#cal'); if (!ui.cal.open) return;
  cal.classList.add('on');
  if (window.innerWidth <= 760) { cal.style.left = ''; cal.style.top = ''; return; }
  const bar = $('#periodBar').getBoundingClientRect(), w = cal.offsetWidth, h = cal.offsetHeight;
  cal.style.left = clamp(bar.left, 12, Math.max(12, window.innerWidth - w - 12)) + 'px';
  let top = bar.bottom + 8;
  if (top + h > window.innerHeight - 12) top = Math.max(12, bar.top - h - 8);
  cal.style.top = top + 'px';
}
function dayActivity() { const m = new Map(); for (const t of S.transactions) if (t.type === 'expense') m.set(t.day, (m.get(t.day) || 0) + t.amount); return m; }
function monthGrid(base, act, maxAct) {
  const y = base.getFullYear(), m = base.getMonth();
  const offset = (new Date(y, m, 1).getDay() + 6) % 7;
  const start = new Date(y, m, 1 - offset);
  const from = ui.cal.pending || ui.pFrom, to = ui.cal.pending || ui.pTo;
  let cells = '';
  ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].forEach((d, i) => { cells += `<div class="cal-dow${i > 4 ? ' we' : ''}">${d}</div>`; });
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i), s = iso(d);
    const a = act.get(s) || 0, o = a ? clamp(0.28 + (a / maxAct) * 0.72, .28, 1) : 0;
    cells += `<button type="button" class="cal-day${d.getMonth() !== m ? ' out' : ''}${from && to && s >= from && s <= to ? ' in' : ''}${s === from || s === to ? ' edge' : ''}${s === today() ? ' today' : ''}" data-act="cal-day" data-d="${s}" title="${a ? 'Расход ' + money(a) : 'Нет расходов'}">${d.getDate()}${a ? `<span class="cal-act" style="--o:${o.toFixed(2)}"></span>` : ''}</button>`;
  }
  return `<div><div class="cal-cap">${cap(monthLabel(iso(base).slice(0, 7), true))}</div><div class="cal-grid">${cells}</div></div>`;
}
function renderCal() {
  const cal = $('#cal'); if (!ui.cal.open) { cal.classList.remove('on'); return; }
  const two = window.innerWidth >= 760, act = dayActivity(), maxAct = Math.max(1, ...Array.from(act.values()));
  const base = ui.cal.month, months = two ? [base, addMonths(base, 1)] : [base];
  const title = two ? `${cap(monthLabel(iso(base).slice(0, 7)))} — ${cap(monthLabel(iso(addMonths(base, 1)).slice(0, 7), true))}` : cap(monthLabel(iso(base).slice(0, 7), true));
  const ap = activePreset();
  cal.innerHTML = `<div class="cal-top"><div class="cal-title">${esc(title)}</div>
      <div class="cal-nav"><button type="button" data-act="cal-nav" data-d="-1" aria-label="Назад">${svg('left')}</button><button type="button" data-act="cal-nav" data-d="1" aria-label="Вперёд">${svg('right')}</button></div></div>
    <div class="cal-body"><div class="cal-presets">${PRESETS.map(p => `<button type="button" class="cal-preset${ap === p.k ? ' on' : ''}" data-act="cal-preset" data-k="${p.k}">${p.n}</button>`).join('')}</div>
      <div class="cal-months${two ? ' two' : ''}">${months.map(m => monthGrid(m, act, maxAct)).join('')}</div></div>
    <div class="cal-foot"><div class="cal-inputs"><input type="date" id="calFrom" value="${ui.pFrom}" aria-label="Начало периода"><span>→</span><input type="date" id="calTo" value="${ui.pTo}" aria-label="Конец периода"></div>
      <div class="cal-foot-actions"><button type="button" class="ghost-btn sm" data-act="cal-preset" data-k="all">Сбросить</button><button type="button" class="ghost-btn sm on" data-act="cal-close">Готово</button></div>
      <div class="cal-hint" id="calHint"></div></div>`;
  paintRange(); updateCalHint();
}
function paintRange(hover) {
  let from = ui.pFrom, to = ui.pTo;
  if (ui.cal.pending) { from = ui.cal.pending; to = hover || ui.cal.pending; }
  const a = from && to ? (from <= to ? from : to) : from, b = from && to ? (from <= to ? to : from) : to;
  $$('.cal-day', $('#cal')).forEach(c => { const d = c.dataset.d; c.classList.toggle('in', !!(a && b && d >= a && d <= b)); c.classList.toggle('edge', d === a || d === b); });
}
function updateCalHint() {
  const hint = $('#calHint'); if (!hint) return;
  if (ui.cal.pending) { hint.innerHTML = `Начало: <b>${humanDate(ui.cal.pending)}</b> — выберите конечную дату`; return; }
  const per = Ledger.period(ui.pFrom, ui.pTo);
  const inc = sum(per.filter(t => t.type === 'income'), t => t.amount), exp = sum(per.filter(t => t.type === 'expense'), t => t.amount);
  hint.innerHTML = `${esc(periodTitle())} · ${per.length} ${plural(per.length, 'операция', 'операции', 'операций')} · доход <b>${money(inc)}</b> · расход <b>${money(exp)}</b>`;
}
function pickDay(d) {
  if (!ui.cal.pending) { ui.cal.pending = d; paintRange(); updateCalHint(); return; }
  const a = ui.cal.pending; ui.cal.pending = null;
  setPeriod(a <= d ? a : d, a <= d ? d : a);
}

/* ================= рендер операций ================= */
function renderOpsKpis() {
  const total = Array.from(balances().values()).reduce((a, b) => a + b, 0);
  const per = Ledger.period(ui.pFrom, ui.pTo);
  const inc = sum(per.filter(t => t.type === 'income'), t => t.amount), exp = sum(per.filter(t => t.type === 'expense'), t => t.amount);
  const label = periodTitle();
  $('#opsKpis').innerHTML = `
    <div class="kpi" style="--k:var(--cyan)"><span>Общий баланс</span><b class="num">${money(total)}</b><i>${S.accounts.length} ${plural(S.accounts.length, 'счёт', 'счёта', 'счетов')}</i></div>
    <div class="kpi pos" style="--k:var(--mint)"><span>Доходы · ${esc(label)}</span><b class="num">${money(inc)}</b><i>${per.filter(t => t.type === 'income').length} ${plural(per.filter(t => t.type === 'income').length, 'операция', 'операции', 'операций')}</i></div>
    <div class="kpi neg" style="--k:var(--coral)"><span>Расходы · ${esc(label)}</span><b class="num">${money(exp)}</b><i>${per.filter(t => t.type === 'expense').length} ${plural(per.filter(t => t.type === 'expense').length, 'операция', 'операции', 'операций')}</i></div>`;
}
function renderPeriodBar() {
  const per = Ledger.period(ui.pFrom, ui.pTo);
  const exp = sum(per.filter(t => t.type === 'expense'), t => t.amount);
  const dis = Core.periodKind(ui.pFrom, ui.pTo) === 'all' || Core.periodKind(ui.pFrom, ui.pTo) === 'open';
  $('#periodBar').innerHTML = `
    <button class="pb-step" data-act="period-step" data-d="-1" ${dis ? 'disabled' : ''} aria-label="Предыдущий период">${svg('left')}</button>
    <button class="pb-main" data-act="period-open" aria-label="Выбрать период"><span class="pb-ico">${svg('calendar')}</span>
      <span class="pb-txt"><span class="pb-title">${esc(periodTitle())}</span><span class="pb-sub">${per.length} оп. · −${short(exp)} ₽</span></span></button>
    <button class="pb-step" data-act="period-step" data-d="1" ${dis ? 'disabled' : ''} aria-label="Следующий период">${svg('right')}</button>`;
}
function renderFilters() {
  const open = !!S.prefs.filtersOpen;
  $('#filtersPanel').hidden = !open;
  const cnt = activeFilters().length, btn = $('#filtersBtn');
  btn.classList.toggle('on', open || cnt > 0); btn.setAttribute('aria-expanded', String(open));
  const badge = $('#filtersCnt'); badge.hidden = cnt === 0; badge.textContent = String(cnt);
  const base = Ledger.period(ui.pFrom, ui.pTo);
  const c = { all: base.length, expense: 0, income: 0, transfer: 0 };
  base.forEach(t => c[t.type]++);
  const crit = criteria(), ctx = filterCtx();
  const accCounts = new Map(S.accounts.map(a => [a.id, 0]));
  const catCounts = new Map();
  for (const t of base) {
    if (Core.matches(t, Object.assign({}, crit, { account: 'all' }), ctx)) {
      if (t.type === 'transfer') { accCounts.set(t.fromId, (accCounts.get(t.fromId) || 0) + 1); accCounts.set(t.toId, (accCounts.get(t.toId) || 0) + 1); }
      else accCounts.set(t.accountId, (accCounts.get(t.accountId) || 0) + 1);
    }
    if (Core.matches(t, Object.assign({}, crit, { category: 'all' }), ctx)) catCounts.set(t.categoryId, (catCounts.get(t.categoryId) || 0) + 1);
  }
  const set = (el, html, val) => { el.innerHTML = html; el.value = val; if (el.value !== val) el.selectedIndex = 0; };
  set($('#fType'), `<option value="all">Все типы · ${c.all}</option>` + ['expense', 'income', 'transfer'].map(k => `<option value="${k}">${TYPE_NAME[k]} · ${c[k]}</option>`).join(''), ui.fType);
  set($('#fAccount'), `<option value="all">Все счета</option>` + S.accounts.map(a => `<option value="${a.id}">${esc(a.name)} · ${accCounts.get(a.id) || 0}</option>`).join(''), ui.fAccount);
  set($('#fCategory'), `<option value="all">Все категории</option>` + ['expense', 'income'].map(tp => {
    const list = catsOf(tp); if (!list.length) return '';
    return `<optgroup label="${tp === 'expense' ? 'Расходы' : 'Доходы'}">` + list.map(x => `<option value="${x.id}">${esc(x.name)} · ${catCounts.get(x.id) || 0}</option>`).join('') + '</optgroup>';
  }).join(''), ui.fCategory);
  set($('#fSort'), Object.keys(SORT_NAME).map(k => `<option value="${k}">${SORT_NAME[k]}</option>`).join(''), ui.sort);
  ui.fType = $('#fType').value; ui.fAccount = $('#fAccount').value; ui.fCategory = $('#fCategory').value; ui.sort = $('#fSort').value;
  if ($('#fMin').value !== ui.fMin) $('#fMin').value = ui.fMin;
  if ($('#fMax').value !== ui.fMax) $('#fMax').value = ui.fMax;
  $('.search').classList.toggle('filled', !!ui.search);
  $('#selectToggle').classList.toggle('on', ui.selectMode);
  const act = activeFilters();
  $('#activeChips').innerHTML = act.length
    ? act.map(f => `<span class="fchip">${esc(f.label)}: <b>${esc(f.value)}</b><i class="x" data-act="clear-filter" data-k="${f.k}" title="Снять"></i></span>`).join('') + `<button class="chip-reset" data-act="reset-filters">Сбросить всё</button>`
    : (open ? `<span class="chip-hint">Фильтры не заданы</span>` : '');
  $('#viewsRow').innerHTML = S.views.map(v => `<button class="vchip ${ui.activeView === v.id ? 'on' : ''}" data-act="apply-view" data-id="${v.id}">${esc(v.name)}${v.system ? '' : `<i class="x" data-act="del-view" data-id="${v.id}"></i>`}</button>`).join('') + `<button class="vchip" data-act="save-view">+ Сохранить вид</button>`;
}
function renderList(reset) {
  $('#txList').classList.toggle('selecting', ui.selectMode);
  VList.build(); VList.mount(reset);
  const all = Filt.all;
  const inc = sum(all.filter(t => t.type === 'income'), t => t.amount), exp = sum(all.filter(t => t.type === 'expense'), t => t.amount);
  $('#listFoot').innerHTML = `<span>В выборке <b>${all.length}</b> · в базе <b>${S.transactions.length}</b> · <span id="vStat">окно ${VList.rendered} из ${VList.rows.length}</span></span>
    <span>Доход <b>${money(inc)}</b> · Расход <b>${money(exp)}</b></span>`;
  const more = [];
  const outside = S.transactions.length - Ledger.period(ui.pFrom, ui.pTo).length;
  if (outside > 0 && (ui.pFrom || ui.pTo)) more.push(`<button class="ghost-btn more-btn" data-act="cal-preset" data-k="all">Все периоды · ещё ${outside}</button>`);
  more.push(`<button class="ghost-btn" id="toTopBtn" data-act="list-top" hidden>${svg('up')} К началу списка</button>`);
  $('#listMore').innerHTML = more.join('');
  renderBulk();
}
function renderBulk() {
  const bar = $('#bulkbar');
  if (!ui.selectMode) { bar.hidden = true; return; }
  bar.hidden = false;
  const items = S.transactions.filter(t => ui.selected.has(t.id));
  if (!items.length) {
    bar.innerHTML = `<div class="bulk-top"><b>Режим выбора</b><span class="sum">Нажмите на строку, чтобы отметить</span><span class="sp"></span>
      <button class="ghost-btn sm" data-act="bulk-all">Выбрать все ${Filt.all.length}</button>
      <button class="ghost-btn sm" data-act="toggle-select">Выйти</button></div>`;
    return;
  }
  const inc = sum(items.filter(t => t.type === 'income'), t => t.amount), exp = sum(items.filter(t => t.type === 'expense'), t => t.amount);
  const tr = items.filter(t => t.type === 'transfer').length, parts = [];
  if (inc) parts.push(`<span class="i">+${money(inc)}</span>`);
  if (exp) parts.push(`<span class="e">−${money(exp)}</span>`);
  if (tr) parts.push(`переводов: ${tr}`);
  bar.innerHTML = `<div class="bulk-top"><b>${items.length} ${plural(items.length, 'операция', 'операции', 'операций')}</b>
      <span class="sum">${parts.join(' · ') || '—'}</span><span class="sp"></span>
      <button class="ghost-btn sm" data-act="bulk-all">Все ${Filt.all.length}</button>
      <button class="ghost-btn sm" data-act="bulk-invert">Инвертировать</button>
      <button class="ghost-btn sm" data-act="bulk-none">Снять</button></div>
    <div class="bulk-actions">
      <select data-act="bulk-cat"><option value="">Категория…</option>
        <optgroup label="Расходы">${catsOf('expense').map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</optgroup>
        <optgroup label="Доходы">${catsOf('income').map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</optgroup></select>
      <select data-act="bulk-acc"><option value="">Счёт…</option>${S.accounts.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select>
      <button class="ghost-btn sm" data-act="bulk-date">Дата…</button>
      <button class="ghost-btn sm" data-act="bulk-dup">Дублировать</button>
      <button class="ghost-btn sm" data-act="bulk-export">CSV</button>
      <button class="ghost-btn sm danger" data-act="bulk-del">Удалить</button></div>`;
}

/* ================= счета и категории ================= */
function renderAccounts() {
  const bal = balances();
  $('#totalAll').textContent = money(Array.from(bal.values()).reduce((a, b) => a + b, 0));
  $('#heroChips').innerHTML = KIND_ORDER.map(k => `<span class="hchip">${KINDS[k].name}: ${money(S.accounts.filter(a => a.kind === k).reduce((s, a) => s + (bal.get(a.id) || 0), 0))}</span>`).join('');
  const ordered = S.accounts.slice().sort((a, b) => a.position - b.position);
  let html = '';
  for (const k of KIND_ORDER) {
    const group = ordered.filter(a => a.kind === k); if (!group.length) continue;
    const gt = group.reduce((s, a) => s + (bal.get(a.id) || 0), 0);
    html += `<div class="agroup"><div class="ghead ${k}"><span class="gi">${svg(KINDS[k].icon)}</span>${KINDS[k].name}<span class="cnt">${group.length}</span><span class="gt num">${money(gt)}</span></div><div class="sortable" data-sort="accounts">`;
    html += group.map(a => {
      const b = bal.get(a.id) || 0;
      return `<div class="acc" data-id="${a.id}" data-act="edit-acc" title="Нажмите, чтобы изменить">
        <span class="handle" data-drag="1" title="Перетащите для порядка"></span>
        <span class="cd" style="background:${a.color}"></span>
        <span class="info"><span class="nm">${esc(a.name)}</span>${a.description ? `<span class="ds">${esc(a.description)}</span>` : ''}</span>
        <span class="bal num ${b < 0 ? 'neg' : ''}">${money(b)}</span></div>`;
    }).join('');
    html += `</div></div>`;
  }
  $('#accountsList').innerHTML = html || `<div class="card empty"><b>Счетов пока нет</b>Добавьте карту, наличные или накопительный счёт.</div>`;
  bindSortables();
}
function accountModal(id) {
  const a = id ? accById(id) : null, bal = balances();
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
    <div class="modal-actions"><button class="m-cancel" data-act="modal-close">Отмена</button>${a ? '<button class="m-danger" id="mDelete">Удалить</button>' : ''}<button class="m-ok" id="mSave">Сохранить</button></div>`,
    root => {
      root.querySelectorAll('.kind').forEach(b => b.onclick = () => { kind = b.dataset.kind; root.querySelectorAll('.kind').forEach(x => x.classList.toggle('on', x === b)); });
      root.querySelectorAll('.sw').forEach(b => b.onclick = () => { color = b.dataset.c; root.querySelectorAll('.sw').forEach(x => x.classList.toggle('on', x === b)); });
      $('#mSave', root).onclick = () => {
        const name = $('#mName', root).value.trim();
        if (!name) { toast('Введите название счёта', 'bad'); return; }
        const description = $('#mDesc', root).value.trim();
        const target = parseMoney($('#mBal', root).value), val = Number.isFinite(target) ? target : 0;
        if (a) {
          Cloud.capture('accounts', a);
          const delta = val - (bal.get(a.id) || 0);
          a.opening += delta; a.name = name; a.description = description; a.kind = kind; a.color = color;
          touch(a); Ledger.opening(a.id, delta); Cloud.queue('accounts', 'upsert', a); bump();
        } else {
          const na = { id: uid(), name, description, kind, color, opening: val, position: S.accounts.length, updatedAt: Date.now(), rev: 1 };
          S.accounts.push(na); Ledger.openAccount(na); Cloud.queue('accounts', 'upsert', na); bump();
        }
        modalClose(); commit(a ? 'Счёт обновлён' : 'Счёт добавлен');
      };
      const del = $('#mDelete', root); if (del) del.onclick = () => { modalClose(); deleteAccount(id); };
    });
}
function deleteAccount(id) {
  const a = accById(id); if (!a) return;
  const linked = S.transactions.filter(t => touches(t, id));
  if (S.accounts.length === 1) { toast('Должен остаться хотя бы один счёт', 'bad'); return; }
  confirmModal({
    title: `Удалить «${a.name}»?`,
    text: linked.length ? `К счёту привязано <b>${linked.length}</b> операций. Они будут удалены вместе со счётом — действие можно отменить.` : 'Операций по счёту нет. Действие можно отменить.',
    ok: linked.length ? `Удалить счёт и ${linked.length} операций` : 'Удалить счёт', danger: true,
    onOk: () => {
      const pos = S.accounts.findIndex(x => x.id === id);
      S.accounts.splice(pos, 1);
      S.transactions = S.transactions.filter(t => !touches(t, id));
      linked.forEach(t => Cloud.queue('transactions', 'delete', { id: t.id }));
      Cloud.queue('accounts', 'delete', { id });
      Ledger.rebuild(); reindex(S.accounts, 'accounts');
      commit('Счёт удалён', () => { S.accounts.splice(pos, 0, a); S.transactions.push(...linked); Ledger.rebuild(); reindex(S.accounts, 'accounts'); linked.forEach(t => Cloud.queue('transactions', 'upsert', t)); Cloud.queue('accounts', 'upsert', a); commit(); });
    }
  });
}
function renderCats() {
  ['expense', 'income'].forEach(type => {
    $('#cats-' + type).innerHTML = catsOf(type).map(c => `
      <div class="cat" data-id="${c.id}">
        <span class="handle" data-drag="1" title="Перетащите для порядка"></span>
        <span class="nm">${esc(c.name)}</span>
        <span class="aa">
          <button type="button" class="ib" data-act="rename-cat" data-id="${c.id}" title="Переименовать">${svg('edit')}</button>
          <button type="button" class="ib del" data-act="del-cat" data-id="${c.id}" title="Удалить">${svg('trash')}</button>
        </span>
      </div>`).join('') || `<div class="empty" style="padding:12px 0">Категорий нет</div>`;
  });
  bindSortables();
  $('#dataStats').textContent = `${S.transactions.length} операций · ${S.accounts.length} счетов · ${S.categories.length} категорий`;
}
function renameCat(id) {
  const c = catById(id); if (!c) return;
  modal(`<h3>Категория «${esc(c.name)}»</h3>
    <div class="field"><label>Название</label><input id="cName" value="${esc(c.name)}"></div>
    <div class="modal-actions"><button class="m-cancel" data-act="modal-close">Отмена</button><button class="m-danger" id="cDel">Удалить</button><button class="m-ok" id="cSave">Сохранить</button></div>`,
    root => {
      $('#cSave', root).onclick = () => {
        const v = $('#cName', root).value.trim();
        if (!v) { toast('Название не может быть пустым', 'bad'); return; }
        if (catsOf(c.type).some(x => x.id !== c.id && x.name.toLowerCase() === v.toLowerCase())) { toast('Такая категория уже есть', 'bad'); return; }
        Cloud.capture('categories', c);
        const before = c.name; c.name = v; touch(c); Cloud.queue('categories', 'upsert', c); bump();
        modalClose(); commit('Категория обновлена', () => { c.name = before; touch(c); Cloud.queue('categories', 'upsert', c); commit(); });
      };
      $('#cDel', root).onclick = () => { modalClose(); deleteCat(id); };
      $('#cName', root).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#cSave', root).click(); } });
    });
}
function deleteCat(id) {
  const c = catById(id); if (!c) return;
  const used = S.transactions.filter(t => t.categoryId === id), others = catsOf(c.type).filter(x => x.id !== id);
  if (!others.length) { toast('Нужна хотя бы одна категория', 'bad'); return; }
  confirmModal({
    title: `Удалить «${c.name}»?`,
    text: used.length ? `Категория используется в <b>${used.length}</b> операциях. Выберите, куда их перенести.` : 'Категория не используется в операциях.',
    ok: 'Удалить категорию', danger: true,
    extra: used.length ? `<div class="field"><label>Перенести операции в</label><select id="reassign">${others.map(o => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select></div>` : '',
    onOk: root => {
      const to = used.length ? $('#reassign', root).value : null;
      const prevIds = used.map(t => t.id), pos = S.categories.findIndex(x => x.id === id);
      used.forEach(t => editTx(t, { categoryId: to }));
      S.categories.splice(pos, 1); Cloud.queue('categories', 'delete', { id });
      reindex(catsOf(c.type), 'categories');
      commit('Категория удалена', () => {
        S.categories.splice(pos, 0, c); Cloud.queue('categories', 'upsert', c);
        prevIds.forEach(tid => { const t = S.transactions.find(x => x.id === tid); if (t) editTx(t, { categoryId: id }); });
        reindex(catsOf(c.type), 'categories'); commit();
      });
    }
  });
}

/* ================= аналитика ================= */
function monthsBack(n) { const out = [], now = new Date(); for (let i = n - 1; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); const k = iso(d).slice(0, 7); out.push({ key: k, label: monthLabel(k), end: iso(monthEnd(d)) }); } return out; }
function rangeDays() {
  const n = new Date();
  if (ui.range === 'all') return { from: '', to: '', label: 'всё время' };
  if (ui.range === 'year') return { from: iso(new Date(n.getFullYear(), 0, 1)), to: iso(new Date(n.getFullYear(), 11, 31)), label: String(n.getFullYear()) };
  const r = monthRange(ui.range === 'prev' ? -1 : 0);
  return { from: r.from, to: r.to, label: monthLabel(r.from.slice(0, 7), true) };
}
function tipFor(box) { let t = box.querySelector('.tip'); if (!t) { t = document.createElement('div'); t.className = 'tip'; box.appendChild(t); } return t; }
function showTip(box, x, y, html) { const tip = tipFor(box); tip.innerHTML = html; tip.classList.add('on'); const r = box.getBoundingClientRect(); tip.style.left = clamp(x, 60, Math.max(60, r.width - 60)) + 'px'; tip.style.top = clamp(y, 34, Math.max(34, r.height)) + 'px'; }
const hideTip = box => { const t = box.querySelector('.tip'); if (t) t.classList.remove('on'); };
function drawDonut() {
  const box = $('#donut'); if (!box) return;
  const { from, to } = rangeDays();
  const rows = Ledger.period(from, to).filter(t => t.type === 'expense');
  const map = new Map(); rows.forEach(t => map.set(t.categoryId, (map.get(t.categoryId) || 0) + t.amount));
  const data = Array.from(map.entries()).map(([id, v]) => ({ id, v, c: catById(id) })).sort((a, b) => b.v - a.v);
  const total = data.reduce((s, d) => s + d.v, 0);
  $('#donutSub').textContent = rangeDays().label;
  if (!total) { box.innerHTML = `<div class="empty" style="padding:28px 0"><b>Нет расходов</b>За выбранный период трат не было.</div>`; $('#donutLegend').innerHTML = ''; return; }
  const R = 78, CX = 100, CY = 100, SW = 26, GAP = data.length > 1 ? .022 : 0;
  let a = -Math.PI / 2, paths = '';
  data.forEach((d, i) => {
    const frac = d.v / total, a1 = a + frac * Math.PI * 2 - GAP, large = (a1 - a) > Math.PI ? 1 : 0;
    const p = ang => [CX + R * Math.cos(ang), CY + R * Math.sin(ang)];
    const [x0, y0] = p(a), [x1, y1] = p(a1);
    paths += `<path class="seg-arc" data-i="${i}" d="M${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}" fill="none" stroke="${d.c?.color || PALETTE[i % PALETTE.length]}" stroke-width="${SW}"/>`;
    a += frac * Math.PI * 2;
  });
  box.innerHTML = `<svg viewBox="0 0 200 200" class="donut-svg" style="max-height:210px"><circle cx="100" cy="100" r="${R}" fill="none" stroke="var(--line-soft)" stroke-width="${SW}"/>${paths}
    <text x="100" y="94" text-anchor="middle" class="axis" style="font-size:9px;letter-spacing:1px">ВСЕГО</text>
    <text x="100" y="112" text-anchor="middle" id="donutCenter" style="fill:var(--text);font-family:'Space Grotesk';font-size:15px;font-weight:700">${short(total)} ₽</text></svg>`;
  $('#donutLegend').innerHTML = data.map((d, i) => `<div class="lg" data-i="${i}"><span class="cd" style="background:${d.c?.color || PALETTE[i % PALETTE.length]}"></span><span class="nm">${esc(d.c?.name || 'Без категории')}</span><span class="vl">${money(d.v)}</span><span class="pc">${(d.v / total * 100).toFixed(1)}%</span></div>`).join('');
  const svgEl = box.querySelector('svg'), center = box.querySelector('#donutCenter');
  const hot = i => { svgEl.classList.toggle('dim', i !== null); $$('.seg-arc', svgEl).forEach(p => p.classList.toggle('hot', +p.dataset.i === i)); $$('.lg', $('#donutLegend')).forEach(l => l.style.background = (+l.dataset.i === i) ? 'var(--ink-700)' : ''); center.textContent = i === null ? short(total) + ' ₽' : short(data[i].v) + ' ₽'; };
  const drill = i => { ui.fCategory = data[i].id; S.prefs.filtersOpen = true; setView('ops'); renderAll(true); };
  $$('.seg-arc', svgEl).forEach(p => {
    p.addEventListener('pointerenter', () => hot(+p.dataset.i));
    p.addEventListener('pointermove', e => { const d = data[+p.dataset.i], r = box.getBoundingClientRect(); showTip(box, e.clientX - r.left, e.clientY - r.top, `<b>${esc(d.c?.name || 'Без категории')}</b>${money(d.v)} · ${(d.v / total * 100).toFixed(1)}%`); });
    p.addEventListener('pointerleave', () => { hot(null); hideTip(box); });
    p.addEventListener('click', () => drill(+p.dataset.i));
  });
  $$('.lg', $('#donutLegend')).forEach(l => {
    l.addEventListener('pointerenter', () => hot(+l.dataset.i));
    l.addEventListener('pointerleave', () => hot(null));
    l.addEventListener('click', () => drill(+l.dataset.i));
  });
}
function drawBars() {
  const box = $('#bars'); if (!box) return;
  const ms = monthsBack(12);
  const inc = ms.map(m => sum(Ledger.period(m.key + '-01', m.end).filter(t => t.type === 'income'), t => t.amount));
  const exp = ms.map(m => sum(Ledger.period(m.key + '-01', m.end).filter(t => t.type === 'expense'), t => t.amount));
  const max = Math.max(1, ...inc, ...exp);
  const W = 720, H = 250, PL = 52, PB = 26, PT = 12, iw = (W - PL - 8) / 12, bw = Math.min(15, iw / 2.6);
  const y = v => PT + (H - PT - PB) * (1 - v / max);
  let grid = '', ticks = '';
  for (let i = 0; i <= 4; i++) { const v = max * i / 4, yy = y(v); grid += `<line class="grid-line" x1="${PL}" y1="${yy.toFixed(1)}" x2="${W - 6}" y2="${yy.toFixed(1)}"/>`; ticks += `<text class="axis" x="${PL - 8}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${short(v)}</text>`; }
  let bars = '', labels = '';
  ms.forEach((m, i) => {
    const cx = PL + iw * i + iw / 2, hi = Math.max(2, (H - PT - PB) * inc[i] / max), he = Math.max(2, (H - PT - PB) * exp[i] / max);
    bars += `<g class="bargroup" data-i="${i}"><rect x="${(cx - bw - 2).toFixed(1)}" y="${(H - PB - hi).toFixed(1)}" width="${bw}" height="${hi.toFixed(1)}" rx="4" fill="var(--mint)" class="bar-r"/><rect x="${(cx + 2).toFixed(1)}" y="${(H - PB - he).toFixed(1)}" width="${bw}" height="${he.toFixed(1)}" rx="4" fill="var(--coral)" class="bar-r"/><rect x="${(cx - iw / 2).toFixed(1)}" y="${PT}" width="${iw.toFixed(1)}" height="${H - PT - PB}" fill="transparent"/></g>`;
    labels += `<text class="axis" x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(m.label)}</text>`;
  });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:100%">${grid}${ticks}${bars}${labels}</svg>
    <div style="display:flex;gap:14px;margin-top:8px;font-size:11px;color:var(--muted)"><span><i style="display:inline-block;width:9px;height:9px;border-radius:3px;background:var(--mint);margin-right:6px"></i>Доходы</span><span><i style="display:inline-block;width:9px;height:9px;border-radius:3px;background:var(--coral);margin-right:6px"></i>Расходы</span></div>`;
  $$('.bargroup', box).forEach(g => {
    g.addEventListener('pointermove', e => { const i = +g.dataset.i, r = box.getBoundingClientRect(); $$('.bargroup', box).forEach(x => x.classList.toggle('hot', x === g)); showTip(box, e.clientX - r.left, e.clientY - r.top, `<b>${monthLabel(ms[i].key, true)}</b>Доход ${money(inc[i])}<br>Расход ${money(exp[i])}`); });
    g.addEventListener('pointerleave', () => { g.classList.remove('hot'); hideTip(box); });
    g.addEventListener('click', () => { const d = parseISO(ms[+g.dataset.i].key + '-01'); setPeriod(iso(d), iso(monthEnd(d))); setView('ops'); });
  });
}
function drawSavings() {
  const box = $('#savings'); if (!box) return;
  const ids = S.accounts.filter(a => a.kind === 'savings').map(a => a.id), ms = monthsBack(12);
  const vals = ms.map(m => ids.reduce((s, id) => s + balanceAt(id, m.end), 0));
  const delta = (vals[vals.length - 1] || 0) - (vals[0] || 0);
  $('#savSub').innerHTML = ids.length ? `${ids.length} ${plural(ids.length, 'счёт', 'счёта', 'счетов')} · <span style="color:${delta >= 0 ? 'var(--ok)' : 'var(--bad)'}">${delta >= 0 ? '+' : '−'}${money(Math.abs(delta))} за год</span>` : 'нет счетов накоплений';
  if (!ids.length) { box.innerHTML = `<div class="empty" style="padding:26px 0"><b>Нет накопительных счетов</b>Создайте счёт типа «Накопления» на вкладке «Счета».</div>`; return; }
  const max = Math.max(1, ...vals), min = Math.min(...vals, 0);
  const W = 560, H = 230, PL = 50, PB = 24, PT = 14;
  const x = i => PL + (W - PL - 10) * (i / (ms.length - 1)), y = v => PT + (H - PT - PB) * (1 - (v - min) / (max - min || 1));
  const pts = vals.map((v, i) => [x(i), y(v)]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  let grid = '';
  for (let i = 0; i <= 3; i++) { const v = min + (max - min) * i / 3, yy = y(v); grid += `<line class="grid-line" x1="${PL}" y1="${yy.toFixed(1)}" x2="${W - 10}" y2="${yy.toFixed(1)}"/><text class="axis" x="${PL - 8}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${short(v)}</text>`; }
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:100%">
    <defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a98bff" stop-opacity=".45"/><stop offset="1" stop-color="#a98bff" stop-opacity="0"/></linearGradient></defs>
    ${grid}<path d="${line} L${x(ms.length - 1).toFixed(1)} ${H - PB} L${PL} ${H - PB} Z" fill="url(#sg)"/>
    <path d="${line}" fill="none" stroke="var(--violet)" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
    ${pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3" fill="var(--violet)"/>`).join('')}
    ${ms.map((m, i) => i % 2 === 0 || i === ms.length - 1 ? `<text class="axis" x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(m.label)}</text>` : '').join('')}
    <rect id="savHit" x="${PL}" y="0" width="${W - PL}" height="${H - PB}" fill="transparent"/><line id="savCross" x1="0" y1="${PT}" x2="0" y2="${H - PB}" stroke="var(--violet)" stroke-width="1" opacity="0"/></svg>`;
  const hit = $('#savHit', box), cross = $('#savCross', box);
  hit.addEventListener('pointermove', e => {
    const r = box.getBoundingClientRect(), rel = (e.clientX - r.left) / r.width * W;
    let i = 0, best = 1e9; pts.forEach((p, k) => { const d = Math.abs(p[0] - rel); if (d < best) { best = d; i = k; } });
    cross.setAttribute('x1', pts[i][0]); cross.setAttribute('x2', pts[i][0]); cross.setAttribute('opacity', '.5');
    showTip(box, pts[i][0] / W * r.width, pts[i][1] / H * r.height, `<b>${monthLabel(ms[i].key, true)}</b>${money(vals[i])}`);
  });
  hit.addEventListener('pointerleave', () => { cross.setAttribute('opacity', '0'); hideTip(box); });
}
function renderAlloc() {
  const bal = balances();
  const rows = S.accounts.map(a => ({ a, v: bal.get(a.id) || 0 })).sort((x, y) => y.v - x.v);
  const total = rows.reduce((s, r) => s + Math.max(0, r.v), 0) || 1;
  $('#alloc').innerHTML = rows.map(r => `<div style="margin-bottom:11px">
      <div class="mini-row"><span class="cd" style="background:${r.a.color}"></span><span class="nm">${esc(r.a.name)}</span><span class="vl num">${money(r.v)}</span></div>
      <div class="bar-track"><div class="bar-fill" style="width:${clamp(r.v / total * 100, 0, 100).toFixed(1)}%;background:linear-gradient(90deg,${r.a.color},${r.a.color}88)"></div></div>
      <div style="font-size:10.5px;color:var(--dim);margin-top:3px">${KINDS[r.a.kind].name} · ${(r.v / total * 100).toFixed(1)}% средств</div></div>`).join('');
}
function renderAnalytics() {
  const R = [{ k: 'month', n: 'Этот месяц' }, { k: 'prev', n: 'Прошлый месяц' }, { k: 'year', n: 'Этот год' }, { k: 'all', n: 'Всё время' }];
  $('#rangeRow').innerHTML = R.map(r => `<button class="vchip ${ui.range === r.k ? 'on' : ''}" data-act="range" data-k="${r.k}">${r.n}</button>`).join('');
  const { from, to, label } = rangeDays();
  const rows = Ledger.period(from, to);
  const inc = sum(rows.filter(t => t.type === 'income'), t => t.amount), exp = sum(rows.filter(t => t.type === 'expense'), t => t.amount);
  const net = inc - exp, rate = inc ? Math.round(net / inc * 100) : 0;
  const months = new Set(rows.map(t => monthKey(t.day))).size || 1;
  $('#anKpis').innerHTML = `
    <div class="kpi neg" style="--k:var(--coral)"><span>Расходы · ${esc(label)}</span><b class="num">${money(exp)}</b><i>${money(Math.round(exp / months))} в месяц</i></div>
    <div class="kpi pos" style="--k:var(--mint)"><span>Доходы · ${esc(label)}</span><b class="num">${money(inc)}</b><i>${money(Math.round(inc / months))} в месяц</i></div>
    <div class="kpi ${net >= 0 ? 'pos' : 'neg'}" style="--k:var(--violet)"><span>Сбережено</span><b class="num">${net >= 0 ? '+' : '−'}${money(Math.abs(net))}</b><i>за период</i></div>
    <div class="kpi" style="--k:var(--amber)"><span>Норма сбережений</span><b class="num">${rate}%</b><i>${rate >= 20 ? 'отличный темп' : rate >= 10 ? 'хороший темп' : 'стоит усилить'}</i></div>`;
  const top = rows.filter(t => t.type === 'expense').sort((a, b) => b.amount - a.amount).slice(0, 7);
  $('#topSub').textContent = label;
  $('#topList').innerHTML = top.length ? top.map((t, i) => `<div class="top-item" data-act="open-tx" data-id="${t.id}"><span class="rk">${i + 1}</span><span class="nm">${esc(catById(t.categoryId)?.name || 'Без категории')}<br><i>${esc(t.comment || accById(t.accountId)?.name || '')}</i></span><span class="vl num">${money(t.amount)}</span></div>`).join('') : `<div class="empty" style="padding:20px 0">Расходов за период нет</div>`;
  drawDonut(); drawBars(); drawSavings(); renderAlloc();
}

/* ================= шторка ================= */
function openDrawer(id, edit) {
  const t = S.transactions.find(x => x.id === id); if (!t) return;
  ui.drawerTx = id;
  const d = $('#drawer'), c = catById(t.categoryId);
  const title = t.type === 'transfer' ? 'Перевод между счетами' : (c?.name || 'Без категории');
  if (edit) {
    d.innerHTML = `<div class="dr-head"><h3>Изменить операцию</h3><button class="dr-close" data-act="close-drawer"></button></div>
      <div class="seg">${['expense', 'income', 'transfer'].map(k => `<button type="button" data-act="set-type" data-prefix="e" data-type="${k}">${TYPE_NAME[k]}</button>`).join('')}</div>
      <div id="eFields"></div>
      <div class="dr-actions"><button class="ghost-btn" data-act="cancel-edit">Отмена</button><button class="btn-primary" style="flex:1" data-act="save-edit">Сохранить</button></div>`;
    renderFields($('#eFields'), 'e', t.type, t);
  } else {
    const rows = [
      ['Дата', parseISO(t.day).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long' })],
      t.type === 'transfer' ? ['Со счёта', accById(t.fromId)?.name || '—'] : ['Счёт', accById(t.accountId)?.name || '—'],
      t.type === 'transfer' ? ['На счёт', accById(t.toId)?.name || '—'] : ['Категория', c?.name || '—'],
      ['Комментарий', t.comment || '—'], ['Версия', `rev ${t.rev || 1}`], ['Изменено', stamp(t.updatedAt)]
    ];
    d.innerHTML = `<div class="dr-head"><div><span class="badge ${t.type}">${TYPE_NAME[t.type]}</span>
      <div class="dr-amount" style="color:${t.type === 'income' ? 'var(--ok)' : t.type === 'expense' ? 'var(--bad)' : 'var(--info)'};margin-top:8px">${signed(t.amount, t.type)}</div>
      <div style="font-size:13px;color:var(--muted);margin-top:4px">${esc(title)}</div></div>
      <button class="dr-close" data-act="close-drawer"></button></div>
      <div class="dr-rows">${rows.map(([k, v]) => `<div class="dr-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
      <div class="dr-actions"><button class="ghost-btn" data-act="edit-tx" data-id="${t.id}">Изменить</button>
        <button class="ghost-btn" data-act="dup-tx" data-id="${t.id}">Дублировать</button>
        <button class="ghost-btn danger" data-act="del-tx" data-id="${t.id}">Удалить</button></div>`;
  }
  d.classList.add('on'); d.setAttribute('aria-hidden', 'false'); $('#drawerScrim').classList.add('on');
}
function closeDrawer() { $('#drawer').classList.remove('on'); $('#drawer').setAttribute('aria-hidden', 'true'); $('#drawerScrim').classList.remove('on'); ui.drawerTx = null; }

/* ================= перетаскивание ================= */
let drag = null;
function bindSortables() {
  $$('.sortable').forEach(host => {
    if (host.dataset.bound) return;
    host.dataset.bound = '1';
    host.addEventListener('pointerdown', e => {
      const h = e.target.closest('[data-drag]'); if (!h) return;
      const item = h.closest('[data-id]'); if (!item) return;
      e.preventDefault(); e.stopPropagation();
      const r = item.getBoundingClientRect(), ghost = item.cloneNode(true);
      ghost.classList.add('ghost'); ghost.style.width = r.width + 'px'; ghost.style.left = r.left + 'px'; ghost.style.top = r.top + 'px';
      document.body.appendChild(ghost); item.classList.add('dragging');
      drag = { host, item, ghost, dy: e.clientY - r.top, dx: e.clientX - r.left, kind: host.dataset.sort, moved: false };
      try { h.setPointerCapture(e.pointerId); } catch (_) { }
      window.addEventListener('pointermove', onDragMove);
      window.addEventListener('pointerup', onDragEnd, { once: true });
      window.addEventListener('pointercancel', onDragEnd, { once: true });
    });
  });
}
function onDragMove(e) {
  if (!drag) return;
  drag.moved = true;
  drag.ghost.style.top = (e.clientY - drag.dy) + 'px'; drag.ghost.style.left = (e.clientX - drag.dx) + 'px';
  const sibs = Array.from(drag.host.children).filter(n => n.dataset.id && n !== drag.item);
  let target = null;
  for (const s of sibs) { const r = s.getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) { target = s; break; } }
  if (target) drag.host.insertBefore(drag.item, target); else drag.host.appendChild(drag.item);
}
function onDragEnd() {
  window.removeEventListener('pointermove', onDragMove);
  if (!drag) return;
  const { host, item, ghost, kind, moved } = drag;
  ghost.remove(); item.classList.remove('dragging'); drag = null;
  if (!moved) return;
  const ids = Array.from(host.children).filter(n => n.dataset.id).map(n => n.dataset.id);
  if (kind === 'accounts') {
    const map = new Map(S.accounts.map(a => [a.id, a])), reordered = ids.map(i => map.get(i)).filter(Boolean);
    let k = 0; S.accounts = S.accounts.map(a => ids.includes(a.id) ? reordered[k++] : a).filter(Boolean);
    reindex(S.accounts, 'accounts');
  } else {
    const type = kind.endsWith('income') ? 'income' : 'expense';
    const map = new Map(catsOf(type).map(c => [c.id, c]));
    ids.forEach((id, i) => { const c = map.get(id); if (c && c.position !== i) { Cloud.capture('categories', c); c.position = i; touch(c); Cloud.queue('categories', 'upsert', c); } });
    bump();
  }
  commit('Порядок сохранён');
}

/* ================= экспорт / импорт ================= */
function download(name, content, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function txRows(list) {
  return list.map(t => ({
    'Дата': t.day, 'Тип': TYPE_NAME[t.type], 'Сумма': t.amount / 100,
    'Категория': catById(t.categoryId)?.name || '—',
    'Счёт': t.type === 'transfer' ? `${accById(t.fromId)?.name || '?'} → ${accById(t.toId)?.name || '?'}` : (accById(t.accountId)?.name || ''),
    'Комментарий': t.comment || ''
  }));
}
function csvOf(rows) {
  const head = ['Дата', 'Тип', 'Сумма', 'Категория', 'Счёт', 'Комментарий'];
  return '\uFEFF' + [head.join(';')].concat(rows.map(r => Object.values(r).map(v => `"${String(v).replace(/"/g, '""')}"`).join(';'))).join('\n');
}
function exportJSON() { download(`budget-${today()}.json`, JSON.stringify(S, null, 2), 'application/json'); toast('Резервная копия сохранена'); }
async function exportXLSX() {
  const bal = balances();
  const ops = txRows(S.transactions.slice().sort((a, b) => b.day.localeCompare(a.day)));
  const accs = S.accounts.map(a => ({ 'Счёт': a.name, 'Тип': KINDS[a.kind].name, 'Описание': a.description || '', 'Баланс': (bal.get(a.id) || 0) / 100 }));
  const cats = S.categories.map(c => ({ 'Тип': TYPE_NAME[c.type], 'Категория': c.name }));
  try {
    const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
    const wb = XLSX.utils.book_new();
    const s1 = XLSX.utils.json_to_sheet(ops.length ? ops : [{ 'Дата': '', 'Тип': '', 'Сумма': 0, 'Категория': '', 'Счёт': '', 'Комментарий': '' }]);
    s1['!cols'] = [{ wch: 12 }, { wch: 10 }, { wch: 14 }, { wch: 20 }, { wch: 30 }, { wch: 32 }];
    const s2 = XLSX.utils.json_to_sheet(accs); s2['!cols'] = [{ wch: 26 }, { wch: 14 }, { wch: 30 }, { wch: 16 }];
    const s3 = XLSX.utils.json_to_sheet(cats); s3['!cols'] = [{ wch: 10 }, { wch: 24 }];
    XLSX.utils.book_append_sheet(wb, s1, 'Операции'); XLSX.utils.book_append_sheet(wb, s2, 'Счета'); XLSX.utils.book_append_sheet(wb, s3, 'Категории');
    XLSX.writeFile(wb, `budget-${today()}.xlsx`); toast('Файл Excel выгружен');
  } catch (e) { download(`budget-${today()}.csv`, csvOf(ops), 'text/csv;charset=utf-8'); toast('Excel недоступен — выгружен CSV', 'warn'); }
}
function importJSON(file) {
  const fr = new FileReader();
  fr.onload = () => {
    try {
      const d = JSON.parse(fr.result);
      if (!Array.isArray(d.accounts) || !Array.isArray(d.transactions)) throw new Error('неверный формат');
      confirmModal({
        title: 'Заменить данные?', text: `В файле <b>${d.transactions.length}</b> операций и <b>${d.accounts.length}</b> счетов. Текущие данные будут заменены.`, ok: 'Загрузить',
        onOk: () => {
          const prev = S;
          S = migrate(Object.assign({ views: prev.views, prefs: prev.prefs, householdId: prev.householdId }, d));
          Ledger.rebuild(); ui.selected.clear();
          commit('Данные загружены', () => { S = prev; Ledger.rebuild(); commit(); });
        }
      });
    } catch (e) { toast('Не удалось прочитать файл: ' + e.message, 'bad'); }
  };
  fr.readAsText(file);
}

/* ================= виды ================= */
function viewFilter(v) { if (v.id === 'v-month') { const r = monthRange(0); return Object.assign({}, v.f, { pFrom: r.from, pTo: r.to }); } return v.f; }
function saveView() {
  modal(`<h3>Сохранить текущий вид</h3><p>Период, фильтры, поиск и сортировка сохранятся как быстрый пресет.</p>
    <div class="field"><label>Название</label><input id="vName" placeholder="Например, Продукты наличными"></div>
    <div class="modal-actions"><button class="m-cancel" data-act="modal-close">Отмена</button><button class="m-ok" id="vSave">Сохранить</button></div>`,
    root => {
      $('#vSave', root).onclick = () => {
        const name = $('#vName', root).value.trim();
        if (!name) { toast('Введите название', 'bad'); return; }
        const v = { id: uid(), name, f: { pFrom: ui.pFrom, pTo: ui.pTo, fType: ui.fType, fAccount: ui.fAccount, fCategory: ui.fCategory, search: ui.search, sort: ui.sort, fMin: ui.fMin, fMax: ui.fMax } };
        S.views.push(v); ui.activeView = v.id; modalClose(); commit('Вид сохранён');
      };
    });
}
function applyView(id) {
  const v = S.views.find(x => x.id === id); if (!v) return;
  if (ui.activeView === id) { ui.activeView = null; renderAll(true); return; }
  const f = viewFilter(v);
  Object.assign(ui, { pFrom: f.pFrom ?? '', pTo: f.pTo ?? '', fType: f.fType || 'all', fAccount: f.fAccount || 'all', fCategory: f.fCategory || 'all', search: f.search || '', sort: f.sort || 'date-desc', fMin: f.fMin || '', fMax: f.fMax || '', activeView: id });
  $('#search').value = ui.search; $('#fMin').value = ui.fMin; $('#fMax').value = ui.fMax;
  renderAll(true);
}

/* ================= массовые ================= */
const selectedTx = () => S.transactions.filter(t => ui.selected.has(t.id));
function bulkPatch(list, patch, label) {
  if (!list.length) { toast('Нет подходящих операций', 'bad'); return; }
  const prev = list.map(t => ({ t, vals: Object.keys(patch).map(k => [k, t[k]]) }));
  list.forEach(t => editTx(t, patch));
  commit(`${label}: ${list.length}`, () => { prev.forEach(p => editTx(p.t, Object.fromEntries(p.vals))); commit(); });
}
function bulkDate() {
  const items = selectedTx(); if (!items.length) return;
  modal(`<h3>Изменить дату у ${items.length} операций</h3><p>Дата будет одинаковой для всех отмеченных.</p>
    <div class="field"><label>Новая дата</label><input type="date" id="bDate" value="${today()}"></div>
    <div class="modal-actions"><button class="m-cancel" data-act="modal-close">Отмена</button><button class="m-ok" id="bSave">Применить</button></div>`,
    root => { $('#bSave', root).onclick = () => { const d = $('#bDate', root).value; if (!d) { toast('Укажите дату', 'bad'); return; } modalClose(); bulkPatch(items, { day: d }, 'Дата изменена'); }; });
}
function bulkDuplicate() {
  const items = selectedTx(); if (!items.length) return;
  const copies = items.map(t => addTx(Object.assign({}, t, { id: uid(), createdAt: Date.now() })));
  ui.selected.clear();
  commit(`Создано копий: ${copies.length}`, () => {
    const ids = new Set(copies.map(c => c.id));
    S.transactions = S.transactions.filter(t => !ids.has(t.id));
    copies.forEach(c => { Ledger.drop(c.id); Cloud.queue('transactions', 'delete', { id: c.id }); });
    bump(); commit();
  });
}
function bulkExport() {
  const items = selectedTx().sort((a, b) => b.day.localeCompare(a.day)); if (!items.length) return;
  download(`budget-selected-${today()}.csv`, csvOf(txRows(items)), 'text/csv;charset=utf-8');
  toast(`Выгружено ${items.length} операций`);
}

/* ================= панели настроек ================= */
function renderSync() {
  const host = $('#syncBody'); if (!host) return;
  const cfg = Cloud.cfg();
  $('#cloudState').textContent = Cloud.session ? 'вход выполнен' : (cfg ? 'ожидает входа' : 'не подключено');

  if (!cfg) {
    host.innerHTML = `<p class="fineprint" style="margin:0 0 12px">Приложение работает офлайн. Подключите Supabase, чтобы бюджет синхронизировался между устройствами.</p>
      <div class="sync-form">
        <div class="field"><label>Project URL</label><input id="sbUrl" placeholder="https://xxxx.supabase.co"></div>
        <div class="field"><label>Anon public key</label><input id="sbKey" placeholder="eyJhbGciOi..."></div>
        <button class="btn-primary" data-act="sb-connect">Подключить</button></div>
      <ol class="steps"><li>Создайте проект на <code>supabase.com</code>.</li>
        <li>SQL Editor → выполните <code>supabase.sql</code>.</li>
        <li>Authentication → Providers → Email → выключите <b>Confirm email</b> → Save.</li>
        <li>Settings → API: скопируйте URL и <code>anon public</code>.</li></ol>`;
    return;
  }

  if (!Cloud.session) {
    host.innerHTML = `<div class="sync-status"><span class="big">Проект подключён</span><span class="sm mono">${esc(cfg.url)}</span></div>
      <div class="tabs" id="authTabs" style="margin-bottom:12px">
        <button class="tabx on" data-auth="signin">Войти</button>
        <button class="tabx" data-auth="signup">Регистрация</button>
      </div>
      <div class="sync-form" style="grid-template-columns:1fr">
        <div class="field"><label>Электронная почта</label><input id="sbEmail" type="email" placeholder="you@mail.ru" autocomplete="email"></div>
      </div>
      <div class="sync-form" style="grid-template-columns:1fr;margin-top:8px">
        <div class="field"><label>Пароль</label><input id="sbPass" type="password" placeholder="Минимум 6 символов" autocomplete="current-password"></div>
      </div>
      <div class="inline-actions" style="margin-top:12px">
        <button class="btn-primary" id="sbAuthBtn" data-act="sb-auth">Войти</button>
        <button class="ghost-btn danger" data-act="sb-reset">Отключить проект</button>
      </div>
      <p class="fineprint" id="authHint">Введите email и пароль, с которым регистрировались. На других устройствах — те же данные.</p>`;

    $('#sbPass').addEventListener('keydown', e => { if (e.key === 'Enter') $('#sbAuthBtn').click(); });
    $('#authTabs').onclick = e => {
      const b = e.target.closest('[data-auth]'); if (!b) return;
      $$('#authTabs .tabx').forEach(x => x.classList.remove('on'));
      b.classList.add('on');
      const isSignUp = b.dataset.auth === 'signup';
      $('#sbAuthBtn').textContent = isSignUp ? 'Зарегистрироваться' : 'Войти';
      $('#sbAuthBtn').dataset.act = 'sb-auth';
      $('#sbAuthBtn').dataset.mode = isSignUp ? 'signup' : 'signin';
      $('#sbPass').autocomplete = isSignUp ? 'new-password' : 'current-password';
      $('#authHint').textContent = isSignUp
        ? 'Создаст новый аккаунт. Email и пароль используйте потом на других устройствах для входа.'
        : 'Введите email и пароль, с которым регистрировались. На других устройствах — те же данные.';
    };
    $('#sbAuthBtn').dataset.mode = 'signin';
    return;
  }

  const email = Cloud.session.user?.email || '';
  host.innerHTML = `<div class="sync-status"><span class="big">${esc(email)}</span>
      <span class="sm">синхронизация ${stamp(Cloud.lastSync)}</span><span style="flex:1"></span>
      <span class="sm">${Cloud.outbox.length ? Cloud.outbox.length + ' в очереди' : 'всё отправлено'}</span></div>
    <div class="data-actions" style="margin-top:10px">
      <button class="ghost-btn" data-act="sb-pull">Загрузить из облака</button>
      <button class="ghost-btn" data-act="sb-push">Отправить локальные</button>
      <button class="ghost-btn" data-act="sb-flush">Отправить очередь</button>
      <button class="ghost-btn danger" data-act="sb-logout">Выйти</button></div>
    ${Cloud.error ? `<p class="fineprint" style="color:var(--bad);margin-top:10px">Ошибка: ${esc(Cloud.error)}</p>` : ''}
    <p class="fineprint">На других устройствах: подключите тот же проект и войдите с тем же email и паролем.</p>`;
}
function renderJournal() {
  const host = $('#journalBody'); if (!host) return;
  const j = S.journal || [];
  const conflicts = j.filter(e => e.kind === 'conflict').length;
  $('#journalSub').textContent = j.length ? `${j.length} записей · конфликтов ${conflicts}` : 'трёхстороннее слияние';
  if (!j.length) { host.innerHTML = `<p class="fineprint" style="margin:0">Пока пусто. Здесь появятся результаты слияния: объединённые правки, конфликты с выбором версии и удаления с других устройств.</p>`; return; }
  const LABEL = { conflict: 'Конфликт', merge: 'Слияние', remote: 'Из облака', local: 'Локально', drop: 'Удалено' };
  host.innerHTML = `<div class="jlist">${j.slice(0, 25).map(e => `
    <div class="jrow ${e.kind}">
      <span class="jtime">${stamp(e.at)}</span>
      <span class="jbadge">${LABEL[e.kind] || e.kind}</span>
      <span class="jname">${esc(e.name || '—')}</span>
      ${e.kind === 'conflict' && e.before ? `<button class="ghost-btn sm" data-act="journal-revert" data-id="${e.id}">Откатить</button>` : '<span></span>'}
      ${e.fields ? `<div class="jfields">${e.fields.map(f => `<b>${esc(f.f)}</b>: ${esc(fmtVal(f.f, f.local))} → ${esc(fmtVal(f.f, f.remote))} · взято ${esc(fmtVal(f.f, f.taken))}`).join('<br>')}</div>` : e.note ? `<div class="jfields">${esc(e.note)}</div>` : ''}
    </div>`).join('')}</div>
    <div class="inline-actions" style="margin-top:10px"><button class="ghost-btn sm" data-act="journal-clear">Очистить журнал</button></div>`;
}
function renderBackups() {
  const host = $('#backupBody'); if (!host) return;
  const arr = Backups.list();
  $('#backupSub').textContent = `${arr.length} из 7 · ${kb(arr.reduce((s, r) => s + r.size, 0))}`;
  host.innerHTML = `${arr.length ? `<div class="blist">${arr.map(r => `
    <div class="brow"><span class="bdate">${stamp(r.at)}</span>
      <span class="bmeta">${r.tx} операций · ${kb(r.size)} · ${r.mode === 'gz' ? 'gzip' : 'json'}</span>
      <span class="baa"><button class="ghost-btn sm" data-act="backup-restore" data-id="${r.id}">Восстановить</button>
        <button class="ib" data-act="backup-download" data-id="${r.id}" title="Скачать">${svg('calendar')}</button>
        <button class="ib del" data-act="backup-remove" data-id="${r.id}" title="Удалить">${svg('trash')}</button></span>
    </div>`).join('')}</div>` : `<p class="fineprint" style="margin:0">Копий пока нет. Первая создастся автоматически при следующем открытии приложения.</p>`}
    <div class="inline-actions" style="margin-top:10px"><button class="ghost-btn sm" data-act="backup-now">Создать копию сейчас</button></div>`;
}
function renderBehavior() {
  $('#realtimeToggle').checked = !!S.prefs.realtime;
  $('#confirmDeleteToggle').checked = !!S.prefs.confirmDelete;
  $('#autoBackupToggle').checked = !!S.prefs.autoBackup;
}

/* ================= тесты ================= */
const Tests = [
  ['parseMoney: пробелы и запятая', () => Core.parseMoney('1 234,56') === 123456],
  ['parseMoney: точка', () => Core.parseMoney('1234.5') === 123450],
  ['parseMoney: символ рубля', () => Core.parseMoney('₽ 99,90') === 9990],
  ['parseMoney: число', () => Core.parseMoney(12.34) === 1234],
  ['parseMoney: пустая строка', () => Number.isNaN(Core.parseMoney(''))],
  ['parseMoney: мусор', () => Number.isNaN(Core.parseMoney('abc'))],
  ['parseMoney: отрицательное', () => Core.parseMoney('-50') === -5000],
  ['contrib: доход и расход', () => { const a = Core.contrib({ type: 'income', accountId: 'a', amount: 100 }); const b = Core.contrib({ type: 'expense', accountId: 'a', amount: 40 }); return a[0][1] === 100 && b[0][1] === -40; }],
  ['contrib: перевод двум счетам', () => { const c = Core.contrib({ type: 'transfer', fromId: 'a', toId: 'b', amount: 70 }); return c.length === 2 && c[0][1] === -70 && c[1][1] === 70; }],
  ['balances: полный расчёт', () => {
    const accs = [{ id: 'a', opening: 1000 }, { id: 'b', opening: 500 }];
    const txs = [{ type: 'income', accountId: 'a', amount: 200 }, { type: 'expense', accountId: 'a', amount: 300 }, { type: 'transfer', fromId: 'a', toId: 'b', amount: 100 }];
    const m = Core.balances(accs, txs); return m.get('a') === 800 && m.get('b') === 600;
  }],
  ['ledger: инкремент сходится с полным', () => {
    const r = rng(7), accs = [{ id: 'a', opening: 5000 }, { id: 'b', opening: 2000 }, { id: 'c', opening: 0 }];
    const txs = []; const bal = new Map(accs.map(a => [a.id, a.opening])); const sig = new Map();
    const apply = (t, sign) => { for (const [id, d] of Core.contrib(t)) bal.set(id, bal.get(id) + sign * d); };
    for (let i = 0; i < 400; i++) {
      const k = r(); const t = k < .4 ? { id: 'i' + i, type: 'expense', accountId: 'a', amount: Math.round(r() * 1000) }
        : k < .7 ? { id: 'i' + i, type: 'income', accountId: 'b', amount: Math.round(r() * 2000) }
          : { id: 'i' + i, type: 'transfer', fromId: 'a', toId: 'c', amount: Math.round(r() * 500) };
      txs.push(t); apply(t, 1); sig.set(t.id, Core.contrib(t));
    }
    for (let i = 0; i < 150; i++) {
      const t = txs[Math.floor(r() * txs.length)];
      apply({ type: t.type, accountId: t.accountId, fromId: t.fromId, toId: t.toId, amount: sig.get(t.id)[0][1] < 0 ? -sig.get(t.id)[0][1] : sig.get(t.id)[0][1] }, 0);
      for (const [id, d] of sig.get(t.id)) bal.set(id, bal.get(id) - d);
      t.amount = Math.round(r() * 3000);
      const next = Core.contrib(t); for (const [id, d] of next) bal.set(id, bal.get(id) + d); sig.set(t.id, next);
    }
    for (let i = 0; i < 80; i++) {
      const idx = Math.floor(r() * txs.length), t = txs[idx];
      for (const [id, d] of sig.get(t.id)) bal.set(id, bal.get(id) - d);
      sig.delete(t.id); txs.splice(idx, 1);
    }
    const full = Core.balances(accs, txs);
    return [...full].every(([id, v]) => v === bal.get(id));
  }],
  ['filters: границы периода включительно', () => {
    const ctx = { accName: () => '', catName: () => '' }, c = { from: '2027-01-10', to: '2027-01-20', type: 'all', account: 'all', category: 'all', q: '' };
    return Core.matches({ day: '2027-01-10', type: 'expense', amount: 1 }, c, ctx) && Core.matches({ day: '2027-01-20', type: 'expense', amount: 1 }, c, ctx) && !Core.matches({ day: '2027-01-21', type: 'expense', amount: 1 }, c, ctx);
  }],
  ['filters: сумма от и до', () => {
    const ctx = { accName: () => '', catName: () => '' }, c = { min: 100, max: 500, type: 'all', account: 'all', category: 'all', q: '' };
    return Core.matches({ day: '2027-01-01', type: 'expense', amount: 100 }, c, ctx) && !Core.matches({ day: '2027-01-01', type: 'expense', amount: 99 }, c, ctx) && !Core.matches({ day: '2027-01-01', type: 'expense', amount: 501 }, c, ctx);
  }],
  ['filters: перевод по обоим счетам', () => {
    const ctx = { accName: () => '', catName: () => '' }, c = { account: 'b', type: 'all', category: 'all', q: '' };
    const t = { day: '2027-01-01', type: 'transfer', fromId: 'a', toId: 'b', amount: 10 };
    return Core.matches(t, c, ctx) && Core.matches(t, Object.assign({}, c, { account: 'a' }), ctx) && !Core.matches(t, Object.assign({}, c, { account: 'z' }), ctx);
  }],
  ['filters: поиск по комментарию и сумме', () => {
    const ctx = { accName: () => 'Карта', catName: () => 'Продукты' };
    const t = { day: '2027-01-01', type: 'expense', amount: 123456, comment: 'Пятёрочка', accountId: 'a', categoryId: 'c' };
    return Core.matches(t, { type: 'all', account: 'all', category: 'all', q: 'пятёр' }, ctx) && Core.matches(t, { type: 'all', account: 'all', category: 'all', q: '1234.56' }, ctx) && !Core.matches(t, { type: 'all', account: 'all', category: 'all', q: 'аптека' }, ctx);
  }],
  ['period: месяц, год, день, произвольный', () => Core.periodKind('2027-01-01', '2027-01-31') === 'month' && Core.periodKind('2027-01-01', '2027-12-31') === 'year' && Core.periodKind('2027-01-05', '2027-01-05') === 'day' && Core.periodKind('2027-01-05', '2027-02-08') === 'custom' && Core.periodKind('', '') === 'all'],
  ['period: границы февраля и декабря', () => { const f = Core.monthBounds(new Date(2028, 1, 15)), d = Core.monthBounds(new Date(2027, 11, 5)), j = Core.monthBounds(new Date(2027, 11, 20), 1); return f.to === '2028-02-29' && d.from === '2027-12-01' && d.to === '2027-12-31' && j.from === '2028-01-01'; }],
  ['period: пресет 30 дней', () => { const r = presetRange('30', new Date(2027, 0, 31)); return r.from === '2027-01-02' && r.to === '2027-01-31' && Core.daysBetween(r.from, r.to) === 29; }],
  ['period: сдвиг через границу года', () => Core.shift('2027-12-31', 1) === '2028-01-01' && Core.shift('2027-01-01', -1) === '2026-12-31'],
  ['merge: только локальная правка', () => { const r = Core.merge({ comment: 'a', amount: 1 }, { comment: 'b', amount: 1, updatedAt: 2 }, { comment: 'a', amount: 1, updatedAt: 1 }, ['comment', 'amount']); return r.row.comment === 'b' && !r.conflicts.length; }],
  ['merge: только облачная правка', () => { const r = Core.merge({ comment: 'a' }, { comment: 'a', updatedAt: 1 }, { comment: 'c', updatedAt: 2 }, ['comment']); return r.row.comment === 'c' && !r.conflicts.length; }],
  ['merge: разные поля объединяются', () => { const r = Core.merge({ comment: 'a', amount: 1 }, { comment: 'b', amount: 1, updatedAt: 5 }, { comment: 'a', amount: 9, updatedAt: 4 }, ['comment', 'amount']); return r.row.comment === 'b' && r.row.amount === 9 && !r.conflicts.length; }],
  ['merge: конфликт по времени', () => { const r = Core.merge({ amount: 1 }, { amount: 2, updatedAt: 5 }, { amount: 3, updatedAt: 9 }, ['amount']); return r.row.amount === 3 && r.conflicts.length === 1 && r.row.updatedAt === 9; }],
  ['merge: без базы берём свежее', () => { const r = Core.merge(null, { amount: 2, updatedAt: 9 }, { amount: 3, updatedAt: 4 }, ['amount']); return r.row.amount === 2; }],
  ['binary: нижняя и верхняя граница', () => { const a = [1, 3, 3, 5]; return Core.lowerBound(a, 3, v => v) === 1 && Core.upperBound(a, 3, v => v) === 3 && Core.lowerBound(a, 9, v => v) === 4; }],
  ['virtual: смещения и высота', () => { const rows = [{ k: 'd' }, { k: 't' }, { k: 't' }, { k: 'd' }, { k: 't' }]; const o = Core.offsets(rows, 50, 34); return o.offs[0] === 0 && o.offs[1] === 34 && o.offs[3] === 134 && o.total === 168; }],
  ['virtual: поиск первой видимой строки', () => { const rows = Array.from({ length: 500 }, () => ({ k: 't' })); const o = Core.offsets(rows, 50, 34); const i = clamp(Core.upperBound(o.offs, 1000, v => v) - 1, 0, rows.length - 1); return i === 20; }],
  ['money: формат с копейками', () => money(123456) === '1\u00A0234,56 ₽' || money(123456).includes('234,56')]
];
let lastTests = null;
function runTests() {
  const t0 = performance.now(), results = [];
  for (const [name, fn] of Tests) {
    const s = performance.now();
    let ok = false, err = '';
    try { ok = !!fn(); } catch (e) { err = e.message; }
    results.push({ name: ok ? name : name + ' — ' + (err || 'ожидалось true'), ok, ms: performance.now() - s });
  }
  lastTests = { results, ms: performance.now() - t0, at: Date.now() };
  renderTests();
  const bad = results.filter(r => !r.ok).length;
  toast(bad ? `Провалено проверок: ${bad}` : `Все ${results.length} проверок пройдены`, bad ? 'bad' : 'ok');
}
function renderTests() {
  const host = $('#testsBody'); if (!host) return;
  if (!lastTests) { host.innerHTML = `<p class="fineprint" style="margin:0">Проверяются расчёт балансов, инкрементальный пересчёт, фильтры, разбор сумм, границы периодов, слияние версий и окно рендеринга.</p>`; $('#testsSub').textContent = 'не запускались'; return; }
  const bad = lastTests.results.filter(r => !r.ok).length;
  $('#testsSub').textContent = `${lastTests.results.length - bad}/${lastTests.results.length} · ${lastTests.ms.toFixed(1)} мс`;
  host.innerHTML = `<div class="tsum ${bad ? 'bad' : 'ok'}">${bad ? `Провалено ${bad} из ${lastTests.results.length}` : `Все ${lastTests.results.length} проверок пройдены`} · ${lastTests.ms.toFixed(1)} мс</div>
    <div class="tlist">${lastTests.results.map(r => `<div class="trow ${r.ok ? 'ok' : 'bad'}"><span class="ti">${r.ok ? '✓' : '!'}</span><span class="tn">${esc(r.name)}</span><span class="tm">${r.ms.toFixed(2)} мс</span></div>`).join('')}</div>`;
}
function stressTest() {
  confirmModal({
    title: 'Сгенерировать 10 000 операций?', text: 'Текущие локальные данные будут заменены большим набором за 24 месяца — для проверки окна рендеринга и скорости. Действие можно отменить сразу после генерации.', ok: 'Сгенерировать',
    onOk: () => {
      const prev = S, t0 = performance.now();
      const base = seed();
      const big = buildDataset(base.accounts, base.categories, rng(4242), 24);
      const r = rng(99);
      const exp = big.categories.filter(c => c.type === 'expense');
      const accs = big.accounts.filter(a => a.kind !== 'savings');
      while (big.transactions.length < 10000) {
        const d = new Date(2025 + Math.floor(r() * 2), Math.floor(r() * 12), 1 + Math.floor(r() * 28));
        const c = exp[Math.floor(r() * exp.length)], a = accs[Math.floor(r() * accs.length)];
        big.transactions.push({ id: uid(), type: 'expense', amount: Math.round(20000 + r() * 500000), accountId: a.id, categoryId: c.id, day: iso(d), comment: 'Нагрузочная запись', createdAt: Date.now() - Math.floor(r() * 1e7), updatedAt: Date.now(), rev: 1 });
      }
      big.prefs = prev.prefs; big.householdId = prev.householdId; big.views = prev.views;
      S = big; Ledger.rebuild(); ui.selected.clear();
      const gen = performance.now() - t0;
      commit(`10 000 операций за ${gen.toFixed(0)} мс`, () => { S = prev; Ledger.rebuild(); commit(); });
      setView('ops'); renderAll(true);
      const t1 = performance.now(); VList.build(); VList.mount(true);
      toast(`Окно рендеринга: ${VList.rendered} строк из ${VList.rows.length} за ${(performance.now() - t1).toFixed(1)} мс`);
    }
  });
}

/* ================= общий рендер ================= */
function renderAll(resetList) {
  renderHeader(); renderChip(); renderOpsKpis(); renderPeriodBar(); renderFilters(); renderList(resetList);
  renderAccounts(); renderCats();
  if (ui.view === 'analytics') renderAnalytics();
  if (ui.view === 'settings') { renderSync(); renderInstall(); renderBehavior(); renderJournal(); renderBackups(); renderTests(); }
  if (ui.cal.open) { renderCal(); positionCal(); }
  measureChrome();
}
function setView(v) {
  ui.view = v; closeCal();
  $$('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v));
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (v === 'analytics') renderAnalytics();
  if (v === 'settings') { renderCats(); renderSync(); renderInstall(); renderBehavior(); renderJournal(); renderBackups(); renderTests(); }
  if (v === 'ops') VList.paint(true);
  measureChrome();
}
function measureChrome() {
  const dock = $('.dock'), head = $('.topwrap'); if (!dock || !head) return;
  const bottom = parseFloat(getComputedStyle(dock).bottom) || 12;
  document.documentElement.style.setProperty('--dock-space', Math.ceil(dock.offsetHeight + bottom + 24) + 'px');
  document.documentElement.style.setProperty('--head-h', Math.ceil(head.offsetHeight) + 'px');
}

/* ================= события ================= */
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;
  switch (act) {
    case 'tab': setView(el.dataset.view); break;
    case 'goto-sync': setView('settings'); setTimeout(() => $('#syncCard').scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); break;
    case 'goto-analytics': setView('analytics'); break;
    case 'set-type': { const root = el.dataset.prefix === 'q' ? $('#qFields') : $('#eFields'); if (root) renderFields(root, el.dataset.prefix, el.dataset.type, snapshot(root)); break; }
    case 'period-open': ui.cal.open ? closeCal() : openCal(); break;
    case 'period-step': stepPeriod(+el.dataset.d); break;
    case 'cal-close': closeCal(); break;
    case 'cal-nav': ui.cal.month = addMonths(ui.cal.month, +el.dataset.d); renderCal(); positionCal(); break;
    case 'cal-preset': { const r = presetRange(el.dataset.k); setPeriod(r.from, r.to); break; }
    case 'cal-day': pickDay(el.dataset.d); break;
    case 'list-top': if (VList.vp) VList.vp.scrollTo({ top: 0, behavior: 'smooth' }); break;
    case 'toggle-filters': S.prefs.filtersOpen = !S.prefs.filtersOpen; persist(); renderFilters(); measureChrome(); break;
    case 'open-tx': if (ui.selectMode) togglePick(id); else openDrawer(id, false); break;
    case 'pick': e.stopPropagation(); togglePick(id); break;
    case 'edit-tx': openDrawer(id, true); break;
    case 'cancel-edit': openDrawer(ui.drawerTx, false); break;
    case 'save-edit': {
      const v = readForm($('#eFields')); if (!v) break;
      const t = S.transactions.find(x => x.id === ui.drawerTx); if (!t) break;
      const before = {}; for (const f of FIELDS.transactions) before[f] = t[f];
      editTx(t, v); closeDrawer();
      commit('Операция обновлена', () => { editTx(t, before); commit(); }); break;
    }
    case 'dup-tx': {
      const t = S.transactions.find(x => x.id === id); if (!t) break;
      const copy = addTx(Object.assign({}, t, { id: uid(), day: today(), createdAt: Date.now() }));
      closeDrawer();
      commit('Операция продублирована', () => { S.transactions = S.transactions.filter(x => x.id !== copy.id); Ledger.drop(copy.id); Cloud.queue('transactions', 'delete', { id: copy.id }); bump(); commit(); }); break;
    }
    case 'del-tx': closeDrawer(); delTx([id]); break;
    case 'close-drawer': closeDrawer(); break;
    case 'modal-close': if (modalClose) modalClose(); break;
    case 'clear-search': ui.search = ''; $('#search').value = ''; renderAll(true); break;
    case 'clear-filter': {
      const k = el.dataset.k;
      if (k === 'search') { ui.search = ''; $('#search').value = ''; }
      else if (k === 'fMin' || k === 'fMax') { ui[k] = ''; $('#' + k).value = ''; }
      else if (k === 'sort') ui.sort = 'date-desc';
      else ui[k] = 'all';
      ui.activeView = null; renderAll(true); break;
    }
    case 'reset-filters':
      Object.assign(ui, { fType: 'all', fAccount: 'all', fCategory: 'all', fMin: '', fMax: '', search: '', sort: 'date-desc', activeView: null });
      $('#search').value = ''; $('#fMin').value = ''; $('#fMax').value = ''; renderAll(true); break;
    case 'toggle-select': ui.selectMode = !ui.selectMode; if (!ui.selectMode) ui.selected.clear(); renderFilters(); renderList(); break;
    case 'bulk-all': Filt.all.forEach(t => ui.selected.add(t.id)); renderList(); break;
    case 'bulk-none': ui.selected.clear(); renderList(); break;
    case 'bulk-invert': { const cur = new Set(ui.selected); ui.selected = new Set(Filt.all.filter(t => !cur.has(t.id)).map(t => t.id)); renderList(); break; }
    case 'bulk-del': delTx(Array.from(ui.selected)); break;
    case 'bulk-date': bulkDate(); break;
    case 'bulk-dup': bulkDuplicate(); break;
    case 'bulk-export': bulkExport(); break;
    case 'apply-view': applyView(id); break;
    case 'del-view': { e.stopPropagation(); const v = S.views.find(x => x.id === id); S.views = S.views.filter(x => x.id !== id); if (ui.activeView === id) ui.activeView = null; commit('Вид удалён', () => { S.views.push(v); commit(); }); break; }
    case 'save-view': saveView(); break;
    case 'range': ui.range = el.dataset.k; renderAnalytics(); break;
    case 'new-account': accountModal(null); break;
    case 'edit-acc': accountModal(id); break;
    case 'rename-cat': renameCat(id); break;
    case 'del-cat': deleteCat(id); break;
    case 'export-xlsx': exportXLSX(); break;
    case 'export-json': exportJSON(); break;
    case 'import-json': $('#importFile').click(); break;
    case 'run-tests': runTests(); break;
    case 'stress-test': stressTest(); break;
    case 'backup-now': await Backups.create(false); break;
    case 'backup-restore': { const rid = id; confirmModal({ title: 'Восстановить копию?', text: 'Текущие данные будут заменены содержимым копии. Действие можно отменить сразу после восстановления.', ok: 'Восстановить', onOk: () => Backups.restore(rid) }); break; }
    case 'backup-download': await Backups.download(id); break;
    case 'backup-remove': Backups.remove(id); break;
    case 'journal-clear': Journal.clear(); break;
    case 'journal-revert': {
      const entry = S.journal.find(x => x.id === id); if (!entry || !entry.before) break;
      const arr = S[entry.table], i = arr.findIndex(r => r.id === entry.entityId);
      if (i < 0) { toast('Запись уже удалена', 'bad'); break; }
      const current = Object.assign({}, arr[i]);
      Cloud.capture(entry.table, arr[i]);
      arr[i] = Object.assign({}, entry.before, { updatedAt: Date.now(), rev: (arr[i].rev || 0) + 1 });
      if (entry.table === 'transactions') Ledger.sync(arr[i]);
      Cloud.queue(entry.table, 'upsert', arr[i]); bump();
      Journal.add({ table: entry.table, entityId: entry.entityId, name: entry.name, kind: 'local', note: 'откат слияния к локальной версии' });
      commit('Слияние откачено', () => { const j = arr.findIndex(r => r.id === entry.entityId); if (j >= 0) { arr[j] = current; if (entry.table === 'transactions') Ledger.sync(arr[j]); Cloud.queue(entry.table, 'upsert', arr[j]); bump(); } commit(); });
      break;
    }
    case 'reseed': confirmModal({ title: 'Загрузить демо-данные?', text: 'Текущие локальные данные будут заменены демонстрационным бюджетом за 4 месяца.', ok: 'Загрузить', onOk: () => { const prev = S; const p = S.prefs, hh = S.householdId; S = seed(); S.prefs = p; S.householdId = hh; Ledger.rebuild(); commit('Демо-данные загружены', () => { S = prev; Ledger.rebuild(); commit(); }); } }); break;
    case 'wipe': confirmModal({ title: 'Стереть все операции?', text: 'Операции будут удалены, счета обнулятся. Категории и настройки останутся.', ok: 'Стереть', danger: true, onOk: () => { const prev = JSON.parse(JSON.stringify(S)); S.transactions.forEach(t => Cloud.queue('transactions', 'delete', { id: t.id })); S.transactions = []; S.accounts.forEach(a => { Cloud.capture('accounts', a); a.opening = 0; touch(a); Cloud.queue('accounts', 'upsert', a); }); Ledger.rebuild(); commit('Операции удалены', () => { S = prev; Ledger.rebuild(); S.accounts.forEach(a => Cloud.queue('accounts', 'upsert', a)); S.transactions.forEach(t => Cloud.queue('transactions', 'upsert', t)); commit(); }); } }); break;
    case 'install': doInstall(); break;
    case 'dl-icons': exportIcons(); break;
    case 'check-update': checkUpdate(true); break;
    case 'sb-connect': {
      const url = $('#sbUrl').value.trim().replace(/\/$/, ''), key = $('#sbKey').value.trim();
      if (!/^https:\/\/.+\..+/.test(url) || key.length < 20) { toast('Проверьте URL и ключ проекта', 'bad'); break; }
      Cloud.setCfg({ url, key }); toast('Проект подключён'); await Cloud.init(); renderAll(); break;
    }
    case 'sb-reset': localStorage.removeItem(CFG); Cloud.client = null; Cloud.session = null; Cloud.householdId = null; renderAll(); break;
    case 'sb-auth': {
      const email = $('#sbEmail').value.trim();
      const password = $('#sbPass').value;
      const mode = $('#sbAuthBtn').dataset.mode || 'signin';
      if (!/^\S+@\S+\.\S+$/.test(email)) { toast('Введите корректный email', 'bad'); break; }
      if (password.length < 6) { toast('Пароль должен быть не короче 6 символов', 'bad'); break; }
      try {
        if (mode === 'signup') {
          await Cloud.signUp(email, password);
          toast('Регистрация успешна — вход выполнен');
        } else {
          await Cloud.signIn(email, password);
          toast('Вход выполнен');
        }
        renderAll();
      } catch (err) {
        const msg = err.message || String(err);
        if (/invalid login credentials/i.test(msg)) toast('Неверный email или пароль', 'bad');
        else if (/user already registered/i.test(msg)) toast('Такой email уже зарегистрирован — переключитесь на «Войти»', 'bad');
        else if (/email not confirmed/i.test(msg)) toast('Email не подтверждён. Проверьте почту или отключите Confirm email в Supabase', 'bad');
        else toast(msg, 'bad');
      }
      break;
    }
    case 'sb-logout': await Cloud.signOut(); break;
    case 'hh-create': try { await Cloud.createHousehold($('#hhName').value.trim()); toast('Семья создана'); renderAll(); } catch (err) { toast(err.message, 'bad'); } break;
    case 'hh-join': try { await Cloud.joinHousehold($('#hhJoin').value.trim()); toast('Вы присоединились к семье'); renderAll(); } catch (err) { toast(err.message, 'bad'); } break;
    case 'hh-copy': try { await navigator.clipboard.writeText(Cloud.householdId); toast('Код семьи скопирован'); } catch (err) { toast('Скопируйте код вручную', 'bad'); } break;
    case 'sb-pull': await Cloud.pull(); renderAll(); break;
    case 'sb-push': await Cloud.pushAll(); break;
    case 'sb-flush': await Cloud.flush(); break;
  }
});
function togglePick(id) { if (!id) return; if (ui.selected.has(id)) ui.selected.delete(id); else ui.selected.add(id); renderBulk(); VList.refresh(); }
document.addEventListener('pointerover', e => { if (!ui.cal.open || !ui.cal.pending) return; const cell = e.target.closest('.cal-day'); if (cell) paintRange(cell.dataset.d); });
document.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'calFrom') { setPeriod(el.value, ui.pTo && ui.pTo >= el.value ? ui.pTo : el.value); openCal(); }
  else if (el.id === 'calTo') { setPeriod(ui.pFrom && ui.pFrom <= el.value ? ui.pFrom : el.value, el.value); openCal(); }
  else if (el.id === 'fType') { ui.fType = el.value; ui.activeView = null; renderAll(true); }
  else if (el.id === 'fAccount') { ui.fAccount = el.value; ui.activeView = null; renderAll(true); }
  else if (el.id === 'fCategory') { ui.fCategory = el.value; ui.activeView = null; renderAll(true); }
  else if (el.id === 'fSort') { ui.sort = el.value; ui.activeView = null; renderAll(true); }
  else if (el.id === 'importFile' && el.files[0]) { importJSON(el.files[0]); el.value = ''; }
  else if (el.id === 'realtimeToggle') { S.prefs.realtime = el.checked; persist(); if (el.checked) Cloud.subscribe(); else if (Cloud.channel) { Cloud.client.removeChannel(Cloud.channel); Cloud.channel = null; } toast(el.checked ? 'Живая синхронизация включена' : 'Живая синхронизация выключена'); }
  else if (el.id === 'confirmDeleteToggle') { S.prefs.confirmDelete = el.checked; persist(); toast(el.checked ? 'Удаление через подтверждение' : 'Удаление сразу, с кнопкой «Отменить»'); }
  else if (el.id === 'autoBackupToggle') { S.prefs.autoBackup = el.checked; persist(); if (el.checked) Backups.maybeAuto(); toast(el.checked ? 'Автобэкап включён' : 'Автобэкап выключен'); }
  else if (el.dataset.act === 'bulk-cat' && el.value) {
    const cat = catById(el.value), items = selectedTx().filter(t => t.type !== 'transfer' && t.type === cat.type);
    if (!items.length) { toast(`Выберите категорию ${cat.type === 'expense' ? 'расхода' : 'дохода'}`, 'bad'); el.value = ''; return; }
    bulkPatch(items, { categoryId: cat.id }, 'Категория изменена'); el.value = '';
  }
  else if (el.dataset.act === 'bulk-acc' && el.value) {
    const items = selectedTx().filter(t => t.type !== 'transfer');
    if (!items.length) { toast('Для переводов счёт меняется в карточке операции', 'bad'); el.value = ''; return; }
    bulkPatch(items, { accountId: el.value }, 'Счёт изменён'); el.value = '';
  }
});
const onRangeInput = debounce(() => { ui.fMin = $('#fMin').value; ui.fMax = $('#fMax').value; ui.activeView = null; renderAll(true); }, 260);
$('#fMin').addEventListener('input', onRangeInput);
$('#fMax').addEventListener('input', onRangeInput);
$('#search').addEventListener('input', debounce(e => { ui.search = e.target.value; ui.activeView = null; renderAll(true); }, 220));
$('#txViewport').addEventListener('scroll', () => VList.paint(), { passive: true });
$('#quickForm').addEventListener('submit', e => {
  e.preventDefault();
  const root = $('#qFields'), v = readForm(root); if (!v) return;
  const created = addTx(v);
  renderFields(root, 'q', v.type, { day: v.day, accountId: v.accountId, categoryId: v.categoryId, fromId: v.fromId, toId: v.toId });
  const visible = inPeriod(created);
  commit(TYPE_NAME[v.type] + ' добавлен' + (visible ? '' : ' · вне периода'), () => {
    S.transactions = S.transactions.filter(x => x.id !== created.id); Ledger.drop(created.id);
    Cloud.queue('transactions', 'delete', { id: created.id }); bump(); commit();
  });
  $('[data-f="amount"]', root).focus();
});
$$('.add-row').forEach(f => f.addEventListener('submit', e => {
  e.preventDefault();
  const type = f.dataset.add, input = f.querySelector('input'), name = input.value.trim();
  if (!name) return;
  if (catsOf(type).some(c => c.name.toLowerCase() === name.toLowerCase())) { toast('Такая категория уже есть', 'bad'); return; }
  const c = { id: uid(), type, name, color: PALETTE[catsOf(type).length % PALETTE.length], position: catsOf(type).length, updatedAt: Date.now(), rev: 1 };
  S.categories.push(c); Cloud.queue('categories', 'upsert', c); input.value = ''; bump();
  commit('Категория добавлена', () => { S.categories = S.categories.filter(x => x.id !== c.id); Cloud.queue('categories', 'delete', { id: c.id }); bump(); commit(); });
}));
document.addEventListener('keydown', e => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '');
  if (e.key === 'Escape') {
    if (modalClose) modalClose();
    else if (ui.cal.open) closeCal();
    else if (ui.drawerTx) closeDrawer();
    else if (ui.selectMode) { ui.selectMode = false; ui.selected.clear(); renderFilters(); renderList(); }
    return;
  }
  if (typing) return;
  if (e.key === 'n' || e.key === 'т') { e.preventDefault(); setView('ops'); $('#quickForm').scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => $('#qFields [data-f="amount"]').focus(), 260); }
  if (e.key === 'f' || e.key === 'а') { e.preventDefault(); S.prefs.filtersOpen = !S.prefs.filtersOpen; persist(); renderFilters(); }
  if (e.key === '/') { e.preventDefault(); setView('ops'); S.prefs.filtersOpen = true; persist(); renderFilters(); $('#search').focus(); }
  if (e.key === 'p' || e.key === 'з') { e.preventDefault(); setView('ops'); openCal(); }
  if (e.key === 's' || e.key === 'ы') { ui.selectMode = !ui.selectMode; if (!ui.selectMode) ui.selected.clear(); renderFilters(); renderList(); }
  if (ui.selectMode && (e.key === 'a' || e.key === 'ф')) { e.preventDefault(); Filt.all.forEach(t => ui.selected.add(t.id)); renderList(); }
  if (['1', '2', '3', '4'].includes(e.key)) setView(['ops', 'analytics', 'accounts', 'settings'][+e.key - 1]);
});
window.addEventListener('online', () => { renderChip(); Cloud.flush(); toast('Соединение восстановлено'); });
window.addEventListener('offline', () => { renderChip(); toast('Офлайн — изменения сохранятся локально', 'warn'); });
window.addEventListener('resize', debounce(() => {
  measureChrome();
  if (ui.view === 'ops') { const st = VList.vp ? VList.vp.scrollTop : 0; VList.build(); VList.mount(false); if (VList.vp) VList.vp.scrollTop = st; VList.paint(true); }
  if (ui.cal.open) { renderCal(); positionCal(); }
  if (ui.view === 'analytics') { drawBars(); drawSavings(); }
}, 200));
window.addEventListener('scroll', () => { if (ui.cal.open && window.innerWidth > 760) positionCal(); }, { passive: true });

/* ================= PWA ================= */
let deferredPrompt = null;
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; renderInstall(); });
window.addEventListener('appinstalled', () => { deferredPrompt = null; renderInstall(); toast('Приложение установлено'); });
async function doInstall() {
  if (!deferredPrompt) { toast('Браузер пока не предлагает установку — инструкция ниже', 'warn'); return; }
  deferredPrompt.prompt();
  const r = await deferredPrompt.userChoice;
  if (r.outcome === 'accepted') toast('Приложение установлено');
  deferredPrompt = null; renderInstall();
}
function renderInstall() {
  const host = $('#installBody'); if (!host) return;
  const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  const sw = 'serviceWorker' in navigator && !!navigator.serviceWorker.controller;
  const manifest = !!document.querySelector('link[rel="manifest"]');
  $('#pwaState').textContent = isStandalone() ? 'установлено' : secure ? 'готово к установке' : 'нужен HTTPS';
  if (isStandalone()) { host.innerHTML = `<div class="note ok"><b>Приложение установлено.</b> Открывается отдельным окном и работает без интернета.</div>`; return; }
  const diag = [[secure, 'HTTPS', secure ? location.host : 'нужен защищённый адрес'], [manifest, 'Манифест', manifest ? 'подключён' : 'не найден'], [sw, 'Офлайн-режим', sw ? 'активен' : 'запустится после обновления']];
  const how = isIOS() ? '<li>Safari → Поделиться → На экран «Домой».</li>' : /Android/i.test(navigator.userAgent) ? '<li>Chrome → меню ⋮ → Установить приложение.</li>' : '<li>Chrome или Edge → значок установки в адресной строке.</li>';
  host.innerHTML = `${deferredPrompt ? `<button class="btn-primary wide" data-act="install" style="margin:0 0 12px">Установить приложение</button>` : ''}
    <div class="diag">${diag.map(([ok, n, d]) => `<div class="drow ${ok ? 'ok' : 'bad'}"><span class="di">${ok ? '✓' : '!'}</span><span><b>${esc(n)}</b> — ${esc(d)}</span></div>`).join('')}</div>
    <ol class="steps">${how}<li>Если пункта нет — обновите страницу и подождите 20–30 секунд.</li></ol>
    <div class="inline-actions" style="margin-top:10px"><button class="ghost-btn" data-act="dl-icons">Скачать PNG-иконки</button></div>`;
}
function drawIcon(size, maskable) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const x = c.getContext('2d'), k = size / 512;
  const bg = x.createLinearGradient(0, 0, size, size);
  bg.addColorStop(0, '#0c1222'); bg.addColorStop(.55, '#131f3c'); bg.addColorStop(1, '#1c1440');
  x.fillStyle = bg;
  if (maskable) x.fillRect(0, 0, size, size);
  else {
    const r = 112 * k; x.beginPath();
    x.moveTo(r, 0); x.lineTo(size - r, 0); x.quadraticCurveTo(size, 0, size, r);
    x.lineTo(size, size - r); x.quadraticCurveTo(size, size, size - r, size);
    x.lineTo(r, size); x.quadraticCurveTo(0, size, 0, size - r);
    x.lineTo(0, r); x.quadraticCurveTo(0, 0, r, 0); x.closePath(); x.fill();
  }
  const glow = (cx, cy, rad, col, alpha) => { const g = x.createRadialGradient(cx * k, cy * k, 0, cx * k, cy * k, rad * k); g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)'); x.globalAlpha = alpha; x.fillStyle = g; x.fillRect(0, 0, size, size); x.globalAlpha = 1; };
  glow(120, 110, 190, '#22e39a', .18); glow(410, 420, 210, '#a98bff', .2);
  const sp = d => d.replace(/-?\d+(\.\d+)?/g, m => (parseFloat(m) * k).toFixed(2));
  x.save();
  if (maskable) { x.translate(size / 2, size / 2); x.scale(.78, .78); x.translate(-size / 2, -size / 2); }
  const mark = x.createLinearGradient(.1 * size, 0, .9 * size, size);
  mark.addColorStop(0, '#22e39a'); mark.addColorStop(.5, '#3fb9ff'); mark.addColorStop(1, '#a98bff');
  x.strokeStyle = mark; x.lineCap = 'round'; x.lineJoin = 'round'; x.shadowColor = 'rgba(63,185,255,.55)'; x.shadowBlur = 26 * k;
  x.lineWidth = 34 * k; x.stroke(new Path2D(sp('M186 372V140h96c50 0 86 33 86 80s-36 81-86 81h-52')));
  x.lineWidth = 26 * k; x.stroke(new Path2D(sp('M150 268h150M150 320h116')));
  x.shadowBlur = 0; x.fillStyle = '#ffb43d'; x.beginPath(); x.arc(368 * k, 150 * k, 16 * k, 0, Math.PI * 2); x.fill();
  x.restore(); return c;
}
const canvasBlob = c => new Promise(res => c.toBlob(res, 'image/png'));
async function exportIcons() {
  for (const [name, canvas] of [['icon-192.png', drawIcon(192, false)], ['icon-512.png', drawIcon(512, false)], ['icon-maskable-512.png', drawIcon(512, true)], ['apple-touch-icon.png', drawIcon(180, false)]]) {
    download(name, await canvasBlob(canvas), 'image/png'); await new Promise(r => setTimeout(r, 350));
  }
  download('manifest.json', JSON.stringify({
    name: 'Семейный бюджет', short_name: 'Бюджет', description: 'Учёт доходов, расходов, счетов и накоплений семьи',
    id: './', start_url: './', scope: './', display: 'standalone', orientation: 'any',
    background_color: '#05070f', theme_color: '#0c1222', lang: 'ru', dir: 'ltr', categories: ['finance', 'productivity'],
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: 'icon-192.svg', sizes: '192x192', type: 'image/svg+xml', purpose: 'any' },
      { src: 'icon-512.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'any' }
    ],
    shortcuts: [{ name: 'Новый расход', url: './?new=expense' }, { name: 'Аналитика', url: './?view=analytics' }]
  }, null, 2), 'application/json');
  toast('Иконки и манифест скачаны');
}
let swReg = null;
async function checkUpdate(manual) {
  if (!swReg) { if (manual) toast('Обновления доступны в опубликованной версии', 'warn'); return; }
  await swReg.update();
  if (swReg.waiting) notifyUpdate(swReg.waiting); else if (manual) toast('Установлена последняя версия');
}
function notifyUpdate(worker) {
  const el = document.createElement('div');
  el.className = 'toast warn'; el.innerHTML = `<span class="tdot"></span><span>Доступна новая версия</span>`;
  const b = document.createElement('button'); b.textContent = 'Обновить';
  b.onclick = () => { worker.postMessage('skip-waiting'); setTimeout(() => location.reload(), 120); };
  el.appendChild(b); $('#toasts').appendChild(el);
}
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then(reg => {
      swReg = reg;
      if (reg.waiting && navigator.serviceWorker.controller) notifyUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => { const nw = reg.installing; nw?.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) notifyUpdate(nw); }); });
      navigator.serviceWorker.addEventListener('controllerchange', renderInstall);
      renderInstall();
    }).catch(() => { });
  });
}

/* ================= старт ================= */
S = load() || seed();
Ledger.rebuild();
persist();
const r0 = monthRange(0); ui.pFrom = r0.from; ui.pTo = r0.to;
const params = new URLSearchParams(location.search);
if (params.get('view') && ['ops', 'analytics', 'accounts', 'settings'].includes(params.get('view'))) ui.view = params.get('view');
renderFields($('#qFields'), 'q', 'expense', null);
renderAll(true);
setView(ui.view);
Cloud.init();
Backups.maybeAuto();
setInterval(() => Backups.maybeAuto(), 60 * 60 * 1000);
if ('ResizeObserver' in window) { const ro = new ResizeObserver(() => measureChrome()); ro.observe($('.dock')); ro.observe($('.topwrap')); }
window.addEventListener('load', measureChrome);
if (params.get('new')) {
  const t = params.get('new');
  setTimeout(() => {
    $(`[data-act="set-type"][data-prefix="q"][data-type="${t}"]`)?.click();
    $('#quickForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('#qFields [data-f="amount"]')?.focus();
  }, 320);
}
})();