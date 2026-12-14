import { describe, expect, it } from "vitest";
import { markdownToTelegramHtml, splitMessage } from "./telegramFormat";

describe("markdownToTelegramHtml", () => {
    it("escapes HTML special characters in plain text", () => {
        expect(markdownToTelegramHtml("if a < b && c > d")).toBe("if a &lt; b &amp;&amp; c &gt; d");
    });

    it("converts bold, italic and strikethrough", () => {
        expect(markdownToTelegramHtml("**bold** and *italic* and _also italic_ and ~~gone~~"))
            .toBe("<b>bold</b> and <i>italic</i> and <i>also italic</i> and <s>gone</s>");
    });

    it("leaves underscores inside words and URLs alone", () => {
        expect(markdownToTelegramHtml("snake_case_name at https://example.com/a_b_c"))
            .toBe("snake_case_name at https://example.com/a_b_c");
    });

    it("does not treat a list bullet or arithmetic as italics", () => {
        expect(markdownToTelegramHtml("2 * 3 * 4")).toBe("2 * 3 * 4");
    });

    it("converts links and escapes their URLs", () => {
        expect(markdownToTelegramHtml("see [the **docs**](https://example.com/?a=1&b=2)"))
            .toBe("see <a href=\"https://example.com/?a=1&amp;b=2\">the <b>docs</b></a>");
    });

    it("renders inline code without applying emphasis inside it", () => {
        expect(markdownToTelegramHtml("run `a_b * c<d>` now")).toBe("run <code>a_b * c&lt;d&gt;</code> now");
    });

    it("renders fenced code blocks with their language", () => {
        const markdown = "Example:\n```ts\nconst x = a < b && **not bold**;\n```\nDone.";
        expect(markdownToTelegramHtml(markdown)).toBe(
            "Example:\n<pre><code class=\"language-ts\">const x = a &lt; b &amp;&amp; **not bold**;</code></pre>\nDone.",
        );
    });

    it("still renders an unterminated code block as code", () => {
        expect(markdownToTelegramHtml("```\nleft open")).toBe("<pre><code>left open</code></pre>");
    });

    it("turns headings into bold lines and bullets into dots", () => {
        expect(markdownToTelegramHtml("## Plan\n- first *step*\n  * nested\n1. numbered"))
            .toBe("<b>Plan</b>\n• first <i>step</i>\n  • nested\n1. numbered");
    });

    it("groups consecutive quoted lines into one blockquote", () => {
        expect(markdownToTelegramHtml("> one\n> two\nafter")).toBe("<blockquote>one\ntwo</blockquote>\nafter");
    });

    it("replaces horizontal rules", () => {
        expect(markdownToTelegramHtml("above\n---\nbelow")).toBe("above\n──────────\nbelow");
    });
});

describe("splitMessage", () => {
    it("returns short messages unchanged", () => {
        expect(splitMessage("hello", 100)).toEqual(["hello"]);
    });

    it("splits on paragraph boundaries and keeps every chunk within the limit", () => {
        const paragraphs = Array.from({ length: 10 }, (_, i) => `Paragraph ${i} ` + "word ".repeat(20).trim());
        const text = paragraphs.join("\n\n");

        const chunks = splitMessage(text, 300);

        expect(chunks.length).toBeGreaterThan(1);
        for (const chunk of chunks) {
            expect(chunk.length).toBeLessThanOrEqual(300);
            expect(chunk.startsWith("Paragraph")).toBe(true);
        }
        expect(chunks.join("\n\n")).toBe(text);
    });

    it("falls back to spaces rather than cutting through a word", () => {
        const text = "alpha beta gamma delta ".repeat(20).trim();
        const chunks = splitMessage(text, 50);

        for (const chunk of chunks) {
            expect(chunk.length).toBeLessThanOrEqual(50);
        }
        expect(chunks.join(" ")).toBe(text);
    });

    it("hard-splits a single unbroken run of text", () => {
        const chunks = splitMessage("x".repeat(250), 100);
        expect(chunks.every((chunk) => chunk.length <= 100)).toBe(true);
        expect(chunks.join("")).toBe("x".repeat(250));
    });

    it("closes and reopens a code fence that spans two chunks", () => {
        const code = Array.from({ length: 30 }, (_, i) => `line ${i};`).join("\n");
        const text = `Here is the code:\n\n\`\`\`ts\n${code}\n\`\`\`\n\nThat is all.`;

        const chunks = splitMessage(text, 200);

        expect(chunks.length).toBeGreaterThan(1);
        for (const chunk of chunks) {
            expect(chunk.length).toBeLessThanOrEqual(200);
            // Every chunk has balanced fences, so each one renders correctly on its own.
            const fences = chunk.split("\n").filter((line) => line.startsWith("```")).length;
            expect(fences % 2).toBe(0);
        }
        expect(chunks[1].startsWith("```ts\n")).toBe(true);
    });
});
