// SPDX-License-Identifier: Apache-2.0
import { readonly, writable } from "svelte/store";

const key = "scrapyard:message-size";
export const messageSizes = {
	compact: "0.875rem",
	regular: "var(--text-smd, 0.94rem)",
	large: "1.125rem",
};
export type MessageSize = keyof typeof messageSizes;

let pendingSave = false;
export const isMessageSizeSaved = () => !pendingSave;

const size = writable<MessageSize>("regular", (set) => {
	if (pendingSave || typeof window === "undefined") return;
	try {
		const saved = localStorage.getItem(key);
		set(saved === "compact" || saved === "large" ? saved : "regular");
	} catch {
		// Storage may be disabled. Keep the in-memory choice for this tab.
	}
});

export const messageSize = readonly(size);

export function setMessageSize(next: MessageSize) {
	size.set(next);
	try {
		localStorage.setItem(key, next);
		pendingSave = false;
	} catch {
		pendingSave = true;
	}
	return !pendingSave;
}
