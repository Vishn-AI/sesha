# Decision validity at the external-effect boundary

VishnOps has an opt-in contract for specialist tasks that set requireDecisionValidity: true.

Such a task must provide a Decision Validity Envelope and the runtime caller must provide decisionValidityProvider, which fetches current state from an authoritative source. The runtime:

1. fails closed if the envelope or current-state provider is missing;
2. performs an initial preflight before recording the operation;
3. passes executeGuardedEffect to the registered worker;
4. fetches current state and revalidates the envelope immediately before the supplied effect callback;
5. rejects changed evidence, revoked or changed authority, policy drift, scope changes, changed preconditions, expiry, stale fencing tokens and consumed idempotency keys;
6. requires an opted-in external worker to use the guarded callback before it can be recorded as successful.

This is a trusted-handler contract, not a sandbox against malicious worker code. Registered workers must route the consequential effect through the callback and must not perform an unguarded side effect. The target system must still provide its own atomic conditional-write guarantee where a race remains between the callback and the actual commit.

The current public deployment is read-only. No live external connector is enabled. The new runtime path is covered by tests for unchanged state, changed evidence and missing current-state providers. It is not a claim of production integration or general reliability.
