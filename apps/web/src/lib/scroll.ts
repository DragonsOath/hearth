/**
 * Brings an element into view moving only up and down. `scrollIntoView` also moves every
 * scrolling ancestor sideways when the element's edge is past it, and the app's frame is clipped
 * rather than scrollable, so a link to a section could leave the whole page shifted to one side.
 */
export function scrollVertically(el: HTMLElement, where: "start" | "center" = "start") {
  let scroller: HTMLElement | null = el.parentElement;
  while (scroller) {
    const overflow = getComputedStyle(scroller).overflowY;
    if (
      (overflow === "auto" || overflow === "scroll") &&
      scroller.scrollHeight > scroller.clientHeight
    )
      break;
    scroller = scroller.parentElement;
  }
  const r = el.getBoundingClientRect();
  // The element's own scroll margin (Section leaves room for the bar above it).
  const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
  const room = scroller ? scroller.clientHeight : window.innerHeight;
  const top = scroller ? scroller.getBoundingClientRect().top : 0;
  const by =
    where === "center" ? r.top - top - Math.max(0, (room - r.height) / 2) : r.top - top - margin;
  if (scroller) scroller.scrollTop += by;
  else window.scrollBy({ top: by });
  // A clipped frame the browser moved sideways on its own (following the link's #name) goes back.
  for (let p = el.parentElement; p; p = p.parentElement)
    if (p.scrollLeft !== 0 && getComputedStyle(p).overflowX === "hidden") p.scrollLeft = 0;
}
