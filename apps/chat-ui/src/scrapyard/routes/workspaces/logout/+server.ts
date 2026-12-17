import { forgetBrowser } from "#lib/server/scrapyard";
import type { RequestHandler } from "./$types";
export const POST: RequestHandler = forgetBrowser;
