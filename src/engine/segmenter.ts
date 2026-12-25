export interface VadOptions {
  /** Smoothed probability at/above this is voiced. Default 0.5. */
  speechThreshold: number;
  /** Trailing moving-average window in seconds. Default 0.05. */
  smoothWindowSec: number;
  /** Voiced run needed to start a segment. Default 0.08. */
  riseDelaySec: number;
  /** Silent run needed to end a segment. Default 0.2. */
  fallDelaySec: number;
  /** Reported segment start precedes the voiced run by this much. Default 0.1. */
  prePadSec: number;
  /** Segments are force-split at this length. Default 30. */
  maxSpeechSec: number;
}

export const DEFAULT_VAD_OPTIONS: VadOptions = {
  speechThreshold: 0.5,
  smoothWindowSec: 0.05,
  riseDelaySec: 0.08,
  fallDelaySec: 0.2,
  prePadSec: 0.1,
  maxSpeechSec: 30,
};

export function isVadOptionKey(key: string): key is keyof VadOptions {
  return Object.hasOwn(DEFAULT_VAD_OPTIONS, key);
}

export const VAD_OPTION_KEYS: readonly (keyof VadOptions)[] =
  Object.keys(DEFAULT_VAD_OPTIONS).filter(isVadOptionKey);

export type VadEvent =
  { type: "speech_start"; time: number } | { type: "speech_end"; time: number; startTime: number };

export interface VadFrame {
  index: number;
  time: number;
  probability: number;
  smoothedProbability: number;
  /** In-segment state (includes hangover), not the instantaneous threshold. */
  isSpeech: boolean;
  events: VadEvent[];
}

type State = "silence" | "possible_speech" | "speech" | "possible_silence";

/** Hangover state machine over per-frame probabilities, config in seconds. */
export class Segmenter {
  private readonly frameSec: number;
  private readonly options: VadOptions;
  private readonly smoothFrames: number;
  private readonly riseDelayFrames: number;
  private readonly fallDelayFrames: number;

  private index = -1;
  private window: number[] = [];
  private windowSum = 0;
  private state: State = "silence";
  private voicedRunStart = -1;
  private silenceRunStart = -1;
  private segmentStartTime = -1;
  private lastEndTime = 0;

  constructor(options: VadOptions, frameSec: number) {
    this.options = options;
    this.frameSec = frameSec;
    const frames = (sec: number): number => Math.max(1, Math.round(sec / frameSec));
    this.smoothFrames = frames(options.smoothWindowSec);
    this.riseDelayFrames = frames(options.riseDelaySec);
    this.fallDelayFrames = frames(options.fallDelaySec);
  }

  reset(): void {
    this.index = -1;
    this.window = [];
    this.windowSum = 0;
    this.state = "silence";
    this.voicedRunStart = -1;
    this.silenceRunStart = -1;
    this.segmentStartTime = -1;
    this.lastEndTime = 0;
  }

  /**
   * Advance the timeline past frames that produced no probability (a failed
   * inference), so later frame times still match the audio position.
   */
  skip(frames: number): void {
    this.index += frames;
  }

  process(probability: number): VadFrame {
    this.index += 1;
    const time = this.index * this.frameSec;
    const smoothed = this.smooth(probability);
    const voiced = smoothed >= this.options.speechThreshold;
    const events: VadEvent[] = [];

    this.advanceState(voiced, events);
    this.splitOverlong(time, events);

    const isSpeech = this.state === "speech" || this.state === "possible_silence";
    return {
      index: this.index,
      time,
      probability,
      smoothedProbability: smoothed,
      isSpeech,
      events,
    };
  }

  private advanceState(voiced: boolean, events: VadEvent[]): void {
    switch (this.state) {
      case "silence":
        if (voiced) {
          this.state = "possible_speech";
          this.voicedRunStart = this.index;
        }
        break;
      case "possible_speech":
        if (!voiced) {
          this.state = "silence";
        } else if (this.index - this.voicedRunStart + 1 >= this.riseDelayFrames) {
          this.state = "speech";
          this.segmentStartTime = Math.max(
            0,
            this.lastEndTime,
            this.voicedRunStart * this.frameSec - this.options.prePadSec,
          );
          events.push({ type: "speech_start", time: this.segmentStartTime });
        }
        break;
      case "speech":
        if (!voiced) {
          this.state = "possible_silence";
          this.silenceRunStart = this.index;
        }
        break;
      case "possible_silence":
        if (voiced) {
          this.state = "speech";
        } else if (this.index - this.silenceRunStart + 1 >= this.fallDelayFrames) {
          this.state = "silence";
          const endTime = this.silenceRunStart * this.frameSec;
          events.push({ type: "speech_end", time: endTime, startTime: this.segmentStartTime });
          this.lastEndTime = endTime;
          this.segmentStartTime = -1;
        }
        break;
    }
  }

  private splitOverlong(time: number, events: VadEvent[]): void {
    // Overlong segments: split one still voiced; end one already trailing
    // into silence where that silence began, without opening a silent segment.
    if (
      (this.state === "speech" || this.state === "possible_silence") &&
      time - this.segmentStartTime >= this.options.maxSpeechSec
    ) {
      if (this.state === "speech") {
        events.push({ type: "speech_end", time, startTime: this.segmentStartTime });
        events.push({ type: "speech_start", time });
        this.segmentStartTime = time;
        this.lastEndTime = time;
      } else {
        const endTime = this.silenceRunStart * this.frameSec;
        events.push({ type: "speech_end", time: endTime, startTime: this.segmentStartTime });
        this.lastEndTime = endTime;
        this.segmentStartTime = -1;
        this.state = "silence";
      }
    }
  }

  /**
   * End any open segment as if the stream ended now. A confirmed segment
   * emits speech_end at the last frame boundary (or where its trailing
   * silence began); an unconfirmed voiced run is discarded. State returns
   * to silence, so subsequent frames start a fresh rise-delay run.
   */
  flush(): VadEvent[] {
    const events: VadEvent[] = [];
    if (this.state === "speech" || this.state === "possible_silence") {
      const endTime =
        this.state === "possible_silence"
          ? this.silenceRunStart * this.frameSec
          : (this.index + 1) * this.frameSec;
      events.push({ type: "speech_end", time: endTime, startTime: this.segmentStartTime });
      this.lastEndTime = endTime;
      this.segmentStartTime = -1;
    }
    this.state = "silence";
    this.voicedRunStart = -1;
    this.silenceRunStart = -1;
    return events;
  }

  private smooth(probability: number): number {
    if (this.smoothFrames <= 1) {
      return probability;
    }
    this.window.push(probability);
    this.windowSum += probability;
    if (this.window.length > this.smoothFrames) {
      const removed = this.window.shift();
      if (removed !== undefined) {
        this.windowSum -= removed;
      }
    }
    return this.windowSum / this.window.length;
  }
}
