import { expect, test } from "vite-plus/test";

import { createVad } from "#index.ts";
import { fireRedVad } from "#providers/fireredvad.ts";

import { isNumberArray, isRecord, loadFixture, loadModel, loadPcm } from "./helpers.ts";

interface Fixture {
  wav: string;
  probs: number[];
}

function isFixture(value: unknown): value is Fixture {
  return isRecord(value) && typeof value.wav === "string" && isNumberArray(value.probs);
}

const CHUNK_SAMPLES = 512;
const ABS_TOL = 1e-5;
const REL_TOL = 1e-3;
const MIN_START_SEC = 0.1;
const MAX_START_SEC = 0.45;

test("matches the FireRedVAD Python pipeline frame by frame", async () => {
  const fixture = await loadFixture("fireredvad.json", isFixture);
  const vad = await createVad(
    fireRedVad({ model: await loadModel("fireredvad_stream_vad_e2e.onnx") }),
  );

  const pcm = await loadPcm();
  const frames = [];
  for (let i = 0; i < pcm.length; i += CHUNK_SAMPLES) {
    frames.push(...(await vad.processChunk(pcm.subarray(i, i + CHUNK_SAMPLES))));
  }
  expect(frames.length).toBe(fixture.probs.length);
  for (let i = 0; i < frames.length; i++) {
    const expected = fixture.probs[i] ?? NaN;
    // ort-web vs Python onnxruntime on the same graph: kernel noise only.
    expect(Math.abs((frames[i]?.probability ?? NaN) - expected), `frame ${i}`).toBeLessThanOrEqual(
      ABS_TOL + REL_TOL * Math.abs(expected),
    );
  }
});

test("detects the utterance with default options", async () => {
  const starts: number[] = [];
  const ends: number[] = [];
  const vad = await createVad(
    fireRedVad({ model: await loadModel("fireredvad_stream_vad_e2e.onnx") }),
    {
      speechThreshold: 0.4,
      onSpeechStart: (t: number): number => starts.push(t),
      onSpeechEnd: (u: { endTime: number }): number => ends.push(u.endTime),
    },
  );
  await vad.processChunk(await loadPcm());
  // Python pipeline reference for this clip: speech ~0.28-1.83 s.
  expect(starts).toHaveLength(1);
  expect(starts[0]).toBeGreaterThanOrEqual(MIN_START_SEC);
  expect(starts[0]).toBeLessThanOrEqual(MAX_START_SEC);
  expect(ends.length).toBeLessThanOrEqual(1); // trailing speech may not have ended
});
