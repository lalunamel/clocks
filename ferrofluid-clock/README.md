# Ferrofluid clock

A clock whose digits are black magnetic liquid, held against gravity by a grid of electromagnets behind the glass.
The liquid is simulated live on the graphics card (WebGPU): magnetism, surface tension, gravity and flow. No dependencies.

    node tools/serve.mjs 8137     # then open http://localhost:8137

## Inspiration
- **Ferrolic**, by the Dutch designer Zelf Koelman (2015): a slim aluminium-framed clock with no mechanical parts, where
  electromagnets move ferrofluid through a clear liquid to form the time. The way its slugs climb, split and join is the
  model for the motion here.
  [Dezeen](https://www.dezeen.com/2015/08/26/zelf-koelman-ferrolic-clock-magnetic-ferrofluid/) ·
  [Make:](https://makezine.com/article/home/furniture/ferrofluid-clock-moves-like-elegant-little-caterpillars/)
- **Fetch**, by Applied Procrastination, a student team at the University of Oslo (2020): a large open-source ferrofluid
  display with 252 separately driven electromagnets.
  [Project article](https://www.rs-online.com/designspark/student-innovation-ferrofluid-display-silently-controlled-by-electromagnets) ·
  [YouTube](https://www.youtube.com/AppliedProcrastination) ·
  [GitHub](https://github.com/appliedprocrastination/)

A personal study, not affiliated with either. `dev/ref/` holds reference frames used to compare the motion.

## More
Physics and design: [SPEC.md](SPEC.md). Tests: [dev/README.md](dev/README.md).
