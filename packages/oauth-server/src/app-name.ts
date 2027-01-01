const MAX_CHARACTERS = 30;

/** Control, invisible, and text-reversing characters, and the blank Braille pattern. */
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/**
 * An app's own name for itself, made safe to show: one short line of
 * characters a person can see, with at least one letter or number.
 */
export function appName(raw: string | undefined): string {
  const name = Array.from(
    (raw ?? '').replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim(),
  );
  if (!/[\p{L}\p{N}]/u.test(name.join(''))) return 'An app with no name';
  if (name.length <= MAX_CHARACTERS) return name.join('');
  const short = name
    .slice(0, MAX_CHARACTERS - 1)
    .join('')
    .trim();
  return `${short}…`;
}
