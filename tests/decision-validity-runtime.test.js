import test from "node:test";
import assert from "node:assert/strict";
import { createDecisionValidityEnvelope } from "@vishn-ai/core";
import { executeSpecialistOperation } from "../src/core/worker-runtime.js";
function fixture() {
 const now=Date.now();
 const envelope=createDecisionValidityEnvelope({
  operation:{id:"op-1",actionType:"external_connector_write",resourceScope:"tenant:acme:invoice:42",idempotencyKey:"idem-1"},
  evidence:[{id:"invoice-42",version:"v8",observedAt:now-1000,validUntil:now+60000}],
  authority:{principal:"operator:7",scopes:["finance:write"],epoch:"auth-12",expiresAt:now+120000},
  policyVersion:"policy-9",preconditions:[{key:"invoiceVersion",expected:8},{key:"status",expected:"open"}],
  fencingToken:21,expiresAt:now+30000,verificationPlan:["read back invoice state","verify external receipt"],createdAt:now
 });
 const current={now:now+1000,evidenceVersions:{"invoice-42":"v8"},authority:{principal:"operator:7",scopes:["finance:write"],epoch:"auth-12",expiresAt:now+120000,revoked:false},policyVersion:"policy-9",resourceScope:"tenant:acme:invoice:42",preconditions:{invoiceVersion:8,status:"open"},minimumFencingToken:21,consumedIdempotencyKeys:[]};
 let responsibility={id:"r-validity",status:"active",permissions:[],operations:[],events:[],approval:{decision:"approved_for_external_delivery",taskId:"t-validity"}};
 const store={async getResponsibility(){return structuredClone(responsibility)},async updateResponsibility(next){responsibility=structuredClone(next)}};
 const task={id:"t-validity",workerId:"worker",external:true,requireDecisionValidity:true,risk:0.1,actionType:"external_connector_write",decisionValidityEnvelope:envelope};
 return {current,store,task,getResponsibility:()=>responsibility};
}
test("a required decision is revalidated immediately before the external effect",async()=>{
 const f=fixture();let providerCalls=0,effectRan=false;
 const result=await executeSpecialistOperation({store:f.store,responsibilityId:f.getResponsibility().id,task:f.task,
  registry:{worker:{async run({executeGuardedEffect}){return executeGuardedEffect(async({validity})=>{effectRan=true;assert.equal(validity.valid,true);return {accepted:true}})},async verify(){return {passed:true,checks:["receipt"],evidence:[{id:"receipt-1"}]}}}},
  decisionValidityProvider:async()=>{providerCalls++;return f.current}
 });
 assert.equal(effectRan,true);assert.equal(providerCalls,2);assert.equal(result.operation.state,"succeeded");assert.equal(result.operation.verification.passed,true);
});
test("changed evidence blocks the external effect",async()=>{
 const f=fixture();let effectRan=false;
 await assert.rejects(()=>executeSpecialistOperation({store:f.store,responsibilityId:f.getResponsibility().id,task:f.task,
  registry:{worker:{async run({executeGuardedEffect}){return executeGuardedEffect(async()=>{effectRan=true})},async verify(){return {passed:true,evidence:[{id:"receipt-2"}]}}}},
  decisionValidityProvider:async()=>({...f.current,evidenceVersions:{"invoice-42":"v9"}})
 }),error=>error.statusCode===409&&error.validityReasons.includes("evidence_version_changed:invoice-42"));
 assert.equal(effectRan,false);assert.equal(f.getResponsibility().operations.length,0);
});
test("missing live state provider fails closed before an external operation is recorded",async()=>{
 const f=fixture();
 await assert.rejects(()=>executeSpecialistOperation({store:f.store,responsibilityId:f.getResponsibility().id,task:f.task,
  registry:{worker:{async run(){throw new Error("must not run")},async verify(){return {passed:true,evidence:[{id:"e"}]}}}}
 }),error=>error.statusCode===503&&error.validityReasons.includes("decision_state_provider_unavailable"));
 assert.equal(f.getResponsibility().operations.length,0);
});
