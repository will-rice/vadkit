import { expect, test } from "vite-plus/test";

const PROVIDER_COUNT = 4;
const DEFAULT_TIMEOUT_MS = 15000;
const POLL_MS = 50;
const MIN_FRAMES = 5;
const SETTLE_MS = 500;

interface DemoSeam {
  frameCounts: Record<string, number>;
}

function demoSeam(): DemoSeam {
  const seam: unknown = Reflect.get(window, "demo");
  if (typeof seam !== "object" || seam === null || !("frameCounts" in seam)) {
    throw new Error("demo seam missing");
  }
  const { frameCounts } = seam;
  if (typeof frameCounts !== "object" || frameCounts === null) {
    throw new Error("demo seam has no frameCounts");
  }
  return { frameCounts: Object.fromEntries(Object.entries(frameCounts)) };
}

function waitFor(predicate: () => boolean, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const tick = (): void => {
      if (predicate()) {
        resolve();
      } else if (performance.now() - started > timeoutMs) {
        reject(new Error("timed out"));
      } else {
        setTimeout(tick, POLL_MS);
      }
    };
    tick();
  });
}

test("the demo runs every provider on one microphone and stops cleanly", async () => {
  document.body.innerHTML = `
    <p id="info"></p>
    <button id="toggle" disabled>Start microphone</button>
    <div id="panels"></div>`;
  await import("../../demo/main.ts"); // loads the models, enables the toggle
  const toggle = document.getElementById("toggle");
  if (!(toggle instanceof HTMLButtonElement)) {
    throw new Error("missing toggle button");
  }
  expect(toggle.disabled).toBe(false);
  expect(document.querySelectorAll(".provider")).toHaveLength(PROVIDER_COUNT);

  toggle.click();
  await waitFor(
    () =>
      Object.values(demoSeam().frameCounts).filter((n) => n >= MIN_FRAMES).length ===
      PROVIDER_COUNT,
  );

  toggle.click();
  await waitFor(() => toggle.textContent === "Start microphone");
  const counts = { ...demoSeam().frameCounts };
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  expect(demoSeam().frameCounts).toEqual(counts); // nothing arrives after stop
});
