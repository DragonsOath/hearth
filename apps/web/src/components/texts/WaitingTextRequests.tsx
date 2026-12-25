import { useTextRequestsWaiting } from "../../data/textRequests";
import { Skeleton } from "../ui";
import { TextRequestCard } from "./TextRequestCard";

/**
 * The text requests that wait on the owner, as list items for Home's "needs you" list. The
 * workspace only carries how many there are; who asked and what they wrote is read here, from a
 * route only the signed-in owner can open.
 */
export function WaitingTextRequests() {
  const { data, isPending, isError } = useTextRequestsWaiting(true);
  if (isPending)
    return (
      <li aria-busy="true" aria-label="Loading text requests">
        <Skeleton className="h-28" />
      </li>
    );
  if (isError || !data) return null;
  return (
    <>
      {data.map((r) => (
        <TextRequestCard key={r.id} request={r} linked />
      ))}
    </>
  );
}
