// Modified from Hugging Face Chat UI 4c3e8db, src/lib/stores/composerDrafts.ts (Apache-2.0).
// Scope drafts to one mounted workspace. Only text and the retry ID travel with a conversation.
export type PendingTurn = { id: string; text: string; session: string };
type ComposerDraft = { draft: string; retry?: PendingTurn };
const MAX_DRAFTS = 20;

export function createComposerDrafts() {
	const drafts = new Map<string, ComposerDraft>();
	function saveComposerDraft(conversationId: string, draft: ComposerDraft) {
		if (!conversationId) return;
		drafts.delete(conversationId);
		if (!draft.draft.trim()) return;
		drafts.set(conversationId, draft);
		// Maps iterate oldest first.
		for (const id of drafts.keys()) {
			if (drafts.size <= MAX_DRAFTS) break;
			drafts.delete(id);
		}
	}
	function takeComposerDraft(conversationId: string): ComposerDraft {
		const draft = drafts.get(conversationId);
		drafts.delete(conversationId);
		return draft ?? { draft: "" };
	}
	function delivered(turn: PendingTurn) {
		const saved = drafts.get(turn.session);
		if (saved?.retry?.id !== turn.id) return;
		if (saved.draft.trim() === turn.text) drafts.delete(turn.session);
		else saved.retry = undefined;
	}
	return { saveComposerDraft, takeComposerDraft, delivered };
}
