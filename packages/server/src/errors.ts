export class ScrapyardError extends Error {
  override name = "ScrapyardError";
}

export class PolicyViolationError extends ScrapyardError {
  override name = "PolicyViolationError";
}

export class RepositoryError extends ScrapyardError {
  override name = "RepositoryError";
}

export class CheckpointError extends ScrapyardError {
  override name = "CheckpointError";
}

export class HookError extends ScrapyardError {
  override name = "HookError";
}

export class ModelError extends ScrapyardError {
  override name = "ModelError";
}

export class WorkflowConflictError extends ScrapyardError {
  override name = "WorkflowConflictError";
}

export class StoreError extends ScrapyardError {
  override name = "StoreError";
}

export class StaleSessionError extends StoreError {
  override name = "StaleSessionError";
}
