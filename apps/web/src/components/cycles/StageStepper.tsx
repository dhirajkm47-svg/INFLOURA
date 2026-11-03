import React from 'react';
import {
  CheckCircle2,
  Clock,
  AlertCircle,
  PauseCircle,
  HelpCircle,
  Search,
  TrendingUp,
  Target,
  FileSpreadsheet,
  FileEdit,
  ShieldCheck,
  UserCheck,
  Send,
  BarChart3,
  Brain,
  SlidersHorizontal,
} from 'lucide-react';
import type { CycleStage, CycleStageType } from '@infloura/schemas';
import { Badge, getStatusBadgeVariant } from '../common/Badge.js';
import { CodeBlock } from '../common/CodeBlock.js';

interface StageStepperProps {
  stages: CycleStage[];
  currentStage?: CycleStageType;
  onRetryStage?: (stageType: CycleStageType) => void;
}

interface StageMetadata {
  type: CycleStageType;
  label: string;
  description: string;
  icon: React.ReactNode;
}

const STAGE_CONFIGS: StageMetadata[] = [
  {
    type: 'RESEARCH',
    label: '1. Web Research',
    description: 'Searches live web for creator pain points & social trends via Tavily / SearXNG / Mock',
    icon: <Search className="w-4 h-4" />,
  },
  {
    type: 'TREND_ANALYSIS',
    label: '2. Trend Intelligence',
    description: 'Calculates keyword velocity, audience relevance, and fresh signals',
    icon: <TrendingUp className="w-4 h-4" />,
  },
  {
    type: 'OPPORTUNITY_ANALYSIS',
    label: '3. Opportunity Engine',
    description: 'Scores market opportunities aligned with verified InstaFlow capabilities',
    icon: <Target className="w-4 h-4" />,
  },
  {
    type: 'CONTENT_STRATEGY',
    label: '4. Content Strategy',
    description: 'Plans target audience, funnel angle, hook pattern, and distribution format',
    icon: <FileSpreadsheet className="w-4 h-4" />,
  },
  {
    type: 'CONTENT_GENERATION',
    label: '5. Content Generation',
    description: 'Generates hooks, captions, body & CTAs via local Ollama LLM / Mock provider',
    icon: <FileEdit className="w-4 h-4" />,
  },
  {
    type: 'VALIDATION',
    label: '6. Claim & Fact Validation',
    description: 'Verifies claims against verified product facts repository & guardrail rules',
    icon: <ShieldCheck className="w-4 h-4" />,
  },
  {
    type: 'HUMAN_APPROVAL',
    label: '7. Human-in-the-Loop Approval',
    description: 'Strict governance checkpoint requiring operator review before publishing',
    icon: <UserCheck className="w-4 h-4" />,
  },
  {
    type: 'EXECUTION',
    label: '8. Execution Gateway',
    description: 'Dispatches approved content to execution outbox with cryptographic payload binding',
    icon: <Send className="w-4 h-4" />,
  },
  {
    type: 'MEASUREMENT',
    label: '9. Telemetry & Measurement',
    description: 'Ingests real growth metrics & attribution from InstaFlow API boundary',
    icon: <BarChart3 className="w-4 h-4" />,
  },
  {
    type: 'LEARNING',
    label: '10. Evidence Learning Engine',
    description: 'Synthesizes evidence-backed marketing learnings & benchmark evaluations',
    icon: <Brain className="w-4 h-4" />,
  },
  {
    type: 'OPTIMIZATION',
    label: '11. Autonomous Optimization',
    description: 'Generates scoring policy proposals and weight adjustments',
    icon: <SlidersHorizontal className="w-4 h-4" />,
  },
];

export const StageStepper: React.FC<StageStepperProps> = ({
  stages,
  currentStage,
  onRetryStage,
}) => {
  const stageMap = new Map<string, CycleStage>();
  stages.forEach((s) => stageMap.set(s.stageType, s));

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'COMPLETED':
        return <CheckCircle2 className="w-4 h-4 text-emerald-400" />;
      case 'RUNNING':
        return <Clock className="w-4 h-4 text-cyan-400 animate-spin" />;
      case 'WAITING':
        return <PauseCircle className="w-4 h-4 text-amber-400" />;
      case 'FAILED':
        return <AlertCircle className="w-4 h-4 text-rose-400" />;
      default:
        return <HelpCircle className="w-4 h-4 text-slate-500" />;
    }
  };

  return (
    <div className="space-y-3">
      {STAGE_CONFIGS.map((config) => {
        const stageRecord = stageMap.get(config.type);
        const status = stageRecord ? stageRecord.status : 'PENDING';
        const isCurrent = currentStage === config.type;
        const hasOutputs = stageRecord?.outputReferences && Object.keys(stageRecord.outputReferences).length > 0;

        return (
          <div
            key={config.type}
            className={`border rounded-xl p-4 transition-all ${
              isCurrent
                ? 'bg-slate-900 border-cyan-500/60 shadow-md shadow-cyan-950/20'
                : status === 'COMPLETED'
                ? 'bg-slate-900/60 border-slate-800'
                : status === 'FAILED'
                ? 'bg-rose-950/20 border-rose-900/60'
                : status === 'WAITING'
                ? 'bg-amber-950/20 border-amber-900/50'
                : 'bg-slate-950/40 border-slate-800/60 opacity-70'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              {/* Left Column: Icon & Name */}
              <div className="flex items-start gap-3">
                <div
                  className={`p-2 rounded-lg border mt-0.5 flex-shrink-0 ${
                    status === 'COMPLETED'
                      ? 'bg-emerald-950 text-emerald-300 border-emerald-800'
                      : isCurrent || status === 'RUNNING'
                      ? 'bg-cyan-950 text-cyan-300 border-cyan-700'
                      : status === 'WAITING'
                      ? 'bg-amber-950 text-amber-300 border-amber-800'
                      : status === 'FAILED'
                      ? 'bg-rose-950 text-rose-300 border-rose-800'
                      : 'bg-slate-900 text-slate-500 border-slate-800'
                  }`}
                >
                  {config.icon}
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-sm font-semibold text-slate-100 font-mono flex items-center gap-1.5">
                      {config.label}
                    </h4>
                    <Badge variant={getStatusBadgeVariant(status)} size="sm">
                      {getStatusIcon(status)}
                      <span>{status}</span>
                    </Badge>
                    {isCurrent && status === 'RUNNING' && (
                      <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 bg-cyan-900/80 text-cyan-300 rounded font-semibold animate-pulse">
                        Active Stage
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-1">{config.description}</p>
                </div>
              </div>

              {/* Right Column: Timings & Retry */}
              <div className="flex sm:flex-col items-end sm:items-end justify-between sm:justify-center text-right text-xs text-slate-400 font-mono gap-1">
                {stageRecord?.startedAt && (
                  <span title={stageRecord.startedAt}>
                    Started: {new Date(stageRecord.startedAt).toLocaleTimeString()}
                  </span>
                )}
                {stageRecord?.completedAt && (
                  <span title={stageRecord.completedAt} className="text-emerald-400">
                    Finished: {new Date(stageRecord.completedAt).toLocaleTimeString()}
                  </span>
                )}
                {stageRecord?.attemptCount !== undefined && stageRecord.attemptCount > 1 && (
                  <span className="text-amber-400">Attempts: {stageRecord.attemptCount}</span>
                )}
                {status === 'FAILED' && onRetryStage && (
                  <button
                    onClick={() => onRetryStage(config.type)}
                    className="mt-1 px-2.5 py-1 bg-rose-900/80 hover:bg-rose-800 text-rose-200 rounded text-xs font-mono font-medium border border-rose-700 transition-colors"
                  >
                    Retry Stage
                  </button>
                )}
              </div>
            </div>

            {/* Error Message Display if Failed */}
            {stageRecord?.errorMessage && (
              <div className="mt-3 p-3 rounded-lg bg-rose-950/60 border border-rose-800/80 text-xs text-rose-200 font-mono space-y-1">
                <div className="font-semibold flex items-center gap-1.5 text-rose-300">
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span>Stage Execution Error ({stageRecord.errorName || 'StageError'})</span>
                </div>
                <div className="text-rose-200/90 whitespace-pre-wrap">{stageRecord.errorMessage}</div>
              </div>
            )}

            {/* Checkpoint Outputs Drawer */}
            {hasOutputs && (
              <div className="mt-3 pt-3 border-t border-slate-800/80">
                <CodeBlock
                  data={stageRecord!.outputReferences}
                  title={`Checkpoint Artifacts (${Object.keys(stageRecord!.outputReferences).length} keys)`}
                  defaultExpanded={false}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
