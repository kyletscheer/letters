/*
 * Wordle Optimizer worker: all of the heavy information-theory math runs here so
 * the page stays responsive.
 *
 * Feedback patterns are encoded base-3 per tile (0 = gray, 1 = yellow, 2 = green),
 * first letter most significant, so 242 means "all green".
 *
 * Messages in:
 *   {type:'init', answers, guesses}
 *   {type:'score', id, words}          -> metrics for a fixed set of opening guesses
 *   {type:'simulate', id, words}       -> play every answer with these openers, then an entropy solver
 *   {type:'combos', id, combos}        -> joint metrics for many word sets
 */

const ALL_GREEN = 242;
let ANSWERS = [];        // strings
let GUESSES = [];        // strings (answers first, then other allowed guesses)
let A = null;            // Uint8Array(N*5) encoded answers
let NA = 0;
let NG = 0;
let TABLE = null;        // Uint8Array(NG*NA) pattern of guess g vs answer a
let guessIndex = new Map();
let BITS = null;         // Float32Array(NG) entropy of every allowed guess
let sortedBits = null;   // descending copy for rank lookups
const isAnswer = new Set();

const cnt = new Int8Array(26);
function encodeWord(w) {
  const e = new Uint8Array(5);
  for (let i = 0; i < 5; i++) e[i] = w.charCodeAt(i) - 97;
  return e;
}

// Feedback for guess g (5 codes) against answer stored at A[ao..ao+4]
function pattern(g, ao) {
  cnt.fill(0);
  let greens = 0;
  for (let i = 0; i < 5; i++) {
    if (g[i] === A[ao + i]) greens |= 1 << i; else cnt[A[ao + i]]++;
  }
  let p = 0;
  for (let i = 0; i < 5; i++) {
    let t = 0;
    if (greens & (1 << i)) t = 2;
    else if (cnt[g[i]] > 0) { t = 1; cnt[g[i]]--; }
    p = p * 3 + t;
  }
  return p;
}

function patternsFor(word) {
  const gi = guessIndex.get(word);
  if (gi !== undefined) return TABLE.subarray(gi * NA, gi * NA + NA);
  const g = encodeWord(word);
  const out = new Uint8Array(NA);
  for (let a = 0; a < NA; a++) out[a] = pattern(g, a * 5);
  return out;
}

function entropyOfCounts(counts, total) {
  let h = 0;
  for (const c of counts) if (c) { const p = c / total; h -= p * Math.log2(p); }
  return h;
}

function init(answers, guesses) {
  ANSWERS = answers;
  const seen = new Set();
  GUESSES = [];
  for (const w of [...answers, ...guesses]) if (!seen.has(w)) { seen.add(w); GUESSES.push(w); }
  answers.forEach(w => isAnswer.add(w));
  NA = ANSWERS.length; NG = GUESSES.length;
  A = new Uint8Array(NA * 5);
  ANSWERS.forEach((w, i) => A.set(encodeWord(w), i * 5));
  guessIndex = new Map(GUESSES.map((w, i) => [w, i]));

  TABLE = new Uint8Array(NG * NA);
  BITS = new Float32Array(NG);
  const counts = new Int32Array(243);
  const step = Math.ceil(NG / 40);
  for (let gi = 0; gi < NG; gi++) {
    const g = encodeWord(GUESSES[gi]);
    const base = gi * NA;
    counts.fill(0);
    for (let a = 0; a < NA; a++) { const p = pattern(g, a * 5); TABLE[base + a] = p; counts[p]++; }
    BITS[gi] = entropyOfCounts(counts, NA);
    if (gi % step === 0) postMessage({ type: 'progress', pct: gi / NG });
  }
  sortedBits = Float32Array.from(BITS).sort().reverse();

  const order = [...BITS.keys()].sort((x, y) => BITS[y] - BITS[x]);
  const top = order.slice(0, 60).map(gi => summarize([GUESSES[gi]], true));
  // Bits for every word lets the page draw the distribution and grade any word.
  postMessage({ type: 'ready', top, bits: BITS, guesses: GUESSES, nAnswers: NA, nGuesses: NG });
}

function rankOf(bits) {
  // number of guesses strictly better + 1 (binary search on descending array)
  let lo = 0, hi = sortedBits.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sortedBits[mid] > bits + 1e-6) lo = mid + 1; else hi = mid; }
  return lo + 1;
}

// Partition the answers by the joint feedback of all words.
function partition(words) {
  const pats = words.map(patternsFor);
  const keys = new Float64Array(NA);
  for (let a = 0; a < NA; a++) {
    let k = 0;
    for (const p of pats) k = k * 243 + p[a];
    keys[a] = k;
  }
  const buckets = new Map();
  for (let a = 0; a < NA; a++) {
    const k = keys[a];
    let b = buckets.get(k);
    if (!b) { b = []; buckets.set(k, b); }
    b.push(a);
  }
  return { buckets, pats };
}

function summarize(words, light = false) {
  const { buckets, pats } = partition(words);
  let h = 0, sumSq = 0, worst = 0, singles = 0;
  for (const b of buckets.values()) {
    const n = b.length, p = n / NA;
    h -= p * Math.log2(p); sumSq += n * n;
    if (n > worst) worst = n;
    if (n === 1) singles++;
  }
  const res = {
    words,
    bits: h,
    expected: sumSq / NA,          // expected answers left after these guesses
    groups: buckets.size,
    worst,
    singlesPct: singles / NA,      // chance the answer is pinned down exactly
    valid: words.map(w => guessIndex.has(w)),
    answer: words.map(w => isAnswer.has(w)),
  };
  if (words.length === 1) res.rank = rankOf(h);
  if (light) return res;

  // Per-tile outcome probabilities for each word
  res.tiles = pats.map(p => {
    const t = [0, 1, 2, 3, 4].map(() => [0, 0, 0]);
    for (let a = 0; a < NA; a++) {
      let v = p[a];
      for (let i = 4; i >= 0; i--) { t[i][v % 3]++; v = (v / 3) | 0; }
    }
    return t.map(c => c.map(x => x / NA));
  });
  res.anyHit = pats.length ? (() => { let hit = 0; for (let a = 0; a < NA; a++) if (pats.some(p => p[a] !== 0)) hit++; return hit / NA; })() : 0;

  // Largest groups, with the pattern for each word so the page can draw the tiles
  res.biggest = [...buckets.values()]
    .sort((x, y) => y.length - x.length)
    .slice(0, 6)
    .map(b => ({
      count: b.length,
      patterns: pats.map(p => p[b[0]]),
      sample: b.slice(0, 12).map(i => ANSWERS[i]),
    }));
  // Histogram of group sizes for a chart
  const hist = {};
  for (const b of buckets.values()) {
    const n = b.length;
    const key = n === 1 ? '1' : n === 2 ? '2' : n <= 5 ? '3–5' : n <= 10 ? '6–10' : n <= 25 ? '11–25' : n <= 50 ? '26–50' : n <= 100 ? '51–100' : '100+';
    hist[key] = (hist[key] || 0) + n;
  }
  res.hist = hist;
  return res;
}

// ---- Best multi-word openers ---------------------------------------------
// Search for the pair / triple of guesses whose combined feedback splits the
// answers most finely. Exhaustive search is ~10^11 pattern lookups, so we fix the
// first word(s) to the strongest candidates and scan a wide pool for the next one.
const tick = () => new Promise(r => setTimeout(r, 0));
async function searchCombos(opts = {}) {
  const firstN = opts.firstN || 20, poolN = opts.poolN || 4000, pairsForTriple = opts.pairsForTriple || 12;
  const order = [...BITS.keys()].sort((x, y) => BITS[y] - BITS[x]);
  const pool = order.slice(0, poolN);
  const nlogn = new Float64Array(NA + 1);
  for (let n = 2; n <= NA; n++) nlogn[n] = n * Math.log2(n);
  const logN = Math.log2(NA);

  // groupIds: Int32Array(NA) labelling each answer's bucket after some guesses; nGroups ids
  function scanNext(groupIds, nGroups, exclude) {
    const counts = new Int32Array(nGroups * 243);
    const touched = new Int32Array(NA);
    const results = [];
    for (const gi of pool) {
      if (exclude.has(gi)) continue;
      const base = gi * NA;
      let t = 0, s = 0;
      for (let a = 0; a < NA; a++) {
        const k = groupIds[a] * 243 + TABLE[base + a];
        if (counts[k]++ === 0) touched[t++] = k;
      }
      for (let i = 0; i < t; i++) { const k = touched[i]; s += nlogn[counts[k]]; counts[k] = 0; }
      results.push([gi, logN - s / NA]);
    }
    return results;
  }
  function regroup(groupIds, gi) {
    const ids = new Int32Array(NA), map = new Map();
    const base = gi * NA;
    for (let a = 0; a < NA; a++) {
      const k = groupIds[a] * 243 + TABLE[base + a];
      let id = map.get(k);
      if (id === undefined) { id = map.size; map.set(k, id); }
      ids[a] = id;
    }
    return { ids, n: map.size };
  }

  const zero = new Int32Array(NA);
  const pairs = new Map();
  for (const [i, g1] of order.slice(0, firstN).entries()) {
    await tick(); // let score / simulate requests jump the queue
    const { ids, n } = regroup(zero, g1);
    for (const [g2, h] of scanNext(ids, n, new Set([g1]))) {
      const key = g1 < g2 ? g1 + ',' + g2 : g2 + ',' + g1;
      if (!pairs.has(key)) pairs.set(key, { g: [g1, g2], bits: h });
    }
    postMessage({ type: 'comboProgress', pct: (i + 1) / firstN * 0.3 });
  }
  let bestPairs = [...pairs.values()].sort((x, y) => y.bits - x.bits);

  const triples = new Map();
  for (const [i, p] of bestPairs.slice(0, pairsForTriple).entries()) {
    await tick();
    let grp = regroup(zero, p.g[0]);
    grp = regroup(grp.ids, p.g[1]);
    for (const [g3, h] of scanNext(grp.ids, grp.n, new Set(p.g))) {
      const key = [...p.g, g3].sort((x, y) => x - y).join(',');
      if (!triples.has(key)) triples.set(key, { g: [...p.g, g3], bits: h });
    }
    postMessage({ type: 'comboProgress', pct: 0.3 + (i + 1) / pairsForTriple * 0.2 });
  }
  // Local search: the best triple rarely extends the best pair, so repeatedly
  // swap out one word at a time for the best replacement in the pool.
  async function improve(map, g) {
    g = g.slice();
    let bits = -1, changed = true, rounds = 0;
    while (changed && rounds++ < 3) {
      changed = false;
      for (let pos = 0; pos < g.length; pos++) {
        await tick();
        let grp = { ids: zero, n: 1 };
        g.forEach((gi, i) => { if (i !== pos) grp = regroup(grp.ids, gi); });
        let best = null;
        for (const r of scanNext(grp.ids, grp.n, new Set(g))) if (!best || r[1] > best[1]) best = r;
        if (best && best[1] > bits + 1e-9) {
          if (best[0] !== g[pos]) changed = true;
          g[pos] = best[0]; bits = best[1];
        }
      }
    }
    const key = g.slice().sort((x, y) => x - y).join(',');
    if (!map.has(key)) map.set(key, { g, bits });
  }
  const seedsN = opts.seeds || 4;
  for (const p of bestPairs.slice(0, seedsN)) await improve(pairs, p.g);
  for (const [i, t] of [...triples.values()].sort((x, y) => y.bits - x.bits).slice(0, seedsN).entries()) {
    await improve(triples, t.g);
    postMessage({ type: 'comboProgress', pct: 0.5 + (i + 1) / seedsN * 0.5 });
  }
  bestPairs = [...pairs.values()].sort((x, y) => y.bits - x.bits);
  const bestTriples = [...triples.values()].sort((x, y) => y.bits - x.bits);

  const wordsOf = c => c.g.map(gi => GUESSES[gi]);
  postMessage({
    type: 'combosReady',
    pairs: bestPairs.slice(0, 30).map(c => summarize(wordsOf(c), true)),
    triples: bestTriples.slice(0, 120).map(c => summarize(wordsOf(c), true)),
  });
}

// ---- Game simulation ------------------------------------------------------
const solverCounts = new Int32Array(243);
const bestCache = new Map();
function bestGuess(cands) {
  if (cands.length <= 2) return guessIndex.get(ANSWERS[cands[0]]);
  const key = cands.join(',');
  const cached = bestCache.get(key);
  if (cached !== undefined) return cached;
  const n = cands.length;
  let bestScore = -1, best = -1;
  for (let gi = 0; gi < NG; gi++) {
    solverCounts.fill(0);
    const base = gi * NA;
    for (let j = 0; j < n; j++) solverCounts[TABLE[base + cands[j]]]++;
    let h = 0;
    for (let k = 0; k < 243; k++) { const c = solverCounts[k]; if (c) { const p = c / n; h -= p * Math.log2(p); } }
    // A guess that could itself be the answer gets a small bonus (it may win outright)
    if (solverCounts[ALL_GREEN]) h += 1.5 / n;
    if (h > bestScore + 1e-12) { bestScore = h; best = gi; }
  }
  if (bestCache.size > 50000) bestCache.clear();
  bestCache.set(key, best);
  return best;
}

function simulate(id, words) {
  const MAX_DEPTH = 12;
  const dist = new Array(MAX_DEPTH + 1).fill(0);
  let done = 0, total = 0;
  const hardest = [];
  const fixed = words.map(w => ({ word: w, pats: patternsFor(w) }));
  let lastPost = 0;

  function record(cands, depth) {
    for (const a of cands) { dist[Math.min(depth, MAX_DEPTH)]++; total += depth; if (depth >= 6) hardest.push([ANSWERS[a], depth]); }
    done += cands.length;
    const now = Date.now();
    if (now - lastPost > 80) { lastPost = now; postMessage({ type: 'simProgress', id, pct: done / NA }); }
  }

  // Play guess (fixed word index or solver guess index) against candidate set
  function play(cands, depth, step) {
    let pats, guessWord;
    if (step < fixed.length && cands.length > 1) {
      pats = fixed[step].pats; guessWord = fixed[step].word;
    } else {
      const gi = bestGuess(cands);
      pats = TABLE.subarray(gi * NA, gi * NA + NA); guessWord = GUESSES[gi];
    }
    if (depth >= MAX_DEPTH) { record(cands, depth); return; }
    const buckets = new Map();
    for (const a of cands) {
      if (ANSWERS[a] === guessWord) { record([a], depth); continue; }
      const p = pats[a];
      let b = buckets.get(p);
      if (!b) { b = []; buckets.set(p, b); }
      b.push(a);
    }
    for (const b of buckets.values()) play(b, depth + 1, step + 1);
  }

  const all = Array.from({ length: NA }, (_, i) => i);
  play(all, 1, 0);
  hardest.sort((x, y) => y[1] - x[1]);
  const fails = dist.slice(7).reduce((s, x) => s + x, 0);
  // dist[0..5] = solved in 1..6 guesses, dist[6] = not solved within 6
  const out = [1, 2, 3, 4, 5, 6].map(d => dist[d]);
  out.push(fails);
  postMessage({ type: 'simResult', id, words, avg: total / NA, dist: out, fails, worstDepth: hardest.length ? hardest[0][1] : Math.max(...out.map((x, i) => x ? i + 1 : 0)), hardest: hardest.slice(0, 15) });
}

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') { init(m.answers, m.guesses); if (!m.skipCombos) searchCombos(m.comboOpts); }
    else if (m.type === 'score') postMessage({ type: 'scoreResult', id: m.id, result: summarize(m.words) });
    else if (m.type === 'combos') postMessage({ type: 'combosResult', id: m.id, results: m.combos.map(c => summarize(c, true)) });
    else if (m.type === 'simulate') simulate(m.id, m.words);
  } catch (err) {
    postMessage({ type: 'error', id: m.id, message: String(err && err.stack || err) });
  }
};
