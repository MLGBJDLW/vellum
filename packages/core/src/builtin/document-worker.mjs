import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";

const maxInput = 24 * 1024 * 1024;
const maxExpanded = 48 * 1024 * 1024;
const maxText = 4 * 1024 * 1024;

async function readDocument() {
  const file =
    workerData.file ??
    (await open(
      workerData.path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    ));
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Select a regular document file.");
    const { size } = info;
    if (size > maxInput) throw new Error("Document exceeds the 24 MiB extraction limit.");
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
      if (!bytesRead) throw new Error("Document changed during extraction.");
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await file.close();
  }
}

async function pdfText(bytes) {
  const { getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(bytes), {
    verbosity: 0,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    maxImageSize: 1024 * 1024,
    stopAtErrors: true,
  });
  const pages = [];
  let chars = 0;
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const stream = page.streamTextContent().getReader();
      const parts = [];
      try {
        for (;;) {
          const { done, value } = await stream.read();
          if (done) break;
          for (const item of value.items) {
            if (typeof item.str !== "string") continue;
            chars += item.str.length + 1;
            if (chars > maxText) throw new Error("Document text exceeds the extraction limit.");
            parts.push(item.str, item.hasEOL ? "\n" : " ");
          }
        }
      } finally {
        await stream.cancel().catch(() => {});
        page.cleanup();
      }
      pages.push(parts.join("").trim());
    }
    return pages.join("\n\n").trim() || "[PDF contains no extractable text.]";
  } finally {
    await doc.cleanup();
  }
}

async function officeText(bytes, format) {
  const { unzipSync } = await import("fflate");
  const { SaxesParser } = await import("saxes");
  let expanded = 0;
  const entries = unzipSync(bytes, {
    filter(entry) {
      if (
        !(format === ".docx"
          ? entry.name === "word/document.xml"
          : /^xl\/(?:sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(
              entry.name
            ))
      )
        return false;
      if (
        !Number.isSafeInteger(entry.originalSize) ||
        entry.originalSize < 0 ||
        entry.size > bytes.length ||
        (entry.compression === 0 && entry.size !== entry.originalSize)
      )
        throw new Error("Invalid Office entry size.");
      // fflate allocates a fixed originalSize output for deflate and copies size for stored entries.
      expanded += entry.originalSize;
      if (expanded > maxExpanded)
        throw new Error("Office document exceeds the XML extraction limit.");
      return true;
    },
  });
  function parse(name, onOpen, onText, onClose) {
    const xml = entries[name];
    if (!xml) return;
    const parser = new SaxesParser({ xmlns: true });
    parser.on("doctype", () => {
      throw new Error("Office document type declarations are unsupported.");
    });
    parser.on("opentag", onOpen);
    parser.on("text", onText);
    parser.on("closetag", onClose);
    const decoder = new TextDecoder();
    for (let offset = 0; offset < xml.length; offset += 65536) {
      parser.write(decoder.decode(xml.subarray(offset, offset + 65536), { stream: true }));
    }
    parser.write(decoder.decode()).close();
  }
  const output = [];
  let chars = 0;
  function append(text) {
    chars += text.length;
    if (chars > maxText) throw new Error("Document text exceeds the extraction limit.");
    output.push(text);
  }
  if (format === ".docx") {
    if (!entries["word/document.xml"]) throw new Error("Missing Word document body.");
    let text = false;
    parse(
      "word/document.xml",
      (tag) => {
        if (tag.local === "t") text = true;
        if (tag.local === "tab") append("\t");
        if (tag.local === "br") append("\n");
      },
      (value) => {
        if (text) append(value);
      },
      (tag) => {
        if (tag.local === "t") text = false;
        if (tag.local === "p") append("\n");
      }
    );
  } else {
    const refs = new Map();
    const sheets = new Map();
    parse(
      "xl/_rels/workbook.xml.rels",
      (tag) => {
        if (tag.local === "Relationship")
          refs.set(tag.attributes.Id?.value, tag.attributes.Target?.value);
      },
      () => {},
      () => {}
    );
    parse(
      "xl/workbook.xml",
      (tag) => {
        if (tag.local !== "sheet") return;
        const id = Object.values(tag.attributes).find((a) => a.local === "id")?.value;
        const target = refs.get(id);
        if (target)
          sheets.set(
            target.startsWith("/") ? target.slice(1) : `xl/${target}`,
            tag.attributes.name?.value
          );
      },
      () => {},
      () => {}
    );
    for (const entry of Object.keys(entries)) {
      if (entry.startsWith("xl/worksheets/") && !sheets.has(entry)) sheets.set(entry, entry);
    }
    if (!sheets.size) throw new Error("Workbook has no worksheets.");
    const shared = [];
    let sharedValue = "",
      inText = false;
    parse(
      "xl/sharedStrings.xml",
      (tag) => {
        if (tag.local === "si") sharedValue = "";
        if (tag.local === "t") inText = true;
      },
      (v) => {
        if (inText) sharedValue += v;
      },
      (tag) => {
        if (tag.local === "si") shared.push(sharedValue);
        if (tag.local === "t") inText = false;
      }
    );
    for (const [entry, name] of sheets) {
      if (!entries[entry]) continue;
      append(`[${name}]\n`);
      let cell,
        field = "";
      parse(
        entry,
        (tag) => {
          if (tag.local === "c")
            cell = {
              ref: tag.attributes.r?.value ?? "",
              type: tag.attributes.t?.value,
              value: "",
              formula: "",
            };
          if (["v", "t", "f"].includes(tag.local)) field = tag.local;
        },
        (v) => {
          if (cell && field) cell[field === "f" ? "formula" : "value"] += v;
        },
        (tag) => {
          if (tag.local === field) field = "";
          if (tag.local === "c" && cell) {
            const value = cell.type === "s" ? (shared[Number(cell.value)] ?? "") : cell.value;
            append(`${cell.ref}\t${value || (cell.formula && `=${cell.formula}`)}\n`);
            cell = undefined;
          }
        }
      );
    }
  }
  return output.join("").trimEnd();
}

try {
  const bytes = await readDocument();
  const text =
    workerData.format === ".pdf"
      ? await pdfText(bytes)
      : await officeText(bytes, workerData.format);
  parentPort.postMessage({ text });
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
