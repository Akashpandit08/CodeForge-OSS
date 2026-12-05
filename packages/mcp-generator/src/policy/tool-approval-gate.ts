import type { ToolCandidateAnalysis } from '@codeforge/intelligence';
import type { ApprovalStatus, BlueprintRiskLevel } from '../types.js';

export interface ApprovalGateInput {
  phase2Candidate?: ToolCandidateAnalysis;
  allowHighRisk: boolean;
}

export interface ApprovalGateDecision {
  approvalStatus: ApprovalStatus;
  riskLevel: BlueprintRiskLevel;
  suitable: boolean;
  reasons: string[];
  warnings: string[];
}

export function evaluateToolApproval(input: ApprovalGateInput): ApprovalGateDecision {
  const { phase2Candidate, allowHighRisk } = input;

  if (!phase2Candidate) {
    return {
      approvalStatus: 'rejected',
      riskLevel: 'unknown',
      suitable: false,
      reasons: ['Missing Phase 2 intelligence assessment; unknown risk cannot be approved'],
      warnings: ['Security metadata unavailable; function rejected conservatively'],
    };
  }

  const riskLevel: BlueprintRiskLevel = phase2Candidate.riskLevel;
  const suitable = phase2Candidate.isSuitable;
  const warnings = [...phase2Candidate.warnings];

  if (riskLevel === 'critical') {
    return {
      approvalStatus: 'rejected',
      riskLevel: 'critical',
      suitable: false,
      reasons: [
        'Critical-risk functions are permanently blocked from MCP tool generation',
        ...phase2Candidate.rejectionReasons,
      ],
      warnings,
    };
  }

  if (!suitable) {
    return {
      approvalStatus: 'rejected',
      riskLevel,
      suitable: false,
      reasons:
        phase2Candidate.rejectionReasons.length > 0
          ? [...phase2Candidate.rejectionReasons]
          : ['Phase 2 intelligence marked candidate as unsuitable'],
      warnings,
    };
  }

  if (riskLevel === 'high') {
    if (!allowHighRisk) {
      return {
        approvalStatus: 'rejected',
        riskLevel: 'high',
        suitable: true,
        reasons: ['High-risk function excluded by default (enable allowHighRisk to opt in)'],
        warnings: [...warnings, 'High-risk function requires explicit allowHighRisk opt-in'],
      };
    }

    return {
      approvalStatus: 'approved_high_risk',
      riskLevel: 'high',
      suitable: true,
      reasons: ['High-risk function explicitly approved via allowHighRisk configuration flag'],
      warnings: [
        ...warnings,
        'HIGH RISK APPROVED: Function performs sensitive or mutating operations',
      ],
    };
  }

  return {
    approvalStatus: 'approved',
    riskLevel,
    suitable: true,
    reasons:
      phase2Candidate.selectionReasons.length > 0
        ? [...phase2Candidate.selectionReasons]
        : ['Passed Phase 2 suitability and risk checks'],
    warnings,
  };
}
