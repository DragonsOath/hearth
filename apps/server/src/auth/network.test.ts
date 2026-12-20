import { describe, expect, it } from "vitest";
import { clientAddress, fromInternet, isPrivateAddress } from "./network";
import { trustedHost } from "./network";

describe("home network, Tailscale and loopback addresses", () => {
  it("knows them in IPv4, IPv6 and IPv4-in-IPv6", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.4",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.20",
      "169.254.3.3",
      "100.101.102.103",
      "::1",
      "fd7a:115c:a1e0::1",
      "fe80::1",
      "::ffff:192.168.1.20",
    ])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of [
      "203.0.113.9",
      "172.32.0.1",
      "100.128.0.1",
      "8.8.8.8",
      "2001:db8::1",
      "",
      "junk",
    ])
      expect(isPrivateAddress(ip), ip).toBe(false);
  });
});

describe("whether a request came from the internet, behind any reverse proxy", () => {
  it("at home or on Tailscale, straight in or through a proxy on the same machine", () => {
    expect(fromInternet({ peer: "192.168.1.20" })).toBe(false);
    expect(fromInternet({ peer: "100.70.1.2" })).toBe(false);
    expect(fromInternet({ peer: "127.0.0.1", forwardedFor: "192.168.1.20" })).toBe(false);
    expect(fromInternet({ peer: "::ffff:172.18.0.3", forwardedFor: "10.0.0.5, 172.18.0.1" })).toBe(
      false,
    );
  });

  it("through someone's own proxy (Nginx Proxy Manager, Traefik...) that sets no Hearth header", () => {
    expect(fromInternet({ peer: "127.0.0.1", forwardedFor: "203.0.113.9" })).toBe(true);
    expect(fromInternet({ peer: "172.18.0.2", forwardedFor: "203.0.113.9, 172.18.0.1" })).toBe(
      true,
    );
  });

  it("can't be fooled by an address the client wrote itself", () => {
    // The proxy appends the real address after whatever the client sent.
    const h = { peer: "127.0.0.1", forwardedFor: "192.168.1.20, 203.0.113.9" };
    expect(fromInternet(h)).toBe(true);
    expect(clientAddress(h)).toBe("203.0.113.9");
  });

  it("a Cloudflare tunnel, a public peer, or the owner's own marker is the internet", () => {
    expect(fromInternet({ peer: "127.0.0.1", cloudflare: true })).toBe(true);
    expect(fromInternet({ peer: "203.0.113.9" })).toBe(true);
    expect(fromInternet({ peer: "127.0.0.1", markedPublic: true })).toBe(true);
  });

  it("fails closed when it can't tell", () => {
    expect(fromInternet({ peer: undefined })).toBe(true);
    expect(fromInternet({ peer: "127.0.0.1", forwardedFor: "unknown" })).toBe(true);
  });
});

describe("security checklist: whether a Host header names this Hearth (DNS rebinding)", () => {
  const none = new Set<string>();
  it("addresses, localhost, this machine's names and Tailscale names are its own", () => {
    for (const h of [
      "192.168.1.20:7600",
      "[::1]:7600",
      "127.0.0.1",
      "localhost:7600",
      "forge",
      "forge.local",
      "forge.lan:7600",
      "forge.home.arpa",
      "forge.tail1234.ts.net",
    ])
      expect(trustedHost(h, none, [], "forge"), h).toBe(true);
  });
  it("someone else's domain is not, unless the owner was signed in on it or listed it", () => {
    expect(trustedHost("evil.example", none, [], "forge")).toBe(false);
    expect(trustedHost("forge.evil.example", none, [], "forge")).toBe(false);
    expect(trustedHost(undefined, none, [], "forge")).toBe(false);
    expect(trustedHost("hearth.example.com", new Set(["hearth.example.com"]), [], "forge")).toBe(
      true,
    );
    expect(trustedHost("Hearth.Example.com:443", none, [" hearth.example.com "], "forge")).toBe(
      true,
    );
  });
});
