"use client";

import { Loading } from "./Loading";
import { useRightOpen } from "@/lib/panels";
import { useMedia } from "@/lib/stored";
import { useStoredWidth, widthVar } from "./Resizable";

// While a label's board is on its way: the board's shape, with the loading icon
// where the lanes go and Today (if it's open) loading beside it, so neither
// panel sits blank or shows the last label's cards.
export function BoardLoading() {
  const wide = useMedia("(min-width: 768px)", true);
  const [sideOpen] = useRightOpen();
  const sideWidth = useStoredWidth("mte.w.right", 520, 300, 960);
  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 items-start justify-center">
        <Loading big text="Loading the board" />
      </div>
      {wide && sideOpen && (
        <aside
          aria-label="Today"
          className="paper relative z-10 flex min-h-0 shrink-0 flex-col border-l border-line-strong shadow-(--elev-dock) max-md:hidden md:w-[var(--w)] md:max-w-[50%]"
          style={widthVar(sideWidth.width)}
        >
          <h2 className="px-3 pt-3 pb-2 font-display text-xl leading-tight font-bold text-ink">Today</h2>
          <Loading text="Loading today" />
        </aside>
      )}
    </div>
  );
}
