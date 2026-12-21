// Shared by the browser pool and the routes without loading Playwright
// just to classify a failure or serve an already cached PDF.
export class ReportPdfUnavailableError extends Error {
  constructor(message: string, readonly status = 503) {
    super(message);
    this.name = "ReportPdfUnavailableError";
  }
}
