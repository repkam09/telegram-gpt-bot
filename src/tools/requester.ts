import { Database } from "../database";
import { Logger } from "../singletons/logger";
import { parseWorkflowId } from "../temporal/legacy/interface";

export type Requester = {
    /** Human-readable name for admin messages and request records. */
    requestedBy: string;
    /** Stable `platform:chatId` identifier, or the raw workflowId if it cannot be parsed. */
    requesterId: string;
};

/**
 * Resolves who is behind a conversation, for tools that tell the admin about a user's request or feedback.
 *
 * Display name order: the user's preferred name, then first + last name, with `(@username)` appended when known.
 * Falls back to `<platform> chat <chatId>` when there is no User row (or the lookup fails), and to the raw
 * workflowId when it cannot be parsed. Never throws.
 */
export async function resolveRequester(workflowId: string): Promise<Requester> {
    let platform: string;
    let chatId: string;
    try {
        ({ platform, chatId } = parseWorkflowId(workflowId));
    } catch {
        return { requestedBy: workflowId, requesterId: workflowId };
    }

    const requesterId = `${platform}:${chatId}`;

    try {
        const user = await Database.instance().user.findUnique({ where: { chatId: BigInt(chatId) } });
        if (user) {
            const name = user.preferredName?.trim() || [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
            if (name) {
                return { requestedBy: user.username ? `${name} (@${user.username})` : name, requesterId };
            }

            if (user.username) {
                return { requestedBy: `@${user.username}`, requesterId };
            }
        }
    } catch (err: unknown) {
        Logger.warn(workflowId, `resolveRequester: unable to load user: ${(err as Error).message}`);
    }

    return { requestedBy: `${platform} chat ${chatId}`, requesterId };
}

/** Convenience wrapper returning only the display name. */
export async function resolveRequesterName(workflowId: string): Promise<string> {
    return (await resolveRequester(workflowId)).requestedBy;
}
