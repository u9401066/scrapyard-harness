const SENSITIVE_ENV_PATTERNS = [
  /^SCRAPYARD_/i,
  /(?:^|_)(?:API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|PRIVATE_KEY)(?:$|_)/i,
  /^AWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)$/i,
  /^GH_TOKEN$/i,
  /^GITHUB_TOKEN$/i,
  /^OPENAI_/i,
  /^ANTHROPIC_/i,
  /^GEMINI_/i,
  /^GOOGLE_API_KEY$/i,
];

export function sanitizedChildEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) {
      continue;
    }
    if (SENSITIVE_ENV_PATTERNS.some((pattern) => pattern.test(key))) {
      continue;
    }
    safe[key] = value;
  }
  return safe;
}
