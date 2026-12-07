// Decode lazily; base64 remains the sole persisted source of exact imported bytes.
export function originalBytes(item) {
  return Uint8Array.from(atob(item.originalBase64), (c) => c.charCodeAt(0));
}
export function decodeGPXBytes(bytes) {
  let encoding = "utf-8";
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0)) encoding = "utf-16le";
  else if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c)) encoding = "utf-16be";
  else encoding = new TextDecoder().decode(bytes.slice(0, 200)).match(/<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i)?.[1] || encoding;
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error("No se puede leer la codificación de este GPX. No se ha alterado el archivo."); }
}
export function originalText(item) {
  return item.originalBase64 ? decodeGPXBytes(originalBytes(item)) : item.original;
}
