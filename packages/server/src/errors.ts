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

/** Distinguish a provider's explicit context rejection from unrelated 400s. */
export class ContextOverflowError extends ModelError {
  override name = "ContextOverflowError";
}
export function checkContextOverflow(status: number, body: string): void {
  if (![400, 413, 422].includes(status)) return;
  let reason = body.slice(0, 4096);
  if (/^\s*[{[]/.test(body)) {
    if (body.length > 65536) return;
    try {
      const value = JSON.parse(body);
      const error = value?.error ?? value;
      reason =
        typeof error === "string"
          ? error
          : [error?.code, error?.type, error?.message, error?.detail]
              .filter((v) => typeof v === "string")
              .join(" ");
    } catch {
      return;
    }
  }
  if (
    /context_length_exceeded|context_window_exceeded|exceed_context_size_error|maximum context length|context (?:window|length|size) (?:is )?(?:exceeded|too (?:long|large))|exceeds? the (?:available )?context (?:window|size)|too many tokens in (?:the )?(?:request|prompt)/i.test(
      reason.slice(0, 4096),
    )
  ) {
    throw new ContextOverflowError(
      "Model rejected the request because it exceeded its context window",
    );
  }
}
