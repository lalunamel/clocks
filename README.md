# Clocks

Browser clocks: recreations of ones I admire, and ideas of my own, made to explore how they move. Personal study, private, not for sale, and not
affiliated with any of the makers.

| Clock | What it does | Inspired by |
|---|---|---|
| [Ferrofluid clock](ferrofluid-clock/) | Magnets pull black liquid into digits, simulated live | [Ferrolic](https://www.dezeen.com/2015/08/26/zelf-koelman-ferrolic-clock-magnetic-ferrofluid/) by Zelf Koelman, [Fetch](https://www.rs-online.com/designspark/student-innovation-ferrofluid-display-silently-controlled-by-electromagnets) by Applied Procrastination |
| [Etch clock](etch-clock/) | An elastic sheet sinks in to show the time, then goes flat | [ETCH Clock](https://www.etchclock.ch/) by 42Foundry |
| [ClockClock](clockclock-24/) | 24 small clocks dance, and their hands line up as digits | [ClockClock 24](https://www.humanssince1982.com/en-us/products/clockclock-24-black) by Humans since 1982 |
| [Ink clock](ink-clock/) (in progress) | Drops of ink write the time, then diffuse until the water is one colour and the next begins | An original idea: ink diffusing in water |
| [Rain clock](rain-clock/) (in progress) | Raindrops collect into the time on a plate, or soak it into a sheet of paper | An original idea: raindrops on a plate or a page |

The README of each recreation says more about the original and links to it.

## Run
Needs Node and a recent Chrome. Nothing to install or build.

    node ferrofluid-clock/tools/serve.mjs 8137   # http://localhost:8137
    node etch-clock/tools/serve.mjs 8150         # http://localhost:8150
    node clockclock-24/tools/serve.mjs 8160      # http://localhost:8160
    node ink-clock/tools/serve.mjs 8190          # http://localhost:8190
    node rain-clock/tools/serve.mjs 8200         # http://localhost:8200

The folders are independent of each other and keep the history of the separate projects they came from.
