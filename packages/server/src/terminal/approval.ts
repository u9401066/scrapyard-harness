import { PolicyViolationError } from "../errors.js";

const BLOCKED_COMMANDS = new Set([
  "rm",
  "sudo",
  "shutdown",
  "reboot",
  "poweroff",
  "killall",
  "pkill",
]);

const NETWORK_COMMANDS = new Set(["curl", "wget", "ssh", "scp", "sftp", "nc"]);

export class TerminalApprovalGuard {
  validate(command: string, args: readonly string[]): void {
    const normalized = command.trim();
    if (!normalized || normalized.includes("\0") || normalized.includes("\n")) {
      throw new PolicyViolationError("terminal command must be one executable token");
    }
    if (BLOCKED_COMMANDS.has(normalized) || normalized.endsWith("/rm")) {
      throw new PolicyViolationError(
        `terminal command ${JSON.stringify(normalized)} requires explicit approval`,
      );
    }
    if (NETWORK_COMMANDS.has(normalized)) {
      throw new PolicyViolationError(
        `network command ${JSON.stringify(normalized)} requires explicit approval`,
      );
    }
    if (
      normalized === "git" &&
      args.some((argument) =>
        ["push", "remote", "credential", "--no-verify", "-n"].includes(argument),
      )
    ) {
      throw new PolicyViolationError(
        "git network mutation or verification bypass requires explicit approval",
      );
    }
    if (
      ["docker", "podman"].includes(normalized) &&
      args.some((argument) => ["login", "push", "system", "volume", "rm"].includes(argument))
    ) {
      throw new PolicyViolationError("Docker mutation requires explicit approval");
    }
  }
}
