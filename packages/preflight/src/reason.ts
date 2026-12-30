/** How many `cause` links a reason follows. */
const MAX_DEPTH = 3;

/**
 * Why a check failed, as text for a log. It joins the message, the code when the message lacks it, and the causes, because a driver
 * often hides the real failure in one of them. Node's `AggregateError` for a refused `localhost` has an empty message, so its errors stand in.
 */
export function reasonOf(error: unknown): string {
  return hideCredentials(describe(error, MAX_DEPTH));
}

function describe(error: unknown, depth: number): string {
  if (!(error instanceof Error)) return String(error);
  const code =
    'code' in error && typeof error.code === 'string' ? error.code : '';
  let text = error.message;
  if (text === '' && error instanceof AggregateError) {
    text = error.errors.map((inner) => describe(inner, 0)).join('; ');
  }
  if (text === '') text = code || error.name;
  else if (code !== '' && !text.includes(code)) text = `${text} (${code})`;
  if (depth > 0 && error.cause !== undefined) {
    text = `${text}: ${describe(error.cause, depth - 1)}`;
  }
  return text;
}

/** `redis://user:secret@host` reads `redis://***@host`. */
function hideCredentials(text: string): string {
  return text.replace(/([a-z][a-z\d+.-]*:\/\/)[^\s/]*@/gi, '$1***@');
}
