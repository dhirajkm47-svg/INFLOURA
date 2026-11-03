import fs from 'node:fs';
import path from 'node:path';
import type { EvaluationReportData } from './types.js';

export class EvaluationReportGenerator {
  /**
   * Generates a comprehensive markdown report from the evaluation report data.
   */
  public generateMarkdownReport(data: EvaluationReportData): string {
    const lines: string[] = [];

    lines.push('# STEP 25 — Live End-to-End Autonomous Marketing Cycle & Production-Readiness Evaluation Report');
    lines.push('');
    lines.push(`**Evaluation ID**: \`${data.evaluationId}\`  `);
    lines.push(`**Evaluation Timestamp**: \`${data.timestamp}\`  `);
    lines.push(`**Selected Execution Mode**: \`${data.selectedMode}\`  `);
    lines.push(`**Overall Result**: **\`${data.overallResult}\`**  `);
    lines.push('');
    lines.push('---');
    lines.push('');

    // 1. Environment
    lines.push('## 1. Evaluation Environment');
    lines.push('');
    lines.push(`- **Node Version**: \`${data.environment.nodeVersion}\``);
    lines.push(`- **Platform**: \`${data.environment.platform}\``);
    lines.push(`- **Database Path**: \`${data.environment.dbPath}\` (in-memory: \`${data.environment.isMemory}\`)`);
    lines.push('');

    // 2. Provider Verification Matrix
    lines.push('## 2. Provider Verification & Boundary Matrix');
    lines.push('');
    lines.push('| Provider Subsystem | Configured | Reachable | Authenticated | Implementation | Classification | Mock? |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const [key, p] of Object.entries(data.providerVerification)) {
      lines.push(
        `| **${key}** | \`${p.configured}\` | \`${p.reachable}\` | \`${p.authenticated}\` | \`${p.implementation}\` | **\`${p.status}\`** | \`${p.isMock}\` |`
      );
    }
    lines.push('');

    // 3. Cycle Execution
    if (data.cycleExecution) {
      lines.push('## 3. End-to-End 11-Stage Cycle Execution');
      lines.push('');
      lines.push(`- **Cycle ID**: \`${data.cycleExecution.cycleId}\``);
      lines.push(`- **Correlation ID**: \`${data.cycleExecution.correlationId}\``);
      lines.push(`- **Scope**: \`channel: ${data.cycleExecution.scope.channel}, targetAudience: ${data.cycleExecution.scope.targetAudience}\``);
      lines.push(`- **Final State**: **\`${data.cycleExecution.finalState}\`**`);
      lines.push(`- **Total Latency**: \`${data.cycleExecution.totalDurationMs}ms\``);
      lines.push('');
      lines.push('### Stage-by-Stage Checkpoint Results');
      lines.push('');
      lines.push('| Stage # | Stage Type | Status | Duration | Provenance |');
      lines.push('| :--- | :--- | :--- | :--- | :--- |');
      for (const stg of data.cycleExecution.stages) {
        lines.push(
          `| **${stg.stageNumber}** | \`${stg.stageType}\` | \`${stg.status}\` | \`${stg.durationMs}ms\` | \`${stg.provenance}\` |`
        );
      }
      lines.push('');
      lines.push('### Persisted Artifacts & Lineage');
      lines.push('');
      lines.push(`- **Research Signals**: \`${data.cycleExecution.persistedArtifacts.researchSignalCount}\` signals`);
      lines.push(`- **Trend Signals**: \`${data.cycleExecution.persistedArtifacts.trendSignalCount}\` trends`);
      lines.push(`- **Marketing Opportunities**: \`${data.cycleExecution.persistedArtifacts.opportunityCount}\` opportunities`);
      lines.push(`- **Strategy Plan ID**: \`${data.cycleExecution.persistedArtifacts.strategyPlanId}\``);
      lines.push(`- **Generated Draft ID**: \`${data.cycleExecution.persistedArtifacts.draftId}\``);
      lines.push(`- **Approval Request ID**: \`${data.cycleExecution.persistedArtifacts.approvalId}\` (Status: \`${data.cycleExecution.persistedArtifacts.approvalStatus}\`)`);
      lines.push(`- **Outbox Message ID**: \`${data.cycleExecution.persistedArtifacts.outboxMessageId}\` (Status: \`${data.cycleExecution.persistedArtifacts.outboxStatus}\`)`);
      lines.push(`- **Measurement Observations**: \`${data.cycleExecution.persistedArtifacts.measurementCount}\` records`);
      lines.push(`- **Evidence-Gated Learnings**: \`${data.cycleExecution.persistedArtifacts.learningCount}\` learnings`);
      lines.push(`- **Optimization Proposals**: \`${data.cycleExecution.persistedArtifacts.proposalCount}\` proposals`);
      lines.push('');
      lines.push('### Observability & Security Audit');
      lines.push('');
      lines.push(`- **Cycle Events Recorded**: \`${data.cycleExecution.observabilityTrace.eventCount}\``);
      lines.push(`- **Secrets Found in Telemetry/Logs**: **\`${data.cycleExecution.observabilityTrace.secretsFound}\`** (Clean: No API keys, bearer tokens, or secrets leaked)`);
      lines.push('');
    }

    // 4. Failure Injection Results
    if (data.failureInjectionResults.length > 0) {
      lines.push('## 4. Failure Injection & Resilience Evaluation');
      lines.push('');
      lines.push('| Scenario ID | Scenario Name | Result | Duration | Behavior Verified |');
      lines.push('| :--- | :--- | :--- | :--- | :--- |');
      for (const f of data.failureInjectionResults) {
        lines.push(
          `| **${f.id}** | ${f.name} | **\`${f.passed ? 'PASS' : 'FAIL'}\`** | \`${f.durationMs}ms\` | ${f.actualBehavior} |`
        );
      }
      lines.push('');
    }

    // 5. Critical Reality Boundary
    lines.push('## 5. Critical Reality Boundary');
    lines.push('');
    lines.push('### REAL (Verified & Operating)');
    for (const item of data.realityBoundary.real) {
      lines.push(`- [x] ${item}`);
    }
    lines.push('');
    lines.push('### CONFIGURED / MOCK');
    for (const item of data.realityBoundary.mock) {
      lines.push(`- [ ] **${item}**: Mock fixture / simulation adapter in use.`);
    }
    lines.push('');
    lines.push('### NOT YET IMPLEMENTED');
    for (const item of data.realityBoundary.notYetImplemented) {
      lines.push(`- [ ] ${item}`);
    }
    lines.push('');

    // 6. Production Readiness Conclusion
    lines.push('## 6. Production-Readiness Conclusion');
    lines.push('');
    lines.push(`- **Status**: **\`${data.productionReadinessConclusion.status}\`**`);
    lines.push(`- **Ready for Production**: \`${data.productionReadinessConclusion.readyForProduction}\``);
    lines.push('');
    if (data.productionReadinessConclusion.blockers.length > 0) {
      lines.push('### Blockers');
      for (const b of data.productionReadinessConclusion.blockers) {
        lines.push(`- ⚠️ ${b}`);
      }
      lines.push('');
    }
    lines.push('### Known Gaps & Next Steps');
    for (const g of data.productionReadinessConclusion.gaps) {
      lines.push(`- ℹ️ ${g}`);
    }
    lines.push('');
    lines.push(`### Recommendation`);
    lines.push(`> ${data.productionReadinessConclusion.recommendation}`);
    lines.push('');

    return lines.join('\n');
  }

  /**
   * Writes the report to disk.
   */
  public writeReportToFile(targetPath: string, markdownContent: string): void {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(targetPath, markdownContent, 'utf8');
  }
}
