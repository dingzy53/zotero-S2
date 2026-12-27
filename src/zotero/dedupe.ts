import {
  EXTRA_CORPUS_ID,
  EXTRA_S2_ID,
  PaperIds,
  arxivFromURL,
  extraLines,
  normalizeArxiv,
  normalizeDOI,
  normalizeTitle,
} from "./identifiers";

async function candidates(
  libraryID: number,
  conditions: [string, string][],
): Promise<Zotero.Item[]> {
  const s = new Zotero.Search({ libraryID });
  if (!conditions.length) return [];
  if (conditions.length > 1) s.addCondition("joinMode", "any");
  for (const [field, value] of conditions)
    s.addCondition(field, "contains", value);
  const ids = await s.search();
  return (Zotero.Items.get(ids) as Zotero.Item[]).filter(
    (item) => item.isRegularItem() && !item.deleted,
  );
}

export function itemDOI(item: Zotero.Item): string | undefined {
  const raw =
    (fieldOrEmpty(item, "DOI") ||
      extraLines(item.getField("extra") as string).get("doi")) ??
    "";
  return raw ? normalizeDOI(raw) : undefined;
}

export function itemArxiv(item: Zotero.Item): string | undefined {
  const archiveID = fieldOrEmpty(item, "archiveID");
  if (/^arxiv:/i.test(archiveID)) return normalizeArxiv(archiveID);
  const fromExtra = extraLines(item.getField("extra") as string).get("arxiv");
  if (fromExtra) return normalizeArxiv(fromExtra);
  return arxivFromURL(fieldOrEmpty(item, "url"));
}

export function itemS2Id(item: Zotero.Item): string | undefined {
  return extraLines(item.getField("extra") as string)
    .get(EXTRA_S2_ID.toLowerCase())
    ?.toLowerCase();
}

export function itemCorpusId(item: Zotero.Item): string | undefined {
  return extraLines(item.getField("extra") as string).get(
    EXTRA_CORPUS_ID.toLowerCase(),
  );
}

export function itemYear(item: Zotero.Item): number | undefined {
  const year = parseInt(
    Zotero.Date.multipartToSQL(
      item.getField("date", true, true) as string,
    ).slice(0, 4),
  );
  return year > 0 ? year : undefined;
}

export function fieldOrEmpty(item: Zotero.Item, field: string): string {
  const fieldID = Zotero.ItemFields.getID(field);
  if (!fieldID || !Zotero.ItemFields.isValidForType(fieldID, item.itemTypeID)) {
    return "";
  }
  return (item.getField(field) as string) || "";
}

/**
 * Finds an existing regular item matching any identifier, checked strongest
 * first: DOI, arXiv id, S2 paper id, CorpusId, then normalized title + year.
 */
export async function findExisting(
  libraryID: number,
  ids: PaperIds,
): Promise<Zotero.Item | null> {
  // Zotero 10 can gather all identifier candidates in one query. Keep
  // the looser (and potentially very broad) title query as a fallback.
  const doi = ids.doi && normalizeDOI(ids.doi);
  const arxiv = ids.arxiv && normalizeArxiv(ids.arxiv);
  const s2Id = ids.s2Id?.toLowerCase();
  const probes: [string, string][] = [];
  if (doi) probes.push(["DOI", doi], ["extra", doi]);
  if (arxiv)
    probes.push(["archiveID", arxiv], ["extra", arxiv], ["url", arxiv]);
  if (s2Id) probes.push(["extra", s2Id]);
  if (ids.corpusId) probes.push(["extra", ids.corpusId]);
  const items = await candidates(libraryID, probes);
  const hit =
    (doi && items.find((item) => itemDOI(item) === doi)) ||
    (arxiv && items.find((item) => itemArxiv(item) === arxiv)) ||
    (s2Id && items.find((item) => itemS2Id(item) === s2Id)) ||
    (ids.corpusId && items.find((item) => itemCorpusId(item) === ids.corpusId));
  if (hit) return hit;
  if (ids.title) {
    const wanted = normalizeTitle(ids.title);
    // The longest word narrows the SQL search; the exact check happens below
    const probe = wanted.split(" ").sort((a, b) => b.length - a.length)[0];
    if (probe && probe.length >= 4 && wanted.length >= 12) {
      const hit = (await candidates(libraryID, [["title", probe]])).find(
        (item) =>
          normalizeTitle(item.getField("title") as string) === wanted &&
          (!ids.year || !itemYear(item) || itemYear(item) === ids.year),
      );
      if (hit) return hit;
    }
  }
  return null;
}

export function hasPDF(item: Zotero.Item): boolean {
  return item
    .getAttachments()
    .some((id) => (Zotero.Items.get(id) as Zotero.Item).isPDFAttachment());
}

/** A child attachment, with where its file is on this computer. */
export async function describeAttachment(att: Zotero.Item) {
  // false for a web link, or a file that isn't on disk
  const path = att.isFileAttachment() ? await att.getFilePathAsync() : false;
  return {
    key: att.key,
    title: att.getField("title") as string,
    filename: att.attachmentFilename || null,
    contentType: att.attachmentContentType || null,
    path: path || null,
  };
}

export async function itemAttachments(item: Zotero.Item) {
  const atts = (
    Zotero.Items.get(item.getAttachments()) as Zotero.Item[]
  ).filter((att) => !att.deleted);
  return Promise.all(atts.map(describeAttachment));
}

export function itemCollectionKeys(item: Zotero.Item): string[] {
  return item.getCollections().map((id) => {
    const c = Zotero.Collections.get(id) as Zotero.Collection | false;
    return c ? c.key : String(id);
  });
}

export function describeItem(item: Zotero.Item) {
  const creators = item.getCreatorsJSON();
  const names = (role: string) =>
    creators
      .filter((c) => c.creatorType === role)
      .slice(0, 8)
      .map(
        (c) => c.name || [c.firstName, c.lastName].filter(Boolean).join(" "),
      );
  const editors = names("editor");
  return {
    key: item.key,
    libraryID: item.libraryID,
    itemType: Zotero.ItemTypes.getName(item.itemTypeID),
    title: item.getField("title") as string,
    year: itemYear(item),
    authors: names("author"),
    ...(editors.length && { editors }),
    doi: itemDOI(item),
    arxiv: itemArxiv(item),
    s2PaperId: itemS2Id(item),
    hasPDF: hasPDF(item),
    collections: itemCollectionKeys(item),
  };
}

/**
 * Adds child attachments and their file paths, so an agent can read a PDF
 * without going around the plugin (Zotero's local API, or a copy of
 * zotero.sqlite).
 */
export async function describeItemWithAttachments(item: Zotero.Item) {
  return {
    ...describeItem(item),
    attachments: await itemAttachments(item),
  };
}
