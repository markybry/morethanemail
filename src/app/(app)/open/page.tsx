import { Logo } from "@/components/Logo";

// Where closing the last tab leaves you: nothing open until you pick something.
export default function NothingOpenPage() {
  return (
    <div className="board-bg flex h-full items-center justify-center p-6">
      <div className="paper animate-rise flex max-w-sm flex-col items-center rounded-3xl border border-line px-10 py-9 text-center">
        <Logo size={56} className="animate-float mb-4" />
        <h1 className="font-display text-2xl font-semibold text-walnut">A clear desk</h1>
        <p className="mt-2 text-bark">Nothing&rsquo;s open. Enjoy the quiet, or pick a label from the sidebar when you&rsquo;re ready.</p>
      </div>
    </div>
  );
}
