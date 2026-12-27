// Run the same pure suites as the real Zotero runner, without a local server.
// The fixtures supply API responses and clocks. Never load the plugin entry.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import Mocha from "mocha";

const suites = [
  "bridgeCommand",
  "gui.export",
  "gui.model",
  "mapping",
  "lookup",
  "mcp",
  "pdf",
  "s2client",
];
const dir = await mkdtemp(join(tmpdir(), "zotero-s2-tests-"));
try {
  const outfile = join(dir, "tests.mjs");
  await build({
    stdin: {
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      contents: suites
        .map((suite) => `import "./${suite}.test.ts";`)
        .join("\n"),
    },
    platform: "node",
    bundle: true,
    format: "esm",
    sourcemap: "inline",
    outfile,
  });
  const mocha = new Mocha({
    reporter: "dot",
    timeout: 20000,
    forbidOnly: true,
  });
  mocha.addFile(outfile);
  await mocha.loadFilesAsync();
  const failures = await new Promise((resolve) => mocha.run(resolve));
  if (failures) process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
