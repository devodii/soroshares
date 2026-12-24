// LAB 1: the keeper is ALSO the transaction source account.
//
// Expected: the recorded auth entry has `credentials: source_account`.
// There is NO separate signature inside the entry and no nonce/expiry. The keeper's signature
// on the transaction envelope is the authorization. This is the simplest mode, and it is what
// `stellar contract invoke --source lh-keeper -- log_ship ...` does.
//
// Read: records/lab1/01-log-ship-1-simulate-record.json   (look at "credentials")
import { invoke, keypair, lighthouseId, sym } from "./lib.mjs";

const keeper = keypair("lh-keeper");
await invoke({
  lab: "lab1",
  step: "01-log-ship",
  contractId: lighthouseId(),
  fn: "log_ship",
  args: [sym("Aurora")],
  source: keeper, // <- keeper pays AND authorizes
});
