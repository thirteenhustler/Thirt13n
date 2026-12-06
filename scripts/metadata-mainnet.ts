import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { getTokenMetadata, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { fetchTokenInfo } from "../src/lib/token";

const rpc = new Connection("https://api.mainnet-beta.solana.com", "finalized");
const whirlpool = new PublicKey("Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE");
const program = new PublicKey("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
const metadataAuthority = new PublicKey("3axbTs2z5GBy6usVbNVoqEgZMng3vZvMnAoX29BFfwhr");
const openPosition = createHash("sha256").update("global:open_position_with_token_extensions").digest().subarray(0, 8);

async function finalizedClock() {
  const slot = await rpc.getSlot("finalized");
  const seconds = await rpc.getBlockTime(slot);
  assert.ok(seconds, "Horodatage du bloc finalisé indisponible.");
  return { slot, seconds };
}

type Receipt = { mint: PublicKey; position: PublicKey; slot: number; blockTime: number; signature: string };

async function* recentReceipts(): AsyncGenerator<Receipt> {
  const { seconds } = await finalizedClock();
  let before: string | undefined;
  for (;;) {
    const batch = await rpc.getSignaturesForAddress(metadataAuthority, { before, limit: 20 }, "finalized");
    if (!batch.length) break;
    for (const entry of batch) {
      if (!entry.blockTime) continue;
      if (seconds - entry.blockTime >= 900) return;
      if (entry.err) continue;
      const tx = await rpc.getParsedTransaction(entry.signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
      if (!tx?.meta || tx.meta.err) continue;
      const instructions = [...tx.transaction.message.instructions, ...(tx.meta.innerInstructions ?? []).flatMap(group => group.instructions)];
      for (const ix of instructions) {
        if (!("accounts" in ix) || !ix.programId.equals(program) || !ix.accounts[5]?.equals(whirlpool)) continue;
        const data = Buffer.from(bs58.decode(ix.data));
        if (!data.subarray(0, 8).equals(openPosition) || data[16] !== 1) continue;
        const mint = ix.accounts[3];
        const initialized = instructions.some(i => "parsed" in i && i.programId.equals(TOKEN_2022_PROGRAM_ID) &&
          ["initializeMint", "initializeMint2"].includes(i.parsed.type) && i.parsed.info.mint === mint.toBase58());
        if (initialized && (await rpc.getMultipleAccountsInfo([mint, ix.accounts[2]], "finalized")).every(Boolean)) {
          yield { mint, position: ix.accounts[2], slot: tx.slot, blockTime: entry.blockTime, signature: entry.signature };
        }
      }
    }
    before = batch[batch.length - 1].signature;
  }
}

async function inspect(sample: Receipt) {
  const [info, tokenMetadata, dasResponse] = await Promise.all([
    fetchTokenInfo(rpc, sample.mint),
    getTokenMetadata(rpc, sample.mint, "finalized", TOKEN_2022_PROGRAM_ID),
    fetch(rpc.rpcEndpoint, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAsset", params: { id: sample.mint.toBase58() } }),
      signal: AbortSignal.timeout(10_000) }),
  ]);
  assert.equal(info.supplyRaw, 1n);
  assert.equal(info.decimals, 0);
  assert.ok(tokenMetadata && tokenMetadata.updateAuthority?.equals(metadataAuthority));
  assert.ok(dasResponse.ok, `DAS HTTP ${dasResponse.status}`);
  const das = await dasResponse.json();
  assert.equal(das.result?.id, sample.mint.toBase58(), JSON.stringify(das.error));
  const { metadata, links = {}, json_uri } = das.result.content;
  assert.equal(metadata.name, tokenMetadata.name);
  assert.equal(metadata.symbol, tokenMetadata.symbol);
  assert.equal(json_uri, tokenMetadata.uri);
  assert.equal(tokenMetadata.uri, `https://metadata.orca.so/positions/${sample.position}`);
  const response = await fetch(tokenMetadata.uri, { signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  assert.ok(response.ok, `Métadonnées HTTP ${response.status}`);
  const json = await response.json();
  assert.equal(json.symbol, tokenMetadata.symbol);
  assert.ok(typeof json.description === "string" && json.description.length > 0);
  assert.equal(new URL(json.image).origin, "https://metadata.orca.so");
  const image = await fetch(json.image, { method: "HEAD", signal: AbortSignal.timeout(15_000) });
  assert.ok(image.ok && image.headers.get("content-type")?.startsWith("image/"), `Image HTTP ${image.status}`);
  const observed = await finalizedClock();
  const age = observed.seconds - sample.blockTime;
  assert.ok(age >= 0 && age < 900, `Âge du reçu hors limite : ${age} s`);
  return { rpc: rpc.rpcEndpoint, type: "NFT de position Orca SOL/USDC", mint: sample.mint.toBase58(),
    creation: sample.signature, slotCreation: sample.slot, dateCreationUTC: new Date(sample.blockTime * 1000).toISOString(),
    slotObservation: observed.slot, dateBlocObservationUTC: new Date(observed.seconds * 1000).toISOString(),
    ageAuBlocFinaliseSecondes: age, nomRPCetDAS: tokenMetadata.name, nomJSON: json.name, symbole: json.symbol,
    uri: json_uri, description: json.description, image: json.image, statutHttpImage: image.status,
    site: json.external_url ?? json.externalUrl ?? links.external_url ?? null,
    x: json.extensions?.twitter ?? json.twitter ?? links.twitter ?? null,
    telegram: json.extensions?.telegram ?? json.telegram ?? links.telegram ?? null,
    partDeveloppeur: null, raison: "Le mint représente une position individuelle. Aucune attribution du développeur dans les sources consultées.",
    transactionsSignees: 0 };
}

async function run() {
  const missing: string[] = [];
  for await (const sample of recentReceipts()) {
    const report = await inspect(sample);
    if (!report) {
      missing.push(sample.mint.toBase58());
      continue;
    }
    const json = JSON.stringify({ ...report, autresRecusAvecMetadonneesHTTP404: missing }, null, 2);
    mkdirSync("test-results", { recursive: true });
    writeFileSync("test-results/metadata-mainnet.json", json + "\n");
    console.log(json);
    return;
  }
  throw new Error(`Aucun reçu de position SOL/USDC avec métadonnées publiées dans les 15 minutes. HTTP 404 : ${missing.length}.`);
}

run().catch(error => { console.error(error); process.exitCode = 1; });
