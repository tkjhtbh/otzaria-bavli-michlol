'use strict';
// בדיקות מנוע ההתאמה: node --test tests/

const test = require('node:test');
const assert = require('node:assert');
const M = require('../plugin/js/matcher.js');

/** מילון קטן לבדיקות: [מונח, כותרת, דגלים] */
function makeMatcher(entries, options) {
  const ids = new Map();
  const articles = [];
  const terms = [];
  for (const [phrase, title, flags] of entries) {
    if (!ids.has(title)) { ids.set(title, articles.length); articles.push([title, 0]); }
    terms.push([M.normalizePhrase(phrase), ids.get(title), flags | 0]);
  }
  return new M.Matcher({ articles, terms }, options);
}

function links(m, text) {
  return m.findInText(text).map((x) => [text.slice(x.start, x.end), m.title(x.id)]);
}

const BASE = [
  ['קריאת שמע', 'קריאת שמע'],
  ['קורין את שמע', 'קריאת שמע', M.FLAG_EXACT],
  ['ערבין', 'תפילת ערבית', M.FLAG_EXACT],
  ['ערבית', 'תפילת ערבית'],
  ['כהן', 'כהן'],
  ['תרומה', 'תרומה'],
  ['רבי אליעזר', 'רבי אליעזר בן הורקנוס'],
  ['רבן גמליאל', 'רבן גמליאל דיבנה'],
  ['עמוד השחר', 'עלות השחר'],
  ['חצות', 'חצות הלילה', M.FLAG_EXACT],
  ['יוסף', 'יוסף'],
  ['רב יוסף', 'רב יוסף'],
  ['ברכה', 'ברכה'],
  ['מצוה', 'מצווה'],
  ['תלמיד', 'תלמיד'],
  ['ר"ה', 'ראש השנה', M.FLAG_ABBR],
  ['בית המקדש', 'בית המקדש'],
  ['בית', 'בית (מבנה)'],
];

test('נרמול: ניקוד, טעמים, אותיות סופיות וגרשיים', () => {
  assert.strictEqual(M.normalizeWord('בִּתְרוּמָתָן'), 'בתרומתנ');
  assert.strictEqual(M.normalizeWord('קוֹרִין'), 'קורינ');
  assert.strictEqual(M.normalizeWord('ר״ה'), 'רה');
  assert.strictEqual(M.normalizePhrase('קְרִיאַת  שְׁמַע'), 'קריאת שמע');
  assert.strictEqual(M.normalizePhrase('בֵּית־הַמִּקְדָּשׁ'), 'בית המקדש');
});

test('פירוק למילים: מיקומים, ראשי תיבות וסימני פיסוק', () => {
  const t = M.tokenize('״מֵאֵימָתַי״ קוֹרִין, ר״ה גמ׳');
  assert.deepStrictEqual(t.map((x) => x.key), ['מאימתי', 'קורינ', 'רה', 'גמ']);
  assert.strictEqual(t[0].start, 1); // בלי הגרשיים של הציטוט
  assert.strictEqual(t[2].abbr, true);
  assert.strictEqual(t[3].abbr, true); // גרש בסוף = קיצור
  assert.strictEqual(t[2].breakBefore, true); // אחרי פסיק
  assert.strictEqual(t[1].breakBefore, false);
});

test('ברכות ב. — ארבע הדוגמאות', () => {
  const m = makeMatcher(BASE);
  const text = 'מֵאֵימָתַי קוֹרִין אֶת שְׁמַע בָּעֲרָבִין? מִשָּׁעָה שֶׁהַכֹּהֲנִים נִכְנָסִים לֶאֱכוֹל בִּתְרוּמָתָן. עַד סוֹף הָאַשְׁמוּרָה הָרִאשׁוֹנָה. דִּבְרֵי רַבִּי אֱלִיעֶזֶר.';
  assert.deepStrictEqual(links(m, text), [
    ['קוֹרִין אֶת שְׁמַע', 'קריאת שמע'],
    ['בָּעֲרָבִין', 'תפילת ערבית'],
    ['שֶׁהַכֹּהֲנִים', 'כהן'],
    ['בִּתְרוּמָתָן', 'תרומה'],
    ['רַבִּי אֱלִיעֶזֶר', 'רבי אליעזר בן הורקנוס'],
  ]);
});

test('צירוף ארוך גובר על קצר', () => {
  const m = makeMatcher(BASE);
  assert.deepStrictEqual(links(m, 'בְּבֵית הַמִּקְדָּשׁ'), [['בְּבֵית הַמִּקְדָּשׁ', 'בית המקדש']]);
  assert.deepStrictEqual(links(m, 'אָמַר רַב יוֹסֵף'), [['רַב יוֹסֵף', 'רב יוסף']]);
});

test('שם אחרי "רב"/"רבי" אינו מקושר לבדו', () => {
  const m = makeMatcher(BASE.filter(([p]) => p !== 'רב יוסף'));
  assert.deepStrictEqual(links(m, 'אָמַר רַב יוֹסֵף'), []);
  assert.deepStrictEqual(links(m, 'וַיִּקַּח יוֹסֵף'), [['יוֹסֵף', 'יוסף']]);
});

test('צירוף אינו חוצה סימן פיסוק', () => {
  const m = makeMatcher(BASE);
  assert.deepStrictEqual(links(m, 'עַמּוּד. הַשַּׁחַר'), []);
  assert.deepStrictEqual(links(m, 'עַמּוּד הַשַּׁחַר'), [['עַמּוּד הַשַּׁחַר', 'עלות השחר']]);
});

test('תחיליות וסיומות', () => {
  const m = makeMatcher(BASE);
  const cases = {
    'וְהַכֹּהֲנִים': 'כהן',
    'כֹּהֲנֵי': 'כהן',
    'לַכֹּהֵן': 'כהן',
    'תְּרוּמוֹת': 'תרומה',
    'וּבִתְרוּמַת': 'תרומה',
    'בִּרְכָתוֹ': 'ברכה',
    'בְּרָכוֹת': 'ברכה',
    'מִצְוֹתָיו': 'מצווה',
    'תַּלְמִידָיו': 'תלמיד',
    'תַּלְמִידִים': 'תלמיד',
    'וּכְשֶׁקּוֹרִין אֶת שְׁמַע': 'קריאת שמע',
  };
  for (const [word, title] of Object.entries(cases)) {
    const r = links(m, word);
    assert.strictEqual(r.length, 1, `לא קושר: ${word}`);
    assert.strictEqual(r[0][1], title, word);
    assert.strictEqual(r[0][0], word);
  }
});

test('מונח ידני (exact) אינו מקבל סיומות', () => {
  const m = makeMatcher(BASE);
  assert.deepStrictEqual(links(m, 'חֲצוֹתָיו'), []);
  assert.deepStrictEqual(links(m, 'וַחֲצוֹת'), [['וַחֲצוֹת', 'חצות הלילה']]);
});

test('כתיב מלא/חסר דרך שלד חד-משמעי (רק כשמופעל במפורש)', () => {
  assert.deepStrictEqual(links(makeMatcher(BASE), 'הַכּוֹהֵן'), []);
  const m = makeMatcher(BASE, { skeletonSingle: true });
  assert.deepStrictEqual(links(m, 'הַכּוֹהֵן'), [['הַכּוֹהֵן', 'כהן']]);
  assert.deepStrictEqual(links(m, 'מִצְווֹת'), [['מִצְווֹת', 'מצווה']]);
  // שלד דו-משמעי לא מקושר
  const m2 = makeMatcher([['שיר', 'שיר'], ['שר', 'שר (תפקיד)']], { skeletonSingle: true });
  assert.deepStrictEqual(links(m2, 'שִׁירוֹ'), []);
});

test('ראשי תיבות מתאימים רק למילה עם גרשיים', () => {
  const m = makeMatcher(BASE);
  assert.deepStrictEqual(links(m, 'בְּר״ה'), [['בְּר״ה', 'ראש השנה']]);
  assert.deepStrictEqual(links(m, 'רה'), []);
});

test('מילים קצרות וקטעי מילים אינם מקושרים', () => {
  const m = makeMatcher([['בת', 'בת'], ['כהן', 'כהן']]);
  assert.deepStrictEqual(links(m, 'בַּת'), []); // פחות משלוש אותיות
  assert.deepStrictEqual(links(m, 'שֶׁבֶת'), []); // ש+בת — הגזע קצר מדי
  assert.deepStrictEqual(links(m, 'כהנת'), []); // אין כלל שמוביל לכהן
});

test('צורה מדויקת עדיפה על הסרת תחילית', () => {
  const m = makeMatcher([['משה', 'משה רבנו'], ['שה', 'שה'], ['ברכה', 'ברכה'], ['רכה', 'רכה']]);
  assert.deepStrictEqual(links(m, 'מֹשֶׁה'), [['מֹשֶׁה', 'משה רבנו']]);
  assert.deepStrictEqual(links(m, 'בְּרָכָה'), [['בְּרָכָה', 'ברכה']]);
});

test('קידומות מותרות', () => {
  for (const p of ['ו', 'ה', 'ב', 'כ', 'ל', 'מ', 'ש', 'ד', 'וה', 'וב', 'שב', 'דה', 'כש', 'וכש', 'ושה', 'מה']) {
    assert.ok(M.PREFIXES.includes(p), p);
  }
  assert.ok(!M.PREFIXES.includes('הו'));
  assert.ok(!M.PREFIXES.includes('בו'));
});

test('צורות כתיב חסר', () => {
  assert.ok(M.spellingVariants('אחיתופל').includes('אחיתפל'));
  assert.ok(M.spellingVariants('תפילה').includes('תפלה'));
  assert.ok(M.spellingVariants('מצווה').includes('מצוה'));
  assert.deepStrictEqual(M.spellingVariants('כהנ'), []);
});

test('צורות חסומות אינן מקושרות כמילה בודדת', () => {
  const articles = [['מיל (הלכה)', 0]];
  const m = new M.Matcher({ articles, terms: [['מיל', 0, 0]], blocked: ['מילי'] });
  assert.strictEqual(m.findInText('הני מילי').length, 0);
  assert.strictEqual(m.findInText('ומילי').length, 0);
  assert.strictEqual(m.findInText('ארבעה מילין').length, 1);
});

test('שם חכם מתאים רק בדיוק', () => {
  const m = makeMatcher([['רבי אליעזר', 'רבי אליעזר בן הורקנוס'], ['רבי יונה', 'רבי יונה'], ['רבי מאיר', 'רבי מאיר']]);
  assert.deepStrictEqual(links(m, 'רַבִּי אֶלְעָזָר'), []);
  assert.deepStrictEqual(links(m, 'רַבִּי יוֹנָתָן'), []);
  assert.deepStrictEqual(links(m, 'דְּרַבִּי מֵאִיר'), [['דְּרַבִּי מֵאִיר', 'רבי מאיר']]);
});
