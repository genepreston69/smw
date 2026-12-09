"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { buttonCls } from "@/components/ui";

/** The Income Statement's Class picker: tick one or more classes (or All
    classes) and Apply to reload the statement for those classes added
    together. Ticks are a draft until Apply; Cancel, Esc or a click outside
    the panel drops them. */
export function ClassMultiSelect({
  selected,
  options,
  baseHref,
  summary,
}: {
  /** The classes in view; empty = All classes. */
  selected: string[];
  /** Every class the panel lists, in display order. */
  options: { value: string; label: string }[];
  /** This page's URL with every filter but the classes. */
  baseHref: string;
  /** Button text for the selection in view. */
  summary: string;
}) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ReadonlySet<string>>(() => new Set(selected));

  // While open: Esc or a click anywhere outside the panel closes it.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      rootRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const toggleOpen = () => {
    // Each opening starts from what is on screen.
    if (!open) setDraft(new Set(selected));
    setOpen(!open);
  };

  const toggle = (value: string) => {
    const next = new Set(draft);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    setDraft(next);
  };

  const apply = () => {
    const [path, query = ""] = baseHref.split("?");
    const params = new URLSearchParams(query);
    // Every class ticked is the same statement as All classes, so it reads
    // as All classes rather than as a long list.
    if (draft.size < options.length) {
      for (const o of options) if (draft.has(o.value)) params.append("class", o.value);
    }
    const q = params.toString();
    setOpen(false);
    router.push(q ? `${path}?${q}` : path);
  };

  const rowCls =
    "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-ink-900 hover:bg-surface";

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggleOpen}
        className="inline-flex min-w-56 max-w-96 items-center justify-between gap-2 rounded-md border border-line bg-white px-3 py-1 text-sm text-ink-900 hover:bg-surface"
      >
        <span className="truncate">{summary}</span>
        <ChevronDown size={14} strokeWidth={2} className="shrink-0 text-ink-400" />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Choose classes"
          className="absolute left-0 z-20 mt-2 w-80 rounded-xl border border-line bg-white shadow-lg"
        >
          <div className="max-h-[60vh] overflow-y-auto p-2">
            <label className={rowCls}>
              <input
                type="checkbox"
                checked={draft.size === 0}
                onChange={() => setDraft(new Set())}
              />
              <span className="font-medium">All classes</span>
            </label>
            <div className="my-1 border-t border-line" />
            {options.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-ink-400">
                No classes have activity in this period.
              </p>
            ) : (
              options.map((o) => (
                <label key={o.value} className={rowCls}>
                  <input
                    type="checkbox"
                    checked={draft.has(o.value)}
                    onChange={() => toggle(o.value)}
                  />
                  <span className="truncate">{o.label}</span>
                </label>
              ))
            )}
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-2">
            <span className="text-xs text-ink-400">
              {draft.size === 0 || draft.size === options.length
                ? "All classes"
                : `${draft.size} of ${options.length} selected`}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className={buttonCls("secondary", "sm")}
              >
                Cancel
              </button>
              <button type="button" onClick={apply} className={buttonCls("primary", "sm")}>
                Apply
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
