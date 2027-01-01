# Canvas captures: before and after the core rendering optimizations

Each picture is a headless Chrome capture of two `1280×800` canvases: on the left the core of `3f726f3`, the last commit
before the optimizations; on the right the optimized core. Both draw the same board through `paintScene` and the web
client's canvas painter (`web/adapters/dom/paint.js`). Each core first painted a slightly panned view, so the right side
is drawn from warm caches. The line at the top of each picture counts the pixels that differ between the two canvases.

| Capture | Board | Pixels that differ |
| :--- | :--- | ---: |
| [mixed, light](mixed-light.png) | 10,000-element benchmark board | 0 of 1,024,000 |
| [arrows, light](arrows-light.png), [dark](arrows-dark.png) | 40 bound arrows: straight, curved and elbows, some labelled, some crossing the edge of the view | 0 of 1,024,000 |
| [styled, light](styledzoom-light.png), [dark](styledzoom-dark.png) | benchmark board of styled elements in nested clipping frames | 0 of 1,024,000 |
| [ink, light](ink-light.png), [dark](ink-dark.png) | text over dark, translucent, clipped and overlapping surfaces (`test/core/fixtures/ink-board.js`) | 0 of 1,024,000 |
