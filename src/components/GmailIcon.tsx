// Gmail's envelope in its own colours, on everything that takes you to Gmail.
export function GmailIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      // In rem, so it grows with the UI size setting.
      width={`${size / 16}rem`}
      height={`${(size * 0.75) / 16}rem`}
      viewBox="52 42 88 66"
      aria-hidden
      className="mr-1.5 inline-block shrink-0 align-[-0.05em]"
    >
      <path fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6" />
      <path fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15" />
      <path fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2" />
      <path fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92" />
      <path fill="#c5221f" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2" />
    </svg>
  );
}
