import { parseGPX } from "./workspace.js";
import { decodeGPXBytes, originalBytes } from "./gpxEncoding.js";
export { originalText } from "./gpxEncoding.js";

// El texto se usa para interpretar; el archivo descargable conserva TODOS los bytes,
// incluida su codificación original y BOM. Base64 también sobrevive a las copias JSON.
export async function readGPXFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = decodeGPXBytes(bytes);
  const { original: _original, ...route } = parseGPX(text, file.name);
  const originalBase64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = () =>
      reject(new Error("No se ha podido conservar el archivo original."));
    reader.readAsDataURL(file);
  });
  return {
    ...route,
    completed: false,
    description: route.description || "",
    author: route.author || "",
    technicalDifficulty: null,
    physicalDifficulty: null,
    contentRevision: 0,
    originalBase64,
  };
}
export function originalContent(route) {
  return route.originalBase64
    ? originalBytes(route)
    : route.original;
}
