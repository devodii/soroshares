// STORAGE INSPECTOR: prints every entry of the lighthouse with its TTL, and saves it as JSON.
//
//   node scripts/storage.mjs            (uses $LIGHTHOUSE or the CLI alias "lighthouse")
//
// What you will see:
//   INSTANCE    one entry: holds Keeper, StationName, ShipCount AND the contract's wasm hash.
//   PERSISTENT  Ship(0), Ship(1)...: the logbook. Expires into the ARCHIVE (restorable).
//   TEMPORARY   Foghorn: after its TTL the entry is simply GONE (not restorable).
// "left" = live_until_ledger - current ledger. A ledger closes about every 5 seconds.
import { nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { lighthouseId, save, server, xdrJson } from "./lib.mjs";

const id = lighthouseId();
const symbol = (s) => nativeToScVal(s, { type: "symbol" });
const ship = (i) => nativeToScVal([symbol("Ship"), nativeToScVal(i, { type: "u32" })]);
const probes = Number(process.env.SHIPS ?? 6); // how many Ship(i) keys to look for

const wanted = [
  {
    label: "INSTANCE   (Keeper, StationName, ShipCount, wasm hash)",
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    dur: rpc.Durability.Persistent,
  },
  ...Array.from({ length: probes }, (_, i) => ({
    label: `PERSISTENT Ship(${i})`,
    key: ship(i),
    dur: rpc.Durability.Persistent,
  })),
  {
    label: "TEMPORARY  Foghorn",
    key: nativeToScVal([symbol("Foghorn")]),
    dur: rpc.Durability.Temporary,
  },
];

const current = (await server.getLatestLedger()).sequence;
console.log(`contract ${id}\ncurrent ledger ${current}\n`);

const out = [];
for (const w of wanted) {
  let e;
  try {
    e = await server.getContractData(id, w.key, w.dur);
  } catch {
    console.log(
      `${w.label.padEnd(58)} NOT FOUND (never written, deleted after expiry, or archived)`,
    );
    out.push({ entry: w.label, found: false });
    continue;
  }
  const left = e.liveUntilLedgerSeq - current;
  console.log(
    `${w.label.padEnd(58)} live_until=${e.liveUntilLedgerSeq}  left=${left} ledgers (~${Math.round((left * 5) / 60)} min)`,
  );
  out.push({
    entry: w.label,
    found: true,
    liveUntilLedgerSeq: e.liveUntilLedgerSeq,
    ledgersLeft: left,
    lastModifiedLedgerSeq: e.lastModifiedLedgerSeq,
    data: xdrJson("LedgerEntryData", e.val.toXdr("base64")),
  });
}
save("storage", `snapshot-ledger-${current}`, {
  contract: id,
  currentLedger: current,
  entries: out,
});
