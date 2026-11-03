import React from 'react';
import { Target, ArrowUpRight } from 'lucide-react';
import type { MarketingOpportunity } from '@infloura/schemas';
import { Badge } from '../common/Badge.js';

interface OpportunityTableProps {
  opportunities: MarketingOpportunity[];
}

export const OpportunityTable: React.FC<OpportunityTableProps> = ({ opportunities }) => {
  if (opportunities.length === 0) {
    return (
      <div className="text-center py-8 border border-dashed border-slate-800 rounded-xl bg-slate-950/40 text-slate-400 font-mono text-xs">
        No marketing opportunities recorded yet.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto border border-slate-800 rounded-xl bg-slate-900/90 shadow-md">
      <table className="w-full text-left text-xs font-mono">
        <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-semibold uppercase tracking-wider text-[10px]">
          <tr>
            <th className="px-4 py-3">Opportunity Title / Angle</th>
            <th className="px-4 py-3">Target Audience</th>
            <th className="px-4 py-3">Content Pillar</th>
            <th className="px-4 py-3">InstaFlow Alignment</th>
            <th className="px-4 py-3">Virality</th>
            <th className="px-4 py-3">Composite Score</th>
            <th className="px-4 py-3 text-right">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/60 text-slate-300">
          {opportunities.map((opp) => {
            const scoring = opp.scoring as Record<string, number> | undefined;
            const composite = scoring?.compositeScore ?? 0;
            const alignment = scoring?.instaFlowAlignment ?? 0;

            return (
              <tr key={opp.id} className="hover:bg-slate-800/50">
                <td className="px-4 py-3 max-w-sm">
                  <div className="font-semibold text-slate-100 flex items-center gap-1.5">
                    <Target className="w-3.5 h-3.5 text-cyan-400 flex-shrink-0" />
                    <span>{opp.title}</span>
                  </div>
                  {opp.angle && <p className="text-slate-400 text-[11px] mt-0.5 truncate">{opp.angle}</p>}
                </td>
                <td className="px-4 py-3 text-slate-200">
                  <span className="px-2 py-0.5 bg-slate-800 rounded text-[11px] font-semibold text-cyan-300">
                    {opp.targetAudience}
                  </span>
                </td>
                <td className="px-4 py-3 text-slate-300">{opp.contentPillar || 'PRODUCT_LED'}</td>
                <td className="px-4 py-3 text-slate-200">
                  <span className="text-emerald-400 font-semibold">{(alignment * 100).toFixed(0)}%</span>
                </td>
                <td className="px-4 py-3 text-slate-200">
                  {scoring?.viralityPotential !== undefined ? `${(scoring.viralityPotential * 100).toFixed(0)}%` : '—'}
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-1 font-bold text-cyan-400">
                    <ArrowUpRight className="w-3.5 h-3.5" />
                    <span>{(composite * 100).toFixed(0)}/100</span>
                  </div>
                </td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="cyan" size="sm">
                    {opp.status}
                  </Badge>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
