import { createContext, useContext, type ReactNode } from "react";
import type { CouncilMessage } from "@dragon-control/core";

/**
 * What the room lets a message do (12-24): reply to it or to one question in it, know which
 * questions the owner has answered, and take him to a message a reply quotes. Given by the room;
 * without it (a message drawn on its own, in a test) those actions are simply not offered.
 */
export interface RoomActions {
  reply: (m: CouncilMessage, quote?: string) => void;
  answered: (id: number, quote: string) => boolean;
  jump: (id: number) => void;
  /** The whole transcript, for a reply's quote to name who it answers. */
  messages: readonly CouncilMessage[];
  /** The message being read aloud by Play round, to mark it. */
  reading?: number | undefined;
}

const Ctx = createContext<RoomActions | null>(null);

export function RoomActionsProvider({
  value,
  children,
}: {
  value: RoomActions;
  children: ReactNode;
}) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useRoomActions = () => useContext(Ctx);

/** Where a message is on the page, for a quote to take him back to it. */
export const messageAnchor = (id: number) => `council-msg-${id}`;
