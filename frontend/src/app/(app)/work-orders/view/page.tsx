"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { recordIdParam } from "@/lib/routes";
import { ErrorState, Skeleton } from "@/components/ui";
import { DocWorkspace } from "@/components/documents/DocWorkspace";

export default function Page() {
  return (
    <Suspense fallback={<Skeleton className="h-[600px]" />}>
      <FromQuery />
    </Suspense>
  );
}

function FromQuery() {
  // Only a record id (a UUID) ever reaches the API; anything else is "could not load".
  const id = recordIdParam(useSearchParams(), "id");
  if (!id) return <ErrorState error={null} />;
  return <DocWorkspace key={id} id={id} kind="work_order" />;
}
