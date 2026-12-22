// Opening a card at the thing you clicked: a task, its messages, its meetings.
// The side panel asks; the card page, once it's there, unfolds the section,
// scrolls to it and flashes it.

export type CardFocus = `task:${string}` | "section:messages" | "section:files";

const EVENT = "mte-card-focus";
let pending: { card: string; target: CardFocus } | null = null;

export function requestCardFocus(card: string, target: CardFocus | undefined) {
  pending = target ? { card, target } : null;
  if (pending) window.dispatchEvent(new Event(EVENT));
}

// For the open card: deals with what's asked of it, now or later. Returns the cleanup.
export function watchCardFocus(card: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = (tries = 0) => {
    clearTimeout(timer);
    if (pending?.card !== card) return;
    const page = document.querySelector<HTMLElement>("[data-card-scroll]");
    const [kind, id] = pending.target.split(":");
    const section = page?.querySelector<HTMLElement>(`[data-section="${kind === "task" ? "tasks" : id}"]`);
    const found = kind === "task" ? section?.querySelector<HTMLElement>(`[data-focus="${window.CSS.escape(pending.target)}"]`) : section;
    if (!page || !found) {
      // Folded: open it. Not there yet: look again shortly.
      section?.querySelector<HTMLButtonElement>('button[aria-expanded="false"][aria-label^="Show"]')?.click();
      if (tries < 30) timer = setTimeout(() => run(tries + 1), 100);
      return;
    }
    pending = null;
    // A task to the middle; a section to the top, clear of the header that stays there.
    const header = page.querySelector<HTMLElement>("header");
    const covered = header && getComputedStyle(header).position === "sticky" ? header.offsetHeight : 0;
    const gap = kind === "task" ? Math.max(0, (page.clientHeight - covered - found.offsetHeight) / 2) : 12;
    page.scrollBy({ top: found.getBoundingClientRect().top - page.getBoundingClientRect().top - covered - gap, behavior: "smooth" });
    found.classList.add("focus-flash");
    setTimeout(() => found.classList.remove("focus-flash"), 2400);
  };
  const onAsk = () => run();
  window.addEventListener(EVENT, onAsk);
  // After the card has laid itself out.
  timer = setTimeout(run, 50);
  return () => {
    clearTimeout(timer);
    window.removeEventListener(EVENT, onAsk);
  };
}
