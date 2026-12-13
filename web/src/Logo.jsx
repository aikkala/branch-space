// The app's small logo: the installed app icon's three lines (blue main line, green branch, yellow branch off it,
// each ending in a dot) without the stars, glow or dark square, so it stays clear at text size. Decorative only.
export function Logo() {
  return (
    <svg className="logo" viewBox="50 110 430 290" aria-hidden="true" focusable="false">
      <g fill="none" strokeLinecap="round" strokeWidth="38">
        <path className="logo-main" d="M 70 360 H 442" />
        <path className="logo-mid" d="M 140 360 C 200 360 200 255 260 255 H 442" />
        <path className="logo-top" d="M 280 255 C 330 255 330 150 380 150 H 442" />
      </g>
      <circle className="logo-dot-main" cx="442" cy="360" r="34" />
      <circle className="logo-dot-mid" cx="442" cy="255" r="34" />
      <circle className="logo-dot-top" cx="442" cy="150" r="34" />
    </svg>
  );
}
