export function downloadJson(data: unknown, filename: string) {
  downloadText(JSON.stringify(data, null, 2) + "\n", filename, "application/json");
}

export function downloadText(content: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
