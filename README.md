# Clocks

Browser clocks: recreations of ones I admire, and ideas of my own, made to explore how they move. Personal study,
private, not for sale, and not affiliated with any of the makers.

| | | |
|:---:|:---:|:---:|
| [![Ferrofluid clock](screenshots/ferrofluid.jpg)](#ferrofluid-clock) | [![Etch clock](screenshots/etch.jpg)](#etch-clock) | [![ClockClock](screenshots/clockclock.jpg)](#clockclock) |
| [**Ferrofluid**](#ferrofluid-clock)<br>magnetic liquid | [**Etch**](#etch-clock)<br>elastic sheet | [**ClockClock**](#clockclock)<br>24 turning clocks |
| [![Ink clock](screenshots/ink.jpg)](#ink-clock) | [![Rain on a plate](screenshots/rain-plate.jpg)](#rain-clock) | [![Rain on a page](screenshots/rain-page.jpg)](#rain-clock) |
| [**Ink**](#ink-clock)<br>drops diffusing in water | [**Rain: plate**](#rain-clock)<br>drops collecting | [**Rain: page**](#rain-clock)<br>drops soaking in |

## Recreations

### Ferrofluid clock

<img src="screenshots/ferrofluid.jpg" width="640" alt="Black magnetic liquid forming 10:08 in an aluminium frame">

Magnets behind the glass pull a black liquid out of the pool and hold it as digits. At each change, slugs of it climb,
split, join and drip. The liquid is simulated live, with four looks and sliders for how it behaves.

Inspired by [Ferrolic](https://www.dezeen.com/2015/08/26/zelf-koelman-ferrolic-clock-magnetic-ferrofluid/) by Zelf Koelman
and [Fetch](https://www.rs-online.com/designspark/student-innovation-ferrofluid-display-silently-controlled-by-electromagnets)
by Applied Procrastination. [More](ferrofluid-clock/README.md)

### Etch clock

<img src="screenshots/etch.jpg" width="640" alt="A red elastic square with 10:08 pressed into it">

A blank elastic square. Every half minute its face sinks in to show the time for a few seconds, then goes flat again.

Inspired by the [ETCH Clock](https://www.etchclock.ch/) by 42Foundry. [More](etch-clock/README.md)

### ClockClock

<img src="screenshots/clockclock.jpg" width="640" alt="24 small clocks whose hands spell 1008">

24 small clocks in one panel. Their hands dance in patterns, then line up as the digits of the time.

Inspired by [ClockClock 24](https://www.humanssince1982.com/en-us/products/clockclock-24-black) by Humans since 1982.
[More](clockclock-24/README.md)

## Original ideas, in progress

### Ink clock

<img src="screenshots/ink.jpg" width="640" alt="Saffron ink curling into 10:08 in dark water">

Drops of ink write the time in still water. It curls and blurs as the minute passes, until the whole tank is one colour
and the next time is written on top in another. Four versions to choose from. [More](ink-clock/README.md)

### Rain clock

<img src="screenshots/rain-plate.jpg" width="640" alt="Raindrops merged into 10:08 with a rainy street behind">

**Plate:** raindrops land at random and collect into clear, glossy digits, while the rest run away. It has no change from one
time to the next yet.

<img src="screenshots/rain-page.jpg" width="640" alt="Rain soaked into paper as 10:08">

**Page:** rain darkens a sheet of paper where it lands until the time appears, then the paper dries from the edges in and
leaves faint rings. [More](rain-clock/README.md)

## Run
Needs Node and a recent Chrome. Nothing to install or build.

    node ferrofluid-clock/tools/serve.mjs 8137   # http://localhost:8137
    node etch-clock/tools/serve.mjs 8150         # http://localhost:8150
    node clockclock-24/tools/serve.mjs 8160      # http://localhost:8160
    node ink-clock/tools/serve.mjs 8190          # http://localhost:8190
    node rain-clock/tools/serve.mjs 8200         # http://localhost:8200

The folders are independent of each other and keep the history of the separate projects they came from.
