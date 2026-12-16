import { describe, expect, it, vi } from "vitest";
import { REDACTED, redactSecrets } from "./redact";

const TOKEN = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";

describe("redactSecrets", () => {
    it("replaces every occurrence of the bot token", () => {
        vi.stubEnv("TELEGRAM_BOT_KEY", TOKEN);
        const text = `GET https://api.telegram.org/bot${TOKEN}/getUpdates failed; retrying /bot${TOKEN}`;
        expect(redactSecrets(text)).toBe(`GET https://api.telegram.org/bot${REDACTED}/getUpdates failed; retrying /bot${REDACTED}`);
    });

    it("redacts the other configured secrets", () => {
        vi.stubEnv("LITELLM_API_KEY", "sk-litellm-abcdef");
        vi.stubEnv("OPENAI_WEBHOOK_SECRET", "whsec_abcdef123");
        expect(redactSecrets("key=sk-litellm-abcdef secret=whsec_abcdef123")).toBe(`key=${REDACTED} secret=${REDACTED}`);
    });

    it("leaves text alone when no secret is set or present", () => {
        expect(redactSecrets("nothing to see here")).toBe("nothing to see here");
        vi.stubEnv("TELEGRAM_BOT_KEY", TOKEN);
        expect(redactSecrets("still nothing")).toBe("still nothing");
    });

    it("ignores values too short to be a real secret", () => {
        vi.stubEnv("TELEGRAM_BOT_KEY", "abc");
        expect(redactSecrets("abcdef")).toBe("abcdef");
    });

    it("passes undefined and empty strings through", () => {
        expect(redactSecrets(undefined)).toBeUndefined();
        expect(redactSecrets("")).toBe("");
    });
});
