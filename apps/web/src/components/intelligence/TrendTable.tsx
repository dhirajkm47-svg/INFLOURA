import React from 'react';
import { TrendingUp, Sparkles } from 'lucide-react';
import type { TrendRecord } from '@infloura/schemas';
import { Badge } from '../common/Badge.js';

interface TrendTableProps {
  trends: TrendRecord[];
}

export const TrendTable: React.FC<TrendTableProps> = ({ trends }) => {
  if (trends.length === 0) {
    return (
      <div className="text-center py-8 border border-dashed border-slate-800 rounded-xl bg-slate-950/40 text-slate-400 font-mono text-xs">
        No trend signals recorded in the database yet.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto border border-slate-800 rounded-xl bg-slate-900/90 shadow-md">
      <table className="w-full text-left text-xs font-mono">
        <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-semibold uppercase tracking-wider text-[10px]">
          <tr>
            <th className="px-4 py-3">Topic / Summary</th>
            <th className="px-4 py-3">Keywords</th>
            <th className="px-4 py-3">Velocity</th>
            <th className="px-4 py-3">Relevance</th>
            <th className="px-4 py-3">Composite Score</th>
            <th className="px-4 py-3 text-right">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/60 text-slate-300">
          {trends.map((trend) => {
            const score = trend.score as Record<string, number> | undefined;
            const composite = score?.compositeScore ?? 0;

            return (
              <tr key={trend.id} className="hover:bg-slate-800/50">
                <td className="px-4 py-3 max-w-sm">
                  <div className="font-semibold text-slate-100 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-cyan-400 flex-shrink-0" />
                    <span>{trend.topic}</span>
                  </div>
                  <p className="text-slate-400 text-[11px] mt-0.5 truncate">{trend.summary}</p>
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1">
                    {trend.keywords.slice(0, 3).map((kw) => (
                      <span key={kw} className="px-1.5 py-0.5 bg-slate-800 rounded text-[10px] text-slate-300">
                        {kw}
                      </span>
                    ))}
                    {trend.keywords.length > 3 && (
                      <span className="text-[10px] text-slate-500">+{trend.keywords.length - 3}</span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3 text-slate-200">
                  {score?.keywordVelocity !== undefined ? `${(score.keywordVelocity * 100).toFixed(0)}%` : '—'}
                </td>
                <td className="px-4 py-3 text-slate-200">
                  {score?.audienceRelevance !== undefined ? `${(score.audienceRelevance * 100).toFixed(0)}%` : '—'}
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-1.5 font-bold text-cyan-400">
                    <TrendingUp className="w-3.5 h-3.5" />
                    <span>{(composite * 100).toFixed(0)}/100</span>
                  </div>
                </td>
                <td className="px-4 py-3 text-right">
                  <Badge variant="cyan" size="sm">
                    {trend.status}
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
