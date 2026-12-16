/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unused-vars */

import type { HennosTool, HennosToolCall } from "../provider";
import { exec } from "child_process";
import { Logger } from "../singletons/logger";

export type ToolCallFunctionArgs = HennosToolCall["function"]["arguments"];
export type ToolCallMetadata = any;
export type ToolCallResponse = [string, ToolCallMetadata];

export const HENNOS_USER_AGENT = "HennosBot/1.0";

/** Upper bound for a single outbound HTTP request made by a tool, so a hung upstream cannot hold an activity open. */
export const TOOL_HTTP_TIMEOUT_MS = 30_000;

export type HennosBaseTool = {
    idempotent: boolean;
    isEnabled: () => boolean;
    definition: () => HennosTool;
    callback: (workflowId: string, args: ToolCallFunctionArgs, metadata: ToolCallMetadata) => Promise<ToolCallResponse>;
}

export abstract class BaseTool {
    /**
     * Whether running the callback twice for the same call is harmless. Tools with external side effects (filing an
     * issue, placing a request, notifying the admin) set this to false and are run at most once: if that attempt fails
     * or times out the error goes back to the model, which can decide whether to try again.
     */
    public static readonly idempotent: boolean = true;

    public static isEnabled(): boolean {
        return true;
    }

    public static definition(): HennosTool {
        throw new Error("Implemented by Subclass");
    }

    public static async callback(_workflowId: string, _args: ToolCallFunctionArgs, _metadata: ToolCallMetadata): Promise<ToolCallResponse> {
        throw new Error("Implemented by Subclass");
    }

    public static async fetchTextData(url: string): Promise<string> {
        const result = await fetch(url, {
            method: "GET",
            signal: AbortSignal.timeout(TOOL_HTTP_TIMEOUT_MS),
            headers: {
                "User-Agent": HENNOS_USER_AGENT
            }
        });

        if (!result.ok) {
            throw new Error(`HTTP request failed with status ${result.status}`);
        }

        const data = await result.text();
        return data;
    }

    public static async fetchJSONData<T = any>(url: string, headers?: Record<string, string>): Promise<T> {
        const result = await fetch(url, {
            method: "GET",
            signal: AbortSignal.timeout(TOOL_HTTP_TIMEOUT_MS),
            headers: {
                ...headers,
                "User-Agent": HENNOS_USER_AGENT
            }
        });

        if (!result.ok) {
            throw new Error(`HTTP request failed with status ${result.status}`);
        }

        const data = await result.json();
        return data as T;
    }

    public static async postJSONData<T = any>(url: string, body: unknown, headers?: Record<string, string>): Promise<T> {
        Logger.debug(undefined, `postJSONData: ${JSON.stringify({ url, body, headers })}`);
        const result = await fetch(url, {
            method: "POST",
            signal: AbortSignal.timeout(TOOL_HTTP_TIMEOUT_MS),
            headers: {
                ...headers,
                "User-Agent": HENNOS_USER_AGENT,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!result.ok) {
            throw new Error(`HTTP request failed with status ${result.status}`);
        }

        const data = await result.json();
        return data as T;
    }
}