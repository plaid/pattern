import React from 'react';

interface CalloutProps {
  warning?: boolean;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}

export function Callout({
  warning,
  className = '',
  style,
  children,
}: CalloutProps) {
  const base = 'rounded-lg border p-4 text-sm';
  const variant = warning
    ? 'bg-yellow-200 border-yellow-450 text-sky-1000'
    : 'bg-sky-100 border-sky-200 text-sky-1000';

  return (
    <div className={`${base} ${variant} ${className}`} style={style}>
      {children}
    </div>
  );
}
