// SPDX-License-Identifier: Apache-2.0
import { renderer } from "#lib/server/orca";
import { publicIdeUrl } from "#lib/server/scrapyard";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = () => ({
	orcaAvailable: !!renderer(),
	publicIdeUrl: publicIdeUrl(process.env.SCRAPYARD_IDE_URL),
});
