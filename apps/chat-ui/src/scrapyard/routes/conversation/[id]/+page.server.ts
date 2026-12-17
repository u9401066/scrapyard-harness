import { error, redirect } from "@sveltejs/kit";
export const load = ({ params }: { params: { id: string } }) => {
	if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(params.id))
		error(404, "Project session unavailable");
	redirect(307, "/workspaces?session=" + params.id);
};
