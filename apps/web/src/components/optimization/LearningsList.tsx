import React from 'react';
import { Brain, CheckCircle2 } from 'lucide-react';
import type { MarketingLearningRecord } from '@infloura/schemas';
import { Badge } from '../common/Badge.js';

interface LearningsListProps {
  learnings: MarketingLearningRecord[];
}

export const LearningsList: React.FC<LearningsListProps> = ({ learnings }) => {
  if (learnings.length === 0) {
    return (
      <div className="text-center py-8 border border-dashed border-slate-800 rounded-xl bg-slate-950/40 text-slate-400 font-mono text-xs">
        No evidence-backed marketing learnings recorded yet.
      </div>
    );
  }

  return (
    <div className="space-y-3 font-mono text-xs">
      {learnings.map((l) => (
        <div
          key={l.id}
          className="p-4 bg-slate-900 border border-slate-800 rounded-xl space-y-2 hover:border-slate-700 transition-colors"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Brain className="w-4 h-4 text-cyan-400" />
              <span className="font-bold text-slate-100">{l.learningCategory}</span>
              <span className="text-slate-500">#{l.id.slice(0, 10)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Badge variant="cyan" size="sm">
                Confidence: {l.confidenceLevel}
              </Badge>
              <Badge variant="slate" size="sm">
                Sample: {l.sampleSize}
              </Badge>
            </div>
          </div>

          <div>
            <span className="text-slate-400 font-semibold">Insight: </span>
            <span className="text-slate-200">{l.insightStatement}</span>
          </div>

          <div className="p-2.5 bg-slate-950 border border-slate-800 rounded-lg flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
            <div>
              <span className="text-emerald-400 font-semibold">Recommendation: </span>
              <span className="text-slate-300">{l.recommendationStatement}</span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};
