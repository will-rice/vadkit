import { expect, test } from "vite-plus/test";

import { AudioRingBuffer } from "#engine/ringBuffer.ts";

const CAPACITY = 4;
const WRAP_CAPACITY: number = CAPACITY * 2;
const WRITE_LEN = 6;
const OVERSIZED_WRITE_LEN = 10;
const WRAPPED_TOTAL: number = WRITE_LEN * 2;
const FIRST_RETAINED: number = WRAPPED_TOTAL - WRAP_CAPACITY;
const SLICE_MID = 9;
const EVICTED_START = 3;
const BEYOND_END = 9;
const SHORT_WRITE_LEN = 3;
const RESET_START = 9;

function ramp(start: number, length: number): Float32Array {
  return Float32Array.from({ length }, (_, i) => start + i);
}

function rampArray(start: number, length: number): number[] {
  return Array.from(ramp(start, length));
}

test("slices across the wrap boundary by absolute index", () => {
  const ring = new AudioRingBuffer(WRAP_CAPACITY);
  ring.write(ramp(0, WRITE_LEN)); // samples 0-5
  ring.write(ramp(WRITE_LEN, WRITE_LEN)); // samples 6-11; 0-3 evicted
  expect(ring.totalWritten).toBe(WRAPPED_TOTAL);
  expect(Array.from(ring.slice(FIRST_RETAINED, WRAPPED_TOTAL))).toEqual(
    rampArray(FIRST_RETAINED, WRAP_CAPACITY),
  );
  expect(Array.from(ring.slice(WRITE_LEN, SLICE_MID))).toEqual(
    rampArray(WRITE_LEN, SHORT_WRITE_LEN),
  );
});

test("a write larger than capacity keeps only the newest samples", () => {
  const ring = new AudioRingBuffer(CAPACITY);
  ring.write(ramp(0, OVERSIZED_WRITE_LEN)); // only samples 6-9 retained; totalWritten counts all 10
  expect(ring.totalWritten).toBe(OVERSIZED_WRITE_LEN);
  expect(Array.from(ring.slice(WRITE_LEN, OVERSIZED_WRITE_LEN))).toEqual(
    rampArray(WRITE_LEN, CAPACITY),
  );
});

test("throws on evicted or out-of-range slices", () => {
  const ring = new AudioRingBuffer(CAPACITY);
  ring.write(ramp(0, WRAP_CAPACITY)); // samples 4-7 retained
  expect(() => ring.slice(EVICTED_START, WRITE_LEN)).toThrow(/evicted/);
  expect(() => ring.slice(WRITE_LEN, BEYOND_END)).toThrow(/beyond/);
  expect(() => ring.slice(WRITE_LEN, WRITE_LEN - 1)).toThrow(/after/);
});

test("reset restarts absolute indexing", () => {
  const ring = new AudioRingBuffer(CAPACITY);
  ring.write(ramp(0, SHORT_WRITE_LEN));
  ring.reset();
  expect(ring.totalWritten).toBe(0);
  ring.write(ramp(RESET_START, 2));
  expect(Array.from(ring.slice(0, 2))).toEqual(rampArray(RESET_START, 2));
});
