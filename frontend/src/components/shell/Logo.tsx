import { cn } from "@/lib/format";

/** Engageo mark: blue rounded square with the white "A" delta.
 *  To use the official artwork instead, drop it at /public/engageo-logo.svg and set
 *  NEXT_PUBLIC_LOGO_URL=/engageo-logo.svg. */
export function LogoMark({ className }: { className?: string }) {
  const custom = process.env.NEXT_PUBLIC_LOGO_URL;
  if (custom) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={custom} alt="Engageo" className={cn("size-8 rounded-[9px]", className)} />;
  }
  return (
    <svg viewBox="0 0 32 32" className={cn("size-8", className)} aria-label="Engageo" role="img">
      <rect width="32" height="32" rx="8" fill="#3B4BDF" />
      <path d="M16 6.2 26.4 25.4H5.6L16 6.2Z" fill="#fff" />
      <path d="M16 13.3 20.6 21.9H11.4L16 13.3Z" fill="#3B4BDF" />
      <path d="M4.6 19.2h13.8v2.7H4.6z" fill="#fff" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  const name = process.env.NEXT_PUBLIC_APP_NAME || "Engageo";
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <LogoMark />
      <span className="text-[19px] font-bold tracking-[-0.02em] text-white">{name}</span>
    </div>
  );
}
