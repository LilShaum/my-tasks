// @ts-check
/**
 * insight-charts.js — the charts the redesigned Insights screen is built from.
 *
 * Each one answers a single question, and is drawn so the answer is visible
 * before a single number is read:
 *
 *   - `rhythmCurve`   how something rises and falls across her cycle
 *   - `bodyMapGrid`   when in her cycle each symptom tends to land
 *   - `fingerprint`   what each period looked like, day by day
 *   - `pairedBars`    how often something happened with and without a condition
 *
 * The first two share one horizontal axis: the days after a period starts on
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

import { svg, el } from '../utils/dom.js';

/** How many days each side of the curve shows. Matches AFTER/BEFORE in rhythm.js. */
const SIDE = 14;

/**
 * Average each point with its neighbours, so one odd day does not draw a spike.
 * A slot with no data stays empty rather than being invented from its
 * neighbours.
 *
 * @param {(number|null)[]} values
 * @returns {(number|null)[]}
 */
function smooth(values) {
  return values.map((value, i) => {
    if (value == null) return null;
    const near = [values[i - 1], value, values[i + 1]].filter((v) => v != null);
    return /** @type {number[]} */ (near).reduce((a, b) => a + b, 0) / near.length;
  });
}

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
  menstrual: 'Period', follicular: 'Follicular', ovulatory: 'Fertile', luteal: 'Luteal', unknown: 'Rest of cycle',
});

/** The colour token for each phase, the same ones the ring draws with. */
const BAND_TOKENS = /** @type {Record<string, string>} */ ({
  menstrual: '--period', follicular: '--follicular', ovulatory: '--fertile', luteal: '--luteal', unknown: '--line-soft',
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
 * The band in SVG, for charts drawn in SVG. Each stretch is named under it
 * when there is room for the word; a stretch too short to name is still drawn.
 *
 * @param {Element} chart
 * @param {{x: number, y: number, width: number}} at
 * @param {string[]} phases  from `axisPhases`
 */
function bandSvg(chart, at, phases) {
  const slotW = at.width / phases.length;
  for (const run of runsOf(phases)) {
    const x = at.x + run.from * slotW;
    const w = (run.to - run.from) * slotW;
    chart.append(svg('rect', {
      class: `band-seg is-${run.id}`, x: x + 0.75, y: at.y, width: Math.max(0, w - 1.5), height: 6, rx: 3,
      style: `fill: var(${BAND_TOKENS[run.id]})`,
    }));
    if (run.to - run.from >= 3) {
      chart.append(svg('text', {
        class: 'chart-label band-name', x: x + w / 2, y: at.y + 18, 'text-anchor': 'middle',
        text: BAND_NAMES[run.id] ?? '',
      }));
    }
  }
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

/**
 * A smooth line across her cycle.
 *
 * @param {Object} opts
 * @param {(number|null)[]} opts.after   index 0 = day 1 of the period
 * @param {(number|null)[]} opts.before  index 0 = the day before the next period
 * @param {number} opts.min
 * @param {number} opts.max
 * @param {{value: number, label: string}[]} opts.ticks
 * @param {string[]} opts.phases         the axis band, from `axisPhases`
 * @param {number} [opts.window]         the days-before stretch the finding is about, shaded
 * @param {number|null} [opts.reference] a dashed line, e.g. the rest-of-cycle average
 * @param {string} [opts.referenceLabel]
 * @param {string} opts.summary
 */
export function rhythmCurve({
  after, before, min, max, ticks, phases, window = 0, reference = null,
  referenceLabel = '', summary,
}) {
  const width = 320;
  const height = 176;
  const pad = { top: 14, right: 8, bottom: 38, left: 34 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const slots = SIDE * 2;

  const x = (/** @type {number} */ i) => pad.left + ((i + 0.5) * plotW) / slots;
  const y = (/** @type {number} */ v) =>
    pad.top + plotH - ((Math.min(max, Math.max(min, v)) - min) / (max - min)) * plotH;

  const chart = svg('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'chart rhythm-chart',
    role: 'img',
    'aria-label': summary,
  });

  const slotW = plotW / slots;

  // The stretch the title is talking about.
  if (window > 0) {
    chart.append(svg('rect', {
      class: 'rhythm-zone-window',
      x: pad.left + plotW - slotW * Math.min(SIDE, window), y: pad.top,
      width: slotW * Math.min(SIDE, window), height: plotH,
      rx: 4,
    }));
  }

  for (const tick of ticks) {
    chart.append(svg('line', {
      class: 'rhythm-grid',
      x1: pad.left, x2: pad.left + plotW, y1: y(tick.value), y2: y(tick.value),
    }));
    chart.append(svg('text', {
      class: 'chart-label', x: pad.left - 6, y: y(tick.value) + 3, 'text-anchor': 'end',
      text: tick.label,
    }));
  }

  if (reference != null) {
    chart.append(svg('line', {
      class: 'rhythm-reference',
      x1: pad.left, x2: pad.left + plotW, y1: y(reference), y2: y(reference),
    }));
  }

  const values = smooth(joined(after, before));

  // Broken wherever there is no data, never bridged: a line across a gap
  // claims days nobody logged.
  /** @type {string[]} */
  const runs = [];
  /** @type {[number, number][]} */
  let run = [];
  const flush = () => {
    if (run.length > 1) runs.push(run.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(''));
    run = [];
  };
  values.forEach((value, i) => {
    if (value == null) { flush(); return; }
    run.push([x(i), y(value)]);
  });
  flush();

  for (const d of runs) {
    // A soft fill under the line, then the line itself.
    const first = d.match(/^M([\d.]+)/);
    const last = d.match(/L?([\d.]+),[\d.]+$/);
    if (first && last) {
      chart.append(svg('path', {
        class: 'rhythm-area',
        d: `${d}L${last[1]},${pad.top + plotH}L${first[1]},${pad.top + plotH}Z`,
      }));
    }
    chart.append(svg('path', { class: 'rhythm-line', d }));
  }

  // The axis: her ring laid flat, each stretch named in the ring's colours.
  bandSvg(chart, { x: pad.left, y: pad.top + plotH + 8, width: plotW }, phases);

  /*
    The key sits under the chart, not on it. Written on the plot, the label
    for the dashed line ran straight through the curve wherever the two met.
  */
  const key = [
    window > 0 && el('span', { class: 'rhythm-key' }, [
      el('span', { class: 'rhythm-swatch is-window', 'aria-hidden': 'true' }),
      `the ${plural(window, 'day')} before your period`,
    ]),
    reference != null && referenceLabel && el('span', { class: 'rhythm-key' }, [
      el('span', { class: 'rhythm-swatch is-reference', 'aria-hidden': 'true' }),
      referenceLabel,
    ]),
  ].filter(Boolean);

  return key.length
    ? el('div', { class: 'rhythm-wrap' }, [chart, el('div', { class: 'rhythm-keys', 'aria-hidden': 'true' }, key)])
    : chart;
}

/** @param {number} n @param {string} word */
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * When each symptom tends to show up, one row per symptom.
 *
 * Darker cells are days it turned up in more of her cycles. The sentence under
 * the name says the same thing in words, so the grid is the picture and never
 * the only way to get the answer.
 *
 * The cells sit on the same 28 columns as the band at the top, so each one is
 * read against the stretch of her cycle above it, exactly as on the curves.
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
