/** CSV yang aman dibuka di aplikasi spreadsheet. Dipakai browser dan server. */
export const csv = (rows: (string | number)[][]) =>
  rows
    .map((row) =>
      row
        .map((cell) => {
          let text = String(cell);
          // Cegah teks dari AI dibaca sebagai rumus oleh aplikasi spreadsheet.
          if (typeof cell === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
          return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
        })
        .join(","),
    )
    .join("\n") + "\n";
