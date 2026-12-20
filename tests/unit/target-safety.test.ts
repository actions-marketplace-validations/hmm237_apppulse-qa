import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isPublicAddress,
  pinPublicEndpoint,
  validateExternalHttpsUrl
} from "../../lib/target-safety";

describe("isPublicAddress", () => {
  it("accepts public IPv4 and IPv6 unicast addresses", () => {
    assert.equal(isPublicAddress("93.184.216.34"), true);
    assert.equal(isPublicAddress("1.1.1.1"), true);
    assert.equal(isPublicAddress("2606:2800:220:1:248:1893:25c8:1946"), true);
  });

  it("rejects private, loopback, link-local, documentation, and invalid addresses", () => {
    assert.equal(isPublicAddress("127.0.0.1"), false);
    assert.equal(isPublicAddress("10.0.0.5"), false);
    assert.equal(isPublicAddress("172.16.0.1"), false);
    assert.equal(isPublicAddress("192.168.1.10"), false);
    assert.equal(isPublicAddress("169.254.169.254"), false);
    assert.equal(isPublicAddress("::1"), false);
    assert.equal(isPublicAddress("fc00::1"), false);
    assert.equal(isPublicAddress("2001:db8::1"), false);
    assert.equal(isPublicAddress("3fff::1"), false);
    assert.equal(isPublicAddress("not-an-ip"), false);
  });
});

describe("validateExternalHttpsUrl", () => {
  it("accepts standard public HTTPS URLs", () => {
    const parsed = validateExternalHttpsUrl("https://example.com/app");
    assert.equal(parsed.origin, "https://example.com");
  });

  it("rejects http, non-443 ports, credentials, localhost, and private IP literals", () => {
    assert.throws(() => validateExternalHttpsUrl("http://example.com"), /HTTPS/i);
    assert.throws(() => validateExternalHttpsUrl("https://user:pass@example.com"), /credentials/i);
    assert.throws(() => validateExternalHttpsUrl("https://example.com:8443"), /443/);
    assert.throws(() => validateExternalHttpsUrl("https://localhost"), /local or private/i);
    assert.throws(() => validateExternalHttpsUrl("https://127.0.0.1"), /private or reserved/i);
    assert.throws(() => validateExternalHttpsUrl("https://169.254.169.254/latest/meta-data"), /private or reserved/i);
  });
});

describe("pinPublicEndpoint", () => {
  it("pins and returns the first resolved public address", async () => {
    const pinned = await pinPublicEndpoint(
      new URL("https://example.com"),
      async () => [{ address: "93.184.216.34", family: 4 }]
    );
    assert.deepEqual(pinned, { address: "93.184.216.34", family: 4 });
  });

  it("rejects DNS responses containing any private address or empty result", async () => {
    await assert.rejects(
      () => pinPublicEndpoint(new URL("https://example.com"), async () => []),
      /private or reserved/i
    );
    await assert.rejects(
      () =>
        pinPublicEndpoint(new URL("https://example.com"), async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "10.0.0.2", family: 4 }
        ]),
      /private or reserved/i
    );
  });
});
