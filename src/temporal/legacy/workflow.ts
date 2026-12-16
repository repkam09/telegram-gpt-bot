import {
    ActivityFailure,
    allHandlersFinished,
    condition,
    continueAsNew,
    defineSignal,
    patched,
    proxyActivities,
    setHandler,
    workflowInfo,
    log
} from "@temporalio/workflow";
import type * as activities from "./activities";
import { LegacyWorkflowInput } from "./interface";
import { CompletionContextToolCallEntry, CompletionContextToolResponseEntry } from "../../provider";

type WorkflowContextEntry = CompletionContextToolCallEntry | CompletionContextToolResponseEntry;

const { persistLegacyAgentMessage, persistLegacyUserMessage, broadcastLegacyAgentMessage } = proxyActivities<typeof activities>({
    startToCloseTimeout: "15 seconds",
    retry: {
        backoffCoefficient: 1,
        initialInterval: "3 seconds",
        maximumAttempts: 5,
    },
});

const { classifyPromptComplexity } = proxyActivities<typeof activities>({
    startToCloseTimeout: "1 minute",
    retry: {
        backoffCoefficient: 1,
        initialInterval: "3 seconds",
        maximumAttempts: 3,
    },
});

const { legacyCompletion, legacyAction } = proxyActivities<typeof activities>({
    startToCloseTimeout: "15 minutes", // LLMs, especially Local ones, can be slow
    retry: {
        backoffCoefficient: 1,
        initialInterval: "3 seconds",
        maximumAttempts: 5,
    },
});

// Tools with external side effects are not idempotent: a retry after a timeout could repeat the side effect,
// so they get one attempt and any failure goes back to the model as the tool result.
const { legacyAction: legacyActionOnce } = proxyActivities<typeof activities>({
    startToCloseTimeout: "15 minutes",
    retry: {
        maximumAttempts: 1,
    },
});

// A failed activity surfaces as an ActivityFailure whose own message is generic ("Activity task failed").
// The useful message, the one thrown by the activity itself, is on the cause.
function failureMessage(err: unknown): string {
    if (err instanceof ActivityFailure && err.cause) {
        return err.cause.message;
    }

    return (err instanceof Error) ? err.message : String(err);
}

export const legacyWorkflowMessageSignal = defineSignal<[string, string, string]>(
    "legacyWorkflowMessage",
);

export async function legacyWorkflow(input: LegacyWorkflowInput): Promise<void> {
    const pending = input.continueAsNew
        ? input.continueAsNew.pending
        : [];

    setHandler(legacyWorkflowMessageSignal, (message: string, author: string, date: string) => {
        pending.push({
            message,
            author,
            date,
        });
    });

    let tools: WorkflowContextEntry[] = [];
    let iterations = 0;

    await condition(() => pending.length > 0);

     
    while (true) {
        try {
            // Grab all the pending messages and put them into the database. Messages that arrive while tools are
            // running wait until this turn has its answer: persisting them now would put them in the history ahead of
            // the tool calls that came before them. They start the next turn instead.
            if (tools.length === 0 || !patched("defer-pending-during-tool-loop")) {
                while (pending.length > 0) {
                    const entry = pending.shift()!;
                    await persistLegacyUserMessage({
                        name: entry.author,
                        message: entry.message,
                    });
                }
            }

            const classification = await classifyPromptComplexity({
                iterations,
                hasToolContext: tools.length > 0,
            });

            const agentThought = await legacyCompletion({ context: tools, iterations, classification });
            if (agentThought.__type === "string") {
                await persistLegacyAgentMessage({
                    message: agentThought.payload,
                });

                await broadcastLegacyAgentMessage({
                    message: agentThought.payload,
                });

                if (workflowInfo().continueAsNewSuggested) {
                    await allHandlersFinished();
                    return continueAsNew<typeof legacyWorkflow>({
                        continueAsNew: {
                            pending,
                        },
                    });
                } else {
                    tools = [];
                    iterations = 0;
                    await condition(() => pending.length > 0);
                }
            }

            if (agentThought.__type === "action") {
                const pending = agentThought.payload.map(async (payload) => {
                    const runAction = payload.idempotent === false ? legacyActionOnce : legacyAction;
                    try {
                        const actionResult = await runAction(
                            payload.name,
                            payload.input,
                        );
                        tools.push({ role: "tool_call", name: payload.name, input: payload.input, id: payload.id });
                        tools.push({ role: "tool_response", id: payload.id, result: actionResult });
                    } catch (err: unknown) {
                        const message = failureMessage(err);
                        log.error("Error processing tool " + payload.name + ": (id=" + payload.id + ") " + message);
                        tools.push({ role: "tool_call", name: payload.name, input: payload.input, id: payload.id });
                        tools.push({ role: "tool_response", id: payload.id, result: `Error executing tool ${payload.name}: ${message}` });
                    }
                });

                await Promise.all(pending);
                iterations++;
            }

        } catch (err: unknown) {
            // Log error and continue - activity failures are transient
            const message = (err instanceof Error) ? err.message : String(err);
            log.error("Error in legacyWorkflow main loop:" + message);

            await broadcastLegacyAgentMessage({
                message: "An error occurred while processing the conversation. Please try again. If the issue persists, contact the administrator.",
            });

            throw err; // rethrow to fail the workflow
        }
    }
}

