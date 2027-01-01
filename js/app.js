import { SUPABASE_URL, SUPABASE_ANON_KEY, FORTNIGHT_BUDGET } from "./config.js";
import {
  addDaysISO,
  ageDays,
  bedtimeJobs,
  buildGroups,
  classifyNight,
  parseForecast,
  suggestSwap,
  classifyExtra,
  clockBefore,
  compareTicked,
  cookSettings,
  diffDays,
  firstCalendarMonday,
  fmtMins,
  fortnightFor,
  freezerSummary,
  groupPrep,
  isDoubleTap,
  matchesSearch,
  needsSlowCooker,
  nightBefore,
  nightRunStatus,
  parseQty,
  sectionForAisle,
  shiftAdvice,
  slowCookerDay,
  startTimes,
  stepsFor,
  summariseSpend,
} from "./logic.js";
import { plateSVG } from "./plate.js";

const app = document.getElementById("app");
const statusEl = document.getElementById("status");
const navAccount = document.getElementById("nav-account");

const state = {
  recipes: [],
  byId: {},
  plan: [],
  shopping: [],
  layout: { sections: [] },
  supabase: null,
  user: null,
  checks: {},
  checkedAt: {},
  buyQty: {},
  buyQtyError: "",
  shopSearch: "",
  extras: [],
  extrasReady: false,
  extrasError: "",
  roster: {},
  rosterError: "",
  freezer: [],
  freezerReady: false,
  freezerError: "",
  spend: [],
  spendReady: false,
  spendError: "",
  spendOffset: 0,
  recipeFilter: { type: "all", q: "" },
  weather: {},
  syncing: true, // until the login check and first shared load finish
  pending: {}, // ticks not yet saved to Supabase, keyed like checks
  dinnerTime: "18:00",
  cookSetting: "low",
  planView: "week",
};

const ALLERGENS = {
  egg: "Egg",
  peanut: "Peanut",
  "tree-nut": "Tree nut",
  dairy: "Dairy",
  wheat: "Wheat",
  soy: "Soy",
  sesame: "Sesame",
  fish: "Fish",
  shellfish: "Shellfish",
};

const SHIFTS = {
  D: { label: "Day", cls: "d" },
  "D/T": { label: "Day+T", cls: "d" },
  E: { label: "Eve", cls: "e" },
  "E/T": { label: "Eve+T", cls: "e" },
  N: { label: "Night", cls: "n" },
  OC: { label: "On call", cls: "oc" },
  ADO: { label: "ADO", cls: "ado" },
};

const LS_PREFIX = "hm:ticks:";
const LS_AT_PREFIX = "hm:tickat:";
const LS_PENDING = "hm:pending";
const LS_DINNER = "hm:dinnertime";

/* ---------- helpers ---------- */

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "checked" || k === "value" || k === "disabled") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

async function loadJSON(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error("Failed to load " + path);
  return r.json();
}

function localISO(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseISO(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function fmtDate(iso) {
  return parseISO(iso).toLocaleDateString("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

function mondayOf(iso) {
  const dt = parseISO(iso);
  dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7));
  return dt;
}

function addDays(dt, n) {
  const c = new Date(dt);
  c.setDate(c.getDate() + n);
  return c;
}

let statusTimer = null;
function setStatus(msg) {
  if (!statusEl) return;
  statusEl.textContent = msg || "";
  statusEl.hidden = !msg;
  clearTimeout(statusTimer);
  if (msg) statusTimer = setTimeout(() => setStatus(""), 6000);
}

/* ---------- ticks (local + shared) ---------- */

function tickKey(list, item) {
  return `${list}::${item}`;
}

function isChecked(list, item) {
  return !!state.checks[tickKey(list, item)];
}

function loadLocalChecks() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LS_PREFIX)) {
        state.checks[k.slice(LS_PREFIX.length)] = localStorage.getItem(k) === "1";
      } else if (k && k.startsWith(LS_AT_PREFIX)) {
        const t = Number(localStorage.getItem(k));
        if (t) state.checkedAt[k.slice(LS_AT_PREFIX.length)] = t;
      }
    }
  } catch (e) {
    /* storage unavailable: ticks just won't persist locally */
  }
  try {
    state.pending = JSON.parse(localStorage.getItem(LS_PENDING) || "{}") || {};
    const t = localStorage.getItem(LS_DINNER);
    if (/^\d\d:\d\d$/.test(t || "")) state.dinnerTime = t;
  } catch (e) {
    state.pending = {};
  }
}

/* Ticks made with no signal, or before the login check finishes, wait here and are sent on the next load. */

function savePending() {
  try {
    localStorage.setItem(LS_PENDING, JSON.stringify(state.pending));
  } catch (e) {
    /* ignore */
  }
}

async function pushTick(key) {
  const p = state.pending[key];
  if (!p || !state.supabase || !state.user) return null;
  const { error } = await state.supabase.from("meal_checks").upsert(
    { list_key: p.list, item_key: p.item, checked: p.val, updated_at: new Date(p.t).toISOString() },
    { onConflict: "list_key,item_key" }
  );
  // Only drop it if it hasn't been ticked again while this was sending.
  if (!error && state.pending[key] === p) {
    delete state.pending[key];
    savePending();
  }
  return error;
}

async function flushPending() {
  await Promise.all(Object.keys(state.pending).map(pushTick));
}

async function loadRemoteChecks() {
  if (!state.supabase || !state.user) return;
  await flushPending();
  // Supabase returns at most 1000 rows a request, so read in pages or older ticks would silently go missing.
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await state.supabase
      .from("meal_checks")
      .select("list_key,item_key,checked,updated_at")
      .order("list_key")
      .order("item_key")
      .range(from, from + PAGE - 1);
    if (error) {
      setStatus("Couldn't load shared ticks: " + error.message);
      return;
    }
    for (const r of data) applyRemoteTick(r);
    if (data.length < PAGE) return;
  }
}

// A tick row from Supabase (initial load or live): its updated_at is when it was last ticked.
function applyRemoteTick(row) {
  const key = tickKey(row.list_key, row.item_key);
  if (state.pending[key]) return; // this phone has a newer tick still to send
  state.checks[key] = !!row.checked;
  const t = row.updated_at ? Date.parse(row.updated_at) : 0;
  if (row.checked && t) state.checkedAt[key] = t;
  else delete state.checkedAt[key];
}

async function setChecked(list, item, val) {
  const key = tickKey(list, item);
  const now = Date.now();
  state.checks[key] = val;
  if (val) state.checkedAt[key] = now;
  else delete state.checkedAt[key];
  try {
    localStorage.setItem(LS_PREFIX + key, val ? "1" : "0");
    if (val) localStorage.setItem(LS_AT_PREFIX + key, String(now));
    else localStorage.removeItem(LS_AT_PREFIX + key);
  } catch (e) {
    /* ignore */
  }
  if (state.syncing || state.user) {
    state.pending[key] = { list, item, val, t: now };
    savePending();
    const error = await pushTick(key);
    if (error) setStatus("Saved on this phone. It will sync when you're back online.");
  }
}

function refreshTicks(sort = true) {
  document.querySelectorAll("input[data-list]").forEach((cb) => {
    cb.checked = isChecked(cb.dataset.list, cb.dataset.item);
    const row = cb.closest("li");
    if (row) row.setAttribute("aria-checked", String(cb.checked));
  });
  updateProgress(sort);
}

function toggleTick(list, item) {
  setChecked(list, item, !isChecked(list, item));
  refreshTicks(false); // show the new state now; the row moves a moment later
  sortSoon();
}

function updateProgress(sort = true) {
  document.querySelectorAll("details[data-list]").forEach((d) => {
    const boxes = [...d.querySelectorAll("input[data-list]")];
    const done = boxes.filter((b) => b.checked).length;
    const out = d.querySelector(".progress");
    if (!out) return;
    out.textContent = boxes.length ? ` (${done}/${boxes.length})` : "";
  });
  if (sort) sortDone();
}

// Ticked items drop into a "Ticked off" section at the bottom of their list, newest tick first, and
// go back to their aisle (in their original order) if you untick them.
function insertOrdered(ul, li) {
  const o = Number(li.dataset.o);
  const next = [...ul.children].find((c) => Number(c.dataset.o) > o);
  ul.insertBefore(li, next || null);
}

function sortDone() {
  document.querySelectorAll("details.list[data-list]").forEach((d) => {
    const lis = [...d.querySelectorAll("div.group li, .done-section li")];
    if (!lis.length) return;
    // Remember each item's home aisle and position the first time we see it.
    lis.forEach((li, i) => {
      if (!li._home) {
        li._home = li.parentElement;
        li.dataset.o = String(i);
      }
    });
    let sec = d.querySelector(".done-section");
    if (!sec) {
      sec = h("div", { class: "done-section" }, h("div", { class: "store" }), h("ul", { class: "ticks done" }));
      const anchor = d.querySelector("button.clear-ticks");
      if (anchor) d.insertBefore(sec, anchor);
      else d.appendChild(sec);
    }
    const doneUl = sec.querySelector("ul");
    lis.forEach((li) => {
      const ae = document.activeElement;
      if (ae && ae.tagName === "INPUT" && ae.type !== "checkbox" && li.contains(ae)) return; // don't move an amount box while it's being typed in
      const box = li.querySelector("input[type=checkbox]");
      const isDone = !!(box && box.checked);
      const target = isDone ? doneUl : li._home;
      if (li.parentElement !== target) insertOrdered(target, li);
    });
    // Newest tick on top. Only touch the DOM if the order actually changed.
    const rank = (li) => {
      const box = li.querySelector("input[type=checkbox]");
      const t = box ? state.checkedAt[tickKey(box.dataset.list, box.dataset.item)] || 0 : 0;
      return { li, t, o: Number(li.dataset.o) };
    };
    const ordered = [...doneUl.children].map(rank).sort(compareTicked).map((r) => r.li);
    if (ordered.some((li, i) => li !== doneUl.children[i])) ordered.forEach((li) => doneUl.appendChild(li));
    d.querySelectorAll("div.group").forEach((g) => {
      g.hidden = !g.querySelector("li");
    });
    sec.hidden = !doneUl.children.length;
    sec.querySelector(".store").textContent = `Ticked off (${doneUl.children.length})`;
    const clearBtn = d.querySelector("button.clear-ticks");
    if (clearBtn) {
      clearBtn.hidden = !doneUl.children.length;
      clearBtn.textContent = `Clear ticked-off items (${doneUl.children.length})`;
    }
  });
}

let sortTimer = null;
function sortSoon() {
  clearTimeout(sortTimer);
  sortTimer = setTimeout(sortDone, 450); // a short beat so a mis-tick can be undone before the item moves
}

/* ---------- shared data: roster and extras ---------- */

async function loadRoster() {
  state.roster = {};
  state.rosterError = "";
  if (!state.supabase || !state.user) return;
  const { data, error } = await state.supabase.from("roster").select("day,code");
  if (error) {
    state.rosterError = error.message;
    return;
  }
  for (const r of data) state.roster[r.day] = r.code;
}

async function loadExtras() {
  if (!state.supabase || !state.user) {
    state.extras = [];
    state.extrasReady = false;
    state.extrasError = "";
    return;
  }
  const { data, error } = await state.supabase
    .from("shopping_extras")
    .select("id,item,created_at")
    .order("created_at");
  if (error) {
    state.extrasError = error.message;
    state.extrasReady = false;
    return;
  }
  state.extrasError = "";
  state.extras = data;
  state.extrasReady = true;
}

// "How much to buy" overrides, e.g. the plan needs 800 g but 400 g is already at home. Keyed list::item.
const QTY_PREFIX = "hm:qty:";

function loadLocalQty() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(QTY_PREFIX)) {
        const n = Number(localStorage.getItem(k));
        if (Number.isFinite(n)) state.buyQty[k.slice(QTY_PREFIX.length)] = n;
      }
    }
  } catch (e) {
    /* storage unavailable */
  }
}

async function loadRemoteQty() {
  state.buyQtyError = "";
  if (!state.supabase || !state.user) return;
  const { data, error } = await state.supabase.from("meal_buy_qty").select("list_key,item_key,qty");
  if (error) {
    state.buyQtyError = error.message;
    return;
  }
  const early = qtyBeforeSync.splice(0);
  for (const r of data) state.buyQty[tickKey(r.list_key, r.item_key)] = Number(r.qty);
  for (const args of early) await setBuyQty(...args);
}

const qtyBeforeSync = []; // amounts changed before the login check finished

async function setBuyQty(listId, item, planQty, val) {
  const key = tickKey(listId, item.id);
  const reset = val === null || val === planQty;
  if (reset) delete state.buyQty[key];
  else state.buyQty[key] = val;
  try {
    if (reset) localStorage.removeItem(QTY_PREFIX + key);
    else localStorage.setItem(QTY_PREFIX + key, String(val));
  } catch (e) {
    /* ignore */
  }
  if (state.syncing && !state.user) qtyBeforeSync.push([listId, item, planQty, val]);
  if (state.supabase && state.user && !state.buyQtyError) {
    const q = state.supabase.from("meal_buy_qty");
    const { error } = reset
      ? await q.delete().eq("list_key", listId).eq("item_key", item.id)
      : await q.upsert({ list_key: listId, item_key: item.id, qty: val, updated_at: new Date().toISOString() }, { onConflict: "list_key,item_key" });
    if (error) setStatus("Couldn't sync that quantity: " + error.message);
  }
  refreshTicks();
}

async function loadFreezer() {
  state.freezer = [];
  state.freezerReady = false;
  state.freezerError = "";
  if (!state.supabase || !state.user) return;
  const { data, error } = await state.supabase
    .from("meal_freezer")
    .select("id,item,portions,made_on,recipe_key")
    .order("made_on");
  if (error) {
    state.freezerError = error.message;
    return;
  }
  state.freezer = data;
  state.freezerReady = true;
}

async function loadSpend() {
  state.spend = [];
  state.spendReady = false;
  state.spendError = "";
  if (!state.supabase || !state.user) return;
  const { data, error } = await state.supabase
    .from("meal_spend")
    .select("id,spent_on,store,amount,note")
    .order("spent_on", { ascending: false })
    .limit(400);
  if (error) {
    state.spendError = error.message;
    return;
  }
  state.spend = data;
  state.spendReady = true;
}

async function addExtra(text) {
  const { error } = await state.supabase.from("shopping_extras").insert({ item: text });
  if (error) {
    setStatus("Couldn't add that item: " + error.message);
    return;
  }
  await loadExtras();
  drawExtras();
}

async function removeExtra(id) {
  const { error } = await state.supabase.from("shopping_extras").delete().eq("id", id);
  if (error) {
    setStatus("Couldn't remove that item: " + error.message);
    return;
  }
  await state.supabase.from("meal_checks").delete().eq("list_key", "extras").eq("item_key", id);
  delete state.checks[tickKey("extras", id)];
  delete state.checkedAt[tickKey("extras", id)];
  await loadExtras();
  drawExtras();
}

/* ---------- Supabase ---------- */

let channel = null;
let extrasChannel = null;
let freezerChannel = null;
let spendChannel = null;
let qtyChannel = null;

function startRealtime() {
  if (!state.supabase) return;
  if (channel) {
    state.supabase.removeChannel(channel);
    channel = null;
  }
  if (extrasChannel) {
    state.supabase.removeChannel(extrasChannel);
    extrasChannel = null;
  }
  if (freezerChannel) {
    state.supabase.removeChannel(freezerChannel);
    freezerChannel = null;
  }
  if (spendChannel) {
    state.supabase.removeChannel(spendChannel);
    spendChannel = null;
  }
  if (qtyChannel) {
    state.supabase.removeChannel(qtyChannel);
    qtyChannel = null;
  }
  if (!state.user) return;
  channel = state.supabase
    .channel("meal_checks_live")
    .on("postgres_changes", { event: "*", schema: "public", table: "meal_checks" }, (payload) => {
      const row = payload.eventType === "DELETE" ? payload.old : payload.new;
      if (!row || !row.list_key) return;
      if (payload.eventType === "DELETE") applyRemoteTick({ ...row, checked: false });
      else applyRemoteTick(row);
      if (row.list_key === "cleared") drawExtras(); // the other phone cleared its ticked-off items
      else if (row.list_key === LIKED) refreshLikes();
      else if (row.list_key === JOBS) currentPage() === "today" && redrawWhenIdle();
      else refreshTicks();
    })
    .subscribe();
  // Separate channel so a missing extras table can never break tick sync.
  if (!state.buyQtyError) {
    qtyChannel = state.supabase
      .channel("buy_qty_live")
      .on("postgres_changes", { event: "*", schema: "public", table: "meal_buy_qty" }, (payload) => {
        const row = payload.eventType === "DELETE" ? payload.old : payload.new;
        if (!row || !row.list_key) return;
        const key = tickKey(row.list_key, row.item_key);
        if (payload.eventType === "DELETE") delete state.buyQty[key];
        else state.buyQty[key] = Number(row.qty);
        document.querySelectorAll("input.buyqty").forEach((i) => {
          if (i.dataset.key === key && document.activeElement !== i) i.value = state.buyQty[key] ?? i.dataset.plan;
        });
      })
      .subscribe();
  }
  if (state.extrasReady) {
    extrasChannel = state.supabase
      .channel("extras_live")
      .on("postgres_changes", { event: "*", schema: "public", table: "shopping_extras" }, async () => {
        await loadExtras();
        drawExtras();
      })
      .subscribe();
  }
  if (state.freezerReady) {
    freezerChannel = state.supabase
      .channel("freezer_live")
      .on("postgres_changes", { event: "*", schema: "public", table: "meal_freezer" }, async () => {
        await loadFreezer();
        drawFreezer();
      })
      .subscribe();
  }
  if (state.spendReady) {
    spendChannel = state.supabase
      .channel("spend_live")
      .on("postgres_changes", { event: "*", schema: "public", table: "meal_spend" }, async () => {
        await loadSpend();
        drawSpend();
      })
      .subscribe();
  }
}

async function loadSharedData() {
  await Promise.all([loadRemoteChecks(), loadRemoteQty(), loadRoster(), loadExtras(), loadFreezer(), loadSpend()]);
}

async function initSupabase() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return;
  try {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    state.supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    const { data } = await state.supabase.auth.getSession();
    state.user = data.session ? data.session.user : null;
    state.supabase.auth.onAuthStateChange((_event, session) => {
      const nextUser = session ? session.user : null;
      const changed = (nextUser && nextUser.id) !== (state.user && state.user.id);
      state.user = nextUser;
      if (!changed) return;
      // Avoid calling Supabase inside this callback directly.
      setTimeout(async () => {
        await loadSharedData();
        startRealtime();
        updateNav();
        route();
      }, 0);
    });
  } catch (e) {
    console.warn("Supabase unavailable, ticks stay on this device.", e);
    state.supabase = null;
  }
}

function updateNav() {
  navAccount.textContent = state.syncing || state.user ? "Account" : "Log in";
}

/* ---------- shared pieces ---------- */

function chips(list) {
  if (!list || !list.length) return null;
  return h("div", { class: "chips" }, list.map((a) => h("span", { class: "chip" }, ALLERGENS[a] || a)));
}

function plate(id, cls) {
  const r = state.byId[id];
  if (!r) return null;
  const el = h("span", { class: "plate " + (cls || "") });
  el.innerHTML = plateSVG(r); // built from our own shapes and numbers, with no recipe text in it
  return el;
}

function mealRow(label, id, extra) {
  if (!state.byId[id]) return null;
  return h(
    "a",
    { class: "meal-row", href: `#/recipe/${id}` },
    plate(id),
    h("span", { class: "meal-text" }, h("span", { class: "label" }, label), h("span", { class: "meal-name" }, state.byId[id].title), extra || null)
  );
}

// "Start at 5:15 pm" or, for the slow cooker, the switch-on time for each setting.
function startLine(r) {
  if (r.type !== "dinner") return null;
  const times = startTimes(r, state.dinnerTime);
  if (!times.length) return null;
  const eat = clockBefore(state.dinnerTime, 0);
  if (times.length === 1)
    return h("p", { class: "start" }, h("span", { class: "start-time" }, times[0].time), h("span", null, `start cooking, to eat at ${eat}`));
  return h(
    "div",
    { class: "start" },
    times.map((t, i) => [
      i ? h("span", null, "or") : null,
      h("span", { class: "start-pair" }, h("span", { class: "start-time" }, t.time), h("span", null, `on ${t.setting}`)),
    ]),
    h("span", { class: "start-note" }, `Switch the slow cooker on by then to eat at ${eat}`)
  );
}

function shiftChip(iso) {
  const code = state.roster[iso];
  if (!code) return null;
  const s = SHIFTS[code] || { label: code, cls: "" };
  return h("span", { class: `shift shift-${s.cls}`, title: code }, s.label);
}

function dayAllergens(day) {
  const set = new Set();
  for (const id of [day.breakfast, day.dinner]) {
    const r = id && state.byId[id];
    if (r) r.allergens.forEach((a) => set.add(a));
  }
  return [...set];
}

function recipeLink(id, short) {
  const r = state.byId[id];
  if (!r) return null;
  return h("a", { href: `#/recipe/${id}` }, short ? r.short || r.title : r.title);
}

// Likes are stored as ticks under the list key "liked", so they sync between phones with no extra database setup.
const LIKED = "liked";

function isLiked(id) {
  return isChecked(LIKED, id);
}

function likeButton(id) {
  const label = h("span", null, "");
  const btn = h(
    "button",
    {
      type: "button",
      class: "like",
      "data-like": id,
      onclick: () => {
        const on = !isLiked(id);
        setChecked(LIKED, id, on);
        refreshLikes();
        if (!state.syncing && !state.user) setStatus("Saved on this phone only. Log in to share it.");
      },
    },
    heart(),
    label
  );
  paintLike(btn);
  return btn;
}

function heart() {
  const el = h("span", { class: "heart", "aria-hidden": "true" });
  el.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 20.5C5 15.5 3 12 3 8.8A4.8 4.8 0 0 1 12 6.5a4.8 4.8 0 0 1 9 2.3c0 3.200-2 6.700-9 11.700z"/></svg>';
  return el;
}

function paintLike(btn) {
  const on = isLiked(btn.dataset.like);
  btn.setAttribute("aria-pressed", String(on));
  btn.lastChild.textContent = on ? "Liked" : "Like";
}

function refreshLikes() {
  document.querySelectorAll("button[data-like]").forEach(paintLike);
}

// Bold label on anything that has to be started the night before.
function nightBadge(recipe) {
  const need = nightBefore(recipe);
  return need ? h("strong", { class: "nightbefore" }, need.kind === "thaw" ? "THAW NIGHT BEFORE" : "MAKE NIGHT BEFORE") : null;
}

// "Before bed tonight": one tick per job, shared between phones. It moves to the top of the page from 5 pm.
const JOBS = "jobs";

function bedtimeCard(iso) {
  const jobs = bedtimeJobs(state.plan, state.byId, iso);
  if (!jobs.length) return null;
  const card = h("article", { class: "card bedtime" });
  const draw = () => {
    const left = jobs.filter((j) => !isChecked(JOBS, j.key)).length;
    card.classList.toggle("all-done", !left);
    card.replaceChildren(
      h("h3", null, left ? "Before bed tonight" : "Before bed tonight: all done"),
      ...jobs.map((j) =>
        h(
          "div",
          { class: "job" },
          h(
            "label",
            null,
            h("input", {
              type: "checkbox",
              checked: isChecked(JOBS, j.key),
              onchange: (e) => {
                setChecked(JOBS, j.key, e.target.checked);
                draw();
              },
            }),
            h("span", null, j.text)
          ),
          j.recipe ? h("a", { href: `#/recipe/${j.recipe}` }, "Recipe") : null
        )
      )
    );
  };
  draw();
  return card;
}

function slowBadge(show) {
  return show ? h("strong", { class: "slowcooker" }, "SLOW COOKER") : null;
}

/* ---------- weather (Sydney forecast, Open-Meteo; hot above 27 C, cold below 15 C) ---------- */

const FORECAST_URL =
  "https://api.open-meteo.com/v1/forecast?latitude=-33.87&longitude=151.21&daily=temperature_2m_max&hourly=temperature_2m&timezone=Australia%2FSydney&forecast_days=7";

async function loadWeather() {
  try {
    // show the last forecast straight away, then refresh it
    const cached = JSON.parse(localStorage.getItem("wxCache") || "null");
    if (cached && cached.data) state.weather = cached.data;
  } catch (e) {}
  try {
    const r = await fetch(FORECAST_URL);
    if (!r.ok) throw new Error(r.status);
    state.weather = parseForecast(await r.json());
    try {
      localStorage.setItem("wxCache", JSON.stringify({ data: state.weather }));
    } catch (e) {}
  } catch (e) {
    return; // no forecast: keep whatever we have, or show no weather notes
  }
  if (state.plan.length && ["today", "plan"].includes(currentPage())) route(false);
}

function weatherChip(iso) {
  const w = state.weather[iso];
  const kind = classifyNight(w);
  if (!kind) return null;
  return h(
    "span",
    { class: `wx wx-${kind}`, title: "Sydney forecast" },
    kind === "hot" ? `Hot night ${Math.round(w.max)}\u00b0` : `Cool night ${Math.round(w.evening)}\u00b0`
  );
}

// Chip plus a swap prompt when the dish is the wrong temperature for the forecast. The site only suggests.
function weatherNote(iso) {
  const w = state.weather[iso];
  const kind = classifyNight(w);
  if (!kind) return null;
  const day = state.plan.find((d) => d.date === iso);
  const dish = day && day.dinner && state.byId[day.dinner];
  const swap = suggestSwap(state.plan, state.byId, iso, kind);
  const line = kind === "hot" ? "Hot night forecast" : "Cool night forecast";
  const note = swap
    ? `${line}: swap with ${fmtDate(swap.date)} (${state.byId[swap.dinner].title})? Tell Claude and the shopping list gets rebuilt.`
    : dish && dish.temp === (kind === "hot" ? "hot" : "cool")
      ? `${line}, and no better-suited dinner is planned in the next week.`
      : null;
  return note ? h("p", { class: `note wx-note wx-${kind}` }, note) : null;
}

function dayHeading(day, before) {
  return h("h3", { class: "day-head" }, before || null, fmtDate(day.date), shiftChip(day.date), weatherChip(day.date));
}

// The second night of the same dinner is leftovers, so nothing needs starting for it.
function leftoverNight(day) {
  return state.plan.some((d) => d.date === addDaysISO(day.date, -1) && d.dinner === day.dinner);
}

function dayMeals(day) {
  const slow = slowCookerDay(state.plan, state.byId, day);
  return [
    day.dinner ? mealRow("Dinner", day.dinner, [slowBadge(slow), " ", leftoverNight(day) ? null : nightBadge(state.byId[day.dinner])]) : null,
    day.breakfast ? mealRow("Baby breakfast", day.breakfast, nightBadge(state.byId[day.breakfast])) : null,
  ];
}

// Plan pages: the before-bed jobs sit on the evening they have to be done, not on the day the food is eaten.
function bedtimeLine(iso) {
  const jobs = bedtimeJobs(state.plan, state.byId, iso);
  return jobs.length ? h("div", { class: "bedline" }, h("strong", null, "Before bed: "), jobs.map((j) => j.text).join(" ")) : null;
}

function dayCard(day) {
  return h(
    "article",
    { class: "card" + (day.date === localISO() ? " is-today" : "") },
    dayHeading(day),
    dayMeals(day),
    bedtimeLine(day.date),
    chips(dayAllergens(day)),
    weatherNote(day.date),
    day.note ? h("p", { class: "note" }, day.note) : null
  );
}

/* ---------- views ---------- */

function fmtMoney(n) {
  return "$" + Number(n).toFixed(2);
}

// Freezer vs the next run of night shifts (one packed meal per night). compact = Today page version.
function nightBanner(compact) {
  if (!state.supabase) return null;
  const quiet = (msg) => (compact ? null : h("p", { class: "muted" }, msg));
  if (!state.user) return quiet("Log in to see your night runs.");
  if (!Object.keys(state.roster).length) return quiet("No shifts loaded yet, so night runs can't be worked out.");
  const st = nightRunStatus(state.roster, state.freezerReady ? state.freezer : [], localISO());
  if (!st) return quiet("No night runs on the roster in the next 90 days.");
  if (compact && st.startsInDays > 21) return null;
  const when = st.underway
    ? "Night run under way"
    : st.startsInDays === 0
      ? "Night run starts today"
      : `Night run in ${st.startsInDays} day${st.startsInDays === 1 ? "" : "s"}`;
  const nights = `${st.run.nights} night${st.run.nights === 1 ? "" : "s"}`;
  let line;
  let cls = "banner";
  if (!state.freezerReady) {
    line = "The freezer page isn't set up yet, so portions can't be counted.";
  } else if (st.short === 0) {
    line = `${st.portions} freezer portion${st.portions === 1 ? "" : "s"} for ${nights}. Covered.`;
    cls += " ok";
  } else {
    line = `${st.portions} freezer portion${st.portions === 1 ? "" : "s"} for ${nights}. Cook ${st.short} more.`;
    cls += " warn";
  }
  return h(
    "a",
    { class: cls, href: "#/freezer" },
    h("strong", null, when),
    ` (${fmtDate(st.run.start)}${st.run.end !== st.run.start ? " to " + fmtDate(st.run.end) : ""})`,
    h("span", null, line)
  );
}

function prepList(groups) {
  return groups.map((g) =>
    h("div", { class: "prep" }, h("h4", null, g.label), h("ul", null, g.items.map((i) => h("li", null, i.text))))
  );
}

function hero(day, heading) {
  const r = state.byId[day.dinner];
  const leftovers = r && needsSlowCooker(r) && !slowCookerDay(state.plan, state.byId, day);
  return h(
    "article",
    { class: "hero" },
    h("div", { class: "hero-top" }, h("span", null, heading), h("span", null, fmtDate(day.date)), shiftChip(day.date), weatherChip(day.date)),
    r
      ? h(
          "div",
          { class: "hero-body" },
          h(
            "div",
            { class: "hero-text" },
            h("h2", null, h("a", { href: `#/recipe/${r.id}` }, r.title)),
            slowBadge(slowCookerDay(state.plan, state.byId, day)),
            leftovers ? null : startLine(r),
            h("div", { class: "hero-actions" }, h("a", { class: "btn", href: `#/recipe/${r.id}` }, "Open the recipe"), likeButton(r.id))
          ),
          plate(r.id, "hero-plate")
        )
      : h("div", { class: "hero-body" }, h("div", { class: "hero-text" }, h("h2", null, "No dinner planned"))),
    day.note && !(!r && /^no dinner planned\.?$/i.test(day.note)) ? h("p", { class: "hero-note" }, day.note) : null
  );
}

function todayDetails(day) {
  const dinner = state.byId[day.dinner];
  const advice = shiftAdvice(state.roster[day.date]);
  const jobs = prepList(groupPrep(day.prep).filter((g) => !["night-before", "evening"].includes(g.when)));
  return [
    advice || day.jamesMeal
      ? h(
          "article",
          { class: "card" },
          advice ? h("p", null, advice) : null,
          day.jamesMeal ? h("p", null, h("strong", null, "Your meal: "), day.jamesMeal) : null
        )
      : null,
    jobs.length ? h("article", { class: "card" }, h("h3", null, "Jobs for the day"), jobs) : null,
    day.breakfast || dinner
      ? h(
          "article",
          { class: "card" },
          h("h3", null, "For the baby"),
          day.breakfast ? mealRow("Breakfast", day.breakfast) : null,
          dinner && dinner.baby ? h("p", { class: "baby" }, h("strong", null, "At dinner: "), dinner.baby) : null,
          chips(dayAllergens(day))
        )
      : null,
    weatherNote(day.date),
  ];
}

function tomorrowCard(day) {
  return h(
    "article",
    { class: "card" },
    dayHeading(day, h("span", null, "Tomorrow,")),
    dayMeals(day),
    !day.dinner && day.note ? h("p", { class: "note" }, day.note) : null,
    weatherNote(day.date)
  );
}

function viewToday() {
  if (!state.plan.length) return h("p", { class: "muted" }, "No plan loaded yet.");
  const today = localISO();
  let day = state.plan.find((d) => d.date === today);
  let heading = "Tonight";
  if (!day) {
    day = state.plan.find((d) => d.date > today);
    heading = "Next up";
    if (!day) {
      day = state.plan[state.plan.length - 1];
      heading = "Latest planned day";
    }
  }
  const tomorrow = day.date === today ? state.plan.find((d) => d.date === addDaysISO(today, 1)) : null;
  const bed = bedtimeCard(day.date);
  const evening = day.date === today && new Date().getHours() >= 17;
  const hint =
    !state.syncing && state.supabase && !state.user ? h("p", { class: "note" }, "Log in to see your shift and night runs here.") : null;
  return h(
    "section",
    null,
    evening ? bed : null,
    hero(day, heading),
    evening ? null : bed,
    nightBanner(true),
    todayDetails(day),
    tomorrow ? tomorrowCard(tomorrow) : null,
    hint
  );
}

function viewCalendar() {
  const dates = [...state.plan.map((d) => d.date), ...Object.keys(state.roster)].sort();
  if (!dates.length) return null;
  const today = localISO();
  const byDate = Object.fromEntries(state.plan.map((d) => [d.date, d]));
  const lastMonday = mondayOf(dates[dates.length - 1]);
  const weeks = [];
  // Finished weeks (Sunday already passed) are left off the calendar.
  for (let w = parseISO(firstCalendarMonday(dates[0], today)); w <= lastMonday; w = addDays(w, 7)) {
    const cells = [];
    for (let i = 0; i < 7; i++) {
      const dt = addDays(w, i);
      const iso = localISO(dt);
      const p = byDate[iso];
      const weekend = dt.getDay() === 0 || dt.getDay() === 6;
      cells.push(
        h(
          "div",
          { class: "cal-cell" + (iso === today ? " today" : "") + (weekend ? " weekend" : "") },
          h(
            "div",
            { class: "cal-date" },
            h("span", { class: "cal-day" }, dt.toLocaleDateString("en-AU", { weekday: "short" })),
            h("span", { class: "cal-num" }, String(dt.getDate())),
            shiftChip(iso),
            weatherChip(iso)
          ),
          h(
            "div",
            { class: "cal-meals" },
            p && p.dinner
              ? h("div", { class: "cal-meal" }, h("span", { class: "label" }, "Dinner"), recipeLink(p.dinner, true), " ", slowBadge(slowCookerDay(state.plan, state.byId, p)))
              : null,
            p && p.breakfast
              ? h("div", { class: "cal-meal" }, h("span", { class: "label" }, "Baby breakfast"), recipeLink(p.breakfast, true))
              : null,
            bedtimeLine(iso)
          ),
          p && p.dinner ? plate(p.dinner, "cal-plate") : null
        )
      );
    }
    weeks.push(
      h(
        "div",
        { class: "cal-week-wrap" },
        h("div", { class: "cal-week-title" }, "Week of " + fmtDate(localISO(w))),
        h("div", { class: "cal-week" }, cells)
      )
    );
  }
  let hint = null;
  if (state.syncing) hint = null;
  else if (state.supabase && !state.user) hint = "Log in to see your shifts on the calendar.";
  else if (state.rosterError) hint = "Shifts aren't set up yet. Run the roster SQL in Supabase.";
  else if (state.supabase && state.user && !Object.keys(state.roster).length) hint = "No shifts loaded yet.";
  return h(
    "div",
    null,
    hint ? h("p", { class: "muted" }, hint) : null,
    weeks.length ? weeks : h("p", { class: "muted" }, "No current or upcoming weeks on the calendar yet."),
    h("p", { class: "note" }, "Shifts: Day, Eve (evening), Night, On call, ADO (accrued day off). +T means teaching.")
  );
}

function tabBar(options, current, pick) {
  return h(
    "div",
    { class: "tabs", role: "group" },
    options.map(([val, label]) =>
      h("button", { type: "button", class: val === current ? "" : "off", "aria-pressed": String(val === current), onclick: () => pick(val) }, label)
    )
  );
}

function viewDays() {
  // Same rule as the calendar: days in finished Mon-Sun weeks are left off.
  const from = firstCalendarMonday(state.plan[0]?.date || localISO(), localISO());
  const days = state.plan.filter((d) => d.date >= from);
  return days.length ? days.map(dayCard) : h("p", { class: "muted" }, "No current or upcoming days planned yet.");
}

function viewPlan(planNote) {
  return h(
    "section",
    null,
    h("h2", null, "Plan"),
    tabBar(
      [
        ["week", "Calendar"],
        ["days", "Day by day"],
      ],
      state.planView,
      (val) => {
        state.planView = val;
        route(false);
      }
    ),
    planNote ? h("p", { class: "note" }, planNote) : null,
    state.planView === "days" ? viewDays() : viewCalendar()
  );
}

function recipeCard(r) {
  return h(
    "a",
    { class: "card recipe-card", href: `#/recipe/${r.id}` },
    plate(r.id),
    h("span", { class: "meal-text" }, h("span", { class: "meal-name" }, r.title), h("span", { class: "note" }, `${r.cuisine}, ${r.time}`), slowBadge(needsSlowCooker(r)), " ", nightBadge(r)),
    isLiked(r.id) ? h("span", { class: "liked-mark", role: "img", "aria-label": "Liked" }, heart()) : null
  );
}

function viewRecipes() {
  const list = h("div", { class: "recipe-grid" });
  const tabs = h("div", null);
  const draw = () => {
    const { type, q } = state.recipeFilter;
    const needle = q.trim().toLowerCase();
    const rows = state.recipes.filter(
      (r) =>
        (type === "all" || (type === "liked" ? isLiked(r.id) : r.type === type)) &&
        (!needle || (r.title + " " + r.cuisine + " " + r.ingredients.join(" ")).toLowerCase().includes(needle))
    );
    // Newest cards first: they're the ones being cooked now.
    list.replaceChildren(...(rows.length ? rows.reverse().map(recipeCard) : [h("p", { class: "muted" }, type === "liked" && !needle ? "Nothing liked yet. Open a recipe and tap the heart." : "No recipes match.")]));
    tabs.replaceChildren(
      tabBar(
        [
          ["all", "All"],
          ["liked", "Liked"],
          ["dinner", "Dinners"],
          ["breakfast", "Baby breakfasts"],
          ["basics", "Basics"],
        ],
        type,
        (val) => {
          state.recipeFilter.type = val;
          draw();
        }
      )
    );
  };
  const search = h("input", {
    type: "search",
    placeholder: "Search recipes or ingredients",
    "aria-label": "Search recipes or ingredients",
    value: state.recipeFilter.q,
    oninput: (e) => {
      state.recipeFilter.q = e.target.value;
      draw();
    },
  });
  draw();
  return h("section", null, h("h2", null, "Recipes"), search, tabs, list);
}

// The method as a timeline. Dinner cards show clock times worked back from when you want to eat.
function methodSteps(r) {
  const clock = r.type === "dinner";
  const steps = stepsFor(r, state.cookSetting);
  return h(
    "ol",
    { class: "steps" },
    steps.map((s, i) => {
      const timed = typeof s.at === "number";
      const when = s.when || (timed && clock ? clockBefore(state.dinnerTime, s.at) : null);
      return h(
        "li",
        { class: "step" + (s.on ? " step-on" : "") + (s.when ? " step-other" : "") },
        h("span", { class: "step-num", "aria-hidden": "true" }, String(i + 1)),
        h(
          "div",
          { class: "step-body" },
          when || s.mins ? h("div", { class: "step-when" }, when ? h("strong", null, when) : null, s.mins ? h("span", null, timed && clock ? `to ${clockBefore(state.dinnerTime, s.at - s.mins)} (${fmtMins(s.mins)})` : fmtMins(s.mins)) : null) : null,
          s.title ? h("h4", null, s.title) : null,
          s.cook ? h("p", { class: "cook" }, s.cook) : null,
          h("p", null, s.text)
        )
      );
    })
  );
}

// Ingredient tick boxes, for getting everything out before you start. They stay on this phone and start fresh the
// next day, so a repeated meal never opens half ticked.
const GOT_PREFIX = "hm:got:";

function loadGot(id) {
  try {
    const saved = JSON.parse(localStorage.getItem(GOT_PREFIX + id) || "null");
    if (saved && saved.day === localISO()) return new Set(saved.items);
  } catch (e) {
    /* ignore */
  }
  return new Set();
}

function saveGot(id, got) {
  try {
    if (got.size) localStorage.setItem(GOT_PREFIX + id, JSON.stringify({ day: localISO(), items: [...got] }));
    else localStorage.removeItem(GOT_PREFIX + id);
  } catch (e) {
    /* ignore */
  }
}

function ingredientsCard(r) {
  const got = loadGot(r.id);
  const count = h("span", { class: "got-count", role: "status" });
  const clear = h(
    "button",
    {
      type: "button",
      class: "secondary small",
      onclick: () => {
        got.clear();
        saveGot(r.id, got);
        boxes.forEach((b) => (b.checked = false));
        show();
      },
    },
    "Clear ticks"
  );
  const show = () => {
    const n = r.ingredients.filter((i) => got.has(i)).length;
    count.textContent = n === r.ingredients.length ? "Everything's out" : `${n} of ${r.ingredients.length} out`;
    clear.hidden = !n;
  };
  const boxes = r.ingredients.map((i) =>
    h("input", {
      type: "checkbox",
      checked: got.has(i),
      onchange: (e) => {
        if (e.target.checked) got.add(i);
        else got.delete(i);
        saveGot(r.id, got);
        show();
      },
    })
  );
  show();
  return h(
    "div",
    { class: "card" },
    h("div", { class: "got-head" }, h("h3", null, "Ingredients"), count),
    h("ul", { class: "ingredients" }, r.ingredients.map((i, n) => h("li", null, h("label", null, boxes[n], h("span", null, i))))),
    clear
  );
}

function methodBlock(r) {
  const timed = r.type === "dinner" && startTimes(r, state.dinnerTime).length > 0;
  const settings = cookSettings(r);
  const box = h("div", null);
  const draw = () => {
    const time = h("input", {
      type: "time",
      step: "300",
      value: state.dinnerTime,
      "aria-label": "What time you want to eat",
      onchange: (e) => {
        if (!e.target.value) return;
        state.dinnerTime = e.target.value;
        try {
          localStorage.setItem(LS_DINNER, state.dinnerTime);
        } catch (err) {
          /* ignore */
        }
        list.replaceWith((list = methodSteps(r)));
      },
    });
    let list = methodSteps(r);
    const nodes = [
      timed ? h("label", { class: "eat-at" }, h("span", null, "Eating at"), time) : null,
      settings.length ? h("span", { class: "setting-label" }, "Slow cooker on") : null,
      settings.length
        ? tabBar(
            settings.map((x) => [x, x[0].toUpperCase() + x.slice(1)]),
            state.cookSetting,
            (val) => {
              state.cookSetting = val;
              draw();
            }
          )
        : null,
    ].filter(Boolean);
    box.replaceChildren(...(nodes.length ? [h("div", { class: "method-controls" }, nodes)] : []), list);
  };
  draw();
  return box;
}

function viewRecipe(id) {
  const r = state.byId[id];
  if (!r) return h("p", { class: "error" }, "Recipe not found.");
  const notesBox = h("div", null);
  const view = h(
    "section",
    { class: "recipe" },
    h("p", { class: "back" }, h("a", { href: "#/recipes" }, "All recipes")),
    h(
      "article",
      { class: "hero" },
      h(
        "div",
        { class: "hero-body" },
        h("div", { class: "hero-text" }, h("h2", null, r.title), slowBadge(needsSlowCooker(r)), " ", nightBadge(r), h("p", { class: "hero-note" }, r.time), h("p", { class: "hero-note" }, r.serves), h("div", { class: "hero-actions" }, likeButton(r.id))),
        plate(r.id, "hero-plate")
      )
    ),
    h(
      "div",
      { class: "recipe-cols" },
      h(
        "div",
        { class: "recipe-side" },
        ingredientsCard(r),
        h("div", { class: "card baby-card" }, h("h3", null, "Baby version"), h("p", { class: "baby" }, r.baby), chips(r.allergens), r.iron ? h("p", { class: "note" }, "Iron: " + r.iron) : null)
      ),
      h(
        "div",
        { class: "recipe-main" },
        h("div", { class: "card" }, h("h3", null, "Method"), methodBlock(r), r.notes ? h("p", { class: "note" }, r.notes) : null),
        h("div", { class: "card notes-card" }, h("h3", null, "What we'd change"), notesBox)
      )
    )
  );
  if (state.supabase && state.user) loadNotes(id, notesBox);
  else notesBox.append(h("p", { class: "muted" }, state.syncing ? "Loading notes..." : "Log in to note changes for next time."));
  return view;
}

async function loadNotes(recipeId, box) {
  box.replaceChildren(h("p", { class: "muted" }, "Loading notes..."));
  const { data, error } = await state.supabase
    .from("meal_notes")
    .select("id,note,created_at")
    .eq("recipe_key", recipeId)
    .order("created_at");
  if (error) {
    box.replaceChildren(h("p", { class: "error" }, "Couldn't load notes: " + error.message));
    return;
  }
  const items = data.length
    ? data.map((n) => h("p", { class: "note-item" }, n.note))
    : [h("p", { class: "muted" }, "Nothing yet. Claude reads these before planning this meal again.")];
  box.replaceChildren(...items, noteForm(recipeId, box));
}

function noteForm(recipeId, box) {
  const input = h("input", {
    type: "text",
    placeholder: "e.g. more lime, less rice",
    maxlength: "300",
  });
  return h(
    "form",
    {
      class: "row",
      onsubmit: async (e) => {
        e.preventDefault();
        const note = input.value.trim();
        if (!note) return;
        const { error } = await state.supabase.from("meal_notes").insert({ recipe_key: recipeId, note });
        if (error) {
          setStatus("Couldn't save the note: " + error.message);
          return;
        }
        loadNotes(recipeId, box);
      },
    },
    input,
    h("button", { type: "submit" }, "Add")
  );
}

// Double-tap (or double-click) anywhere on a row to tick it, so a stray touch while scrolling does nothing.
// Space or Enter on a focused row does the same for keyboard users. The amount box and buttons are left alone.
function tickItem(listId, item, extra, opts = {}) {
  const cb = h("input", {
    type: "checkbox",
    class: "tickbox",
    tabindex: "-1",
    "aria-hidden": "true",
    "data-list": listId,
    "data-item": item.id,
    checked: isChecked(listId, item.id),
    onclick: (e) => e.preventDefault(),
  });
  const q = opts.qty || null;
  let lastTap = null;
  let armTimer = null;
  const li = h(
    "li",
    {
      class: "tickrow",
      role: "checkbox",
      tabindex: "0",
      "aria-checked": String(isChecked(listId, item.id)),
      title: "Double-tap to tick off",
      onclick: (e) => {
        if (e.target.closest("input.buyqty, button, a, .qty")) {
          lastTap = null;
          return;
        }
        const cur = { t: Date.now(), x: e.clientX, y: e.clientY };
        if (isDoubleTap(lastTap, cur)) {
          lastTap = null;
          li.classList.remove("armed");
          toggleTick(listId, item.id);
        } else {
          lastTap = cur;
          li.classList.add("armed"); // first tap registered; a second one ticks it
          clearTimeout(armTimer);
          armTimer = setTimeout(() => li.classList.remove("armed"), 450);
        }
      },
      onkeydown: (e) => {
        if (e.target !== li || (e.key !== " " && e.key !== "Enter")) return;
        e.preventDefault();
        toggleTick(listId, item.id);
      },
    },
    cb,
    h("label", null, q ? q.name : item.text, q && q.note ? h("span", { class: "note itemnote" }, q.note) : null),
    q ? qtyEditor(listId, item, q) : null,
    extra || null
  );
  return li;
}

// Editable "buy" amount. The plan's number stays visible when you've changed it.
function qtyEditor(listId, item, q) {
  const key = tickKey(listId, item.id);
  const current = state.buyQty[key] ?? q.qty;
  const unit = q.unit ? " " + q.unit : "";
  const plan = h("span", { class: "note planqty" }, current !== q.qty ? `plan: ${q.qty}${unit}` : "");
  const input = h("input", {
    type: "number",
    class: "buyqty",
    min: "0",
    step: "any",
    inputmode: "decimal",
    value: String(current),
    "data-key": key,
    "data-plan": String(q.qty),
    "aria-label": `Amount to buy of ${q.name}`,
    onchange: async (e) => {
      const raw = e.target.value.trim();
      const n = raw === "" ? q.qty : Number(raw);
      if (!Number.isFinite(n) || n < 0) {
        e.target.value = String(state.buyQty[key] ?? q.qty);
        return;
      }
      await setBuyQty(listId, item, q.qty, n);
      plan.textContent = n !== q.qty ? `plan: ${q.qty}${unit}` : "";
    },
  });
  return h("span", { class: "qty" }, input, h("span", { class: "unit" }, q.unit || ""), plan);
}

/* Extras: household items that aren't part of the meal plan */

function extrasContent() {
  if (state.syncing) return [h("p", { class: "muted" }, "Connecting...")];
  if (!state.supabase) return [h("p", { class: "muted" }, "Extras need shared sync to be switched on.")];
  if (!state.user) return [h("p", { class: "muted" }, "Log in to add household items like cleaning supplies.")];
  if (state.extrasError) {
    return [h("p", { class: "error" }, "Extras aren't set up yet. Run the extras SQL in Supabase. (" + state.extrasError + ")")];
  }
  const input = h("input", {
    type: "text",
    placeholder: "Add an item, e.g. dishwasher tablets",
    maxlength: "200",
    "aria-label": "New shopping item",
  });
  const form = h(
    "form",
    {
      class: "row",
      onsubmit: async (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        input.value = "";
        await addExtra(text);
      },
    },
    input,
    h("button", { type: "submit" }, "Add")
  );
  const clear = state.extras.some((x) => isChecked("extras", x.id))
    ? h(
        "button",
        {
          type: "button",
          class: "secondary",
          onclick: async () => {
            for (const x of state.extras.filter((y) => isChecked("extras", y.id))) await removeExtra(x.id);
          },
        },
        "Remove ticked items"
      )
    : null;
  return [form, clear];
}

// Extras are shown inside the current list, so adding or removing one redraws the whole page.
// Keep whichever lists were open.
function drawExtras() {
  if (!location.hash.startsWith("#/shopping")) return;
  const open = new Set([...document.querySelectorAll("details[data-list][open]")].map((d) => d.dataset.list));
  route(false);
  document.querySelectorAll("details[data-list]").forEach((d) => {
    d.open = open.has(d.dataset.list);
  });
  refreshTicks();
}

// A list's items in store-walk order, with the extras slotted into the matching section
// (or "Other" if the aisle can't be guessed). Only the current list gets the extras.
// Items you've cleared (the "Clear ticked-off items" button) are hidden. The clear is stored as a tick under the
// list key "cleared", so it syncs between phones with no extra database setup.
function clearedKey(list, it) {
  return `${it.list || list.id}::${it.id}`;
}

function isCleared(list, it) {
  return isChecked("cleared", clearedKey(list, it));
}

function groupsFor(list, withExtras) {
  const items = list.items.filter((it) => !isCleared(list, it)).map((it) => ({ ...it }));
  if (withExtras) {
    for (const x of state.extras) {
      items.push({ id: x.id, text: x.item, extra: true, section: sectionForAisle(classifyExtra(x.item)) });
    }
  }
  return buildGroups(items, state.layout);
}

function extraRemoveBtn(x) {
  return h(
    "button",
    { type: "button", class: "secondary small", "aria-label": "Remove " + x.text, onclick: () => removeExtra(x.id) },
    "Remove"
  );
}

// Remove every ticked-off item from the list in one go: list items are marked cleared, ticked extras are deleted.
async function clearTickedOff(list) {
  const ticked = list.items.filter((it) => !isCleared(list, it) && isChecked(it.list || list.id, it.id));
  const extras = state.extras.filter((x) => isChecked("extras", x.id));
  const n = ticked.length + extras.length;
  if (!n) return;
  if (!window.confirm(`Remove ${n} ticked-off item${n === 1 ? "" : "s"} from the list?`)) return;
  await Promise.all(ticked.map((it) => setChecked("cleared", clearedKey(list, it), true)));
  for (const x of extras) await removeExtra(x.id);
  drawExtras();
}

function viewShopping() {
  const note = state.syncing
    ? "Double-tap an item to tick it off."
    : state.supabase
    ? state.user
      ? "Double-tap an item to tick it off. Ticks sync live between your phones."
      : "Double-tap an item to tick it off. Log in so ticks sync between your phones; until then they save on this device only."
    : "Double-tap an item to tick it off. Ticks save on this device only.";
  const list = state.shopping[0];
  const body = list
    ? h(
        "details",
        { class: "list card", "data-list": list.id, open: true },
        h("summary", null, list.title, h("span", { class: "progress" })),
        h("p", { class: "note" }, `Covers ${list.covers}. ${list.estimate}`),
        groupsFor(list, true).map((g) =>
          h(
            "div",
            { class: "group" },
            h("div", { class: "store" }, g.store),
            h(
              "ul",
              { class: "ticks" },
              g.items.map((it) =>
                it.extra
                  ? tickItem("extras", it, extraRemoveBtn(it))
                  : tickItem(it.list || list.id, it, null, { qty: parseQty(it.text) })
              )
            )
          )
        ),
        h("p", { class: "muted shop-nomatch" }, "Nothing on the list matches that."),
        h(
          "button",
          { type: "button", class: "secondary clear-ticks", hidden: true, onclick: () => clearTickedOff(list) },
          "Clear ticked-off items"
        )
      )
    : h("p", { class: "muted" }, "No shopping list yet.");
  return h(
    "section",
    null,
    h("h2", null, "Shopping"),
    h("p", { class: "muted" }, note),
    state.layout.note ? h("p", { class: "muted" }, state.layout.note) : null,
    h("input", {
      type: "search",
      id: "shop-search",
      class: "shop-search",
      placeholder: "Search the shopping list",
      "aria-label": "Search the shopping list",
      value: state.shopSearch,
      oninput: (e) => {
        state.shopSearch = e.target.value;
        applyShopSearch();
      },
    }),
    body,
    h(
      "details",
      { class: "list card", "data-list": "extras", open: true },
      h("summary", null, "Add an extra item", h("span", { class: "progress" })),
      h("p", { class: "note" }, "Add anything that isn't on the list: a forgotten ingredient, cleaning supplies, toiletries. It lands in the list under the matching aisle, or under Household and other if I can't tell. Either of you can add from your phone."),
      h("div", { id: "extras-box" }, extrasContent().filter(Boolean))
    )
  );
}

// Search box above the shopping list. It only toggles classes on the rows (no redraw), so ticks and the
// ticked-off sorting carry on as normal, and the search survives a redraw because it lives in state.
function applyShopSearch() {
  const box = document.getElementById("shop-search");
  const details = box && box.parentElement.querySelector("details[data-list]:not([data-list=extras])");
  if (!details) return;
  const searching = state.shopSearch.trim() !== "";
  details.classList.toggle("searching", searching);
  details.querySelectorAll("li.tickrow").forEach((li) => {
    const text = (li.querySelector("label") || li).textContent;
    li.classList.toggle("nomatch", searching && !matchesSearch(text, state.shopSearch));
  });
}

/* Freezer inventory */

function notReady(name, ready, error, sqlName) {
  if (state.syncing) return [h("p", { class: "muted" }, "Connecting...")];
  if (!state.supabase) return [h("p", { class: "muted" }, `${name} needs shared sync to be switched on.`)];
  if (!state.user) return [h("p", { class: "muted" }, `Log in to see and update the ${name.toLowerCase()}.`)];
  if (error) {
    return [
      h("p", { class: "error" }, `${name} isn't set up yet. Run sql/${sqlName} in Supabase, then refresh. (${error})`),
    ];
  }
  return null;
}

async function adjustFreezer(it, delta) {
  const next = Number(it.portions) + delta;
  const { error } =
    next <= 0
      ? await state.supabase.from("meal_freezer").delete().eq("id", it.id)
      : await state.supabase.from("meal_freezer").update({ portions: next }).eq("id", it.id);
  if (error) setStatus("Couldn't update the freezer: " + error.message);
  await loadFreezer();
  drawFreezer();
}

async function removeFreezer(it) {
  if (!window.confirm(`Remove ${it.item} from the freezer list?`)) return;
  const { error } = await state.supabase.from("meal_freezer").delete().eq("id", it.id);
  if (error) setStatus("Couldn't remove that: " + error.message);
  await loadFreezer();
  drawFreezer();
}

function freezerRow(it, today) {
  const age = ageDays(it.made_on, today);
  const oldish = age >= 90;
  return h(
    "article",
    { class: "card" },
    h("h3", null, it.item, " ", h("span", { class: "chip" }, `${it.portions} portion${it.portions === 1 ? "" : "s"}`)),
    h(
      "p",
      { class: "note" },
      `Made ${fmtDate(it.made_on)} (${age <= 0 ? "today" : age === 1 ? "yesterday" : age + " days ago"})`,
      oldish ? " | Use soon: over 3 months" : ""
    ),
    h(
      "div",
      { class: "row" },
      h(
        "button",
        { type: "button", class: "secondary small", onclick: () => adjustFreezer(it, -1) },
        it.portions <= 1 ? "Used the last one" : "Used one"
      ),
      h("button", { type: "button", class: "secondary small", onclick: () => adjustFreezer(it, 1) }, "Add one"),
      h("button", { type: "button", class: "secondary small", onclick: () => removeFreezer(it) }, "Remove")
    )
  );
}

function freezerContent() {
  const blocked = notReady("Freezer", state.freezerReady, state.freezerError, "2026-11-freezer-and-spend.sql");
  if (blocked) return blocked;
  const today = localISO();
  return [
    nightBanner(false),
    h(
      "p",
      { class: "muted" },
      `${freezerSummary(state.freezer)} portion${freezerSummary(state.freezer) === 1 ? "" : "s"} in the freezer. Count adult-sized portions that you can take to work.`
    ),
    state.freezer.length ? state.freezer.map((it) => freezerRow(it, today)) : h("p", { class: "muted" }, "Nothing in the freezer yet."),
    h("p", { class: "note" }, "The 3 month flag is a rough quality guide only, not a food safety rule."),
  ];
}

function drawFreezer() {
  const box = document.getElementById("freezer-box");
  if (box) box.replaceChildren(...freezerContent().flat().filter(Boolean));
}

function freezerForm() {
  const item = h("input", {
    type: "text",
    placeholder: "What is it? e.g. Red lentil dahl",
    maxlength: "120",
    required: true,
    list: "freezer-recipes",
    "aria-label": "Freezer item",
  });
  const portions = h("input", { type: "number", min: "1", max: "50", value: "2", "aria-label": "Portions" });
  const made = h("input", { type: "date", value: localISO(), "aria-label": "Date made" });
  const titles = state.recipes.filter((r) => r.type === "dinner" || r.type === "basics");
  return h(
    "form",
    {
      class: "card",
      onsubmit: async (e) => {
        e.preventDefault();
        const text = item.value.trim();
        const n = parseInt(portions.value, 10);
        if (!text || !(n >= 1 && n <= 50)) return;
        const match = titles.find((r) => r.title.toLowerCase() === text.toLowerCase());
        const { error } = await state.supabase
          .from("meal_freezer")
          .insert({ item: text, portions: n, made_on: made.value || localISO(), recipe_key: match ? match.id : null });
        if (error) {
          setStatus("Couldn't add that: " + error.message);
          return;
        }
        item.value = "";
        await loadFreezer();
        drawFreezer();
      },
    },
    h("h3", null, "Add to the freezer"),
    h("datalist", { id: "freezer-recipes" }, titles.map((r) => h("option", { value: r.title }))),
    item,
    h("div", { class: "row" }, h("label", { class: "inline" }, "Portions", portions), h("label", { class: "inline" }, "Made", made)),
    h("button", { type: "submit" }, "Add")
  );
}

function viewFreezer() {
  return h(
    "section",
    null,
    h("h2", null, "Freezer"),
    state.freezerReady ? freezerForm() : null,
    h("div", { id: "freezer-box" }, freezerContent().flat().filter(Boolean))
  );
}

/* Grocery spend */

const SPEND_STORES = ["Woolworths", "Butcher", "Fruit grocer", "Seafood", "Other"];

async function removeSpend(e) {
  if (!window.confirm(`Remove ${fmtMoney(e.amount)} at ${e.store}?`)) return;
  const { error } = await state.supabase.from("meal_spend").delete().eq("id", e.id);
  if (error) setStatus("Couldn't remove that: " + error.message);
  await loadSpend();
  drawSpend();
}

function spendContent() {
  const blocked = notReady("Spend tracker", state.spendReady, state.spendError, "2026-11-freezer-and-spend.sql");
  if (blocked) return blocked;
  const today = localISO();
  const fn = fortnightFor(today, state.spendOffset);
  const sum = summariseSpend(state.spend, fn, FORTNIGHT_BUDGET, today);
  const stepper = h(
    "div",
    { class: "row" },
    h(
      "button",
      {
        type: "button",
        class: "secondary small",
        onclick: () => {
          state.spendOffset -= 1;
          drawSpend();
        },
      },
      "Earlier"
    ),
    h("span", { class: "grow" }, `${fmtDate(fn.start)} to ${fmtDate(fn.end)}${sum.isCurrent ? " (this fortnight)" : ""}`),
    h(
      "button",
      {
        type: "button",
        class: "secondary small",
        disabled: state.spendOffset >= 0,
        onclick: () => {
          state.spendOffset += 1;
          drawSpend();
        },
      },
      "Later"
    )
  );
  const stores = Object.entries(sum.byStore).sort((a, b) => b[1] - a[1]);
  const status = sum.over
    ? `${fmtMoney(-sum.remaining)} over budget`
    : `${fmtMoney(sum.remaining)} left`;
  const pace = sum.isCurrent
    ? `Day ${sum.dayNumber} of 14. An even pace would be about ${fmtMoney(sum.paceTarget)} by today${
        sum.total > sum.paceTarget ? ", so you're running ahead of it." : "."
      }`
    : null;
  return [
    stepper,
    h(
      "div",
      { class: "card" },
      h("div", { class: "big" }, fmtMoney(sum.total), h("span", { class: "muted" }, ` of ${fmtMoney(FORTNIGHT_BUDGET)}`)),
      h("div", { class: "bar" + (sum.over ? " over" : "") }, h("span", { style: `width:${sum.pct}%` })),
      h("p", null, status),
      pace ? h("p", { class: "note" }, pace) : null,
      stores.length
        ? h("ul", { class: "plain" }, stores.map(([name, amt]) => h("li", null, `${name}: ${fmtMoney(amt)}`)))
        : null
    ),
    sum.entries.length
      ? sum.entries.map((e) =>
          h(
            "article",
            { class: "card spend-row" },
            h("div", null, h("strong", null, fmtMoney(e.amount)), ` ${e.store}`, h("div", { class: "note" }, fmtDate(e.spent_on) + (e.note ? " | " + e.note : ""))),
            h("button", { type: "button", class: "secondary small", "aria-label": "Remove entry", onclick: () => removeSpend(e) }, "Remove")
          )
        )
      : h("p", { class: "muted" }, "Nothing logged for this fortnight yet."),
    h(
      "p",
      { class: "note" },
      "Counts all family groceries, not just the meal lists. Fortnights run Wednesday to Tuesday, from the first shop day of each plan."
    ),
  ];
}

function drawSpend() {
  const box = document.getElementById("spend-box");
  if (box) box.replaceChildren(...spendContent().flat().filter(Boolean));
}

function spendForm() {
  const date = h("input", { type: "date", value: localISO(), required: true, "aria-label": "Date" });
  const store = h(
    "select",
    { "aria-label": "Store" },
    SPEND_STORES.map((n) => h("option", { value: n }, n))
  );
  const amount = h("input", {
    type: "text",
    inputmode: "decimal",
    placeholder: "Total, e.g. 182.40",
    required: true,
    "aria-label": "Amount in dollars",
  });
  const note = h("input", { type: "text", placeholder: "Note (optional)", maxlength: "200", "aria-label": "Note" });
  return h(
    "form",
    {
      class: "card",
      onsubmit: async (e) => {
        e.preventDefault();
        const n = Math.round(Number(amount.value.replace(/[$,\s]/g, "")) * 100) / 100;
        if (!Number.isFinite(n) || n <= 0 || n >= 5000) {
          setStatus("Enter the shop total as a dollar amount, like 182.40.");
          return;
        }
        const when = date.value || localISO();
        const { error } = await state.supabase
          .from("meal_spend")
          .insert({ spent_on: when, store: store.value, amount: n, note: note.value.trim() || null });
        if (error) {
          setStatus("Couldn't save that: " + error.message);
          return;
        }
        amount.value = "";
        note.value = "";
        // Jump to the fortnight the entry landed in so you can see it.
        state.spendOffset = diffDays(fortnightFor(when).start, fortnightFor(localISO()).start) / 14;
        await loadSpend();
        drawSpend();
      },
    },
    h("h3", null, "Log a shop"),
    h("div", { class: "row" }, date, store),
    h("div", { class: "row" }, amount),
    h("div", { class: "row" }, note),
    h("button", { type: "submit" }, "Add")
  );
}

function viewSpend() {
  state.spendOffset = Math.min(state.spendOffset, 0);
  return h(
    "section",
    null,
    h("h2", null, "Spend"),
    state.spendReady ? spendForm() : null,
    h("div", { id: "spend-box" }, spendContent().flat().filter(Boolean))
  );
}

function viewAccount() {
  if (state.syncing) return h("section", null, h("h2", null, "Account"), h("p", { class: "muted" }, "Connecting..."));
  if (!state.supabase) {
    return h(
      "section",
      null,
      h("h2", null, "Account"),
      h("p", { class: "muted" }, "Shared sync isn't switched on yet. Ticks save on this device only.")
    );
  }
  if (state.user) {
    return h(
      "section",
      null,
      h("h2", null, "Account"),
      h("p", null, "You're logged in. Ticks, extras, notes, shifts, freezer and spend sync live."),
      h(
        "button",
        {
          type: "button",
          onclick: async () => {
            await state.supabase.auth.signOut();
            location.hash = "#/today";
          },
        },
        "Log out"
      )
    );
  }
  const email = h("input", { type: "email", id: "email", autocomplete: "username", required: true });
  const pass = h("input", { type: "password", id: "pass", autocomplete: "current-password", required: true });
  const err = h("p", { class: "error" });
  return h(
    "section",
    null,
    h("h2", null, "Log in"),
    h(
      "form",
      {
        onsubmit: async (e) => {
          e.preventDefault();
          err.textContent = "";
          const { error } = await state.supabase.auth.signInWithPassword({
            email: email.value.trim(),
            password: pass.value,
          });
          if (error) err.textContent = error.message;
          else location.hash = "#/shopping";
        },
      },
      h("label", { for: "email" }, "Email"),
      email,
      h("label", { for: "pass" }, "Password"),
      pass,
      h("p", null, h("button", { type: "submit" }, "Log in")),
      err
    )
  );
}

/* ---------- router ---------- */

let planNote = "";

function currentPage() {
  return location.hash.replace(/^#\/?/, "").split("/")[0] || "today";
}

// Redraw with fresh data, but never while someone is typing in a box on the page.
function redrawWhenIdle() {
  const el = document.activeElement;
  if (el && app.contains(el) && /^(INPUT|SELECT)$/.test(el.tagName) && el.type !== "checkbox") {
    el.addEventListener("blur", () => setTimeout(redrawWhenIdle, 200), { once: true });
    return;
  }
  if (currentPage() === "shopping") drawExtras();
  else route(false);
}

let shownOn = ""; // the date the page was last drawn for
let hiddenAt = 0;

// Phones pause pages in the background, so catch up on the day and on shared changes when one comes back.
async function onReturn() {
  if (document.visibilityState === "hidden") {
    hiddenAt = Date.now();
    return;
  }
  const away = Date.now() - hiddenAt;
  if (shownOn !== localISO()) redrawWhenIdle();
  if (!state.user || away < 60000) return;
  await loadSharedData();
  redrawWhenIdle();
}

function route(scrollTop) {
  const page = currentPage();
  const arg = location.hash.split("/")[2];
  shownOn = localISO();
  let view;
  switch (page) {
    case "plan":
      view = viewPlan(planNote);
      break;
    case "recipes":
      view = viewRecipes();
      break;
    case "recipe":
      view = viewRecipe(arg);
      break;
    case "shopping":
      view = viewShopping();
      break;
    case "freezer":
      view = viewFreezer();
      break;
    case "spend":
      view = viewSpend();
      break;
    case "account":
      view = viewAccount();
      break;
    default:
      view = viewToday();
  }
  app.replaceChildren(view);
  if (page === "shopping") applyShopSearch();
  document.querySelectorAll("[data-page]").forEach((a) => {
    const p = a.dataset.page;
    const on = p === page || (p === "recipes" && page === "recipe");
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  if (scrollTop) window.scrollTo(0, 0);
  updateProgress();
}

/* ---------- start ---------- */

async function init() {
  loadWeather();
  try {
    const [recipes, plan, shopping, layout] = await Promise.all([
      loadJSON("data/recipes.json"),
      loadJSON("data/plan.json"),
      loadJSON("data/shopping.json"),
      loadJSON("data/store-layout.json"),
    ]);
    state.recipes = recipes;
    state.byId = Object.fromEntries(recipes.map((r) => [r.id, r]));
    state.plan = plan.days;
    planNote = plan.note || "";
    state.shopping = shopping;
    state.layout = layout;
  } catch (e) {
    app.replaceChildren(h("p", { class: "error" }, "Couldn't load the meal data. Try refreshing."));
    return;
  }
  loadLocalChecks();
  loadLocalQty();
  // Show the plan straight away; shifts, ticks and the rest fill in once the login check is done.
  window.addEventListener("hashchange", () => route(true));
  route(false);
  await initSupabase();
  await loadSharedData();
  state.syncing = false;
  if (state.supabase && !state.user) {
    state.pending = {}; // logged out: ticks stay on this phone only
    savePending();
  }
  startRealtime();
  updateNav();
  redrawWhenIdle();
  document.addEventListener("visibilitychange", onReturn);
  window.addEventListener("online", async () => {
    if (!state.user) return;
    await loadSharedData();
    redrawWhenIdle();
  });
}

init();
