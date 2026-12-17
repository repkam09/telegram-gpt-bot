import { createHmac, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { createTestDatabase, TEST_CHAT_ID, TestDatabase } from "../../tests/helpers/database";
import { pairPhoneNumber } from "./pairing";
import { HennosRealtime } from "./sip";

let sessionCounter = 0;
function freshEvent() {
    sessionCounter++;
    return { ...event, data: { ...event.data, session_id: `live_${sessionCounter}` } };
}

const SECRET_BYTES = randomBytes(32);
const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;

const event = {
    object: "event",
    id: "evt_123",
    type: "live.transport.incoming",
    created_at: Math.floor(Date.now() / 1000),
    data: { session_id: "live_abc", type: "sip", sip_headers: [{ name: "From", value: "\"Caller\" <sip:+15551234567@pstn.twilio.com>;tag=1" }] },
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
        createSession = vi.spyOn(HennosRealtime, "createLiveSIPSession").mockResolvedValue(undefined);
        rejectCall = vi.spyOn(HennosRealtime, "rejectCall").mockResolvedValue(undefined);
    });

    afterEach(() => {
        createSession.mockRestore();
        rejectCall.mockRestore();
    });

    it("accepts a signed call from a paired number and starts the session as that user", async () => {
        const incoming = freshEvent();
        const body = JSON.stringify(incoming);
        const res = await post(body, signedHeaders(body));

        expect(res.statusCode).toBe(200);
        expect(rejectCall).not.toHaveBeenCalled();
        expect(createSession).toHaveBeenCalledWith(JSON.stringify({ platform: "sip", chatId: String(TEST_CHAT_ID), type: "realtime" }), incoming.data);
    });

    it("accepts the deprecated live.call.incoming event too", async () => {
        const incoming = { ...freshEvent(), type: "live.call.incoming" };
        const body = JSON.stringify(incoming);
        const res = await post(body, signedHeaders(body));

        expect(res.statusCode).toBe(200);
        expect(createSession).toHaveBeenCalledOnce();
    });

    it("handles a redelivered webhook for the same session only once", async () => {
        const body = JSON.stringify(freshEvent());
        await post(body, signedHeaders(body));
        const res = await post(body, signedHeaders(body));

        expect(res.body).toEqual({ status: "duplicate" });
        expect(createSession).toHaveBeenCalledOnce();
    });

    it("acknowledges and ignores realtime.call.incoming, since calls are answered through GPT-Live", async () => {
        const body = JSON.stringify({ ...event, type: "realtime.call.incoming", data: { call_id: "rtc_abc", sip_headers: event.data.sip_headers } });
        const res = await post(body, signedHeaders(body));

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ status: "ignored" });
        expect(createSession).not.toHaveBeenCalled();
        expect(rejectCall).not.toHaveBeenCalled();
    });

    it("declines a signed call from an unpaired number without starting a session", async () => {
        const fresh = freshEvent();
        const unpaired = { ...fresh, data: { ...fresh.data, sip_headers: [{ name: "From", value: "<sip:+15550000000@pstn.twilio.com>" }] } };
        const body = JSON.stringify(unpaired);
        const res = await post(body, signedHeaders(body));

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ status: "rejected" });
        expect(rejectCall).toHaveBeenCalledWith(fresh.data.session_id);
        expect(createSession).not.toHaveBeenCalled();
    });

    it("declines a signed call whose paired user is no longer whitelisted", async () => {
        await testDb.db.user.update({ where: { chatId: BigInt(TEST_CHAT_ID) }, data: { whitelisted: false } });
        const incoming = freshEvent();
        const body = JSON.stringify(incoming);
        await post(body, signedHeaders(body));

        expect(rejectCall).toHaveBeenCalledWith(incoming.data.session_id);
        expect(createSession).not.toHaveBeenCalled();
    });

    it("answers 500 when accepting the session fails", async () => {
        createSession.mockRejectedValueOnce(new Error("decision_already_made"));
        const body = JSON.stringify(freshEvent());
        const res = await post(body, signedHeaders(body));

        expect(res.statusCode).toBe(500);
    });

    it("rejects a request without signature headers", async () => {
        const res = await post(JSON.stringify(event), { "content-type": "application/json" });

        expect(res.statusCode).toBe(401);
        expect(createSession).not.toHaveBeenCalled();
    });

    it("rejects a body that was changed after signing", async () => {
        const body = JSON.stringify(event);
        const tampered = JSON.stringify({ ...event, data: { ...event.data, session_id: "live_other" } });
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

describe("HennosRealtime.acceptSession", () => {
    it("accepts as a GPT-Live session with a greeting and delegated tools", () => {
        vi.stubEnv("OPENAI_LIVE_MODEL", "gpt-live-1");
        vi.stubEnv("OPENAI_LIVE_DELEGATION_MODEL", "gpt-5.4-mini");
        const session = HennosRealtime.acceptSession();

        expect(session.type).toBe("live");
        expect(session.model).toBe("gpt-live-1");
        expect(session.instructions).toContain("Hennos");
        expect(session.input?.[0]).toMatchObject({ role: "developer" });
        expect(session.delegation).toMatchObject({ type: "responses", responses: { model: "gpt-5.4-mini" } });

        const names = (session.delegation as { responses: { tools: { name: string }[] } }).responses.tools.map((tool) => tool.name);
        expect(names).toEqual(["terminate_session", "brave_search", "open_weather_map_lookup"]);
    });
});
