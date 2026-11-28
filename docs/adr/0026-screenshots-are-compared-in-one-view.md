# Screenshots are compared in one view, at most their natural size

Before and after screenshots are one of the things that beat a plain pull request: a human sees the
visual change at once. In reviews #2 to #8 they did not. A pair of full-window desktop screenshots
(1280 to 1440 pixels wide) was shown as two thumbnails of about 350 pixels side by side, where nothing
could be read, and nothing said that a click enlarged them. A phone screenshot 390 pixels wide was
stretched to the whole card, blurry. Review #5's "before" was a blank capture, shown as a white box that
looked like a bug of the page.

## One view per item

An item with an image on both sides is shown in one view as wide as the card, with a Before / After
toggle above it (buttons, so Tab and Enter work) and "After" shown first: the change is what the viewer
came to see. Both images sit in the same grid cell and the hidden one keeps its room, so switching sides
never moves the page and the eye sees only what changed. When the two images have the same natural size
(one pixel of rounding allowed) and neither is empty, a third mode, Slide, overlays them with a split
the viewer drags; the slider is a transparent range input over the image, so the arrow keys move it once
focused. Images of different sizes get the toggle only: a slider over two viewports would align nothing.
A "Full size" button and a ⤢ badge on the image open the lightbox; a click on the image does too, except
in slide mode, where it drags the split.

A pair with a video stays side by side, as before: a toggle would hide a playing video.

## Never larger than the natural size

A view is never wider than the widest natural width of its images (`frameWidth`), plus the frame's
two 1px borders so the image itself is not resampled, and is centered, so a
phone screenshot keeps its size. One image pixel is one CSS pixel: a screenshot taken at a device pixel
ratio of 2 is shown twice as large as the screen it came from, which is why the owner skill asks for a
device scale factor of 1. Videos follow the same rule (`max-width: 100%`, no `width: 100%`).

## Empty screenshots

"Empty" is a pure function on RGBA pixels (`src/core/blank.ts`): the share of pixels that differ from the
dominant color by more than 24 on any channel. At most 0.5% is blank. A grid sample of at most 2^18
pixels keeps a 4K image cheap. On the 52 PNG screenshots of the two projects' reviews, review #5's blank
capture scores 0.33% (a grey bar and a one-pixel border), and every other one 3% or more.

The check runs in two places, because neither alone is enough:

- `lr publish` decodes PNG files (8 or 16 bits, not interlaced: what browsers and screenshot tools
  write) with a small decoder over `node:zlib`, and **warns**, it does not refuse. The check is a
  heuristic, and an empty state can be what the branch is about (a page that used to render nothing);
  a refusal would leave the owner no way through. The warning tells the owner what to do: take it again,
  or drop it. JPEG, GIF and WebP are not decoded: a decoder for each would cost more than the check is worth.
- The web page reads every image it loads back from a canvas (scaled down to about 4 million pixels) and
  runs the same function. An empty side shows "Empty screenshot" with a "Show it anyway" link that opens
  the lightbox, and its toggle button says "Before (empty)". This also covers media published before the
  check and formats `lr` does not decode.

What the page learns from a loaded image (natural size, empty) is kept per media URL while the page lives,
and each image is read once. Images load lazily, while the viewer scrolls and may be typing a comment, so a
load never redraws the Summary: it redraws only the body of the media items showing that image (toggle,
view, slider), and only when that body's HTML fingerprint changes. The item's title, caption and threads,
an open comment and a playing video elsewhere are left alone. A pair with a video does not depend on the
image's size, so loading its image redraws nothing unless the image is empty. Switching sides redraws the
same body and keeps the focus on the button pressed.

## Amended by ADR 0031

The media items are shown in the Summary's Verification block, as media proofs, in place of their own card.
The comparator itself is unchanged.
