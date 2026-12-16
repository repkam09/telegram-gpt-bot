import type { Contact, ReplyKeyboardMarkup, ReplyKeyboardRemove } from "node-telegram-bot-api";
import { Logger } from "../../singletons/logger";
import {
    cancelPhonePairing,
    consumePendingPhonePairing,
    getPairedPhoneNumber,
    maskPhoneNumber,
    normalizePhoneNumber,
    pairPhoneNumber,
    PAIRING_WINDOW_MS,
    startPhonePairing,
    unpairPhoneNumbers,
} from "../../realtime/pairing";

export type PhoneReply = {
    text: string;
    replyMarkup?: ReplyKeyboardMarkup | ReplyKeyboardRemove;
};

const SHARE_BUTTON = "Share my phone number";
const CANCEL_COMMAND = "/phone cancel";

const shareKeyboard: ReplyKeyboardMarkup = {
    keyboard: [[{ text: SHARE_BUTTON, request_contact: true }], [{ text: CANCEL_COMMAND }]],
    one_time_keyboard: true,
    resize_keyboard: true,
};

const removeKeyboard: ReplyKeyboardRemove = { remove_keyboard: true };

/** /phone (pair), /phone remove (unpair), /phone cancel (stop a pairing that was started). */
export async function phoneCommand(workflowId: string, chatId: string, args: string): Promise<PhoneReply> {
    switch (args.toLowerCase()) {
        case "": {
            startPhonePairing(chatId);
            const current = await getPairedPhoneNumber(chatId);
            const minutes = PAIRING_WINDOW_MS / 60000;
            return {
                text: [
                    current
                        ? `Your phone number ${maskPhoneNumber(current)} is paired, so Hennos answers calls from it. Tap "${SHARE_BUTTON}" to pair the number on your Telegram account instead.`
                        : `Pair your phone number so Hennos answers when you call it. Tap "${SHARE_BUTTON}" below to share the number on your Telegram account.`,
                    `The button works for the next ${minutes} minutes. Send \`/phone remove\` to unpair.`,
                ].join("\n\n"),
                replyMarkup: shareKeyboard,
            };
        }

        case "cancel":
            cancelPhonePairing(chatId);
            return { text: "Phone pairing cancelled.", replyMarkup: removeKeyboard };

        case "remove": {
            cancelPhonePairing(chatId);
            const count = await unpairPhoneNumbers(chatId);
            Logger.info(workflowId, `/phone remove deleted ${count} phone pairing(s) for chatId ${chatId}`);
            return {
                text: count > 0 ? "Your phone number is unpaired. Hennos will no longer answer calls from it." : "You have no paired phone number.",
                replyMarkup: removeKeyboard,
            };
        }

        default:
            return { text: "Send `/phone` to pair your phone number for calls, or `/phone remove` to unpair it." };
    }
}

/**
 * Handles a contact shared in a private chat. Returns null when the chat has no pairing in progress, so the caller
 * treats the contact as ordinary chat context; otherwise pairs the number and returns the reply to send.
 */
export async function handlePhonePairingContact(workflowId: string, chatId: string, fromId: number, contact: Contact): Promise<PhoneReply | null> {
    if (!consumePendingPhonePairing(chatId)) {
        return null;
    }

    // Only the user's own contact counts: the share button sends it with their user_id, a forwarded contact does not.
    if (contact.user_id !== fromId) {
        startPhonePairing(chatId);
        return { text: `That is not your own contact. Tap "${SHARE_BUTTON}" to share the number on your Telegram account.`, replyMarkup: shareKeyboard };
    }

    const phoneNumber = normalizePhoneNumber(contact.phone_number);
    if (!phoneNumber) {
        Logger.warn(workflowId, `Phone pairing failed for chatId ${chatId}: unusable phone number`);
        return { text: "Sorry, that phone number could not be read. Please try `/phone` again.", replyMarkup: removeKeyboard };
    }

    await pairPhoneNumber(chatId, phoneNumber);
    Logger.info(workflowId, `Paired phone number ${maskPhoneNumber(phoneNumber)} with chatId ${chatId}`);
    return {
        text: `Paired ${maskPhoneNumber(phoneNumber)}. Hennos will answer calls from this number. Send \`/phone remove\` to unpair.`,
        replyMarkup: removeKeyboard,
    };
}
