import { Database } from "../database";
import { Config } from "../singletons/config";

/**
 * Phone pairing for SIP calls. A Telegram user pairs the phone number on their Telegram account by sharing their own
 * contact after /phone; inbound SIP calls are only accepted from a paired number whose user is whitelisted.
 *
 * The caller's number comes from the SIP headers of the OpenAI webhook, which a caller can spoof. That is an accepted
 * trade-off for a handful of known users: this keeps strangers off the line, it is not strong authentication.
 */

/** How long after /phone a shared contact is taken as a pairing rather than ordinary chat context. */
export const PAIRING_WINDOW_MS = 10 * 60 * 1000;

/** SIP headers that carry the caller's number, most trustworthy first. */
const CALLER_HEADERS = ["p-asserted-identity", "from"];

type SipHeader = { name: string; value: string };

export type SipCallerResolution =
    | { ok: true; chatId: string; phoneNumber: string }
    | { ok: false; reason: "no_caller_number" | "not_paired" | "not_whitelisted"; phoneNumber?: string };

/** Pairing needs the SIP webhook to be reachable: the API server must be on and the webhook secret set. */
export function isSipPairingAvailable(): boolean {
    return Config.HENNOS_API_ENABLED && !!Config.OPENAI_WEBHOOK_SECRET;
}

/**
 * Reduces a phone number to its digits ("+1 (555) 123-4567" -> "15551234567"). Telegram sends numbers with the
 * country code but usually without "+", and SIP sends E.164 with "+", so digits are what both have in common.
 * Returns null for anything that cannot be an E.164 number (7 to 15 digits).
 */
export function normalizePhoneNumber(raw: string | undefined | null): string | null {
    if (!raw) {
        return null;
    }

    const digits = raw.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) {
        return null;
    }
    return digits;
}

/**
 * Extracts the caller's number from a SIP header value such as `"Mark" <sip:+15551234567@example.com>;tag=abc` or
 * `<tel:+15551234567>`. Only the user part of the URI is used, so digits in the host or parameters are ignored.
 */
export function phoneNumberFromSipHeaderValue(value: string): string | null {
    const uri = /(?:sips?|tel):([^@;>\s]+)/i.exec(value);
    return normalizePhoneNumber(uri ? uri[1] : value);
}

/** The caller's number from P-Asserted-Identity, falling back to From. Header names are case-insensitive. */
export function callerNumberFromSipHeaders(headers: SipHeader[] | undefined): string | null {
    if (!headers) {
        return null;
    }

    for (const name of CALLER_HEADERS) {
        const header = headers.find((h) => h.name.toLowerCase() === name);
        const number = header ? phoneNumberFromSipHeaderValue(header.value) : null;
        if (number) {
            return number;
        }
    }
    return null;
}

// Chats that ran /phone recently, keyed by chatId, valued by expiry time. In memory only: after a restart the user
// just runs /phone again.
const pendingPairings = new Map<string, number>();

export function startPhonePairing(chatId: string, now: number = Date.now()): void {
    pendingPairings.set(chatId, now + PAIRING_WINDOW_MS);
}

/** True (and clears the request) if this chat ran /phone within the pairing window. */
export function consumePendingPhonePairing(chatId: string, now: number = Date.now()): boolean {
    const expiresAt = pendingPairings.get(chatId);
    pendingPairings.delete(chatId);
    return expiresAt !== undefined && expiresAt > now;
}

export function cancelPhonePairing(chatId: string): void {
    pendingPairings.delete(chatId);
}

/**
 * Pairs `phoneNumber` with the chat, replacing any number the chat paired before. A number can only belong to one
 * chat; pairing it again from another Telegram account moves it there (Telegram ties a number to one account).
 */
export async function pairPhoneNumber(chatId: string, phoneNumber: string): Promise<void> {
    const db = Database.instance();
    await db.$transaction([
        db.phonePairing.deleteMany({ where: { chatId: BigInt(chatId), NOT: { phoneNumber } } }),
        db.phonePairing.upsert({
            where: { phoneNumber },
            create: { phoneNumber, chatId: BigInt(chatId) },
            update: { chatId: BigInt(chatId), createdAt: new Date() },
        }),
    ]);
}

export async function getPairedPhoneNumber(chatId: string): Promise<string | null> {
    const pairing = await Database.instance().phonePairing.findFirst({
        where: { chatId: BigInt(chatId) },
        orderBy: { createdAt: "desc" },
    });
    return pairing?.phoneNumber ?? null;
}

export async function unpairPhoneNumbers(chatId: string): Promise<number> {
    const result = await Database.instance().phonePairing.deleteMany({ where: { chatId: BigInt(chatId) } });
    return result.count;
}

/**
 * Decides whether an inbound SIP call may be accepted: the caller's number must be paired and its user whitelisted
 * (development mode skips the whitelist, as it does for Telegram).
 */
export async function resolveSipCaller(headers: SipHeader[] | undefined): Promise<SipCallerResolution> {
    const phoneNumber = callerNumberFromSipHeaders(headers);
    if (!phoneNumber) {
        return { ok: false, reason: "no_caller_number" };
    }

    const db = Database.instance();
    const pairing = await db.phonePairing.findUnique({ where: { phoneNumber } });
    if (!pairing) {
        return { ok: false, reason: "not_paired", phoneNumber };
    }

    if (!Config.HENNOS_DEVELOPMENT_MODE) {
        const user = await db.user.findUnique({ where: { chatId: pairing.chatId }, select: { whitelisted: true } });
        if (!user?.whitelisted) {
            return { ok: false, reason: "not_whitelisted", phoneNumber };
        }
    }

    return { ok: true, chatId: pairing.chatId.toString(), phoneNumber };
}

/** "15551234567" -> "+1•••••4567", for logs and messages that should not show the whole number. */
export function maskPhoneNumber(phoneNumber: string): string {
    return `+${phoneNumber.slice(0, phoneNumber.length > 10 ? phoneNumber.length - 10 : 1)}${"•".repeat(5)}${phoneNumber.slice(-4)}`;
}
