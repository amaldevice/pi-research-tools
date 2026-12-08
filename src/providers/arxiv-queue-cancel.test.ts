import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arxivSearch, resetArxivThrottle } from "./arxiv.js";

const FEED =
  '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>';

beforeEach(() => {
  resetArxivThrottle();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("arxiv cancelled queue entries (#34)", () => {
  it("cancelled-queued caller never fetches; others run in reservation order spaced >=3s", async () => {
    vi.useFakeTimers();
    const fetchTimes: number[] = [];
    const fetchedQueries: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      fetchTimes.push(Date.now());
      fetchedQueries.push(new URL(url).searchParams.get("search_query") ?? url);
      return new Response(FEED);
    });
    vi.stubGlobal("fetch", fetchMock);

    const a = arxivSearch("A-first", {});
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Three callers queue ~1s after the first; B will be cancelled while queued.
    await vi.advanceTimersByTimeAsync(999);
    const canceller = new AbortController();
    const b = arxivSearch("B-cancelled", { signal: canceller.signal });
    const c = arxivSearch("C-second", {});
    const d = arxivSearch("D-third", {});
    // Attach the rejection handler before aborting so it is never unobserved.
    const bSettled = expect(b).rejects.toThrow("caller went away");
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(500);
    canceller.abort(new Error("caller went away"));
    await bSettled;
    expect(fetchedQueries).not.toContain("all:B-cancelled");

    // Advance beyond B's abandoned turn. C moves up to the next valid slot
    // (t=3000), and D follows at t=6000; B never fetches.
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetchedQueries).not.toContain("all:B-cancelled");

    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(3000);
    await Promise.all([a, c, d]);

    expect(fetchedQueries).toEqual(["all:A-first", "all:C-second", "all:D-third"]);
    expect(fetchTimes).toHaveLength(3);
    const start = fetchTimes[0];
    expect(fetchTimes).toEqual([start, start + 3000, start + 6000]);
    expect(fetchTimes[1] - fetchTimes[0]).toBeGreaterThanOrEqual(3000);
    expect(fetchTimes[2] - fetchTimes[1]).toBeGreaterThanOrEqual(3000);
  });

  it("pre-aborted caller starts no fetch", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response(FEED));
    vi.stubGlobal("fetch", fetchMock);

    const caller = new AbortController();
    caller.abort(new Error("caller went away"));
    await expect(arxivSearch("never", { signal: caller.signal })).rejects.toThrow(
      "caller went away",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("pre-aborted caller does not consume the next caller's slot", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response(FEED));
    vi.stubGlobal("fetch", fetchMock);

    const caller = new AbortController();
    caller.abort(new Error("caller went away"));
    await expect(arxivSearch("never", { signal: caller.signal })).rejects.toThrow(
      "caller went away",
    );

    const next = arxivSearch("next", {});
    await vi.advanceTimersByTimeAsync(1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    await next;
  });

  it("does not let a later caller bypass an earlier waiter when a middle caller cancels", async () => {
    vi.useFakeTimers();
    const fetchTimes: number[] = [];
    const fetchedQueries: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      fetchTimes.push(Date.now());
      fetchedQueries.push(new URL(String(input)).searchParams.get("search_query") ?? "");
      return new Response(FEED);
    });
    vi.stubGlobal("fetch", fetchMock);

    // P takes the immediate slot. A then waits for the next one, with B and C
    // queued behind it.
    const p = arxivSearch("P-first", {});
    await vi.advanceTimersByTimeAsync(1);
    const start = fetchTimes[0];
    await vi.advanceTimersByTimeAsync(999);

    const a = arxivSearch("A-second", {});
    const canceller = new AbortController();
    const b = arxivSearch("B-cancelled", { signal: canceller.signal });
    const c = arxivSearch("C-third", {});
    const bSettled = expect(b).rejects.toThrow("caller went away");
    await vi.advanceTimersByTimeAsync(1);

    canceller.abort(new Error("caller went away"));
    await bSettled;

    // A keeps its t=3000 slot. C must wait for A, then take t=6000.
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchedQueries).toEqual(["all:P-first", "all:A-second"]);

    await vi.advanceTimersByTimeAsync(3000);
    await Promise.all([p, a, c]);

    expect(fetchedQueries).toEqual(["all:P-first", "all:A-second", "all:C-third"]);
    expect(fetchTimes).toEqual([start, start + 3000, start + 6000]);
  });
});
