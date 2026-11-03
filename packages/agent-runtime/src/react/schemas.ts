import { z } from 'zod';

/**
 * Controlled Taxonomy of Decision Types emitted by the Agent Brain
 */
export const AgentDecisionTypeSchema = z.enum([
  'FINAL_ANSWER',
  'TOOL_CALL',
  'NEED_MORE_INFORMATION',
]);

export type AgentDecisionType = z.infer<typeof AgentDecisionTypeSchema>;

/**
 * Structured Evidence Provenance Reference
 * Enforces citation integrity for research-derived claims.
 */
export const EvidenceProvenanceReferenceSchema = z.object({
  evidenceId: z.string().min(1, 'evidenceId is required'),
  sourceUrl: z.string().url().optional(),
  sourceDomain: z.string().optional(),
  retrievedAt: z.string().optional(),
  snippet: z.string().optional(),
});

export type EvidenceProvenanceReference = z.infer<typeof EvidenceProvenanceReferenceSchema>;

/**
 * Structured Tool Call Request from Model
 */
export const ModelToolCallRequestSchema = z.object({
  toolName: z.string().min(1, 'toolName must be non-empty'),
  arguments: z.record(z.unknown()),
  rationale: z.string().min(1, 'Tool selection rationale is required'),
});

export type ModelToolCallRequest = z.infer<typeof ModelToolCallRequestSchema>;

/**
 * Structured Final Decision payload emitted by the ReAct loop
 */
export const AgentFinalDecisionSchema = z.object({
  decisionType: z.literal('FINAL_ANSWER'),
  reasoning: z.string().min(1, 'Reasoning explanation is required'),
  summary: z.string().min(1, 'Summary of findings/actions is required'),
  content: z.unknown(),
  evidenceReferences: z.array(EvidenceProvenanceReferenceSchema).default([]),
  confidenceScore: z.number().min(0).max(1).default(1.0),
});

export type AgentFinalDecision = z.infer<typeof AgentFinalDecisionSchema>;

/**
 * Top-Level Discriminated Agent Response Schema
 */
export const AgentStructuredResponseSchema = z.discriminatedUnion('decisionType', [
  AgentFinalDecisionSchema,
  z.object({
    decisionType: z.literal('TOOL_CALL'),
    reasoning: z.string().min(1),
    toolCalls: z.array(ModelToolCallRequestSchema).min(1),
  }),
  z.object({
    decisionType: z.literal('NEED_MORE_INFORMATION'),
    reasoning: z.string().min(1),
    missingInformation: z.array(z.string()).min(1),
  }),
]);

export type AgentStructuredResponse = z.infer<typeof AgentStructuredResponseSchema>;

/**
 * Agent Execution Stop Reasons
 */
export const AgentStopReasonSchema = z.enum([
  'COMPLETED_FINAL_ANSWER',
  'APPROVAL_REQUIRED_PAUSE',
  'MAX_TURNS_EXCEEDED',
  'EXECUTION_TIMEOUT',
  'CALLER_CANCELLED',
  'NON_RETRYABLE_ERROR',
  'DUPLICATE_TOOL_CALL_DETECTED',
]);

export type AgentStopReason = z.infer<typeof AgentStopReasonSchema>;
