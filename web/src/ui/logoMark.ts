/**
 * The logo, as one drawing: a box and the D inside it, on a 54-unit square
 * whose top-left corner is (27, 27). Everything that shows the logo draws both
 * paths in that one frame and scales the whole thing, so the D is always the
 * same share of its box (36 of 54 units tall). Sizing a letter inside a
 * separately sized box is how the sign-in screen once had a D too small for it.
 *
 * The copies that cannot import this (the static pages' inline SVG and the
 * favicon) are held to the same two strings by `logoMark.test.ts`. The Android
 * launcher icon is the exception: the phone's launcher cuts its own shape and
 * sets how much of the canvas shows, so only the D's path is shared there.
 */
export const MARK_VIEW_BOX = "27 27 54 54";

/**
 * The box: a superellipse, |x|^5 + |y|^5 = 1, the curve behind Apple's icon
 * shape. The corner eases into the side instead of an arc meeting a straight
 * line. Eight Bezier curves fitted to it, within 0.03% of its half-width.
 */
export const MARK_OUTLINE =
  "M81,54C81,67.1 81.3,73.71 77.5,77.5C73.71,81.3 67.1,81 54,81C40.9,81 34.29,81.3 30.5,77.5C26.7,73.71 27,67.1 27,54C27,40.9 26.7,34.29 30.5,30.5C34.29,26.7 40.9,27 54,27C67.1,27 73.71,26.7 77.5,30.5C81.3,34.29 81,40.9 81,54z";

/**
 * The D, with a list in it: a stem and a bulge, then three rows cut out of it,
 * each a dot and a line. The same path as Android's
 * `ic_launcher_foreground.xml`.
 *
 * The rows are holes, not shapes drawn on top, so whatever is behind the D
 * shows through them: the box here, a button's own colour where the D stands
 * alone, the status bar on a phone. They are wound the other way round from
 * the D (anticlockwise), which is what makes them holes under SVG's and
 * Android's default fill rule, with no attribute for a copy to forget.
 *
 * The lines are three lengths on purpose: items on a list, not a menu icon.
 */
export const MARK_GLYPH =
  "M41.5,36 h9.5 a18,18 0 0 1 0,36 h-9.5 z M49.5,46 a2.2,2.2 0 1 0 -4.4,0 a2.2,2.2 0 1 0 4.4,0 z M53.8,44 a2,2 0 0 0 0,4 h6.6 a2,2 0 0 0 0,-4 z M49.5,54 a2.2,2.2 0 1 0 -4.4,0 a2.2,2.2 0 1 0 4.4,0 z M53.8,52 a2,2 0 0 0 0,4 h8.8 a2,2 0 0 0 0,-4 z M49.5,62 a2.2,2.2 0 1 0 -4.4,0 a2.2,2.2 0 1 0 4.4,0 z M53.8,60 a2,2 0 0 0 0,4 h3 a2,2 0 0 0 0,-4 z";
