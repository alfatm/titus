// Runs before each file of the browser project (`setupFiles` in `vitest.config.ts`), and before its modules load: the
// files one browser page runs share its `localStorage`, and the stores read theirs as they load, so a sidebar one file
// left closed would stand closed in the next.
localStorage.clear();
