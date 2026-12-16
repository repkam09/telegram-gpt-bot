import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, TEST_CHAT_ID, TestDatabase } from "../../tests/helpers/database";
import { createWorkflowId } from "../temporal/legacy/interface";
import { AudiobookRequest, EbookRequest, ListMyMediaRequests, SubtitleIssueReport } from "./MediaRequestTools";
import { sanitizeUrl } from "./lifeforce/LifeforceRequests";

const BASE_URL = "http://lifeforce.test";
const TOKEN = "test-token";
const workflowId = createWorkflowId("legacy", String(TEST_CHAT_ID));

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function record(overrides: Record<string, unknown> = {}) {
    return {
        id: "req_1",
        createdAt: "2026-12-15T00:00:00.000Z",
        updatedAt: "2026-12-15T00:00:00.000Z",
        type: "audiobook",
        title: "Project Hail Mary",
        author: "Andy Weir",
        details: null,
        sourceUrl: null,
        externalId: null,
        requestedBy: "Test User (@test_user)",
        requesterId: "legacy:0",
        source: "hennos",
        status: "open",
        ...overrides,
    };
}

describe("MediaRequestTools", () => {
    let testDb: TestDatabase;
    const fetchMock = vi.fn<typeof fetch>();

    beforeAll(async () => {
        testDb = await createTestDatabase();
    });

    afterAll(async () => {
        await testDb.cleanup();
    });

    beforeEach(async () => {
        await testDb.reset();
        fetchMock.mockReset();
        vi.stubGlobal("fetch", fetchMock);
        vi.stubEnv("LIFEFORCE_BASE_URL", `${BASE_URL}/`);
        vi.stubEnv("LIFEFORCE_AUTH_TOKEN", TOKEN);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function lastRequest(): { url: string; init: RequestInit; body: Record<string, unknown> | undefined } {
        const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
        return { url, init, body: init.body ? JSON.parse(init.body as string) : undefined };
    }

    describe("isEnabled", () => {
        it("requires both the Lifeforce base URL and auth token", () => {
            expect(AudiobookRequest.isEnabled()).toBe(true);

            vi.stubEnv("LIFEFORCE_AUTH_TOKEN", "");
            expect(AudiobookRequest.isEnabled()).toBe(false);
            expect(EbookRequest.isEnabled()).toBe(false);
            expect(SubtitleIssueReport.isEnabled()).toBe(false);
            expect(ListMyMediaRequests.isEnabled()).toBe(false);
        });
    });

    describe("audiobook_request", () => {
        it("creates a Lifeforce request with the resolved requester", async () => {
            fetchMock.mockResolvedValueOnce(jsonResponse({ error: false, data: record() }, 201));

            const [result] = await AudiobookRequest.callback(workflowId, {
                audiobookTitle: " Project Hail Mary ",
                audiobookAuthor: "Andy Weir",
                sourceUrl: "https://www.audible.com/pd/B08G9PRS1K",
                notes: "Ray Porter narration",
            }, {});

            expect(JSON.parse(result)).toEqual({ status: "requested", requestId: "req_1" });

            const { url, init, body } = lastRequest();
            expect(url).toBe(`${BASE_URL}/api/requests`);
            expect(init.method).toBe("POST");
            expect((init.headers as Record<string, string>).Authorization).toBe(TOKEN);
            expect(body).toEqual({
                source: "hennos",
                type: "audiobook",
                title: "Project Hail Mary",
                author: "Andy Weir",
                details: "Ray Porter narration",
                sourceUrl: "https://www.audible.com/pd/B08G9PRS1K",
                requestedBy: "Test User (@test_user)",
                requesterId: "legacy:0",
            });
        });

        it("validates required arguments without calling Lifeforce", async () => {
            const [result] = await AudiobookRequest.callback(workflowId, { audiobookTitle: "Dune" }, {});
            expect(JSON.parse(result)).toEqual({ error: "audiobookAuthor must be provided" });
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it("returns an error result when Lifeforce rejects the request", async () => {
            fetchMock.mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));

            const [result] = await AudiobookRequest.callback(workflowId, { audiobookTitle: "Dune", audiobookAuthor: "Frank Herbert" }, {});
            expect(JSON.parse(result)).toEqual({ error: "audiobook_request failed, the request could not be saved" });
        });
    });

    describe("ebook_request", () => {
        it("drops an invalid source URL rather than failing", async () => {
            fetchMock.mockResolvedValueOnce(jsonResponse({ error: false, data: record({ type: "ebook" }) }, 201));

            await EbookRequest.callback(workflowId, { ebookTitle: "Dune", ebookAuthor: "Frank Herbert", sourceUrl: "amazon" }, {});

            const { body } = lastRequest();
            expect(body?.type).toBe("ebook");
            expect(body?.sourceUrl).toBeUndefined();
        });
    });

    describe("subtitle_issue_report", () => {
        it("formats tv subtitle details and the external id", async () => {
            fetchMock.mockResolvedValueOnce(jsonResponse({ error: false, data: record({ type: "subtitle" }) }, 201));

            const [result] = await SubtitleIssueReport.callback(workflowId, {
                mediaTitle: "Severance",
                mediaType: "tv",
                season: "2",
                episode: "3",
                language: "English",
                problem: "About 2 seconds late",
                mediaId: "95396",
            }, {});

            expect(JSON.parse(result).status).toBe("requested");
            const { body } = lastRequest();
            expect(body).toMatchObject({
                type: "subtitle",
                title: "Severance",
                externalId: "tmdb:tv:95396",
                details: "Media type: tv\nSeason: 2\nEpisode: 3\nLanguage: English\nProblem: About 2 seconds late",
            });
        });

        it("ignores season and episode for movies", async () => {
            fetchMock.mockResolvedValueOnce(jsonResponse({ error: false, data: record({ type: "subtitle" }) }, 201));

            await SubtitleIssueReport.callback(workflowId, { mediaTitle: "Dune", mediaType: "movie", season: "1", problem: "No subtitles" }, {});

            expect(lastRequest().body?.details).toBe("Media type: movie\nProblem: No subtitles");
        });

        it("rejects an invalid media type", async () => {
            const [result] = await SubtitleIssueReport.callback(workflowId, { mediaTitle: "Dune", mediaType: "book", problem: "x" }, {});
            expect(JSON.parse(result)).toEqual({ error: "mediaType must be one of 'tv' or 'movie'" });
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("list_my_media_requests", () => {
        it("lists all requests for this requester", async () => {
            fetchMock.mockResolvedValueOnce(jsonResponse({ error: false, data: [record({ status: "done" })] }));

            const [result] = await ListMyMediaRequests.callback(workflowId, {}, {});

            const { url, init } = lastRequest();
            expect(init.method).toBe("GET");
            expect(url).toBe(`${BASE_URL}/api/requests?status=all&requesterId=legacy%3A0`);
            expect(JSON.parse(result)).toEqual({
                total: 1,
                requests: [{
                    type: "audiobook",
                    title: "Project Hail Mary",
                    author: "Andy Weir",
                    status: "done",
                    requestedAt: "2026-12-15T00:00:00.000Z",
                    updatedAt: "2026-12-15T00:00:00.000Z",
                }],
            });
        });
    });
});

describe("sanitizeUrl", () => {
    it("keeps http(s) URLs and drops everything else", () => {
        expect(sanitizeUrl("https://www.audible.com/pd/B08G9PRS1K")).toBe("https://www.audible.com/pd/B08G9PRS1K");
        expect(sanitizeUrl("javascript:alert(1)")).toBeUndefined();
        expect(sanitizeUrl("not a url")).toBeUndefined();
        expect(sanitizeUrl(undefined)).toBeUndefined();
    });
});

describe("idempotency", () => {
    it("runs the tools that create a Lifeforce request at most once, and lets the read-only list retry", () => {
        expect(EbookRequest.idempotent).toBe(false);
        expect(AudiobookRequest.idempotent).toBe(false);
        expect(SubtitleIssueReport.idempotent).toBe(false);
        expect(ListMyMediaRequests.idempotent).toBe(true);
    });
});
