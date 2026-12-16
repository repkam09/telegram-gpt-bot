import { Message } from "node-telegram-bot-api";
import { AgentResponseHandler } from "../../response";
import { Database } from "../../database";
import { parseWorkflowId } from "../../temporal/legacy/interface";
import { MEMORY_ROOT, MemoryFileStore, stripMemoryFrontmatter } from "../../tools/memory/MemoryFileStore";
import { Logger } from "../../singletons/logger";
import { Config } from "../../singletons/config";
import { getStartMessage } from "./static";
import { isSipPairingAvailable } from "../../realtime/pairing";
import { TelegramInstance } from "../telegram";
import { phoneCommand } from "./phone";

type ParsedCommand = {
    name: string;
    args: string;
}

/** Parses "/name args" and "/name@BotName args". Returns null for anything that is not a command. */
export function parseCommand(text: string): ParsedCommand | null {
    const match = /^\/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (!match) {
        return null;
    }

    return { name: match[1].toLowerCase(), args: (match[2] ?? "").trim() };
}

export async function handleCommand(workflowId: string, author: string, msg: Message): Promise<void> {
    if (!msg.from || !msg.text) {
        return;
    }

    const command = parseCommand(msg.text);
    if (!command) {
        return AgentResponseHandler.handleMessage(workflowId, `Unknown Command: ${msg.text}`);
    }

    // /phone replies carry a reply keyboard (the share-contact button), which the text-only response handler
    // cannot send, so they go straight to Telegram.
    if (command.name === "phone" && isSipPairingAvailable()) {
        const chatId = parseWorkflowId(workflowId).chatId;
        const reply = await phoneCommand(workflowId, chatId, command.args);
        return TelegramInstance.sendMessageWrapper(chatId, reply.text, reply.replyMarkup ? { reply_markup: reply.replyMarkup } : {});
    }

    const reply = await runCommand(workflowId, command);
    return AgentResponseHandler.handleMessage(workflowId, reply);
}

export async function runCommand(workflowId: string, command: ParsedCommand): Promise<string> {
    const chatId = parseWorkflowId(workflowId).chatId;

    switch (command.name) {
        case "start":
        case "help":
        case "about":
            return getStartMessage();

        case "reset":
            return resetCommand(workflowId, chatId, command.args);

        // Memory is hidden from users until HENNOS_MEMORY_ENABLED is on, even while the nightly extraction writes it.
        case "memory":
            return Config.HENNOS_MEMORY_ENABLED ? memoryCommand(chatId, command.args) : unknownCommand(command);

        case "forget":
            return Config.HENNOS_MEMORY_ENABLED ? forgetCommand(workflowId, chatId, command.args) : unknownCommand(command);

        // Pairing is only offered when SIP calls can reach Hennos. handleCommand sends /phone replies itself
        // (they need a reply keyboard); this branch returns the same text for callers without a keyboard.
        case "phone":
            return isSipPairingAvailable() ? (await phoneCommand(workflowId, chatId, command.args)).text : unknownCommand(command);

        default:
            return unknownCommand(command);
    }
}

function unknownCommand(command: ParsedCommand): string {
    return `Unknown Command: /${command.name}`;
}

async function resetCommand(workflowId: string, chatId: string, args: string): Promise<string> {
    const db = Database.instance();
    const count = await db.messages.count({ where: { chatId: Number(chatId) } });

    if (args.toLowerCase() !== "confirm") {
        if (count === 0) {
            return "There is no conversation history to clear.";
        }

        return [
            `This will permanently delete your conversation history with Hennos (${count} messages). It cannot be undone.`,
            ...(Config.HENNOS_MEMORY_ENABLED ? ["Saved memories are kept; use /memory to see them and /forget to remove them."] : []),
            "Send `/reset confirm` to continue.",
        ].join("\n\n");
    }

    const result = await db.messages.deleteMany({ where: { chatId: Number(chatId) } });
    Logger.info(workflowId, `/reset deleted ${result.count} messages for chatId ${chatId}`);
    const cleared = `Conversation history cleared (${result.count} messages deleted).`;
    return Config.HENNOS_MEMORY_ENABLED ? `${cleared} Saved memories were kept.` : cleared;
}

/** Accepts "/memories/profile.md", "profile.md" or "people/alex.md" and returns the full memory path. */
function memoryPath(raw: string): string {
    return raw.startsWith("/") ? raw : `${MEMORY_ROOT}/${raw}`;
}

async function memoryCommand(chatId: string, args: string): Promise<string> {
    const store = new MemoryFileStore(chatId);

    if (args) {
        const path = memoryPath(args);
        const content = await store.readRaw(path);
        if (content === null) {
            return `There is no memory file at ${path}. Send /memory to list your memory files.`;
        }

        return `**${path}**\n\n${stripMemoryFrontmatter(content) || "(empty)"}`;
    }

    const files = await store.listFiles();
    if (files.length === 0) {
        return "Hennos has not saved any memories about you yet.";
    }

    const lines = files.map((file) => `- \`${file.path}\`${file.description ? `: ${file.description}` : ""}`);
    return [
        `Hennos has saved ${files.length} memory file${files.length === 1 ? "" : "s"} about you:`,
        lines.join("\n"),
        "Send `/memory <file>` to read one, or `/forget <file>` to delete it.",
    ].join("\n\n");
}

async function forgetCommand(workflowId: string, chatId: string, args: string): Promise<string> {
    const store = new MemoryFileStore(chatId);

    if (!args) {
        return "Send `/forget <file>` to delete one memory file (see /memory for the list), or `/forget all` to delete every memory Hennos has saved about you.";
    }

    const lowered = args.toLowerCase();
    if (lowered === "all" || lowered === "all confirm") {
        const files = await store.listFiles();
        if (files.length === 0) {
            return "Hennos has not saved any memories about you.";
        }

        if (lowered !== "all confirm") {
            return `This will permanently delete all ${files.length} memory file${files.length === 1 ? "" : "s"} Hennos has saved about you. It cannot be undone. Send \`/forget all confirm\` to continue.`;
        }

        const result = await Database.instance().memoryFile.deleteMany({ where: { chatId } });
        Logger.info(workflowId, `/forget all deleted ${result.count} memory files for chatId ${chatId}`);
        return `Deleted ${result.count} memory file${result.count === 1 ? "" : "s"}.`;
    }

    const path = memoryPath(args);
    if (await store.readRaw(path) === null) {
        return `There is no memory file at ${path}. Send /memory to list your memory files.`;
    }

    await store.delete(path);
    Logger.info(workflowId, `/forget deleted memory file ${path} for chatId ${chatId}`);
    return `Deleted ${path}.`;
}
