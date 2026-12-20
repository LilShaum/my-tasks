// @ts-check
/**
 * today.js — the home screen.
 *
 * Modelled on Flo's main screen: a big ring in the middle carrying a countdown,
 * the current cycle day, and a row of cards below. The countdown flips — it
 * counts to ovulation while that's ahead, then to the period once ovulation has
 * passed.
 *
 * Design rules in force here:
 *   - The mascot reacts to the *act of logging*, never to what was logged. No
 *     sad face at a heavy day.
 *   - Every number is tabular, carries its unit, and says how confident it is.
 *   - Nothing claims to be medical advice.
 *
 * @typedef {import('../utils/date.js').DateKey} DateKey
 */

import { el, svg, replace, haptic, announce } from '../utils/dom.js';
import { todayKey, fmtDayMonth, fmtRelative, daysBetween, addDays, dow, dayOfMonth, DOW_MIN, DOW_LONG }
  from '../utils/date.js';
import { plural, listJoin, fmtWater } from '../utils/fmt.js';
import {
  labelFor, labelOf, CATEGORIES, DEFAULT_CHIPS, GLASS_SIZES, glassMl,
} from '../data/taxonomy.js';
import { pick } from '../data/tips.js';
import { momentsFor } from '../domain/foryou.js';
import { loggedIds, spottingBetweenPeriods, MIN_CYCLES_FOR_PATTERN } from '../domain/stats.js';
import { premenstrualPatterns, headsUpToday } from '../domain/heads-up.js';
import { nothingRecorded } from '../domain/model.js';
import { buildRecap, cluster } from '../domain/recap.js';
import { respondToCheckin } from '../domain/response.js';
import { backupNudge } from '../domain/backup-health.js';
import { installNudge } from '../domain/install-health.js';
import { storageSnapshot, installPlatform } from '../storage/persist.js';
import { exportEverything } from '../storage/export-action.js';
import { openLogSheet } from './log.js';
import { openCheckin, onlyWater, checkinQuestionCount } from './checkin.js';
import { buildCycles, cycleLengths, periodLengths } from '../domain/cycles.js';
import { predict, conceptionChance } from '../domain/predict.js';
import { phaseFor } from '../domain/phases.js';
import { evaluate, ageFrom } from '../domain/acog.js';
import { packPosition, describePack, unmarkedDays } from '../domain/pill.js';
import { cycleSignals } from '../domain/ovulation.js';
import { cycleRing } from '../ui/ring.js';
import { spotArt, momentIcon } from '../ui/mascot.js';
import { statusRow } from './partner.js';
import * as store from '../state/store.js';

/**
 * @param {HTMLElement} host
 */
export function renderToday(host) {
  /*
    The whole view is rebuilt on every store change, so a button she has just
    tapped is destroyed and focus drops to <body>. For the water buttons that
    is a keyboard or switch user losing their place after every glass, and
    they are the one control here meant to be tapped several times in a row.
    Remember which one had focus and put it back on the new node.
  */
  const held = document.activeElement instanceof HTMLElement && host.contains(document.activeElement)
    ? document.activeElement.dataset.water : undefined;

  renderTodayInner(host);

  if (held) {
    // "Remove" disables itself at zero; focus goes to "Add" rather than nowhere.
    const target = host.querySelector(`[data-water="${held}"]:not(:disabled)`)
      ?? host.querySelector('[data-water="add"]');
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }
}

/** @param {HTMLElement} host */
function renderTodayInner(host) {
  const state = store.getState();
  const { settings, periodDays, logs } = state;
  const today = todayKey();

  const cycles = buildCycles(periodDays);
  const prediction = predict({ periodDays, settings, today, logs });
  const phase = phaseFor({ date: today, cycles, prediction });

  /*
    No cycles yet — she skipped the last-period question during setup, or has
    only ever logged days with no bleeding on them.

    The ring and every prediction need a cycle to exist, so those are replaced
    by a prompt to mark one. The daily loop is not: the check-in and the week
    strip stay exactly where they always are. An earlier version returned here
    with only the prompt, which meant someone in this state could be asked to
    check in, answer, and still be told "Nothing logged yet" with no way to
    check in again.
  */
  if (!cycles.length) {
    replace(host, [
      greeting(settings.name, today),
      emptyState(settings.name),
      logButton(logs[today], today, logs, cycles),
      weekStrip(logs, periodDays, today, settings.startedOn),
      waterStrip(settings, logs[today], today),
      disclaimerNote(),
    ]);
    return;
  }

  const headline = ringHeadline(prediction);

  /*
   * Today answers three questions, in this order: where am I, what is coming,
   * and can I log now. Everything else earns its place or belongs on another
   * screen.
   *
   * What used to be here and is not any more:
   *   - a colour legend under the ring, plus a separate "Luteal phase" card.
   *     Between them the phase was stated three times. It is now named once,
   *     in text, directly under the ring — which also removes the ring's
   *     reliance on colour alone.
   *   - a cycle-length stats card, which was a duplicate of the first card on
   *     Insights. Stats are not a "today" question.
   *   - a standalone confidence banner. It is meta-information about one
   *     prediction, so it now sits as a line inside that prediction.
   *
   * And the Log button has moved from the very bottom to directly under the
   * ring: it is the most frequent action in the app and it was below the fold.
   */
  const recap = buildRecap({ cycles, logs, today });
  const showRecap = recap && settings.recapSeen !== recap.cycleStart;

  /*
    At most one data-safety nudge, never both.

    Each has its own honest reason to exist — the install nudge is about the
    browser discarding her data while the phone is still in her pocket, the
    backup nudge is about losing the phone outright — and each used to render
    unconditionally, so someone who has neither installed the app nor exported
    a backup recently saw two amber warning cards back to back, every day,
    until one condition cleared. Worse than the repetition: both cards' only
    button calls the exact same `exportEverything()`, worded as "Save a
    backup file" on one and "Back up now" on the other. That is not two
    warnings, it is one warning said twice.

    Install wins the tie. Its own comment below already ranks it as the more
    urgent of the two — the eviction window is roughly a week, the backup
    nudge does not even fire until fourteen days of history are unprotected —
    and installing is also the fix that removes the *cause* of both: data that
    lives in exempted storage was never at risk of the eviction the backup
    nudge exists to survive being caught out by.
  */
  const installCard = installPrompt({ logs, periodDays, settings, today });

  replace(host, [
    greeting(settings.name, today),

    cycleRing({
      theme: settings.theme,
      prediction,
      headline: headline.value,
      caption: headline.caption,
      eyebrow: prediction.cycleDay != null ? `Day ${prediction.cycleDay}` : undefined,
    }),

    // While expecting, the paused card below says everything the phase line
    // would, and saying it twice on one screen reads as the app repeating itself.
    prediction.expecting ? null : phaseLine(phase),
    logButton(logs[today], today, logs, cycles),
    // Only while she shares: one tap to tell them how she is.
    statusRow(),
    weekStrip(logs, periodDays, today, settings.startedOn),
    waterStrip(settings, logs[today], today),

    /*
      The recap sits under the daily loop, not over it.

      It is a good card and it is also five hundred pixels of retrospective
      that appears once a cycle. Above the ring it pushed the answer to "where
      am I today", the log button and the week strip all below the fold — so on
      the one morning a month it shows up, the screen stopped doing its job.
      Here it is still the first thing under the fold and impossible to miss.
    */
    showRecap ? recapCard(/** @type {NonNullable<typeof recap>} */ (recap)) : null,

    /*
      Trying to conceive reorders this stack rather than replacing it.

      The two cards are the same two cards; what changes is which one is
      answering her question. In plain cycle tracking the first thing she wants
      is when the next period is. Trying to conceive, it is the fertile window
      and whether ovulation has happened yet — and burying that under a period
      countdown makes her scroll past the answer every single day. That is the
      whole of the mode: no separate screen, no second app, no daily question
      the other mode does not ask.
    */
    el('div', { class: 'section stagger' }, [
      ...(settings.mode === 'conceive' && prediction.showFertility
        ? [
            prediction.ovulation ? fertileCard(prediction, today, 'conceive') : null,
            ovulationSignalCard(logs, cycles, today),
            prediction.expecting ? expectingCard(prediction)
              : prediction.stale ? staleCard(prediction)
                : prediction.isLate ? lateCard(prediction)
                  : prediction.withinWindow ? dueCard(prediction)
                    : nextPeriodCard(prediction),
            headsUpCard(logs, cycles, prediction),
          ]
        : [
            prediction.expecting ? expectingCard(prediction)
              : prediction.stale ? staleCard(prediction)
                : prediction.isLate ? lateCard(prediction)
                  : prediction.withinWindow ? dueCard(prediction)
                    : nextPeriodCard(prediction),
            headsUpCard(logs, cycles, prediction),
            prediction.showFertility && prediction.ovulation
              ? fertileCard(prediction, today, 'cycle') : null,
          ]),
      packCard(settings, logs, today),
      ...acogCards(cycles, today, prediction, logs),
    ]),

    /* Tips teach how a cycle works — "a late period usually means ovulation
       came late", "a single unusual month means very little". After a
       positive test none of that is about her. */
    prediction.expecting ? null : forYouCard({ phase, prediction, logs, cycles, settings, today }),
    installCard,
    installCard ? null : backupPrompt({ logs, periodDays, settings, today }),
    disclaimerNote(),
  ]);
}

/**
 * The one thing that can lose all of this without her doing anything.
 *
 * The backup nudge below covers losing the phone. This covers the browser
 * throwing the data away while the phone sits in her pocket, which is a real
 * behaviour of Safari and not a hypothetical: script-writable storage goes
 * after about a week without a visit, and a Home Screen app is exempt.
 *
 * It looks like a warning rather than a card because it is one, and because
 * design rule 3 says alerts hold their contrast across all fourteen themes. It
 * still sits near the bottom: it is urgent in a way the backup nudge is not,
 * but the top of this screen answers "where am I in my cycle" and nothing else.
 *
 * The one button is the backup, not the install — installing is a thing only
 * she can do, through browser chrome no web page can reach. So the card spends
 * its words on the three taps involved and offers the protection a button can
 * actually deliver.
 *
 * @param {Object} input
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} input.logs
 * @param {Set<DateKey>} input.periodDays
 * @param {import('../domain/model.js').Settings} input.settings
 * @param {DateKey} input.today
 */
function installPrompt({ logs, periodDays, settings, today }) {
  const storage = storageSnapshot();
  if (!storage.known) return null;

  const nudge = installNudge({ logs, periodDays, settings, today, storage });
  if (!nudge) return null;

  const platform = installPlatform();

  /*
    Two sentences: what can happen, and the fix. It was four paragraphs, and a
    warning nobody finishes reading protects nobody.
  */
  const risk = platform === 'ios'
    ? 'Safari deletes a website’s data after about a week without a visit, and '
      + 'there is no server copy to restore. On your Home Screen, Kittycal is safe from that.'
    : 'This browser may clear Kittycal’s data to free up space, and there is no server '
      + 'copy to restore. Installing it keeps it safe.';

  const how = platform === 'ios'
    ? 'In Safari, tap Share (the square with an arrow), then Add to Home Screen.'
    : platform === 'android'
      ? 'Open the browser menu and choose Install app.'
      : 'Use the install icon in the address bar, or the browser menu.';

  /*
    A backup she made this week already covers the worst case, so the card
    says so instead of asking for another one.
  */
  const backedUp = settings.lastBackup && daysBetween(settings.lastBackup, today) <= 7;

  return el('div', { class: 'card-quiet data-zone install-nudge' }, [
    el('h3', { text: 'Keep Kittycal on your Home Screen' }),
    el('div', { class: 'alert alert-warn' }, [
      el('span', { class: 'alert-icon', text: '!', 'aria-hidden': 'true' }),
      el('div', { text: risk }),
    ]),
    el('p', { class: 'hint-sm', text: how }),
    backedUp ? el('p', { class: 'hint-sm', text:
      `Your backup from ${fmtRelative(settings.lastBackup).toLowerCase()} would bring everything back if it happened.` }) : null,
    el('div', { class: 'backup-nudge-actions' }, [
      backedUp ? null : el('button', {
        type: 'button', class: 'btn',
        onclick: async (/** @type {Event} */ e) => {
          haptic();
          const btn = /** @type {HTMLButtonElement} */ (e.currentTarget);
          btn.disabled = true;
          try {
            await exportEverything();
          } finally {
            btn.disabled = false;
          }
        },
      }, ['Save a backup file']),
      el('button', {
        type: 'button', class: 'btn btn-ghost',
        onclick: () => {
          // Snoozed, not silenced. Tapping this does not slow the browser down.
          haptic();
          store.updateSettings({ installSnoozed: today });
        },
      }, [backedUp ? 'Got it' : 'Not now']),
    ]),
  ]);
}

/**
 * The one thing that can lose all of this.
 *
 * Kittycal has no server, so an exported file is the only copy that survives
 * the phone. Settings has said so from the start, which is no use at all —
 * nobody opens Settings to be reminded of something they have not thought of.
 *
 * It sits near the bottom rather than at the top: it is important but never
 * urgent, and it must not be the first thing she sees on a screen whose job is
 * to answer "where am I in my cycle". It is also silent almost always —
 * `backupNudge` returns null until there is a fortnight of unprotected data,
 * and dismissing it buys a month.
 *
 * Only called from `renderToday` when the install nudge is absent — see the
 * comment where that decision is made. Both cards' one button does the same
 * `exportEverything()`, so showing both at once is not two warnings, it is
 * one warning said twice.
 *
 * @param {Object} input
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} input.logs
 * @param {Set<DateKey>} input.periodDays
 * @param {import('../domain/model.js').Settings} input.settings
 * @param {DateKey} input.today
 */
function backupPrompt({ logs, periodDays, settings, today }) {
  const nudge = backupNudge({ logs, periodDays, settings, today });
  if (!nudge) return null;

  return el('div', { class: 'card-quiet data-zone backup-nudge' }, [
    el('h3', { text: 'Worth backing up' }),
    el('p', { class: 'hint-sm', text:
      nudge.neverBackedUp
        ? `${plural(nudge.daysAtRisk, 'day')} of your history is only on this ` +
          'phone. A backup file is the only copy that survives losing or ' +
          'replacing it.'
        : `${plural(nudge.daysAtRisk, 'day')} logged since your last backup ` +
          `${plural(/** @type {number} */ (nudge.daysSinceBackup), 'day')} ago.` }),
    el('div', { class: 'backup-nudge-actions' }, [
      el('button', {
        type: 'button', class: 'btn',
        onclick: async (/** @type {Event} */ e) => {
          haptic();
          const btn = /** @type {HTMLButtonElement} */ (e.currentTarget);
          // The file is built from the whole store, so on a long history this
          // is not instant. Disabling prevents a second tap producing a second
          // download of the same thing.
          btn.disabled = true;
          try {
            await exportEverything();
          } finally {
            btn.disabled = false;
          }
        },
      }, ['Back up now']),
      el('button', {
        type: 'button', class: 'btn btn-ghost',
        onclick: () => {
          haptic();
          // Snoozed, not silenced: the data is still only in one place, and
          // there will be more of it in a month.
          store.updateSettings({ backupSnoozed: today });
        },
      }, ['Not now']),
    ]),
  ]);
}

/**
 * The look back at the cycle that just closed.
 *
 * Sits above the ring because it is the one thing on this screen that is only
 * true today — everything below it will still be there tomorrow. It appears
 * for a week after a cycle closes, and once dismissed it does not come back
 * for that cycle.
 *
 * The tone is deliberately flat. A recap is the app telling her something
 * about her own body, so it reports and does not react: no celebration for a
 * "textbook" cycle, no concern for a long one. Whether a number matters is a
 * question for a doctor, and the ACOG cards further down already raise it.
 *
 * @param {import('../domain/recap.js').Recap} recap
 */
function recapCard(recap) {
  const lines = [
    lengthLine('Cycle', recap.length, recap.usualLength),
    lengthLine('Period', recap.periodLength, recap.usualPeriodLength),
    ...recap.notable.map(notableLine),
  ];

  return el('div', { class: 'card data-zone recap' }, [
    el('div', { class: 'recap-head' }, [
      el('div', {}, [
        el('h3', { text: 'Your last cycle' }),
        el('p', { class: 'hint-sm', text:
          `${fmtDayMonth(recap.cycleStart)} to ${fmtDayMonth(recap.cycleEnd)}` }),
      ]),
      el('button', {
        type: 'button',
        class: 'btn-icon recap-close',
        'aria-label': 'Dismiss last cycle summary',
        onclick: () => {
          haptic();
          // Remembered against the cycle's own start date rather than a
          // boolean, so dismissing this one cannot suppress the next one.
          store.updateSettings({ recapSeen: recap.cycleStart });
        },
      }, [
        // `svg()`, not `el()`: createElement builds an HTML element, and an
        // HTML <svg> is an unknown element that renders as nothing at all.
        svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
                     'stroke-width': '2', 'stroke-linecap': 'round',
                     'aria-hidden': 'true' }, [
          svg('path', { d: 'M6 6l12 12M18 6L6 18' }),
        ]),
      ]),
    ]),
    el('ul', { class: 'recap-lines' }, lines.map((line) => el('li', {}, [line]))),
    /*
      Outside the list: it counts how much was logged rather than reporting
      something that happened, so bulleting it alongside the findings gave it a
      weight it does not have.

      Silent at zero. "You logged something on 0 days of it" is the app opening
      a summary of her cycle by telling her she did not use it — on precisely
      the cycle where she was least inclined to, and where the recap has least
      to offer anyway. There is no version of that sentence worth showing.
    */
    recap.daysLogged > 0 && el('p', { class: 'hint-sm recap-foot', text:
      `You logged something on ${plural(recap.daysLogged, 'day')} of it.` }),
  ]);
}

/**
 * "Cycle: 30 days, 2 longer than usual" — or just the number, when there is
 * no history to compare against yet.
 * @param {string} label
 * @param {number} value
 * @param {number|null} usual
 */
function lengthLine(label, value, usual) {
  const diff = usual == null ? null : value - usual;
  const comparison =
    diff == null ? '.'
      : diff === 0 ? ', the same as usual.'
        : `, ${plural(Math.abs(diff), 'day')} ${diff > 0 ? 'longer' : 'shorter'} than usual.`;

  return el('span', {}, [
    el('strong', { class: 'num', text: `${value}-day ${label.toLowerCase()}` }),
    comparison,
  ]);
}

/**
 * How each kind of thing is worded.
 *
 * Without this the card said "Very low on 2 days", which is a mood label read
 * aloud with the fact that it is a mood stripped out. Each category gets the
 * phrasing that makes its labels into a sentence.
 *
 * @type {Record<string, (label: string) => string>}
 */
const NOTABLE_PHRASING = {
  moods: (label) => `Felt ${label.toLowerCase()}`,
  discharge: (label) => `${label} discharge`,
  activity: (label) => label,
  other: (label) => label,
  sex: (label) => label,
};

/**
 * "Cramps on 3 days, all around days 1–3."
 * @param {import('../domain/recap.js').NotableItem} item
 */
function notableLine(item) {
  const span = cluster(item.days);
  const where = !span ? ''
    : span.from === span.to
      ? `, on day ${span.from}`
      : `, all around days ${span.from}–${span.to}`;

  const phrase = NOTABLE_PHRASING[item.category] ?? ((/** @type {string} */ l) => l);

  return el('span', {}, [
    el('strong', { text: phrase(labelOf(item.id)) }),
    ` on ${plural(item.count, 'day')}${where}.`,
  ]);
}

/**
 * The phase, named in text under the ring.
 *
 * Not a card: it's a caption for the ring above it, and giving it a border
 * made it compete with the actual content below.
 * @param {import('../domain/phases.js').PhaseInfo} phase
 */
function phaseLine(phase) {
  /*
    The phase's own colour, handed to the block that names it.

    The four phases are the app's central idea and the colour that stands for
    each of them appeared in exactly two places: an arc on the ring, and an
    eight-pixel dot. Nothing connected the two. Washing the block that says
    "Ovulatory phase" in the same colour as the arc it belongs to is what makes
    the ring readable without a legend — you look at the words, you see the
    colour, and the arc on the ring means something.

    Kept to a wash rather than a fill: this sits under body text, and the
    colour has to stay a hint about which phase it is, not a surface the text
    has to fight.
  */
  return el('div', { class: 'phase-line', style: { '--phase': `var(${phase.token})` } }, [
    el('div', { class: 'phase-line-head' }, [
      el('span', {
        class: 'phase-dot',
        style: { background: `var(${phase.token})` },
        'aria-hidden': 'true',
      }),
      el('h3', { text: phase.heading }),
    ]),
    /*
      One line every day, and the why behind a tap.

      The paragraph that used to sit here was the same four lines on every
      visit, in the best position on the screen. A clamp with a button under
      it was tried and saved nothing. What works is shorter writing: the line
      says what she will notice, in a sentence, and the line itself opens the
      explanation, so there is no extra button to make room for. The hormone
      words stay, because knowing them is worth something, but they are
      explained by what they do to her rather than defined.
    */
    phase.more
      ? el('details', { class: 'phase-more' }, [
          el('summary', { class: 'hint' }, [
            phase.summary,
            el('span', { class: 'phase-more-cue', 'aria-hidden': 'true', text: ' Why?' }),
          ]),
          el('p', { class: 'phase-more-body', text: phase.more }),
        ])
      : el('p', { class: 'hint', text: phase.summary }),
  ]);
}

/**
 * The daily log area.
 *
 * Two states, and only two.
 *
 * Not logged yet: one button that starts the three-question check-in. That
 * replaced a row of chips, which was a shortcut for someone who already knows
 * what she wants to record — passive, and passive collection gets thin data.
 * Every insight in this app is only as good as what got logged, so the app
 * asks rather than waits.
 *
 * Already logged: what today holds, plus a way to add to it. No controls,
 * because the questions have been answered and asking again is noise.
 *
 * @param {import('../domain/model.js').DayLog|undefined} log
 * @param {DateKey} today
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} logs
 * @param {import('../domain/cycles.js').Cycle[]} cycles
 */
function logButton(log, today, logs, cycles) {
  // Water added a glass at a time from the strip below is not an answer.
  if (!log || onlyWater(log)) {
    return el('div', { class: 'log-cta' }, [
      el('button', {
        type: 'button',
        class: 'btn btn-block btn-lg',
        onclick: () => { haptic(); openCheckin(today); },
      }, ['Check in for today']),
      el('p', { class: 'hint-sm log-cta-summary', text: checkinPromise() }),
    ]);
  }

  /*
    The one line she did not already know.

    Everything above this is a receipt — she typed it fifteen seconds ago. This
    is the only part of the exchange that gives her something back, so it is
    what the check-in is actually for. Usually null, and on those days the app
    says nothing rather than padding.
  */
  const said = respondToCheckin({ log, logs, cycles, today });

  return el('div', { class: 'log-cta' }, [
    el('div', { class: 'today-logged data-zone' }, [
      el('span', { class: 'today-logged-tick', 'aria-hidden': 'true', text: '\u2713' }),
      el('div', { class: 'today-logged-text' }, [
        // A day where she checked in and nothing was happening is a real
        // answer, not an empty one — it records that she did not bleed, which
        // the cycle maths cares about. It just needs saying differently from a
        // day with three symptoms on it.
        el('p', { text: nothingRecorded(log)
          ? 'Checked in for today. Nothing to report.'
          : `Logged today: ${summariseLog(log)}` }),
        said && el('p', { class: 'today-said', text: said }),
      ]),
    ]),
    el('button', {
      type: 'button',
      class: 'btn btn-secondary btn-block',
      onclick: () => { haptic(); openLogSheet(today); },
    }, ['Add more']),
  ]);
}

/**
 * What the check-in button promises: how many questions, and roughly how long.
 * The count comes from the check-in itself so the two cannot drift apart.
 */
function checkinPromise() {
  const n = checkinQuestionCount();
  const words = ['Three', 'Four', 'Five', 'Six'];
  const count = words[Math.min(Math.max(n, 3), 6) - 3];
  const time = n <= 3 ? 'about fifteen seconds' : n === 4 ? 'about half a minute' : 'under a minute';
  return `${count} quick questions, ${time}.`;
}

/**
 * The last seven days, and whether each one got logged.
 *
 * A check-in you skipped used to be reachable only by going to the calendar,
 * finding the day, and opening the full diary — a wall of categories to answer
 * three questions with. So the missed days come to her instead: tap one and it
 * runs the same three questions it would have asked on the day.
 *
 * It stays on screen when everything is logged, rather than appearing only when
 * something is missing. A row of ticks is worth seeing, and a control that
 * moves around depending on how well you have been doing is a control you have
 * to re-find every time.
 *
 * Future days are not shown. Nothing about tomorrow can be answered yet, and a
 * tappable tomorrow invites logging a period that has not happened.
 *
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} logs
 * @param {Set<DateKey>} periodDays
 * @param {DateKey} today
 * @param {string|null} startedOn
 */
function weekStrip(logs, periodDays, today, startedOn) {
  const days = [];
  let missed = 0;

  /*
    Nothing before her first record counts as missed.

    "Missed" means she was using the app and did not answer. A day before she
    ever opened it is not a day she skipped — nobody was asking. Without this,
    a brand-new user's very first screen reads "6 days not logged — tap to
    catch up", which is a verdict delivered to someone who has not been given a
    chance to act, and it contradicts the distinction this function is built
    on two comments below.

    Reproduced on a fresh profile before fixing.

    The day she set up, when it is known. Onboarding asks when her last
    period started and stores those days as logs, so the earliest record put a
    new user's start four weeks back and the nag came straight back the moment
    she finished setting up. A period date she remembers is history, not a day
    she skipped. Installs from before `startedOn` existed fall back to the
    earliest record.
  */
  const everKnown = [...Object.keys(logs), ...periodDays].sort();
  const firstEver = startedOn ?? (everKnown.length ? everKnown[0] : today);

  for (let back = 6; back >= 0; back -= 1) {
    const key = addDays(today, -back);
    // A day with only water on it has had no questions answered, so it is
    // still waiting for its check-in: no tick, and part of the catch-up count.
    const stored = logs[key];
    const log = stored && !onlyWater(stored) ? stored : undefined;
    const isToday = key === today;

    /*
      Logged and missed are the real distinction — "logged" means she answered,
      "missed" means nobody knows, and a day with no log is not a day with
      nothing on it. Today is marked on top of whichever of those it is, rather
      than instead of them, so the current day stays findable once it is
      logged.
    */
    /*
      Before she started there is nothing to miss, so those days are plain,
      not dashed: on a brand-new phone the whole strip was dashed while it
      said "Nothing to catch up on", and dashed is also how the calendar
      draws a likely period.
    */
    const classes = ['week-day', log ? 'is-logged' : key < firstEver ? 'is-before' : 'is-missed'];
    if (isToday) classes.push('is-today');
    if (periodDays.has(key)) classes.push('is-period');

    // Today has not been missed, it just has not happened yet, so it is never
    // part of the catch-up count; nor is anything from before she started.
    if (!log && !isToday && key >= firstEver) missed += 1;

    const label = `${fmtRelative(key)}${
      log ? ', logged' : isToday ? ', not checked in yet' : ', not logged'}`;

    days.push(el('button', {
      type: 'button',
      class: classes.join(' '),
      'aria-label': label,
      onclick: () => {
        haptic();
        // Already answered: straight to the diary, because the three questions
        // have nothing left to ask. Not answered: the three questions.
        if (log) openLogSheet(key); else openCheckin(key);
      },
    }, [
      el('span', { class: 'week-day-dow', 'aria-hidden': 'true', text: DOW_MIN[dow(key)] }),
      el('span', { class: 'week-day-num', 'aria-hidden': 'true', text: String(dayOfMonth(key)) }),
      el('span', { class: 'week-day-mark', 'aria-hidden': 'true', text: log ? '✓' : '' }),
    ]));
  }

  return el('section', { class: 'week-strip', 'aria-label': 'The last seven days' }, [
    el('div', { class: 'week-strip-row' }, days),
    el('p', { class: 'hint-sm week-strip-note', text: missed
      ? `${plural(missed, 'day')} not logged. Tap to catch up.`
      // Not "every day this week is logged": today usually is not, and saying
      // so would be wrong for most of the day, every day.
      : 'Nothing to catch up on.' }),
  ]);
}


/**
 * Water so far today, with a glass added or taken away in one tap.
 *
 * The check-in asks once; this is for the rest of the day. It writes only the
 * water and never marks the day as checked in, so drinking something does not
 * cancel the questions that are still owed.
 *
 * Shown only when she has water switched on.
 *
 * @param {import('../domain/model.js').Settings} settings
 * @param {import('../domain/model.js').DayLog|undefined} log
 * @param {DateKey} today
 */
function waterStrip(settings, log, today) {
  if (!settings.askWater || !settings.onboarded) return null;

  const size = glassMl(settings);
  const name = (GLASS_SIZES.find((g) => g.ml === size)?.name ?? 'Glass');
  const noun = name.toLowerCase();
  const nouns = /s$/.test(noun) ? `${noun}es` : `${noun}s`;
  const water = log?.water ?? 0;
  const glasses = Math.round((water / size) * 10) / 10;

  /** @param {number} delta */
  const change = async (delta) => {
    haptic();
    const next = structuredClone(store.getLog(today));
    next.water = Math.max(0, next.water + delta);
    announce(next.water ? `${fmtWater(next.water, settings.unitWater)} of water today` : 'No water logged today');
    await store.putLog(next);
  };

  return el('section', { class: 'water-strip', 'aria-label': 'Water today' }, [
    el('div', { class: 'water-strip-text' }, [
      svg('svg', {
        class: 'water-strip-icon',
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
        html: '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
      }),
      el('div', {}, [
        el('p', { class: 'water-strip-label', text: 'Water today' }),
        el('p', { class: 'water-strip-total', text: water
          ? `${fmtWater(water, settings.unitWater)} \u00b7 ${glasses === 1 ? `1 ${noun}` : `${glasses} ${nouns}`}`
          : 'None yet' }),
      ]),
    ]),
    el('button', {
      type: 'button',
      class: 'water-btn water-btn-minus',
      'data-water': 'remove',
      'aria-label': `Remove a ${noun} of water`,
      disabled: water <= 0,
      onclick: () => { void change(-size); },
    }, ['\u2212']),
    el('button', {
      type: 'button',
      class: 'water-btn water-btn-add',
      'data-water': 'add',
      'aria-label': `Add a ${noun} of water`,
      onclick: () => { void change(size); },
    }, [`+ ${name}`]),
  ]);
}

/* ── Pieces ─────────────────────────────────────────────────────────────── */

/**
 * @param {string} name
 * @param {DateKey} today
 */
function greeting(name, today) {
  const hour = new Date().getHours();
  const part = hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening';
  return el('div', { class: 'today-greeting' }, [
    el('p', { class: 'hint-sm', text: fmtRelative(today).toUpperCase() }),
    el('h2', { text: name ? `${part}, ${name}` : `Good ${part.toLowerCase()}` }),
  ]);
}

/**
 * The big number in the ring. Flips between counting to ovulation and counting
 * to the period, the way Flo's does.
 * @param {import('../domain/predict.js').Prediction} prediction
 */
function ringHeadline(prediction) {
  // Not "not enough data", which is what this fell through to: there is
  // plenty of data, and the forecast has been stopped on purpose.
  if (prediction.expecting) return { value: '–', caption: 'predictions paused' };

  /*
    Nothing to count down to. What goes in the middle depends on why.

    A dormant record supports no number at all. An absent period does: she has
    been logging, so "128 days since your period" is a measurement she made,
    and it is the single most relevant thing on the screen. Blanking it to a
    dash threw away her own observation and told her the app had lost the
    thread.
  */
  if (prediction.stale) {
    if (prediction.staleReason === 'absent' && prediction.daysSinceStart != null) {
      return {
        value: String(prediction.daysSinceStart),
        caption: 'days since your period',
      };
    }
    return { value: '–', caption: 'no recent period logged' };
  }

  if (prediction.isLate && prediction.daysLate != null) {
    return {
      value: String(prediction.daysLate),
      caption: prediction.daysLate === 1 ? 'day late' : 'days late',
    };
  }

  /*
    Past the estimate and still inside her own spread. Before lateness was
    measured from the window this state could not happen, and the countdown
    below would render it as "−2 days to your period".

    The estimate day itself keeps its own line. "Today, period expected" is
    more use than "due, any day now", and it is the message this ring has
    always shown on that day.
  */
  if (prediction.withinWindow) {
    return prediction.daysUntilPeriod === 0
      ? { value: 'Today', caption: 'period expected' }
      : { value: 'Due', caption: 'any day now' };
  }

  const today = todayKey();

  // Count to ovulation while it's still ahead of us.
  if (prediction.showFertility && prediction.ovulation && prediction.ovulation > today) {
    const days = daysBetween(today, prediction.ovulation);
    if (days <= 10) {
      return {
        value: String(days),
        caption: days === 1 ? 'day to ovulation' : 'days to ovulation',
      };
    }
  }

  if (prediction.daysUntilPeriod != null) {
    const days = prediction.daysUntilPeriod;
    if (days === 0) return { value: 'Today', caption: 'period expected' };
    return {
      value: String(days),
      caption: days === 1 ? 'day to your period' : 'days to your period',
    };
  }

  return { value: '–', caption: 'not enough data' };
}

/**
 * The ranked moments, worked out again only when her data has changed.
 *
 * Today redraws on every store change — a dismissed card, a theme switch, a
 * glass of water — and the analyses behind these moments read her whole
 * history. The logs and period days are replaced, never mutated, so their
 * identity says whether anything they hold has changed.
 */
/** @type {{logs: object|null, periods: object|null, key: string, value: import('../domain/foryou.js').Moment[]}} */
let momentCache = { logs: null, periods: null, key: '', value: [] };

/**
 * @param {Object} input
 * @param {import('../domain/phases.js').PhaseInfo} input.phase
 * @param {import('../domain/predict.js').Prediction} input.prediction
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} input.logs
 * @param {import('../domain/cycles.js').Cycle[]} input.cycles
 * @param {import('../domain/model.js').Settings} input.settings
 * @param {DateKey} input.today
 */
function cachedMoments({ phase, prediction, logs, cycles, settings, today }) {
  const hour = new Date().getHours();
  const periods = store.getState().periodDays;
  const key = `${today}|${hour >= 15}|${phase.id}|${settings.mode}|${settings.showFertility}`;
  if (momentCache.logs === logs && momentCache.periods === periods && momentCache.key === key) {
    return momentCache.value;
  }
  const value = momentsFor({ today, logs, cycles, prediction, settings, hour, phase: phase.id });
  momentCache = { logs, periods, key, value };
  return value;
}

/**
 * One thing worth knowing, chosen for her rather than for her phase.
 *
 * This was "Worth knowing": a sideways carousel of three general articles,
 * picked by phase and rotated at random — the same paragraph about luteal
 * phases to everyone on day twenty, and a scroller nobody scrolls. It now
 * reads the same ranked list as the end of the check-in, and shows the single
 * most useful thing that is not already on this screen: something new in
 * Insights, something about what she logged, or a tip keyed to it. The
 * timing and the "coming up" moments are left out because the cards above
 * already say them.
 *
 * When none of those applies, one tip for where she is in her cycle, so the
 * slot is never empty filler and never a wall of three. "Not useful" hides a
 * moment for good.
 *
 * @param {Object} input
 * @param {import('../domain/phases.js').PhaseInfo} input.phase
 * @param {import('../domain/predict.js').Prediction} input.prediction
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} input.logs
 * @param {import('../domain/cycles.js').Cycle[]} input.cycles
 * @param {import('../domain/model.js').Settings} input.settings
 * @param {DateKey} input.today
 */
function forYouCard({ phase, prediction, logs, cycles, settings, today }) {
  const dismissed = new Set(settings.forYouDismissed);
  // Not what the end of today's check-in has just said, a minute ago.
  const saidToday = (/** @type {string} */ id) => settings.forYouSeen[id] === today;
  let moment = cachedMoments({ phase, prediction, logs, cycles, settings, today })
    .find((m) => (m.kind === 'finding' || m.kind === 'logged' || m.kind === 'tip')
      && !dismissed.has(m.id) && !saidToday(m.id));

  if (!moment) {
    const tip = pick({
      phase: phase.id,
      cycleDay: prediction.cycleDay,
      loggedToday: [],
      showFertility: prediction.showFertility,
      dateSeed: today,
      patternsReady: prediction.cyclesLogged >= MIN_CYCLES_FOR_PATTERN,
      limit: 6,
    }).find((t) => !dismissed.has(`tip:${t.id}`) && !saidToday(`tip:${t.id}`));
    if (!tip) return null;
    moment = {
      id: `tip:${tip.id}`, kind: 'tip', icon: '🎀', text: `${tip.title}. ${tip.body}`,
      anchor: null, weight: 1, cooldown: 14,
    };
  }
  const m = moment;

  // The quiet tier, like the tips it replaced: something to read, not an
  // answer to "when is my period", so it must not be drawn like one.
  return el('section', { class: 'foryou-card', 'aria-label': 'For you' }, [
    el('h3', { class: 'section-label', text: 'For you' }),
    el('div', { class: 'foryou-card-body' }, [
      momentIcon(m.icon, 'foryou-icon'),
      el('p', { class: 'foryou-text', text: m.text }),
    ]),
    el('div', { class: 'card-actions' }, [
      m.anchor ? el('button', {
        type: 'button', class: 'btn-link',
        onclick: () => {
          haptic();
          store.setView('insights');
          const anchor = /** @type {string} */ (m.anchor);
          setTimeout(() => document.getElementById(anchor)
            ?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350);
        },
      }, ['See it in Insights']) : null,
      el('button', {
        type: 'button', class: 'btn-link foryou-dismiss',
        onclick: () => {
          haptic();
          store.updateSettings({ forYouDismissed: [...settings.forYouDismissed, m.id] });
        },
      }, ['Not useful']),
    ]),
  ]);
}


/** @param {import('../domain/predict.js').Prediction} prediction */
function nextPeriodCard(prediction) {
  if (!prediction.nextPeriod) return null;
  const { start } = prediction.nextPeriod;
  const window = prediction.startWindow;

  /*
    The headline is the window the period could *start* in, not the span it
    might cover once it does.

    It used to be the latter — start plus average period length — which reads
    at a glance as "somewhere in here" while saying nothing about the start,
    and which was exactly as wide for a metronome-regular cycle as for a wildly
    irregular one. The bleed length is a real thing to know and it is still
    here, one line down, where it is a fact about the period rather than a
    claim about the forecast.
  */
  /*
    The heading has to say which question the big number answers.

    Headed plainly "Next period", a headline of 28 Aug – 1 Sep reads as the
    days she will bleed on — and then the line below it named a *different*
    range, 30 Aug to 3 Sep, for the days she will actually bleed on. Two date
    ranges one line apart, both true, answering questions nobody had been told
    apart. Saying "starts" costs a word and removes the collision.

    "Give or take 2 days" went with it: the window is exactly the estimate plus
    or minus that number, so once the headline is labelled as the start window
    the phrase is the headline said twice.
  */
  return el('div', { class: 'card data-zone' }, [
    el('h3', { text: window ? 'Next period starts' : 'Next period' }),
    el('p', { class: 'big-value num', text: window
      ? `${fmtDayMonth(window.from)} – ${fmtDayMonth(window.to)}`
      : fmtDayMonth(start) }),
    /*
      One date under the window: the likeliest start. The bleed span ("so
      bleeding around 9 to 13 Oct") was a second date range under the first,
      on the screen's busiest card, answering a question nobody asks the week
      before (PRODUCT.md, U8). The calendar draws those days.
    */
    window ? el('p', { class: 'hint-sm', text: `Most likely ${DOW_LONG[dow(start)]} ${fmtDayMonth(start)}.` }) : null,
    confidenceLine(prediction),
  ]);
}

/**
 * How much to trust the prediction above, as a line rather than a banner.
 *
 * This used to be a full-width coloured alert of its own, which gave a footnote
 * the same visual weight as the forecast it was describing. It still never
 * hides — a prediction without its confidence is the dishonest version.
 *
 * @param {import('../domain/predict.js').Prediction} prediction
 */
function confidenceLine(prediction) {
  /** @type {Record<string, string>} */
  const copy = {
    none: 'No cycles logged yet, so this is only your stated average.',
    low: `Low confidence, based on ${plural(prediction.cyclesLogged, 'complete cycle')}.`,
    medium: `Reasonable confidence, based on ${plural(prediction.cyclesLogged, 'complete cycle')}.`,
    high: `Good confidence, based on ${plural(prediction.cyclesLogged, 'complete cycle')}` +
      (prediction.recalibrated ? ' and re-anchored to your new cycle length.' : '.'),
  };

  return el('p', {
    class: `confidence confidence-${prediction.confidence}`,
    text: copy[prediction.confidence],
  });
}

/**
 * What she usually gets before her period, while it is still ahead of her.
 *
 * The Patterns card in Insights already knew this, and it stayed there: true,
 * and only ever read by someone who went looking. This puts it on the screen
 * she opens, in the few days when it is useful — see `heads-up.js` for when a
 * pattern counts and why it is counted back from the period.
 *
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} logs
 * @param {import('../domain/cycles.js').Cycle[]} cycles
 * @param {import('../domain/predict.js').Prediction} prediction
 */
function headsUpCard(logs, cycles, prediction) {
  if (prediction.stale || prediction.expecting) return null;
  const due = headsUpToday(premenstrualPatterns(logs, cycles), prediction).slice(0, 3);
  if (!due.length) return null;

  /** @param {import('../domain/heads-up.js').PremenstrualPattern} p */
  const name = (p) => (p.kind === 'custom' ? p.id : labelFor(p.kind, p.id));

  return el('div', { class: 'card data-zone' }, [
    el('h3', { text: 'Coming up for you' }),
    el('ul', { class: 'heads-up-list' }, due.map((p) => el('li', {}, [
      el('strong', { text: name(p) }),
      el('span', { class: 'hint-sm', text:
        `Usually from about ${plural(p.typicalBefore, 'day')} before your period · `
        + `${p.cyclesWith} of your last ${p.cyclesTotal} cycles` }),
    ]))),
    el('p', { class: 'hint-sm', text:
      'Based on what you’ve logged. Not a prediction for this month.' }),
  ]);
}

/**
 * What the app says once she has logged a positive pregnancy test.
 *
 * The forecast is suppressed upstream, and something has to stand where it
 * was — a card that simply vanishes reads as the app breaking at the exact
 * moment she is paying most attention to it.
 *
 * Three rules for the words here. It does not tell her she is pregnant: a home
 * test is her information and a clinician's to confirm, not an app's to
 * announce. It does not congratulate her, because a positive test is not
 * always good news and a tracker cannot know which this is. And it does not ask
 * her to confirm, change a mode, or clear anything — logging a period is the
 * only action in the app, and it already works, for a continuing pregnancy and
 * for an early loss alike.
 *
 * What is left is the plain mechanical fact: the countdown is built on a period
 * coming, so it has stopped.
 *
 * @param {import('../domain/predict.js').Prediction} prediction
 */
function expectingCard(prediction) {
  return el('div', { class: 'card data-zone' }, [
    el('h3', { text: 'Predictions are paused' }),
    prediction.cycleDay != null
      ? el('p', { class: 'big-value num', text: `Day ${prediction.cycleDay}` })
      : null,
    el('p', { class: 'hint-sm', text:
      'You logged a positive pregnancy test this cycle. Kittycal’s dates all '
      + 'count down to your next period, so it has stopped giving them.' }),
    el('p', { class: 'hint-sm', text:
      prediction.cycleDay != null
        ? 'The day count above runs from your last period, which is what a '
          + 'doctor or midwife will ask for. It’s worth confirming a home test '
          + 'with them.'
        : 'It’s worth confirming a home test with a doctor or midwife.' }),
    el('p', { class: 'hint-sm', text:
      'Keep logging whatever you like. If you mark a period, the forecast '
      + 'picks back up on its own.' }),
  ]);
}

/**
 * What to say when the history has simply stopped.
 *
 * Every prediction hangs off the last period she logged, so once that is
 * months old the whole screen becomes confident fiction. Before this existed,
 * coming back after a year showed "Day 431", "402 days late", "Luteal phase",
 * a fertile window from the previous summer, and "Good confidence — based on
 * 5 complete cycles".
 *
 * Nobody's period is 402 days late. The number was arithmetic, not a fact
 * about her body, and presenting it as one is the kind of thing that would
 * frighten someone opening a period tracker after a gap.
 *
 * So it says the plain thing instead, and asks for the one piece of
 * information that makes everything work again.
 *
 * @param {import('../domain/predict.js').Prediction} prediction
 */
function staleCard(prediction) {
  const days = prediction.daysSinceStart ?? 0;
  const months = Math.round(days / 30);

  /*
    Two situations, one of which this card used to get badly wrong.

    "Too far back to predict from \u2014 mark your most recent period" is the right
    thing to say to someone who put the app down in March. Said to someone who
    checked in this morning it is false and it is rude: she has marked every
    period she has had, and there simply has not been one. The app was blaming
    her records for its own inability to forecast, at the point in her life when
    a period stopping is the observation that matters most.

    So the ask changes with the reason. Dormant gets a way back in. Absent gets
    the plain fact, and a pointer at a clinician rather than at the calendar \u2014
    the ACOG flag below this card is already saying the same thing, and this one
    no longer contradicts it.
  */
  if (prediction.staleReason === 'absent') {
    return el('div', { class: 'card data-zone' }, [
      el('h3', { text: 'No period logged for a while' }),
      el('p', { class: 'big-value num', text: plural(days, 'day') }),
      el('p', { class: 'hint-sm', text:
        'Since your last one started. Your records are fine. There’s just ' +
        'nothing to predict from until the next one, so the forecast is ' +
        'paused. Keep logging as usual and it picks straight back up.' }),
    ]);
  }

  return el('div', { class: 'card data-zone' }, [
    el('h3', { text: 'Let\u2019s pick this back up' }),
    el('p', { class: 'hint-sm', text:
      `Your last logged period was ${plural(months, 'month')} ago, which is too ` +
      'far back to predict from. Mark when your most recent period started and ' +
      'predictions start working again.' }),
    el('button', {
      type: 'button',
      class: 'btn',
      style: { marginTop: 'var(--sp-3)' },
      onclick: () => {
        haptic();
        store.setUi({ view: 'calendar', periodEditMode: true });
      },
    }, ['Mark my last period']),
  ]);
}

/**
 * Past the estimate, still inside her own variation.
 *
 * This state had no card because it had no existence: anything past the
 * predicted date was late. For a cycle that runs 26 to 48 days that meant the
 * app called her late for most of the month, every month. Here the window it
 * already drew is doing the talking, and the offer to log is the same one the
 * late card makes, because the useful action is identical.
 *
 * @param {import('../domain/predict.js').Prediction} prediction
 */
function dueCard(prediction) {
  const window = prediction.startWindow;

  return el('div', { class: 'card data-zone' }, [
    el('h3', { text: 'Your period is due' }),
    el('p', { class: 'big-value num', text: window
      ? `${fmtDayMonth(window.from)} \u2013 ${fmtDayMonth(window.to)}`
      : 'Any day now' }),
    el('p', { class: 'hint-sm', text: window
      ? 'You’re inside the window your own cycles point to, so this is on ' +
        'time, not late.'
      : 'Around now, going by your average.' }),

    el('button', {
      type: 'button',
      class: 'btn',
      style: { marginTop: 'var(--sp-3)' },
      onclick: () => { haptic(); openCheckin(todayKey()); },
    }, ['It started today']),

    confidenceLine(prediction),
  ]);
}

/**
 * Lateness is a first-class state, not a silently redrawn prediction. The copy
 * stays factual and explicitly avoids speculating about why.
 * @param {import('../domain/predict.js').Prediction} prediction
 */
function lateCard(prediction) {
  const days = prediction.daysLate ?? 0;
  return el('div', { class: 'card data-zone' }, [
    el('h3', { text: 'Your period is late' }),
    el('p', { class: 'big-value num', text: plural(days, 'day') }),
    /*
      The count is days past the *window*, not past the estimate, so the
      sentence has to name the window or the number looks wrong against the
      date sitting above it.
    */
    el('p', { class: 'hint-sm', text:
      (prediction.startWindow
        ? `Past the ${fmtDayMonth(prediction.startWindow.from)} – ` +
          `${fmtDayMonth(prediction.startWindow.to)} window your cycles point at. `
        : (prediction.nextStart ? `Expected around ${fmtDayMonth(prediction.nextStart)}. ` : '')) +
      'Stress, travel, illness or a change in sleep can all shift a cycle. ' +
      'Kittycal will update once you log your next period.' }),

    /*
      The card said "will update once you log your next period" and gave her no
      way to do it — a dead end at the one moment the app is actively waiting
      on the single most important thing it records.

      It opens the check-in rather than marking the day outright. One tap would
      be faster, but it would have to invent an intensity she has not given,
      and this is exactly the field where putting words in her mouth is worst.
      The check-in opens on "Any bleeding today?", so the answer is the very
      next tap.
    */
    el('button', {
      type: 'button',
      class: 'btn',
      style: { marginTop: 'var(--sp-3)' },
      onclick: () => { haptic(); openCheckin(todayKey()); },
    }, ['It started today']),

    confidenceLine(prediction),
  ]);
}

/**
 * @param {import('../domain/predict.js').Prediction} prediction
 * @param {DateKey} today
 * @param {'cycle'|'conceive'} mode
 */
function fertileCard(prediction, today, mode) {
  if (!prediction.fertileWindow || !prediction.ovulation) return null;
  const chance = conceptionChance(prediction, today);

  /*
    Past the window, the same card was a lie of tense.

    The heading said "Fertile window" over a date range that had already been
    and gone — on the third of August it read "Fertile window / 22 Jul - 28
    Jul", which scans as something upcoming. The information is still worth
    keeping: knowing roughly when ovulation was is what makes the rest of the
    luteal phase legible. Only the framing was wrong.
  */
  const passed = prediction.fertileWindow.end < today;

  /*
    Once it has passed, and she is not trying to conceive, it goes.

    It used to shrink to a line ("20 Sep - 26 Sep, passed. Today: low chance
    of getting pregnant") and stay for two weeks. Nothing on it changed a plan:
    the phase line already says she is past ovulation, the calendar still
    shades the window for anyone who wants the dates, and "low chance today",
    said every day, reads as contraception advice the app explicitly does not
    give (PRODUCT.md, U6). Trying to conceive, the full card stays: there it is
    the answer to her main question.
  */
  if (passed && mode === 'cycle') return null;

  return el('div', { class: 'card data-zone' }, [
    el('h3', { text: passed ? 'Fertile window has passed' : 'Fertile window' }),
    el('p', { class: 'big-value num', text:
      `${fmtDayMonth(prediction.fertileWindow.start)} – ${fmtDayMonth(prediction.fertileWindow.end)}` }),
    el('p', { class: 'hint-sm', text: passed
      ? `Ovulation was estimated at ${fmtDayMonth(prediction.ovulation)}. `
        + `Today: ${chance.label.toLowerCase()}.`
      : `Ovulation estimated ${fmtDayMonth(prediction.ovulation)}. Today: ${chance.label.toLowerCase()}.` }),
    /*
      Where the luteal length came from.

      This number sets the whole window, and until now it was a Settings field
      defaulting to the population average that nothing ever checked against
      her. When her own confirmed ovulations can supply it, the card says so —
      because "measured from your own cycles" and "we assumed fourteen" deserve
      different amounts of trust, and only one of them was ever on offer.
    */
    prediction.lutealMeasured ? el('p', { class: 'hint-sm', text:
      `Ovulation is placed ${plural(prediction.lutealDays, 'day')} before your `
      + `period, measured from ${plural(prediction.lutealSamples, 'cycle')} where `
      + 'a test or your temperature confirmed it.' })
      /*
        Where the number came from, when it was not measured.

        The card used to say this only when the luteal length had been measured,
        and nothing in the common case where it was the population average —
        so the silence belonged to the guess, and silence on a card like this
        reads as confidence. Luteal phases run from about ten to sixteen days;
        at eleven, both of the window's peak days are wrong.

        One line, in both modes. This card used to carry the whole pitch — two
        paragraphs and two buttons — every day, which in conceive mode sat
        directly above the "Has ovulation happened?" card saying the same thing
        in different words, and in cycle mode asked someone who is not trying
        to conceive to start buying ovulation tests. The pitch lives with the
        card it belongs to now (`ovulationSignalCard`), and cycle mode gets a
        single quiet way in.
      */
      : el('div', {}, [
        el('p', { class: 'hint-sm', text: prediction.lutealSamples === 1
          ? `Placed ${plural(prediction.lutealDays, 'day')} before your period. `
            + 'That’s still the average. One of your cycles is measured, and one more means Kittycal uses yours.'
          : `Placed ${plural(prediction.lutealDays, 'day')} before your period. `
            + 'That’s an average, not measured from you, so yours could sit a few days either side.' }),
        mode === 'cycle' && el('button', {
          type: 'button',
          class: 'btn-link',
          text: 'Track your temperature',
          onclick: () => { haptic(); openLogSheet(today, { openSection: 'Measurements' }); },
        }),
      ]),

    prediction.fertileWidened && el('div', { class: 'alert alert-warn', style: { marginTop: 'var(--sp-3)' } }, [
      el('span', { class: 'alert-icon', text: '!', 'aria-hidden': 'true' }),
      el('div', { text:
        'This window is wide on purpose. There isn’t enough cycle history yet ' +
        'to narrow it down.' }),
    ]),
  ]);
}




/**
 * What her own observations say about ovulation this cycle — the double check.
 *
 * Only in conceive mode, because it is the one question that mode exists to
 * answer and it is noise in the other. Every fertile window elsewhere in the
 * app is arithmetic: next period minus luteal length. This card is the
 * opposite — nothing here is predicted, all of it is something she recorded.
 *
 * It reports both signals rather than just the winner. A peak test says the
 * surge happened; a thermal shift says the progesterone rise did. Either alone
 * is weaker than both agreeing, which is why sympto-thermal methods use two,
 * and when they disagree the honest output is to show both rather than quietly
 * pick one and present it as settled.
 *
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} logs
 * @param {import('../domain/cycles.js').Cycle[]} cycles
 * @param {DateKey} today
 */
function ovulationSignalCard(logs, cycles, today) {
  const signals = cycleSignals(logs, cycles[cycles.length - 1] ?? null, today);
  if (!signals) return null;

  const { confirmed, source, peakTest, shift, eggWhite, corroborated } = signals;

  // Nothing recorded yet this cycle. Say what would answer it rather than
  // showing an empty card.
  if (!confirmed && !eggWhite) {
    /*
      The one place the ask lives in conceive mode, and it can be acted on
      here. It said what would date ovulation and then left her to find the
      fields: four taps, in a drawer called Measurements, behind "Add more".
    */
    return el('div', { class: 'card data-zone' }, [
      el('h3', { text: 'Has ovulation happened?' }),
      el('p', { class: 'hint-sm', text:
        'Nothing logged this cycle can date it yet. A positive ovulation ' +
        'test, or a temperature taken each morning, turns the estimate above ' +
        'into something observed. After two cycles, Kittycal can place your ' +
        'window from your own body instead of the average.' }),
      el('div', { class: 'card-actions' }, [
        el('button', {
          type: 'button',
          class: 'btn btn-secondary',
          text: 'Add a temperature',
          onclick: () => { haptic(); openLogSheet(today, { openSection: 'Measurements' }); },
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-secondary',
          text: 'Add a test result',
          onclick: () => { haptic(); openLogSheet(today, { openSection: 'Tests' }); },
        }),
      ]),
    ]);
  }

  return el('div', { class: 'card data-zone' }, [
    el('h3', { text: 'Has ovulation happened?' }),
    el('p', { class: 'big-value num', text: confirmed
      ? `Around ${fmtDayMonth(confirmed)}`
      : 'Not yet dated' }),

    /*
      Four states, not two.

      The card originally had a branch for each signal on its own and one for
      the two agreeing, which read correctly right up until both were present
      and disagreed — it then said "a temperature taken each morning would
      corroborate it" directly above a temperature rise it had just listed.
      Suggesting she do the thing she has already done, while quietly ignoring
      that it points somewhere else, is the failure this card exists to avoid.
    */
    confirmed && el('p', { class: 'hint-sm', text: corroborated
      ? 'Your test and your temperature both point to that day, within two days ' +
        'of each other. That’s as strong as your own data gets.'
      : (peakTest && shift)
        ? 'Your test and your temperature are more than two days apart, so ' +
          'this uses the test. It sees the surge directly, while a ' +
          'temperature rise is only a clue. Both are listed below.'
        : source === 'test'
          ? 'From a positive ovulation test. A temperature taken each morning ' +
            'would back it up.'
          : 'From a sustained temperature rise. A bad night’s sleep or a fever ' +
            'can cause one, so an ovulation test would back it up.' }),

    el('ul', { class: 'flag-list' }, [
      peakTest && el('li', { text: `Peak test on ${fmtDayMonth(peakTest)}` }),
      shift && el('li', { text: `Temperature rise from ${fmtDayMonth(shift)}` }),
      // Mucus is shown and never used to date anything: it marks the fertile
      // stretch approaching ovulation, not the event.
      eggWhite && el('li', { text:
        `Egg-white discharge on ${fmtDayMonth(eggWhite)}. It marks the fertile ` +
        'stretch, not ovulation itself.' }),
    ].filter(Boolean)),
  ]);
}

/**
 * Where she is in the pack, and which days have nothing on them.
 *
 * Absent entirely unless she has told Settings there is a pack — this is not
 * a question the daily loop should be asking of the two-thirds of users it
 * does not apply to.
 *
 * The wording is the point. It says days are *not marked*, never that pills
 * were missed: the app knows what is in its own records and nothing about what
 * she swallowed, and frightening someone about a pill she actually took is a
 * worse failure than saying nothing. What to do about a genuinely missed one
 * is the leaflet's job, and the card says so rather than improvising medical
 * advice.
 *
 * @param {import('../domain/model.js').Settings} settings
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} logs
 * @param {DateKey} today
 */
function packCard(settings, logs, today) {
  const position = packPosition(settings, today);
  if (!position) return null;

  const unmarked = unmarkedDays(logs, settings, today);
  const takenToday = logs[today]?.pillTaken === true;

  return el('div', { class: 'card data-zone' }, [
    el('h3', { text: 'Your pack' }),
    el('p', { class: 'big-value num', text: describePack(position) ?? '' }),
    /*
      Counted from tomorrow, because the headline above already counts today.

      `left` includes today, so under "Pill 10 of 21" this said "12 days of
      this pack left" — correct, and unreadable: the two numbers on screen
      invite 21 − 10, which is 11, and there was nothing to say the 12 had
      counted today twice. Naming the pills still to come after this one
      leaves the arithmetic where she can check it.

      A continuous pack has no break, and "then 0 days off" under a regimen
      labelled "Every day, no break" is the card contradicting the setting
      that drew it.
    */
    el('p', { class: 'hint-sm', text: position.active
      ? (position.left > 1
        ? `${plural(position.left - 1, 'more pill')} after today`
        : 'Last pill of the pack') +
        (position.breakDays
          ? `, then ${plural(position.breakDays, 'day')} off.`
          : ', then straight on to the next.')
      : `${plural(position.total - position.day + 1, 'day')} until the next pack.` }),

    position.active && !takenToday && el('button', {
      type: 'button',
      class: 'btn',
      style: { marginTop: 'var(--sp-3)' },
      onclick: () => { haptic(); openCheckin(today); },
    }, ['Mark today']),

    unmarked.length ? el('div', { class: 'alert alert-info',
      style: { marginTop: 'var(--sp-3)' } }, [
      el('span', { class: 'alert-icon', text: 'i', 'aria-hidden': 'true' }),
      el('div', { text:
        `Nothing marked on ${unmarked.map(fmtDayMonth).join(', ')}. That may just ` +
        'mean you didn’t open the app. Kittycal only knows what you’ve logged. ' +
        'If you think you did miss one, the leaflet in the packet says ' +
        'what to do.' }),
    ]) : null,
  ]);
}

/**
 * ACOG-based prompts. Framed as things worth raising with a doctor, never as
 * findings — this is not a screening tool and doesn't pretend to be.
 * @param {import('../domain/cycles.js').Cycle[]} cycles
 * @param {DateKey} today
 * @param {import('../domain/predict.js').Prediction} prediction
 * @param {Record<DateKey, import('../domain/model.js').DayLog>} logs
 */
function acogCards(cycles, today, prediction, logs) {
  const flags = evaluate({
    cycleLengths: cycleLengths(cycles),
    periodLengths: periodLengths(cycles, today),
    daysSinceLastPeriod: prediction.lastStart ? daysBetween(prediction.lastStart, today) : null,
    spotting: spottingBetweenPeriods(logs, cycles),
    explained: prediction.pregnancyTest === 'positive',
    age: ageFrom(store.getState().settings.birthYear, today),
  });

  if (!flags.length) return [];

  return [
    el('div', { class: 'card data-zone' }, [
      el('h3', { text: 'Worth mentioning to a doctor' }),
      el('p', { class: 'hint-sm', text:
        'These come from your own logs, compared with typical ranges published ' +
        'by ACOG. They aren’t a diagnosis or a cause for alarm. They’re just ' +
        'worth running past a professional.' }),
      el('ul', { class: 'flag-list' }, flags.map((flag) =>
        el('li', {}, [
          el('strong', { text: flag.title }),
          el('span', { class: 'hint-sm', text: flag.detail }),
        ]),
      )),
    ]),
  ];
}


/**
 * A factual one-liner about what's recorded. Deliberately no praise and no
 * commentary — the app doesn't have an opinion about her day.
 * @param {import('../domain/model.js').DayLog} log
 */
function summariseLog(log) {
  /** @type {string[]} */
  const bits = [];
  if (log.flow !== 'none') bits.push(labelFor('flow', log.flow).toLowerCase());

  /*
    Named, not counted. This used to say "medium and 2 entries", which is the
    app telling her it has two things and declining to say what — she has to
    open the diary to find out something she recorded thirty seconds ago.
    Three names fit comfortably on one line; past that it counts the remainder
    rather than wrapping to a paragraph.
  */
  const named = loggedIds(log).map((id) => labelOf(id).toLowerCase());
  if (named.length <= 3) bits.push(...named);
  else bits.push(...named.slice(0, 2), `${named.length - 2} more`);

  // Sleep is part of the check-in now, so the line that confirms the
  // check-in says it; water has its own strip right below.
  // Rounded: an imported or restored file can carry any number of decimals.
  if (log.sleep != null) bits.push(`${Math.round(log.sleep * 10) / 10}h sleep`);
  if (log.bbt != null) bits.push('temperature');
  if (log.notes.trim()) bits.push('a note');
  return bits.length ? `${listJoin(bits)}.` : 'You can add to it any time.';
}

function disclaimerNote() {
  return el('p', { class: 'hint-sm', style: { 'text-align': 'center', 'margin-top': 'var(--sp-4)' }, text:
    'Predictions are estimates from your own logs. Not contraception, and not ' +
    'medical advice.' });
}

/** @param {string} name */
function emptyState(name) {
  return el('div', { class: 'empty' }, [
    spotArt('calendar'),
    el('h3', { text: name ? `Hi ${name}!` : 'Nothing logged yet' }),
    el('p', { text:
      'Mark your last period on the calendar and Kittycal can start working ' +
      'out your cycle. A rough guess is enough.' }),
    el('button', {
      type: 'button',
      class: 'btn',
      text: 'Open the calendar',
      onclick: () => { haptic(); store.setView('calendar'); },
    }),
  ]);
}
