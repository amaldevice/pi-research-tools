import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetArxivThrottle } from "./providers/arxiv.js";
import { runProvider } from "./search.js";
import { academicSearchTool } from "./tools/academic-search.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  resetArxivThrottle();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("provider timeout cancellation (issue #28)", () => {
  it("aborts the active fetch when the deadline expires", async () => {
    vi.useFakeTimers();
    const seenSignals: AbortSignal[] = [];
    let active = 0;
    let maxActive = 0;

    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal as AbortSignal | undefined;
      if (signal) seenSignals.push(signal);
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise<void>((_, reject) => {
          if (signal?.aborted) {
            reject(new DOMException("aborted", "AbortError"));
            return;
          }
          signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        });
        throw new Error("unreachable");
      } finally {
        active -= 1;
      }
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = runProvider("semantic-scholar", "rag", 5);
    // Attach the rejection handler before advancing past the deadline, so the
    // timeout rejection is never unobserved while fake timers run.
    const assertion = expect(pending).rejects.toThrow("timeout after 6000ms");
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(maxActive).toBe(1);

    await vi.advanceTimersByTimeAsync(5999);
    await assertion;

    expect(seenSignals).toHaveLength(1);
    expect(seenSignals[0].aborted).toBe(true);
    expect(active).toBe(0);
  });

  it("serializes retry: second attempt starts only after the first settled (max 1 concurrent)", async () => {
    vi.useFakeTimers();
    let active = 0;
    let maxActive = 0;
    let attempts = 0;
    const settledBeforeRetry: boolean[] = [];

    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      attempts += 1;
      const attempt = attempts;
      active += 1;
      maxActive = Math.max(maxActive, active);
      // Record whether the previous attempt had settled when this one starts.
      if (attempt === 2) settledBeforeRetry.push(active === 1);
      const signal = init?.signal as AbortSignal | undefined;
      try {
        if (attempt === 1) {
          // Hang until aborted, then fail like a stalled provider.
          await new Promise<void>((_, reject) => {
            signal?.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          });
          throw new Error("unreachable");
        }
        return jsonResponse({ message: { items: [] } });
      } catch (error) {
        // First attempt surfaces as a fetch abort; let withBudget map it to timeout.
        throw error;
      } finally {
        active -= 1;
      }
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = runProvider("crossref", "rag", 5);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(1);

    // Deadline aborts attempt 1, then 1s backoff, then attempt 2.
    await vi.advanceTimersByTimeAsync(6000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(attempts).toBe(2);
    expect(maxActive).toBe(1);
    expect(settledBeforeRetry).toEqual([true]);
  });

  it("does not retry while the timed-out attempt is still unsettled", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    let active = 0;
    let maxActive = 0;

    // A transport that ignores abort must not be retried concurrently. The
    // caller still gets the timeout; the retry is abandoned if the transport
    // has not settled by the end of the backoff.
    const fetchMock = vi.fn((_input: string | URL | Request, _init?: RequestInit) => {
      attempts += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetchMock);

    let settled = false;
    let failure: unknown;
    const pending = runProvider("crossref", "rag", 5).catch((error) => {
      settled = true;
      failure = error;
    });

    await vi.advanceTimersByTimeAsync(6000);
    await vi.advanceTimersByTimeAsync(1000);

    expect(settled).toBe(true);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("timeout after 6000ms");
    expect(attempts).toBe(1);
    expect(maxActive).toBe(1);
    await pending;
  });

  it("propagates caller abort to the active fetch", async () => {
    vi.useFakeTimers();
    const seenSignals: AbortSignal[] = [];

    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal as AbortSignal | undefined;
      if (signal) seenSignals.push(signal);
      await new Promise<void>((_, reject) => {
        if (signal?.aborted) {
          reject(new DOMException("aborted", "AbortError"));
          return;
        }
        signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
      throw new Error("unreachable");
    });
    vi.stubGlobal("fetch", fetchMock);

    const caller = new AbortController();
    const pending = runProvider("semantic-scholar", "rag", 5, { signal: caller.signal });
    const assertion = expect(pending).rejects.toThrow("caller went away");
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    caller.abort(new Error("caller went away"));
    await assertion;

    expect(seenSignals).toHaveLength(1);
    expect(seenSignals[0].aborted).toBe(true);
  });

  it("starts no work when the caller already aborted", async () => {
    const caller = new AbortController();
    caller.abort(new Error("caller went away"));
    const fetchMock = vi.fn(async () => jsonResponse({ message: { items: [] } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(runProvider("crossref", "rag", 5, { signal: caller.signal })).rejects.toThrow(
      "caller went away"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards the tool execute signal to the active provider fetch", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const caller = new AbortController();
    const outcome = academicSearchTool
      .execute("call-1", { query: "rag", provider: "crossref" }, caller.signal)
      .then(
        () => undefined,
        (error) => error as Error
      );

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    caller.abort(new Error("caller went away"));
    await vi.advanceTimersByTimeAsync(1);

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("caller went away");
  });
});
