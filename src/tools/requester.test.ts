import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, TEST_CHAT_ID, TestDatabase } from "../../tests/helpers/database";
import { createWorkflowId } from "../temporal/legacy/interface";
import { resolveRequester, resolveRequesterName } from "./requester";

describe("resolveRequester", () => {
    let testDb: TestDatabase;
    const workflowId = createWorkflowId("legacy", String(TEST_CHAT_ID));

    beforeAll(async () => {
        testDb = await createTestDatabase();
    });

    afterAll(async () => {
        await testDb.cleanup();
    });

    beforeEach(async () => {
        await testDb.reset();
    });

    async function updateUser(data: { preferredName?: string | null; firstName?: string; lastName?: string | null; username?: string | null }) {
        await testDb.db.user.update({ where: { chatId: BigInt(TEST_CHAT_ID) }, data });
    }

    it("uses first and last name with the username", async () => {
        expect(await resolveRequester(workflowId)).toEqual({ requestedBy: "Test User (@test_user)", requesterId: "legacy:0" });
    });

    it("prefers the user's preferred name", async () => {
        await updateUser({ preferredName: "Tester", username: null });
        expect(await resolveRequesterName(workflowId)).toBe("Tester");
    });

    it("falls back to the username when there is no usable name", async () => {
        await updateUser({ preferredName: "  ", firstName: "", lastName: null });
        expect(await resolveRequesterName(workflowId)).toBe("@test_user");
    });

    it("falls back to the platform and chat id for unknown users", async () => {
        expect(await resolveRequester(createWorkflowId("webhook", "424242"))).toEqual({
            requestedBy: "webhook chat 424242",
            requesterId: "webhook:424242",
        });
    });

    it("falls back to the raw workflow id when it cannot be parsed", async () => {
        expect(await resolveRequester("not-a-workflow-id")).toEqual({
            requestedBy: "not-a-workflow-id",
            requesterId: "not-a-workflow-id",
        });
    });
});
