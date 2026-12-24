// LAB 3: how auth FAILS. Each case prints the error the node returns.
// All failures are caught in the ENFORCING simulation, so they cost nothing.
//
//   3a  entry left unsigned          -> signature missing
//   3b  entry signed by the WRONG key -> signature does not verify for the keeper address
//   3c  entry already expired        -> signature_expiration_ledger is in the past
//   3d  replay: reuse a used entry   -> nonce was already consumed (each nonce works ONCE)
import { invoke, keypair, lighthouseId, sym } from "./lib.mjs";

const keeper = keypair("lh-keeper");
const relayer = keypair("lh-relayer");
const contractId = lighthouseId();
const base = { lab: "lab3", contractId, fn: "log_ship", source: relayer };

await invoke({ ...base, step: "3a-unsigned", args: [sym("Ghost")], signerFor: () => null });

// the relayer signs an entry that belongs to the keeper
await invoke({
  ...base,
  step: "3b-wrong-signer",
  args: [sym("Ghost")],
  signerFor: () => relayer,
}).catch((e) => console.log(`   ✖ SDK refused to sign: ${e.message}`));

// validFor: -5 puts the expiry 5 ledgers in the PAST. (validFor: 0 is an edge case: simulation runs
// against the last closed ledger, so it can still pass, and then the tx fails ON-CHAIN in the next
// ledger. Try it: you get a FAILED transaction in the result file instead of a free simulation error.)
await invoke({
  ...base,
  step: "3c-expired",
  args: [sym("Ghost")],
  validFor: -5,
  signerFor: () => keeper,
});

// replay: success first, then submit the SAME signed entry again in a brand new transaction
const first = await invoke({
  ...base,
  step: "3d-replay-1-ok",
  args: [sym("Replay")],
  signerFor: () => keeper,
});
if (first.ok) {
  await invoke({
    ...base,
    step: "3d-replay-2-same-entry",
    args: [sym("Replay")],
    reuseAuth: first.auth,
  });
}
