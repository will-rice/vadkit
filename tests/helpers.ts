import type { VadProvider } from "#types.ts";
import { SAMPLE_RATE } from "#types.ts";

const RIFF_ID = 0x52494646;
const FMT_ID = 0x666d7420;
const DATA_ID = 0x64617461;
const RIFF_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const FMT_CHANNELS_OFFSET = 10;
const FMT_SAMPLE_RATE_OFFSET = 12;
const FMT_BITS_OFFSET = 22;
const PCM_FORMAT = 1;
const BITS_PER_SAMPLE = 16;
const BYTES_PER_SAMPLE = 2;
const INT16_SCALE = 32768;
const DEFAULT_WINDOW_SAMPLES = 400;
const DEFAULT_HOP_SAMPLES = 160;

// Both Vitest projects run these files: under Node import.meta.url is a
// file: URL, in Chromium it is the dev-server URL, and new URL() resolves
// relative to either. Only the read differs.
const IS_NODE = typeof window === "undefined";

async function readBytes(url: URL): Promise<ArrayBuffer> {
  if (IS_NODE) {
    const { readFile } = await import("node:fs/promises");
    const buf = await readFile(url);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url.href}: HTTP ${response.status}`);
  }
  return response.arrayBuffer();
}

/** Minimal WAV reader for 16 kHz 16-bit mono PCM test assets. */
export function readWav16kMono(buffer: ArrayBuffer): Float32Array {
  const view = new DataView(buffer);
  if (view.getUint32(0, false) !== RIFF_ID) {
    throw new Error("not a RIFF file");
  }
  let offset = RIFF_HEADER_BYTES;
  let dataOffset = -1;
  let dataLength = -1;
  while (offset + CHUNK_HEADER_BYTES <= view.byteLength) {
    const chunkId = view.getUint32(offset, false);
    const chunkSize = view.getUint32(offset + CHUNK_HEADER_BYTES / 2, true);
    if (chunkId === FMT_ID) {
      // "fmt "
      const format = view.getUint16(offset + CHUNK_HEADER_BYTES, true);
      const channels = view.getUint16(offset + FMT_CHANNELS_OFFSET, true);
      const sampleRate = view.getUint32(offset + FMT_SAMPLE_RATE_OFFSET, true);
      const bits = view.getUint16(offset + FMT_BITS_OFFSET, true);
      if (
        format !== PCM_FORMAT ||
        channels !== 1 ||
        sampleRate !== SAMPLE_RATE ||
        bits !== BITS_PER_SAMPLE
      ) {
        throw new Error(
          `expected 16 kHz 16-bit mono PCM, got ${format}/${channels}/${sampleRate}/${bits}`,
        );
      }
    } else if (chunkId === DATA_ID) {
      // "data"
      dataOffset = offset + CHUNK_HEADER_BYTES;
      dataLength = chunkSize;
    }
    offset += CHUNK_HEADER_BYTES + chunkSize + (chunkSize % 2);
  }
  if (dataOffset < 0) {
    throw new Error("no data chunk");
  }
  const pcm = new Float32Array(dataLength / BYTES_PER_SAMPLE);
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = view.getInt16(dataOffset + BYTES_PER_SAMPLE * i, true) / INT16_SCALE;
  }
  return pcm;
}

/** tests/assets/hello_en.wav as 16 kHz float PCM (2.24 s, speech ~0.3-1.8 s). */
export async function loadPcm(): Promise<Float32Array> {
  return readWav16kMono(await readBytes(new URL("./assets/hello_en.wav", import.meta.url)));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === "number");
}

/** A parity fixture from tests/fixtures, checked by the caller's shape guard. */
export async function loadFixture<T>(
  name: string,
  isShape: (value: unknown) => value is T,
): Promise<T> {
  const bytes = await readBytes(new URL(`./fixtures/${name}`, import.meta.url));
  const fixture: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!isShape(fixture)) {
    throw new Error(`fixture ${name} does not have the expected shape`);
  }
  return fixture;
}

/**
 * Model bytes under Node, where ort cannot fetch a file: URL. In the
 * browser returns undefined so the provider resolves its bundled model via
 * import.meta.url — the path a consumer's bundler has to get right.
 */
export async function loadModel(
  name: "fireredvad_stream_vad_e2e.onnx" | "silero_vad.onnx" | "fsmn_vad_e2e.onnx",
): Promise<Uint8Array | undefined> {
  if (!IS_NODE) {
    return undefined;
  }
  return new Uint8Array(await readBytes(new URL(`../models/${name}`, import.meta.url)));
}

/** Deterministic fake: probability = mean(|samples|) of each frame's window. */
export function fakeProvider(
  windowSamples = DEFAULT_WINDOW_SAMPLES,
  hopSamples = DEFAULT_HOP_SAMPLES,
): VadProvider {
  return {
    windowSamples,
    hopSamples,
    frameSec: hopSamples / SAMPLE_RATE,
    process(samples: Float32Array): Promise<Float32Array> {
      const n = Math.floor((samples.length - windowSamples) / hopSamples) + 1;
      const probs = new Float32Array(n);
      for (let t = 0; t < n; t++) {
        const window = samples.subarray(t * hopSamples, t * hopSamples + windowSamples);
        let sum = 0;
        for (const v of window) {
          sum += Math.abs(v);
        }
        probs[t] = Math.min(1, sum / windowSamples);
      }
      return Promise.resolve(probs);
    },
    reset(): void {
      // stateless
    },
    dispose(): Promise<void> {
      return Promise.resolve();
    },
  };
}
