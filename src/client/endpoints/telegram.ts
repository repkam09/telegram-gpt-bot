import express, { Express, Request, Response } from "express";
import { Config } from "../../singletons/config";
import { TelegramInstance } from "../telegram";
import { Logger } from "../../singletons/logger";
import { verifyTelegramSecret } from "./telegramSecret";

export class TelegramWebhookInstance {
    public static init(app: Express) {
        // Set up endpoints for Telegram Webhook mode. Requests must carry the secret token registered with setWebHook.
        app.post(`/bot${Config.TELEGRAM_BOT_KEY}`, verifyTelegramSecret(), express.json(), async (req: Request, res: Response) => {
            const bot = TelegramInstance.instance();
            Logger.debug(undefined, `Telegram Webhook: ${JSON.stringify(req.body)}`);
            // Initialize first: if that fails the request fails too, and Telegram delivers the update again.
            await bot.init();
            await bot.handleUpdate(req.body);
            return res.sendStatus(200);
        });

        app.get(`/bot${Config.TELEGRAM_BOT_KEY}`, (req: Request, res: Response) => {
            return res.status(200).send("OK");
        });
    }
}
