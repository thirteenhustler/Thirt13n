import {
  AuthorityType,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  getTokenMetadata,
  unpackMint,
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnCheckedInstruction,
  createFreezeAccountInstruction,
  createInitializeMint2Instruction,
  createMintToCheckedInstruction,
  createSetAuthorityInstruction,
  createThawAccountInstruction,
  getAssociatedTokenAddressSync,
  getMint,
  getAccount,
} from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createUmi } from "@metaplex-foundation/umi-bundle-defaults";
import { createNoopSigner, publicKey as umiPk, none, some, Umi } from "@metaplex-foundation/umi";
import {
  createMetadataAccountV3,
  updateMetadataAccountV2,
  findMetadataPda,
  safeFetchMetadata,
  mplTokenMetadata,
  type DataV2Args,
} from "@metaplex-foundation/mpl-token-metadata";
import { toWeb3JsInstruction, fromWeb3JsPublicKey } from "@metaplex-foundation/umi-web3js-adapters";
import { buildTx } from "./tx";

let _umi: Umi | null = null;
function umiFor(connection: Connection): Umi {
  if (!_umi || (_umi as any).__ep !== connection.rpcEndpoint) {
    _umi = createUmi(connection.rpcEndpoint, { commitment: "confirmed" }).use(mplTokenMetadata());
    (_umi as any).__ep = connection.rpcEndpoint;
  }
  return _umi;
}

function umiIxs(builder: { getInstructions: () => any[] }): TransactionInstruction[] {
  return builder.getInstructions().map((ix) => toWeb3JsInstruction(ix));
}

export function metadataPda(connection: Connection, mint: PublicKey): PublicKey {
  const [pda] = findMetadataPda(umiFor(connection), { mint: fromWeb3JsPublicKey(mint) });
  return new PublicKey(pda);
}

/** Convert a UI amount string ("1,000.5") to raw base units (bigint). */
export function toRaw(amount: string, decimals: number): bigint {
  const clean = amount.replace(/[,_\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(clean)) throw new Error(`Invalid amount: ${amount}`);
  const [int, frac = ""] = clean.split(".");
  if (frac.length > decimals) throw new Error(`Too many decimals (max ${decimals})`);
  return BigInt(int) * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}

export function fromRaw(raw: bigint, decimals: number): string {
  const s = raw.toString().padStart(decimals + 1, "0");
  const int = s.slice(0, s.length - decimals);
  const frac = decimals ? s.slice(-decimals).replace(/0+$/, "") : "";
  return BigInt(int).toLocaleString("en-US") + (frac ? "." + frac : "");
}

export type CreateTokenParams = {
  name: string;
  symbol: string;
  uri: string;
  decimals: number;
  supply: string; // UI amount
  revokeMint: boolean;
  revokeFreeze: boolean;
  immutableMetadata: boolean;
  sourceData?: Pick<DataV2Args, "sellerFeeBasisPoints" | "creators" | "collection" | "uses">;
};

export type CloneSource = Pick<CreateTokenParams, "name" | "symbol" | "uri" | "supply" | "decimals" | "sourceData"> & { mint: string };

export async function readCloneSource(connection: Connection, mint: PublicKey): Promise<CloneSource> {
  const account = await connection.getAccountInfo(mint, "confirmed");
  if (!account || !(account.owner.equals(TOKEN_PROGRAM_ID) || account.owner.equals(TOKEN_2022_PROGRAM_ID))) {
    throw new Error("Token mint not found on this network.");
  }
  const state = unpackMint(mint, account, account.owner);
  const base = { mint: mint.toBase58(), decimals: state.decimals, supply: fromRaw(state.supply, state.decimals) };
  const umi = umiFor(connection);
  const meta = await safeFetchMetadata(umi, findMetadataPda(umi, { mint: fromWeb3JsPublicKey(mint) }));
  if (meta) {
    const clean = (s: string) => s.replace(/\0/g, "").trim();
    return {
      ...base, name: clean(meta.name), symbol: clean(meta.symbol), uri: clean(meta.uri),
      sourceData: {
        sellerFeeBasisPoints: meta.sellerFeeBasisPoints,
        creators: meta.creators.__option === "Some" ? meta.creators.value.map(c => ({ ...c, verified: false })) : null,
        collection: meta.collection.__option === "Some" ? { key: meta.collection.value.key, verified: false } : null,
        uses: meta.uses,
      },
    };
  }
  if (account.owner.equals(TOKEN_2022_PROGRAM_ID)) {
    const metadata = await getTokenMetadata(connection, mint, "confirmed");
    if (metadata) {
      if (metadata.additionalMetadata.length) throw new Error("This Token-2022 mint has custom on-chain fields that a Metaplex launch cannot preserve.");
      return { ...base, name: metadata.name, symbol: metadata.symbol, uri: metadata.uri };
    }
  }
  throw new Error("This mint has no supported token metadata.");
}

export const LIMITS = { name: 32, symbol: 10, uri: 200 };

export function validateCreate(p: CreateTokenParams): string | null {
  if (!p.name.trim()) return "Name is required";
  if (new TextEncoder().encode(p.name).length > LIMITS.name) return `Name max ${LIMITS.name} bytes`;
  if (!p.symbol.trim()) return "Symbol is required";
  if (new TextEncoder().encode(p.symbol).length > LIMITS.symbol) return `Symbol max ${LIMITS.symbol} bytes`;
  if (p.uri && p.uri.length > LIMITS.uri) return `Metadata URI max ${LIMITS.uri} characters`;
  if (!Number.isInteger(p.decimals) || p.decimals < 0 || p.decimals > 9) return "Decimals must be 0–9";
  try {
    const raw = toRaw(p.supply, p.decimals);
    if (raw <= 0n) return "Supply must be > 0";
    if (raw > 18446744073709551615n) return "Supply too large for this number of decimals (u64 limit)";
  } catch (e: any) {
    return e.message;
  }
  return null;
}

/**
 * One transaction: create mint, init, create payer ATA, mint full supply to payer,
 * create Metaplex metadata, optionally revoke mint/freeze and lock metadata.
 */
export async function buildCreateToken(
  connection: Connection,
  payer: PublicKey,
  p: CreateTokenParams,
): Promise<{ tx: Transaction; mint: Keypair; ata: PublicKey }> {
  return buildCreateTokenWithMint(connection, payer, p, Keypair.generate());
}

/** Same as buildCreateToken, but reuses a mint keypair (needed so simulate + send use the same address). */
export async function buildCreateTokenWithMint(
  connection: Connection,
  payer: PublicKey,
  p: CreateTokenParams,
  mint: Keypair,
): Promise<{ tx: Transaction; mint: Keypair; ata: PublicKey }> {
  const err = validateCreate(p);
  if (err) throw new Error(err);
  const rent = await connection.getMinimumBalanceForRentExemption(MINT_SIZE);
  const ata = getAssociatedTokenAddressSync(mint.publicKey, payer);
  const raw = toRaw(p.supply, p.decimals);
  const umi = umiFor(connection);
  const payerSigner = createNoopSigner(fromWeb3JsPublicKey(payer));
  const mintPk = fromWeb3JsPublicKey(mint.publicKey);

  const ixs: TransactionInstruction[] = [
    SystemProgram.createAccount({
      fromPubkey: payer,
      newAccountPubkey: mint.publicKey,
      space: MINT_SIZE,
      lamports: rent,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMint2Instruction(mint.publicKey, p.decimals, payer, payer),
    createAssociatedTokenAccountIdempotentInstruction(payer, ata, payer, mint.publicKey),
    createMintToCheckedInstruction(mint.publicKey, ata, payer, raw, p.decimals),
    ...umiIxs(
      createMetadataAccountV3(umi, {
        mint: mintPk,
        mintAuthority: payerSigner,
        payer: payerSigner,
        updateAuthority: payerSigner.publicKey,
        data: {
          name: p.name.trim(),
          symbol: p.symbol.trim(),
          uri: p.uri.trim(),
          sellerFeeBasisPoints: 0,
          creators: none(),
          collection: none(),
          uses: none(),
          ...p.sourceData,
        },
        isMutable: !p.immutableMetadata,
        collectionDetails: none(),
      }),
    ),
  ];
  if (p.revokeMint) ixs.push(createSetAuthorityInstruction(mint.publicKey, payer, AuthorityType.MintTokens, null));
  if (p.revokeFreeze) ixs.push(createSetAuthorityInstruction(mint.publicKey, payer, AuthorityType.FreezeAccount, null));
  const tx = await buildTx(connection, payer, ixs);
  return { tx, mint, ata };
}

export type TokenInfo = {
  mint: string;
  decimals: number;
  supplyRaw: bigint;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  programId: string;
  metadata: null | {
    name: string;
    symbol: string;
    uri: string;
    updateAuthority: string;
    isMutable: boolean;
  };
  walletBalanceRaw: bigint;
};

export async function fetchTokenInfo(connection: Connection, mint: PublicKey, wallet?: PublicKey): Promise<TokenInfo> {
  const info = await connection.getAccountInfo(mint, "confirmed");
  if (!info) throw new Error("Mint account not found on this network");
  const programId = info.owner;
  const m = await getMint(connection, mint, "confirmed", programId);
  let md: TokenInfo["metadata"] = null;
  try {
    const umi = umiFor(connection);
    const meta = await safeFetchMetadata(umi, findMetadataPda(umi, { mint: fromWeb3JsPublicKey(mint) }));
    if (meta)
      md = {
        name: meta.name.replace(/\0/g, "").trim(),
        symbol: meta.symbol.replace(/\0/g, "").trim(),
        uri: meta.uri.replace(/\0/g, "").trim(),
        updateAuthority: meta.updateAuthority.toString(),
        isMutable: meta.isMutable,
      };
  } catch {}
  let bal = 0n;
  if (wallet) {
    try {
      const acc = await getAccount(connection, getAssociatedTokenAddressSync(mint, wallet, true, programId), "confirmed", programId);
      bal = acc.amount;
    } catch {}
  }
  return {
    mint: mint.toBase58(),
    decimals: m.decimals,
    supplyRaw: m.supply,
    mintAuthority: m.mintAuthority?.toBase58() ?? null,
    freezeAuthority: m.freezeAuthority?.toBase58() ?? null,
    programId: programId.toBase58(),
    metadata: md,
    walletBalanceRaw: bal,
  };
}

/* ---------- Post-launch management ---------- */

export async function buildSetMintAuthority(c: Connection, owner: PublicKey, mint: PublicKey, next: PublicKey | null) {
  return buildTx(c, owner, [createSetAuthorityInstruction(mint, owner, AuthorityType.MintTokens, next)]);
}

export async function buildSetFreezeAuthority(c: Connection, owner: PublicKey, mint: PublicKey, next: PublicKey | null) {
  return buildTx(c, owner, [createSetAuthorityInstruction(mint, owner, AuthorityType.FreezeAccount, next)]);
}

export async function buildMintMore(c: Connection, owner: PublicKey, mint: PublicKey, amount: string, decimals: number, to?: PublicKey) {
  const dest = to ?? owner;
  const ata = getAssociatedTokenAddressSync(mint, dest, true);
  return buildTx(c, owner, [
    createAssociatedTokenAccountIdempotentInstruction(owner, ata, dest, mint),
    createMintToCheckedInstruction(mint, ata, owner, toRaw(amount, decimals), decimals),
  ]);
}

export async function buildBurn(c: Connection, owner: PublicKey, mint: PublicKey, amount: string, decimals: number) {
  const ata = getAssociatedTokenAddressSync(mint, owner, true);
  return buildTx(c, owner, [createBurnCheckedInstruction(ata, mint, owner, toRaw(amount, decimals), decimals)]);
}

/** Freeze or thaw a holder's token account (requires freeze authority). */
export async function buildFreezeHolder(c: Connection, owner: PublicKey, mint: PublicKey, holder: PublicKey, thaw: boolean) {
  const ata = getAssociatedTokenAddressSync(mint, holder, true);
  const ix = thaw ? createThawAccountInstruction(ata, mint, owner) : createFreezeAccountInstruction(ata, mint, owner);
  return buildTx(c, owner, [ix]);
}

/**
 * Metadata update: change name/symbol/uri, transfer update authority, or make immutable.
 * Fields left undefined keep their current on-chain value.
 */
export async function buildUpdateMetadata(
  c: Connection,
  owner: PublicKey,
  mint: PublicKey,
  opts: { name?: string; symbol?: string; uri?: string; newUpdateAuthority?: PublicKey; makeImmutable?: boolean },
) {
  const umi = umiFor(c);
  const pda = findMetadataPda(umi, { mint: fromWeb3JsPublicKey(mint) });
  const meta = await safeFetchMetadata(umi, pda);
  if (!meta) throw new Error("This token has no Metaplex metadata");
  if (!meta.isMutable) throw new Error("Metadata is already immutable");
  const changeData = opts.name !== undefined || opts.symbol !== undefined || opts.uri !== undefined;
  const data = changeData
    ? some({
        name: (opts.name ?? meta.name).trim(),
        symbol: (opts.symbol ?? meta.symbol).trim(),
        uri: (opts.uri ?? meta.uri).trim(),
        sellerFeeBasisPoints: meta.sellerFeeBasisPoints,
        creators: meta.creators,
        collection: meta.collection,
        uses: meta.uses,
      })
    : none();
  const ixs = umiIxs(
    updateMetadataAccountV2(umi, {
      metadata: pda,
      updateAuthority: createNoopSigner(fromWeb3JsPublicKey(owner)),
      data: data as any,
      newUpdateAuthority: opts.newUpdateAuthority ? some(umiPk(opts.newUpdateAuthority.toBase58())) : none(),
      primarySaleHappened: none(),
      isMutable: opts.makeImmutable ? some(false) : none(),
    }),
  );
  return buildTx(c, owner, ixs);
}

/** Tokens held by the wallet (classic SPL program), for the "My tokens" list. */
export async function listWalletMints(c: Connection, owner: PublicKey): Promise<{ mint: string; amount: string; decimals: number }[]> {
  const res = await c.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }, "confirmed");
  return res.value
    .map((a) => {
      const i = (a.account.data as any).parsed.info;
      return { mint: i.mint as string, amount: i.tokenAmount.uiAmountString as string, decimals: i.tokenAmount.decimals as number };
    })
    .filter((x) => x.decimals > 0 || x.amount !== "1");
}
