# Rubik's Cube solver

A fast, near-optimal 3x3x3 Rubik's Cube solver in a single file (`main.ts`),
written for make.fun's **"Build the best Rubik's Cube solver"** bounty
(29 November 2026 run, $175 in USDC).

## How it works

A two-phase (Kociemba) solver, written from scratch:

- **Cubie model** — corner/edge permutation and orientation, with the 18
  half-turn-metric moves built by composing the six quarter turns.
- **Coordinates** — twist (2187), flip (2048), slice (495), corner
  permutation (40320), U/D-edge permutation (40320), middle-slice
  permutation (24). Move tables are built at startup from the cubie moves.
- **Pruning tables** — built at startup by breadth-first search:
  (slice, twist), (slice, flip) for phase 1, and (corner perm, slice perm),
  (edge perm, slice perm) for phase 2.
- **Search** — IDA* phase 1 drives twist/flip/slice to zero; IDA* phase 2
  (U/D quarter turns, R/L/F/B half turns only) finishes the cube. A first
  pass guarantees an answer (any solution up to 22 moves); one improvement
  pass then chases a shorter total with the rest of the node budget. Every
  solution is verified by replaying its moves on the scrambled cube before
  it is written.

## Determinism

Every budget is a fixed number of search nodes. The program never reads the
wall clock and never reads the environment except for the two directories
the competition defines (`MAKEFUN_INPUT_DIR`, `MAKEFUN_OUTPUT_DIR`). Two
runs therefore produce byte-identical output.

## Running it

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22 runs `main.ts` directly (plain JavaScript in a `.ts` file, no
TypeScript-only syntax). Each instance's answer is written to
`<output>/<id>/solution.txt` as space-separated moves.

## Practice-set result

On the kit's practice set (10 cubes, par 14–16): solutions of 16–21 moves,
average about 19.6, for a practice score of **658,015** (house baseline
two-phase 1.0.0 scores about 565,000). Runtime about 19 s on this machine
for the whole set, inside the 60 s wall budget.
