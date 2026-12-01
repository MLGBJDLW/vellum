import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createVisionService, type ImageMimeType } from "@vellum/core";
import { useRef, useState } from "react";

export interface PastedImage {
  data: string;
  mimeType: ImageMimeType;
}
const maxBytes = 5 * 1024 * 1024;
const execute = promisify(execFile);

async function clipboardPng(): Promise<Buffer> {
  const options = {
    encoding: "buffer",
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 7 * 1024 * 1024,
  } as const;
  if (process.platform === "win32") {
    const script =
      "Add-Type -AssemblyName System.Windows.Forms; $img=[Windows.Forms.Clipboard]::GetImage(); if($img){$s=[IO.MemoryStream]::new(); $img.Save($s,[Drawing.Imaging.ImageFormat]::Png); [Console]::Write([Convert]::ToBase64String($s.ToArray())); $s.Dispose(); $img.Dispose()}";
    const { stdout } = await execute(
      "powershell.exe",
      ["-NoProfile", "-STA", "-NonInteractive", "-Command", script],
      options
    );
    return Buffer.from(stdout.toString(), "base64");
  }
  if (process.platform === "darwin") {
    const script =
      "ObjC.import('AppKit'); var data=$.NSPasteboard.generalPasteboard.dataForType($.NSPasteboardTypePNG); data.isNil() ? '' : ObjC.unwrap(data.base64EncodedStringWithOptions(0))";
    const { stdout } = await execute("osascript", ["-l", "JavaScript", "-e", script], options);
    return Buffer.from(stdout.toString().trim(), "base64");
  }
  if (process.env.WAYLAND_DISPLAY) {
    const { stdout } = await execute("wl-paste", ["--no-newline", "--type", "image/png"], options);
    return stdout;
  }
  const { stdout } = await execute(
    "xclip",
    ["-selection", "clipboard", "-target", "image/png", "-out"],
    options
  );
  return stdout;
}

/** Read the clipboard only after an explicit paste key; bracketed text paste can carry a data URI. */
export function useImagePaste() {
  const [images, setImages] = useState<PastedImage[]>([]);
  const [error, setError] = useState("");
  const current = useRef<PastedImage[]>([]);
  const generation = useRef(0);

  function attach(data: string) {
    if (
      !data ||
      current.current.reduce((n, i) => n + i.data.length, data.length) >
        Math.ceil((maxBytes * 4) / 3) + 4
    ) {
      setError("Clipboard image unavailable or attachment size exceeds 5 MiB.");
      return;
    }
    const result = createVisionService().validateBase64(data);
    if (!result.valid || !result.metadata) {
      setError("Clipboard does not contain a supported image.");
      return;
    }
    current.current = [...current.current, { data, mimeType: result.metadata.mimeType }];
    setImages(current.current);
    setError("");
  }
  async function pasteClipboard() {
    const attempt = ++generation.current;
    try {
      const data = await clipboardPng();
      if (generation.current === attempt) attach(data.toString("base64"));
    } catch {
      if (generation.current === attempt)
        setError("Image clipboard unavailable. Paste a PNG, JPEG, GIF or WebP data URI.");
    }
  }
  function take() {
    generation.current++;
    const pending = current.current;
    current.current = [];
    setImages([]);
    setError("");
    return pending;
  }
  function pasteDataUri(raw: string) {
    if (!/^data:image\//i.test(raw)) return false;
    const header = /^data:image\/(?:png|jpeg|gif|webp);base64,/i.exec(raw);
    if (header) attach(raw.slice(header[0].length).trim());
    else setError("Unsupported image data URI.");
    return true;
  }
  return { images, error, take, pasteDataUri, pasteClipboard };
}
