import type { ReactNode } from "react";
import { classes } from "./classNames";

export type IconName =
  | "tasks"
  | "links"
  | "external-link"
  | "files"
  | "settings"
  | "edit"
  | "plus"
  | "play"
  | "stop"
  | "refresh"
  | "search"
  | "copy"
  | "trash"
  | "arrow"
  | "terminal"
  | "check"
  | "close"
  | "clock"
  | "chevron-down"
  | "loader"
  | "sort-vertical";

const iconPaths: Record<IconName, ReactNode> = {
  tasks: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <path d="m9 8 4 4-4 4m6 0h2" />
    </>
  ),
  links: (
    <>
      <path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11.4 4.5" />
      <path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07L12.6 19.5" />
    </>
  ),
  "external-link": (
    <>
      <path d="M14 5h5v5" />
      <path d="M10 14 19 5" />
      <path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4" />
    </>
  ),
  files: (
    <>
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z" />
      <path d="M3 10h18" />
    </>
  ),
  settings: (
    <>
      <path d="M9.56 5.65Q10.24 5.43 10.11 4.12Q10.05 2.81 10.61 2.70A9.4 9.4 0 0 1 13.39 2.70Q13.95 2.81 13.89 4.12Q13.76 5.43 14.44 5.65A6.8 6.8 0 0 1 16.28 6.72Q16.81 7.19 17.88 6.42Q18.99 5.71 19.36 6.15A9.4 9.4 0 0 1 20.75 8.55Q20.94 9.10 19.77 9.70Q18.57 10.24 18.72 10.94A6.8 6.8 0 0 1 18.72 13.06Q18.57 13.76 19.77 14.30Q20.94 14.90 20.75 15.45A9.4 9.4 0 0 1 19.36 17.85Q18.99 18.29 17.88 17.58Q16.81 16.81 16.28 17.28A6.8 6.8 0 0 1 14.44 18.35Q13.76 18.57 13.89 19.88Q13.95 21.19 13.39 21.30A9.4 9.4 0 0 1 10.61 21.30Q10.05 21.19 10.11 19.88Q10.24 18.57 9.56 18.35A6.8 6.8 0 0 1 7.72 17.28Q7.19 16.81 6.12 17.58Q5.01 18.29 4.64 17.85A9.4 9.4 0 0 1 3.25 15.45Q3.06 14.90 4.23 14.30Q5.43 13.76 5.28 13.06A6.8 6.8 0 0 1 5.28 10.94Q5.43 10.24 4.23 9.70Q3.06 9.10 3.25 8.55A9.4 9.4 0 0 1 4.64 6.15Q5.01 5.71 6.12 6.42Q7.19 7.19 7.72 6.72A6.8 6.8 0 0 1 9.56 5.65Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  edit: <path d="m16 3 5 5-12 12-6 1 1-6ZM14 5l5 5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  play: <path d="m8 4 12 8-12 8Z" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  refresh: (
    <>
      <path d="M20 10a8 8 0 1 0-1 8M20 4v6h-6" />
    </>
  ),
  search: (
    <>
      <circle cx="10" cy="10" r="6" />
      <path d="m15 15 6 6" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="13" rx="2" />
      <path d="M16 8V3H3v13h5" />
    </>
  ),
  trash: (
    <>
      <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7" />
    </>
  ),
  arrow: <path d="M5 12h14m-6-6 6 6-6 6" />,
  terminal: (
    <>
      <path d="m4 6 6 6-6 6M13 18h7" />
    </>
  ),
  check: <path d="m5 12 4 4L19 6" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  "chevron-down": <path d="m6 9 6 6 6-6" />,
  loader: (
    <>
      <circle cx="12" cy="12" r="9" opacity="0.28" strokeWidth="2" />
      <path d="M21 12a9 9 0 0 0-9-9" strokeWidth="2" />
    </>
  ),
  "sort-vertical": (
    <>
      <path d="M12 4v16" />
      <path d="m8 8 4-4 4 4" />
      <path d="m8 16 4 4 4-4" />
    </>
  ),
};

export function Icon({
  name,
  size = 18,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={classes("shrink-0", className)}
    >
      {iconPaths[name]}
    </svg>
  );
}
