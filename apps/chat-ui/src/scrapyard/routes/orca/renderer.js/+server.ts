// SPDX-License-Identifier: Apache-2.0

import { error } from "@sveltejs/kit";
import { renderer } from "#lib/server/orca";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = () => {
	const build = renderer();
	if (!build) error(404, "Orca renderer unavailable");
	return new Response(build.script, {
		headers: {
			"content-type": "text/javascript; charset=utf-8",
			"cache-control": "private, no-store",
			"x-content-type-options": "nosniff",
			"cross-origin-resource-policy": "same-origin",
		},
	});
};
