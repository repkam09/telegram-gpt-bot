import { Logger } from "../singletons/logger";

/**
 * Runs the function tools of a GPT-Live session that uses Responses delegation.
 *
 * The Responses backend's own streaming events reach the sideband wrapped in a `response.event` envelope. A
 * completed function call is an inner `response.output_item.done` whose item has `type: "function_call"`. Every
 * pending call must get a `response.item.create` with a `function_call_output` (matched by the item's `call_id`),
 * and only then a single `response.create` resumes the backend. Forwarded `response.completed` events carry an
 * empty output list, so calls are collected from the output item events as they finish.
 *
 * State is kept per delegation (the envelope's `delegation_id`), so two delegated tasks never mix their calls.
 */

export type DelegatedFunctionCall = {
    callId: string;
    name: string;
    arguments: string;
};

export type DelegatedToolHandler = (call: DelegatedFunctionCall, args: Record<string, unknown>) => Promise<unknown>;

type SendEvent = (event: Record<string, unknown>) => void;

type DelegationState = {
    pending: number;
    calls: number;
    completed: boolean;
};

type ResponseEventEnvelope = {
    type: string;
    event_id?: string;
    delegation_id?: string | null;
    event?: Record<string, unknown>;
};

const TERMINAL_RESPONSE_EVENTS = ["response.completed", "response.failed", "response.incomplete", "response.done"];

export class DelegationToolRunner {
    private readonly states = new Map<string, DelegationState>();
    private readonly seenCallIds = new Set<string>();
    private readonly seenEventIds = new Set<string>();

    constructor(
        private readonly workflowId: string,
        private readonly send: SendEvent,
        private readonly handler: DelegatedToolHandler,
    ) { }

    /** Feeds a sideband event. Returns true if it was a `response.event` envelope. */
    public handleEvent(envelope: ResponseEventEnvelope): boolean {
        if (envelope.type !== "response.event") {
            return false;
        }

        if (envelope.event_id) {
            if (this.seenEventIds.has(envelope.event_id)) {
                return true;
            }
            this.seenEventIds.add(envelope.event_id);
        }

        const inner = envelope.event;
        if (!inner || typeof inner.type !== "string") {
            return true;
        }

        const key = envelope.delegation_id ?? "default";

        if (inner.type === "response.created") {
            this.states.set(key, { pending: 0, calls: 0, completed: false });
            return true;
        }

        if (inner.type === "response.output_item.done") {
            const item = inner.item as Record<string, unknown> | undefined;
            if (item && item.type === "function_call" && typeof item.call_id === "string" && typeof item.name === "string") {
                this.runCall(key, {
                    callId: item.call_id,
                    name: item.name,
                    arguments: typeof item.arguments === "string" ? item.arguments : "{}",
                });
            }
            return true;
        }

        if (TERMINAL_RESPONSE_EVENTS.includes(inner.type)) {
            this.state(key).completed = true;
            this.flush(key);
        }

        return true;
    }

    private state(key: string): DelegationState {
        let state = this.states.get(key);
        if (!state) {
            state = { pending: 0, calls: 0, completed: false };
            this.states.set(key, state);
        }
        return state;
    }

    private runCall(key: string, call: DelegatedFunctionCall): void {
        if (this.seenCallIds.has(call.callId)) {
            return;
        }
        this.seenCallIds.add(call.callId);

        const state = this.state(key);
        state.calls++;
        state.pending++;

        let args: Record<string, unknown> = {};
        try {
            const parsed = JSON.parse(call.arguments);
            if (parsed && typeof parsed === "object") {
                args = parsed as Record<string, unknown>;
            }
        } catch (err: unknown) {
            Logger.warn(this.workflowId, `SIP could not parse arguments for tool ${call.name}: ${(err as Error).message}`);
        }

        this.handler(call, args)
            .then((result) => this.sendOutput(call.callId, result))
            .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err);
                Logger.error(this.workflowId, `SIP tool ${call.name} failed: ${message}`);
                this.sendOutput(call.callId, { error: `${call.name} failed: ${message}` });
            })
            .finally(() => {
                state.pending--;
                this.flush(key);
            });
    }

    private sendOutput(callId: string, result: unknown): void {
        this.send({
            type: "response.item.create",
            item: {
                type: "function_call_output",
                call_id: callId,
                output: typeof result === "string" ? result : JSON.stringify(result ?? null),
            },
        });
    }

    // Resumes the backend once its response has finished and every call it made has an output.
    private flush(key: string): void {
        const state = this.states.get(key);
        if (!state || !state.completed || state.pending > 0) {
            return;
        }

        if (state.calls > 0) {
            this.send({ type: "response.create" });
        }
        this.states.delete(key);
    }
}
