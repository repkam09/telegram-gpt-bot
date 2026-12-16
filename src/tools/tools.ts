import type { HennosToolCall } from "../provider";
import { Logger } from "../singletons/logger";
import { HennosBaseTool, ToolCallMetadata, ToolCallResponse } from "./BaseTool";

/** Runs the tool calls. A callback that throws rejects the whole call, so the error reaches the caller instead of being lost. */
export async function processDefinedToolCalls(workflowId: string, defined_tools: HennosBaseTool[], tool_calls: [HennosToolCall, ToolCallMetadata][]): Promise<ToolCallResponse[]> {
    return Promise.all(tool_calls.map(async ([tool_call, metadata]) => {
        Logger.debug(workflowId, `Processing tool call: ${tool_call.function.name} with args: ${JSON.stringify(tool_call.function.arguments)}`);
        const ToolMatch = defined_tools.find((Tool) => Tool.definition().function.name === tool_call.function.name);
        if (!ToolMatch) {
            Logger.info(workflowId, `Unknown tool call: ${tool_call.function.name}`);
            Logger.debug(workflowId, `Unknown tool call: ${tool_call.function.name} with args: ${JSON.stringify(tool_call.function.arguments)}`);
            return [`Unknown tool call: ${tool_call.function.name}`, metadata] as [string, ToolCallMetadata];
        }

        Logger.info(workflowId, `Processing tool call: ${tool_call.function.name}`);
        try {
            return await ToolMatch.callback(workflowId, tool_call.function.arguments, metadata);
        } catch (err: unknown) {
            const error = err instanceof Error ? err : new Error(String(err));
            Logger.error(workflowId, `Error processing tool call ${tool_call.function.name}: ${error.message}`, error);
            throw err;
        }
    }));
}
