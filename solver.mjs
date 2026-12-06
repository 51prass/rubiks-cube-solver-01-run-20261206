// A Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, written from
// scratch for this entry. No solver library is used: the cubie model, the
// coordinate tables, the pruning tables and both searches below are all built
// here, at run time, from the six face turns. The search counts nodes, never
// the clock, so two runs on the same set write the same bytes.
//
// Cube model (Kociemba's): corners URF UFL ULB UBR DFR DLF DBL DRB (0..7),
// edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A move is a face number
// times 3 plus a power: 0 a quarter turn, 1 a half turn, 2 a counter-quarter.
// The facelet string is Kociemba's order: faces U R F D L B, nine facelets
// each, read row by row as seen from outside with U up.

const FACES = 'URFDLB';

// The six face turns as cubie permutations and orientation changes. Applying
// a turn m to a cube C gives C' with C'.cp[to] = C.cp[m.cp[to]] and
// C'.co[to] = (C.co[m.cp[to]] + m.co[to]) % 3 (edges likewise, mod 2).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet index of face `face` (0..5), position 1..9.
const f = (face, n) => 9 * face + n - 1;
// The three facelets of each corner, in the order of CORNER_COLOR below.
const CORNER_FACELET = [
  [f(0, 9), f(1, 1), f(2, 3)], [f(0, 7), f(2, 1), f(4, 3)],
  [f(0, 1), f(4, 1), f(5, 3)], [f(0, 3), f(5, 1), f(1, 3)],
  [f(3, 3), f(2, 9), f(1, 7)], [f(3, 1), f(4, 9), f(2, 7)],
  [f(3, 7), f(5, 9), f(4, 7)], [f(3, 9), f(1, 9), f(5, 7)],
];
// The two facelets of each edge, in the order of EDGE_COLOR below.
const EDGE_FACELET = [
  [f(0, 6), f(1, 2)], [f(0, 8), f(2, 2)], [f(0, 4), f(4, 2)], [f(0, 2), f(5, 2)],
  [f(3, 6), f(1, 8)], [f(3, 2), f(2, 8)], [f(3, 4), f(4, 8)], [f(3, 8), f(5, 8)],
  [f(2, 6), f(1, 4)], [f(2, 4), f(4, 6)], [f(5, 6), f(4, 4)], [f(5, 4), f(1, 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// --- cube state -----------------------------------------------------------

export function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

export function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply one basic face turn (0..5) to the cube, in place.
function turnFace(c, face) {
  const m = BASIC[face];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = c.cp[m.cp[to]]; co[to] = (c.co[m.cp[to]] + m.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = c.ep[m.ep[to]]; eo[to] = (c.eo[m.ep[to]] + m.eo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}

// Apply move number m (0..17) to the cube, in place.
export function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(c, face);
  return c;
}

export function applyMoves(c, moves) {
  for (const m of moves) applyMove(c, m);
  return c;
}

export function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

export function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// The cube a facelet string names, or null when it names none a cube can be in.
export function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// --- coordinates ----------------------------------------------------------
// twist: corner orientation, base 3 over the first 7 corners (0..2186).
// flip: edge orientation, base 2 over the first 11 edges (0..2047).
// slice: which 4 of the 12 edge slots hold a middle-slice edge, as a
// combination number (0..494). cp: corner permutation (0..40319).
// ep8: permutation of the 8 U/D edges (0..40319). mp: permutation of the
// 4 middle-slice edges (0..23).

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}

function coToTwist(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistToCo(t) {
  const co = new Array(8);
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; s += co[i]; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function eoToFlip(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f) {
  const eo = new Array(12);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; f = (f / 2) | 0; s += eo[i]; }
  eo[11] = s % 2;
  return eo;
}
function epToSlice(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return Cnk(pos[3], 4) + Cnk(pos[2], 3) + Cnk(pos[1], 2) + Cnk(pos[0], 1);
}
function sliceToEp(s) {
  const pos = new Array(4);
  let rem = s;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (Cnk(p + 1, k + 1) <= rem) p++;
    pos[k] = p;
    rem -= Cnk(p, k + 1);
  }
  const ep = new Array(12);
  const others = [0, 1, 2, 3, 4, 5, 6, 7];
  let oi = 0, si = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) { ep[i] = 8 + si; si++; }
    else ep[i] = others[oi++];
  }
  return ep;
}
function permToIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n - 1; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}
function indexToPerm(idx, n) {
  const p = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx %= f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}

// --- move tables (built once, from BASIC) ---------------------------------

let T = null; // tables

// The 18 moves composed into single transforms: MOVE[m] maps a cube's
// cubie arrays to the arrays after move m, in the same convention as BASIC.
const MOVE = (() => {
  const out = [];
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    const times = (m % 3) + 1;
    let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < times; k++) {
      const mv = BASIC[face];
      const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
      for (let i = 0; i < 8; i++) { ncp[i] = cp[mv.cp[i]]; nco[i] = (co[mv.cp[i]] + mv.co[i]) % 3; }
      for (let i = 0; i < 12; i++) { nep[i] = ep[mv.ep[i]]; neo[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2; }
      cp = ncp; co = nco; ep = nep; eo = neo;
    }
    out.push({ cp, co, ep, eo });
  }
  return out;
})();

function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  const flipMove = new Uint16Array(2048 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  const cpMove = new Uint16Array(40320 * 10);
  const epMove = new Uint16Array(40320 * 10);
  const mpMove = new Uint8Array(24 * 10);
  const nco = new Array(8), neo = new Array(12), nep = new Array(12), ncp = new Array(8);
  for (let t = 0; t < 2187; t++) {
    const co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      for (let i = 0; i < 8; i++) nco[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      twistMove[t * 18 + m] = coToTwist(nco);
    }
  }
  for (let fl = 0; fl < 2048; fl++) {
    const eo = flipToEo(fl);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      for (let i = 0; i < 12; i++) neo[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      flipMove[fl * 18 + m] = eoToFlip(neo);
    }
  }
  for (let s = 0; s < 495; s++) {
    const ep = sliceToEp(s);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
      sliceMove[s * 18 + m] = epToSlice(nep);
    }
  }
  // Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (18-move numbers).
  const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  for (let c = 0; c < 40320; c++) {
    const cp = indexToPerm(c, 8);
    for (let mi = 0; mi < 10; mi++) {
      const mv = MOVE[P2[mi]];
      for (let i = 0; i < 8; i++) ncp[i] = cp[mv.cp[i]];
      cpMove[c * 10 + mi] = permToIndex(ncp);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const perm = indexToPerm(e, 8);
    const ep = perm.concat([8, 9, 10, 11]);
    for (let mi = 0; mi < 10; mi++) {
      const mv = MOVE[P2[mi]];
      for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
      epMove[e * 10 + mi] = permToIndex(nep.slice(0, 8));
    }
  }
  for (let mp = 0; mp < 24; mp++) {
    const perm = indexToPerm(mp, 4);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(perm.map((x) => x + 8));
    for (let mi = 0; mi < 10; mi++) {
      const mv = MOVE[P2[mi]];
      for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
      mpMove[mp * 10 + mi] = permToIndex(nep.slice(8).map((x) => x - 8));
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, mpMove, P2 };
}

// --- pruning tables (breadth-first, from the solved state) -----------------

// The solved state's slice coordinate: the four middle-slice edges sit in
// slots 8..11, whose combination number is 494 (not 0). Phase-1 pruning
// tables are distances to (twist 0, flip 0, slice 494); phase-2 tables are
// distances to (perm 0, middle 0), which is the solved state there.
const SOLVED_SLICE = 494;

function bfsPrun(size, next, root) {
  const prun = new Uint8Array(size).fill(255);
  prun[root] = 0;
  const q = new Int32Array(size);
  let head = 0, tail = 0;
  q[tail++] = root;
  while (head < tail) {
    const s = q[head++];
    const d = prun[s] + 1;
    const ns = next(s);
    for (let i = 0; i < ns.length; i++) {
      if (prun[ns[i]] === 255) { prun[ns[i]] = d; q[tail++] = ns[i]; }
    }
  }
  return prun;
}

function buildPrunTables() {
  const { twistMove, flipMove, sliceMove, cpMove, epMove, mpMove, P2 } = T;
  const buf18 = new Int32Array(18);
  const buf10 = new Int32Array(10);
  // flip+slice (2048*495), twist+slice (2187*495): 18 moves.
  const flipSlice = bfsPrun(2048 * 495, (s) => {
    const fl = (s / 495) | 0, sl = s % 495;
    for (let m = 0; m < 18; m++) buf18[m] = flipMove[fl * 18 + m] * 495 + sliceMove[sl * 18 + m];
    return buf18;
  }, SOLVED_SLICE);
  const twistSlice = bfsPrun(2187 * 495, (s) => {
    const tw = (s / 495) | 0, sl = s % 495;
    for (let m = 0; m < 18; m++) buf18[m] = twistMove[tw * 18 + m] * 495 + sliceMove[sl * 18 + m];
    return buf18;
  }, SOLVED_SLICE);
  // corner-perm + middle slice, edge-perm + middle slice (40320*24): 10 moves.
  const cpSlice = bfsPrun(40320 * 24, (s) => {
    const cp = (s / 24) | 0, mp = s % 24;
    for (let mi = 0; mi < 10; mi++) buf10[mi] = cpMove[cp * 10 + mi] * 24 + mpMove[mp * 10 + mi];
    return buf10;
  }, 0);
  const epSlice = bfsPrun(40320 * 24, (s) => {
    const ep = (s / 24) | 0, mp = s % 24;
    for (let mi = 0; mi < 10; mi++) buf10[mi] = epMove[ep * 10 + mi] * 24 + mpMove[mp * 10 + mi];
    return buf10;
  }, 0);
  return { flipSlice, twistSlice, cpSlice, epSlice, P2 };
}

export function initTables() {
  if (T) return T;
  const mv = buildMoveTables();
  T = mv;
  const pr = buildPrunTables();
  T = { ...mv, ...pr };
  return T;
}

// --- search ----------------------------------------------------------------
// Two IDA* searches sharing one node budget (deterministic: the budget, not
// the clock, cuts the search off). Move pruning: never the same face twice
// in a row, and never the second face of an axis right after the first face
// of that axis was played the other way round (U/D, R/L, F/B commute, so
// only one order is ever tried).
//
// Phase 1 enumerates solutions of exact length d1 that reach the subgroup
// G1 (twist 0, flip 0, slice 494); for each, phase 2 searches for the shortest
// completion within the remaining length. d1 runs from its lower bound up
// while the node budget lasts.

const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B

let nodes = 0;
let nodeLimit = 0;
let aborted = false;

function tick() {
  if (++nodes > nodeLimit) { aborted = true; return true; }
  return false;
}

export function solveCube(cube, budget, opts = {}) {
  const MAX_STATES = opts.maxStates ?? 600;
  const MAX_D1 = opts.maxD1 ?? 12;
  initTables();
  const { twistMove, flipMove, sliceMove, cpMove, epMove, mpMove, flipSlice, twistSlice, cpSlice, epSlice, P2 } = T;
  nodes = 0;
  nodeLimit = budget;
  aborted = false;

  const startTwist = coToTwist(cube.co);
  const startFlip = eoToFlip(cube.eo);
  const startSlice = epToSlice(cube.ep);
  const h1 = Math.max(flipSlice[startFlip * 495 + startSlice], twistSlice[startTwist * 495 + startSlice]);

  let best = null;
  let bestLen = 99;
  const seq1 = new Array(MAX_D1 + 1);
  const seq2 = new Array(19);

  // Phase-2 IDA*: shortest completion of a G1 state, at most maxLen moves.
  // Returns the move list, or null.
  function search2(cp, ep, mp, maxLen) {
    const h = Math.max(cpSlice[cp * 24 + mp], epSlice[ep * 24 + mp]);
    for (let depth = h; depth <= maxLen; depth++) {
      if (aborted) return null;
      const found = dfs2(cp, ep, mp, depth, -1, 0);
      if (found) return seq2.slice(0, depth);
      if (aborted) return null;
    }
    return null;
  }
  function dfs2(cp, ep, mp, depth, lastFace, at) {
    if (tick()) return false;
    if (depth === 0) return cp === 0 && ep === 0 && mp === 0;
    for (let mi = 0; mi < 10; mi++) {
      const m = P2[mi];
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (lastFace >= 0 && face === OPP[lastFace] && lastFace >= 3) continue;
      const ncp = cpMove[cp * 10 + mi];
      const nep = epMove[ep * 10 + mi];
      const nmp = mpMove[mp * 10 + mi];
      const h = Math.max(cpSlice[ncp * 24 + nmp], epSlice[nep * 24 + nmp]);
      if (h > depth - 1) continue;
      seq2[at] = m;
      if (dfs2(ncp, nep, nmp, depth - 1, face, at + 1)) return true;
      if (aborted) return false;
    }
    return false;
  }

  // Phase-1 DFS enumerating exact-length solutions; each G1 state found is
  // handed to the phase-2 search. `onG1` returns false to stop enumerating.
  // `forceFirst` (>= 0) restricts the first move, so the enumeration can be
  // spread evenly over all 18 first moves instead of clustering behind the
  // first few in move order.
  function dfs1(twist, flip, slice, depth, lastFace, at, onG1, forceFirst) {
    if (tick()) return false;
    if (depth === 0) {
      if (twist === 0 && flip === 0 && slice === SOLVED_SLICE) return onG1(at);
      return true;
    }
    for (let m = 0; m < 18; m++) {
      if (at === 0 && forceFirst >= 0 && m !== forceFirst) continue;
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (lastFace >= 0 && face === OPP[lastFace] && lastFace >= 3) continue;
      const nt = twistMove[twist * 18 + m];
      const nf = flipMove[flip * 18 + m];
      const ns = sliceMove[slice * 18 + m];
      const h = Math.max(flipSlice[nf * 495 + ns], twistSlice[nt * 495 + ns]);
      if (h > depth - 1) continue;
      seq1[at] = m;
      if (!dfs1(nt, nf, ns, depth - 1, face, at + 1, onG1, forceFirst)) return false;
      if (aborted) return false;
    }
    return true;
  }

  // How many phase-1 states to try per (depth, first move) before moving on.
  const MAX_P1_STATES_PER_FIRST = MAX_STATES;

  for (let d1 = h1; d1 <= MAX_D1; d1++) {
    if (aborted) break;
    if (d1 >= bestLen) break; // phase 2 needs >= 0 moves: no improvement left
    for (let first = 0; first < 18; first++) {
      if (aborted) break;
      if (d1 >= bestLen) break;
      let tried = 0;
      dfs1(startTwist, startFlip, startSlice, d1, -1, 0, (len) => {
        if (tried >= MAX_P1_STATES_PER_FIRST || aborted) return false;
        tried++;
        // Replay the phase-1 moves to get the G1 state's phase-2 coordinates.
        const g1 = cloneCube(cube);
        for (let i = 0; i < len; i++) applyMove(g1, seq1[i]);
        const cp = permToIndex(g1.cp);
        const ep = permToIndex(g1.ep.slice(0, 8));
        const mp = permToIndex(g1.ep.slice(8).map((x) => x - 8));
        const maxP2 = bestLen - d1 - 1;
        if (maxP2 < 0) return true;
        const h2 = Math.max(cpSlice[cp * 24 + mp], epSlice[ep * 24 + mp]);
        if (h2 > maxP2) return true;
        const p2 = search2(cp, ep, mp, maxP2);
        if (p2) {
          best = seq1.slice(0, len).concat(p2);
          bestLen = best.length;
        }
        return true;
      }, first);
    }
  }
  return { moves: best, nodes, aborted };
}
