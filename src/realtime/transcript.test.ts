import { describe, expect, it } from "vitest";
import { CallTranscript, MAX_TRANSCRIPT_CHARS, MAX_TRANSCRIPT_TURNS } from "./transcript";

const input = (event_id: string, delta: string, start_ms = 0, end_ms = start_ms) => ({ type: "session.input_transcript.delta", event_id, delta, start_ms, end_ms });
const output = (event_id: string, delta: string, start_ms = 0, end_ms = start_ms) => ({ type: "session.output_transcript.delta", event_id, delta, start_ms, end_ms });

describe("CallTranscript", () => {
    it("joins consecutive deltas from the same speaker into one turn", () => {
        const transcript = new CallTranscript();
        transcript.handleEvent(output("e1", "Hi, I'm ", 0, 400));
        transcript.handleEvent(output("e2", "Hennos.", 400, 900));
        transcript.handleEvent(input("e3", "What's the ", 1200, 1500));
        transcript.handleEvent(input("e4", "weather?", 1500, 2000));
        transcript.handleEvent(output("e5", "Let me check.", 2300, 2800));

        expect(transcript.getTurns()).toEqual([
            { speaker: "hennos", text: "Hi, I'm Hennos.", startMs: 0, endMs: 900 },
            { speaker: "caller", text: "What's the weather?", startMs: 1200, endMs: 2000 },
            { speaker: "hennos", text: "Let me check.", startMs: 2300, endMs: 2800 },
        ]);
        expect(transcript.hasCallerSpeech()).toBe(true);
    });

    it("drops events replayed on attach by event_id", () => {
        const transcript = new CallTranscript();
        transcript.handleEvent(input("e1", "Hello"));
        transcript.handleEvent(input("e1", "Hello"));

        expect(transcript.getTurns()).toHaveLength(1);
        expect(transcript.getTurns()[0].text).toBe("Hello");
    });

    it("keeps the caller's last words even though no completed event ever arrives", () => {
        const transcript = new CallTranscript();
        transcript.handleEvent(input("e1", "Remind me to call my"));

        expect(transcript.getTurns()[0]).toMatchObject({ speaker: "caller", text: "Remind me to call my" });
    });

    it("records tool calls as their own turns", () => {
        const transcript = new CallTranscript();
        transcript.handleEvent(input("e1", "Weather in Boston?", 0, 900));
        transcript.addToolCall("open_weather_map_lookup", "{\"lat\":42.36}");

        expect(transcript.stats()).toMatchObject({ callerTurns: 1, toolCalls: 1 });
        expect(transcript.getTurns()[1]).toMatchObject({ speaker: "tool", text: "open_weather_map_lookup({\"lat\":42.36})", startMs: 900 });
    });

    it("ignores other events and reports no caller speech for an empty call", () => {
        const transcript = new CallTranscript();

        expect(transcript.handleEvent({ type: "session.started" })).toBe(false);
        expect(transcript.hasCallerSpeech()).toBe(false);
    });

    it("caps the number of turns and characters", () => {
        const turns = new CallTranscript();
        for (let i = 0; i < MAX_TRANSCRIPT_TURNS + 10; i++) {
            turns.handleEvent(i % 2 === 0 ? input(`i${i}`, "a") : output(`o${i}`, "b"));
        }
        expect(turns.stats()).toMatchObject({ turns: MAX_TRANSCRIPT_TURNS, truncated: true });

        const chars = new CallTranscript();
        chars.handleEvent(input("big", "x".repeat(MAX_TRANSCRIPT_CHARS)));
        chars.handleEvent(input("more", "y"));
        expect(chars.stats()).toMatchObject({ characters: MAX_TRANSCRIPT_CHARS, truncated: true });
    });

    it("clear drops everything", () => {
        const transcript = new CallTranscript();
        transcript.handleEvent(input("e1", "secret stuff"));
        transcript.clear();

        expect(transcript.getTurns()).toEqual([]);
        expect(transcript.stats().characters).toBe(0);
    });
});
