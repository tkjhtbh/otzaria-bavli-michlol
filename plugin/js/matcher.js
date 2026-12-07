/*
 * matcher.js — מנוע ההתאמה בין טקסט הגמרא לערכי המכלול.
 *
 * הקובץ משותף לשלושה צרכנים, ולכן הוא UMD בלי תלויות:
 *   1. התוסף (WebView) — window.MichlolMatcher
 *   2. סקריפטי הבנייה (Node) — סופרים בו את ההופעות בש"ס, כדי שהסינון בבנייה
 *      יתנהג בדיוק כמו ההתאמה בזמן ריצה.
 *   3. הבדיקות (node --test).
 *
 * עקרון: דיוק לפני כמות. מילה מקושרת רק אם צורתה (אחרי הסרת ניקוד, תחיליות
 * וסיומות מוכרות) זהה למונח שבמילון. צירוף ארוך גובר על קצר.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MichlolMatcher = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- נרמול

  const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

  /** תו שהוא חלק ממילה עברית (אות, ניקוד, טעם, גרש/גרשיים, מחבר סמוי). */
  function isWordChar(ch) {
    const c = ch.charCodeAt(0);
    return (
      (c >= 0x05d0 && c <= 0x05ea) || // אותיות
      (c >= 0x0591 && c <= 0x05bd) || // טעמים וניקוד
      c === 0x05bf || c === 0x05c1 || c === 0x05c2 || c === 0x05c4 ||
      c === 0x05c5 || c === 0x05c7 ||
      c === 0x05f3 || c === 0x05f4 || // ׳ ״
      c === 0x0027 || c === 0x0022 || // ' "
      c === 0x2060 || c === 0x200c || c === 0x200d || c === 0x034f
    );
  }

  function isLetter(ch) {
    const c = ch.charCodeAt(0);
    return c >= 0x05d0 && c <= 0x05ea;
  }

  function isQuote(ch) {
    return ch === '׳' || ch === '״' || ch === "'" || ch === '"';
  }

  /**
   * צורה קנונית של מילה: אותיות בלבד, בלי ניקוד/טעמים/גרשיים,
   * ואותיות סופיות מומרות לרגילות (כדי שכללי הסיומות יהיו פשוטים).
   */
  function normalizeWord(word) {
    let out = '';
    for (const ch of word) {
      if (isLetter(ch)) out += FINALS[ch] || ch;
    }
    return out;
  }

  /** צירוף (כמה מילים) לצורה קנונית: מילים קנוניות מופרדות ברווח יחיד. */
  function normalizePhrase(text) {
    return tokenize(text)
      .map((t) => t.key)
      .filter(Boolean)
      .join(' ');
  }

  /** שלד: בלי ו/י אחרי האות הראשונה, כדי לגשר בין כתיב מלא לחסר. */
  function skeleton(key) {
    if (key.length < 2) return key;
    let out = key[0];
    for (let i = 1; i < key.length; i++) {
      const ch = key[i];
      if (ch === 'ו' || ch === 'י') continue;
      out += ch;
    }
    return out;
  }

  /**
   * פירוק טקסט למילים, עם מיקום בטקסט המקורי.
   * כל מילה: { start, end, key, abbr, breakBefore }
   *   abbr — מילה עם גרשיים באמצע (ראשי תיבות), למשל ר״ה.
   *   breakBefore — בין המילה הקודמת לזו יש סימן פיסוק "חזק" (נקודה, פסיק...),
   *                 וצירוף לא יחצה אותו.
   */
  function tokenize(text) {
    const tokens = [];
    const n = text.length;
    let i = 0;
    let pendingBreak = false;
    while (i < n) {
      const ch = text[i];
      if (!isWordChar(ch) || isQuote(ch)) {
        if (!isWordChar(ch) && !/[\s־\-–]/.test(ch)) {
          // מקף (U+05BE) ורווח אינם שוברים צירוף; פסיק/נקודה/סוגריים כן.
          pendingBreak = true;
        }
        i++;
        continue;
      }
      let j = i;
      while (j < n && isWordChar(text[j])) j++;
      // גרשיים בקצה המילה (ציטוט, או גרש של קיצור כמו גמ׳) אינם חלק מהקישור.
      let s = i;
      let e = j;
      while (e > s && isQuote(text[e - 1])) e--;
      while (s < e && isQuote(text[s])) s++;
      const raw = text.slice(s, e);
      const key = normalizeWord(raw);
      if (key) {
        let abbr = false;
        for (let k = 0; k < raw.length; k++) {
          if (isQuote(raw[k])) { abbr = true; break; }
        }
        // גרש בסוף מילה (גמ׳, וכו׳) הופך אותה לקיצור.
        if (j > e && (text[e] === '׳' || text[e] === "'")) abbr = true;
        tokens.push({ start: s, end: e, key, abbr, breakBefore: pendingBreak });
      }
      pendingBreak = false;
      i = j;
    }
    return tokens;
  }

  // ---------------------------------------------------------------- מורפולוגיה

  /** צירופי תחיליות מותרים (ו־ רק בראש, ב/כ/ל סוגרות את הרצף). */
  const PREFIXES = (function () {
    const set = new Set(['ו', 'ה', 'ב', 'כ', 'ל', 'מ', 'ש', 'ד']);
    const two = [];
    for (const b of 'הבכלמשד') two.push('ו' + b);
    for (const b of 'הבכלמ') two.push('ש' + b, 'ד' + b);
    two.push('מה', 'כש', 'לכש');
    for (const p of two) set.add(p);
    for (const p of two) {
      if (p[0] === 'ש' || p[0] === 'ד' || p[0] === 'מ' || p[0] === 'כ' || p[0] === 'ל') {
        set.add('ו' + p);
      }
    }
    // הארוכות קודם (לא חשוב לנכונות, רק לסדר יציב).
    return Array.from(set).sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  })();

  /**
   * כללי סיומות בצורה קנונית (בלי אותיות סופיות):
   * [סיומת, [תחליפים], אורך מינימלי של הבסיס שנשאר].
   */
  const SUFFIX_RULES = [
    // ריבוי נקבה עם כינוי: מצוותיו → מצוה
    ['ותיהמ', ['ה', 'ת', ''], 2], ['ותיהנ', ['ה', 'ת', ''], 2],
    ['ותיכמ', ['ה', 'ת', ''], 2], ['ותינו', ['ה', 'ת', ''], 2],
    ['ותיו', ['ה', 'ת', ''], 2], ['ותיה', ['ה', 'ת', ''], 2],
    ['ותמ', ['ה', 'ת', ''], 2], ['ותנ', ['ה', 'ת', ''], 2],
    // אותו דבר בכתיב חסר, כשה-ו שלפני הסיומת היא מהשורש: מצותיו → מצוה
    ['תיהמ', ['ה'], 3], ['תיהנ', ['ה'], 3], ['תיכמ', ['ה'], 3], ['תינו', ['ה'], 3],
    ['תיו', ['ה'], 3],
    // ריבוי זכר עם כינוי: תלמידיו → תלמיד
    ['יהמ', [''], 3], ['יהנ', [''], 3], ['יכמ', [''], 3], ['ינו', [''], 3], ['יו', [''], 3],
    // יחיד נקבה עם כינוי: תרומתן → תרומה, ברכתו → ברכה
    ['תכמ', ['ה', 'ת'], 2], ['תכנ', ['ה', 'ת'], 2], ['תנו', ['ה', 'ת'], 2],
    ['תו', ['ה', 'ת'], 2], ['תה', ['ה', 'ת'], 2], ['תמ', ['ה', 'ת'], 2],
    ['תנ', ['ה', 'ת'], 2], ['תי', ['ה', 'ת'], 2], ['תכ', ['ה', 'ת'], 2],
    // ארמית: ברכתא → ברכה
    ['תא', ['ה', 'ת'], 2],
    // ריבוי
    ['ימ', ['', 'ה'], 2], ['ינ', ['', 'ה'], 2],
    ['ות', ['ה', 'ת', ''], 2],
    // סמיכות
    ['ת', ['ה'], 2],
    // סמיכות רבים ("כהני"); צורות שגויות ("מילי", "הכרתי") נחסמות ב-stoplist (=צורה).
    ['י', [''], 3],
  ];

  /**
   * צורות כתיב חסר של מילה: בלי ו פנימיות, בלי י פנימיות, ובלי הכפלות (וו/יי).
   * "אחיתופל"→"אחיתפל", "תפילה"→"תפלה", "מצווה"→"מצוה".
   */
  function spellingVariants(key) {
    const out = [];
    if (key.length < 4) return out;
    const head = key[0];
    const tail = key[key.length - 1];
    const mid = key.slice(1, -1);
    for (const v of [
      head + mid.replace(/ו/g, '') + tail,
      head + mid.replace(/י/g, '') + tail,
      head + mid.replace(/וו/g, 'ו').replace(/יי/g, 'י') + tail,
    ]) {
      if (v.length >= 3 && v !== key && !out.includes(v)) out.push(v);
    }
    return out;
  }

  /** צורות-בסיס אפשריות למילה לפי כללי הסיומות. */
  function suffixVariants(key) {
    const out = [];
    if (key.length < 4) return out;
    for (const [suf, reps, minBase] of SUFFIX_RULES) {
      if (!key.endsWith(suf)) continue;
      if (suf === 'ת' && key.endsWith('ות')) continue; // "שעות" אינה סמיכות של "שעוה"
      const base = key.slice(0, key.length - suf.length);
      if (base.length < minBase) continue;
      for (const r of reps) {
        const v = base + r;
        if (v.length >= 2 && v !== key && !out.includes(v)) out.push(v);
      }
    }
    return out;
  }

  /**
   * כל הצורות שמילה יכולה להיות, עם "מחיר" (עדיפות: נמוך = טוב).
   * 0 — כפי שהיא; 1 — בלי תחילית; 2 — בלי סיומת; 3 — שתיהן.
   */
  function candidateForms(key) {
    const forms = [{ key, cost: 0, prefix: '', suffixed: false }];
    for (const p of PREFIXES) {
      if (key.length - p.length >= 2 && key.startsWith(p)) {
        forms.push({ key: key.slice(p.length), cost: 1, prefix: p, suffixed: false });
      }
    }
    const n = forms.length;
    for (let i = 0; i < n; i++) {
      const f = forms[i];
      for (const v of suffixVariants(f.key)) {
        forms.push({ key: v, cost: f.cost + 2, prefix: f.prefix, suffixed: true });
      }
    }
    return forms;
  }

  // ---------------------------------------------------------------- מילון

  /**
   * מילים שאחריהן בא שם של חכם ("רב יוסף", "רבי מאיר"). מונח חד-מילתי שבא
   * אחריהן אינו מקושר לבדו, כדי ש"יוסף" שב"רב יוסף" לא יקושר ליוסף המקראי.
   * הצירוף המלא ("רב יוסף") עדיין מקושר אם הוא במילון.
   */
  const NAME_CONTEXT = new Set(
    ['רב', 'רבי', 'רבן', 'מר', 'בר', 'בן', 'ברבי', 'אבא', 'רבה', 'רבא', 'רבנא'].map(normalizeWord)
      .flatMap((w) => [w, 'ו' + w, 'ד' + w, 'ל' + w, 'כ' + w, 'מ' + w, 'וד' + w])
  );

  const NAME_TITLES = new Set(['רב', 'רבי', 'רבן', 'מר', 'רבה', 'אבא', 'בר', 'בן'].map(normalizeWord));

  const FLAG_ABBR = 1; // המונח הוא ראשי תיבות (מתאים רק למילה עם גרשיים)
  const FLAG_EXACT = 2; // מונח ידני: בלי הטיות סיומת (תחיליות מותרות)

  /**
   * index: { articles: [[title, shard, ...], ...], terms: [[phrase, articleId, flags], ...] }
   * phrase — בצורה קנונית (normalizePhrase), מילים מופרדות ברווח.
   */
  function Matcher(index, options) {
    this.options = Object.assign({ minSingleLength: 3, useSkeleton: true, skeletonSingle: false }, options || {});
    this.articles = index.articles || [];
    this.byFirst = new Map();
    this.skel = new Map(); // שלד של מונח חד-מילתי → id, או -1 אם דו-משמעי
    // צורות שלא יקושרו כמילה בודדת ("מילי" אינה "מיל"), עם או בלי תחילית.
    this.blocked = new Set(index.blocked || []);
    this.termCount = 0;
    const terms = index.terms || [];
    for (let t = 0; t < terms.length; t++) {
      const [phrase, id, flags] = terms[t];
      const words = String(phrase).split(' ').filter(Boolean);
      if (!words.length) continue;
      const entry = { w: words, id, f: flags | 0, t };
      // שם חכם ("רבי אלעזר", "רב הונא"): המילים חייבות להתאים בדיוק — אחרת "רבי אלעזר"
      // נתפס כ"רבי אליעזר" (שלד זהה) ו"רבי יונתן" כ"רבי יונה" (סיומת).
      if (words.length > 1 && NAME_TITLES.has(words[0])) entry.name = true;
      let list = this.byFirst.get(words[0]);
      if (!list) this.byFirst.set(words[0], (list = []));
      list.push(entry);
      this.termCount++;
      if (words.length === 1 && !(entry.f & (FLAG_ABBR | FLAG_EXACT)) && words[0].length >= 3) {
        const sk = skeleton(words[0]);
        if (sk.length >= 3) {
          const prev = this.skel.get(sk);
          if (prev === undefined) this.skel.set(sk, id);
          else if (prev !== id) this.skel.set(sk, -1);
        }
      }
    }
    for (const list of this.byFirst.values()) list.sort((a, b) => b.w.length - a.w.length);
  }

  /** האם המילה token מתאימה למילה w של צירוף (לא המילה הראשונה). */
  Matcher.prototype._wordMatches = function (token, w, isLast, entry) {
    if (token.key === w) return true;
    if (entry.name) return false;
    if (this.options.useSkeleton && w.length >= 3 && skeleton(token.key) === skeleton(w)) return true;
    if (isLast && !(entry.f & FLAG_EXACT)) {
      const vs = suffixVariants(token.key);
      for (let i = 0; i < vs.length; i++) if (vs[i] === w) return true;
    }
    return false;
  };

  /**
   * מציאת כל ההתאמות בטקסט.
   * מחזיר [{ start, end, id, term, cost, words }], ממוין ולא חופף.
   */
  Matcher.prototype.findInText = function (text, tokens) {
    tokens = tokens || tokenize(text);
    const out = [];
    const n = tokens.length;
    const minSingle = this.options.minSingleLength;
    let i = 0;
    while (i < n) {
      const tok = tokens[i];
      let best = null;
      const forms = candidateForms(tok.key);
      const blockedTok = this.blocked.size > 0 && forms.some((f) => !f.suffixed && this.blocked.has(f.key));
      for (let fi = 0; fi < forms.length; fi++) {
        const form = forms[fi];
        const list = this.byFirst.get(form.key);
        if (!list) continue;
        for (let li = 0; li < list.length; li++) {
          const e = list[li];
          const L = e.w.length;
          if (best && (L < best.len || (L === best.len && form.cost >= best.cost))) break;
          if (i + L > n) continue;
          const isAbbr = (e.f & FLAG_ABBR) !== 0;
          if (isAbbr !== tok.abbr) continue;
          if ((e.f & FLAG_EXACT) && form.suffixed) continue;
          if (L === 1) {
            if (blockedTok) continue;
            const minLen = e.f & FLAG_EXACT || isAbbr ? 2 : minSingle;
            if (form.key.length < minLen) continue;
          }
          let ok = true;
          for (let j = 1; j < L; j++) {
            const tj = tokens[i + j];
            if (tj.breakBefore || (tj.abbr && !isAbbr)) { ok = false; break; }
            if (!this._wordMatches(tj, e.w[j], j === L - 1, e)) { ok = false; break; }
          }
          if (!ok) continue;
          best = { len: L, cost: form.cost, e };
          break; // הרשימה ממוינת מהארוך לקצר
        }
      }
      // כתיב מלא/חסר דרך השלד למילה בודדת — כבוי כברירת מחדל: בטקסט אמיתי הוא יוצר
      // התאמות שגויות רבות ("קשיא"→"קישוא", "הלילה"→"הילולה"). במקומו, הבנייה מוסיפה
      // צורות כתיב חסר מפורשות לכל מונח (spellingVariants), והן עוברות את סינוני הבנייה.
      if (!best && this.options.skeletonSingle && !tok.abbr && !blockedTok) {
        for (let fi = 0; fi < forms.length; fi++) {
          const form = forms[fi];
          if (form.key.length < 3) continue;
          const sk = skeleton(form.key);
          if (sk === form.key || sk.length < 3) continue;
          const id = this.skel.get(sk);
          if (id === undefined || id < 0) continue;
          best = { len: 1, cost: form.cost + 3, e: { w: [form.key], id, f: 0, t: -1 } };
          break;
        }
      }
      if (best && best.len === 1 && !(best.e.f & FLAG_EXACT) && i > 0 &&
          !tok.breakBefore && NAME_CONTEXT.has(tokens[i - 1].key)) {
        best = null;
      }
      if (best) {
        const last = tokens[i + best.len - 1];
        out.push({
          start: tok.start,
          end: last.end,
          id: best.e.id,
          term: best.e.t,
          cost: best.cost,
          words: best.len,
        });
        i += best.len;
      } else {
        i++;
      }
    }
    return out;
  };

  /** כותרת הערך לפי מזהה. */
  Matcher.prototype.title = function (id) {
    const a = this.articles[id];
    return a ? a[0] : '';
  };

  return {
    normalizeWord,
    normalizePhrase,
    skeleton,
    tokenize,
    suffixVariants,
    spellingVariants,
    candidateForms,
    PREFIXES,
    FLAG_ABBR,
    FLAG_EXACT,
    NAME_CONTEXT,
    Matcher,
  };
});
