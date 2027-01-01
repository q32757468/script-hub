import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Input } from "./input";

export type ExpandableSearchProps = {
  id: string;
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder: string;
  openLabel?: string;
  closeLabel?: string;
  className?: string;
};

export function ExpandableSearch({
  id,
  value,
  onChange,
  ariaLabel,
  placeholder,
  openLabel = ariaLabel,
  closeLabel = "收起搜索",
  className,
}: ExpandableSearchProps) {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const collapse = () => {
    setOpen(false);
    onChange("");
  };

  return (
    <div className={cn("task-search", open && "expanded", className)}>
      {open && (
        <Input
          id={id}
          autoFocus
          type="search"
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={value}
          className="h-full flex-1 border-0 bg-transparent px-2 py-1.5 text-[12px] shadow-none focus:border-transparent focus:shadow-none"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              collapse();
              toggleRef.current?.focus();
            }
          }}
        />
      )}
      <Button
        ref={toggleRef}
        type="button"
        size="icon"
        variant="muted-icon"
        className="task-search-toggle"
        aria-label={open ? closeLabel : openLabel}
        title={open ? closeLabel : openLabel}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (open) collapse();
          else setOpen(true);
        }}
      >
        <Icon name={open ? "close" : "search"} size={16} />
      </Button>
    </div>
  );
}
