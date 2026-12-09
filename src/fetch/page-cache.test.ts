import { describe, expect, it } from "vitest";
import { createPageCache } from "./page-cache.js";

function entry(url: string, chars: number) {
  return {
    title: `Title ${url}`,
    text: "x".repeat(chars),
    contentType: "text/plain",
    finalUrl: url,
  };
}

describe("page cache limits", () => {
  it("stores a page of exactly 500,000 chars and rejects one over the limit", () => {
    const cache = createPageCache();
    cache.put("https://a.example/ok", entry("https://a.example/ok", 500_000));
    cache.put("https://a.example/big", entry("https://a.example/big", 500_001));
    expect(cache.get("https://a.example/ok")?.text.length).toBe(500_000);
    expect(cache.get("https://a.example/big")).toBeUndefined();
  });

  it("evicts the least-recently-used entry past 2,000,000 total chars; a get refreshes recency", () => {
    const cache = createPageCache();
    for (const name of ["a", "b", "c", "d"]) {
      cache.put(`https://${name}.example/`, entry(`https://${name}.example/`, 500_000));
    }
    // Touch "a" so "b" becomes the oldest.
    expect(cache.get("https://a.example/")?.title).toBe("Title https://a.example/");
    cache.put("https://e.example/", entry("https://e.example/", 500_000));

    expect(cache.get("https://b.example/")).toBeUndefined();
    expect(cache.get("https://a.example/")).toBeDefined();
    expect(cache.get("https://e.example/")).toBeDefined();
  });

  it("counts an aliased entry (requested != final URL) once toward the total", () => {
    const cache = createPageCache();
    cache.put("https://a.example/requested", entry("https://a.example/final", 500_000));
    for (const name of ["b", "c", "d"]) {
      cache.put(`https://${name}.example/`, entry(`https://${name}.example/`, 500_000));
    }
    // 4 entries x 500k = 2,000,000 exactly: nothing evicted if the alias is counted once.
    expect(cache.get("https://a.example/requested")).toBeDefined();
    expect(cache.get("https://a.example/final")).toBeDefined();
    expect(cache.get("https://d.example/")).toBeDefined();
  });

  it("replacing an entry for the same final URL frees the old size", () => {
    const cache = createPageCache();
    cache.put("https://a.example/old", entry("https://a.example/final", 400_000));
    cache.put("https://a.example/new", entry("https://a.example/final", 400_000));
    for (const name of ["b", "c", "d"]) {
      cache.put(`https://${name}.example/`, entry(`https://${name}.example/`, 500_000));
    }
    // 400k + 3x500k = 1.9M < 2M: the replacement and all others survive.
    expect(cache.get("https://a.example/final")?.text.length).toBe(400_000);
    expect(cache.get("https://b.example/")).toBeDefined();
    expect(cache.get("https://d.example/")).toBeDefined();
  });

  it("expires entries on access after the 10-minute lifetime", () => {
    let now = 0;
    const cache = createPageCache({ now: () => now });
    cache.put("https://a.example/", entry("https://a.example/", 10));
    now += 10 * 60_000 - 1;
    expect(cache.get("https://a.example/")).toBeDefined();
    now += 2;
    expect(cache.get("https://a.example/")).toBeUndefined();
  });

  it("purges expired entries on insert so fresh entries are not evicted by dead weight", () => {
    let now = 0;
    const cache = createPageCache({ now: () => now });
    for (const name of ["a", "b", "c", "d"]) {
      cache.put(`https://${name}.example/`, entry(`https://${name}.example/`, 500_000));
    }
    now += 11 * 60_000;
    for (const name of ["e", "f", "g", "h"]) {
      cache.put(`https://${name}.example/`, entry(`https://${name}.example/`, 500_000));
    }
    for (const name of ["e", "f", "g", "h"]) {
      expect(cache.get(`https://${name}.example/`)).toBeDefined();
    }
    expect(cache.get("https://a.example/")).toBeUndefined();
  });

  it("canonicalizes keys: trailing-slash, case, port and fragment variants hit (F13)", () => {
    const cache = createPageCache();
    cache.put("https://a.example/page/", entry("https://a.example/page/", 10));
    expect(cache.get("https://a.example/page")?.text.length).toBe(10);
    expect(cache.get("HTTPS://A.EXAMPLE:443/page/#frag")?.text.length).toBe(10);
  });
});
