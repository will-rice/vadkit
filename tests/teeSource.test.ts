import { expect, test } from "vite-plus/test";
import type { AudioSource } from "#index.ts";
import { teeSource } from "#index.ts";

const SHORT_CHUNK = 3;
const LONG_CHUNK = 5;
const TEE_COUNT = 3;
const RETRY_CHUNK = 4;

/** A source that records lifecycle calls and lets the test push chunks. */
function trackedSource(): AudioSource & {
  starts: number;
  stops: number;
  push(pcm: Float32Array): void;
} {
  let deliver: ((pcm: Float32Array) => void) | null = null;
  return {
    starts: 0,
    stops: 0,
    start(onChunk: (pcm: Float32Array) => void): Promise<void> {
      this.starts += 1;
      deliver = onChunk;
      return Promise.resolve();
    },
    stop(): Promise<void> {
      this.stops += 1;
      deliver = null;
      return Promise.resolve();
    },
    push(pcm: Float32Array): void {
      if (deliver === null) {
        throw new Error("not started");
      }
      deliver(pcm);
    },
  };
}

test("the underlying source starts once, after every tee has started", async () => {
  const source = trackedSource();
  const [a, b] = teeSource(source, 2);
  if (a === undefined || b === undefined) {
    throw new Error("expected two tees");
  }
  await a.start(() => undefined);
  expect(source.starts).toBe(0);
  await b.start(() => undefined);
  expect(source.starts).toBe(1);
});

test("chunks fan out to every tee", async () => {
  const source = trackedSource();
  const received: number[][] = [[], []];
  const tees = teeSource(source, 2);
  await Promise.all(tees.map((tee, i) => tee.start((pcm) => received[i]?.push(pcm.length))));
  source.push(new Float32Array(SHORT_CHUNK));
  source.push(new Float32Array(LONG_CHUNK));
  expect(received).toEqual([
    [SHORT_CHUNK, LONG_CHUNK],
    [SHORT_CHUNK, LONG_CHUNK],
  ]);
});

test("the underlying source stops once, after every tee has stopped, and can restart", async () => {
  const source = trackedSource();
  const tees = teeSource(source, TEE_COUNT);
  await Promise.all(tees.map((tee) => tee.start(() => undefined)));
  await tees[0]?.stop();
  await tees[1]?.stop();
  expect(source.stops).toBe(0);
  await tees[2]?.stop();
  expect(source.stops).toBe(1);
  await Promise.all(tees.map((tee) => tee.start(() => undefined)));
  expect(source.starts).toBe(2);
});

test("a failed underlying start can be retried by the tee that triggered it", async () => {
  const source = trackedSource();
  const start = source.start.bind(source);
  let attempts = 0;
  source.start = (onChunk: (pcm: Float32Array) => void): Promise<void> => {
    attempts += 1;
    return attempts === 1 ? Promise.reject(new Error("denied")) : start(onChunk);
  };
  const [a, b] = teeSource(source, 2);
  if (a === undefined || b === undefined) {
    throw new Error("expected two tees");
  }
  const received: number[] = [];
  await a.start((pcm) => received.push(pcm.length));
  await expect(b.start(() => undefined)).rejects.toThrow("denied");
  await b.start((pcm) => received.push(pcm.length));
  expect(source.starts).toBe(1);
  source.push(new Float32Array(RETRY_CHUNK));
  expect(received).toEqual([RETRY_CHUNK, RETRY_CHUNK]);
});

test("a stopped tee receives no further chunks and can rejoin", async () => {
  const source = trackedSource();
  const [a, b] = teeSource(source, 2);
  if (a === undefined || b === undefined) {
    throw new Error("expected two tees");
  }
  const received: number[][] = [[], []];
  await a.start((pcm) => received[0]?.push(pcm.length));
  await b.start((pcm) => received[1]?.push(pcm.length));
  await a.stop();
  source.push(new Float32Array(SHORT_CHUNK));
  await a.start((pcm) => received[0]?.push(pcm.length));
  source.push(new Float32Array(LONG_CHUNK));
  expect(received).toEqual([[LONG_CHUNK], [SHORT_CHUNK, LONG_CHUNK]]);
  expect(source.starts).toBe(1);
  expect(source.stops).toBe(0);
});

test("restarting one tee before the others start does not open the source", async () => {
  const source = trackedSource();
  const [a] = teeSource(source, 2);
  if (a === undefined) {
    throw new Error("expected two tees");
  }
  await a.start(() => undefined);
  await a.stop();
  await a.start(() => undefined);
  expect(source.starts).toBe(0);
  expect(source.stops).toBe(0);
  await expect(a.start(() => undefined)).rejects.toThrow("tee already started");
});
