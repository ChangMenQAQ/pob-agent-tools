// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { CLI_VERSION } from "@pob4agents/pob2-cli";
import { PACKAGE_VERSION } from "@pob4agents/updater";

// dist/test/ -> apps/cli/
const CLI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("CLI version", () => {
  // The daemon handshake replaces a daemon whose cli_version differs, so a
  // release must change CLI_VERSION; tie it to the versions a release bumps.
  it("matches the package version and the release version", () => {
    const pkg: unknown = JSON.parse(fs.readFileSync(path.join(CLI_ROOT, "package.json"), "utf8"));
    assert.equal(
      typeof pkg === "object" && pkg !== null ? Reflect.get(pkg, "version") : undefined,
      CLI_VERSION,
    );
    // release-poe2.yml refuses a tag unless these three agree.
    assert.equal(PACKAGE_VERSION, CLI_VERSION);
  });
});
