# Soroban auth playground

Throwaway branch for learning Soroban auth, storage and upgrades by running things and reading the JSON.
**Never merged to main.** Start with [`RUNBOOK.sh`](./RUNBOOK.sh) (copy one command at a time).

## What is in here

| Path                              | What                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| `contracts/lighthouse`            | v1 contract: constructor, `log_ship` (`require_auth`), `sound_foghorn`, `upgrade`         |
| `contracts/lighthouse_v2`         | upgrade target: adds `log_ship_strict` and `log_ship_with_note` (`require_auth_for_args`) |
| `playground/soroban-auth`         | runbook, labs and storage inspector (Node)                                                |
| `playground/soroban-auth/records` | JSON written by the labs. Open these.                                                     |

The contract is a lighthouse. One **keeper** (an address) is allowed to write its logbook.

## The one idea

`keeper.require_auth()` says: _the keeper must have authorized this exact call_ (contract, function, args).
The keeper proves it in one of two ways, depending on who sends the transaction:

| Who is the tx source?    | Credentials in the auth entry | What the keeper provides                          | Lab |
| ------------------------ | ----------------------------- | ------------------------------------------------- | --- |
| the keeper               | `source_account`              | nothing extra, the tx signature covers it         | 1   |
| someone else (a relayer) | `address`                     | a signed entry: nonce + expiry ledger + signature | 2   |

Both produce the same on-chain result. The difference is only where the signature lives.

## The flow every lab runs (`scripts/lib.mjs`)

1. **Simulate in record mode.** The node runs the call and returns the auth entries it needs.
2. **Sign** the entries that have `address` credentials (the keeper signs).
3. **Simulate in enforce mode.** The node now checks signatures, expiry and nonce. Auth errors show up here, for free.
4. **Send.** The source account signs the transaction envelope and pays.

Each stage is saved in `records/<lab>/NN-name-N-stage.json`.

## Labs

| Lab | Script                           | Shows                                                                        |
| --- | -------------------------------- | ---------------------------------------------------------------------------- |
| 1   | `lab1-keeper-is-source.mjs`      | `source_account` credentials, no separate signature                          |
| 2   | `lab2-keeper-signs-entry.mjs`    | `address` credentials, signed entry, relayer pays                            |
| 3   | `lab3-failures.mjs`              | unsigned, wrong signer, expired, replayed (nonce)                            |
| 4   | `lab4-require-auth-for-args.mjs` | `require_auth_for_args` leaves an argument unsigned, `require_auth` does not |
| -   | `storage.mjs`                    | every storage entry with its TTL                                             |

## Things worth knowing

- The testnet network enforces a **minimum TTL** (temporary about 1 hour, persistent about 30 days). Asking for less gives you the minimum.
- Testnet is on protocol 30 and can return `AddressV2` credentials. The labs default to classic `address`. `AUTH_V2=1` switches.
- The CLI only signs auth entries for the **source** account. That is why labs 2 to 4 use the SDK.
- `__constructor` runs once at deploy and never again, not even after an upgrade.

## Tear down

```bash
git checkout main
git branch -D playground/soroban-auth
git push origin --delete playground/soroban-auth
```
