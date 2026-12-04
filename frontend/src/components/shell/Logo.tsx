import { cn } from "@/lib/format";

// Traced from the official Engageo artwork (blue square, white "A" built from an E and a slanted bar).
const LOGO_BLUE = "#0241E6";
const MARK_A =
  "M967 363 1221 860 992 861 974 826 898 971H987L1064 1163H796L738 1270H1122L1222 1468H411Z";
const MARK_BAR = "M1055 978H1275L1523 1469H1302Z";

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
    <svg viewBox="172 121 1590 1590" className={cn("size-8", className)} aria-label="Engageo" role="img">
      <rect x="172" y="121" width="1590" height="1590" rx="400" fill={LOGO_BLUE} />
      <path d={MARK_A} fill="#fff" />
      <path d={MARK_BAR} fill="#fff" />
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
