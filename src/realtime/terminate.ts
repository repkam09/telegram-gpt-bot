import type { FunctionTool } from "openai/resources/live/live";
import { Logger } from "../singletons/logger";

export class TerminateCall {
    public static definition(): FunctionTool {
        return {
            type: "function",
            name: "terminate_session",
            description:
                "Use this tool to end the call with the user. This tool should be used when the user indicates that their questions are answered, the conversation reaches a natural conclusion, or if the user says goodbye.",
            parameters: {
                type: "object",
                properties: {
                    reason: {
                        type: "string",
                        description: "The reason for ending the call.",
                    },
                },
                required: ["reason"],
            },
        };
    }

    /** Logs why the call is ending. The caller hangs up the session once this tool's output has been sent. */
    public static async callback(workflowId: string, sessionId: string, args: Record<string, unknown>): Promise<object> {
        const reason = typeof args.reason === "string" && args.reason ? args.reason : "no reason provided";
        Logger.info(workflowId, `SIP Ending session ${sessionId}: ${reason}`);
        return { status: "ending_call" };
    }
}
