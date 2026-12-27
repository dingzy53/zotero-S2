import { assert } from "chai";
import { shellArgument } from "../src/modules/bridge";

describe("bridge command", function () {
  it("quotes a literal POSIX path including shell metacharacters", function () {
    assert.equal(
      shellArgument('/a b/c\'d/$v/`file`/"a"/\\', false),
      "'/a b/c'\\''d/$v/`file`/\"a\"/\\'",
    );
  });

  it("doubles embedded quotes in literal PowerShell strings", function () {
    assert.equal(
      shellArgument("C:\\Users\\A's $data\\`a", true),
      "'C:\\Users\\A''s $data\\`a'",
    );
  });
});
