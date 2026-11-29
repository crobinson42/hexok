/** How Redis quotes the arguments of a command it does not know. They end the message. */
const QUOTED_ARGUMENTS = /, with args beginning with:[\s\S]*$/;

/**
 * Removes command arguments from an ioredis error and returns the same error, so its class, `code`, and `command.name` stay.
 * Arguments can hold a payload or a password. ioredis puts them on `command.args`, Redis can quote them in the message, and a failed `MULTI` holds more errors in `previousErrors`.
 * An error with no ioredis `command` is returned as it is.
 */
export function redactArguments<T>(error: T): T {
  if (!(error instanceof Error)) return error;
  const { command, previousErrors } = error as {
    command?: { name?: unknown; args?: unknown } | null;
    previousErrors?: unknown;
  };
  if (Array.isArray(command?.args)) {
    // A new array, because ioredis still owns the command's own one.
    const args = command.args.map(() => '[REDACTED]');
    Object.assign(error, { command: { ...command, args } });
    redactMessage(error);
  }
  if (Array.isArray(previousErrors)) previousErrors.forEach(redactArguments);
  return error;
}

/** The stack starts with a copy of the message. */
function redactMessage(error: Error): void {
  const { message, stack } = error;
  const redacted = message.replace(QUOTED_ARGUMENTS, '');
  if (redacted === message) return;
  error.message = redacted;
  if (stack !== undefined) error.stack = stack.replace(message, () => redacted);
}
