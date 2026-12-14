import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * Guards for requests made to URLs the model chose (fetch_webpage_content). A fetched page or forwarded message can
 * prompt-inject the model into requesting internal services (LiteLLM, Temporal, cloud metadata, the LAN), so only
 * http(s) URLs whose host resolves exclusively to public addresses are allowed.
 *
 * The check resolves DNS separately from the request itself, so a host that changes its answer between the two
 * (DNS rebinding) is not covered.
 */

const blocked = new BlockList();

// IPv4: "this network", private, carrier-grade NAT, loopback, link-local (incl. cloud metadata), IETF protocol
// assignments, documentation, benchmarking, multicast and reserved/broadcast.
blocked.addSubnet("0.0.0.0", 8, "ipv4");
blocked.addSubnet("10.0.0.0", 8, "ipv4");
blocked.addSubnet("100.64.0.0", 10, "ipv4");
blocked.addSubnet("127.0.0.0", 8, "ipv4");
blocked.addSubnet("169.254.0.0", 16, "ipv4");
blocked.addSubnet("172.16.0.0", 12, "ipv4");
blocked.addSubnet("192.0.0.0", 24, "ipv4");
blocked.addSubnet("192.0.2.0", 24, "ipv4");
blocked.addSubnet("192.168.0.0", 16, "ipv4");
blocked.addSubnet("198.18.0.0", 15, "ipv4");
blocked.addSubnet("198.51.100.0", 24, "ipv4");
blocked.addSubnet("203.0.113.0", 24, "ipv4");
blocked.addSubnet("224.0.0.0", 4, "ipv4");
blocked.addSubnet("240.0.0.0", 4, "ipv4");

// IPv6: unspecified, loopback, NAT64, discard, documentation, unique local, link-local and multicast.
// IPv4-mapped addresses (::ffff:a.b.c.d) are checked against the IPv4 rules above by BlockList itself.
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("64:ff9b::", 96, "ipv6");
blocked.addSubnet("100::", 64, "ipv6");
blocked.addSubnet("2001:db8::", 32, "ipv6");
blocked.addSubnet("fc00::", 7, "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addSubnet("ff00::", 8, "ipv6");

export class UnsafeUrlError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "UnsafeUrlError";
    }
}

/** True for anything that is not a public unicast IP address, including strings that are not IPs at all. */
export function isBlockedAddress(address: string): boolean {
    const family = isIP(address);
    if (family === 0) {
        return true;
    }

    return blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** Throws UnsafeUrlError unless `raw` is an http(s) URL whose host resolves only to public addresses. */
export async function assertPublicUrl(raw: string): Promise<URL> {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new UnsafeUrlError(`'${raw}' is not a valid URL`);
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new UnsafeUrlError(`URL scheme '${url.protocol}' is not allowed, only http and https`);
    }

    // IPv6 literals keep their brackets in URL.hostname.
    const host = url.hostname.replace(/^\[(.*)\]$/, "$1");

    let addresses: string[];
    if (isIP(host)) {
        addresses = [host];
    } else {
        try {
            addresses = (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
        } catch {
            throw new UnsafeUrlError(`Unable to resolve host '${host}'`);
        }
    }

    if (addresses.length === 0 || addresses.some(isBlockedAddress)) {
        throw new UnsafeUrlError(`Host '${host}' resolves to a private or reserved address, which is not allowed`);
    }

    return url;
}

const MAX_REDIRECTS = 5;

/**
 * fetch() that checks the URL and every redirect target with assertPublicUrl before requesting it.
 * Redirects are followed manually because fetch would otherwise follow them without the check.
 */
export async function fetchPublicUrl(raw: string, init: RequestInit = {}): Promise<Response> {
    let current = raw;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
        const url = await assertPublicUrl(current);
        const response = await fetch(url, { ...init, redirect: "manual" });

        const location = response.headers.get("location");
        if (response.status < 300 || response.status >= 400 || !location) {
            return response;
        }

        current = new URL(location, url).toString();
    }

    throw new UnsafeUrlError(`Too many redirects while fetching '${raw}'`);
}
