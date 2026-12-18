// Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0).
import type { ObjectId } from "bson";
import type { ManagedBy } from "./Conversation";

export interface ConvSidebar {
	id: ObjectId | string;
	title: string;
	updatedAt: Date;
	pendingDecisions?: number;
	archived?: boolean;
	repoId?: string;
	model?: string;
	avatarUrl?: string | Promise<string | undefined>;
	/** Started in ML Intern mode — the sidebar marks these and shows their turn status. */
	mlAssistant?: boolean;
	managedBy?: ManagedBy;
}
