# Screenshots are compared side by side or with a slider, at most their natural size

Before and after screenshots are one of the things that beat a plain pull request: a human sees the
visual change at once. In reviews #2 to #8 they did not. A pair of full-window desktop screenshots
(1280 to 1440 pixels wide) was shown as two thumbnails of about 350 pixels side by side, where nothing
could be read, and nothing said that a click enlarged them. A phone screenshot 390 pixels wide was
stretched to the whole card, blurry. Review #5's "before" was a blank capture, shown as a white box that
looked like a bug of the page.

## Side by side, or one slider

An item with an image on both sides is shown side by side, labelled "Before" and "After", with no
buttons above it. When the two images have the same natural size (one pixel of rounding allowed) and
neither is empty, a slider replaces the two columns on its own: both images overlaid in one view
(as wide as the card at most, never past the images' natural width), with a split the viewer drags,
before on the left of the split and after on the right. The slider is a transparent range input over the image, so the arrow keys move it once focused.
Images of different sizes stay side by side: a slider over two viewports would align nothing. Until
both images have loaded, the page does not know their sizes and shows them side by side.

A click on an image enlarges it in the lightbox, which steps between before and after. That is what
makes side by side readable again: two 1280 px screenshots in two half-width columns are too small to
read, and one click shows them at full size. Each frame also carries a ⤢ button, the keyboard's way to
the lightbox. On the slider a click moves the split, so the ⤢ button is the only way to enlarge it.

A pair with a video stays side by side too: a slider cannot overlay a playing video.

### Why it changed

The first version of this ADR showed every image pair in one view with a Before / After toggle, a
third "Slide" mode for images of the same size, and a "Full size" button. A human did not know what
"Slide" meant, and three buttons plus "Full size" on every item were noise for a choice the page can
make itself. The toggle had replaced side by side only because the thumbnails were unreadable; the
click to enlarge fixes that without a toggle.

## Never larger than the natural size

A view is never wider than the natural width of its image, or the widest of the two on the slider
(`frameWidth`), plus the frame's two 1px borders so the image itself is not resampled, and is
centered, so a phone screenshot keeps its size. Side by side, each frame fits its image in CSS. One image pixel is one CSS pixel: a screenshot taken at a device pixel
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
  the lightbox. An empty side keeps the pair side by side. This also covers media published before the
  check and formats `lr` does not decode.

What the page learns from a loaded image (natural size, empty) is kept per media URL while the page lives,
and each image is read once. Images load lazily, while the viewer scrolls and may be typing a comment, so a
load never redraws the Summary: it redraws only the body of the media items showing that image (side by side
or slider), and only when that body's HTML fingerprint changes. The item's title, caption and threads,
an open comment and a playing video elsewhere are left alone. Side by side does not depend on the images' sizes, so
loading an image redraws nothing unless it is empty or the pair can now slide; next to a video, it
redraws nothing unless the image is empty.

## Amended by ADR 0032

The media items are shown in the Summary's Verification block, as media proofs, in place of their own card.
Each proof uses the comparator described above.
