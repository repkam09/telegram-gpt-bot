/**
 * Collects the transcript of one SIP call from the GPT-Live sideband, in memory only.
 *
 * GPT-Live streams both sides as `session.input_transcript.delta` (caller) and `session.output_transcript.delta`
 * (Hennos) events. There is no "turn done" event, so consecutive deltas from the same speaker are joined into one
 * turn. The sideband replays the last 3 seconds of events when it attaches, so deltas are de-duplicated by
 * `event_id`. Tool calls are recorded as one line each, without their results.
 *
 * Nothing here is persisted: the transcript is dropped once the call is finalized (a later phase summarizes it first).
 */

export type TranscriptSpeaker = "caller" | "hennos" | "tool";

export type TranscriptTurn = {
    speaker: TranscriptSpeaker;
    text: string;
    startMs: number;
    endMs: number;
};

export type TranscriptStats = {
    turns: number;
    callerTurns: number;
    hennosTurns: number;
    toolCalls: number;
    characters: number;
    truncated: boolean;
};

/** Upper bounds so a very long call cannot grow the buffer without limit. */
export const MAX_TRANSCRIPT_TURNS = 200;
export const MAX_TRANSCRIPT_CHARS = 100_000;

export type TranscriptDeltaEvent = {
    type: string;
    event_id?: string;
    delta?: string;
    start_ms?: number;
    end_ms?: number;
};

export class CallTranscript {
    private readonly turns: TranscriptTurn[] = [];
    private readonly seenEventIds = new Set<string>();
    private characters = 0;
    private truncated = false;

    /** Feeds a sideband event. Returns true if it was a transcript event (whether or not it was kept). */
    public handleEvent(event: TranscriptDeltaEvent): boolean {
        let speaker: TranscriptSpeaker;
        if (event.type === "session.input_transcript.delta") {
            speaker = "caller";
        } else if (event.type === "session.output_transcript.delta") {
            speaker = "hennos";
        } else {
            return false;
        }

        if (event.event_id) {
            if (this.seenEventIds.has(event.event_id)) {
                return true;
            }
            this.seenEventIds.add(event.event_id);
        }

        if (typeof event.delta === "string" && event.delta.length > 0) {
            this.append(speaker, event.delta, event.start_ms ?? 0, event.end_ms ?? event.start_ms ?? 0);
        }
        return true;
    }

    /** Records a tool call made during the call, as one line. */
    public addToolCall(name: string, args: string, atMs?: number): void {
        const last = this.turns.at(-1);
        const at = atMs ?? last?.endMs ?? 0;
        this.push({ speaker: "tool", text: `${name}(${args})`, startMs: at, endMs: at });
    }

    public getTurns(): TranscriptTurn[] {
        return this.turns.map((turn) => ({ ...turn }));
    }

    public stats(): TranscriptStats {
        return {
            turns: this.turns.length,
            callerTurns: this.turns.filter((turn) => turn.speaker === "caller").length,
            hennosTurns: this.turns.filter((turn) => turn.speaker === "hennos").length,
            toolCalls: this.turns.filter((turn) => turn.speaker === "tool").length,
            characters: this.characters,
            truncated: this.truncated,
        };
    }

    /** True if the caller said anything at all (an instant hangup or pocket dial has no caller turns). */
    public hasCallerSpeech(): boolean {
        return this.turns.some((turn) => turn.speaker === "caller" && turn.text.trim().length > 0);
    }

    /** Drops everything collected so far. */
    public clear(): void {
        this.turns.length = 0;
        this.seenEventIds.clear();
        this.characters = 0;
    }

    private append(speaker: TranscriptSpeaker, delta: string, startMs: number, endMs: number): void {
        const last = this.turns.at(-1);
        if (last && last.speaker === speaker) {
            if (!this.reserve(delta.length)) {
                return;
            }
            last.text += delta;
            last.endMs = Math.max(last.endMs, endMs);
            return;
        }

        this.push({ speaker, text: delta, startMs, endMs });
    }

    private push(turn: TranscriptTurn): void {
        if (this.turns.length >= MAX_TRANSCRIPT_TURNS || !this.reserve(turn.text.length)) {
            this.truncated = true;
            return;
        }
        this.turns.push(turn);
    }

    private reserve(length: number): boolean {
        if (this.characters + length > MAX_TRANSCRIPT_CHARS) {
            this.truncated = true;
            return false;
        }
        this.characters += length;
        return true;
    }
}
