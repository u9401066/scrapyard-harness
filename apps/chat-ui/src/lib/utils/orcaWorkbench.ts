// SPDX-License-Identifier: Apache-2.0

import type { workbenchLabels } from "@scrapyard/client/presentation";
import type { ProjectSummary } from "@scrapyard/protocol";
import type { WorkspaceView } from "#lib/orca-mobile/MobileHomeTabBar.svelte";
import { subscribeToTheme } from "#lib/switchTheme";
import { loadWorkbench } from "./orcaRenderer";

export type { ProjectSummary };
export type WorkbenchIntent =
	| WorkspaceView
	| "newChat"
	| "tasks"
	| "projects"
	| "assembly"
	| "plugins"
	| "commands"
	| "terminal"
	| "select"
	| "rename"
	| "archive"
	| "restore"
	| "lightweight";
type Projection = {
	labels: typeof workbenchLabels;
	projects: ProjectSummary[];
	projectsLoading: boolean;
	projectsUnavailable: boolean;
	sessions: {
		id: string;
		title: string;
		repoId?: string | null;
		updatedAt: number;
		archived: boolean;
		pendingDecisions: number;
	}[];
	id: string;
	title: string;
	ready: boolean;
	menuRequest: number;
	hasRoute: boolean;
	hasRepo: boolean;
	showTerminal: boolean;
	view: WorkspaceView;
	progress: { done: number; total: number };
	connection: string;
	online: boolean;
	fallback: string;
};
export type WorkbenchHost = {
	projection: Projection;
	dispatch: (intent: WorkbenchIntent, id?: string) => void;
	failed: () => void;
};
type Snapshot = Projection & { dark: boolean };
type Mounted = { update: (state: Snapshot) => void; dispose: () => void };
export type Renderer = {
	contract: number;
	mount: (
		element: HTMLElement,
		initial: Snapshot,
		dispatch: WorkbenchHost["dispatch"],
		failed: () => void,
	) => Mounted;
};

// One light DOM transcript survives both shell switches and all background updates.
export function connectWorkbench(element: HTMLElement, host: WorkbenchHost | undefined) {
	let active: Mounted | undefined;
	let generation = 0;
	let dark = document.documentElement.classList.contains("dark");
	let unsubscribe: (() => void) | undefined;
	function clear() {
		generation++;
		unsubscribe?.();
		unsubscribe = undefined;
		active?.dispose();
		active = undefined;
	}
	function render() {
		if (active && host) active.update({ ...host.projection, dark });
	}
	async function start() {
		const version = ++generation;
		const fallback = () => {
			if (version !== generation) return;
			clear();
			element.shadowRoot?.replaceChildren(document.createElement("slot"));
			host?.failed();
		};
		try {
			const renderer = await loadWorkbench();
			if (version !== generation || !host) return;
			if (renderer.contract !== 1) throw new Error("Incompatible workbench");
			unsubscribe = subscribeToTheme(({ isDark }) => {
				dark = isDark;
				render();
			});
			active = renderer.mount(
				element,
				{ ...host.projection, dark },
				(action, id) => host?.dispatch(action, id),
				() => queueMicrotask(fallback),
			);
		} catch {
			fallback();
		}
	}
	if (host) void start();
	return {
		update(next: WorkbenchHost | undefined) {
			const wasActive = !!host;
			host = next;
			if (!next && wasActive) clear();
			else if (next && !wasActive) void start();
			else render();
		},
		destroy: clear,
	};
}
