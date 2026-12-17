// Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0).
import type { ObjectId } from "bson";
import type { Timestamps } from "./Timestamps";

export interface User extends Timestamps {
	_id: ObjectId;

	username?: string;
	name: string;
	email?: string;
	avatarUrl: string | undefined;
	hfUserId: string;
	/** Internal bot identity, never an OAuth user. Credentials stay in server configuration. */
	slackBotTeamId?: string;
	isAdmin?: boolean;
	isEarlyAccess?: boolean;
}
