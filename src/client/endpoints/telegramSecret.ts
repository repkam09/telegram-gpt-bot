import { NextFunction, Request, Response } from "express";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { Logger } from "../../singletons/logger";

export const TELEGRAM_SECRET_HEADER = "x-telegram-bot-api-secret-token";

/**
 * Secret Telegram sends back in the X-Telegram-Bot-Api-Secret-Token header of every webhook request. It is generated
 * per process and registered with setWebHook at startup, so it only lives in memory and a restart rotates it. A UUID
 * fits Telegram's rules for the value (1-256 characters of A-Z, a-z, 0-9, _ and -).
 */
export const TELEGRAM_WEBHOOK_SECRET: string = randomUUID();

/** Express middleware that rejects any request whose secret header does not match, before its body is parsed. */
export function verifyTelegramSecret(secret: string = TELEGRAM_WEBHOOK_SECRET) {
    const expected = Buffer.from(secret);
    return (req: Request, res: Response, next: NextFunction) => {
        const header = req.get(TELEGRAM_SECRET_HEADER);
        const received = Buffer.from(header ?? "");
        if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
            Logger.warn("telegram", `Rejected Telegram webhook request with ${header ? "an invalid" : "no"} secret token`);
            return res.sendStatus(401);
        }
        return next();
    };
}
