// Liturgical calendar engine — Slavic (Russian) practice on the Old (Julian) Calendar.
//
// Everything is computed from the Julian day number (a plain count of days), so
// nothing here depends on a fixed 13-day offset or on time zones, and it cannot
// drift: Pascha is found by the Julian computus for each year, and every other
// position is counted in whole days from it.
//
// The selection rules (Lukan jump, reserved Sunday Gospels, Nativity/Theophany
// floats) are a port of the logic in orthocal-python (MIT, (c) Brian Glass).

const SUN = 0, MON = 1, TUE = 2, WED = 3, THU = 4, FRI = 5, SAT = 6;

const fdiv = (a, b) => Math.floor(a / b);
const mod = (a, b) => ((a % b) + b) % b;

// ---- day-number conversions -------------------------------------------------
export function gregorianToJdn(y, m, d) {
  const a = fdiv(14 - m, 12), yy = y + 4800 - a, mm = m + 12 * a - 3;
  return d + fdiv(153 * mm + 2, 5) + 365 * yy + fdiv(yy, 4) - fdiv(yy, 100) + fdiv(yy, 400) - 32045;
}
export function julianToJdn(y, m, d) {
  const a = fdiv(14 - m, 12), yy = y + 4800 - a, mm = m + 12 * a - 3;
  return d + fdiv(153 * mm + 2, 5) + 365 * yy + fdiv(yy, 4) - 32083;
}
export function jdnToGregorian(jdn) {
  const a = jdn + 32044, b = fdiv(4 * a + 3, 146097), c = a - fdiv(146097 * b, 4);
  const d = fdiv(4 * c + 3, 1461), e = c - fdiv(1461 * d, 4), m = fdiv(5 * e + 2, 153);
  return { y: 100 * b + d - 4800 + fdiv(m, 10), m: m + 3 - 12 * fdiv(m, 10), d: e - fdiv(153 * m + 2, 5) + 1 };
}
export function jdnToJulian(jdn) {
  const c = jdn + 32082, d = fdiv(4 * c + 3, 1461), e = c - fdiv(1461 * d, 4), m = fdiv(5 * e + 2, 153);
  return { y: d - 4800 + fdiv(m, 10), m: m + 3 - 12 * fdiv(m, 10), d: e - fdiv(153 * m + 2, 5) + 1 };
}
// Pascha by the Julian computus; returned as a Julian day number.
export function paschaJdn(year) {
  const a = year % 4, b = year % 7, c = year % 19;
  const d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7;
  const month = fdiv(d + e + 114, 31), day = ((d + e + 114) % 31) + 1; // Julian calendar date
  return julianToJdn(year, month, day);
}
const weekdayOf = (pdist) => mod(pdist, 7); // Pascha is a Sunday

function surroundingWeekends(p) {
  const w = weekdayOf(p);
  return [p - w - 1, p - 7 + mod(7 - w, 7), p + 7 - mod(w + 1, 7), p + 7 - w];
}

// ---- floating-feast table indices ------------------------------------------
const F = {
  FathersSix: 1001, FathersSeventh: 1002, DemetriusSaturday: 1003, SynaxisUnmercenaries: 1004,
  SatBeforeElevationMoved: 1005, SatBeforeElevation: 1006, SunBeforeElevation: 1007, SatAfterElevation: 1008,
  SunAfterElevation: 1009, SunForefathers: 1010, SatBeforeNativity: 1011, SunBeforeNativity: 1012,
  RoyalHoursNativityFriday: 1013, EveNativity: 1014, SatBeforeNativityEve: 1015, SunBeforeNativityEve: 1016,
  SatAfterNativityBeforeTheophany: 1017, SatAfterNativityFriday: 1018, SatAfterNativity: 1019,
  SunAfterNativityMonday: 1020, SunAfterNativity: 1021, SatBeforeTheophany: 1022, SatBeforeTheophanyJan: 1023,
  SunBeforeTheophany: 1024, RoyalHoursTheophanyFriday: 1025, TheophanyEve: 1026, SatBeforeTheophanyEve: 1027,
  SunBeforeTheophanyEve: 1028, SatAfterTheophany: 1029, SunAfterTheophany: 1030, NewMartyrsRussia: 1031,
  AnnunciationParemFriday: 1032, AnnunciationSat: 1033, AnnunciationSun: 1034, AnnunciationMon: 1035,
  AnnunciationParemEve: 1036, AnnunciationWeekday: 1037,
};

// ---- a liturgical year, from one Zacchaeus Sunday to the next -----------------
const yearCache = new Map();
function getYear(year) {
  if (yearCache.has(year)) return yearCache.get(year);
  const Y = { year, pascha: paschaJdn(year), nextPascha: paschaJdn(year + 1), previousPascha: paschaJdn(year - 1) };
  const dp = (m, d, y) => julianToJdn(y, m, d) - Y.pascha; // Old Calendar date -> distance from Pascha

  Y.theophany = dp(1, 6, year + 1);
  Y.annunciation = dp(3, 25, year);
  Y.nativityTheotokos = dp(9, 8, year);
  Y.elevation = dp(9, 14, year);
  Y.nativity = dp(12, 25, year);
  [Y.satBeforeElevation, Y.sunBeforeElevation, Y.satAfterElevation, Y.sunAfterElevation] = surroundingWeekends(Y.elevation);
  [Y.satBeforeTheophany, Y.sunBeforeTheophany, Y.satAfterTheophany, Y.sunAfterTheophany] = surroundingWeekends(Y.theophany);
  [Y.satBeforeNativity, Y.sunBeforeNativity, Y.satAfterNativity, Y.sunAfterNativity] = surroundingWeekends(Y.nativity);

  let p, w;
  p = dp(7, 16, year); w = weekdayOf(p);
  Y.fathersSix = w < THU ? p - w : p + 7 - w;
  p = dp(10, 11, year); w = weekdayOf(p);
  Y.fathersSeven = w > SUN ? p + 7 - w : p;
  p = dp(10, 26, year);
  Y.demetriusSaturday = p - weekdayOf(p) - 1;
  p = dp(11, 1, year);
  Y.synaxisUnmercenaries = p + 7 - weekdayOf(p);
  Y.forefathers = Y.nativity - 14 + mod(7 - weekdayOf(Y.nativity), 7);
  p = dp(1, 25, year + 1); w = weekdayOf(p);
  Y.newMartyrsRussia = w < THU ? p - w : p - w + 7;

  // The Lukan jump: Luke begins on the Monday after the Sunday after the Elevation.
  const eighteenthMonday = 49 + 1 + 7 * 17;
  Y.lukanJump = eighteenthMonday - (Y.sunAfterElevation + 1);
  Y.lukanJumpThreshold = Y.sunAfterElevation;
  Y.firstSunLuke = Y.sunAfterElevation + 7;
  Y.extraSundays = fdiv((Y.nextPascha - 12 * 7) - (Y.pascha + Y.sunAfterTheophany), 7);

  // Sunday Gospels left unread (displaced by the Nativity cycle, or jumped over),
  // kept for the Sundays between Theophany and the Triodion.
  Y.reserves = [];
  const firstLuke = 49 + 7 * 18, thirteenthLuke = firstLuke + 7 * 13;
  if (Y.extraSundays) {
    for (let q = Y.forefathers + Y.lukanJump + 7; q <= thirteenthLuke; q += 7) Y.reserves.push(q);
    const remainder = Y.extraSundays - Y.reserves.length;
    if (remainder) for (let q = firstLuke - remainder * 7; q < firstLuke - 6; q += 7) Y.reserves.push(q);
  }

  // Days on which the ordinary daily readings give way entirely.
  Y.noDaily = new Set([Y.sunBeforeTheophany, Y.sunAfterTheophany, Y.theophany - 5, Y.theophany - 1, Y.theophany,
    Y.forefathers, Y.sunBeforeNativity, Y.nativity - 1, Y.nativity, Y.nativity + 1, Y.sunAfterNativity]);
  if (Y.satAfterTheophany === Y.theophany + 1) Y.noDaily.add(Y.satAfterTheophany);
  if (weekdayOf(Y.annunciation) === SAT) Y.noDaily.add(Y.annunciation);

  // Lesser feasts on Lenten weekdays have their Vespers readings moved to the eve.
  Y.paremias = new Map();
  for (const [m, d] of [[2, 24], [2, 27], [3, 9], [3, 31], [4, 7], [4, 23], [4, 25], [4, 30]]) {
    const q = dp(m, d, year);
    if (-44 < q && q < -7 && weekdayOf(q) > MON) { Y.paremias.set(q, false); Y.paremias.set(q - 1, true); }
  }

  // Floating feasts.
  const fl = new Map();
  const set = (k, v) => fl.set(k, v);
  set(Y.fathersSix, F.FathersSix); set(Y.fathersSeven, F.FathersSeventh); set(Y.demetriusSaturday, F.DemetriusSaturday);
  set(Y.synaxisUnmercenaries, F.SynaxisUnmercenaries); set(Y.sunBeforeElevation, F.SunBeforeElevation);
  set(Y.satAfterElevation, F.SatAfterElevation); set(Y.sunAfterElevation, F.SunAfterElevation);
  set(Y.forefathers, F.SunForefathers); set(Y.satAfterTheophany, F.SatAfterTheophany);
  set(Y.sunAfterTheophany, F.SunAfterTheophany); set(Y.newMartyrsRussia, F.NewMartyrsRussia);
  if (Y.satBeforeElevation === Y.nativityTheotokos) set(Y.elevation - 1, F.SatBeforeElevationMoved);
  else set(Y.satBeforeElevation, F.SatBeforeElevation);

  const eve = Y.nativity - 1;
  if (eve === Y.satBeforeNativity) {
    set(Y.nativity - 2, F.RoyalHoursNativityFriday); set(Y.sunBeforeNativity, F.SunBeforeNativity); set(eve, F.SatBeforeNativityEve);
  } else if (eve === Y.sunBeforeNativity) {
    set(Y.nativity - 3, F.RoyalHoursNativityFriday); set(Y.satBeforeNativity, F.SatBeforeNativity); set(eve, F.SunBeforeNativityEve);
  } else {
    set(eve, F.EveNativity); set(Y.satBeforeNativity, F.SatBeforeNativity); set(Y.sunBeforeNativity, F.SunBeforeNativity);
  }
  switch (weekdayOf(Y.nativity)) {
    case SUN:
      set(Y.satAfterNativity, F.SatAfterNativityBeforeTheophany); set(Y.nativity + 1, F.SunAfterNativityMonday);
      set(Y.sunBeforeTheophany, F.SunBeforeTheophany); set(Y.theophany - 1, F.TheophanyEve); break;
    case MON:
      set(Y.satAfterNativity, F.SatAfterNativityBeforeTheophany); set(Y.sunAfterNativity, F.SunAfterNativity);
      set(Y.theophany - 5, F.SatBeforeTheophanyJan); set(Y.theophany - 1, F.TheophanyEve); break;
    case TUE:
      set(Y.satAfterNativity, F.SatAfterNativity); set(Y.sunAfterNativity, F.SunAfterNativity);
      set(Y.satBeforeTheophany, F.SatBeforeTheophanyEve); set(Y.theophany - 5, F.SatBeforeTheophanyJan);
      set(Y.theophany - 2, F.RoyalHoursTheophanyFriday); break;
    case WED:
      set(Y.satAfterNativity, F.SatAfterNativity); set(Y.sunAfterNativity, F.SunAfterNativity);
      set(Y.satBeforeTheophany, F.SatBeforeTheophany); set(Y.sunBeforeTheophany, F.SunBeforeTheophanyEve);
      set(Y.theophany - 3, F.RoyalHoursTheophanyFriday); break;
    case THU: case FRI:
      set(Y.satAfterNativity, F.SatAfterNativity); set(Y.sunAfterNativity, F.SunAfterNativity);
      set(Y.satBeforeTheophany, F.SatBeforeTheophany); set(Y.sunBeforeTheophany, F.SunBeforeTheophany);
      set(Y.theophany - 1, F.TheophanyEve); break;
    case SAT:
      set(Y.nativity + 6, F.SatAfterNativityFriday); set(Y.sunAfterNativity, F.SunAfterNativity);
      set(Y.satBeforeTheophany, F.SatBeforeTheophany); set(Y.sunBeforeTheophany, F.SunBeforeTheophany);
      set(Y.theophany - 1, F.TheophanyEve); break;
  }
  switch (weekdayOf(Y.annunciation)) {
    case SAT: set(Y.annunciation - 1, F.AnnunciationParemFriday); set(Y.annunciation, F.AnnunciationSat); break;
    case SUN: set(Y.annunciation, F.AnnunciationSun); break;
    case MON: set(Y.annunciation, F.AnnunciationMon); break;
    default: set(Y.annunciation - 1, F.AnnunciationParemEve); set(Y.annunciation, F.AnnunciationWeekday);
  }
  Y.floats = fl;
  yearCache.set(year, Y);
  return Y;
}

// ---- one day ----------------------------------------------------------------
function locate(jdn) {
  const jul = jdnToJulian(jdn); // the Old Calendar date
  let pyear = jul.y;
  let pdist = jdn - paschaJdn(pyear);
  if (pdist < -77) { pyear -= 1; pdist = jdn - paschaJdn(pyear); }
  return { jdn, jul, pyear, pdist, Y: getYear(pyear), weekday: weekdayOf(pdist) };
}

// Where the ordinary (daily-cycle) Epistle and Gospel for a day sit in the fixed
// table of readings, before any feast suppresses or moves them.
function ordinary(L) {
  const { jdn, pdist, Y, weekday } = L;
  let rule = 'count';
  let epistlePdist, gospelPdist;

  // Sundays, and everything from the Triodion to Pentecost: the reference logic.
  if (pdist === 49 + 29 * 7) epistlePdist = Y.forefathers;
  else if (pdist >= 49 + 32 * 7) epistlePdist = jdn - Y.nextPascha;
  else epistlePdist = pdist;

  gospelPdist = (() => {
    if (pdist === Y.firstSunLuke + 10 * 7) return Y.forefathers + Y.lukanJump;
    if (weekday === SUN && pdist > Y.sunAfterTheophany && Y.extraSundays > 1) {
      const i = fdiv(pdist - Y.sunAfterTheophany, 7);
      if (i - 1 >= 0 && i - 1 < Y.reserves.length) return Y.reserves[i - 1];
    }
    if (pdist > Y.satBeforeTheophany) return jdn - Y.nextPascha;
    if (pdist > Y.lukanJumpThreshold) return pdist + Y.lukanJump;
    return pdist;
  })();

  // Russian Church practice for the weeks after Pentecost
  // (checked against the Moscow Patriarchate calendar; see README).
  const J = Y.lukanJump / 7;            // weeks; negative = Luke starts late ("otstupka")
  const nextRel = jdn - Y.nextPascha;    // distance from the coming Pascha (negative)
  const table = (week, dow) => 49 + 7 * (week - 1) + dow; // position in the fixed table

  // 1. Elevation "otstupka": when the 17 weeks of Matthew run out before the Sunday
  //    after the Elevation, the Gospels of week 11 (or 10 and 11) are read again.
  if (J < 0 && pdist >= 169 && pdist <= Y.lukanJumpThreshold) {
    gospelPdist = pdist - 7 * (6 - J);
    rule = 'elevation-gap';
  }

  if (weekday !== SUN && pdist >= 50) {
    const c = fdiv(pdist - 50, 7) + 1;       // week after Pentecost, by count
    const afterLukeStart = pdist > Y.lukanJumpThreshold;
    const gF = afterLukeStart ? c + J : c;   // week of the Gospel series reached going forward
    const lastWeek = nextRel >= -76 && nextRel <= -71; // the week before the Publican and Pharisee
    if (afterLukeStart && (gF > 33 || lastWeek)) {
      // 2. Theophany "otstupka": once the series is used up, the remaining weeks are
      //    counted back from the Triodion, so the last week before it is always the 33rd.
      const wB = 33 - fdiv(-71 - nextRel, 7);
      epistlePdist = gospelPdist = table(wB, weekday);
      rule = 'theophany-back';
    } else if (afterLukeStart) {
      gospelPdist = table(gF, weekday);
      // 3. In an "otstupka" year the Epistle is a week ahead of the Gospel; from the
      //    32nd week it steps back and is read with its own Gospel to the end.
      if (J < 0 && c >= 32) { epistlePdist = table(gF, weekday); rule = 'paired'; }
      else epistlePdist = table(Math.min(c, 33), weekday);
    }
  }
  return { epistlePdist, gospelPdist, rule };
}

// Great feasts and eves whose own service displaces the ordinary weekday readings.
// In Russian practice those readings are read on the day before (or, if the feast
// falls on a Monday, the day after).
const DISPLACING = new Set(['9-8', '9-14', '11-21', '12-24', '12-25', '1-1', '1-5', '1-6', '2-2', '8-6', '8-15']);
function displaces(L) {
  if (L.weekday === SUN || L.pdist < 50) return false;
  if (L.jdn - L.Y.nextPascha >= -70) return false; // the Triodion has begun
  const f = L.Y.floats.get(L.pdist);
  return DISPLACING.has(`${L.jul.m}-${L.jul.d}`) || f === F.RoyalHoursNativityFriday || f === F.RoyalHoursTheophanyFriday;
}
function movedTarget(L) { // the day that receives this day's ordinary readings, or null
  if (!displaces(L)) return null;
  const ok = (j) => { const X = locate(j); return X.weekday !== SUN && !displaces(X); };
  if (L.weekday === MON) return ok(L.jdn + 1) ? L.jdn + 1 : null;
  if (ok(L.jdn - 1)) return L.jdn - 1;
  if (ok(L.jdn - 2)) return L.jdn - 2;
  return null;
}

// `lect` is the parsed lect.json. y/m/d is the civil (Gregorian) date.
export function dayInfo(lect, y, m, d) {
  const L = locate(gregorianToJdn(y, m, d));
  const { jdn, jul, pyear, pdist, Y, weekday } = L;
  const fidx = Y.floats.get(pdist);
  const R = lect.readings, D = lect.days;

  // titles and rank
  const dayRows = [D['p' + pdist], fidx ? D['f' + fidx] : null, D[`d${jul.m}-${jul.d}`]].filter(Boolean);
  const titles = dayRows.map((r) => r[0]).filter(Boolean);
  const feasts = dayRows.map((r) => r[1]).filter(Boolean);
  const feastLevel = dayRows.length ? Math.max(...dayRows.map((r) => r[2])) : 0;

  const moved = displaces(L);
  const hasDaily = !Y.noDaily.has(pdist) && !moved;
  const noMemorial = [-36, -29, -22].includes(pdist) && jul.m === 3 && [9, 24, 25, 26].includes(jul.d);
  const O = ordinary(L);
  const epistlePdist = hasDaily ? O.epistlePdist : null;
  const gospelPdist = hasDaily ? O.gospelPdist : null;

  const out = [];
  const add = (rows, origin, filter, extra) => { for (const r of rows || []) if (!filter || filter(r)) out.push({ source: r[0], desc: r[1], display: r[2], segs: r[3], order: r[4], origin, ...(extra || {}) }); };
  const isEG = (r) => r[0] === 'Gospel' || r[0] === 'Epistle';

  add(R['p' + pdist], 'cycle', (r) => !isEG(r));
  if (gospelPdist !== null) add(R['p' + gospelPdist], 'cycle', (r) => r[0] === 'Gospel' && !(noMemorial && r[1] === 'Departed'));
  if (epistlePdist !== null) add(R['p' + epistlePdist], 'cycle', (r) => r[0] === 'Epistle' && !(noMemorial && r[1] === 'Departed'));
  if (fidx) add(R['f' + fidx], 'feast');

  // Ordinary readings moved here from a neighbouring feast day.
  for (const nj of [jdn + 1, jdn + 2, jdn - 1]) {
    const N = locate(nj);
    if (movedTarget(N) !== jdn) continue;
    const NO = ordinary(N);
    const tag = { movedFrom: N.weekday };
    add(R['p' + NO.epistlePdist], 'moved', (r) => r[0] === 'Epistle' && r[1] !== 'Departed', tag);
    add(R['p' + NO.gospelPdist], 'moved', (r) => r[0] === 'Gospel' && r[1] !== 'Departed', tag);
  }

  // Sunday Matins (Eothinon) Gospel: a cycle of eleven.
  const preceding = pdist >= 0 ? pdist : jdn - Y.previousPascha;
  let eothinon = null;
  if (weekday === SUN && !(-8 < pdist && pdist < 50) && feastLevel < 7) eothinon = mod(fdiv(preceding - 49, 7) - 1, 11) + 1;
  if (eothinon) add(R['p' + (700 + eothinon)], 'cycle');

  // Fixed feasts on the Old Calendar date.
  if (Y.paremias.get(pdist) === true) {
    const nx = jdnToJulian(jdn + 1);
    add(R[`d${nx.m}-${nx.d}`], 'feast', (r) => r[0] === 'Vespers');
  }
  const hasMatinsGospel = weekday !== SUN ? true : !((-8 < pdist && pdist < 50) || feastLevel < 7);
  const noParemias = Y.paremias.get(pdist) === false;
  const noLeavetaking = jul.m === 3 && jul.d === 26 && [MON, TUE, THU].includes(weekday);
  add(R[`d${jul.m}-${jul.d}`], 'feast', (r) => !(r[0] === 'Matins Gospel' && !hasMatinsGospel) && !(r[0] === 'Vespers' && noParemias) && !(noLeavetaking && r[1] === 'Theotokos'));

  out.sort((a, b) => a.order - b.order);

  // tone of the week
  let tone = 0;
  if (-9 < pdist && pdist < 0) tone = 0;
  else if (pdist >= 0 && pdist < 7) tone = [1, 2, 3, 4, 5, 6, 8][pdist];
  else tone = mod(fdiv(preceding, 7) - 1, 8) + 1;

  return {
    jdn, gregorian: { y, m, d }, julian: jul, pdist, pyear, weekday, titles, feasts, feastLevel, tone,
    epistlePdist, gospelPdist, lukanJump: Y.lukanJump, rule: O.rule, readings: out,
  };
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
