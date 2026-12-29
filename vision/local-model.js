import hashes from "./model-hashes.json";

// Fail closed on missing files, redirects and HTML fallback responses.
export async function localModel(url, name) {
  const response = await fetch(url, { mode: "same-origin", redirect: "error" });
  if (!response.ok) throw new Error(`Local model unavailable: ${name}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== hashes.browser[name]) throw new Error(`Local model checksum mismatch: ${name}`);
  return bytes;
}
