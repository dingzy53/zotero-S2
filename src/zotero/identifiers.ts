import { decodeEntities } from "../utils/text";
import { S2Paper } from "../s2/types";

/** Identifiers we can match against a Zotero library. */
export interface PaperIds {
  doi?: string;
  arxiv?: string;
  s2Id?: string;
  corpusId?: string;
  title?: string;
  year?: number;
}

export interface ParsedId extends PaperIds {
  /** Form accepted by the S2 Graph API, e.g. `DOI:10.1/x`, `ARXIV:2101.00001`. */
  s2Query: string;
}

const DOI_RE = /\b(10\.\d{4,9}\/\S+)/;
const ARXIV_NEW_RE = /^(\d{4}\.\d{4,5})(v\d+)?$/;
const ARXIV_OLD_RE = /^([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?$/i;
const S2_SHA_RE = /^[0-9a-f]{40}$/i;
export const S2_PREFIXES: Record<string, string> = {
  pmid: "PMID",
  pmcid: "PMCID",
  mag: "MAG",
  acl: "ACL",
  url: "URL",
};

const DOI_URL = /^(?:https?:\/\/)?(?:dx\.)?doi\.org\//i;

export function normalizeDOI(doi: string): string {
  let value = doi.trim().replace(/^doi:\s*/i, "");
  const fromURL = DOI_URL.test(value);
  if (fromURL) value = value.replace(DOI_URL, "").split(/[?#]/, 1)[0];
  if (fromURL || /^10\.\d+%2f/i.test(value)) {
    try {
      value = decodeURIComponent(value);
    } catch {
      // Some suffixes contain a literal percent sign. Keep those intact.
      value = value.replace(/%2f/gi, "/");
    }
  }
  let excess = 0;
  for (const c of value) {
    if (c === ")") excess++;
    if (c === "(") excess--;
  }
  let end = value.length;
  while (end) {
    const c = value[end - 1];
    if (c === ")" && excess > 0) excess--;
    else if (!".,;".includes(c)) break;
    end--;
  }
  return value.slice(0, end).toLowerCase();
}

export function normalizeArxiv(id: string): string {
  return id
    .trim()
    .replace(/^arxiv:\s*/i, "")
    .replace(/\s*\[[^\]]*\]$/, "")
    .trim()
    .replace(/v\d+$/i, "")
    .toLowerCase();
}

export function arxivFromURL(input: string): string | undefined {
  const match =
    /^(?:https?:\/\/)?(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html|e-print)\/([^\s?#]+)/i.exec(
      input,
    );
  if (!match) return;
  const id = normalizeArxiv(match[1].replace(/\/$/, "").replace(/\.pdf$/i, ""));
  return ARXIV_NEW_RE.test(id) || ARXIV_OLD_RE.test(id) ? id : undefined;
}

export function normalizeTitle(title: string): string {
  return decodeEntities(title)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Accepts S2 ids, `DOI:`/`ARXIV:`/`CorpusId:` prefixes, bare DOIs/arXiv ids, and doi.org / arxiv.org URLs (with or without `URL:`). */
export function parseIdentifier(raw: string): ParsedId {
  const input = raw.trim();
  const prefixed = /^([A-Za-z]+):(.+)$/.exec(input);
  if (prefixed && !/^https?$/i.test(prefixed[1])) {
    const [, prefix, rest] = prefixed;
    switch (prefix.toLowerCase()) {
      case "doi": {
        const doi = normalizeDOI(rest);
        return { doi, s2Query: `DOI:${doi}` };
      }
      case "arxiv": {
        const arxiv = normalizeArxiv(rest);
        return { arxiv, s2Query: `ARXIV:${arxiv}` };
      }
      case "corpusid":
        return { corpusId: rest.trim(), s2Query: `CorpusId:${rest.trim()}` };
      case "url": {
        // S2 rejects `URL:https://doi.org/…` (400), so read the URL ourselves first
        const inner = parseIdentifier(
          rest.trim().replace(/^(?:url:\s*)+/i, ""),
        );
        return inner.doi || inner.arxiv
          ? inner
          : { s2Query: `URL:${rest.trim()}` };
      }
      default: {
        // Only S2 can resolve these; send its documented prefix spelling
        const s2Prefix = S2_PREFIXES[prefix.toLowerCase()];
        return { s2Query: s2Prefix ? `${s2Prefix}:${rest.trim()}` : input };
      }
    }
  }
  const fromURL = arxivFromURL(input);
  if (fromURL) return { arxiv: fromURL, s2Query: `ARXIV:${fromURL}` };
  if (DOI_URL.test(input) || /^10\.\d{4,9}%2f/i.test(input)) {
    const doi = normalizeDOI(input);
    if (DOI_RE.test(doi)) return { doi, s2Query: `DOI:${doi}` };
  }
  if (/^https?:\/\//i.test(input)) {
    return { s2Query: `URL:${input}` };
  }
  const doiMatch = DOI_RE.exec(input);
  if (doiMatch) {
    const doi = normalizeDOI(doiMatch[1]);
    return { doi, s2Query: `DOI:${doi}` };
  }
  const arxiv = normalizeArxiv(input);
  if (ARXIV_NEW_RE.test(arxiv) || ARXIV_OLD_RE.test(arxiv)) {
    return { arxiv, s2Query: `ARXIV:${arxiv}` };
  }
  if (S2_SHA_RE.test(input)) {
    return { s2Id: input.toLowerCase(), s2Query: input.toLowerCase() };
  }
  return { s2Query: input };
}

export function idsFromPaper(paper: S2Paper): PaperIds {
  const ext = paper.externalIds ?? {};
  const ids: PaperIds = {};
  if (ext.DOI?.trim()) ids.doi = normalizeDOI(ext.DOI);
  if (ext.ArXiv?.trim()) ids.arxiv = normalizeArxiv(ext.ArXiv);
  if (paper.paperId) ids.s2Id = paper.paperId.toLowerCase();
  const corpus = paper.corpusId ?? ext.CorpusId;
  if (corpus != null) ids.corpusId = String(corpus);
  if (paper.title) ids.title = paper.title;
  if (paper.year != null) ids.year = paper.year;
  return ids;
}

/** Keep supplied identifiers for translator lookup, storage and later retries. */
export function withInputIds(paper: S2Paper, input: PaperIds): S2Paper {
  const externalIds = { ...paper.externalIds };
  if (input.doi && !externalIds.DOI?.trim()) externalIds.DOI = input.doi;
  if (input.arxiv && !externalIds.ArXiv?.trim())
    externalIds.ArXiv = input.arxiv;
  if (input.corpusId && externalIds.CorpusId == null)
    externalIds.CorpusId = input.corpusId;
  return { ...paper, externalIds };
}

/** Reads `Key: value` lines from a Zotero Extra field. */
export function extraLines(extra: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of extra.split(/\r?\n/)) {
    const m = /^\s*([^:]+?)\s*:\s*(.+?)\s*$/.exec(line);
    if (m) map.set(m[1].toLowerCase(), m[2]);
  }
  return map;
}

export const EXTRA_S2_ID = "S2 Paper ID";
export const EXTRA_CORPUS_ID = "CorpusID";
