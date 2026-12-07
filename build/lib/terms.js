/*
 * terms.js — מכותרות המכלול ודפי ההפניה אל רשימת מונחים לקישור.
 *
 * קלט: titles.json שמייצר michlol_source.py:
 *   { articles: [{ t: title, len: bytes, dis: bool }], redirects: { from: to } }
 * פלט: רשימת מונחים { phrase (קנוני), title, flags, source } אחרי הכרעה בין
 * ערכים מתחרים (כותרות עם סוגריים, דפי פירושונים).
 */
'use strict';

const M = require('../../plugin/js/matcher.js');

/** תיאורים בסוגריים שמעידים שהערך שייך לעולם הגמרא — מועדפים בהכרעה. */
const PREFERRED_QUALIFIERS = [
  'אמורא', 'תנא', 'תלמוד', 'הלכה', 'יהדות', 'מסכת', 'קרבן', 'קורבן', 'מצווה', 'מצוה', 'משנה', 'גמרא', 'חז"ל', 'חז״ל',
  'מושג', 'מושג הלכתי', 'מונח', 'דין', 'עבודת המקדש', 'בית המקדש', 'מועד', 'חג',
];

/** תיאורים שמעידים שהערך אינו מה שהגמרא מתכוונת אליו — לא יוצרים מהם מונח. */
const BLOCKED_QUALIFIERS = [
  'פירושונים', 'סרט', 'ספר', 'עיתון', 'כתב עת', 'להקה', 'יישוב', 'מושב', 'קיבוץ',
  'שכונה', 'רחוב', 'אלבום', 'שיר', 'חברה', 'כדורגל', 'זמר', 'זמרת', 'סדרה',
  'סדרת טלוויזיה', 'תוכנית', 'אתר', 'מפלגה', 'ארגון', 'עמותה', 'מותג', 'תוכנה',
  'משחק', 'פיזיקה', 'מתמטיקה', 'כימיה', 'מחשוב', 'ביולוגיה', 'אסטרונומיה',
  'פוליטיקאי', 'שחקן', 'צייר', 'מלחין', 'סופר', 'משורר', 'עיר', 'כפר', 'נהר',
];

/** כותרות שאינן ערכי תוכן. */
function isContentTitle(title) {
  if (!title) return false;
  if (/^(רשימת|רשימה של|ציר הזמן|לוח |מכלול:|קטגוריה:|תבנית:|קובץ:)/.test(title)) return false;
  if (/^\d/.test(title)) return false; // שנים ותאריכים
  if (/[a-zA-Z]/.test(title)) return false;
  if (!/[א-ת]/.test(title)) return false;
  if (/[0-9!]/.test(title)) return false; // "תקנת 1804", "חזק!"
  if (!/\s/.test(title.replace(/\s*\(.*$/, '')) && /['׳]/.test(title)) return false; // "באת'", "ה'ן'"
  return true;
}

/** "כהן (יהדות)" → { base: 'כהן', qualifier: 'יהדות' } */
function splitTitle(title) {
  const t = String(title).replace(/_/g, ' ').trim();
  const m = t.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  if (m) return { base: m[1].trim(), qualifier: m[2].trim() };
  return { base: t, qualifier: '' };
}

function qualifierRank(q) {
  if (!q) return 0;
  if (BLOCKED_QUALIFIERS.some((b) => q === b || q.startsWith(b + ' ') || q.endsWith(' ' + b))) return -1;
  // דמויות מקראיות ("חול (אישיות מהתנ"ך)", "בכל (בת אברהם)"): בגמרא המילה כמעט תמיד מילה רגילה.
  if (/אישיות|דמות|מקרא|תנ["״]ך|^(בן|בת) /.test(q)) return 1;
  if (PREFERRED_QUALIFIERS.some((p) => q === p || q.includes(p))) return 2;
  return 1;
}

/**
 * הפניה ממילה בודדת מתקבלת רק כשהיא צורה של שם הערך עצמו ("כוהן"→"כהן", "כהנים"→"כהן",
 * "טומאה"→"טומאה וטהרה"), ולא הפניה רעיונית ("ימה"→"אגם", "גברא"→"שיטת בריסק").
 */
function closeRedirect(phrase, target) {
  const words = M.normalizePhrase(splitTitle(target).base).split(' ');
  if (words.length > 2) return false;
  const head = words[0];
  const heads = new Set([head, M.skeleton(head)]);
  if (head.startsWith('ה') && head.length > 3) {
    heads.add(head.slice(1));
    heads.add(M.skeleton(head.slice(1)));
  }
  return M.candidateForms(phrase).some((f) => heads.has(f.key) || heads.has(M.skeleton(f.key)));
}

/** מילה עם גרשיים באמצע = ראשי תיבות. */
function isAbbreviation(text) {
  return /[א-ת]["״'׳][א-ת]/.test(text);
}

/**
 * בניית רשימת המונחים.
 * opts.curated — [{ phrase, targets: [title...], exact: bool }]
 * מחזיר { terms: [{phrase, title, flags, source}], stats, skipped }
 */
function buildTerms(titles, opts) {
  opts = opts || {};
  const minArticleBytes = opts.minArticleBytes ?? 400;
  const minRelSingle = opts.minRelSingle ?? 2;
  const minRelPhrase = opts.minRelPhrase ?? 1;
  const articles = new Map(); // title → {len, dis, rel}
  for (const a of titles.articles || []) {
    articles.set(a.t, { len: a.len || 0, dis: !!a.dis, rel: a.rel });
  }
  /** האם הערך עוסק בעולם התורה מספיק כדי לקשר אליו (כשהמידע קיים — מקור ZIM). */
  const relevantFor = (title, phrase) => {
    const a = articles.get(title);
    if (!a || a.rel === undefined || a.rel === null) return true;
    return a.rel >= (phrase.includes(' ') ? minRelPhrase : minRelSingle);
  };
  const redirects = titles.redirects || {};
  const resolve = (title) => {
    let t = String(title).split('#')[0].replace(/_/g, ' ').trim();
    for (let i = 0; i < 5 && redirects[t] !== undefined; i++) {
      t = String(redirects[t]).split('#')[0].replace(/_/g, ' ').trim();
    }
    return articles.has(t) ? t : null;
  };
  const usable = (t) => {
    const a = articles.get(t);
    return !!a && !a.dis && a.len >= minArticleBytes && isContentTitle(t);
  };

  // phrase → [{ title, rank, source, abbr }]
  const cands = new Map();
  const add = (surface, target, source, rankBase) => {
    const { base, qualifier } = splitTitle(surface);
    const rank = qualifierRank(qualifier);
    if (rank < 0) return;
    const phrase = M.normalizePhrase(base);
    if (!phrase) return;
    const words = phrase.split(' ');
    if (words.length > 6) return;
    if (words.length === 1 && phrase.length < 2) return;
    let list = cands.get(phrase);
    if (!list) cands.set(phrase, (list = []));
    list.push({ title: target, rank: rank + (rankBase || 0), source, qualified: !!qualifier, abbr: isAbbreviation(base) });
  };

  for (const [t, a] of articles) {
    if (!isContentTitle(splitTitle(t).base)) continue;
    if (a.dis) {
      // דף פירושונים: מסמן שהמונח עצמו דו-משמעי.
      const phrase = M.normalizePhrase(splitTitle(t).base);
      if (phrase) {
        let list = cands.get(phrase);
        if (!list) cands.set(phrase, (list = []));
        list.push({ title: null, rank: 0, source: 'disambig', qualified: false, abbr: false });
      }
      continue;
    }
    if (!usable(t)) continue;
    add(t, t, 'title', 0);
  }
  for (const from of Object.keys(redirects)) {
    if (!isContentTitle(splitTitle(from).base)) continue;
    const target = resolve(from);
    if (!target || !usable(target)) continue;
    if (qualifierRank(splitTitle(target).qualifier) < 0) continue; // "השלח"→"השילוח (כתב עת)"
    const fromPhrase = M.normalizePhrase(splitTitle(from).base);
    if (fromPhrase && !fromPhrase.includes(' ') && !isAbbreviation(from) && !closeRedirect(fromPhrase, target)) continue;
    add(from, target, 'redirect', 0);
  }

  const terms = [];
  const skipped = { ambiguous: 0, disambig: 0, irrelevant: 0 };
  for (const [phrase, list] of cands) {
    const titlesSet = new Set(list.filter((c) => c.title).map((c) => c.title));
    if (!titlesSet.size) continue;
    let chosen = null;
    const hasDisambig = list.some((c) => c.source === 'disambig');
    // 1) כותרת בלי סוגריים (או הפניה בלי סוגריים) — אם יש יעד יחיד כזה.
    const plain = new Set(list.filter((c) => c.title && !c.qualified).map((c) => c.title));
    if (!hasDisambig && plain.size === 1) chosen = [...plain][0];
    // 2) אחרת: יעד יחיד עם תיאור מועדף (אמורא, הלכה...) — רק כשהמילה עצמה ידועה כדו-משמעית
    //    (יש לה דף פירושונים או כמה ערכים), אחרת "כדי (אמורא)" היה מקושר לכל "כדי".
    if (!chosen && (hasDisambig || plain.size > 1)) {
      const pref = new Set(list.filter((c) => c.title && c.rank >= 2).map((c) => c.title));
      if (pref.size === 1) chosen = [...pref][0];
    }
    // (כותרת עם תיאור נייטרלי — "אור (אדם)" — אינה יוצרת מונח: עצם קיום הסוגריים
    // מעיד שהמילה דו-משמעית, ו"אור" בגמרא כמעט אף פעם אינו האדם הזה.)
    if (!chosen) {
      if (hasDisambig) skipped.disambig++;
      else skipped.ambiguous++;
      continue;
    }
    if (!relevantFor(chosen, phrase)) { skipped.irrelevant++; continue; }
    const c = list.find((x) => x.title === chosen);
    terms.push({
      phrase,
      title: chosen,
      flags: c.abbr ? M.FLAG_ABBR : 0,
      source: c.source,
    });
  }

  // מונחים ידניים גוברים על האוטומטיים.
  const curatedMisses = [];
  if (opts.curated) {
    const byPhrase = new Map(terms.map((t, i) => [t.phrase, i]));
    for (const cur of opts.curated) {
      const phrase = M.normalizePhrase(cur.phrase);
      let target = null;
      for (const tt of cur.targets) {
        const r = resolve(tt);
        if (r && articles.has(r) && !articles.get(r).dis) { target = r; break; }
      }
      if (!phrase) continue;
      if (!target) { curatedMisses.push(cur.phrase); continue; }
      const entry = {
        phrase,
        title: target,
        flags: (cur.exact ? M.FLAG_EXACT : 0) | (isAbbreviation(cur.phrase) ? M.FLAG_ABBR : 0),
        source: 'curated',
      };
      if (byPhrase.has(phrase)) terms[byPhrase.get(phrase)] = entry;
      else { byPhrase.set(phrase, terms.length); terms.push(entry); }
    }
  }

  // כתיב חסר (ניסיוני): לכל מונח של מילה אחת מוסיפים את צורותיו בלי ו/י פנימיות ("אחיתופל"→"אחיתפל"),
  // אלא אם הצורה עצמה היא כבר כותרת/הפניה/פירושונים (אז היא מילה אחרת). צורה שמתאימה
  // לשני ערכים שונים נזרקת. הצורות עוברות אחר כך את סינוני השכיחות ורשימת העצירה.
  // כבוי כברירת מחדל: בבדיקה על ברכות ב.-ה. יצר יותר שגיאות מתועלת ("שונה"→"וינה",
  // "אמרתי"→"אימרתי"). כתיב חסר מכוסה בהפניות של המכלול וב-curated.tsv.
  if (opts.spelling === true) {
    const have = new Set(terms.map((t) => t.phrase));
    const variants = new Map();
    for (const t of terms) {
      if (t.phrase.includes(' ') || (t.flags & M.FLAG_ABBR)) continue;
      for (const v of M.spellingVariants(t.phrase)) {
        if (have.has(v) || cands.has(v)) continue;
        const prev = variants.get(v);
        if (prev === undefined) variants.set(v, { phrase: v, title: t.title, flags: t.flags & M.FLAG_EXACT, source: 'spelling' });
        else if (prev && prev.title !== t.title) variants.set(v, null);
      }
    }
    for (const v of variants.values()) if (v) terms.push(v);
  }

  return { terms, skipped, curatedMisses, resolve };
}

/** קריאת curated.tsv: מונח<TAB>יעד|יעד חלופי<TAB>exact|inflect */
function parseCurated(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const [phrase, targets, mode] = line.split('\t').map((s) => (s || '').trim());
    if (!phrase || !targets) continue;
    out.push({ phrase, targets: targets.split('|').map((s) => s.trim()).filter(Boolean), exact: mode !== 'inflect' });
  }
  return out;
}

/** רשימת עצירה: מילה בכל שורה (# להערות). */
function parseStoplist(text) {
  const set = new Set();
  set.forms = new Set();
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    if (line.startsWith('=')) {
      // =צורה: צורה בטקסט שלא תקושר כמילה בודדת לשום ערך (נשמרת בחבילה).
      const f = M.normalizeWord(line.slice(1).trim());
      if (f) set.forms.add(f);
      continue;
    }
    const p = M.normalizePhrase(line);
    if (p) set.add(p);
  }
  return set;
}

module.exports = {
  closeRedirect,
  buildTerms,
  parseCurated,
  parseStoplist,
  splitTitle,
  qualifierRank,
  isContentTitle,
  isAbbreviation,
};
