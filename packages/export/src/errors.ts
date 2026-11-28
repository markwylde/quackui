/** A failure of the export itself, with the API error code it maps to. */
export class ExportError extends Error {
  constructor(
    readonly code: "export_too_large" | "nothing_to_export" | "block_not_exportable",
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }

  static tooLarge(limitBytes: number) {
    return new ExportError(
      "export_too_large",
      `The file would be larger than ${Math.round(limitBytes / 1024 / 1024)} MB; add filters or export one block`,
      { limitBytes },
    );
  }
}
