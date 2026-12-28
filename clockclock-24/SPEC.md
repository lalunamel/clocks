# A browser recreation of a 24-clock kinetic wall clock

Subject: ClockClock 24, black edition, by Humans since 1982. No image, logo, name plate or text of theirs is in this
project. Studied 27 December 2026 from public pages: the product page and its four pictures, the FAQ, the user manual
PDF, and the maker's video at vimeo.com/174226879 (61 s, 1080p, an older white unit, edited, not one take).

Marks: **M** measured from a picture or the video, **R** read in the maker's text, **G** guessed or chosen.

## The object

| | value | |
|---|---|---|
| 24 clocks in 8 columns x 3 rows; a digit is 2 x 3 | | R |
| Panel 90 x 40 x 3.4 cm, black mineral composite, 18 kg | | R |
| Picture used for measuring: front render, panel 1300 x 577 px = 14.44 px/cm | | M |
| Clock pitch, both directions (144.75 px) | 10.0 cm | M |
| Grid centred in the panel | | M |
| Dial (recess) diameter (about 138 px) | 9.55 cm | M |
| Hand width (14 px) | 0.97 cm | M |
| Hand inner end a half circle centred on the axle; tip cut square | | M |
| **The two hands are not the same length**: 64.5 px and 56.5 px from the axle | 4.47 and 3.91 cm | M |
| The longer hand lies on top (seen in the detail picture) | | M, one picture |
| Recess depth, from the side wall seen in the oblique detail picture | 1.3 cm | M, rough |
| Hands just under the panel face, from parallax in the same picture: 0.22 and 0.52 cm down | | G from a rough M |
| Camera: long lens, 3 m | | G |
| Light from the right and above: panel face brighter to the right, dial shadows upper right, panel shadow falls left | | M |
| Panel face sRGB about 13 (left) to 45 (right); wall about 227; wall shadow about 30 % darker | | M |
| Matte face, no mirror reflection; a thin bright lip on the left of each recess | | M |
| White edition colours | | G, loosely after the video |

## Digits

Read off the pictures and the video: 0, 2, 3, 5, 9, and 1 and 4 from the lifestyle photograph. 6, 7 and 8 follow the
same manner and are **G**. A clock that draws nothing has both hands at 225 degrees, lower left (**R**, manual
drawings, and **M**). A single stroke has both hands the same way. `tests/digits.test.js` draws the font out again.

Which hand takes which of a clock's two angles varies between pictures. Here it is whichever turns least (**G**).

## Time and behaviour

- 12 or 24 hours; three arrangements, elaborate, medium, minimal (**R**).
- Elaborate has 10 choreographies, medium 5 calmer ones, minimal none: only the hands that must move do (**R**). The
  figures themselves are **G** (below), except that fanned strokes turning together appear in the video.
- The accurate time is shown once every minute, between patterns (**R**). That the dance **ends exactly at :00**, so
  the new time is complete on the minute, is **G**: the video is edited and cannot say when in the minute it starts.
- 12 h midnight and noon read 12; a leading zero is drawn, as in the maker's "09:25" (**M** for 24 h, **G** for 12 h).

## Motion

Angles were read from 24 clocks in the video, about 9 samples per second of video.

| | value | |
|---|---|---|
| Fastest cruising speed seen | about 70 deg/s | M |
| Slower passages | about 35 deg/s | M |
| Time to reach speed or stop | about 1 s | M, coarse |
| The two hands of a clock often turn opposite ways | | M |
| Moves into a pattern take 3 to 4 s; the pattern may rest about 1.5 s before the next | | M |
| Dance lengths 19 to 34 s | | G |

Motor model: velocity ramps with a smoothstep shape, so angle, speed and acceleration are all continuous and the
acceleration is zero at every joint. Limits 72 deg/s and 90 deg/s^2 (**G** within the measurements). A turning hand
that is interrupted brakes to rest in its own direction before anything else; all 48 then start together.

## Choreographies

`src/choreo.js`. Each is: gather into a pose, turn, resolve into the time with all hands arriving together. Each comes
in two senses (clockwise or not).

wave*, fan*, mirror*, diagonal*, radial*, scissors, vortex, diamonds, rows, unfold. Starred ones make up medium, at
lower speed and mostly with half turns. A shuffled bag is used, never the same one twice running.

## The page

- `src/digits.js`, `motion.js`, `choreo.js`, `clockwork.js` are pure and run in node. `clockwork.js` is given the time
  on every call.
- `src/render.js`: WebGL2, one fragment shader that works out each pixel from the geometry: recess wall and floor,
  soft shadows (rim, hands on floor, hand on hand, panel on wall), ambient occlusion, analytic antialiasing at the
  device's resolution. The finished scene is kept in an off-screen buffer and only the 24 dials are redone per frame.
  Nothing is drawn while nothing turns.
- A hidden tab, a sleeping machine or a changed wall clock: the hands carry on from where they were last drawn.
- If too little of the minute is left for a dance, the hands go straight there. A change of setting goes straight to
  the time current on arrival, which can differ from the minute it was asked in.
- Settings: arrangement, hours, edition. Saved under a version; another version's are discarded.
- URL, for this visit: `?mode=`, `?format=`, `?edition=`, `?time=HH:MM[:SS]` (start from another moment),
  `?dance=name`. Key `d` dances.
