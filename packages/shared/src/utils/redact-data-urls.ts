/** Remove inline media before a diagnostic leaves the request boundary. */
export function redactDataUrls(value: string): string {
  return value.replace(
    /data:[^,\s"'<>]{0,200};base64,[0-9a-z+/_=%-]*/gi,
    "[inline attachment omitted]"
  );
}
