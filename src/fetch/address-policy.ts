import { isIP } from "node:net";

/** Parse a dotted IPv4 literal into its four octets, or null when malformed. */
function ipv4Octets(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    octets.push(n);
  }
  return octets;
}

/** Ranges a fetched URL must never reach: loopback, private, link-local (incl. the
 *  cloud metadata address), CGNAT, multicast, unspecified and reserved/documentation. */
function isBlockedIpv4(octets: number[]): boolean {
  const [a, b] = octets as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 "this host"
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local incl. 169.254.169.254 metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (a === 192 && b === 88 && octets[2] === 99) return true; // 6to4 relay (deprecated)
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && octets[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && octets[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast 224.0.0.0/4, reserved 240.0.0.0/4, broadcast
  return false;
}

/** Expand an IPv6 literal to eight 16-bit groups, or null when malformed. */
function ipv6Groups(value: string): number[] | null {
  let addr = value.toLowerCase();
  // Embedded dotted IPv4 in the tail, e.g. ::ffff:127.0.0.1
  let embedded: number[] | null = null;
  const dotted = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    embedded = ipv4Octets(dotted[1]);
    if (!embedded) return null;
    addr = addr.slice(0, addr.length - dotted[1].length) + "0:0";
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const out: number[] = [];
    for (const part of side.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };
  const left = parseSide(halves[0]);
  if (left === null) return null;
  let groups: number[];
  if (halves.length === 1) {
    groups = left;
    if (groups.length !== 8) return null;
  } else {
    const right = parseSide(halves[1]);
    if (right === null) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<number>(missing).fill(0), ...right];
  }
  if (embedded) {
    groups[6] = (embedded[0] << 8) | embedded[1];
    groups[7] = (embedded[2] << 8) | embedded[3];
  }
  return groups;
}

function isBlockedIpv6(groups: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as number[];
  if (groups.every((g) => g === 0)) return true; // :: unspecified
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1)
    return true; // ::1 loopback
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d: judge the embedded IPv4.
  const mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
  const compatible = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  if (mapped || compatible) {
    return isBlockedIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x2001 && g1 === 0xdb8) return true; // 2001:db8::/32 documentation
  return false;
}

/**
 * Whether a host or IP literal must never be fetched (SSRF guard, spec #60).
 * True for `localhost` names (any subdomain, trailing dot allowed) and for
 * loopback, private, link-local, CGNAT, multicast, unspecified, reserved and
 * documentation addresses in IPv4, IPv6 and IPv4-mapped forms. Ordinary DNS
 * names return false here; their resolved addresses are checked at connection
 * time by the HTTP client.
 */
export function isBlockedAddress(value: string): boolean {
  const host = value.trim().replace(/\.$/, "").toLowerCase();
  if (host === "") return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const version = isIP(host);
  if (version === 4) {
    const octets = ipv4Octets(host);
    return octets !== null && isBlockedIpv4(octets);
  }
  if (version === 6) {
    const groups = ipv6Groups(host);
    return groups !== null && isBlockedIpv6(groups);
  }
  return false;
}
