import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, TEST_CHAT_ID, TestDatabase } from "../../tests/helpers/database";
import {
    callerNumberFromSipHeaders,
    consumePendingPhonePairing,
    getPairedPhoneNumber,
    maskPhoneNumber,
    normalizePhoneNumber,
    pairPhoneNumber,
    PAIRING_WINDOW_MS,
    phoneNumberFromSipHeaderValue,
    resolveSipCaller,
    startPhonePairing,
    unpairPhoneNumbers,
} from "./pairing";

const CHAT = String(TEST_CHAT_ID);

describe("normalizePhoneNumber", () => {
    it("keeps only digits", () => {
        expect(normalizePhoneNumber("+1 (555) 123-4567")).toBe("15551234567");
        expect(normalizePhoneNumber("15551234567")).toBe("15551234567");
    });

    it("rejects values that cannot be E.164 numbers", () => {
        expect(normalizePhoneNumber("anonymous")).toBeNull();
        expect(normalizePhoneNumber("123")).toBeNull();
        expect(normalizePhoneNumber("1234567890123456")).toBeNull();
        expect(normalizePhoneNumber(undefined)).toBeNull();
    });
});

describe("SIP caller number", () => {
    it("reads the user part of sip and tel URIs", () => {
        expect(phoneNumberFromSipHeaderValue("\"Mark\" <sip:+15551234567@pstn.twilio.com>;tag=8812")).toBe("15551234567");
        expect(phoneNumberFromSipHeaderValue("sip:+15551234567@sip.example.com")).toBe("15551234567");
        expect(phoneNumberFromSipHeaderValue("<tel:+15551234567>")).toBe("15551234567");
    });

    it("ignores digits outside the user part", () => {
        expect(phoneNumberFromSipHeaderValue("<sip:anonymous@10.0.0.12:5060>")).toBeNull();
    });

    it("prefers P-Asserted-Identity and falls back to From, case-insensitively", () => {
        expect(callerNumberFromSipHeaders([
            { name: "From", value: "<sip:+15550000000@example.com>" },
            { name: "P-Asserted-Identity", value: "<sip:+15551234567@example.com>" },
        ])).toBe("15551234567");
        expect(callerNumberFromSipHeaders([
            { name: "p-asserted-identity", value: "<sip:anonymous@example.com>" },
            { name: "from", value: "<sip:+15551234567@example.com>" },
        ])).toBe("15551234567");
        expect(callerNumberFromSipHeaders([{ name: "User-Agent", value: "Twilio Gateway" }])).toBeNull();
        expect(callerNumberFromSipHeaders(undefined)).toBeNull();
    });
});

describe("pending pairing", () => {
    it("is consumed once, within the window", () => {
        startPhonePairing("7", 1000);
        expect(consumePendingPhonePairing("7", 2000)).toBe(true);
        expect(consumePendingPhonePairing("7", 2000)).toBe(false);
    });

    it("expires", () => {
        startPhonePairing("8", 1000);
        expect(consumePendingPhonePairing("8", 1000 + PAIRING_WINDOW_MS + 1)).toBe(false);
    });

    it("is never pending for a chat that did not start one", () => {
        expect(consumePendingPhonePairing("9")).toBe(false);
    });
});

describe("maskPhoneNumber", () => {
    it("shows only the country code and last four digits", () => {
        expect(maskPhoneNumber("15551234567")).toBe("+1•••••4567");
        expect(maskPhoneNumber("447700900123")).toBe("+44•••••0123");
    });
});

describe("pairing store", () => {
    let testDb: TestDatabase;

    beforeAll(async () => {
        testDb = await createTestDatabase();
    });

    beforeEach(async () => {
        await testDb.reset();
    });

    afterAll(async () => {
        await testDb.cleanup();
    });

    it("pairs, replaces and unpairs a chat's number", async () => {
        await pairPhoneNumber(CHAT, "15551234567");
        expect(await getPairedPhoneNumber(CHAT)).toBe("15551234567");

        await pairPhoneNumber(CHAT, "15557654321");
        expect(await testDb.db.phonePairing.count({ where: { chatId: BigInt(CHAT) } })).toBe(1);
        expect(await getPairedPhoneNumber(CHAT)).toBe("15557654321");

        expect(await unpairPhoneNumbers(CHAT)).toBe(1);
        expect(await getPairedPhoneNumber(CHAT)).toBeNull();
    });

    it("moves a number to the chat that paired it last", async () => {
        await pairPhoneNumber("42", "15551234567");
        await pairPhoneNumber(CHAT, "15551234567");

        expect(await getPairedPhoneNumber("42")).toBeNull();
        expect(await getPairedPhoneNumber(CHAT)).toBe("15551234567");
    });

    describe("resolveSipCaller", () => {
        const headers = [{ name: "From", value: "<sip:+15551234567@example.com>" }];

        it("accepts a paired number of a whitelisted user", async () => {
            await pairPhoneNumber(CHAT, "15551234567");
            expect(await resolveSipCaller(headers)).toEqual({ ok: true, chatId: CHAT, phoneNumber: "15551234567" });
        });

        it("declines a call without a caller number", async () => {
            expect(await resolveSipCaller([{ name: "From", value: "<sip:anonymous@example.com>" }])).toEqual({ ok: false, reason: "no_caller_number" });
        });

        it("declines an unpaired number", async () => {
            expect(await resolveSipCaller(headers)).toMatchObject({ ok: false, reason: "not_paired" });
        });

        it("declines a paired number whose user is not whitelisted", async () => {
            await testDb.db.user.create({ data: { chatId: 42n, firstName: "Spam", whitelisted: false } });
            await pairPhoneNumber("42", "15551234567");
            expect(await resolveSipCaller(headers)).toMatchObject({ ok: false, reason: "not_whitelisted" });

            vi.stubEnv("HENNOS_DEVELOPMENT_MODE", "true");
            expect(await resolveSipCaller(headers)).toMatchObject({ ok: true, chatId: "42" });
        });

        it("declines a paired number with no user row", async () => {
            await pairPhoneNumber("43", "15551234567");
            expect(await resolveSipCaller(headers)).toMatchObject({ ok: false, reason: "not_whitelisted" });
        });
    });
});
