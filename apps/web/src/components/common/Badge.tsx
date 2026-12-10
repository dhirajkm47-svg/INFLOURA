import React from 'react';

export type BadgeVariant =
  | 'cyan'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'violet'
  | 'slate'
  | 'blue';

interface BadgeProps {
  children: React.ReactNode;
  variant?: BadgeVariant;
  size?: 'sm' | 'md';
  pulse?: boolean;
}

const variantStyles: Record<BadgeVariant, string> = {
  cyan: 'bg-cyan-950/80 text-cyan-300 border-cyan-800/80',
  emerald: 'bg-emerald-950/80 text-emerald-300 border-emerald-800/80',
  amber: 'bg-amber-950/80 text-amber-300 border-amber-800/80',
  rose: 'bg-rose-950/80 text-rose-300 border-rose-800/80',
  violet: 'bg-violet-950/80 text-violet-300 border-violet-800/80',
  slate: 'bg-slate-900 text-slate-400 border-slate-700',
  blue: 'bg-blue-950/80 text-blue-300 border-blue-800/80',
};

export function getStatusBadgeVariant(status: string): BadgeVariant {
  switch (status.toUpperCase()) {
    case 'RUNNING':
    case 'IN_PROGRESS':
    case 'READY':
    case 'ACTIVE':
    case 'OK':
    case 'HEALTHY':
      return 'emerald';
    case 'WAITING':
    case 'WAITING_FOR_APPROVAL':
    case 'WAITING_FOR_DEPENDENCY':
    case 'PENDING':
    case 'PENDING_APPROVAL':
    case 'NEEDS_REVIEW':
      return 'amber';
    case 'COMPLETED':
    case 'APPROVED':
    case 'ACTIVATED':
      return 'cyan';
    case 'FAILED':
    case 'REJECTED':
    case 'UNAVAILABLE':
    case 'ERROR':
      return 'rose';
    case 'PAUSED':
    case 'DEGRADED':
      return 'amber';
    case 'SKIPPED':
    case 'CANCELLED':
    case 'SUPERSEDED':
    case 'DRAFT':
    default:
      return 'slate';
  }
}

export const Badge: React.FC<BadgeProps> = ({
  children,
  variant = 'slate',
  size = 'md',
  pulse = false,
}) => {
  const sizeClasses = size === 'sm' ? 'px-1.5 py-0.5 text-xs' : 'px-2.5 py-1 text-xs';

  return (
    <span
      className={`inline-flex items-center gap-1.5 font-mono font-medium rounded-md border whitespace-nowrap shrink-0 ${sizeClasses} ${variantStyles[variant]}`}
    >
      {pulse && (
        <span className="relative flex h-2 w-2">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 bg-current"></span>
          <span className="relative inline-flex rounded-full h-2 w-2 bg-current"></span>
        </span>
      )}
      {children}
    </span>
  );
};
