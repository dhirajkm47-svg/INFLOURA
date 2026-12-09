import type {
  RevisionBeforeAfterDiffEntry,
  RevisionPatchOperation,
  RevisionProposalStatus,
  ScenePlanV1,
  VideoRevisionProposalEvent,
  VideoRevisionProposalRecord,
} from '@infloura/schemas';

export interface SaveVideoRevisionProposalParams {
  videoProjectId: string;
  workspaceId: string;
  evaluationId: string;
  baseScenePlanId: string;
  baseScenePlanRevision: number;
  baseEdlRevision: number;
  cycleKey: string;
  maxAttemptsPerCycle: number;
  idempotencyKey?: string | undefined;
  requestHash: string;
  status: Extract<RevisionProposalStatus, 'PROPOSED' | 'VALIDATED' | 'VALIDATION_FAILED'>;
  operations: RevisionPatchOperation[];
  beforeAfterDiff: RevisionBeforeAfterDiffEntry[];
  proposedScenePlan: ScenePlanV1;
  candidateEdlJson: Record<string, unknown> | null;
  candidateEdlHash: string | null;
  validationErrors: string[] | null;
  notes?: string | undefined;
  createdBy: string;
}

export interface SaveVideoRevisionProposalResult {
  proposal: VideoRevisionProposalRecord;
  idempotentReplay: boolean;
}

export interface ApproveRevisionProposalResult {
  proposal: VideoRevisionProposalRecord;
  approvedScenePlanRevision: number;
  approvedEdlRevision: number;
  idempotentReplay: boolean;
}

export interface IVideoRevisionProposalRepository {
  saveProposal(params: SaveVideoRevisionProposalParams): Promise<SaveVideoRevisionProposalResult>;
  approveProposal(params: {
    proposalId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    expectedEdlRevision?: number | undefined;
    decisionNotes?: string | undefined;
    idempotencyKey?: string | undefined;
    requestHash?: string | undefined;
    actorSubject: string;
  }): Promise<ApproveRevisionProposalResult>;
  rejectProposal(params: {
    proposalId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    decisionNotes?: string | undefined;
    actorSubject: string;
  }): Promise<VideoRevisionProposalRecord>;
  cancelProposal(params: {
    proposalId: string;
    workspaceId: string;
    expectedVersion?: number | undefined;
    decisionNotes?: string | undefined;
    actorSubject: string;
  }): Promise<VideoRevisionProposalRecord>;
  getByIdInWorkspace(
    proposalId: string,
    workspaceId: string
  ): Promise<VideoRevisionProposalRecord | null>;
  listByProjectInWorkspace(
    videoProjectId: string,
    workspaceId: string
  ): Promise<VideoRevisionProposalRecord[]>;
  listEventsInWorkspace(
    proposalId: string,
    workspaceId: string
  ): Promise<VideoRevisionProposalEvent[]>;
}
