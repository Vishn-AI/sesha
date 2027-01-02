import { randomUUID, createHash } from "node:crypto";
import { evaluateConstitutionalAction, validateDecisionValidityEnvelope } from "@vishn-ai/core";

const activeOperations = new Map();

/**
 * Executes one registered specialist operation under explicit constraints.
 * Handlers must be idempotent: a process can stop after an external side
 * effect but before its result is persisted. The same idempotencyKey is
 * supplied on retries so integrations can deduplicate that side effect.
 */
export async function executeSpecialistOperation(options) {
  const key = options?.responsibilityId + ":" + options?.task?.id;
  if (activeOperations.has(key)) return activeOperations.get(key);
  const run = executeOnce(options);
  activeOperations.set(key, run);
  try { return await run; } finally { activeOperations.delete(key); }
}

async function executeOnce({
  store, responsibilityId, task, registry, permissions = [], maxRisk = 0.25,
  timeoutMs = 30_000, now = () => new Date(), decisionValidityProvider
}) {
  if (!store || !responsibilityId || !task?.id || !registry) throw new Error("Store, responsibility, task and worker registry are required.");
  const responsibility = await store.getResponsibility(responsibilityId);
  if (!responsibility) throw Object.assign(new Error("Responsibility not found."), { statusCode: 404 });
  const prior = (responsibility.operations ?? []).find(item => item.taskId === task.id && item.state === "succeeded");
  if (prior) return { operation: prior, replayed: true };

  const actionType = typeof task.actionType === "string" && task.actionType.trim()
    ? task.actionType.trim()
    : task.external === true ? "external_connector_write" : "internal_task";
  const constitutional = evaluateConstitutionalAction(
    { type: actionType },
    { knownActionType: actionType === "internal_task" || actionType === "external_connector_write" }
  );
  if (constitutional.decision !== "continue") {
    throw Object.assign(new Error(constitutional.reason), { statusCode: 403, constitutionalRule: constitutional.rule });
  }

  const worker = registry[task.workerId];
  if (!worker || typeof worker.run !== "function" || typeof worker.verify !== "function") throw new Error("A registered worker with run and verify functions is required.");
  const grants = new Set([...(responsibility.permissions ?? []), ...permissions]);
  const missing = (task.requiredPermissions ?? []).filter(permission => !grants.has(permission));
  if (missing.length) throw Object.assign(new Error("Missing permissions: " + missing.join(", ")), { statusCode: 403 });
  if ((task.risk ?? 0) > maxRisk) throw Object.assign(new Error("Task exceeds the configured risk ceiling."), { statusCode: 403 });
  if (task.external === true) {
    const approval = responsibility.approval;
    if (!approval || approval.decision !== "approved_for_external_delivery" || approval.taskId !== task.id) {
      throw Object.assign(new Error("Task-specific approval is required for external actions."), { statusCode: 403 });
    }
  }
  const dependencies = new Set((responsibility.operations ?? []).filter(item => item.state === "succeeded").map(item => item.taskId));
  const unmet = (task.dependsOn ?? []).filter(id => !dependencies.has(id));
  if (unmet.length) throw Object.assign(new Error("Unmet dependencies: " + unmet.join(", ")), { statusCode: 409 });

  const requiresDecisionValidity = task.requireDecisionValidity === true;
  let decisionValidityChecks = 0;
  let guardedEffects = 0;
  const revalidateDecision = async () => {
    if (!task.decisionValidityEnvelope) throw Object.assign(new Error("A decision-validity envelope is required for this task."), { statusCode: 409, validityReasons: ["decision_envelope_missing"] });
    if (typeof decisionValidityProvider !== "function") throw Object.assign(new Error("A live decision-validity provider is required; current state is unknown."), { statusCode: 503, validityReasons: ["decision_state_provider_unavailable"] });
    const current = await decisionValidityProvider({ responsibility, task, envelope: task.decisionValidityEnvelope });
    const validity = validateDecisionValidityEnvelope(task.decisionValidityEnvelope, current);
    decisionValidityChecks += 1;
    if (!validity.valid) throw Object.assign(new Error("Decision validity failed: " + validity.reasons.join(", ")), { statusCode: 409, validityReasons: validity.reasons });
    return validity;
  };
  if (requiresDecisionValidity) await revalidateDecision();
  const executeGuardedEffect = requiresDecisionValidity ? async effect => {
    if (typeof effect !== "function") throw new Error("A guarded effect must be a function.");
    const validity = await revalidateDecision();
    const result = await effect({ validity, taskId: task.id });
    guardedEffects += 1;
    return result;
  } : undefined;

  const idempotencyKey = createHash("sha256").update(responsibilityId + ":" + task.id).digest("hex");
  const startedAt = now().toISOString();
  const operation = { id: randomUUID(), taskId: task.id, workerId: task.workerId, idempotencyKey, state: "running", startedAt, finishedAt: null, attempts: 1 };
  await store.updateResponsibility({
    ...responsibility, status: "active",
    operations: [...(responsibility.operations ?? []), operation],
    operationIds: [...(responsibility.operationIds ?? []), operation.id],
    events: [...(responsibility.events ?? []), { id: randomUUID(), type: "specialist_operation_started", at: startedAt, evidenceIds: [], details: { taskId: task.id, workerId: task.workerId } }],
    updatedAt: startedAt, version: (responsibility.version ?? 0) + 1
  });

  let timer;
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => worker.run({ responsibility, task, idempotencyKey, executeGuardedEffect })),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Specialist operation timed out.")), timeoutMs);
        timer.unref?.();
      })
    ]);
    clearTimeout(timer);
    if (requiresDecisionValidity && task.external === true && guardedEffects === 0) throw new Error("External worker returned without using the decision-validity guarded effect.");
    const verification = await worker.verify({ responsibility, task, result });
    if (!verification || verification.passed !== true || !Array.isArray(verification.evidence) || verification.evidence.length === 0) throw new Error("Worker output did not pass evidence-backed verification.");
    const latest = await store.getResponsibility(responsibilityId);
    const finishedAt = now().toISOString();
    const completed = { ...operation, state: "succeeded", finishedAt, result: result ?? null, verification: { passed: true, checks: verification.checks ?? [], evidence: verification.evidence } };
    await store.updateResponsibility({
      ...latest,
      operations: (latest.operations ?? []).map(item => item.id === operation.id ? completed : item),
      evidenceIds: [...new Set([...(latest.evidenceIds ?? []), ...verification.evidence.map(item => item.id).filter(Boolean)])],
      events: [...(latest.events ?? []), { id: randomUUID(), type: "specialist_operation_verified", at: finishedAt, evidenceIds: verification.evidence.map(item => item.id).filter(Boolean), details: { taskId: task.id, workerId: task.workerId, checkCount: (verification.checks ?? []).length, decisionValidityChecks, guardedEffects } }],
      updatedAt: finishedAt, version: (latest.version ?? 0) + 1
    });
    return { operation: completed, replayed: false };
  } catch (error) {
    clearTimeout(timer);
    const latest = await store.getResponsibility(responsibilityId);
    const finishedAt = now().toISOString();
    const failed = { ...operation, state: "failed", finishedAt, error: String(error.message || "Worker failed").slice(0, 1000) };
    await store.updateResponsibility({
      ...latest, status: "blocked",
      operations: (latest.operations ?? []).map(item => item.id === operation.id ? failed : item),
      currentState: { ...latest.currentState, blocker: failed.error },
      events: [...(latest.events ?? []), { id: randomUUID(), type: "specialist_operation_failed", at: finishedAt, evidenceIds: [], details: { taskId: task.id, workerId: task.workerId, error: failed.error } }],
      updatedAt: finishedAt, version: (latest.version ?? 0) + 1
    });
    return { operation: failed, replayed: false };
  }
}
