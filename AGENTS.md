# MOE Africa backend governance

Follow `../ENGINEERING_GOVERNANCE.md` for all backend changes.
Follow `../PRODUCT_CHARTER.md` for product scope, boundaries and ownership decisions.

- Confirm scope and data contracts before editing.
- Preserve authorization, ownership checks, audit history, test-order isolation and Finance separation of duties.
- Keep schema and migration changes narrowly justified and backward-compatible.
- Never expose credentials or private documents.
- Production deployment, migrations, data edits, payment changes and sensitive-account changes require separate explicit authorization.
- Distinguish implemented, locally validated, deployed, hosted-verified and accepted states in reports.
