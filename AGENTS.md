# MOE Africa backend governance

Follow `../ENGINEERING_GOVERNANCE.md` for all backend changes.
Follow `../PRODUCT_CHARTER.md` for product scope, boundaries and ownership decisions.

- Confirm scope and data contracts before editing.
- Preserve authorization, ownership checks, audit history, test-order isolation and Finance separation of duties.
- Keep schema and migration changes narrowly justified and backward-compatible.
- Never expose credentials or private documents.
- Production deployment, migrations, data edits, payment changes and sensitive-account changes require separate explicit authorization.
- Distinguish implemented, locally validated, deployed, hosted-verified and accepted states in reports.

## Task workflow

- Confirm scope, exclusions, risk level and affected API/DTO/guard/service/model/workflow records before editing.
- Consult the minimum authoritative references in `../docs/DOCUMENTATION_LOOKUP.md`, including the API contracts, authorization matrix, schema and relevant PRD/workflow module.
- Preserve authorization, ownership, audit history, test-order isolation and Finance separation of duties. Never invent contracts, permissions, transitions or commercial policies.
- Check dependent frontend consumers and migrations before changing shared contracts; avoid unrelated refactoring.
- Run focused tests proportional to risk, using isolated fixtures for mutation paths. Report missing fixtures or contract gaps as BLOCKED.
- Update affected documentation and distinguish implemented, locally validated, deployed, hosted-verified and accepted states.
- Never deploy, migrate production, edit production data, alter payment settings or change sensitive accounts without separate explicit authorization.

Apply the approved Level 1–3 classification in `../ENGINEERING_GOVERNANCE.md`: assess cumulative impact (do not split high-risk work to evade review); stop Level 2 work when missing documentation prevents reliable impact assessment; stop Level 3 work until required specifications, approvals and recovery evidence exist.

The workspace-relative documentation path is `../docs/`; standalone backend checkouts must either provide the same docs or report that limitation before proceeding.
