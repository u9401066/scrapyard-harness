// Scrapyard project conversations use the Harness API and SQLite.
import type { Handle } from "@sveltejs/kit/hooks";
import { workspaceGate } from "#lib/server/scrapyard";
import { building } from "$app/env";
export const handle: Handle = async ({ event, resolve }) =>
	building ? resolve(event) : ((await workspaceGate(event)) ?? resolve(event));
