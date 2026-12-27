import { assert } from "chai";
import {
  checkDownloadURL,
  decodePDF,
  baseNameFromURL,
  waitForDownload,
} from "../src/zotero/pdf";

describe("base64 PDF decoding", function () {
  it("decodes data URIs and wraps across chunk boundaries", async function () {
    const source = "%PDF-1.7\n" + "x".repeat(800_000) + "ÿ";
    const encoded = btoa(source);
    const bytes = await decodePDF(
      "data:application/pdf;base64," +
        encoded.slice(0, 33) +
        "\r\n" +
        encoded.slice(33),
    );
    assert.equal(bytes.length, source.length);
    assert.equal(bytes[bytes.length - 1], 255);
    assert.equal(bytes[786432], 120);
  });

  it("rejects padding between chunks and malformed or non-PDF data", async function () {
    for (const content of [
      "%",
      "=",
      btoa("not a PDF"),
      btoa("%PDF-") + "YWJj",
    ]) {
      const result = await decodePDF(content).catch((e) => e);
      assert.match(result.message, /not valid base64|not a PDF/);
    }
  });
});

describe("PDF deadlines", function () {
  it("returns pending without interrupting a late completion", async function () {
    let finish!: (value: string) => void;
    const work = new Promise<string>((resolve) => {
      finish = resolve;
    });
    assert.equal(await waitForDownload(work, Date.now()), "pending");
    finish("attached");
    assert.equal(await waitForDownload(work, Date.now() + 5000), "attached");
  });
});

describe("download filenames", function () {
  it("replaces decoded separators before Zotero normalizes the filename", function () {
    const name = baseNameFromURL(
      "https://example.org/a/10.1234%2FA%5CB%3F.pdf?x=2",
      (s) => s.replace("?", ""),
    );
    assert.equal(name, "10.1234-A-B");
  });

  it("omits malformed, empty and non-PDF names", function () {
    for (const name of ["%XY.pdf", "article", "...pdf", "%20.pdf"]) {
      assert.isUndefined(
        baseNameFromURL(`https://example.org/${name}`, (s) => s),
      );
    }
  });
});

describe("download destinations", function () {
  it("accepts public HTTPS links but rejects local names and private address literals", function () {
    assert.doesNotThrow(() => checkDownloadURL("https://example.org/article"));
    for (const host of [
      "localhost.",
      "test.localhost",
      "[::]",
      "[::ffff:7f00:1]",
      "10.0.0.1",
      "172.16.0.1",
      "192.168.0.1",
      "[fc00::1]",
      "[fe80::1]",
    ]) {
      assert.throws(
        () => checkDownloadURL(`https://${host}/`),
        /public download URL/,
      );
    }
  });
});
