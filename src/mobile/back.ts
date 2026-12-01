import { useEffect, useRef } from 'react';

/**
 * The phone's back button (Android app, installed PWA, browser) walks back through the app — closes the
 * open sheet, returns to the previous tab — instead of leaving it. Every in-app step pushes a browser
 * history entry; pressing back pops it and runs that step's undo. Only when nothing is left does back
 * leave the app.
 */
type Entry = { undo: () => void; dead: boolean };

const stack: Entry[] = []; // one per history entry above the page itself
const pending: Entry[] = []; // pushed while one of our own history.back() calls is still on its way
let skipping = 0; // our own history.back() / go() calls whose popstate hasn't arrived yet

const push = () => history.pushState({ crammer: stack.length }, '');

function flush() {
  while (skipping === 0 && pending.length) {
    pending.shift();
    push();
  }
}

window.addEventListener('popstate', () => {
  if (skipping > 0) {
    skipping--;
    flush();
    return;
  }
  const e = stack.pop();
  if (!e) return;
  if (e.dead) history.back(); // a step already undone inside the app: keep going
  else e.undo();
});

// a reload in the middle of the app (the steps are gone, their history entries aren't): rewind to the page
{
  const depth = (history.state as { crammer?: number } | null)?.crammer;
  if (typeof depth === 'number' && depth > 0) {
    skipping++;
    history.go(-depth);
  }
}

/** Record a step; back runs `undo`. Returns `dismiss`, for when the step is undone inside the app. */
export function pushBack(undo: () => void): () => void {
  const e: Entry = { undo, dead: false };
  stack.push(e);
  if (skipping > 0) pending.push(e);
  else push();
  return () => {
    const i = stack.indexOf(e);
    if (i < 0) return; // back already undid it
    const p = pending.indexOf(e);
    if (p >= 0) {
      // its history entry was never made
      pending.splice(p, 1);
      stack.splice(i, 1);
    } else if (i === stack.length - 1) {
      // on top: take its history entry away too
      stack.pop();
      skipping++;
      history.back();
    } else e.dead = true; // buried under a newer step; back will skip over it
  };
}

/** While `active`, back calls `onBack` (closes the sheet / leaves the mode) instead of leaving the screen. */
export function useBack(active: boolean, onBack: () => void) {
  const ref = useRef(onBack);
  ref.current = onBack;
  useEffect(() => {
    if (!active) return;
    return pushBack(() => ref.current());
  }, [active]);
}
