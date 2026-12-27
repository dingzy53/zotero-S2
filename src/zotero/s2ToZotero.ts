import { decodeEntities } from "../utils/text";
import { S2Paper } from "../s2/types";
import { EXTRA_CORPUS_ID, EXTRA_S2_ID, extraLines } from "./identifiers";

export interface MappedCreator {
  firstName: string;
  lastName: string;
  creatorType: "author";
}

export interface MappedItem {
  itemType: string;
  /** Zotero field name → value. Fields invalid for the type are dropped at save time. */
  fields: Record<string, string>;
  creators: MappedCreator[];
  /** `Key: value` lines to merge into Extra. */
  extra: string[];
}

const PARTICLES = new Set([
  "van",
  "von",
  "der",
  "den",
  "de",
  "del",
  "della",
  "di",
  "da",
  "dos",
  "du",
  "la",
  "le",
  "st.",
  "ter",
  "ten",
  "bin",
  "al",
]);
const SUFFIXES = new Set(["jr", "jr.", "sr", "sr.", "ii", "iii", "iv"]);

export function splitName(name: string): MappedCreator {
  const clean = name.replace(/\s+/g, " ").trim();
  if (clean.includes(",")) {
    const [last, first] = clean.split(",", 2);
    return {
      firstName: first.trim(),
      lastName: last.trim(),
      creatorType: "author",
    };
  }
  const parts = clean.split(" ");
  if (parts.length === 1) {
    return { firstName: "", lastName: clean, creatorType: "author" };
  }
  let end = parts.length;
  let suffix = "";
  if (end > 2 && SUFFIXES.has(parts[end - 1].toLowerCase())) {
    suffix = " " + parts[end - 1];
    end--;
  }
  let start = end - 1;
  while (start > 1 && PARTICLES.has(parts[start - 1].toLowerCase())) start--;
  return {
    firstName: parts.slice(0, start).join(" "),
    lastName: parts.slice(start, end).join(" ") + suffix,
    creatorType: "author",
  };
}

function isArxivOnly(p: S2Paper): boolean {
  if (!p.externalIds?.ArXiv) return false;
  const venue = p.venue || p.publicationVenue?.name || "";
  return !venue.trim() || /arxiv/i.test(venue);
}

/**
 * IEEE gives conference papers a DOI with the conference's record number
 * after its acronym (`10.1109/CVPR52688.2022.01234`); journal DOIs have the
 * acronym alone (`10.1109/TPWRS.2020.2971234`).
 */
const IEEE_CONFERENCE_DOI = /^10\.1109\/[a-z][a-z-]*\d{4,6}\.(?:19|20)\d\d\./i;

/**
 * Venue words that mean a conference. "Proceedings" is left out on purpose:
 * "Proceedings of the IEEE", PNAS and many others are journals.
 */
const CONFERENCE_VENUE =
  /\b(conference|symposium|workshop|congress|colloquium|meeting)\b/i;

export interface ItemTypeChoice {
  itemType: string;
  /**
   * False when nothing pointed to a type and `journalArticle` is only the
   * fallback. An existing item's type is never changed on that basis.
   */
  certain: boolean;
}

export function classifyItemType(p: S2Paper): ItemTypeChoice {
  const types = p.publicationTypes ?? [];
  const venueType = p.publicationVenue?.type?.toLowerCase();
  const sure = (itemType: string) => ({ itemType, certain: true });
  if (types.includes("Book")) return sure("book");
  if (types.includes("BookSection")) return sure("bookSection");
  if (types.includes("Dataset")) return sure("dataset");
  if (isArxivOnly(p)) return sure("preprint");
  if (types.includes("Conference") || venueType === "conference") {
    return sure("conferencePaper");
  }
  // S2 files many IEEE proceedings papers as journal articles, or leaves the
  // type empty. This DOI shape is specific enough to overrule that
  if (IEEE_CONFERENCE_DOI.test(p.externalIds?.DOI ?? "")) {
    return sure("conferencePaper");
  }
  if (types.includes("JournalArticle") || venueType === "journal") {
    return sure("journalArticle");
  }
  // S2 says nothing about the type: go by the venue's name
  const venue = [p.venue, p.publicationVenue?.name, p.journal?.name]
    .filter(Boolean)
    .join(" ");
  if (CONFERENCE_VENUE.test(venue)) return sure("conferencePaper");
  return { itemType: "journalArticle", certain: false };
}

export function chooseItemType(p: S2Paper): string {
  return classifyItemType(p).itemType;
}

export function s2ToZotero(p: S2Paper): MappedItem {
  const itemType = chooseItemType(p);
  const fields: Record<string, string> = {};
  const set = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;
    const str = String(value).trim();
    if (str) fields[key] = str;
  };

  set("title", decodeEntities(p.title));
  set("abstractNote", decodeEntities(p.abstract));
  set("date", p.publicationDate || p.year);

  const doi = p.externalIds?.DOI;
  const arxiv = p.externalIds?.ArXiv;
  set("DOI", doi);

  const journalName = p.journal?.name;
  const isArxivJournal = !!journalName && /^arxiv/i.test(journalName);
  const venue = (!isArxivJournal && journalName) || p.venue || undefined;

  switch (itemType) {
    case "journalArticle":
      set("publicationTitle", decodeEntities(venue));
      if (!isArxivJournal) {
        set("volume", p.journal?.volume);
        set("pages", p.journal?.pages?.replace(/\s+/g, ""));
      }
      break;
    case "conferencePaper":
      set("proceedingsTitle", decodeEntities(venue));
      set("conferenceName", decodeEntities(p.publicationVenue?.name));
      set(
        "pages",
        isArxivJournal ? undefined : p.journal?.pages?.replace(/\s+/g, ""),
      );
      break;
    case "bookSection":
      set("bookTitle", decodeEntities(venue));
      break;
    case "preprint":
      set("repository", "arXiv");
      if (arxiv) set("archiveID", `arXiv:${arxiv}`);
      break;
  }

  set(
    "url",
    arxiv && itemType === "preprint" ? `https://arxiv.org/abs/${arxiv}` : p.url,
  );

  const extra: string[] = [];
  if (arxiv && itemType !== "preprint") extra.push(`arXiv: ${arxiv}`);
  if (p.paperId) extra.push(`${EXTRA_S2_ID}: ${p.paperId}`);
  const corpusId = p.corpusId ?? p.externalIds?.CorpusId;
  if (corpusId != null) extra.push(`${EXTRA_CORPUS_ID}: ${corpusId}`);

  return {
    itemType,
    fields,
    creators: (p.authors ?? [])
      .filter((a) => a.name)
      .map((a) => splitName(decodeEntities(a.name))),
    extra,
  };
}

/** Appends lines whose key is not already present in Extra. */
export function mergeExtra(existing: string, lines: string[]): string {
  const present = new Set(extraLines(existing).keys());
  const add = lines.filter((line) => {
    const key = line.split(":", 1)[0].trim().toLowerCase();
    if (present.has(key)) return false;
    present.add(key);
    return true;
  });
  if (!add.length) return existing;
  return [existing.trim(), ...add].filter(Boolean).join("\n");
}
