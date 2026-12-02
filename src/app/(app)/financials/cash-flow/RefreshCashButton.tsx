"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { buttonCls } from "@/components/ui";
import { refreshCashPosition } from "./actions";

/** Pulls bank balances and open invoices and bills from QuickBooks now. */
export function RefreshCashButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    setError(null);
    startTransition(async () => {
      const result = await refreshCashPosition();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="flex items-center gap-3">
      {error && (
        <span role="status" className="max-w-md text-sm text-bad-600">
          {error}
        </span>
      )}
      <button
        type="button"
        onClick={refresh}
        disabled={pending}
        className={buttonCls("secondary")}
      >
        <RefreshCw
          size={15}
          strokeWidth={2}
          className={pending ? "animate-spin" : undefined}
        />
        {pending ? "Refreshing…" : "Refresh from QuickBooks"}
      </button>
    </div>
  );
}
