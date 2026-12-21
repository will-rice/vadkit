import { expect, test } from "vite-plus/test";
import type { Utterance, VadOptions, VadProvider, VadSession } from "#index.ts";
import { createVad, VadStream } from "#index.ts";

import { fakeProvider } from "./helpers.ts";

const SPEECH_AMPLITUDE = 0.9;
const CHUNK_SAMPLES = 313;
const WINDOW_SAMPLES = 400;
const HOP_SAMPLES = 160;
const TOTAL_SAMPLES = 24000; // 1.5 s: 0.5 s silence, 0.5 s speech, 0.5 s silence
const SPEECH_START_SAMPLE = 8000;
const SPEECH_END_SAMPLE = 16000;
const START_MIN_SEC = 0.45;
const START_MAX_SEC = 0.55;
const END_MIN_SEC = 0.95;
const END_MAX_SEC = 1.05;
const RANDOM_SAMPLES = 8000;
const FRAME_CHUNK_SAMPLES = 1000; // yields 4 frames
const SHORT_PROBABILITIES = 1;
const STRICT_THRESHOLD = 0.6;
const OPTS: Partial<VadOptions> = {
  smoothWindowSec: 0.01,
  riseDelaySec: 0.03,
  fallDelaySec: 0.05,
  prePadSec: 0,
  speechThreshold: 0.5,
};

test("frames and events flow from chunks of arbitrary size", async () => {
  const starts: number[] = [];
  const ends: number[] = [];
  const vad = await createVad(() => Promise.resolve(fakeProvider()), {
    ...OPTS,
    onSpeechStart: (t: number): void => {
      starts.push(t);
    },
    onSpeechEnd: (u: Utterance): void => {
      ends.push(u.endTime);
    },
  });
  // 0.5 s silence, 0.5 s "speech" (amplitude 0.9), 0.5 s silence, in CHUNK_SAMPLES-sample chunks.
  const pcm = new Float32Array(TOTAL_SAMPLES);
  pcm.fill(SPEECH_AMPLITUDE, SPEECH_START_SAMPLE, SPEECH_END_SAMPLE);
  const frames = [];
  for (let i = 0; i < pcm.length; i += CHUNK_SAMPLES) {
    frames.push(...(await vad.processChunk(pcm.subarray(i, i + CHUNK_SAMPLES))));
  }
  expect(frames.length).toBe(Math.floor((TOTAL_SAMPLES - WINDOW_SAMPLES) / HOP_SAMPLES) + 1);
  // Frame windows overlap the filled region before/after its edges, so allow
  // one window (25 ms) of slack around the 0.5 s and 1.0 s boundaries.
  expect(starts).toHaveLength(1);
  expect(starts[0]).toBeGreaterThanOrEqual(START_MIN_SEC);
  expect(starts[0]).toBeLessThanOrEqual(START_MAX_SEC);
  expect(ends).toHaveLength(1);
  expect(ends[0]).toBeGreaterThanOrEqual(END_MIN_SEC);
  expect(ends[0]).toBeLessThanOrEqual(END_MAX_SEC);
});

test("un-awaited overlapping calls equal sequential results", async () => {
  const mk = (): Promise<VadSession> => createVad(() => Promise.resolve(fakeProvider()), OPTS);
  const pcm = new Float32Array(RANDOM_SAMPLES).map(() => Math.random());
  const chunks = [];
  for (let i = 0; i < pcm.length; i += CHUNK_SAMPLES) {
    chunks.push(pcm.subarray(i, i + CHUNK_SAMPLES));
  }

  const seqVad = await mk();
  const sequential = [];
  for (const c of chunks) {
    sequential.push(...(await seqVad.processChunk(c)));
  }

  const parVad = await mk();
  const overlapping = (await Promise.all(chunks.map((c) => parVad.processChunk(c)))).flat();
  expect(overlapping).toEqual(sequential);
});

test("reset is ordered behind in-flight calls and restarts frame indexing", async () => {
  const vad = await createVad(() => Promise.resolve(fakeProvider()), OPTS);
  const first = await vad.processChunk(new Float32Array(FRAME_CHUNK_SAMPLES));
  await vad.reset();
  const second = await vad.processChunk(new Float32Array(FRAME_CHUNK_SAMPLES));
  expect(second.map((f) => f.index)).toEqual(first.map((f) => f.index));
});

test("use after dispose rejects with a concise error", async () => {
  const vad = await createVad(() => Promise.resolve(fakeProvider()), OPTS);
  await vad.dispose();
  expect(vad.stream.disposed).toBe(true);
  await expect(vad.stream.processChunk(new Float32Array(FRAME_CHUNK_SAMPLES))).rejects.toThrow(
    "stream disposed",
  );
  await expect(vad.stream.flush()).rejects.toThrow("stream disposed");
  await expect(vad.stream.reset()).rejects.toThrow("stream disposed");
});

test("a missing option is rejected instead of silently disabling detection", () => {
  // A plain-JS caller constructing the stream directly with partial options.
  // @ts-expect-error the remaining VadOptions are missing
  expect(() => new VadStream(fakeProvider(), { speechThreshold: STRICT_THRESHOLD })).toThrow(
    /smoothWindowSec must be a finite/,
  );
});

test("a provider returning the wrong number of probabilities rejects", async () => {
  const short: VadProvider = {
    ...fakeProvider(),
    process: () => Promise.resolve(new Float32Array(SHORT_PROBABILITIES)),
  };
  const vad = await createVad(() => Promise.resolve(short), OPTS);
  await expect(vad.processChunk(new Float32Array(FRAME_CHUNK_SAMPLES))).rejects.toThrow(
    /1 probabilities for 4 frames/,
  );
});
