# Checklist: Documentation Freshness Review

Periodic review of the repository's `docs/` directory to catch stale content and ensure all documentation remains accurate and up-to-date.

## Review Cadence: Bi-Annual (Every 6 Months)
This review should run **twice per year** (June and December) to ensure documentation stays current with product development cycles. This cadence:
- Aligns with major release milestones
- Balances the overhead of manual reviews with the risk of stale documentation
- Complements the quarterly PDF artifact spot check

## Overall Review Owner: Technical Documentation Lead
The documentation lead is responsible for coordinating each review cycle, assigning individual document owners, and tracking all action items until completion.

---

## Individual Document Review Checklist

### 1. `docs/GLOSSARY.md`
- **Document Owner**: Product Management Team
- **Last Reviewed Date**: _______________
- **Review Items**:
  - [ ] All terms are still relevant to the current product scope
  - [ ] New terminology introduced since last review has been added
  - [ ] Definitions are accurate and reflect current implementation
  - [ ] No outdated terms remain that refer to removed features
  - [ ] Cross-references to other documents are still valid

### 2. `docs/sender-auth-model.md`
- **Document Owner**: Core Engineering Team
- **Last Reviewed Date**: _______________
- **Review Items**:
  - [ ] Authentication flows described match current implementation
  - [ ] Security properties are still accurate and enforced
  - [ ] All error conditions documented are still relevant
  - [ ] Any changes to the auth model have been incorporated
  - [ ] Diagrams or flowcharts accurately represent the current system

### 3. `docs/security-model.mdx`
- **Document Owner**: Security Engineering Team
- **Last Reviewed Date**: _______________
- **Review Items**:
  - [ ] Threat model covers all current attack surfaces
  - [ ] Mitigations described are still in place and effective
  - [ ] Compliance requirements are up-to-date
  - [ ] Any new security controls have been documented
  - [ ] Links to related security documents are functional

### 4. `docs/architecture.mdx`
- **Document Owner**: System Architecture Team
- **Last Reviewed Date**: _______________
- **Review Items**:
  - [ ] System components and their interactions are accurately described
  - [ ] New services or components added since last review are included
  - [ ] Deprecated components have been removed or marked as legacy
  - [ ] Data flows described match current implementation
  - [ ] Technology stack information is current

### 5. `docs/integration-guide.mdx`
- **Document Owner**: Developer Relations Team
- **Last Reviewed Date**: _______________
- **Review Items**:
  - [ ] API endpoints documented match the current API surface
  - [ ] Integration steps are accurate and tested
  - [ ] Code examples work with the latest version
  - [ ] Troubleshooting section covers common current issues
  - [ ] Rate limits, quotas, and restrictions are up-to-date
- **PDF Pair Check**:
  - [ ] Confirm `integration-guide.pdf` matches the current `.mdx` source (trigger the [PDF artifact freshness spot check](../runbooks/pdf-artifact-freshness-spot-check.md) if discrepancies are found)

### 6. `docs/analytics-spec.md`
- **Document Owner**: Product Analytics Team
- **Last Reviewed Date**: _______________
- **Review Cadence**: Review alongside every analytics change, at minimum once per bi-annual cycle
- **Tracking Status**: Explicitly tracked. This document must not rely on ad hoc audit passes to catch spec drift.
- **Recommended Review Cadence**:
  - **Every PR** that adds, renames, changes or removes a tracking call or event payload: update the spec in the same PR (PR template checkbox) and let the `Analytics spec-vs-code drift check` (`.github/workflows/analytics-spec-diff.yml`) pass.
  - **Quarterly** (March, June, September, December): a full payload review. The CI check compares event *names* only, so payload fields, base-payload fields and funnel/KPI definitions are reviewed by hand.
  - **Bi-annual cycle** (June and December, with the rest of this checklist): sign-off that the quarterly reviews happened and the Status/Implementation status metadata is current.
- **Review Items** (one per drift scenario in the "Spec Drift Risk" section of the `analytics-spec-vs-implementation-unverified` postmortem):
  - [ ] **Events added in code but not in the spec**: every name in `ANALYTICS_EVENT_NAMES` (`packages/analytics/src/index.ts`) and every tracking call in `frontend/` and `mobile/` has a `#### \`Event Name\`` entry in the spec
  - [ ] **Events renamed in code but not in the spec**: no spec entry uses an old name for an event that code now emits under a new one, and dashboard queries keyed on spec names still resolve
  - [ ] **Payload fields changed**: each event's payload table, and the §3.1 base payload (`anonymous_id`, `session_id`, `user_agent`, `claim_id`, etc.), matches the fields code actually sends, including new optional fields
  - [ ] **Events removed from code**: no spec entry describes an event that code no longer emits; deprecated events are marked deprecated, not left as live
  - [ ] Funnel (§7) and KPI (§8) definitions only reference events that exist in code
  - [ ] `Version`, `Status` and the "Implementation status" banner at the top of the spec are current
  - [ ] The drift-check workflow is still enabled and green on `main`
- **Drift Risk Note**: The spec is large (about 1,150 lines as of December 2026) and has four known drift scenarios (events added, renamed, changed or removed in code without a spec update). The CI drift check only catches name-level drift, so payload-level drift is caught only by the quarterly review above.

---

## Cross-Cutting Review Items (All Documents)
- [ ] **MDX/PDF Pair Verification**: All paired `.mdx` and `.pdf` files have been checked for content drift (one randomly selected file during this cycle, per the [PDF artifact freshness spot check](../runbooks/pdf-artifact-freshness-spot-check.md))
- [ ] **Internal Links**: All hyperlinks between documents in the `docs/` directory resolve correctly
- [ ] **External Links**: Any external links (to third-party documentation, tools, etc.) are still active and accurate
- [ ] **Screenshots/Diagrams**: All visual assets are current and reflect the current UI/system state
- [ ] **Contact Information**: Any team or individual contact details are still accurate

## Post-Review Steps
1. **Document All Findings**: Create a single issue summarizing all stale content found during the review
2. **Assign Remediation Tasks**: Tag the appropriate document owners to address each finding
3. **Schedule Next Review**: Add the next bi-annual review to the team's calendar
4. **Update Last Reviewed Dates**: Fill in all "Last Reviewed Date" fields in this checklist and commit the updates

## Related Resources
- [PDF Artifact Freshness Spot Check](../runbooks/pdf-artifact-freshness-spot-check.md) - Runbook for manually verifying PDF exports match their mdx sources
- [Rebuild docs PDF from mdx](../runbooks/rebuild-docs-pdf-from-mdx.md) - Runbook for regenerating PDFs after source changes
- [docs-mdx-vs-pdf-pairs.md](../glossary/docs-mdx-vs-pdf-pairs.md) - Glossary entry listing all paired documentation files