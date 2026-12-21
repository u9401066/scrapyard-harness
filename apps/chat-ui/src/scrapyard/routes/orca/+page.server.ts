// SPDX-License-Identifier: Apache-2.0

import { redirect } from "@sveltejs/kit";
import { renderer } from "#lib/server/orca";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ url }) => {
	if (!renderer()) redirect(307, "/workspaces" + url.search);
};
