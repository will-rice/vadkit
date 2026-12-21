import { expect, test } from "vite-plus/test";
import type { AudioSource, Utterance, VadOptions, VadSessionCallbacks } from "#index.ts";
import { createVad } from "#index.ts";
import type { VadProvider } from "#types.ts";
import { SAMPLE_RATE } from "#types.ts";

import { fakeProvider } from "./helpers.ts";

const HALF_SEC: number = SAMPLE_RATE / 2;
const SPEECH_PCM_HALVES = 3;
const SPEECH_AMPLITUDE = 0.9;
const SPEECH_PCM_LEN: number = HALF_SEC * SPEECH_PCM_HALVES;
const ODD_CHUNK = 313;
const SOURCE_CHUNK = 512;
const SHORT_PCM_LEN = 1000;
const SHORT_CHUNK = 500;
const LONG_PCM_SEC = 40;
const LONG_SPEECH_START: number = SAMPLE_RATE;
const LONG_SPEECH_END: number = SAMPLE_RATE + HALF_SEC;
const FLUSH_START_MAX_SEC = 0.55;
const START_MAX_SEC = 0.5;
const END_MIN_SEC = 0.95;
const FAILING_PCM_LEN = 2000;
const FAILING_CHUNK = 1000;
const FAIL_PCM_LEN = 48000;
const FAIL_SPEECH_START = 24000;
const FAIL_SPEECH_END = 32000;
const FAIL_CHUNK = 8000;
const FAIL_START_MIN_SEC = 1.45;
const FAIL_START_MAX_SEC = 1.5;
const FAIL_END_MIN_SEC = 1.95;
const FAIL_END_MAX_SEC = 2.05;
const THROW_ON_FRAME = 10;
const WINDOW = 400;
const HOP = 160;
const MID_PROB = 0.5;
const BAD_PROBS: number[] = [MID_PROB, Number.NaN, MID_PROB, MID_PROB];

function fakeSource(pcm: Float32Array, chunkSize: number): AudioSource {
  return {
    start(onChunk: (pcm: Float32Array) => void): Promise<void> {
      for (let i = 0; i < pcm.length; i += chunkSize) {
        onChunk(pcm.subarray(i, i + chunkSize));
      }
      return Promise.resolve();
    },
    stop(): Promise<void> {
      return Promise.resolve();
    },
  };
}

const OPTS = {
  smoothWindowSec: 0.01,
  riseDelaySec: 0.03,
  fallDelaySec: 0.05,
  prePadSec: 0.02,
  speechThreshold: 0.5,
};

// 0.5 s silence, 0.5 s "speech" (amplitude 0.9), 0.5 s silence.
function speechPcm(): Float32Array {
  const pcm = new Float32Array(SPEECH_PCM_LEN);
  pcm.fill(SPEECH_AMPLITUDE, HALF_SEC, SAMPLE_RATE);
  return pcm;
}

test("onSpeechEnd delivers the exact utterance audio", async () => {
  const utterances: Utterance[] = [];
  const vad = await createVad(() => Promise.resolve(fakeProvider()), {
    ...OPTS,
    onSpeechEnd: (utterance: Utterance): number => utterances.push(utterance),
  });
  const pcm = speechPcm();
  for (let i = 0; i < pcm.length; i += ODD_CHUNK) {
    await vad.processChunk(pcm.subarray(i, i + ODD_CHUNK));
  }
  expect(utterances).toHaveLength(1);
  const u = utterances[0];
  expect(u).toBeDefined();
  if (u === undefined) {
    return;
  }
  expect(u.endTime).toBeGreaterThan(u.startTime);
  const startSample = Math.round(u.startTime * SAMPLE_RATE);
  const endSample = Math.round(u.endTime * SAMPLE_RATE);
  expect(u.audio.length).toBe(endSample - startSample);
  expect(u.audio).toEqual(pcm.slice(startSample, endSample));
  // The pre-pad reaches back before the amplitude step at 0.5 s.
  expect(u.startTime).toBeLessThan(START_MAX_SEC);
  expect(u.endTime).toBeGreaterThan(END_MIN_SEC);
});

test("start(source) drives the session and stop() ends it", async () => {
  const utterances: Utterance[] = [];
  const vad = await createVad(() => Promise.resolve(fakeProvider()), {
    ...OPTS,
    onSpeechEnd: (utterance: Utterance): number => utterances.push(utterance),
  });
  await vad.start(fakeSource(speechPcm(), SOURCE_CHUNK));
  await vad.processChunk(new Float32Array(0)); // barrier: drain the serialized queue
  await vad.stop();
  expect(utterances).toHaveLength(1);
});

test("start twice throws", async () => {
  const vad = await createVad(() => Promise.resolve(fakeProvider()), OPTS);
  await vad.start(fakeSource(new Float32Array(SHORT_PCM_LEN), SHORT_CHUNK));
  await expect(vad.start(fakeSource(new Float32Array(SHORT_PCM_LEN), SHORT_CHUNK))).rejects.toThrow(
    /already started/,
  );
});

test("a single chunk far larger than the ring still delivers correct utterances", async () => {
  const utterances: Utterance[] = [];
  const vad = await createVad(() => Promise.resolve(fakeProvider()), {
    ...OPTS,
    onSpeechEnd: (utterance: Utterance): number => utterances.push(utterance),
  });
  // 40 s in one call, speech at 1.0-1.5 s: the ring (~31 s) evicts that
  // region long before the call returns unless writes are bounded.
  const pcm = new Float32Array(LONG_PCM_SEC * SAMPLE_RATE);
  pcm.fill(SPEECH_AMPLITUDE, LONG_SPEECH_START, LONG_SPEECH_END);
  await vad.processChunk(pcm);
  expect(utterances).toHaveLength(1);
  const u = utterances[0];
  if (u === undefined) {
    return;
  }
  const startSample = Math.round(u.startTime * SAMPLE_RATE);
  const endSample = Math.round(u.endTime * SAMPLE_RATE);
  expect(u.audio).toEqual(pcm.slice(startSample, endSample));
});

test("a failed start clears the source so the session can start again", async () => {
  const vad = await createVad(() => Promise.resolve(fakeProvider()), OPTS);
  const failing: AudioSource = {
    start: () => Promise.reject(new Error("denied")),
    stop: () => Promise.resolve(),
  };
  await expect(vad.start(failing)).rejects.toThrow("denied");
  await vad.start(fakeSource(speechPcm(), SOURCE_CHUNK)); // must not throw
  await vad.stop();
});

test("explicitly-undefined options do not clobber defaults", async () => {
  const starts: number[] = [];
  // Simulate a plain-JS caller, for whom exactOptionalPropertyTypes does
  // not exist and undefined values reach the merge at runtime.
  const jsCallerOptions = {
    ...OPTS,
    speechThreshold: undefined,
    maxSpeechSec: undefined,
    onSpeechStart: (t: number): number => starts.push(t),
  } as unknown as Partial<VadOptions> & VadSessionCallbacks;
  const vad = await createVad(() => Promise.resolve(fakeProvider()), jsCallerOptions);
  await vad.processChunk(speechPcm());
  expect(starts).toHaveLength(1); // default threshold 0.5 applies
});

test("non-finite options are rejected with a concise error", async () => {
  await expect(
    createVad(() => Promise.resolve(fakeProvider()), { maxSpeechSec: Infinity }),
  ).rejects.toThrow(/maxSpeechSec must be a finite/);
});

test("a provider probability outside [0, 1] rejects instead of poisoning the stream", async () => {
  const provider = fakeProvider();
  const broken: VadProvider = {
    ...provider,
    process: () => Promise.resolve(Float32Array.from(BAD_PROBS)),
  };
  const vad = await createVad(() => Promise.resolve(broken), OPTS);
  await expect(vad.processChunk(new Float32Array(SHORT_PCM_LEN))).rejects.toThrow(
    /outside \[0, 1\]/,
  );
});

test("flush() delivers an utterance still open and returns it", async () => {
  const utterances: Utterance[] = [];
  const vad = await createVad(() => Promise.resolve(fakeProvider()), {
    ...OPTS,
    onSpeechEnd: (utterance: Utterance): number => utterances.push(utterance),
  });
  // 0.5 s silence then speech running to the end of the audio: no trailing
  // silence, so only a flush can close the segment.
  const pcm = new Float32Array(SAMPLE_RATE);
  pcm.fill(SPEECH_AMPLITUDE, HALF_SEC);
  await vad.processChunk(pcm);
  expect(utterances).toHaveLength(0);
  const flushed = await vad.flush();
  expect(utterances).toHaveLength(1);
  expect(flushed).toBe(utterances[0]);
  const u = utterances[0];
  if (u === undefined) {
    return;
  }
  expect(u.sampleRate).toBe(SAMPLE_RATE);
  expect(u.startTime).toBeLessThan(FLUSH_START_MAX_SEC);
  expect(u.endTime).toBeGreaterThan(END_MIN_SEC);
  expect(u.audio).toEqual(
    pcm.slice(Math.round(u.startTime * SAMPLE_RATE), Math.round(u.endTime * SAMPLE_RATE)),
  );
  // Nothing left open: a second flush is a no-op.
  expect(await vad.flush()).toBeNull();
});

test("stop() flushes the open utterance captured from a source", async () => {
  const utterances: Utterance[] = [];
  const vad = await createVad(() => Promise.resolve(fakeProvider()), {
    ...OPTS,
    onSpeechEnd: (utterance: Utterance): number => utterances.push(utterance),
  });
  const pcm = new Float32Array(SAMPLE_RATE);
  pcm.fill(SPEECH_AMPLITUDE, HALF_SEC);
  await vad.start(fakeSource(pcm, SOURCE_CHUNK));
  await vad.processChunk(new Float32Array(0)); // barrier: drain the serialized queue
  expect(utterances).toHaveLength(0);
  await vad.stop();
  expect(utterances).toHaveLength(1);
});

test("dispose() flushes, then releases the provider", async () => {
  let disposed = false;
  const provider = fakeProvider();
  const tracked: VadProvider = {
    ...provider,
    dispose(): Promise<void> {
      disposed = true;
      return Promise.resolve();
    },
  };
  const utterances: Utterance[] = [];
  const vad = await createVad(() => Promise.resolve(tracked), {
    ...OPTS,
    onSpeechEnd: (utterance: Utterance): number => utterances.push(utterance),
  });
  const pcm = new Float32Array(SAMPLE_RATE);
  pcm.fill(SPEECH_AMPLITUDE, HALF_SEC);
  await vad.processChunk(pcm);
  await vad.dispose();
  expect(disposed).toBe(true);
  expect(utterances).toHaveLength(1);
});

test("reset between un-awaited chunks restarts cleanly", async () => {
  const vad = await createVad(() => Promise.resolve(fakeProvider()), OPTS);
  const p1 = vad.processChunk(speechPcm());
  const resetDone = vad.reset();
  const p2 = vad.processChunk(speechPcm());
  const [first, , second] = await Promise.all([p1, resetDone, p2]);
  expect(second.map((f) => f.index)).toEqual(first.map((f) => f.index));
});

test("a provider failure reaches onError and later chunks still process", async () => {
  const good = fakeProvider();
  let calls = 0;
  const flaky: VadProvider = {
    ...good,
    process(samples: Float32Array): Promise<Float32Array> {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error("model exploded")) : good.process(samples);
    },
  };
  const errors: unknown[] = [];
  const frames: number[] = [];
  const vad = await createVad(() => Promise.resolve(flaky), {
    ...OPTS,
    onFrame: (f: { index: number }): number => frames.push(f.index),
    onError: (e: unknown): number => errors.push(e),
  });
  await vad.start(fakeSource(new Float32Array(FAILING_PCM_LEN), FAILING_CHUNK));
  await vad.processChunk(new Float32Array(0)); // barrier: drain the serialized queue
  expect(errors).toHaveLength(1);
  expect(String(errors[0])).toMatch(/model exploded/);
  expect(frames.length).toBeGreaterThan(0);
});

test("stop() and dispose() are safe without start() and when repeated", async () => {
  let disposed = 0;
  const provider: VadProvider = {
    ...fakeProvider(),
    dispose(): Promise<void> {
      disposed += 1;
      return Promise.resolve();
    },
  };
  const vad = await createVad(() => Promise.resolve(provider), OPTS);
  await vad.stop();
  await vad.stop();
  await vad.dispose();
  await vad.dispose();
  expect(disposed).toBe(1);
});

test("a provider failure does not shift later utterances against their audio", async () => {
  const good = fakeProvider();
  let calls = 0;
  const flaky: VadProvider = {
    ...good,
    process(samples: Float32Array): Promise<Float32Array> {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error("model exploded")) : good.process(samples);
    },
  };
  const utterances: Utterance[] = [];
  const vad = await createVad(() => Promise.resolve(flaky), {
    ...OPTS,
    onSpeechEnd: (utterance: Utterance): number => utterances.push(utterance),
  });
  // 0.5 s chunks; the second fails. Speech occupies 1.5-2.0 s.
  const pcm = new Float32Array(FAIL_PCM_LEN);
  pcm.fill(SPEECH_AMPLITUDE, FAIL_SPEECH_START, FAIL_SPEECH_END);
  const results = [];
  for (let i = 0; i < pcm.length; i += FAIL_CHUNK) {
    results.push(await vad.processChunk(pcm.subarray(i, i + FAIL_CHUNK)).catch((e: unknown) => e));
  }
  expect(String(results[1])).toMatch(/model exploded/);
  expect(utterances).toHaveLength(1);
  const u = utterances[0];
  if (u === undefined) {
    return;
  }
  expect(u.startTime).toBeGreaterThan(FAIL_START_MIN_SEC);
  expect(u.startTime).toBeLessThan(FAIL_START_MAX_SEC);
  expect(u.endTime).toBeGreaterThan(FAIL_END_MIN_SEC);
  expect(u.endTime).toBeLessThan(FAIL_END_MAX_SEC);
  expect(u.audio).toEqual(
    pcm.slice(Math.round(u.startTime * SAMPLE_RATE), Math.round(u.endTime * SAMPLE_RATE)),
  );
});

test("a throwing callback rejects the chunk but later events are still delivered", async () => {
  const utterances: Utterance[] = [];
  let frames = 0;
  const vad = await createVad(() => Promise.resolve(fakeProvider()), {
    ...OPTS,
    onFrame: () => {
      frames += 1;
      if (frames === THROW_ON_FRAME) {
        throw new Error("ui bug");
      }
    },
    onSpeechEnd: (utterance: Utterance): number => utterances.push(utterance),
  });
  // One chunk holding a whole utterance; onFrame throws before it starts.
  await expect(vad.processChunk(speechPcm())).rejects.toThrow("ui bug");
  expect(frames).toBe(Math.floor((SPEECH_PCM_LEN - WINDOW) / HOP) + 1);
  expect(utterances).toHaveLength(1);
});

test("stop() still clears the source and flushes when the source fails to stop", async () => {
  const utterances: Utterance[] = [];
  const vad = await createVad(() => Promise.resolve(fakeProvider()), {
    ...OPTS,
    onSpeechEnd: (utterance: Utterance): number => utterances.push(utterance),
  });
  const pcm = new Float32Array(SAMPLE_RATE);
  pcm.fill(SPEECH_AMPLITUDE, HALF_SEC);
  const source = fakeSource(pcm, SOURCE_CHUNK);
  await vad.start({
    start: (onChunk: (pcm: Float32Array) => void): Promise<void> => source.start(onChunk),
    stop: () => Promise.reject(new Error("close failed")),
  });
  await vad.processChunk(new Float32Array(0)); // barrier: drain the serialized queue
  await expect(vad.stop()).rejects.toThrow("close failed");
  expect(utterances).toHaveLength(1);
  await vad.start(fakeSource(new Float32Array(SHORT_PCM_LEN), SHORT_CHUNK)); // must not throw
});

test("dispose() releases the provider even when the source fails to stop", async () => {
  let disposed = false;
  const provider: VadProvider = {
    ...fakeProvider(),
    dispose(): Promise<void> {
      disposed = true;
      return Promise.resolve();
    },
  };
  const vad = await createVad(() => Promise.resolve(provider), OPTS);
  await vad.start({
    start: () => Promise.resolve(),
    stop: () => Promise.reject(new Error("close failed")),
  });
  await expect(vad.dispose()).rejects.toThrow("close failed");
  expect(disposed).toBe(true);
});

test("createVad releases the provider when the options are rejected", async () => {
  let disposed = false;
  const provider: VadProvider = {
    ...fakeProvider(),
    dispose(): Promise<void> {
      disposed = true;
      return Promise.resolve();
    },
  };
  await expect(
    createVad(() => Promise.resolve(provider), { speechThreshold: NaN }),
  ).rejects.toThrow(/speechThreshold must be a finite/);
  expect(disposed).toBe(true);
});
