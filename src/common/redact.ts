/**
 * Environment variables whose values must never appear in logs. The Telegram bot token is the main one: it is part
 * of every Bot API URL (and of the webhook path), so library errors and URLs can carry it.
 */
const SECRET_ENV_VARS = [
    "TELEGRAM_BOT_KEY",
    "OPENAI_API_KEY",
    "OPENAI_WEBHOOK_SECRET",
    "LITELLM_API_KEY",
    "LIFEFORCE_AUTH_TOKEN",
    "TEMPORAL_API_KEY",
];

// Very short values would match ordinary text, and no real secret is this short.
const MIN_SECRET_LENGTH = 8;

export const REDACTED = "<redacted>";

/** Replaces every occurrence of a known secret value in `text` with `<redacted>`. */
export function redactSecrets<T extends string | undefined>(text: T): T {
    if (!text) {
        return text;
    }

    let result: string = text;
    for (const name of SECRET_ENV_VARS) {
        // Read the raw environment rather than Config, whose getters throw for required values that are missing.
        const value = process.env[name];
        if (value && value.length >= MIN_SECRET_LENGTH && result.includes(value)) {
            result = result.split(value).join(REDACTED);
        }
    }
    return result as T;
}
