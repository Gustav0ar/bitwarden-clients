import { FlightRecorderEvent } from "@bitwarden/sdk-internal";

const CSV_COLUMNS = ["timestamp", "level", "target", "message", "fields"] as const;

function formatCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Build a CSV download payload for {@link FlightRecorderEvent}s.
 *
 * Returns a `fileName` of the form `Bitwarden-diagnostic-report-YYYY-MM-DD.csv`
 * and a CSV-encoded `blobData` ready to pass to `FileDownloadService.download`.
 *
 * @param events The events to encode.
 * @param date The date used for the filename. Defaults to `new Date()`.
 */
export function buildFlightRecorderCsvExport(
  events: FlightRecorderEvent[],
  date: Date = new Date(),
): { fileName: string; blobData: string } {
  const datePart = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const fileName = `Bitwarden-diagnostic-report-${datePart}.csv`;

  if (events.length === 0) {
    return { fileName, blobData: "" };
  }

  const lines = [
    CSV_COLUMNS.join(","),
    ...events.map((e) =>
      [new Date(e.timestamp).toISOString(), e.level, e.target, e.message, JSON.stringify(e.fields)]
        .map((cell) => formatCsvCell(cell ?? ""))
        .join(","),
    ),
  ];

  return { fileName, blobData: lines.join("\r\n") };
}
