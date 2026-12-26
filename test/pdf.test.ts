import { assert } from "chai";
import { baseNameFromURL } from "../src/zotero/pdf";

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
