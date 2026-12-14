import * as React from 'react';
import { cn } from '@/lib/utils';

// shadcn input, mapped to the site's theme tokens. 16px text stops iOS zoom on focus.
function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-11 w-full min-w-0 rounded-xl border border-[var(--border-default)] bg-[var(--chat-input-bg)] px-3.5 text-base text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus-visible:outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-[var(--accent-blue)] focus-visible:ring-2 focus-visible:ring-[var(--accent-blue)]/30 aria-invalid:border-red-400 disabled:opacity-50 motion-reduce:transition-none sm:text-sm',
        className,
      )}
      {...props}
    />
  );
}

export { Input };
