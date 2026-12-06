"use client";
import { useEffect, useState } from "react";
const cache = new Map<string, string>();
function mediaUrl(value: string, base?: string): string {
  const uri = value.trim().replace(/^ipfs:\/\/(?:ipfs\/)?/i, "https://ipfs.io/ipfs/")
    .replace(/^ar:\/\//i, "https://arweave.net/");
  try {
    const url = new URL(uri, base);
    return ["https:", "http:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}
/** Best-effort: read `image` from a metadata JSON URI. */
export function useMetaImage(uri?: string | null) {
  const [loaded, setLoaded] = useState({ uri: "", image: "" });
  useEffect(() => {
    if (!uri || cache.has(uri)) return;
    const url = mediaUrl(uri);
    if (!url) return;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer" }).then(async r => {
      if (!r.ok) return;
      const json = await r.json();
      const file = Array.isArray(json?.properties?.files)
        ? json.properties.files.find((f: { type?: string; uri?: string }) => f?.type?.startsWith("image/") && f.uri) : undefined;
      const src = json?.image || file?.uri;
      const image = typeof src === "string" && src ? mediaUrl(src, r.url) : "";
      if (image && !controller.signal.aborted) {
        cache.set(uri, image);
        setLoaded({ uri, image });
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [uri]);
  return uri ? cache.get(uri) ?? (loaded.uri === uri ? loaded.image : "") : "";
}
