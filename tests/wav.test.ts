import { expect, test } from "vite-plus/test";

import { encodeWav } from "#wav.ts";

import { loadPcm, readWav16kMono } from "./helpers.ts";

const HELLO_SAMPLES = 35840; // 2.24 s at 16 kHz
const INT16_SCALE = 32768;
const INT16_MAX = 32767;
const ROUND_TRIP_SAMPLES = 1000;
const SINE_PERIOD_DIVISOR = 7;
const SINE_AMPLITUDE = 0.8;
const CLIP_HIGH = 2;
const PRECISION = 9;

test("reads hello_en.wav as 16 kHz mono float PCM", async () => {
  const pcm = await loadPcm();
  expect(pcm.length).toBe(HELLO_SAMPLES);
  expect(Math.max(...pcm)).toBeLessThanOrEqual(1);
  expect(Math.min(...pcm)).toBeGreaterThanOrEqual(-1);
});

test("encodeWav round-trips through the reader within 16-bit precision", () => {
  const pcm = Float32Array.from(
    { length: ROUND_TRIP_SAMPLES },
    (_, i) => Math.sin(i / SINE_PERIOD_DIVISOR) * SINE_AMPLITUDE,
  );
  const decoded = readWav16kMono(encodeWav(pcm));
  expect(decoded.length).toBe(pcm.length);
  for (const [i, sample] of decoded.entries()) {
    expect(Math.abs(sample - (pcm[i] ?? NaN))).toBeLessThanOrEqual(1 / INT16_SCALE);
  }
});

test("encodeWav clips out-of-range samples instead of wrapping", () => {
  const decoded = readWav16kMono(encodeWav(Float32Array.from([CLIP_HIGH, -CLIP_HIGH, 1, -1])));
  expect(decoded[0]).toBeCloseTo(INT16_MAX / INT16_SCALE, PRECISION);
  expect(decoded[1]).toBe(-1);
  expect(decoded[2]).toBeCloseTo(INT16_MAX / INT16_SCALE, PRECISION);
  expect(decoded[3]).toBe(-1);
});
