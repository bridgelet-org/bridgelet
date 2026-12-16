# Recipient funnel and KPI status

Covers the §7.2 and §7.3 funnels, CCR and Time to Claim.

- Events: emitted by the web frontend.
- Formulas: pure helpers in `frontend/lib/analytics-kpis-claim.ts`, with unit tests.
- Dashboard or query: none in this repository. Do not report these numbers until one
  exists and has been checked against the helpers.
- CCR denominator: the helper uses `Claim Verified`, not `Claim Page Opened`; agree on
  one before building the query.
