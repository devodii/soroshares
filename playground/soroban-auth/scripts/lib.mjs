// Shared helper for the labs. It runs the full Soroban auth flow and SAVES EVERY STAGE as JSON
// into ../records/<lab>/ so you can open the files and read them.
//
//   1. build tx          one `invokeHostFunction` operation calling the contract
//   2. simulate (RECORD) the node runs the call and RECORDS which require_auth() it hit.
//                        It returns auth entries: "someone must authorize this call tree".
//   3. sign              entries with `address` credentials need a signature from that address.
//                        Entries with `source_account` credentials need nothing extra.
//   4. simulate (ENFORCE) re-run WITH the signed entries. The node now CHECKS the signatures,
//                        expiry and nonce, exactly like validators will. Errors show up here for free.
//   5. send              sign the transaction envelope with the SOURCE account and submit.
//
// Files written per call (NN = step name you pass in):
//   NN-1-simulate-record.json    what the node says is required (unsigned entries)
//   NN-2-signed-entries.json     the same entries after signing (nonce, expiry, signature filled)
//   NN-3-simulate-enforce.json   result of the checking simulation (or the auth error)
//   NN-4-tx-envelope.json        the transaction exactly as submitted (auth list included)
//   NN-5-result.json             tx result, return value, and full ledger meta (state changes)

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";

export const RPC_URL = process.env.RPC_URL ?? "https://soroban-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const server = new rpc.Server(RPC_URL);

// Protocol 30 testnet can also hand out a newer "AddressV2" credentials type. We default to the
// classic `Address` credentials everything is documented with. Run with AUTH_V2=1 to compare.
export const AUTH_V2 = process.env.AUTH_V2 === "1";
const simulate = (tx) => server.simulateTransaction(tx, undefined, undefined, AUTH_V2);

/** The inner address-credentials object (address, nonce, expiry, signature), or null for source_account. */
const addressCreds = (creds) =>
  creds.type === "sorobanCredentialsAddress"
    ? creds.address
    : creds.type === "sorobanCredentialsAddressV2"
      ? creds.addressV2
      : null;

const here = path.dirname(fileURLToPath(import.meta.url));
const RECORDS = path.join(here, "..", "records");

// ---------------------------------------------------------------- small helpers

/** Run the stellar CLI and return stdout. Honors STELLAR_CONFIG_DIR if set. */
export function cli(...args) {
  const dir = process.env.STELLAR_CONFIG_DIR;
  const full = dir ? ["--config-dir", dir, ...args] : args;
  return execFileSync("stellar", full, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Load a keypair from a `stellar keys` identity name, e.g. "lh-keeper". */
export function keypair(identity) {
  return Keypair.fromSecret(cli("keys", "secret", identity));
}

/** Contract id from env LIGHTHOUSE, or from the CLI alias "lighthouse". */
export function lighthouseId() {
  return process.env.LIGHTHOUSE ?? cli("contract", "alias", "show", "lighthouse");
}

export const sym = (s) => nativeToScVal(s, { type: "symbol" });
export const str = (s) => nativeToScVal(s, { type: "string" });

/** XDR (base64) -> readable JSON, using the CLI's decoder. Types: SorobanAuthorizationEntry, TransactionEnvelope, ... */
export function xdrJson(type, base64) {
  try {
    return JSON.parse(
      cli("xdr", "decode", "--type", type, "--input", "single-base64", "--output", "json", base64),
    );
  } catch {
    // Only happens for newer XDR the installed CLI does not know yet (e.g. AUTH_V2=1).
    return { note: "installed stellar CLI cannot decode this XDR; raw base64 below", xdr: base64 };
  }
}

export function save(lab, name, data) {
  const dir = path.join(RECORDS, lab);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  console.log(`   saved ${path.relative(process.cwd(), file)}`);
}

/** One-line human summary of an auth entry. */
export function describe(entry) {
  const creds = entry.credentials;
  const call = entry.rootInvocation.function.contractFn;
  const args = call.args.map((a) => scValToNative(a));
  const fn = `${call.functionName.toString()}(${args.map((a) => JSON.stringify(a)).join(", ")})`;
  if (creds.type === "sorobanCredentialsSourceAccount") {
    return `credentials=SOURCE_ACCOUNT  (no signature in the entry; the tx signature covers it)  authorizes ${fn}`;
  }
  const c = addressCreds(creds);
  const who = Address.fromScAddress(c.address).toString();
  const sig = c.signature.type === "scvVoid" ? "UNSIGNED" : "signed";
  return `credentials=${creds.type === "sorobanCredentialsAddressV2" ? "ADDRESS_V2" : "ADDRESS"} ${who.slice(0, 8)}…  nonce=${c.nonce}  expires@ledger=${c.signatureExpirationLedger}  ${sig}  authorizes ${fn}`;
}

const entryToRecord = (e) => {
  let json;
  try {
    json = xdrJson("SorobanAuthorizationEntry", e.toXdr("base64"));
  } catch {
    json = e.toJson(); // CLI 25 cannot decode AddressV2 entries; the SDK can
  }
  return { summary: describe(e), xdr: e.toXdr("base64"), json };
};

// ------------------------------------------------------------------- the flow

/**
 * @param {object} o
 * @param {string} o.lab        records sub-folder, e.g. "lab2"
 * @param {string} o.step       file prefix, e.g. "01-log-ship"
 * @param {string} o.contractId
 * @param {string} o.fn         contract function name
 * @param {any[]}  o.args       ScVal[] (use sym()/str()/nativeToScVal)
 * @param {Keypair} o.source    TRANSACTION SOURCE: pays the fee, signs the envelope
 * @param {(address:string)=>Keypair|null} [o.signerFor]  who signs `address` entries. null = leave unsigned.
 * @param {number} [o.validFor] signature lives this many ledgers from now (~5s each). Default 100.
 * @param {any[]}  [o.reuseAuth] skip recording and use these already-signed entries instead (replay / tamper labs)
 * @param {boolean} [o.send]    false = stop after the enforcing simulation. Default true.
 */
export async function invoke(o) {
  const { lab, step, contractId, fn, args, source } = o;
  const signerFor = o.signerFor ?? (() => null);
  const validFor = o.validFor ?? 100;
  const send = o.send ?? true;
  console.log(`\n▶ ${lab}/${step}: ${fn}  (tx source = ${source.publicKey().slice(0, 8)}…)`);

  // 1. build ---------------------------------------------------------------
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(contractId).call(fn, ...args))
    .setTimeout(120)
    .build();
  const hostFn = tx.operations[0].func;
  const { sequence: latest } = await server.getLatestLedger();

  let auth;
  let sim1 = null;
  if (o.reuseAuth) {
    auth = o.reuseAuth;
    console.log("   (reusing previously signed entries, skipping record + sign)");
  } else {
    // 2. simulate in RECORD mode (the default when the tx carries no auth entries) ----
    sim1 = await simulate(tx);
    if (rpc.Api.isSimulationError(sim1)) {
      console.log(`   ✖ simulation failed: ${sim1.error}`);
      save(lab, `${step}-1-simulate-record`, { error: sim1.error });
      return { ok: false, error: sim1.error };
    }
    const recorded = sim1.result?.auth ?? [];
    recorded.forEach((e) => console.log(`   recorded : ${describe(e)}`));
    save(lab, `${step}-1-simulate-record`, {
      latestLedger: sim1.latestLedger,
      minResourceFee: sim1.minResourceFee,
      returnValue: sim1.result?.retval ? scValToNative(sim1.result.retval) : null,
      authEntries: recorded.map(entryToRecord),
    });

    // 3. sign ----------------------------------------------------------------------
    // `source_account` entries pass through untouched. `address` entries are signed by
    // whoever `signerFor(address)` returns. The signature covers: network + nonce +
    // expiry ledger + the full invocation tree.
    auth = [];
    for (const e of recorded) {
      const creds = e.credentials;
      const inner = addressCreds(creds);
      if (!inner) {
        auth.push(e);
        continue;
      }
      const who = Address.fromScAddress(inner.address).toString();
      const kp = signerFor(who);
      if (!kp) {
        console.log(`   (not signing the entry for ${who.slice(0, 8)}…)`);
        auth.push(e);
        continue;
      }
      auth.push(await authorizeEntry(e, kp, latest + validFor, PASSPHRASE));
    }
    auth.forEach((e) => console.log(`   after    : ${describe(e)}`));
    save(lab, `${step}-2-signed-entries`, { authEntries: auth.map(entryToRecord) });
  }

  // 4. simulate in ENFORCE mode (entries present -> signatures, expiry, nonce are checked) ----
  const withAuth = (base) =>
    TransactionBuilder.cloneFrom(base, { fee: base.fee, networkPassphrase: PASSPHRASE })
      .clearOperations()
      .addOperation(Operation.invokeHostFunction({ func: hostFn, auth }))
      .build();
  // cloneFrom + build() keeps the same sequence number as `tx`.
  const candidate = withAuth(tx);
  const sim2 = await simulate(candidate);
  if (rpc.Api.isSimulationError(sim2)) {
    console.log(`   ✖ enforcing simulation REJECTED the auth: ${sim2.error}`);
    save(lab, `${step}-3-simulate-enforce`, { error: sim2.error });
    return { ok: false, error: sim2.error, auth };
  }
  console.log("   ✔ enforcing simulation accepted the auth");
  save(lab, `${step}-3-simulate-enforce`, {
    latestLedger: sim2.latestLedger,
    minResourceFee: sim2.minResourceFee,
    returnValue: sim2.result?.retval ? scValToNative(sim2.result.retval) : null,
  });
  if (!send) return { ok: true, auth, sent: false };

  // 5. sign envelope with the SOURCE account and send ----------------------------------
  const final = rpc.assembleTransaction(candidate, sim2).build();
  final.sign(source);
  save(lab, `${step}-4-tx-envelope`, {
    hash: final.hash().toString("hex"),
    envelope: xdrJson("TransactionEnvelope", final.toEnvelope().toXdr("base64")),
  });

  const sent = await server.sendTransaction(final);
  if (sent.status === "ERROR") {
    console.log(`   ✖ send rejected: ${sent.status}`);
    save(lab, `${step}-5-result`, { sendResponse: sent });
    return { ok: false, error: "send ERROR", auth };
  }
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  const ok = done.status === "SUCCESS";
  console.log(`   ${ok ? "✔" : "✖"} tx ${done.status}  ledger=${done.ledger}  hash=${sent.hash}`);
  save(lab, `${step}-5-result`, {
    hash: sent.hash,
    status: done.status,
    ledger: done.ledger,
    returnValue: done.returnValue ? scValToNative(done.returnValue) : null,
    result: xdrJson("TransactionResult", done.resultXdr.toXdr("base64")),
    meta: done.resultMetaXdr
      ? xdrJson("TransactionMeta", done.resultMetaXdr.toXdr("base64"))
      : null,
  });
  return {
    ok,
    auth,
    hash: sent.hash,
    returnValue: done.returnValue ? scValToNative(done.returnValue) : null,
  };
}

/** Read-only call: simulate and return the value. Costs nothing and needs no auth. */
export async function read(contractId, fn, args = [], asAccount) {
  const account = await server.getAccount(asAccount.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(contractId).call(fn, ...args))
    .setTimeout(60)
    .build();
  const sim = await simulate(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval);
}
