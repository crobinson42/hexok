/** A file of the check that a person has to correct. */
export class CheckFileError extends Error {}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new CheckFileError(
      `it is not JSON: ${error instanceof Error ? error.message : error}`,
    );
  }
}
