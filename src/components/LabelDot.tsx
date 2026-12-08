// A label's colour as a small two-tone disc: a lighter tint of it on the top-left
// half, the colour itself on the bottom-right, split on the diagonal. The same
// everywhere a label shows as a dot. Size and spacing come in className.
export function LabelDot({ color, className = "h-2 w-2" }: { color?: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block shrink-0 rounded-full ring-1 ring-black/20 ${className}`}
      style={{ background: color ? `linear-gradient(135deg, color-mix(in srgb, ${color} 50%, white) 50%, ${color} 50%)` : "transparent" }}
    />
  );
}
