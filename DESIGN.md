# Design
Direction: black lacquer and gilt. A luxury object, not a dashboard.
Palette: carbon #141414, surface #1C1C1C, ivory #F5F2EA, honey #F5B82E (metal gradient on primary actions, the $HIVE cell, live state), amber #D98A16, muted #929292.
Type: Cormorant Garamond 500 for display (headlines, page titles, figures), Geist Sans for body and UI, Geist Mono only for addresses and signatures.
Hero: one continuous 3D scene (components/HiveScene.tsx). Scroll moves the camera through seven shots while the comb acts out the six flywheel stages; a stage rail on the right is the diagram.
Page changes: a wall of hexagonal cells turns over in 3D from the click point (components/PageTransition.tsx).
Motion rules: the hero copy enters once; the scene is the only thing that moves on scroll; reduced motion, data-saver and low-power devices get a still comb and no transition.
Layout: left-aligned, hairline rules and ledger rows instead of cards.
