import { createHmac, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { createTestDatabase, TEST_CHAT_ID, TestDatabase } from "../../tests/helpers/database";
import { pairPhoneNumber } from "./pairing";
import { HennosRealtime } from "./sip";

const SECRET_BYTES = randomBytes(32);
const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;

const event = {
    object: "event",
    id: "evt_123",
    type: "realtime.call.incoming",
    created_at: Math.floor(Date.now() / 1000),
    data: { call_id: "rtc_abc", sip_headers: [{ name: "From", value: "\"Caller\" <sip:+15551234567@pstn.twilio.com>;tag=1" }] },
};

// Signs the way OpenAI does (standard-webhooks): HMAC-SHA256 over "id.timestamp.body" with the decoded secret.
function signedHeaders(body: string, timestamp = Math.floor(Date.now() / 1000), secret = SECRET_BYTES) {
    const id = "msg_1";
    const signature = createHmac("sha256", secret).update(`${id}.${timestamp}.${body}`).digest("base64");
    return {
        "webhook-id": id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": `v1,${signature}`,
        "content-type": "application/json",
    };
}

function mockResponse() {
    const res = {
        statusCode: 200,
        body: undefined as unknown,
        status(code: number) {
            res.statusCode = code;
            return res;
        },
        send(body: unknown) {
            res.body = body;
            return res;
        },
        json(body: unknown) {
            res.body = body;
            return res;
        },
    };
    return res;
}

async function post(body: string, headers: Record<string, string>) {
    const res = mockResponse();
    await HennosRealtime.middleware()({ body, headers } as unknown as Request, res as unknown as Response);
    return res;
}

describe("HennosRealtime.middleware", () => {
    let testDb: TestDatabase;
    let createSession: ReturnType<typeof vi.spyOn>;
    let rejectCall: ReturnType<typeof vi.spyOn>;

    beforeAll(async () => {
        testDb = await createTestDatabase();
    });

    afterAll(async () => {
        await testDb.cleanup();
    });

    beforeEach(async () => {
        await testDb.reset();
        await pairPhoneNumber(String(TEST_CHAT_ID), "15551234567");
        vi.stubEnv("OPENAI_API_KEY", "test-key");
        vi.stubEnv("OPENAI_WEBHOOK_SECRET", SECRET);
        createSession = vi.spyOn(HennosRealtime, "createRealtimeSIPSession").mockResolvedValue(undefined);
        rejectCall = vi.spyOn(HennosRealtime, "rejectCall").mockResolvedValue(undefined);
    });

    afterEach(() => {
        createSession.mockRestore();
        rejectCall.mockRestore();
    });

    it("accepts a signed call from a paired number and starts the session as that user", async () => {
        const body = JSON.stringify(event);
        const res = await post(body, signedHeaders(body));

        expect(res.statusCode).toBe(200);
        expect(rejectCall).not.toHaveBeenCalled();
        expect(createSession).toHaveBeenCalledWith(JSON.stringify({ platform: "sip", chatId: String(TEST_CHAT_ID), type: "realtime" }), event.data);
    });

    it("declines a signed call from an unpaired number without starting a session", async () => {
        const unpaired = { ...event, data: { ...event.data, sip_headers: [{ name: "From", value: "<sip:+15550000000@pstn.twilio.com>" }] } };
        const body = JSON.stringify(unpaired);
        const res = await post(body, signedHeaders(body));

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ status: "rejected" });
        expect(rejectCall).toHaveBeenCalledWith("rtc_abc");
        expect(createSession).not.toHaveBeenCalled();
    });

    it("declines a signed call whose paired user is no longer whitelisted", async () => {
        await testDb.db.user.update({ where: { chatId: BigInt(TEST_CHAT_ID) }, data: { whitelisted: false } });
        const body = JSON.stringify(event);
        await post(body, signedHeaders(body));

        expect(rejectCall).toHaveBeenCalledWith("rtc_abc");
        expect(createSession).not.toHaveBeenCalled();
    });

    it("rejects a request without signature headers", async () => {
        const res = await post(JSON.stringify(event), { "content-type": "application/json" });

        expect(res.statusCode).toBe(401);
        expect(createSession).not.toHaveBeenCalled();
    });

    it("rejects a body that was changed after signing", async () => {
        const body = JSON.stringify(event);
        const tampered = JSON.stringify({ ...event, data: { ...event.data, call_id: "rtc_other" } });
        const res = await post(tampered, signedHeaders(body));

        expect(res.statusCode).toBe(401);
        expect(createSession).not.toHaveBeenCalled();
    });

    it("rejects a request signed with a different secret", async () => {
        const body = JSON.stringify(event);
        const res = await post(body, signedHeaders(body, undefined, randomBytes(32)));

        expect(res.statusCode).toBe(401);
    });

    it("rejects a stale timestamp", async () => {
        const body = JSON.stringify(event);
        const res = await post(body, signedHeaders(body, Math.floor(Date.now() / 1000) - 3600));

        expect(res.statusCode).toBe(401);
    });

    it("refuses every request when no webhook secret is configured", async () => {
        vi.stubEnv("OPENAI_WEBHOOK_SECRET", "");
        const body = JSON.stringify(event);
        const res = await post(body, signedHeaders(body));

        expect(res.statusCode).toBe(503);
        expect(createSession).not.toHaveBeenCalled();
    });

    it("rejects other signed event types", async () => {
        const body = JSON.stringify({ ...event, type: "response.completed" });
        const res = await post(body, signedHeaders(body));

        expect(res.statusCode).toBe(400);
        expect(createSession).not.toHaveBeenCalled();
    });
});
