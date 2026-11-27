# PLAN: 2026-11-27 Zotero 10 review (zotero-S2)

Branch: `refactor/zotero10-review` (from `main` @ `93469bc`, after PR #4).

## Result

No blocking issues. The code already follows the Zotero 10 APIs:

- menus go through `Zotero.MenuManager`;
- endpoints through `Zotero.Server.Endpoints` with a one-argument `init`;
- files through `IOUtils`;
- the bridge is read with `getResourceAsync`, so the jar-URI bug is fixed.

All invariants in `AGENTS.md` hold. GitHub has no open issues or PRs. The PLAN items below are small cleanups.

Baseline on Fedora (2026-11-27), all passing:

- `npm ci`, `npm run lint:check`, `npm run build`;
- `npm run test:bridge`: 11/11;
- `npm run test:bibtex`: 1/1.

The in-Zotero suite (`npx zotero-plugin test --no-watch --exit-on-finish`) did not run here. The agent's sandbox blocked launching the downloaded Zotero 10.0.8 binary. The owner runs it (see Verification).

## Status

- [x] 1. Pin CI to the current Zotero release
- [x] 2. Patch-level dependency updates
- [x] 3. Main-window lifecycle cleanup

---

## 1. Pin CI to the current Zotero release

`ci.yml` pins `ZOTERO_VERSION: "10.0.6"`. The Linux release tarball URL served 10.0.8 on 2026-11-27. The 2026-11-20 Mac test ran 10.0.9.

**Fix:** raise the pin to the newest 10.0.x release that the tarball URL serves. It must stay inside `strict_max_version: "10.0.*"`. Done: 10.0.8 (10.0.9 and later have no Linux tarball).

## 2. Patch-level dependency updates

`npm outdated` lists:

- `zotero-plugin-scaffold` 0.9.2 → 0.9.4;
- `prettier` 3.9.10 → 3.10.1;
- `@types/node` 24.19.2 → 24.19.4.

**Fix:** `npm update --save` within the current ranges, then `npx prettier --write .` in case the new prettier reformats files.

Out of scope: majors (eslint 10, mocha 12, TypeScript 7). Each needs its own check.

## 3. Main-window lifecycle cleanup

`src/hooks.ts`:

- `onMainWindowLoad` replaces `addon.data.ztoolkit` for every window.
- `onMainWindowUnload` calls `ztoolkit.unregisterAll()`. Closing one of two main windows would therefore unregister the toolkit that the other window still uses.
- Today the toolkit registers nothing (`BasicTool` only), so nothing breaks yet.
- `removeFTL()` runs only at shutdown, not on window unload.

**Fix:**

- Create the toolkit once. It already is, in the `Addon` constructor, so the per-window copy is simply dropped.
- On window unload, only call `removeFTL(win)`.
- Keep `unregisterAll()` at shutdown.

**Test:** the existing suite. No behavior change is expected.

---

## Verification

- `npm run lint:check && npm run build && npm run test:bridge && npm run test:bibtex`.
- In-Zotero suite: on Linux with the official tarball (not the Flatpak) or on the Mac. Run it from a short path:
  `ZOTERO_PLUGIN_ZOTERO_BIN_PATH=<tarball>/zotero npx zotero-plugin test --no-watch --exit-on-finish`.
- CI green on the PR.

## Commits

1. `ci: test against Zotero 10.0.x latest release`
2. `chore(deps): patch-level updates`
3. `refactor(hooks): create the toolkit once and drop window FTL on unload`
4. `docs(plan): mark review items done`
