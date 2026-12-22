// Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0).
import type { Message } from "#lib/types/Message";
import { ToolResultStatus } from "#lib/types/Tool";
import { isMessageToolResultUpdate } from "#lib/utils/messageUpdates";
import { spaceIdToEmbedOrigin } from "#lib/utils/trackio";

const SPACE_PAGE_REGEX = /https:\/\/huggingface\.co\/spaces\/([A-Za-z0-9][\w.-]*)\/([\w-]+)/;

export interface WorkflowSpace {
	url: string;
	label: string;
	spaceId: string;
	messageId: Message["id"];
}

/** Read from the tool's own output, never the model's prose. */
export function collectWorkflowSpaces(
	messages: Array<Pick<Message, "id" | "from" | "updates">>,
): WorkflowSpace[] {
	const found = new Map<string, WorkflowSpace>();
	for (const message of messages) {
		if (message.from !== "assistant") continue;
		for (const update of message.updates ?? []) {
			if (!isMessageToolResultUpdate(update)) continue;
			const { result } = update;
			if (result.status !== ToolResultStatus.Success) continue;
			if (result.call.name !== "create_workflow") continue;
			for (const output of result.outputs) {
				const text = output["text"];
				const match = typeof text === "string" ? text.match(SPACE_PAGE_REGEX) : null;
				if (!match) continue;
				const origin = spaceIdToEmbedOrigin(match[1], match[2]);
				if (!origin) continue;
				const url = `${origin}/?ui=canvas`;
				if (found.has(url)) continue;
				const spaceId = `${match[1]}/${match[2]}`;
				found.set(url, { url, label: spaceId, spaceId, messageId: message.id });
			}
		}
	}
	return [...found.values()];
}
