import clsx from 'clsx'
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'
import { useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { Toaster } from 'sonner'
import type { Member, TaskStatus } from '../lib/types'
import { getTheme, useTheme, type ThemePref } from '../app/theme'
import { usePhotoUrl } from '../lib/photos'
import { tr } from '../lib/i18n'

export function ThemedToaster() {
  const dark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  return <Toaster position="top-center" theme={getTheme() === 'system' ? (dark ? 'dark' : 'light') : getTheme() as 'light' | 'dark'}
    toastOptions={{ className: '!rounded-full !border-0 !bg-accent !text-accent-fg !shadow-lg' }} />
}

export function Button({ variant = 'primary', size = 'md', loading, className, children, disabled, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'soft'; size?: 'sm' | 'md' | 'lg'; loading?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={clsx(
        'inline-flex items-center justify-center gap-2 rounded-[14px] font-semibold transition active:translate-y-[2px] active:scale-[.98] disabled:opacity-40 disabled:active:scale-100',
        size === 'sm' && 'min-h-9 px-4 text-sm',
        size === 'md' && 'min-h-11 px-5 text-[15px]',
        size === 'lg' && 'min-h-14 px-6 text-base',
        variant === 'primary' && 'bg-accent text-accent-fg shadow-[0_3px_0_var(--accent-lip)] active:shadow-[0_1px_0_var(--accent-lip)]',
        (variant === 'secondary' || variant === 'soft') && 'glass text-ink',
        variant === 'ghost' && 'text-ink hover:bg-soft',
        variant === 'danger' && 'glass text-danger',
        className,
      )}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  )
}

export function Card({ className, children, onClick }: { className?: string; children: ReactNode; onClick?: () => void }) {
  return <div onClick={onClick} className={clsx('card', onClick && 'cursor-pointer transition active:scale-[.99]', className)}>{children}</div>
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 mt-8 flex items-center justify-between px-1">
      <h2 className="font-display text-[22px] font-normal">{children}</h2>
      {action && <div className="text-sm font-medium text-muted">{action}</div>}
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
    <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="fade-in absolute inset-0 bg-black/30 backdrop-blur-[3px]" onClick={onClose} />
      <div className="sheet-in relative flex max-h-[92dvh] w-full max-w-md flex-col rounded-t-[28px] bg-surface-solid/95 ring-1 ring-line backdrop-blur-2xl">
        <div className="mx-auto mt-2.5 h-1.5 w-10 rounded-full bg-line-strong" />
        <div className="flex items-center justify-between px-6 pb-2 pt-3">
          <h3 className="font-display text-[24px] font-normal">{title}</h3>
          <button onClick={onClose} className="rounded-full px-3 py-1.5 text-sm font-medium text-muted hover:bg-soft">{tr("Close")}</button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 pb-5">{children}</div>
        {footer && <div className="safe-bottom px-6 pb-4 pt-2">{footer}</div>}
      </div>
    </div>
  )
}

export function Avatar({ member, size = 32, ring, photo }: { member?: (Pick<Member, 'display_name' | 'color'> & { avatar_url?: string | null }) | null; size?: number; ring?: boolean; photo?: string | null }) {
  const name = member?.display_name ?? '?'
  const initials = name.replace(/\(.*?\)/g, '').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase() || '?'
  const path = photo !== undefined ? photo : member?.avatar_url
  const signed = usePhotoUrl('avatars', path && !path.startsWith('http') ? path : null)
  const src = path?.startsWith('http') ? path : signed
  return (
    <span
      title={name}
      className={clsx('relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white', ring && 'ring-2 ring-canvas')}
      style={{ width: size, height: size, background: member?.color ?? '#A1A1AA', fontSize: size * 0.38 }}
    >{initials}{src && <img src={src} alt="" className="absolute inset-0 h-full w-full object-cover" />}</span>
  )
}

type Tone = 'stone' | 'green' | 'amber' | 'red' | 'blue' | 'brand' | 'violet'
const DOT: Record<Tone, string> = { stone: 'bg-muted', green: 'bg-ok', amber: 'bg-warn', red: 'bg-danger', blue: 'bg-sky-500', brand: 'bg-accent', violet: 'bg-violet-500' }

export function Badge({ children, tone = 'stone', className }: { children: ReactNode; tone?: Tone; className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-soft px-2.5 py-1 text-xs font-medium text-ink', className)}>
      {tone !== 'stone' && <span className={clsx('h-1.5 w-1.5 rounded-full', DOT[tone])} />}
      {children}
    </span>
  )
}

export const STATUS: Record<TaskStatus, [string, Tone]> = {
  unassigned: [tr("Open"), 'amber'],
  requested: [tr("Waiting"), 'blue'],
  accepted: [tr("Accepted"), 'green'],
  in_progress: [tr("In progress"), 'violet'],
  completed: [tr("Done"), 'stone'],
  declined: [tr("Declined"), 'red'],
  overdue: [tr("Overdue"), 'red'],
  cancelled: [tr("Cancelled"), 'stone'],
}
export function StatusBadge({ status }: { status: TaskStatus }) {
  const [label, tone] = STATUS[status]
  return <Badge tone={tone}>{label}</Badge>
}
export function StatusDot({ status }: { status: TaskStatus }) {
  const [label, tone] = STATUS[status]
  return <span className="inline-flex items-center gap-1.5"><span className={clsx('h-1.5 w-1.5 rounded-full', DOT[tone])} />{label}</span>
}

export function Chip({ active, onClick, children, color }: { active?: boolean; onClick?: () => void; children: ReactNode; color?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active ?? undefined}
      className={clsx('inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-medium transition',
        active ? 'bg-accent text-accent-fg' : 'glass text-ink')}
    >
      {color && <span className="h-2 w-2 rounded-full" style={{ background: color }} />}
      {children}
    </button>
  )
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      {icon && <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-soft text-muted [&_svg]:h-6 [&_svg]:w-6">{icon}</div>}
      <p className="font-semibold">{title}</p>
      {children && <p className="mt-1 max-w-xs text-sm text-muted">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="mb-4 block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="ml-2 mt-1.5 block text-xs text-muted">{hint}</span>}
    </label>
  )
}

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string }) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center justify-between gap-4 py-2">
      <span>
        <span className="block font-medium">{label}</span>
        {description && <span className="block text-sm text-muted">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={clsx('relative h-[30px] w-[50px] shrink-0 rounded-full transition', checked ? 'bg-accent' : 'bg-line-strong')}
      >
        <span className={clsx('absolute top-[3px] h-6 w-6 rounded-full bg-white shadow transition-all dark:bg-canvas', checked ? 'left-[23px] dark:bg-black' : 'left-[3px] dark:bg-zinc-300')} />
      </button>
    </label>
  )
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <div className="flex rounded-full bg-soft p-1">
      {options.map((o) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)}
          className={clsx('min-h-9 flex-1 whitespace-nowrap rounded-full px-3 text-sm font-medium transition',
            value === o.value ? 'bg-surface-solid text-ink shadow-sm' : 'text-muted')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Tabs<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <div className="flex gap-6 border-b border-line px-1">
      {options.map((o) => (
        <button key={o.value} type="button" onClick={() => onChange(o.value)}
          className={clsx('-mb-px border-b-2 pb-2.5 text-[15px] font-medium transition', value === o.value ? 'border-accent text-ink' : 'border-transparent text-muted')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted"><Loader2 className="h-5 w-5 animate-spin" />{label}</div>
}

export function IconButton({ onClick, label, children, to }: { onClick?: () => void; label: string; children: ReactNode; to?: string }) {
  const cls = 'glass relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink transition active:scale-95 [&_svg]:h-5 [&_svg]:w-5'
  return to ? <Link to={to} aria-label={label} className={cls}>{children}</Link> : <button type="button" aria-label={label} onClick={onClick} className={cls}>{children}</button>
}

export function PageHeader({ title, subtitle, action, back }: { title: string; subtitle?: ReactNode; action?: ReactNode; back?: boolean | string }) {
  const nav = useNavigate()
  return (
    <div className="pb-4 pt-3">
      {back && (
        <div className="mb-4">
          <IconButton label={tr("Back")} onClick={() => (typeof back === 'string' ? nav(back) : nav(-1))}><ChevronLeft /></IconButton>
        </div>
      )}
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-[36px] font-normal leading-tight">{title}</h1>
          {subtitle && <p className="mt-0.5 text-[15px] text-muted">{subtitle}</p>}
        </div>
        {action}
      </div>
    </div>
  )
}

export function List({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx('glass divide-y divide-line overflow-hidden rounded-[22px]', className)}>{children}</div>
}

export function ListRow({ icon, label, sub, to, onClick, right, chevron = true }: { icon?: ReactNode; label: ReactNode; sub?: ReactNode; to?: string; onClick?: () => void; right?: ReactNode; chevron?: boolean }) {
  const inner = (
    <>
      {icon && <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-soft [&_svg]:h-[18px] [&_svg]:w-[18px]">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{label}</span>
        {sub && <span className="block truncate text-sm text-muted">{sub}</span>}
      </span>
      {right}
      {chevron && (to || onClick) && <ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
    </>
  )
  const cls = 'flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition active:bg-soft'
  if (to) return <Link to={to} className={cls}>{inner}</Link>
  if (onClick) return <button type="button" onClick={onClick} className={cls}>{inner}</button>
  return <div className={cls}>{inner}</div>
}

export function IconTile({ icon, label, sub, onClick, active, disabled }: { icon: ReactNode; label: string; sub?: string; onClick?: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className={clsx('flex min-h-[92px] w-full flex-col items-center justify-center gap-1.5 rounded-[22px] px-2 py-3 text-center text-[13px] font-medium transition active:scale-95 disabled:opacity-40',
        active ? 'bg-accent text-accent-fg' : 'glass text-ink')}>
      <span className="text-2xl leading-none [&_svg]:h-6 [&_svg]:w-6">{icon}</span>
      <span className="leading-tight">{label}</span>
      {sub && <span className={clsx('text-[11px] font-normal leading-tight', active ? 'opacity-70' : 'text-muted')}>{sub}</span>}
    </button>
  )
}

export function ThemePicker() {
  const [pref, setPref] = useTheme()
  return <Segmented<ThemePref> value={pref} onChange={setPref} options={[{ value: 'system', label: tr("Auto") }, { value: 'light', label: tr("Light") }, { value: 'dark', label: tr("Dark") }]} />
}
