extern crate std;

use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, AuthorizedFunction, Ledger, MockAuth, MockAuthInvoke},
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

/// v2 keeps the v1 behaviour: same storage, same functions.
#[test]
fn version_is_2() {
    let env = Env::default();
    let (lh, _) = setup(&env);
    assert_eq!(lh.version(), 2);
}

/// LAB 5 in test form. The keeper signs ONLY "log_ship_with_note(Aurora)".
/// The submitted call carries a DIFFERENT note than the one the keeper had in mind, and it
/// still succeeds, because `require_auth_for_args` did not bind the note.
#[test]
fn for_args_does_not_bind_the_note() {
    let env = Env::default();
    let (lh, keeper) = setup(&env);
    let ship = symbol_short!("Aurora");

    env.mock_auths(&[MockAuth {
        address: &keeper,
        invoke: &MockAuthInvoke {
            contract: &lh.address,
            fn_name: "log_ship_with_note",
            args: (ship.clone(),).into_val(&env), // <- only ONE arg is authorized
            sub_invokes: &[],
        },
    }]);

    let evil = String::from_str(&env, "note the keeper never saw");
    lh.log_ship_with_note(&ship, &evil);
    assert_eq!(lh.get_note(&0), Some(evil));
}

/// Same shape of signature against the STRICT function: the call is rejected, because
/// `require_auth()` expects the auth entry to list BOTH args.
#[test]
fn strict_binds_every_argument() {
    let env = Env::default();
    let (lh, keeper) = setup(&env);
    let ship = symbol_short!("Aurora");
    let signed_note = String::from_str(&env, "what the keeper signed");
    let other_note = String::from_str(&env, "something else");

    env.mock_auths(&[MockAuth {
        address: &keeper,
        invoke: &MockAuthInvoke {
            contract: &lh.address,
            fn_name: "log_ship_strict",
            args: (ship.clone(), signed_note.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    assert!(lh.try_log_ship_strict(&ship, &other_note).is_err());
    assert_eq!(lh.log_ship_strict(&ship, &signed_note), 0);
}
