extern crate std;

use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, AuthorizedFunction, Ledger},
    Address, Env, IntoVal, String, Symbol,
};

use crate::{Lighthouse, LighthouseClient};

/// Deploys with a constructor. `register` takes the constructor args as a tuple.
fn setup(env: &Env) -> (LighthouseClient<'_>, Address) {
    let keeper = Address::generate(env);
    let id = env.register(Lighthouse, (&keeper, String::from_str(env, "Cape Wrath")));
    (LighthouseClient::new(env, &id), keeper)
}

#[test]
fn constructor_initialises_instance_storage() {
    let env = Env::default();
    let (lh, keeper) = setup(&env);
    assert_eq!(lh.keeper(), keeper);
    assert_eq!(lh.station_name(), String::from_str(&env, "Cape Wrath"));
    assert_eq!(lh.ship_count(), 0);
}

/// Run with `cargo test auth_tree -- --nocapture` to PRINT the authorization tree.
/// `env.auths()` is the list of (address, invocation) pairs that `require_auth` demanded.
#[test]
fn auth_tree_of_log_ship() {
    let env = Env::default();
    // mock_all_auths = "pretend every address signed everything". Good for logic tests.
    // It still RECORDS what was required, which is what we print here.
    env.mock_all_auths();
    let (lh, keeper) = setup(&env);

    lh.log_ship(&symbol_short!("Aurora"));

    let auths = env.auths();
    std::println!("{:#?}", auths);

    assert_eq!(auths.len(), 1);
    let (addr, invocation) = &auths[0];
    assert_eq!(addr, &keeper);
    assert!(invocation.sub_invocations.is_empty());
    match &invocation.function {
        AuthorizedFunction::Contract((contract, fn_name, args)) => {
            assert_eq!(contract, &lh.address);
            assert_eq!(fn_name, &Symbol::new(&env, "log_ship"));
            // ALL arguments are part of what the keeper signs.
            assert_eq!(args, &(symbol_short!("Aurora"),).into_val(&env));
        }
        _ => panic!("expected a contract call"),
    }
}

#[test]
fn log_ship_writes_persistent_entry_and_counter() {
    let env = Env::default();
    env.mock_all_auths();
    let (lh, _) = setup(&env);

    assert_eq!(lh.log_ship(&symbol_short!("Aurora")), 0);
    assert_eq!(lh.log_ship(&symbol_short!("Nimbus")), 1);

    assert_eq!(lh.ship_count(), 2);
    assert_eq!(lh.get_ship(&1).unwrap().ship, symbol_short!("Nimbus"));
    assert_eq!(lh.get_ship(&2), None);
}

#[test]
fn log_ship_without_keeper_signature_fails() {
    let env = Env::default(); // note: no mock_all_auths
    let (lh, _) = setup(&env);
    // `try_` clients return Err instead of panicking.
    assert!(lh.try_log_ship(&symbol_short!("Aurora")).is_err());
}

#[test]
fn foghorn_is_temporary_and_expires() {
    let env = Env::default();
    env.mock_all_auths();
    let (lh, _) = setup(&env);

    assert!(!lh.foghorn_active());
    lh.sound_foghorn();
    assert!(lh.foghorn_active());

    // Move the ledger forward past the TTL (20 ledgers). Temporary entries just disappear.
    env.ledger().with_mut(|l| l.sequence_number += 21);
    assert!(!lh.foghorn_active());
}
