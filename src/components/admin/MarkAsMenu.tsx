import { CheckCircle2, ChevronDown, Tag } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CS_STATUS_LABELS, CS_STATUSES, type CsStatus } from "@/lib/cs-status";

/**
 * OrderOnline's "Mark As": Pending, Processing, Complete, Cancel, Paid,
 * Unpaid. The server (cs-status.ts, cs-mark.ts) owns every rule; this only
 * offers the choices. Paid/Unpaid appear only where a payment can be marked
 * by hand (COD, manual transfer) or where the method is mixed (bulk).
 */

export const CS_STATUS_STYLES: Record<CsStatus, string> = {
  pending: "border-slate-200 bg-white text-slate-700",
  processing: "border-blue-200 bg-blue-50 text-blue-800",
  complete: "border-emerald-200 bg-emerald-50 text-emerald-800",
  cancelled: "border-rose-200 bg-rose-50 text-rose-800",
};

const items = (current: CsStatus | null, showPayment: boolean, onMark: (mark: string) => void) => (
  <>
    <DropdownMenuLabel className="text-xs font-semibold uppercase tracking-wider text-slate-500">Status CS</DropdownMenuLabel>
    {CS_STATUSES.map((status) => (
      <DropdownMenuItem key={status} onClick={() => onMark(status)} className="justify-between">
        {CS_STATUS_LABELS[status]}
        {current === status && <CheckCircle2 className="size-4 text-emerald-600" aria-hidden="true" />}
      </DropdownMenuItem>
    ))}
    {showPayment && (
      <>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-semibold uppercase tracking-wider text-slate-500">Pembayaran</DropdownMenuLabel>
        <DropdownMenuItem onClick={() => onMark("paid")}>Paid</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onMark("unpaid")}>Unpaid</DropdownMenuItem>
      </>
    )}
  </>
);

/** A standalone "Tandai sebagai" button (order page, bulk bar). */
export function MarkAsMenu({
  current = null,
  showPayment,
  disabled,
  onMark,
  className = "",
}: {
  current?: CsStatus | null;
  showPayment: boolean;
  disabled: boolean;
  onMark: (mark: string) => void;
  className?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} className={className}>
          <Tag aria-hidden="true" /> Tandai sebagai <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {items(current, showPayment, onMark)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The same choices as a submenu inside a row's action menu. */
export function MarkAsSubmenu({
  current,
  showPayment,
  onMark,
}: {
  current: CsStatus;
  showPayment: boolean;
  onMark: (mark: string) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="gap-2 text-xs font-semibold text-slate-800">
        <Tag className="size-4 text-slate-500" aria-hidden="true" /> Tandai sebagai
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-48">{items(current, showPayment, onMark)}</DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The CS status as a small badge. */
export function CsStatusBadge({ status, className = "" }: { status: CsStatus; className?: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-xs font-medium ${CS_STATUS_STYLES[status]} ${className}`}
      title="Status kerja CS"
    >
      CS: {CS_STATUS_LABELS[status]}
    </span>
  );
}
