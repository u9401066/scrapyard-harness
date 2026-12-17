// Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0).
import type { ObjectId } from "bson";
import type { ReviewStatus } from "./Review";
import type { Timestamps } from "./Timestamps";
import type { User } from "./User";

export interface Assistant extends Timestamps {
	_id: ObjectId;
	createdById: User["_id"] | string; // user id or session
	createdByName?: User["username"];
	avatar?: string;
	name: string;
	description?: string;
	modelId: string;
	exampleInputs: string[];
	preprompt: string;
	userCount?: number;
	review: ReviewStatus;
	// Web search / RAG removed in this build
	generateSettings?: {
		temperature?: number;
		top_p?: number;
		frequency_penalty?: number;
		top_k?: number;
	};
	dynamicPrompt?: boolean;
	searchTokens: string[];
	last24HoursCount: number;
}

// Removed duplicate unused SortKey enum (shared enum exists elsewhere)
