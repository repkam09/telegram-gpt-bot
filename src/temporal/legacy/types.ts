export type LegacyAgenticResponse = LegacyStringResponse | LegacyActionResponse;

export type LegacyActionResponse = {
    __type: "action";
    payload: {
        name: string;
        input: Record<string, string>;
        id: string;
        /** False for tools with external side effects; the workflow runs those with a single attempt. Absent means true. */
        idempotent?: boolean;
    }[];
}

export type LegacyStringResponse = {
    __type: "string";
    payload: string;
}
