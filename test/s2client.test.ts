import { assert } from "chai";
import {
  MAX_RETRIES,
  S2Client,
  S2Error,
  Transport,
  backoffDelay,
} from "../src/s2/client";
import { RateLimiter, Semaphore } from "../src/s2/rateLimiter";
import { newStats } from "../src/s2/types";
import { fakeClock, response } from "./helpers";

/** Records pauses so tests can tell a shared cooldown from a private backoff. */
class SpyLimiter extends RateLimiter {
  pauses: number[] = [];
  pause(ms: number) {
    this.pauses.push(ms);
    super.pause(ms);
  }
}

function client(replies: Array<() => ReturnType<Transport>>, apiKey = "k") {
  const clock = fakeClock();
  const seen: Array<{
    url: string;
    headers: Record<string, string>;
    timeoutMs?: number;
  }> = [];
  let i = 0;
  const transport: Transport = (_m, url, headers, _body, timeoutMs) => {
    seen.push({ url, headers, timeoutMs });
    const next = replies[Math.min(i++, replies.length - 1)];
    return next();
  };
  const limiter = new SpyLimiter(1050, clock.now, clock.sleep);
  const s2 = new S2Client({
    apiKey: () => apiKey,
    transport,
    limiter,
    sleep: clock.sleep,
    random: () => 0,
    now: clock.now,
  });
  return { s2, clock, seen, limiter };
}

describe("RateLimiter", function () {
  it("spaces request starts at least 1050 ms apart", async function () {
    const clock = fakeClock();
    const limiter = new RateLimiter(1050, clock.now, clock.sleep);
    const starts: number[] = [];
    await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        limiter.schedule(async () => {
          starts.push(clock.now());
        }),
      ),
    );
    assert.lengthOf(starts, 5);
    for (let i = 1; i < starts.length; i++) {
      assert.isAtLeast(starts[i] - starts[i - 1], 1050);
    }
  });

  it("keeps going after a task throws", async function () {
    const clock = fakeClock();
    const limiter = new RateLimiter(1050, clock.now, clock.sleep);
    const failed = limiter.schedule(async () => {
      throw new Error("boom");
    });
    const ok = limiter.schedule(async () => "ok");
    await failed.catch(() => {});
    assert.equal(await ok, "ok");
  });

  it("holds the next task for a pause", async function () {
    const clock = fakeClock();
    const limiter = new RateLimiter(1050, clock.now, clock.sleep);
    const starts: number[] = [];
    await limiter.schedule(async () => {
      starts.push(clock.now());
      limiter.pause(5000);
    });
    await limiter.schedule(async () => {
      starts.push(clock.now());
    });
    assert.isAtLeast(starts[1] - starts[0], 5000);
  });

  it("holds a task already waiting for its slot (real timers)", async function () {
    const limiter = new RateLimiter(20);
    const starts: number[] = [];
    await Promise.all([
      limiter.schedule(async () => {
        starts.push(Date.now());
        await new Promise((r) => setTimeout(r, 5));
        // Arrives while the second task sleeps toward its 20 ms slot
        limiter.pause(150);
      }),
      limiter.schedule(async () => {
        starts.push(Date.now());
      }),
    ]);
    // 5 ms of timer slack
    assert.isAtLeast(starts[1] - starts[0], 150);
  });
});

describe("Semaphore", function () {
  it("hands a freed slot to the waiter, not a newcomer", async function () {
    const sem = new Semaphore(1);
    let running = 0;
    let peak = 0;
    const track = async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
    };
    let releaseA!: () => void;
    const a = sem.run(() => new Promise<void>((r) => (releaseA = r)));
    const b = sem.run(track);
    releaseA();
    // Runs after A's release but before B resumes: the gap a newcomer used
    let c!: Promise<void>;
    await Promise.resolve().then(() => (c = sem.run(track)));
    await Promise.all([a, b, c]);
    assert.equal(peak, 1);
  });
});

describe("backoffDelay", function () {
  it("doubles from 1 s and caps at 60 s", function () {
    const zero = () => 0;
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5, 6, 7].map((n) => backoffDelay(n, null, zero)),
      [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000],
    );
  });

  it("adds at most 500 ms of jitter", function () {
    assert.equal(
      backoffDelay(0, null, () => 0.999),
      1000 + 0.999 * 500,
    );
  });

  it("resolves HTTP dates against the supplied clock and caps jitter", async function () {
    const { s2, limiter } = client([
      async () =>
        response(429, {}, { "Retry-After": new Date(1_007_000).toUTCString() }),
      async () => response(200, {}),
    ]);
    await s2.searchPapers(newStats(), { query: "x" });
    assert.deepEqual(limiter.pauses, [7000]);
    assert.equal(
      backoffDelay(7, "  ", () => 0.999),
      60_000,
    );
  });

  it("honors a larger Retry-After", function () {
    assert.equal(
      backoffDelay(0, "5", () => 0),
      5000,
    );
    assert.equal(
      backoffDelay(3, "1", () => 0),
      8000,
    );
  });

  it("caps Retry-After at 60 s", function () {
    assert.equal(
      backoffDelay(0, "3600", () => 0),
      60_000,
    );
  });
});

describe("S2Client", function () {
  it("tests an edited key without changing the saved key or bypassing the limiter", async function () {
    const { s2, clock, seen } = client(
      [async () => response(200, { data: [] })],
      "saved",
    );
    await s2.testKey(newStats(clock.now() + 10_000), " edited ");
    assert.equal(seen[0].headers["x-api-key"], "edited");
    assert.equal(seen[0].timeoutMs, 10_000);
    assert.instanceOf(
      await s2.testKey(newStats(), " ").catch((e) => e),
      S2Error,
    );
    await s2.searchPapers(newStats(), { query: "x" });
    assert.lengthOf(seen, 2);
    assert.equal(seen[1].headers["x-api-key"], "saved");
    assert.isAtLeast(clock.now(), 1050);
  });

  it("sends the API key header", async function () {
    const { s2, seen } = client([async () => response(200, { data: [] })]);
    await s2.searchPapers(newStats(), { query: "x" });
    assert.equal(seen[0].headers["x-api-key"], "k");
  });

  it("refuses to call without an API key", async function () {
    const { s2, seen } = client([async () => response(200, {})], "  ");
    const err = await s2
      .searchPapers(newStats(), { query: "x" })
      .catch((e) => e);
    assert.instanceOf(err, S2Error);
    assert.match(err.message, /No Semantic Scholar API key/);
    assert.lengthOf(seen, 0);
  });

  it("retries 429 and 503 with backoff, honoring Retry-After", async function () {
    const { s2, clock, limiter } = client([
      async () =>
        response(429, { message: "Too Many Requests" }, { "Retry-After": "3" }),
      async () => response(503, {}),
      async () => response(200, { data: ["ok"] }),
    ]);
    const stats = newStats();
    const body = await s2.searchPapers(stats, { query: "x" });
    assert.deepEqual(body, { data: ["ok"] });
    assert.equal(stats.s2Calls, 3);
    assert.equal(stats.retries, 2);
    // Backoff sleeps (3000 from Retry-After, then 2000) interleave with limiter waits
    assert.include(clock.sleeps, 3000);
    assert.include(clock.sleeps, 2000);
    // Only the 429 holds back every other caller
    assert.deepEqual(limiter.pauses, [3000]);
  });

  it("retries malformed HTTP successes once without mistaking them for an empty search", async function () {
    const { s2, seen } = client([
      async () => response(200, null),
      async () => response(200, { data: [] }),
    ]);
    const stats = newStats();
    assert.deepEqual(await s2.searchPapers(stats, { query: "x" }), {
      data: [],
    });
    assert.lengthOf(seen, 2);
    assert.equal(stats.retries, 1);
    const broken = client([async () => response(200, "not JSON")]);
    const error = await broken.s2.matchTitle(newStats(), "x").catch((e) => e);
    assert.instanceOf(error, S2Error);
    assert.include(error.message, "non-JSON");
    assert.lengthOf(broken.seen, 2);
  });

  it("rejects a truncated batch before rows can be matched to the wrong IDs", async function () {
    const { s2 } = client([async () => response(200, [null])]);
    const error = await s2.paperBatch(newStats(), ["A", "B"]).catch((e) => e);
    assert.instanceOf(error, S2Error);
    assert.include(error.message, "incomplete paper batch");
  });

  it("retries network errors (status 0 / thrown)", async function () {
    const { s2 } = client([
      async () => {
        throw new Error("offline");
      },
      async () => response(0, null),
      async () => response(200, { ok: true }),
    ]);
    const stats = newStats();
    assert.deepEqual(await s2.searchPapers(stats, { query: "x" }), {
      ok: true,
    });
    assert.equal(stats.retries, 2);
  });

  it(`gives up after ${MAX_RETRIES} retries`, async function () {
    const { s2, clock } = client([
      async () => response(503, { message: "busy" }),
    ]);
    const stats = newStats();
    const err = await s2.searchPapers(stats, { query: "x" }).catch((e) => e);
    assert.instanceOf(err, S2Error);
    assert.equal(err.status, 503);
    assert.equal(err.attempts, MAX_RETRIES + 1);
    assert.equal(stats.s2Calls, MAX_RETRIES + 1);
    for (const d of [1000, 2000, 4000, 8000, 16000, 32000]) {
      assert.include(clock.sleeps, d);
    }
  });

  it("fails fast when Retry-After exceeds the 60 s cap", async function () {
    const { s2, clock, limiter } = client([
      async () => response(429, {}, { "Retry-After": "3600" }),
      async () => response(200, { data: [] }),
    ]);
    const stats = newStats();
    const err = await s2.searchPapers(stats, { query: "x" }).catch((e) => e);
    assert.instanceOf(err, S2Error);
    assert.equal(err.status, 429);
    assert.match(err.message, /asked to wait 3600 s/);
    assert.equal(stats.s2Calls, 1);
    assert.notInclude(clock.sleeps, 3_600_000);
    assert.deepEqual(limiter.pauses, [], "other callers are not held back");
  });

  it("stops retrying a 429 storm before the call's deadline", async function () {
    const { s2, clock, seen, limiter } = client([
      async () => response(429, { message: "Too Many Requests" }),
    ]);
    const start = clock.now();
    const stats = newStats(start + 50_000);
    const err = await s2.searchPapers(stats, { query: "x" }).catch((e) => e);
    assert.instanceOf(err, S2Error);
    assert.equal(err.status, 429);
    assert.match(err.message, /rate-limiting.*call again/);
    assert.isAtMost(clock.now() - start, 50_000);
    // 1+2+4+8+16 s of backoff fit; the 32 s one would not
    assert.equal(err.attempts, 6);
    assert.equal(stats.retries, 5);
    assert.notInclude(clock.sleeps, 32_000);
    // Other callers are still held back for the backoff we didn't sit out
    assert.deepEqual(limiter.pauses, [1000, 2000, 4000, 8000, 16_000, 32_000]);
    assert.lengthOf(seen, 6);
  });

  it("gives a request only the time that is left", async function () {
    const { s2, clock, seen } = client([
      async () => response(503, {}),
      async () => response(200, { data: [] }),
    ]);
    const stats = newStats(clock.now() + 10_000);
    await s2.searchPapers(stats, { query: "x" });
    assert.equal(seen[0].timeoutMs, 10_000);
    assert.isBelow(seen[1].timeoutMs!, 10_000);
    // No deadline: the transport keeps its own default
    await s2.searchPapers(newStats(), { query: "x" });
    assert.isUndefined(seen[2].timeoutMs);
  });

  it("makes no request once the deadline has passed in the queue", async function () {
    const { s2, clock, seen } = client([
      async () => response(200, { data: [] }),
    ]);
    const stats = newStats(clock.now() + 500);
    const err = await s2.searchPapers(stats, { query: "x" }).catch((e) => e);
    assert.instanceOf(err, S2Error);
    assert.match(err.message, /queued.*call again/);
    assert.lengthOf(seen, 0);
    assert.equal(stats.s2Calls, 0);
  });

  it("fails promptly when a rate-limit pause exceeds the deadline", async function () {
    const { s2, clock, seen, limiter } = client([
      async () => response(200, { data: [] }),
    ]);
    limiter.pause(60_000);
    const start = clock.now();
    const stats = newStats(start + 50_000);
    const err = await s2.searchPapers(stats, { query: "x" }).catch((e) => e);
    assert.instanceOf(err, S2Error);
    assert.match(err.message, /queued.*call again/);
    assert.deepEqual(clock.sleeps, []);
    assert.lengthOf(seen, 0);
    assert.equal(stats.s2Calls, 0);
    // An unmade call must not delay later callers after the pause ends
    clock.sleeps.length = 0;
    await s2.searchPapers(newStats(), { query: "y" });
    assert.deepEqual(clock.sleeps, [60_000]);
  });

  it("keeps the last status and skips sleeping when <1 s remains after backoff", async function () {
    const { s2, clock, seen } = client([
      async () => response(429, { message: "Too Many Requests" }),
    ]);
    const start = clock.now();
    const stats = newStats(start + 1500);
    const err = await s2.searchPapers(stats, { query: "x" }).catch((e) => e);
    assert.instanceOf(err, S2Error);
    assert.equal(err.status, 429);
    assert.equal(err.attempts, 1);
    assert.equal(stats.retries, 0);
    assert.match(err.message, /rate-limiting/);
    assert.deepEqual(clock.sleeps, []);
    assert.lengthOf(seen, 1);
  });

  it("does not retry 4xx and explains auth failures", async function () {
    const { s2 } = client([
      async () => response(403, { message: "Forbidden" }),
    ]);
    const stats = newStats();
    const err = await s2.searchPapers(stats, { query: "x" }).catch((e) => e);
    assert.equal(err.attempts, 1);
    assert.equal(stats.s2Calls, 1);
    assert.match(err.message, /Forbidden.*Check the API key/);
  });

  it("keeps request spacing across retries (real timers, scaled down)", async function () {
    // Limiter at 100 ms; backoff sleeps scaled 1/20 so 1000 ms → 50 ms
    const starts: number[] = [];
    let n = 0;
    const s2 = new S2Client({
      apiKey: () => "k",
      transport: async () => {
        starts.push(Date.now());
        return n++ < 3 ? response(429, {}) : response(200, {});
      },
      limiter: new RateLimiter(100),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms / 20)),
      random: () => 0,
    });
    await Promise.all(
      ["a", "b", "c"].map((q) => s2.searchPapers(newStats(), { query: q })),
    );
    assert.isAtLeast(starts.length, 6);
    for (let i = 1; i < starts.length; i++) {
      // 5 ms of timer slack
      assert.isAtLeast(starts[i] - starts[i - 1], 95);
    }
  });

  it("treats a title-match 404 as no match, but not other errors", async function () {
    const { s2 } = client([
      async () => response(404, { error: "Title match not found" }),
    ]);
    assert.isNull(await s2.matchTitle(newStats(), "nothing like this"));
    const { s2: denied } = client([
      async () => response(403, { message: "Forbidden" }),
    ]);
    const err = await denied.matchTitle(newStats(), "x").catch((e) => e);
    assert.instanceOf(err, S2Error);
    assert.equal(err.status, 403);
  });

  it("distinguishes numeric authors from URL and DOI paper identifiers", async function () {
    const { s2, seen } = client([async () => response(200, {})]);
    const invalid = await s2
      .authorPapers(newStats(), "author/name", {})
      .catch((e) => e);
    assert.instanceOf(invalid, S2Error);
    assert.lengthOf(seen, 0);
    await s2.authorPapers(newStats(), " 1234 ", {});
    await s2.paperRelations(
      newStats(),
      "references",
      "URL:https://example.org/a/b?q=1",
      {},
    );
    await s2.recommendForPaper(newStats(), "DOI:10.1000/foo", {});
    assert.include(seen[0].url, "/author/1234/papers");
    assert.include(
      seen[1].url,
      "/paper/URL:https%3A%2F%2Fexample.org%2Fa%2Fb%3Fq%3D1/references",
    );
    assert.include(seen[2].url, "/forpaper/DOI:10.1000/foo");
  });

  it("builds the batch request and flag-style query params", async function () {
    const { s2, seen } = client([async () => response(200, [null])]);
    await s2.paperBatch(newStats(), ["DOI:10.1/x"]);
    assert.match(seen[0].url, /\/paper\/batch\?fields=/);
    const { s2: s2b, seen: seenB } = client([async () => response(200, {})]);
    await s2b.searchPapers(newStats(), {
      query: "q",
      openAccessPdf: "",
      year: undefined,
    });
    assert.match(seenB[0].url, /openAccessPdf=(&|$)/);
    assert.notMatch(seenB[0].url, /year=/);
  });
});
