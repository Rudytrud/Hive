# Design
Direction: the owner's mockup. Warm ivory paper (#F4EADE), black ink (#141414), honey (#F5B82E) and amber (#D98A16) as the only colour.
Type: Geist Sans. Display is weight 700 with -0.04em tracking; no serif. Geist Mono only for addresses and signatures.
Hero: bold two-line headline left, a live 3D piece of honeycomb right (components/HoneyChunk.tsx, photo fallback public/honeycomb-still.jpg), black block button with arrow, underlined text link, and a ruled strip: Creator fees -> Buybacks -> Burns, with a honey status badge.
Journey: six pinned screens below the hero; one wax-and-honey 3D comb acts out the flywheel stages as the camera moves (components/HiveScene.tsx). A stage rail on the right is the diagram.
Page changes: a wall of paper-coloured hexagonal cells with amber edges turns over in 3D from the click point (components/PageTransition.tsx).
Rules: black hairlines, no cards, no shadows except the comb's contact shadow. Reduced motion, data-saver and low-power devices get stills and no transition.
Note: custom CSS lives in @layer base/components so Tailwind utilities can override it.
