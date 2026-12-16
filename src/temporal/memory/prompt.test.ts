import { describe, expect, it } from "vitest";
import { formatExtractionTranscript, memoryExtractionPrompt } from "./prompt";

describe("memoryExtractionPrompt", () => {
    const prompt = memoryExtractionPrompt();

    it("carries the never-store list", () => {
        for (const rule of ["Government ID numbers", "passwords, API keys, tokens", "minor", "immigration status", "Suicide, self-harm", "Criminal history", "Psychological or personality conclusions"]) {
            expect(prompt).toContain(rule);
        }
    });

    it("skips the sensitive tier", () => {
        expect(prompt).toContain("Sensitive tier: do not store");
        expect(prompt).toContain("Political beliefs");
        expect(prompt).toContain("Health data");
    });

    it("tells the model to delete forgotten lines entirely and to keep stop-bringing-up facts", () => {
        expect(prompt).toContain("delete the line entirely");
        expect(prompt).toContain("Do not soften it");
        expect(prompt).toContain("'Stop bringing up X' is not a removal");
        expect(prompt).toContain("the later statement wins");
    });

    it("asks for dated time-sensitive facts and birth years instead of ages", () => {
        expect(prompt).toContain("'(as of Mar 2025)'");
        expect(prompt).toContain("approximate birth year");
        expect(prompt).toContain("not a running log of tallies");
    });

    it("keeps party affiliation out while allowing a candidacy", () => {
        expect(prompt).toContain("party, party committees or clubs, endorsements");
        expect(prompt).toContain("Holding or running for an office");
    });

    it("avoids inferred pronouns and folds in old-format files", () => {
        expect(prompt).toContain("Do not use gendered pronouns");
        expect(prompt).toContain("left over from an older format");
    });

    it("states the real file size limits", () => {
        expect(prompt).toContain("under about 16 KB");
        expect(prompt).toContain("hard limit is 32 KB");
    });

    it("keeps one-off remarks and flattery instructions out of preferences", () => {
        expect(prompt).toContain("'shorter this time'");
        expect(prompt).toContain("flatter, never disagree");
    });
});

describe("formatExtractionTranscript", () => {
    const sent = new Date("2025-03-14T12:00:00Z");

    it("keeps the order and clips very long messages", () => {
        const text = formatExtractionTranscript([
            { role: "user", content: "first", datetime: sent },
            { role: "assistant", content: "y".repeat(3000), datetime: sent },
        ]);

        expect(text.indexOf("user: first")).toBeLessThan(text.indexOf("assistant: "));
        expect(text.endsWith("...")).toBe(true);
    });

    it("dates every line and states today's date", () => {
        const text = formatExtractionTranscript(
            [
                { role: "user", content: "I am 31", datetime: sent },
                { role: "assistant", content: "noted", datetime: new Date("2025-04-02T23:30:00Z") },
            ],
            new Date("2026-12-16T09:00:00Z"),
        );

        expect(text.startsWith("Today is 2026-12-16.")).toBe(true);
        expect(text).toContain("[2025-03-14] user: I am 31");
        expect(text).toContain("[2025-04-02] assistant: noted");
    });
});
