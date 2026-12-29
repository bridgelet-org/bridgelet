# Hackathon Submission Checklist

This page collects the verifiable testnet details and the pre-submission checks for the Bridgelet agent and passkey work. The current deployment is **Stellar testnet only**, unaudited, and not production-ready.

## Status summary

- **What is real:** the MCP server in [`agent-mcp/`](../agent-mcp/README.md) implements policy enforcement, human approvals, claim-link isolation and redaction, persistent rate limits, an append-only audit log, a kill switch, and server-side email delivery. Its tests and build run in CI (`agent-mcp-ci.yml`).
- **What is testnet/demo-grade:** Stellar payments, the passkey smart-account claim flow, and the above server-side agent controls. There is no on-chain enforcement of the agent's policy limits; they are enforced in the MCP server process. The agent uses a hot key from its environment, and Bridgelet's payout path remains custodial with development-mode sweep signing.
- **Live agent run:** the agent-to-passkey run is live on testnet; its agent wallet, agent payment, sponsored deployment, and claim payout are recorded under [Live agent-to-passkey run](#live-agent-to-passkey-run). The protocol lifecycle hashes below remain a separate protocol example, not agent-driven. The demo recording is still not included here.

## One-command verification

From the repository root, build and verify the agent package with one shell command:

```sh
cd agent-mcp && npm ci && npm run typecheck && npm test && npm run build
```

PowerShell 5.1 does not support `&&`; run the commands separately or use:

```powershell
Set-Location agent-mcp; npm ci; if ($?) { npm run typecheck }; if ($?) { npm test }; if ($?) { npm run build }
```

After the SDK and frontend prerequisites below are running and the MCP client is configured, the agent server itself starts with `node agent-mcp/dist/index.js` (normally launched by Claude Desktop/Claude Code, not by hand). There is no single command that also starts the separate `bridgelet-sdk`, frontend email provider, and passkey infrastructure; see the [Agent MCP README](../agent-mcp/README.md#testnet-quick-start-friendbot-funded-key) and [demo guide](../agent-mcp/DEMO.md) for the full local testnet setup.

No real secrets are committed: `.env` is ignored, env examples use placeholders, and the policy file is kept outside the repository.

## Testnet contract IDs

### Bridgelet core (`bridgelet-core`)

Source: [`bridgelet-core/deployments/testnet.json`](https://github.com/bridgelet-org/bridgelet-core/blob/e7efd55c9c1fb69f64491001394ac1a94a0af707/deployments/testnet.json) (deployment record updated `2026-10-10T04:38:14Z`; redeploy commit `e7efd55`).

| Contract | Testnet contract ID |
| --- | --- |
| EphemeralAccount | `CB7Z22TXR6ZKG7MDXIGJL6QVQQ3L3DQOFR6JV325NZK4CTYWFPVZBBP3` |
| SweepController | `CAJB4RRM5JRPXLITC5JUA7Q3LU2WQJDRPXVKMORXWHJJBPZRYWDJ5V4S` |
| ReserveContract | `CBG3Y4GWFTL4D37JGV2XWAWC7EUQ7XGH4XM3SFLQYYSKPB2IYMAS54HY` |
| AccountFactory | `CDBY4L3NTLW4OBZZTY73VL3NNWO2AGFFGBRJVDL3IMKDDLFF2W57WK6H` |

The deployment record also lists `ephemeralAccountWasmHash` `5e667ea0687341bdccc81538492143b573777dd04b2450cdeb89b02cee62c58e`, signer `16ac79d642e33ac696e822cc7175ad7ddd5587a9dd8b6942640cbb832a1ab4bf`, creator `GCKGORHRRXLVWDVPR565V6JTMYP43TGH4KH5X7REVW7AL4LMZZLF4PAA`, and recovery address `GAEG3HJONLNMHB6L37YX5QHHBYWAKDQZ4GV7UPOWUPI6TOKICHG2PRE6`.

> Re-check this record immediately before final submission; testnet contracts can be redeployed. Do not copy the `CAAAA...` placeholder IDs used in CI fallbacks as real deployments.

### Passkey smart-account claim configuration

Source: [`frontend/.env.example`](../frontend/.env.example). These are testnet configuration values, not an independent deployment guarantee.

| Item | Testnet value |
| --- | --- |
| Smart-account network passphrase | `Test SDF Network ; September 2015` |
| Smart-account WASM hash | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| WebAuthn verifier contract | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| Soroban RPC URL | `https://soroban-testnet.stellar.org` |

Passkey claims are opt-in via `NEXT_PUBLIC_PASSKEY_CLAIM_ENABLED=true` and also require `NEXT_PUBLIC_API_BASE_URL` pointing at the claim API relay endpoint. Smart accounts are deployed per recipient through the backend sponsorship flow and are testnet-only and unaudited.

## Live agent-to-passkey run

On 2026-12-25 the agent paid an ephemeral account and the recipient claimed the payment into a passkey smart-account wallet:

- **Agent wallet address:** [`GA4UI6J6C6UB2DRUT4IGF3TWLVQGJQUN7T3NRW4YUIEMP5NS74NEQF2O`](https://stellar.expert/explorer/testnet/account/GA4UI6J6C6UB2DRUT4IGF3TWLVQGJQUN7T3NRW4YUIEMP5NS74NEQF2O)
- **Agent payment tx:** [`113faa7368b78305b7e8dec2c05d30d0b1a57f4dd1f4b1909903b2275e60acd7`](https://stellar.expert/explorer/testnet/tx/113faa7368b78305b7e8dec2c05d30d0b1a57f4dd1f4b1909903b2275e60acd7) — 5 XLM paid to the ephemeral account `GASJHQSWNE2BI6PG4OVE5GMWHDJCJ2GLY3JRWWJ6PTK2TIDUCJHU5Q7L`.
- **Passkey wallet contract:** [`CC25LMZZFF2GEQFGURITWFQ7LQSGHXILOFY7IZ6ZSMTNIPFWRU72E6KL`](https://stellar.expert/explorer/testnet/contract/CC25LMZZFF2GEQFGURITWFQ7LQSGHXILOFY7IZ6ZSMTNIPFWRU72E6KL)
- **Sponsored deployment tx:** [`1dd07d0c7ec14a5228c2e5cd01235616a1a6ec44cd8471a45c038adff9c3416d`](https://stellar.expert/explorer/testnet/tx/1dd07d0c7ec14a5228c2e5cd01235616a1a6ec44cd8471a45c038adff9c3416d) — `CreateContractV2` for the passkey wallet, paid by the sponsor account `GAZ4TT5UL34R6MKCYP3VKPNMPXONOJVQ4NBGIFEIBVJF2FQK2H7JBHMN`.
- **Claim payout tx:** [`71cfe08f2eaccdddec6dc1f471d58ab35f3516bb74387114959d025e1601e865`](https://stellar.expert/explorer/testnet/tx/71cfe08f2eaccdddec6dc1f471d58ab35f3516bb74387114959d025e1601e865) — 5 XLM SAC transfer from the ephemeral account to the passkey wallet contract.

## Reproducible build and registry

- **EphemeralAccount wasm hash:** `5e667ea0687341bdccc81538492143b573777dd04b2450cdeb89b02cee62c58e`
- **Source commit:** `bbe4d874df5757a87e37bb4454b1b9b72a95f510` (`bbe4d87`)
- **Stellar Registry entry:** `unverified/bridgelet-ephemeral-account` v0.1.0 in the unverified channel; publish tx [`e807dcc5a8026f08fe6d4c227cefdcdbb690faa574ad49185d65dd4985395fd7`](https://stellar.expert/explorer/testnet/tx/e807dcc5a8026f08fe6d4c227cefdcdbb690faa574ad49185d65dd4985395fd7)
- **Reproduction steps:** [docs/verified-build.md](https://github.com/bridgelet-org/bridgelet-core/blob/main/docs/verified-build.md) in `bridgelet-core`

This is a reproduced build and an unverified registry entry, not a CI attestation.

## Example testnet transaction hashes

All transaction hashes in this document were checked against public Stellar testnet Horizon on 2026-12-29. Explorer links follow the standard pattern `https://stellar.expert/explorer/testnet/tx/<hash>`.

### Ephemeral-account lifecycle (2026-12-22) — protocol example, not agent-driven

This sequence is a protocol example, not an agent-driven run. It shows an actual testnet ephemeral account created from testnet account `GA32...XV5`, its per-account contract initialized, a classic payment, and a `record_payment` + `execute_sweep` contract call:

| Step | Time (UTC) | Transaction hash | Observed operation |
| --- | --- | --- | --- |
| Create classic ephemeral account | 2026-12-22T20:38:47Z | `0d9017b70834f0b4ad3c80dbb95e0353810b38ae7f3a55f8045b1e2478e3d67d` | `create_account` for `GCXK...LPOPS` |
| Deploy per-account contract | 2026-12-22T20:38:52Z | `4afbfe94ade714c0175d1d099ab83dfb9780b77605379cbd0c38b9ea73063a6e` | `CreateContractV2` |
| Initialize contract | 2026-12-22T20:38:57Z | `59a10d8ea1d3d33c6e9da133295baaa74ca540b8e39caae9a43d3108b7219db7` | contract `initialize` |
| Classic payment into ephemeral account | 2026-12-22T20:39:12Z | `dbe5ae387dd62a9d116effbf19b5afa6fa877ebc8bdd4e5097c2412df98d3c80` | 100 XLM `payment` to `GCXK...LPOPS` |
| Record payment | 2026-12-22T20:39:22Z | `910e535f6aba799a64ef26af295067584e8a2c034efdf65b7d541f8918ad5f2a` | contract `record_payment` |
| Sweep authorization call | 2026-12-22T20:42:32Z | `c77beb980e45afad37fa430b05de63b3d24b6a4df3e78f84a77d9d139bebd805` | `SweepController.execute_sweep`; contract emitted a sweep event |

### Expiry/cleanup and deployment examples

| What | Time (UTC) | Transaction hash |
| --- | --- | --- |
| Add USDC trustline to ephemeral account | 2026-12-22T20:45:22Z | `d70a0871b92495ba01dc87f0dd0fa4e5a50f4dcd50dcea76119fa92d1d24fb04` |
| Remove USDC trustline before cleanup | 2026-12-23T21:34:08Z | `4624bcb599acdaa43575e5b71b9e0d6e071a7ec51f877d4124c21866a156d589` |
| Merge expired ephemeral account into recovery address | 2026-12-23T21:34:13Z | `54daa27fea9d80d4693f7068da15a0aabf10f7e1fe405a1744390b4d60953aef` |
| Latest recorded deployment contract invocation | 2026-10-10T04:38:12Z | `be7b3ccbf03f2e684b3875be4eee7238b8a616a1db63d16358a3657770d4e65f` |

Other verified transactions from the 2026-10-10 deployment by the configured creator include contract WASM uploads `669a00ecc326d2f1a54ca50d4653e2dbd534fc92b15c6aa2eac88c5a31c24032` and `e8df8e3ef19320315ca1876239874854c15638e5a20ddfc25ab49e91e8d28193`, and contract creations `24430d82bda052d9ac71ce2b6e5919e1c1f383fbf1c472d44df7203055e9f93b`, `d54087e8a91cccd5e868cc4f72ebcb709cc37cad7e613b5a7a7d38c71a4958fb`, and `aea9da4841454e31f3e01915ddf5644dc100699293f2138dc4f882a1cadfd8ee`.

## Pre-submission checklist

- [x] Agent MCP docs cover the security model, tools, policy, Friendbot testnet setup, and Claude Desktop / Claude Code configs.
- [x] Demo script and recording plan cover all six required beats, including the passkey claim path option.
- [x] Root README has a dated `"Built during the hackathon"` section with PR links and honest status.
- [x] Real `bridgelet-core` testnet contract IDs are recorded with source and date.
- [x] Real testnet protocol/lifecycle example transaction hashes are recorded with source and dates.
- [x] Verification command and no-secrets check are documented.
- [ ] Record the live `agent-mcp` demo with a Friendbot-funded dedicated testnet key and valid email delivery (still not done in this docs-only update).
- [x] Live agent-to-passkey run payment, sponsored deployment, and claim payout transaction hashes are recorded above with explorer links.
- [x] Reproducible build, source commit, unverified Stellar Registry entry, and registry publish tx are recorded above.
- [ ] Re-verify contract IDs against `bridgelet-core/deployments/testnet.json` and the recipient/email setup immediately before submitting.
- [ ] Confirm the recording, screenshots, and repository contain no `AGENT_STELLAR_SECRET`, seed phrase, `.env` file, claim link, or personal email address.
