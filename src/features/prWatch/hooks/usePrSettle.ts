import { useEffect, useRef } from "react";
import { worktreeMergedCheck } from "../../../platform/tauri/worktreeTidy";
import { listSessionsByProject, peekSession } from "../../sessions/data/sessionStore";
import { runsInAnotherWindow } from "../../sessions/owner/chatOwnershipTauri";
import { prWatchTake } from "../data/prWatchApi";
import { settleMergedPr, type SettleDeps } from "../model/prSettle";
import { folderMergedByPr, readSettleChat } from "../model/prSettleRead";
import { subscribePrSettle } from "../model/prSettleQueue";

type Props = Pick<SettleDeps, "held" | "archive">;

const READ = { peek: peekSession, list: listSessionsByProject };

/**
 * Archives a chat when its pull request is merged. The caller owns what
 * "held" means and the archive itself, so this goes the way Settle all goes.
 */
export function usePrSettle(props: Props): void {
  const latest = useRef(props);
  latest.current = props;
  useEffect(
    () =>
      subscribePrSettle((event) => {
        void settleMergedPr(event, {
          held: (id) => latest.current.held(id),
          read: (id) => readSettleChat(id, READ),
          folderMerged: (chat) => folderMergedByPr(chat, worktreeMergedCheck),
          archive: (id, mode) => latest.current.archive(id, mode),
          elsewhere: runsInAnotherWindow,
          take: prWatchTake,
        }).catch(() => undefined);
      }),
    [],
  );
}
