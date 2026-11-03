import React from 'react';
import { SlidersHorizontal, Check } from 'lucide-react';
import type { OptimizationPolicyVersion } from '@infloura/schemas';
import { Badge } from '../common/Badge.js';
import { CodeBlock } from '../common/CodeBlock.js';

interface PolicyRegistryViewProps {
  policies: OptimizationPolicyVersion[];
}

export const PolicyRegistryView: React.FC<PolicyRegistryViewProps> = ({ policies }) => {
  if (policies.length === 0) {
    return (
      <div className="text-center py-8 border border-dashed border-slate-800 rounded-xl bg-slate-950/40 text-slate-400 font-mono text-xs">
        No active optimization policy versions found.
      </div>
    );
  }

  return (
    <div className="space-y-4 font-mono text-xs">
      {policies.map((pol) => (
        <div
          key={pol.id}
          className="p-4 bg-slate-900 border border-slate-800 rounded-xl space-y-3"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-cyan-400" />
              <span className="font-bold text-slate-100">
                {pol.targetType} (v{pol.versionNumber})
              </span>
              <span className="text-slate-500">#{pol.id.slice(0, 10)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Badge variant="emerald" size="sm">
                <Check className="w-3 h-3" />
                <span>{pol.status}</span>
              </Badge>
              {pol.activatedBy && (
                <span className="text-slate-400 text-[11px]">Activated by: {pol.activatedBy}</span>
              )}
            </div>
          </div>

          <CodeBlock
            data={pol.configuration}
            title={`Active Configuration (Hash: ${pol.configurationHash.slice(0, 12)})`}
            defaultExpanded={true}
          />
        </div>
      ))}
    </div>
  );
};
