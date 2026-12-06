// Rubik's Cube solver entry: one program answers every instance of a set.
// Reads /input/<id>/cube.txt (a 54-letter facelet string), writes
// /output/<id>/solution.txt (moves separated by white space). The search
// counts nodes, never the clock, so two runs write the same bytes. One wall
// budget covers the whole set: the node budgets below are fixed per cube.
//
// Method (solver2.mjs): Kociemba two-phase, strengthened three ways over a
// plain two-phase search:
//   - an exact phase-2 lookup table (every phase-2 state within distance 8
//     of solved, ~5.1M states), so each phase-1 state is answered in O(1);
//   - a combined (twist, flip) pruning table, a third phase-1 heuristic
//     that cuts the phase-1 search tree ~3x;
//   - six whole-cube orientations plus three inverse-cube views, each an
//     independent sample of short solutions; the shortest wins.
// Fallback: if no view finds a solution (never observed), the plain
// two-phase search of solver.mjs runs with its own fixed budget.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromFacelets, solveCube, moveName } from './solver.mjs';
import { solveCubeMulti } from './solver2.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Fixed work budget per cube (nodes). Six orientations share 7,000,000
// nodes; three inverse views get 400,000 each. The whole set of 10 runs in
// ~22 s on one CPU here, inside the 60-second wall.
const NODE_BUDGET_PER_CUBE = 7000000;
const SOLVER_OPTS = {
  axes: 6,
  invAxes: 3,
  invBudget: 400000,
  invD1: 11,
  maxStates: 20000,
  maxD1: 12,
  p2depth: 8,
};

for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  let { moves } = solveCubeMulti(facelets, NODE_BUDGET_PER_CUBE, SOLVER_OPTS);
  if (moves === null) {
    // Safety net: plain two-phase search, fixed budget, deterministic.
    ({ moves } = solveCube(cube, 5000000));
  }
  if (moves === null) {
    ({ moves } = solveCube(cube, 500000));
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
