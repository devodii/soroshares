// LAB 2: someone else (the "relayer") is the transaction source. The keeper is NOT the source.
//
// Expected: the recorded entry has `credentials: address` with an address (the keeper), a nonce,
// and an expiration ledger, and the signature is empty until the keeper signs it.
// The keeper signs the entry OFFLINE (never sees the tx, only the call tree). The relayer then
// signs the transaction and pays the fee. This is how gasless / sponsored / wallet-signed flows work.
//
// Compare with lab 1:
//   records/lab1/01-log-ship-1-simulate-record.json   credentials = source_account
//   records/lab2/01-log-ship-2-signed-entries.json    credentials = address (+ nonce, expiry, signature)
import { invoke, keypair, lighthouseId, sym } from "./lib.mjs";

const keeper = keypair("lh-keeper");
const relayer = keypair("lh-relayer");
await invoke({
  lab: "lab2",
  step: "01-log-ship",
  contractId: lighthouseId(),
  fn: "log_ship",
  args: [sym("Nimbus")],
  source: relayer, // <- relayer pays and signs the envelope
  signerFor: (address) => (address === keeper.publicKey() ? keeper : null), // <- keeper signs the entry
});
