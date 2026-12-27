import { saveEdit } from "./apis";
import { RateLimiter } from "../s2/rateLimiter";
import { S2Paper } from "../s2/types";
import { MappedItem, mergeExtra, s2ToZotero } from "./s2ToZotero";

export type MetadataSource = "s2" | "translator";

/** arXiv's API asks for ≤1 request per 3 s; Crossref shares the queue. */
const translatorLimiter = new RateLimiter(3000);

function isValidField(itemTypeID: number, field: string): boolean {
  const fieldID = Zotero.ItemFields.getID(field);
  return !!fieldID && Zotero.ItemFields.isValidForType(fieldID, itemTypeID);
}

/** Writes mapped fields; with `onlyEmpty`, existing values are kept. Returns changed field names. */
export function applyMapped(
  item: Zotero.Item,
  mapped: MappedItem,
  onlyEmpty: boolean,
): string[] {
  const changed: string[] = [];
  const lines = [...mapped.extra];
  for (const [field, value] of Object.entries(mapped.fields)) {
    if (!isValidField(item.itemTypeID, field)) {
      if (field === "DOI") lines.unshift(`DOI: ${value}`);
      continue;
    }
    const current = item.getField(field) as string;
    if (onlyEmpty && current) continue;
    if (current === value) continue;
    item.setField(field, value);
    changed.push(field);
  }
  if (mapped.creators.length && (!onlyEmpty || !item.numCreators())) {
    const current = item.getCreatorsJSON();
    if (
      current.length !== mapped.creators.length ||
      mapped.creators.some(
        (incoming, i) =>
          current[i].creatorType !== incoming.creatorType ||
          current[i].firstName !== incoming.firstName ||
          current[i].lastName !== incoming.lastName,
      )
    ) {
      item.setCreators(mapped.creators);
      changed.push("creators");
    }
  }
  const extra = item.getField("extra") as string;
  const merged = mergeExtra(extra, lines);
  if (merged !== extra) {
    item.setField("extra", merged);
    changed.push("extra");
  }
  return changed;
}

async function createFromS2(
  libraryID: number,
  paper: S2Paper,
  collectionID: number | null,
): Promise<Zotero.Item> {
  const mapped = s2ToZotero(paper);
  // Provenance, as Zotero's translators record it ("arXiv.org", "DOI.org (Crossref)")
  mapped.fields.libraryCatalog = "Semantic Scholar";
  const item = new Zotero.Item(mapped.itemType as any);
  item.libraryID = libraryID;
  applyMapped(item, mapped, false);
  if (collectionID) item.setCollections([collectionID]);
  await item.saveTx();
  return item;
}

/** What Zotero's own lookup (Crossref, arXiv) can resolve. */
export interface TranslatorIds {
  doi?: string;
  arxiv?: string;
}

/**
 * Creates an item through Zotero's DOI/arXiv lookup, or returns `null` when
 * no translator knows the id. `extra` lines (our S2 provenance) are merged
 * into the item's Extra. It needs no S2 record, so it also serves papers that
 * Semantic Scholar doesn't have.
 */
export async function createFromTranslator(
  libraryID: number,
  ids: TranslatorIds,
  collectionID: number | null,
  extra: string[] = [],
): Promise<Zotero.Item | null> {
  const identifier = ids.doi
    ? { DOI: ids.doi }
    : ids.arxiv
      ? { arXiv: ids.arxiv }
      : null;
  if (!identifier) return null;

  return translatorLimiter.schedule(async () => {
    const translate = new Zotero.Translate.Search();
    translate.setIdentifier(identifier);
    const translators = await translate.getTranslators();
    if (!translators.length) return null;
    translate.setTranslator(translators);
    const items: Zotero.Item[] = await translate.translate({
      libraryID,
      collections: collectionID ? [collectionID] : false,
      // pdf.ts attaches files, so nothing is attached twice
      saveAttachments: false,
    } as any);
    const item = items[0];
    if (!item) return null;
    // The item is saved. If tagging it fails, still return it: throwing
    // would make createItem() fall back to S2 and create a second copy
    try {
      // Tag our provenance so later dedupe is exact
      const current = item.getField("extra") as string;
      const merged = mergeExtra(current, extra);
      if (merged !== current) {
        item.setField("extra", merged);
        await item.saveTx();
      }
    } catch (e) {
      Zotero.logError(e as Error);
    }
    return item;
  });
}

export async function createItem(
  libraryID: number,
  paper: S2Paper,
  collectionID: number | null,
  source: MetadataSource,
): Promise<{ item: Zotero.Item; source: MetadataSource }> {
  if (source === "translator") {
    try {
      const item = await createFromTranslator(
        libraryID,
        { doi: paper.externalIds?.DOI, arxiv: paper.externalIds?.ArXiv },
        collectionID,
        s2ToZotero(paper).extra,
      );
      if (item) return { item, source: "translator" };
    } catch (e) {
      Zotero.debug(
        `[Zotero S2] translator lookup failed, using S2 metadata: ${e}`,
      );
    }
  }
  return {
    item: await createFromS2(libraryID, paper, collectionID),
    source: "s2",
  };
}

export async function addTagsAndNote(
  item: Zotero.Item,
  tags: string[] | undefined,
  note: string | undefined,
): Promise<void> {
  if (tags?.length) {
    const missing = tags.filter((tag) => !item.hasTag(tag));
    if (missing.length) {
      for (const tag of missing) item.addTag(tag);
      await saveEdit(item, "add-tag");
    }
  }
  if (note) {
    const html = noteHTML(note);
    // Keep repeated calls idempotent: don't add the same note twice
    const exists = item
      .getNotes()
      .some((id) => (Zotero.Items.get(id) as Zotero.Item).getNote() === html);
    if (!exists) {
      const noteItem = new Zotero.Item("note");
      noteItem.libraryID = item.libraryID;
      noteItem.parentID = item.id;
      noteItem.setNote(html);
      await noteItem.saveTx();
    }
  }
}

/** A scientific inequality such as <0.05 is text, not a markup delimiter. */
export function noteHTML(note: string): string {
  const markup =
    /^\s*<(?:p|div|ul|ol|li|h[1-6]|blockquote|pre|table|span|strong|em|b|i|a|code|br)(?:\s+[^<>]*)?\/?>/i;
  return markup.test(note) ? note : `<p>${escapeHTML(note)}</p>`;
}

function escapeHTML(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r\n?|\n/g, "<br/>");
}
