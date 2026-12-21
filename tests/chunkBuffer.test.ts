import { expect, test } from "vite-plus/test";

import { ChunkBuffer } from "#engine/chunkBuffer.ts";

const WINDOW = 400;
const HOP = 160;
const BIG_PUSH = 1000;
const BIG_RUN = 880;
const BIG_CONSUMED = 640;
const SECOND_PUSH = 240;
const SECOND_RUN = 560;
const EXACT_WINDOW = 512;
const EXACT_PUSH = 1200;
const EXACT_RUN: number = EXACT_WINDOW * 2;
const EXACT_TOP_UP = 340;

function ramp(start: number, length: number): Float32Array {
  return Float32Array.from({ length }, (_, i) => start + i);
}

test("buffers until one full window is available", () => {
  const buf = new ChunkBuffer(WINDOW, HOP);
  expect(buf.push(ramp(0, WINDOW - 1))).toBeNull();
  const run = buf.push(ramp(WINDOW - 1, 1));
  expect(run?.length).toBe(WINDOW);
  expect(run?.[0]).toBe(0);
});

test("returns maximal runs and carries the overlap", () => {
  const buf = new ChunkBuffer(WINDOW, HOP);
  // 1000 samples: n = floor((1000-400)/160)+1 = 4 frames -> run 400+3*160 = 880,
  // consumed 4*160 = 640, retained 360.
  const run1 = buf.push(ramp(0, BIG_PUSH));
  expect(run1?.length).toBe(BIG_RUN);
  // 360 retained + 240 new = 600: n = 2 -> run 560, first sample is index 640.
  const run2 = buf.push(ramp(BIG_PUSH, SECOND_PUSH));
  expect(run2?.length).toBe(SECOND_RUN);
  expect(run2?.[0]).toBe(BIG_CONSUMED);
});

test("window == hop providers get exact multiples", () => {
  const buf = new ChunkBuffer(EXACT_WINDOW, EXACT_WINDOW);
  // 1200 samples: n = floor((1200-512)/512)+1 = 2 -> run 1024, retained 176.
  const run = buf.push(ramp(0, EXACT_PUSH));
  expect(run?.length).toBe(EXACT_RUN);
  // 176 + 340 = 516 >= 512 -> exactly one more window.
  expect(buf.push(ramp(EXACT_PUSH, EXACT_TOP_UP))?.length).toBe(EXACT_WINDOW);
});

test("reset drops buffered samples", () => {
  const buf = new ChunkBuffer(WINDOW, HOP);
  buf.push(ramp(0, WINDOW - 1));
  buf.reset();
  expect(buf.push(ramp(0, WINDOW - 1))).toBeNull();
});
