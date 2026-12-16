import type { Contact } from "node-telegram-bot-api";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, TEST_CHAT_ID, TestDatabase } from "../../../tests/helpers/database";
import { createWorkflowId } from "../../temporal/legacy/interface";
import { cancelPhonePairing, getPairedPhoneNumber, pairPhoneNumber } from "../../realtime/pairing";
import { handlePhonePairingContact, phoneCommand } from "./phone";

const CHAT = String(TEST_CHAT_ID);
const FROM_ID = 12345;
const workflowId = createWorkflowId("legacy", CHAT);

function contact(overrides: Partial<Contact> = {}): Contact {
    return { phone_number: "15551234567", first_name: "Test", user_id: FROM_ID, ...overrides };
}

describe("phone pairing over Telegram", () => {
    let testDb: TestDatabase;

    beforeAll(async () => {
        testDb = await createTestDatabase();
    });

    beforeEach(async () => {
        await testDb.reset();
        cancelPhonePairing(CHAT);
    });

    afterAll(async () => {
        await testDb.cleanup();
    });

    it("/phone shows the share-contact button and starts pairing", async () => {
        const reply = await phoneCommand(workflowId, CHAT, "");
        expect(reply.replyMarkup).toMatchObject({ keyboard: [[{ request_contact: true }], [{ text: "/phone cancel" }]] });
        expect(reply.text).toContain("Pair your phone number");

        const paired = await handlePhonePairingContact(workflowId, CHAT, FROM_ID, contact({ phone_number: "+1 555 123 4567" }));
        expect(paired?.text).toContain("+1•••••4567");
        expect(paired?.replyMarkup).toEqual({ remove_keyboard: true });
        expect(await getPairedPhoneNumber(CHAT)).toBe("15551234567");
    });

    it("/phone mentions an existing pairing", async () => {
        await pairPhoneNumber(CHAT, "15551234567");
        const reply = await phoneCommand(workflowId, CHAT, "");
        expect(reply.text).toContain("+1•••••4567 is paired");
    });

    it("treats a contact as chat context when no pairing was started", async () => {
        expect(await handlePhonePairingContact(workflowId, CHAT, FROM_ID, contact())).toBeNull();
        expect(await getPairedPhoneNumber(CHAT)).toBeNull();
    });

    it("refuses someone else's contact and keeps the pairing open", async () => {
        await phoneCommand(workflowId, CHAT, "");

        const refused = await handlePhonePairingContact(workflowId, CHAT, FROM_ID, contact({ user_id: 999 }));
        expect(refused?.text).toContain("not your own contact");
        expect(await getPairedPhoneNumber(CHAT)).toBeNull();

        const paired = await handlePhonePairingContact(workflowId, CHAT, FROM_ID, contact());
        expect(paired?.text).toContain("Paired");
    });

    it("refuses a contact with no Telegram user (a plain phonebook entry)", async () => {
        await phoneCommand(workflowId, CHAT, "");
        const refused = await handlePhonePairingContact(workflowId, CHAT, FROM_ID, contact({ user_id: undefined }));
        expect(refused?.text).toContain("not your own contact");
    });

    it("/phone cancel stops a pairing in progress", async () => {
        await phoneCommand(workflowId, CHAT, "");
        const reply = await phoneCommand(workflowId, CHAT, "cancel");
        expect(reply.replyMarkup).toEqual({ remove_keyboard: true });
        expect(await handlePhonePairingContact(workflowId, CHAT, FROM_ID, contact())).toBeNull();
    });

    it("/phone remove unpairs", async () => {
        await pairPhoneNumber(CHAT, "15551234567");
        expect((await phoneCommand(workflowId, CHAT, "remove")).text).toContain("unpaired");
        expect(await getPairedPhoneNumber(CHAT)).toBeNull();
        expect((await phoneCommand(workflowId, CHAT, "remove")).text).toContain("no paired phone number");
    });

    it("explains usage for unknown arguments", async () => {
        expect((await phoneCommand(workflowId, CHAT, "bogus")).text).toContain("/phone remove");
    });
});
