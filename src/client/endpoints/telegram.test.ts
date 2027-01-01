import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TELEGRAM_SECRET_HEADER, TELEGRAM_WEBHOOK_SECRET } from "./telegramSecret";

const init = vi.fn();
const handleUpdate = vi.fn();

vi.mock("../telegram", () => ({
    TelegramInstance: {
        instance: () => ({ init, handleUpdate }),
    },
}));

const TOKEN = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";

describe("TelegramWebhookInstance", () => {
    let server: Server;
    let baseUrl: string;

    beforeEach(async () => {
        vi.stubEnv("TELEGRAM_BOT_KEY", TOKEN);
        init.mockReset();
        handleUpdate.mockReset();

        const { TelegramWebhookInstance } = await import("./telegram");
        const app = express();
        TelegramWebhookInstance.init(app);
        server = await new Promise<Server>((resolve) => {
            const s = app.listen(0, "127.0.0.1", () => resolve(s));
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    function postUpdate(headers: Record<string, string>, body = JSON.stringify({ update_id: 1 })) {
        return fetch(`${baseUrl}/bot${TOKEN}`, {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body,
        });
    }

    it("generates a secret Telegram accepts", () => {
        expect(TELEGRAM_WEBHOOK_SECRET).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
    });

    it("processes an update that carries the secret token", async () => {
        const res = await postUpdate({ [TELEGRAM_SECRET_HEADER]: TELEGRAM_WEBHOOK_SECRET });
        expect(res.status).toBe(200);
        expect(handleUpdate).toHaveBeenCalledWith({ update_id: 1 });
    });

    it("fails the request, so Telegram redelivers, when the bot cannot initialize", async () => {
        init.mockRejectedValue(new Error("getMe failed"));
        const res = await postUpdate({ [TELEGRAM_SECRET_HEADER]: TELEGRAM_WEBHOOK_SECRET });
        expect(res.status).toBe(500);
        expect(handleUpdate).not.toHaveBeenCalled();
    });

    it("rejects an update without the secret token", async () => {
        const res = await postUpdate({});
        expect(res.status).toBe(401);
        expect(handleUpdate).not.toHaveBeenCalled();
    });

    it("rejects an update with the wrong secret token", async () => {
        const res = await postUpdate({ [TELEGRAM_SECRET_HEADER]: "not-the-secret" });
        expect(res.status).toBe(401);
        expect(handleUpdate).not.toHaveBeenCalled();
    });

    it("rejects before parsing the body", async () => {
        const res = await postUpdate({}, "{not json");
        expect(res.status).toBe(401);
    });
});
