'use client';

import { forwardRef, ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'success';
  size?: 'xs' | 'sm' | 'md' | 'lg';
  loading?: boolean;
  fullWidth?: boolean;
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'primary', size = 'md', loading, fullWidth, disabled, children, ...props }, ref) => {
    const base = 'inline-flex items-center justify-center gap-2 font-semibold rounded-xl transition-all duration-200 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed select-none text-center leading-tight';

    const variants = {
      // Lit rather than flat: a jade gradient for direction, a specular top edge, and a coloured
      // glow pooling under it. A grey drop shadow on a dark fill is what made this look inert.
      primary: 'bg-gradient-to-br from-violet-600 via-violet-700 to-violet-900 text-white font-bold focus:ring-violet-400 shadow-[0_10px_26px_-10px_rgba(103,61,230,0.55),inset_0_1px_0_0_rgba(255,255,255,0.22)] hover:shadow-[0_16px_38px_-10px_rgba(103,61,230,0.7),inset_0_1px_0_0_rgba(255,255,255,0.3)] hover:brightness-[1.06] active:brightness-95 disabled:shadow-none disabled:brightness-100',
      secondary: 'bg-violet-50 hover:bg-violet-100 active:bg-violet-100 text-violet-900 ring-1 ring-inset ring-violet-300 focus:ring-sun',
      outline: 'border-2 border-violet text-violet-700 hover:bg-violet hover:text-white hover:shadow-glow active:brightness-95 focus:ring-violet-400',
      ghost: 'text-gray-600 hover:bg-gray-100 active:bg-gray-200 focus:ring-gray-400',
      danger: 'bg-red-600 hover:bg-red-700 active:bg-red-800 text-white focus:ring-red-500 shadow-sm',
      success: 'bg-emerald-600 hover:bg-emerald-700 text-white focus:ring-emerald-500 shadow-sm',
    };

    const sizes = {
      xs: 'min-h-[28px] px-3 py-1 text-xs',
      sm: 'min-h-[36px] px-4 py-1.5 text-sm',
      md: 'min-h-[44px] px-5 py-2 text-sm',
      lg: 'min-h-[48px] px-4 py-2.5 text-[15px] sm:px-6 sm:text-base',
    };

    return (
      <button
        ref={ref}
        disabled={disabled || loading}
        className={cn(base, variants[variant], sizes[size], fullWidth && 'w-full', className)}
        {...props}
      >
        {loading && (
          <svg className="animate-spin h-4 w-4" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
        )}
        {children}
      </button>
    );
  }
);

Button.displayName = 'Button';
export default Button;

export { Button }
