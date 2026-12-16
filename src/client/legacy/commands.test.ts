import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, TEST_CHAT_ID, TestDatabase } from "../../../tests/helpers/database";
import { createWorkflowId } from "../../temporal/legacy/interface";
import { MemoryFileStore } from "../../tools/memory/MemoryFileStore";
import { parseCommand, runCommand } from "./commands";
import { getStartMessage } from "./static";

const OTHER_CHAT_ID = 42;
const workflowId = createWorkflowId("legacy", String(TEST_CHAT_ID));

function run(text: string): Promise<string> {
    const command = parseCommand(text);
    if (!command) {
        throw new Error(`not a command: ${text}`);
    }
    return runCommand(workflowId, command);
}

describe("parseCommand", () => {
    it("parses the name and arguments", () => {
        expect(parseCommand("/forget profile.md")).toEqual({ name: "forget", args: "profile.md" });
        expect(parseCommand("/Reset")).toEqual({ name: "reset", args: "" });
    });

    it("strips a bot username suffix", () => {
        expect(parseCommand("/memory@HennosBot people/alex.md")).toEqual({ name: "memory", args: "people/alex.md" });
    });

    it("returns null for text that is not a command", () => {
        expect(parseCommand("hello /memory")).toBeNull();
    });
});

describe("runCommand", () => {
    let testDb: TestDatabase;

    beforeAll(async () => {
        testDb = await createTestDatabase();
    });

    afterAll(async () => {
        await testDb?.cleanup();
    });

    beforeEach(async () => {
        await testDb.reset();
    });

    async function addMessages(chatId: number, count: number) {
        for (let i = 0; i < count; i++) {
            await testDb.db.messages.create({ data: { chatId, role: "user", content: `message ${i}`, from: chatId } });
        }
    }

    describe("/reset", () => {
        it("asks for confirmation and deletes nothing without it", async () => {
            await addMessages(TEST_CHAT_ID, 3);

            const reply = await run("/reset");

            expect(reply).toContain("3 messages");
            expect(reply).toContain("/reset confirm");
            expect(await testDb.db.messages.count()).toBe(3);
        });

        it("deletes only this chat's messages when confirmed, and keeps memories", async () => {
            vi.stubEnv("HENNOS_MEMORY_ENABLED", "true");
            await addMessages(TEST_CHAT_ID, 3);
            await addMessages(OTHER_CHAT_ID, 2);
            await new MemoryFileStore(String(TEST_CHAT_ID), testDb.db).create("/memories/profile.md", "Name: Test");

            const reply = await run("/reset confirm");

            expect(reply).toContain("3 messages deleted");
            expect(await testDb.db.messages.count({ where: { chatId: TEST_CHAT_ID } })).toBe(0);
            expect(await testDb.db.messages.count({ where: { chatId: OTHER_CHAT_ID } })).toBe(2);
            expect(await testDb.db.memoryFile.count()).toBe(1);
        });

        it("does not mention memories while memory is hidden", async () => {
            await addMessages(TEST_CHAT_ID, 2);

            expect(await run("/reset")).not.toContain("/memory");
            const reply = await run("/reset confirm");
            expect(reply).toBe("Conversation history cleared (2 messages deleted).");
        });

        it("says so when there is nothing to clear", async () => {
            expect(await run("/reset")).toContain("no conversation history");
        });
    });

    describe("/memory", () => {
        beforeEach(() => {
            vi.stubEnv("HENNOS_MEMORY_ENABLED", "true");
        });

        it("says when there are no memories", async () => {
            expect(await run("/memory")).toContain("not saved any memories");
        });

        it("lists files with their descriptions", async () => {
            const store = new MemoryFileStore(String(TEST_CHAT_ID), testDb.db);
            await store.create("/memories/profile.md", "---\ndescription: Basic facts\n---\nName: Test");
            await store.create("/memories/people/alex.md", "Alex is a friend");

            const reply = await run("/memory");

            expect(reply).toContain("2 memory files");
            expect(reply).toContain("`/memories/profile.md`: Basic facts");
            expect(reply).toContain("`/memories/people/alex.md`");
        });

        it("shows one file without its frontmatter, accepting a path relative to /memories", async () => {
            await new MemoryFileStore(String(TEST_CHAT_ID), testDb.db).create("/memories/profile.md", "---\ndescription: Basic facts\n---\nName: Test");

            const reply = await run("/memory profile.md");

            expect(reply).toContain("/memories/profile.md");
            expect(reply).toContain("Name: Test");
            expect(reply).not.toContain("description:");
        });

        it("does not show another chat's files", async () => {
            await new MemoryFileStore(String(OTHER_CHAT_ID), testDb.db).create("/memories/profile.md", "secret");
            expect(await run("/memory profile.md")).toContain("There is no memory file");
        });
    });

    describe("/forget", () => {
        beforeEach(() => {
            vi.stubEnv("HENNOS_MEMORY_ENABLED", "true");
        });

        it("explains its usage without arguments", async () => {
            expect(await run("/forget")).toContain("/forget all");
        });

        it("deletes one file", async () => {
            const store = new MemoryFileStore(String(TEST_CHAT_ID), testDb.db);
            await store.create("/memories/profile.md", "Name: Test");
            await store.create("/memories/preferences.md", "Likes tea");

            expect(await run("/forget profile.md")).toBe("Deleted /memories/profile.md.");
            expect((await store.listFiles()).map((file) => file.path)).toEqual(["/memories/preferences.md"]);
        });

        it("reports a missing file", async () => {
            expect(await run("/forget nothing.md")).toContain("There is no memory file");
        });

        it("asks for confirmation before deleting everything, then deletes only this chat's files", async () => {
            await new MemoryFileStore(String(TEST_CHAT_ID), testDb.db).create("/memories/profile.md", "Name: Test");
            await new MemoryFileStore(String(OTHER_CHAT_ID), testDb.db).create("/memories/profile.md", "Other");

            expect(await run("/forget all")).toContain("/forget all confirm");
            expect(await testDb.db.memoryFile.count()).toBe(2);

            expect(await run("/forget all confirm")).toBe("Deleted 1 memory file.");
            expect(await testDb.db.memoryFile.count({ where: { chatId: String(OTHER_CHAT_ID) } })).toBe(1);
            expect(await testDb.db.memoryFile.count({ where: { chatId: String(TEST_CHAT_ID) } })).toBe(0);
        });
    });

    describe("while HENNOS_MEMORY_ENABLED is off", () => {
        it("treats /memory and /forget as unknown and touches no files", async () => {
            await new MemoryFileStore(String(TEST_CHAT_ID), testDb.db).create("/memories/profile.md", "Name: Test");

            expect(await run("/memory")).toBe("Unknown Command: /memory");
            expect(await run("/memory profile.md")).toBe("Unknown Command: /memory");
            expect(await run("/forget all confirm")).toBe("Unknown Command: /forget");
            expect(await testDb.db.memoryFile.count()).toBe(1);
        });

        it("leaves the memory commands out of the help text", async () => {
            expect(getStartMessage()).not.toContain("/memory");
            expect(await run("/help")).toContain("/reset");

            vi.stubEnv("HENNOS_MEMORY_ENABLED", "true");
            expect(getStartMessage()).toContain("/memory");
        });
    });

    describe("/phone", () => {
        it("is unknown and left out of the help text while SIP is not configured", async () => {
            expect(await run("/phone")).toBe("Unknown Command: /phone");
            expect(getStartMessage()).not.toContain("/phone");
        });

        it("is offered once the API and SIP webhook secret are set", async () => {
            vi.stubEnv("HENNOS_API_ENABLED", "true");
            vi.stubEnv("OPENAI_WEBHOOK_SECRET", "whsec_test");
            expect(await run("/phone remove")).toBe("You have no paired phone number.");
            expect(getStartMessage()).toContain("/phone pairs your phone number");
        });
    });

    it("rejects unknown commands", async () => {
        expect(await run("/settings")).toBe("Unknown Command: /settings");
    });
});
