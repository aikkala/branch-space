// A few small hand-drawn icons (inline SVG, drawn in the text colour and sized to the text), for buttons that have no
// room for words. Each button using one gives it a `title` and `aria-label` saying what it does.
const PATHS = {
  folder: <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.8h4.5A1.5 1.5 0 0 1 14 6.3v5.2a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />,
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 3.5v-.5A1 1 0 0 0 9.500 2h-6.500A1 1 0 0 0 2 3v6.500a1 1 0 0 0 1 1h.5" />
    </>
  ),
  download: <path d="M8 2.5v7.500M4.800 7.200 8 10.400l3.200-3.200M2.500 13.500h11" />,
};

/** The icon `name` ('folder', 'copy' or 'download'), 1em wide, drawn with the text's colour. */
export function Icon({ name }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.5"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
