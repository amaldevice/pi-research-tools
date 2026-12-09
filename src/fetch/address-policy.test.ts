import { describe, expect, it } from "vitest";
import { isBlockedAddress } from "./address-policy.js";

describe("isBlockedAddress", () => {
  const blocked = [
    // loopback / unspecified / this-host
    "127.0.0.1",
    "127.1.2.3",
    "0.0.0.0",
    "0.1.2.3",
    // private IPv4
    "10.0.0.5",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    // link-local incl. cloud metadata, and CGNAT
    "169.254.169.254",
    "169.254.1.1",
    "100.64.0.1",
    "100.127.255.255",
    // multicast / reserved / documentation / benchmarking
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.1",
    "255.255.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "198.51.100.1",
    "203.0.113.1",
    "198.18.0.1",
    "198.19.255.255",
    // IPv6 loopback, unspecified, link-local, unique-local, site-local, multicast, documentation
    "::1",
    "::",
    "fe80::1",
    "febf::1",
    "fc00::1",
    "fd12::3456",
    "fec0::1",
    "ff02::1",
    "2001:db8::1",
    // IPv4-mapped / IPv4-compatible forms of blocked IPv4
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:0a00:0001",
    "::ffff:169.254.169.254",
    "::7f00:1",
    // localhost names
    "localhost",
    "localhost.",
    "LOCALHOST",
    "sub.localhost",
    "api.sub.localhost.",
  ];
  for (const addr of blocked) {
    it(`blocks ${addr}`, () => {
      expect(isBlockedAddress(addr)).toBe(true);
    });
  }

  const allowed = [
    "8.8.8.8",
    "1.1.1.1",
    "93.184.216.34",
    "172.32.0.1",
    "100.128.0.1",
    "192.169.0.1",
    "11.0.0.1",
    "126.0.0.1",
    "223.0.0.1",
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
    "::ffff:808:808",
    "::ffff:8.8.8.8",
    "fe70::1",
    "example.com",
    "sub.example.com",
    "notlocalhost",
    "localhost.example.com",
  ];
  for (const addr of allowed) {
    it(`allows ${addr}`, () => {
      expect(isBlockedAddress(addr)).toBe(false);
    });
  }
});
