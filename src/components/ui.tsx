import clsx from 'clsx'
import { X, Loader2 } from 'lucide-react'
import { useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { Member, TaskStatus } from '../lib/types'

export function Button({ variant = 'primary', size = 'md', loading, className, children, disabled, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'soft'; size?: 'sm' | 'md' | 'lg'; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={clsx(
        'inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition active:scale-[.98] disabled:opacity-50 disabled:active:scale-100',
        size === 'sm' && 'min-h-9 px-3 text-sm',
        size === 'md' && 'min-h-11 px-4 text-[15px]',
        size === 'lg' && 'min-h-14 px-5 text-base',
        variant === 'primary' && 'bg-brand-500 text-white shadow-sm hover:bg-brand-600',
        variant === 'secondary' && 'bg-white text-stone-800 ring-1 ring-stone-200 hover:bg-stone-50 dark:bg-stone-800 dark:text-stone-100 dark:ring-stone-700',
        variant === 'ghost' && 'text-stone-700 hover:bg-stone-100 dark:text-stone-200 dark:hover:bg-stone-800',
        variant === 'danger' && 'bg-red-600 text-white hover:bg-red-700',
        variant === 'soft' && 'bg-brand-50 text-brand-700 hover:bg-brand-100 dark:bg-brand-700/20 dark:text-brand-200',
        className,
      )}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  )
}

export function Card({ className, children, onClick }: { className?: string; children: ReactNode; onClick?: () => void }) {
  return <div onClick={onClick} className={clsx('card', onClick && 'cursor-pointer active:scale-[.995] transition', className)}>{children}</div>
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-2 mt-6 flex items-center justify-between px-1">
      <h2 className="text-[13px] font-bold uppercase tracking-wide text-stone-500 dark:text-stone-400">{children}</h2>
      {action}
    </div>
  )
}

export function Sheet({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = '' }
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-stone-900/40 backdrop-blur-[2px]" onClick={onClose} />
      <div className="sheet-in relative flex max-h-[92dvh] w-full max-w-lg flex-col rounded-t-3xl bg-cream shadow-xl sm:rounded-3xl dark:bg-stone-900">
        <div className="flex items-center justify-between px-5 pb-2 pt-4">
          <h3 className="text-lg font-bold">{title}</h3>
          <button onClick={onClose} aria-label="Close" className="rounded-full p-2 hover:bg-stone-200/60 dark:hover:bg-stone-800"><X className="h-5 w-5" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <div className="safe-bottom border-t border-stone-200/70 px-5 py-3 dark:border-stone-800">{footer}</div>}
      </div>
    </div>
  )
}

export function Avatar({ member, size = 32, ring }: { member?: Pick<Member, 'display_name' | 'color'> | null; size?: number; ring?: boolean }) {
  const name = member?.display_name ?? '?'
  const initials = name.replace(/\(.*?\)/g, '').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase() || '?'
  return (
    <span
      title={name}
      className={clsx('inline-flex shrink-0 items-center justify-center rounded-full font-bold text-white', ring && 'ring-2 ring-white dark:ring-stone-900')}
      style={{ width: size, height: size, background: member?.color ?? '#A8A29E', fontSize: size * 0.38 }}
    >{initials}</span>
  )
}

export function Badge({ children, tone = 'stone', className }: { children: ReactNode; tone?: 'stone' | 'green' | 'amber' | 'red' | 'blue' | 'brand' | 'violet'; className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold', {
      stone: 'bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300',
      green: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
      amber: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
      red: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
      blue: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
      brand: 'bg-brand-100 text-brand-700 dark:bg-brand-700/30 dark:text-brand-200',
      violet: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300',
    }[tone], className)}>{children}</span>
  )
}

const STATUS: Record<TaskStatus, [string, 'stone' | 'green' | 'amber' | 'red' | 'blue' | 'brand' | 'violet']> = {
  unassigned: ['Needs someone', 'amber'],
  requested: ['Waiting for answer', 'blue'],
  accepted: ['Accepted', 'green'],
  in_progress: ['In progress', 'violet'],
  completed: ['Done', 'stone'],
  declined: ['Declined — needs someone', 'red'],
  overdue: ['Overdue', 'red'],
  cancelled: ['Cancelled', 'stone'],
}
export function StatusBadge({ status }: { status: TaskStatus }) {
  const [label, tone] = STATUS[status]
  return <Badge tone={tone}>{label}</Badge>
}

export function Chip({ active, onClick, children, color }: { active?: boolean; onClick?: () => void; children: ReactNode; color?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx('inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition',
        active ? 'bg-stone-900 text-white dark:bg-white dark:text-stone-900' : 'bg-white text-stone-700 ring-1 ring-stone-200 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-200 dark:ring-stone-700')}
    >
      {color && <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />}
      {children}
    </button>
  )
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-stone-300 px-6 py-8 text-center dark:border-stone-700">
      {icon && <div className="mb-2 text-stone-400">{icon}</div>}
      <p className="font-semibold">{title}</p>
      {children && <p className="muted mt-1 text-sm">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="mb-3 block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="muted mt-1 block text-xs">{hint}</span>}
    </label>
  )
}

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string }) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center justify-between gap-4 py-2">
      <span>
        <span className="block font-medium">{label}</span>
        {description && <span className="muted block text-sm">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={clsx('relative h-7 w-12 shrink-0 rounded-full transition', checked ? 'bg-brand-500' : 'bg-stone-300 dark:bg-stone-700')}
      >
        <span className={clsx('absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition', checked ? 'left-[22px]' : 'left-0.5')} />
      </button>
    </label>
  )
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <div className="flex rounded-xl bg-stone-200/70 p-1 dark:bg-stone-800">
      {options.map((o) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)}
          className={clsx('min-h-9 flex-1 rounded-lg px-2 text-sm font-semibold transition',
            value === o.value ? 'bg-white shadow-sm dark:bg-stone-700' : 'text-stone-600 dark:text-stone-300')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return <div className="muted flex items-center justify-center gap-2 py-10 text-sm"><Loader2 className="h-5 w-5 animate-spin" />{label}</div>
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-end justify-between gap-3 pb-2 pt-2">
      <div>
        <h1 className="text-[28px] font-extrabold leading-tight tracking-tight">{title}</h1>
        {subtitle && <p className="muted text-sm">{subtitle}</p>}
      </div>
      {action}
    </div>
  )
}
