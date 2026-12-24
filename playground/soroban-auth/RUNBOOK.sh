#!/usr/bin/env bash
# =====================================================================================
#  SOROBAN AUTH PLAYGROUND: RUNBOOK
# =====================================================================================
#  DO NOT RUN THIS FILE. Copy ONE command at a time into your terminal and read the output.
#  Every command here was run against testnet while writing this.
#
#  Everything is relative to the repo root:  soroshares/
#  Testnet only. The keys below are throwaway.
#
#  The cast:
#    lh-keeper   the lighthouse KEEPER. The contract demands THEIR authorization.
#    lh-relayer  a third party that sends transactions and pays fees. Has no power in the contract.
# =====================================================================================
echo "Copy the commands one by one. Do not run this file." >&2
exit 1

# -------------------------------------------------------------------------------------
# STEP 0. One-time setup
# -------------------------------------------------------------------------------------
stellar --version                      # needs 25.x
rustup target add wasm32v1-none        # soroban wasm target
cd playground/soroban-auth && npm install && cd ../..

# Two identities, funded by friendbot (free testnet XLM).
stellar keys generate lh-keeper  --network testnet --fund
stellar keys generate lh-relayer --network testnet --fund
stellar keys address lh-keeper
stellar keys address lh-relayer

# -------------------------------------------------------------------------------------
# STEP 1. See the auth tree WITHOUT a network (unit test)
# -------------------------------------------------------------------------------------
# Prints what `keeper.require_auth()` demanded: who, which contract, which function,
# which args, and `sub_invocations` (calls made by the contract to other contracts).
cd contracts/lighthouse
cargo test auth_tree -- --nocapture
cargo test                             # all tests: constructor, auth, storage, foghorn expiry
cd ../..

# -------------------------------------------------------------------------------------
# STEP 2. Build the contract and look at its interface
# -------------------------------------------------------------------------------------
cd contracts/lighthouse && stellar contract build && cd ../..
# The interface shows `__constructor(keeper, station_name)` as part of the contract.
stellar contract info interface --wasm contracts/lighthouse/target/wasm32v1-none/release/lighthouse.wasm

# -------------------------------------------------------------------------------------
# STEP 3. Deploy. The CONSTRUCTOR runs here, exactly once.
# -------------------------------------------------------------------------------------
# Everything after the lone `--` goes to __constructor(keeper, station_name).
# `--alias lighthouse` saves the contract id so you can say `--id lighthouse` afterwards.
# The deploy tx is signed by lh-keeper (the source). The deployer's signature also covers the
# constructor arguments. That is why __constructor has no require_auth() of its own.
stellar contract deploy \
  --wasm contracts/lighthouse/target/wasm32v1-none/release/lighthouse.wasm \
  --source lh-keeper --network testnet --alias lighthouse \
  -- --keeper "$(stellar keys address lh-keeper)" --station_name "Cape Wrath"

# The scripts read the contract id from the alias. (Or: export LIGHTHOUSE=C...)
stellar contract alias show lighthouse

# What did the constructor store? READS: no auth, no fee, the CLI only simulates.
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- station_name
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- keeper
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- ship_count
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- version

# The same state, straight from the ledger (Instance storage lives in ONE ledger entry):
stellar contract read --id lighthouse --network testnet --durability persistent --output json

# -------------------------------------------------------------------------------------
# STEP 4. LAB 1: keeper is the transaction source  ->  credentials = source_account
# -------------------------------------------------------------------------------------
# Plain CLI version. lh-keeper pays AND authorizes, so no separate signature is needed.
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- log_ship --ship Aurora

# Script version, which also SAVES every stage as JSON. Open the files it prints!
cd playground/soroban-auth
node scripts/lab1-keeper-is-source.mjs
#   records/lab1/01-log-ship-1-simulate-record.json  "credentials": "source_account"
#   records/lab1/01-log-ship-4-tx-envelope.json      operations[0].body.invoke_host_function.auth
#                                                    + ONE signature on the envelope (the keeper's)
#   records/lab1/01-log-ship-5-result.json           return value + full ledger meta
#                                                    (events, state changes, diagnostics)

# -------------------------------------------------------------------------------------
# STEP 5. LAB 2: someone else is the source  ->  credentials = address (a SIGNED entry)
# -------------------------------------------------------------------------------------
# First the CLI. It cannot sign an entry for an address that is not the source account:
stellar contract invoke --id lighthouse --source lh-relayer --network testnet -- log_ship --ship Ghost
#   ❌ error: Missing signing key for account G...   <- that is the keeper's entry, unsigned.

# The script does the full dance: simulate (record) -> keeper signs the entry -> simulate (enforce)
# -> relayer signs the tx envelope -> send.
node scripts/lab2-keeper-signs-entry.mjs
#   Compare the two entries side by side:
#   records/lab2/01-log-ship-1-simulate-record.json   signature: "void", expiry 0   (just a request)
#   records/lab2/01-log-ship-2-signed-entries.json    nonce + signature_expiration_ledger + signature
#   records/lab2/01-log-ship-4-tx-envelope.json       source_account = RELAYER, one envelope signature
#                                                     (the relayer's), auth[0] = the keeper's entry
# The keeper's signature covers: network + nonce + expiry ledger + the whole invocation tree.

# -------------------------------------------------------------------------------------
# STEP 6. LAB 3: how auth fails (all caught by free simulations)
# -------------------------------------------------------------------------------------
node scripts/lab3-failures.mjs
#   3a unsigned entry      Error(Auth, InvalidAction)
#   3b wrong signer        Error(Auth, InvalidAction)
#   3c expired signature   Error(Auth, InvalidInput)
#   3d replayed entry      Error(Auth, ExistingValue)   <- the nonce was already used once
# Each failure is saved in records/lab3/ as ...-3-simulate-enforce.json
cd ../..

# -------------------------------------------------------------------------------------
# STEP 7. STORAGE: what is stored, and how it expires
# -------------------------------------------------------------------------------------
# Three kinds of storage. Every entry has a "live until ledger" (its TTL).
#   Instance    Keeper, StationName, ShipCount (+ the contract's wasm hash). ONE entry.
#   Persistent  Ship(0), Ship(1)... Expired entries go to the ARCHIVE and can be restored.
#   Temporary   Foghorn. Expired entries are DELETED. Cheap, for data you can afford to lose.
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- sound_foghorn
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- foghorn_active   # true

cd playground/soroban-auth
node scripts/storage.mjs               # table of every entry + ledgers left, and a JSON snapshot
#   Testnet minimums: temporary ~720 ledgers (~1 hour), persistent ~518,400 (~30 days).
#   The contract asks for a 20-ledger foghorn, but the network enforces its minimum.
#   Come back in about an hour: foghorn_active is false and the Foghorn row says NOT FOUND.
cd ../..

# Read ONE entry. Keys are ScVal XDR, so encode them first:
KEY=$(echo '{"vec":[{"symbol":"Ship"},{"u32":0}]}' | stellar xdr encode --type ScVal --input json --output single-base64)
stellar contract read --id lighthouse --network testnet --durability persistent --key-xdr "$KEY" --output json

# EXTEND a TTL (anyone can pay to extend, no auth needed from the keeper).
# The instance key is the ScVal "ledger_key_contract_instance", i.e. AAAAFA==.
stellar contract extend --id lighthouse --network testnet --source lh-keeper \
  --durability persistent --key-xdr AAAAFA== --ledgers-to-extend 600000
stellar contract extend --id lighthouse --network testnet --source lh-keeper \
  --durability persistent --key-xdr "$KEY" --ledgers-to-extend 600000

# RESTORE (only needed AFTER a persistent entry expired, which takes ~30 days on testnet, so you
# cannot see it today). Same flags as extend:
#   stellar contract restore --id lighthouse --network testnet --source lh-keeper \
#     --durability persistent --key-xdr "$KEY"

# -------------------------------------------------------------------------------------
# STEP 8. UPGRADE: replace the code, keep the state
# -------------------------------------------------------------------------------------
# Upgrading is two things:  (1) UPLOAD the new wasm  (2) the contract calls
# env.deployer().update_current_contract_wasm(hash) on ITSELF, guarded by keeper.require_auth().
# The contract id, the storage and the TTLs stay. The constructor does NOT run again.
cd contracts/lighthouse_v2 && stellar contract build && cd ../..

# What changed in the code? (read the doc comments on the new functions)
diff -u contracts/lighthouse/src/lib.rs contracts/lighthouse_v2/src/lib.rs

# Step 1: upload. Prints the wasm hash. This creates no contract, only stores the code.
HASH=$(stellar contract upload \
  --wasm contracts/lighthouse_v2/target/wasm32v1-none/release/lighthouse_v2.wasm \
  --source lh-keeper --network testnet)
echo "$HASH"

# Step 2: the keeper tells the lighthouse to switch.
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- upgrade --new_wasm_hash "$HASH"

# Same id, new code, old data:
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- version        # 2
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- ship_count     # unchanged
stellar contract invoke --id lighthouse --source lh-keeper --network testnet -- get_ship --index 0
stellar contract read --id lighthouse --network testnet --durability persistent --output json  # note the new wasm hash

# Who can upgrade? ONLY the keeper. Prove it. This must fail with a missing-signature error:
stellar contract invoke --id lighthouse --source lh-relayer --network testnet -- upgrade --new_wasm_hash "$HASH"

# Upgrade hazards worth remembering:
#  * Changing the fields of a stored struct (ShipEntry) would break decoding of OLD entries.
#    That is why v2 stores `note` under a new key (Note(i)) instead of adding a field.
#  * Removing or renaming a function breaks existing callers. Only ADD.
#  * Whoever can call upgrade() can replace the whole contract. Guard it hardest.

# -------------------------------------------------------------------------------------
# STEP 9. LAB 4: require_auth() vs require_auth_for_args()   (needs v2, so after step 8)
# -------------------------------------------------------------------------------------
cd playground/soroban-auth
node scripts/lab4-require-auth-for-args.mjs
#   4a log_ship_with_note   auth entry lists ONE arg ("Aurora"). The note was swapped after signing.
#                           The tx still SUCCEEDS and "TAMPERED" is stored.
#   4b log_ship_strict      auth entry lists BOTH args. Same swap  -> Error(Auth, InvalidAction)
#   records/lab4/4a-1-sign-honest-2-signed-entries.json   look at root_invocation.function.args
#   records/lab4/4b-1-sign-honest-2-signed-entries.json   compare the args list
# Both are valid designs. for_args is for when YOU decide which args matter (e.g. a relayer fills
# in the rest). If in doubt, use require_auth().
cd ../..

# -------------------------------------------------------------------------------------
# EXTRAS
# -------------------------------------------------------------------------------------
# Testnet (protocol 30) can hand out a newer credentials type, "AddressV2". The scripts default to the
# classic `Address` credentials. Compare them:
#   cd playground/soroban-auth && AUTH_V2=1 node scripts/lab2-keeper-signs-entry.mjs
# (The installed CLI cannot decode V2 yet, so those records keep the raw base64 plus the SDK's JSON.)
#
# Decode ANY base64 XDR yourself:
#   stellar xdr decode --type SorobanAuthorizationEntry --input single-base64 --output json-formatted "<base64>"
#
# Look at a past transaction on the network:
#   stellar tx fetch result --hash <tx hash> --network testnet     (hash is in records/*-5-result.json)
#
# Start over with a fresh contract: re-run STEP 3 with a new --alias, e.g. lighthouse2.
#
# DONE FOR TODAY? This branch is a scratchpad and never gets merged:
#   git checkout main && git branch -D playground/soroban-auth && git push origin --delete playground/soroban-auth
