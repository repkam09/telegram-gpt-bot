import OpenAI from "openai";
import type { FunctionTool } from "openai/resources/live/live";
import type { SessionAcceptParams } from "openai/resources/live/sessions";
import { Request, Response } from "express";
import { WebSocket } from "ws";
import { Config } from "../singletons/config";
import { Logger } from "../singletons/logger";
import { TerminateCall } from "./terminate";
import { RealtimeBraveSearch } from "./brave";
import { RealtimeWeatherLookup } from "./weather";
import { maskPhoneNumber, resolveSipCaller } from "./pairing";
import { CallTranscript } from "./transcript";
import { DelegatedFunctionCall, DelegationToolRunner } from "./delegation";
import { ToolCallFunctionArgs } from "../tools/BaseTool";

/**
 * Inbound SIP calls on OpenAI's GPT-Live session API.
 *
 * OpenAI posts `live.transport.incoming` (or the deprecated `live.call.incoming`) to the webhook. A paired, whitelisted
 * caller's session is accepted with `live.sessions.accept`; tools run through Responses delegation; the call is
 * observed through the sideband WebSocket, which carries both transcripts and `session.closed` at the end.
 */

export function createWorkflowId(platform: string, chatId: string): string {
    const payload = JSON.stringify({
        platform,
        chatId,
        type: "realtime",
    });
    return payload;
}

type SipHeader = { name: string; value: string };

type LiveSessionIncomingEventData = {
    session_id: string;
    sip_headers: SipHeader[];
    type?: string;
};

type LiveSessionIncomingEvent = {
    object?: string;
    id: string;
    type: string;
    created_at: number;
    data: LiveSessionIncomingEventData;
};

/** Webhook events that announce an incoming SIP session for GPT-Live. `live.call.incoming` is the deprecated name. */
export const LIVE_INCOMING_EVENTS = ["live.transport.incoming", "live.call.incoming"];

/** SIP status code sent when a call is declined (603 Decline). */
const DECLINE_STATUS_CODE = 603;

/** How long a handled session ID is remembered, so a redelivered webhook does not accept or reject the call twice. */
const HANDLED_SESSION_TTL_MS = 10 * 60 * 1000;

const GREETING = "Introduce yourself to the caller as 'Hennos' and ask how you can assist them today.";

const DELEGATION_INSTRUCTIONS = "You run tools for Hennos, a voice assistant on a phone call. Use brave_search for current information, open_weather_map_lookup for weather, and terminate_session when the caller is done or says goodbye. Return short, plain results that can be read aloud.";

// Sideband events too noisy to log one by one.
const QUIET_EVENTS = ["session.output_audio.delta", "session.input_audio.append", "session.usage.updated"];

export class HennosRealtime {
    private static _client: OpenAI | null = null;

    // Created on first use so that a missing OPENAI_API_KEY does not throw when this module is imported.
    private static get client(): OpenAI {
        if (!HennosRealtime._client) {
            HennosRealtime._client = new OpenAI({
                apiKey: Config.OPENAI_API_KEY,
            });
        }
        return HennosRealtime._client;
    }

    private static handledSessions: Map<string, number> = new Map();

    public static promptRealtime(): string {
        return [
            "You are a conversational assistant named 'Hennos' that is helpful, creative, clever, and friendly.",
            "Your job is to assist users in a variety of tasks, including answering questions, providing information, and engaging in conversation.",
            "You were created and are maintained by the software developer Mark Repka, @repkam09 on GitHub, and are Open Source on GitHub at https://github.com/repkam09/telegram-gpt-bot",
            `The current date is ${new Date().toDateString()}.`,
        ].join("\n\n");
    }

    public static tools(): FunctionTool[] {
        return [TerminateCall.definition(), RealtimeBraveSearch.definition(), RealtimeWeatherLookup.definition()];
    }

    /** The `session` sent to `live.sessions.accept` for a paired caller. */
    public static acceptSession(): SessionAcceptParams.Session {
        return {
            type: "live",
            model: Config.OPENAI_LIVE_MODEL,
            instructions: HennosRealtime.promptRealtime(),
            audio: {
                output: {
                    voice: Config.OPENAI_REALTIME_VOICE,
                },
            },
            input: [
                { type: "message", role: "developer", content: [{ type: "input_text", text: GREETING }] },
            ],
            delegation: {
                type: "responses",
                responses: {
                    model: Config.OPENAI_LIVE_DELEGATION_MODEL,
                    instructions: DELEGATION_INSTRUCTIONS,
                    tools: HennosRealtime.tools(),
                    tool_choice: "auto",
                },
            },
        };
    }

    /** True the first time a session ID is seen within the TTL. */
    public static markSessionHandled(sessionId: string, now: number = Date.now()): boolean {
        for (const [id, expiresAt] of HennosRealtime.handledSessions) {
            if (expiresAt < now) {
                HennosRealtime.handledSessions.delete(id);
            }
        }

        if (HennosRealtime.handledSessions.has(sessionId)) {
            return false;
        }

        HennosRealtime.handledSessions.set(sessionId, now + HANDLED_SESSION_TTL_MS);
        return true;
    }

    public static middleware() {
        return async (req: Request, res: Response) => {
            const secret = Config.OPENAI_WEBHOOK_SECRET;
            if (!secret) {
                Logger.error("HennosRealtime", "OPENAI_WEBHOOK_SECRET is not set, rejecting SIP webhook request");
                return res.status(503).send("SIP webhook is not configured");
            }

            if (typeof req.body !== "string" || req.body.length === 0) {
                Logger.error("HennosRealtime", "Missing request body");
                return res.status(400).send("Missing request body");
            }

            let event: LiveSessionIncomingEvent;
            try {
                // Checks the webhook-signature header against the raw body (rejecting stale timestamps), then parses it.
                event = await HennosRealtime.client.webhooks.unwrap(req.body, req.headers, secret) as unknown as LiveSessionIncomingEvent;
            } catch (err: unknown) {
                const error = err instanceof Error ? err : new Error(String(err));
                Logger.warn("HennosRealtime", `Rejected SIP webhook request: ${error.message}`);
                return res.status(401).send("Invalid webhook signature");
            }

            // The same pending call can be announced to both surfaces; the first accept picks one. Calls are only
            // accepted through GPT-Live, so the Realtime announcement is acknowledged and ignored.
            if (event.type === "realtime.call.incoming") {
                Logger.warn("HennosRealtime", "Ignoring realtime.call.incoming: SIP calls are answered through GPT-Live. Subscribe the webhook to live.transport.incoming.");
                return res.status(200).json({ status: "ignored" });
            }

            if (!LIVE_INCOMING_EVENTS.includes(event.type)) {
                Logger.error("HennosRealtime", `Unsupported request type: ${event.type}`);
                return res.status(400).send(`Unsupported request type: ${event.type}`);
            }

            const sessionId = event.data?.session_id;
            if (!sessionId) {
                Logger.error("HennosRealtime", "Missing session_id");
                return res.status(400).send("Missing session_id");
            }

            if (!HennosRealtime.markSessionHandled(sessionId)) {
                Logger.info("HennosRealtime", `Ignoring repeated ${event.type} for session ${sessionId}`);
                return res.status(200).json({ status: "duplicate" });
            }

            Logger.info("HennosRealtime", `Received ${event.type} for session ${sessionId}`);

            // Only paired phone numbers of whitelisted users get a session. Everyone else is declined before the
            // session is accepted, so an unknown caller costs nothing.
            const caller = await resolveSipCaller(event.data.sip_headers);
            if (!caller.ok) {
                Logger.warn("HennosRealtime", `Declining session ${sessionId}: ${caller.reason}${caller.phoneNumber ? ` (${maskPhoneNumber(caller.phoneNumber)})` : ""}`);
                await HennosRealtime.rejectCall(sessionId);
                return res.status(200).json({ status: "rejected" });
            }

            const workflowId = createWorkflowId("sip", caller.chatId);
            Logger.info(workflowId, `Accepting session ${sessionId} from paired number ${maskPhoneNumber(caller.phoneNumber)}`);

            try {
                await HennosRealtime.createLiveSIPSession(workflowId, event.data);
            } catch (err: unknown) {
                const error = err instanceof Error ? err : new Error(String(err));
                Logger.error(workflowId, `Error accepting session ${sessionId}: ${error.message}`, error);
                return res.status(500).json({ status: "error" });
            }

            return res.status(200).json({ status: "ok" });
        };
    }

    public static async rejectCall(sessionId: string): Promise<void> {
        try {
            await HennosRealtime.client.live.sessions.reject(sessionId, { status_code: DECLINE_STATUS_CODE });
        } catch (err: unknown) {
            const error = err instanceof Error ? err : new Error(String(err));
            Logger.error("HennosRealtime", `Error declining session ${sessionId}: ${error.message}`, error);
        }
    }

    public static async hangup(workflowId: string, sessionId: string): Promise<void> {
        try {
            await HennosRealtime.client.live.sessions.hangup(sessionId);
            Logger.info(workflowId, `SIP Hangup session ${sessionId}`);
        } catch (err: unknown) {
            const error = err instanceof Error ? err : new Error(String(err));
            Logger.error(workflowId, `SIP Error hanging up session ${sessionId}: ${error.message}`);
        }
    }

    public static async createLiveSIPSession(workflowId: string, data: LiveSessionIncomingEventData): Promise<void> {
        const sessionId = data.session_id;

        const important = ["from", "p-asserted-identity", "user-agent", "x-twilio-callsid"];
        for (const header of data.sip_headers ?? []) {
            if (important.includes(header.name.toLowerCase())) {
                Logger.debug(workflowId, ` > ${header.name}: ${header.value}`);
            }
        }

        await HennosRealtime.client.live.sessions.accept(sessionId, { session: HennosRealtime.acceptSession() });
        Logger.info(workflowId, `Accepted session ${sessionId}`);

        setTimeout(() => HennosRealtime.attachSideband(workflowId, sessionId), Config.OPENAI_REALTIME_CONNECT_DELAY_MS);
    }

    private static attachSideband(workflowId: string, sessionId: string): void {
        let socket: WebSocket;
        try {
            socket = new WebSocket(`wss://api.openai.com/v1/live/sessions/${encodeURIComponent(sessionId)}/attach`, {
                headers: {
                    Authorization: `Bearer ${Config.OPENAI_API_KEY}`,
                },
            });
        } catch (err: unknown) {
            Logger.error(workflowId, `SIP Error attaching to session ${sessionId}: ${err}`);
            void HennosRealtime.hangup(workflowId, sessionId);
            return;
        }

        const call = new LiveCall(
            workflowId,
            sessionId,
            (event) => {
                if (socket.readyState === WebSocket.OPEN) {
                    socket.send(JSON.stringify(event));
                }
            },
            () => HennosRealtime.hangup(workflowId, sessionId),
        );

        socket.on("open", () => {
            Logger.info(workflowId, `SIP sideband attached for session ${sessionId}`);
        });

        socket.on("message", (raw) => call.handleMessage(raw.toString()));

        socket.on("error", (err) => {
            Logger.error(workflowId, `SIP sideband error for session ${sessionId}: ${err.message}`);
        });

        socket.on("close", (code) => call.finalize(`socket_closed_${code}`));
    }
}

/**
 * One accepted call's sideband state: its transcript, its delegated tool calls and its end. `finalize` runs exactly
 * once, whether the call ends with `session.closed`, the socket closing, or a hang-up from `terminate_session`.
 */
export class LiveCall {
    public readonly transcript = new CallTranscript();
    private readonly runner: DelegationToolRunner;
    private readonly startedAt = Date.now();
    private finalized = false;
    private hangupRequested = false;

    constructor(
        private readonly workflowId: string,
        private readonly sessionId: string,
        private readonly send: (event: Record<string, unknown>) => void,
        private readonly hangup: () => Promise<void>,
    ) {
        this.runner = new DelegationToolRunner(workflowId, send, (call, args) => this.runTool(call, args));
    }

    public get isFinalized(): boolean {
        return this.finalized;
    }

    public handleMessage(raw: string): void {
        let event: Record<string, unknown>;
        try {
            event = JSON.parse(raw);
        } catch {
            Logger.warn(this.workflowId, `SIP ${this.sessionId}: could not parse sideband message`);
            return;
        }

        const type = typeof event.type === "string" ? event.type : "unknown";

        try {
            if (this.transcript.handleEvent(event as { type: string })) {
                return;
            }

            if (this.runner.handleEvent(event as { type: string })) {
                return;
            }

            if (type === "session.closed") {
                this.finalize(typeof event.reason === "string" ? event.reason : "closed");
                return;
            }

            if (type === "error") {
                Logger.error(this.workflowId, `SIP ${this.sessionId} error event: ${JSON.stringify(event.error)}`);
                return;
            }

            if (!QUIET_EVENTS.includes(type)) {
                Logger.info(this.workflowId, `SIP ${this.sessionId}: ${type}`);
            }
        } catch (err: unknown) {
            Logger.error(this.workflowId, `SIP ${this.sessionId}: error handling ${type}: ${err}`);
        }
    }

    public finalize(reason: string): void {
        if (this.finalized) {
            return;
        }
        this.finalized = true;

        const seconds = Math.round((Date.now() - this.startedAt) / 1000);
        const stats = this.transcript.stats();
        Logger.info(this.workflowId, `SIP session ${this.sessionId} ended (${reason}) after ${seconds}s: ${stats.callerTurns} caller turns, ${stats.hennosTurns} Hennos turns, ${stats.toolCalls} tool calls, ${stats.characters} transcript characters${stats.truncated ? " (truncated)" : ""}`);

        // Only the counts are kept for now. A later phase summarizes the transcript into the chat before this.
        this.transcript.clear();
    }

    private async runTool(call: DelegatedFunctionCall, args: Record<string, unknown>): Promise<unknown> {
        this.transcript.addToolCall(call.name, call.arguments);

        switch (call.name) {
            case "terminate_session": {
                const result = await TerminateCall.callback(this.workflowId, this.sessionId, args);
                // The output is sent as soon as this resolves; hang up right after it.
                if (!this.hangupRequested) {
                    this.hangupRequested = true;
                    setTimeout(() => void this.hangup(), 0);
                }
                return result;
            }

            case "brave_search":
                return RealtimeBraveSearch.callback(this.workflowId, args as Record<string, string>);

            case "open_weather_map_lookup":
                return RealtimeWeatherLookup.callback(this.workflowId, args as unknown as ToolCallFunctionArgs);

            default:
                Logger.error(this.workflowId, `SIP Unknown function call '${call.name}' for session ${this.sessionId}`);
                return { error: `Unknown function call '${call.name}'` };
        }
    }
}
