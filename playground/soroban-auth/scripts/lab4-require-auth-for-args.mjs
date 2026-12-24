// LAB 4 (needs the v2 contract, run the upgrade first): require_auth() vs require_auth_for_args().
//
// The keeper signs an entry for note "honest". We then submit the call with note "TAMPERED"
// but the SAME signed entry. (Possible because the relayer controls the transaction.)
//
//   4a log_ship_with_note   uses require_auth_for_args((ship,))  -> still ACCEPTED, note unsigned
//   4b log_ship_strict      uses require_auth()                  -> REJECTED, note was signed
//
// Read the recorded entry of 4a: the invocation lists ONE arg (ship) even though the function
// takes two. For 4b it lists both.
import { nativeToScVal } from "@stellar/stellar-sdk";
import { invoke, keypair, lighthouseId, read, str, sym } from "./lib.mjs";

const keeper = keypair("lh-keeper");
const relayer = keypair("lh-relayer");
const contractId = lighthouseId();
const common = { lab: "lab4", contractId, source: relayer, signerFor: () => keeper };

// ---- 4a: for_args --------------------------------------------------------------------------
const signedA = await invoke({
  ...common,
  step: "4a-1-sign-honest",
  fn: "log_ship_with_note",
  args: [sym("Aurora"), str("honest")],
  send: false, // sign + check, do NOT submit
});
const a = await invoke({
  ...common,
  step: "4a-2-submit-tampered",
  fn: "log_ship_with_note",
  args: [sym("Aurora"), str("TAMPERED")],
  reuseAuth: signedA.auth,
});
if (a.ok) {
  const note = await read(
    contractId,
    "get_note",
    [nativeToScVal(a.returnValue, { type: "u32" })],
    relayer,
  );
  console.log(`   note stored on-chain: "${note}"   <- the keeper signed "honest"`);
}

// ---- 4b: strict ----------------------------------------------------------------------------
const signedB = await invoke({
  ...common,
  step: "4b-1-sign-honest",
  fn: "log_ship_strict",
  args: [sym("Aurora"), str("honest")],
  send: false,
});
await invoke({
  ...common,
  step: "4b-2-submit-tampered",
  fn: "log_ship_strict",
  args: [sym("Aurora"), str("TAMPERED")],
  reuseAuth: signedB.auth,
});
