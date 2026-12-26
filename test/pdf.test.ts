import { assert } from "chai";
import {
  checkDownloadURL,
  baseNameFromURL,
  waitForDownload,
} from "../src/zotero/pdf";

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
