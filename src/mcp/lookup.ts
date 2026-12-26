import { S2Error } from "../s2/client";
import type { S2Paper } from "../s2/types";
import {
  normalizeTitle,
  parseIdentifier,
  type ParsedId,
} from "../zotero/identifiers";
import type { ToolContext } from "./tools";

export const NOT_AN_S2_ID =
  "not a paper id Semantic Scholar accepts; use a DOI, arXiv id, CorpusId or S2 paperId";

/**
 * One `paperBatch` for all ids. S2 answers 400 for the whole batch when it
 * can't read one of them, so on a 400 the batch is retried once with only the
 * id forms S2 always parses, and the others come back in `rejected`. One bad
 * id must not fail the other 24.
 */
export async function batchLookup(
  ctx: ToolContext,
  parsed: ParsedId[],
  fields?: string,
): Promise<{ papers: Array<S2Paper | null>; rejected: Set<number> }> {
  const query = (indexes: number[]) =>
    ctx.s2.paperBatch(
      ctx.stats,
      indexes.map((i) => parsed[i].s2Query),
      fields,
    );
  const all = parsed.map((_, i) => i);
  try {
    return { papers: await query(all), rejected: new Set() };
  } catch (e) {
    if (!(e instanceof S2Error) || e.status !== 400) throw e;
    const safe = all.filter((i) => {
      const p = parsed[i];
      return Boolean(
        (p.doi && /^10\.\d+\/\S+$/.test(p.doi)) ||
        (p.arxiv && parseIdentifier(p.arxiv).arxiv === p.arxiv) ||
        p.s2Id ||
        (p.corpusId && /^\d+$/.test(p.corpusId)),
      );
    });
    // Nothing to set aside: the 400 is about something else
    if (safe.length === all.length) throw e;
    const found = safe.length ? await query(safe) : [];
    const papers: Array<S2Paper | null> = parsed.map(() => null);
    safe.forEach((i, j) => (papers[i] = found[j]));
    return { papers, rejected: new Set(all.filter((i) => !safe.includes(i))) };
  }
}

export interface ItemQuery {
  query: string | null;
  title?: string;
  year?: number;
}

function isSameWork(item: ItemQuery, paper: S2Paper): boolean {
  const title = normalizeTitle(item.title ?? "");
  if (!title || title !== normalizeTitle(paper.title ?? "")) return false;
  return !item.year || !paper.year || item.year === paper.year;
}

/** Preserve array positions, including items with no ID and rejected IDs. */
export async function lookupItems(
  ctx: ToolContext,
  items: ItemQuery[],
  fields: string,
  matchByTitle: boolean,
) {
  const indexed = items.flatMap(({ query }, index) =>
    query ? [{ index, parsed: parseIdentifier(query) }] : [],
  );
  const papers: Array<S2Paper | null> = items.map(() => null);
  const errors = new Map<number, string>();
  if (indexed.length) {
    const { papers: batch, rejected } = await batchLookup(
      ctx,
      indexed.map((entry) => entry.parsed),
      fields,
    );
    indexed.forEach(({ index }, j) => {
      if (rejected.has(j)) errors.set(index, NOT_AN_S2_ID);
      papers[index] = batch[j];
    });
  }
  if (!matchByTitle) return { papers, errors };

  // Leave time to save matches already found. Requests retain the shared
  // limiter, API key, stats and retry accounting of this tool call.
  const previous = ctx.stats.deadline;
  ctx.stats.deadline = Math.min(previous ?? Infinity, ctx.deadline - 1000);
  try {
    let stopped: string | undefined;
    for (const [index, item] of items.entries()) {
      if (papers[index] || !item.title) continue;
      if (Date.now() >= ctx.stats.deadline)
        stopped = "Title lookup timed out. Retry this item.";
      if (stopped) {
        errors.set(index, stopped);
        continue;
      }
      try {
        const match = await ctx.s2.matchTitle(ctx.stats, item.title, fields);
        if (match && isSameWork(item, match)) {
          papers[index] = match;
          errors.delete(index);
        }
      } catch (error) {
        if (!(error instanceof S2Error)) throw error;
        errors.set(index, error.message);
        // A bad title is local to its row. A shared outage or deadline isn't.
        if (error.status !== 400) stopped = error.message;
      }
    }
  } finally {
    ctx.stats.deadline = previous;
  }
  return { papers, errors };
}
