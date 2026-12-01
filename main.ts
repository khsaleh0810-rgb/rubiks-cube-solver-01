// Rubik's Cube solver — two-phase (Kociemba) solver, written from scratch.
//
// Entry for make.fun "Build the best Rubik's Cube solver, 29 November 2026".
// Node 22 runs this file with native type-stripping, so it is plain JavaScript in a
// .ts file: no TypeScript-only syntax (no enums, namespaces, parameter properties).
//
// How it works: a cubie model (corner/edge permutation + orientation) is reduced to
// Kociemba coordinates — twist (2187), flip (2048), slice (495), corner permutation
// (40320), edge permutation (40320), middle-slice permutation (24). Move tables and
// pruning tables are built at startup by breadth-first search. Phase 1 (IDA*) drives
// twist/flip/slice to zero; phase 2 (IDA*, only U/D quarter turns and R/L/F/B half
// turns) finishes the cube. Every solution is verified by replaying its moves on the
// scrambled cube before it is written.
//
// Determinism: every budget is a fixed number of search nodes. The program never
// reads the wall clock and never reads the environment except for the two directories
// the competition itself defines (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR). Two runs
// therefore produce byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Search budgets (node counts, tuned on the practice set; see README.md).
// Per cube: a short first pass guarantees an answer, then improvement passes
// spend the rest of the budget chasing shorter solutions.
// ---------------------------------------------------------------------------
const BUDGET_TOTAL = 20000000; // nodes per cube, all passes together
const BUDGET_FIRST = 3000000; // nodes for the first pass (total <= 22)
const FIRST_TOTAL = 22; // first pass accepts any solution of at most this length
const MIN_TOTAL = 13; // never chase a total below this

// Order moves by the phase-1 heuristic (cheapest first) instead of a fixed order.
const ORDER_MOVES = true;

// ---------------------------------------------------------------------------
// Cube definition. Faces in Kociemba order U, R, F, D, L, B; the facelet string
// is 54 letters in that order, nine per face, row by row as seen from outside
// with U up (F at the bottom of U's picture, F at the top of D's). Centres never
// move. Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';

// The six quarter turns as cubie permutations. For a move m, the cubie now at
// position `to` is the one that was at position m.cp[to] (corners) / m.ep[to]
// (edges), twisted by m.co[to] / flipped by m.eo[to].
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Move m is face (m / 3 | 0) with power m % 3: 0 quarter, 1 half, 2 counter-quarter.
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);

// The 18 moves, each the quarter turn of its face composed (power + 1) times.
// compose(a, b) is "a then b": (a*b).cp[to] = a.cp[b.cp[to]].
function composeMove(a, b) {
  const cp = new Array(8); const co = new Array(8);
  for (let t = 0; t < 8; t++) { cp[t] = a.cp[b.cp[t]]; co[t] = (a.co[b.cp[t]] + b.co[t]) % 3; }
  const ep = new Array(12); const eo = new Array(12);
  for (let t = 0; t < 12; t++) { ep[t] = a.ep[b.ep[t]]; eo[t] = (a.eo[b.ep[t]] + b.eo[t]) % 2; }
  return { cp, co, ep, eo };
}
const MOVES = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) {
    let m = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    for (let k = 0; k <= p; k++) m = composeMove(m, BASIC[f]);
    MOVES.push(m);
  }
}

// Facelet positions of each cubie (indices into the 54-letter string).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a facelet string names, or null when it names no reachable cube.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  const seenC = new Array(8).fill(false);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) { const cc = CORNER_COLOR[k]; if (cc[0] === a && cc[1] === b && cc[2] === c) { j = k; break; } }
    if (j < 0 || seenC[j]) return null;
    seenC[j] = true; cp[i] = j; co[i] = ori;
  }
  const seenE = new Array(12).fill(false);
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = -1; let o = 0;
    for (let k = 0; k < 12; k++) { const ec = EDGE_COLOR[k]; if (ec[0] === a && ec[1] === b) { j = k; break; } }
    if (j < 0) for (let k = 0; k < 12; k++) { const ec = EDGE_COLOR[k]; if (ec[0] === b && ec[1] === a) { j = k; o = 1; break; } }
    if (j < 0 || seenE[j]) return null;
    seenE[j] = true; ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply move m to a cubie state in place.
function applyMove(cube, m) {
  const M = MOVES[m];
  const ncp = new Array(8); const nco = new Array(8);
  for (let t = 0; t < 8; t++) { ncp[t] = cube.cp[M.cp[t]]; nco[t] = (cube.co[M.cp[t]] + M.co[t]) % 3; }
  const nep = new Array(12); const neo = new Array(12);
  for (let t = 0; t < 12; t++) { nep[t] = cube.ep[M.ep[t]]; neo[t] = (cube.eo[M.ep[t]] + M.eo[t]) % 2; }
  cube.cp = ncp; cube.co = nco; cube.ep = nep; cube.eo = neo;
}
function isSolved(cube) {
  for (let i = 0; i < 8; i++) if (cube.cp[i] !== i || cube.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (cube.ep[i] !== i || cube.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates.
// twist: corner orientation of the first 7 corners, base 3 (0..2186).
// flip:  edge orientation of the first 11 edges, base 2 (0..2047).
// slice: positions of the 4 middle-slice edges (FR, FL, BL, BR) among the 12 edge
//        slots, ranked so the solved cube is 0: with the slice edges at
//        p1 < p2 < p3 < p4, coord = C(11-p4,1)+C(11-p3,2)+C(11-p2,3)+C(11-p1,4).
// perm:  Lehmer (factorial) code of a permutation.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([1, 0, 0, 0, 0]);
  for (let k = 1; k <= 4; k++) CNK[n][k] = n === 0 ? 0 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}

function twistCoord(co) { let c = 0; for (let i = 0; i < 7; i++) c = c * 3 + co[i]; return c; }
function twistToCo(c, co) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = c % 3; s += co[i]; c = (c / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
function flipCoord(eo) { let c = 0; for (let i = 0; i < 11; i++) c = c * 2 + eo[i]; return c; }
function flipToEo(c, eo) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = c % 2; s += eo[i]; c = (c / 2) | 0; }
  eo[11] = s % 2;
}
function sliceCoord(isSlice) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (isSlice[i]) pos.push(i);
  return CNK[11 - pos[3]][1] + CNK[11 - pos[2]][2] + CNK[11 - pos[1]][3] + CNK[11 - pos[0]][4];
}
function sliceToIs(c, isSlice) {
  for (let i = 0; i < 12; i++) isSlice[i] = false;
  let rem = c;
  const q = [0, 0, 0, 0, 0];
  for (let k = 4; k >= 1; k--) {
    let qq = 0;
    for (let t = 11; t >= 0; t--) if (CNK[t][k] <= rem) { qq = t; break; }
    q[k] = qq; rem -= CNK[qq][k];
  }
  isSlice[11 - q[4]] = true; isSlice[11 - q[3]] = true; isSlice[11 - q[2]] = true; isSlice[11 - q[1]] = true;
}
function permCoord(p, n) {
  let c = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) s++;
    c += s * FACT[n - 1 - i];
  }
  return c;
}
function permToP(c, p, n) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (c / f) | 0;
    c %= f;
    let cnt = 0; let v = -1;
    for (let k = 0; k < n; k++) if (!used[k]) { if (cnt === q) { v = k; break; } cnt++; }
    p[i] = v; used[v] = true;
  }
}

// ---------------------------------------------------------------------------
// Move tables: coord[move] for every coordinate and every one of the 18 moves.
// Built at startup from the cubie moves above, never shipped as data.
// ---------------------------------------------------------------------------
const twistMove = new Int16Array(2187 * 18);
const flipMove = new Int16Array(2048 * 18);
const sliceMove = new Int16Array(495 * 18);
const cpMove = new Int32Array(40320 * 18);
const epMove = new Int32Array(40320 * 18); // permutation of the 8 U/D edges only
const mpMove = new Int16Array(24 * 18); // only the 10 phase-2 moves are meaningful

function buildMoveTables() {
  const co = new Array(8); const nco = new Array(8);
  for (let c = 0; c < 2187; c++) {
    twistToCo(c, co);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      for (let t = 0; t < 8; t++) nco[t] = (co[M.cp[t]] + M.co[t]) % 3;
      twistMove[c * 18 + m] = twistCoord(nco);
    }
  }
  const eo = new Array(12); const neo = new Array(12);
  for (let c = 0; c < 2048; c++) {
    flipToEo(c, eo);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      for (let t = 0; t < 12; t++) neo[t] = (eo[M.ep[t]] + M.eo[t]) % 2;
      flipMove[c * 18 + m] = flipCoord(neo);
    }
  }
  const is = new Array(12); const nis = new Array(12);
  for (let c = 0; c < 495; c++) {
    sliceToIs(c, is);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      for (let t = 0; t < 12; t++) nis[t] = is[M.ep[t]];
      sliceMove[c * 18 + m] = sliceCoord(nis);
    }
  }
  const cp = new Array(8); const ncp = new Array(8);
  for (let c = 0; c < 40320; c++) {
    permToP(c, cp, 8);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      for (let t = 0; t < 8; t++) ncp[t] = cp[M.cp[t]];
      cpMove[c * 18 + m] = permCoord(ncp, 8);
    }
  }
  // Phase-2 edge permutation: the 8 U/D edges (UR, UF, UL, UB, DR, DF, DL, DB)
  // among the 8 U/D slots. Only phase-2 moves keep that set intact, so only
  // those rows are meaningful; the rest stay 0 and are never read.
  const ep = new Array(8); const nep = new Array(8);
  for (let c = 0; c < 40320; c++) {
    permToP(c, ep, 8);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      let ok = true;
      for (let t = 0; t < 8; t++) if (M.ep[t] >= 8) { ok = false; break; }
      if (!ok) { epMove[c * 18 + m] = 0; continue; }
      for (let t = 0; t < 8; t++) nep[t] = ep[M.ep[t]];
      epMove[c * 18 + m] = permCoord(nep, 8);
    }
  }
  // Middle-slice permutation: mp[i] is which slice edge (0..3 for FR, FL, BL, BR)
  // sits in slice slot i (edge position 8 + i). A move only keeps the slice intact
  // when it maps slice slots to slice slots, which is exactly the phase-2 moves.
  const mp = new Array(4); const nmp = new Array(4);
  for (let c = 0; c < 24; c++) {
    permToP(c, mp, 4);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      let ok = true;
      for (let t = 0; t < 4; t++) if (M.ep[8 + t] < 8) { ok = false; break; }
      if (!ok) { mpMove[c * 18 + m] = 0; continue; }
      for (let t = 0; t < 4; t++) nmp[t] = mp[M.ep[8 + t] - 8];
      mpMove[c * 18 + m] = permCoord(nmp, 4);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables, built by breadth-first search from the solved coordinate.
// bfsPair(moveA, sizeA, moveB, sizeB, moves) returns the distance of every
// (a, b) pair from (0, 0) under the given moves.
//   stPrun: (slice, twist)  — phase-1 lower bound from corner orientation.
//   sfPrun: (slice, flip)   — phase-1 lower bound from edge orientation.
//   cpmpPrun / epmpPrun: (corner/edge permutation, middle-slice permutation),
//        searched with phase-2 moves only — phase-2 lower bounds.
// ---------------------------------------------------------------------------
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
// Phase-2 moves: U, U2, U', D, D2, D' and the half turns R2, L2, F2, B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

function bfsPair(moveA, sizeA, moveB, sizeB, moves) {
  const n = sizeA * sizeB;
  const prun = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  prun[0] = 0;
  queue[0] = 0;
  let head = 0; let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = prun[s];
    const a = (s / sizeB) | 0; const b = s % sizeB;
    const baseA = a * 18; const baseB = b * 18;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (prun[ns] < 0) { prun[ns] = d + 1; queue[tail++] = ns; }
    }
  }
  return prun;
}

let stPrun; let sfPrun; let cpmpPrun; let epmpPrun;
function buildPruningTables() {
  stPrun = bfsPair(sliceMove, 495, twistMove, 2187, ALL_MOVES);
  sfPrun = bfsPair(sliceMove, 495, flipMove, 2048, ALL_MOVES);
  cpmpPrun = bfsPair(cpMove, 40320, mpMove, 24, P2_MOVES);
  epmpPrun = bfsPair(epMove, 40320, mpMove, 24, P2_MOVES);
}

// ---------------------------------------------------------------------------
// Search. One node budget caps a whole findSolution call; the node counter is
// the only budget — no clock is ever read, so two runs agree byte for byte.
//
// Move rules (complete for shortest solutions): never two moves on the same
// face in a row, and of two opposite faces in a row only the order with the
// larger face index first (U before D, R before L, F before B) — opposite
// faces commute, so the other order is the same cube.
// ---------------------------------------------------------------------------
function moveAllowed(m, prev) {
  if (prev < 0) return true;
  const f = (m / 3) | 0; const pf = (prev / 3) | 0;
  if (f === pf) return false;
  if ((f + 3) % 6 === pf && f < pf) return false;
  return true;
}

// Per-cube search state.
let initCube = null; // the scrambled cube, as cubies
let initTw = 0; let initFl = 0; let initSl = 0;
let bestMoves = null; let bestLen = Infinity;
let nodeLimit = 0; let nodes = 0; let aborted = false;
const path1 = new Int32Array(40);
const path2 = new Int32Array(40);
let found2Len = -1;

// Scratch for move ordering, one row per search depth (recursion never shares
// a row with itself, and phase 1 / phase 2 use separate sets).
const ord1 = []; const h1s = []; const rTw = []; const rFl = []; const rSl = [];
const ord2 = []; const h2s = []; const rCp = []; const rEp = []; const rMp = [];
for (let d = 0; d < 40; d++) {
  ord1.push(new Int8Array(18)); h1s.push(new Int8Array(18));
  rTw.push(new Int16Array(18)); rFl.push(new Int16Array(18)); rSl.push(new Int16Array(18));
  ord2.push(new Int8Array(18)); h2s.push(new Int8Array(18));
  rCp.push(new Int32Array(18)); rEp.push(new Int32Array(18)); rMp.push(new Int16Array(18));
}

// Fill ord1[depth] with the allowed phase-1 moves, cheapest (lowest phase-1
// heuristic after the move) first; returns how many. Also stores the resulting
// coordinates so the caller does not recompute them.
function orderMoves1(tw, fl, sl, depth, prev) {
  const ord = ord1[depth]; const hb = h1s[depth];
  const twB = rTw[depth]; const flB = rFl[depth]; const slB = rSl[depth];
  let n = 0;
  for (let m = 0; m < 18; m++) {
    if (!moveAllowed(m, prev)) continue;
    const ntw = twistMove[tw * 18 + m];
    const nfl = flipMove[fl * 18 + m];
    const nsl = sliceMove[sl * 18 + m];
    const h = Math.max(stPrun[nsl * 2187 + ntw], sfPrun[nsl * 2048 + nfl]);
    let i = n;
    if (ORDER_MOVES) {
      while (i > 0 && hb[i - 1] > h) { ord[i] = ord[i - 1]; hb[i] = hb[i - 1]; twB[i] = twB[i - 1]; flB[i] = flB[i - 1]; slB[i] = slB[i - 1]; i--; }
    }
    ord[i] = m; hb[i] = h; twB[i] = ntw; flB[i] = nfl; slB[i] = nsl; n++;
  }
  return n;
}

function orderMoves2(cp, ep, mp, depth, prev) {
  const ord = ord2[depth]; const hb = h2s[depth];
  const cpB = rCp[depth]; const epB = rEp[depth]; const mpB = rMp[depth];
  let n = 0;
  for (let i = 0; i < P2_MOVES.length; i++) {
    const m = P2_MOVES[i];
    if (!moveAllowed(m, prev)) continue;
    const ncp = cpMove[cp * 18 + m];
    const nep = epMove[ep * 18 + m];
    const nmp = mpMove[mp * 18 + m];
    const h = Math.max(cpmpPrun[ncp * 24 + nmp], epmpPrun[nep * 24 + nmp]);
    let j = n;
    if (ORDER_MOVES) {
      while (j > 0 && hb[j - 1] > h) { ord[j] = ord[j - 1]; hb[j] = hb[j - 1]; cpB[j] = cpB[j - 1]; epB[j] = epB[j - 1]; mpB[j] = mpB[j - 1]; j--; }
    }
    ord[j] = m; hb[j] = h; cpB[j] = ncp; epB[j] = nep; mpB[j] = nmp; n++;
  }
  return n;
}

// Phase 2: IDA* over the phase-2 subgroup. Returns true when the state is
// solved within `limit` moves, with the moves in path2[0..found2Len-1].
// A single depth-first search, not iterative deepening: with the heuristic
// move order the dive follows the fastest descent, so the first solution found
// is near the shortest for this phase-1 prefix. A prefix whose search would
// need more than P2_NODE_CAP nodes is abandoned and the search moves on to
// the next phase-1 prefix instead of burning the budget on a long proof.
const P2_NODE_CAP = 8000;
let p2Start = 0;
let p2Abort = false;
function dfs2(cp, ep, mp, depth, limit, prev) {
  if (aborted || p2Abort) return false;
  nodes++;
  if (nodes > nodeLimit) { aborted = true; return false; }
  if (nodes - p2Start > P2_NODE_CAP) { p2Abort = true; return false; }
  if (cp === 0 && ep === 0 && mp === 0) { found2Len = depth; return true; }
  if (depth === limit) return false;
  const h = Math.max(cpmpPrun[cp * 24 + mp], epmpPrun[ep * 24 + mp]);
  if (h > limit - depth) return false;
  const n = orderMoves2(cp, ep, mp, depth, prev);
  const ord = ord2[depth]; const cpB = rCp[depth]; const epB = rEp[depth]; const mpB = rMp[depth];
  for (let i = 0; i < n; i++) {
    path2[depth] = ord[i];
    if (dfs2(cpB[i], epB[i], mpB[i], depth + 1, limit, ord[i])) return true;
    if (aborted || p2Abort) return false;
  }
  return false;
}

// Phase 2 driver: one depth-first search with the given limit.
function phase2(cp, ep, mp, maxD2) {
  if (maxD2 < 0) return null;
  p2Start = nodes; p2Abort = false;
  found2Len = -1;
  if (dfs2(cp, ep, mp, 0, maxD2, -1)) {
    const moves = [];
    for (let i = 0; i < found2Len; i++) moves.push(path2[i]);
    return moves;
  }
  return null;
}

// The (cp, ep, mp) coordinates of the cube reached by path1[0..depth-1] from
// the scrambled cube. Only called for phase-1 states already in G1, so the
// four slice edges sit in the four slice slots.
const tmpCp = new Array(8); const tmpCo = new Array(8);
const tmpEp = new Array(12); const tmpEo = new Array(12);
function stateFromPath1(depth) {
  for (let i = 0; i < 8; i++) { tmpCp[i] = initCube.cp[i]; tmpCo[i] = initCube.co[i]; }
  for (let i = 0; i < 12; i++) { tmpEp[i] = initCube.ep[i]; tmpEo[i] = initCube.eo[i]; }
  const cube = { cp: tmpCp, co: tmpCo, ep: tmpEp, eo: tmpEo };
  for (let d = 0; d < depth; d++) applyMove(cube, path1[d]);
  const mp = [cube.ep[8] - 8, cube.ep[9] - 8, cube.ep[10] - 8, cube.ep[11] - 8];
  const ep8 = [cube.ep[0], cube.ep[1], cube.ep[2], cube.ep[3], cube.ep[4], cube.ep[5], cube.ep[6], cube.ep[7]];
  return { cp: permCoord(cube.cp, 8), ep: permCoord(ep8, 8), mp: permCoord(mp, 4) };
}

// Verify a full move list against the scrambled cube by replaying it.
function verifySolution(moves) {
  const cube = { cp: initCube.cp.slice(), co: initCube.co.slice(), ep: initCube.ep.slice(), eo: initCube.eo.slice() };
  for (const m of moves) applyMove(cube, m);
  return isSolved(cube);
}

// Phase 1: depth-first search to exactly depth d1, in G1 at the leaf. At a
// leaf in G1, phase 2 is tried with whatever of the total budget is left.
function dfs1(tw, fl, sl, depth, d1, totalLimit, prev) {
  if (aborted) return;
  nodes++;
  if (nodes > nodeLimit) { aborted = true; return; }
  if (depth === d1) {
    if (tw === 0 && fl === 0 && sl === 0) {
      const st = stateFromPath1(depth);
      const rem = totalLimit - depth;
      const maxD2 = bestLen === Infinity ? rem : Math.min(rem, bestLen - 1 - depth);
      if (maxD2 >= 0) {
        const h2 = Math.max(cpmpPrun[st.cp * 24 + st.mp], epmpPrun[st.ep * 24 + st.mp]);
        if (depth + h2 < bestLen) {
          const r = phase2(st.cp, st.ep, st.mp, maxD2);
          if (r !== null) {
            const total = depth + r.length;
            if (total < bestLen) {
              const moves = [];
              for (let i = 0; i < depth; i++) moves.push(path1[i]);
              for (const m of r) moves.push(m);
              if (verifySolution(moves)) { bestLen = total; bestMoves = moves; }
            }
          }
        }
      }
    }
    return;
  }
  const h = Math.max(stPrun[sl * 2187 + tw], sfPrun[sl * 2048 + fl]);
  if (h > d1 - depth) return;
  if (bestLen !== Infinity && depth + h >= bestLen) return;
  const n = orderMoves1(tw, fl, sl, depth, prev);
  const ord = ord1[depth]; const twB = rTw[depth]; const flB = rFl[depth]; const slB = rSl[depth];
  for (let i = 0; i < n; i++) {
    path1[depth] = ord[i];
    dfs1(twB[i], flB[i], slB[i], depth + 1, d1, totalLimit, ord[i]);
    if (aborted) return;
  }
}

// Search for the best solution of total length at most T, spending at most
// `limit` nodes. Returns the nodes spent. Keeps the best solution found in
// the module-level bestMoves / bestLen. A non-positive limit, or a phase-1
// lower bound that already cannot beat the best solution, ends the call at
// once instead of starting a search that cannot improve anything.
function findSolution(T, limit) {
  if (limit <= 0) return 0;
  nodeLimit = limit; nodes = 0; aborted = false;
  const h1 = Math.max(stPrun[initSl * 2187 + initTw], sfPrun[initSl * 2048 + initFl]);
  if (bestLen !== Infinity && h1 >= bestLen) return 0;
  for (let d1 = h1; d1 <= T; d1++) {
    if (bestLen !== Infinity && d1 >= bestLen) break;
    dfs1(initTw, initFl, initSl, 0, d1, T, -1);
    if (aborted) break;
  }
  return nodes;
}

// Solve one cube. First pass: any solution up to FIRST_TOTAL moves, on a
// modest budget, so every cube is answered. Then ONE improvement call with
// the rest of the budget, chasing a shorter total. It is a single call (not
// slices) so the deep phase-1 trees are explored in one continuous pass:
// restarting per slice would re-explore the same trees and only ever get
// part-way into the expensive depths. Within the call the best solution
// found so far tightens the pruning, so it can keep improving past the
// first shorter total it finds.
function solveCube(cube) {
  initCube = cube;
  const isSlice = new Array(12).fill(false);
  for (let i = 0; i < 12; i++) isSlice[i] = cube.ep[i] >= 8;
  initTw = twistCoord(cube.co);
  initFl = flipCoord(cube.eo);
  initSl = sliceCoord(isSlice);
  bestMoves = null; bestLen = Infinity;
  if (initTw === 0 && initFl === 0 && initSl === 0 && isSolved(cube)) return [];
  let spent = findSolution(FIRST_TOTAL, BUDGET_FIRST);
  if (bestMoves === null) spent += findSolution(FIRST_TOTAL + 2, BUDGET_FIRST);
  if (bestMoves === null) spent += findSolution(FIRST_TOTAL + 4, BUDGET_TOTAL - spent);
  if (bestMoves !== null && bestLen - 1 >= MIN_TOTAL && spent < BUDGET_TOTAL) {
    findSolution(bestLen - 1, BUDGET_TOTAL - spent);
  }
  return bestMoves;
}

// ---------------------------------------------------------------------------
// Entry point: solve every instance in the input directory, one solution.txt
// per instance. An instance that cannot be read or parsed still gets an (empty)
// answer file in the stated format, so the set stays fully answered.
// ---------------------------------------------------------------------------
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

for (const id of readdirSync(INPUT_DIR).sort()) {
  let text = '';
  try {
    const cube = fromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
    if (cube !== null) {
      const moves = solveCube(cube);
      if (moves !== null) text = moves.map((m) => MOVE_NAMES[m]).join(' ');
    }
  } catch {
    text = '';
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), text === '' ? '\n' : text + '\n');
}
