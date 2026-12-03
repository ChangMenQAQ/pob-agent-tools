// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";

/** A throwaway ECDSA P-256 keypair in PobTools-zh's hex formats. */
export function makePobToolsTestKeypair(): {
  readonly publicKeyHex: string;
  readonly sign: (data: Uint8Array | string) => string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const x = Buffer.from(jwk.x ?? "", "base64url");
  const y = Buffer.from(jwk.y ?? "", "base64url");
  return {
    publicKeyHex: Buffer.concat([x, y]).toString("hex"),
    sign: (data) => {
      const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
      return crypto
        .sign("sha256", buf, { key: privateKey, dsaEncoding: "ieee-p1363" })
        .toString("hex");
    },
  };
}
