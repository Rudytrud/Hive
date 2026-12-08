# Design
Source of truth: the owner's three mockups (hero, "The Hive" ecosystem, "Powered by the flywheel").
Palette: warm paper #F8F1EA, ink #141414, muted #615D57, amber #C8881A (eyebrows, arcs, underlines), honey #F5B82E (logo, allocation).
Type: Geist Sans. Display weight 680, tracking -0.04em. Ledes are large, muted, regular weight. Eyebrows are small amber caps (from the mockups).
Shape: pill buttons (black primary, soft beige secondary), 1.75rem rounded cards with a soft warm shadow, hairline rules in #E6DDD2.
Imagery: only the owner's glass-hexagon artwork (public/hero-cells.jpg, public/hive-network.jpg), colour-matched to the page and masked at the edges. No code-drawn 3D. The network's outer cells are labelled live: real tickers, or "Open" when no token is paired.
Motion (three layers, per taste-skill and Impeccable; see the Motion block in globals.css):
1. Entrance on load: the headline rises line by line, then lead and buttons; the hero artwork "develops" from a pale print into colour.
2. Scroll moments, each owned by its section and read from --p (components/ScrollScene.tsx), never scroll-jacked:
   hero zoom-out (glass pushes forward, blurs, dissolves); statement lights word by word; network zooms up and its cells are named;
   flywheel pins on desktop and is walked step by step (card lifts, arrow draws, its line of text lights); allocation bar wipes in; closing panel lifts.
3. Hover and press on every control (mouse only): buttons step 1px and press, arrows move 3px, nav underlines draw, cards lift, artwork zooms 1.03.
Hero at rest: the cluster sways and breathes, the honey cell pulses, a band of light crosses the glass, glints catch on its edges, the light under it shifts.
Backdrop: a large, soft, fixed copy of the hive sits behind every page (components/HiveBackdrop.tsx), fading in as the hero dissolves and turning slowly with scroll. <body> has no background so it can show; the page colour is on <html>.
Page changes use View Transitions; the nav holds still while the page changes. The nav condenses after scrolling.
Phones: moments that need a pinned screen are shown finished. Reduced motion: everything is shown finished, no transitions.
Honesty rule: mockup sample values (24 tokens, 12.4 SOL, WAVE/STACK/PEAK/ORBIT) are never shown; the site prints real figures.
