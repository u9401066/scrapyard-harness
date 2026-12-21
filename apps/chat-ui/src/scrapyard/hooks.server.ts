// Scrapyard project conversations use the Harness API and SQLite.
import { redirect } from "@sveltejs/kit";
import type { Handle } from "@sveltejs/kit/hooks";
import { renderer } from "#lib/server/orca";
import { workspaceGate } from "#lib/server/scrapyard";
import { building } from "$app/env";

export const handle: Handle = async ({ event, resolve }) => {
	if (building) return resolve(event);
	if (event.url.pathname === "/" && ["GET", "HEAD"].includes(event.request.method) && renderer())
		redirect(307, "/orca" + event.url.search);
	return (await workspaceGate(event)) ?? resolve(event);
};
