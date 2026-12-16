/** shadcn/ui-style primitives (hand-rolled: Button, Badge, Switch, Dialog, Dropdown). */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../lib/utils';
import { X } from 'lucide-react';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-nexus-accent disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-nexus-accent text-[#0b0d12] hover:bg-nexus-accent/90',
        secondary: 'bg-nexus-card text-nexus-text border border-nexus-border hover:bg-nexus-border/40',
        ghost: 'text-nexus-muted hover:text-nexus-text hover:bg-nexus-card',
        danger: 'bg-nexus-err/15 text-nexus-err hover:bg-nexus-err/25 border border-nexus-err/30',
        success: 'bg-nexus-ok/15 text-nexus-ok hover:bg-nexus-ok/25 border border-nexus-ok/30',
      },
      size: {
        default: 'h-9 px-4',
        sm: 'h-8 px-3 text-[13px]',
        lg: 'h-10 px-6',
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, ...props }, ref) => (
  <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
));
Button.displayName = 'Button';

export function Badge({
  children,
  className,
  tone = 'neutral',
}: {
  children: ReactNode;
  className?: string;
  tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'err';
}) {
  const tones = {
    neutral: 'bg-nexus-card border-nexus-border text-nexus-muted',
    accent: 'bg-nexus-accent/10 border-nexus-accent/30 text-nexus-accent',
    ok: 'bg-nexus-ok/10 border-nexus-ok/30 text-nexus-ok',
    warn: 'bg-nexus-warn/10 border-nexus-warn/30 text-nexus-warn',
    err: 'bg-nexus-err/10 border-nexus-err/30 text-nexus-err',
  };
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium', tones[tone], className)}>
      {children}
    </span>
  );
}

export function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-nexus-accent',
        checked ? 'bg-nexus-accent' : 'bg-nexus-border',
        disabled && 'opacity-50',
      )}
    >
      <span
        className={cn(
          'inline-block h-4 w-4 transform rounded-full bg-white transition-transform',
          checked ? 'translate-x-4.5 ml-[18px]' : 'translate-x-0.5',
        )}
      />
    </button>
  );
}

export function Dialog({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div
        className={cn(
          'relative w-full rounded-xl border border-nexus-border bg-nexus-panel p-5 shadow-2xl animate-slide-up',
          wide ? 'max-w-3xl' : 'max-w-md',
        )}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button onClick={onClose} className="text-nexus-muted hover:text-nexus-text" aria-label="Close">
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg className={cn('animate-spin text-nexus-accent', className)} width={size} height={size} viewBox="0 0 24 24" fill="none">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  );
}
