export function BrandMark({ size = 28, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      width={size}
      height={size}
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect width="128" height="128" rx="30" fill="#0B1210" />
      <rect x="34" y="20" width="66" height="76" rx="11" fill="#8AD7B2" opacity="0.34" />
      <rect x="28" y="26" width="66" height="76" rx="11" fill="#D5F2E4" />
      <rect x="22" y="32" width="66" height="76" rx="11" fill="#FFFFFF" />
      <path
        d="M33 84V52H46.5C52.6 52 56.5 55.3 56.5 60.8C56.5 64.9 54.2 67.8 50.3 68.9L57.2 84H50.8L44.6 70H38.8V84H33ZM38.8 65.1H45.8C48.8 65.1 50.6 63.5 50.6 60.8C50.6 58.1 48.8 56.8 45.8 56.8H38.8V65.1Z"
        fill="#0B1210"
      />
      <path
        d="M61 84V52H71.2C79.4 52 84.2 57.6 84.2 68C84.2 78.4 79.4 84 71.2 84H61ZM66.8 79.1H71C75.7 79.1 78.3 75.5 78.3 68C78.3 60.5 75.7 56.9 71 56.9H66.8V79.1Z"
        fill="#0B1210"
      />
      <rect x="33" y="92" width="28" height="5" rx="2.5" fill="#18794E" />
    </svg>
  );
}
