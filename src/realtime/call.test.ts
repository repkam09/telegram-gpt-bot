import { describe, expect, it, vi } from "vitest";
import { LiveCall } from "./sip";

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

function liveCall() {
    const sent: Record<string, unknown>[] = [];
    const hangup = vi.fn(async () => undefined);
    const call = new LiveCall("wf", "live_1", (event) => sent.push(event), hangup);
    return { call, sent, hangup };
}

describe("LiveCall", () => {
    it("collects transcripts from the sideband and finalizes once on session.closed", () => {
        const { call } = liveCall();
        call.handleMessage(JSON.stringify({ type: "session.input_transcript.delta", event_id: "e1", delta: "Hi", start_ms: 0, end_ms: 100 }));
        expect(call.transcript.hasCallerSpeech()).toBe(true);

        call.handleMessage(JSON.stringify({ type: "session.closed", event_id: "e2", reason: "remote_hangup", usage: { seconds: 12 } }));
        expect(call.isFinalized).toBe(true);
        // The transcript is dropped once the call ends.
        expect(call.transcript.getTurns()).toEqual([]);

        call.finalize("socket_closed_1000");
        expect(call.isFinalized).toBe(true);
    });

    it("hangs up after answering terminate_session", async () => {
        const { call, sent, hangup } = liveCall();
        call.handleMessage(JSON.stringify({ type: "response.event", event_id: "e1", delegation_id: "d1", event: { type: "response.output_item.done", item: { type: "function_call", call_id: "call_end", name: "terminate_session", arguments: "{\"reason\":\"goodbye\"}" } } }));
        call.handleMessage(JSON.stringify({ type: "response.event", event_id: "e2", delegation_id: "d1", event: { type: "response.completed" } }));
        await flush();

        expect(sent[0]).toMatchObject({ type: "response.item.create", item: { call_id: "call_end" } });
        expect(hangup).toHaveBeenCalledOnce();
        expect(call.transcript.stats().toolCalls).toBe(1);
    });

    it("answers an unknown tool with an error output", async () => {
        const { call, sent } = liveCall();
        call.handleMessage(JSON.stringify({ type: "response.event", event_id: "e1", event: { type: "response.output_item.done", item: { type: "function_call", call_id: "call_u", name: "nope", arguments: "{}" } } }));
        call.handleMessage(JSON.stringify({ type: "response.event", event_id: "e2", event: { type: "response.completed" } }));
        await flush();

        expect(sent[0]).toMatchObject({ item: { call_id: "call_u", output: JSON.stringify({ error: "Unknown function call 'nope'" }) } });
    });

    it("ignores messages that are not JSON", () => {
        const { call } = liveCall();
        expect(() => call.handleMessage("not json")).not.toThrow();
    });
});
