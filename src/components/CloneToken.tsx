"use client";
import Form from "next/form";
import { useEffect, useState } from "react";
import { useMetaImage } from "./useMetaImage";

export default function CloneToken() {
  const [mint, setMint] = useState("");
  const [preview, setPreview] = useState<{ mint: string; name: string; uri: string }>();
  const [failed, setFailed] = useState("");
  useEffect(() => {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const r = await fetch("/api/token-preview?mint=" + encodeURIComponent(mint), { signal: controller.signal });
        if (!r.ok) throw new Error();
        const data = await r.json();
        if (!controller.signal.aborted) setPreview({ mint, name: data.name, uri: data.uri });
      } catch {
        if (!controller.signal.aborted) setFailed(mint);
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [mint]);
  const current = preview?.mint === mint ? preview : undefined;
  const logo = useMetaImage(current?.uri);
  return <Form action="/launch" id="clone-token" className="field clone-token">
    <label htmlFor="clone-mint">Clone token metadata</label>
    <div className="clone-input">
      <input id="clone-mint" className="input mono" name="clone" placeholder="Solana mint address (CA)" required autoComplete="off" spellCheck={false}
        value={mint} onChange={e => { setMint(e.target.value.trim()); setPreview(undefined); setFailed(""); }} />
      <button className="btn" type="submit">Clone token →</button>
    </div>
    {current && <div className="inline" role="status">{logo && <img src={logo} width={40} height={40} alt="Token logo" style={{ objectFit: "contain" }} />}{current.name}</div>}
    {mint && failed === mint && <span className="hint" role="status">Token preview unavailable on this network.</span>}
  </Form>;
}
