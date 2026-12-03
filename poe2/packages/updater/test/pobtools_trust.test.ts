// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  fetchPobToolsLatestInfo,
  type HttpFetcher,
  isSignatureVerificationError,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  verifyPobToolsManifest,
  verifyPobToolsSignature,
} from "@pob4agents/updater";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

// The published PobTools-zh v1.8.15 manifest and its `.sig` sidecar, byte for byte.
const REAL_MANIFEST = `${JSON.stringify({
  schema: 1,
  repo: "Hsiung-Shao/PobTools-zh",
  tag: "v1.8.15",
  line: "app",
  version: "1.8.15",
  dataTag: "data-27",
  assets: [
    {
      name: "PobTools-1.8.15.zip",
      size: 51523564,
      sha256: "9d7450ba4b813b407b3d8d85fc990c7885c464b8bdd91bbf002a49bab43f7d90",
    },
    {
      name: "PobTools-update-1.8.15.zip",
      size: 36634808,
      sha256: "c91831a083cd534c4f61b7c4e85022d636c1ee42b40f9f02462799ee441537d5",
    },
    {
      name: "SHA256SUMS-1.8.15.txt",
      size: 978,
      sha256: "cb7c5e03ddcf7aa22e7647d453b0e92dbeac84d117dde4756305c5491241da93",
    },
  ],
})}\n`;
const REAL_SIGNATURE =
  "41d8639af6a65c1ce9cca3853f84c9def04c211918f2cf71ae5e746d8294ff792ad6f1dbeeb79a75ddea233fb147b9ed70b825ee8a2b425be87f0c45af3e16f6\n";

const MANIFEST_URL = "https://example.test/PobTools-manifest-v1.json";

function fetcherWith(sig: string | null): HttpFetcher {
  return async (url) =>
    url === `${MANIFEST_URL}.sig` && sig !== null
      ? { status: 200, url, headers: {}, body: Buffer.from(sig, "utf8") }
      : { status: 404, url, headers: {}, body: new Uint8Array() };
}

function manifestResponse(body: string): Awaited<ReturnType<HttpFetcher>> {
  return { status: 200, url: MANIFEST_URL, headers: {}, body: Buffer.from(body, "utf8") };
}

describe("@pob4agents/updater PobTools-zh manifest trust", () => {
  it("accepts the real PobTools-zh manifest with the pinned keys and rejects any change", () => {
    const body = Buffer.from(REAL_MANIFEST, "utf8");
    assert.equal(verifyPobToolsSignature(body, REAL_SIGNATURE), true);
    assert.equal(
      verifyPobToolsSignature(
        Buffer.from(REAL_MANIFEST.replace("1.8.15", "1.8.16")),
        REAL_SIGNATURE,
      ),
      false,
    );
    assert.equal(verifyPobToolsSignature(body, REAL_SIGNATURE.slice(0, 126)), false);
    assert.equal(
      verifyPobToolsSignature(body, REAL_SIGNATURE, [makePobToolsTestKeypair().publicKeyHex]),
      false,
    );
  });

  it("fails closed on an untrusted or missing sidecar signature", async () => {
    const kp = makePobToolsTestKeypair();
    const other = makePobToolsTestKeypair();
    const body = '{"version":"1.9.0"}';
    const opts = { label: "m.json", publicKeys: [kp.publicKeyHex] };

    const ok = await verifyPobToolsManifest(
      MANIFEST_URL,
      manifestResponse(body),
      fetcherWith(kp.sign(body)),
      opts,
    );
    assert.equal(ok.verified, true);

    await assert.rejects(
      () =>
        verifyPobToolsManifest(
          MANIFEST_URL,
          manifestResponse(body),
          fetcherWith(other.sign(body)),
          opts,
        ),
      (err: unknown) =>
        isSignatureVerificationError(err) && err.reason === "invalid_pobtools_signature",
    );
    await assert.rejects(
      () => verifyPobToolsManifest(MANIFEST_URL, manifestResponse(body), fetcherWith(null), opts),
      (err: unknown) =>
        isSignatureVerificationError(err) && err.reason === "missing_pobtools_signature",
    );
  });

  it("reports an unreachable signature as a network failure, not a missing one", async () => {
    const offline: HttpFetcher = async () => {
      throw new Error("ECONNRESET");
    };
    await assert.rejects(
      () =>
        verifyPobToolsManifest(MANIFEST_URL, manifestResponse("{}"), offline, { label: "m.json" }),
      (err: unknown) =>
        err instanceof Error &&
        !isSignatureVerificationError(err) &&
        err.message.includes("Failed to fetch the PobTools-zh signature"),
    );
  });

  it("rejects a validly signed manifest for a different release or line", async () => {
    const kp = makePobToolsTestKeypair();
    const latestFetcher =
      (manifest: string): HttpFetcher =>
      async (url) => {
        if (url === POBTOOLS_LATEST_URL) {
          return {
            status: 302,
            url,
            headers: { location: "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.9.0" },
            body: new Uint8Array(),
          };
        }
        const base = `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json`;
        if (url === base)
          return { status: 200, url, headers: {}, body: Buffer.from(manifest, "utf8") };
        if (url === `${base}.sig`) {
          return { status: 200, url, headers: {}, body: Buffer.from(kp.sign(manifest), "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };
    const fetchWith = (manifest: string) =>
      fetchPobToolsLatestInfo({
        fetcher: latestFetcher(manifest),
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
      });

    const ok = await fetchWith(
      JSON.stringify({ tag: "v1.9.0", line: "app", version: "1.9.0", assets: [] }),
    );
    assert.equal(ok.signatureVerified, true);
    for (const replay of [
      { tag: "v1.8.0", line: "app", version: "1.8.0", assets: [] },
      { tag: "v1.9.0", line: "data", version: "1.9.0", assets: [] },
      { version: "1.9.0", assets: [] },
    ]) {
      await assert.rejects(
        () => fetchWith(JSON.stringify(replay)),
        (err: unknown) => err instanceof Error && err.message.includes("expected 'v1.9.0'"),
      );
    }
  });

  it("installs without zh data only when the data manifest is absent", async () => {
    const kp = makePobToolsTestKeypair();
    const manifest = JSON.stringify({
      tag: "v1.9.0",
      line: "app",
      version: "1.9.0",
      dataTag: "data-30",
      assets: [],
    });
    const fetchWith = (dataStatus: number) =>
      fetchPobToolsLatestInfo({
        fetcher: async (url) => {
          if (url === POBTOOLS_LATEST_URL) {
            return {
              status: 302,
              url,
              headers: {
                location: "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.9.0",
              },
              body: new Uint8Array(),
            };
          }
          const base = `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json`;
          if (url === base) {
            return { status: 200, url, headers: {}, body: Buffer.from(manifest, "utf8") };
          }
          if (url === `${base}.sig`) {
            return { status: 200, url, headers: {}, body: Buffer.from(kp.sign(manifest), "utf8") };
          }
          if (url === `${POBTOOLS_DOWNLOAD_BASE}/data-30/PobTools-manifest-data-30.json`) {
            return { status: dataStatus, url, headers: {}, body: new Uint8Array() };
          }
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        },
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
      });
    assert.equal((await fetchWith(404)).dataManifest, null);
    await assert.rejects(
      () => fetchWith(503),
      (err: unknown) =>
        err instanceof Error && err.message.includes("data manifest JSON (HTTP 503)"),
    );
  });
});
