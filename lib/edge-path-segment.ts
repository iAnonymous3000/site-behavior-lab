/**
 * Decode one segment once. Reject ambiguous separators at the Worker before
 * dispatch. Static file handling may decode the *whole* path while dynamic
 * routes see individual segments. Never forward a path we cannot classify.
 */
export function decodePathSegment(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value);
    return /[\/\\\u0000-\u001f\u007f]/.test(decoded) ? null : decoded;
  } catch {
    return null;
  }
}
