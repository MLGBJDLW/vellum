import { mkdir, mkdtemp, realpath, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { strToU8, zipSync } from "fflate";
import { expect, it, vi } from "vitest";
import type { ToolContext } from "../../types/tool.js";
import { extractDocument, readFileTool } from "../read-file.js";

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
    const project = join(workingDir, "project");
    await mkdir(project);
    files.push(["table.csv", "name,value\napples,4", "apples,4"]);
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIA6WPR3wAAAABJRU5ErkJggg==";
    await writeFile(join(workingDir, "tiny.png"), Buffer.from(png, "base64"));
    expect(await readFileTool.execute({ path: "tiny.png" }, ctx)).toMatchObject({
      success: true,
      output: { image: { data: png, mimeType: "image/png" } },
    });
    for (const [path, bytes, expected] of files) {
      await writeFile(join(workingDir, path), bytes);
      const result = await readFileTool.execute({ path }, ctx);
      expect(result).toMatchObject({
        success: true,
        output: { content: expect.stringContaining(expected) },
      });
      const externalPath = join(workingDir, path);
      const selectedPath = await realpath(externalPath);
      const external = await readFileTool.execute(
        { path: externalPath },
        {
          ...ctx,
          workingDir: project,
          approveExternalRead: async (selected) => selected === selectedPath,
        }
      );
      expect(external).toMatchObject({
        success: true,
        output: { content: expect.stringContaining(expected) },
      });
    }
  } finally {
    await rm(workingDir, { recursive: true, force: true });
  }
});

it("closes the real document worker on cancellation and on its deadline", async () => {
  const workingDir = await mkdtemp(join(tmpdir(), "vellum-worker-"));
  const file = join(workingDir, "notes.docx");
  const stop = vi.spyOn(Worker.prototype, "terminate");
  try {
    await writeFile(
      file,
      zipSync({ "word/document.xml": strToU8("<document><p><t>hello</t></p></document>") })
    );
    const controller = new AbortController();
    const running = extractDocument(file, ".docx", controller.signal);
    await Promise.resolve();
    controller.abort();
    await expect(running).rejects.toThrow("cancelled");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const deadline = expect(
      extractDocument(file, ".docx", new AbortController().signal)
    ).rejects.toThrow("timed out");
    await Promise.resolve();
    vi.advanceTimersByTime(30_000);
    await deadline;
    expect(stop).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
    await truncate(file, 24 * 1024 * 1024 + 1);
    await expect(extractDocument(file, ".docx", new AbortController().signal)).rejects.toThrow(
      "24 MiB"
    );
  } finally {
    vi.useRealTimers();
    stop.mockRestore();
    await rm(workingDir, { recursive: true, force: true });
  }
});
