import { type SessionImagePart, SessionParts } from "../session/message.js";
import { validateBase64Image } from "./utils.js";

export function splitToolImages(
  name: string,
  value: unknown
): { output: unknown; images: SessionImagePart[] } {
  const images: SessionImagePart[] = [];
  let decodedBudget = 16 * 1024 * 1024;
  function extract(item: unknown) {
    if (!item || typeof item !== "object" || !("type" in item) || item.type !== "image")
      return item;
    const data = "data" in item && typeof item.data === "string" ? item.data : undefined;
    if (!data || data.length > 7 * 1024 * 1024)
      return { type: "text", text: "[Image omitted: invalid or too large]" };
    const decodedBytes = Math.ceil(data.length * 0.75);
    if (decodedBytes > decodedBudget)
      return { type: "text", text: "[Further images exceed this tool result’s attachment budget]" };
    decodedBudget -= decodedBytes;
    const checked = validateBase64Image(data);
    if (!checked.valid || !checked.metadata)
      return { type: "text", text: "[Unsupported image omitted]" };
    images.push(SessionParts.image(data, checked.metadata.mimeType));
    return { type: "text", text: `[Image ${images.length} attached]` };
  }
  if (name === "read_file" && value && typeof value === "object" && "image" in value) {
    return { output: { ...value, image: extract(value.image) }, images };
  }
  if (name.startsWith("mcp:")) {
    if (Array.isArray(value)) return { output: value.map(extract), images };
    if (value && typeof value === "object" && "content" in value && Array.isArray(value.content)) {
      return { output: { ...value, content: value.content.map(extract) }, images };
    }
  }
  if (
    name === "browser" &&
    value &&
    typeof value === "object" &&
    "data" in value &&
    value.data &&
    typeof value.data === "object" &&
    "screenshot" in value.data
  ) {
    const { screenshot, ...info } = value.data;
    return {
      output: {
        ...value,
        data: { ...info, screenshot: extract({ type: "image", data: screenshot }) },
      },
      images,
    };
  }
  return { output: value, images };
}
