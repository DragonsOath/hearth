import type { ReactNode } from "react";
import { useWorkspace, type WorkspaceWithPcs } from "../data/api";
import { ErrorState, PageSkeleton } from "./ui";

/** Handles loading and failure once so every page only renders the happy path. */
export function WithWorkspace({ children }: { children: (ws: WorkspaceWithPcs) => ReactNode }) {
  const { data, error, refetch, isFetching } = useWorkspace();
  if (error && !isFetching) {
    return <ErrorState message={error.message} onRetry={() => void refetch()} />;
  }
  if (!data) return <PageSkeleton />;
  return <>{children(data)}</>;
}
