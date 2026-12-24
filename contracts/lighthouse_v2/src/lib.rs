#![no_std]
//! LIGHTHOUSE v2: the upgrade target. Same storage layout as v1, plus two new functions that
//! show the difference between `require_auth()` and `require_auth_for_args(args)`.
//!
//! Compare with v1:  diff -u ../lighthouse/src/lib.rs src/lib.rs
//!
//! What each function teaches:
//!   __constructor    runs ONCE at deploy time, initialises instance storage
//!   log_ship         `keeper.require_auth()`: one signer, args are all signed
//!   sound_foghorn    TEMPORARY storage: it expires on its own, watch it vanish
//!   upgrade          `update_current_contract_wasm`, how a contract replaces itself
//!   log_ship_strict      `require_auth()`          signs EVERY arg (ship AND note)
//!   log_ship_with_note   `require_auth_for_args()` signs ONLY the args you choose (ship)

use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, Address, BytesN, Env, IntoVal, String,
    Symbol,
};

// ---------------------------------------------------------------------------
// TTL (time to live). Every storage entry has a "live until ledger" number.
// When the ledger passes it:
//   - Temporary  entry: deleted for good.
//   - Persistent entry: ARCHIVED (not lost, but you must `restore` it before use).
//   - Instance   entry: behaves like persistent, and it holds the contract itself
//                       (code hash + all Instance keys), so keep it alive!
// A ledger closes about every 5 seconds, so 17_280 ledgers is about one day.
// ---------------------------------------------------------------------------
const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_BUMP: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_IN_LEDGERS;
const LOG_BUMP: u32 = 30 * DAY_IN_LEDGERS;
const LOG_THRESHOLD: u32 = LOG_BUMP - DAY_IN_LEDGERS;
// The foghorn is temporary: it goes quiet by itself. We ask for 20 ledgers, but the NETWORK has a
// minimum TTL for new entries (testnet: temporary = 720 ledgers ~ 1 hour, persistent = 518_400
// ledgers ~ 30 days). Asking for less than the minimum does NOT shorten it: you get the minimum.
// (The unit test uses the local test-sandbox minimum, which is tiny, so it can show expiry.)
const FOGHORN_TTL: u32 = 20;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Keeper,      // Instance:   Address
    StationName, // Instance:   String
    ShipCount,   // Instance:   u32
    Ship(u32),   // Persistent: ShipEntry, one per logbook line
    Foghorn,     // Temporary:  bool
    // NEW IN V2. Adding an enum variant is safe: stored v1 keys keep decoding fine.
    // (Changing the fields of an existing struct such as ShipEntry is NOT safe: v1 entries
    // already on the ledger would no longer decode. That is why the note lives under its own key.)
    Note(u32), // Persistent: String
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ShipEntry {
    pub ship: Symbol,
    pub ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ShipLogged {
    #[topic]
    pub ship: Symbol,
    pub index: u32,
}

#[contract]
pub struct Lighthouse;

#[contractimpl]
impl Lighthouse {
    fn save_note(env: &Env, index: u32, note: String) {
        let key = DataKey::Note(index);
        env.storage().persistent().set(&key, &note);
        env.storage()
            .persistent()
            .extend_ttl(&key, LOG_THRESHOLD, LOG_BUMP);
    }

    /// Runs exactly once, atomically with contract creation. If it panics, the deploy fails.
    /// It never runs again, not even after an upgrade.
    ///
    /// There is NO `require_auth` here on purpose: the deploy transaction itself is already
    /// authorized by the deployer (the constructor args are part of what the deployer signs).
    /// Anyone can deploy their own lighthouse and name any keeper; only *this* instance's keeper
    /// matters for *this* instance.
    pub fn __constructor(env: Env, keeper: Address, station_name: String) {
        env.storage().instance().set(&DataKey::Keeper, &keeper);
        env.storage()
            .instance()
            .set(&DataKey::StationName, &station_name);
        env.storage().instance().set(&DataKey::ShipCount, &0u32);
    }

    // ------------------------------------------------------------------ writes

    /// LAB 1 + 2: single signer.
    ///
    /// `keeper.require_auth()` means: "the keeper must have authorized THIS exact call:
    /// this contract, this function name, and these exact arguments (`ship`)."
    /// If the keeper did not, the whole transaction fails.
    ///
    /// How the keeper authorizes depends on who sends the transaction:
    ///   * keeper == transaction source account -> credentials type `source_account`.
    ///     The transaction signature already covers it. No separate signed entry.
    ///   * keeper != transaction source account -> credentials type `address`.
    ///     The keeper signs a separate "authorization entry" (nonce + expiry + call tree).
    pub fn log_ship(env: Env, ship: Symbol) -> u32 {
        let keeper = Self::keeper(env.clone());
        keeper.require_auth();
        Self::record(&env, ship)
    }

    /// LAB 5a: the "normal" way. `require_auth()` signs the FULL argument list: (ship, note).
    /// Change either one after signing and the signature no longer matches -> tx fails.
    pub fn log_ship_strict(env: Env, ship: Symbol, note: String) -> u32 {
        let keeper = Self::keeper(env.clone());
        keeper.require_auth();
        let index = Self::record(&env, ship);
        Self::save_note(&env, index, note);
        index
    }

    /// LAB 5b: `require_auth_for_args(args)`.
    ///
    /// Here the keeper only signs `(ship)`. The `note` is NOT covered by the signature, so
    /// whoever submits the transaction (a relayer, a wallet, an attacker who saw the signed
    /// entry) can attach ANY note. Use this deliberately, e.g. when some args are noise or
    /// you want the signature to stay valid when a relayer fills them in.
    ///
    /// Look at the recorded auth entry in the playground: the invocation lists ONE arg
    /// (ship), although the function really takes TWO. That is the whole trick: the keeper
    /// authorizes "log_ship_with_note(ship)", and the host checks the entry against
    /// the args YOU passed to `require_auth_for_args`, not against the real call args.
    pub fn log_ship_with_note(env: Env, ship: Symbol, note: String) -> u32 {
        let keeper = Self::keeper(env.clone());
        keeper.require_auth_for_args((ship.clone(),).into_val(&env));
        let index = Self::record(&env, ship);
        Self::save_note(&env, index, note);
        index
    }

    pub fn get_note(env: Env, index: u32) -> Option<String> {
        env.storage().persistent().get(&DataKey::Note(index))
    }

    /// LAB 5 (storage): writes TEMPORARY data. It expires on its own (see FOGHORN_TTL above).
    pub fn sound_foghorn(env: Env) {
        let keeper = Self::keeper(env.clone());
        keeper.require_auth();
        env.storage().temporary().set(&DataKey::Foghorn, &true);
        // extend_ttl(key, threshold, extend_to): "if remaining TTL < threshold,
        // push it out to `extend_to` ledgers from now".
        env.storage()
            .temporary()
            .extend_ttl(&DataKey::Foghorn, FOGHORN_TTL, FOGHORN_TTL);
    }

    /// LAB 6: replace this contract's code. State (instance + persistent + temporary) is kept.
    /// The constructor is NOT run again. Only the keeper may do this, so this is the most
    /// sensitive function in the contract.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        let keeper = Self::keeper(env.clone());
        keeper.require_auth();
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }

    // ------------------------------------------------------------------- reads
    // Reads need no auth. Anyone can call them (and simulating them is free).

    pub fn foghorn_active(env: Env) -> bool {
        env.storage().temporary().has(&DataKey::Foghorn)
    }

    pub fn ship_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::ShipCount)
            .unwrap_or(0)
    }

    pub fn get_ship(env: Env, index: u32) -> Option<ShipEntry> {
        env.storage().persistent().get(&DataKey::Ship(index))
    }

    pub fn station_name(env: Env) -> String {
        env.storage().instance().get(&DataKey::StationName).unwrap()
    }

    pub fn keeper(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Keeper).unwrap()
    }

    pub fn version(_env: Env) -> u32 {
        2
    }
}

impl Lighthouse {
    /// Append one line to the logbook (persistent storage) and bump the counter (instance).
    fn record(env: &Env, ship: Symbol) -> u32 {
        let index = Self::ship_count(env.clone());

        let key = DataKey::Ship(index);
        env.storage().persistent().set(
            &key,
            &ShipEntry {
                ship: ship.clone(),
                ledger: env.ledger().sequence(),
            },
        );
        env.storage()
            .persistent()
            .extend_ttl(&key, LOG_THRESHOLD, LOG_BUMP);

        env.storage()
            .instance()
            .set(&DataKey::ShipCount, &(index + 1));
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);

        ShipLogged { ship, index }.publish(env);
        index
    }
}

#[cfg(test)]
mod test;
