// Draws a top-down picture of a dish from its own ingredient list, as an SVG string.
// No photos to find or host: a new recipe gets a picture as soon as its card exists.

// First match wins, so specific names sit above general ones. `skip` is for things you can't see on the plate.
const FOODS = [
  [/stock|\boil\b|water|breast milk|salt|black pepper|paprika|cumin|ground cor|turmeric|masala|cinnamon|oregano|thyme|herbs|garlic|ginger|onion powder|soy sauce|to serve/i, null],
  [/meatball/i, "ball", ["#7a3b22", "#8f4a2c"], 3],
  [/salmon/i, "fillet", ["#f58a6b", "#ffb59d"], 3],
  [/prawn/i, "prawn", ["#ff9a76", "#ffd0bd"], 3],
  [/chicken/i, "chunk", ["#e0a35c", "#c98641"], 3],
  [/pork/i, "shred", ["#b5653d", "#d08a5c"], 3],
  [/beef|mince/i, "chunk", ["#7a3f28", "#95523a"], 3],
  [/tofu/i, "chunk", ["#f3dfb0", "#e2c27f"], 3],
  [/\beggs?\b/i, "egg", ["#fffdf6", "#ffb42e"], 2],
  [/chickpea/i, "dot", ["#e3b866", "#cf9f48"], 2],
  [/black bean/i, "dot", ["#33222c", "#4a3340"], 2],
  [/lentil/i, "dot", ["#d9793a", "#c4642a"], 2],
  [/edamame|peas/i, "dot", ["#86bf3f", "#6aa52f"], 2],
  [/corn/i, "dot", ["#ffd23f", "#f5b91e"], 2],
  [/berr/i, "dot", ["#7b2a63", "#c4325b"], 2],
  [/avocado/i, "avo", ["#cfe07a", "#4f8a3a"], 2],
  [/lime/i, "wheel", ["#b8dc4c", "#6fa82e"], 1],
  [/lemon/i, "wheel", ["#ffe25c", "#f2c01d"], 1],
  [/cucumber|zucchini/i, "wheel", ["#d8ecb0", "#4d8f3f"], 1],
  [/red cabbage/i, "shred", ["#8d3a86", "#b25aa6"], 2],
  [/spinach|lettuce|parsley|basil/i, "leaf", ["#3f8f45", "#5fae4f"], 2],
  [/broccoli|green bean/i, "floret", ["#3d8a3f", "#5da748"], 2],
  [/cauliflower/i, "floret", ["#f4ecd6", "#e3d5ae"], 2],
  [/carrot/i, "coin", ["#ff8a2b", "#f06f12"], 2],
  [/sweet potato/i, "stick", ["#f58235", "#dd6a20"], 2],
  [/potato/i, "stick", ["#f2cf7a", "#dcb050"], 2],
  [/tomato/i, "coin", ["#e8432f", "#c92f22"], 2],
  [/capsicum/i, "stick", ["#e23b2e", "#c42a22"], 1],
  [/mango/i, "chunk", ["#ffb52b", "#ff9f12"], 2],
  [/banana/i, "coin", ["#fbe89a", "#ecd06a"], 2],
  [/kiwi/i, "wheel", ["#a7cf3f", "#7a9d2a"], 2],
  [/apple/i, "crescent", ["#f6e3a4", "#d4472f"], 1],
  [/red onion/i, "crescent", ["#c45c97", "#8d2f69"], 1],
  [/chilli/i, null],
  [/tortilla/i, "round", ["#f3dcae", "#d9b06d"], 2],
  [/sourdough|bread|toast|rolls?\b/i, "toast", ["#e9bd78", "#b87a35"], 2],
  [/rice\b/i, "grain", ["#fffaf0", "#efe4c8"], 1],
  [/orzo|pasta|linguine|noodle|couscous/i, "grain", ["#f7dc93", "#e6bf63"], 1],
  [/oats|weet-?bix|cereal/i, "grain", ["#d9a963", "#bd8840"], 1],
  [/yoghurt|ricotta|cheese|feta|tahini|parmesan/i, "dollop", ["#fffdf7", "#f0e8d8"], 1],
  [/peanut butter/i, "dollop", ["#c98a45", "#a96d2e"], 1],
];

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The visible foods in a recipe, most important first, each shape and colour once.
export function visibleFoods(recipe) {
  const seen = new Set();
  const out = [];
  const lines = /meatball/i.test(recipe.title) ? ["meatball", ...recipe.ingredients.filter((i) => !/mince|\begg/i.test(i))] : recipe.ingredients;
  for (const line of lines) {
    const hit = FOODS.find(([re]) => re.test(line));
    if (!hit || !hit[1]) continue;
    const [, shape, colours, weight] = hit;
    const key = shape + colours[0];
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ shape, colours, weight });
  }
  return out.sort((a, b) => b.weight - a.weight);
}

const n = (x) => x.toFixed(1);

// One piece of food centred on 0,0. `r` is a random function.
function piece(shape, [a, b], r) {
  switch (shape) {
    case "ball":
      return `<circle r="6.4" fill="${b}"/><circle r="5.6" cx="-.6" cy="-.7" fill="${a}"/><circle r="1.5" cx="-2.2" cy="-2.4" fill="#fff" opacity=".22"/>`;
    case "fillet":
      return `<rect x="-13" y="-7" width="26" height="14" rx="6" fill="${a}"/><path d="M-8-6q3 6 0 12M-2-6.6q3 6.6 0 13.2M4-6.6q3 6.6 0 13.2M9-5.6q2 5.6 0 11" stroke="${b}" stroke-width="1.3" fill="none"/>`;
    case "prawn":
      return `<path d="M-5 3A6 6 0 1 1 4.5 4" fill="none" stroke="${a}" stroke-width="5" stroke-linecap="round"/><path d="M-5.2-1l3 .6M-2-5l1.4 2.6M3-4.6l-1.6 2.4" stroke="${b}" stroke-width="1.1"/><path d="M4.5 4l3.5 3.5-5 .5z" fill="#e8623d"/>`;
    case "chunk": {
      const w = 7 + r() * 3;
      return `<rect x="${n(-w / 2)}" y="-3.8" width="${n(w)}" height="7.6" rx="2.4" fill="${r() < 0.5 ? a : b}"/><path d="M${n(-w / 2 + 2)}-2h${n(w - 5)}" stroke="#fff" stroke-width="1" opacity=".25" stroke-linecap="round"/>`;
    }
    case "shred":
      return `<path d="M-7 ${n(r() * 3)}q4 ${n(-5 - r() * 3)} 7 0t7-1" fill="none" stroke="${r() < 0.5 ? a : b}" stroke-width="2.3" stroke-linecap="round"/>`;
    case "egg":
      return `<path d="M-9 0c-1-6 4-9 9-8s10 2 9 8-5 8-10 8-7-3-8-8z" fill="${a}"/><circle r="4" fill="${b}"/><circle r="1.1" cx="-1.3" cy="-1.4" fill="#fff" opacity=".6"/>`;
    case "dot":
      return `<circle r="2.5" fill="${r() < 0.6 ? a : b}"/>`;
    case "crescent":
      return `<path d="M-9-2Q0 9 9-2Q0 2.5-9-2z" fill="${b}"/><path d="M-8-2Q0 6.5 8-2Q0 2.5-8-2z" fill="${a}"/>`;
    case "avo":
      return `<path d="M0-10C4-10 4-5 6.5-1S7 9 0 9-9 4-6.5-1-4-10 0-10z" fill="${b}"/><path d="M0-8.5C3-8.5 3-4 5-.5S5.5 7.5 0 7.5-7 3-5-.5-3-8.5 0-8.5z" fill="${a}"/><circle cy="2" r="3.2" fill="#8a5a33"/><circle cx="-1" cy="1" r=".9" fill="#fff" opacity=".35"/>`;
    case "wheel":
      return `<circle r="6.5" fill="${b}"/><circle r="5.4" fill="${a}"/><path d="M0-4.6V4.6M-4-2.3L4 2.3M-4 2.3L4-2.3" stroke="#fff" stroke-width=".9" opacity=".7"/>`;
    case "leaf":
      return `<path d="M-7 0Q-1-6.5 7 0Q-1 6.5-7 0z" fill="${r() < 0.5 ? a : b}"/><path d="M-6 0H5" stroke="#fff" stroke-width=".7" opacity=".4"/>`;
    case "floret":
      return `<path d="M-1.5 1h3l1 6h-5z" fill="#b9d58a"/><circle cx="-3.4" r="3.4" fill="${b}"/><circle cx="3.4" r="3.4" fill="${b}"/><circle cy="-2.6" r="4" fill="${a}"/>`;
    case "coin":
      return `<circle r="4.6" fill="${b}"/><circle r="3.7" fill="${a}"/>`;
    case "stick":
      return `<rect x="-8" y="-2" width="16" height="4" rx="1.6" fill="${r() < 0.5 ? a : b}"/>`;
    case "grain":
      return `<rect x="-2.2" y="-.9" width="4.4" height="1.8" rx=".9" fill="${r() < 0.6 ? a : b}"/>`;
    case "dollop":
      return `<path d="M-7 1c0-6 4-8 8-7s7 4 6 8-5 5-8 4.5-6-2-6-5.5z" fill="${b}"/><path d="M-5 0c0-4 3-6 6-5s5 3 4 6-3 3-5 3-5-1-5-4z" fill="${a}"/>`;
    default:
      return "";
  }
}

// How many of each shape make a cluster, and how far apart they sit.
const CLUSTER = {
  ball: [4, 8], fillet: [1, 0], prawn: [4, 9], chunk: [6, 9], shred: [9, 8], egg: [1, 0], dot: [15, 8.5], crescent: [3, 5], avo: [1, 0],
  wheel: [2, 6], leaf: [6, 8], floret: [3, 8], coin: [4, 7], stick: [4, 6], grain: [26, 10], dollop: [1, 0],
};

let drawn = 0;

const RIMS = ["#f7f8f4", "#cfe0e8", "#f4c9b8", "#dfe6c8", "#d9d2ea", "#f6dfa4"];

export function plateSVG(recipe) {
  const seed = hash(recipe.id);
  const r = rng(seed);
  const foods = visibleFoods(recipe);
  const rim = RIMS[seed % RIMS.length];
  const cid = `plate-${++drawn}`;
  const pancakes = /pancake|fritter|patties/i.test(recipe.title);
  const oats = /oats|porridge|weet-?bix|yoghurt with/i.test(recipe.title);
  const base = pancakes
    ? { shape: "round", colours: ["#e8b45f", "#b9762c"] }
    : foods.find((f) => f.shape === "toast" || f.shape === "round");
  const saucy = /curry|korma|dahl|ragu|chilli|sauce|skillet|tagine|keema|orzo|shakshuka|birria/i.test(recipe.title);
  // Cereal stirred through yoghurt isn't a bed, so grains only show under a dish that has no toast or pancakes.
  const bed = base ? null : foods.find((f) => f.shape === "grain" && (oats || f.colours[0] !== "#d9a963"));
  const hideEgg = pancakes || /meatball|burger|patties|fried rice/i.test(recipe.title);
  let art = "";

  if (saucy) art += `<circle cx="60" cy="60" r="41" fill="${/korma|curry|orzo/i.test(recipe.title) ? "#f0b450" : "#d2502f"}"/><circle cx="54" cy="54" r="30" fill="#fff" opacity=".08"/>`;
  if (oats) art += `<circle cx="60" cy="60" r="44" fill="#f3e6c8"/><path d="M34 52q14-16 32-8t24-4M30 72q18 10 34 2t28 0" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".55"/>`;
  if (bed) {
    // a loose scatter of grains under everything
    for (let i = 0; i < 150; i++) {
      const t = r() * 6.283;
      const d = Math.sqrt(r()) * 37;
      art += `<g transform="translate(${n(60 + Math.cos(t) * d)} ${n(60 + Math.sin(t) * d)}) rotate(${n(r() * 180)})">${piece("grain", bed.colours, r)}</g>`;
    }
  }
  if (base) {
    const [a, b] = base.colours;
    art +=
      base.shape === "round"
        ? [[42, 52, -18], [76, 48, 14], [60, 80, 4]].map(([x, y, q]) => `<g transform="translate(${x} ${y}) rotate(${q})"><circle r="20" fill="${b}"/><circle r="18.6" fill="${a}"/><circle cx="-6" cy="5" r="2" fill="${b}" opacity=".5"/><circle cx="8" cy="-7" r="1.6" fill="${b}" opacity=".5"/></g>`).join("")
        : [40, 60, 80].map((x) => `<g transform="translate(${x} 60) rotate(${n(-5 + r() * 10)})"><rect x="-9" y="-29" width="18" height="58" rx="4" fill="${b}"/><rect x="-7.4" y="-27.4" width="14.8" height="54.8" rx="3" fill="${a}"/></g>`).join("");
  }

  const picks = foods.filter((f) => f !== base && f.shape !== "grain" && !(hideEgg && f.shape === "egg") && !(base && (f.shape === "toast" || f.shape === "round"))).slice(0, 6);
  const start = r() * 6.283;
  // Spread clusters around the plate; draw light garnishes last so they sit on top.
  const spots = picks.map((f, i) => {
    const t = start + (i / Math.max(1, picks.length)) * 6.283;
    const d = picks.length === 1 ? 0 : 21;
    return { f, x: 60 + Math.cos(t) * d, y: 60 + Math.sin(t) * d };
  });
  const LAYER = { leaf: 0, shred: 1, chunk: 2, dot: 3, stick: 3, floret: 4, coin: 4, ball: 5, prawn: 5, fillet: 5, egg: 5, avo: 6, crescent: 6, wheel: 7, dollop: 7 };
  spots.sort((a, b) => (LAYER[a.f.shape] || 0) - (LAYER[b.f.shape] || 0));
  for (const { f, x, y } of spots) {
    const [count, spread] = CLUSTER[f.shape];
    for (let i = 0; i < count; i++) {
      const t = i * 2.4 + r();
      const d = count === 1 ? 0 : spread * Math.sqrt((i + 0.4) / count) * 1.25;
      art += `<g transform="translate(${n(x + Math.cos(t) * d)} ${n(y + Math.sin(t) * d)}) rotate(${n(r() * 360)})">${piece(f.shape, f.colours, r)}</g>`;
    }
  }

  return `<svg viewBox="0 0 120 120" aria-hidden="true" focusable="false"><defs><clipPath id="${cid}"><circle cx="60" cy="60" r="47"/></clipPath></defs><circle cx="60" cy="63" r="56" fill="#000" opacity=".14"/><circle cx="60" cy="60" r="56" fill="${rim}"/><circle cx="60" cy="60" r="48.5" fill="#000" opacity=".1"/><circle cx="60" cy="60" r="47" fill="#fdfdfa"/><g clip-path="url(#${cid})"><g transform="translate(60 60) scale(1.18) translate(-60 -60)">${art}</g></g></svg>`;
}
