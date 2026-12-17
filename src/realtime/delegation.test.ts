import { describe, expect, it, vi } from "vitest";
import { DelegationToolRunner } from "./delegation";

let eventCounter = 0;
const envelope = (inner: Record<string, unknown>, delegation_id = "del_1") => ({ type: "response.event", event_id: `evt_${++eventCounter}`, delegation_id, event: inner });
const functionCall = (call_id: string, name: string, args: Record<string, unknown> = {}) =>
    envelope({ type: "response.output_item.done", item: { type: "function_call", call_id, name, arguments: JSON.stringify(args), status: "completed" } });

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("DelegationToolRunner", () => {
    it("sends each output with the function call's own call_id, then one response.create", async () => {
        const sent: Record<string, unknown>[] = [];
        const handler = vi.fn(async (call: { name: string }, args: Record<string, unknown>) => ({ ran: call.name, args }));
        const runner = new DelegationToolRunner("wf", (event) => sent.push(event), handler);

        runner.handleEvent(envelope({ type: "response.created", response: { id: "resp_1" } }));
        runner.handleEvent(functionCall("call_a", "brave_search", { query: "news" }));
        runner.handleEvent(functionCall("call_b", "open_weather_map_lookup", { lat: 1, lon: 2 }));
        runner.handleEvent(envelope({ type: "response.completed", response: { id: "resp_1", output: [] } }));
        await flush();

        expect(handler).toHaveBeenCalledTimes(2);
        expect(handler.mock.calls[0][1]).toEqual({ query: "news" });
        expect(sent).toEqual([
            { type: "response.item.create", item: { type: "function_call_output", call_id: "call_a", output: JSON.stringify({ ran: "brave_search", args: { query: "news" } }) } },
            { type: "response.item.create", item: { type: "function_call_output", call_id: "call_b", output: JSON.stringify({ ran: "open_weather_map_lookup", args: { lat: 1, lon: 2 } }) } },
            { type: "response.create" },
        ]);
    });

    it("waits for slow tools before resuming the backend", async () => {
        const sent: Record<string, unknown>[] = [];
        let finish: (value: unknown) => void = () => undefined;
        const runner = new DelegationToolRunner("wf", (event) => sent.push(event), () => new Promise((resolve) => { finish = resolve; }));

        runner.handleEvent(envelope({ type: "response.created" }));
        runner.handleEvent(functionCall("call_slow", "brave_search"));
        runner.handleEvent(envelope({ type: "response.completed" }));
        await flush();
        expect(sent).toEqual([]);

        finish({ ok: true });
        await flush();
        expect(sent.map((event) => event.type)).toEqual(["response.item.create", "response.create"]);
    });

    it("turns a thrown error into a tool output instead of leaving the call pending", async () => {
        const sent: Record<string, unknown>[] = [];
        const runner = new DelegationToolRunner("wf", (event) => sent.push(event), async () => { throw new Error("boom"); });

        runner.handleEvent(functionCall("call_x", "brave_search"));
        runner.handleEvent(envelope({ type: "response.completed" }));
        await flush();

        expect(sent[0]).toMatchObject({ item: { call_id: "call_x", output: JSON.stringify({ error: "brave_search failed: boom" }) } });
        expect(sent[1]).toEqual({ type: "response.create" });
    });

    it("runs a replayed call only once", async () => {
        const handler = vi.fn(async () => ({}));
        const runner = new DelegationToolRunner("wf", () => undefined, handler);
        const call = functionCall("call_once", "brave_search");

        runner.handleEvent(call);
        runner.handleEvent(call);
        runner.handleEvent({ ...call, event_id: "another_event" });
        await flush();

        expect(handler).toHaveBeenCalledOnce();
    });

    it("does not send response.create for a response with no function calls", async () => {
        const sent: Record<string, unknown>[] = [];
        const runner = new DelegationToolRunner("wf", (event) => sent.push(event), async () => ({}));

        runner.handleEvent(envelope({ type: "response.created" }));
        runner.handleEvent(envelope({ type: "response.output_item.done", item: { type: "message" } }));
        runner.handleEvent(envelope({ type: "response.completed" }));
        await flush();

        expect(sent).toEqual([]);
    });

    it("ignores events that are not response envelopes", () => {
        const runner = new DelegationToolRunner("wf", () => undefined, async () => ({}));
        expect(runner.handleEvent({ type: "session.started" })).toBe(false);
    });
});
