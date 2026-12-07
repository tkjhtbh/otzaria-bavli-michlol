#!/usr/bin/env node
/*
 * select.js — בוחר אילו ערכי מכלול ייכנסו לחבילה.
 *
 * 1. בונה מונחים מכל הכותרות וההפניות (lib/terms.js) + curated.tsv.
 * 2. מריץ את מנוע ההתאמה של התוסף על כל הש"ס וסופר הופעות לכל מונח.
 * 3. מסיר מונחים בלי הופעות, מילים ברשימת העצירה, ומילים בודדות שכיחות מדי
 *    (כנראה מילה רגילה ולא מושג). מריץ שוב כדי שהספירה תתאים למילון הסופי.
 * 4. כותב selected.json: הערכים שנבחרו והמונחים שלהם.
 *
 * שימוש:
 *   node build/select.js --titles work/titles.json --bavli work/bavli \
 *        --curated build/curated.tsv --stoplist build/stoplist.txt --out work/selected.json
 */
'use strict';

const fs = require('fs');
const path = require('path');
const M = require('../plugin/js/matcher.js');
const { buildTerms, parseCurated, parseStoplist } = require('./lib/terms.js');
const { readBavli, stripTags } = require('./lib/bavli.js');

function args() {
  const a = {
    maxSingleHits: 5000, // מילה בודדת שמופיעה יותר מזה בש"ס — כנראה מילה רגילה
    minArticleBytes: 400,
    maxPhraseHits: 6000,
    minHits: 1,
  };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    const v = argv[i + 1];
    i++;
    a[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = /^\d+$/.test(v) ? Number(v) : v;
  }
  return a;
}

function countHits(index, lines) {
  const m = new M.Matcher(index);
  const hits = new Uint32Array(index.terms.length);
  const art = new Uint32Array(index.articles.length);
  for (const line of lines) {
    for (const x of m.findInText(line)) {
      if (x.term >= 0) hits[x.term]++;
      art[x.id]++;
    }
  }
  return { hits, art };
}

function toIndex(terms) {
  const ids = new Map();
  const articles = [];
  const t = [];
  for (const term of terms) {
    if (!ids.has(term.title)) { ids.set(term.title, articles.length); articles.push([term.title, 0]); }
    t.push([term.phrase, ids.get(term.title), term.flags]);
  }
  return { articles, terms: t, blocked: toIndex.blocked || [] };
}

function main() {
  const a = args();
  const titles = JSON.parse(fs.readFileSync(a.titles, 'utf8'));
  const curated = a.curated ? parseCurated(fs.readFileSync(a.curated, 'utf8')) : [];
  const stop = a.stoplist ? parseStoplist(fs.readFileSync(a.stoplist, 'utf8')) : new Set();
  toIndex.blocked = [...(stop.forms || [])];

  console.log(`ערכים: ${titles.articles.length}, הפניות: ${Object.keys(titles.redirects || {}).length}`);
  const built = buildTerms(titles, { curated, minArticleBytes: a.minArticleBytes });
  console.log(`מונחים מועמדים: ${built.terms.length} (דו-משמעיים: ${built.skipped.ambiguous}, פירושונים: ${built.skipped.disambig}, לא רלוונטיים: ${built.skipped.irrelevant})`);
  if (built.curatedMisses.length) {
    console.log(`מונחים ידניים בלי ערך מתאים (${built.curatedMisses.length}): ${built.curatedMisses.join(', ')}`);
  }

  const lines = [];
  for (const book of readBavli(a.bavli)) {
    for (const l of book.lines) lines.push(stripTags(l));
  }
  console.log(`שורות ש"ס: ${lines.length}`);

  // גם צורת השלד (בלי ו/י פנימיות) של מילת עצירה חסומה: אחרת "דבור" היה מקושר ל"דברי" דרך השלד.
  const stopSkel = new Set([...stop].filter((p) => !p.includes(' ')).map(M.skeleton));
  let terms = built.terms.filter((t) => t.source === 'curated' ||
    (!stop.has(t.phrase) && (t.phrase.includes(' ') || !stopSkel.has(M.skeleton(t.phrase)))));
  // שני סבבים: הסרת מונח שכיח יכולה לשנות התאמות של אחרים.
  for (let round = 1; round <= 2; round++) {
    const index = toIndex(terms);
    const { hits } = countHits(index, lines);
    const next = [];
    let dropped = { zero: 0, frequent: 0 };
    for (let i = 0; i < terms.length; i++) {
      const t = terms[i];
      const h = hits[i];
      const single = !t.phrase.includes(' ');
      if (h < a.minHits) { dropped.zero++; continue; }
      if (t.source !== 'curated') {
        if (single && h > a.maxSingleHits) { dropped.frequent++; continue; }
        if (!single && h > a.maxPhraseHits) { dropped.frequent++; continue; }
      }
      next.push(Object.assign({}, t, { hits: h }));
    }
    console.log(`סבב ${round}: נשארו ${next.length} מונחים (בלי הופעות: ${dropped.zero}, שכיחים מדי: ${dropped.frequent})`);
    terms = next;
  }
  // ספירה סופית על המילון הסופי.
  const index = toIndex(terms);
  const { hits, art } = countHits(index, lines);
  terms = terms.map((t, i) => Object.assign({}, t, { hits: hits[i] })).filter((t) => t.hits > 0);

  const articleHits = {};
  index.articles.forEach(([title], i) => { if (art[i]) articleHits[title] = art[i]; });
  const selectedTitles = Object.keys(articleHits).sort((x, y) => articleHits[y] - articleHits[x]);
  console.log(`ערכים שנבחרו: ${selectedTitles.length}`);

  const sorted = [...terms].sort((x, y) => y.hits - x.hits);
  console.log('המונחים השכיחים ביותר:');
  for (const t of sorted.slice(0, 40)) console.log(`  ${t.hits}\t${t.phrase}\t→ ${t.title}`);
  if (a.report) {
    // לסקירה ביומן ה-CI: מילים בודדות שכיחות (שם נמצאות רוב הטעויות).
    console.log('--- מילים בודדות שכיחות (לסקירה) ---');
    for (const t of sorted.filter((x) => !x.phrase.includes(' ')).slice(0, Number(a.report))) {
      console.log(`  ${t.hits}\t${t.phrase}\t→ ${t.title}\t[${t.source}]`);
    }
    console.log('--- סוף הרשימה ---');
  }

  fs.mkdirSync(path.dirname(a.out), { recursive: true });
  // דו"ח לסקירה ידנית: כל המונחים לפי שכיחות (כדי לכוונן את stoplist/curated).
  const report = [...terms].sort((x, y) => y.hits - x.hits)
    .map((t) => [t.hits, t.phrase, t.title, t.source, t.flags].join('\t'));
  fs.writeFileSync(path.join(path.dirname(a.out), 'terms-report.tsv'), 'hits\tphrase\ttitle\tsource\tflags\n' + report.join('\n') + '\n');
  fs.writeFileSync(
    a.out,
    JSON.stringify({
      generated: new Date().toISOString(),
      articles: selectedTitles.map((t) => ({ t, hits: articleHits[t] })),
      terms: terms.map((t) => [t.phrase, t.title, t.flags, t.hits, t.source]),
      blocked: toIndex.blocked,
    })
  );
}

if (require.main === module) main();
module.exports = { countHits, toIndex };
