/**
 * Formatting for outgoing Telegram messages. The model writes CommonMark-ish Markdown, which Telegram's legacy
 * "Markdown" parse mode rejects far too often, so replies are converted to the small HTML subset Telegram supports
 * (b, i, s, code, pre, a, blockquote) and long replies are split on natural boundaries.
 */

/** Telegram allows 4096 characters per message; leave headroom for the closing fence a split can add. */
export const TELEGRAM_CHUNK_LIMIT = 4000;

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;

export function escapeHtml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

/**
 * Splits `text` into chunks of at most `limit` characters, preferring paragraph breaks, then line breaks, then
 * sentence ends, then spaces. A chunk that ends inside a fenced code block gets the fence closed, and the next
 * chunk reopens it with the same language, so each chunk renders on its own.
 */
export function splitMessage(text: string, limit: number = TELEGRAM_CHUNK_LIMIT): string[] {
    const chunks: string[] = [];
    let remaining = text;

    while (remaining.length > 0) {
        if (remaining.length <= limit) {
            chunks.push(remaining);
            break;
        }

        // Reserve room for a closing fence ("\n```") in case this chunk ends inside a code block.
        const window = remaining.slice(0, limit - 4);
        const cut = findCut(window);

        let chunk = remaining.slice(0, cut).replace(/\s+$/, "");
        remaining = remaining.slice(cut).replace(/^\n+/, "");

        const openFence = unclosedFence(chunk);
        if (openFence) {
            chunk += `\n${openFence.marker}`;
            remaining = `${openFence.marker}${openFence.language}\n${remaining}`;
        }

        if (chunk.length > 0) {
            chunks.push(chunk);
        }
    }

    return chunks;
}

function findCut(window: string): number {
    // Only accept a boundary in the back three quarters of the window, so chunks do not get needlessly small.
    const minimum = Math.floor(window.length / 4);

    const paragraph = window.lastIndexOf("\n\n");
    if (paragraph > minimum) {
        return paragraph + 2;
    }

    const line = window.lastIndexOf("\n");
    if (line > minimum) {
        return line + 1;
    }

    const sentence = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "));
    if (sentence > minimum) {
        return sentence + 2;
    }

    const space = window.lastIndexOf(" ");
    if (space > minimum) {
        return space + 1;
    }

    return window.length;
}

function unclosedFence(chunk: string): { marker: string; language: string } | null {
    let open: { marker: string; language: string } | null = null;
    for (const line of chunk.split("\n")) {
        const match = FENCE.exec(line);
        if (!match) {
            continue;
        }

        if (!open) {
            open = { marker: match[1], language: match[2] };
        } else if (match[1] === open.marker && !match[2]) {
            open = null;
        }
    }
    return open;
}

/** Converts model Markdown to Telegram HTML. Anything it does not recognise is passed through as escaped text. */
export function markdownToTelegramHtml(markdown: string): string {
    const output: string[] = [];
    const lines = markdown.split("\n");

    let code: { marker: string; language: string; lines: string[] } | null = null;
    let quote: string[] = [];

    const flushQuote = () => {
        if (quote.length > 0) {
            output.push(`<blockquote>${quote.join("\n")}</blockquote>`);
            quote = [];
        }
    };

    for (const line of lines) {
        const fence = FENCE.exec(line);

        if (code) {
            if (fence && fence[1] === code.marker && !fence[2]) {
                const attribute = code.language ? ` class="language-${escapeHtml(code.language)}"` : "";
                output.push(`<pre><code${attribute}>${escapeHtml(code.lines.join("\n"))}</code></pre>`);
                code = null;
            } else {
                code.lines.push(line);
            }
            continue;
        }

        if (fence) {
            flushQuote();
            code = { marker: fence[1], language: fence[2], lines: [] };
            continue;
        }

        const quoted = /^\s*>\s?(.*)$/.exec(line);
        if (quoted) {
            quote.push(formatInline(quoted[1]));
            continue;
        }
        flushQuote();

        const heading = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
        if (heading) {
            output.push(`<b>${formatInline(heading[1])}</b>`);
            continue;
        }

        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
            output.push("──────────");
            continue;
        }

        const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
        if (bullet) {
            output.push(`${bullet[1]}• ${formatInline(bullet[2])}`);
            continue;
        }

        output.push(formatInline(line));
    }

    flushQuote();

    // An unterminated code block still gets rendered as code rather than dropped.
    if (code) {
        const attribute = code.language ? ` class="language-${escapeHtml(code.language)}"` : "";
        output.push(`<pre><code${attribute}>${escapeHtml(code.lines.join("\n"))}</code></pre>`);
    }

    return output.join("\n");
}

function formatInline(text: string): string {
    // Inline code, links and bare URLs are swapped for placeholders first so that emphasis rules never touch
    // their contents (an underscore in a URL is not italics). The markers are private-use characters.
    const placeholders: string[] = [];
    const hold = (html: string) => {
        placeholders.push(html);
        return `\uE000${placeholders.length - 1}\uE001`;
    };

    let result = text.replace(/`([^`\n]+)`/g, (_match, code: string) => hold(`<code>${escapeHtml(code)}</code>`));

    result = result.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_match, label: string, url: string) =>
        hold(`<a href="${escapeHtml(url)}">${formatEmphasis(escapeHtml(label))}</a>`));

    result = result.replace(/https?:\/\/[^\s<>"\uE000\uE001]+/g, (url) => hold(escapeHtml(url)));

    result = formatEmphasis(escapeHtml(result));

    return result.replace(/\uE000(\d+)\uE001/g, (_match, index: string) => placeholders[Number(index)]);
}

function formatEmphasis(escaped: string): string {
    return escaped
        .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "<b>$1</b>")
        .replace(/__(?=\S)(.+?)(?<=\S)__/g, "<b>$1</b>")
        .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "<s>$1</s>")
        .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=\S)\*(?![\w*])/g, "<i>$1</i>")
        .replace(/(?<![\w_])_(?=[^\s_])([^_\n]+?)(?<=\S)_(?![\w_])/g, "<i>$1</i>");
}
