import { expect, test } from "vite-plus/test";
import type { VadFrame, VadOptions } from "#engine/segmenter.ts";
import { DEFAULT_VAD_OPTIONS, Segmenter } from "#engine/segmenter.ts";

const FRAME_SEC = 0.01;
const PRECISION = 9;
const V = 0.9; // voiced frame probability
const S = 0; // silent frame probability
const MAX_SPEECH_SEC = 30;
const SHORT_MAX_SPEECH_SEC = 0.06; // 6 frames
const RISE_FRAMES = 3;
const FALL_FRAMES = 5;
const PAD_FRAMES = 2;
const VOICED_FRAMES = 4; // voiced run before the silence in several cases
const OPEN_SEGMENT_FRAMES = 5;
const LONG_RUN_FRAMES = 12;
const SMOOTH_FRAMES = 3;
const WINDOW_MEAN_RATIO: number = SMOOTH_FRAMES - 1; // 2 of 3 frames voiced
const SKIPPED_FRAMES = 3;

/** Time of the n-th frame boundary. */
function at(frame: number): number {
  return frame * FRAME_SEC;
}

const OPTS: VadOptions = {
  ...DEFAULT_VAD_OPTIONS,
  speechThreshold: 0.5,
  smoothWindowSec: at(1), // 1 frame -> smoothing off
  riseDelaySec: at(RISE_FRAMES),
  fallDelaySec: at(FALL_FRAMES),
  prePadSec: at(PAD_FRAMES),
  maxSpeechSec: MAX_SPEECH_SEC,
};

function feed(seg: Segmenter, probs: number[]): VadFrame[] {
  return probs.map((p) => seg.process(p));
}

test("emits speech_start after riseDelaySec of voiced frames, pre-padded", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  const frames = feed(seg, [S, S, S, S, V, V, V, V]);
  const starts = frames.flatMap((f) => f.events).filter((e) => e.type === "speech_start");
  expect(starts).toHaveLength(1);
  // voiced run starts at index 4 (t=0.04); minus prePad 0.02 -> 0.02
  expect(starts[0]?.time).toBeCloseTo(at(2), PRECISION);
  expect(frames[6]?.isSpeech).toBe(true); // 3rd voiced frame flips state
  expect(frames[5]?.isSpeech).toBe(false);
});

test("a blip shorter than riseDelaySec never starts speech", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  const frames = feed(seg, [V, V, S, S, S, S, S, S]);
  expect(frames.flatMap((f) => f.events)).toHaveLength(0);
  expect(frames.every((f) => !f.isSpeech)).toBe(true);
});

test("emits speech_end after fallDelaySec, at the first silent frame", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  const probs = [V, V, V, V, S, S, S, S, S, S];
  const frames = feed(seg, probs);
  const ends = frames.flatMap((f) => f.events).filter((e) => e.type === "speech_end");
  expect(ends).toHaveLength(1);
  expect(ends[0]?.time).toBeCloseTo(at(VOICED_FRAMES), PRECISION); // first silent frame t=0.04
  expect(ends[0]?.type === "speech_end" && ends[0].startTime).toBeCloseTo(0, PRECISION); // prePad clamped at 0
});

test("short silence inside speech does not end the segment", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  const probs = [V, V, V, S, S, V, V, V];
  const frames = feed(seg, probs);
  expect(frames.flatMap((f) => f.events).filter((e) => e.type === "speech_end")).toHaveLength(0);
  expect(frames[7]?.isSpeech).toBe(true);
});

test("maxSpeechSec force-splits a long segment", () => {
  const seg = new Segmenter({ ...OPTS, maxSpeechSec: SHORT_MAX_SPEECH_SEC }, FRAME_SEC);
  const frames = feed(seg, new Array<number>(LONG_RUN_FRAMES).fill(V));
  const events = frames.flatMap((f) => f.events);
  expect(events.filter((e) => e.type === "speech_end").length).toBeGreaterThanOrEqual(1);
  expect(events.filter((e) => e.type === "speech_start").length).toBeGreaterThanOrEqual(2);
});

test("speech_start never precedes the previous speech_end", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  const probs = [V, V, V, S, S, S, S, S, V, V, V, V];
  const events = feed(seg, probs).flatMap((f) => f.events);
  const end = events.find((e) => e.type === "speech_end");
  const secondStart = events.filter((e) => e.type === "speech_start")[1];
  expect(end).toBeDefined();
  expect(secondStart).toBeDefined();
  expect(secondStart?.time ?? NaN).toBeGreaterThanOrEqual(end?.time ?? NaN);
});

test("flush ends an open segment at the last frame boundary", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  feed(seg, [V, V, V, V, V]); // in speech, last frame index 4
  const events = seg.flush();
  expect(events).toHaveLength(1);
  expect(events[0]?.type).toBe("speech_end");
  expect(events[0]?.time).toBeCloseTo(at(OPEN_SEGMENT_FRAMES), PRECISION);
  expect(events[0]?.type === "speech_end" && events[0].startTime).toBeCloseTo(0, PRECISION);
});

test("flush during possible_silence ends where the silence began", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  feed(seg, [V, V, V, V, S, S]); // silence run starts at index 4
  const events = seg.flush();
  expect(events).toHaveLength(1);
  expect(events[0]?.time).toBeCloseTo(at(VOICED_FRAMES), PRECISION);
});

test("flush with no open segment emits nothing", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  feed(seg, [S, S, V, V]); // possible_speech: rise delay not met
  expect(seg.flush()).toHaveLength(0);
});

test("after flush, a new segment needs a fresh rise delay and never overlaps the flushed one", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  feed(seg, [V, V, V, V, V]);
  const flushEnd = seg.flush()[0]?.time ?? NaN;
  const events = feed(seg, [V, V, V, V]).flatMap((f) => f.events);
  const start = events.find((e) => e.type === "speech_start");
  expect(start).toBeDefined();
  expect(start?.time ?? NaN).toBeGreaterThanOrEqual(flushEnd);
});

test("smoothing is a trailing mean over smoothWindowSec, shorter while it fills", () => {
  const seg = new Segmenter({ ...OPTS, smoothWindowSec: at(SMOOTH_FRAMES) }, FRAME_SEC); // 3 frames
  const smoothed = feed(seg, [S, V, V, V, S]).map((f) => f.smoothedProbability);
  const expected = [
    S,
    V / 2,
    (V * WINDOW_MEAN_RATIO) / SMOOTH_FRAMES,
    V,
    (V * WINDOW_MEAN_RATIO) / SMOOTH_FRAMES,
  ];
  for (const [i, value] of expected.entries()) {
    expect(smoothed[i]).toBeCloseTo(value, PRECISION);
  }
});

test("maxSpeechSec splits exactly at the limit, measured from the padded start", () => {
  const seg = new Segmenter({ ...OPTS, maxSpeechSec: SHORT_MAX_SPEECH_SEC }, FRAME_SEC);
  const frames = feed(seg, new Array<number>(LONG_RUN_FRAMES).fill(V));
  const events = frames.flatMap((f) => f.events);
  // Start confirmed at index 2, pre-pad clamps the segment start to 0; the
  // split lands on the first frame at or past 0.06 s, in the same frame.
  expect(events.map((e) => e.type)).toEqual(["speech_start", "speech_end", "speech_start"]);
  expect(events[0]?.time).toBeCloseTo(0, PRECISION);
  expect(events[1]?.time).toBeCloseTo(SHORT_MAX_SPEECH_SEC, PRECISION);
  expect(events[1]?.type === "speech_end" && events[1].startTime).toBeCloseTo(0, PRECISION);
  expect(events[2]?.time).toBeCloseTo(SHORT_MAX_SPEECH_SEC, PRECISION);
  expect(frames[6]?.events).toHaveLength(2);
});

test("maxSpeechSec reached during trailing silence ends the segment where the silence began", () => {
  const seg = new Segmenter({ ...OPTS, maxSpeechSec: SHORT_MAX_SPEECH_SEC }, FRAME_SEC);
  // Voiced 0-3, silent from index 4: the limit (0.06 s) lands inside the
  // 5-frame fall delay, so there is nothing voiced left to split off.
  const events = feed(seg, [V, V, V, V, S, S, S, S, S, S, S, S]).flatMap((f) => f.events);
  expect(events.map((e) => e.type)).toEqual(["speech_start", "speech_end"]);
  expect(events[1]?.time).toBeCloseTo(at(VOICED_FRAMES), PRECISION);
});

test("skip advances frame times without changing state", () => {
  const seg = new Segmenter(OPTS, FRAME_SEC);
  feed(seg, [0, 0]);
  seg.skip(SKIPPED_FRAMES);
  const frame = seg.process(S);
  expect(frame.index).toBe(OPEN_SEGMENT_FRAMES);
  expect(frame.time).toBeCloseTo(at(OPEN_SEGMENT_FRAMES), PRECISION);
});
