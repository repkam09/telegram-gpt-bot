import { afterEach, describe, expect, it, vi } from "vitest";

const lookup = vi.fn();
vi.mock("node:dns/promises", () => ({ lookup: (...args: unknown[]) => lookup(...args) }));

import { assertPublicUrl, fetchPublicUrl, isBlockedAddress, UnsafeUrlError } from "./network";

describe("isBlockedAddress", () => {
    it.each([
        "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
        "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
        "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
        "not-an-ip",
    ])("blocks %s", (address) => {
        expect(isBlockedAddress(address)).toBe(true);
    });

    it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("allows %s", (address) => {
        expect(isBlockedAddress(address)).toBe(false);
    });
});

describe("assertPublicUrl", () => {
    afterEach(() => {
        lookup.mockReset();
    });

    it("allows an http(s) URL whose host resolves only to public addresses", async () => {
        lookup.mockResolvedValue([{ address: "93.184.215.14", family: 4 }, { address: "2606:2800:21f:cb07::1", family: 6 }]);
        await expect(assertPublicUrl("https://example.com/page")).resolves.toBeInstanceOf(URL);
    });

    it("rejects a host with any private address among its answers", async () => {
        lookup.mockResolvedValue([{ address: "93.184.215.14", family: 4 }, { address: "10.0.0.5", family: 4 }]);
        await expect(assertPublicUrl("https://mixed.example.com")).rejects.toBeInstanceOf(UnsafeUrlError);
    });

    it("rejects localhost by resolution", async () => {
        lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
        await expect(assertPublicUrl("http://localhost:4000/")).rejects.toThrow(/private or reserved/);
    });

    it.each([
        "http://127.0.0.1:7233/",
        "http://[::1]/",
        "http://169.254.169.254/latest/meta-data/",
        "http://2130706433/", // 127.0.0.1 as a single number
        "http://0x7f.1/",
    ])("rejects the IP literal URL %s without a DNS lookup", async (url) => {
        await expect(assertPublicUrl(url)).rejects.toBeInstanceOf(UnsafeUrlError);
        expect(lookup).not.toHaveBeenCalled();
    });

    it.each(["file:///etc/passwd", "ftp://example.com/", "javascript:alert(1)", "not a url"])("rejects %s", async (url) => {
        await expect(assertPublicUrl(url)).rejects.toBeInstanceOf(UnsafeUrlError);
    });

    it("rejects a host that does not resolve", async () => {
        lookup.mockRejectedValue(new Error("ENOTFOUND"));
        await expect(assertPublicUrl("https://nope.invalid")).rejects.toThrow(/Unable to resolve/);
    });
});

describe("fetchPublicUrl", () => {
    afterEach(() => {
        lookup.mockReset();
        vi.unstubAllGlobals();
    });

    it("refuses to follow a redirect to a private address", async () => {
        lookup.mockResolvedValue([{ address: "93.184.215.14", family: 4 }]);
        const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://127.0.0.1:4000/admin" } }));
        vi.stubGlobal("fetch", fetchMock);

        await expect(fetchPublicUrl("https://example.com/")).rejects.toBeInstanceOf(UnsafeUrlError);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
    });

    it("follows a redirect to another public address", async () => {
        lookup.mockResolvedValue([{ address: "93.184.215.14", family: 4 }]);
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: "/moved" } }))
            .mockResolvedValueOnce(new Response("hello", { status: 200 }));
        vi.stubGlobal("fetch", fetchMock);

        const response = await fetchPublicUrl("https://example.com/start");
        expect(await response.text()).toBe("hello");
        expect(String(fetchMock.mock.calls[1][0])).toBe("https://example.com/moved");
    });
});
