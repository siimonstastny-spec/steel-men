// STEEL MEN: Crew - tiny DOM helper for the arena's overlay layers (creation time only).

/** Creates <tag class=cls>text</tag> and appends it to parent (when given) */
export function el(tag, cls, parent, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}
