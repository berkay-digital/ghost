// Browsers translate a page by moving each text into <font> elements of their own. React still holds the old texts,
// and removing one, or putting something before it, throws and takes the whole page down. This lets React go on.
// A page nobody translates has no <font>, so a real fault there still shows.

const isTranslated = () => document.querySelector('font') !== null

let done = false

/** Call once in the browser, before the first render. */
export function bearTranslation() {
  if (done) return
  done = true
  const { insertBefore, removeChild } = Node.prototype
  Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, before: Node | null): T {
    const gone = before && before.parentNode !== this && isTranslated()
    return insertBefore.call(this, node, gone ? null : before) as T
  }
  Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child && child.parentNode !== this && isTranslated()) return child
    return removeChild.call(this, child) as T
  }
}
