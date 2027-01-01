// Pure helpers (no DOM, no network) so they can be unit tested with `node tests/logic.test.js`.
// All dates are ISO strings "YYYY-MM-DD" and use UTC arithmetic, so daylight saving can't shift a day.

// Spending fortnights start on a shop day, the Wednesday before each plan fortnight (Thu to Wed).
export const BUDGET_ANCHOR = "2026-11-18";

const DAY_MS = 86400000;

function toUTC(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUTC(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDaysISO(iso, n) {
  return fromUTC(toUTC(iso) + n * DAY_MS);
}

export function diffDays(aISO, bISO) {
  return Math.round((toUTC(aISO) - toUTC(bISO)) / DAY_MS);
}

/* ---------- spend ---------- */

// The 14-day spending window containing `iso`. offset moves whole fortnights (-1 = previous).
export function fortnightFor(iso, offset = 0, anchor = BUDGET_ANCHOR) {
  const k = Math.floor(diffDays(iso, anchor) / 14) + offset;
  const start = addDaysISO(anchor, k * 14);
  return { start, end: addDaysISO(start, 13) };
}

export function summariseSpend(entries, fortnight, target, todayISO) {
  const inWindow = entries.filter((e) => e.spent_on >= fortnight.start && e.spent_on <= fortnight.end);
  const cents = inWindow.reduce((sum, e) => sum + Math.round(Number(e.amount) * 100), 0);
  const total = cents / 100;
  const byStore = {};
  for (const e of inWindow) {
    byStore[e.store] = (byStore[e.store] || 0) + Math.round(Number(e.amount) * 100);
  }
  for (const k of Object.keys(byStore)) byStore[k] /= 100;
  const isCurrent = todayISO >= fortnight.start && todayISO <= fortnight.end;
  const dayNumber = isCurrent ? diffDays(todayISO, fortnight.start) + 1 : null;
  const daysLeft = isCurrent ? 14 - dayNumber : null;
  // Straight-line pace: what you'd have spent by now if spending were even across the 14 days.
  const paceTarget = isCurrent ? Math.round(((target * dayNumber) / 14) * 100) / 100 : null;
  return {
    entries: inWindow,
    total,
    remaining: Math.round((target - total) * 100) / 100,
    pct: target > 0 ? Math.min(100, Math.round((total / target) * 100)) : 0,
    over: total > target,
    byStore,
    isCurrent,
    dayNumber,
    daysLeft,
    paceTarget,
  };
}

/* ---------- night runs and the freezer ---------- */

// Runs of consecutive calendar days rostered "N", starting from `fromISO` (a run already
// under way still counts, from today). roster is { "YYYY-MM-DD": "N" | "D" | ... }.
export function nightRuns(roster, fromISO, horizonDays = 90) {
  const runs = [];
  let current = null;
  for (let i = 0; i <= horizonDays; i++) {
    const iso = addDaysISO(fromISO, i);
    if (roster[iso] === "N") {
      if (!current) {
        current = { start: iso, end: iso, nights: 0 };
        runs.push(current);
      }
      current.end = iso;
      current.nights += 1;
    } else {
      current = null;
    }
  }
  return runs;
}

export function freezerSummary(items) {
  return items.reduce((n, it) => n + (Number(it.portions) || 0), 0);
}

export function ageDays(madeOnISO, todayISO) {
  return diffDays(todayISO, madeOnISO);
}

// How the freezer stacks up against the next night run. One packed meal per night shift.
export function nightRunStatus(roster, items, todayISO) {
  const run = nightRuns(roster, todayISO)[0];
  if (!run) return null;
  const portions = freezerSummary(items);
  return {
    run,
    portions,
    short: Math.max(0, run.nights - portions),
    startsInDays: Math.max(0, diffDays(run.start, todayISO)),
    underway: run.start <= todayISO,
  };
}

/* ---------- tonight ---------- */

export function shiftAdvice(code) {
  switch (code) {
    case "D":
    case "D/T":
      return "Day shift: she eats around 5 to 5:30pm with her mum. Leave a plate for you to reheat when you get home.";
    case "E":
    case "E/T":
      return "Evening shift: pack a portion to reheat at work, and heat it until steaming hot.";
    case "N":
      return "Night shift: take a frozen portion out to defrost in the fridge the night before, and pack it to reheat at work.";
    case "OC":
      return "On call: keep dinner quick (about 15 to 20 minutes) in case you get called in.";
    case "ADO":
      return "Day off: a good day to batch cook for the freezer.";
    default:
      return null;
  }
}

const PREP_ORDER = ["morning", "midday", "day", "evening", "after-dinner", "night-before"];

export const PREP_LABELS = {
  morning: "This morning",
  midday: "Around midday",
  day: "During the day",
  evening: "Before bed",
  "after-dinner": "After dinner",
  "night-before": "Tonight, for tomorrow",
};

// Group prep items by time of day, in the order you'd do them.
export function groupPrep(prep) {
  const groups = [];
  for (const when of PREP_ORDER) {
    const items = (prep || []).filter((p) => p.when === when);
    if (items.length) groups.push({ when, label: PREP_LABELS[when], items });
  }
  // A job with a time of day we don't know still has to show, or it gets missed on the day.
  const rest = (prep || []).filter((p) => !PREP_ORDER.includes(p.when));
  if (rest.length) groups.push({ when: "other", label: "Also today", items: rest });
  return groups;
}

/* ---------- shopping quantities and extras ---------- */

// Split "Chicken thigh fillets, 800 g" into a name, a number and a unit so the number can be edited.
// Returns null when there's no trailing quantity (spice lists, "Tahini"), and those stay plain text.
export function parseQty(text) {
  const m = /^(.+?),\s*(\d+(?:\.\d+)?)\s*(kg|g|ml|L|bags?|heads?|packs?|punnets?|loaves|loaf|cans?|boxes|box|bunch)?\b\s*(.*)$/i.exec(text);
  if (!m) return null;
  // Anything from the first "(" on is a recipe note, kept apart from the unit so it can wrap on its own line.
  const rest = m[4] || "";
  const p = rest.indexOf("(");
  const extra = (p >= 0 ? rest.slice(0, p) : rest).trim();
  const note = p >= 0 ? rest.slice(p).trim() : "";
  const unit = [m[3], extra].filter(Boolean).join(" ");
  return { name: m[1].trim(), qty: Number(m[2]), unit, note };
}

// The list you're shopping for now. Lists with a `coversFrom` date: the latest one that has started covering days
// (so list 2 stays current all week even after its shop day). Lists without it: the first one whose shop day
// hasn't passed, else the last.
export function currentListIndex(lists, todayISO) {
  if (lists.some((l) => l.coversFrom)) {
    let idx = 0;
    lists.forEach((l, i) => {
      if (l.coversFrom && l.coversFrom <= todayISO) idx = i;
    });
    return idx;
  }
  const i = lists.findIndex((l) => l.buyDate && l.buyDate >= todayISO);
  return i === -1 ? Math.max(0, lists.length - 1) : i;
}

// Rough aisle for a free-text extra. Order matters: household first, then tinned/frozen, then fresh.
const AISLES = [
  ["household", /dishwasher|detergent|soap|toilet|paper towel|bin liner|nappy|nappies|wipes|shampoo|conditioner|toothpaste|cleaner|spray|laundry|sponge|cling wrap|foil|baking paper|zip.?lock|tissue|deodorant|sunscreen|batter(y|ies)|light ?bulb/i],
  ["pantry", /\b(tin|tinned|can|canned|frozen)\b|baked beans|rice|pasta|bread|flour|\boil\b|sugar|oats|cereal|weet.?bix|noodle|sauce|stock|lentil|chickpea|spice|salt|pepper|biscuit|cracker|jam|coffee|tea\b|tortilla|wrap|couscous|peanut butter|tahini/i],
  ["fridge", /milk|yoghurt|yogurt|cheese|\beggs?\b|butter|cream|feta|ricotta|tofu|hummus|margarine|dip/i],
  ["butcher", /chicken|beef|pork|mince|sausage|steak|bacon|\bham\b|turkey|chop|rump|brisket/i],
  ["seafood", /fish|salmon|prawn|tuna|barramundi|squid|calamari/i],
  ["produce", /apple|banana|kiwi|berr(y|ies)|lemon|lime|orange|avocado|spinach|lettuce|tomato|onion|garlic|ginger|capsicum|carrot|broccoli|potato|cucumber|zucchini|mushroom|pumpkin|corn|beans|herb|parsley|basil|mint|fruit|veg|cabbage|celery|pear|mango|grape|cauliflower|sweet potato|peas/i],
];

export function classifyExtra(text) {
  for (const [key, re] of AISLES) if (re.test(text)) return key;
  return "other";
}

// Extras are free text, so their rough aisle (above) is mapped onto a section of the store layout.
const AISLE_TO_SECTION = {
  household: "household",
  pantry: "pantry-other",
  fridge: "dairy",
  butcher: "meat",
  seafood: "meat",
  produce: "fruit-grocer",
  other: "other",
};

export function sectionForAisle(aisle) {
  return AISLE_TO_SECTION[aisle] || "other";
}

// Lay a list's items out in store-walk order. layout is { sections: [{ key, label, aisle? }] } from
// data/store-layout.json, so moving a section in that file reorders every list. Items whose section
// isn't in the layout fall into "other" (or a trailing "Other" group), and empty sections are dropped.
export function buildGroups(items, layout) {
  const sections = layout.sections || [];
  const known = new Set(sections.map((s) => s.key));
  const groups = sections.map((s) => ({
    key: s.key,
    store: s.aisle ? `${s.label} (aisle ${s.aisle})` : s.label,
    items: [],
  }));
  const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));
  let spill = null;
  for (const it of items) {
    if (known.has(it.section)) byKey[it.section].items.push(it);
    else if (byKey.other) byKey.other.items.push(it);
    else {
      spill = spill || { key: "other", store: "Other", items: [] };
      spill.items.push(it);
    }
  }
  if (spill) groups.push(spill);
  return groups.filter((g) => g.items.length);
}

/* ---------- ticking ---------- */

// Two taps on the same item close together count as a tick. prev/cur are { t (ms), x, y } or null.
export function isDoubleTap(prev, cur, windowMs = 450, slopPx = 30) {
  if (!prev || !cur) return false;
  const dt = cur.t - prev.t;
  if (dt <= 0 || dt > windowMs) return false;
  return Math.hypot((cur.x || 0) - (prev.x || 0), (cur.y || 0) - (prev.y || 0)) <= slopPx;
}

// Ticked-off order: most recently ticked first. Items with no recorded time (ticked before times were
// kept) go last, in their original list order. entries are { t (ms or 0), o (original position) }.
export function compareTicked(a, b) {
  return (b.t || 0) - (a.t || 0) || a.o - b.o;
}

/* ---------- weather ---------- */

// James's thresholds: above 27 C is hot, below 15 C is cold.
export const HOT_ABOVE = 27;
export const COLD_BELOW = 15;

// Hot is judged on the day's forecast maximum, cold on the 6pm (dinner-time) temperature.
export function classifyNight(w) {
  if (!w) return null;
  if (typeof w.max === "number" && w.max > HOT_ABOVE) return "hot";
  if (typeof w.evening === "number" && w.evening < COLD_BELOW) return "cold";
  return null;
}

// Turns an Open-Meteo response (daily max, hourly temperature) into { "YYYY-MM-DD": { max, evening } }.
export function parseForecast(json) {
  const out = {};
  const d = json && json.daily;
  if (d && Array.isArray(d.time) && Array.isArray(d.temperature_2m_max)) {
    d.time.forEach((iso, i) => {
      const v = d.temperature_2m_max[i];
      if (typeof v === "number") out[iso] = { max: v };
    });
  }
  const hr = json && json.hourly;
  if (hr && Array.isArray(hr.time) && Array.isArray(hr.temperature_2m)) {
    hr.time.forEach((t, i) => {
      const v = hr.temperature_2m[i];
      if (typeof t === "string" && t.endsWith("T18:00") && typeof v === "number") {
        const iso = t.slice(0, 10);
        out[iso] = Object.assign(out[iso] || {}, { evening: v });
      }
    });
  }
  return out;
}

// A hot dish on a hot night should swap for a cool dish; a cool dish on a cold night for a hot one.
// Looks at the upcoming plan days (within `horizon` days, never past days) and returns the plan day to swap with.
export function suggestSwap(plan, byId, iso, kind, horizon = 7) {
  const day = plan.find((p) => p.date === iso);
  const dish = day && day.dinner && byId[day.dinner];
  if (!dish) return null;
  const want = kind === "hot" ? "cool" : "hot";
  const bad = kind === "hot" ? "hot" : "cool";
  if (dish.temp !== bad) return null;
  const cands = plan.filter((p) => {
    if (p.date === iso || p.date < iso || p.date > addDaysISO(iso, horizon) || !p.dinner) return false;
    const r = byId[p.dinner];
    return r && r.temp === want;
  });
  return cands.length ? cands[0] : null;
}

/* ---------- calendar ---------- */

// Monday (ISO) of the Mon-to-Sun week containing `iso`.
export function mondayOfISO(iso) {
  const dow = new Date(toUTC(iso)).getUTCDay(); // 0 = Sun
  return addDaysISO(iso, -((dow + 6) % 7));
}

// First week the calendar shows: weeks that have fully finished (their Sunday is before today) are dropped.
export function firstCalendarMonday(firstDateISO, todayISO) {
  const a = mondayOfISO(firstDateISO);
  const b = mondayOfISO(todayISO);
  return a > b ? a : b;
}

// Shopping search: every word typed has to appear in the row (case ignored). An empty search matches everything.
export function matchesSearch(text, query) {
  const terms = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = String(text || "").toLowerCase();
  return terms.every((w) => haystack.includes(w));
}

// True if cooking this recipe uses the slow cooker (worked out from its title, time and method).
export function needsSlowCooker(recipe) {
  if (!recipe) return false;
  return /slow[- ]?cook/i.test([recipe.title, recipe.time, ...(recipe.steps || []).map(stepText)].join(" "));
}

// Whether a planned day needs the slow cooker put on. A second night of the same dinner is leftovers, so no.
export function slowCookerDay(plan, byId, day) {
  if (!day || !day.dinner || !needsSlowCooker(byId[day.dinner])) return false;
  const before = addDaysISO(day.date, -1);
  return !plan.some((d) => d.date === before && d.dinner === day.dinner);
}

/* ---------- recipe steps ---------- */

// A step is either a plain string (older cards) or
//   { at, title, text, mins?, cook?, on? }    at = minutes before you eat that the step starts (0 = serve)
//   { when, title, text, mins? }       when = a label for jobs on another day or after dinner ("The night before")
// On slow cooker cards `at` and `text` can be { low, high }, so the times match the setting you're using.
// `cook` is the heat and time line ("Air fryer, 200 C: 4 min alone (12 to 14 min in total)"). It can be { low, high } too.
// Every step that heats food needs one: see cookLineProblem.
// `on: true` marks the step where the slow cooker is switched on.

export function stepText(step) {
  if (typeof step === "string") return step;
  const all = (v) => (v && typeof v === "object" ? Object.values(v).join(" ") : v || "");
  return `${step.title || ""} ${all(step.cook)} ${all(step.text)}`.replace(/\s+/g, " ").trim();
}

// ["low", "high"] when the card has times for both settings, otherwise [].
export function cookSettings(recipe) {
  const step = (recipe.steps || []).find((s) => s.at && typeof s.at === "object");
  return step ? Object.keys(step.at) : [];
}

// Steps with the chosen slow cooker setting filled in, all in one shape: { at, when, title, text, mins, on }.
export function stepsFor(recipe, setting) {
  const pick = (v) => (v && typeof v === "object" ? v[setting] ?? Object.values(v)[0] : v);
  return (recipe.steps || []).map((s) => (typeof s === "string" ? { text: s } : { ...s, at: pick(s.at), text: pick(s.text), ...(s.cook ? { cook: pick(s.cook) } : {}) }));
}

// Clock time `minutesBefore` minutes ahead of an "HH:MM" meal: ("18:00", 290) is "1:10 pm".
export function clockBefore(meal, minutesBefore) {
  const [hh, mm] = meal.split(":").map(Number);
  const raw = hh * 60 + mm - minutesBefore;
  const t = ((raw % 1440) + 1440) % 1440;
  const hour = Math.floor(t / 60);
  return `${hour % 12 || 12}:${String(t % 60).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
}

// Why a timed step's cooking time isn't clear, or null if it's fine. `npm test` runs this over every card, so a step
// can't say "air fry the corn at 200 C" without saying for how long.
export function cookLineProblem(step) {
  if (typeof step === "string" || step.when) return null; // older cards, and jobs on another day
  const TIME = /\d+(\.\d+)?( to \d+)?( more)? (min|seconds|hours?)\b|packet time/;
  const lines = step.cook ? (typeof step.cook === "object" ? Object.values(step.cook) : [step.cook]) : [];
  if (lines.some((l) => !TIME.test(l))) return "the cook line has no time";
  if (lines.length) return null;
  const text = stepText(step)
    .replace(/\bwhile [^,.]*[,.]/gi, " ") // "While the potatoes cook, ..." is about another step
    .replace(/slow cooker|cooked|boiling water|off the heat|roast veg\w*/gi, " ");
  return /\b(air fry|air fryer|oven|roast|bake|simmer|fry|brown the|boil|microwave|toast the|cook|warm|heat|wilts?)\b/i.test(text)
    ? "it heats something but has no cook line"
    : null;
}

export function fmtMins(mins) {
  if (mins < 60) return `${mins} min`;
  const m = mins % 60;
  return `${Math.floor(mins / 60)} h${m ? ` ${m} min` : ""}`;
}

// When to get going: [{ setting, time }] for the first step on the day, or for switching the slow cooker on.
export function startTimes(recipe, meal) {
  const settings = cookSettings(recipe);
  return (settings.length ? settings : [null]).flatMap((setting) => {
    const timed = stepsFor(recipe, setting).filter((s) => typeof s.at === "number");
    const step = timed.find((s) => s.on) || timed[0];
    return step ? [{ setting, time: clockBefore(meal, step.at) }] : [];
  });
}

/* ---------- jobs for the night before ---------- */

// What a recipe needs done the night before: { kind: "make" | "thaw", title }, or null.
export function nightBefore(recipe) {
  if (!recipe) return null;
  const step = (recipe.steps || []).find((s) => s.when === "The night before");
  if (step) return { kind: /^thaw/i.test(step.title) ? "thaw" : "make", title: step.title };
  return /night before/i.test(recipe.time || "") ? { kind: "make", title: "Make it" } : null; // older cards
}

// Everything to do before bed on `iso`: the plan's own evening jobs, plus anything tomorrow's recipes need
// that the plan forgot to mention. Returns [{ key, text, recipe? }]; `key` is what its tick is saved under.
export function bedtimeJobs(plan, byId, iso) {
  const today = plan.find((d) => d.date === iso) || {};
  const tomorrow = plan.find((d) => d.date === addDaysISO(iso, 1)) || {};
  const jobs = [
    ...(today.prep || []).filter((p) => p.when === "evening"),
    ...(tomorrow.prep || []).filter((p) => p.when === "night-before"),
  ].map((p) => ({ text: p.text }));
  for (const [meal, id] of [["breakfast", tomorrow.breakfast], ["dinner", tomorrow.dinner]]) {
    const need = nightBefore(byId[id]);
    if (!need || (meal === "dinner" && today.dinner === id)) continue; // second night of the same dinner is leftovers
    const food = need.kind === "make" ? "make" : need.title.split(" ").pop().toLowerCase().replace(/s$/, "");
    const listed = jobs.find((j) => (need.kind === "make" ? /^make\b/i.test(j.text) : /thaw|fridge/i.test(j.text) && j.text.toLowerCase().includes(food)));
    if (listed) listed.recipe = listed.recipe || id;
    else jobs.push({ text: `${need.title} for tomorrow's ${meal}.`, recipe: id });
  }
  return jobs.map((j) => ({ ...j, key: `${iso}:${j.text.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60)}` }));
}
