import { ScrollScene } from "./ScrollScene";

/** One sentence that lights up word by word as it crosses the screen. Readable in full without motion. */
export function Statement({ lines }: { lines: string[] }) {
  let index = 0;
  const total = lines.join(" ").split(" ").length;
  return (
    <ScrollScene mode="cross" className="statement shell py-[clamp(7rem,24vh,16rem)]" style={{ ["--n" as string]: total }}>
      <p className="display mx-auto text-center text-[clamp(2.125rem,5.4vw,5.75rem)] leading-[1.06]">
        {lines.map((line) => (
          <span key={line} className="block">
            {line.split(" ").map((w) => {
              const i = index++;
              return (
                <span key={i} className="statement__word" style={{ ["--i" as string]: i }}>
                  {w}{" "}
                </span>
              );
            })}
          </span>
        ))}
      </p>
    </ScrollScene>
  );
}
