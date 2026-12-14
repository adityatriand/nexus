import { useState } from "react";
import { Check, ChevronsUpDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type ComboboxOption = { value: string; label: string; hint?: string };

type Props = {
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  placeholder?: string;
  emptyText?: string;
  loading?: boolean;
  onOpen?: () => void;
  allowCustom?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
  // small label rendered before the selected value, e.g. "Model:"
  prefix?: string;
};

// Searchable picker (Popover + Command). allowCustom lets Enter on a typed value that isn't listed use it as-is —
// needed for model ids a provider doesn't list yet (e.g. Z.ai flash models).
export function Combobox({
  value,
  onChange,
  options,
  placeholder = "Select…",
  emptyText = "No results.",
  loading = false,
  onOpen,
  allowCustom = false,
  id,
  className,
  "aria-label": ariaLabel,
  prefix,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const selected = options.find((o) => o.value === value);
  const trimmed = search.trim();
  const canUseTyped = allowCustom && trimmed.length > 0 && !options.some((o) => o.value === trimmed);

  const commit = (next: string) => {
    onChange(next);
    setOpen(false);
    setSearch("");
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setSearch("");
        if (next) onOpen?.();
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          className={cn("w-64 justify-between font-normal", !selected && !value && "text-muted-foreground", className)}
        >
          {prefix && <span className="text-muted-foreground">{prefix}</span>}
          <span className="truncate font-mono text-xs">{selected?.label ?? value ?? placeholder}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0">
        <Command shouldFilter={!loading}>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={placeholder}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canUseTyped) {
                e.preventDefault();
                commit(trimmed);
              }
            }}
          />
          <CommandList>
            {loading ? (
              <div className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading…
              </div>
            ) : (
              <>
                <CommandEmpty>
                  {canUseTyped ? (
                    <button
                      type="button"
                      className="w-full px-2 py-1.5 text-left font-mono text-sm hover:bg-accent"
                      onClick={() => commit(trimmed)}
                    >
                      {`Use "${trimmed}"`}
                    </button>
                  ) : (
                    emptyText
                  )}
                </CommandEmpty>
                <CommandGroup>
                  {options.map((o) => (
                    <CommandItem key={o.value} value={o.value} onSelect={() => commit(o.value)}>
                      <Check className={cn("size-4", o.value === value ? "opacity-100" : "opacity-0")} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-mono text-xs">{o.label}</span>
                        {o.hint && <span className="truncate text-xs text-muted-foreground">{o.hint}</span>}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
