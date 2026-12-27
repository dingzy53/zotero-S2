/**
 * Zotero 10 APIs missing from (or mistyped in) zotero-types.
 * Signatures follow chrome/content/zotero/xpcom/attachments.js and recognizeDocument.js.
 */

export interface UrlResolver {
  url?: string;
  pageURL?: string;
  accessMethod?: string;
}

/**
 * Zotero's resolver loop swallows request failures (it only writes them to
 * the debug log) but reports each one here first. Return true to retry.
 */
export interface DownloadOptions {
  enforceFileType?: boolean;
  onBeforeRequest?: (url: string, noDelay?: boolean) => void;
  onRequestError?: (error: unknown) => boolean;
}

interface AttachmentsAPI {
  getFileResolvers(item: Zotero.Item, methods?: string[]): UrlResolver[];
  addFileFromURLs(
    item: Zotero.Item,
    resolvers: Array<UrlResolver | string | (() => Promise<UrlResolver[]>)>,
    options?: Pick<DownloadOptions, "onRequestError" | "onBeforeRequest">,
  ): Promise<Zotero.Item | false>;
  /** Copies (or with moveFile, moves) a local file into storage. Doesn't sniff content. */
  importFromFile(options: {
    file: string;
    libraryID?: number;
    parentItemID?: number;
    collections?: number[];
    title?: string;
    fileBaseName?: string;
    contentType?: string;
    moveFile?: boolean;
  }): Promise<Zotero.Item>;
  /**
   * Saves the first resolver that yields a file to `path`. A `pageURL` that
   * returns HTML is searched for its PDF link. Returns false if none worked.
   */
  downloadFirstAvailableFile(
    resolvers: UrlResolver[],
    path: string,
    options: DownloadOptions,
  ): Promise<{ url: string; props: UrlResolver } | false>;
  /** Thrown (and passed to onRequestError) when a download isn't the expected type. */
  InvalidPDFException: new () => Error;
  getFileBaseNameFromItem(
    item: Zotero.Item,
    options?: { attachmentTitle?: string },
  ): string;
}

interface UtilitiesInternalAPI {
  /** utilities_internal.js; false for a missing file. */
  md5Async(path: string): Promise<string | false>;
}

interface RecognizeDocumentAPI {
  canRecognize(item: Zotero.Item): boolean;
  recognizeItems(items: Zotero.Item[]): Promise<void>;
}

export const Attachments = (): AttachmentsAPI =>
  Zotero.Attachments as unknown as AttachmentsAPI;

export const UtilitiesInternal = (): UtilitiesInternalAPI =>
  (Zotero.Utilities as any).Internal as UtilitiesInternalAPI;

export const RecognizeDocument = (): RecognizeDocumentAPI =>
  (Zotero as any).RecognizeDocument as RecognizeDocumentAPI;

/** chrome/content/zotero/modules/filePicker.mjs (Zotero 8+ needs a BrowsingContext). */
export interface FilePicker {
  init(parent: Window, title: string, mode: number): void;
  appendFilter(title: string, filter: string): void;
  appendFilters(mask: number): void;
  show(): Promise<number>;
  defaultString: string;
  defaultExtension: string;
  file: string;
  readonly modeSave: number;
  readonly returnOK: number;
  readonly returnReplace: number;
  readonly filterAll: number;
}

export function newFilePicker(): FilePicker {
  const { FilePicker } = ChromeUtils.importESModule(
    "chrome://zotero/content/modules/filePicker.mjs",
  ) as { FilePicker: new () => FilePicker };
  return new FilePicker();
}

/** Zotero 10 records an edit at transaction commit only with an action label.
 * A new item or attachment cannot be undone this way. */
export function saveEdit(
  item: Zotero.Item,
  action:
    | "add-tag"
    | "edit-metadata"
    | "add-to-collection"
    | "remove-from-collection"
    | "move-to-collection",
) {
  const options = {
    undoAction: `undo-action-${action}`,
    undoActionArgs: { count: 1 },
  };
  return item.saveTx(options as Parameters<Zotero.Item["saveTx"]>[0]);
}
