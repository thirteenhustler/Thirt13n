"use client";
import { useEffect, useState } from "react";
const cache = new Map<string, string>();
/** Best-effort: read `image` from a metadata JSON URI. */
export function useMetaImage(uri?: string | null) {
  const [img, setImg] = useState(uri ? cache.get(uri) || "" : "");
  useEffect(() => {
    if (!uri || !/^https?:\/\//.test(uri)) return;
    if (cache.has(uri)) return setImg(cache.get(uri)!);
    let alive = true;
    fetch(uri).then((r) => r.json()).then((j) => {
      const i = typeof j?.image === "string" ? j.image : "";
      cache.set(uri, i);
      if (alive) setImg(i);
    }).catch(() => cache.set(uri, ""));
    return () => { alive = false; };
  }, [uri]);
  return img;
}
