import { authorizeBrowser, pairingPage } from "#lib/server/scrapyard";
import type { Actions, PageServerLoad } from "./$types";
export const load: PageServerLoad = pairingPage;
export const actions: Actions = { default: authorizeBrowser };
