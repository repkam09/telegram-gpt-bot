import path from "node:path";
import mimetype from "mime-types";
import { Message, MessageOriginChannel, MessageOriginChat, MessageOriginHiddenUser, MessageOriginUser } from "node-telegram-bot-api";
import { createWorkflowId, signalLegacyWorkflowExternalContext, signalLegacyWorkflowImageMessage, signalLegacyWorkflowMessage } from "../../temporal/legacy/interface";
import { TelegramInstance } from "../telegram";
import { Logger } from "../../singletons/logger";
import { Config } from "../../singletons/config";
import { generateTranscription } from "../../singletons/transcription";
import { handleCommand } from "./commands";
import { handlePhonePairingContact } from "./phone";
import { AgentResponseHandler, StatusListenerEventType } from "../../response";

const TelegramStatusEvents: string[] = ["typing", "upload_photo", "record_video", "upload_video", "record_voice", "upload_voice", "upload_document", "find_location", "record_video_note", "upload_video_note"];

type ChatAction = typeof TelegramStatusEvents[number];


export class TelegramLegacyInstance {
    private static initialized: boolean = false;

    public static init() {
        if (TelegramLegacyInstance.initialized) {
            Logger.warn("legacy", "TelegramLegacyInstance is already initialized.");
            return;
        }

        AgentResponseHandler.registerMessageListener("legacy", async (message: string, chatId: string) => {
            try {
                await TelegramInstance.sendMessageWrapper(chatId, message);
            } catch (err: unknown) {
                const error = err as Error;
                Logger.error("legacy", `Error sending message to chatId ${chatId}: ${error.message}`, error);
            }
        });

        AgentResponseHandler.registerArtifactListener("legacy", async (filePath: string, chatId: string, mime_type: string, description?: string | undefined) => {
            const bot = TelegramInstance.instance();
            Logger.info("legacy", `Received webhook artifact: ${filePath} for chatId: ${chatId} with mime_type: ${mime_type} and description: ${description}`);
            if (mime_type.startsWith("image/")) {
                try {
                    Logger.debug("legacy", `Sending photo to chatId ${chatId}: ${filePath}`);
                    await bot.sendPhoto(Number(chatId), filePath, {
                        caption: description ? description.slice(0, 900) : `Artifact: ${path.basename(filePath)}`
                    });

                    const workflowId = createWorkflowId("legacy", chatId);
                    await signalLegacyWorkflowImageMessage(workflowId, "Hennos", filePath, mime_type);
                } catch (err: unknown) {
                    const error = err as Error;
                    Logger.error("legacy", `Error sending photo to chatId ${chatId}: ${error.message}`, error);
                }
                return;
            }

            try {
                Logger.debug("legacy", `Sending document to chatId ${chatId}: ${filePath}`);
                await bot.sendDocument(Number(chatId), filePath, {
                    caption: description ? description.slice(0, 900) : `Artifact: ${path.basename(filePath)}`
                });
            } catch (err: unknown) {
                const error = err as Error;
                Logger.error("legacy", `Error sending document to chatId ${chatId}: ${error.message}`, error);
            }
        });

        AgentResponseHandler.registerStatusListener("legacy", async (event: { type: StatusListenerEventType; payload?: unknown }, chatId: string) => {
            Logger.debug("legacy", `Received status update: ${JSON.stringify(event)} for chatId: ${chatId}`);
            if (TelegramStatusEvents.includes(event.type as ChatAction)) {
                TelegramInstance.setTelegramIndicator(Number(chatId), event.type as ChatAction);
            } else {
                Logger.debug("legacy", `Received unsupported status update: ${JSON.stringify(event)} for chatId: ${chatId}`);
            }
        });

        TelegramLegacyInstance.initialized = true;
    }

    public static async handleDocumentMessage(msg: Message): Promise<void> {
        if (!msg.from || !msg.document) {
            return;
        }

        if (msg.chat.type !== "private") {
            Logger.debug("legacy", `Ignoring message from non-private chat: ${msg.chat.id} of type ${msg.chat.type}`);
            return;
        }

        const { author, workflowId } = await TelegramLegacyInstance.workflowLegacySignalArguments(msg);
        const result = await TelegramLegacyInstance.downloadTelegramFile(workflowId, msg.document.file_id, Config.LOCAL_STORAGE(String(msg.chat.id)));
        if (!result) {
            Logger.error(workflowId, `Failed to download document with file_id: ${msg.document.file_id}`);
            return;
        }

        const ext = path.extname(result) ? path.extname(result).substring(1) : ".bin";
        if (ext === "mp3" || ext === "ogg" || ext === "wav" || ext === "flac" || ext === "oga" || ext === "m4a") {
            return TelegramLegacyInstance.handleAudioMessage({
                ...msg,
                audio: { file_id: msg.document.file_id, duration: -1, file_unique_id: msg.document.file_unique_id }
            });
        }

        if (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "gif" || ext === "webp" || ext === "bmp" || ext === "tiff") {
            return TelegramLegacyInstance.handlePhotoMessage({
                ...msg,
                photo: [{ file_id: msg.document.file_id, file_unique_id: msg.document.file_unique_id, width: -1, height: -1 }]
            });
        }

        Logger.warn(workflowId, `Ignoring document with file_id: ${msg.document.file_id} and extension: ${ext}.`);
        const payload = `<document><file_id>${msg.document.file_id}</file_id><file_name>${msg.document.file_name || ""}</file_name><mime_type>${msg.document.mime_type || ""}</mime_type><file_size>${msg.document.file_size || ""}</file_size><error>Document support has been removed from the Hennos system for cost reasons</error></document>`;
        await signalLegacyWorkflowExternalContext(workflowId, author, payload);

        if (msg.caption) {
            TelegramInstance.setTelegramIndicator(msg.chat.id, "typing");
            return signalLegacyWorkflowMessage(workflowId, author, msg.caption);
        }

        // With no caption there is no message to trigger a reply, so tell the user directly that the upload was not processed.
        await TelegramInstance.sendMessageWrapper(String(msg.chat.id), "Sorry, I can't read documents anymore. I can still work with text, photos, and voice or audio messages.");
    }

    public static async handlePhotoMessage(msg: Message): Promise<void> {
        if (!msg.from || !msg.photo || msg.photo.length === 0) {
            return;
        }

        if (msg.chat.type !== "private") {
            Logger.debug("legacy", `Ignoring message from non-private chat: ${msg.chat.id} of type ${msg.chat.type}`);
            return;
        }

        const { author, workflowId } = await TelegramLegacyInstance.workflowLegacySignalArguments(msg);
        const largestPhoto = msg.photo.reduce((prev, current) => (prev.file_size && current.file_size && prev.file_size > current.file_size) ? prev : current);

        const result = await TelegramLegacyInstance.downloadTelegramFile(workflowId, largestPhoto.file_id, Config.LOCAL_STORAGE(String(msg.chat.id)));
        if (!result) {
            Logger.error(workflowId, `Failed to download photo with file_id: ${largestPhoto.file_id}`);
            return;
        }

        const mime_type = mimetype.contentType(path.extname(result));
        await signalLegacyWorkflowImageMessage(workflowId, author, result, mime_type || "application/octet-stream");

        if (msg.caption) {
            TelegramInstance.setTelegramIndicator(msg.chat.id, "typing");
            await signalLegacyWorkflowMessage(workflowId, author, msg.caption);
        }
    }

    public static async handleAudioMessage(msg: Message): Promise<void> {
        if (!msg.from || !msg.audio) {
            return;
        }

        if (msg.chat.type !== "private") {
            Logger.debug("legacy", `Ignoring message from non-private chat: ${msg.chat.id} of type ${msg.chat.type}`);
            return;
        }

        const { author, workflowId } = await TelegramLegacyInstance.workflowLegacySignalArguments(msg);

        const result = await TelegramLegacyInstance.downloadTelegramFile(workflowId, msg.audio.file_id, Config.LOCAL_STORAGE(String(msg.chat.id)));
        if (!result) {
            Logger.error(workflowId, `Failed to download audio with file_id: ${msg.audio.file_id}`);
            return;
        }

        const transcript = await generateTranscription(workflowId, result);
        const payload = `<audio><file_id>${msg.audio.file_id}</file_id><duration>${msg.audio.duration}</duration><performer>${msg.audio.performer || ""}</performer><title>${msg.audio.title || ""}</title><mime_type>${msg.audio.mime_type || ""}</mime_type><file_size>${msg.audio.file_size || ""}</file_size><transcript>${transcript}</transcript></audio>`;
        await signalLegacyWorkflowExternalContext(workflowId, author, payload);

        if (msg.caption) {
            TelegramInstance.setTelegramIndicator(msg.chat.id, "typing");
            return signalLegacyWorkflowMessage(workflowId, author, msg.caption);
        }
    }

    public static async handleVoiceMessage(msg: Message): Promise<void> {
        if (!msg.from || !msg.voice) {
            return;
        }

        if (msg.chat.type !== "private") {
            Logger.debug("legacy", `Ignoring message from non-private chat: ${msg.chat.id} of type ${msg.chat.type}`);
            return;
        }

        const { author, workflowId } = await TelegramLegacyInstance.workflowLegacySignalArguments(msg);

        const result = await TelegramLegacyInstance.downloadTelegramFile(workflowId, msg.voice.file_id, Config.LOCAL_STORAGE(String(msg.chat.id)));
        if (!result) {
            Logger.error(workflowId, `Failed to download voice message with file_id: ${msg.voice.file_id}`);
            return;
        }

        const payload = `<voice><file_id>${msg.voice.file_id}</file_id><duration>${msg.voice.duration}</duration><mime_type>${msg.voice.mime_type || ""}</mime_type><file_size>${msg.voice.file_size || ""}</file_size></voice>`;
        await signalLegacyWorkflowExternalContext(workflowId, author, payload);

        TelegramInstance.setTelegramIndicator(msg.chat.id, "upload_voice");
        const transcript = await generateTranscription(workflowId, result);

        TelegramInstance.setTelegramIndicator(msg.chat.id, "typing");
        return signalLegacyWorkflowMessage(workflowId, author, transcript);
    }

    public static async handleContactMessage(msg: Message): Promise<void> {
        if (!msg.from || !msg.contact) {
            return;
        }

        if (msg.chat.type !== "private") {
            Logger.debug("legacy", `Ignoring message from non-private chat: ${msg.chat.id} of type ${msg.chat.type}`);
            return;
        }

        const { author, workflowId } = await TelegramLegacyInstance.workflowLegacySignalArguments(msg);

        // A contact shared right after /phone pairs the number for SIP calls instead of becoming chat context.
        const pairing = await handlePhonePairingContact(workflowId, String(msg.chat.id), msg.from.id, msg.contact);
        if (pairing) {
            return TelegramInstance.sendMessageWrapper(String(msg.chat.id), pairing.text, pairing.replyMarkup ? { reply_markup: pairing.replyMarkup } : {});
        }

        const payload = `<contact><first_name>${msg.contact.first_name}</first_name><last_name>${msg.contact.last_name || ""}</last_name><user_id>${msg.contact.user_id || ""}</user_id><vcard>${msg.contact.vcard || ""}</vcard><phone_number>${msg.contact.phone_number}</phone_number></contact>`;
        return signalLegacyWorkflowExternalContext(workflowId, author, payload);
    }


    public static async handleLocationMessage(msg: Message): Promise<void> {
        if (!msg.from || !msg.location) {
            return;
        }

        if (msg.chat.type !== "private") {
            Logger.debug("legacy", `Ignoring message from non-private chat: ${msg.chat.id} of type ${msg.chat.type}`);
            return;
        }

        const { author, workflowId } = await TelegramLegacyInstance.workflowLegacySignalArguments(msg);
        const payload = `<location><latitude>${msg.location.latitude}</latitude><longitude>${msg.location.longitude}</longitude></location>`;
        return signalLegacyWorkflowExternalContext(workflowId, author, payload);
    }

    public static async handleTextMessage(msg: Message): Promise<void> {
        if (!msg.from || !msg.text) {
            return;
        }

        if (msg.chat.type !== "private") {
            Logger.debug("legacy", `Ignoring message from non-private chat: ${msg.chat.id} of type ${msg.chat.type}`);
            return;
        }

        const { author, workflowId } = await TelegramLegacyInstance.workflowLegacySignalArguments(msg);
        if (msg.forward_origin) {
            const originaldate = new Date(msg.forward_origin.date * 1000).toISOString();

            Logger.info(workflowId, `Received forwarded message of type '${msg.forward_origin.type}' with original date '${originaldate}'`);
            Logger.debug(workflowId, `Forwarded message content: ${JSON.stringify(msg)}`);
            if ((msg.forward_origin as MessageOriginUser).sender_user) {
                const forwardUser = (msg.forward_origin as MessageOriginUser).sender_user;
                const forwardUserName = forwardUser.last_name ? `${forwardUser.first_name} ${forwardUser.last_name}` : forwardUser.first_name;
                const payload = `<forwarded><original_date>${originaldate}</original_date><original_text>${msg.text}</original_text></forwarded>`;
                return signalLegacyWorkflowExternalContext(workflowId, forwardUserName, payload);
            }

            if ((msg.forward_origin as MessageOriginHiddenUser).sender_user_name) {
                const payload = `<forwarded><original_date>${originaldate}</original_date><original_text>${msg.text}</original_text></forwarded>`;
                return signalLegacyWorkflowExternalContext(workflowId, (msg.forward_origin as MessageOriginHiddenUser).sender_user_name, payload);
            }

            if ((msg.forward_origin as MessageOriginChat).sender_chat) {
                const forwardChat = (msg.forward_origin as MessageOriginChat).sender_chat;
                const payload = `<forwarded><original_date>${originaldate}</original_date><original_text>${msg.text}</original_text></forwarded>`;
                return signalLegacyWorkflowExternalContext(workflowId, forwardChat.title || "Unknown Chat", payload);
            }

            if ((msg.forward_origin as MessageOriginChannel).chat) {
                const forwardChannel = (msg.forward_origin as MessageOriginChannel).chat;
                const payload = `<forwarded><original_date>${originaldate}</original_date><original_text>${msg.text}</original_text></forwarded>`;
                return signalLegacyWorkflowExternalContext(workflowId, forwardChannel.title || "Unknown Channel", payload);
            }
        }

        TelegramInstance.setTelegramIndicator(msg.chat.id, "typing");
        return signalLegacyWorkflowMessage(workflowId, author, msg.text);
    }

    public static async handleTextCommandMessage(msg: Message): Promise<void> {
        if (!msg.from || !msg.text) {
            return;
        }

        if (msg.chat.type !== "private") {
            Logger.debug("legacy", `Ignoring message from non-private chat: ${msg.chat.id} of type ${msg.chat.type}`);
            return;
        }

        const { author, workflowId } = await TelegramLegacyInstance.workflowLegacySignalArguments(msg);
        return handleCommand(workflowId, author, msg);
    }

    public static async handleLegacyNoOpMessage(msg: Message): Promise<void> {
        if (!msg.from) {
            return;
        }

        if (msg.chat.type !== "private") {
            Logger.debug("legacy", `Ignoring message from non-private chat: ${msg.chat.id} of type ${msg.chat.type}`);
            return;
        }

        Logger.debug("legacy", "Ignoring unsupported message type in legacy mode.");
    }

    private static workflowLegacySignalArguments(msg: Message): { author: string; workflowId: string; } {
        const workflowId = createWorkflowId("legacy", String(msg.chat.id));
        return {
            author: msg.from!.last_name ? `${msg.from!.first_name} ${msg.from!.last_name}` : `${msg.from!.first_name}`,
            workflowId,
        };
    }

    private static async downloadTelegramFile(workflowId: string, fileId: string, downloadPath: string): Promise<string | null> {
        const bot = TelegramInstance.instance();
        try {
            const telegramFileInfo = await bot.getFile(fileId);
            if (telegramFileInfo.file_path) {
                Logger.debug(workflowId, `Downloading file from Telegram - ${telegramFileInfo.file_id}, ${telegramFileInfo.file_path}, ${telegramFileInfo.file_size}`);
            }

            const file = await bot.downloadFile(fileId, downloadPath);
            return file;
        } catch (err: unknown) {
            const error = err as Error;
            Logger.error(workflowId, `Error downloading file from Telegram: ${error.message}`, error);
        }
        return null;
    }

}