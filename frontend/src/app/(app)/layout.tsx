"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { useSession } from "@/lib/session";
import { AppShell } from "@/components/shell/AppShell";
import { EntryProvider } from "@/components/forms/EntryProvider";
import { AssistantProvider } from "@/components/assistant/AssistantProvider";
import { FloatingAssistant } from "@/components/assistant/FloatingAssistant";
import { LogoMark } from "@/components/shell/Logo";

export default function AppLayout({ children }: { children: ReactNode }) {
  const { ready, token, me, meLoading, orgId } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (!ready) return;
    if (!token) router.replace("/login");
    else if (me && me.memberships.length === 0) router.replace("/setup");
  }, [ready, token, me, router]);

  if (!ready || !token || meLoading || !me || !orgId) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LogoMark className="size-10 animate-pulse" />
      </div>
    );
  }
  return (
    <EntryProvider>
      <AssistantProvider key={orgId}>
        <AppShell>{children}</AppShell>
        <FloatingAssistant />
      </AssistantProvider>
    </EntryProvider>
  );
}
