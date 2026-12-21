export function ShitateyaMark({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      className={className}
      role="img"
      aria-label="Shitateya"
    >
      <defs>
        <clipPath id="st-thread-over">
          <rect x="356" y="100" width="134" height="110" />
        </clipPath>
        <path
          id="st-thread-curve"
          d="M 378 134 C 446 168, 458 274, 398 346 C 350 404, 266 412, 212 372"
        />
      </defs>
      <rect
        x="24"
        y="24"
        width="464"
        height="464"
        rx="108"
        fill="#1e2024"
        stroke="#343841"
        strokeWidth="12"
      />
      <rect
        x="92"
        y="176"
        width="224"
        height="224"
        rx="22"
        fill="#2c313d"
        stroke="#555f73"
        strokeWidth="12"
      />
      <use
        href="#st-thread-curve"
        fill="none"
        stroke="#4b8df8"
        strokeWidth="24"
        strokeLinecap="round"
      />
      <rect x="176" y="112" width="220" height="220" fill="#1a1d24" fillOpacity="0.9" />
      <path
        d="M 142 112 H 396 V 366 M 176 78 V 332 H 430"
        fill="none"
        stroke="#e1e5ed"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="miter"
      />
      <path
        d="M 409 103 C 421 115, 417 134, 400 151 L 360 190 L 122 390 L 322 152 L 361 112 C 378 95, 397 91, 409 103 Z"
        fill="#141518"
        stroke="#141518"
        strokeWidth="18"
        strokeLinejoin="round"
      />
      <path
        d="M 406 106 C 416 116, 412 133, 397 148 L 356 186 L 124 388 L 326 156 L 364 115 C 379 100, 396 96, 406 106 Z"
        fill="#e4e8f0"
      />
      <ellipse cx="379" cy="133" rx="20" ry="7.5" transform="rotate(-45 379 133)" fill="#141518" />
      <use
        href="#st-thread-curve"
        clipPath="url(#st-thread-over)"
        fill="none"
        stroke="#4b8df8"
        strokeWidth="24"
        strokeLinecap="round"
      />
    </svg>
  );
}
