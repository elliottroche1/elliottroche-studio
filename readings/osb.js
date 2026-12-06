// Reads passages and study notes out of the reader's own copy of the book (a PDF),
// on their device, using pdf.js. Nothing from the book is stored in the app itself:
// `index` only says on which page each verse, note and inserted article sits.

const SPACE_MIN = 0.27; // gaps narrower than this (in ems) are kerning, not word spaces
const PARA_GAP = 30;    // a drop between baselines larger than this starts a new paragraph
const BODY = 14.4;      // body type size in this PDF

export class Reader {
  constructor(doc, index) {
    this.doc = doc;
    this.ix = index;
    this.pageCache = new Map();
    this.lineCache = new Map();
    this.refCache = new Map();
    this.bookByPage = (pn) => index.books.findIndex((b) => pn >= b.index && pn <= b.end);
    // page of a chapter's own index page -> chapter number, per book
    this.chapOf = index.books.map((b) => new Map(b.cp.map((pg, i) => [pg, b.c0 + i])));
    // first page of the notes section
    this.notesFrom = Math.min(...Object.values(index.notes).map((list) => list.reduce((m, n) => Math.min(m, n[4]), Infinity)));
  }

  // ---- low level: one page as a list of styled pieces ---------------------------
  async page(pn) {
    if (this.pageCache.has(pn)) return this.pageCache.get(pn);
    const p = (async () => {
      const page = await this.doc.getPage(pn);
      const tc = await page.getTextContent();
      await page.getOperatorList(); // makes the real font names available
      const style = {};
      for (const it of tc.items) {
        if (it.fontName in style) continue;
        let name = '';
        try { name = page.commonObjs.get(it.fontName).name || ''; } catch (e) { /* keep plain */ }
        style[it.fontName] = { bold: /Bold/i.test(name), italic: /Italic|Oblique/i.test(name) };
      }
      const pieces = [];
      let prev = null;
      for (const it of tc.items) {
        const size = Math.abs(it.transform[0]) || Math.abs(it.transform[3]) || BODY;
        if (it.str === ' ' || it.str === '') {
          // a gap: only a real space when it is wide enough
          if (it.str === ' ' && prev && it.width / prev.h >= SPACE_MIN) prev.gapAfter = true;
          continue;
        }
        const st = style[it.fontName] || {};
        const piece = { s: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: size, bold: !!st.bold, italic: !!st.italic, gapAfter: false };
        pieces.push(piece);
        prev = piece;
      }
      // after , ; : ! ? a following word always starts after a space, however tight the gap is set
      for (let i = 0; i + 1 < pieces.length; i++) {
        const a = pieces[i], z = pieces[i + 1];
        if (!a.gapAfter && /[,;:!?]$/.test(a.s) && /^[A-Za-z\u201C\u2018]/.test(z.s) && Math.abs(a.y - z.y) < 8 && z.x > a.x) a.gapAfter = true;
      }
      const anns = (await page.getAnnotations()).filter((a) => a.subtype === 'Link' && Array.isArray(a.dest));
      const links = [];
      for (const a of anns) {
        const ref = a.dest[0];
        const key = ref && typeof ref === 'object' ? `${ref.num}R${ref.gen}` : String(ref);
        if (!this.refCache.has(key)) this.refCache.set(key, this.doc.getPageIndex(ref).then((i) => i + 1).catch(() => 0));
        links.push({ rect: a.rect, dest: await this.refCache.get(key) });
      }
      // Footnote markers (†, ω, and the small letters a, b …) are links into the notes section.
      // A marker is its own little piece sitting right after the word (sometimes two markers
      // together, each with its own link): drop any piece that lies wholly under such links,
      // and keep the word space that followed it.
      const noteLinks = links.filter((l) => l.dest >= this.notesFrom);
      for (let i = 0; i < pieces.length && noteLinks.length; i++) {
        const pc = pieces[i];
        const on = noteLinks.filter((l) => { const cy = (l.rect[1] + l.rect[3]) / 2; return cy >= pc.y - 0.35 * pc.h && cy <= pc.y + 1.05 * pc.h && l.rect[0] < pc.x + pc.w && l.rect[2] > pc.x; });
        if (!on.length) continue;
        const covered = on.reduce((sum, l) => sum + Math.max(0, Math.min(l.rect[2], pc.x + pc.w) - Math.max(l.rect[0], pc.x)), 0);
        if (covered >= pc.w - 2) {
          if (pc.gapAfter && i > 0) { let j = i - 1; while (j > 0 && pieces[j].s === '') j--; pieces[j].gapAfter = true; }
          pc.s = '';
        } else {
          const l = on[on.length - 1];
          // a marker glued to the end of a word: by position it is the last glyph
          if (pc.s.length > 1 && l.rect[0] > pc.x + 2 && l.rect[0] < pc.x + pc.w - 2 && l.rect[2] >= pc.x + pc.w - 1.5 && l.rect[2] - l.rect[0] <= 12) pc.s = pc.s.slice(0, -1);
          pc.s = pc.s.replace(/[†ω]/g, '');
        }
      }
      page.cleanup();
      return { pieces: pieces.filter((p) => p.s !== ''), links };
    })();
    this.pageCache.set(pn, p);
    if (this.pageCache.size > 80) this.pageCache.delete(this.pageCache.keys().next().value);
    return p;
  }

  // Group a page's pieces into visual lines (top to bottom, left to right).
  // The big drop-cap chapter numeral is emitted first by the PDF, so it has to be
  // placed by position, at the start of the line it sits beside.
  lines(pieces) {
    const ps = pieces.map((p) => ({ ...p, ky: p.h > 20 ? p.y + 11 : p.y }));
    ps.sort((a, z) => z.ky - a.ky);
    const lines = [];
    let cur = null;
    for (const p of ps) {
      if (!cur || cur.top - p.ky > 9) { cur = { top: p.ky, base: p.ky, items: [] }; lines.push(cur); }
      cur.items.push(p);
      if (p.h <= 20) cur.base = Math.min(cur.base, p.ky);
    }
    for (const l of lines) l.items.sort((a, z) => a.x - z.x);
    return lines;
  }

  // ---- scripture pages as lines of tokens ------------------------------------------
  loc(b, c, v) {
    const ch = this.ix.verses[b][c];
    if (!ch) return null;
    const r = ch.find((e) => e[0] === v);
    return r ? { page: r[1] } : null;
  }
  lastVerse(b, c) { const ch = this.ix.verses[b][c]; return ch ? ch[ch.length - 1][0] : 0; }
  chapters(b) { return Object.keys(this.ix.verses[b]).map(Number).sort((a, z) => a - z); }

  // Each line: { pn, y, gap, allBold, hasV, small, toks } with toks = chapter/verse markers and words.
  async pageLines(pn, b) {
    const key = `${b}:${pn}`;
    if (this.lineCache.has(key)) return this.lineCache.get(key);
    const { pieces, links } = await this.page(pn);
    const chapOf = this.chapOf[b];
    const vlinks = links.filter((l) => chapOf.has(l.dest));
    const overlaps = (pc, r) => {
      const cy = (r[1] + r[3]) / 2;
      return cy >= pc.y - 0.35 * pc.h && cy <= pc.y + 1.05 * pc.h && r[0] < pc.x + pc.w + 0.5 && r[2] > pc.x - 0.5;
    };
    const seenChapter = new Set();
    const res = [];
    let prevBase = null;
    for (const line of this.lines(pieces)) {
      const L = { pn, y: line.base, gap: prevBase === null ? null : prevBase - line.base, allBold: true, hasV: false, small: false, toks: [] };
      prevBase = line.base;
      const out = L.toks;
      const word = (pc, s, sp) => { out.push({ t: 'x', s, sp: !!sp, b: pc.bold, i: pc.italic, small: pc.h < 12, x: pc.x }); if (!pc.bold) L.allBold = false; if (pc.h < 12) L.small = true; };
      const spaceAfterLast = () => { if (out.length && out[out.length - 1].t === 'x') out[out.length - 1].sp = true; };
      for (const pc of line.items) {
        const s = pc.s.replace(/†/g, '');
        const hit = vlinks.filter((l) => overlaps(pc, l.rect));
        if (hit.length && /\d/.test(s)) {
          // split the piece at each verse number that sits under a verse link
          const runs = [...s.matchAll(/\d+/g)].map((m) => ({ i: m.index, n: m[0], x: pc.x + pc.w * (m.index / Math.max(1, s.length)) }));
          const marks = [];
          for (const l of hit) {
            const lc = chapOf.get(l.dest);
            let best = null;
            for (const r of runs) { const d = Math.abs(r.x - l.rect[0]); if (!best || d < best.d) best = { r, d }; }
            if (best && best.d < Math.max(14, pc.w * 0.2) && !marks.includes(best.r)) { best.r.c = lc; marks.push(best.r); }
          }
          marks.sort((a, z) => a.i - z.i);
          let pos = 0;
          for (const m of marks) {
            const before = s.slice(pos, m.i);
            if (before.trim()) word(pc, before, false);
            // the first link to a chapter that begins on this page is its chapter numeral
            const startsHere = !seenChapter.has(m.c) && (this.loc(b, m.c, 1) || {}).page === pn;
            seenChapter.add(m.c);
            out.push(startsHere ? { t: 'c', n: m.c } : { t: 'v', n: +m.n, c: m.c });
            L.hasV = true;
            pos = m.i + m.n.length;
          }
          const rest = s.slice(pos);
          if (rest.trim()) word(pc, rest, pc.gapAfter); else if (pc.gapAfter) spaceAfterLast();
          continue;
        }
        if (!s.trim()) { if (pc.gapAfter) spaceAfterLast(); continue; }
        word(pc, s, pc.gapAfter);
      }
      if (!out.some((t) => t.t === 'x')) L.allBold = false;
      if (out.length) res.push(L);
    }
    this.lineCache.set(key, res);
    if (this.lineCache.size > 80) this.lineCache.delete(this.lineCache.keys().next().value);
    return res;
  }

  // One continuous range c1:v1 – c2:v2 of book b  ->  blocks ready to render.
  async range(b, c1, v1, c2, v2) {
    const start = this.loc(b, c1, v1);
    if (!start) throw new Error('verse not found');
    const book = this.ix.books[b];
    const after = this.loc(b, c2, v2 + 1) || this.loc(b, c2 + 1, 1);
    const endPage = after ? after.page : Math.min(book.end, (this.loc(b, c2, v2) || start).page + 4);
    // Which chapter is in progress at the top of the first page? If chapter c1 itself begins on
    // this page (its numeral is further down), the page opens in the chapter before it.
    const single = this.chapters(b).length === 1;
    const c1Start = this.loc(b, c1, 1);
    let c = single || (c1Start && c1Start.page < start.page) ? c1 : c1 - 1;
    let v = 0;
    const inRange = () => (c > c1 || (c === c1 && v >= v1)) && (c < c2 || (c === c2 && v <= v2));
    const past = () => c > c2 || (c === c2 && v > v2);
    const arts = (this.ix.articles && this.ix.articles[book.id]) || [];

    // gather the lines of all pages involved (plus two pages back, in case an inserted
    // article that began there is still running at the top of the first page)
    const all = [];
    const from = Math.max(book.intro, start.page - 2);
    for (let pn = from; pn <= endPage; pn++) for (const L of await this.pageLines(pn, b)) all.push({ ...L });

    // mark the lines that belong to an inserted study article
    let inArt = false, titleRun = false;
    for (let i = 0; i < all.length; i++) {
      const L = all[i];
      if (!inArt) {
        if (L.allBold && arts.some(([pg, ay]) => pg === L.pn && Math.abs(ay - 15 - L.y) <= 14)) { inArt = true; titleRun = true; L.art = true; }
        continue;
      }
      if (titleRun && L.allBold) { L.art = true; continue; }
      titleRun = false;
      const next = all[i + 1];
      const scriptureLeading = next && next.pn === L.pn && !L.small && !next.small && next.gap >= 23.7 && next.gap <= 26.5;
      const headingBeforeVerses = L.allBold && all.slice(i + 1, i + 4).some((n) => n.hasV);
      if (L.hasV || headingBeforeVerses || scriptureLeading) { inArt = false; continue; }
      L.art = true;
    }

    const blocks = [];
    const found = new Set();
    let cur = null, pendingHead = '', lastWasHead = false, skipParallels = false, started = false;
    const beginVerse = (chapterStart) => {
      found.add(`${c}:${v}`);
      if (pendingHead && started) { blocks.push({ kind: 'head', text: pendingHead }); cur = null; }
      pendingHead = '';
      if (!cur) { cur = { kind: 'p', parts: [] }; blocks.push(cur); }
      cur.parts.push({ t: 'v', n: v, c, chapterStart });
      started = true;
    };
    outer:
    for (const L of all) {
      if (L.pn < start.page) continue;
      if (L.art) { lastWasHead = false; continue; }
      const words = L.toks.filter((t) => t.t === 'x');
      // a line set wholly in bold is a section heading (letter-spaced display lines are dropped)
      if (L.allBold && !L.small && !L.hasV) {
        if (!words.every((w) => w.s.trim().length <= 1)) pendingHead = (pendingHead ? pendingHead + ' ' : '') + join(words);
        lastWasHead = true;
        continue;
      }
      // the bracketed list of parallel passages printed under a heading
      if ((lastWasHead || skipParallels) && !L.hasV && words.length && (skipParallels || (/^\s*\(/.test(words[0].s) && words[0].i))) {
        skipParallels = !/\)\s*$/.test(words[words.length - 1].s);
        lastWasHead = false;
        continue;
      }
      lastWasHead = false; skipParallels = false;
      if (cur && inRange()) cur.parts.push({ t: L.gap !== null && L.gap > PARA_GAP ? 'para' : 'nl' });
      for (const tk of L.toks) {
        if (tk.t === 'c') { c = tk.n; v = 1; if (past()) break outer; if (inRange()) { cur = null; beginVerse(c !== c1 || blocks.length > 0); } continue; }
        if (tk.t === 'v') { c = tk.c; v = tk.n; if (past()) break outer; if (inRange()) beginVerse(false); continue; }
        if (!inRange()) continue;
        if (!cur) { cur = { kind: 'p', parts: [] }; blocks.push(cur); }
        cur.parts.push(tk);
      }
    }
    return { blocks: tidy(blocks), found };
  }

  // A reading: segs = [[bookIndex, c1, v1, c2, v2], ...]
  async reading(segs) {
    const parts = [];
    const missing = [];
    for (const [b, c1, v1, c2, v2] of segs) {
      const r = await this.range(b, c1, v1, c2, v2);
      // sanity: every verse of the range that the index knows about should have been found
      for (let c = c1; c <= c2; c++) {
        const lo = c === c1 ? v1 : 1, hi = c === c2 ? v2 : this.lastVerse(b, c);
        for (let v = lo; v <= hi; v++) if (this.loc(b, c, v) && !r.found.has(`${c}:${v}`)) missing.push(`${c}:${v}`);
      }
      parts.push({ book: b, c1, v1, c2, v2, blocks: r.blocks });
    }
    return { parts, missing };
  }

  // ---- study notes ------------------------------------------------------------------
  notesFor(segs) {
    const res = [];
    for (const [b, c1, v1, c2, v2] of segs) {
      const id = this.ix.books[b].id;
      const lo = c1 * 1000 + v1, hi = c2 * 1000 + v2;
      for (const n of this.ix.notes[id] || []) {
        const a = n[0] * 1000 + n[1], z = n[2] * 1000 + n[3];
        if (a <= hi && z >= lo) res.push({ book: b, c1: n[0], v1: n[1], c2: n[2], v2: n[3], page: n[4], kind: n[5] });
      }
    }
    const seen = new Set();
    return res.filter((n) => !seen.has(n.page) && seen.add(n.page));
  }
  async note(n) {
    const { pieces } = await this.page(n.page);
    const runs = [];
    let first = true, prevBase = null;
    for (const line of this.lines(pieces)) {
      if (prevBase !== null) {
        if (prevBase - line.base > PARA_GAP) runs.push({ t: 'br' }, { t: 'br' });
        else { const last = runs[runs.length - 1]; if (last && last.t === 'x') last.sp = true; }
      }
      prevBase = line.base;
      for (const pc of line.items) {
        let s = pc.s;
        if (first) { // drop the printed label (e.g. "9:13"); the app shows its own
          const m = s.match(/^\s*\d+:\d+[a-z]?(?:\s*[-–—]\s*(?:\d+:)?\d+)?\s*/);
          if (m) s = s.slice(m[0].length);
          first = false;
          if (!s.trim()) continue;
        }
        runs.push({ t: 'x', s, sp: pc.gapAfter, b: pc.bold, i: pc.italic });
      }
    }
    return { ...n, runs };
  }
}

function join(words) { let s = ''; for (const w of words) s += w.s + (w.sp ? ' ' : ''); return s.replace(/\s+/g, ' ').trim(); }

// Join words into paragraphs: prose is re-flowed, poetry keeps its lines.
function tidy(blocks) {
  const out = [];
  for (const bl of blocks) {
    if (bl.kind === 'head') { out.push(bl); continue; }
    let para = null, lineIsPoetry = false, atLineStart = true;
    const flush = () => { if (para && para.runs.some((r) => r.t === 'x' && r.s.trim())) out.push(para); para = null; };
    for (let i = 0; i < bl.parts.length; i++) {
      const p = bl.parts[i];
      if (p.t === 'para') { flush(); atLineStart = true; lineIsPoetry = false; continue; }
      if (!para) para = { kind: 'p', runs: [] };
      if (p.t === 'nl') {
        // a line break inside poetry is kept; in prose it is just a space
        const next = bl.parts.slice(i + 1).find((q) => q.t === 'x');
        if (lineIsPoetry || (next && next.small)) para.runs.push({ t: 'br' });
        else { const last = para.runs[para.runs.length - 1]; if (last && last.t === 'x') last.sp = true; }
        lineIsPoetry = false; atLineStart = true;
        continue;
      }
      if (p.t === 'v') { para.runs.push(p); continue; }
      if (p.small) { lineIsPoetry = true; para.poetry = true; }
      const run = { t: 'x', s: p.s, sp: p.sp, i: p.i, b: p.b };
      if (atLineStart && p.small) run.indent = p.x > 38 ? 1 : 0;
      para.runs.push(run);
      atLineStart = false;
    }
    flush();
  }
  return out;
}

// Plain text of a run list (used by tests).
export function runsToText(runs) {
  let s = '';
  for (const r of runs) {
    if (r.t === 'v') s += ` [${r.n}] `;
    else if (r.t === 'br') s += '\n';
    else if (r.t === 'x') s += r.s + (r.sp ? ' ' : '');
  }
  return s.replace(/[ \t]+/g, ' ').trim();
}
