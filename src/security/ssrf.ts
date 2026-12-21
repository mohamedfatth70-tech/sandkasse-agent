import dns from "node:dns/promises";
import net from "node:net";

export class SsrfViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfViolation";
  }
}

/** True if the IP literal is loopback, private, link-local, CGNAT, multicast, reserved or otherwise non-public. */
export function isPrivateIp(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) return isPrivateV4(ip);
  if (v === 6) return isPrivateV6(ip);
  return true; // unparseable → treat as unsafe
}

function isPrivateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast + reserved + broadcast
  );
}

function isPrivateV6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  // IPv4-mapped (::ffff:a.b.c.d or ::ffff:hhhh:hhhh)
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped?.[1]) return isPrivateV4(mapped[1]);
  const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    const lo = parseInt(mappedHex[2]!, 16);
    return isPrivateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  const first = parseInt(lower.split(":")[0] || "0", 16);
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xff00) === 0xff00 // multicast
  );
}

export function hostMatchesAllowlist(host: string, allowlist: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return allowlist.some((entry) => {
    const e = entry.toLowerCase();
    if (e.startsWith("*.")) return h.endsWith(e.slice(1)) && h.length > e.length - 1;
    return h === e;
  });
}

export type Resolver = (host: string) => Promise<string[]>;

const defaultResolver: Resolver = async (host) => {
  const res = await dns.lookup(host, { all: true, verbatim: true });
  return res.map((r) => r.address);
};

export interface ValidatedTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

/**
 * Validate a URL for outbound fetch:
 * http(s) only, no credentials, allowlisted host, and every resolved address public.
 * Returns the pinned address so the caller connects to the validated IP (no DNS rebinding gap).
 */
export async function validateUrl(
  raw: string,
  allowlist: string[],
  resolver: Resolver = defaultResolver,
): Promise<ValidatedTarget> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfViolation("Invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new SsrfViolation(`Scheme not allowed: ${url.protocol}`);
  if (url.username || url.password) throw new SsrfViolation("Credentials in URL are not allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (allowlist.length === 0) throw new SsrfViolation("Web access is disabled: allowlist is empty");
  if (!hostMatchesAllowlist(host, allowlist)) throw new SsrfViolation(`Host not on allowlist: ${host}`);
  if (host.toLowerCase() === "localhost" || host.toLowerCase().endsWith(".localhost")) {
    throw new SsrfViolation("localhost is blocked");
  }

  const addresses = net.isIP(host) ? [host] : await resolver(host);
  if (addresses.length === 0) throw new SsrfViolation("DNS returned no addresses");
  for (const a of addresses) {
    if (isPrivateIp(a)) throw new SsrfViolation(`Host resolves to a non-public address: ${a}`);
  }
  const address = addresses[0]!;
  return { url, address, family: net.isIP(address) === 6 ? 6 : 4 };
}
