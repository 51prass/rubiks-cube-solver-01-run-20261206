// Solver v2: Kociemba two-phase with an exact phase-2 lookup table.
//
// Idea: precompute (once per run) a breadth-first table of every phase-2
// state within distance 7 of solved (883,485 states), keyed by
// (corner-perm, edge-perm, middle-slice-perm). A G1 state found by the
// phase-1 search is then answered in O(1): its exact phase-2 distance and
// moves, instead of a fresh IDA* per state. That makes enumerating many
// more phase-1 states affordable, which is what finds the short totals
// (phase-1 depth 10-12 + phase-2 6-7 = 17-19 moves).
//
// Multi-axis: the same search runs on the cube rotated so each of the six
// faces is U; the shortest solution over all views wins. Rotations are
// whole-cube rotations (3D coordinate maps), moves map back with the same
// power because a rotation preserves clockwise sense.
//
// Deterministic: node budgets only, never the clock.

import { initTables, fromFacelets, moveName, applyMoves, isSolved, toFacelets } from './solver.mjs';

const FACES = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2];
const SOLVED_SLICE = 494;
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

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
function coToTwist(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function eoToFlip(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function epToSlice(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  const C = (n, k) => {
    if (k < 0 || k > n) return 0;
    let r = 1;
    for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
    return Math.round(r);
  };
  return C(pos[3], 4) + C(pos[2], 3) + C(pos[1], 2) + C(pos[0], 1);
}

// --- whole-cube rotations -------------------------------------------------
// Facelet coordinates: x right (R+), y up (U+), z out (F+). Facelet index
// 9*face + 3*row + col, read as seen from outside with U up.
function facePos(face, r, c) {
  switch (face) {
    case 0: return [c - 1, 1, r - 1];   // U
    case 1: return [1, 1 - r, 1 - c];   // R
    case 2: return [c - 1, 1 - r, 1];   // F
    case 3: return [c - 1, -1, 1 - r];  // D
    case 4: return [-1, 1 - r, c - 1];  // L
    default: return [1 - c, 1 - r, -1]; // B
  }
}
function faceNormal(face) {
  return [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]][face];
}
function faceFromNormal(n) {
  if (n[1] === 1) return 0;
  if (n[0] === 1) return 1;
  if (n[2] === 1) return 2;
  if (n[1] === -1) return 3;
  if (n[0] === -1) return 4;
  return 5;
}
function faceRC(face, p) {
  const [x, y, z] = p;
  switch (face) {
    case 0: return [z + 1, x + 1];
    case 1: return [1 - y, 1 - z];
    case 2: return [1 - y, x + 1];
    case 3: return [1 - z, x + 1];
    case 4: return [1 - y, z + 1];
    default: return [1 - y, 1 - x];
  }
}
// Rotation matrices (old coords -> new coords), each bringing a face to U.
const ROTATIONS = [
  { name: 'U', M: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
  { name: 'F', M: [[1, 0, 0], [0, 0, 1], [0, -1, 0]] },   // Rx(-90)
  { name: 'B', M: [[1, 0, 0], [0, 0, -1], [0, 1, 0]] },   // Rx(+90)
  { name: 'R', M: [[0, -1, 0], [1, 0, 0], [0, 0, 1]] },   // Rz(+90)
  { name: 'L', M: [[0, 1, 0], [-1, 0, 0], [0, 0, 1]] },   // Rz(-90)
  { name: 'D', M: [[1, 0, 0], [0, -1, 0], [0, 0, -1]] },  // Rx(180)
];
function applyMat(M, v) {
  return [
    M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
    M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
    M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
  ];
}
function transpose(M) {
  return [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
}
// Rotate a facelet string by M; also returns the move map back:
// move (newFace, power) -> (oldFace, power).
function rotateFacelets(s, M) {
  const Mi = transpose(M);
  const out = new Array(54);
  for (let nf = 0; nf < 6; nf++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const pNew = facePos(nf, r, c);
        const pOld = applyMat(Mi, pNew);
        const nOld = applyMat(Mi, faceNormal(nf));
        const of = faceFromNormal(nOld);
        const [orow, ocol] = faceRC(of, pOld);
        out[9 * nf + 3 * r + c] = s[9 * of + 3 * orow + ocol];
      }
    }
  }
  // move map: new face nf is the old face faceFromNormal(Mi * normal(nf)).
  const moveFace = new Array(6);
  for (let nf = 0; nf < 6; nf++) moveFace[nf] = faceFromNormal(applyMat(Mi, faceNormal(nf)));
  // The rotated cube's centres have moved, so relabel colours: the face now
  // at nf (whose centre carries the old face's letter) becomes FACES[nf],
  // so the string parses as a cube in the solver's fixed-centre convention.
  const relabel = {};
  for (let nf = 0; nf < 6; nf++) relabel[FACES[moveFace[nf]]] = FACES[nf];
  const facelets = out.join('').split('').map((ch) => relabel[ch]).join('');
  return { facelets, moveFace };
}

// --- phase-2 BFS table -----------------------------------------------------
// Node i: (cp, ep, mp), parent node index, move index (0..9 into P2) that
// leads from the parent to this node, depth. Hash table maps state -> node+1.
let P2TAB = null;

function buildPhase2Table(maxDepth) {
  const T = initTables();
  const { cpMove, epMove, mpMove, P2 } = T;
  const cap = 1 << 24; // 16,777,216 slots (depth-8 table holds ~5.1M states)
  const slots = new Uint32Array(cap);
  const mask = cap - 1;
  const hashOf = (cp, ep, mp) => {
    let h = Math.imul(cp * 40320 + ep, 2654435761) ^ Math.imul(mp + 1, 40503);
    h ^= h >>> 16;
    return h & mask;
  };
  const N0 = 5600000;
  const cpA = new Uint16Array(N0);
  const epA = new Uint16Array(N0);
  const mpA = new Uint8Array(N0);
  const parA = new Int32Array(N0);
  const mvA = new Uint8Array(N0);
  const depA = new Uint8Array(N0);
  let n = 0;
  const add = (cp, ep, mp, par, mv, dep) => {
    cpA[n] = cp; epA[n] = ep; mpA[n] = mp; parA[n] = par; mvA[n] = mv; depA[n] = dep;
    let h = hashOf(cp, ep, mp);
    while (slots[h] !== 0) h = (h + 1) & mask;
    slots[h] = n + 1;
    return n++;
  };
  add(0, 0, 0, -1, 0, 0);
  const queue = new Int32Array(N0);
  let qh = 0, qt = 0;
  queue[qt++] = 0;
  let depth = 0;
  while (qh < qt && depth < maxDepth) {
    const levelEnd = qt;
    depth++;
    for (; qh < levelEnd; qh++) {
      const node = queue[qh];
      const cp = cpA[node], ep = epA[node], mp = mpA[node];
      // last face of the path into this node, to prune same/opp faces
      let lastFace = -1;
      if (node !== 0) lastFace = (P2[mvA[node]] / 3) | 0;
      for (let mi = 0; mi < 10; mi++) {
        const m = P2[mi];
        const face = (m / 3) | 0;
        if (face === lastFace) continue;
        if (lastFace >= 0 && face === OPP[lastFace] && lastFace >= 3) continue;
        const ncp = cpMove[cp * 10 + mi];
        const nep = epMove[ep * 10 + mi];
        const nmp = mpMove[mp * 10 + mi];
        let h = hashOf(ncp, nep, nmp);
        let found = false;
        while (slots[h] !== 0) {
          const j = slots[h] - 1;
          if (cpA[j] === ncp && epA[j] === nep && mpA[j] === nmp) { found = true; break; }
          h = (h + 1) & mask;
        }
        if (!found) {
          if (n >= N0) throw new Error('phase-2 table overflow');
          queue[qt++] = add(ncp, nep, nmp, node, mi, depth);
        }
      }
    }
  }
  return {
    size: n, maxDepth,
    lookup(cp, ep, mp) {
      let h = hashOf(cp, ep, mp);
      while (slots[h] !== 0) {
        const j = slots[h] - 1;
        if (cpA[j] === cp && epA[j] === ep && mpA[j] === mp) return j;
        h = (h + 1) & mask;
      }
      return -1;
    },
    // Reconstruct the move list (move numbers 0..17) from node j to solved.
    moves(j) {
      const out = [];
      while (j !== 0) { out.push(P2[mvA[j]]); j = parA[j]; }
      out.reverse();
      return out;
    },
    depth(j) { return depA[j]; },
  };
}

// Combined (twist, flip) pruning table: BFS distances in the twist/flip
// subspace (2187*2048 states, max depth 9). A third, stronger phase-1
// heuristic: h = max(flipSlice, twistSlice, twistFlip). Cuts the phase-1
// DFS tree ~3x at a one-time build cost of ~0.6 s.
let TF_TAB = null;
export function getTwistFlipTable() {
  if (TF_TAB) return TF_TAB;
  const { twistMove, flipMove } = initTables();
  const N = 2187 * 2048;
  const tf = new Uint8Array(N).fill(255);
  tf[0] = 0;
  const q = new Int32Array(N);
  let qh = 0, qt = 0;
  q[qt++] = 0;
  while (qh < qt) {
    const st = q[qh++];
    const tw = (st / 2048) | 0, fl = st % 2048;
    const d = tf[st] + 1;
    for (let m = 0; m < 18; m++) {
      const ns = twistMove[tw * 18 + m] * 2048 + flipMove[fl * 18 + m];
      if (tf[ns] === 255) { tf[ns] = d; q[qt++] = ns; }
    }
  }
  TF_TAB = tf;
  return tf;
}

export function getPhase2Table(maxDepth = 8) {
  if (!P2TAB || P2TAB.maxDepth !== maxDepth) P2TAB = buildPhase2Table(maxDepth);
  return P2TAB;
}

// --- phase-1 search with table lookup --------------------------------------
// MOVE tables for replaying a phase-1 sequence on cubie arrays. Built from
// the six face turns by composing them (same convention as solver.mjs).
let MOVES = null;
function getMoves() {
  if (MOVES) return MOVES;
  // Rebuild the 18 move transforms from scratch: apply each face turn the
  // required number of times to an identity cube.
  const BASIC_CP = [
    [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
    [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
  ];
  const BASIC_CO = [
    [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
  ];
  const BASIC_EP = [
    [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
    [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
    [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
  ];
  const BASIC_EO = [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
  ];
  const out = [];
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    const times = (m % 3) + 1;
    let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < times; k++) {
      const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
      for (let i = 0; i < 8; i++) { ncp[i] = cp[BASIC_CP[face][i]]; nco[i] = (co[BASIC_CP[face][i]] + BASIC_CO[face][i]) % 3; }
      for (let i = 0; i < 12; i++) { nep[i] = ep[BASIC_EP[face][i]]; neo[i] = (eo[BASIC_EP[face][i]] + BASIC_EO[face][i]) % 2; }
      cp = ncp; co = nco; ep = nep; eo = neo;
    }
    out.push({ cp, co, ep, eo });
  }
  MOVES = out;
  return out;
}

// Solve one oriented cube with the phase-2 lookup table.
export function solveCube2(cube, budget, opts = {}) {
  if (opts.stats) opts.stats.perDepth = [];
  const T = initTables();
  const { twistMove, flipMove, sliceMove, flipSlice, twistSlice } = T;
  const tab = getPhase2Table(opts.p2depth ?? 8);
  const tf = getTwistFlipTable();
  const MOV = getMoves();
  const maxStates = opts.maxStates ?? 20000;
  const maxD1 = opts.maxD1 ?? 12;

  const shared = { n: 0, limit: budget, aborted: false };
  let best = null;
  let bestLen = opts.bestLenStart ?? 99;
  const seq1 = new Array(maxD1 + 1);
  const cpB = [new Array(8), new Array(8)];
  const epB = [new Array(12), new Array(12)];
  const ep8 = new Array(8), mp4 = new Array(4);
  let tried = 0;

  const tick = () => {
    if (++shared.n > shared.limit) { shared.aborted = true; return true; }
    return false;
  };

  function onG1(len) {
    if (tried >= maxStates) return false;
    tried++;
    if (stats) stats.states++;
    let src = 0;
    for (let i = 0; i < 8; i++) cpB[0][i] = cube.cp[i];
    for (let i = 0; i < 12; i++) epB[0][i] = cube.ep[i];
    for (let k = 0; k < len; k++) {
      const mv = MOV[seq1[k]];
      const a = src, b = 1 - src;
      const cpA = cpB[a], cpN = cpB[b], epA = epB[a], epN = epB[b];
      for (let i = 0; i < 8; i++) cpN[i] = cpA[mv.cp[i]];
      for (let i = 0; i < 12; i++) epN[i] = epA[mv.ep[i]];
      src = b;
    }
    const cpS = cpB[src], epS = epB[src];
    const cp = permToIndex(cpS);
    for (let i = 0; i < 8; i++) ep8[i] = epS[i];
    const ep = permToIndex(ep8);
    for (let i = 0; i < 4; i++) mp4[i] = epS[8 + i] - 8;
    const mp = permToIndex(mp4);
    const j = tab.lookup(cp, ep, mp);
    if (j < 0) return true;
    if (stats) { const d2 = tab.depth(j); if (d2 <= 7) stats.hits7++; if (d2 <= 8) stats.hits8++; }
    const total = len + tab.depth(j);
    if (total < bestLen) {
      bestLen = total;
      // The table stores the path solved -> state; the solution from the
      // state is that path reversed with every move inverted.
      const p2 = tab.moves(j);
      const inv = new Array(p2.length);
      for (let i = 0; i < p2.length; i++) {
        const m = p2[p2.length - 1 - i];
        inv[i] = ((m / 3) | 0) * 3 + (2 - (m % 3));
      }
      best = seq1.slice(0, len).concat(inv);
    }
    return true;
  }

  function dfs1(twist, flip, slice, depth, lastFace, at, forceFirst) {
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
      const h12 = Math.max(flipSlice[nf * 495 + ns], twistSlice[nt * 495 + ns]);
      if (h12 > depth - 1) continue;
      // The twist/flip table only matters where the slice tables pass.
      if (tf[nt * 2048 + nf] > depth - 1) continue;
      seq1[at] = m;
      if (!dfs1(nt, nf, ns, depth - 1, face, at + 1, forceFirst)) return false;
      if (shared.aborted) return false;
    }
    return true;
  }

  const stats = opts.stats ?? null;
  const startTwist = coToTwist(cube.co);
  const startFlip = eoToFlip(cube.eo);
  const startSlice = epToSlice(cube.ep);
  const h1 = Math.max(flipSlice[startFlip * 495 + startSlice], twistSlice[startTwist * 495 + startSlice]);

  for (let d1 = h1; d1 <= maxD1; d1++) {
    if (shared.aborted) break;
    if (d1 >= bestLen) break;
    const n0 = shared.n;
    if (stats) { stats.states = 0; stats.hits7 = 0; stats.hits8 = 0; }
    for (let first = 0; first < 18; first++) {
      if (shared.aborted) break;
      if (d1 >= bestLen) break;
      tried = 0;
      dfs1(startTwist, startFlip, startSlice, d1, -1, 0, first);
    }
    if (stats) stats.perDepth.push({ d1, states: stats.states, hits7: stats.hits7, hits8: stats.hits8, nodes: shared.n - n0, bestLen });
  }
  return { moves: best, bestLen, nodes: shared.n, aborted: shared.aborted };
}

// The facelet string of the inverse cube (undoing the cube's permutation).
function inverseFacelets(facelets) {
  const c = fromFacelets(facelets);
  const icp = new Array(8), ico = new Array(8), iep = new Array(12), ieo = new Array(12);
  for (let i = 0; i < 8; i++) { icp[c.cp[i]] = i; ico[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { iep[c.ep[i]] = i; ieo[c.ep[i]] = c.eo[i]; }
  return toFacelets({ cp: icp, co: ico, ep: iep, eo: ieo });
}
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = ((m / 3) | 0) * 3 + (2 - (m % 3));
  }
  return out;
}

// Multi-axis driver: solve the cube from each of the six orientations,
// sharing one node budget. Returns the best solution in original moves.
export function solveCubeMulti(facelets, budget, opts = {}) {
  initTables();
  getPhase2Table(opts.p2depth ?? 8);
  getTwistFlipTable();
  // Distinct UD axes first: U (0), F (1), R (3); then the flipped views
  // D (5), B (2), L (4), which sample different G1 states.
  const AXIS_ORDER = [0, 1, 3, 5, 2, 4];
  const axes = opts.axes ?? 6;
  const perAxis = Math.floor(budget / axes);
  // Cheap inverse views: same orientations on the inverse cube, searched
  // only to a shallower phase-1 depth (their d1<=11 tree is ~5x smaller).
  const invAxes = opts.invAxes ?? 0;
  const invBudget = opts.invBudget ?? 300000;
  const invD1 = opts.invD1 ?? 11;
  let best = null;
  let bestLen = 99;
  let nodes = 0;
  let aborted = false;
  const runView = (fl, perViewBudget, maxD1, invert) => {
    const cube = fromFacelets(fl);
    if (cube === null) throw new Error('view produced an invalid cube');
    const r = solveCube2(cube, perViewBudget, { ...opts, maxD1, bestLenStart: bestLen });
    nodes += r.nodes;
    if (r.aborted) aborted = true;
    return { r, invert };
  };
  for (let a = 0; a < axes; a++) {
    if (bestLen <= 14) break; // 14 or fewer always scores 1000
    const rot = ROTATIONS[AXIS_ORDER[a]];
    const { facelets: rf, moveFace } = rotateFacelets(facelets, rot.M);
    const { r } = runView(rf, perAxis, opts.maxD1 ?? 12, false);
    if (r.moves && r.bestLen < bestLen) {
      bestLen = r.bestLen;
      // Map moves back: move (face f', power p) -> (moveFace[f'], p).
      best = r.moves.map((m) => moveFace[(m / 3) | 0] * 3 + (m % 3));
    }
  }
  for (let a = 0; a < invAxes; a++) {
    if (bestLen <= 14) break;
    const rot = ROTATIONS[AXIS_ORDER[a]];
    const { facelets: rf, moveFace } = rotateFacelets(facelets, rot.M);
    const inv = inverseFacelets(rf);
    const { r } = runView(inv, invBudget, invD1, true);
    if (r.moves && r.bestLen < bestLen) {
      bestLen = r.bestLen;
      // The inverse cube's solution, inverted, solves the rotated cube;
      // then map its moves back through the rotation.
      const back = invertMoves(r.moves);
      best = back.map((m) => moveFace[(m / 3) | 0] * 3 + (m % 3));
    }
  }
  return { moves: best, bestLen, nodes, aborted };
}

export { moveName };
