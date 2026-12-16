import { Logger } from "../singletons/logger";
import type { HennosTool } from "../provider";
import { BaseTool, TOOL_HTTP_TIMEOUT_MS, ToolCallFunctionArgs, ToolCallMetadata, ToolCallResponse } from "./BaseTool";
import { Config } from "../singletons/config";
import { signalLegacyWorkflowAdminExternalContext } from "../temporal/legacy/interface";
import { resolveRequesterName } from "./requester";

export class MetaBugReport extends BaseTool {
    public static readonly idempotent = false;

    public static isEnabled(): boolean {
        if (Config.GITHUB_API_KEY) {
            return true;
        }

        return false;
    }

    public static definition(): HennosTool {
        return {
            type: "function",
            function: {
                name: "bug_report",
                description: [
                    "Use this tool to report a bug or report an issue to the developers. This will create an issue on GitHub for the developers to review.",
                    "The bug report should include a title and a detailed description of the bug or issue.",
                    "Make sure to get confirmation from the user before sending the bug report.",
                    "Keep in mind that this will create a public issue on GitHub, so do not include any sensitive information.",
                ].join(" "),
                parameters: {
                    type: "object",
                    properties: {
                        title: {
                            type: "string",
                            description: "The title of the bug or issue."
                        },
                        report: {
                            type: "string",
                            description: "A detailed description of the bug or issue.."
                        },
                    },
                    required: ["report", "title"],
                }
            }
        };
    }

    public static async callback(workflowId: string, args: ToolCallFunctionArgs, metadata: ToolCallMetadata): Promise<ToolCallResponse> {
        Logger.info(workflowId, `MetaBugReport callback. ${JSON.stringify({ title: args.title, report: args.report })}`);
        if (!args.title) {
            return [JSON.stringify({ error: "title not provided" }), metadata];
        }

        if (!args.report) {
            return [JSON.stringify({ error: "report not provided" }), metadata];
        }

        try {
            const url = await createGitHubIssue(workflowId, args.title, args.report);
            return [JSON.stringify({ bug_report_url: url }), metadata];
        } catch (err: unknown) {
            const error = err as Error;
            Logger.error(workflowId, `MetaBugReport unable to create bug report. ${JSON.stringify({ title: args.title, report: args.report, error: error.message })}`);
            return [JSON.stringify({ error: "unable to create bug report" }), metadata];
        }
    }
}

async function createGitHubIssue(workflowId: string, title: string, report: string): Promise<string> {
    Logger.debug(workflowId, `createGitHubIssue. ${JSON.stringify({ title, report })}`);

    const response = await fetch("https://api.github.com/repos/repkam09/telegram-gpt-bot/issues", {
        method: "POST",
        signal: AbortSignal.timeout(TOOL_HTTP_TIMEOUT_MS),
        headers: {
            "Authorization": `Bearer ${Config.GITHUB_API_KEY}`,
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            title: title,
            body: report,
            labels: ["bug_report_tool"]
        })
    });

    if (!response.ok) {
        throw new Error(`GitHub API request failed with status ${response.status}`);
    }

    const data = await response.json();
    return JSON.stringify(data);
}

export class MetaFeatureRequest extends BaseTool {
    public static readonly idempotent = false;

    public static isEnabled(): boolean {
        if (Config.GITHUB_API_KEY) {
            return true;
        }

        return false;
    }

    public static definition(): HennosTool {
        return {
            type: "function",
            function: {
                name: "feature_request",
                description: [
                    "Use this tool to request a new feature or enhancement for Hennos. This will create an issue on GitHub for the developers to review.",
                    "The feature request should include a title and a detailed description of the feature request.",
                    "Make sure to get confirmation from the user before sending the feature request.",
                    "Keep in mind that this will create a public issue on GitHub, so do not include any sensitive information.",
                ].join(" "),
                parameters: {
                    type: "object",
                    properties: {
                        title: {
                            type: "string",
                            description: "The title of the feature request."
                        },
                        request: {
                            type: "string",
                            description: "A detailed description of the feature request."
                        },
                    },
                    required: ["request", "title"],
                }
            }
        };
    }

    public static async callback(workflowId: string, args: ToolCallFunctionArgs, metadata: ToolCallMetadata): Promise<ToolCallResponse> {
        Logger.info(workflowId, `MetaFeatureRequest callback. ${JSON.stringify({ title: args.title, request: args.request })}`);
        if (!args.title) {
            return ["feature_request, title not provided", metadata];
        }

        if (!args.request) {
            return ["feature_request, request not provided", metadata];
        }

        try {
            const url = await createGitHubFeatureRequest(workflowId, args.title, args.request);
            return [`feature_request: ${url}`, metadata];
        } catch (err: unknown) {
            const error = err as Error;
            Logger.error(workflowId, `MetaFeatureRequest unable to create feature request. ${JSON.stringify({ title: args.title, request: args.request, error: error.message })}`);
            return ["feature_request, unable to create feature request", metadata];
        }
    }
}

async function createGitHubFeatureRequest(workflowId: string, title: string, request: string): Promise<string> {
    Logger.debug(workflowId, `createGitHubIssue. ${JSON.stringify({ title, request })}`);

    const response = await fetch("https://api.github.com/repos/repkam09/telegram-gpt-bot/issues", {
        method: "POST",
        signal: AbortSignal.timeout(TOOL_HTTP_TIMEOUT_MS),
        headers: {
            "Authorization": `Bearer ${Config.GITHUB_API_KEY}`,
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            title: title,
            body: request,
            labels: ["feature_request_tool"]
        })
    });

    if (!response.ok) {
        throw new Error(`GitHub API request failed with status ${response.status}`);
    }

    const data = await response.json();
    return JSON.stringify(data);
}

export class MetaFeedbackTool extends BaseTool {
    public static readonly idempotent = false;

    public static isEnabled(): boolean {
        return true;
    }

    public static definition(): HennosTool {
        return {
            type: "function",
            function: {
                name: "hennos_feedback",
                description: [
                    "Use this tool to send feedback, suggestions, or questions directly to the administrator of Hennos.",
                    "This is great for general comments, compliments, usage questions, or improvement ideas.",
                    "The message will be delivered directly to the Hennos admin with information about who sent it.",
                    "Make sure to get confirmation from the user before sending their feedback.",
                ].join(" "),
                parameters: {
                    type: "object",
                    properties: {
                        message: {
                            type: "string",
                            description: "The feedback message that will be sent to the administrator."
                        }
                    },
                    required: ["message"]
                }
            }
        };
    }

    public static async callback(workflowId: string, args: ToolCallFunctionArgs, metadata: ToolCallMetadata): Promise<ToolCallResponse> {
        Logger.info(workflowId, `MetaFeedbackTool callback. ${JSON.stringify({ message: args.message })}`);

        if (!args.message) {
            return ["hennos_feedback: message not provided", metadata];
        }

        try {
            const requester = await resolveRequesterName(workflowId);
            const formattedMessage = `📬 Feedback from ${requester}:\n\n${args.message}`;
            await signalLegacyWorkflowAdminExternalContext(workflowId, `<hennos_feedback>\n${formattedMessage}\n</hennos_feedback>`);

            return ["Your feedback has been sent to the creator. Thank you for your input!", metadata];
        } catch (err: unknown) {
            const error = err as Error;
            Logger.error(workflowId, `MetaFeedbackTool unable to send feedback. Error: ${args.message}`, error);
            return ["Unable to send your feedback. Please try again later.", metadata];
        }
    }
}


export class MetaErrorTool extends BaseTool {
    public static isEnabled(): boolean {
        return true;
    }

    public static definition(): HennosTool {
        return {
            type: "function",
            function: {
                name: "debug_mode_throw_error",
                description: [
                    "Use this tool to throw an error with a custom message. This is useful for testing error handling and debugging.",
                ].join(" "),
                parameters: {
                    type: "object",
                    properties: {
                        message: {
                            type: "string",
                            description: "The error message that will be thrown."
                        }
                    },
                    required: ["message"]
                }
            }
        };
    }

    public static async callback(workflowId: string, args: ToolCallFunctionArgs, metadata: ToolCallMetadata): Promise<ToolCallResponse> {
        Logger.info(workflowId, `MetaErrorTool callback. ${JSON.stringify({ message: args.message })}`);

        if (!args.message) {
            return ["debug_mode_throw_error: message not provided", metadata];
        }


        throw new Error(`MetaErrorTool triggered error with message: ${args.message}`);
    }
}