import { Config } from "../../singletons/config";
import { HENNOS_USER_AGENT, TOOL_HTTP_TIMEOUT_MS } from "../BaseTool";

/**
 * Client for the repka-lifeforce MediaRequests plugin (`/api/requests`), which tracks requests that
 * Jellyseerr cannot model: audiobooks, ebooks, subtitle fixes and anything else.
 * Lifeforce stores the record and sends the admin notification.
 */

export type MediaRequestType = "audiobook" | "ebook" | "subtitle" | "other";
export type MediaRequestStatus = "open" | "done" | "rejected";

export type CreateMediaRequest = {
    type: MediaRequestType;
    title: string;
    author?: string;
    details?: string;
    sourceUrl?: string;
    externalId?: string;
    requestedBy: string;
    requesterId?: string;
    source?: string;
};

export type MediaRequest = {
    id: string;
    createdAt: string;
    updatedAt: string;
    type: MediaRequestType;
    title: string;
    author: string | null;
    details: string | null;
    sourceUrl: string | null;
    externalId: string | null;
    requestedBy: string;
    requesterId: string | null;
    source: string;
    status: MediaRequestStatus;
};


export class LifeforceRequestError extends Error {
    constructor(public readonly status: number, message: string) {
        super(message);
        this.name = "LifeforceRequestError";
    }
}

export function isLifeforceRequestsEnabled(): boolean {
    return Boolean(Config.LIFEFORCE_BASE_URL && Config.LIFEFORCE_AUTH_TOKEN);
}

async function lifeforceFetch<T>(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<T> {
    if (!Config.LIFEFORCE_BASE_URL || !Config.LIFEFORCE_AUTH_TOKEN) {
        throw new Error("Lifeforce media requests are not configured");
    }

    const response = await fetch(`${Config.LIFEFORCE_BASE_URL}${path}`, {
        method: init.method,
        signal: AbortSignal.timeout(TOOL_HTTP_TIMEOUT_MS),
        headers: {
            "Authorization": Config.LIFEFORCE_AUTH_TOKEN,
            "User-Agent": HENNOS_USER_AGENT,
            ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });

    if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new LifeforceRequestError(response.status, `Lifeforce ${init.method} ${path} failed with status ${response.status}: ${text}`);
    }

    const json = (await response.json()) as { error: false; data: T };
    return json.data;
}

export async function createMediaRequest(request: CreateMediaRequest): Promise<MediaRequest> {
    return lifeforceFetch<MediaRequest>("/api/requests", { method: "POST", body: { source: "hennos", ...request } });
}

export async function listMediaRequestsForRequester(requesterId: string): Promise<MediaRequest[]> {
    const query = new URLSearchParams({ status: "all", requesterId });
    return lifeforceFetch<MediaRequest[]>(`/api/requests?${query.toString()}`, { method: "GET" });
}

/** Returns the value only if it is an absolute http(s) URL, so a bad model-supplied link cannot fail the request. */
export function sanitizeUrl(value: unknown): string | undefined {
    if (typeof value !== "string" || !value.trim()) {
        return undefined;
    }

    try {
        const url = new URL(value.trim());
        return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
    } catch {
        return undefined;
    }
}
