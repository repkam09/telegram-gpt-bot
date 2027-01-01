import { Bot, Message, SendChatActionParams, SendMessageParams } from "node-telegram-bot-api";
import { fromPath } from "node-telegram-bot-api/node";
import { Config } from "../singletons/config";
import { createWorkflowId } from "../temporal/legacy/interface";
import { Logger } from "../singletons/logger";
import { createWriteStream } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { Database } from "../database";
import { TelegramLegacyInstance } from "./legacy/legacy";
import { markdownToTelegramHtml, splitMessage, TELEGRAM_CHUNK_LIMIT } from "./telegramFormat";
import { TELEGRAM_WEBHOOK_SECRET } from "./endpoints/telegramSecret";
import { REDACTED } from "../common/redact";
import { isSipPairingAvailable } from "../realtime/pairing";

type ChatAction = SendChatActionParams["action"];
type SendMessageOptions = Omit<SendMessageParams, "chat_id" | "text">;

// A message is routed to one handler only, by the first of these fields it carries. The order matters: a GIF has both
// `animation` and `document`, and is ignored rather than handled as a document.
const MESSAGE_TYPES = ["text", "animation", "audio", "contact", "document", "location", "photo", "sticker", "voice"] as const;

const FILE_DOWNLOAD_TIMEOUT_MS = 300_000;

export class TelegramInstance {
    private static _instance: Bot | null = null;
    private static _errors: number = 0;

    static async init(): Promise<void> {
        if (TelegramInstance._instance) {
            Logger.warn("telegram", "Telegram bot is already initialized.");
            return;
        }
        Logger.info("telegram", "Starting Hennos Telegram Integration...");

        // Retries are off so that a request which timed out after Telegram accepted it is not sent a second time.
        // Polling has its own retry loop, which is not affected by this.
        const bot = new Bot(Config.TELEGRAM_BOT_KEY, { maxRetries: 0 });
        TelegramInstance._instance = bot;

        bot.catch((err: unknown) => {
            Logger.error("telegram", `Error handling Telegram update: ${err}`);
        });

        // Handlers are deliberately not awaited: the bot takes the next update only once this callback returns, so
        // awaiting would let one slow message (such as a voice transcription) hold up every other chat.
        bot.on("message", (ctx) => {
            void TelegramInstance.routeMessage(ctx.message!);
        });

        bot.on("edited_message", (ctx) => {
            const msg = ctx.editedMessage!;
            if (msg.text || msg.caption) {
                void TelegramInstance.validateWhitelist(msg, TelegramLegacyInstance.handleLegacyNoOpMessage);
            }
        });

        if (Config.HENNOS_API_ENABLED && Config.TELEGRAM_BOT_WEBHOOK_EXTERNAL) {
            Logger.info("telegram", `Starting Telegram Bot in Webhook mode: ${Config.TELEGRAM_BOT_WEBHOOK_EXTERNAL}/bot${REDACTED}`);

            // This is the external URL that Telegram will use to send updates to our webhook. The secret token is
            // echoed back on every request and checked by the webhook endpoint.
            bot.api.setWebhook({
                url: `${Config.TELEGRAM_BOT_WEBHOOK_EXTERNAL}/bot${Config.TELEGRAM_BOT_KEY}`,
                secret_token: TELEGRAM_WEBHOOK_SECRET,
            }).catch((err: unknown) => {
                Logger.error("telegram", `Unable to register Telegram webhook: ${err}`);
            });
        } else {
            Logger.info("telegram", "Starting Telegram Bot in Polling mode");
            void TelegramInstance.poll(bot);
        }

        // The memory commands only appear once memory is exposed to users (HENNOS_MEMORY_ENABLED).
        const memoryCommands = Config.HENNOS_MEMORY_ENABLED
            ? [
                { command: "memory", description: "See what Hennos remembers about you" },
                { command: "forget", description: "Delete a memory, or all of them" },
            ]
            : [];

        const phoneCommands = isSipPairingAvailable()
            ? [{ command: "phone", description: "Pair your phone number for calls" }]
            : [];

        bot.api.setMyCommands({
            commands: [
                { command: "help", description: "What Hennos can do" },
                ...memoryCommands,
                ...phoneCommands,
                { command: "reset", description: "Clear your conversation history" },
            ],
        }).catch((err: unknown) => {
            Logger.warn("telegram", `Unable to register Telegram bot commands: ${err}`);
        });

        Logger.debug("telegram", "Registered Telegram message handlers.");
    }

    // Runs for the life of the process in polling mode.
    private static async poll(bot: Bot): Promise<void> {
        try {
            // Telegram refuses getUpdates while a webhook is registered.
            await bot.api.deleteWebhook().catch((err: unknown) => {
                Logger.warn("telegram", `Unable to delete Telegram webhook: ${err}`);
            });

            await bot.startPolling(undefined, {
                onError: (err: unknown) => {
                    const error = err instanceof Error ? err : new Error(String(err));
                    Logger.error("telegram", `Telegram polling error: ${error.message}`, error);
                    TelegramInstance._errors++;

                    // If we have more than 10 errors, exit the process to allow a restart
                    if (TelegramInstance._errors > 10) {
                        Logger.error("telegram", "Too many Telegram polling errors, exiting process to allow restart.");
                        process.exit(1);
                    }
                },
            });
        } catch (err: unknown) {
            // Only errors that polling cannot recover from (such as a rejected token) get here.
            const error = err instanceof Error ? err : new Error(String(err));
            Logger.error("telegram", `Telegram polling stopped, exiting process to allow restart: ${error.message}`, error);
            process.exit(1);
        }
    }

    private static async routeMessage(msg: Message): Promise<void> {
        switch (MESSAGE_TYPES.find((type) => msg[type])) {
            case "text":
                return TelegramInstance.validateWhitelist(msg, TelegramInstance.handleTextMessage);
            case "location":
                return TelegramInstance.validateWhitelist(msg, TelegramLegacyInstance.handleLocationMessage);
            case "contact":
                return TelegramInstance.validateWhitelist(msg, TelegramLegacyInstance.handleContactMessage);
            case "audio":
                return TelegramInstance.validateWhitelist(msg, TelegramLegacyInstance.handleAudioMessage);
            case "photo":
                return TelegramInstance.validateWhitelist(msg, TelegramLegacyInstance.handlePhotoMessage);
            case "document":
                return TelegramInstance.validateWhitelist(msg, TelegramLegacyInstance.handleDocumentMessage);
            case "voice":
                return TelegramInstance.validateWhitelist(msg, TelegramLegacyInstance.handleVoiceMessage);
            case "sticker":
                // Special case for stickers, since we want to attempt to re-upload them as photos if they are sent as stickers, no whitelist check
                return TelegramInstance.handleTelegramStickerMessage(msg).catch((err: unknown) => {
                    Logger.error("telegram", `Error handling Telegram sticker message: ${err}`);
                });
        }
    }

    static setTelegramIndicator(chatId: number, action: ChatAction): void {
        TelegramInstance.instance().api.sendChatAction({ chat_id: chatId, action }).catch((err: unknown) => {
            Logger.warn("telegram", `Error while setting Telegram status indicator ${action} for chatId ${chatId}: ${err}`);
        });
    }

    // Handlers run detached from the bot's update loop, so any rejection that escapes here becomes an unhandled
    // rejection. Catch everything, log it and let the user know their message was not handled.
    private static async validateWhitelist(msg: Message, handler: (msg: Message) => Promise<void>): Promise<void> {
        if (!msg.from) {
            return;
        }

        let whitelisted = false;
        try {
            if (Config.HENNOS_DEVELOPMENT_MODE) {
                Logger.debug("telegram", `Development mode enabled, skipping whitelist check for user ${msg.from.id}`);
                whitelisted = true;
            } else {
                whitelisted = await TelegramInstance.isUserWhitelisted(msg.from.id);
            }

            if (!whitelisted) {
                Logger.debug("telegram", `User ${msg.from.id} is not whitelisted`);
                return;
            }

            await handler(msg);
        } catch (err: unknown) {
            const error = err instanceof Error ? err : new Error(String(err));
            Logger.error("telegram", `Error handling Telegram message ${msg.message_id} from chatId ${msg.chat.id}: ${error.message}`, error);

            if (whitelisted) {
                await TelegramInstance.sendMessageWrapper(String(msg.chat.id), "Sorry, something went wrong while handling that message. Please try again in a moment.").catch(() => undefined);
            }
        }
    }

    public static async sendMessageWrapper(chatId: string, content: string, options: SendMessageOptions = {}) {
        if (!content) {
            Logger.warn("telegram", `Attempted to send empty message content to chatId ${chatId}.`);
            return;
        }

        if (!content.length) {
            Logger.warn("telegram", `Attempted to send message with zero length to chatId ${chatId}.`);
            return;
        }

        const chunks = splitMessage(content, TELEGRAM_CHUNK_LIMIT);
        Logger.debug("telegram", `Sending Telegram message of length ${content.length} to chatId ${chatId} in ${chunks.length} chunk(s)`);
        for (const chunk of chunks) {
            await TelegramInstance.sendTelegramMessageWithRetry(chatId, chunk, options);
        }
    }

    // Sends the chunk as Telegram HTML converted from the model's Markdown. If Telegram rejects the markup, the
    // chunk is sent again as plain text so the user still gets the message.
    private static async sendTelegramMessageWithRetry(chatId: string, content: string, options: SendMessageOptions) {
        const bot = TelegramInstance.instance();
        try {
            await bot.api.sendMessage({ ...options, chat_id: chatId, text: markdownToTelegramHtml(content), parse_mode: "HTML" });
        } catch (err1: unknown) {
            try {
                await bot.api.sendMessage({ ...options, chat_id: chatId, text: content, parse_mode: undefined });
            } catch (err2: unknown) {
                const error1 = err1 as Error;
                const error2 = err2 as Error;
                Logger.error("telegram", `Failed 2x to send Telegram message to chatId ${chatId}. Err1=${error1.message}, Err2=${error2.message}`);
            }
        }
    }

    static instance(): Bot {
        if (!TelegramInstance._instance) {
            throw new Error("TelegramInstance not initialized.");
        }
        return TelegramInstance._instance;
    }

    private static async isUserWhitelisted(userId: number): Promise<boolean> {
        const db = Database.instance();
        const user = await db.user.findUnique({
            where: { chatId: BigInt(userId) },
            select: { whitelisted: true }
        });
        return user?.whitelisted ?? false;
    }

    /** Saves a Telegram file into `downloadPath` and returns where it landed, or null if it could not be fetched. */
    static async downloadTelegramFile(workflowId: string, fileId: string, downloadPath: string): Promise<string | null> {
        const bot = TelegramInstance.instance();
        try {
            const { file_id, file_path, file_size } = await bot.api.getFile({ file_id: fileId });
            if (!file_path) {
                throw new Error(`Telegram returned no file_path for file_id ${fileId}`);
            }
            Logger.debug(workflowId, `Downloading file from Telegram - ${file_id}, ${file_path}, ${file_size}`);

            // The URL contains the bot token, so it must never be logged.
            const response = await fetch(`https://api.telegram.org/file/bot${Config.TELEGRAM_BOT_KEY}/${file_path}`, {
                signal: AbortSignal.timeout(FILE_DOWNLOAD_TIMEOUT_MS),
            });
            if (!response.ok || !response.body) {
                throw new Error(`Failed to download file: HTTP ${response.status}`);
            }

            const destination = path.join(downloadPath, path.basename(file_path));
            await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(destination));
            return destination;
        } catch (err: unknown) {
            const error = err as Error;
            Logger.error(workflowId, `Error downloading file from Telegram: ${error.message}`, error);
        }
        return null;
    }

    private static async handleTextMessage(msg: Message): Promise<void> {
        if (!msg.from || !msg.text) {
            return;
        }

        if (msg.text.startsWith("/")) {
            return TelegramLegacyInstance.handleTextCommandMessage(msg);
        }

        return TelegramLegacyInstance.handleTextMessage(msg);
    }

    private static async handleTelegramStickerMessage(msg: Message) {
        const chatId = msg.chat.id;
        if (!msg.from || !msg.sticker) {
            return;
        }

        const workflowId = createWorkflowId("legacy", String(msg.chat.id));

        const { set_name, emoji } = msg.sticker;
        if (set_name && emoji) {
            return;
        }

        try {
            // This is a silly feature that fixes an issue in Telegram where some images are incorrectly sent as stickers
            // This will download the sticker, and re-upload it as a photo
            const stickerPath = await TelegramInstance.downloadTelegramFile(workflowId, msg.sticker.file_id, Config.LOCAL_STORAGE(String(msg.chat.id)));
            if (!stickerPath) {
                return;
            }

            await TelegramInstance.instance().api.sendPhoto({
                chat_id: chatId,
                photo: await fromPath(stickerPath, { contentType: "image/webp" }),
                reply_parameters: { message_id: msg.message_id },
                caption: "Here, I RepBig'd that for you!",
            });
        } catch (err: unknown) {
            const error = err instanceof Error ? err : new Error(String(err));
            Logger.error(workflowId, `Error handling Telegram sticker message with file_id: ${msg.sticker.file_id}.`, error);
        }
    }
}
