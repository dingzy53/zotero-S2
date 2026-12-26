import { assert } from "chai";
import { lookupItems } from "../src/mcp/lookup";
import { S2Client } from "../src/s2/client";
import { RateLimiter } from "../src/s2/rateLimiter";
import { newStats } from "../src/s2/types";
import { fixtureClient, response } from "./helpers";
import { ATTENTION } from "./fixtures";

function context(s2: S2Client, ms = 50_000) {
  const deadline = Date.now() + ms;
  return { s2, deadline, stats: newStats(deadline) };
}

describe("item lookup", function () {
  it("isolates a malformed DOI and keeps positional matches after retry", async function () {
    const s2 = new S2Client({
      apiKey: () => "fixture",
      limiter: new RateLimiter(0),
      transport: async (_method, _url, _headers, body) => {
        const ids = JSON.parse(body!).ids;
        return ids.length > 1 ? response(400, {}) : response(200, [ATTENTION]);
      },
    });
    const ctx = context(s2);
    const { papers, errors } = await lookupItems(
      ctx,
      [
        { query: null },
        { query: "DOI:dirty value" },
        { query: ATTENTION.paperId },
      ],
      "title",
      false,
    );
    assert.equal(ctx.stats.s2Calls, 2);
    assert.deepEqual(papers, [null, null, ATTENTION]);
    assert.isTrue(errors.has(1));
  });

  it("returns a good title match before a later failure and restores the deadline", async function () {
    let requests = 0;
    const s2 = new S2Client({
      apiKey: () => "fixture",
      limiter: new RateLimiter(0),
      transport: async () =>
        ++requests === 1
          ? response(200, { data: [ATTENTION] })
          : response(403, {}),
    });
    const ctx = context(s2);
    const { papers, errors } = await lookupItems(
      ctx,
      [
        { query: null, title: ATTENTION.title },
        { query: null, title: "second" },
        { query: null, title: "third" },
      ],
      "title",
      true,
    );
    assert.equal(requests, 2);
    assert.deepEqual(papers, [ATTENTION, null, null]);
    assert.equal(errors.size, 2);
    assert.equal(ctx.stats.deadline, ctx.deadline);
  });

  it("stops before the write deadline and rejects conflicting years", async function () {
    const requests: string[] = [];
    const s2 = fixtureClient([ATTENTION], requests);
    const items = [{ query: null, title: ATTENTION.title, year: 1700 }];
    const late = await lookupItems(context(s2, 100), items, "title", true);
    assert.isTrue(late.errors.has(0));
    assert.isEmpty(requests);
    const result = await lookupItems(context(s2), items, "title", true);
    assert.deepEqual(result.papers, [null]);
    assert.lengthOf(requests, 1);
  });
});
