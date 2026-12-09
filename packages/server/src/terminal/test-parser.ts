import type { TestSummary } from "@scrapyard/protocol";

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function parseTestSummary(stdout: string, stderr: string): TestSummary | null {
  const combined = `${stdout}\n${stderr}`.replace(ANSI_PATTERN, "");
  return (
    parseVitest(combined) ??
    parseJest(combined) ??
    parsePytest(combined) ??
    parseGoTest(combined) ??
    parseCargoTest(combined) ??
    parseNodeTest(combined)
  );
}

function parseVitest(text: string): TestSummary | null {
  const match = text.match(
    /Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(\d+)\s+passed(?:\s*\|\s*(\d+)\s+skipped)?/i,
  );
  if (!match) {
    return null;
  }
  const failed = Number(match[1] ?? 0);
  const passed = Number(match[2] ?? 0);
  const skipped = Number(match[3] ?? 0);
  const failures: TestSummary["failures"] = [];
  for (const line of text.split("\n")) {
    const failLine = line.match(/^\s*(?:FAIL|×)\s+(.+)$/);
    if (failLine?.[1] && failures.length < 20) {
      failures.push({ name: failLine[1].trim(), message: failLine[1].trim() });
    }
  }
  return { framework: "vitest", passed, failed, skipped, failures };
}

function parseJest(text: string): TestSummary | null {
  const match = text.match(
    /Tests:\s+(?:(\d+)\s+failed,\s*)?(?:(\d+)\s+skipped,\s*)?(\d+)\s+passed/i,
  );
  if (!match) {
    return null;
  }
  const failed = Number(match[1] ?? 0);
  const skipped = Number(match[2] ?? 0);
  const passed = Number(match[3] ?? 0);
  const failures: TestSummary["failures"] = [];
  for (const line of text.split("\n")) {
    const failLine = line.match(/^\s*●\s+(.+)$/);
    if (failLine?.[1] && failures.length < 20) {
      failures.push({ name: failLine[1].trim(), message: failLine[1].trim() });
    }
  }
  return { framework: "jest", passed, failed, skipped, failures };
}

function parsePytest(text: string): TestSummary | null {
  const summary = text.match(/=+\s*([^=\n]*(?:passed|failed)[^=\n]*)\s*=+/i);
  if (!summary?.[1]) {
    return null;
  }
  const passed = Number(summary[1].match(/(\d+)\s+passed/i)?.[1] ?? 0);
  const failed = Number(summary[1].match(/(\d+)\s+failed/i)?.[1] ?? 0);
  const skipped = Number(summary[1].match(/(\d+)\s+skipped/i)?.[1] ?? 0);
  if (passed === 0 && failed === 0 && skipped === 0) {
    return null;
  }
  const failures: TestSummary["failures"] = [];
  for (const line of text.split("\n")) {
    const failLine = line.match(/^FAILED\s+([^\s]+)(?:\s+-\s+(.*))?$/);
    if (failLine?.[1] && failures.length < 20) {
      const [file] = failLine[1].split("::");
      failures.push({
        name: failLine[1],
        ...(file ? { file } : {}),
        message: (failLine[2] ?? failLine[1]).trim(),
      });
    }
  }
  return { framework: "pytest", passed, failed, skipped, failures };
}

function parseGoTest(text: string): TestSummary | null {
  const passed = (text.match(/^---\s+PASS:/gm) ?? []).length;
  const failedMatches = [...text.matchAll(/^---\s+FAIL:\s+(\S+)/gm)];
  if (passed === 0 && failedMatches.length === 0) {
    return null;
  }
  return {
    framework: "go-test",
    passed,
    failed: failedMatches.length,
    skipped: (text.match(/^---\s+SKIP:/gm) ?? []).length,
    failures: failedMatches.slice(0, 20).map((match) => ({
      name: match[1] ?? "go test",
      message: match[0],
    })),
  };
}

function parseCargoTest(text: string): TestSummary | null {
  const match = text.match(
    /test result:\s+(?:ok|FAILED)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;\s+(\d+)\s+ignored/i,
  );
  if (!match) {
    return null;
  }
  const failures: TestSummary["failures"] = [];
  for (const line of text.split("\n")) {
    const failLine = line.match(/^test\s+(\S+)\s+\.\.\.\s+FAILED$/);
    if (failLine?.[1] && failures.length < 20) {
      failures.push({ name: failLine[1], message: failLine[0] });
    }
  }
  return {
    framework: "cargo-test",
    passed: Number(match[1] ?? 0),
    failed: Number(match[2] ?? 0),
    skipped: Number(match[3] ?? 0),
    failures,
  };
}

function parseNodeTest(text: string): TestSummary | null {
  const passed = text.match(/^ℹ\s+pass\s+(\d+)/m);
  const failed = text.match(/^ℹ\s+fail\s+(\d+)/m);
  if (!passed && !failed) {
    return null;
  }
  const skipped = text.match(/^ℹ\s+skipped\s+(\d+)/m);
  const failures: TestSummary["failures"] = [];
  for (const line of text.split("\n")) {
    const failLine = line.match(/^✖\s+(.+)$/);
    if (failLine?.[1] && failures.length < 20) {
      failures.push({ name: failLine[1].trim(), message: failLine[1].trim() });
    }
  }
  return {
    framework: "node-test",
    passed: Number(passed?.[1] ?? 0),
    failed: Number(failed?.[1] ?? 0),
    skipped: Number(skipped?.[1] ?? 0),
    failures,
  };
}
