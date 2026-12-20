// @ts-check
/**
 * insight-charts.js — the charts the redesigned Insights screen is built from.
 *
 * Each one answers a single question, and is drawn so the answer is visible
 * before a single number is read:
 *
 *   - `cycleBars`     how long each cycle was, one bar per cycle
 *   - `bodyMapGrid`   when in her cycle each thing she logs tends to land
 *   - `fingerprint`   what each period looked like, day by day
 *   - `pairedBars`    how often something happened with and without a condition
 *
 * Three of them are rows of marks where longer or darker means more. That is
 * the one rule to learn, and someone who never reads charts already knows it.
 * Lines on a scale were cut (December 2026): a percentage axis or an hours
 * axis asks her to read numbers off the side before the shape means anything.
 *
 * The body map sits on one horizontal axis: the days after a period starts on
 * the left, the days before the next one on the right. Lining things up
 * against *her period* rather than a day number is the point: "day 26" means
 * a different thing in a 26-day cycle than in a 32-day one, while "three days
 * before your period" means the same thing every time.
 *
 * That axis is drawn the same way everywhere, as her ring laid flat: a band in
 * the ring's own phase colours, each stretch named under it (`phaseBand`).
 * She reads the ring every day, so every chart that sits on this band reads
 * the same way without a legend to learn. The partner's Rhythm uses it too.
 *
 * Same data-zone rules as chart.js: thin strokes, tabular numerals, no motion,
 * and a text summary on every chart for screen readers.
 */

import { el } from '../utils/dom.js';

/** How many days each side of the curve shows. Matches AFTER/BEFORE in rhythm.js. */
const SIDE = 14;

/**
 * The 28 slots of the shared axis, left to right: day 1 … day 14 after the
 * period starts, then 14 … 1 days before the next.
 *
 * @param {(number|null)[]} after
 * @param {(number|null)[]} before
 */
function joined(after, before) {
  return [...after.slice(0, SIDE), ...before.slice(0, SIDE).reverse()];
}

/* ── The shared axis: her ring, laid flat ──────────────────────────────── */

/** The names written under the band. "Fertile" rather than "Ovulatory": it is what her calendar calls it. */
const BAND_NAMES = /** @type {Record<string, string>} */ ({
  menstrual: 'Period', follicular: 'Follicular', ovulatory: 'Fertile', luteal: 'Luteal',
});

/** The colour token for each phase, the same ones the ring draws with. */
const BAND_TOKENS = /** @type {Record<string, string>} */ ({
  menstrual: '--period', follicular: '--follicular', ovulatory: '--fertile', luteal: '--luteal',
});

/**
 * Which phase each of the axis's 28 slots falls in, from the ring's own
 * segments, so the band and the ring can never disagree.
 *
 * The axis is not proportional: its left half counts days from the period's
 * start and its right half counts days back from the next one. A segment
 * boundary on day `d` of an average `total`-day cycle therefore lands at slot
 * `d` when it is in the first fortnight, and at `28 - (total - d)` when it is
 * counted from the end. The luteal phase is about 14 days in every cycle, so
 * its start lands on the middle of the axis whatever her cycle length.
 *
 * @param {{id: string, from: number, to: number}[]} segments  fractions of the cycle, as `ringSegments` returns
 * @param {number} total  her average cycle length
 * @returns {string[]}  28 phase ids, left to right
 */
export function axisPhases(segments, total) {
  const slots = SIDE * 2;
  const at = (/** @type {number} */ fraction) => {
    const day = fraction * total;
    const slot = day <= SIDE ? day : slots - (total - day);
    return Math.round(Math.min(slots, Math.max(0, slot)));
  };
  const out = Array.from({ length: slots }, () => '');
  for (const seg of segments) {
    for (let i = Math.max(0, at(seg.from)); i < at(seg.to); i += 1) out[i] = seg.id;
  }
  // Anything a rounding gap left blank takes its left neighbour's phase.
  for (let i = 0; i < slots; i += 1) if (!out[i]) out[i] = out[i - 1] ?? 'menstrual';
  return out;
}

/**
 * Runs of the same phase, for drawing and naming each stretch once.
 * @param {string[]} phases
 */
function runsOf(phases) {
  /** @type {{id: string, from: number, to: number}[]} */
  const runs = [];
  phases.forEach((id, i) => {
    const last = runs[runs.length - 1];
    if (last && last.id === id) last.to = i + 1;
    else runs.push({ id, from: i, to: i + 1 });
  });
  return runs;
}

/**
 * The same band in HTML, for the grid charts. Laid out on the same 28 columns
 * as the rows above it, so a cell sits exactly over its stretch of the band.
 *
 * @param {string[]} phases  from `axisPhases`
 * @param {{today?: number|null}} [opts]  a slot to mark as today
 */
export function phaseBand(phases, { today = null } = {}) {
  const runs = runsOf(phases);
  return el('div', { class: 'phase-band', 'aria-hidden': 'true', style: { '--band-cols': String(phases.length) } }, [
    ...runs.map((run) => el('span', {
      class: `band-seg is-${run.id}`,
      style: { gridColumn: `${run.from + 1} / ${run.to + 1}`, background: `var(${BAND_TOKENS[run.id]})` },
    })),
    ...runs.map((run) => el('span', {
      class: 'band-name',
      style: { gridColumn: `${run.from + 1} / ${run.to + 1}` },
      text: run.to - run.from >= 3 ? BAND_NAMES[run.id] ?? '' : '',
    })),
    today != null ? el('span', { class: 'band-today', style: { gridColumn: `${today + 1} / ${today + 2}` } }) : null,
  ]);
}

/** @param {number} n @param {string} word */
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * How long each cycle was: one bar per cycle, newest at the top.
 *
 * A longer bar is a longer cycle, which nobody has to be taught. Bars all
 * ending in the same place is what "regular" looks like; ragged ends are what
 * "irregular" looks like, and that is visible before any number is read. The
 * scale starts at zero, so a 27 and a 30 look as close as they are and a
 * three-day wobble is never stretched to fill the card.
 *
 * The first stretch of each bar is the period, in the period colour, so the
 * bar is the cycle as she lived it. The typical range is a shaded zone behind
 * the bar ends, named in the key. Each row is a button: "that long one in
 * March" opens what she logged in it.
 *
 * @param {Object} opts
 * @param {{label: string, length: number, period: number, outside: boolean, open?: () => void}[]} opts.rows  newest first
 * @param {[number, number]} opts.band  the typical range, in days
 * @param {string} opts.summary
 */
export function cycleBars({ rows, band, summary }) {
  const top = Math.max(band[1], ...rows.map((r) => r.length)) + 2;
  const pct = (/** @type {number} */ n) => `${(n / top) * 100}%`;

  return el('div', { class: 'cycle-bars' }, [
    el('p', { class: 'sr-only', text: summary }),
    el('div', {
      class: 'cb-rows',
      style: { '--z0': String(band[0] / top), '--z1': String(band[1] / top) },
    }, [
    // One zone behind every row, so the typical range reads as one stretch
    // the bar ends either reach or miss.
    el('span', { class: 'cb-zone', 'aria-hidden': 'true' }),
    ...rows.map((row) => el('button', {
      type: 'button',
      class: `cb-row${row.outside ? ' is-outside' : ''}`,
      'aria-label': `Cycle from ${row.label}: ${plural(row.length, 'day')}${row.outside ? ', outside the typical range' : ''}. Open it.`,
      onclick: row.open,
    }, [
      el('span', { class: 'cb-label', text: row.label }),
      el('span', { class: 'cb-track', 'aria-hidden': 'true' }, [
        el('span', { class: 'cb-bar', style: { width: pct(row.length) } }, [
          el('span', { class: 'cb-period', style: { width: `${(Math.min(row.period, row.length) / row.length) * 100}%` } }),
        ]),
      ]),
      el('span', { class: 'cb-len', 'aria-hidden': 'true', text: `${row.length} days` }),
    ])),
    ]),
    el('div', { class: 'cb-legend', 'aria-hidden': 'true' }, [
      el('span', { class: 'cb-key' }, [el('span', { class: 'cb-swatch is-period' }), 'Period']),
      el('span', { class: 'cb-key' }, [el('span', { class: 'cb-swatch is-rest' }), 'Rest of the cycle']),
      el('span', { class: 'cb-key' }, [el('span', { class: 'cb-swatch is-zone' }), `Typical length, ${band[0]} to ${band[1]} days`]),
    ]),
  ]);
}

/**
 * When each symptom tends to show up, one row per symptom.
 *
 * Darker cells are days it turned up in more of her cycles. The sentence under
 * the name says the same thing in words, so the grid is the picture and never
 * the only way to get the answer.
 *
 * The cells sit on the same 28 columns as the band at the top, so each one is
 * read against the stretch of her cycle above it.
 *
 * @param {Object} opts
 * @param {{label: string, sentence: string, after: (number|null)[], before: (number|null)[]}[]} opts.rows
 * @param {string[]} opts.phases  the axis band, from `axisPhases`
 * @param {string} opts.summary
 */
export function bodyMapGrid({ rows, phases, summary }) {
  const cell = (/** @type {number|null} */ rate) => el('span', {
    class: `map-cell${rate ? ' has-value' : ''}`,
    style: rate ? { '--heat': String(Math.min(1, 0.18 + rate * 0.82)) } : {},
  });

  return el('div', { class: 'body-map', role: 'img', 'aria-label': summary }, [
    el('div', { class: 'map-key', 'aria-hidden': 'true' }, [
      el('span', { class: 'map-key-ramp' }, [0.25, 0.5, 0.75, 1].map((r) => cell(r))),
      'Darker: in more of your cycles',
    ]),
    phaseBand(phases),
    ...rows.map((row) => el('div', { class: 'map-row' }, [
      el('div', { class: 'map-row-head' }, [
        el('span', { class: 'map-row-label', text: row.label }),
        el('span', { class: 'map-row-sentence', text: row.sentence }),
      ]),
      el('div', { class: 'map-cells', 'aria-hidden': 'true' }, joined(row.after, row.before).map(cell)),
    ])),
  ]);
}

/** How strongly each flow level is drawn. Spotting is outlined rather than filled. */
const FLOW_STRENGTH = /** @type {Record<string, number>} */ ({
  heavy: 1, clots: 1, medium: 0.62, light: 0.32, spotting: 0.14,
});

/**
 * Each period as a row of days, shaded by how heavy each day was.
 *
 * @param {Object} opts
 * @param {{label: string, flows: string[]}[]} opts.rows  newest first
 * @param {number|null} [opts.highlightDay]  1-based, outlined in every row
 * @param {string} opts.summary
 */
export function fingerprint({ rows, highlightDay = null, summary }) {
  const width = Math.max(7, ...rows.map((r) => r.flows.length));
  return el('div', { class: 'fingerprint', role: 'img', 'aria-label': summary }, [
    el('div', { class: 'fp-row fp-head', 'aria-hidden': 'true', style: { '--fp-cols': String(width) } }, [
      el('span', { class: 'fp-label' }),
      ...Array.from({ length: width }, (_, i) => el('span', {
        class: `fp-day${highlightDay === i + 1 ? ' is-highlight' : ''}`, text: `D${i + 1}`,
      })),
    ]),
    ...rows.map((row) => el('div', {
      class: 'fp-row', 'aria-hidden': 'true', style: { '--fp-cols': String(width) },
    }, [
      el('span', { class: 'fp-label', text: row.label }),
      ...Array.from({ length: width }, (_, i) => {
        const flow = row.flows[i];
        const strength = flow ? FLOW_STRENGTH[flow] ?? 0 : 0;
        // Past the end of this period: a pinpoint, so it can never be read as a light day.
        if (i >= row.flows.length) return el('span', { class: 'fp-cell is-after' });
        return el('span', {
          class: `fp-cell${strength ? ' has-flow' : ''}${flow === 'spotting' ? ' is-spotting' : ''}`
            + `${flow === 'unknown' ? ' is-unknown' : ''}`
            + `${highlightDay === i + 1 ? ' is-highlight' : ''}`,
          style: strength ? { '--flow': String(strength) } : {},
        });
      }),
    ])),
    el('div', { class: 'fp-legend', 'aria-hidden': 'true' }, [
      ...['heavy', 'medium', 'light'].map((flow) => el('span', { class: 'fp-key' }, [
        el('span', { class: 'fp-cell has-flow', style: { '--flow': String(FLOW_STRENGTH[flow]) } }),
        flow[0].toUpperCase() + flow.slice(1),
      ])),
      // Each of these only when it is drawn: a mark is named where it appears.
      rows.some((r) => r.flows.includes('spotting')) ? el('span', { class: 'fp-key' }, [
        el('span', { class: 'fp-cell is-spotting' }), 'Spotting',
      ]) : null,
      rows.some((r) => r.flows.includes('unknown')) ? el('span', { class: 'fp-key' }, [
        el('span', { class: 'fp-cell is-unknown' }), 'Not logged',
      ]) : null,
      highlightDay != null ? el('span', { class: 'fp-key' }, [
        el('span', { class: 'fp-cell has-flow is-highlight', style: { '--flow': '0.62' } }), 'Usual heaviest',
      ]) : null,
    ]),
  ]);
}

/**
 * Pairs of bars: how often something happened on days with a condition, and
 * on the rest. The counts sit next to every bar, because "45%" from nine days
 * and from ninety are not the same claim.
 *
 * @param {Object} opts
 * @param {{title: string, rows: {label: string, rate: number, hits: number, n: number, strong?: boolean}[]}[]} opts.groups
 * @param {string} opts.summary
 */
export function pairedBars({ groups, summary }) {
  return el('div', { class: 'paired-bars', role: 'img', 'aria-label': summary },
    groups.map((group) => el('div', { class: 'pb-group', 'aria-hidden': 'true' }, [
      el('p', { class: 'pb-title', text: group.title }),
      ...group.rows.map((row) => el('div', { class: `pb-row${row.strong ? ' is-strong' : ''}` }, [
        el('span', { class: 'pb-label', text: row.label }),
        el('span', { class: 'pb-track' }, [
          el('span', { class: 'pb-fill', style: { width: `${Math.round(row.rate * 100)}%` } }),
        ]),
        el('span', { class: 'pb-value num', text: `${row.hits} of ${row.n}` }),
      ])),
    ])));
}
