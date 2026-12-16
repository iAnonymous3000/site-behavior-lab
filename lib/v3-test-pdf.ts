/** One page with an ASCII text stream and the font mapping used by the PDF reader. */
export function makeTestPdfV3(reportId: string, domain: string): Buffer {
  const title = `${domain}: Privacy & Behavior Evidence\nReport ID: ${reportId}`;
  const stream = (text: string) => `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  const hex = (s: string) => Buffer.from(s, "ascii").toString("hex");
  const [first, second] = title.split("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 5 0 R >>",
    stream("begincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n1 beginbfrange\n<20> <7E> <0020>\nendbfrange\nendcmap"),
    stream(`BT /F1 10 Tf 24 730 Td <${hex(first)}> Tj 0 -14 Td <${hex(second)}> Tj ET`)
  ];
  let content = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const offset = content.length;
    content += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  const start = content.length;
  content += `xref\n0 7\n0000000000 65535 f \n${offsets.join("")}`;
  return Buffer.from(content + `trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`, "ascii");
}
