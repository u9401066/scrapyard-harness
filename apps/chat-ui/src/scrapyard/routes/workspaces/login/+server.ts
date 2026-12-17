// Old bookmarks and open pre-upgrade login forms enter the same pairing page.
import { redirect } from "@sveltejs/kit";
import { authorizeBrowser, requireOrigin } from "#lib/server/scrapyard";
import type { RequestHandler } from "./$types";
export const GET: RequestHandler = ({ url }) => redirect(303, "/workspaces/pair" + url.search);
export const POST: RequestHandler = async (event) => {
	requireOrigin(event);
	await authorizeBrowser(event);
	redirect(303, "/workspaces/pair" + event.url.search);
};
