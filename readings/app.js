// Daily readings — the screen. The calendar lives in calendar.js; reading the
// user's own PDF lives in osb.js. Nothing from the book ships with the app.
import { dayInfo, gregorianToJdn, jdnToGregorian, WEEKDAYS, MONTHS } from './calendar.js';
import { Reader } from './osb.js';
import * as pdfjs from './vendor/pdf.min.mjs';
import { presign } from './s3.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.osb.mjs', import.meta.url).href;
const DATA_VERSION = 9; // bump when extraction changes, so cached passages are rebuilt
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// ---- small local stores -------------------------------------------------------
const db = await new Promise((res, rej) => {
  const r = indexedDB.open('daily-readings', 2);
  r.onupgradeneeded = () => { for (const n of ['file', 'cache', 'chunks']) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const idb = (store, mode, fn) => new Promise((res, rej) => { const tx = db.transaction(store, mode); const q = fn(tx.objectStore(store)); tx.oncomplete = () => res(q && q.result); tx.onerror = tx.onabort = () => rej(tx.error); });
const ls = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } } };

const [lect, index] = await Promise.all([fetch('lect.json').then((r) => r.json()), fetch('index.json').then((r) => r.json())]);
let read = new Set(ls.get('read', []));
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const todayYMD = () => { const n = new Date(); return { y: n.getFullYear(), m: n.getMonth() + 1, d: n.getDate() }; };
const todayISO = () => { const t = todayYMD(); return iso(t.y, t.m, t.d); };
const shift = ({ y, m, d }, n) => jdnToGregorian(gregorianToJdn(y, m, d) + n);
let cur = todayYMD();

// ---- where the book is ----------------------------------------------------------
// Either in the reader's own private storage bucket (only the pages needed are fetched,
// with links signed on this device), or as a file kept on this device.
const CHUNK = 131072;
const JOHN = () => index.books.findIndex((b) => b.id === 'John');
class Problem extends Error { constructor(kind, detail) { super(kind); this.kind = kind; this.detail = detail; } }

class BlobTransport extends pdfjs.PDFDataRangeTransport {
  constructor(blob) { super(blob.size, null); this.blob = blob; }
  requestDataRange(begin, end) { this.blob.slice(begin, end).arrayBuffer().then((b) => this.onDataRange(begin, new Uint8Array(b))); }
}

class Remote {
  constructor(cfg) { this.cfg = cfg; this.url = null; this.urlAt = 0; this.keep = true; this.failure = new Promise((_, rej) => { this.fail = rej; }); this.failure.catch(() => {}); }
  async link() { // one signed link serves many requests; renew it well before it runs out
    if (!this.url || Date.now() - this.urlAt > 40 * 60000) { this.url = await presign({ ...this.cfg, expires: 3600 }); this.urlAt = Date.now(); }
    return this.url;
  }
  async fetchRange(begin, end) {
    let res;
    try { res = await fetch(await this.link(), { headers: { Range: `bytes=${begin}-${end - 1}` }, cache: 'no-store' }); }
    catch (e) { throw new Problem(navigator.onLine === false ? 'offline' : 'blocked'); }
    if (res.status === 403 || res.status === 401) throw new Problem('denied');
    if (res.status === 404) throw new Problem('missing');
    if (!res.ok) throw new Problem('server', res.status);
    return res;
  }
  async size() { // total length of the file, from the answer to a one-byte request
    const res = await this.fetchRange(0, 1);
    const m = /\/(\d+)\s*$/.exec(res.headers.get('Content-Range') || '');
    if (!m) throw new Problem('hidden');
    return +m[1];
  }
  async range(begin, end) {
    const key = `${this.cfg.size}:${begin}-${end}`;
    const hit = await idb('chunks', 'readonly', (s) => s.get(key)).catch(() => null);
    if (hit) return new Uint8Array(hit);
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const buf = await (await this.fetchRange(begin, end)).arrayBuffer();
        // the PDF's own table of contents (what is read while opening it) is kept, so later
        // launches need no download to open; the pages themselves are not kept
        if (this.keep) idb('chunks', 'readwrite', (s) => s.put(buf, key)).catch(() => {});
        return new Uint8Array(buf);
      } catch (e) { last = e; if (e.kind !== 'offline' && e.kind !== 'blocked' && e.kind !== 'server') break; await new Promise((r) => setTimeout(r, 600 * (attempt + 1))); }
    }
    throw last;
  }
}
class RemoteTransport extends pdfjs.PDFDataRangeTransport {
  constructor(remote) { super(remote.cfg.size, null); this.remote = remote; }
  requestDataRange(begin, end) { this.remote.range(begin, end).then((b) => this.onDataRange(begin, b), (e) => this.remote.fail(e)); }
}

async function openDoc(transport, length, failure) {
  const task = pdfjs.getDocument({ range: transport, length, disableAutoFetch: true, disableStream: true, rangeChunkSize: CHUNK, disableFontFace: true, verbosity: 0 });
  const doc = await (failure ? Promise.race([task.promise, failure]) : task.promise);
  if (doc.numPages !== index.pages) { doc.destroy(); throw new Problem('pages', doc.numPages); }
  return doc;
}
async function openSource(src, blob) {
  if (src.kind === 'r2') {
    const remote = new Remote(src);
    const doc = await openDoc(new RemoteTransport(remote), src.size, remote.failure);
    remote.keep = false;
    return { reader: new Reader(doc, index), failure: remote.failure };
  }
  const data = blob || await idb('file', 'readonly', (s) => s.get('pdf'));
  if (!data) throw new Problem('nofile');
  const b = data instanceof Blob ? data : new Blob([data], { type: 'application/pdf' });
  return { reader: new Reader(await openDoc(new BlobTransport(b), b.size), index), failure: null };
}
// The book is only opened when a passage is needed that is not already saved on the device.
let source = ls.get('source', null), opened = null;
function book() {
  if (!opened) { opened = openSource(source); opened.catch(() => { opened = null; }); }
  return opened;
}
async function withBook(fn) {
  const o = await book();
  const slow = new Promise((_, rej) => setTimeout(() => rej(new Problem('slow')), 60000));
  try { return await Promise.race([fn(o.reader), slow, ...(o.failure ? [o.failure] : [])]); }
  catch (e) { if (e instanceof Problem) opened = null; throw e; }
}
const SAY = {
  offline: 'This device is offline, and this passage has not been saved on it yet.',
  blocked: 'Your storage could not be reached from this page. Check the internet connection; if that is fine, the bucket’s CORS policy is not letting this site in.',
  denied: 'Your storage refused the keys. Check the Access Key ID and Secret Access Key, and that the token can read this bucket.',
  missing: 'The bucket or the file name was not found in your storage.',
  hidden: 'Your storage answered, but hid the file size. Add Content-Range to ExposeHeaders in the bucket’s CORS policy.',
  server: 'Your storage returned an error. Try again in a moment.',
  slow: 'This is taking too long. Check the connection and try again.',
  nofile: 'The PDF saved on this device is missing. Choose it again.',
  unreadable: 'That file could not be read as the Study Bible PDF.',
};
const say = (e) => (e && e.kind === 'pages')
  ? `That PDF has ${e.detail} pages; this app is set up for the ${index.pages}-page edition of The Orthodox Study Bible.`
  : (e && SAY[e.kind]) || 'Something went wrong reading the book. Try again.';

async function adopt(src, o, label) { // a source that has just been proved to work becomes the one in use
  const probe = await Promise.race([o.reader.reading([[JOHN(), 1, 1, 1, 5]]), ...(o.failure ? [o.failure] : [])]);
  if (probe.missing.length || !probe.parts[0].blocks.length) throw new Problem('unreadable');
  await idb('cache', 'readwrite', (s) => s.clear());
  source = src; ls.set('source', src); ls.set('book', { label, added: todayISO() });
  opened = Promise.resolve(o);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  $('setupStatus').textContent = '';
  show('reader'); render();
}
const status = (text, bad) => { const s = $('setupStatus'); s.className = bad ? 'status bad' : 'status'; s.textContent = text; };

async function connect(cfg) {
  status('Reaching your storage…');
  try {
    cfg = { kind: 'r2', endpoint: cfg.endpoint.trim().replace(/\/+$/, ''), bucket: cfg.bucket.trim(), key: cfg.key.trim(), id: cfg.id.trim(), secret: cfg.secret.trim() };
    if (!/^https?:\/\/[^/]+$/.test(cfg.endpoint)) { status('The endpoint should look like https://…r2.cloudflarestorage.com, with nothing after it.', true); return; }
    if (!cfg.bucket || !cfg.key || !cfg.id || !cfg.secret) { status('Fill in all five boxes.', true); return; }
    cfg.size = await new Remote(cfg).size();
    status('Opening the book…');
    await idb('chunks', 'readwrite', (s) => s.clear());
    await adopt(cfg, await openSource(cfg), `your private storage (bucket “${cfg.bucket}”)`);
  } catch (e) { status(say(e), true); }
}
async function useFile(file) {
  status('Checking the file…');
  try {
    const o = await openSource({ kind: 'file' }, file);
    status('Saving it on this device…');
    try { await idb('file', 'readwrite', (s) => s.put(file, 'pdf')); }
    catch (e) { const buf = await file.arrayBuffer(); await idb('file', 'readwrite', (s) => s.put(buf, 'pdf')); }
    await adopt({ kind: 'file' }, o, `${file.name}, kept on this device`);
  } catch (e) { status(say(e), true); }
}
const FIELDS = ['endpoint', 'bucket', 'key', 'id', 'secret'];
$('connect').onsubmit = (e) => { e.preventDefault(); connect(Object.fromEntries(FIELDS.map((f) => [f, $('f_' + f).value]))); };
$('pick').onclick = () => $('file').click();
$('file').onchange = (e) => { if (e.target.files[0]) useFile(e.target.files[0]); e.target.value = ''; };
$('replace').onclick = () => { $('aboutSheet').hidden = true; if (source && source.kind === 'r2') for (const f of FIELDS) $('f_' + f).value = source[f]; show('setup'); };
// carry the settings to another device as a link; they travel after the #, which is never sent to a server
$('copyLink').onclick = async () => {
  const pack = btoa(unescape(encodeURIComponent(JSON.stringify(FIELDS.map((f) => source[f])))));
  const link = `${location.origin}${location.pathname}#setup=${pack}`;
  try { await navigator.clipboard.writeText(link); $('copyLink').textContent = 'Copied'; } catch (e) { prompt('Copy this link:', link); }
};

function show(which) { $('setup').hidden = which !== 'setup'; $('reader').hidden = which !== 'reader'; window.scrollTo(0, 0); }

// ---- words on the page ---------------------------------------------------------------
const ORD = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');
const SOURCE = { Epistle: 'Epistle', Gospel: 'Gospel', Vespers: 'At Vespers', 'Matins Gospel': 'Gospel at Matins', '6th Hour': 'At the Sixth Hour', '1st Hour': 'At the First Hour', '3rd Hour': 'At the Third Hour', '9th Hour': 'At the Ninth Hour' };
function rubric(r) {
  let s = SOURCE[r.source] || r.source;
  if (r.origin === 'moved') return `${s} for ${WEEKDAYS[r.movedFrom]}, read today because of the feast`;
  if (!r.desc || r.desc === 'Composite') return s;
  if (r.desc === 'Vespers') return `${s} at Vespers`;
  if (r.source === 'Epistle' || r.source === 'Gospel') return `${s} for ${/^(St|Sts|Ss)\b/.test(r.desc) ? '' : 'the '}${r.desc.replace(/^the /i, '')}`;
  return `${s}, ${r.desc.charAt(0).toLowerCase()}${r.desc.slice(1)}`;
}
const isMain = (r, info) => r.source === 'Epistle' || r.source === 'Gospel'
  || (r.origin === 'cycle' && info.pdist >= -55 && info.pdist <= 0 && r.source !== 'Matins Gospel'); // Lent and Holy Week: the day's Old Testament readings too

function drawRuns(parent, runs) {
  let lineStart = true;
  for (const r of runs) {
    if (r.t === 'br') { parent.append(el('br')); lineStart = true; continue; }
    if (r.t === 'v') { parent.append(el('sup', 'v', r.chapterStart ? `${r.c}:${r.n}` : String(r.n))); continue; }
    let node = document.createTextNode(r.s + (r.sp ? ' ' : ''));
    if (r.i || r.b) { const w = el(r.b ? 'b' : 'i'); w.append(node); node = w; }
    if (lineStart && r.indent) { const w = el('span', 'l1'); w.append(node); node = w; }
    parent.append(node); lineStart = false;
  }
}
function drawPassage(box, data) {
  const text = el('div', 'text');
  data.parts.forEach((part, i) => {
    for (const b of part.blocks) {
      if (b.kind === 'head') { text.append(el('h3', null, b.text)); continue; }
      const p = el('p', b.poetry ? 'poetry' : null);
      drawRuns(p, b.runs); text.append(p);
    }
  });
  box.append(text);
  if (data.missing && data.missing.length) box.append(el('p', 'refonly', `Some verses could not be found in the file (${data.missing.slice(0, 4).join(', ')}${data.missing.length > 4 ? '…' : ''}).`));
  if (data.notes.length) {
    const notes = el('div', 'notes');
    for (const n of data.notes) {
      const p = el('p', n.kind === 't' ? 'textual' : null);
      const ref = n.c1 === n.c2 ? (n.v1 === n.v2 ? `${n.c1}:${n.v1}` : `${n.c1}:${n.v1}–${n.v2}`) : `${n.c1}:${n.v1}–${n.c2}:${n.v2}`;
      p.append(el('span', 'ref', ref));
      drawRuns(p, n.runs); notes.append(p);
    }
    box.append(notes);
  }
}
async function passage(r) {
  const key = `${DATA_VERSION}|${JSON.stringify(r.segs)}`;
  const hit = await idb('cache', 'readonly', (s) => s.get(key)).catch(() => null);
  if (hit) return hit;
  const { out, notes } = await withBook(async (reader) => {
    const out = await reader.reading(r.segs);
    const notes = [];
    for (const n of reader.notesFor(r.segs)) notes.push(await reader.note(n));
    return { out, notes };
  });
  notes.sort((a, z) => (a.kind === z.kind ? 0 : a.kind === 's' ? -1 : 1));
  const data = { parts: out.parts, missing: out.missing, notes: notes.map(({ c1, v1, c2, v2, kind, runs }) => ({ c1, v1, c2, v2, kind, runs })) };
  idb('cache', 'readwrite', (s) => s.put(data, key)).catch(() => {});
  return data;
}
function readingBlock(r) {
  const sec = el('section', 'reading');
  sec.append(el('h2', null, r.display), el('p', 'rubric', rubric(r)));
  if (!r.segs) { sec.append(el('p', 'refonly', 'This reading is stitched together from several passages, so it is listed here by reference only.')); return sec; }
  const wait = el('p', 'wait', 'Opening the book…'); sec.append(wait);
  passage(r).then((data) => { wait.remove(); drawPassage(sec, data); })
    .catch((e) => { wait.className = 'refonly'; wait.textContent = say(e); const again = el('button', 'retry', 'Try again'); again.onclick = () => sec.replaceWith(readingBlock(r)); sec.append(again); });
  return sec;
}

// ---- one day -------------------------------------------------------------------------
let renderToken = 0;
function dayClass(info) { return info.feastLevel >= 7 || info.pdist === 0 ? 'red' : ''; }
function render() {
  const token = ++renderToken;
  const { y, m, d } = cur;
  const info = dayInfo(lect, y, m, d);
  const t = todayYMD(), isToday = t.y === y && t.m === m && t.d === d;
  history.replaceState(null, '', isToday ? location.pathname : `#${iso(y, m, d)}`);
  document.title = `${d} ${MONTHS[m - 1]} — Daily readings`;

  const day = $('day'); day.textContent = '';
  day.append(el('h1', null, `${WEEKDAYS[info.weekday]} ${d} ${MONTHS[m - 1]}${y !== t.y ? ' ' + y : ''}`));
  day.append(el('p', 'old', `${info.julian.d} ${MONTHS[info.julian.m - 1]} on the Old Calendar`));
  const names = info.titles.filter((s) => !info.feasts.includes(s));
  if (names.length) day.append(el('p', 'name', names.join('. ')));
  for (const f of info.feasts) day.append(el('p', info.feastLevel >= 4 ? 'feast' : 'name', f));
  if (info.tone) day.append(el('p', 'tone', `Tone ${info.tone}`));

  // the week this day belongs to (Monday to Sunday)
  const week = $('week'); week.textContent = '';
  const monday = shift(cur, -((info.weekday + 6) % 7));
  for (let i = 0; i < 7; i++) {
    const w = shift(monday, i), wi = dayInfo(lect, w.y, w.m, w.d), key = iso(w.y, w.m, w.d);
    const b = el('button', [key === iso(y, m, d) ? 'sel' : '', key === iso(t.y, t.m, t.d) ? 'now' : '', read.has(key) ? 'read' : '', dayClass(wi)].join(' ').trim());
    b.setAttribute('aria-label', `${WEEKDAYS[wi.weekday]} ${w.d} ${MONTHS[w.m - 1]}${read.has(key) ? ', read' : ''}`);
    b.append(document.createTextNode(WEEKDAYS[wi.weekday].slice(0, 3)), el('b', null, String(w.d)), el('i'));
    b.onclick = () => go(w);
    week.append(b);
  }

  const main = info.readings.filter((r) => isMain(r, info));
  const other = info.readings.filter((r) => !isMain(r, info));
  const box = $('readings'); box.textContent = '';
  if (!main.length) box.append(el('p', 'refonly', other.length ? 'There is no Epistle or Gospel at the Liturgy today. The day’s other readings are listed below.' : 'No readings are appointed for today.'));
  if (main.length > 8) {
    // days with many readings (Holy Week): list them, and open each one on a tap
    box.append(el('p', 'refonly', `${main.length} readings are appointed today. Tap one to open it.`));
    const many = el('div', 'more'); const inner = el('div', 'list');
    for (const r of main) { const b = el('button'); b.append(document.createTextNode(r.display), el('span', 'k', rubric(r))); b.onclick = () => { const open = readingBlock(r); open.classList.add('opened'); open.style.marginTop = '.5rem'; b.replaceWith(open); }; inner.append(b); }
    many.append(inner); many.style.marginTop = '1rem'; box.append(many);
  } else for (const r of main) box.append(readingBlock(r));

  $('more').hidden = !other.length;
  $('moreCount').textContent = other.length ? String(other.length) : '';
  $('moreList').hidden = true; $('moreToggle').setAttribute('aria-expanded', 'false');
  const list = $('moreList'); list.textContent = '';
  for (const r of other) {
    const b = el('button');
    b.append(document.createTextNode(r.display), el('span', 'k', rubric(r)));
    b.onclick = () => { const open = readingBlock(r); open.classList.add('opened'); open.style.marginTop = '.5rem'; b.replaceWith(open); };
    list.append(b);
  }

  const key = iso(y, m, d), done = $('done');
  const paint = () => {
    const on = read.has(key);
    done.setAttribute('aria-pressed', String(on));
    done.innerHTML = on ? '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><span>Read</span>' : '<span>Mark as read</span>';
  };
  done.onclick = () => { read.has(key) ? read.delete(key) : read.add(key); ls.set('read', [...read]); paint(); const w = [...week.children].find((c) => c.classList.contains('sel')); if (w) w.classList.toggle('read', read.has(key)); };
  paint();
  $('foot').textContent = '';
  $('today').style.visibility = isToday ? 'hidden' : 'visible';

  // have tomorrow ready, so it opens at once (and offline)
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1500));
  idle(async () => {
    if (token !== renderToken || !source) return;
    const n = shift(cur, 1), ni = dayInfo(lect, n.y, n.m, n.d);
    for (const r of ni.readings.filter((x) => isMain(x, ni) && x.segs)) { if (token !== renderToken) return; await passage(r).catch(() => {}); }
  });
}
function go(ymd) { cur = ymd; render(); window.scrollTo(0, 0); }
$('prev').onclick = () => go(shift(cur, -1));
$('next').onclick = () => go(shift(cur, 1));
$('today').onclick = () => go(todayYMD());
$('moreToggle').onclick = () => { const l = $('moreList'); l.hidden = !l.hidden; $('moreToggle').setAttribute('aria-expanded', String(!l.hidden)); };

// ---- month sheet: jump to any date, see what has been read ------------------------
let mView = null;
function drawMonth() {
  const { y, m } = mView, t = todayYMD();
  $('mTitle').textContent = `${MONTHS[m - 1]} ${y}`;
  const grid = $('month'); grid.textContent = '';
  for (const n of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) grid.append(el('div', 'dow', n));
  const first = gregorianToJdn(y, m, 1), lead = (dayInfo(lect, y, m, 1).weekday + 6) % 7;
  for (let i = 0; i < lead; i++) grid.append(el('div'));
  for (let j = first; ; j++) {
    const g = jdnToGregorian(j); if (g.m !== m) break;
    const info = dayInfo(lect, g.y, g.m, g.d), key = iso(g.y, g.m, g.d);
    const b = el('button', [key === iso(cur.y, cur.m, cur.d) ? 'sel' : '', key === iso(t.y, t.m, t.d) ? 'now' : '', read.has(key) ? 'read' : '', dayClass(info)].join(' ').trim());
    b.setAttribute('aria-label', `${g.d} ${MONTHS[m - 1]}${info.feasts[0] && dayClass(info) ? ', ' + info.feasts[0] : ''}${read.has(key) ? ', read' : ''}`);
    b.append(el('span', null, String(g.d)), el('i'));
    b.onclick = () => { $('monthSheet').hidden = true; go(g); };
    grid.append(b);
  }
}
$('openMonth').onclick = () => { mView = { y: cur.y, m: cur.m }; drawMonth(); $('monthSheet').hidden = false; };
$('mClose').onclick = () => { $('monthSheet').hidden = true; };
$('mPrev').onclick = () => { mView = mView.m === 1 ? { y: mView.y - 1, m: 12 } : { y: mView.y, m: mView.m - 1 }; drawMonth(); };
$('mNext').onclick = () => { mView = mView.m === 12 ? { y: mView.y + 1, m: 1 } : { y: mView.y, m: mView.m + 1 }; drawMonth(); };

// ---- text size and about ---------------------------------------------------------------
const SIZES = [['Small', 0.89], ['Medium', 1], ['Large', 1.16], ['Larger', 1.32]];
function applySize() {
  const s = ls.get('scale', 1);
  document.documentElement.style.setProperty('--scale', s);
  const box = $('size'); box.textContent = '';
  for (const [name, v] of SIZES) { const b = el('button', null, name); b.style.fontSize = `${Math.round(15 * v)}px`; b.setAttribute('aria-pressed', String(v === s)); b.onclick = () => { ls.set('scale', v); applySize(); }; box.append(b); }
}
applySize();
$('openAbout').onclick = () => {
  const b = ls.get('book', null);
  $('bookInfo').textContent = b ? `Read from ${b.label}, set up ${b.added}.${source && source.kind === 'r2' ? ' Only the pages for each day are fetched; the book itself is not kept on this device.' : ''}` : 'No book is set up yet.';
  $('copyLink').hidden = !(source && source.kind === 'r2'); $('copyLink').textContent = 'Copy a setup link for another device';
  $('aboutSheet').hidden = false;
};
$('aClose').onclick = () => { $('aboutSheet').hidden = true; };

// ---- start -------------------------------------------------------------------------------
const m = /^#(\d{4})-(\d\d)-(\d\d)$/.exec(location.hash);
if (m) cur = { y: +m[1], m: +m[2], d: +m[3] };
window.addEventListener('hashchange', () => { const h = /^#(\d{4})-(\d\d)-(\d\d)$/.exec(location.hash); if (h && source) go({ y: +h[1], m: +h[2], d: +h[3] }); });
// when the app is reopened on a later day, move on to that day
let lastSeen = todayISO();
document.addEventListener('visibilitychange', () => { const now = todayISO(); if (!document.hidden && now !== lastSeen) { lastSeen = now; go(todayYMD()); } });

// settings handed over from another device as a link
const handed = /^#setup=(.+)$/.exec(location.hash);
if (handed) {
  history.replaceState(null, '', location.pathname);
  try { const v = JSON.parse(decodeURIComponent(escape(atob(handed[1])))); FIELDS.forEach((f, i) => { $('f_' + f).value = v[i] || ''; }); show('setup'); connect(Object.fromEntries(FIELDS.map((f, i) => [f, v[i] || '']))); }
  catch (e) { show('setup'); status('That setup link could not be read.', true); }
} else if (source) { show('reader'); render(); }
else if (await idb('file', 'readonly', (s) => s.getKey('pdf')).catch(() => null)) { source = { kind: 'file' }; ls.set('source', source); show('reader'); render(); } // set up before storage options existed
else show('setup');

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
