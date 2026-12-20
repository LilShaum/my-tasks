/**
 * charts.mjs — the Insights charts, checked in a real browser.
 *
 * These cover the things that made the charts hard to read, each of which was
 * invisible to a unit test because it is a property of the drawn output:
 *
 *   - the SVG scaled non-uniformly, stretching every number it contained;
 *   - the x-axis was labelled with a position in an array;
 *   - nothing on the plot said what the shaded band's edges were;
 *   - and the bars had a baseline just under the smallest value, so the
 *     picture claimed differences several times larger than the data.
 *
 * Run: node test/charts.mjs   (with a static server on 8099)
 */

import { launchChromium } from './browser.mjs';

const BASE = 'http://127.0.0.1:8099/';

let pass = 0;
let fail = 0;

/** @param {string} label @param {boolean} cond @param {string} [extra] */
const ok = (label, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ok    ${label}`); }
  else { fail += 1; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const browser = await launchChromium();
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
});
const page = await ctx.newPage();
/** @type {string[]} */
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(BASE, { waitUntil: 'networkidle' });

/*
  Nine cycles of deliberately uneven length, one of them (36 days) outside the
  typical range so the flagged path is exercised, plus a run of nightly sleep
  readings so the daily-series axis is exercised too.
*/
await page.evaluate(async () => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('kittycal', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('logs', { keyPath: 'date' });
      d.createObjectStore('meta', { keyPath: 'key' });
      d.createObjectStore('blobs', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });

  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const shift = (/** @type {number} */ n) => {
    const d = new Date(); d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const lengths = [28, 31, 26, 29, 36, 27, 30, 25, 28];
  const periods = [5, 4, 6, 5, 7, 4, 5, 3, 5];
  const days = [];
  const logs = [];
  const base = {
    flow: 'none', symptoms: [], moods: [], discharge: [], activity: [], other: [],
    sex: [], drive: null, custom: [], severity: {}, bbt: null, weight: null, water: 0,
    sleep: null, steps: null, pillTaken: false, testPregnancy: null, testOvulation: null,
    notes: '', checkedIn: true, updated: Date.now(),
  };

  let cursor = -lengths.reduce((a, b) => a + b, 0);
  lengths.forEach((len, ci) => {
    for (let i = 0; i < periods[ci]; i += 1) days.push(shift(cursor + i));
    cursor += len;
  });

  for (let i = 0; i < 16; i += 1) {
    logs.push({
      ...base,
      date: shift(-16 + i),
      sleep: 6.5 + ((i % 4) * 0.6),
      // Water and steps were storable and unreadable: `series` knew how to
      // extract both and no screen ever called it, so a number she typed every
      // morning appeared in that day's summary line and nowhere else again.
      water: 1500 + (i % 5) * 200,
      steps: 6000 + (i % 7) * 400,
    });
  }

  await new Promise((res) => {
    const tx = db.transaction(['meta', 'logs'], 'readwrite');
    tx.objectStore('meta').put({ key: 'settings', value: {
      theme: 'hellokitty', onboarded: true, disclaimerAck: true,
      avgCycleLength: 28, avgPeriodLength: 5, name: 'Sam',
      lastBackup: shift(0), lastBackupAt: Date.now(),
    } });
    tx.objectStore('meta').put({ key: 'periodDays', value: days });
    for (const log of logs) tx.objectStore('logs').put(log);
    tx.oncomplete = () => res(undefined);
  });
});

await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.evaluate(() => {
  /** @type {HTMLElement|null} */
  (document.querySelector('.sheet-close, [aria-label*="Close"]'))?.click();
});
await page.evaluate(async () => (await import('/js/state/store.js')).setView('insights'));
await page.waitForSelector('.chart');
await page.waitForTimeout(300);

console.log('\nthe drawing is not distorted');

const shapes = await page.$$eval('.chart', (nodes) => nodes.map((n) => {
  const box = n.getBoundingClientRect();
  const vb = n.getAttribute('viewBox').split(' ').map(Number);
  return { drawn: box.width / box.height, declared: vb[2] / vb[3], w: box.width };
}));

ok('every chart is on the page', shapes.length >= 1, String(shapes.length));
ok('and each keeps the aspect ratio it was drawn at',
  shapes.every((s) => Math.abs(s.drawn - s.declared) < 0.02),
  JSON.stringify(shapes.map((s) => [s.drawn.toFixed(2), s.declared.toFixed(2)])));
ok('none of them overflows the phone',
  shapes.every((s) => s.w <= 390), JSON.stringify(shapes.map((s) => s.w)));

console.log('\nthe cycle-length chart says what it is showing');

/*
  One bar per cycle (December 2026), replacing a line of dots on a days axis.
  What the old checks guarded still holds, in the form the bars take: each row
  is named by its date, the typical range is named, every value is spelled
  out, and the odd cycle is marked by more than colour.
*/
const cycleCard = await page.$('#insight-cycle');
ok('the cycle card is there and its title is the finding',
  cycleCard != null && /^(Regular|Your cycles)/.test(await cycleCard.$eval('h3', (h) => h.textContent ?? '')));
const rows = await cycleCard.$$eval('.cb-row', (n) => n.map((r) => ({
  label: r.querySelector('.cb-label')?.textContent ?? '',
  len: r.querySelector('.cb-len')?.textContent ?? '',
  outside: r.classList.contains('is-outside'),
  weight: getComputedStyle(r.querySelector('.cb-len')).fontWeight,
  ring: getComputedStyle(r.querySelector('.cb-bar')).boxShadow,
})));

ok('each bar is labelled with the date its cycle began, not a row number',
  rows.length > 0 && rows.every((r) => /^\d{1,2} [A-Z][a-z]{2}$/.test(r.label)), JSON.stringify(rows.map((r) => r.label)));

const legend = await cycleCard.$eval('.cb-legend', (n) => n.textContent ?? '');
ok('both edges of the typical range are named', /21 to 35 days/.test(legend), legend);

ok('every cycle is called out by value', rows.every((r) => /^\d+ days$/.test(r.len)), JSON.stringify(rows.map((r) => r.len)));

// Eight, not nine: a cycle only has a length once the next period has begun,
// so the one currently running is not on the chart.
ok('one bar per completed cycle', rows.length === 8, String(rows.length));

/*
  The 36-day cycle is the only one outside 21-35. It must be distinguishable
  without relying on colour: its bar is outlined and its length is bold.
*/
const odd = rows.filter((r) => r.outside);
ok('the out-of-range cycle is outlined and bold, not merely recoloured',
  odd.length === 1 && odd[0].ring !== 'none' && Number(odd[0].weight) >= 700, JSON.stringify(odd));

ok('and its value is spelled out', odd[0]?.len === '36 days', JSON.stringify(odd));

console.log('\nnothing overlaps');

const collisions = await cycleCard.evaluate((card) => {
  const texts = [...card.querySelectorAll('.cb-label, .cb-len, .cb-key')];
  const boxes = texts.map((t) => ({ t: t.textContent, b: t.getBoundingClientRect() }));
  const hits = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i].b; const c = boxes[j].b;
      const overlap = a.left < c.right && c.left < a.right
        && a.top < c.bottom && c.top < a.bottom;
      if (overlap) hits.push(`${boxes[i].t} / ${boxes[j].t}`);
    }
  }
  return hits;
});

ok('no two labels sit on top of each other', collisions.length === 0,
  collisions.join(', '));

console.log('\na daily series does not repeat itself');

const sleepLabels = await page.evaluate(() => {
  const trends = document.querySelector('#insight-trends');
  if (!trends) return null;
  const chart = [...trends.querySelectorAll('.chart')]
    .find((c) => /^Steps over/.test(c.getAttribute('aria-label') ?? ''));
  if (!chart) return null;
  return [...chart.querySelectorAll('text')]
    .map((t) => t.textContent)
    .filter((t) => /^\d+ [A-Z][a-z]{2}$/.test(t));
});

if (sleepLabels === null) {
  ok('the steps chart rendered', false, 'no steps chart in #insight-trends');
} else {
  ok('sixteen days get a handful of dated labels',
    sleepLabels.length > 0 && sleepLabels.length <= 6, JSON.stringify(sleepLabels));
  ok('and no label is repeated',
    new Set(sleepLabels).size === sleepLabels.length, JSON.stringify(sleepLabels));
}

console.log('\nthe numbers she can type are numbers she can see again');
{
  const trends = await page.evaluate(() => {
    const card = document.querySelector('#insight-trends');
    return card ? { text: card.innerText ?? '', title: card.querySelector('h3')?.textContent ?? '',
      labels: [...card.querySelectorAll('.chart')].map((c) => c.getAttribute('aria-label') ?? '') } : null;
  });
  ok('the card is called "Your recent numbers"', trends?.title === 'Your recent numbers', trends?.title);
  const text = trends?.text ?? '';
  // Sleep and water have their own cycle cards; here they were counters (PRODUCT.md, U9).
  ok('steps come back as a trend', /Steps, last/.test(text), text.slice(0, 200));
  ok('sleep and water are not repeated here as counters', !/Sleep, last|Water: about/.test(text), text.slice(0, 200));
}

console.log('\nand it is still described to a screen reader');

const described = await page.$$eval('.chart', (n) =>
  n.every((c) => (c.getAttribute('aria-label') ?? '').length > 20));
ok('every chart carries a text summary', described);

ok('no page errors', errors.length === 0, errors.join(' | '));

console.log(`\ncharts: ${pass}/${pass + fail} checks passed`);
await browser.close();
if (fail) process.exit(1);
