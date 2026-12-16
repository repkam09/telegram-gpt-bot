import express, { Express, Request, Response } from "express";
import { Logger } from "../singletons/logger";
import { Config } from "../singletons/config";
import { TelegramWebhookInstance } from "./endpoints/telegram";
import { HennosRealtime } from "../realtime/sip";

export class WebhookInstance {
    static _instance: Express;

    static instance(): Express {
        if (!WebhookInstance._instance) {
            Logger.info("WebhookInstance", "Creating new Express instance for Webhook API");
            WebhookInstance._instance = express();
        }
        return WebhookInstance._instance;
    }

    static async init() {
        Logger.info("WebhookInstance", "Starting Hennos Webhook API");

        if (!Config.HENNOS_API_ENABLED) {
            Logger.info("WebhookInstance", "Hennos Webhook API is disabled. Skipping initialization.");
            return;
        }

        const app = WebhookInstance.instance();

        app.get("/healthz", (req: Request, res: Response) => {
            return res.status(200).send("OK");
        });

        if (Config.HENNOS_TELEGRAM_ENABLED) {
            TelegramWebhookInstance.init(app);
        }

        // The SIP webhook signature is computed over the raw request body, so this route reads it as text
        // and parses the JSON itself after the signature has been verified.
        app.post("/hennos/realtime/sip", express.text({ type: "*/*" }), HennosRealtime.middleware());

        app.listen(Config.HENNOS_API_PORT, () => {
            Logger.info("webhook", `Hennos Webhook API server is listening on ${Config.HENNOS_API_PORT}`);
        });

        return app;
    }
}
