import { expect, test } from "vite-plus/test";

import { createVad } from "#index.ts";
import { webrtcVad } from "#providers/webrtc.ts";

import { isNumberArray, isRecord, loadFixture, loadPcm } from "./helpers.ts";

const MAX_MODE = 3;
const CHUNK_SAMPLES = 700;
const MAX_START_SEC = 0.7;
const SAMPLES_20MS = 320;
const FRAMES_20MS = 112;
const FRAME_20MS_SEC = 0.02;
const FRAME_PRECISION = 9;
const INVALID_MODE = 4;
const INVALID_FRAME_MS = 15;

interface Fixture {
  wav: string;
  frameMs: number;
  modes: Record<string, number[]>;
}

function isFixture(value: unknown): value is Fixture {
  return (
    isRecord(value) &&
    typeof value.wav === "string" &&
    typeof value.frameMs === "number" &&
    isRecord(value.modes) &&
    Object.values(value.modes).every(isNumberArray)
  );
}

const fixture: Fixture = await loadFixture("webrtc.json", isFixture);

for (const mode of [0, 1, 2, MAX_MODE] as const) {
  test(`mode ${String(mode)} matches py-webrtcvad bit-exactly`, async () => {
    const expected = fixture.modes[String(mode)];
    expect(expected).toBeDefined();
    if (expected === undefined) {
      return;
    }

    const vad = await createVad(webrtcVad({ aggressiveness: mode }));
    const pcm = await loadPcm();
    const frames = [];
    for (let i = 0; i < pcm.length; i += CHUNK_SAMPLES) {
      // deliberately not a multiple of the 160-sample frame
      frames.push(...(await vad.processChunk(pcm.subarray(i, i + CHUNK_SAMPLES))));
    }
    expect(frames.length).toBe(expected.length);
    for (let i = 0; i < frames.length; i++) {
      expect(frames[i]?.probability, `frame ${String(i)}`).toBe(expected[i]);
    }
  });
}

test("binary decisions drive the segmenter through smoothing", async () => {
  const starts: number[] = [];
  const vad = await createVad(webrtcVad({ aggressiveness: 3 }), {
    speechThreshold: 0.5,
    onSpeechStart: (t: number): number => starts.push(t),
  });
  await vad.processChunk(await loadPcm());
  expect(starts.length).toBeGreaterThanOrEqual(1);
  const start = starts[0] ?? NaN;
  expect(start).toBeGreaterThanOrEqual(0);
  expect(start).toBeLessThanOrEqual(MAX_START_SEC);
});

test("reset restores initial state bit-exactly", async () => {
  const expected = fixture.modes["3"];
  expect(expected).toBeDefined();
  // biome-ignore lint/suspicious/noUnnecessaryConditions: Biome does not model noUncheckedIndexedAccess
  if (expected === undefined) {
    return;
  }

  const vad = await createVad(webrtcVad({ aggressiveness: 3 }));
  const pcm = await loadPcm();
  const first = (await vad.processChunk(pcm)).map((f) => f.probability);
  await vad.reset();
  const second = (await vad.processChunk(pcm)).map((f) => f.probability);
  expect(second).toEqual(first);
  expect(first).toEqual(expected);
});

test("20 ms frames use 320-sample geometry", async () => {
  const vad = await createVad(webrtcVad({ aggressiveness: 2, frameMs: 20 }));
  const frames = await vad.processChunk(await loadPcm());
  expect(frames.length).toBe(FRAMES_20MS); // 35840 / 320
  expect(vad.stream.provider.hopSamples).toBe(SAMPLES_20MS);
  expect(vad.stream.provider.frameSec).toBeCloseTo(FRAME_20MS_SEC, FRAME_PRECISION);
});

test("dispose frees the wasm instance and frame buffer", async () => {
  const vad = await createVad(webrtcVad());
  await vad.processChunk(await loadPcm());
  await vad.dispose(); // must not throw; frees _fvad_new + _malloc allocations
});

test("unsupported aggressiveness or frameMs is rejected before any wasm allocation", () => {
  // Plain-JS callers get no type check on these unions.
  // @ts-expect-error 4 is not a valid aggressiveness
  expect(() => webrtcVad({ aggressiveness: INVALID_MODE })).toThrow(
    /aggressiveness must be 0, 1, 2 or 3/,
  );
  // @ts-expect-error 15 is not a valid frameMs
  expect(() => webrtcVad({ frameMs: INVALID_FRAME_MS })).toThrow(/frameMs must be 10, 20 or 30/);
});
