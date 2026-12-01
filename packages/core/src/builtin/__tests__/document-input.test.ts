import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";
import type { ToolContext } from "../../types/tool.js";
import { readFileTool } from "../read-file.js";

function textPdf() {
  const stream = "BT /F1 12 Tf 72 720 Td (PDF Vellum) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  return (
    pdf +
    "xref\n0 6\n0000000000 65535 f \n" +
    offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  );
}

it("reads native Word, Excel and PDF text through the file tool", async () => {
  const workingDir = await mkdtemp(join(tmpdir(), "vellum-office-"));
  const ctx: ToolContext = {
    workingDir,
    sessionId: "docs",
    messageId: "turn",
    callId: "read",
    abortSignal: new AbortController().signal,
    checkPermission: async () => true,
  };
  try {
    const files: Array<[string, string | Uint8Array, string]> = [
      ["brief.pdf", textPdf(), "PDF Vellum"],
      [
        "notes.docx",
        zipSync({
          "word/document.xml": strToU8(
            '<w:document xmlns:w="urn:w"><w:p><w:t>Hello Vellum</w:t></w:p></w:document>'
          ),
        }),
        "Hello Vellum",
      ],
      [
        "sheet.xlsx",
        zipSync({
          "xl/worksheets/sheet1.xml": strToU8(
            '<worksheet><sheetData><row><c r="B3" t="inlineStr"><is><t>Example</t></is></c></row></sheetData></worksheet>'
          ),
        }),
        "B3\tExample",
      ],
    ];
    for (const [path, bytes, expected] of files) {
      await writeFile(join(workingDir, path), bytes);
      const result = await readFileTool.execute({ path }, ctx);
      expect(result).toMatchObject({
        success: true,
        output: { content: expect.stringContaining(expected) },
      });
    }
  } finally {
    await rm(workingDir, { recursive: true, force: true });
  }
});
