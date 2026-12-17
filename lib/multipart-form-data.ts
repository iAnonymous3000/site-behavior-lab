/**
 * The boundary of a multipart body. A declared multipart Content-Type wins,
 * and yields null when it names no boundary. Otherwise the body's own first
 * line is read as a delimiter (RFC 2046 boundary characters, 1 to 70 of
 * them). undefined means the body is not framed as multipart at all.
 */
export function multipartBoundary(contentType: string | null | undefined, body: string): string | null | undefined {
  if (contentType && /^\s*multipart\//i.test(contentType)) {
    const declared = /;\s*boundary\s*=\s*(?:"([^"]*)"|([^\s;"]+))/i.exec(contentType);
    return declared?.[1] || declared?.[2] || null;
  }
  return /^--([0-9A-Za-z'()+_,./:=? -]{1,70})\r?\n/.exec(body)?.[1];
}

/**
 * Each part's field name and value, for the shape browsers send a FormData
 * body in (RFC 7578): CRLF framing, and exactly one header per part,
 * `Content-Disposition: form-data; name="..."`. A framed part in any other
 * shape (a file part, an extra header, no header block) is skipped and marks
 * the body incomplete. A framing break stops the parse there, keeping the
 * parts already closed by a delimiter, so a truncated beacon keeps its leading
 * fields and still reports that it was not read in full.
 */
export function parseMultipartFormData(
  body: string,
  boundary: string,
  options?: { requireClosedParts: boolean }
): { fields: Array<[string, string]>; complete: boolean } {
  const delimiter = `--${boundary}`;
  const fields: Array<[string, string]> = [];
  if (!body.startsWith(delimiter)) return { fields, complete: false };
  let complete = true;
  let cursor = delimiter.length;
  while (body.startsWith("\r\n", cursor)) {
    const start = cursor + 2;
    const end = body.indexOf(`\r\n${delimiter}`, start);
    if (end === -1) return { fields, complete: false };
    cursor = end + 2 + delimiter.length;
    // A clipped or malformed delimiter cannot prove where an encoded
    // message ends. Leave the original pixel reader's behavior unchanged.
    if (options?.requireClosedParts && !body.startsWith("\r\n", cursor) &&
        !((body.length - cursor === 2 && body.endsWith("--")) ||
          (body.length - cursor === 4 && body.endsWith("--\r\n")))) {
      return { fields, complete: false };
    }
    const part = body.slice(start, end);
    const headerEnd = part.indexOf("\r\n\r\n");
    const name = headerEnd === -1 ? null : formDataPartName(part.slice(0, headerEnd));
    if (name === null) complete = false;
    else fields.push([name, part.slice(headerEnd + 4)]);
  }
  // Only the close delimiter, with at most one trailing CRLF, ends a body
  // whose every part was read.
  const rest = body.slice(cursor);
  return { fields, complete: complete && (rest === "--" || rest === "--\r\n") };
}

/** The field name of a part whose only header is `Content-Disposition: form-data; name="..."`. */
function formDataPartName(headers: string): string | null {
  return /^content-disposition[ \t]*:[ \t]*form-data[ \t]*;[ \t]*name[ \t]*=[ \t]*"([^"\r\n]*)"[ \t]*$/i.exec(headers)?.[1] ?? null;
}
