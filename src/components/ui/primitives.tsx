import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { Slot } from '@radix-ui/react-slot';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { AlertTriangle, CheckCircle2, Clock, FileCheck2, X } from 'lucide-react';
import type { SubmissionStatus } from '../../types/reviewDesk';
import { getStatusLabel } from '../../lib/submissionRules';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'mint' | 'amber' | 'ghost';
  size?: 'sm' | 'md' | 'lg' | 'icon';
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'secondary', size = 'md', asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        ref={ref}
        className={cn(
          'inline-flex items-center justify-center gap-2 font-medium whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:pointer-events-none select-none',
          // Reserve black pill exclusively for primary actions
          variant === 'primary' &&
            'rounded-full bg-[#0B1210] text-white hover:bg-[#1E2A26] active:bg-[#000000] shadow-xs',
          variant === 'secondary' &&
            'rounded-full bg-white text-[#0B1210] border border-[#D4DFD9] hover:bg-[#F5FBF8] hover:border-[#B8E3CD]',
          variant === 'mint' &&
            'rounded-full bg-[#E4F5EC] text-[#115E3C] border border-[#B8E3CD] hover:bg-[#D5F0E2]',
          variant === 'amber' &&
            'rounded-full bg-[#FEF6E4] text-[#9A5004] border border-[#EBC574] hover:bg-[#FDECC4]',
          variant === 'ghost' &&
            'rounded-full text-[#3D4C46] hover:text-[#0B1210] hover:bg-[#EEF6F2]',
          size === 'sm' && 'min-h-[36px] px-3.5 py-1.5 text-[13px]',
          size === 'md' && 'min-h-[44px] px-5 py-2.5 text-sm',
          size === 'lg' && 'min-h-[48px] px-6 py-3 text-[15px]',
          size === 'icon' && 'min-h-[44px] min-w-[44px] p-2',
          className
        )}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & { title: string; description?: string }
>(({ className, children, title, description, ...props }, ref) => (
  <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[#0B1210]/35 backdrop-blur-[2px]" />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        'fixed left-1/2 top-1/2 z-50 w-[calc(100%-24px)] max-w-lg max-h-[88vh] overflow-y-auto -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[#DCE6E1] bg-white p-6 shadow-xl',
        className
      )}
      {...props}
    >
      <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#E8EFEA]">
        <div className="min-w-0">
          <DialogPrimitive.Title className="text-lg font-semibold tracking-tight text-[#0B1210]">
            {title}
          </DialogPrimitive.Title>
          {description && (
            <DialogPrimitive.Description className="mt-1 text-sm text-[#4D5D56]">
              {description}
            </DialogPrimitive.Description>
          )}
        </div>
        <DialogPrimitive.Close
          aria-label="Close dialog"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-[#4D5D56] hover:bg-[#F1F7F4] hover:text-[#0B1210] transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </DialogPrimitive.Close>
      </div>
      <div className="mt-4">{children}</div>
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
));
DialogContent.displayName = 'DialogContent';

export const SheetContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & { title: string; description?: string }
>(({ className, children, title, description, ...props }, ref) => (
  <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[#0B1210]/30 backdrop-blur-[2px]" />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        'fixed inset-y-3 right-3 z-50 flex w-[min(340px,calc(100vw-24px))] flex-col rounded-2xl border border-[#DCE6E1] bg-white p-5 shadow-2xl overflow-y-auto',
        className
      )}
      {...props}
    >
      <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-[#E8EFEA]">
        <div>
          <DialogPrimitive.Title className="text-base font-semibold tracking-tight text-[#0B1210]">
            {title}
          </DialogPrimitive.Title>
          {description && (
            <DialogPrimitive.Description className="sr-only">
              {description}
            </DialogPrimitive.Description>
          )}
        </div>
        <DialogPrimitive.Close
          aria-label="Close menu"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-[#4D5D56] hover:bg-[#F1F7F4] hover:text-[#0B1210] transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </DialogPrimitive.Close>
      </div>
      <div className="mt-4 flex-1 flex flex-col gap-4">{children}</div>
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
));
SheetContent.displayName = 'SheetContent';

export const Tabs = TabsPrimitive.Root;
export const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    className={cn(
      'inline-flex flex-wrap items-center gap-1 rounded-xl bg-[#F2F7F4] p-1 border border-[#E3EBE7]',
      className
    )}
    {...props}
  />
));
TabsList.displayName = 'TabsList';

export const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      'inline-flex min-h-[38px] items-center justify-center whitespace-nowrap rounded-lg px-3.5 py-1.5 text-[13px] font-medium text-[#475650] transition-all cursor-pointer data-[state=active]:bg-white data-[state=active]:text-[#0B1210] data-[state=active]:shadow-xs',
      className
    )}
    {...props}
  />
));
TabsTrigger.displayName = 'TabsTrigger';

export const TabsContent = TabsPrimitive.Content;

/**
 * Semantic status indicator with explicit icon + text label (never color-only).
 * Uses warm amber specifically for "Revision requested".
 */
export function StatusText({ status, className }: { status: SubmissionStatus; className?: string }) {
  const label = getStatusLabel(status);
  if (status === 'revision_requested') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1.5 text-[13px] font-medium text-[#9A5004] bg-[#FEF6E4] border border-[#F2D28B] rounded-md px-2 py-0.5 whitespace-nowrap',
          className
        )}
      >
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  if (status === 'reviewed') {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-[13px] font-medium text-[#115E3C] whitespace-nowrap', className)}>
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  if (status === 'submitted') {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-[13px] font-medium text-[#1F2D27] whitespace-nowrap', className)}>
        <FileCheck2 className="w-3.5 h-3.5 shrink-0 text-[#18794E]" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-[13px] font-medium text-[#4D5D56] whitespace-nowrap', className)}>
      <Clock className="w-3.5 h-3.5 shrink-0 text-[#6B7B74]" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
