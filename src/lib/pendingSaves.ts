// Saves still on their way to the server. While there are any, leaving or
// reloading the page asks first: the board shows a move straight away, so
// leaving before it's saved would lose it without a word.
let pending = 0;

const holdPage = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = ""; // older browsers need this to ask
};

export function tracked<T>(save: Promise<T>): Promise<T> {
  if (pending++ === 0) window.addEventListener("beforeunload", holdPage);
  return save.finally(() => {
    if (--pending === 0) window.removeEventListener("beforeunload", holdPage);
  });
}
