export function getStartMessage(): string {
    return `Hennos is a conversational chat assistant powered by a number of different large language models.

Hennos is available to whitelisted users only. Your messages will be subject to moderation before being sent to the bot.

Hennos supports the following features for whitelisted users:
- Basic text conversations with the bot.
- Chat memory is stored allowing the bot to respond conversationally.
- Voice messages as input.
- Image messages as input.
- GPS location based context (if the user sends a location, the bot will take that into account in future conversation).

Commands:
- /memory lists what Hennos remembers about you; /memory <file> shows one memory file.
- /forget <file> deletes a memory file; /forget all deletes every memory.
- /reset clears your conversation history (memories are kept).
- /help shows this message.

For more information check out the [GitHub repository](https://github.com/repkam09/telegram-gpt-bot).
`;
}
