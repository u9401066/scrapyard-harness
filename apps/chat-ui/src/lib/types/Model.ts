// Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0).
// Scrapyard renders the client model metadata without an upstream inference server.
export interface Model {
	id: string;
	name: string;
	displayName?: string;
	isRouter: boolean;
	websiteUrl?: string;
	datasetName?: string;
	promptExamples?: { title: string; prompt: string }[];
	description?: string;
	logoUrl?: string;
	modelUrl?: string;
	datasetUrl?: string;
	preprompt: string;
	multimodal: boolean;
	multimodalAcceptedMimetypes?: string[];
	unlisted: boolean;
	hasInferenceAPI: boolean;
	supportsTools: boolean;
	supportsReasoning: boolean;
	supportsArtifacts: boolean;
	defaultProvider?: string;
}
