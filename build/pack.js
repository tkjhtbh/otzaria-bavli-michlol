#!/usr/bin/env node
/*
 * pack.js — אריזת הנתונים לתוך plugin/data.
 *
 *   data/index.js      מילון המונחים ורשימת הערכים (gzip+base64), נטען בעליית התוסף.
 *   data/a/<n>.js      רסיסי ערכים (gzip+base64), כל אחד נטען רק כשפותחים ערך שבו.
 *
 * למה JS ולא json.gz עם fetch? דף התוסף מוגש מ-file:// ברוב הפלטפורמות, ושם
 * fetch() לקבצים מקומיים אינו אמין. <script src> עובד בכל הפלטפורמות, והתוכן
 * עדיין דחוס (DecompressionStream, או fflate כגיבוי).
 *
 * שימוש:
 *   node build/pack.js --select work/selected.json --articles work/articles.jsonl \
 *        --titles work/titles.json --out plugin/data [--shard-bytes 250000]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function args() {
  const a = { shardBytes: 250000, license: 'CC BY-SA 3.0', source: 'המכלול (hamichlol.org.il)' };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    a[k] = /^\d+$/.test(argv[i + 1]) ? Number(argv[i + 1]) : argv[i + 1];
  }
  return a;
}

function b64gz(obj) {
  return zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'), { level: 9 }).toString('base64');
}

function pack(opts) {
  const selected = JSON.parse(fs.readFileSync(opts.select, 'utf8'));
  const titles = opts.titles && fs.existsSync(opts.titles)
    ? JSON.parse(fs.readFileSync(opts.titles, 'utf8'))
    : { redirects: {}, source: '' };
  const redirects = titles.redirects || {};

  const bodies = new Map();
  for (const line of fs.readFileSync(opts.articles, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (r.h && r.h.replace(/<[^>]*>/g, '').trim().length > 80) bodies.set(r.t, r);
  }

  // מזהים לפי סדר השכיחות בש"ס (ערכים שכיחים בתחילה → ברסיסים הראשונים).
  const ids = new Map();
  const articles = [];
  for (const { t } of selected.articles) {
    if (!bodies.has(t) || ids.has(t)) continue;
    ids.set(t, articles.length);
    articles.push(t);
  }

  const resolve = (t) => {
    let x = String(t).split('#')[0].replace(/_/g, ' ').trim();
    for (let i = 0; i < 5 && redirects[x] !== undefined && !ids.has(x); i++) x = redirects[x];
    return ids.has(x) ? ids.get(x) : -1;
  };
  const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

  // רסיסים
  const outDir = opts.out;
  fs.rmSync(path.join(outDir, 'a'), { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'a'), { recursive: true });
  const shardOf = new Array(articles.length);
  let shard = 0;
  let cur = {};
  let curBytes = 0;
  let links = 0;
  let totalBytes = 0;
  const flush = () => {
    if (!curBytes) return;
    const js = `MichlolData.shard(${shard},"${b64gz(cur)}");\n`;
    fs.writeFileSync(path.join(outDir, 'a', `${shard}.js`), js);
    totalBytes += js.length;
    shard++;
    cur = {};
    curBytes = 0;
  };
  articles.forEach((t, id) => {
    const r = bodies.get(t);
    // קישורים פנימיים: רק לערכים שבחבילה; אחרים הופכים לטקסט.
    const html = r.h.replace(/<a data-t="([^"]*)">([\s\S]*?)<\/a>/g, (m, target, text) => {
      const tid = resolve(target.replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
      if (tid < 0 || tid === id) return text;
      links++;
      return `<a data-a="${tid}" title="${escapeAttr(articles[tid])}">${text}</a>`;
    });
    cur[id] = [t, html, r.cut ? 1 : 0];
    curBytes += Buffer.byteLength(html, 'utf8');
    shardOf[id] = shard;
    if (curBytes >= opts.shardBytes) flush();
  });
  flush();

  // סינון רלוונטיות גם כאן (מקור API: בשלב הכותרות עוד לא היה טקסט הערכים).
  const minRelSingle = opts.minRelSingle ?? 2;
  const terms = [];
  let irrelevant = 0;
  for (const [phrase, title, flags, , source] of selected.terms) {
    const id = ids.get(title);
    if (id === undefined) continue;
    const rel = bodies.get(title).rel;
    if (source !== 'curated' && !phrase.includes(' ') && typeof rel === 'number' && rel < minRelSingle) { irrelevant++; continue; }
    terms.push([phrase, id, flags | 0]);
  }
  if (irrelevant) console.log(`מונחים שהוסרו כלא רלוונטיים: ${irrelevant}`);

  const index = {
    v: 1,
    built: new Date().toISOString().slice(0, 10),
    source: opts.source,
    origin: titles.source || '',
    license: opts.license,
    articles: articles.map((t, id) => [t, shardOf[id]]),
    terms,
    blocked: selected.blocked || [],
  };
  const indexJs = `MichlolData.index("${b64gz(index)}");\n`;
  fs.writeFileSync(path.join(outDir, 'index.js'), indexJs);
  totalBytes += indexJs.length;

  const summary = {
    articles: articles.length,
    terms: terms.length,
    shards: shard,
    internalLinks: links,
    bytes: totalBytes,
  };
  fs.writeFileSync(path.join(outDir, 'build-info.json'), JSON.stringify(Object.assign({ built: index.built, origin: index.origin }, summary), null, 2));
  return summary;
}

if (require.main === module) {
  const s = pack(args());
  console.log(`ערכים: ${s.articles}, מונחים: ${s.terms}, רסיסים: ${s.shards}, קישורים פנימיים: ${s.internalLinks}, גודל: ${(s.bytes / 1048576).toFixed(1)}MB`);
}
module.exports = { pack };
