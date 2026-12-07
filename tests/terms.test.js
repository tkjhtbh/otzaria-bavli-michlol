'use strict';
// בדיקות בניית המונחים מכותרות המכלול (build/lib/terms.js)

const test = require('node:test');
const assert = require('node:assert');
const T = require('../build/lib/terms.js');

const art = (t, len = 5000, dis = false) => ({ t, len, dis });

function termMap(r) {
  return Object.fromEntries(r.terms.map((x) => [x.phrase, x.title]));
}

test('פיצול כותרת עם סוגריים', () => {
  assert.deepStrictEqual(T.splitTitle('כהן (יהדות)'), { base: 'כהן', qualifier: 'יהדות' });
  assert.deepStrictEqual(T.splitTitle('קריאת_שמע'), { base: 'קריאת שמע', qualifier: '' });
});

test('כותרת רגילה, הפניה ופירושונים', () => {
  const r = T.buildTerms({
    articles: [
      art('כהן'), art('שמואל', 500, true), art('שמואל (אמורא)'), art('שמואל (נביא)'),
      art('רב', 500, true), art('רב (אמורא)'), art('כדי (אמורא)'), art('מעשה (סרט)'), art('קצר', 100), art('רשימת אמוראים'), art('1948'),
    ],
    redirects: { 'כוהן': 'כהן', 'אבא אריכא': 'רב (אמורא)', 'הפניה שבורה': 'לא קיים' },
  });
  const m = termMap(r);
  assert.strictEqual(m['כהנ'], 'כהן');
  assert.strictEqual(m['כוהנ'], 'כהן');
  // שמואל: יש דף פירושונים → נבחר הערך עם תיאור מועדף (אמורא)
  assert.strictEqual(m['שמואל'], 'שמואל (אמורא)');
  assert.strictEqual(m['רב'], 'רב (אמורא)');
  assert.strictEqual(m['אבא אריכא'], 'רב (אמורא)');
  assert.ok(!('מעשה' in m), 'תיאור חסום (סרט)');
  assert.ok(!('כדי' in m), 'תיאור מועדף בלי דו-משמעות ידועה');
  assert.ok(!('קצר' in m), 'ערך קצר מדי');
  assert.ok(!('רשימת אמוראימ' in m), 'דף רשימה');
  assert.ok(!('הפניה שבורה' in m));
});

test('מונח דו-משמעי בלי העדפה — לא נכנס', () => {
  const r = T.buildTerms({ articles: [art('אור (אדם)'), art('אור (כפר אחר)')], redirects: {} });
  assert.ok(!('אור' in termMap(r)));
});

test('מונחים ידניים גוברים ונפתרים דרך הפניות', () => {
  const cur = T.parseCurated('# הערה\nערבין\tתפילת ערבית|ערבית\texact\nקורין את שמע\tקריאת שמע\nחסר\tאין כזה\n');
  assert.strictEqual(cur.length, 3);
  assert.strictEqual(cur[0].exact, true);
  const r = T.buildTerms(
    { articles: [art('תפילת ערבית'), art('קריאת שמע')], redirects: { 'ערבית': 'תפילת ערבית' } },
    { curated: cur }
  );
  const m = termMap(r);
  assert.strictEqual(m['ערבינ'], 'תפילת ערבית');
  assert.strictEqual(m['קורינ את שמע'], 'קריאת שמע');
  assert.deepStrictEqual(r.curatedMisses, ['חסר']);
  const t = r.terms.find((x) => x.phrase === 'ערבינ');
  assert.strictEqual(t.flags & 2, 2);
});

test('ראשי תיבות מסומנים', () => {
  const r = T.buildTerms({ articles: [art('ראש השנה')], redirects: { 'ר"ה': 'ראש השנה' } });
  const t = r.terms.find((x) => x.phrase === 'רה');
  assert.ok(t && t.flags & 1);
});

test('רשימת עצירה', () => {
  const s = T.parseStoplist('אמר # פועל\n\nבית\n=מִילֵי\n');
  assert.ok(s.has('אמר') && s.has('בית') && s.size === 2);
  assert.ok(s.forms.has('מילי'));
});

test('ערך לא רלוונטי (בלי מילות מפתח תורניות) אינו מקושר למילה בודדת', () => {
  const r = T.buildTerms({
    articles: [
      { t: 'והה, מלך מזרח אנגליה', len: 5000, rel: 0 }, { t: 'שאה', len: 5000, rel: 1 },
      { t: 'תרומה', len: 5000, rel: 6 }, { t: 'עמוד השחר', len: 5000, rel: 1 },
    ],
    redirects: { 'והא': 'והה, מלך מזרח אנגליה' },
  });
  const m = termMap(r);
  assert.ok(!('והא' in m) && !('שאה' in m));
  assert.strictEqual(m['תרומה'], 'תרומה');
  assert.strictEqual(m['עמוד השחר'], 'עמוד השחר'); // צירוף: סף נמוך יותר
});

test('הפניה ממילה בודדת רק כשהיא צורה של שם הערך', () => {
  const ok = [['כוהנ', 'כהן'], ['כהנימ', 'כהן'], ['טומאה', 'טומאה וטהרה'], ['עזרה', 'העזרה'], ['נדה', 'נידה']];
  const bad = [['ימה', 'אגם'], ['גברא', 'שיטת בריסק'], ['מסי', 'ליונל מסי'], ['למד', 'ל']];
  for (const [f, t] of ok) assert.ok(T.closeRedirect(f, t), `${f}→${t}`);
  for (const [f, t] of bad) assert.ok(!T.closeRedirect(f, t), `${f}→${t}`);
  const r = T.buildTerms({
    articles: [art('חול', 500, true), art('חול (אישיות מהתנ"ך)'), art('באת\''), art('תקנת 1804')],
    redirects: {},
  });
  const m = termMap(r);
  assert.ok(!('חול' in m) && !('באת' in m) && !('תקנת' in m));
});

test('צורות כתיב חסר נוספות כמונחים', () => {
  const r = T.buildTerms({ articles: [art('אחיתופל'), art('תפילה'), art('תפלה (אחר)')], redirects: {} }, { spelling: true });
  const m = termMap(r);
  assert.strictEqual(m['אחיתפל'], 'אחיתופל');
  assert.strictEqual(r.terms.find((x) => x.phrase === 'אחיתפל').source, 'spelling');
  assert.ok(!('תפלה' in m), 'צורה שהיא כבר כותרת אחרת');
});

test('צורות כתיב חסר כבויות כברירת מחדל', () => {
  const r = T.buildTerms({ articles: [art('אחיתופל')], redirects: {} });
  assert.ok(!('אחיתפל' in termMap(r)));
});
