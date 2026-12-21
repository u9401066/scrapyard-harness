// SPDX-License-Identifier: Apache-2.0

import { error } from "@sveltejs/kit";
import { renderer } from "#lib/server/orca";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = () => {
	const build = renderer();
	if (!build) error(404, "Orca renderer unavailable");
	return new Response(build.license + "\n" + build.dependencies, {
		headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
	});
};
