import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "../../tests/helpers/wait";

const handlers = vi.hoisted(() => ({
    handleTextMessage: vi.fn(),
    handleTextCommandMessage: vi.fn(),
    handleDocumentMessage: vi.fn(),
    handlePhotoMessage: vi.fn(),
    handleLegacyNoOpMessage: vi.fn(),
}));

vi.mock("./legacy/legacy", () => ({ TelegramLegacyInstance: handlers }));

const TOKEN = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";

const chat = { id: 42, type: "private", first_name: "Ada" };
const from = { id: 42, is_bot: false, first_name: "Ada" };

function message(update_id: number, fields: Record<string, unknown>) {
    return { update_id, message: { message_id: update_id, date: 0, chat, from, ...fields } };
}

type Call = { method: string; body: BodyInit | null | undefined; };

describe("TelegramInstance", () => {
    let calls: Call[];
    let updates: unknown[];
    let downloadDir: string;
    let TelegramInstance: typeof import("./telegram").TelegramInstance;

    // Stands in for api.telegram.org. The long poll hands out `updates` once and then stays open.
    const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url === `https://api.telegram.org/file/bot${TOKEN}/photos/file_7.jpg`) {
            return new Response("image-bytes");
        }

        const method = url.slice(url.lastIndexOf("/") + 1);
        calls.push({ method, body: init?.body });

        const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }));
        switch (method) {
            case "getMe":
                return ok({ id: 1, is_bot: true, first_name: "Hennos", username: "hennos_bot" });
            case "getFile":
                return ok({ file_id: "abc", file_unique_id: "u", file_path: "photos/file_7.jpg" });
            case "getUpdates": {
                if (updates.length) {
                    return ok(updates.splice(0));
                }
                return new Promise<Response>((_, reject) => {
                    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
                });
            }
            case "sendMessage": {
                const params = init?.body as URLSearchParams;
                if (params.get("parse_mode") === "HTML" && params.get("text") === "reject me") {
                    return new Response(JSON.stringify({ ok: false, error_code: 400, description: "can't parse entities" }), { status: 400 });
                }
                return ok({});
            }
            default:
                return ok(true);
        }
    });

    beforeEach(async () => {
        calls = [];
        updates = [];
        downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-test-"));
        Object.values(handlers).forEach((handler) => handler.mockReset().mockResolvedValue(undefined));
        vi.stubEnv("TELEGRAM_BOT_KEY", TOKEN);
        vi.stubEnv("HENNOS_DEVELOPMENT_MODE", "true");
        vi.stubGlobal("fetch", fakeFetch);
        vi.resetModules();
        ({ TelegramInstance } = await import("./telegram"));
    });

    afterEach(() => {
        TelegramInstance.instance().stop();
        vi.unstubAllGlobals();
        fs.rmSync(downloadDir, { recursive: true, force: true });
    });

    it("routes each message to one handler, without waiting for slow ones", async () => {
        // The first handler never finishes; everything after it must still be dispatched.
        handlers.handleTextMessage.mockReturnValueOnce(new Promise(() => undefined));
        updates = [
            message(1, { text: "hello" }),
            message(2, { text: "/help" }),
            message(3, { document: { file_id: "d", file_unique_id: "d" } }),
            message(4, { animation: { file_id: "g" }, document: { file_id: "g", file_unique_id: "g" } }),
            { update_id: 5, edited_message: { message_id: 1, date: 0, chat, from, text: "edited" } },
            message(6, { photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }] }),
        ];

        await TelegramInstance.init();
        await waitFor(() => handlers.handlePhotoMessage.mock.calls.length === 1);

        expect(handlers.handleTextMessage).toHaveBeenCalledTimes(1);
        expect(handlers.handleTextCommandMessage).toHaveBeenCalledTimes(1);
        expect(handlers.handleDocumentMessage).toHaveBeenCalledTimes(1);
        expect(handlers.handleLegacyNoOpMessage).toHaveBeenCalledTimes(1);
        const methods = calls.map((call) => call.method);
        expect(methods.indexOf("deleteWebhook")).toBeLessThan(methods.indexOf("getUpdates"));
    });

    it("downloads a file into the given directory", async () => {
        await TelegramInstance.init();

        const result = await TelegramInstance.downloadTelegramFile("test", "abc", downloadDir);

        expect(result).toBe(path.join(downloadDir, "file_7.jpg"));
        expect(fs.readFileSync(result!, "utf8")).toBe("image-bytes");
    });

    it("sends reply markup as JSON and falls back to plain text", async () => {
        await TelegramInstance.init();

        await TelegramInstance.sendMessageWrapper("42", "reject me", { reply_markup: { remove_keyboard: true } });

        const sent = calls.filter((call) => call.method === "sendMessage").map((call) => Object.fromEntries(call.body as URLSearchParams));
        const markup = JSON.stringify({ remove_keyboard: true });
        expect(sent).toEqual([
            { chat_id: "42", text: "reject me", parse_mode: "HTML", reply_markup: markup },
            { chat_id: "42", text: "reject me", reply_markup: markup },
        ]);
    });

    it("uploads a sticker without a set back as a photo", async () => {
        vi.stubEnv("LOCAL_STORAGE", "");
        updates = [message(1, { sticker: { file_id: "abc", file_unique_id: "u" } })];

        await TelegramInstance.init();
        await waitFor(() => calls.some((call) => call.method === "sendPhoto"));

        const body = await new Response(calls.find((call) => call.method === "sendPhoto")!.body).text();
        expect(body).toContain("filename=\"file_7.jpg\"\r\nContent-Type: image/webp\r\n\r\nimage-bytes");
        expect(body).toContain(JSON.stringify({ message_id: 1 }));
        fs.rmSync(path.join(os.tmpdir(), "file_7.jpg"), { force: true });
    });
});
