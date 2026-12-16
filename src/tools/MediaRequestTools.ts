import type { HennosTool } from "../provider";
import { BaseTool, ToolCallFunctionArgs, ToolCallMetadata, ToolCallResponse } from "./BaseTool";
import { Logger } from "../singletons/logger";
import {
    CreateMediaRequest,
    createMediaRequest,
    isLifeforceRequestsEnabled,
    listMediaRequestsForRequester,
    sanitizeUrl,
} from "./lifeforce/LifeforceRequests";
import { resolveRequester } from "./requester";

const MANUAL_FULFILMENT = [
    "The request is tracked and handled manually by the media manager, usually within a few days.",
    "These files are not available through Jellyfin/Jellyseer requests; the media manager will reach out to the user about the status.",
].join(" ");

function optionalString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function submitRequest(
    toolName: string,
    workflowId: string,
    metadata: ToolCallMetadata,
    request: Omit<CreateMediaRequest, "requestedBy" | "requesterId">,
): Promise<ToolCallResponse> {
    try {
        const requester = await resolveRequester(workflowId);
        const record = await createMediaRequest({ ...request, ...requester });
        Logger.info(workflowId, `${toolName}: created media request ${record.id}`);
        return [JSON.stringify({ status: "requested", requestId: record.id }), metadata];
    } catch (err: unknown) {
        const error = err as Error;
        Logger.error(workflowId, `${toolName} error: ${error.message}`, error);
        return [JSON.stringify({ error: `${toolName} failed, the request could not be saved` }), metadata];
    }
}

function bookDefinition(kind: "ebook" | "audiobook"): HennosTool {
    return {
        type: "function",
        function: {
            name: `${kind}_request`,
            description: [
                `This tool will create a request for an ${kind} noting that the user has asked for this ${kind} to be added.`,
                MANUAL_FULFILMENT,
            ].join(" "),
            parameters: {
                type: "object",
                properties: {
                    [`${kind}Title`]: {
                        type: "string",
                        description: `The title of the ${kind} being requested.`,
                    },
                    [`${kind}Author`]: {
                        type: "string",
                        description: `The author of the ${kind} being requested.`,
                    },
                    sourceUrl: {
                        type: "string",
                        description: kind === "audiobook"
                            ? "Optional link to the audiobook, for example its Audible page, if the user provided one."
                            : "Optional link to the ebook, for example a store or Goodreads page, if the user provided one.",
                    },
                    notes: {
                        type: "string",
                        description: "Optional extra details from the user, such as a specific edition, narrator, series or language.",
                    },
                },
                required: [`${kind}Title`, `${kind}Author`],
            },
        },
    };
}

async function bookCallback(kind: "ebook" | "audiobook", workflowId: string, args: ToolCallFunctionArgs, metadata: ToolCallMetadata): Promise<ToolCallResponse> {
    const toolName = `${kind}_request`;
    Logger.info(workflowId, `${toolName}. ${JSON.stringify({ args })}`);

    const title = optionalString(args[`${kind}Title`]);
    if (!title) {
        return [JSON.stringify({ error: `${kind}Title must be provided` }), metadata];
    }

    const author = optionalString(args[`${kind}Author`]);
    if (!author) {
        return [JSON.stringify({ error: `${kind}Author must be provided` }), metadata];
    }

    return submitRequest(toolName, workflowId, metadata, {
        type: kind,
        title,
        author,
        details: optionalString(args.notes),
        sourceUrl: sanitizeUrl(args.sourceUrl),
    });
}

export class EbookRequest extends BaseTool {
    // Creates a request in Lifeforce: a retry after a timeout could file it twice.
    public static readonly idempotent = false;

    public static isEnabled(): boolean {
        return isLifeforceRequestsEnabled();
    }

    public static definition(): HennosTool {
        return bookDefinition("ebook");
    }

    public static async callback(workflowId: string, args: ToolCallFunctionArgs, metadata: ToolCallMetadata): Promise<ToolCallResponse> {
        return bookCallback("ebook", workflowId, args, metadata);
    }
}

export class AudiobookRequest extends BaseTool {
    // Creates a request in Lifeforce: a retry after a timeout could file it twice.
    public static readonly idempotent = false;

    public static isEnabled(): boolean {
        return isLifeforceRequestsEnabled();
    }

    public static definition(): HennosTool {
        return bookDefinition("audiobook");
    }

    public static async callback(workflowId: string, args: ToolCallFunctionArgs, metadata: ToolCallMetadata): Promise<ToolCallResponse> {
        return bookCallback("audiobook", workflowId, args, metadata);
    }
}

export class SubtitleIssueReport extends BaseTool {
    // Creates a request in Lifeforce: a retry after a timeout could file it twice.
    public static readonly idempotent = false;

    public static isEnabled(): boolean {
        return isLifeforceRequestsEnabled();
    }

    public static definition(): HennosTool {
        return {
            type: "function",
            function: {
                name: "subtitle_issue_report",
                description: [
                    "This tool will report a problem with subtitles on a movie or tv show that is already in Jellyfin (RepCast),",
                    "for example subtitles that are out of sync, missing, incomplete or in the wrong language.",
                    "Use `jellyseer_media_search` first when available to confirm the exact title and get its mediaId.",
                    "Ask the user which season and episode is affected for tv shows if they have not said.",
                    MANUAL_FULFILMENT,
                ].join(" "),
                parameters: {
                    type: "object",
                    properties: {
                        mediaTitle: {
                            type: "string",
                            description: "The title of the movie or tv show with the subtitle problem.",
                        },
                        mediaType: {
                            type: "string",
                            enum: ["tv", "movie"],
                            description: "Whether this is a 'tv' show or a 'movie'.",
                        },
                        problem: {
                            type: "string",
                            description: "A description of the problem, for example 'English subtitles are about 2 seconds late' or 'no subtitles at all'.",
                        },
                        season: {
                            type: "string",
                            description: "For tv shows, the affected season number, or 'all'.",
                        },
                        episode: {
                            type: "string",
                            description: "For tv shows, the affected episode number(s), or 'all'.",
                        },
                        language: {
                            type: "string",
                            description: "The subtitle language involved, for example 'English'.",
                        },
                        mediaId: {
                            type: "string",
                            description: "Optional mediaId from `jellyseer_media_search`.",
                        },
                    },
                    required: ["mediaTitle", "mediaType", "problem"],
                },
            },
        };
    }

    public static async callback(workflowId: string, args: ToolCallFunctionArgs, metadata: ToolCallMetadata): Promise<ToolCallResponse> {
        Logger.info(workflowId, `subtitle_issue_report. ${JSON.stringify({ args })}`);

        const mediaTitle = optionalString(args.mediaTitle);
        if (!mediaTitle) {
            return [JSON.stringify({ error: "mediaTitle must be provided" }), metadata];
        }

        if (!["tv", "movie"].includes(args.mediaType)) {
            return [JSON.stringify({ error: "mediaType must be one of 'tv' or 'movie'" }), metadata];
        }

        const problem = optionalString(args.problem);
        if (!problem) {
            return [JSON.stringify({ error: "problem must be provided" }), metadata];
        }

        const season = optionalString(args.season);
        const episode = optionalString(args.episode);
        const language = optionalString(args.language);
        const mediaId = optionalString(args.mediaId);

        const details = [
            `Media type: ${args.mediaType}`,
            args.mediaType === "tv" && season ? `Season: ${season}` : undefined,
            args.mediaType === "tv" && episode ? `Episode: ${episode}` : undefined,
            language ? `Language: ${language}` : undefined,
            `Problem: ${problem}`,
        ].filter(Boolean).join("\n");

        return submitRequest("subtitle_issue_report", workflowId, metadata, {
            type: "subtitle",
            title: mediaTitle,
            details,
            externalId: mediaId ? `tmdb:${args.mediaType}:${mediaId}` : undefined,
        });
    }
}

export class ListMyMediaRequests extends BaseTool {
    public static isEnabled(): boolean {
        return isLifeforceRequestsEnabled();
    }

    public static definition(): HennosTool {
        return {
            type: "function",
            function: {
                name: "list_my_media_requests",
                description: [
                    "This tool lists the audiobook, ebook, subtitle and other requests this user has made through `audiobook_request`, `ebook_request` or `subtitle_issue_report`,",
                    "with their status ('open' is still pending, 'done' has been handled, 'rejected' will not be fulfilled).",
                    "Use it when the user asks about the status of one of these requests. Movie and tv show requests made through Jellyseer are not included.",
                ].join(" "),
                parameters: {
                    type: "object",
                    properties: {},
                    required: [],
                },
            },
        };
    }

    public static async callback(workflowId: string, _args: ToolCallFunctionArgs, metadata: ToolCallMetadata): Promise<ToolCallResponse> {
        Logger.info(workflowId, "list_my_media_requests");
        try {
            const { requesterId } = await resolveRequester(workflowId);
            const records = await listMediaRequestsForRequester(requesterId);
            const requests = records.slice(0, 25).map((record) => ({
                type: record.type,
                title: record.title,
                author: record.author ?? undefined,
                details: record.details ?? undefined,
                status: record.status,
                requestedAt: record.createdAt,
                updatedAt: record.updatedAt,
            }));
            return [JSON.stringify({ total: records.length, requests }), metadata];
        } catch (err: unknown) {
            const error = err as Error;
            Logger.error(workflowId, `list_my_media_requests error: ${error.message}`, error);
            return [JSON.stringify({ error: "list_my_media_requests failed, unable to load requests" }), metadata];
        }
    }
}
